//! Client for the independent elevated helper (`crates/ut-helper`).
//!
//! Security model: the main app is NEVER elevated. Only actions on the explicit
//! allowlist may be sent to `ut-helper.exe --stdio`, one request per process.
//! See docs/HELPER_PROTOCOL.md for the wire protocol and prompt policy.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

pub const HELPER_PROTOCOL_VERSION: &str = "useful-tool-helper/v1";
pub const DEFAULT_TIMEOUT_MS: u64 = 30_000;

/// Only these exact action ids may cross the privilege boundary.
pub const ALLOWED_ACTIONS: &[&str] = &[
    "memory.trim_working_set",
    "net.flush_dns",
    "net.reset_winsock",
    "net.reset_tcpip",
    "net.reset_network_adapter",
    "net.reset_proxy",
    "hosts.apply",
    "hosts.restore",
    "autostart.set_hklm",
    "proxy.tun_enable",
    "proxy.tun_disable",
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

pub fn helper_path() -> PathBuf {
    if let Some(custom) = std::env::var_os("USEFUL_TOOL_HELPER") {
        return PathBuf::from(custom);
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("ut-helper.exe")))
        .unwrap_or_else(|| PathBuf::from("ut-helper.exe"))
}

pub fn build_request(action: &str, params: Value) -> Result<HelperRequest, String> {
    if !is_action_allowed(action) {
        return Err(format!(
            "E_FORBIDDEN_ACTION: {action} is not in the helper security allowlist"
        ));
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

/// Synchronous one-shot call. The production launcher triggers UAC via ShellExecuteEx
/// (`runas`) before `--stdio`; in the Phase 1 skeleton the helper must already be
/// reachable next to the app or through `USEFUL_TOOL_HELPER`.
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
    let mut child = Command::new(&path)
        .arg("--stdio")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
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
    call_helper(&action, params.unwrap_or(Value::Null))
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
}
