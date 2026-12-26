//! `bin/` core component manager: catalogue, path resolution, version probing,
//! streaming download, SHA-256 verification and archive extraction.
//!
//! The actual open-source binaries are never bundled in the repository; they are
//! downloaded on demand into `bin/` and verified before use. See THIRD_PARTY_NOTICES.md
//! for licence boundaries.
//!
//! Phase 1.8 reserves one optional extension component (TranslucentTB). It is listed in
//! `component_specs()` but never counted among the 7 core default engines returned by
//! `core_component_specs()`.
//!
//! Phase 2B: real path resolution (`componentPaths` -> `<root>/<id>/<file>` -> legacy
//! `<root>/<file>`), real version probing with a 3 s kill timeout, and real downloads
//! with streaming progress, SHA-256 verification and .zip / .gz / bare-exe unpacking.
//!
//! Phase 2C-Hotfix2.2: component list/resolve/check commands are async, version probes use
//! a metadata fingerprint cache, installed components are probed in parallel and concurrent
//! probes for the same executable are coalesced.

use crate::app_state::AppConfig;
use futures_util::{future::join_all, StreamExt};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

pub const COMPONENT_EVENT: &str = "useful-tool://component-progress";
const VERSION_PROBE_TIMEOUT: Duration = Duration::from_secs(3);
/// OpenList 4.2.10 上游 LICENSE 原文地址（随组件安装同步落盘到 `<componentRoot>/openlist/LICENSE`）。
pub const OPENLIST_LICENSE_URL: &str =
    "https://raw.githubusercontent.com/OpenListTeam/OpenList/v4.2.10/LICENSE";
const OPENLIST_LICENSE_TIMEOUT: Duration = Duration::from_secs(30);

static VERSION_PATTERN: Lazy<regex::Regex> =
    Lazy::new(|| regex::Regex::new(r"\d+\.\d+\.\d+").expect("valid version regex"));
static DOWNLOAD_ERRORS: Lazy<Mutex<HashMap<String, String>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
/// 进行中的下载取消标记：`components_cancel_download(id)` 置 true，流式循环在每个分片间检查。
static DOWNLOAD_CANCELS: Lazy<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
/// 同一组件 ID 的并发下载锁：重复点击直接拒绝，避免两条流互相覆写 .part。
static DOWNLOADING: Lazy<Mutex<HashSet<String>>> = Lazy::new(|| Mutex::new(HashSet::new()));

/// `components_list` 结果快照的进程内 TTL（毫秒）：切页/快速连点复用同一次扫描。
const COMPONENT_LIST_CACHE_TTL_MS: u64 = 750;
/// 版本缓存 key 的分隔符，避免组件 id / 路径前缀互相误命中。
const CACHE_KEY_SEPARATOR: char = '\u{1f}';

/// 版本指纹缓存值：探测结果 + 写入时间（毫秒时间戳，便于诊断）。
#[derive(Clone, Debug)]
struct CachedVersion {
    version: Option<String>,
    checked_at_ms: u64,
}

/// 文件指纹：路径、大小、mtime（毫秒）任一变化都会让版本缓存失效。
#[derive(Clone, Debug)]
struct FileFingerprint {
    canonical_path: String,
    file_size: u64,
    modified_time_ms: u128,
}

#[derive(Clone, Debug)]
struct ComponentListCache {
    key: String,
    generated_at_ms: u64,
    statuses: Vec<ComponentStatus>,
}

/// 版本指纹缓存：key = `(component_id, canonical_path, file_size, modified_time_ms)`。
/// 探测前只读 `fs::metadata`，命中即返回，不启动子进程。
static VERSION_CACHE: Lazy<Mutex<HashMap<String, CachedVersion>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
/// 同一路径的版本探测单飞锁；std Mutex 只做 map bookkeeping，绝不跨 await 持锁。
static VERSION_PROBE_LOCKS: Lazy<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
/// `components_list` 结果 TTL 缓存。
static COMPONENT_LIST_CACHE: Lazy<Mutex<Option<ComponentListCache>>> =
    Lazy::new(|| Mutex::new(None));
/// `components_list` / `components_check_versions` 的扫描单飞锁。
static COMPONENT_LIST_SCAN_LOCK: Lazy<tokio::sync::Mutex<()>> =
    Lazy::new(|| tokio::sync::Mutex::new(()));

struct DownloadingGuard {
    id: String,
}

impl Drop for DownloadingGuard {
    fn drop(&mut self) {
        DOWNLOADING
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&self.id);
    }
}

struct CancelGuard {
    id: String,
}

impl Drop for CancelGuard {
    fn drop(&mut self) {
        DOWNLOAD_CANCELS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&self.id);
    }
}

/// 请求取消某个进行中的组件下载；返回是否确有活动任务。
pub fn request_download_cancel(id: &str) -> bool {
    let guard = DOWNLOAD_CANCELS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    match guard.get(id) {
        Some(flag) => {
            flag.store(true, Ordering::SeqCst);
            true
        }
        None => false,
    }
}

fn is_cancelled(flag: &AtomicBool) -> bool {
    flag.load(Ordering::SeqCst)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentSpec {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    /// `core` = shipped/downloaded by the app; `heavy` = on-demand only;
    /// `extension` = Phase 1.8 optional extension (registered only).
    pub kind: String,
    pub file_name: String,
    pub size_mb: f64,
    pub url: String,
    pub sha256: Option<String>,
    /// Phase 1.8: optional extension registration, not one of the 7 core default engines.
    #[serde(default)]
    pub optional: bool,
    pub license: Option<String>,
    pub requires_plugin: Option<String>,
    #[serde(default)]
    pub isolated_process: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentStatus {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub kind: String,
    pub file_name: String,
    pub size_mb: f64,
    pub url: String,
    pub installed: bool,
    pub path: Option<String>,
    pub size_bytes: Option<u64>,
    pub sha256: Option<String>,
    pub optional: bool,
    pub license: Option<String>,
    pub requires_plugin: Option<String>,
    pub isolated_process: bool,
    /// Phase 2B: where the executable was found (`custom` | `managed` | `missing`).
    pub source: String,
    /// Phase 2B: true when `componentPaths[id]` supplied the path.
    pub local_override: bool,
    /// Phase 2B: version actually reported by the binary itself.
    pub detected_version: Option<String>,
    /// Phase 2B: `detected` | `manifest` | `none`.
    pub version_source: String,
    /// Phase 2B: `installed-local` | `installed` | `missing`.
    pub install_state: String,
    /// Phase 2B: last download/extraction error for this component, cleared on retry.
    pub download_error: Option<String>,
}

/// Result of resolving one component for a real `AppConfig`.
///
/// `source` is one of `custom` | `managed` | `missing`. `path` is the normalized
/// (canonical) path string and is only `Some` when the file exists.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedComponent {
    pub id: String,
    pub path: Option<String>,
    pub installed: bool,
    pub source: String,
    pub version: Option<String>,
    pub version_source: String,
}

fn spec(
    id: &str,
    name: &str,
    version: &str,
    description: &str,
    kind: &str,
    file_name: &str,
    size_mb: f64,
    url: &str,
) -> ComponentSpec {
    ComponentSpec {
        id: id.into(),
        name: name.into(),
        version: version.into(),
        description: description.into(),
        kind: kind.into(),
        file_name: file_name.into(),
        size_mb,
        url: url.into(),
        sha256: None,
        optional: false,
        license: None,
        requires_plugin: None,
        isolated_process: false,
    }
}

fn pinned(spec: ComponentSpec, sha256: &str) -> ComponentSpec {
    let mut spec = spec;
    spec.sha256 = Some(sha256.into());
    spec
}

/// The 7 core default engines. Direct official download URLs and SHA-256 digests
/// are pinned for the 2026-12-25 releases.
pub fn core_component_specs() -> Vec<ComponentSpec> {
    vec![
        pinned(
            spec(
                "mihomo",
                "mihomo",
                "1.19.36",
                "代理内核 · 规则分流 · 端口 7890",
                "core",
                "mihomo.exe",
                18.4,
                "https://github.com/MetaCubeX/mihomo/releases/download/v1.19.36/mihomo-windows-amd64-v1.19.36.zip",
            ),
            "be7d4d65be38412824e1e2b0a416ca05ddacaaf74153756b4f0b7285c678cde7",
        ),
        // aria2c：官方 release API 未发布 digest；2026-12-25 从官方 GitHub release 实测下载
        // aria2-1.37.0-win-64bit-build1.zip（2,475,379 bytes），SHA-256 =
        // 67d015301eef0b612191212d564c5bb0a14b5b9c4796b76454276a4d28d9b288，并在此固定校验。
        pinned(
            spec(
                "aria2c",
                "aria2c",
                "1.37.0",
                "下载内核 · HTTP / BT · 端口 6800",
                "core",
                "aria2c.exe",
                5.2,
                "https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0-win-64bit-build1.zip",
            ),
            "67d015301eef0b612191212d564c5bb0a14b5b9c4796b76454276a4d28d9b288",
        ),
        // openlist：2026-12-25 官方 GitHub release asset digest 实测确认。
        pinned(
            spec(
                "openlist",
                "OpenList",
                "4.2.10",
                "网盘挂载 · WebDAV · 端口 5244",
                "core",
                "openlist.exe",
                57.2,
                "https://github.com/OpenListTeam/OpenList/releases/download/v4.2.10/openlist-windows-amd64.zip",
            ),
            "e5317fb186a541558421ffebd4b0b9579d0292f9e884025f0b85994bbf6c7c81",
        ),
        pinned(
            spec(
                "ytdlp",
                "yt-dlp",
                "2026.12.12",
                "网页视频解析",
                "core",
                "yt-dlp.exe",
                3.1,
                "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp.exe",
            ),
            "4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6",
        ),
        pinned(
            spec(
                "ncmdump",
                "ncmdump",
                "2.0.1",
                "音乐文件解锁",
                "core",
                "ncmdump.exe",
                1.2,
                "https://github.com/taurusxin/ncmdump/releases/download/v2.0.1/ncmdump-cli-2.0.1-windows-x64.zip",
            ),
            "f1fb90a3a8e2edec3a913f40ea8085e6111a390be18fd6d0182a0ac394fcc858",
        ),
        pinned(
            spec(
                "ffmpeg",
                "ffmpeg",
                "7.1.1",
                "音视频转码引擎（重型，按需下载）",
                "heavy",
                "ffmpeg.exe",
                186.0,
                "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
            ),
            "c96332ba0de89a3e4a3d20c1f0a66a8912d681d0f85a2ea3d7faaefdb1520685",
        ),
        // pandoc：2026-12-25 官方 GitHub release asset digest 实测确认。
        pinned(
            spec(
                "pandoc",
                "pandoc",
                "3.15",
                "文档格式转换（重型，按需下载）",
                "heavy",
                "pandoc.exe",
                44.1,
                "https://github.com/jgm/pandoc/releases/download/3.15/pandoc-3.15-windows-x86_64.zip",
            ),
            "e2a4ef90759932b574f4e4afcf624b7f8b9b14cbba8744e86266a9096d351247",
        ),
    ]
}

/// Phase 1.8：可选扩展组件（仅登记，预留）。
/// 不进入 `core_component_specs()`，也不计入 7 个核心默认引擎的健康告警。
pub fn optional_extension_specs() -> Vec<ComponentSpec> {
    vec![ComponentSpec {
        id: "translucenttb".into(),
        name: "TranslucentTB".into(),
        version: "2024.3".into(),
        description:
            "透明任务栏美化 · 可选扩展 · GPL-3.0 独立进程隔离 · 按需下载 · 仅对应插件启用时生效"
                .into(),
        kind: "extension".into(),
        file_name: "TranslucentTB.exe".into(),
        size_mb: 1.8,
        url: "https://github.com/TranslucentTB/TranslucentTB/releases".into(),
        sha256: None,
        optional: true,
        license: Some("GPL-3.0".into()),
        requires_plugin: Some("useful.translucenttb".into()),
        isolated_process: true,
    }]
}

/// 7 个核心默认引擎的 id 列表 —— 健康检测/默认引擎范围只认这一份，不含可选扩展。
pub fn core_component_ids() -> Vec<String> {
    core_component_specs().into_iter().map(|s| s.id).collect()
}

/// 组件管理目录：7 个核心默认引擎 + 1 个可选扩展 = 8 行。
pub fn component_specs() -> Vec<ComponentSpec> {
    let mut specs = core_component_specs();
    specs.extend(optional_extension_specs());
    specs
}

fn find_component_spec(id: &str) -> Option<ComponentSpec> {
    component_specs().into_iter().find(|spec| spec.id == id)
}

pub fn bin_dir() -> PathBuf {
    if let Some(custom) = std::env::var_os("USEFUL_TOOL_BIN_DIR") {
        return PathBuf::from(custom);
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("bin")))
        .unwrap_or_else(|| PathBuf::from("bin"))
}

fn current_exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// 把 `componentRoot` 解析成绝对目录：绝对路径原样使用，相对路径相对 exe 所在目录。
/// 空字符串回退默认值 `bin`。
fn normalize_component_root(component_root: &str, exe_dir: &Path) -> PathBuf {
    let trimmed = component_root.trim();
    let root = if trimmed.is_empty() { "bin" } else { trimmed };
    let candidate = PathBuf::from(root);
    if candidate.is_absolute() {
        candidate
    } else {
        exe_dir.join(candidate)
    }
}

pub fn component_root_dir(config: &AppConfig) -> PathBuf {
    normalize_component_root(&config.component_root, &current_exe_dir())
}

/// OpenList 上游 LICENSE 的落盘路径：`<componentRoot>/openlist/LICENSE`。
pub fn openlist_license_path(config: &AppConfig) -> PathBuf {
    component_root_dir(config).join("openlist").join("LICENSE")
}

fn strip_verbatim_prefix(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = path.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

/// 规范化后的展示路径字符串（canonicalize 后去掉 Windows verbatim 前缀）。
fn display_path(path: &Path) -> String {
    let normalized = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    strip_verbatim_prefix(&normalized.to_string_lossy())
}

/// 三级路径优先级，返回 (存在时 Some 的路径, source)。
///
/// 1. `config.componentPaths[id]` 的 trim 非空值：即使文件不存在也只报 `custom`，
///    不静默回落到托管路径；
/// 2. `<componentRoot>/<id>/<file_name>`（新版按 id 分目录）；
/// 3. `<componentRoot>/<file_name>`（旧版扁平布局的兼容回落）。
fn resolve_component_location(id: &str, config: &AppConfig) -> (Option<PathBuf>, &'static str) {
    if let Some(configured) = config.component_paths.get(id) {
        let trimmed = configured.trim();
        if !trimmed.is_empty() {
            let given = PathBuf::from(trimmed);
            let candidate = if given.is_absolute() {
                given
            } else {
                current_exe_dir().join(given)
            };
            return if candidate.is_file() {
                (Some(candidate), "custom")
            } else {
                (None, "custom")
            };
        }
    }
    let Some(spec) = find_component_spec(id) else {
        return (None, "missing");
    };
    let root = component_root_dir(config);
    let per_id = root.join(id).join(&spec.file_name);
    if per_id.is_file() {
        return (Some(per_id), "managed");
    }
    let legacy = root.join(&spec.file_name);
    if legacy.is_file() {
        return (Some(legacy), "managed");
    }
    (None, "missing")
}

/// 解析组件可用的可执行文件，并对其做真实版本探测。
///
/// 版本来源：探测成功 `version_source == "detected"`；探测失败按清单版本回退并
/// 标 `version_source == "none"`；未安装时 `version == None` / `version_source == "none"`。
pub fn resolve_component_binary(id: &str, config: &AppConfig) -> ResolvedComponent {
    let (candidate, source) = resolve_component_location(id, config);
    let Some(path) = candidate else {
        return ResolvedComponent {
            id: id.to_string(),
            path: None,
            installed: false,
            source: source.to_string(),
            version: None,
            version_source: "none".to_string(),
        };
    };
    let path_string = display_path(&path);
    match probe_component_version_cached_sync(id, &path, false) {
        Some(version) => ResolvedComponent {
            id: id.to_string(),
            path: Some(path_string),
            installed: true,
            source: source.to_string(),
            version: Some(version),
            version_source: "detected".to_string(),
        },
        None => ResolvedComponent {
            id: id.to_string(),
            path: Some(path_string),
            installed: true,
            source: source.to_string(),
            version: find_component_spec(id).map(|spec| spec.version),
            version_source: "none".to_string(),
        },
    }
}

/// Per-component version flag conventions.
fn version_probe_args(id: &str) -> &'static [&'static str] {
    match id {
        "mihomo" => &["-v"],
        "aria2c" => &["--version"],
        "ytdlp" => &["--version"],
        "ncmdump" => &["-v"],
        "ffmpeg" => &["-version"],
        "pandoc" => &["--version"],
        _ => &["--version"],
    }
}

/// 从版本输出（stdout + stderr 合并文本）里取第一段 semver 数字。
pub fn parse_version_output(text: &str) -> Option<String> {
    VERSION_PATTERN.find(text).map(|m| m.as_str().to_string())
}

fn version_command(path: &Path, id: &str) -> std::process::Command {
    let mut command = std::process::Command::new(path);
    command
        .args(version_probe_args(id))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    if let Some(parent) = path.parent() {
        command.current_dir(parent);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// 运行 `<binary> <version-flag>`，读取 stdout + stderr 的第一段 semver。
/// 超过 3 秒的探测会被 kill 并视为失败（异步等待通过 try_wait 轮询，不阻塞超过时限）。
fn detect_component_version(id: &str, path: &Path) -> Option<String> {
    let mut child = version_command(path, id).spawn().ok()?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_reader = stdout.map(|mut pipe| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });
    let stderr_reader = stderr.map(|mut pipe| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });

    let deadline = Instant::now() + VERSION_PROBE_TIMEOUT;
    let completed = loop {
        match child.try_wait() {
            Ok(Some(_)) => break true,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break false;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    if !completed {
        return None;
    }

    let out_bytes = stdout_reader
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let err_bytes = stderr_reader
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    let mut text = String::from_utf8_lossy(&out_bytes).into_owned();
    text.push('\n');
    text.push_str(&String::from_utf8_lossy(&err_bytes));
    parse_version_output(&text)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// 只做 `fs::metadata` + `canonicalize` 的轻量指纹；成功返回后才可能触发真实探测。
fn file_fingerprint(path: &Path) -> Option<FileFingerprint> {
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let modified_time_ms = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    Some(FileFingerprint {
        canonical_path: strip_verbatim_prefix(&canonical.to_string_lossy()),
        file_size: metadata.len(),
        modified_time_ms,
    })
}

fn version_cache_key(id: &str, fingerprint: &FileFingerprint) -> String {
    format!(
        "{id}\u{1f}{}\u{1f}{}\u{1f}{}",
        fingerprint.canonical_path, fingerprint.file_size, fingerprint.modified_time_ms
    )
}

/// `Some((None, checked_at))` 表示命中了“探测失败”的结果；`None` 表示没有缓存条目。
fn version_cache_lookup(key: &str) -> Option<(Option<String>, u64)> {
    VERSION_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(key)
        .map(|cached| (cached.version.clone(), cached.checked_at_ms))
}

fn version_cache_store(key: String, version: Option<String>) {
    let component_id = key
        .split(CACHE_KEY_SEPARATOR)
        .next()
        .unwrap_or_default()
        .to_string();
    let mut cache = VERSION_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let prefix = format!("{component_id}{CACHE_KEY_SEPARATOR}");
    // 同一组件只保留最新指纹，避免文件每次变化都累积过期条目。
    cache.retain(|existing, _| !existing.starts_with(&prefix));
    cache.insert(
        key,
        CachedVersion {
            version,
            checked_at_ms: now_ms(),
        },
    );
}

fn version_probe_lock_for(canonical_path: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut locks = VERSION_PROBE_LOCKS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    locks
        .entry(canonical_path.to_string())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

/// 清空版本缓存：`None` 全清；`Some(id)` 只清该组件的所有指纹条目。
///
/// 下载/更新完成后由下载路径调用；同时失效 `components_list` 的 TTL 快照。
pub fn invalidate_component_version_cache(id: Option<&str>) {
    {
        let mut cache = VERSION_CACHE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match id {
            Some(id) => {
                let prefix = format!("{id}{CACHE_KEY_SEPARATOR}");
                cache.retain(|key, _| !key.starts_with(&prefix));
            }
            None => cache.clear(),
        }
    }
    invalidate_component_list_cache();
}

/// 同步版缓存探测：给仍以同步接口调用 `resolve_component_binary` 的其他模块复用缓存。
fn probe_component_version_cached_sync(id: &str, path: &Path, force: bool) -> Option<String> {
    let fingerprint = file_fingerprint(path)?;
    let key = version_cache_key(id, &fingerprint);
    if !force {
        if let Some((version, _)) = version_cache_lookup(&key) {
            return version;
        }
    }
    let version = detect_component_version(id, path);
    version_cache_store(key, version.clone());
    version
}

/// 异步缓存探测：指纹计算与真实探测都在 blocking 线程池，单飞锁只按 canonical path 串行同路径请求。
async fn probe_version_with_cache<F>(
    id: String,
    path: PathBuf,
    force: bool,
    probe: F,
) -> Option<String>
where
    F: FnOnce(&str, &Path) -> Option<String> + Send + 'static,
{
    let fingerprint =
        match crate::async_util::run_blocking("components.version_fingerprint", move || {
            file_fingerprint(&path)
        })
        .await
        {
            Ok(Some(fingerprint)) => fingerprint,
            Ok(None) => return None,
            Err(_) => return None,
        };
    let key = version_cache_key(&id, &fingerprint);
    if !force {
        if let Some((version, _)) = version_cache_lookup(&key) {
            return version;
        }
    }

    let flight = version_probe_lock_for(&fingerprint.canonical_path);
    let _flight_guard = flight.lock().await;
    if !force {
        // 二次检查：等待同一路径探测的并发调用直接复用先完成的结果。
        if let Some((version, _)) = version_cache_lookup(&key) {
            return version;
        }
    }

    let probe_id = id.clone();
    let probe_path = PathBuf::from(&fingerprint.canonical_path);
    let version = match crate::async_util::run_blocking("components.version_probe", move || {
        probe(&probe_id, &probe_path)
    })
    .await
    {
        Ok(version) => version,
        Err(_) => None,
    };
    version_cache_store(key, version.clone());
    version
}

async fn probe_component_version_cached(id: String, path: PathBuf, force: bool) -> Option<String> {
    probe_version_with_cache(id, path, force, detect_component_version).await
}

fn download_error_snapshot(id: &str) -> Option<String> {
    DOWNLOAD_ERRORS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(id)
        .cloned()
}

fn clear_download_error(id: &str) {
    DOWNLOAD_ERRORS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(id);
}

fn record_download_error(id: &str, message: &str) {
    DOWNLOAD_ERRORS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(id.to_string(), message.to_string());
}

fn install_state_for(resolved: &ResolvedComponent) -> String {
    if !resolved.installed {
        "missing".to_string()
    } else if resolved.source == "custom" {
        "installed-local".to_string()
    } else {
        "installed".to_string()
    }
}

fn status_from_resolved(spec: &ComponentSpec, resolved: &ResolvedComponent) -> ComponentStatus {
    let size_bytes = resolved
        .path
        .as_deref()
        .and_then(|path| std::fs::metadata(path).ok())
        .map(|meta| meta.len());
    status_from_resolved_with_size(spec, resolved, size_bytes)
}

fn status_from_resolved_with_size(
    spec: &ComponentSpec,
    resolved: &ResolvedComponent,
    size_bytes: Option<u64>,
) -> ComponentStatus {
    let detected_version = if resolved.version_source == "detected" {
        resolved.version.clone()
    } else {
        None
    };
    ComponentStatus {
        id: spec.id.clone(),
        name: spec.name.clone(),
        version: spec.version.clone(),
        description: spec.description.clone(),
        kind: spec.kind.clone(),
        file_name: spec.file_name.clone(),
        size_mb: spec.size_mb,
        url: spec.url.clone(),
        installed: resolved.installed,
        path: resolved.path.clone(),
        size_bytes,
        sha256: spec.sha256.clone(),
        optional: spec.optional,
        license: spec.license.clone(),
        requires_plugin: spec.requires_plugin.clone(),
        isolated_process: spec.isolated_process,
        source: resolved.source.clone(),
        local_override: resolved.source == "custom",
        detected_version,
        version_source: resolved.version_source.clone(),
        install_state: install_state_for(resolved),
        download_error: download_error_snapshot(&spec.id),
    }
}

fn component_status_for_config(config: &AppConfig, id: &str) -> Option<ComponentStatus> {
    let spec = find_component_spec(id)?;
    let resolved = resolve_component_binary(id, config);
    Some(status_from_resolved(&spec, &resolved))
}

fn component_scan_cache_key(config: &AppConfig) -> String {
    let mut entries: Vec<(&String, &String)> = config.component_paths.iter().collect();
    entries.sort_by(|left, right| left.0.cmp(right.0));
    let mut key = config.component_root.clone();
    for (id, path) in entries {
        key.push(CACHE_KEY_SEPARATOR);
        key.push_str(id);
        key.push('=');
        key.push_str(path);
    }
    key
}

fn component_list_cache_lookup(key: &str) -> Option<Vec<ComponentStatus>> {
    let now = now_ms();
    let cache = COMPONENT_LIST_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let entry = cache.as_ref()?;
    if entry.key == key && now.saturating_sub(entry.generated_at_ms) < COMPONENT_LIST_CACHE_TTL_MS {
        Some(entry.statuses.clone())
    } else {
        None
    }
}

fn component_list_cache_store(key: String, statuses: Vec<ComponentStatus>) {
    let mut cache = COMPONENT_LIST_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *cache = Some(ComponentListCache {
        key,
        generated_at_ms: now_ms(),
        statuses,
    });
}

fn invalidate_component_list_cache() {
    let mut cache = COMPONENT_LIST_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *cache = None;
}

/// 用真实 `AppConfig` 的 `componentRoot` / `componentPaths` 扫描组件状态。
pub fn scan_with_config(config: &AppConfig) -> Vec<ComponentStatus> {
    component_specs()
        .into_iter()
        .map(|spec| {
            let resolved = resolve_component_binary(&spec.id, config);
            status_from_resolved(&spec, &resolved)
        })
        .collect()
}

struct PreparedComponent {
    spec: ComponentSpec,
    path: Option<PathBuf>,
    path_string: Option<String>,
    source: String,
    size_bytes: Option<u64>,
}

/// 异步扫描：路径解析 + 元数据在 blocking 线程池完成，已安装组件的版本探测用
/// `join_all` 并行执行；未安装组件不会进入探测队列。
async fn scan_with_config_async(
    config: AppConfig,
    force: bool,
) -> Result<Vec<ComponentStatus>, String> {
    let prepared = crate::async_util::run_blocking("components.scan_paths", move || {
        component_specs()
            .into_iter()
            .map(|spec| {
                let (path, source) = resolve_component_location(&spec.id, &config);
                let path_string = path.as_deref().map(display_path);
                let size_bytes = path
                    .as_deref()
                    .and_then(|candidate| std::fs::metadata(candidate).ok())
                    .map(|meta| meta.len());
                PreparedComponent {
                    spec,
                    path,
                    path_string,
                    source: source.to_string(),
                    size_bytes,
                }
            })
            .collect::<Vec<_>>()
    })
    .await?;

    let probes = prepared.iter().map(|component| {
        let id = component.spec.id.clone();
        let path = component.path.clone();
        async move {
            match path {
                Some(path) => probe_component_version_cached(id, path, force).await,
                None => None,
            }
        }
    });
    let detected_versions = join_all(probes).await;

    Ok(prepared
        .into_iter()
        .zip(detected_versions)
        .map(|(component, detected)| {
            let (version, version_source) = match (&component.path, detected) {
                (Some(_), Some(version)) => (Some(version), "detected"),
                (Some(_), None) => (Some(component.spec.version.clone()), "none"),
                (None, _) => (None, "none"),
            };
            let resolved = ResolvedComponent {
                id: component.spec.id.clone(),
                path: component.path_string.clone(),
                installed: component.path.is_some(),
                source: component.source.clone(),
                version,
                version_source: version_source.to_string(),
            };
            status_from_resolved_with_size(&component.spec, &resolved, component.size_bytes)
        })
        .collect())
}

/// 旧版扫描：只看一个扁平 `bin/` 目录，保留给旧测试和兼容调用。
pub fn scan_bin(dir: &Path) -> Vec<ComponentStatus> {
    component_specs()
        .into_iter()
        .map(|s| {
            let p = dir.join(&s.file_name);
            let meta = std::fs::metadata(&p).ok();
            let installed = meta.is_some();
            ComponentStatus {
                id: s.id,
                name: s.name,
                version: s.version,
                description: s.description,
                kind: s.kind,
                file_name: s.file_name,
                size_mb: s.size_mb,
                url: s.url,
                installed,
                path: meta.as_ref().map(|_| p.to_string_lossy().into_owned()),
                size_bytes: meta.map(|m| m.len()),
                sha256: s.sha256,
                optional: s.optional,
                license: s.license,
                requires_plugin: s.requires_plugin,
                isolated_process: s.isolated_process,
                source: if installed {
                    "managed".into()
                } else {
                    "missing".into()
                },
                local_override: false,
                detected_version: None,
                version_source: "none".into(),
                install_state: if installed {
                    "installed".into()
                } else {
                    "missing".into()
                },
                download_error: None,
            }
        })
        .collect()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn verify_checksum(id: &str, expected: Option<&str>, actual: &str) -> Result<(), String> {
    match expected {
        Some(expected) if !expected.eq_ignore_ascii_case(actual) => Err(format!(
            "checksum mismatch for {id}: expected {expected}, got {actual}"
        )),
        _ => Ok(()),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PackageKind {
    Zip,
    Gzip,
    Exe,
}

fn package_kind_for_url(url: &str) -> PackageKind {
    let path = url.split(|c| c == '?' || c == '#').next().unwrap_or(url);
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".zip") {
        PackageKind::Zip
    } else if lower.ends_with(".gz") {
        PackageKind::Gzip
    } else {
        PackageKind::Exe
    }
}

/// 从 zip 里挑一个可执行条目并写到 `staged`（.new 临时文件）。
/// 先用 `enclosed_name` 做 Zip Slip 校验，再优先精确文件名，其次任意 `*.exe`。
fn extract_zip_package(archive_path: &Path, staged: &Path, file_name: &str) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|e| format!("open zip: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("read zip: {e}"))?;

    let mut exact: Option<usize> = None;
    let mut any_exe: Option<usize> = None;
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|e| format!("read zip entry {index}: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(enclosed) = entry.enclosed_name() else {
            return Err(format!("unsafe zip entry path: {}", entry.name()));
        };
        let base = enclosed
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        if exact.is_none() && base.eq_ignore_ascii_case(file_name) {
            exact = Some(index);
        }
        if any_exe.is_none() && base.to_ascii_lowercase().ends_with(".exe") {
            any_exe = Some(index);
        }
    }

    let chosen = exact.or(any_exe).ok_or_else(|| {
        format!("zip archive contains no .exe entry (expected {file_name} or any *.exe)")
    })?;
    let mut entry = archive
        .by_index(chosen)
        .map_err(|e| format!("read zip entry {chosen}: {e}"))?;
    let mut out = File::create(staged).map_err(|e| format!("create staged file: {e}"))?;
    std::io::copy(&mut entry, &mut out).map_err(|e| format!("extract zip entry: {e}"))?;
    out.flush().map_err(|e| format!("flush staged file: {e}"))?;
    Ok(())
}

fn extract_gzip_package(archive_path: &Path, staged: &Path) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|e| format!("open gzip: {e}"))?;
    let mut decoder = flate2::read::GzDecoder::new(file);
    let mut out = File::create(staged).map_err(|e| format!("create staged file: {e}"))?;
    std::io::copy(&mut decoder, &mut out).map_err(|e| format!("extract gzip: {e}"))?;
    out.flush().map_err(|e| format!("flush staged file: {e}"))?;
    Ok(())
}

fn stage_downloaded_package(
    package_path: &Path,
    url: &str,
    staged: &Path,
    file_name: &str,
) -> Result<(), String> {
    match package_kind_for_url(url) {
        PackageKind::Zip => extract_zip_package(package_path, staged, file_name),
        PackageKind::Gzip => extract_gzip_package(package_path, staged),
        PackageKind::Exe => {
            std::fs::copy(package_path, staged).map_err(|e| format!("stage exe: {e}"))?;
            Ok(())
        }
    }
}

/// 把 `staged`（.new）原子改名到最终目标路径。
fn finalize_staged(staged: &Path, target: &Path) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create target dir: {e}"))?;
    }
    match std::fs::rename(staged, target) {
        Ok(()) => Ok(()),
        Err(first_err) => {
            if target.exists() {
                let _ = std::fs::remove_file(target);
                std::fs::rename(staged, target)
                    .map_err(|e| format!("activate {}: {e}", target.display()))
            } else {
                Err(format!("activate {}: {first_err}", target.display()))
            }
        }
    }
}

/// 把许可证文本原子写入 `path`：先写同目录 `<name>.tmp`，再 rename 替换目标。
fn save_license_file(path: &Path, content: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create license dir: {e}"))?;
    }
    let mut tmp_os = path.as_os_str().to_os_string();
    tmp_os.push(".tmp");
    let tmp = PathBuf::from(tmp_os);
    let write_result = (|| -> Result<(), String> {
        let mut file = File::create(&tmp).map_err(|e| format!("create license temp: {e}"))?;
        file.write_all(content)
            .map_err(|e| format!("write license temp: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("sync license temp: {e}"))?;
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    if let Err(err) = finalize_staged(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// 拉取 OpenList 上游 LICENSE，并原子写入 `<dir>/LICENSE`。
async fn fetch_openlist_license(client: &reqwest::Client, dir: &Path) -> Result<PathBuf, String> {
    let response = client
        .get(OPENLIST_LICENSE_URL)
        .timeout(OPENLIST_LICENSE_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("download openlist LICENSE: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "download openlist LICENSE: HTTP {}",
            response.status()
        ));
    }
    let content = response
        .bytes()
        .await
        .map_err(|e| format!("read openlist LICENSE: {e}"))?;
    let path = dir.join("LICENSE");
    save_license_file(&path, &content)?;
    Ok(path)
}

fn percent_complete(downloaded: u64, total: u64) -> f64 {
    if total == 0 {
        0.0
    } else {
        ((downloaded as f64 / total as f64) * 100.0).min(100.0)
    }
}

fn transfer_metrics(downloaded: u64, total: u64, elapsed: Duration) -> (f64, u64) {
    let seconds = elapsed.as_secs_f64();
    if downloaded == 0 || seconds <= 0.0 {
        return (0.0, 0);
    }
    let speed = downloaded as f64 / seconds;
    let eta = if total > downloaded && speed > 0.0 {
        ((total - downloaded) as f64 / speed).ceil() as u64
    } else {
        0
    };
    (speed, eta)
}

fn progress_payload(
    id: &str,
    phase: &str,
    downloaded: u64,
    total: u64,
    speed_bps: f64,
    eta_sec: u64,
    message: Option<&str>,
) -> serde_json::Value {
    let mut payload = serde_json::json!({
        "id": id,
        "phase": phase,
        "downloaded": downloaded,
        "total": total,
        "percent": percent_complete(downloaded, total),
        "speedBps": speed_bps,
        "etaSec": eta_sec,
    });
    if let Some(message) = message {
        payload["message"] = serde_json::Value::String(message.to_string());
    }
    payload
}

fn emit_progress(
    app: &AppHandle,
    id: &str,
    phase: &str,
    downloaded: u64,
    total: u64,
    speed_bps: f64,
    eta_sec: u64,
    message: Option<&str>,
) {
    let payload = progress_payload(id, phase, downloaded, total, speed_bps, eta_sec, message);
    let _ = app.emit(COMPONENT_EVENT, payload);
}

/// 若 127.0.0.1:<mixed_port> TCP 可连，则建一个走该 Mihomo 混合端口的客户端；否则直连。
async fn build_download_client(config: &AppConfig) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .user_agent(format!("UsefulTool/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20));
    let port = config.engine_settings.mihomo.mixed_port;
    if port != 0 {
        let address = std::net::SocketAddr::from(([127, 0, 0, 1], port));
        let probe = tokio::time::timeout(
            Duration::from_millis(300),
            tokio::net::TcpStream::connect(address),
        )
        .await;
        if let Ok(Ok(_stream)) = probe {
            let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))
                .map_err(|e| format!("mihomo proxy: {e}"))?;
            builder = builder.proxy(proxy);
        }
    }
    builder
        .build()
        .map_err(|e| format!("build http client: {e}"))
}

async fn fetch_component_package(
    app: &AppHandle,
    client: &reqwest::Client,
    spec: &ComponentSpec,
    part: &Path,
    cancel: &AtomicBool,
) -> Result<(String, u64, u64), String> {
    let response = client
        .get(&spec.url)
        .send()
        .await
        .map_err(|e| format!("download {}: {e}", spec.id))?;
    if !response.status().is_success() {
        return Err(format!("download {}: HTTP {}", spec.id, response.status()));
    }
    let total = response.content_length().unwrap_or(0);
    let mut file = File::create(part).map_err(|e| format!("create part file: {e}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let started = Instant::now();
    emit_progress(
        app,
        &spec.id,
        "downloading",
        0,
        total,
        0.0,
        0,
        Some("开始下载"),
    );
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        if is_cancelled(cancel) {
            drop(file);
            let _ = std::fs::remove_file(part);
            return Err(format!("E_CANCELLED: {} 下载已取消", spec.id));
        }
        let chunk = chunk.map_err(|e| format!("stream {}: {e}", spec.id))?;
        hasher.update(&chunk);
        file.write_all(&chunk)
            .map_err(|e| format!("write {}: {e}", spec.id))?;
        downloaded += chunk.len() as u64;
        let (speed, eta) = transfer_metrics(downloaded, total, started.elapsed());
        emit_progress(
            app,
            &spec.id,
            "downloading",
            downloaded,
            total,
            speed,
            eta,
            None,
        );
    }
    file.flush()
        .map_err(|e| format!("flush {}: {e}", spec.id))?;
    drop(file);
    if is_cancelled(cancel) {
        let _ = std::fs::remove_file(part);
        return Err(format!("E_CANCELLED: {} 下载已取消", spec.id));
    }
    let actual: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    emit_progress(
        app,
        &spec.id,
        "verifying",
        downloaded,
        total,
        0.0,
        0,
        Some("校验 SHA-256"),
    );
    if let Err(err) = verify_checksum(&spec.id, spec.sha256.as_deref(), &actual) {
        let _ = std::fs::remove_file(part);
        return Err(err);
    }
    Ok((actual, downloaded, total))
}

async fn download_component(
    app: &AppHandle,
    config: &AppConfig,
    id: &str,
    force: bool,
) -> Result<ComponentStatus, String> {
    let spec = find_component_spec(id).ok_or_else(|| format!("unknown component: {id}"))?;
    {
        let mut guard = DOWNLOADING
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !guard.insert(id.to_string()) {
            return Err(format!(
                "E_DOWNLOAD_IN_PROGRESS: {id} 正在下载中，请等待当前任务完成"
            ));
        }
    }
    let _downloading_guard = DownloadingGuard { id: id.to_string() };
    let current = {
        let resolve_id = id.to_string();
        let resolve_config = config.clone();
        crate::async_util::run_blocking("components.download_resolve", move || {
            resolve_component_binary(&resolve_id, &resolve_config)
        })
        .await
        .map_err(|err| format!("resolve {id}: {err}"))?
    };
    if current.installed && !force {
        return Ok(status_from_resolved(&spec, &current));
    }
    if current.source == "custom" {
        if current.installed {
            return Err(format!(
                "E_CUSTOM_PATH: {id} 使用本机路径覆盖，更新请手动替换该文件或先恢复托管路径"
            ));
        }
        let raw = config
            .component_paths
            .get(id)
            .map(String::as_str)
            .unwrap_or("");
        return Err(format!(
            "custom component path for {id} does not exist: {}",
            raw.trim()
        ));
    }

    let root = component_root_dir(config);
    let dir = root.join(id);
    let cache_dir = dir.join("cache");
    let part = cache_dir.join(format!("{}.part", spec.file_name));
    let staged = dir.join(format!("{}.new", spec.file_name));
    let target = dir.join(&spec.file_name);

    if let Err(err) = std::fs::create_dir_all(&cache_dir) {
        return Err(format!("create component dir: {err}"));
    }
    let cancel = Arc::new(AtomicBool::new(false));
    DOWNLOAD_CANCELS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(id.to_string(), cancel.clone());
    let _cancel_guard = CancelGuard { id: id.to_string() };

    let outcome: Result<(reqwest::Client, String, u64, u64), String> = async {
        let client = build_download_client(config).await?;
        let (actual, downloaded, total) =
            fetch_component_package(app, &client, &spec, &part, &cancel).await?;
        if is_cancelled(&cancel) {
            return Err(format!("E_CANCELLED: {} 下载已取消", spec.id));
        }
        emit_progress(
            app,
            &spec.id,
            "extracting",
            downloaded,
            total,
            0.0,
            0,
            Some("解包组件"),
        );
        stage_downloaded_package(&part, &spec.url, &staged, &spec.file_name)
            .map_err(|e| format!("extract {id}: {e}"))?;
        finalize_staged(&staged, &target)?;
        Ok((client, actual, downloaded, total))
    }
    .await;

    let _ = std::fs::remove_dir_all(&cache_dir);

    let (client, actual, downloaded, total) = match outcome {
        Ok(values) => values,
        Err(err) => {
            let _ = std::fs::remove_file(&staged);
            return Err(err);
        }
    };

    let final_size = std::fs::metadata(&target)
        .map(|meta| meta.len())
        .unwrap_or(total);
    if id == "openlist" {
        match fetch_openlist_license(&client, &dir).await {
            Ok(license_path) => crate::logger::log_with_app(
                app,
                "INFO",
                "components",
                &format!("openlist LICENSE 已保存 · {}", license_path.display()),
            ),
            Err(err) => crate::logger::log_with_app(
                app,
                "WARN",
                "components",
                &format!(
                    "openlist.exe 已安装，但 LICENSE 拉取/保存失败（未回滚 exe，许可证缺失）: {err}"
                ),
            ),
        };
    }
    emit_progress(
        app,
        &spec.id,
        "done",
        final_size,
        final_size,
        0.0,
        0,
        Some("下载完成"),
    );
    crate::logger::log_with_app(
        app,
        "INFO",
        "components",
        &format!("{id} 下载完成 · {downloaded} bytes · sha256 {actual}"),
    );
    invalidate_component_version_cache(Some(id));
    let status = {
        let status_id = id.to_string();
        let status_config = config.clone();
        crate::async_util::run_blocking("components.download_status", move || {
            component_status_for_config(&status_config, &status_id)
        })
        .await
        .map_err(|err| format!("download {id}: {err}"))?
    };
    status.ok_or_else(|| format!("download {id}: component disappeared from catalogue"))
}

#[tauri::command]
pub async fn components_list(
    state: tauri::State<'_, crate::app_state::AppState>,
) -> Result<Vec<ComponentStatus>, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let cache_key = component_scan_cache_key(&config);
    if let Some(cached) = component_list_cache_lookup(&cache_key) {
        return Ok(cached);
    }
    let _flight = COMPONENT_LIST_SCAN_LOCK.lock().await;
    if let Some(cached) = component_list_cache_lookup(&cache_key) {
        return Ok(cached);
    }
    let statuses = scan_with_config_async(config, false).await?;
    component_list_cache_store(cache_key, statuses.clone());
    Ok(statuses)
}

#[tauri::command]
pub async fn components_resolve(
    state: tauri::State<'_, crate::app_state::AppState>,
    id: String,
) -> Result<ResolvedComponent, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    crate::async_util::run_blocking("components.resolve", move || {
        resolve_component_binary(&id, &config)
    })
    .await
}

#[tauri::command]
pub async fn components_check_versions(
    state: tauri::State<'_, crate::app_state::AppState>,
    force: Option<bool>,
) -> Result<Vec<ComponentStatus>, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let force = force.unwrap_or(false);
    let cache_key = component_scan_cache_key(&config);
    if force {
        invalidate_component_version_cache(None);
    } else if let Some(cached) = component_list_cache_lookup(&cache_key) {
        return Ok(cached);
    }
    let _flight = COMPONENT_LIST_SCAN_LOCK.lock().await;
    if !force {
        if let Some(cached) = component_list_cache_lookup(&cache_key) {
            return Ok(cached);
        }
    }
    let statuses = scan_with_config_async(config, force).await?;
    component_list_cache_store(cache_key, statuses.clone());
    Ok(statuses)
}

/// Streaming download into `<componentRoot>/<id>/<file>.part`, hashing every chunk,
/// verifying SHA-256, unpacking .zip/.gz/bare exe to `<file>.new` and atomically
/// renaming to the final target. Emits `useful-tool://component-progress` throughout.
#[tauri::command]
pub async fn components_download(
    app: AppHandle,
    state: tauri::State<'_, crate::app_state::AppState>,
    id: String,
    force: Option<bool>,
) -> Result<ComponentStatus, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    clear_download_error(&id);
    match download_component(&app, &config, &id, force.unwrap_or(false)).await {
        Ok(status) => Ok(status),
        Err(err) => {
            if err.starts_with("E_CANCELLED") {
                emit_progress(&app, &id, "error", 0, 0, 0.0, 0, Some("下载已取消"));
                crate::logger::log_with_app(&app, "INFO", "components", &err);
                return Err(err);
            }
            record_download_error(&id, &err);
            emit_progress(&app, &id, "error", 0, 0, 0.0, 0, Some(&err));
            crate::logger::log_with_app(&app, "ERROR", "components", &err);
            Err(err)
        }
    }
}

/// 取消进行中的组件下载（流式循环在下个分片返回 E_CANCELLED 并清理 .part）。
#[tauri::command]
pub fn components_cancel_download(id: String) -> bool {
    request_download_cancel(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    /// 版本缓存是进程级全局状态；缓存相关测试串行执行，避免互相清空缓存。
    static CACHE_TEST_LOCK: Lazy<tokio::sync::Mutex<()>> =
        Lazy::new(|| tokio::sync::Mutex::new(()));

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "useful-tool-components-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, data) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn catalogue_has_seven_unique_components() {
        let core = core_component_specs();
        assert_eq!(core.len(), 7);
        assert_eq!(core_component_ids().len(), 7);
        let cat = component_specs();
        assert_eq!(cat.len(), 8);
        let mut ids: Vec<_> = core.iter().map(|c| c.id.as_str()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 7);
        assert!(core.iter().any(|c| c.id == "ffmpeg" && c.kind == "heavy"));
        assert!(core.iter().all(|c| !c.optional));
        assert!(!core.iter().any(|c| c.id == "translucenttb"));
        assert_eq!(cat.iter().filter(|c| !c.optional).count(), 7);

        let ext = cat
            .last()
            .expect("optional extension is the last catalogue row");
        assert_eq!(ext.id, "translucenttb");
        assert_eq!(ext.name, "TranslucentTB");
        assert_eq!(ext.kind, "extension");
        assert_eq!(ext.file_name, "TranslucentTB.exe");
        assert!(ext.optional);
        assert_eq!(ext.license.as_deref(), Some("GPL-3.0"));
        assert_eq!(ext.requires_plugin.as_deref(), Some("useful.translucenttb"));
        assert!(ext.isolated_process);
        assert!(ext.description.contains("GPL-3.0"));
        assert!(ext.description.contains("独立进程隔离"));
        assert!(ext.description.contains("仅对应插件启用时生效"));
    }

    #[test]
    fn catalogue_pins_official_release_urls_and_sha256() {
        let specs = core_component_specs();
        let find = |id: &str| specs.iter().find(|spec| spec.id == id).unwrap();

        assert_eq!(find("mihomo").version, "1.19.36");
        assert_eq!(
            find("mihomo").url,
            "https://github.com/MetaCubeX/mihomo/releases/download/v1.19.36/mihomo-windows-amd64-v1.19.36.zip"
        );
        assert_eq!(
            find("mihomo").sha256.as_deref(),
            Some("be7d4d65be38412824e1e2b0a416ca05ddacaaf74153756b4f0b7285c678cde7")
        );
        assert_eq!(
            find("aria2c").sha256.as_deref(),
            Some("67d015301eef0b612191212d564c5bb0a14b5b9c4796b76454276a4d28d9b288")
        );
        assert!(find("aria2c")
            .url
            .ends_with("aria2-1.37.0-win-64bit-build1.zip"));
        assert_eq!(find("ytdlp").version, "2026.12.12");
        assert_eq!(
            find("ytdlp").sha256.as_deref(),
            Some("4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6")
        );
        assert_eq!(find("ncmdump").version, "2.0.1");
        assert_eq!(
            find("ncmdump").sha256.as_deref(),
            Some("f1fb90a3a8e2edec3a913f40ea8085e6111a390be18fd6d0182a0ac394fcc858")
        );
        assert_eq!(
            find("ffmpeg").sha256.as_deref(),
            Some("c96332ba0de89a3e4a3d20c1f0a66a8912d681d0f85a2ea3d7faaefdb1520685")
        );
        assert_eq!(find("pandoc").version, "3.15");
        assert_eq!(find("pandoc").size_mb, 44.1);
        assert_eq!(
            find("pandoc").url,
            "https://github.com/jgm/pandoc/releases/download/3.15/pandoc-3.15-windows-x86_64.zip"
        );
        assert_eq!(
            find("pandoc").sha256.as_deref(),
            Some("e2a4ef90759932b574f4e4afcf624b7f8b9b14cbba8744e86266a9096d351247")
        );
        assert_eq!(find("openlist").version, "4.2.10");
        assert_eq!(find("openlist").size_mb, 57.2);
        assert_eq!(
            find("openlist").url,
            "https://github.com/OpenListTeam/OpenList/releases/download/v4.2.10/openlist-windows-amd64.zip"
        );
        assert_eq!(
            find("openlist").sha256.as_deref(),
            Some("e5317fb186a541558421ffebd4b0b9579d0292f9e884025f0b85994bbf6c7c81")
        );
    }

    #[test]
    fn scan_marks_optional_extension_status_flags() {
        let dir = std::env::temp_dir().join(format!("useful-tool-bin-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = scan_bin(&dir);
        assert_eq!(out.len(), 8);
        let ext = out.iter().find(|c| c.id == "translucenttb").unwrap();
        assert!(ext.optional);
        assert_eq!(ext.kind, "extension");
        assert_eq!(ext.license.as_deref(), Some("GPL-3.0"));
        assert_eq!(ext.requires_plugin.as_deref(), Some("useful.translucenttb"));
        assert!(ext.isolated_process);
        assert!(!ext.installed);
        assert_eq!(out.iter().filter(|c| !c.optional).count(), 7);

        std::fs::write(dir.join("TranslucentTB.exe"), b"stub").unwrap();
        let out = scan_bin(&dir);
        let ext = out.iter().find(|c| c.id == "translucenttb").unwrap();
        assert!(ext.installed);
        assert_eq!(ext.size_bytes, Some(4));
        assert!(out.iter().filter(|c| !c.optional).all(|c| !c.installed));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn extension_status_serializes_camel_case_flags() {
        let out = scan_bin(&std::env::temp_dir());
        let ext = out.iter().find(|c| c.id == "translucenttb").unwrap();
        let json = serde_json::to_value(ext).unwrap();
        assert_eq!(json["optional"], true);
        assert_eq!(json["license"], "GPL-3.0");
        assert_eq!(json["requiresPlugin"], "useful.translucenttb");
        assert_eq!(json["isolatedProcess"], true);
    }

    #[test]
    fn sha256_known_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn scan_detects_file_in_bin() {
        let dir = std::env::temp_dir().join(format!("useful-tool-bin-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("mihomo.exe"), b"stub").unwrap();
        let out = scan_bin(&dir);
        let mihomo = out.iter().find(|c| c.id == "mihomo").unwrap();
        assert!(mihomo.installed);
        assert_eq!(mihomo.size_bytes, Some(4));
        assert!(out.iter().find(|c| c.id == "ffmpeg").unwrap().installed == false);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn resolved_component_serializes_camel_case_fields() {
        let resolved = ResolvedComponent {
            id: "mihomo".into(),
            path: Some("C:\\bin\\mihomo.exe".into()),
            installed: true,
            source: "custom".into(),
            version: Some("1.19.36".into()),
            version_source: "detected".into(),
        };
        let json = serde_json::to_value(&resolved).unwrap();
        assert_eq!(json["id"], "mihomo");
        assert_eq!(json["installed"], true);
        assert_eq!(json["source"], "custom");
        assert_eq!(json["versionSource"], "detected");
        assert!(json.get("version_source").is_none());
    }

    #[test]
    fn path_resolution_prefers_custom_override_over_managed() {
        let root = temp_dir("path-custom");
        let nested = root.join("mihomo").join("mihomo.exe");
        let custom = root.join("my-mihomo.exe");
        std::fs::create_dir_all(nested.parent().unwrap()).unwrap();
        std::fs::write(&nested, b"managed").unwrap();
        std::fs::write(&custom, b"custom").unwrap();

        let mut config = AppConfig::default();
        config.component_root = root.to_string_lossy().into_owned();

        let (managed_path, managed_source) = resolve_component_location("mihomo", &config);
        assert_eq!(managed_source, "managed");
        assert_eq!(managed_path.as_deref(), Some(nested.as_path()));

        config
            .component_paths
            .insert("mihomo".into(), format!("  {}  ", custom.to_string_lossy()));
        let (custom_path, custom_source) = resolve_component_location("mihomo", &config);
        assert_eq!(custom_source, "custom");
        assert_eq!(custom_path.as_deref(), Some(custom.as_path()));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn missing_custom_path_does_not_fall_back_to_managed() {
        let root = temp_dir("path-missing-custom");
        let nested = root.join("mihomo").join("mihomo.exe");
        std::fs::create_dir_all(nested.parent().unwrap()).unwrap();
        std::fs::write(&nested, b"managed").unwrap();

        let mut config = AppConfig::default();
        config.component_root = root.to_string_lossy().into_owned();
        config.component_paths.insert(
            "mihomo".into(),
            root.join("does-not-exist.exe")
                .to_string_lossy()
                .into_owned(),
        );

        let (path, source) = resolve_component_location("mihomo", &config);
        assert!(path.is_none());
        assert_eq!(source, "custom");

        let resolved = resolve_component_binary("mihomo", &config);
        assert!(!resolved.installed);
        assert_eq!(resolved.source, "custom");
        assert_eq!(resolved.path, None);
        assert_eq!(resolved.version, None);
        assert_eq!(resolved.version_source, "none");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn blank_custom_path_falls_back_to_managed() {
        let root = temp_dir("path-blank-custom");
        let nested = root.join("mihomo").join("mihomo.exe");
        std::fs::create_dir_all(nested.parent().unwrap()).unwrap();
        std::fs::write(&nested, b"managed").unwrap();

        let mut config = AppConfig::default();
        config.component_root = root.to_string_lossy().into_owned();
        config.component_paths.insert("mihomo".into(), "   ".into());
        let (path, source) = resolve_component_location("mihomo", &config);
        assert_eq!(source, "managed");
        assert_eq!(path.as_deref(), Some(nested.as_path()));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn path_resolution_prefers_id_directory_over_legacy_root() {
        let root = temp_dir("path-layout");
        let nested = root.join("mihomo").join("mihomo.exe");
        let legacy = root.join("mihomo.exe");
        std::fs::create_dir_all(nested.parent().unwrap()).unwrap();
        std::fs::write(&nested, b"nested").unwrap();
        std::fs::write(&legacy, b"legacy").unwrap();

        let mut config = AppConfig::default();
        config.component_root = root.to_string_lossy().into_owned();
        let (path, source) = resolve_component_location("mihomo", &config);
        assert_eq!(source, "managed");
        assert_eq!(path.as_deref(), Some(nested.as_path()));

        std::fs::remove_file(&nested).unwrap();
        let (path, source) = resolve_component_location("mihomo", &config);
        assert_eq!(source, "managed");
        assert_eq!(path.as_deref(), Some(legacy.as_path()));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn relative_component_root_resolves_against_exe_dir() {
        let exe_dir = Path::new("C:\\Program Files\\UsefulTool");
        assert_eq!(
            normalize_component_root("bin", exe_dir),
            PathBuf::from("C:\\Program Files\\UsefulTool\\bin")
        );
        assert_eq!(
            normalize_component_root("  ", exe_dir),
            PathBuf::from("C:\\Program Files\\UsefulTool\\bin")
        );
        assert_eq!(
            normalize_component_root("D:\\UsefulTool\\bin", exe_dir),
            PathBuf::from("D:\\UsefulTool\\bin")
        );
    }

    #[test]
    fn parse_version_output_reads_mihomo_multiline_output() {
        let sample = "Mihomo Meta v1.19.36 windows amd64 with go1.26.12 Thu Dec 24 13:34:34 UTC 2026\nUse tags: with_gvisor\n";
        assert_eq!(parse_version_output(sample).as_deref(), Some("1.19.36"));
    }

    #[test]
    fn parse_version_output_reads_aria2_version_line() {
        let sample = "aria2 version 1.37.0\nCopyright (C) 2006, 2019 Tatsuhiro Tsujikawa\n";
        assert_eq!(parse_version_output(sample).as_deref(), Some("1.37.0"));
    }

    #[test]
    fn parse_version_output_returns_none_without_semver() {
        assert_eq!(parse_version_output("no version here"), None);
        assert_eq!(parse_version_output("version 1.2"), None);
    }

    #[test]
    fn version_probe_args_match_component_conventions() {
        assert_eq!(version_probe_args("mihomo"), &["-v"][..]);
        assert_eq!(version_probe_args("aria2c"), &["--version"][..]);
        assert_eq!(version_probe_args("ytdlp"), &["--version"][..]);
        assert_eq!(version_probe_args("ncmdump"), &["-v"][..]);
        assert_eq!(version_probe_args("ffmpeg"), &["-version"][..]);
        assert_eq!(version_probe_args("pandoc"), &["--version"][..]);
    }

    #[test]
    fn checksum_verification_accepts_match_and_rejects_mismatch() {
        let actual = sha256_hex(b"abc");
        assert!(verify_checksum("mihomo", Some(&actual), &actual).is_ok());
        assert!(verify_checksum("mihomo", Some(&actual.to_ascii_uppercase()), &actual).is_ok());
        assert!(verify_checksum("mihomo", None, &actual).is_ok());
        let err = verify_checksum("mihomo", Some("deadbeef"), &actual).unwrap_err();
        assert!(err.contains("checksum mismatch"));
        assert!(err.contains("mihomo"));
    }

    #[test]
    fn gzip_unpack_writes_staged_file() {
        let dir = temp_dir("gzip");
        let archive = dir.join("payload.gz");
        let staged = dir.join("target.exe.new");
        let file = File::create(&archive).unwrap();
        let mut encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        encoder.write_all(b"gzip-payload").unwrap();
        encoder.finish().unwrap();

        extract_gzip_package(&archive, &staged).unwrap();
        assert_eq!(std::fs::read(&staged).unwrap(), b"gzip-payload");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn zip_unpack_finds_nested_exe_entry() {
        let dir = temp_dir("zip-nested");
        let archive = dir.join("payload.zip");
        let staged = dir.join("mihomo.exe.new");
        write_zip(
            &archive,
            &[
                ("mihomo-1.19.36/README.txt", b"readme"),
                ("mihomo-1.19.36/mihomo-windows-amd64.exe", b"zip-exe"),
            ],
        );

        extract_zip_package(&archive, &staged, "mihomo.exe").unwrap();
        assert_eq!(std::fs::read(&staged).unwrap(), b"zip-exe");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn zip_unpack_prefers_exact_file_name() {
        let dir = temp_dir("zip-exact");
        let archive = dir.join("payload.zip");
        let staged = dir.join("ncmdump.exe.new");
        write_zip(
            &archive,
            &[("pkg/other.exe", b"other"), ("pkg/ncmdump.exe", b"exact")],
        );

        extract_zip_package(&archive, &staged, "ncmdump.exe").unwrap();
        assert_eq!(std::fs::read(&staged).unwrap(), b"exact");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn zip_unpack_handles_openlist_and_pandoc_release_layouts() {
        let dir = temp_dir("zip-openlist-pandoc");

        let openlist_archive = dir.join("openlist-windows-amd64.zip");
        let openlist_staged = dir.join("openlist.exe.new");
        write_zip(
            &openlist_archive,
            &[
                ("LICENSE", b"license-text"),
                ("openlist.exe", b"openlist-bin"),
            ],
        );
        extract_zip_package(&openlist_archive, &openlist_staged, "openlist.exe").unwrap();
        assert_eq!(std::fs::read(&openlist_staged).unwrap(), b"openlist-bin");

        let pandoc_archive = dir.join("pandoc-3.15-windows-x86_64.zip");
        let pandoc_staged = dir.join("pandoc.exe.new");
        write_zip(
            &pandoc_archive,
            &[
                ("pandoc-3.15/pandoc-lua.exe", b"pandoc-lua-bin"),
                ("pandoc-3.15/pandoc.exe", b"pandoc-bin"),
            ],
        );
        extract_zip_package(&pandoc_archive, &pandoc_staged, "pandoc.exe").unwrap();
        assert_eq!(std::fs::read(&pandoc_staged).unwrap(), b"pandoc-bin");

        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn zip_without_exe_reports_clear_error() {
        let dir = temp_dir("zip-no-exe");
        let archive = dir.join("payload.zip");
        let staged = dir.join("out.new");
        write_zip(&archive, &[("README.txt", b"just text")]);

        let err = extract_zip_package(&archive, &staged, "mihomo.exe").unwrap_err();
        assert!(err.contains("no .exe entry"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn zip_slip_entry_path_is_rejected() {
        let dir = temp_dir("zip-slip");
        let archive = dir.join("payload.zip");
        let staged = dir.join("out.new");
        write_zip(&archive, &[("../evil.exe", b"evil")]);

        let err = extract_zip_package(&archive, &staged, "mihomo.exe").unwrap_err();
        assert!(err.contains("unsafe zip entry path"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn finalize_staged_replaces_target_atomically() {
        let dir = temp_dir("atomic");
        let target = dir.join("mihomo.exe");
        let staged = dir.join("mihomo.exe.new");
        std::fs::write(&target, b"old").unwrap();
        std::fs::write(&staged, b"new").unwrap();

        finalize_staged(&staged, &target).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        assert!(!staged.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn save_license_file_writes_content_atomically() {
        let dir = temp_dir("license-atomic");
        let path = dir.join("LICENSE");
        std::fs::write(&path, b"old license").unwrap();

        save_license_file(&path, b"OpenList License\n").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"OpenList License\n");
        assert!(!dir.join("LICENSE.tmp").exists());

        let fresh = dir.join("openlist").join("LICENSE");
        save_license_file(&fresh, b"fresh license").unwrap();
        assert_eq!(std::fs::read(&fresh).unwrap(), b"fresh license");
        assert!(!fresh.with_file_name("LICENSE.tmp").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn openlist_license_path_targets_component_root_openlist_license() {
        let root = temp_dir("openlist-license-path");
        let mut config = AppConfig::default();
        config.component_root = root.to_string_lossy().into_owned();
        assert_eq!(
            openlist_license_path(&config),
            root.join("openlist").join("LICENSE")
        );
        assert_eq!(
            OPENLIST_LICENSE_URL,
            "https://raw.githubusercontent.com/OpenListTeam/OpenList/v4.2.10/LICENSE"
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn package_kind_detects_zip_gzip_and_bare_exe() {
        assert_eq!(
            package_kind_for_url("https://x/releases/a.zip?download=1"),
            PackageKind::Zip
        );
        assert_eq!(
            package_kind_for_url("https://x/releases/a.gz"),
            PackageKind::Gzip
        );
        assert_eq!(
            package_kind_for_url("https://x/releases/yt-dlp.exe"),
            PackageKind::Exe
        );
    }

    #[test]
    fn progress_payload_contains_required_fields() {
        let payload = progress_payload("mihomo", "downloading", 50, 200, 1234.5, 3, Some("go"));
        assert_eq!(payload["id"], "mihomo");
        assert_eq!(payload["phase"], "downloading");
        assert_eq!(payload["downloaded"], 50);
        assert_eq!(payload["total"], 200);
        assert_eq!(payload["percent"].as_f64().unwrap(), 25.0);
        assert_eq!(payload["speedBps"].as_f64().unwrap(), 1234.5);
        assert_eq!(payload["etaSec"], 3);
        assert_eq!(payload["message"], "go");

        let quiet = progress_payload("mihomo", "done", 200, 200, 0.0, 0, None);
        assert_eq!(quiet["percent"].as_f64().unwrap(), 100.0);
        assert!(quiet.get("message").is_none());
    }

    #[test]
    fn status_from_resolved_marks_local_override_and_install_state() {
        let spec = find_component_spec("mihomo").unwrap();
        let resolved = ResolvedComponent {
            id: "mihomo".into(),
            path: None,
            installed: true,
            source: "custom".into(),
            version: Some("1.19.36".into()),
            version_source: "detected".into(),
        };
        let status = status_from_resolved(&spec, &resolved);
        assert_eq!(status.source, "custom");
        assert!(status.local_override);
        assert_eq!(status.install_state, "installed-local");
        assert_eq!(status.detected_version.as_deref(), Some("1.19.36"));
        assert_eq!(status.version_source, "detected");

        let missing = ResolvedComponent {
            id: "mihomo".into(),
            path: None,
            installed: false,
            source: "missing".into(),
            version: None,
            version_source: "none".into(),
        };
        let status = status_from_resolved(&spec, &missing);
        assert_eq!(status.install_state, "missing");
        assert!(!status.local_override);
        assert_eq!(status.detected_version, None);

        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["detectedVersion"], serde_json::Value::Null);
        assert_eq!(json["versionSource"], "none");
        assert_eq!(json["installState"], "missing");
        assert_eq!(json["localOverride"], false);
        assert_eq!(json["downloadError"], serde_json::Value::Null);
    }

    #[test]
    fn scan_with_config_reports_missing_components_without_installed_state() {
        let root = temp_dir("scan-config");
        let mut config = AppConfig::default();
        config.component_root = root.to_string_lossy().into_owned();
        let out = scan_with_config(&config);
        assert_eq!(out.len(), 8);
        for status in &out {
            assert!(!status.installed);
            assert_eq!(status.source, "missing");
            assert_eq!(status.install_state, "missing");
            assert_eq!(status.version_source, "none");
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn version_cache_hit_skips_probe_when_file_unchanged() {
        let _serial = CACHE_TEST_LOCK.lock().await;
        let dir = temp_dir("version-cache-hit");
        let file = dir.join("mihomo.exe");
        std::fs::write(&file, b"binary-v1").unwrap();
        let calls = Arc::new(AtomicUsize::new(0));

        let first = {
            let calls = Arc::clone(&calls);
            probe_version_with_cache("mihomo".into(), file.clone(), false, move |_id, _path| {
                calls.fetch_add(1, Ordering::SeqCst);
                Some("1.19.36".into())
            })
            .await
        };
        assert_eq!(first.as_deref(), Some("1.19.36"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        let cache_key = {
            let fingerprint = file_fingerprint(&file).unwrap();
            version_cache_key("mihomo", &fingerprint)
        };
        let (cached_version, checked_at_ms) =
            version_cache_lookup(&cache_key).expect("cache entry");
        assert_eq!(cached_version.as_deref(), Some("1.19.36"));
        assert!(checked_at_ms > 0);

        let second = {
            let calls = Arc::clone(&calls);
            probe_version_with_cache("mihomo".into(), file.clone(), false, move |_id, _path| {
                calls.fetch_add(1, Ordering::SeqCst);
                Some("9.9.9".into())
            })
            .await
        };
        assert_eq!(second.as_deref(), Some("1.19.36"));
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "metadata 未变化时第二次探测必须命中缓存，不得再次执行 probe"
        );

        let forced = {
            let calls = Arc::clone(&calls);
            probe_version_with_cache("mihomo".into(), file.clone(), true, move |_id, _path| {
                calls.fetch_add(1, Ordering::SeqCst);
                Some("7.7.7".into())
            })
            .await
        };
        assert_eq!(forced.as_deref(), Some("7.7.7"));
        assert_eq!(
            calls.load(Ordering::SeqCst),
            2,
            "force=true 必须绕过缓存重新探测"
        );

        invalidate_component_version_cache(Some("mihomo"));
        assert!(version_cache_lookup(&cache_key).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn version_cache_reprobes_after_size_or_mtime_change() {
        let _serial = CACHE_TEST_LOCK.lock().await;
        let dir = temp_dir("version-cache-change");
        let file = dir.join("yt-dlp.exe");
        std::fs::write(&file, b"v1").unwrap();
        let calls = Arc::new(AtomicUsize::new(0));

        let first = {
            let calls = Arc::clone(&calls);
            probe_version_with_cache("ytdlp".into(), file.clone(), false, move |_id, _path| {
                calls.fetch_add(1, Ordering::SeqCst);
                Some("1.0.0".into())
            })
            .await
        };
        assert_eq!(first.as_deref(), Some("1.0.0"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // 文件名/路径不变，文件大小变化 -> 指纹变化 -> 必须重探。
        std::fs::write(&file, b"v1-longer").unwrap();
        let second = {
            let calls = Arc::clone(&calls);
            probe_version_with_cache("ytdlp".into(), file.clone(), false, move |_id, _path| {
                calls.fetch_add(1, Ordering::SeqCst);
                Some("2.0.0".into())
            })
            .await
        };
        assert_eq!(second.as_deref(), Some("2.0.0"));
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        // 大小不变，只改 mtime -> 指纹变化 -> 仍必须重探。
        let handle = std::fs::OpenOptions::new().write(true).open(&file).unwrap();
        handle
            .set_modified(SystemTime::now() + Duration::from_secs(10))
            .unwrap();
        drop(handle);
        let third = {
            let calls = Arc::clone(&calls);
            probe_version_with_cache("ytdlp".into(), file.clone(), false, move |_id, _path| {
                calls.fetch_add(1, Ordering::SeqCst);
                Some("3.0.0".into())
            })
            .await
        };
        assert_eq!(third.as_deref(), Some("3.0.0"));
        assert_eq!(
            calls.load(Ordering::SeqCst),
            3,
            "size 或 mtime 变化后必须重新执行探测"
        );

        invalidate_component_version_cache(Some("ytdlp"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_version_probes_single_flight_probe_once() {
        let _serial = CACHE_TEST_LOCK.lock().await;
        let dir = temp_dir("version-cache-flight");
        let file = dir.join("aria2c.exe");
        std::fs::write(&file, b"binary").unwrap();
        let calls = Arc::new(AtomicUsize::new(0));

        let spawn_probe = |calls: Arc<AtomicUsize>| {
            let file = file.clone();
            tokio::spawn(async move {
                probe_version_with_cache("aria2c".into(), file, false, move |_id, _path| {
                    calls.fetch_add(1, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(150));
                    Some("1.37.0".into())
                })
                .await
            })
        };

        let (left, right) = tokio::join!(
            spawn_probe(Arc::clone(&calls)),
            spawn_probe(Arc::clone(&calls))
        );
        assert_eq!(left.unwrap().as_deref(), Some("1.37.0"));
        assert_eq!(right.unwrap().as_deref(), Some("1.37.0"));
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "同一路径两个并发探测必须合并为一次真实 probe"
        );

        invalidate_component_version_cache(Some("aria2c"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn component_status_version_fields_serialize_camel_case() {
        let spec = find_component_spec("ytdlp").unwrap();
        let resolved = ResolvedComponent {
            id: "ytdlp".into(),
            path: Some("C:\\bin\\yt-dlp.exe".into()),
            installed: true,
            source: "managed".into(),
            version: Some("2026.12.12".into()),
            version_source: "detected".into(),
        };
        let status = status_from_resolved(&spec, &resolved);
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["id"], "ytdlp");
        assert_eq!(json["fileName"], "yt-dlp.exe");
        assert_eq!(json["detectedVersion"], "2026.12.12");
        assert_eq!(json["versionSource"], "detected");
        assert_eq!(json["installState"], "installed");
        assert_eq!(json["localOverride"], false);
        assert!(json.get("detected_version").is_none());
        assert!(json.get("version_source").is_none());
    }

    #[tokio::test]
    async fn invalidate_component_version_cache_scopes_to_component_and_busts_list() {
        let _serial = CACHE_TEST_LOCK.lock().await;
        let fingerprint = |path: &str| FileFingerprint {
            canonical_path: path.to_string(),
            file_size: 7,
            modified_time_ms: 42,
        };
        let mihomo_key = version_cache_key("mihomo", &fingerprint(r"C:\bin\mihomo.exe"));
        let aria2c_key = version_cache_key("aria2c", &fingerprint(r"C:\bin\aria2c.exe"));
        version_cache_store(mihomo_key.clone(), Some("1.0.0".into()));
        version_cache_store(aria2c_key.clone(), Some("2.0.0".into()));
        component_list_cache_store("test-config".into(), Vec::new());
        assert!(component_list_cache_lookup("test-config").is_some());

        invalidate_component_version_cache(Some("mihomo"));
        assert!(version_cache_lookup(&mihomo_key).is_none());
        assert_eq!(
            version_cache_lookup(&aria2c_key).map(|(version, _)| version),
            Some(Some("2.0.0".into()))
        );
        assert!(
            component_list_cache_lookup("test-config").is_none(),
            "组件缓存失效时必须同步 bust components_list 快照"
        );

        invalidate_component_version_cache(None);
        assert!(version_cache_lookup(&aria2c_key).is_none());
    }

    #[tokio::test]
    async fn component_list_cache_respects_ttl_and_config_key() {
        let _serial = CACHE_TEST_LOCK.lock().await;
        component_list_cache_store("root-a".into(), Vec::new());
        assert!(component_list_cache_lookup("root-a").is_some());
        assert!(component_list_cache_lookup("root-b").is_none());

        {
            let mut cache = COMPONENT_LIST_CACHE
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let entry = cache.as_mut().expect("list cache entry");
            entry.generated_at_ms = entry
                .generated_at_ms
                .saturating_sub(COMPONENT_LIST_CACHE_TTL_MS + 1);
        }
        assert!(
            component_list_cache_lookup("root-a").is_none(),
            "超过 TTL 的 components_list 快照必须失效重扫"
        );
        invalidate_component_list_cache();
    }

    #[tokio::test]
    async fn scan_with_config_async_reports_missing_without_probing() {
        let root = temp_dir("scan-config-async");
        let mut config = AppConfig::default();
        config.component_root = root.to_string_lossy().into_owned();
        let out = scan_with_config_async(config, false).await.unwrap();
        assert_eq!(out.len(), 8);
        assert!(out.iter().all(|status| {
            !status.installed
                && status.source == "missing"
                && status.install_state == "missing"
                && status.version_source == "none"
        }));
        let _ = std::fs::remove_dir_all(root);
    }
}
