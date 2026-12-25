//! `ut-helper` — Useful Tool 独立提权辅助可执行文件（Phase 2B）。
//!
//! 设计红线：主程序永远普通用户权限；只有本程序按需通过 UAC 启动。
//! 协议见 docs/HELPER_PROTOCOL.md。
//!
//! 入口：
//!   --pipe <name>   主路径：连接主端 `CreateNamedPipeW` 创建的受限 Named Pipe，单次交换
//!   --stdio         legacy / 测试路径：stdin/stdout 多行 NDJSON
//!   --describe      输出协议元数据（actions / memoryCleanAreas / phase）
//!   --version       输出版本
//!
//! Phase 2B：`proxy.tun_enable` 在 kill-on-close Job Object 中启动受控 mihomo，并在
//! `--pipe` 回包后保持驻留，直到 mainPid 退出或 `<dataDir>/mihomo/tun.stop` 出现。

#![cfg_attr(test, allow(dead_code))]
// Release 版以 GUI 子系统运行：UAC 提权 `--pipe` 与后台执行不再弹出控制台黑框；
// 已有终端里调用 `--stdio` / `--describe` 时标准输出仍可用。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const PROTOCOL: &str = "useful-tool-helper/v1";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const PHASE: &str = "2B";
const MAX_HOSTS_BYTES: usize = 2 * 1024 * 1024;
const MAX_PIPE_NAME_LEN: usize = 128;

/// Must stay exactly in sync with src-tauri/src/helper_client.rs::ALLOWED_ACTIONS.
const ALLOWED_ACTIONS: &[&str] = &[
    "memory.trim_working_set",
    "memory.clean",
    "net.flush_dns",
    "net.reset_winsock",
    "net.reset_tcpip",
    "net.clear_arp",
    "net.reset_network_adapter",
    "net.reset_proxy",
    "hosts.apply",
    "hosts.restore",
    "autostart.set_hklm",
    "proxy.tun_enable",
    "proxy.tun_disable",
];

/// Must stay exactly in sync with src-tauri/src/helper_client.rs::MEMORY_CLEAN_AREAS.
const MEMORY_CLEAN_AREAS: &[&str] = &[
    "working_set",
    "system_file_cache",
    "standby_list",
    "low_priority_standby_list",
    "modified_page_list",
];

/// MemReduct 生效顺序（与 MEMORY_CLEAN_AREAS 同一组 id，仅执行顺序不同）：
/// 1. working_set → MemoryEmptyWorkingSets(2)
/// 2. modified_page_list → MemoryFlushModifiedList(3)
/// 3. system_file_cache → SystemFileCacheInformation(21) + SetSystemFileCacheSize(MAX, MAX, 0)
/// 4. standby_list → MemoryPurgeStandbyList(4)
/// 5. low_priority_standby_list → MemoryPurgeLowPriorityStandbyList(5)
const MEMORY_CLEAN_ORDER: &[&str] = &[
    "working_set",
    "modified_page_list",
    "system_file_cache",
    "standby_list",
    "low_priority_standby_list",
];

/// 每个清理步骤实际使用的 NtSetSystemInformation 类别 / command。
/// 运行时 `run_memory_area` 与这里保持同源，测试锁定顺序与常量，防止悄悄漂移。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MemoryCleanStepKind {
    /// working_set：先走全系统 MemoryEmptyWorkingSets(2)，再逐进程兜底。
    WorkingSet(u32),
    /// modified_page_list / standby_list / low_priority_standby_list。
    MemoryList(u32),
    /// system_file_cache：SystemFileCacheInformation(21) + SetSystemFileCacheSize。
    FileCache,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct MemoryCleanStep {
    area: &'static str,
    kind: MemoryCleanStepKind,
}

const MEMORY_CLEAN_STEPS: &[MemoryCleanStep] = &[
    MemoryCleanStep {
        area: "working_set",
        kind: MemoryCleanStepKind::WorkingSet(MEMORY_EMPTY_WORKING_SETS),
    },
    MemoryCleanStep {
        area: "modified_page_list",
        kind: MemoryCleanStepKind::MemoryList(MEMORY_FLUSH_MODIFIED_LIST),
    },
    MemoryCleanStep {
        area: "system_file_cache",
        kind: MemoryCleanStepKind::FileCache,
    },
    MemoryCleanStep {
        area: "standby_list",
        kind: MemoryCleanStepKind::MemoryList(MEMORY_PURGE_STANDBY_LIST),
    },
    MemoryCleanStep {
        area: "low_priority_standby_list",
        kind: MemoryCleanStepKind::MemoryList(MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST),
    },
];

/// memory.clean 需要启用的内核特权（单个失败不阻断其余区域）。
const MEMORY_PRIVILEGES: &[&str] = &[
    "SeProfileSingleProcessPrivilege",
    "SeIncreaseQuotaPrivilege",
    "SeDebugPrivilege",
];

/// 全系统工作集清理：NtSetSystemInformation(SystemMemoryListInformation = 80, MemoryEmptyWorkingSets = 2)
const SYSTEM_MEMORY_LIST_INFORMATION: u32 = 80;
const MEMORY_EMPTY_WORKING_SETS: u32 = 2;
const MEMORY_FLUSH_MODIFIED_LIST: u32 = 3;
const MEMORY_PURGE_STANDBY_LIST: u32 = 4;
const MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST: u32 = 5;
/// 系统文件缓存：NtSetSystemInformation(SystemFileCacheInformation = 21)
const SYSTEM_FILE_CACHE_INFORMATION: u32 = 21;
/// 合并相同物理内存页：SystemCombinePhysicalMemoryInformation = 130（旧系统静默跳过）
const SYSTEM_COMBINE_PHYSICAL_MEMORY_INFORMATION: u32 = 130;
/// 清理后等待内核页表回落再采样。
const MEMORY_SETTLE_MS: u64 = 150;
const BYTES_PER_MB: u64 = 1024 * 1024;

/// NTSTATUS 统一格式化成 `NTSTATUS 0xXXXXXXXX`，失败时不吞状态码。
fn format_ntstatus(status: i32) -> String {
    format!("NTSTATUS 0x{:08X}", status as u32)
}

fn nt_set_failure_message(class: u32, command: u32, status: i32) -> String {
    format!(
        "NtSetSystemInformation({class}, {command}) {}",
        format_ntstatus(status)
    )
}

/// 页面数 × 页大小 → MB（向下取整，饱和处理，避免 u64 溢出）。
fn pages_to_mb(pages: u64, page_size: u64) -> u64 {
    let bytes = (pages as u128).saturating_mul(page_size as u128);
    (bytes / BYTES_PER_MB as u128).min(u64::MAX as u128) as u64
}

/// `PageCountByPriority[8]` 求和：待机列表按 8 个优先级分桶，总和即待机页数。
fn sum_pages(values: &[usize]) -> u64 {
    values
        .iter()
        .fold(0u64, |acc, &value| acc.saturating_add(value as u64))
}

/// 把用户勾选的区域按 MemReduct 生效顺序重排：只保留勾选项，顺序固定。
fn ordered_memory_areas(selected: &[String]) -> Vec<String> {
    let mut ordered: Vec<String> = MEMORY_CLEAN_ORDER
        .iter()
        .filter(|area| selected.iter().any(|item| item == *area))
        .map(|area| (*area).to_string())
        .collect();
    for item in selected {
        if !ordered.contains(item) {
            ordered.push(item.clone());
        }
    }
    ordered
}

/// `autostart.set_hklm` 唯一允许的 root 值（exact lowercase）。
const AUTOSTART_ROOTS: &[&str] = &[
    "hklm",
    "wow6432",
    "startup_approved_run",
    "startup_approved_run32",
    "startup_approved_folder",
];

#[derive(Deserialize)]
struct HelperRequest {
    #[serde(default)]
    v: u8,
    #[serde(default)]
    id: String,
    #[serde(default)]
    nonce: String,
    action: String,
    #[serde(default)]
    params: Value,
    #[serde(default)]
    timeout_ms: u64,
}

#[derive(Serialize)]
struct HelperError {
    code: String,
    message: String,
}

fn error_response(id: &str, code: &str, message: &str) -> Value {
    json!({
        "v": PROTOCOL,
        "id": id,
        "ok": false,
        "error": HelperError { code: code.to_string(), message: message.to_string() }
    })
}

fn validate_memory_clean_params(params: &Value) -> Result<(), String> {
    let obj = params
        .as_object()
        .ok_or_else(|| "memory.clean: params must be an object".to_string())?;
    if let Some(extra) = obj.keys().find(|key| key.as_str() != "areas") {
        return Err(format!("memory.clean: unexpected field: {extra}"));
    }
    let areas = obj
        .get("areas")
        .ok_or_else(|| "memory.clean: areas is required".to_string())?
        .as_array()
        .ok_or_else(|| "memory.clean: areas must be an array".to_string())?;
    if areas.is_empty() {
        return Err("memory.clean: areas must not be empty".to_string());
    }
    let mut seen = std::collections::HashSet::new();
    for item in areas {
        let area = item
            .as_str()
            .ok_or_else(|| "memory.clean: areas items must be strings".to_string())?;
        if !MEMORY_CLEAN_AREAS.contains(&area) {
            return Err(format!("memory.clean: unknown area: {area}"));
        }
        if !seen.insert(area) {
            return Err(format!("memory.clean: duplicate area: {area}"));
        }
    }
    Ok(())
}

/// `memory.trim_working_set` accepts only `{ pid?: number }` (u32).
fn validate_trim_working_set_params(params: &Value) -> Result<Option<u32>, String> {
    if params.is_null() {
        return Ok(None);
    }
    let obj = params
        .as_object()
        .ok_or_else(|| "memory.trim_working_set: params must be an object".to_string())?;
    if let Some(extra) = obj.keys().find(|key| key.as_str() != "pid") {
        return Err(format!(
            "memory.trim_working_set: unexpected field: {extra}"
        ));
    }
    match obj.get("pid") {
        None => Ok(None),
        Some(value) => {
            let pid = value
                .as_u64()
                .ok_or_else(|| "memory.trim_working_set: pid must be a number".to_string())?;
            if pid > u32::MAX as u64 {
                return Err("memory.trim_working_set: pid out of range".to_string());
            }
            Ok(Some(pid as u32))
        }
    }
}

fn validate_empty_params(action: &str, params: &Value) -> Result<(), String> {
    match params {
        Value::Null => Ok(()),
        Value::Object(map) if map.is_empty() => Ok(()),
        _ => Err(format!("{action}: params must be empty")),
    }
}

/// `net.reset_network_adapter` accepts `{}` / null / `{ "name": "..." }`.
/// The name is validated but never interpolated into a command line: the actual
/// action is always the fixed absolute `ipconfig.exe /renew` argv array.
fn validate_adapter_params(params: &Value) -> Result<(), String> {
    if params.is_null() {
        return Ok(());
    }
    let obj = params
        .as_object()
        .ok_or_else(|| "net.reset_network_adapter: params must be an object".to_string())?;
    if let Some(extra) = obj.keys().find(|key| key.as_str() != "name") {
        return Err(format!(
            "net.reset_network_adapter: unexpected field: {extra}"
        ));
    }
    if let Some(value) = obj.get("name") {
        let name = value
            .as_str()
            .ok_or_else(|| "net.reset_network_adapter: name must be a string".to_string())?;
        if name.is_empty() || name.chars().count() > 64 {
            return Err("net.reset_network_adapter: invalid adapter name".to_string());
        }
        if !name
            .chars()
            .all(|c| c.is_alphanumeric() || c == ' ' || c == '-' || c == '_')
        {
            return Err("net.reset_network_adapter: invalid adapter name".to_string());
        }
    }
    Ok(())
}

fn hosts_apply_content(params: &Value) -> Result<&str, String> {
    let obj = params
        .as_object()
        .ok_or_else(|| "hosts.apply: params must be an object".to_string())?;
    if let Some(extra) = obj.keys().find(|key| key.as_str() != "content") {
        return Err(format!("hosts.apply: unexpected field: {extra}"));
    }
    let content = obj
        .get("content")
        .ok_or_else(|| "hosts.apply: content is required".to_string())?
        .as_str()
        .ok_or_else(|| "hosts.apply: content must be a string".to_string())?;
    if content.len() > MAX_HOSTS_BYTES {
        return Err("hosts.apply: content exceeds 2 MiB".to_string());
    }
    Ok(content)
}

fn validate_hosts_apply_params(params: &Value) -> Result<(), String> {
    hosts_apply_content(params).map(|_| ())
}

pub fn allowed_autostart_root(root: &str) -> Option<&'static str> {
    match root {
        "hklm" => Some(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run"),
        "wow6432" => Some(r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run"),
        "startup_approved_run" => {
            Some(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run")
        }
        "startup_approved_run32" => {
            Some(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32")
        }
        "startup_approved_folder" => Some(
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder",
        ),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct AutostartSpec {
    root: String,
    name: String,
    enabled: bool,
    command: Option<String>,
}

fn validate_autostart_params(params: &Value) -> Result<AutostartSpec, String> {
    let obj = params
        .as_object()
        .ok_or_else(|| "autostart.set_hklm: params must be an object".to_string())?;
    if let Some(extra) = obj
        .keys()
        .find(|key| !matches!(key.as_str(), "root" | "name" | "enabled" | "command"))
    {
        return Err(format!("autostart.set_hklm: unexpected field: {extra}"));
    }
    let root = match obj.get("root") {
        None | Some(Value::Null) => "hklm",
        Some(value) => value
            .as_str()
            .ok_or_else(|| "autostart.set_hklm: root must be a string".to_string())?,
    };
    if allowed_autostart_root(root).is_none() {
        return Err(format!("autostart.set_hklm: root not allowed: {root}"));
    }
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| "autostart.set_hklm: name is required".to_string())?;
    if name.is_empty() || name.contains('\\') || name.chars().count() > 128 {
        return Err("autostart.set_hklm: invalid name".to_string());
    }
    if name.contains('\0') {
        return Err("autostart.set_hklm: invalid name".to_string());
    }
    let enabled = obj
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or_else(|| "autostart.set_hklm: enabled (bool) is required".to_string())?;
    let command = match obj.get("command") {
        None | Some(Value::Null) => None,
        Some(value) => {
            let s = value
                .as_str()
                .ok_or_else(|| "autostart.set_hklm: command must be a string".to_string())?;
            if s.is_empty() || s.contains('\0') {
                return Err("autostart.set_hklm: command must not be empty".to_string());
            }
            Some(s.to_string())
        }
    };
    let is_run_key = root == "hklm" || root == "wow6432";
    if is_run_key && enabled && command.as_deref().map_or(true, |s| s.is_empty()) {
        return Err("autostart.set_hklm: command is required when enabled=true".to_string());
    }
    Ok(AutostartSpec {
        root: root.to_string(),
        name: name.to_string(),
        enabled,
        command,
    })
}

// ---------------------------------------------------------------------------
// Phase 2B: proxy.tun_enable / proxy.tun_disable parameter whitelist
// ---------------------------------------------------------------------------

const TUN_ENABLE_FIELDS: &[&str] = &["binary", "config", "dataDir", "mainPid"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TunEnableSpec {
    pub(crate) binary: PathBuf,
    pub(crate) config: PathBuf,
    pub(crate) data_dir: PathBuf,
    pub(crate) main_pid: u32,
}

fn tun_string_field<'a>(
    obj: &'a serde_json::Map<String, Value>,
    field: &str,
) -> Result<&'a str, String> {
    let value = obj
        .get(field)
        .ok_or_else(|| format!("proxy.tun_enable: {field} is required"))?;
    let text = value
        .as_str()
        .ok_or_else(|| format!("proxy.tun_enable: {field} must be a string"))?;
    if text.is_empty() {
        return Err(format!("proxy.tun_enable: {field} must not be empty"));
    }
    if text.contains('\0') {
        return Err(format!("proxy.tun_enable: {field} must not contain NUL"));
    }
    Ok(text)
}

fn read_pe_mz_header(path: &Path) -> Result<(), String> {
    let mut file = std::fs::File::open(path)
        .map_err(|e| format!("proxy.tun_enable: open binary failed: {e}"))?;
    let mut magic = [0u8; 2];
    file.read_exact(&mut magic)
        .map_err(|e| format!("proxy.tun_enable: binary is not a PE executable: {e}"))?;
    if &magic != b"MZ" {
        return Err("proxy.tun_enable: binary is not a PE executable (missing MZ)".to_string());
    }
    Ok(())
}

/// Strict, fail-closed validation for `proxy.tun_enable` params.
///
/// The object must contain exactly the fixed fields `binary`, `config`, `dataDir`,
/// `mainPid` and nothing else. No value is ever interpolated into a command line:
/// the only argv is the fixed `-d <dataDir> -f <config>` pair on `binary`.
/// `mainPid` is only checked numerically here; the SYNCHRONIZE process handle is
/// opened by `open_main_pid_handle` when the action actually runs.
pub(crate) fn validate_tun_enable_params(params: &Value) -> Result<TunEnableSpec, String> {
    let obj = params
        .as_object()
        .ok_or_else(|| "proxy.tun_enable: params must be an object".to_string())?;
    if let Some(extra) = obj
        .keys()
        .find(|key| !TUN_ENABLE_FIELDS.contains(&key.as_str()))
    {
        return Err(format!("proxy.tun_enable: unexpected field: {extra}"));
    }
    for field in TUN_ENABLE_FIELDS {
        if !obj.contains_key(*field) {
            return Err(format!("proxy.tun_enable: {field} is required"));
        }
    }
    let binary_text = tun_string_field(obj, "binary")?;
    let config_text = tun_string_field(obj, "config")?;
    let data_dir_text = tun_string_field(obj, "dataDir")?;

    let main_pid_value = obj
        .get("mainPid")
        .and_then(Value::as_u64)
        .ok_or_else(|| "proxy.tun_enable: mainPid must be a u32 number".to_string())?;
    if main_pid_value == 0 || main_pid_value > u32::MAX as u64 {
        return Err("proxy.tun_enable: mainPid must be a positive u32".to_string());
    }
    let main_pid = main_pid_value as u32;
    if main_pid == std::process::id() {
        return Err("proxy.tun_enable: mainPid must not be the helper process".to_string());
    }

    let data_dir = Path::new(data_dir_text);
    if !data_dir.is_absolute() {
        return Err("proxy.tun_enable: dataDir must be absolute".to_string());
    }
    if !data_dir.is_dir() {
        return Err("proxy.tun_enable: dataDir must be an existing directory".to_string());
    }
    let canonical_data_dir = std::fs::canonicalize(data_dir)
        .map_err(|e| format!("proxy.tun_enable: canonicalize dataDir failed: {e}"))?;
    let mihomo_dir = canonical_data_dir.join("mihomo");
    if !mihomo_dir.is_dir() {
        return Err("proxy.tun_enable: dataDir/mihomo must be an existing directory".to_string());
    }
    let canonical_mihomo_dir = std::fs::canonicalize(&mihomo_dir)
        .map_err(|e| format!("proxy.tun_enable: canonicalize dataDir/mihomo failed: {e}"))?;

    let config = Path::new(config_text);
    if !config.is_absolute() {
        return Err("proxy.tun_enable: config must be absolute".to_string());
    }
    if !config.is_file() {
        return Err("proxy.tun_enable: config must be an existing file".to_string());
    }
    let canonical_config = std::fs::canonicalize(config)
        .map_err(|e| format!("proxy.tun_enable: canonicalize config failed: {e}"))?;
    if !canonical_config.is_file() {
        return Err("proxy.tun_enable: config must be a file".to_string());
    }
    if canonical_config.parent() != Some(canonical_mihomo_dir.as_path())
        && canonical_config.parent() != Some(mihomo_dir.as_path())
    {
        return Err("proxy.tun_enable: config must live in dataDir/mihomo".to_string());
    }

    let binary = Path::new(binary_text);
    if !binary.is_absolute() {
        return Err("proxy.tun_enable: binary must be absolute".to_string());
    }
    if !binary.is_file() {
        return Err("proxy.tun_enable: binary must be an existing file".to_string());
    }
    if !binary
        .file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.eq_ignore_ascii_case("mihomo.exe"))
        .unwrap_or(false)
    {
        return Err("proxy.tun_enable: binary file name must be mihomo.exe".to_string());
    }
    let canonical_binary = std::fs::canonicalize(binary)
        .map_err(|e| format!("proxy.tun_enable: canonicalize binary failed: {e}"))?;
    if !canonical_binary.is_file() {
        return Err("proxy.tun_enable: binary must be a file".to_string());
    }
    if !canonical_binary
        .file_name()
        .and_then(|name| name.to_str())
        .map(|name| name.eq_ignore_ascii_case("mihomo.exe"))
        .unwrap_or(false)
    {
        return Err("proxy.tun_enable: canonical binary file name must be mihomo.exe".to_string());
    }
    read_pe_mz_header(&canonical_binary)?;

    Ok(TunEnableSpec {
        binary: canonical_binary,
        config: canonical_config,
        data_dir: canonical_data_dir,
        main_pid,
    })
}

/// Strict, fail-closed validation for `proxy.tun_disable` params: exactly
/// `{"dataDir": "<absolute existing directory>"}`. Returns the canonical dir.
pub(crate) fn validate_tun_disable_params(params: &Value) -> Result<PathBuf, String> {
    let obj = params
        .as_object()
        .ok_or_else(|| "proxy.tun_disable: params must be an object".to_string())?;
    if let Some(extra) = obj.keys().find(|key| key.as_str() != "dataDir") {
        return Err(format!("proxy.tun_disable: unexpected field: {extra}"));
    }
    let text = obj
        .get("dataDir")
        .ok_or_else(|| "proxy.tun_disable: dataDir is required".to_string())?
        .as_str()
        .ok_or_else(|| "proxy.tun_disable: dataDir must be a string".to_string())?;
    if text.is_empty() {
        return Err("proxy.tun_disable: dataDir must not be empty".to_string());
    }
    if text.contains('\0') {
        return Err("proxy.tun_disable: dataDir must not contain NUL".to_string());
    }
    let data_dir = Path::new(text);
    if !data_dir.is_absolute() {
        return Err("proxy.tun_disable: dataDir must be absolute".to_string());
    }
    if !data_dir.is_dir() {
        return Err("proxy.tun_disable: dataDir must be an existing directory".to_string());
    }
    std::fs::canonicalize(data_dir)
        .map_err(|e| format!("proxy.tun_disable: canonicalize dataDir failed: {e}"))
}

fn memory_clean_areas(params: &Value) -> Vec<String> {
    params
        .get("areas")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Phase 2A: real Win32 actions
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct MemSnapshot {
    total_mb: u64,
    avail_mb: u64,
    cache_mb: u64,
    cache_available: bool,
    standby_pages: u64,
    page_size: u64,
    standby_available: bool,
    standby_error: Option<String>,
}

impl MemSnapshot {
    /// 真实待机列表大小：`PageCountByPriority[8]` 总和 × PageSize。
    fn standby_mb(&self) -> u64 {
        pages_to_mb(self.standby_pages, self.page_size)
    }
}

fn snapshot_json(s: &MemSnapshot) -> Value {
    json!({
        "totalMb": s.total_mb,
        "availableMb": s.avail_mb,
        "cacheAvailable": s.cache_available,
        "cacheMb": if s.cache_available { Some(s.cache_mb) } else { None },
        "standbyAvailable": s.standby_available,
        "standbyMb": if s.standby_available { Some(s.standby_mb()) } else { None },
        "standbyError": s.standby_error.as_deref(),
    })
}

#[cfg(windows)]
fn memory_snapshot() -> MemSnapshot {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::System::ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION};
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) == 0 {
            return MemSnapshot {
                total_mb: 0,
                avail_mb: 0,
                cache_mb: 0,
                cache_available: false,
                standby_pages: 0,
                page_size: system_page_size(),
                standby_available: false,
                standby_error: Some(format!("GlobalMemoryStatusEx failed ({})", GetLastError())),
            };
        }
        let mut perf: PERFORMANCE_INFORMATION = std::mem::zeroed();
        perf.cb = std::mem::size_of::<PERFORMANCE_INFORMATION>() as u32;
        let perf_ok = GetPerformanceInfo(&mut perf, perf.cb) != 0;
        let page_size = if perf_ok && perf.PageSize != 0 {
            perf.PageSize as u64
        } else {
            system_page_size()
        };
        let (cache_mb, cache_available) = if perf_ok {
            (
                (perf.SystemCache as u64).saturating_mul(page_size) / BYTES_PER_MB,
                true,
            )
        } else {
            (0, false)
        };
        let (standby_pages, standby_available, standby_error) = match query_standby_pages() {
            Ok(pages) => (pages, true, None),
            Err(error) => (0, false, Some(error)),
        };
        MemSnapshot {
            total_mb: status.ullTotalPhys / BYTES_PER_MB,
            avail_mb: status.ullAvailPhys / BYTES_PER_MB,
            cache_mb,
            cache_available,
            standby_pages,
            page_size,
            standby_available,
            standby_error,
        }
    }
}

#[cfg(not(windows))]
fn memory_snapshot() -> MemSnapshot {
    MemSnapshot {
        total_mb: 0,
        avail_mb: 0,
        cache_mb: 0,
        cache_available: false,
        standby_pages: 0,
        page_size: 0,
        standby_available: false,
        standby_error: Some("memory sampling is only supported on Windows".to_string()),
    }
}

/// `SYSTEM_MEMORY_LIST_INFORMATION`（ntifs.h）的 C 布局镜像（ULONG_PTR = usize）。
#[cfg(windows)]
#[repr(C)]
#[derive(Clone, Copy)]
struct SystemMemoryListInformation {
    zero_page_count: usize,
    free_page_count: usize,
    modified_page_count: usize,
    modified_no_write_page_count: usize,
    bad_page_count: usize,
    page_count_by_priority: [usize; 8],
    repurposed_pages_by_priority: [usize; 8],
    modified_page_count_page_file: usize,
}

#[cfg(windows)]
fn standby_pages_from_info(info: &SystemMemoryListInformation) -> u64 {
    sum_pages(&info.page_count_by_priority)
}

#[cfg(windows)]
fn system_page_size() -> u64 {
    use windows_sys::Win32::System::SystemInformation::{GetSystemInfo, SYSTEM_INFO};
    unsafe {
        let mut info: SYSTEM_INFO = std::mem::zeroed();
        GetSystemInfo(&mut info);
        info.dwPageSize as u64
    }
}

/// `NtQuerySystemInformation(SystemMemoryListInformation = 80)` 读取待机列表页数。
/// 失败必须返回带 NTSTATUS 的错误，调用方会标记 `standbyAvailable=false`。
#[cfg(windows)]
fn query_standby_pages() -> Result<u64, String> {
    let mut info: SystemMemoryListInformation = unsafe { std::mem::zeroed() };
    let mut returned: u32 = 0;
    let status = nt_query_system_information(
        SYSTEM_MEMORY_LIST_INFORMATION,
        &mut info as *mut SystemMemoryListInformation as *mut std::ffi::c_void,
        std::mem::size_of::<SystemMemoryListInformation>() as u32,
        &mut returned,
    )?;
    if status != 0 {
        return Err(format!(
            "NtQuerySystemInformation(80) {}",
            format_ntstatus(status)
        ));
    }
    Ok(standby_pages_from_info(&info))
}

#[cfg(windows)]
fn nt_query_system_information(
    class: u32,
    info: *mut std::ffi::c_void,
    len: u32,
    return_length: *mut u32,
) -> Result<i32, String> {
    use windows_sys::Win32::Foundation::FreeLibrary;
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

    unsafe {
        let name: Vec<u16> = "ntdll.dll\0".encode_utf16().collect();
        let ntdll = LoadLibraryW(name.as_ptr());
        if ntdll.is_null() {
            return Err("LoadLibraryW(ntdll.dll) failed".to_string());
        }
        let proc = GetProcAddress(ntdll, b"NtQuerySystemInformation\0".as_ptr());
        let Some(proc) = proc else {
            FreeLibrary(ntdll);
            return Err("GetProcAddress(NtQuerySystemInformation) failed".to_string());
        };
        let func: unsafe extern "system" fn(u32, *mut std::ffi::c_void, u32, *mut u32) -> i32 =
            std::mem::transmute(proc);
        let status = func(class, info, len, return_length);
        FreeLibrary(ntdll);
        Ok(status)
    }
}

#[cfg(windows)]
fn enable_privilege(name: &str) -> Result<(), String> {
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, SetLastError, HANDLE, LUID};
    use windows_sys::Win32::Security::{
        AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
        TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        ) == 0
        {
            return Err(format!("OpenProcessToken failed ({})", GetLastError()));
        }
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        let mut luid: LUID = std::mem::zeroed();
        if LookupPrivilegeValueW(std::ptr::null(), wide.as_ptr(), &mut luid) == 0 {
            let code = GetLastError();
            CloseHandle(token);
            return Err(format!("LookupPrivilegeValueW({name}) failed ({code})"));
        }
        let new_state = TOKEN_PRIVILEGES {
            PrivilegeCount: 1,
            Privileges: [LUID_AND_ATTRIBUTES {
                Luid: luid,
                Attributes: SE_PRIVILEGE_ENABLED,
            }],
        };
        SetLastError(0);
        let ok = AdjustTokenPrivileges(token, 0, &new_state, 0, null_mut(), null_mut());
        let code = GetLastError();
        CloseHandle(token);
        if ok == 0 {
            return Err(format!("AdjustTokenPrivileges({name}) failed ({code})"));
        }
        // AdjustTokenPrivileges succeeds even when the privilege is not held;
        // GetLastError() == ERROR_NOT_ALL_ASSIGNED (1300) is the only signal.
        if code == 1300 {
            return Err(format!(
                "AdjustTokenPrivileges({name}) privilege not held (1300)"
            ));
        }
        Ok(())
    }
}

/// 纯函数：把每个特权的真实 Result 转成 JSON；Err 原样保留 message，绝不吞掉。
fn privilege_report(entries: &[(&'static str, Result<(), String>)]) -> Vec<Value> {
    entries
        .iter()
        .map(|(name, result)| match result {
            Ok(()) => json!({"name": name, "ok": true, "message": "enabled"}),
            Err(message) => json!({"name": name, "ok": false, "message": message}),
        })
        .collect()
}

/// 深度清理最少需要的两个特权；任一缺失即视为未提权/降级。
fn required_privileges_ok(report: &[Value]) -> bool {
    [
        "SeProfileSingleProcessPrivilege",
        "SeIncreaseQuotaPrivilege",
    ]
    .iter()
    .all(|required| {
        report.iter().any(|entry| {
            entry.get("name").and_then(Value::as_str) == Some(*required)
                && entry.get("ok").and_then(Value::as_bool) == Some(true)
        })
    })
}

#[cfg(windows)]
fn memory_privilege_report() -> Vec<Value> {
    let entries: Vec<(&'static str, Result<(), String>)> = MEMORY_PRIVILEGES
        .iter()
        .map(|name| (*name, enable_privilege(name)))
        .collect();
    privilege_report(&entries)
}

/// 读取当前进程 token 是否已提权（TokenElevation）。失败带 Win32 错误码返回。
#[cfg(windows)]
fn process_elevation() -> Result<bool, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE};
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(format!(
                "OpenProcessToken(TOKEN_QUERY) failed ({})",
                GetLastError()
            ));
        }
        let mut elevation: TOKEN_ELEVATION = std::mem::zeroed();
        let mut returned: u32 = 0;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            &mut elevation as *mut TOKEN_ELEVATION as *mut std::ffi::c_void,
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned,
        );
        let code = GetLastError();
        CloseHandle(token);
        if ok == 0 {
            return Err(format!(
                "GetTokenInformation(TokenElevation) failed ({code})"
            ));
        }
        Ok(elevation.TokenIsElevated != 0)
    }
}

/// MemReduct `MemoryEmptyWorkingSets (2)`：一次性修剪全系统所有进程工作集，
/// 并保留遍历用户进程 `EmptyWorkingSet` 作为兼容兜底。
#[cfg(windows)]
fn clean_working_set_area(command: u32) -> (bool, String) {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError};
    use windows_sys::Win32::System::ProcessStatus::{EmptyWorkingSet, EnumProcesses};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA,
    };

    let (nt_ok, nt_msg) = nt_memory_list_command(command);
    unsafe {
        let mut pids: Vec<u32> = vec![0; 4096];
        let mut needed: u32 = 0;
        if EnumProcesses(
            pids.as_mut_ptr(),
            (pids.len() * std::mem::size_of::<u32>()) as u32,
            &mut needed,
        ) == 0
        {
            return (
                nt_ok,
                format!(
                    "全系统 MemoryEmptyWorkingSets(2): {nt_msg}; EnumProcesses failed ({})",
                    GetLastError()
                ),
            );
        }
        let count = (needed as usize / std::mem::size_of::<u32>()).min(pids.len());
        let mut succeeded = 0usize;
        let mut failed = 0usize;
        for &pid in &pids[..count] {
            if pid == 0 {
                continue;
            }
            let handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, 0, pid);
            if handle.is_null() {
                failed += 1;
                continue;
            }
            if EmptyWorkingSet(handle) != 0 {
                succeeded += 1;
            } else {
                failed += 1;
            }
            CloseHandle(handle);
        }
        let ok = nt_ok || succeeded > 0;
        (
            ok,
            format!(
                "全系统 MemoryEmptyWorkingSets(2): {nt_msg}; 兜底 EnumProcesses {count} 项，EmptyWorkingSet 成功 {succeeded} 个、失败 {failed} 个"
            ),
        )
    }
}

#[cfg(windows)]
fn nt_set_system_information(
    class: u32,
    info: *mut std::ffi::c_void,
    len: u32,
) -> Result<i32, String> {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::FreeLibrary;
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

    unsafe {
        let name: Vec<u16> = "ntdll.dll\0".encode_utf16().collect();
        let ntdll = LoadLibraryW(name.as_ptr());
        if ntdll.is_null() {
            return Err("LoadLibraryW(ntdll.dll) failed".to_string());
        }
        let proc = GetProcAddress(ntdll, b"NtSetSystemInformation\0".as_ptr());
        let Some(proc) = proc else {
            FreeLibrary(ntdll);
            return Err("GetProcAddress(NtSetSystemInformation) failed".to_string());
        };
        let func: unsafe extern "system" fn(u32, *mut c_void, u32) -> i32 =
            std::mem::transmute(proc);
        let status = func(class, info, len);
        FreeLibrary(ntdll);
        Ok(status)
    }
}

#[cfg(windows)]
fn nt_memory_list_command(command: u32) -> (bool, String) {
    let mut value = command;
    match nt_set_system_information(
        SYSTEM_MEMORY_LIST_INFORMATION,
        &mut value as *mut u32 as *mut std::ffi::c_void,
        std::mem::size_of::<u32>() as u32,
    ) {
        Ok(0) => (true, format!("NtSetSystemInformation(80, {command}) ok")),
        Ok(status) => (
            false,
            nt_set_failure_message(SYSTEM_MEMORY_LIST_INFORMATION, command, status),
        ),
        Err(message) => (false, message),
    }
}

/// `SYSTEM_FILECACHE_INFORMATION`（ntifs.h）的 C 布局镜像。
#[cfg(windows)]
#[repr(C)]
struct SystemFileCacheInformation {
    current_size: usize,
    peak_size: usize,
    page_fault_count: u32,
    minimum_working_set: usize,
    maximum_working_set: usize,
    current_size_including_transition_in_pages: usize,
    peak_size_including_transition_in_pages: usize,
    transition_repurpose_count: u32,
    flags: u32,
}

/// `system_file_cache`：`NtSetSystemInformation(SystemFileCacheInformation = 21)`
/// 把 MinimumWorkingSet / MaximumWorkingSet 置为 `usize::MAX(-1)`，
/// 再调用 `SetSystemFileCacheSize(usize::MAX, usize::MAX, 0)`。
#[cfg(windows)]
fn clean_system_file_cache_area() -> (bool, String) {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::System::Memory::SetSystemFileCacheSize;

    let mut info = SystemFileCacheInformation {
        current_size: 0,
        peak_size: 0,
        page_fault_count: 0,
        minimum_working_set: usize::MAX,
        maximum_working_set: usize::MAX,
        current_size_including_transition_in_pages: 0,
        peak_size_including_transition_in_pages: 0,
        transition_repurpose_count: 0,
        flags: 0,
    };
    let (nt_ok, nt_msg) = match nt_set_system_information(
        SYSTEM_FILE_CACHE_INFORMATION,
        &mut info as *mut SystemFileCacheInformation as *mut std::ffi::c_void,
        std::mem::size_of::<SystemFileCacheInformation>() as u32,
    ) {
        Ok(0) => (
            true,
            "NtSetSystemInformation(21, usize::MAX) ok".to_string(),
        ),
        Ok(status) => (
            false,
            format!("NtSetSystemInformation(21) {}", format_ntstatus(status)),
        ),
        Err(message) => (false, message),
    };
    let ok = unsafe { SetSystemFileCacheSize(usize::MAX, usize::MAX, 0) };
    let code = if ok != 0 {
        0
    } else {
        unsafe { GetLastError() }
    };
    let api_msg = if ok != 0 {
        "SetSystemFileCacheSize(usize::MAX, usize::MAX, 0) ok".to_string()
    } else {
        format!("SetSystemFileCacheSize failed ({code})")
    };
    (nt_ok || ok != 0, format!("{nt_msg}; {api_msg}"))
}

/// 清理末尾尝试合并相同物理内存页（SystemCombinePhysicalMemoryInformation = 130）；
/// 不支持的旧系统静默跳过，不列入区域结果、不阻断成功。
#[cfg(windows)]
fn combine_physical_memory_pages() -> (bool, String) {
    let mut buffer: [usize; 2] = [0; 2];
    match nt_set_system_information(
        SYSTEM_COMBINE_PHYSICAL_MEMORY_INFORMATION,
        buffer.as_mut_ptr() as *mut std::ffi::c_void,
        std::mem::size_of_val(&buffer) as u32,
    ) {
        Ok(0) => (true, "NtSetSystemInformation(130) ok".to_string()),
        Ok(status) => (
            false,
            format!("NtSetSystemInformation(130) {}", format_ntstatus(status)),
        ),
        Err(message) => (false, message),
    }
}

#[cfg(windows)]
fn run_memory_area(area: &str) -> (bool, String) {
    let Some(step) = MEMORY_CLEAN_STEPS.iter().find(|step| step.area == area) else {
        return (false, format!("unknown memory area: {area}"));
    };
    match step.kind {
        MemoryCleanStepKind::WorkingSet(command) => {
            // working_set 需要额外的逐进程 EmptyWorkingSet 兜底。
            clean_working_set_area(command)
        }
        MemoryCleanStepKind::MemoryList(command) => nt_memory_list_command(command),
        MemoryCleanStepKind::FileCache => clean_system_file_cache_area(),
    }
}

#[cfg(all(windows, not(test)))]
fn run_memory_clean(params: &Value) -> Result<Value, String> {
    let requested = memory_clean_areas(params);
    let ordered = ordered_memory_areas(&requested);
    let before = memory_snapshot();
    let privileges = memory_privilege_report();
    let (token_elevated, elevation_error) = match process_elevation() {
        Ok(value) => (value, None),
        Err(error) => (false, Some(error)),
    };
    let elevated = token_elevated && required_privileges_ok(&privileges);
    let mut results = Vec::new();
    for area in &ordered {
        let (ok, message) = run_memory_area(area);
        results.push(json!({"area": area, "ok": ok, "message": message}));
    }
    let (combine_ok, combine_message) = combine_physical_memory_pages();
    // 等待 150ms 让内核页表与工作集回落，再采样得到真实差值。
    std::thread::sleep(std::time::Duration::from_millis(MEMORY_SETTLE_MS));
    let after = memory_snapshot();
    let freed_mb = after.avail_mb as i64 - before.avail_mb as i64;
    let cache_available = before.cache_available && after.cache_available;
    let cache_freed_mb = if cache_available {
        Some(before.cache_mb.saturating_sub(after.cache_mb))
    } else {
        None
    };
    let standby_available = before.standby_available && after.standby_available;
    let standby_freed_mb = if standby_available {
        Some(before.standby_mb().saturating_sub(after.standby_mb()))
    } else {
        None
    };
    let standby_error = before
        .standby_error
        .clone()
        .or_else(|| after.standby_error.clone());
    let areas_ok = results
        .iter()
        .all(|result| result.get("ok").and_then(Value::as_bool) == Some(true));
    let status = if !elevated || !cache_available || !standby_available {
        "degraded"
    } else if areas_ok {
        "done"
    } else {
        "partial"
    };
    let message = if !elevated {
        let reason = elevation_error
            .as_deref()
            .unwrap_or("SeProfileSingleProcessPrivilege / SeIncreaseQuotaPrivilege 未全部启用");
        format!("未提权（{reason}）：系统缓存/待机深度清理已跳过")
    } else if !cache_available || !standby_available {
        "内存清理完成，但部分真实采样不可用".to_string()
    } else {
        "内存清理完成".to_string()
    };
    Ok(json!({
        "action": "memory.clean",
        "status": status,
        "success": true,
        "message": message,
        "elevated": elevated,
        "tokenElevated": token_elevated,
        "elevationError": elevation_error,
        "cacheAvailable": cache_available,
        "standbyAvailable": standby_available,
        "standbyError": standby_error,
        "areas": results.clone(),
        "areasStatus": results,
        "executionOrder": ordered,
        "combine": {"ok": combine_ok, "message": combine_message},
        "before": snapshot_json(&before),
        "after": snapshot_json(&after),
        "freedMb": freed_mb,
        "cacheFreedMb": cache_freed_mb,
        "standbyFreedMb": standby_freed_mb,
        "privileges": privileges
    }))
}

#[cfg(test)]
fn run_memory_clean(params: &Value) -> Result<Value, String> {
    // Unit tests must never purge the developer machine's standby lists.
    let areas = memory_clean_areas(params);
    let ordered = ordered_memory_areas(&areas);
    let results: Vec<Value> = ordered
        .iter()
        .map(|area| json!({"area": area, "ok": true, "message": "test-skipped"}))
        .collect();
    Ok(json!({
        "action": "memory.clean",
        "status": "test-skipped",
        "success": true,
        "message": "test-skipped",
        "elevated": false,
        "tokenElevated": false,
        "cacheAvailable": false,
        "standbyAvailable": false,
        "standbyError": "test-skipped",
        "areas": results.clone(),
        "areasStatus": results,
        "executionOrder": ordered,
        "before": {"totalMb": 0, "availableMb": 0, "cacheAvailable": false, "standbyAvailable": false},
        "after": {"totalMb": 0, "availableMb": 0, "cacheAvailable": false, "standbyAvailable": false},
        "freedMb": 0,
        "cacheFreedMb": Value::Null,
        "standbyFreedMb": Value::Null,
        "privileges": []
    }))
}

#[cfg(all(not(windows), not(test)))]
fn run_memory_clean(_params: &Value) -> Result<Value, String> {
    Err("memory.clean: only supported on Windows".to_string())
}

#[cfg(all(windows, not(test)))]
fn run_trim_working_set(params: &Value) -> Result<Value, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError};
    use windows_sys::Win32::System::ProcessStatus::EmptyWorkingSet;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA,
    };

    let pid = validate_trim_working_set_params(params)?.unwrap_or(0);
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA, 0, pid);
        if handle.is_null() {
            return Ok(json!({
                "action": "memory.trim_working_set", "status": "failed", "pid": pid,
                "ok": false, "message": format!("OpenProcess failed ({})", GetLastError())
            }));
        }
        let trimmed = EmptyWorkingSet(handle) != 0;
        let code = if trimmed { 0 } else { GetLastError() };
        CloseHandle(handle);
        Ok(json!({
            "action": "memory.trim_working_set", "status": if trimmed {"done"} else {"failed"},
            "pid": pid, "ok": trimmed,
            "message": if trimmed {"EmptyWorkingSet ok".to_string()} else {format!("EmptyWorkingSet failed ({code})")}
        }))
    }
}

#[cfg(test)]
fn run_trim_working_set(params: &Value) -> Result<Value, String> {
    let pid = validate_trim_working_set_params(params)?.unwrap_or(0);
    Ok(json!({
        "action": "memory.trim_working_set", "status": "test-skipped", "pid": pid, "ok": true,
        "message": "test-skipped"
    }))
}

#[cfg(all(not(windows), not(test)))]
fn run_trim_working_set(_params: &Value) -> Result<Value, String> {
    Err("memory.trim_working_set: only supported on Windows".to_string())
}

struct NetStep {
    name: &'static str,
    program: &'static str,
    args: &'static [&'static str],
}

fn net_steps(action: &str) -> Option<(&'static [NetStep], bool)> {
    match action {
        "net.flush_dns" => Some((
            &[NetStep {
                name: "ipconfig /flushdns",
                program: "ipconfig.exe",
                args: &["/flushdns"],
            }],
            false,
        )),
        "net.reset_winsock" => Some((
            &[NetStep {
                name: "netsh winsock reset",
                program: "netsh.exe",
                args: &["winsock", "reset"],
            }],
            true,
        )),
        "net.reset_tcpip" => Some((
            &[NetStep {
                name: "netsh int ip reset",
                program: "netsh.exe",
                args: &["int", "ip", "reset"],
            }],
            true,
        )),
        "net.clear_arp" => Some((
            &[NetStep {
                name: "netsh interface ip delete arpcache",
                program: "netsh.exe",
                args: &["interface", "ip", "delete", "arpcache"],
            }],
            false,
        )),
        "net.reset_proxy" => Some((
            &[NetStep {
                name: "netsh winhttp reset proxy",
                program: "netsh.exe",
                args: &["winhttp", "reset", "proxy"],
            }],
            false,
        )),
        "net.reset_network_adapter" => Some((
            &[NetStep {
                name: "ipconfig /renew",
                program: "ipconfig.exe",
                args: &["/renew"],
            }],
            false,
        )),
        _ => None,
    }
}

fn system32_dir() -> PathBuf {
    let root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    root.join("System32")
}

fn run_net_action(action: &str) -> Result<Value, String> {
    let (steps, requires_restart) =
        net_steps(action).ok_or_else(|| format!("not a net action: {action}"))?;
    let mut results = Vec::new();
    let mut all_ok = true;
    for step in steps {
        let exe = system32_dir().join(step.program);
        let mut command = std::process::Command::new(&exe);
        command.args(step.args);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        match command.output() {
            Ok(output) => {
                let ok = output.status.success();
                all_ok &= ok;
                let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
                let stderr = String::from_utf8_lossy(&output.stderr);
                if !stderr.trim().is_empty() {
                    if !text.is_empty() {
                        text.push('\n');
                    }
                    text.push_str(&stderr);
                }
                if text.chars().count() > 4000 {
                    text = text.chars().take(4000).collect::<String>();
                    text.push_str("...");
                }
                results.push(json!({
                    "name": step.name, "ok": ok, "exitCode": output.status.code(), "output": text
                }));
            }
            Err(error) => {
                all_ok = false;
                results.push(json!({
                    "name": step.name, "ok": false, "exitCode": null,
                    "output": format!("spawn failed: {error}")
                }));
            }
        }
    }
    Ok(json!({
        "action": action,
        "steps": results,
        "requiresRestart": requires_restart,
        "ok": all_ok
    }))
}

// ---------------------------------------------------------------------------
// Phase 2B: controlled mihomo TUN runtime (resident helper)
// ---------------------------------------------------------------------------

/// Live TUN runtime. Every field is owned by this struct: `Drop` is the single
/// cleanup point (TerminateJobObject => child.wait => CloseHandle x2 => remove
/// the stop marker).
#[cfg(windows)]
struct TunRuntime {
    job: windows_sys::Win32::Foundation::HANDLE,
    child: std::process::Child,
    main_handle: windows_sys::Win32::Foundation::HANDLE,
    stop_file: PathBuf,
}

// HANDLE is a raw pointer in windows-sys 0.101 and not Send by itself; the
// runtime is only ever touched while holding the TUN_RUNTIME mutex.
#[cfg(windows)]
unsafe impl Send for TunRuntime {}

#[cfg(windows)]
impl Drop for TunRuntime {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::System::JobObjects::TerminateJobObject(self.job, 0);
        }
        let _ = self.child.wait();
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.job);
            windows_sys::Win32::Foundation::CloseHandle(self.main_handle);
        }
        let _ = std::fs::remove_file(&self.stop_file);
    }
}

#[cfg(windows)]
static TUN_RUNTIME: std::sync::Mutex<Option<TunRuntime>> = std::sync::Mutex::new(None);

/// Open the main process handle used to detect an unexpected main-process exit.
/// Called only when `proxy.tun_enable` actually runs (never by pure validation).
#[cfg(windows)]
fn open_main_pid_handle(pid: u32) -> Result<windows_sys::Win32::Foundation::HANDLE, String> {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::Storage::FileSystem::SYNCHRONIZE;
    use windows_sys::Win32::System::Threading::OpenProcess;

    let handle = unsafe { OpenProcess(SYNCHRONIZE, 0, pid) };
    if handle.is_null() {
        return Err(format!(
            "proxy.tun_enable: OpenProcess(SYNCHRONIZE, {pid}) failed ({})",
            unsafe { GetLastError() }
        ));
    }
    Ok(handle)
}

/// Create a dedicated Job Object with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE and
/// assign the freshly spawned mihomo child to it. Any failure closes the job
/// handle here; the caller kills/reaps the child.
#[cfg(windows)]
fn create_tun_job(
    child: &std::process::Child,
) -> Result<windows_sys::Win32::Foundation::HANDLE, String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    unsafe {
        let job: HANDLE = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(format!(
                "proxy.tun_enable: CreateJobObjectW failed ({})",
                std::io::Error::last_os_error()
            ));
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
        {
            let error = std::io::Error::last_os_error();
            CloseHandle(job);
            return Err(format!(
                "proxy.tun_enable: SetInformationJobObject failed: {error}"
            ));
        }
        if AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE) == 0 {
            let error = std::io::Error::last_os_error();
            CloseHandle(job);
            return Err(format!(
                "proxy.tun_enable: AssignProcessToJobObject failed: {error}"
            ));
        }
        Ok(job)
    }
}

#[cfg(all(windows, not(test)))]
fn run_tun_enable(params: &Value) -> Result<Value, String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    let spec = validate_tun_enable_params(params)?;
    let mut guard = TUN_RUNTIME.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_some() {
        return Err("proxy.tun_enable: a TUN runtime is already active".to_string());
    }
    let stop_file = spec.data_dir.join("mihomo").join("tun.stop");
    // A stale stop marker from a previous session would make the new resident
    // helper exit immediately: always remove it before starting.
    match std::fs::remove_file(&stop_file) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "proxy.tun_enable: remove stale stop file failed: {error}"
            ))
        }
    }

    let main_handle = open_main_pid_handle(spec.main_pid)?;

    // Fixed argv only: binary -d <dataDir> -f <config>. No shell, no user text.
    let mut command = Command::new(&spec.binary);
    command
        .arg("-d")
        .arg(&spec.data_dir)
        .arg("-f")
        .arg(&spec.config)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(0x0800_0000); // CREATE_NO_WINDOW

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(main_handle);
            }
            return Err(format!("proxy.tun_enable: spawn mihomo failed: {error}"));
        }
    };
    let job = match create_tun_job(&child) {
        Ok(job) => job,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(main_handle);
            }
            return Err(error);
        }
    };
    let response = json!({
        "action": "proxy.tun_enable",
        "status": "running",
        "pid": child.id(),
        "helperPid": std::process::id(),
        "stopFile": stop_file.to_string_lossy(),
    });
    *guard = Some(TunRuntime {
        job,
        child,
        main_handle,
        stop_file,
    });
    Ok(response)
}

#[cfg(test)]
fn run_tun_enable(_params: &Value) -> Result<Value, String> {
    // Unit tests exercise the pure validator; never spawn a real mihomo here.
    Err("proxy.tun_enable: not executed in unit tests".to_string())
}

#[cfg(all(not(windows), not(test)))]
fn run_tun_enable(_params: &Value) -> Result<Value, String> {
    Err("proxy.tun_enable: only supported on Windows".to_string())
}

/// `proxy.tun_disable` writes the stop marker `<dataDir>/mihomo/tun.stop`.
/// The resident helper polls it and tears the Job Object down. This path is
/// also usable without elevation (the main process can write the same file).
fn run_tun_disable(params: &Value) -> Result<Value, String> {
    let data_dir = validate_tun_disable_params(params)?;
    let stop_file = data_dir.join("mihomo").join("tun.stop");
    if let Some(parent) = stop_file.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("proxy.tun_disable: create stop dir failed: {e}"))?;
    }
    std::fs::write(&stop_file, b"stop")
        .map_err(|e| format!("proxy.tun_disable: write stop file failed: {e}"))?;
    Ok(json!({
        "action": "proxy.tun_disable",
        "status": "stopping",
        "stopFile": stop_file.to_string_lossy(),
    }))
}

#[cfg(windows)]
fn wait_for_tun_shutdown() {
    use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
    use windows_sys::Win32::System::Threading::WaitForSingleObject;

    loop {
        let done = {
            let mut guard = TUN_RUNTIME.lock().unwrap_or_else(|e| e.into_inner());
            match guard.as_mut() {
                Some(runtime) => {
                    runtime.stop_file.exists()
                        || unsafe { WaitForSingleObject(runtime.main_handle, 0) == WAIT_OBJECT_0 }
                        || matches!(runtime.child.try_wait(), Ok(Some(_)))
                }
                None => return,
            }
        };
        if done {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let runtime = {
        let mut guard = TUN_RUNTIME.lock().unwrap_or_else(|e| e.into_inner());
        guard.take()
    };
    // Drop: TerminateJobObject + child.wait + CloseHandle(job/main_handle) + remove stop file.
    drop(runtime);
}

#[cfg(not(windows))]
fn wait_for_tun_shutdown() {}

fn is_tun_enable_running_response(response: &Value) -> bool {
    response.get("ok").and_then(Value::as_bool) == Some(true)
        && response.pointer("/data/action").and_then(Value::as_str) == Some("proxy.tun_enable")
        && response.pointer("/data/status").and_then(Value::as_str) == Some("running")
}

fn timestamp_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn unique_backup_path(parent: &Path) -> PathBuf {
    let base = format!("hosts.bak-{}", timestamp_ms());
    let mut candidate = parent.join(&base);
    let mut suffix = 1u32;
    while candidate.exists() {
        candidate = parent.join(format!("{base}-{suffix}"));
        suffix += 1;
    }
    candidate
}

fn hosts_file_path() -> PathBuf {
    system32_dir().join("drivers").join("etc").join("hosts")
}

/// `hosts.apply` 的纯文件层实现：先备份原文件到同目录 `hosts.bak-<epoch-ms>`，
/// 再写同目录临时文件并 `fs::rename` 原子替换。返回 `applied/path/backup/bytes/lines`。
pub fn apply_hosts_at(path: &Path, content: &str) -> Result<Value, String> {
    if content.len() > MAX_HOSTS_BYTES {
        return Err("hosts.apply: content exceeds 2 MiB".to_string());
    }
    let parent = path
        .parent()
        .ok_or_else(|| "hosts.apply: path has no parent directory".to_string())?;
    let mut backup: Option<String> = None;
    if path.exists() {
        let original =
            std::fs::read(path).map_err(|e| format!("hosts.apply: read original failed: {e}"))?;
        let backup_path = unique_backup_path(parent);
        std::fs::write(&backup_path, &original)
            .map_err(|e| format!("hosts.apply: write backup failed: {e}"))?;
        backup = Some(backup_path.to_string_lossy().to_string());
    }
    let temp = parent.join(format!(
        ".hosts.tmp-{}-{}",
        std::process::id(),
        timestamp_ms()
    ));
    std::fs::write(&temp, content.as_bytes())
        .map_err(|e| format!("hosts.apply: write temp failed: {e}"))?;
    if let Err(error) = std::fs::rename(&temp, path) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("hosts.apply: replace failed: {error}"));
    }
    Ok(json!({
        "applied": true,
        "path": path.to_string_lossy(),
        "backup": backup,
        "bytes": content.len(),
        "lines": content.lines().count()
    }))
}

/// 找同目录最新的 `hosts.bak-*`（mtime 优先、文件名次之），原样写回 hosts。
pub fn restore_latest_hosts_at(path: &Path) -> Result<Value, String> {
    let parent = path
        .parent()
        .ok_or_else(|| "hosts.restore: path has no parent directory".to_string())?;
    let entries =
        std::fs::read_dir(parent).map_err(|e| format!("hosts.restore: read dir failed: {e}"))?;
    let mut best: Option<(u128, String, PathBuf)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("hosts.bak-") {
            continue;
        }
        let modified = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let candidate = (modified, name, entry.path());
        let is_newer = match &best {
            None => true,
            Some((m, n, _)) => candidate.0 > *m || (candidate.0 == *m && candidate.1 > *n),
        };
        if is_newer {
            best = Some(candidate);
        }
    }
    let (_, _, backup_path) =
        best.ok_or_else(|| "hosts.restore: no hosts.bak-* backup found".to_string())?;
    let data = std::fs::read(&backup_path)
        .map_err(|e| format!("hosts.restore: read backup failed: {e}"))?;
    let temp = parent.join(format!(
        ".hosts.restore.tmp-{}-{}",
        std::process::id(),
        timestamp_ms()
    ));
    std::fs::write(&temp, &data).map_err(|e| format!("hosts.restore: write temp failed: {e}"))?;
    if let Err(error) = std::fs::rename(&temp, path) {
        let _ = std::fs::remove_file(&temp);
        return Err(format!("hosts.restore: replace failed: {error}"));
    }
    Ok(json!({
        "restored": true,
        "path": path.to_string_lossy(),
        "backup": backup_path.to_string_lossy(),
        "bytes": data.len()
    }))
}

#[cfg(windows)]
fn apply_autostart(spec: &AutostartSpec) -> Result<Value, String> {
    use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_SET_VALUE, REG_BINARY};
    use winreg::{RegKey, RegValue};

    let location = allowed_autostart_root(&spec.root)
        .ok_or_else(|| format!("autostart.set_hklm: root not allowed: {}", spec.root))?;
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let approved = spec.root.starts_with("startup_approved");
    if approved {
        let key = hklm
            .open_subkey_with_flags(location, KEY_SET_VALUE | KEY_READ)
            .or_else(|_| hklm.create_subkey(location).map(|(key, _)| key))
            .map_err(|e| format!("autostart.set_hklm: open key failed: {e}"))?;
        let mut bytes = vec![0u8; 12];
        bytes[0] = if spec.enabled { 0x02 } else { 0x03 };
        let value = RegValue {
            bytes: bytes.into(),
            vtype: REG_BINARY,
        };
        key.set_raw_value(&spec.name, &value)
            .map_err(|e| format!("autostart.set_hklm: write StartupApproved failed: {e}"))?;
        Ok(json!({
            "action": "autostart.set_hklm", "root": spec.root, "name": spec.name,
            "enabled": spec.enabled, "status": "done", "valueType": "REG_BINARY"
        }))
    } else if spec.enabled {
        let command = spec.command.as_deref().ok_or_else(|| {
            "autostart.set_hklm: command is required when enabled=true".to_string()
        })?;
        let key = hklm
            .open_subkey_with_flags(location, KEY_SET_VALUE | KEY_READ)
            .or_else(|_| hklm.create_subkey(location).map(|(key, _)| key))
            .map_err(|e| format!("autostart.set_hklm: open key failed: {e}"))?;
        key.set_value(&spec.name, &command.to_string())
            .map_err(|e| format!("autostart.set_hklm: set value failed: {e}"))?;
        Ok(json!({
            "action": "autostart.set_hklm", "root": spec.root, "name": spec.name,
            "enabled": true, "status": "done", "valueType": "REG_SZ"
        }))
    } else {
        let key = hklm
            .open_subkey_with_flags(location, KEY_SET_VALUE | KEY_READ)
            .map_err(|e| format!("autostart.set_hklm: open key failed: {e}"))?;
        let removed = match key.delete_value(&spec.name) {
            Ok(()) => true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(e) => return Err(format!("autostart.set_hklm: delete value failed: {e}")),
        };
        Ok(json!({
            "action": "autostart.set_hklm", "root": spec.root, "name": spec.name,
            "enabled": false, "status": "done", "removed": removed
        }))
    }
}

#[cfg(not(windows))]
fn apply_autostart(spec: &AutostartSpec) -> Result<Value, String> {
    let _ = spec;
    Err("autostart.set_hklm: only supported on Windows".to_string())
}

fn execute_action(action: &str, params: &Value) -> Result<Value, String> {
    match action {
        "memory.clean" => run_memory_clean(params),
        "memory.trim_working_set" => run_trim_working_set(params),
        "net.flush_dns"
        | "net.reset_winsock"
        | "net.reset_tcpip"
        | "net.clear_arp"
        | "net.reset_proxy"
        | "net.reset_network_adapter" => run_net_action(action),
        "hosts.apply" => {
            let content = hosts_apply_content(params)?;
            apply_hosts_at(&hosts_file_path(), content)
        }
        "hosts.restore" => restore_latest_hosts_at(&hosts_file_path()),
        "autostart.set_hklm" => {
            let spec = validate_autostart_params(params)?;
            apply_autostart(&spec)
        }
        "proxy.tun_enable" => run_tun_enable(params),
        "proxy.tun_disable" => run_tun_disable(params),
        other => Err(format!("action not implemented: {other}")),
    }
}

fn validate_action_params(action: &str, params: &Value) -> Result<(), String> {
    match action {
        "memory.clean" => validate_memory_clean_params(params),
        "memory.trim_working_set" => validate_trim_working_set_params(params).map(|_| ()),
        "net.flush_dns" | "net.reset_winsock" | "net.reset_tcpip" | "net.clear_arp"
        | "net.reset_proxy" | "hosts.restore" => validate_empty_params(action, params),
        "net.reset_network_adapter" => validate_adapter_params(params),
        "hosts.apply" => validate_hosts_apply_params(params),
        "autostart.set_hklm" => validate_autostart_params(params).map(|_| ()),
        "proxy.tun_enable" => validate_tun_enable_params(params).map(|_| ()),
        "proxy.tun_disable" => validate_tun_disable_params(params).map(|_| ()),
        _ => Ok(()),
    }
}

fn handle_line(line: &str) -> Value {
    let req: HelperRequest = match serde_json::from_str(line) {
        Ok(r) => r,
        Err(e) => return error_response("", "E_PROTOCOL", &format!("invalid JSON request: {e}")),
    };
    let id = req.id.clone();
    if req.v != 1 || id.is_empty() || req.nonce.is_empty() {
        return error_response(&id, "E_PROTOCOL", "v=1, id and nonce are required");
    }
    if req.timeout_ms > 60_000 {
        return error_response(&id, "E_INVALID_PARAMS", "timeout_ms must be <= 60000");
    }
    if !ALLOWED_ACTIONS.contains(&req.action.as_str()) {
        return error_response(
            &id,
            "E_FORBIDDEN_ACTION",
            &format!("action not in allowlist: {}", req.action),
        );
    }
    if let Err(message) = validate_action_params(&req.action, &req.params) {
        return error_response(&id, "E_INVALID_PARAMS", &message);
    }
    let action = req.action.clone();
    let params = req.params.clone();
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        execute_action(&action, &params)
    }));
    match outcome {
        Ok(Ok(data)) => json!({
            "v": PROTOCOL,
            "id": id,
            "ok": true,
            "data": data
        }),
        Ok(Err(message)) => error_response(&id, "E_INTERNAL", &message),
        Err(_) => error_response(&id, "E_INTERNAL", "helper action panicked"),
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Mode {
    Stdio,
    Pipe(String),
    Describe,
    Version,
}

fn validate_pipe_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > MAX_PIPE_NAME_LEN {
        return Err("--pipe: invalid pipe name length".to_string());
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err("--pipe: pipe name contains invalid characters".to_string());
    }
    Ok(())
}

fn parse_mode(args: &[String]) -> Result<Mode, String> {
    if args.iter().any(|a| a == "--version") {
        return Ok(Mode::Version);
    }
    if args.iter().any(|a| a == "--describe") {
        return Ok(Mode::Describe);
    }
    if args.iter().any(|a| a == "--stdio") {
        return Ok(Mode::Stdio);
    }
    if let Some(index) = args.iter().position(|a| a == "--pipe") {
        let name = args
            .get(index + 1)
            .ok_or_else(|| "--pipe requires a pipe name".to_string())?;
        validate_pipe_name(name)?;
        return Ok(Mode::Pipe(name.clone()));
    }
    Err("missing mode: use --pipe <name> or --stdio".to_string())
}

fn describe() -> Value {
    json!({
        "protocol": PROTOCOL,
        "version": VERSION,
        "phase": PHASE,
        "actions": ALLOWED_ACTIONS,
        "memoryCleanAreas": MEMORY_CLEAN_AREAS,
        "autostartRoots": AUTOSTART_ROOTS
    })
}

fn usage() {
    eprintln!("ut-helper — Useful Tool elevated helper (Phase 2B)");
    eprintln!("usage: ut-helper --pipe <name> | --stdio | --describe | --version");
}

fn run_stdio() -> i32 {
    let mut input = String::new();
    if let Err(e) = io::stdin().read_to_string(&mut input) {
        eprintln!("read stdin: {e}");
        return 1;
    }
    for line in input.lines().filter(|l| !l.trim().is_empty()) {
        let response = handle_line(line);
        println!(
            "{}",
            serde_json::to_string(&response).unwrap_or_else(|_| "{}".into())
        );
    }
    0
}

/// `--pipe <name>`: single exchange over `\\.\pipe\<name>` created by the main app.
/// Nothing is written to stdout; `BufReader::read_line` is bounded to one line.
fn run_pipe(name: &str) -> i32 {
    if let Err(message) = validate_pipe_name(name) {
        eprintln!("{message}");
        return 2;
    }
    let path = format!(r"\\.\pipe\{name}");
    let file = match std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&path)
    {
        Ok(file) => file,
        Err(error) => {
            eprintln!("open pipe {path}: {error}");
            return 1;
        }
    };
    let mut reader = BufReader::new(&file);
    let mut line = String::new();
    match reader.read_line(&mut line) {
        Ok(0) => {
            eprintln!("pipe closed before request");
            return 1;
        }
        Ok(_) => {}
        Err(error) => {
            eprintln!("read pipe: {error}");
            return 1;
        }
    }
    let response = handle_line(line.trim_end_matches(['\r', '\n']));
    let encoded = serde_json::to_string(&response).unwrap_or_else(|_| "{}".to_string());
    let mut writer = &file;
    if let Err(error) = writer
        .write_all(encoded.as_bytes())
        .and_then(|_| writer.write_all(b"\n"))
        .and_then(|_| writer.flush())
    {
        eprintln!("write pipe: {error}");
        return 1;
    }
    // Phase 2B: a successful `proxy.tun_enable` keeps this helper resident:
    // block here until the main process exits or the stop marker appears,
    // then tear the TUN Job Object down before exiting. Other actions stay
    // one-shot. (`--stdio` remains the legacy one-shot test path.)
    if is_tun_enable_running_response(&response) {
        wait_for_tun_shutdown();
    }
    0
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match parse_mode(&args) {
        Ok(Mode::Version) => println!("ut-helper {VERSION}"),
        Ok(Mode::Describe) => println!("{}", describe()),
        Ok(Mode::Stdio) => std::process::exit(run_stdio()),
        Ok(Mode::Pipe(name)) => std::process::exit(run_pipe(&name)),
        Err(message) => {
            eprintln!("{message}");
            usage();
            std::process::exit(2);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TUN_TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TunFixture {
        root: PathBuf,
        binary: PathBuf,
        config: PathBuf,
    }

    impl Drop for TunFixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn tun_fixture(label: &str) -> TunFixture {
        let seq = TUN_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "ut-helper-tun-test-{label}-{}-{}-{seq}",
            std::process::id(),
            timestamp_ms()
        ));
        let mihomo = root.join("mihomo");
        std::fs::create_dir_all(&mihomo).unwrap();
        let binary = mihomo.join("mihomo.exe");
        std::fs::write(&binary, b"MZ\x90\x00").unwrap();
        let config = mihomo.join("config.yaml");
        std::fs::write(&config, b"mixed-port: 7890\n").unwrap();
        TunFixture {
            root,
            binary,
            config,
        }
    }

    fn other_pid() -> u32 {
        let current = std::process::id();
        if current == u32::MAX {
            current - 1
        } else {
            current + 1
        }
    }

    fn tun_params(fixture: &TunFixture) -> Value {
        json!({
            "binary": fixture.binary.to_string_lossy(),
            "config": fixture.config.to_string_lossy(),
            "dataDir": fixture.root.to_string_lossy(),
            "mainPid": other_pid(),
        })
    }

    fn with_tun_field(fixture: &TunFixture, field: &str, value: Value) -> Value {
        let mut params = tun_params(fixture);
        params[field] = value;
        params
    }

    #[test]
    fn accepts_allowlisted_action() {
        let line = r#"{"v":1,"id":"abc","nonce":"n","action":"net.flush_dns","params":{},"timeout_ms":30000}"#;
        let r = handle_line(line);
        assert_eq!(r["ok"], true);
        assert_eq!(r["id"], "abc");
    }

    #[test]
    fn rejects_unknown_action() {
        let line = r#"{"v":1,"id":"abc","nonce":"n","action":"cmd.exe","params":{}}"#;
        let r = handle_line(line);
        assert_eq!(r["ok"], false);
        assert_eq!(r["error"]["code"], "E_FORBIDDEN_ACTION");
    }

    #[test]
    fn rejects_missing_nonce() {
        let line = r#"{"v":1,"id":"abc","action":"net.flush_dns"}"#;
        let r = handle_line(line);
        assert_eq!(r["error"]["code"], "E_PROTOCOL");
    }

    #[test]
    fn memory_clean_accepts_all_areas() {
        let line = json!({
            "v": 1, "id": "abc", "nonce": "n", "action": "memory.clean",
            "params": { "areas": MEMORY_CLEAN_AREAS }, "timeout_ms": 30000
        })
        .to_string();
        let r = handle_line(&line);
        assert_eq!(r["ok"], true);
        assert_eq!(r["data"]["action"], "memory.clean");
    }

    #[test]
    fn memory_clean_rejects_unknown_area() {
        let line = json!({
            "v": 1, "id": "abc", "nonce": "n", "action": "memory.clean",
            "params": { "areas": ["working_set", "not_a_real_area"] }
        })
        .to_string();
        let r = handle_line(&line);
        assert_eq!(r["ok"], false);
        assert_eq!(r["error"]["code"], "E_INVALID_PARAMS");
    }

    #[test]
    fn memory_clean_rejects_missing_areas() {
        let line = json!({
            "v": 1, "id": "abc", "nonce": "n", "action": "memory.clean", "params": {}
        })
        .to_string();
        let r = handle_line(&line);
        assert_eq!(r["ok"], false);
        assert_eq!(r["error"]["code"], "E_INVALID_PARAMS");
    }

    #[test]
    fn memory_clean_is_a_strict_whitelist() {
        for params in [
            json!({ "areas": ["working_set"], "extra": true }),
            json!({ "areas": ["working_set", "working_set"] }),
            json!({ "areas": ["working_set", 1] }),
            json!({ "areas": [] }),
        ] {
            let line = json!({
                "v": 1, "id": "abc", "nonce": "n", "action": "memory.clean", "params": params
            })
            .to_string();
            let r = handle_line(&line);
            assert_eq!(r["ok"], false, "should reject {params}");
            assert_eq!(r["error"]["code"], "E_INVALID_PARAMS");
        }
    }

    #[test]
    fn memory_clean_orders_areas_like_memreduct() {
        let selected = vec![
            "low_priority_standby_list".to_string(),
            "working_set".to_string(),
            "system_file_cache".to_string(),
            "modified_page_list".to_string(),
            "standby_list".to_string(),
        ];
        let ordered = ordered_memory_areas(&selected);
        let expected: Vec<String> = MEMORY_CLEAN_ORDER.iter().map(|s| s.to_string()).collect();
        assert_eq!(ordered, expected);
        assert_eq!(
            ordered_memory_areas(&["standby_list".to_string(), "working_set".to_string()]),
            vec!["working_set".to_string(), "standby_list".to_string()]
        );
        assert!(ordered_memory_areas(&[]).is_empty());
    }

    #[test]
    fn memory_clean_privileges_include_se_debug() {
        assert_eq!(MEMORY_PRIVILEGES.len(), 3);
        assert!(MEMORY_PRIVILEGES.contains(&"SeProfileSingleProcessPrivilege"));
        assert!(MEMORY_PRIVILEGES.contains(&"SeIncreaseQuotaPrivilege"));
        assert!(MEMORY_PRIVILEGES.contains(&"SeDebugPrivilege"));
    }

    #[test]
    fn memory_clean_step_constants_match_memreduct_order() {
        let areas: Vec<&str> = MEMORY_CLEAN_STEPS.iter().map(|step| step.area).collect();
        assert_eq!(areas, MEMORY_CLEAN_ORDER);
        assert_eq!(MEMORY_CLEAN_STEPS.len(), 5);
        assert_eq!(
            MEMORY_CLEAN_STEPS[0].kind,
            MemoryCleanStepKind::WorkingSet(MEMORY_EMPTY_WORKING_SETS)
        );
        assert_eq!(
            MEMORY_CLEAN_STEPS[1].kind,
            MemoryCleanStepKind::MemoryList(MEMORY_FLUSH_MODIFIED_LIST)
        );
        assert_eq!(MEMORY_CLEAN_STEPS[2].kind, MemoryCleanStepKind::FileCache);
        assert_eq!(
            MEMORY_CLEAN_STEPS[3].kind,
            MemoryCleanStepKind::MemoryList(MEMORY_PURGE_STANDBY_LIST)
        );
        assert_eq!(
            MEMORY_CLEAN_STEPS[4].kind,
            MemoryCleanStepKind::MemoryList(MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST)
        );
        assert_eq!(MEMORY_EMPTY_WORKING_SETS, 2);
        assert_eq!(MEMORY_FLUSH_MODIFIED_LIST, 3);
        assert_eq!(SYSTEM_FILE_CACHE_INFORMATION, 21);
        assert_eq!(MEMORY_PURGE_STANDBY_LIST, 4);
        assert_eq!(MEMORY_PURGE_LOW_PRIORITY_STANDBY_LIST, 5);
        assert_eq!(SYSTEM_COMBINE_PHYSICAL_MEMORY_INFORMATION, 130);
    }

    #[test]
    fn ntstatus_messages_keep_the_real_status_code() {
        assert_eq!(format_ntstatus(0), "NTSTATUS 0x00000000");
        assert_eq!(
            format_ntstatus(0xC000_0061u32 as i32),
            "NTSTATUS 0xC0000061"
        );
        let message = nt_set_failure_message(
            SYSTEM_MEMORY_LIST_INFORMATION,
            MEMORY_PURGE_STANDBY_LIST,
            0xC000_0061u32 as i32,
        );
        assert_eq!(message, "NtSetSystemInformation(80, 4) NTSTATUS 0xC0000061");
        assert!(message.contains("0x"));
    }

    #[test]
    fn page_counts_convert_to_megabytes_without_overflow() {
        assert_eq!(pages_to_mb(1024, 4096), 4);
        assert_eq!(pages_to_mb(0, 4096), 0);
        assert_eq!(pages_to_mb(1, 0), 0);
        assert_eq!(pages_to_mb(u64::MAX, u64::MAX), u64::MAX);
        assert_eq!(sum_pages(&[1, 2, 3, 4, 5, 6, 7, 8]), 36);
        assert_eq!(sum_pages(&[]), 0);
    }

    #[test]
    fn privilege_report_never_swallows_errors() {
        let report = privilege_report(&[
            ("SeProfileSingleProcessPrivilege", Ok(())),
            (
                "SeIncreaseQuotaPrivilege",
                Err("AdjustTokenPrivileges(SeIncreaseQuotaPrivilege) failed (5)".to_string()),
            ),
        ]);
        assert_eq!(report[0]["ok"], true);
        assert_eq!(report[0]["message"], "enabled");
        assert_eq!(report[1]["ok"], false);
        assert_eq!(
            report[1]["message"],
            "AdjustTokenPrivileges(SeIncreaseQuotaPrivilege) failed (5)"
        );
        assert!(!required_privileges_ok(&report));

        let ok_report = privilege_report(&[
            ("SeProfileSingleProcessPrivilege", Ok(())),
            ("SeIncreaseQuotaPrivilege", Ok(())),
        ]);
        assert!(required_privileges_ok(&ok_report));
    }

    #[test]
    fn memory_clean_helper_reports_execution_order_and_cache_deltas() {
        let line = json!({
            "v": 1, "id": "abc", "nonce": "n", "action": "memory.clean",
            "params": { "areas": ["standby_list", "working_set"] }
        })
        .to_string();
        let r = handle_line(&line);
        assert_eq!(r["ok"], true);
        assert_eq!(
            r["data"]["executionOrder"],
            json!(["working_set", "standby_list"])
        );
        assert_eq!(r["data"]["elevated"], false);
        assert_eq!(r["data"]["cacheAvailable"], false);
        assert_eq!(r["data"]["standbyAvailable"], false);
        assert_eq!(r["data"]["cacheFreedMb"], Value::Null);
        assert_eq!(r["data"]["standbyFreedMb"], Value::Null);
        assert_eq!(MEMORY_CLEAN_AREAS.len(), 5);
        assert_eq!(MEMORY_CLEAN_ORDER.len(), 5);
    }

    #[test]
    fn pipe_mode_parses_name() {
        let args = vec!["--pipe".to_string(), "useful-tool-helper-test".to_string()];
        assert_eq!(
            parse_mode(&args),
            Ok(Mode::Pipe("useful-tool-helper-test".to_string()))
        );
    }

    #[test]
    fn pipe_mode_rejects_missing_or_bad_name() {
        assert!(parse_mode(&["--pipe".to_string()]).is_err());
        assert!(parse_mode(&["--pipe".to_string(), "../evil".to_string()]).is_err());
        assert!(parse_mode(&["--stdio".to_string()]).is_ok());
    }

    #[test]
    fn describe_marks_phase_2b_and_clear_arp() {
        let d = describe();
        assert_eq!(d["phase"], "2B");
        assert!(ALLOWED_ACTIONS.contains(&"net.clear_arp"));
        assert!(ALLOWED_ACTIONS.contains(&"proxy.tun_enable"));
        assert!(ALLOWED_ACTIONS.contains(&"proxy.tun_disable"));
        assert!(d["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a == "net.clear_arp"));
        assert!(d["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a == "proxy.tun_enable"));
        assert!(d["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a == "proxy.tun_disable"));
        assert_eq!(
            d["actions"].as_array().unwrap().len(),
            ALLOWED_ACTIONS.len()
        );
    }

    #[test]
    fn net_steps_are_fixed_absolute_argv_arrays() {
        let (steps, restart) = net_steps("net.clear_arp").unwrap();
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0].program, "netsh.exe");
        assert_eq!(steps[0].args, &["interface", "ip", "delete", "arpcache"]);
        assert!(!restart);
        let (steps, restart) = net_steps("net.reset_winsock").unwrap();
        assert_eq!(steps[0].program, "netsh.exe");
        assert_eq!(steps[0].args, &["winsock", "reset"]);
        assert!(restart);
        assert!(net_steps("cmd.exe").is_none());
    }

    #[test]
    fn autostart_root_is_a_strict_whitelist() {
        assert_eq!(
            allowed_autostart_root("hklm"),
            Some(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Run")
        );
        assert!(allowed_autostart_root("wow6432").is_some());
        assert!(allowed_autostart_root("startup_approved_run").is_some());
        assert_eq!(
            allowed_autostart_root("startup_approved_run32"),
            Some(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32")
        );
        assert!(allowed_autostart_root("startup_approved_folder").is_some());
        assert!(allowed_autostart_root("HKEY_LOCAL_MACHINE").is_none());
        assert!(allowed_autostart_root("hklm\\..\\evil").is_none());
        assert!(allowed_autostart_root("hklm2").is_none());
    }

    #[test]
    fn autostart_params_reject_unknown_roots_and_fields() {
        let ok =
            json!({"root":"hklm","name":"Useful Tool","enabled":true,"command":"C:\\App\\a.exe"});
        assert!(validate_autostart_params(&ok).is_ok());
        assert!(
            validate_autostart_params(&json!({"root":"hku","name":"x","enabled":true})).is_err()
        );
        assert!(validate_autostart_params(
            &json!({"root":"hklm","name":"x","enabled":true,"command":"c","extra":1})
        )
        .is_err());
        assert!(
            validate_autostart_params(&json!({"root":"hklm","name":"a\\b","enabled":false}))
                .is_err()
        );
        assert!(
            validate_autostart_params(&json!({"root":"hklm","name":"x","enabled":true})).is_err()
        );
        assert!(
            validate_autostart_params(&json!({"root":"hklm","name":"","enabled":false})).is_err()
        );
        assert!(validate_autostart_params(
            &json!({"root":"startup_approved_run","name":"x","enabled":false})
        )
        .is_ok());
        assert!(validate_autostart_params(
            &json!({"root":"startup_approved_run32","name":"x","enabled":false})
        )
        .is_ok());
    }

    #[test]
    fn hosts_apply_creates_backup_and_restore_roundtrip() {
        let dir = std::env::temp_dir().join(format!(
            "ut-helper-hosts-test-{}-{}",
            std::process::id(),
            timestamp_ms()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("hosts");
        let original = "127.0.0.1 localhost\r\n";
        std::fs::write(&path, original).unwrap();
        let result = apply_hosts_at(&path, "127.0.0.1 localhost\n10.0.0.1 campus\n").unwrap();
        assert_eq!(result["applied"], true);
        let backup = result["backup"].as_str().unwrap().to_string();
        assert!(Path::new(&backup).exists());
        assert!(Path::new(&backup)
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("hosts.bak-"));
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "127.0.0.1 localhost\n10.0.0.1 campus\n"
        );
        let restored = restore_latest_hosts_at(&path).unwrap();
        assert_eq!(restored["restored"], true);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hosts_apply_rejects_oversize_and_extra_fields() {
        let big = "x".repeat(MAX_HOSTS_BYTES + 1);
        assert!(hosts_apply_content(&json!({"content": big})).is_err());
        assert!(hosts_apply_content(&json!({"content": "a", "path": "C:\\x"})).is_err());
        assert!(hosts_apply_content(&json!({})).is_err());
        assert!(validate_empty_params("hosts.restore", &json!({"x":1})).is_err());
        assert!(validate_empty_params("hosts.restore", &json!({})).is_ok());
        assert!(validate_empty_params("hosts.restore", &Value::Null).is_ok());
    }

    #[test]
    fn proxy_tun_is_no_longer_a_skeleton_in_phase_2b() {
        // The Phase 2A skeleton response is gone: tun_enable now demands its
        // strict parameter object, so the old empty params are rejected.
        let line = json!({
            "v":1, "id":"abc", "nonce":"n", "action":"proxy.tun_enable", "params": {}
        })
        .to_string();
        let r = handle_line(&line);
        assert_eq!(r["ok"], false);
        assert_eq!(r["error"]["code"], "E_INVALID_PARAMS");
        assert!(!r.to_string().contains("skeleton"));
        assert_eq!(describe()["phase"], "2B");
    }

    #[test]
    fn tun_enable_accepts_valid_staging_dir() {
        let fixture = tun_fixture("accept");
        let spec = validate_tun_enable_params(&tun_params(&fixture)).unwrap();
        assert_eq!(spec.binary, std::fs::canonicalize(&fixture.binary).unwrap());
        assert_eq!(spec.config, std::fs::canonicalize(&fixture.config).unwrap());
        assert_eq!(spec.data_dir, std::fs::canonicalize(&fixture.root).unwrap());
        assert_eq!(spec.main_pid, other_pid());
    }

    #[test]
    fn tun_enable_accepts_case_insensitive_binary_file_name() {
        let fixture = tun_fixture("case");
        let upper = fixture.binary.with_file_name("MIHOMO.EXE");
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "binary",
            json!(upper.to_string_lossy())
        ))
        .is_ok());
    }

    #[test]
    fn tun_enable_rejects_missing_binary_file() {
        let fixture = tun_fixture("nobinary");
        let missing = fixture.root.join("mihomo").join("mihomo.exe");
        std::fs::remove_file(&missing).unwrap();
        assert!(validate_tun_enable_params(&tun_params(&fixture)).is_err());
    }

    #[test]
    fn tun_enable_rejects_extra_fields() {
        let fixture = tun_fixture("extra");
        let params = with_tun_field(&fixture, "extra", json!(true));
        let err = validate_tun_enable_params(&params).unwrap_err();
        assert!(err.contains("unexpected field: extra"), "{err}");
        let params = with_tun_field(&fixture, "args", json!(["-x"]));
        assert!(validate_tun_enable_params(&params).is_err());
    }

    #[test]
    fn tun_enable_rejects_missing_required_fields() {
        let fixture = tun_fixture("missing");
        for field in TUN_ENABLE_FIELDS {
            let mut params = tun_params(&fixture);
            params.as_object_mut().unwrap().remove(*field);
            let err = validate_tun_enable_params(&params).unwrap_err();
            assert!(err.contains("is required"), "{field}: {err}");
        }
        assert!(validate_tun_enable_params(&json!({})).is_err());
        assert!(validate_tun_enable_params(&Value::Null).is_err());
    }

    #[test]
    fn tun_enable_rejects_wrong_types_and_empty_strings() {
        let fixture = tun_fixture("types");
        for field in ["binary", "config", "dataDir"] {
            assert!(
                validate_tun_enable_params(&with_tun_field(&fixture, field, json!(""))).is_err()
            );
            assert!(
                validate_tun_enable_params(&with_tun_field(&fixture, field, json!(42))).is_err()
            );
            assert!(
                validate_tun_enable_params(&with_tun_field(&fixture, field, json!(null))).is_err()
            );
        }
        for bad in [
            json!("123"),
            json!(-1),
            json!(1.5),
            json!(null),
            json!(true),
        ] {
            assert!(validate_tun_enable_params(&with_tun_field(&fixture, "mainPid", bad)).is_err());
        }
    }

    #[test]
    fn tun_enable_rejects_relative_paths() {
        let fixture = tun_fixture("relative");
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "binary",
            json!("mihomo.exe")
        ))
        .is_err());
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "config",
            json!("config.yaml")
        ))
        .is_err());
        assert!(
            validate_tun_enable_params(&with_tun_field(&fixture, "dataDir", json!("."))).is_err()
        );
    }

    #[test]
    fn tun_enable_rejects_non_mihomo_binary_names() {
        let fixture = tun_fixture("binname");
        let other = fixture.root.join("mihomo").join("other.exe");
        std::fs::copy(&fixture.binary, &other).unwrap();
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "binary",
            json!(other.to_string_lossy())
        ))
        .is_err());
        // A directory named mihomo.exe is not a file and must not pass.
        let directory_fixture = tun_fixture("bindir");
        std::fs::remove_file(&directory_fixture.binary).unwrap();
        std::fs::create_dir(&directory_fixture.binary).unwrap();
        assert!(validate_tun_enable_params(&tun_params(&directory_fixture)).is_err());
    }

    #[test]
    fn tun_enable_rejects_missing_or_invalid_mz_header() {
        let fixture = tun_fixture("mz");
        std::fs::write(&fixture.binary, b"not a PE file").unwrap();
        assert!(validate_tun_enable_params(&tun_params(&fixture)).is_err());
        std::fs::write(&fixture.binary, b"MM").unwrap();
        assert!(validate_tun_enable_params(&tun_params(&fixture)).is_err());
        std::fs::write(&fixture.binary, b"").unwrap();
        assert!(validate_tun_enable_params(&tun_params(&fixture)).is_err());
    }

    #[test]
    fn tun_enable_rejects_config_outside_mihomo() {
        let fixture = tun_fixture("outside");
        let root_config = fixture.root.join("config.yaml");
        std::fs::write(&root_config, b"x").unwrap();
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "config",
            json!(root_config.to_string_lossy())
        ))
        .is_err());
        let other_dir = fixture.root.join("other");
        std::fs::create_dir_all(&other_dir).unwrap();
        let other_config = other_dir.join("config.yaml");
        std::fs::write(&other_config, b"x").unwrap();
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "config",
            json!(other_config.to_string_lossy())
        ))
        .is_err());
        let prefix_dir = fixture.root.join("mihomo-evil");
        std::fs::create_dir_all(&prefix_dir).unwrap();
        let prefix_config = prefix_dir.join("config.yaml");
        std::fs::write(&prefix_config, b"x").unwrap();
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "config",
            json!(prefix_config.to_string_lossy())
        ))
        .is_err());
        // `..` traversal that canonicalizes back to the dataDir root.
        let traversal = fixture.root.join("mihomo").join("..").join("config.yaml");
        assert!(traversal.is_file());
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "config",
            json!(traversal.to_string_lossy())
        ))
        .is_err());
    }

    #[test]
    fn tun_enable_rejects_bad_data_dir_and_missing_mihomo_dir() {
        let fixture = tun_fixture("datadir");
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "dataDir",
            json!(fixture.root.join("missing").to_string_lossy())
        ))
        .is_err());
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "dataDir",
            json!(fixture.binary.to_string_lossy())
        ))
        .is_err());
        std::fs::remove_dir_all(fixture.root.join("mihomo")).unwrap();
        assert!(validate_tun_enable_params(&tun_params(&fixture)).is_err());
    }

    #[test]
    fn tun_enable_rejects_bad_main_pid() {
        let fixture = tun_fixture("pid");
        assert!(
            validate_tun_enable_params(&with_tun_field(&fixture, "mainPid", json!(0))).is_err()
        );
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "mainPid",
            json!(std::process::id())
        ))
        .is_err());
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "mainPid",
            json!(u32::MAX as u64 + 1)
        ))
        .is_err());
    }

    #[test]
    fn tun_enable_path_whitelist_is_fail_closed() {
        let fixture = tun_fixture("whitelist");
        // dataDir got moved one level down into its own mihomo child: the
        // derived `<dataDir>/mihomo` no longer exists -> reject.
        let nested = fixture.root.join("mihomo");
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "dataDir",
            json!(nested.to_string_lossy())
        ))
        .is_err());
        // A config in a sibling directory with a shared name prefix is not
        // in dataDir/mihomo: plain string prefix checks would be unsafe.
        let evil = fixture.root.join("mihomo2");
        std::fs::create_dir_all(&evil).unwrap();
        let sneaky = evil.join("config.yaml");
        std::fs::write(&sneaky, b"x").unwrap();
        assert!(validate_tun_enable_params(&with_tun_field(
            &fixture,
            "config",
            json!(sneaky.to_string_lossy())
        ))
        .is_err());
    }

    #[test]
    fn tun_disable_accepts_valid_dir_and_writes_stop_file() {
        let fixture = tun_fixture("disable");
        let result = run_tun_disable(&json!({
            "dataDir": fixture.root.to_string_lossy()
        }))
        .unwrap();
        let stop_file = std::fs::canonicalize(&fixture.root)
            .unwrap()
            .join("mihomo")
            .join("tun.stop");
        assert_eq!(result["action"], "proxy.tun_disable");
        assert_eq!(result["status"], "stopping");
        assert_eq!(result["stopFile"], stop_file.to_string_lossy().as_ref());
        assert_eq!(std::fs::read(&stop_file).unwrap(), b"stop");
    }

    #[test]
    fn tun_disable_creates_missing_mihomo_dir() {
        let root = std::env::temp_dir().join(format!(
            "ut-helper-tun-disable-nodir-{}-{}",
            std::process::id(),
            timestamp_ms()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let result = run_tun_disable(&json!({"dataDir": root.to_string_lossy()})).unwrap();
        assert!(Path::new(result["stopFile"].as_str().unwrap()).is_file());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn tun_disable_validation_is_fail_closed() {
        let fixture = tun_fixture("disablebad");
        let good = json!({"dataDir": fixture.root.to_string_lossy()});
        assert!(validate_tun_disable_params(&good).is_ok());
        assert!(validate_tun_disable_params(&with_tun_field(&fixture, "extra", json!(1))).is_err());
        assert!(validate_tun_disable_params(&json!({})).is_err());
        assert!(validate_tun_disable_params(&json!({"dataDir": "relative\\dir"})).is_err());
        assert!(validate_tun_disable_params(&json!({"dataDir": 7})).is_err());
        assert!(validate_tun_disable_params(&json!({"dataDir": ""})).is_err());
        assert!(validate_tun_disable_params(
            &json!({"dataDir": fixture.root.join("missing").to_string_lossy()})
        )
        .is_err());
        assert!(validate_tun_disable_params(&json!({"dataDir": [1]})).is_err());
    }

    #[test]
    fn tun_enable_running_response_gate_is_exact() {
        assert!(is_tun_enable_running_response(&json!({
            "ok": true,
            "data": {"action": "proxy.tun_enable", "status": "running"}
        })));
        assert!(!is_tun_enable_running_response(&json!({
            "ok": true,
            "data": {"action": "proxy.tun_enable", "status": "stopping"}
        })));
        assert!(!is_tun_enable_running_response(&json!({
            "ok": false,
            "data": {"action": "proxy.tun_enable", "status": "running"}
        })));
        assert!(!is_tun_enable_running_response(&json!({
            "ok": true,
            "data": {"action": "proxy.tun_disable", "status": "running"}
        })));
    }

    #[test]
    fn str_validation_rejects_bad_adapter_name() {
        assert!(validate_adapter_params(&json!({"name":"以太网"})).is_ok());
        assert!(validate_adapter_params(&json!({"name":"a; calc"})).is_err());
        assert!(validate_adapter_params(&json!({"name":"x","extra":1})).is_err());
    }
}
