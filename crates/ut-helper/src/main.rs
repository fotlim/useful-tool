//! `ut-helper` — Useful Tool 独立提权辅助可执行文件（Phase 1 骨架）。
//!
//! 设计红线：主程序永远普通用户权限；只有本程序按需通过 UAC 启动。
//! 协议见 docs/HELPER_PROTOCOL.md。本文件只实现协议解析 + 白名单校验 + 审计回包；
//! 真正的系统操作处理函数留待 Phase 2 接入（并须逐项安全评审）。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{self, Read};

const PROTOCOL: &str = "useful-tool-helper/v1";
const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Must stay exactly in sync with src-tauri/src/helper_client.rs::ALLOWED_ACTIONS.
const ALLOWED_ACTIONS: &[&str] = &[
    "memory.trim_working_set",
    "memory.clean",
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

/// Must stay exactly in sync with src-tauri/src/helper_client.rs::MEMORY_CLEAN_AREAS.
const MEMORY_CLEAN_AREAS: &[&str] = &[
    "working_set",
    "system_file_cache",
    "standby_list",
    "low_priority_standby_list",
    "modified_page_list",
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
    if req.action == "memory.clean" {
        if let Err(message) = validate_memory_clean_params(&req.params) {
            return error_response(&id, "E_INVALID_PARAMS", &message);
        }
    }
    // Phase 1 skeleton: protocol and allowlist are real; privileged handlers are Phase 2.
    json!({
        "v": PROTOCOL,
        "id": id,
        "ok": true,
        "data": {
            "action": req.action,
            "status": "accepted-skeleton",
            "params": req.params,
            "note": "Phase 1 helper skeleton: handler not implemented yet"
        }
    })
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--version") {
        println!("ut-helper {VERSION}");
        return;
    }
    if args.iter().any(|a| a == "--describe") {
        println!(
            "{}",
            json!({"protocol": PROTOCOL, "version": VERSION, "actions": ALLOWED_ACTIONS, "memoryCleanAreas": MEMORY_CLEAN_AREAS})
        );
        return;
    }
    if !args.iter().any(|a| a == "--stdio") {
        eprintln!("ut-helper — Useful Tool elevated helper (Phase 1 skeleton)");
        eprintln!("usage: ut-helper --stdio   |   ut-helper --describe   |   ut-helper --version");
        std::process::exit(2);
    }

    let mut input = String::new();
    if let Err(e) = io::stdin().read_to_string(&mut input) {
        eprintln!("read stdin: {e}");
        std::process::exit(1);
    }
    for line in input.lines().filter(|l| !l.trim().is_empty()) {
        let response = handle_line(line);
        println!(
            "{}",
            serde_json::to_string(&response).unwrap_or_else(|_| "{}".into())
        );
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
}
