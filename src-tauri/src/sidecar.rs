//! Sidecar lifecycle manager.
//!
//! Every external engine (mihomo, aria2c, OpenList, ... Phase 2) is started by
//! the normal-privilege main process as a child process. On Windows the child is
//! assigned to a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, so when
//! the host exits or crashes the OS closes the job handle and kills every sidecar.
//! `SidecarManager::drop` also calls stop_all as a second belt.

use serde::Serialize;
use std::collections::HashMap;
use std::future::Future;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;

#[cfg(windows)]
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
#[cfg(windows)]
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

#[cfg(windows)]
struct JobHandle(HANDLE);

#[cfg(windows)]
unsafe impl Send for JobHandle {}
#[cfg(windows)]
unsafe impl Sync for JobHandle {}

#[cfg(windows)]
impl Drop for JobHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

#[cfg(windows)]
impl JobHandle {
    fn attach(child: &Child) -> Result<Self, String> {
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return Err(format!(
                    "CreateJobObjectW: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let set = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if set == 0 {
                let err = std::io::Error::last_os_error();
                CloseHandle(job);
                return Err(format!("SetInformationJobObject: {err}"));
            }
            let process = child.as_raw_handle() as HANDLE;
            if AssignProcessToJobObject(job, process) == 0 {
                let err = std::io::Error::last_os_error();
                CloseHandle(job);
                return Err(format!("AssignProcessToJobObject: {err}"));
            }
            Ok(Self(job))
        }
    }
}

// The non-Windows build is only for `cargo check` on CI runners / local lint.
// There is no Job Object; dropping still kills the child process manually.
#[cfg(not(windows))]
struct JobHandle;

#[cfg(not(windows))]
impl JobHandle {
    fn attach(_child: &Child) -> Result<Self, String> {
        Ok(Self)
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatus {
    pub name: String,
    pub pid: Option<u32>,
    pub running: bool,
    pub port: Option<u16>,
    pub started_at: u64,
}

/// `sidecar_list` 高频探测的进程内 TTL 缓存（毫秒）。
pub const SIDECAR_LIST_CACHE_TTL_MS: u64 = 400;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 进程内单值 TTL 缓存（std `Mutex` 只做快照 bookkeeping，不跨 await）。
#[derive(Debug)]
pub struct TtlCache<T> {
    ttl_ms: u64,
    entry: Option<(u64, T)>,
}

impl<T> TtlCache<T> {
    pub fn new(ttl_ms: u64) -> Self {
        Self {
            ttl_ms,
            entry: None,
        }
    }

    pub fn ttl_ms(&self) -> u64 {
        self.ttl_ms
    }
}

impl<T: Clone> TtlCache<T> {
    /// 命中返回克隆值；等于 TTL 边界即视为过期。
    pub fn get(&self, now_ms: u64) -> Option<T> {
        let (stored_at, value) = self.entry.as_ref()?;
        if now_ms.saturating_sub(*stored_at) < self.ttl_ms {
            Some(value.clone())
        } else {
            None
        }
    }

    pub fn put(&mut self, now_ms: u64, value: T) {
        self.entry = Some((now_ms, value));
    }

    pub fn clear(&mut self) {
        self.entry = None;
    }
}

/// 先查 TTL 缓存，未命中则抢异步单飞锁并二次检查；只有真正执行 `sample`
/// 的那一路会写回缓存。
async fn cached_list_with<S, F>(
    cache: &Mutex<TtlCache<Vec<SidecarStatus>>>,
    flight: &tokio::sync::Mutex<()>,
    now_ms: u64,
    sample: S,
) -> Vec<SidecarStatus>
where
    S: FnOnce() -> F + Send,
    F: Future<Output = Vec<SidecarStatus>> + Send,
{
    if let Some(value) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(now_ms) {
        return value;
    }

    let _flight = flight.lock().await;
    if let Some(value) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(now_ms) {
        return value;
    }

    let value = sample().await;
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .put(now_ms, value.clone());
    value
}

struct ManagedChild {
    child: Child,
    port: Option<u16>,
    started_at: u64,
    _job: JobHandle,
}

pub struct SidecarManager {
    inner: Arc<Mutex<HashMap<String, ManagedChild>>>,
    list_cache: Mutex<TtlCache<Vec<SidecarStatus>>>,
    list_flight: tokio::sync::Mutex<()>,
}

type LineSink = Arc<dyn Fn(String) + Send + Sync>;

impl SidecarManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
            list_cache: Mutex::new(TtlCache::new(SIDECAR_LIST_CACHE_TTL_MS)),
            list_flight: tokio::sync::Mutex::new(()),
        }
    }

    pub fn list(&self) -> Vec<SidecarStatus> {
        list_sidecars(&self.inner)
    }

    /// 高频探测入口：400ms 内复用同一份列表；并发调用只真正采样一次。
    async fn list_cached(&self) -> Vec<SidecarStatus> {
        let inner = Arc::clone(&self.inner);
        cached_list_with(
            &self.list_cache,
            &self.list_flight,
            now_ms(),
            || async move {
                crate::async_util::run_blocking("sidecar.list", move || list_sidecars(&inner))
                    .await
                    .unwrap_or_default()
            },
        )
        .await
    }

    fn invalidate_list_cache(&self) {
        self.list_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }

    /// Spawn a sidecar and immediately attach it to a kill-on-close Job Object.
    /// `program` is an absolute path under `bin/` chosen by the caller; never a shell string.
    pub fn spawn(
        &self,
        name: &str,
        program: &Path,
        args: &[String],
        port: Option<u16>,
    ) -> Result<SidecarStatus, String> {
        self.spawn_impl(name, program, args, port, None)
    }

    /// Spawn a sidecar and stream its stdout/stderr lines into the unified log bus.
    /// Every line is pushed as `module = module` so the log centre can filter by engine.
    pub fn spawn_with_logging(
        &self,
        name: &str,
        program: &Path,
        args: &[String],
        port: Option<u16>,
        app: tauri::AppHandle,
        module: &str,
    ) -> Result<SidecarStatus, String> {
        let module = module.to_string();
        let sink: LineSink = Arc::new(move |line: String| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return;
            }
            let lower = trimmed.to_ascii_lowercase();
            let level = if lower.contains("error") || lower.contains("fatal") {
                "WARN"
            } else {
                "INFO"
            };
            let _ = crate::logger::log_with_app(&app, level, &module, trimmed);
        });
        self.spawn_impl(name, program, args, port, Some(sink))
    }

    fn spawn_impl(
        &self,
        name: &str,
        program: &Path,
        args: &[String],
        port: Option<u16>,
        sink: Option<LineSink>,
    ) -> Result<SidecarStatus, String> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.get_mut(name) {
            if matches!(existing.child.try_wait(), Ok(None)) {
                return Err(format!("sidecar '{name}' is already running"));
            }
            guard.remove(name);
        }
        let mut command = Command::new(program);
        command
            .args(args)
            .stdin(Stdio::null())
            .stdout(if sink.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stderr(if sink.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            });
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = command
            .spawn()
            .map_err(|e| format!("spawn {name} ({}): {e}", program.display()))?;
        if let Some(sink) = sink {
            if let Some(stdout) = child.stdout.take() {
                let sink_out = sink.clone();
                std::thread::spawn(move || {
                    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                        sink_out(line);
                    }
                });
            }
            if let Some(stderr) = child.stderr.take() {
                let sink_err = sink.clone();
                std::thread::spawn(move || {
                    for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                        sink_err(line);
                    }
                });
            }
        }
        let job = match JobHandle::attach(&child) {
            Ok(j) => j,
            Err(e) => {
                let _ = child.kill();
                return Err(e);
            }
        };
        let status = SidecarStatus {
            name: name.to_string(),
            pid: Some(child.id()),
            running: true,
            port,
            started_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0),
        };
        guard.insert(
            name.to_string(),
            ManagedChild {
                child,
                port,
                started_at: status.started_at,
                _job: job,
            },
        );
        drop(guard);
        self.invalidate_list_cache();
        Ok(status)
    }

    pub fn stop(&self, name: &str) -> Result<(), String> {
        let result = stop_sidecar(&self.inner, name);
        self.invalidate_list_cache();
        result
    }

    pub fn stop_all(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        for (_, mut managed) in guard.drain() {
            let _ = managed.child.kill();
            let _ = managed.child.wait();
        }
        drop(guard);
        self.invalidate_list_cache();
    }
}

fn list_sidecars(inner: &Arc<Mutex<HashMap<String, ManagedChild>>>) -> Vec<SidecarStatus> {
    let mut guard = inner.lock().unwrap_or_else(|e| e.into_inner());
    let mut out = Vec::new();
    for (name, entry) in guard.iter_mut() {
        let running = matches!(entry.child.try_wait(), Ok(None));
        out.push(SidecarStatus {
            name: name.clone(),
            pid: if running {
                Some(entry.child.id())
            } else {
                None
            },
            running,
            port: entry.port,
            started_at: entry.started_at,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

fn stop_sidecar(
    inner: &Arc<Mutex<HashMap<String, ManagedChild>>>,
    name: &str,
) -> Result<(), String> {
    let mut guard = inner.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(mut managed) = guard.remove(name) {
        let _ = managed.child.kill();
        let _ = managed.child.wait();
        Ok(())
    } else {
        Err(format!("sidecar '{name}' is not running"))
    }
}

impl Default for SidecarManager {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.stop_all();
    }
}

/// 高频探测：400ms TTL + single-flight，返回类型保持 `Vec<SidecarStatus>` 不变。
/// 用 `AppHandle` 取 manager，避免 async command 的 `State` 借用触发 Tauri
/// “含引用输入的异步命令必须返回 Result”约束。
#[tauri::command]
pub async fn sidecar_list(app: tauri::AppHandle) -> Vec<SidecarStatus> {
    let manager = app.state::<SidecarManager>();
    manager.list_cached().await
}

#[tauri::command]
pub async fn sidecar_stop(
    state: tauri::State<'_, SidecarManager>,
    name: String,
) -> Result<(), String> {
    let inner = Arc::clone(&state.inner);
    let outcome =
        crate::async_util::run_blocking("sidecar.stop", move || stop_sidecar(&inner, &name))
            .await?;
    state.invalidate_list_cache();
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn status(name: &str) -> SidecarStatus {
        SidecarStatus {
            name: name.to_string(),
            pid: Some(1234),
            running: true,
            port: Some(9090),
            started_at: 42,
        }
    }

    #[test]
    fn new_manager_is_empty() {
        let manager = SidecarManager::new();
        assert!(manager.list().is_empty());
    }

    #[test]
    fn stopping_unknown_sidecar_is_an_error() {
        let manager = SidecarManager::new();
        assert!(manager.stop("does-not-exist").is_err());
    }

    #[test]
    fn sidecar_ttl_cache_expires_at_boundary() {
        let mut cache = TtlCache::new(SIDECAR_LIST_CACHE_TTL_MS);
        assert_eq!(cache.ttl_ms(), SIDECAR_LIST_CACHE_TTL_MS);
        let start = 5_000u64;
        cache.put(start, vec![status("mihomo")]);
        assert!(cache.get(start).is_some());
        assert!(cache.get(start + SIDECAR_LIST_CACHE_TTL_MS - 1).is_some());
        assert!(cache.get(start + SIDECAR_LIST_CACHE_TTL_MS).is_none());
        cache.clear();
        assert!(cache.get(start).is_none());
    }

    #[tokio::test]
    async fn sidecar_list_cache_hit_reuses_snapshot() {
        let cache = Mutex::new(TtlCache::new(SIDECAR_LIST_CACHE_TTL_MS));
        let flight = tokio::sync::Mutex::new(());
        let calls = Arc::new(AtomicUsize::new(0));

        let first_calls = Arc::clone(&calls);
        let first = cached_list_with(&cache, &flight, 1_000, || async move {
            first_calls.fetch_add(1, Ordering::SeqCst);
            vec![status("mihomo")]
        })
        .await;
        let second_calls = Arc::clone(&calls);
        let second = cached_list_with(&cache, &flight, 1_000 + 200, || async move {
            second_calls.fetch_add(1, Ordering::SeqCst);
            vec![status("aria2c")]
        })
        .await;

        assert_eq!(first, second);
        assert_eq!(second[0].name, "mihomo");
        assert_eq!(calls.load(Ordering::SeqCst), 1, "TTL 内只应采样一次");
    }

    #[tokio::test]
    async fn sidecar_list_single_flight_dedupes_concurrent_probes() {
        let cache = Mutex::new(TtlCache::new(SIDECAR_LIST_CACHE_TTL_MS));
        let flight = tokio::sync::Mutex::new(());
        let calls = Arc::new(AtomicUsize::new(0));

        async fn sample_once(calls: Arc<AtomicUsize>) -> Vec<SidecarStatus> {
            calls.fetch_add(1, Ordering::SeqCst);
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            vec![status("mihomo")]
        }

        let first = cached_list_with(&cache, &flight, 2_000, || sample_once(Arc::clone(&calls)));
        let second = cached_list_with(&cache, &flight, 2_000, || sample_once(Arc::clone(&calls)));
        let (a, b) = tokio::join!(first, second);
        assert_eq!(a, b);
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "两次并发探测只能真实采样一次"
        );
    }
}
