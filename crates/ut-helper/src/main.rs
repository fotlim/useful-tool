//! `ut-helper` — Useful Tool 独立提权辅助可执行文件（Phase 2A）。
//!
//! 设计红线：主程序永远普通用户权限；只有本程序按需通过 UAC 启动。
//! 协议见 docs/HELPER_PROTOCOL.md。
//!
//! 入口：
//!   --pipe <name>   主路径：连接主端 `CreateNamedPipeW` 创建的受限 Named Pipe，单次交换
//!   --stdio         legacy / 测试路径：stdin/stdout 多行 NDJSON
//!   --describe      输出协议元数据（actions / memoryCleanAreas / phase）
//!   --version       输出版本

#![cfg_attr(test, allow(dead_code))]

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const PROTOCOL: &str = "useful-tool-helper/v1";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const PHASE: &str = "2A";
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

#[derive(Clone, Copy)]
struct MemSnapshot {
    total_mb: u64,
    avail_mb: u64,
}

fn snapshot_json(s: MemSnapshot) -> Value {
    json!({"totalMb": s.total_mb, "availableMb": s.avail_mb})
}

#[cfg(windows)]
fn memory_snapshot() -> MemSnapshot {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    unsafe {
        let mut status: MEMORYSTATUSEX = std::mem::zeroed();
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if GlobalMemoryStatusEx(&mut status) == 0 {
            return MemSnapshot {
                total_mb: 0,
                avail_mb: 0,
            };
        }
        MemSnapshot {
            total_mb: status.ullTotalPhys / (1024 * 1024),
            avail_mb: status.ullAvailPhys / (1024 * 1024),
        }
    }
}

#[cfg(not(windows))]
fn memory_snapshot() -> MemSnapshot {
    MemSnapshot {
        total_mb: 0,
        avail_mb: 0,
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
            return Err(format!("privilege not held: {name}"));
        }
        Ok(())
    }
}

#[cfg(windows)]
fn memory_privilege_report() -> Vec<Value> {
    [
        "SeProfileSingleProcessPrivilege",
        "SeIncreaseQuotaPrivilege",
    ]
    .iter()
    .map(|name| match enable_privilege(name) {
        Ok(()) => json!({"name": name, "ok": true, "message": "enabled"}),
        Err(message) => json!({"name": name, "ok": false, "message": message}),
    })
    .collect()
}

#[cfg(windows)]
fn clean_working_set_area() -> (bool, String) {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError};
    use windows_sys::Win32::System::ProcessStatus::{EmptyWorkingSet, EnumProcesses};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA,
    };

    unsafe {
        let mut pids: Vec<u32> = vec![0; 4096];
        let mut needed: u32 = 0;
        if EnumProcesses(
            pids.as_mut_ptr(),
            (pids.len() * std::mem::size_of::<u32>()) as u32,
            &mut needed,
        ) == 0
        {
            return (false, format!("EnumProcesses failed ({})", GetLastError()));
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
        let ok = succeeded > 0 || failed == 0;
        (
            ok,
            format!(
                "EnumProcesses {count} 项，EmptyWorkingSet 成功 {succeeded} 个、失败 {failed} 个"
            ),
        )
    }
}

#[cfg(windows)]
fn nt_set_system_information(class: u32, command: u32) -> Result<i32, String> {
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
        let mut value = command;
        let status = func(class, &mut value as *mut u32 as *mut c_void, 4);
        FreeLibrary(ntdll);
        Ok(status)
    }
}

#[cfg(windows)]
fn nt_memory_list_command(command: u32) -> (bool, String) {
    match nt_set_system_information(80, command) {
        Ok(0) => (true, format!("NtSetSystemInformation(80, {command}) ok")),
        Ok(status) => (
            false,
            format!(
                "NtSetSystemInformation(80, {command}) NTSTATUS 0x{:08X}",
                status as u32
            ),
        ),
        Err(message) => (false, message),
    }
}

#[cfg(windows)]
fn clean_system_file_cache_area() -> (bool, String) {
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::System::Memory::SetSystemFileCacheSize;

    let ok = unsafe { SetSystemFileCacheSize(usize::MAX, usize::MAX, 0) };
    if ok != 0 {
        (
            true,
            "SetSystemFileCacheSize(usize::MAX, usize::MAX, 0) ok".to_string(),
        )
    } else {
        (
            false,
            format!("SetSystemFileCacheSize failed ({})", unsafe {
                GetLastError()
            }),
        )
    }
}

#[cfg(windows)]
fn run_memory_area(area: &str) -> (bool, String) {
    match area {
        "working_set" => clean_working_set_area(),
        "system_file_cache" => clean_system_file_cache_area(),
        "standby_list" => nt_memory_list_command(4),
        "low_priority_standby_list" => nt_memory_list_command(5),
        "modified_page_list" => nt_memory_list_command(3),
        other => (false, format!("unknown memory area: {other}")),
    }
}

#[cfg(all(windows, not(test)))]
fn run_memory_clean(params: &Value) -> Result<Value, String> {
    let areas = memory_clean_areas(params);
    let before = memory_snapshot();
    let privileges = memory_privilege_report();
    let mut results = Vec::new();
    for area in &areas {
        let (ok, message) = run_memory_area(area);
        results.push(json!({"area": area, "ok": ok, "message": message}));
    }
    let after = memory_snapshot();
    let freed_mb = after.avail_mb as i64 - before.avail_mb as i64;
    Ok(json!({
        "action": "memory.clean",
        "status": "done",
        "areas": results,
        "before": snapshot_json(before),
        "after": snapshot_json(after),
        "freedMb": freed_mb,
        "privileges": privileges
    }))
}

#[cfg(test)]
fn run_memory_clean(params: &Value) -> Result<Value, String> {
    // Unit tests must never purge the developer machine's standby lists.
    let areas = memory_clean_areas(params);
    let results: Vec<Value> = areas
        .iter()
        .map(|area| json!({"area": area, "ok": true, "message": "test-skipped"}))
        .collect();
    Ok(json!({
        "action": "memory.clean",
        "status": "test-skipped",
        "areas": results,
        "before": {"totalMb": 0, "availableMb": 0},
        "after": {"totalMb": 0, "availableMb": 0},
        "freedMb": 0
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
        "proxy.tun_enable" | "proxy.tun_disable" => Ok(json!({
            "action": action, "status": "skeleton", "phase": "2B"
        })),
        other => Err(format!("action not implemented: {other}")),
    }
}

fn validate_action_params(action: &str, params: &Value) -> Result<(), String> {
    match action {
        "memory.clean" => validate_memory_clean_params(params),
        "memory.trim_working_set" => validate_trim_working_set_params(params).map(|_| ()),
        "net.flush_dns" | "net.reset_winsock" | "net.reset_tcpip" | "net.clear_arp"
        | "net.reset_proxy" | "hosts.restore" | "proxy.tun_enable" | "proxy.tun_disable" => {
            validate_empty_params(action, params)
        }
        "net.reset_network_adapter" => validate_adapter_params(params),
        "hosts.apply" => validate_hosts_apply_params(params),
        "autostart.set_hklm" => validate_autostart_params(params).map(|_| ()),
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
    eprintln!("ut-helper — Useful Tool elevated helper (Phase 2A)");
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
    fn describe_marks_phase_2a_and_clear_arp() {
        let d = describe();
        assert_eq!(d["phase"], "2A");
        assert!(ALLOWED_ACTIONS.contains(&"net.clear_arp"));
        assert!(d["actions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a == "net.clear_arp"));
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
    fn proxy_tun_stays_skeleton_for_phase_2b() {
        let line = json!({
            "v":1, "id":"abc", "nonce":"n", "action":"proxy.tun_enable", "params": {}
        })
        .to_string();
        let r = handle_line(&line);
        assert_eq!(r["ok"], true);
        assert_eq!(r["data"]["status"], "skeleton");
        assert_eq!(r["data"]["phase"], "2B");
    }

    #[test]
    fn str_validation_rejects_bad_adapter_name() {
        assert!(validate_adapter_params(&json!({"name":"以太网"})).is_ok());
        assert!(validate_adapter_params(&json!({"name":"a; calc"})).is_err());
        assert!(validate_adapter_params(&json!({"name":"x","extra":1})).is_err());
    }
}
