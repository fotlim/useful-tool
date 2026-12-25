//! Client for the independent elevated helper (`crates/ut-helper`).
//!
//! Security model: the main app is NEVER elevated. Only actions on the explicit
//! allowlist may be sent to `ut-helper.exe --stdio`, one request per process.
//! See docs/HELPER_PROTOCOL.md for the wire protocol and prompt policy.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const HELPER_PROTOCOL_VERSION: &str = "useful-tool-helper/v1";
pub const DEFAULT_TIMEOUT_MS: u64 = 30_000;

/// Only these exact action ids may cross the privilege boundary.
pub const ALLOWED_ACTIONS: &[&str] = &[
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

/// The only memory areas `memory.clean` accepts. Keep in sync with ut-helper
/// (`crates/ut-helper/src/main.rs::MEMORY_CLEAN_AREAS`) and app_state::MEMORY_AREA_IDS.
pub const MEMORY_CLEAN_AREAS: &[&str] = &[
    "working_set",
    "system_file_cache",
    "standby_list",
    "low_priority_standby_list",
    "modified_page_list",
];

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HelperRequest {
    pub v: u8,
    pub id: String,
    pub nonce: String,
    pub action: String,
    #[serde(default)]
    pub params: Value,
    #[serde(default)]
    pub timeout_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperError {
    pub code: String,
    pub message: String,
}

pub fn is_action_allowed(action: &str) -> bool {
    ALLOWED_ACTIONS.contains(&action)
}

/// Strict, fail-closed validation for `memory.clean` params.
///
/// The object may contain ONLY `areas`: a non-empty array of unique strings drawn
/// from [`MEMORY_CLEAN_AREAS`]. Anything else is rejected.
pub fn validate_memory_clean_params(params: &Value) -> Result<(), String> {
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

pub fn helper_path() -> PathBuf {
    if let Some(custom) = std::env::var_os("USEFUL_TOOL_HELPER") {
        return PathBuf::from(custom);
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("ut-helper.exe")))
        .unwrap_or_else(|| PathBuf::from("ut-helper.exe"))
}

// ---------------------------------------------------------------------------
// Phase 2B: TUN stop marker helpers (no elevation required)
// ---------------------------------------------------------------------------

/// Path of the TUN stop marker: `<data_dir>/mihomo/tun.stop`.
pub fn tun_stop_file(data_dir: &Path) -> PathBuf {
    data_dir.join("mihomo").join("tun.stop")
}

/// Build the exact `proxy.tun_enable` params object expected by ut-helper:
/// `{ binary, config, dataDir, mainPid }`.
pub fn build_tun_enable_params(
    binary: &Path,
    config: &Path,
    data_dir: &Path,
    main_pid: u32,
) -> Value {
    serde_json::json!({
        "binary": binary.to_string_lossy(),
        "config": config.to_string_lossy(),
        "dataDir": data_dir.to_string_lossy(),
        "mainPid": main_pid,
    })
}

/// Stop a resident TUN helper WITHOUT elevation: write the stop marker
/// `<data_dir>/mihomo/tun.stop` directly. The resident helper polls this file
/// every 100 ms and then tears down its mihomo Job Object.
pub fn request_tun_disable(data_dir: &Path) -> Result<Value, String> {
    if !data_dir.is_absolute() {
        return Err("proxy.tun_disable: dataDir must be absolute".to_string());
    }
    if !data_dir.is_dir() {
        return Err(format!(
            "proxy.tun_disable: dataDir is not an existing directory: {}",
            data_dir.display()
        ));
    }
    let mihomo_dir = data_dir.join("mihomo");
    std::fs::create_dir_all(&mihomo_dir)
        .map_err(|e| format!("proxy.tun_disable: create mihomo dir failed: {e}"))?;
    let stop_file = tun_stop_file(data_dir);
    std::fs::write(&stop_file, b"stop")
        .map_err(|e| format!("proxy.tun_disable: write stop file failed: {e}"))?;
    Ok(serde_json::json!({
        "action": "proxy.tun_disable",
        "status": "stopping",
        "stopFile": stop_file.to_string_lossy(),
    }))
}

/// Remove a stale `<data_dir>/mihomo/tun.stop` before a new tun_enable.
/// A missing stop file is success; real IO errors are returned.
pub fn clear_tun_stop(data_dir: &Path) -> Result<(), String> {
    let stop_file = tun_stop_file(data_dir);
    match std::fs::remove_file(&stop_file) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("clear_tun_stop: {e}")),
    }
}

pub fn build_request(action: &str, params: Value) -> Result<HelperRequest, String> {
    if !is_action_allowed(action) {
        return Err(format!(
            "E_FORBIDDEN_ACTION: {action} is not in the helper security allowlist"
        ));
    }
    if action == "memory.clean" {
        if let Err(message) = validate_memory_clean_params(&params) {
            return Err(format!("E_INVALID_PARAMS: {message}"));
        }
    }
    Ok(HelperRequest {
        v: 1,
        id: uuid::Uuid::new_v4().to_string(),
        nonce: uuid::Uuid::new_v4().simple().to_string(),
        action: action.to_string(),
        params,
        timeout_ms: DEFAULT_TIMEOUT_MS,
    })
}

fn validate_response(raw: &str, expected_id: &str) -> Result<Value, String> {
    let parsed: Value =
        serde_json::from_str(raw).map_err(|e| format!("invalid helper response: {e}"))?;
    if parsed.get("id").and_then(Value::as_str) != Some(expected_id) {
        return Err("helper response id mismatch".into());
    }
    if parsed.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(parsed.get("data").cloned().unwrap_or(Value::Null));
    }
    let code = parsed
        .pointer("/error/code")
        .and_then(Value::as_str)
        .unwrap_or("E_HELPER");
    let message = parsed
        .pointer("/error/message")
        .and_then(Value::as_str)
        .unwrap_or("helper failed");
    Err(format!("{code}: {message}"))
}

pub const PIPE_NAME_PREFIX: &str = r"\\.\pipe\useful-tool-helper-";

/// Name of the per-invocation named pipe: `\\.\pipe\useful-tool-helper-<uuid>`.
/// Pure so the exact prefix/length are unit-testable without touching Win32.
pub fn pipe_name_for(uuid: &str) -> String {
    format!("{PIPE_NAME_PREFIX}{uuid}")
}

/// Stable mapping from a `ShellExecuteExW` `GetLastError()` code.
/// 1223 = ERROR_CANCELLED: the user declined the UAC prompt. Never retry automatically.
pub fn map_shell_execute_error(code: u32) -> String {
    if code == 1223 {
        "E_UAC_DECLINED: user cancelled UAC elevation".to_string()
    } else {
        format!("E_HELPER_LAUNCH: ShellExecuteExW failed ({code})")
    }
}

/// Phase 2A real elevation path (Windows).
///
/// Security brief: the server pipe is created with a protected DACL that grants
/// full access only to the current user SID and built-in Administrators (SDDL
/// `D:P(A;;GA;;;<current-user-SID>)(A;;GA;;;BA)`), one instance, byte mode.
/// The elevated helper is launched with `ShellExecuteExW(lpVerb="runas")` and
/// the only command-line parameter is the random `--pipe <name>` path. No user
/// input crosses the command line; the request travels as JSON over the pipe.
#[cfg(windows)]
mod elevated {
    use super::{map_shell_execute_error, pipe_name_for, validate_response, HelperRequest};
    use serde_json::Value;
    use std::ffi::{c_void, OsStr};
    use std::fs::File;
    use std::io::{BufRead, BufReader, Write};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{FromRawHandle, RawHandle};
    use std::path::Path;
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, LocalFree, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE,
        WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY,
        TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::PIPE_ACCESS_DUPLEX;
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetExitCodeProcess, OpenProcessToken, TerminateProcess,
        WaitForSingleObject,
    };
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

    const PIPE_BUFFER_BYTES: u32 = 64 * 1024;

    struct OwnedHandle(HANDLE);

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_null() && self.0 != INVALID_HANDLE_VALUE {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    impl OwnedHandle {
        fn into_file(self) -> File {
            let handle = self.0;
            std::mem::forget(self);
            unsafe { File::from_raw_handle(handle as RawHandle) }
        }
    }

    fn wide(value: &OsStr) -> Vec<u16> {
        value.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn wide_str(value: &str) -> Vec<u16> {
        wide(OsStr::new(value))
    }

    /// OpenProcessToken(TOKEN_QUERY) -> GetTokenInformation(TokenUser) ->
    /// ConvertSidToStringSidW; returns the current user SID string (S-1-5-21-...).
    unsafe fn current_user_sid_string() -> Result<String, String> {
        let mut token: HANDLE = null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(format!(
                "E_HELPER_PIPE: OpenProcessToken failed ({})",
                GetLastError()
            ));
        }
        let mut needed: u32 = 0;
        GetTokenInformation(token, TokenUser, null_mut(), 0, &mut needed);
        if needed == 0 {
            CloseHandle(token);
            return Err("E_HELPER_PIPE: GetTokenInformation returned no size".to_string());
        }
        let mut buffer = vec![0u8; needed as usize];
        let ok = GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr() as *mut c_void,
            needed,
            &mut needed,
        );
        CloseHandle(token);
        if ok == 0 {
            return Err(format!(
                "E_HELPER_PIPE: GetTokenInformation failed ({})",
                GetLastError()
            ));
        }
        let token_user = &*(buffer.as_ptr() as *const TOKEN_USER);
        let mut sid_ptr: windows_sys::core::PWSTR = null_mut();
        if ConvertSidToStringSidW(token_user.User.Sid, &mut sid_ptr) == 0 {
            return Err(format!(
                "E_HELPER_PIPE: ConvertSidToStringSidW failed ({})",
                GetLastError()
            ));
        }
        let mut len = 0usize;
        while *sid_ptr.add(len) != 0 {
            len += 1;
        }
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(sid_ptr, len));
        LocalFree(sid_ptr as *mut c_void);
        Ok(sid)
    }

    /// Build the SDDL SD, make a SECURITY_ATTRIBUTES and create the one-instance
    /// duplex byte-mode pipe. The SD is freed immediately after CreateNamedPipeW.
    unsafe fn create_restricted_pipe(pipe_name: &str) -> Result<OwnedHandle, String> {
        let sid = current_user_sid_string()?;
        let sddl = format!("D:P(A;;GA;;;{sid})(A;;GA;;;BA)");
        let sddl_w = wide_str(&sddl);
        let mut sd: PSECURITY_DESCRIPTOR = null_mut();
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl_w.as_ptr(),
            1, // SDDL_REVISION_1
            &mut sd,
            null_mut(),
        ) == 0
        {
            return Err(format!(
                "E_HELPER_PIPE: ConvertStringSecurityDescriptorToSecurityDescriptorW failed ({})",
                GetLastError()
            ));
        }
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd,
            bInheritHandle: 0,
        };
        let name_w = wide_str(pipe_name);
        let handle = CreateNamedPipeW(
            name_w.as_ptr(),
            PIPE_ACCESS_DUPLEX,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT,
            1, // nMaxInstances
            PIPE_BUFFER_BYTES,
            PIPE_BUFFER_BYTES,
            0,
            &sa,
        );
        LocalFree(sd as *mut c_void);
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return Err(format!(
                "E_HELPER_PIPE: CreateNamedPipeW failed ({})",
                GetLastError()
            ));
        }
        Ok(OwnedHandle(handle))
    }

    /// `ShellExecuteExW(lpVerb="runas", lpFile=helper_path, lpParameters="--pipe <name>",
    /// nShow=SW_HIDE, fMask=SEE_MASK_NOCLOSEPROCESS)`.
    fn launch_elevated(helper_path: &Path, pipe_name: &str) -> Result<OwnedHandle, String> {
        let file_w = wide(helper_path.as_os_str());
        let parameters = format!("--pipe {pipe_name}");
        let parameters_w = wide_str(&parameters);
        let verb_w = wide_str("runas");
        let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
        info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        info.fMask = SEE_MASK_NOCLOSEPROCESS;
        info.hwnd = null_mut();
        info.lpVerb = verb_w.as_ptr();
        info.lpFile = file_w.as_ptr();
        info.lpParameters = parameters_w.as_ptr();
        info.lpDirectory = null();
        info.nShow = SW_HIDE;
        let ok = unsafe { ShellExecuteExW(&mut info) };
        if ok == 0 {
            return Err(map_shell_execute_error(unsafe { GetLastError() }));
        }
        if info.hProcess.is_null() {
            return Err("E_HELPER_LAUNCH: ShellExecuteExW returned no process handle".to_string());
        }
        Ok(OwnedHandle(info.hProcess))
    }

    pub(super) fn call_helper_elevated_request(req: &HelperRequest) -> Result<Value, String> {
        let path = super::helper_path();
        if !path.is_file() {
            return Err(format!(
                "E_HELPER_MISSING: {} not found (run cargo build -p ut-helper)",
                path.display()
            ));
        }
        let pipe_name = pipe_name_for(&uuid::Uuid::new_v4().to_string());
        let pipe = unsafe { create_restricted_pipe(&pipe_name)? };
        let process = launch_elevated(&path, &pipe_name)?;

        // Blocking accept: the UAC prompt is synchronous in ShellExecuteExW and
        // the elevated helper connects to this pipe as its first action.
        let connected = unsafe { ConnectNamedPipe(pipe.0, null_mut()) };
        if connected == 0 {
            let code = unsafe { GetLastError() };
            if code != ERROR_PIPE_CONNECTED {
                return Err(format!("E_HELPER_PIPE: ConnectNamedPipe failed ({code})"));
            }
        }

        let mut file = pipe.into_file();
        let line = serde_json::to_string(req).map_err(|e| e.to_string())?;
        file.write_all(line.as_bytes())
            .and_then(|_| file.write_all(b"\n"))
            .and_then(|_| file.flush())
            .map_err(|e| format!("E_HELPER_IO: write request failed: {e}"))?;

        let mut response_line = String::new();
        {
            let mut reader = BufReader::new(&file);
            reader
                .read_line(&mut response_line)
                .map_err(|e| format!("E_HELPER_IO: read response failed: {e}"))?;
        }
        let trimmed = response_line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            return Err("E_HELPER_PROTOCOL: empty response from elevated helper".to_string());
        }
        let data = validate_response(trimmed, &req.id)?;

        // Phase 2B: `proxy.tun_enable` is the only resident action. On success
        // the helper stays alive (waiting for mainPid exit / tun.stop) instead
        // of exiting one-shot. Do NOT WaitForSingleObject for it: drop (close)
        // our process handle and return the response data immediately. If the
        // helper failed immediately, validate_response (or the empty read
        // above) has already returned Err before reaching this point.
        if req.action == "proxy.tun_enable" {
            drop(process);
            return Ok(data);
        }

        let timeout = if req.timeout_ms == 0 {
            super::DEFAULT_TIMEOUT_MS
        } else {
            req.timeout_ms
        };
        let wait = unsafe { WaitForSingleObject(process.0, timeout as u32) };
        if wait != WAIT_OBJECT_0 {
            unsafe {
                TerminateProcess(process.0, 1);
            }
            return Err(format!(
                "E_TIMEOUT: elevated helper did not exit within {timeout} ms"
            ));
        }
        let mut exit_code: u32 = 0;
        if unsafe { GetExitCodeProcess(process.0, &mut exit_code) } == 0 {
            return Err(format!(
                "E_HELPER_PROTOCOL: GetExitCodeProcess failed ({})",
                unsafe { GetLastError() }
            ));
        }
        if exit_code != 0 {
            return Err(format!(
                "E_HELPER_EXIT: elevated helper exited with code {exit_code}"
            ));
        }
        Ok(data)
    }
}

/// Elevated call: create a per-invocation named pipe with a current-user +
/// Administrators-only DACL, launch ut-helper via UAC (`runas`), send exactly
/// one request line and read one response line. Errors never loop/retry UAC.
pub fn call_helper_elevated(action: &str, params: Value) -> Result<Value, String> {
    let req = build_request(action, params)?;
    #[cfg(windows)]
    {
        elevated::call_helper_elevated_request(&req)
    }
    #[cfg(not(windows))]
    {
        let _ = req;
        Err("E_HELPER_UNSUPPORTED: elevated helper requires Windows".to_string())
    }
}

/// Default dispatcher used by the `helper_call` command.
/// On Windows this is the real UAC path; `USEFUL_TOOL_HELPER_STDIO=1` forces
/// the legacy `--stdio` path (used by tests/dev). Non-Windows falls back to stdio.
pub fn call_helper_auto(action: &str, params: Value) -> Result<Value, String> {
    let use_stdio = std::env::var("USEFUL_TOOL_HELPER_STDIO")
        .map(|value| value == "1")
        .unwrap_or(false);
    if use_stdio || cfg!(not(windows)) {
        call_helper(action, params)
    } else {
        call_helper_elevated(action, params)
    }
}

/// Legacy/test one-shot `--stdio` call: spawn ut-helper.exe, write one request
/// line to stdin, read stdout line, validate the response. Kept for
/// `USEFUL_TOOL_HELPER_STDIO=1` and non-Windows tests.
pub fn call_helper(action: &str, params: Value) -> Result<Value, String> {
    let req = build_request(action, params)?;
    let path = helper_path();
    if !path.is_file() {
        return Err(format!(
            "E_HELPER_MISSING: {} not found (run cargo build -p ut-helper)",
            path.display()
        ));
    }
    let raw = serde_json::to_string(&req).map_err(|e| e.to_string())?;
    let mut command = Command::new(&path);
    command
        .arg("--stdio")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("spawn ut-helper: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(raw.as_bytes())
            .map_err(|e| format!("write helper: {e}"))?;
        stdin.write_all(b"\n").ok();
    }
    let output = child
        .wait_with_output()
        .map_err(|e| format!("wait ut-helper: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "ut-helper exited with {:?}: {}",
            output.status.code(),
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    validate_response(String::from_utf8_lossy(&output.stdout).trim(), &req.id)
}

#[tauri::command]
pub fn helper_actions() -> Vec<String> {
    ALLOWED_ACTIONS.iter().map(|s| s.to_string()).collect()
}

#[tauri::command]
pub fn helper_available() -> bool {
    helper_path().is_file()
}

#[tauri::command]
pub fn helper_call(action: String, params: Option<Value>) -> Result<Value, String> {
    call_helper_auto(&action, params.unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_blocks_arbitrary_shell() {
        assert!(is_action_allowed("net.flush_dns"));
        assert!(!is_action_allowed("cmd.exe /c whoami"));
        assert!(build_request("cmd.exe", Value::Null).is_err());
    }

    #[test]
    fn request_has_protocol_version_and_nonce() {
        let r = build_request("memory.trim_working_set", serde_json::json!({"pid": 1})).unwrap();
        assert_eq!(r.v, 1);
        assert_eq!(r.timeout_ms, 30000);
        assert!(!r.nonce.is_empty());
    }

    #[test]
    fn response_id_mismatch_is_rejected() {
        let raw = r#"{"v":"useful-tool-helper/v1","id":"other","ok":true,"data":{}}"#;
        assert!(validate_response(raw, "expected").is_err());
    }

    #[test]
    fn memory_clean_is_an_allowed_action() {
        assert!(is_action_allowed("memory.clean"));
        assert!(ALLOWED_ACTIONS.contains(&"memory.clean"));
    }

    #[test]
    fn memory_clean_accepts_all_five_areas() {
        let params = serde_json::json!({ "areas": MEMORY_CLEAN_AREAS });
        assert!(validate_memory_clean_params(&params).is_ok());
        assert!(build_request("memory.clean", params).is_ok());
    }

    #[test]
    fn memory_clean_rejects_missing_and_empty_areas() {
        assert!(validate_memory_clean_params(&serde_json::json!({})).is_err());
        assert!(validate_memory_clean_params(&serde_json::json!(null)).is_err());
        assert!(validate_memory_clean_params(&serde_json::json!({"areas": []})).is_err());
        assert!(
            validate_memory_clean_params(&serde_json::json!({"areas": "working_set"})).is_err()
        );
    }

    #[test]
    fn memory_clean_rejects_unknown_and_non_string_areas() {
        assert!(validate_memory_clean_params(
            &serde_json::json!({"areas": ["working_set", "not_a_real_area"]})
        )
        .is_err());
        assert!(
            validate_memory_clean_params(&serde_json::json!({"areas": ["working_set", 1]}))
                .is_err()
        );
    }

    #[test]
    fn memory_clean_rejects_extra_fields_and_duplicates() {
        assert!(validate_memory_clean_params(
            &serde_json::json!({"areas": ["working_set"], "force": true})
        )
        .is_err());
        assert!(validate_memory_clean_params(
            &serde_json::json!({"areas": ["working_set", "working_set"]})
        )
        .is_err());
    }

    #[test]
    fn memory_clean_build_request_reports_e_invalid_params() {
        let err =
            build_request("memory.clean", serde_json::json!({"areas": ["bogus"]})).unwrap_err();
        assert!(err.starts_with("E_INVALID_PARAMS: "), "{err}");
        let err = build_request("memory.clean", serde_json::json!({})).unwrap_err();
        assert!(err.starts_with("E_INVALID_PARAMS: "), "{err}");
    }

    #[test]
    fn pipe_name_for_has_prefix_and_uuid_length() {
        let uuid = "123e4567-e89b-12d3-a456-426614174000";
        let name = pipe_name_for(uuid);
        assert_eq!(
            name,
            r"\\.\pipe\useful-tool-helper-123e4567-e89b-12d3-a456-426614174000"
        );
        assert!(name.starts_with(PIPE_NAME_PREFIX));
        assert_eq!(name.len(), PIPE_NAME_PREFIX.len() + uuid.len());
    }

    #[test]
    fn shell_execute_error_maps_uac_declined_without_retry() {
        assert_eq!(
            map_shell_execute_error(1223),
            "E_UAC_DECLINED: user cancelled UAC elevation"
        );
        let other = map_shell_execute_error(5);
        assert!(other.starts_with("E_HELPER_LAUNCH: "), "{other}");
        assert!(other.contains("(5)"), "{other}");
    }

    #[test]
    fn request_and_response_are_single_ndjson_lines() {
        let req = build_request("net.clear_arp", serde_json::json!({})).unwrap();
        let wire = serde_json::to_string(&req).unwrap();
        assert!(!wire.contains('\n'));
        assert_eq!(wire.lines().count(), 1);
        let raw = serde_json::json!({
            "v": HELPER_PROTOCOL_VERSION, "id": req.id, "ok": true,
            "data": {"action": "net.clear_arp", "status": "done"}
        })
        .to_string();
        assert_eq!(validate_response(&raw, &req.id).unwrap()["status"], "done");
        assert!(validate_response(&raw, "another-id").is_err());
    }

    #[test]
    fn clear_arp_is_an_allowed_action() {
        assert!(is_action_allowed("net.clear_arp"));
        assert!(ALLOWED_ACTIONS.contains(&"net.clear_arp"));
        assert!(build_request("net.clear_arp", serde_json::json!({})).is_ok());
    }

    fn tun_temp_dir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "ut-helper-client-tun-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn tun_actions_are_allowlisted() {
        assert!(is_action_allowed("proxy.tun_enable"));
        assert!(is_action_allowed("proxy.tun_disable"));
        assert!(ALLOWED_ACTIONS.contains(&"proxy.tun_enable"));
        assert!(ALLOWED_ACTIONS.contains(&"proxy.tun_disable"));
        assert!(build_request("proxy.tun_enable", serde_json::json!({})).is_ok());
        assert!(build_request("proxy.tun_disable", serde_json::json!({})).is_ok());
    }

    #[test]
    fn tun_stop_file_is_under_mihomo() {
        let dir = tun_temp_dir("stopfile");
        assert_eq!(tun_stop_file(&dir), dir.join("mihomo").join("tun.stop"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_tun_enable_params_has_exact_four_fields() {
        let params = build_tun_enable_params(
            Path::new(r"C:\data\mihomo\mihomo.exe"),
            Path::new(r"C:\data\mihomo\config.yaml"),
            Path::new(r"C:\data"),
            4321,
        );
        let obj = params.as_object().unwrap();
        assert_eq!(obj.len(), 4);
        assert_eq!(obj["binary"], r"C:\data\mihomo\mihomo.exe");
        assert_eq!(obj["config"], r"C:\data\mihomo\config.yaml");
        assert_eq!(obj["dataDir"], r"C:\data");
        assert_eq!(obj["mainPid"], 4321);
    }

    #[test]
    fn request_tun_disable_writes_stop_marker_in_temp_dir_only() {
        let dir = tun_temp_dir("disable");
        std::fs::create_dir_all(dir.join("mihomo")).unwrap();
        let result = request_tun_disable(&dir).unwrap();
        let stop_file = dir.join("mihomo").join("tun.stop");
        assert!(stop_file.is_file());
        assert_eq!(std::fs::read(&stop_file).unwrap(), b"stop");
        assert_eq!(result["action"], "proxy.tun_disable");
        assert_eq!(result["status"], "stopping");
        assert_eq!(result["stopFile"], stop_file.to_string_lossy().as_ref());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn request_tun_disable_rejects_missing_or_relative_dirs() {
        let dir = tun_temp_dir("disable-missing");
        let missing = dir.join("does-not-exist");
        assert!(request_tun_disable(&missing).is_err());
        assert!(request_tun_disable(Path::new("relative-dir")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn clear_tun_stop_removes_marker_and_ignores_absent() {
        let dir = tun_temp_dir("clear");
        let stop_file = tun_stop_file(&dir);
        std::fs::create_dir_all(stop_file.parent().unwrap()).unwrap();
        std::fs::write(&stop_file, b"stop").unwrap();
        assert!(stop_file.exists());
        assert!(clear_tun_stop(&dir).is_ok());
        assert!(!stop_file.exists());
        assert!(clear_tun_stop(&dir).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
