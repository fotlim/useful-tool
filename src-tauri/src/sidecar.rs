//! Sidecar lifecycle manager.
//!
//! Every external engine (mihomo, aria2c, OpenList, ... Phase 2) is started by
//! the normal-privilege main process as a child process. On Windows the child is
//! assigned to a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, so when
//! the host exits or crashes the OS closes the job handle and kills every sidecar.
//! `SidecarManager::drop` also calls stop_all as a second belt.

use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidecarStatus {
    pub name: String,
    pub pid: Option<u32>,
    pub running: bool,
    pub port: Option<u16>,
    pub started_at: u64,
}

struct ManagedChild {
    child: Child,
    port: Option<u16>,
    started_at: u64,
    _job: JobHandle,
}

pub struct SidecarManager {
    inner: Mutex<HashMap<String, ManagedChild>>,
}

type LineSink = Arc<dyn Fn(String) + Send + Sync>;

impl SidecarManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(HashMap::new()),
        }
    }

    pub fn list(&self) -> Vec<SidecarStatus> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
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
        Ok(status)
    }

    pub fn stop(&self, name: &str) -> Result<(), String> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(mut managed) = guard.remove(name) {
            let _ = managed.child.kill();
            let _ = managed.child.wait();
            Ok(())
        } else {
            Err(format!("sidecar '{name}' is not running"))
        }
    }

    pub fn stop_all(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        for (_, mut managed) in guard.drain() {
            let _ = managed.child.kill();
            let _ = managed.child.wait();
        }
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

#[tauri::command]
pub fn sidecar_list(state: tauri::State<'_, SidecarManager>) -> Vec<SidecarStatus> {
    state.list()
}

#[tauri::command]
pub fn sidecar_stop(state: tauri::State<'_, SidecarManager>, name: String) -> Result<(), String> {
    state.stop(&name)
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
