//! Phase 2B: Aria2 downloader engine (Motrix-class).
//!
//! This module is the real engine behind the Downloader page:
//! - a minimal JSON-RPC 2.0 client for the aria2 HTTP endpoint (`Aria2Client`);
//! - managed mode (spawn aria2c sidecar with a synthesized config) and
//!   external RPC mode (loopback-only);
//! - task scheduling commands (add URI / torrent, pause, resume, remove, ...);
//! - tracker subscription sync and global speed limits;
//! - pure helpers for config synthesis, port probing and argument parsing.
//!
//! All side effects that touch the real config/processes are Tauri commands.
//! The pure helpers are unit-tested against a local loopback mock server.

use crate::app_state::{AppConfig, AppState, Aria2Config, EngineAdvanced};
use crate::sidecar::SidecarManager;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

pub const ARIA2_STATUS_EVENT: &str = "useful-tool://aria2-status";
pub const ARIA2_CONF_FILE: &str = "runtime-aria2.conf";
pub const ARIA2_TRACKERS_FILE: &str = "trackers.txt";
const MODULE: &str = "downloader";

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 client
// ---------------------------------------------------------------------------

/// Aria2 HTTP JSON-RPC client.
///
/// Every call POSTs `{jsonrpc:"2.0", id, method, params}` to `endpoint`.
/// When `secret` is non-empty the first param is `token:<secret>` (aria2's
/// calling convention for `--rpc-secret`).
#[derive(Clone, Debug)]
pub struct Aria2Client {
    endpoint: String,
    secret: Option<String>,
    http: reqwest::Client,
}

impl Aria2Client {
    pub fn new(endpoint: impl Into<String>, secret: Option<String>) -> Self {
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            // RPC 只连本机回环；显式 no_proxy，避免系统代理把带 secret 的请求转发出去。
            .no_proxy()
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            endpoint: endpoint.into(),
            secret,
            http,
        }
    }

    /// Build a client on top of a caller-provided HTTP client (tests / proxy).
    pub fn with_http(
        endpoint: impl Into<String>,
        secret: Option<String>,
        http: reqwest::Client,
    ) -> Self {
        Self {
            endpoint: endpoint.into(),
            secret,
            http,
        }
    }

    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }

    pub fn secret(&self) -> Option<&str> {
        self.secret.as_deref()
    }

    /// Perform one JSON-RPC call and unwrap `.result`.
    /// An RPC-level `.error` becomes `Err("E_ARIA2_RPC: <code> <message>")`.
    pub async fn call(&self, method: &str, mut params: Vec<Value>) -> Result<Value, String> {
        if let Some(secret) = self
            .secret
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            params.insert(0, Value::String(format!("token:{secret}")));
        }
        let request = json!({
            "jsonrpc": "2.0",
            "id": uuid::Uuid::new_v4().to_string(),
            "method": method,
            "params": params,
        });
        let response = self
            .http
            .post(&self.endpoint)
            .json(&request)
            .send()
            .await
            .map_err(|e| format!("E_ARIA2_HTTP: {e}"))?;
        let status = response.status();
        let text = response
            .text()
            .await
            .map_err(|e| format!("E_ARIA2_HTTP: {e}"))?;
        if !status.is_success() {
            let snippet: String = text.chars().take(200).collect();
            return Err(format!("E_ARIA2_HTTP: HTTP {} {snippet}", status.as_u16()));
        }
        let payload: Value = serde_json::from_str(&text)
            .map_err(|e| format!("E_ARIA2_RPC: invalid JSON response: {e}"))?;
        if let Some(error) = payload.get("error").filter(|e| !e.is_null()) {
            let code = error
                .get("code")
                .map(|c| {
                    c.as_i64()
                        .map(|n| n.to_string())
                        .unwrap_or_else(|| c.to_string())
                })
                .unwrap_or_else(|| "0".to_string());
            let message = error
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("unknown error");
            return Err(format!("E_ARIA2_RPC: {code} {message}"));
        }
        payload
            .get("result")
            .cloned()
            .ok_or_else(|| "E_ARIA2_RPC: missing result".to_string())
    }

    fn gid_from(result: Value) -> Result<String, String> {
        match result {
            Value::String(gid) if !gid.is_empty() => Ok(gid),
            other => Err(format!("E_ARIA2_RPC: unexpected gid result: {other}")),
        }
    }

    pub async fn add_uri(&self, uris: &[String], options: &Value) -> Result<String, String> {
        let result = self
            .call("aria2.addUri", vec![json!(uris), options.clone()])
            .await?;
        Self::gid_from(result)
    }

    pub async fn add_torrent(&self, torrent_b64: &str, options: &Value) -> Result<String, String> {
        let result = self
            .call(
                "aria2.addTorrent",
                vec![Value::String(torrent_b64.to_string()), options.clone()],
            )
            .await?;
        Self::gid_from(result)
    }

    pub async fn pause(&self, gid: &str) -> Result<(), String> {
        self.call("aria2.pause", vec![json!(gid)]).await.map(|_| ())
    }

    pub async fn unpause(&self, gid: &str) -> Result<(), String> {
        self.call("aria2.unpause", vec![json!(gid)])
            .await
            .map(|_| ())
    }

    pub async fn remove(&self, gid: &str) -> Result<(), String> {
        self.call("aria2.remove", vec![json!(gid)])
            .await
            .map(|_| ())
    }

    pub async fn force_remove(&self, gid: &str) -> Result<(), String> {
        self.call("aria2.forceRemove", vec![json!(gid)])
            .await
            .map(|_| ())
    }

    pub async fn remove_download_result(&self, gid: &str) -> Result<(), String> {
        self.call("aria2.removeDownloadResult", vec![json!(gid)])
            .await
            .map(|_| ())
    }

    pub async fn save_session(&self) -> Result<(), String> {
        self.call("aria2.saveSession", vec![]).await.map(|_| ())
    }

    pub async fn tell_active(&self) -> Result<Value, String> {
        self.call("aria2.tellActive", vec![]).await
    }

    pub async fn tell_waiting(&self, offset: u32, num: u32) -> Result<Value, String> {
        self.call("aria2.tellWaiting", vec![json!(offset), json!(num)])
            .await
    }

    pub async fn tell_stopped(&self, offset: u32, num: u32) -> Result<Value, String> {
        self.call("aria2.tellStopped", vec![json!(offset), json!(num)])
            .await
    }

    pub async fn tell_status(&self, gid: &str) -> Result<Value, String> {
        self.call("aria2.tellStatus", vec![json!(gid)]).await
    }

    pub async fn get_global_stat(&self) -> Result<Value, String> {
        self.call("aria2.getGlobalStat", vec![]).await
    }

    pub async fn change_global_option(&self, options: &Value) -> Result<(), String> {
        self.call("aria2.changeGlobalOption", vec![options.clone()])
            .await
            .map(|_| ())
    }

    pub async fn get_version(&self) -> Result<Value, String> {
        self.call("aria2.getVersion", vec![]).await
    }
}

// ---------------------------------------------------------------------------
// addUri request -> aria2 options
// ---------------------------------------------------------------------------

/// Request payload accepted by `aria2_add_uri` (camelCase on the wire).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct AddUriRequest {
    pub url: String,
    /// Full cURL-parsed headers, e.g. `Authorization: Bearer ...`.
    pub headers: Option<Vec<String>>,
    pub referer: Option<String>,
    pub user_agent: Option<String>,
    pub cookie: Option<String>,
    pub dir: Option<String>,
    pub out: Option<String>,
    pub filename: Option<String>,
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

fn header_name(header: &str) -> &str {
    header
        .split_once(':')
        .map(|(name, _)| name)
        .unwrap_or("")
        .trim()
}

fn has_header(headers: &[String], name: &str) -> bool {
    headers
        .iter()
        .any(|h| header_name(h).eq_ignore_ascii_case(name))
}

fn sanitize_header_line(value: &str) -> String {
    // Drop CR/LF so a header value cannot inject additional header lines.
    value.replace(['\r', '\n'], " ").trim().to_string()
}

/// Turn an `out` / `filename` into a bare file name relative to `--dir`.
/// Aria2 treats `--out` relative to its `--dir`, so path components are stripped.
pub fn sanitize_out_name(raw: &str) -> Option<String> {
    let normalized = raw.trim().replace('\\', "/");
    let name = normalized.rsplit('/').next().unwrap_or("").trim();
    if name.is_empty() || name == "." || name == ".." {
        None
    } else {
        Some(name.to_string())
    }
}

fn build_add_uri_options_inner(
    req: &AddUriRequest,
    settings: &Aria2Config,
    default_dir: Option<&str>,
) -> Value {
    let mut opts = Map::new();

    let dir = non_empty(req.dir.as_deref())
        .or_else(|| non_empty(default_dir))
        .unwrap_or("");
    if !dir.is_empty() {
        opts.insert("dir".into(), Value::String(dir.to_string()));
    }

    let mut headers: Vec<String> = req
        .headers
        .clone()
        .unwrap_or_default()
        .into_iter()
        .map(|h| sanitize_header_line(&h))
        .filter(|h| !h.is_empty())
        .collect();

    if let Some(referer) = non_empty(req.referer.as_deref()) {
        if !has_header(&headers, "Referer") {
            headers.push(sanitize_header_line(&format!("Referer: {referer}")));
        }
    }

    let ua = non_empty(req.user_agent.as_deref())
        .or_else(|| non_empty(Some(settings.user_agent.as_str())));
    if let Some(ua) = ua {
        if !has_header(&headers, "User-Agent") {
            headers.push(sanitize_header_line(&format!("User-Agent: {ua}")));
        }
    }

    if let Some(cookie) = non_empty(req.cookie.as_deref()) {
        if !has_header(&headers, "Cookie") {
            headers.push(sanitize_header_line(&format!("Cookie: {cookie}")));
        }
    }

    if !headers.is_empty() {
        opts.insert(
            "header".into(),
            Value::Array(headers.into_iter().map(Value::String).collect()),
        );
    }

    let out_name = non_empty(req.out.as_deref())
        .or_else(|| non_empty(req.filename.as_deref()))
        .and_then(sanitize_out_name);
    if let Some(out) = out_name {
        opts.insert("out".into(), Value::String(out));
    }

    if settings.split > 0 {
        opts.insert("split".into(), Value::String(settings.split.to_string()));
    }
    if settings.max_connections > 0 {
        opts.insert(
            "max-connection-per-server".into(),
            Value::String(settings.max_connections.to_string()),
        );
    }

    Value::Object(opts)
}

/// Build aria2.addUri options from a parsed front-end request.
pub fn build_add_uri_options(req: &AddUriRequest, settings: &Aria2Config) -> Value {
    build_add_uri_options_inner(req, settings, None)
}

/// Same as [`build_add_uri_options`] but fills `dir` from the app's configured
/// default download directory when the request did not supply one.
pub fn build_add_uri_options_with_dir(
    req: &AddUriRequest,
    settings: &Aria2Config,
    default_dir: &str,
) -> Value {
    build_add_uri_options_inner(req, settings, Some(default_dir))
}

// ---------------------------------------------------------------------------
// Managed-mode config synthesis
// ---------------------------------------------------------------------------

fn is_valid_conf_key(key: &str) -> bool {
    !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn upsert_conf(entries: &mut Vec<(String, String)>, key: &str, value: &str) {
    if let Some(existing) = entries.iter_mut().find(|(k, _)| k == key) {
        existing.1 = value.to_string();
    } else {
        entries.push((key.to_string(), value.to_string()));
    }
}

fn ensure_conf_value(label: &str, value: &str) -> Result<(), String> {
    if value.contains('\n') || value.contains('\r') || value.contains('\0') {
        return Err(format!(
            "E_INVALID_CONFIG: {label} 含有非法的控制字符（禁止 CR/LF 注入）"
        ));
    }
    Ok(())
}

/// Generate a cryptographically random aria2 RPC token: 32 lowercase hex
/// characters (128 bits of entropy from UUID v4).
pub fn generate_aria2_rpc_secret() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// Ensure the aria2 `rpc-secret` setting is non-empty.
///
/// Returns `true` when a fresh random token was generated. The caller is
/// responsible for persisting the mutated config — `aria2_start` does this via
/// [`ensure_aria2_rpc_secret_persisted`] before spawning the managed engine.
pub fn ensure_aria2_rpc_secret(settings: &mut Aria2Config) -> bool {
    if !settings.rpc_secret.trim().is_empty() {
        return false;
    }
    settings.rpc_secret = generate_aria2_rpc_secret();
    true
}

/// Generate (when empty) and persist the aria2 RPC secret through `AppState`.
///
/// This is the exact path used by the `aria2_start` command, so the JSON-RPC
/// client and the synthesized `aria2.conf` always share one non-empty token.
pub fn ensure_aria2_rpc_secret_persisted(state: &AppState) -> Result<bool, String> {
    let mut guard = state.config.lock().unwrap_or_else(|e| e.into_inner());
    if !ensure_aria2_rpc_secret(&mut guard.engine_settings.aria2c) {
        return Ok(false);
    }
    let snapshot = guard.clone();
    drop(guard);
    state
        .save(&snapshot)
        .map_err(|err| format!("E_CONFIG_SAVE: 保存 aria2 RPC secret 失败：{err}"))?;
    Ok(true)
}

/// Managed-mode runtime paths prepared before spawning `aria2c`.
#[derive(Clone, Debug)]
struct Aria2RuntimePaths {
    conf_path: PathBuf,
    session_path: PathBuf,
}

/// Create the download directory and the managed aria2 data directory, and make
/// sure the session file exists before `input-file` points at it. aria2c treats
/// a missing `--input-file` as a fatal startup error, so this must happen first.
fn prepare_aria2_runtime(download_dir: &str, data_dir: &Path) -> Result<Aria2RuntimePaths, String> {
    let download_dir = download_dir.trim();
    if download_dir.is_empty() {
        return Err("E_INVALID_CONFIG: aria2 下载目录未配置".to_string());
    }
    std::fs::create_dir_all(download_dir)
        .map_err(|err| format!("E_ARIA2_IO: 无法创建下载目录 {download_dir}：{err}"))?;

    let aria_dir = data_dir.join("aria2");
    std::fs::create_dir_all(&aria_dir)
        .map_err(|err| format!("E_ARIA2_IO: 无法创建 {}：{err}", aria_dir.display()))?;

    let session_path = aria_dir.join("aria2.session");
    if session_path.exists() && !session_path.is_file() {
        return Err(format!(
            "E_ARIA2_IO: session 路径不是文件：{}",
            session_path.display()
        ));
    }
    if !session_path.exists() {
        std::fs::write(&session_path, b"").map_err(|err| {
            format!(
                "E_ARIA2_IO: 无法创建 session 文件 {}：{err}",
                session_path.display()
            )
        })?;
    }

    Ok(Aria2RuntimePaths {
        conf_path: aria_dir.join(ARIA2_CONF_FILE),
        session_path,
    })
}

/// Audit the synthesized config for options that aria2c rejects on Windows.
///
/// `event-poll` only accepts `select` in the Windows build; `file-allocation`
/// is kept to the two cross-platform values (`none` / `prealloc`) so a portable
/// rawConfig snippet cannot make the managed engine exit at startup.
pub fn audit_aria2_conf_windows(text: &str) -> Result<(), String> {
    for (index, raw_line) in text.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            return Err(format!(
                "E_INVALID_CONFIG: aria2.conf 第 {} 行缺少 '='：{line}",
                index + 1
            ));
        };
        match key.trim() {
            "event-poll" if value.trim() != "select" => {
                return Err(format!(
                    "E_INVALID_CONFIG: aria2.conf 第 {} 行 event-poll={value} 在 Windows 仅支持 select",
                    index + 1
                ));
            }
            "file-allocation" if !matches!(value.trim(), "none" | "prealloc") => {
                return Err(format!(
                    "E_INVALID_CONFIG: aria2.conf 第 {} 行 file-allocation={value} 在 Windows 仅支持 none/prealloc",
                    index + 1
                ));
            }
            _ => {}
        }
    }
    Ok(())
}

/// Synthesize the managed aria2c configuration file text.
///
/// Order matters:
/// 1. non-graphical defaults (`continue`, `file-allocation`);
/// 2. the user's raw config snippet (may override defaults and add any
///    aria2 option that has no GUI field);
/// 3. the GUI/core values last, so the raw snippet can never change the RPC
///    bind port, secret, download dir, limits, etc.
pub fn synthesize_aria2_conf(
    settings: &Aria2Config,
    advanced: &EngineAdvanced,
    download_dir: &str,
    rpc_port: u16,
    session_path: &Path,
) -> Result<String, String> {
    let mut entries: Vec<(String, String)> = vec![
        ("continue".to_string(), "true".to_string()),
        ("file-allocation".to_string(), "prealloc".to_string()),
        // BitTorrent defaults: DHT / local peer discovery / PEX / follow
        // torrent files are the Motrix-class baseline for magnet + .torrent.
        ("enable-dht".to_string(), "true".to_string()),
        ("bt-enable-lpd".to_string(), "true".to_string()),
        ("enable-peer-exchange".to_string(), "true".to_string()),
        ("follow-torrent".to_string(), "true".to_string()),
    ];

    for (idx, raw_line) in advanced.raw_config.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            return Err(format!(
                "E_INVALID_CONFIG: rawConfig 第 {} 行缺少 '='：{line}",
                idx + 1
            ));
        };
        let key = key.trim();
        let value = value.trim();
        if !is_valid_conf_key(key) {
            return Err(format!(
                "E_INVALID_CONFIG: rawConfig 第 {} 行 key 非法：{key:?}",
                idx + 1
            ));
        }
        if value.contains('\0') || value.contains('\r') {
            return Err(format!(
                "E_INVALID_CONFIG: rawConfig 第 {} 行 value 含非法控制字符",
                idx + 1
            ));
        }
        upsert_conf(&mut entries, key, value);
    }

    let rpc_secret = settings.rpc_secret.trim().to_string();
    if rpc_secret.is_empty() {
        return Err(
            "E_INVALID_CONFIG: rpc-secret 为空；请先由 aria2_start 生成并持久化随机令牌"
                .to_string(),
        );
    }
    ensure_conf_value("rpc-secret", &rpc_secret)?;
    ensure_conf_value("dir", download_dir)?;
    ensure_conf_value("user-agent", &settings.user_agent)?;
    let session_file = session_path.display().to_string();
    ensure_conf_value("input-file", &session_file)?;
    ensure_conf_value("save-session", &session_file)?;

    // GUI/core values are applied LAST — authoritative, never overridden by raw.
    upsert_conf(&mut entries, "enable-rpc", "true");
    upsert_conf(&mut entries, "rpc-listen-all", "false");
    upsert_conf(&mut entries, "rpc-listen-port", &rpc_port.to_string());
    upsert_conf(&mut entries, "rpc-secret", &rpc_secret);
    upsert_conf(&mut entries, "dir", download_dir);
    upsert_conf(
        &mut entries,
        "max-concurrent-downloads",
        &settings.max_concurrent_downloads.to_string(),
    );
    upsert_conf(&mut entries, "split", &settings.split.to_string());
    upsert_conf(
        &mut entries,
        "max-connection-per-server",
        &settings.max_connections.to_string(),
    );
    upsert_conf(
        &mut entries,
        "max-overall-download-limit",
        &((settings.global_download_limit_kbps as u64) * 1024).to_string(),
    );
    upsert_conf(
        &mut entries,
        "max-overall-upload-limit",
        &((settings.global_upload_limit_kbps as u64) * 1024).to_string(),
    );
    upsert_conf(&mut entries, "user-agent", &settings.user_agent);
    // Session resume: input-file and save-session must be the same file so
    // unfinished downloads survive a restart.
    upsert_conf(&mut entries, "input-file", &session_file);
    upsert_conf(&mut entries, "save-session", &session_file);
    upsert_conf(&mut entries, "save-session-interval", "30");

    // Reuse the cleaned result of the existing tracker-sync logic. The file is
    // written by `aria2_sync_trackers` next to the managed session file.
    let loaded_trackers = load_persisted_trackers(session_path);
    if !loaded_trackers.is_empty() {
        let joined = loaded_trackers.join(",");
        ensure_conf_value("bt-tracker", &joined)?;
        upsert_conf(&mut entries, "bt-tracker", &joined);
    }

    let text = entries
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    audit_aria2_conf_windows(&text)?;
    Ok(text)
}

/// Parse the free-form Extra CLI Args text into argv tokens.
///
/// Supports single/double quotes and backslash escapes inside double quotes.
/// Tokens containing shell metacharacters or control characters are rejected
/// (dropped) because extra args are passed to `Command::args`, never a shell.
pub fn parse_extra_cli_args(raw: &str) -> Vec<String> {
    let chars: Vec<char> = raw.chars().collect();
    let mut out: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut started = false;
    let mut i = 0usize;

    let flush = |out: &mut Vec<String>, current: &mut String, started: &mut bool| {
        if *started {
            out.push(std::mem::take(current));
            *started = false;
        }
    };

    while i < chars.len() {
        let c = chars[i];
        match quote {
            Some('"') => {
                if c == '"' {
                    quote = None;
                } else if c == '\\'
                    && i + 1 < chars.len()
                    && (chars[i + 1] == '"' || chars[i + 1] == '\\')
                {
                    current.push(chars[i + 1]);
                    i += 1;
                } else {
                    current.push(c);
                }
            }
            Some('\'') => {
                if c == '\'' {
                    quote = None;
                } else {
                    current.push(c);
                }
            }
            _ => {
                if c == '"' || c == '\'' {
                    quote = Some(c);
                    started = true;
                } else if c.is_whitespace() {
                    flush(&mut out, &mut current, &mut started);
                } else {
                    current.push(c);
                    started = true;
                }
            }
        }
        i += 1;
    }
    if quote.is_some() {
        // Unclosed quote: treat the whole snippet as malformed and pass nothing.
        return Vec::new();
    }
    flush(&mut out, &mut current, &mut started);
    if out.iter().any(|token| !is_safe_extra_arg(token)) {
        // Fail closed: if the snippet contains shell metacharacters anywhere,
        // pass nothing rather than a partially filtered argv.
        return Vec::new();
    }
    out
}

/// Whether an extra CLI argv token is safe to pass to `Command::args`.
pub fn is_safe_extra_arg(token: &str) -> bool {
    if token.is_empty() || token.chars().any(|c| c.is_control()) {
        return false;
    }
    !token.chars().any(|c| {
        matches!(
            c,
            '&' | '|' | ';' | '<' | '>' | '`' | '$' | '(' | ')' | '{' | '}' | '*'
        )
    })
}

// ---------------------------------------------------------------------------
// RPC port probing / conflict policy
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortSelection {
    /// The port that should be used (same as preferred when free).
    pub port: u16,
    pub preferred: u16,
    /// True when the preferred port was busy and a neighbour was chosen.
    pub shifted: bool,
}

/// Probe with a real `TcpListener::bind(("127.0.0.1", port))` and release it.
pub fn find_free_rpc_port(preferred: u16, max_tries: u16) -> Result<u16, String> {
    if max_tries == 0 {
        return Err("E_PORT_CONFLICT: max_tries=0，没有可尝试的端口".to_string());
    }
    let mut last_error = String::new();
    for offset in 0..max_tries {
        let Some(port) = preferred.checked_add(offset) else {
            break;
        };
        match std::net::TcpListener::bind(("127.0.0.1", port)) {
            Ok(listener) => {
                let bound = listener.local_addr().map(|a| a.port()).unwrap_or(port);
                drop(listener);
                return Ok(bound);
            }
            Err(err) => last_error = err.to_string(),
        }
    }
    Err(format!(
        "E_PORT_CONFLICT: 从 {preferred} 起尝试 {max_tries} 个端口均被占用（{last_error}）"
    ))
}

/// Apply the configured port-conflict policy.
///
/// - preferred free -> same port, `shifted=false`
/// - `auto-shift`   -> choose the next free port
/// - `prompt`       -> `E_PORT_CONFLICT_PROMPT: ...` (UI asks the user)
/// - `fail`         -> `E_PORT_CONFLICT: ...`
pub fn choose_aria2_port(preferred: u16, policy: &str) -> Result<PortSelection, String> {
    if std::net::TcpListener::bind(("127.0.0.1", preferred)).is_ok() {
        return Ok(PortSelection {
            port: preferred,
            preferred,
            shifted: false,
        });
    }
    match policy.trim().to_ascii_lowercase().as_str() {
        "fail" => Err(format!(
            "E_PORT_CONFLICT: Aria2 RPC 端口 {preferred} 已被占用"
        )),
        "prompt" => Err(format!(
            "E_PORT_CONFLICT_PROMPT: Aria2 RPC 端口 {preferred} 已被占用，请确认是否顺延"
        )),
        // auto-shift (and unknown/legacy values default to the safe option).
        _ => {
            let next = preferred.saturating_add(1);
            let port = find_free_rpc_port(next, 64)?;
            Ok(PortSelection {
                port,
                preferred,
                shifted: port != preferred,
            })
        }
    }
}

/// External RPC URL validation: only http(s) loopback endpoints are allowed.
pub fn validate_rpc_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("E_INVALID_RPC_URL: RPC 地址为空".to_string());
    }
    let url = reqwest::Url::parse(trimmed).map_err(|e| format!("E_INVALID_RPC_URL: {e}"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(format!(
            "E_INVALID_RPC_URL: 仅允许 http/https，收到 scheme '{}'",
            url.scheme()
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("E_INVALID_RPC_URL: URL 不能携带用户名/密码".to_string());
    }
    let host = url
        .host_str()
        .unwrap_or("")
        .trim_matches(|c| c == '[' || c == ']')
        .to_ascii_lowercase();
    if !matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1") {
        return Err(format!(
            "E_INVALID_RPC_URL: 只允许本机回环地址（127.0.0.1 / localhost / ::1），收到 '{host}'"
        ));
    }
    Ok(trimmed.to_string())
}

// ---------------------------------------------------------------------------
// Normalized task / stat models
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Aria2File {
    pub index: u32,
    pub path: String,
    pub length: u64,
    pub completed_length: u64,
    pub selected: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Aria2Task {
    pub gid: String,
    pub status: String,
    pub name: String,
    pub total_length: u64,
    pub completed_length: u64,
    pub download_speed: u64,
    pub upload_speed: u64,
    pub connections: u32,
    pub num_seeders: u32,
    pub dir: String,
    pub error_message: String,
    pub files: Vec<Aria2File>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_bt: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_at: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Aria2GlobalStat {
    pub download_speed: u64,
    pub upload_speed: u64,
    pub num_active: u32,
    pub num_waiting: u32,
    pub num_stopped: u32,
    pub num_stopped_total: u32,
}

fn value_to_u64(value: Option<&Value>) -> u64 {
    match value {
        Some(Value::String(s)) => s.trim().parse::<u64>().unwrap_or(0),
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0),
        _ => 0,
    }
}

fn value_to_u32(value: Option<&Value>) -> u32 {
    value_to_u64(value).min(u32::MAX as u64) as u32
}

fn value_to_bool(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s.eq_ignore_ascii_case("true") || s == "1",
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0) != 0,
        _ => false,
    }
}

fn file_name_from_path(path: &str) -> String {
    path.replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or(path)
        .trim()
        .to_string()
}

fn first_uri(file: &Value) -> Option<String> {
    file.get("uris")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|u| u.get("uri"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// Normalize one raw `aria2.tell*` task object into the stable camelCase shape.
pub fn normalize_task(value: &Value) -> Aria2Task {
    let files: Vec<Aria2File> = value
        .get("files")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|f| Aria2File {
                    index: value_to_u32(f.get("index")),
                    path: f
                        .get("path")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    length: value_to_u64(f.get("length")),
                    completed_length: value_to_u64(f.get("completedLength")),
                    selected: value_to_bool(f.get("selected")),
                })
                .collect()
        })
        .unwrap_or_default();

    let bt_name = value
        .get("bittorrent")
        .and_then(|b| b.get("info"))
        .and_then(|i| i.get("name"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let name = bt_name
        .filter(|s| !s.is_empty())
        .or_else(|| {
            files
                .first()
                .map(|f| file_name_from_path(&f.path))
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| {
            value
                .get("gid")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        });

    let url = value
        .get("files")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(first_uri)
        .or_else(|| {
            value
                .get("uris")
                .or_else(|| value.get("uri"))
                .and_then(|u| match u {
                    Value::String(s) => Some(s.clone()),
                    Value::Array(a) => a.first().and_then(|x| x.as_str()).map(str::to_string),
                    _ => None,
                })
        });

    let is_bt = value.get("bittorrent").is_some()
        || value.get("infoHash").is_some()
        || value.get("numSeeders").is_some();

    Aria2Task {
        gid: value
            .get("gid")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        status: value
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_ascii_lowercase(),
        name,
        total_length: value_to_u64(value.get("totalLength")),
        completed_length: value_to_u64(value.get("completedLength")),
        download_speed: value_to_u64(value.get("downloadSpeed")),
        upload_speed: value_to_u64(value.get("uploadSpeed")),
        connections: value_to_u32(value.get("connections")),
        num_seeders: value_to_u32(value.get("numSeeders")),
        dir: value
            .get("dir")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        error_message: value
            .get("errorMessage")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        files,
        url,
        is_bt: Some(is_bt),
        created_at: None,
    }
}

/// Normalize the `aria2.getGlobalStat` reply (all values arrive as strings).
pub fn normalize_global_stat(value: &Value) -> Aria2GlobalStat {
    let pick = |a: &str, b: &str| value.get(a).or_else(|| value.get(b));
    Aria2GlobalStat {
        download_speed: value_to_u64(pick("downloadSpeed", "downspeed")),
        upload_speed: value_to_u64(pick("uploadSpeed", "upspeed")),
        num_active: value_to_u32(pick("numActive", "numactive")),
        num_waiting: value_to_u32(pick("numWaiting", "numwaiting")),
        num_stopped: value_to_u32(pick("numStopped", "numstopped")),
        num_stopped_total: value_to_u32(pick("numStoppedTotal", "numstoppedtotal")),
    }
}

/// Convert a kbps GUI value to aria2's `--max-overall-*-limit` string.
/// 0 means unlimited. aria2 accepts the `K` suffix (1K = 1024 bytes/s).
pub fn kbps_to_aria2_limit(kbps: u32) -> String {
    if kbps == 0 {
        "0".to_string()
    } else {
        format!("{kbps}K")
    }
}

pub fn build_global_limit_options(download_kbps: u32, upload_kbps: u32) -> Value {
    json!({
        "max-overall-download-limit": kbps_to_aria2_limit(download_kbps),
        "max-overall-upload-limit": kbps_to_aria2_limit(upload_kbps),
    })
}

fn stringify_option_values(map: &mut Map<String, Value>) {
    for (_, value) in map.iter_mut() {
        if let Value::Number(n) = value {
            *value = Value::String(n.to_string());
        } else if let Value::Bool(b) = value {
            *value = Value::String(b.to_string());
        }
    }
}

// ---------------------------------------------------------------------------
// Global runtime state (OnceLock<Mutex<...>>)
// ---------------------------------------------------------------------------

/// Snapshot of the Aria2 engine state exposed to the UI (camelCase).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Aria2State {
    /// "managed" | "external" | "stopped"
    pub mode: String,
    pub rpc_url: String,
    pub rpc_port: u16,
    pub preferred_port: u16,
    pub port_shifted: bool,
    pub process_running: bool,
    pub available: bool,
    pub last_error: Option<String>,
    pub version: Option<String>,
    pub loaded_tracker_count: u32,
    pub pid: Option<u32>,
    pub download_speed: u64,
    pub upload_speed: u64,
    pub num_active: u32,
    pub num_waiting: u32,
    pub num_stopped: u32,
    pub task_count: u32,
}

impl Default for Aria2State {
    fn default() -> Self {
        Self {
            mode: "stopped".to_string(),
            rpc_url: String::new(),
            rpc_port: 0,
            preferred_port: 0,
            port_shifted: false,
            process_running: false,
            available: false,
            last_error: None,
            version: None,
            loaded_tracker_count: 0,
            pid: None,
            download_speed: 0,
            upload_speed: 0,
            num_active: 0,
            num_waiting: 0,
            num_stopped: 0,
            task_count: 0,
        }
    }
}

#[derive(Clone, Debug, Default)]
struct Aria2Runtime {
    state: Aria2State,
    secret: String,
}

static ARIA2_RUNTIME: OnceLock<Mutex<Aria2Runtime>> = OnceLock::new();

fn runtime_cell() -> &'static Mutex<Aria2Runtime> {
    ARIA2_RUNTIME.get_or_init(|| Mutex::new(Aria2Runtime::default()))
}

fn lock_runtime() -> MutexGuard<'static, Aria2Runtime> {
    runtime_cell().lock().unwrap_or_else(|e| e.into_inner())
}

fn set_last_error(message: &str) {
    let mut rt = lock_runtime();
    rt.state.last_error = Some(message.to_string());
    rt.state.available = false;
}

fn client_from_runtime() -> Result<Aria2Client, String> {
    let rt = lock_runtime();
    if rt.state.mode == "stopped" || rt.state.rpc_url.trim().is_empty() {
        return Err("E_ARIA2_NOT_STARTED: aria2 引擎尚未启动".to_string());
    }
    let secret = if rt.secret.trim().is_empty() {
        None
    } else {
        Some(rt.secret.clone())
    };
    Ok(Aria2Client::new(rt.state.rpc_url.clone(), secret))
}

/// Snapshot of the current engine state. Cheap and lock-protected.
#[tauri::command]
pub fn aria2_get_state() -> Aria2State {
    lock_runtime().state.clone()
}

fn sidecar_process_running(sm: &SidecarManager, name: &str) -> bool {
    sm.list()
        .iter()
        .any(|status| status.name == name && status.running)
}

/// Exit code of a process that SidecarManager already reaped. The manager keeps
/// the Child handle alive in its map, so opening the PID here still refers to
/// the same process object until `stop()` releases it.
#[cfg(windows)]
fn process_exit_code(pid: u32) -> Option<i32> {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut code);
        let _ = CloseHandle(handle);
        if ok == 0 || code == STILL_ACTIVE as u32 {
            None
        } else {
            Some(code as i32)
        }
    }
}

#[cfg(not(windows))]
fn process_exit_code(_pid: u32) -> Option<i32> {
    None
}

/// Collect stdout/stderr lines emitted by aria2c through `spawn_with_logging`
/// since `baseline_seq`, keeping the last few lines as a compact diagnostic.
fn aria2_output_tail(baseline_seq: u64) -> String {
    let lines: Vec<String> = crate::logger::LOGS
        .snapshot(64, Some(MODULE), None)
        .into_iter()
        .filter(|entry| entry.seq > baseline_seq)
        .map(|entry| entry.message)
        .collect();
    let mut tail = lines
        .iter()
        .rev()
        .take(8)
        .cloned()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join(" | ");
    let chars = tail.chars().count();
    if chars > 600 {
        tail = tail.chars().skip(chars - 600).collect();
    }
    tail
}

/// Build the stable early-exit error message (also unit-tested without a real
/// child process).
pub fn summarize_aria2_exit(exit_code: Option<i32>, stderr_tail: &str) -> String {
    let code = exit_code
        .map(|value| value.to_string())
        .unwrap_or_else(|| "未知".to_string());
    let detail = stderr_tail
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" | ");
    if detail.is_empty() {
        format!("E_ARIA2_EXITED: 退出码 {code}: 子进程提前退出（无 stderr/stdout 输出）")
    } else {
        format!("E_ARIA2_EXITED: 退出码 {code}: {detail}")
    }
}

// ---------------------------------------------------------------------------
// Engine lifecycle: start / stop / restart / monitor
// ---------------------------------------------------------------------------

async fn start_external(app: &AppHandle, aria: &Aria2Config) -> Result<Aria2State, String> {
    let candidate = {
        let raw = aria.rpc_url.trim();
        if raw.is_empty() {
            format!("http://127.0.0.1:{}/jsonrpc", aria.rpc_port)
        } else {
            raw.to_string()
        }
    };
    let url = match validate_rpc_url(&candidate) {
        Ok(u) => u,
        Err(err) => {
            set_last_error(&err);
            crate::logger::log_with_app(app, "ERROR", MODULE, &err);
            return Err(err);
        }
    };
    let secret = if aria.rpc_secret.trim().is_empty() {
        None
    } else {
        Some(aria.rpc_secret.clone())
    };
    let client = Aria2Client::new(url.clone(), secret);
    match client.get_version().await {
        Ok(version_reply) => {
            let version = version_reply
                .get("version")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string();
            let port = reqwest::Url::parse(&url)
                .ok()
                .and_then(|u| u.port())
                .unwrap_or(aria.rpc_port);
            let mut rt = lock_runtime();
            let loaded = rt.state.loaded_tracker_count;
            rt.secret = aria.rpc_secret.clone();
            rt.state = Aria2State {
                mode: "external".to_string(),
                rpc_url: url.clone(),
                rpc_port: port,
                preferred_port: aria.rpc_port,
                port_shifted: false,
                process_running: false,
                available: true,
                last_error: None,
                version: Some(version.clone()),
                loaded_tracker_count: loaded,
                ..Aria2State::default()
            };
            drop(rt);
            crate::logger::log_with_app(
                app,
                "INFO",
                MODULE,
                &format!("Aria2 外部 RPC 已连接 · {url} · aria2 {version}"),
            );
            Ok(aria2_get_state())
        }
        Err(err) => {
            let mut rt = lock_runtime();
            rt.state.mode = "external".to_string();
            rt.state.rpc_url = url;
            rt.state.rpc_port = aria.rpc_port;
            rt.state.available = false;
            rt.state.process_running = false;
            rt.state.last_error = Some(err.clone());
            drop(rt);
            crate::logger::log_with_app(app, "ERROR", MODULE, &err);
            Err(err)
        }
    }
}

async fn start_managed(
    app: &AppHandle,
    app_state: &AppState,
    sm: &SidecarManager,
    config: &AppConfig,
) -> Result<Aria2State, String> {
    let aria = &config.engine_settings.aria2c;

    let component = crate::components::resolve_component_binary("aria2c", config);
    let path_string = component.path.unwrap_or_default();
    if path_string.trim().is_empty() || !Path::new(&path_string).is_file() {
        let msg = "E_COMPONENT_MISSING: 未找到 aria2c 可执行文件，请先在「组件管理」中下载安装"
            .to_string();
        set_last_error(&msg);
        crate::logger::log_with_app(app, "ERROR", MODULE, &msg);
        return Err(msg);
    }
    let binary_path = PathBuf::from(&path_string);

    let selection = match choose_aria2_port(aria.rpc_port, &aria.port_conflict_policy) {
        Ok(s) => s,
        Err(err) => {
            set_last_error(&err);
            crate::logger::log_with_app(app, "ERROR", MODULE, &err);
            return Err(err);
        }
    };
    if selection.shifted {
        crate::logger::log_with_app(
            app,
            "WARN",
            MODULE,
            &format!(
                "Aria2 RPC 端口 {} 被占用，已顺延到 {}",
                aria.rpc_port, selection.port
            ),
        );
    }

    let advanced = config
        .engine_advanced
        .get("aria2c")
        .cloned()
        .unwrap_or_default();
    let download_dir = config.module_dirs.aria2_download.trim().to_string();
    let runtime_paths = match prepare_aria2_runtime(&download_dir, &app_state.data_dir) {
        Ok(paths) => paths,
        Err(err) => {
            set_last_error(&err);
            crate::logger::log_with_app(app, "ERROR", MODULE, &err);
            return Err(err);
        }
    };
    let conf = match synthesize_aria2_conf(
        aria,
        &advanced,
        &download_dir,
        selection.port,
        &runtime_paths.session_path,
    ) {
        Ok(c) => c,
        Err(err) => {
            set_last_error(&err);
            crate::logger::log_with_app(app, "ERROR", MODULE, &err);
            return Err(err);
        }
    };

    if let Err(err) = write_text_atomic(&runtime_paths.conf_path, &conf) {
        let msg = format!(
            "E_ARIA2_IO: 写入 {} 失败：{err}",
            runtime_paths.conf_path.display()
        );
        set_last_error(&msg);
        return Err(msg);
    }

    let mut args: Vec<String> = vec![
        format!("--conf-path={}", runtime_paths.conf_path.display()),
        "--enable-rpc=true".to_string(),
        "--rpc-listen-all=false".to_string(),
        format!("--rpc-listen-port={}", selection.port),
    ];
    args.extend(parse_extra_cli_args(&advanced.extra_args));

    // Baseline the unified log so early-exit diagnostics only include lines
    // emitted by this aria2c process (spawn_with_logging streams stdout/stderr
    // into module="downloader").
    let log_baseline = crate::logger::LOGS
        .snapshot(1, Some(MODULE), None)
        .last()
        .map(|entry| entry.seq)
        .unwrap_or(0);
    let status = match sm.spawn_with_logging(
        "aria2c",
        &binary_path,
        &args,
        Some(selection.port),
        app.clone(),
        MODULE,
    ) {
        Ok(s) => s,
        Err(err) => {
            let msg = format!("E_ARIA2_SPAWN: {err}");
            set_last_error(&msg);
            crate::logger::log_with_app(app, "ERROR", MODULE, &msg);
            return Err(msg);
        }
    };

    let rpc_url = format!("http://127.0.0.1:{}/jsonrpc", selection.port);
    let secret = if aria.rpc_secret.trim().is_empty() {
        None
    } else {
        Some(aria.rpc_secret.clone())
    };
    let client = Aria2Client::new(rpc_url.clone(), secret);

    // Poll getVersion for up to 5 seconds to confirm the engine is really up.
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut version: Option<String> = None;
    let mut last_poll_error = String::new();
    let mut early_exit: Option<String> = None;
    loop {
        // SidecarManager::list() performs child.try_wait() internally. If the
        // process is gone, stop polling immediately and surface the real exit
        // code + stdout/stderr tail instead of waiting for the full timeout.
        if let Some(pid) = status.pid {
            if !sidecar_process_running(sm, "aria2c") {
                // Give the logging reader threads a brief window to drain the
                // final stderr/stdout lines before snapshotting the log bus.
                tokio::time::sleep(Duration::from_millis(120)).await;
                let exit_code = process_exit_code(pid);
                let output_tail = aria2_output_tail(log_baseline);
                early_exit = Some(summarize_aria2_exit(exit_code, &output_tail));
                break;
            }
        }
        match client.get_version().await {
            Ok(v) => {
                version = Some(
                    v.get("version")
                        .and_then(Value::as_str)
                        .unwrap_or("unknown")
                        .to_string(),
                );
                break;
            }
            Err(err) => last_poll_error = err,
        }
        if Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }

    if let Some(message) = early_exit {
        let _ = sm.stop("aria2c");
        set_last_error(&message);
        crate::logger::log_with_app(app, "ERROR", MODULE, &message);
        return Err(message);
    }

    let Some(version) = version else {
        let _ = sm.stop("aria2c");
        let msg = format!("E_ARIA2_START_TIMEOUT: aria2c 在 5 秒内未就绪：{last_poll_error}");
        set_last_error(&msg);
        crate::logger::log_with_app(app, "ERROR", MODULE, &msg);
        return Err(msg);
    };

    {
        let mut rt = lock_runtime();
        let loaded = rt.state.loaded_tracker_count;
        rt.secret = aria.rpc_secret.clone();
        rt.state = Aria2State {
            mode: "managed".to_string(),
            rpc_url: rpc_url.clone(),
            rpc_port: selection.port,
            preferred_port: aria.rpc_port,
            port_shifted: selection.shifted,
            process_running: true,
            available: true,
            last_error: None,
            version: Some(version.clone()),
            loaded_tracker_count: loaded,
            pid: status.pid,
            ..Aria2State::default()
        };
    }
    crate::logger::log_with_app(
        app,
        "INFO",
        MODULE,
        &format!(
            "aria2c 已启动 · PID {:?} · RPC 127.0.0.1:{} · aria2 {}",
            status.pid, selection.port, version
        ),
    );
    start_aria2_monitor(app.clone());
    Ok(aria2_get_state())
}

/// Start the Aria2 engine in the configured mode (managed or external).
#[tauri::command]
pub async fn aria2_start(
    app: AppHandle,
    state: State<'_, AppState>,
    sm: State<'_, SidecarManager>,
) -> Result<Aria2State, String> {
    let mode = {
        let guard = state.config.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .engine_settings
            .aria2c
            .mode
            .trim()
            .to_ascii_lowercase()
    };
    // Managed mode writes `rpc-secret` into aria2.conf; an empty secret would
    // disable RPC auth entirely. Generate + persist it before reading config so
    // the client and the conf file use the exact same token.
    if mode == "managed" {
        ensure_aria2_rpc_secret_persisted(&state)?;
    }
    let config = {
        let guard = state.config.lock().unwrap_or_else(|e| e.into_inner());
        guard.clone()
    };
    match mode.as_str() {
        "external" => start_external(&app, &config.engine_settings.aria2c).await,
        "managed" => start_managed(&app, &state, &sm, &config).await,
        other => {
            let msg = format!("E_INVALID_MODE: 未知的 aria2c 运行模式 '{other}'");
            set_last_error(&msg);
            Err(msg)
        }
    }
}

fn stop_internal(sm: &SidecarManager) -> Aria2State {
    let mode = lock_runtime().state.mode.clone();
    if mode == "managed" {
        let _ = sm.stop("aria2c");
    }
    let mut rt = lock_runtime();
    rt.state.mode = "stopped".to_string();
    rt.state.process_running = false;
    rt.state.available = false;
    rt.state.last_error = None;
    rt.state.pid = None;
    rt.state.download_speed = 0;
    rt.state.upload_speed = 0;
    rt.state.num_active = 0;
    rt.state.num_waiting = 0;
    rt.state.num_stopped = 0;
    rt.state.task_count = 0;
    rt.secret.clear();
    let snapshot = rt.state.clone();
    drop(rt);
    crate::logger::log_info(MODULE, "Aria2 引擎已停止");
    snapshot
}

/// Stop the engine. External RPC mode never kills an external process.
#[tauri::command]
pub fn aria2_stop(sm: State<'_, SidecarManager>) -> Result<Aria2State, String> {
    Ok(stop_internal(&sm))
}

/// Stop then start again with the current config.
#[tauri::command]
pub async fn aria2_restart(
    app: AppHandle,
    state: State<'_, AppState>,
    sm: State<'_, SidecarManager>,
) -> Result<Aria2State, String> {
    let _ = stop_internal(&sm);
    aria2_start(app, state, sm).await
}

/// Background monitor: while managed mode is running, refresh global stats +
/// task count every 1.5s and emit `useful-tool://aria2-status` with a snapshot.
pub fn start_aria2_monitor(app: AppHandle) {
    static MONITOR_STARTED: OnceLock<bool> = OnceLock::new();
    if MONITOR_STARTED.set(true).is_err() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_millis(1500));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let snap = aria2_get_state();
            // managed：子进程在跑；external：RPC 地址已配置。两种模式都要持续刷新全局速率与任务数。
            let should_poll = (snap.mode == "managed" && snap.process_running)
                || (snap.mode == "external" && !snap.rpc_url.trim().is_empty());
            if !should_poll {
                continue;
            }
            let Ok(client) = client_from_runtime() else {
                continue;
            };
            let mut failed: Option<String> = None;
            match client.get_global_stat().await {
                Ok(raw) => {
                    let stat = normalize_global_stat(&raw);
                    let mut rt = lock_runtime();
                    rt.state.download_speed = stat.download_speed;
                    rt.state.upload_speed = stat.upload_speed;
                    rt.state.num_active = stat.num_active;
                    rt.state.num_waiting = stat.num_waiting;
                    rt.state.num_stopped = stat.num_stopped;
                    rt.state.available = true;
                    rt.state.last_error = None;
                }
                Err(err) => failed = Some(err),
            }
            match collect_tasks(&client).await {
                Ok(tasks) => {
                    lock_runtime().state.task_count = tasks.len() as u32;
                }
                Err(err) => failed = Some(err),
            }
            if let Some(err) = failed {
                let mut rt = lock_runtime();
                rt.state.available = false;
                rt.state.last_error = Some(err);
            }
            let snapshot = aria2_get_state();
            let _ = app.emit(ARIA2_STATUS_EVENT, &snapshot);
        }
    });
}

// ---------------------------------------------------------------------------
// Task listing / scheduling commands
// ---------------------------------------------------------------------------

async fn collect_tasks(client: &Aria2Client) -> Result<Vec<Aria2Task>, String> {
    let active = client.tell_active().await?;
    let waiting = client.tell_waiting(0, 1000).await?;
    let stopped = client.tell_stopped(0, 1000).await?;
    let mut tasks = Vec::new();
    let mut seen = HashSet::new();
    for block in [active, waiting, stopped] {
        if let Some(arr) = block.as_array() {
            for value in arr {
                let task = normalize_task(value);
                // `removed` results are tombstones produced by removeDownloadResult;
                // they must never show up in the task list.
                if task.status == "removed" {
                    continue;
                }
                if seen.insert(task.gid.clone()) {
                    tasks.push(task);
                }
            }
        }
    }
    Ok(tasks)
}

/// List all tasks: tellActive + tellWaiting(0,1000) + tellStopped(0,1000), normalized.
#[tauri::command]
pub async fn aria2_list_tasks() -> Result<Vec<Aria2Task>, String> {
    let client = client_from_runtime()?;
    collect_tasks(&client).await
}

/// One task by gid.
#[tauri::command]
pub async fn aria2_get_task(gid: String) -> Result<Aria2Task, String> {
    let client = client_from_runtime()?;
    let value = client.tell_status(&gid).await?;
    Ok(normalize_task(&value))
}

/// Add an HTTP/FTP/Magnet URL task. Returns the aria2 gid.
#[tauri::command]
pub async fn aria2_add_uri(
    state: State<'_, AppState>,
    request: AddUriRequest,
) -> Result<String, String> {
    let (aria, download_dir) = {
        let guard = state.config.lock().unwrap_or_else(|e| e.into_inner());
        (
            guard.engine_settings.aria2c.clone(),
            guard.module_dirs.aria2_download.clone(),
        )
    };
    let url = request.url.trim().to_string();
    if url.is_empty() {
        return Err("E_INVALID_REQUEST: url 不能为空".to_string());
    }
    let options = build_add_uri_options_with_dir(&request, &aria, &download_dir);
    let client = client_from_runtime()?;
    client.add_uri(std::slice::from_ref(&url), &options).await
}

/// Validate + base64-decode a .torrent payload.
pub fn decode_torrent_base64(input: &str) -> Result<Vec<u8>, String> {
    let cleaned: String = input.chars().filter(|c| !c.is_whitespace()).collect();
    if cleaned.is_empty() {
        return Err("E_INVALID_TORRENT: torrent_base64 为空".to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&cleaned)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(&cleaned))
        .map_err(|e| format!("E_INVALID_TORRENT: base64 解码失败: {e}"))?;
    if bytes.is_empty() {
        return Err("E_INVALID_TORRENT: 解码后为空".to_string());
    }
    Ok(bytes)
}

/// Maximum accepted `.torrent` file size (32 MB).
pub const MAX_TORRENT_FILE_BYTES: u64 = 32 * 1024 * 1024;

/// Validate that `path` has a case-insensitive `.torrent` extension.
pub fn validate_torrent_extension(path: &Path) -> Result<(), String> {
    let is_torrent = path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("torrent"))
        .unwrap_or(false);
    if !is_torrent {
        return Err(format!(
            "E_INVALID_TORRENT: 仅支持 .torrent 文件：{}",
            path.display()
        ));
    }
    Ok(())
}

/// Parse a user-supplied `.torrent` path (trimmed, extension-validated).
pub fn parse_torrent_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("E_INVALID_REQUEST: 种子文件路径不能为空".to_string());
    }
    let path = PathBuf::from(trimmed);
    validate_torrent_extension(&path)?;
    Ok(path)
}

/// Read a `.torrent` file after validating extension, type, emptiness and the
/// maximum byte size. The limit is a parameter so tests can exercise the
/// oversize branch with a tiny temporary file.
pub fn read_torrent_file(path: &Path, max_bytes: u64) -> Result<Vec<u8>, String> {
    validate_torrent_extension(path)?;
    let meta = std::fs::metadata(path).map_err(|err| {
        format!(
            "E_INVALID_TORRENT: 无法读取种子文件 {}：{err}",
            path.display()
        )
    })?;
    if !meta.is_file() {
        return Err(format!(
            "E_INVALID_TORRENT: 路径不是文件：{}",
            path.display()
        ));
    }
    if meta.len() == 0 {
        return Err(format!(
            "E_INVALID_TORRENT: 种子文件为空：{}",
            path.display()
        ));
    }
    if meta.len() > max_bytes {
        return Err(format!(
            "E_INVALID_TORRENT: 种子文件过大（{} 字节，上限 {} 字节）：{}",
            meta.len(),
            max_bytes,
            path.display()
        ));
    }
    std::fs::read(path).map_err(|err| format!("E_INVALID_TORRENT: 读取种子文件失败：{err}"))
}

/// Encode torrent bytes for the aria2.addTorrent JSON-RPC parameter.
pub fn encode_torrent_base64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Build aria2.addTorrent options: directory, split/connections and optional
/// per-task speed limits (KB/s, same unit as the GUI sliders).
pub fn build_torrent_options(
    settings: &Aria2Config,
    default_dir: &str,
    dir: Option<&str>,
    download_limit_kbps: Option<u32>,
    upload_limit_kbps: Option<u32>,
) -> Value {
    let mut opts = Map::new();
    let target_dir = dir
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| default_dir.trim());
    if !target_dir.is_empty() {
        opts.insert("dir".into(), Value::String(target_dir.to_string()));
    }
    if settings.split > 0 {
        opts.insert("split".into(), Value::String(settings.split.to_string()));
    }
    if settings.max_connections > 0 {
        opts.insert(
            "max-connection-per-server".into(),
            Value::String(settings.max_connections.to_string()),
        );
    }
    if let Some(kbps) = download_limit_kbps.filter(|value| *value > 0) {
        opts.insert(
            "max-download-limit".into(),
            Value::String(kbps_to_aria2_limit(kbps)),
        );
    }
    if let Some(kbps) = upload_limit_kbps.filter(|value| *value > 0) {
        opts.insert(
            "max-upload-limit".into(),
            Value::String(kbps_to_aria2_limit(kbps)),
        );
    }
    Value::Object(opts)
}

/// Add a .torrent task from a base64 string. Returns the aria2 gid.
#[tauri::command]
pub async fn aria2_add_torrent(
    state: State<'_, AppState>,
    torrent_base64: String,
    dir: Option<String>,
) -> Result<String, String> {
    decode_torrent_base64(&torrent_base64)?;
    let cleaned: String = torrent_base64
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    let (default_dir, settings) = {
        let guard = state.config.lock().unwrap_or_else(|e| e.into_inner());
        (
            guard.module_dirs.aria2_download.clone(),
            guard.engine_settings.aria2c.clone(),
        )
    };
    let opts = build_torrent_options(&settings, &default_dir, dir.as_deref(), None, None);
    let client = client_from_runtime()?;
    client.add_torrent(&cleaned, &opts).await
}

/// Import a local `.torrent` file (max 32 MB) and return the aria2 GID.
///
/// The file is read and base64-encoded in the backend; the front-end only passes
/// the absolute path picked by the native dialog / OS drag-and-drop.
#[tauri::command]
pub async fn aria2_add_torrent_file(
    state: State<'_, AppState>,
    path: String,
    dir: Option<String>,
    download_limit_kbps: Option<u32>,
    upload_limit_kbps: Option<u32>,
) -> Result<String, String> {
    let torrent_path = parse_torrent_path(&path)?;
    let bytes = read_torrent_file(&torrent_path, MAX_TORRENT_FILE_BYTES)?;
    let torrent_b64 = encode_torrent_base64(&bytes);
    let (default_dir, settings) = {
        let guard = state.config.lock().unwrap_or_else(|e| e.into_inner());
        (
            guard.module_dirs.aria2_download.clone(),
            guard.engine_settings.aria2c.clone(),
        )
    };
    let opts = build_torrent_options(
        &settings,
        &default_dir,
        dir.as_deref(),
        download_limit_kbps,
        upload_limit_kbps,
    );
    let client = client_from_runtime()?;
    client.add_torrent(&torrent_b64, &opts).await
}

/// True when `aria2.forceRemove` reports a task that is already stopped.
pub fn is_active_download_not_found(error: &str) -> bool {
    error
        .to_ascii_lowercase()
        .contains("active download not found")
}

/// True when `aria2.removeDownloadResult` reports a missing tombstone.
pub fn is_download_result_not_found(error: &str) -> bool {
    let lower = error.to_ascii_lowercase();
    lower.contains("not found") || lower.contains("could not remove download result")
}

/// Idempotent force-remove: forceRemove (tolerating "Active Download not
/// found") → removeDownloadResult (tolerating "not found") → saveSession.
/// Any other RPC failure is propagated.
pub async fn force_remove_idempotent(client: &Aria2Client, gid: &str) -> Result<(), String> {
    if let Err(error) = client.force_remove(gid).await {
        if !is_active_download_not_found(&error) {
            return Err(error);
        }
    }
    if let Err(error) = client.remove_download_result(gid).await {
        if !is_download_result_not_found(&error) {
            return Err(error);
        }
    }
    client.save_session().await
}

async fn task_action_impl(gid: &str, action: &str) -> Result<(), String> {
    let client = client_from_runtime()?;
    let normalized = action.trim().to_ascii_lowercase().replace('_', "-");
    match normalized.as_str() {
        "pause" => client.pause(gid).await,
        "unpause" | "resume" | "continue" | "start" => client.unpause(gid).await,
        "remove" | "delete" => client.remove(gid).await,
        "force-remove" | "forceremove" => force_remove_idempotent(&client, gid).await,
        other => Err(format!("E_INVALID_ACTION: 不支持的任务动作 '{other}'")),
    }
}

/// One entry point for task actions: pause | unpause | remove | force_remove.
#[tauri::command]
pub async fn aria2_task_action(gid: String, action: String) -> Result<(), String> {
    task_action_impl(&gid, &action).await
}

#[tauri::command]
pub async fn aria2_pause(gid: String) -> Result<(), String> {
    client_from_runtime()?.pause(&gid).await
}

#[tauri::command]
pub async fn aria2_unpause(gid: String) -> Result<(), String> {
    client_from_runtime()?.unpause(&gid).await
}

#[tauri::command]
pub async fn aria2_remove(gid: String) -> Result<(), String> {
    client_from_runtime()?.remove(&gid).await
}

#[tauri::command]
pub async fn aria2_force_remove(gid: String) -> Result<(), String> {
    let client = client_from_runtime()?;
    force_remove_idempotent(&client, &gid).await
}

/// Normalized global speed/stat snapshot.
#[tauri::command]
pub async fn aria2_get_global_stat() -> Result<Aria2GlobalStat, String> {
    let client = client_from_runtime()?;
    let raw = client.get_global_stat().await?;
    Ok(normalize_global_stat(&raw))
}

/// Change aria2 global options at runtime (hot, no restart).
/// `download_kbps` / `upload_kbps` use the GUI's KB/s unit; 0 = unlimited.
#[tauri::command]
pub async fn aria2_change_global_option(
    download_kbps: Option<u32>,
    upload_kbps: Option<u32>,
    options: Option<Value>,
) -> Result<(), String> {
    let mut map = Map::new();
    if let Some(kbps) = download_kbps {
        map.insert(
            "max-overall-download-limit".to_string(),
            Value::String(kbps_to_aria2_limit(kbps)),
        );
    }
    if let Some(kbps) = upload_kbps {
        map.insert(
            "max-overall-upload-limit".to_string(),
            Value::String(kbps_to_aria2_limit(kbps)),
        );
    }
    if let Some(extra) = options {
        match extra {
            Value::Object(extra_map) => {
                for (k, v) in extra_map {
                    map.insert(k, v);
                }
            }
            _ => return Err("E_INVALID_OPTION: options 必须是 JSON 对象".to_string()),
        }
    }
    stringify_option_values(&mut map);
    let client = client_from_runtime()?;
    client.change_global_option(&Value::Object(map)).await
}

/// Convenience wrapper for the two GUI speed sliders.
#[tauri::command]
pub async fn aria2_set_global_limit(download_kbps: u32, upload_kbps: u32) -> Result<(), String> {
    aria2_change_global_option(Some(download_kbps), Some(upload_kbps), None).await
}

// ---------------------------------------------------------------------------
// Tracker subscription sync
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct TrackerSyncResult {
    pub count: usize,
    pub trackers: Vec<String>,
    pub urls: Vec<String>,
    pub persisted_path: String,
    pub applied: bool,
    pub errors: Vec<String>,
    pub joined: String,
}

fn is_valid_tracker_url(candidate: &str) -> bool {
    let lower = candidate.to_ascii_lowercase();
    if !(lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("udp://")
        || lower.starts_with("ws://")
        || lower.starts_with("wss://"))
    {
        return false;
    }
    match reqwest::Url::parse(candidate) {
        Ok(url) => url.host_str().map(|h| !h.is_empty()).unwrap_or(false),
        Err(_) => false,
    }
}

/// Clean a tracker list document: strip comments/whitespace, keep only
/// http/https/udp/ws/wss URLs, dedupe preserving first-occurrence order.
pub fn clean_tracker_lines(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in text.lines() {
        let line = raw.trim().trim_start_matches('\u{feff}').trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.split('#').next().unwrap_or("").trim();
        for token in line.split(|c: char| c.is_whitespace() || c == ',') {
            let candidate = token.trim().trim_matches('"').trim_matches('\'');
            if candidate.is_empty() || !is_valid_tracker_url(candidate) {
                continue;
            }
            if seen.insert(candidate.to_string()) {
                out.push(candidate.to_string());
            }
        }
    }
    out
}

/// Merge several tracker list documents and dedupe across them.
pub fn merge_tracker_lists(lists: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for text in lists {
        for tracker in clean_tracker_lines(text) {
            if seen.insert(tracker.clone()) {
                out.push(tracker);
            }
        }
    }
    out
}

fn write_text_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, content.as_bytes()).map_err(|e| e.to_string())?;
    match std::fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(_) => {
            let _ = std::fs::remove_file(path);
            std::fs::rename(&tmp, path).map_err(|e| e.to_string())
        }
    }
}

/// Persist the merged tracker list as one URL per line (<dataDir>/aria2/trackers.txt).
pub fn persist_tracker_file(path: &Path, trackers: &[String]) -> Result<(), String> {
    let mut body = trackers.join("\n");
    if !body.is_empty() {
        body.push('\n');
    }
    write_text_atomic(path, &body)
}

fn read_tracker_file(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path)
        .map(|text| clean_tracker_lines(&text))
        .unwrap_or_default()
}

/// Cleaned trackers persisted by `aria2_sync_trackers` next to the managed
/// session file (`<dataDir>/aria2/trackers.txt`), reused for `bt-tracker`.
pub fn load_persisted_trackers(session_path: &Path) -> Vec<String> {
    session_path
        .parent()
        .map(|dir| read_tracker_file(&dir.join(ARIA2_TRACKERS_FILE)))
        .unwrap_or_default()
}

async fn tracker_http_client(mihomo_mixed_port: u16) -> reqwest::Client {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("UsefulTool-TrackerSync/1.0");
    if mihomo_mixed_port > 0 {
        let addr = std::net::SocketAddr::from(([127, 0, 0, 1], mihomo_mixed_port));
        let reachable = tokio::time::timeout(
            Duration::from_millis(200),
            tokio::net::TcpStream::connect(addr),
        )
        .await
        .map(|r| r.is_ok())
        .unwrap_or(false);
        if reachable {
            if let Ok(proxy) = reqwest::Proxy::all(format!("http://127.0.0.1:{mihomo_mixed_port}"))
            {
                builder = builder.proxy(proxy);
            }
        }
    }
    builder.build().unwrap_or_else(|_| reqwest::Client::new())
}

/// Fetch all tracker subscriptions, merge/dedupe them, persist them to
/// `<dataDir>/aria2/trackers.txt`, then push `bt-tracker` via changeGlobalOption
/// to the running engine. Per-URL failures are reported in `errors` and never
/// abort the other subscriptions.
#[tauri::command]
pub async fn aria2_sync_trackers(state: State<'_, AppState>) -> Result<TrackerSyncResult, String> {
    let (config, data_dir) = {
        let guard = state.config.lock().unwrap_or_else(|e| e.into_inner());
        (guard.clone(), state.data_dir.clone())
    };
    let urls: Vec<String> = config
        .engine_settings
        .aria2c
        .tracker_subscriptions
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let persisted = data_dir.join("aria2").join(ARIA2_TRACKERS_FILE);
    let persisted_path = persisted.to_string_lossy().into_owned();

    if urls.is_empty() {
        let _ = persist_tracker_file(&persisted, &[]);
        return Ok(TrackerSyncResult {
            count: 0,
            trackers: Vec::new(),
            urls,
            persisted_path,
            applied: false,
            errors: Vec::new(),
            joined: String::new(),
        });
    }

    let http = tracker_http_client(config.engine_settings.mihomo.mixed_port).await;
    let mut texts: Vec<String> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    for url in &urls {
        match http.get(url).send().await {
            Ok(resp) if resp.status().is_success() => match resp.text().await {
                Ok(text) => texts.push(text),
                Err(err) => errors.push(format!("{url}: {err}")),
            },
            Ok(resp) => errors.push(format!("{url}: HTTP {}", resp.status().as_u16())),
            Err(err) => errors.push(format!("{url}: {err}")),
        }
    }

    let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
    let merged = merge_tracker_lists(&refs);
    let joined = merged.join(",");
    if let Err(err) = persist_tracker_file(&persisted, &merged) {
        errors.push(format!("persist: {err}"));
    }

    let mut applied = false;
    if !joined.is_empty() {
        if let Ok(client) = client_from_runtime() {
            match client
                .change_global_option(&json!({ "bt-tracker": joined.clone() }))
                .await
            {
                Ok(()) => applied = true,
                Err(err) => errors.push(format!("changeGlobalOption: {err}")),
            }
        }
    }

    let count = merged.len() as u32;
    lock_runtime().state.loaded_tracker_count = count;
    {
        let mut guard = state.config.lock().unwrap_or_else(|e| e.into_inner());
        guard.engine_settings.aria2c.loaded_tracker_count = count;
        let snapshot = guard.clone();
        drop(guard);
        let _ = state.save(&snapshot);
    }

    Ok(TrackerSyncResult {
        count: merged.len(),
        trackers: merged,
        urls,
        persisted_path,
        applied,
        errors,
        joined,
    })
}

/// Read the persisted tracker list (`<dataDir>/aria2/trackers.txt`).
#[tauri::command]
pub fn aria2_get_trackers(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let path = state.data_dir.join("aria2").join(ARIA2_TRACKERS_FILE);
    Ok(read_tracker_file(&path))
}

// ---------------------------------------------------------------------------
// Open task folder in Explorer
// ---------------------------------------------------------------------------

/// Combine aria2's `dir` and first file path into an absolute path.
pub fn combine_task_path(dir: &str, file_path: &str) -> String {
    let file_path = file_path.trim();
    if file_path.is_empty() {
        return dir.trim().to_string();
    }
    if Path::new(file_path).is_absolute() {
        return file_path.to_string();
    }
    if dir.trim().is_empty() {
        return file_path.to_string();
    }
    Path::new(dir)
        .join(file_path)
        .to_string_lossy()
        .into_owned()
}

/// Open Explorer and select the task's file (falls back to its dir).
#[tauri::command]
pub async fn aria2_open_task_folder(gid: String) -> Result<bool, String> {
    let client = client_from_runtime()?;
    let status = client.tell_status(&gid).await?;
    let dir = status.get("dir").and_then(Value::as_str).unwrap_or("");
    let first_path = status
        .get("files")
        .and_then(Value::as_array)
        .and_then(|files| files.first())
        .and_then(|f| f.get("path"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let target = combine_task_path(dir, first_path);
    if target.trim().is_empty() {
        return Err("E_TASK_PATH: 该任务没有可定位的文件路径".to_string());
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let child = std::process::Command::new("explorer.exe")
            .arg(format!("/select,{target}"))
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .spawn()
            .map_err(|e| format!("E_OPEN_FOLDER: {e}"))?;
        let _ = child;
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("E_UNSUPPORTED: 仅支持 Windows 资源管理器".to_string())
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpListener, TcpStream};
    use std::sync::Arc;
    use std::thread::JoinHandle;

    // ---- tiny loopback HTTP JSON-RPC mock server -------------------------

    struct MockServer {
        addr: SocketAddr,
        requests: Arc<Mutex<Vec<Value>>>,
        _handle: Option<JoinHandle<()>>,
    }

    impl MockServer {
        fn start<F>(count: usize, responder: F) -> Self
        where
            F: Fn(&Value) -> Value + Send + 'static,
        {
            let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind mock listener");
            let addr = listener.local_addr().unwrap();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let sink = requests.clone();
            let handle = std::thread::spawn(move || {
                for _ in 0..count {
                    let Ok((mut stream, _)) = listener.accept() else {
                        break;
                    };
                    let body = read_http_body(&mut stream);
                    let request: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                    sink.lock().unwrap().push(request.clone());
                    let reply = responder(&request);
                    let bytes = serde_json::to_vec(&reply).unwrap();
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        bytes.len()
                    );
                    let _ = stream.write_all(head.as_bytes());
                    let _ = stream.write_all(&bytes);
                    let _ = stream.flush();
                }
            });
            Self {
                addr,
                requests,
                _handle: Some(handle),
            }
        }

        fn url(&self) -> String {
            format!("http://{}/jsonrpc", self.addr)
        }

        fn requests(&self) -> Vec<Value> {
            self.requests.lock().unwrap().clone()
        }
    }

    fn find_header_end(buf: &[u8]) -> Option<usize> {
        buf.windows(4).position(|w| w == b"\r\n\r\n")
    }

    fn read_http_body(stream: &mut TcpStream) -> Vec<u8> {
        let mut buf: Vec<u8> = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            let n = stream.read(&mut chunk).unwrap_or(0);
            if n == 0 {
                return Vec::new();
            }
            buf.extend_from_slice(&chunk[..n]);
            if let Some(pos) = find_header_end(&buf) {
                let head = String::from_utf8_lossy(&buf[..pos]).to_ascii_lowercase();
                let content_length = head
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length:"))
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                let start = pos + 4;
                while buf.len() < start + content_length {
                    let n = stream.read(&mut chunk).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                }
                return buf[start..start + content_length.min(buf.len() - start)].to_vec();
            }
        }
    }

    fn rpc_ok(req: &Value, result: Value) -> Value {
        json!({
            "jsonrpc": "2.0",
            "id": req.get("id").cloned().unwrap_or(Value::Null),
            "result": result,
        })
    }

    fn rpc_error(req: &Value, code: i64, message: &str) -> Value {
        json!({
            "jsonrpc": "2.0",
            "id": req.get("id").cloned().unwrap_or(Value::Null),
            "error": { "code": code, "message": message },
        })
    }

    fn sample_request() -> AddUriRequest {
        AddUriRequest {
            url: "https://example.com/file.zip".into(),
            headers: Some(vec![
                "Authorization: Bearer token-123".into(),
                "X-Custom: yes".into(),
            ]),
            referer: Some("https://example.com/page".into()),
            user_agent: None,
            cookie: Some("sid=abc; theme=dark".into()),
            dir: Some("D:\\Downloads\\Incoming".into()),
            out: None,
            filename: Some("file.zip".into()),
        }
    }

    fn test_config() -> Aria2Config {
        let mut cfg = Aria2Config::default();
        cfg.rpc_secret = "test-secret".to_string();
        cfg.split = 8;
        cfg.max_connections = 4;
        cfg
    }

    fn test_session_path() -> PathBuf {
        PathBuf::from("C:\\data\\aria2\\aria2.session")
    }

    // ---- Aria2Client against loopback mock server ------------------------

    #[tokio::test]
    async fn aria2_client_add_uri_sends_token_and_curl_headers() {
        let server = MockServer::start(1, |req| rpc_ok(req, json!("gid1")));
        let client = Aria2Client::new(server.url(), Some("s3cr3t".into()));
        let req = sample_request();
        let options = build_add_uri_options(&req, &test_config());
        let gid = client
            .add_uri(&[req.url.clone()], &options)
            .await
            .expect("add_uri");
        assert_eq!(gid, "gid1");

        let sent = server.requests();
        assert_eq!(sent.len(), 1);
        let call = &sent[0];
        assert_eq!(call["jsonrpc"], "2.0");
        assert!(call["id"].as_str().map(|s| !s.is_empty()).unwrap_or(false));
        assert_eq!(call["method"], "aria2.addUri");
        assert_eq!(call["params"][0], "token:s3cr3t");
        assert_eq!(call["params"][1][0], "https://example.com/file.zip");
        let opts = &call["params"][2];
        let headers = opts["header"].as_array().expect("header array");
        let joined = headers
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("\n");
        assert!(joined.contains("Authorization: Bearer token-123"));
        assert!(joined.contains("X-Custom: yes"));
        assert!(joined.contains("Referer: https://example.com/page"));
        assert!(joined.contains("Cookie: sid=abc; theme=dark"));
        assert!(joined.contains("User-Agent: UsefulTool/1.5 (Windows NT 10.0; Win64; x64)"));
        assert_eq!(opts["dir"], "D:\\Downloads\\Incoming");
        assert_eq!(opts["out"], "file.zip");
        assert_eq!(opts["split"], "8");
        assert_eq!(opts["max-connection-per-server"], "4");
    }

    #[tokio::test]
    async fn aria2_client_omits_token_when_secret_empty() {
        let server = MockServer::start(1, |req| rpc_ok(req, json!("gid2")));
        let client = Aria2Client::new(server.url(), Some(String::new()));
        let gid = client
            .add_uri(&["https://a.test/x".into()], &json!({}))
            .await
            .unwrap();
        assert_eq!(gid, "gid2");
        let call = &server.requests()[0];
        assert_eq!(call["params"].as_array().unwrap().len(), 2);
        assert_eq!(call["params"][0][0], "https://a.test/x");
    }

    #[tokio::test]
    async fn aria2_client_maps_rpc_error_to_e_aria2_rpc() {
        let server = MockServer::start(1, |req| {
            json!({
                "jsonrpc": "2.0",
                "id": req.get("id").cloned().unwrap_or(Value::Null),
                "error": {"code": 1, "message": "Unauthorized"}
            })
        });
        let client = Aria2Client::new(server.url(), None);
        let err = client.get_version().await.unwrap_err();
        assert_eq!(err, "E_ARIA2_RPC: 1 Unauthorized");
    }

    #[tokio::test]
    async fn aria2_client_pause_unpause_remove_force_remove_methods() {
        let server = MockServer::start(4, |req| rpc_ok(req, json!("gid-9")));
        let client = Aria2Client::new(server.url(), None);
        client.pause("gid-9").await.unwrap();
        client.unpause("gid-9").await.unwrap();
        client.remove("gid-9").await.unwrap();
        client.force_remove("gid-9").await.unwrap();
        let sent = server.requests();
        let methods: Vec<&str> = sent.iter().map(|r| r["method"].as_str().unwrap()).collect();
        assert_eq!(
            methods,
            vec![
                "aria2.pause",
                "aria2.unpause",
                "aria2.remove",
                "aria2.forceRemove"
            ]
        );
        for r in &sent {
            assert_eq!(r["params"].as_array().unwrap(), &vec![json!("gid-9")]);
        }
    }

    #[tokio::test]
    async fn force_remove_idempotent_continues_after_active_download_not_found() {
        let server = MockServer::start(3, |req| match req["method"].as_str().unwrap_or("") {
            "aria2.forceRemove" => rpc_error(req, 1, "Active Download not found"),
            _ => rpc_ok(req, json!("OK")),
        });
        let client = Aria2Client::new(server.url(), None);
        force_remove_idempotent(&client, "gid-x").await.unwrap();
        let sent = server.requests();
        let methods: Vec<&str> = sent
            .iter()
            .map(|request| request["method"].as_str().unwrap_or(""))
            .collect();
        assert_eq!(
            methods,
            vec![
                "aria2.forceRemove",
                "aria2.removeDownloadResult",
                "aria2.saveSession"
            ]
        );
        assert_eq!(sent[1]["params"], json!(["gid-x"]));
        assert_eq!(sent[2]["params"], json!([]));
    }

    #[tokio::test]
    async fn force_remove_idempotent_tolerates_missing_download_result() {
        let server = MockServer::start(3, |req| match req["method"].as_str().unwrap_or("") {
            "aria2.forceRemove" => rpc_error(req, 1, "Active Download not found"),
            "aria2.removeDownloadResult" => rpc_error(req, 1, "Download Result not found"),
            _ => rpc_ok(req, json!("OK")),
        });
        let client = Aria2Client::new(server.url(), None);
        force_remove_idempotent(&client, "gid-y").await.unwrap();
        assert_eq!(server.requests().len(), 3);
    }

    #[tokio::test]
    async fn force_remove_idempotent_propagates_real_errors() {
        let server = MockServer::start(1, |req| rpc_error(req, 1, "Unauthorized"));
        let client = Aria2Client::new(server.url(), None);
        let error = force_remove_idempotent(&client, "gid-z").await.unwrap_err();
        assert!(error.contains("Unauthorized"), "{error}");
        let methods: Vec<String> = server
            .requests()
            .iter()
            .map(|request| request["method"].as_str().unwrap_or("").to_string())
            .collect();
        assert_eq!(methods, vec!["aria2.forceRemove"]);
    }

    #[tokio::test]
    async fn collect_tasks_filters_removed_tombstones() {
        let server = MockServer::start(3, |req| match req["method"].as_str().unwrap_or("") {
            "aria2.tellActive" => rpc_ok(req, json!([{"gid": "active-1", "status": "active"}])),
            "aria2.tellWaiting" => rpc_ok(req, json!([{"gid": "wait-1", "status": "waiting"}])),
            "aria2.tellStopped" => rpc_ok(
                req,
                json!([
                    {"gid": "removed-1", "status": "removed"},
                    {"gid": "done-1", "status": "complete"}
                ]),
            ),
            _ => rpc_ok(req, json!([])),
        });
        let client = Aria2Client::new(server.url(), None);
        let tasks = collect_tasks(&client).await.unwrap();
        let gids: Vec<&str> = tasks.iter().map(|task| task.gid.as_str()).collect();
        assert_eq!(gids, vec!["active-1", "wait-1", "done-1"]);
        assert!(tasks.iter().all(|task| task.status != "removed"));
    }

    #[tokio::test]
    async fn aria2_client_change_global_option_and_limits() {
        let server = MockServer::start(1, |req| rpc_ok(req, json!("OK")));
        let client = Aria2Client::new(server.url(), None);
        let options = build_global_limit_options(1024, 256);
        client.change_global_option(&options).await.unwrap();
        let sent = &server.requests()[0];
        assert_eq!(sent["method"], "aria2.changeGlobalOption");
        assert_eq!(sent["params"][0]["max-overall-download-limit"], "1024K");
        assert_eq!(sent["params"][0]["max-overall-upload-limit"], "256K");
        assert_eq!(
            build_global_limit_options(0, 0)["max-overall-download-limit"],
            "0"
        );
        assert_eq!(kbps_to_aria2_limit(16), "16K");
    }

    #[tokio::test]
    async fn aria2_client_tell_methods_and_get_version() {
        let server = MockServer::start(5, |req| match req["method"].as_str().unwrap() {
            "aria2.tellActive" => rpc_ok(req, json!([])),
            "aria2.tellWaiting" => rpc_ok(req, json!([])),
            "aria2.tellStopped" => rpc_ok(req, json!([])),
            "aria2.tellStatus" => rpc_ok(req, json!({"gid": "g1", "status": "active"})),
            _ => rpc_ok(req, json!({"version": "1.37.0", "enabledFeatures": []})),
        });
        let client = Aria2Client::new(server.url(), None);
        client.tell_active().await.unwrap();
        client.tell_waiting(0, 1000).await.unwrap();
        client.tell_stopped(0, 1000).await.unwrap();
        client.tell_status("g1").await.unwrap();
        let v = client.get_version().await.unwrap();
        assert_eq!(v["version"], "1.37.0");
        let sent = server.requests();
        assert_eq!(sent[1]["params"], json!([0, 1000]));
        assert_eq!(sent[3]["params"], json!(["g1"]));
        assert_eq!(sent[4]["params"], json!([]));
    }

    #[tokio::test]
    async fn aria2_client_http_status_error() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = read_http_body(&mut stream);
            let _ = stream.write_all(
                b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 4\r\nConnection: close\r\n\r\nboom",
            );
        });
        let client = Aria2Client::new(format!("http://{addr}/jsonrpc"), None);
        let err = client.get_version().await.unwrap_err();
        assert!(err.starts_with("E_ARIA2_HTTP: HTTP 500"), "{err}");
        handle.join().unwrap();
    }

    #[tokio::test]
    async fn aria2_client_add_torrent_sends_base64_first() {
        let server = MockServer::start(1, |req| rpc_ok(req, json!("gid-t")));
        let client = Aria2Client::new(server.url(), None);
        let gid = client
            .add_torrent("ZDE6YW5ub3VuY2U=", &json!({"dir": "D:\\dl"}))
            .await
            .unwrap();
        assert_eq!(gid, "gid-t");
        let sent = &server.requests()[0];
        assert_eq!(sent["method"], "aria2.addTorrent");
        assert_eq!(sent["params"][0], "ZDE6YW5ub3VuY2U=");
        assert_eq!(sent["params"][1]["dir"], "D:\\dl");
    }

    #[tokio::test]
    async fn aria2_client_parse_bad_json_is_error() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = read_http_body(&mut stream);
            let _ = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nnotjson",
            );
        });
        let client = Aria2Client::new(format!("http://{addr}/jsonrpc"), None);
        let err = client.get_version().await.unwrap_err();
        assert!(err.starts_with("E_ARIA2_RPC: invalid JSON"), "{err}");
        handle.join().unwrap();
    }

    // ---- addUri options ---------------------------------------------------

    #[test]
    fn build_add_uri_options_merges_curl_headers() {
        let req = sample_request();
        let opts = build_add_uri_options(&req, &test_config());
        let headers: Vec<&str> = opts["header"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert!(headers.contains(&"Authorization: Bearer token-123"));
        assert!(headers.contains(&"Referer: https://example.com/page"));
        assert!(headers.contains(&"Cookie: sid=abc; theme=dark"));
        assert!(headers.iter().any(|h| h.starts_with("User-Agent: ")));
        assert_eq!(opts["dir"], "D:\\Downloads\\Incoming");
        assert_eq!(opts["out"], "file.zip");
    }

    #[test]
    fn build_add_uri_options_does_not_duplicate_headers() {
        let mut req = sample_request();
        req.headers = Some(vec![
            "User-Agent: CustomUA/1.0".into(),
            "Referer: https://a.test/".into(),
            "Cookie: a=1".into(),
        ]);
        req.user_agent = Some("AnotherUA".into());
        let opts = build_add_uri_options(&req, &test_config());
        let headers = opts["header"].as_array().unwrap();
        assert_eq!(
            headers
                .iter()
                .filter(|h| h.as_str().unwrap().starts_with("User-Agent:"))
                .count(),
            1
        );
        assert_eq!(
            headers
                .iter()
                .filter(|h| h.as_str().unwrap().starts_with("Referer:"))
                .count(),
            1
        );
        assert_eq!(
            headers
                .iter()
                .filter(|h| h.as_str().unwrap().starts_with("Cookie:"))
                .count(),
            1
        );
    }

    #[test]
    fn build_add_uri_options_sanitizes_out_and_uses_config_split() {
        let mut req = sample_request();
        req.filename = Some("C:\\Users\\me\\Downloads\\weird name.tar.gz".into());
        req.out = None;
        let opts = build_add_uri_options(&req, &test_config());
        assert_eq!(opts["out"], "weird name.tar.gz");
        assert_eq!(opts["split"], "8");
        assert_eq!(opts["max-connection-per-server"], "4");
        assert_eq!(sanitize_out_name(".."), None);
        assert_eq!(sanitize_out_name("a/b/c.txt"), Some("c.txt".into()));
        assert_eq!(sanitize_out_name("C:\\x\\y.zip"), Some("y.zip".into()));
    }

    #[test]
    fn build_add_uri_options_with_dir_uses_default_dir() {
        let mut req = sample_request();
        req.dir = None;
        let opts = build_add_uri_options_with_dir(&req, &test_config(), "D:\\DefaultDir");
        assert_eq!(opts["dir"], "D:\\DefaultDir");
        let opts2 = build_add_uri_options(&req, &test_config());
        assert!(opts2.get("dir").is_none());
    }

    #[test]
    fn add_uri_request_deserializes_camel_case() {
        let value = json!({
            "url": "https://example.com/a.zip",
            "headers": ["X-A: 1"],
            "userAgent": "UA/1",
            "referer": "https://ref",
            "cookie": "k=v",
            "dir": "D:\\x",
            "filename": "a.zip"
        });
        let req: AddUriRequest = serde_json::from_value(value).unwrap();
        assert_eq!(req.user_agent.as_deref(), Some("UA/1"));
        assert_eq!(req.headers.as_ref().unwrap()[0], "X-A: 1");
        assert_eq!(req.filename.as_deref(), Some("a.zip"));
        let minimal: AddUriRequest = serde_json::from_value(json!({"url": "u"})).unwrap();
        assert!(minimal.headers.is_none());
    }

    // ---- config synthesis -------------------------------------------------

    fn conf_map(text: &str) -> std::collections::HashMap<String, String> {
        text.lines()
            .filter_map(|l| l.split_once('='))
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn synthesize_conf_contains_core_values() {
        let mut cfg = test_config();
        cfg.rpc_secret = "sec".into();
        cfg.global_download_limit_kbps = 100;
        cfg.global_upload_limit_kbps = 50;
        let text = synthesize_aria2_conf(
            &cfg,
            &EngineAdvanced::default(),
            "D:\\Downloads",
            6800,
            &test_session_path(),
        )
        .unwrap();
        let map = conf_map(&text);
        assert_eq!(map.get("enable-rpc").unwrap(), "true");
        assert_eq!(map.get("rpc-listen-all").unwrap(), "false");
        assert_eq!(map.get("rpc-listen-port").unwrap(), "6800");
        assert_eq!(map.get("rpc-secret").unwrap(), "sec");
        assert_eq!(map.get("dir").unwrap(), "D:\\Downloads");
        assert_eq!(map.get("max-concurrent-downloads").unwrap(), "5");
        assert_eq!(map.get("split").unwrap(), "8");
        assert_eq!(map.get("max-connection-per-server").unwrap(), "4");
        assert_eq!(map.get("max-overall-download-limit").unwrap(), "102400");
        assert_eq!(map.get("max-overall-upload-limit").unwrap(), "51200");
        assert!(map.get("user-agent").unwrap().starts_with("UsefulTool"));
        assert_eq!(map.get("continue").unwrap(), "true");
        assert_eq!(map.get("file-allocation").unwrap(), "prealloc");
    }

    #[test]
    fn synthesize_conf_contains_bittorrent_defaults() {
        let text = synthesize_aria2_conf(
            &test_config(),
            &EngineAdvanced::default(),
            "D:\\Downloads",
            6800,
            &test_session_path(),
        )
        .unwrap();
        let map = conf_map(&text);
        assert_eq!(map.get("enable-dht").unwrap(), "true");
        assert_eq!(map.get("bt-enable-lpd").unwrap(), "true");
        assert_eq!(map.get("enable-peer-exchange").unwrap(), "true");
        assert_eq!(map.get("follow-torrent").unwrap(), "true");
    }

    #[test]
    fn synthesize_conf_uses_cleaned_persisted_trackers_for_bt_tracker() {
        let root = std::env::temp_dir().join(format!(
            "useful-tool-aria2-trackers-{}",
            uuid::Uuid::new_v4()
        ));
        let aria_dir = root.join("aria2");
        std::fs::create_dir_all(&aria_dir).unwrap();
        let session_path = aria_dir.join("aria2.session");
        std::fs::write(&session_path, b"").unwrap();
        std::fs::write(
            aria_dir.join(ARIA2_TRACKERS_FILE),
            "# comment\nhttps://a.example/announce\nudp://b.example:1337/announce\nhttps://a.example/announce\nftp://bad.example/x\n",
        )
        .unwrap();

        let text = synthesize_aria2_conf(
            &test_config(),
            &EngineAdvanced::default(),
            "D:\\Downloads",
            6800,
            &session_path,
        )
        .unwrap();
        let map = conf_map(&text);
        assert_eq!(
            map.get("bt-tracker").unwrap(),
            "https://a.example/announce,udp://b.example:1337/announce"
        );
        assert_eq!(
            load_persisted_trackers(&session_path),
            vec![
                "https://a.example/announce".to_string(),
                "udp://b.example:1337/announce".to_string()
            ]
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn ensure_aria2_rpc_secret_generates_token_and_conf_uses_it() {
        let mut cfg = Aria2Config::default();
        assert!(cfg.rpc_secret.is_empty());
        assert!(ensure_aria2_rpc_secret(&mut cfg));

        let token = cfg.rpc_secret.clone();
        assert!((24..=32).contains(&token.len()), "token={token:?}");
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));

        let text = synthesize_aria2_conf(
            &cfg,
            &EngineAdvanced::default(),
            "D:\\Downloads",
            6800,
            &test_session_path(),
        )
        .unwrap();
        assert_eq!(conf_map(&text).get("rpc-secret").unwrap(), &token);

        // A second call must keep the existing value untouched.
        assert!(!ensure_aria2_rpc_secret(&mut cfg));
        assert_eq!(cfg.rpc_secret, token);
    }

    #[test]
    fn ensure_aria2_rpc_secret_preserves_non_empty_original_value() {
        let mut cfg = test_config();
        let original = cfg.rpc_secret.clone();
        assert!(!ensure_aria2_rpc_secret(&mut cfg));
        assert_eq!(cfg.rpc_secret, original);

        // Whitespace-only counts as empty and must be replaced.
        let mut cfg = Aria2Config::default();
        cfg.rpc_secret = "   ".to_string();
        assert!(ensure_aria2_rpc_secret(&mut cfg));
        assert!(!cfg.rpc_secret.trim().is_empty());
    }

    #[test]
    fn aria2_start_secret_is_persisted_through_app_state() {
        let root =
            std::env::temp_dir().join(format!("useful-tool-aria2-secret-{}", uuid::Uuid::new_v4()));
        let state = AppState::from_data_dir(root.clone(), true);
        assert!(state
            .snapshot()
            .config
            .engine_settings
            .aria2c
            .rpc_secret
            .is_empty());

        assert!(ensure_aria2_rpc_secret_persisted(&state).unwrap());
        let generated = state
            .snapshot()
            .config
            .engine_settings
            .aria2c
            .rpc_secret
            .clone();
        assert!((24..=32).contains(&generated.len()));

        // The exact value must survive a fresh AppState load (what aria2_start
        // re-reads after persisting).
        let reloaded = AppState::from_data_dir(root.clone(), true);
        assert_eq!(
            reloaded.snapshot().config.engine_settings.aria2c.rpc_secret,
            generated
        );
        assert!(!ensure_aria2_rpc_secret_persisted(&reloaded).unwrap());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn synthesize_conf_raw_overrides_non_core_options() {
        let adv = EngineAdvanced {
            raw_config: "# 注释\nbt-save-metadata=true\nfile-allocation=none\ncustom-opt=hello\n"
                .into(),
            extra_args: String::new(),
        };
        let text =
            synthesize_aria2_conf(&test_config(), &adv, "D:\\dl", 6801, &test_session_path())
                .unwrap();
        let map = conf_map(&text);
        assert_eq!(map.get("bt-save-metadata").unwrap(), "true");
        assert_eq!(map.get("file-allocation").unwrap(), "none");
        assert_eq!(map.get("custom-opt").unwrap(), "hello");
        assert_eq!(map.get("rpc-listen-port").unwrap(), "6801");
    }

    #[test]
    fn synthesize_conf_core_values_win_over_raw() {
        let adv = EngineAdvanced {
            raw_config: "rpc-listen-port=1\ndir=C:\\evil\nmax-concurrent-downloads=99\nsplit=1\nmax-connection-per-server=1\nmax-overall-download-limit=1\nuser-agent=evil\nrpc-secret=x\nenable-rpc=false\nrpc-listen-all=true".into(),
            extra_args: String::new(),
        };
        let text =
            synthesize_aria2_conf(&test_config(), &adv, "D:\\real", 6802, &test_session_path())
                .unwrap();
        let map = conf_map(&text);
        assert_eq!(map.get("rpc-listen-port").unwrap(), "6802");
        assert_eq!(map.get("dir").unwrap(), "D:\\real");
        assert_eq!(map.get("max-concurrent-downloads").unwrap(), "5");
        assert_eq!(map.get("split").unwrap(), "8");
        assert_eq!(map.get("max-connection-per-server").unwrap(), "4");
        assert_eq!(map.get("enable-rpc").unwrap(), "true");
        assert_eq!(map.get("rpc-listen-all").unwrap(), "false");
        assert_eq!(map.get("rpc-secret").unwrap(), "test-secret");
        assert!(map.get("user-agent").unwrap().starts_with("UsefulTool"));
    }

    #[test]
    fn synthesize_conf_rejects_malformed_raw_config() {
        for raw in [
            "this line has no equals",
            "bad key=1",
            "=value",
            "bad/key=1",
            "好键=1",
        ] {
            let adv = EngineAdvanced {
                raw_config: raw.into(),
                extra_args: String::new(),
            };
            let err =
                synthesize_aria2_conf(&test_config(), &adv, "D:\\dl", 6800, &test_session_path())
                    .unwrap_err();
            assert!(err.starts_with("E_INVALID_CONFIG"), "raw={raw:?} err={err}");
        }
    }

    #[test]
    fn synthesize_conf_rejects_control_chars_in_core_values() {
        let adv = EngineAdvanced::default();
        let err = synthesize_aria2_conf(
            &test_config(),
            &adv,
            "D:\\dl\nrpc-listen-port=1",
            6800,
            &test_session_path(),
        )
        .unwrap_err();
        assert!(err.starts_with("E_INVALID_CONFIG"));
        let mut cfg = test_config();
        cfg.rpc_secret = "a\rb".into();
        assert!(synthesize_aria2_conf(&cfg, &adv, "D:\\dl", 6800, &test_session_path()).is_err());
    }

    #[test]
    fn synthesize_conf_rejects_empty_secret_and_keeps_zero_limits() {
        let cfg = Aria2Config::default();
        let err = synthesize_aria2_conf(
            &cfg,
            &EngineAdvanced::default(),
            "",
            6800,
            &test_session_path(),
        )
        .unwrap_err();
        assert!(err.starts_with("E_INVALID_CONFIG"), "{err}");
        assert!(err.contains("rpc-secret"), "{err}");

        let mut cfg = Aria2Config::default();
        cfg.rpc_secret = "token".to_string();
        let text = synthesize_aria2_conf(
            &cfg,
            &EngineAdvanced::default(),
            "",
            6800,
            &test_session_path(),
        )
        .unwrap();
        let map = conf_map(&text);
        assert_eq!(map.get("rpc-secret").unwrap(), "token");
        assert_eq!(map.get("max-overall-download-limit").unwrap(), "0");
        assert_eq!(map.get("max-overall-upload-limit").unwrap(), "0");
        assert_eq!(map.get("dir").unwrap(), "");
    }

    #[test]
    fn prepare_aria2_runtime_creates_download_dir_and_session_file() {
        let root = std::env::temp_dir().join(format!("useful-tool-aria2-{}", uuid::Uuid::new_v4()));
        let download_dir = root.join("Downloads");
        let data_dir = root.join("data");

        let paths = prepare_aria2_runtime(download_dir.to_str().unwrap(), &data_dir).unwrap();
        assert!(download_dir.is_dir());
        assert!(data_dir.join("aria2").is_dir());
        assert_eq!(
            paths.session_path,
            data_dir.join("aria2").join("aria2.session")
        );
        assert!(paths.session_path.is_file());
        assert_eq!(
            std::fs::read(&paths.session_path).unwrap(),
            Vec::<u8>::new()
        );

        // A pre-existing session must never be truncated on restart.
        std::fs::write(&paths.session_path, "existing\n").unwrap();
        prepare_aria2_runtime(download_dir.to_str().unwrap(), &data_dir).unwrap();
        assert_eq!(
            std::fs::read_to_string(&paths.session_path).unwrap(),
            "existing\n"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn synthesize_conf_contains_input_and_save_session_paths() {
        let text = synthesize_aria2_conf(
            &test_config(),
            &EngineAdvanced::default(),
            "D:\\Downloads",
            6800,
            &test_session_path(),
        )
        .unwrap();
        let map = conf_map(&text);
        let expected = test_session_path().display().to_string();
        assert_eq!(map.get("input-file").unwrap(), &expected);
        assert_eq!(map.get("save-session").unwrap(), &expected);
    }

    #[test]
    fn synthesize_conf_rejects_windows_illegal_options() {
        for (raw, needle) in [
            ("event-poll=epoll", "event-poll"),
            ("file-allocation=trunc", "file-allocation"),
            ("file-allocation=falloc", "file-allocation"),
        ] {
            let adv = EngineAdvanced {
                raw_config: raw.into(),
                extra_args: String::new(),
            };
            let err =
                synthesize_aria2_conf(&test_config(), &adv, "D:\\dl", 6800, &test_session_path())
                    .unwrap_err();
            assert!(err.starts_with("E_INVALID_CONFIG"), "raw={raw:?} err={err}");
            assert!(err.contains(needle), "raw={raw:?} err={err}");
        }
        assert!(audit_aria2_conf_windows("event-poll=select\nfile-allocation=prealloc\n").is_ok());
    }

    #[test]
    fn summarize_aria2_exit_reports_code_and_stderr_tail() {
        let message = summarize_aria2_exit(Some(28), "Parse error: event-poll\nUnknown option");
        assert!(
            message.starts_with("E_ARIA2_EXITED: 退出码 28:"),
            "{message}"
        );
        assert!(message.contains("Parse error: event-poll | Unknown option"));
        let unknown = summarize_aria2_exit(None, "");
        assert!(unknown.contains("退出码 未知"), "{unknown}");
        assert!(unknown.contains("无 stderr/stdout 输出"), "{unknown}");
    }

    #[cfg(windows)]
    #[test]
    fn sidecar_early_exit_is_detected_with_real_exit_code() {
        let sm = SidecarManager::new();
        let cmd = std::env::var("COMSPEC")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("C:\\Windows\\System32\\cmd.exe"));
        let status = sm
            .spawn(
                "aria2c-early-exit-test",
                &cmd,
                &["/C".to_string(), "exit 3".to_string()],
                None,
            )
            .expect("spawn cmd.exe");
        let pid = status.pid.expect("child pid");
        let deadline = Instant::now() + Duration::from_secs(3);
        while sidecar_process_running(&sm, "aria2c-early-exit-test") && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!sidecar_process_running(&sm, "aria2c-early-exit-test"));
        assert_eq!(process_exit_code(pid), Some(3));
        let _ = sm.stop("aria2c-early-exit-test");
    }

    // ---- extra CLI args ---------------------------------------------------

    #[test]
    fn parse_extra_cli_args_supports_quotes() {
        let argv = parse_extra_cli_args(
            "--max-connection-per-server=16 --user-agent=\"foo bar\" --dir='C:\\My Downloads'",
        );
        assert_eq!(
            argv,
            vec![
                "--max-connection-per-server=16",
                "--user-agent=foo bar",
                "--dir=C:\\My Downloads"
            ]
        );
        assert_eq!(
            parse_extra_cli_args("  --a=1   --b=2  "),
            vec!["--a=1", "--b=2"]
        );
        assert!(parse_extra_cli_args("").is_empty());
    }

    #[test]
    fn parse_extra_cli_args_rejects_dangerous_tokens() {
        let argv = parse_extra_cli_args(
            "--ok=1 --bad=1;rm -rf / --pipe=|whoami --dollar=$HOME --paren=(x)",
        );
        assert!(argv.is_empty());
        assert!(!is_safe_extra_arg("a&b"));
        assert!(is_safe_extra_arg("--safe=1"));
    }

    #[test]
    fn parse_extra_cli_args_unclosed_quote_is_empty() {
        assert!(parse_extra_cli_args("--x=\"unterminated").is_empty());
        assert_eq!(parse_extra_cli_args("--x=\"a\\\"b\""), vec!["--x=a\"b"]);
    }

    // ---- port probing -----------------------------------------------------

    /// The port probes really bind loopback ports; serialize them so tests
    /// running in parallel cannot steal each other's free port.
    static PORT_TEST_LOCK: Mutex<()> = Mutex::new(());

    fn lock_port_tests() -> MutexGuard<'static, ()> {
        PORT_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn choose_aria2_port_returns_preferred_when_free() {
        let _guard = lock_port_tests();
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let free_port = listener.local_addr().unwrap().port();
        drop(listener);
        let sel = choose_aria2_port(free_port, "auto-shift").unwrap();
        assert_eq!(sel.port, free_port);
        assert!(!sel.shifted);
    }

    #[test]
    fn choose_aria2_port_auto_shift_skips_busy_port() {
        let _guard = lock_port_tests();
        let occupied = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let busy_port = occupied.local_addr().unwrap().port();
        let sel = choose_aria2_port(busy_port, "auto-shift").unwrap();
        assert!(sel.shifted);
        assert_ne!(sel.port, busy_port);
        assert_eq!(sel.preferred, busy_port);
        let probe = TcpListener::bind(("127.0.0.1", sel.port)).unwrap();
        drop(probe);
        drop(occupied);
    }

    #[test]
    fn choose_aria2_port_prompt_and_fail_codes() {
        let _guard = lock_port_tests();
        let occupied = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let busy_port = occupied.local_addr().unwrap().port();
        let err = choose_aria2_port(busy_port, "prompt").unwrap_err();
        assert!(err.starts_with("E_PORT_CONFLICT_PROMPT: "), "{err}");
        let err = choose_aria2_port(busy_port, "fail").unwrap_err();
        assert!(err.starts_with("E_PORT_CONFLICT: "), "{err}");
        assert!(!err.starts_with("E_PORT_CONFLICT_PROMPT"));
    }

    #[test]
    fn find_free_rpc_port_skips_busy_port() {
        let _guard = lock_port_tests();
        let occupied = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let busy = occupied.local_addr().unwrap().port();
        let found = find_free_rpc_port(busy, 32).unwrap();
        assert_ne!(found, busy);
        let listener = TcpListener::bind(("127.0.0.1", found)).unwrap();
        drop(listener);
    }

    #[test]
    fn find_free_rpc_port_zero_tries_is_error() {
        let _guard = lock_port_tests();
        assert!(find_free_rpc_port(6800, 0).is_err());
    }

    // ---- external RPC URL validation --------------------------------------

    #[test]
    fn validate_rpc_url_accepts_loopback() {
        assert!(validate_rpc_url("http://127.0.0.1:6800/jsonrpc").is_ok());
        assert!(validate_rpc_url("http://localhost:6800/jsonrpc").is_ok());
        assert!(validate_rpc_url("https://[::1]:6800/jsonrpc").is_ok());
        assert!(validate_rpc_url("  http://127.0.0.1:6800/jsonrpc  ").is_ok());
    }

    #[test]
    fn validate_rpc_url_rejects_non_loopback_and_schemes() {
        for bad in [
            "http://192.168.1.20:6800/jsonrpc",
            "http://example.com:6800/jsonrpc",
            "file:///C:/x",
            "ws://127.0.0.1:6800",
            "",
            "not a url",
            "http://user:pass@127.0.0.1:6800/jsonrpc",
        ] {
            let err = validate_rpc_url(bad).unwrap_err();
            assert!(
                err.starts_with("E_INVALID_RPC_URL"),
                "bad={bad:?} err={err}"
            );
        }
    }

    // ---- tracker cleaning ------------------------------------------------

    #[test]
    fn clean_tracker_lines_filters_and_dedups() {
        let text = "\u{feff}# comment\n\n  https://tracker.example/announce  \nudp://tracker.example:1337/announce\nftp://bad.example/x\nhttp://dup.example/a\nhttp://dup.example/a\nws://ws.example/socket\nwss://wss.example/socket\nnot a url\nhttp://ok.example/announce # inline\n";
        let out = clean_tracker_lines(text);
        assert_eq!(
            out,
            vec![
                "https://tracker.example/announce",
                "udp://tracker.example:1337/announce",
                "http://dup.example/a",
                "ws://ws.example/socket",
                "wss://wss.example/socket",
                "http://ok.example/announce"
            ]
        );
    }

    #[test]
    fn merge_tracker_lists_dedups_across_inputs() {
        let merged = merge_tracker_lists(&[
            "https://a.example/announce\nudp://b.example:1/announce",
            "udp://b.example:1/announce\nwss://c.example/s",
        ]);
        assert_eq!(
            merged,
            vec![
                "https://a.example/announce",
                "udp://b.example:1/announce",
                "wss://c.example/s"
            ]
        );
        assert!(merge_tracker_lists(&[]).is_empty());
        assert_eq!(
            merged.join(","),
            "https://a.example/announce,udp://b.example:1/announce,wss://c.example/s"
        );
    }

    #[test]
    fn persist_tracker_file_roundtrip() {
        let dir =
            std::env::temp_dir().join(format!("useful-tool-trackers-{}", uuid::Uuid::new_v4()));
        let path = dir.join("aria2").join("trackers.txt");
        let list = vec![
            "https://a.example/announce".to_string(),
            "udp://b.example:1/announce".to_string(),
        ];
        persist_tracker_file(&path, &list).unwrap();
        assert_eq!(read_tracker_file(&path), list);
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "https://a.example/announce\nudp://b.example:1/announce\n"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    // ---- normalization ----------------------------------------------------

    #[test]
    fn normalize_task_parses_strings_and_files() {
        let raw = json!({
            "gid": "2089b05ecca3d829",
            "status": "active",
            "totalLength": "34896138",
            "completedLength": "1234",
            "downloadSpeed": "10670",
            "uploadSpeed": "0",
            "connections": "2",
            "numSeeders": "1",
            "dir": "D:\\Downloads",
            "errorMessage": "",
            "files": [{
                "index": "1",
                "path": "D:\\Downloads\\ubuntu.iso",
                "length": "34896138",
                "completedLength": "1234",
                "selected": "true",
                "uris": [{"uri": "https://example.com/ubuntu.iso", "status": "used"}]
            }]
        });
        let task = normalize_task(&raw);
        assert_eq!(task.gid, "2089b05ecca3d829");
        assert_eq!(task.status, "active");
        assert_eq!(task.name, "ubuntu.iso");
        assert_eq!(task.total_length, 34896138);
        assert_eq!(task.completed_length, 1234);
        assert_eq!(task.download_speed, 10670);
        assert_eq!(task.connections, 2);
        assert_eq!(task.num_seeders, 1);
        assert_eq!(task.dir, "D:\\Downloads");
        assert_eq!(task.files.len(), 1);
        assert_eq!(task.files[0].index, 1);
        assert_eq!(task.files[0].length, 34896138);
        assert!(task.files[0].selected);
        assert_eq!(task.url.as_deref(), Some("https://example.com/ubuntu.iso"));
        assert_eq!(task.is_bt, Some(true));
    }

    #[test]
    fn normalize_task_bt_name_and_status() {
        let raw = json!({
            "gid": "g2",
            "status": "paused",
            "bittorrent": {"info": {"name": "My Movie.mkv"}},
            "files": [{"index": "1", "path": "/downloads/My Movie.mkv", "length": "10", "completedLength": "5", "selected": "true"}]
        });
        let task = normalize_task(&raw);
        assert_eq!(task.name, "My Movie.mkv");
        assert_eq!(task.status, "paused");
        assert_eq!(task.is_bt, Some(true));

        let plain = normalize_task(&json!({"gid": "g3", "status": "complete", "files": []}));
        assert_eq!(plain.status, "complete");
        assert_eq!(plain.name, "g3");
    }

    #[test]
    fn normalize_global_stat_parses_strings() {
        let stat = normalize_global_stat(&json!({
            "downloadSpeed": "10670",
            "uploadSpeed": "0",
            "numActive": "2",
            "numWaiting": "3",
            "numStopped": "4",
            "numStoppedTotal": "7"
        }));
        assert_eq!(stat.download_speed, 10670);
        assert_eq!(stat.upload_speed, 0);
        assert_eq!(stat.num_active, 2);
        assert_eq!(stat.num_waiting, 3);
        assert_eq!(stat.num_stopped, 4);
        assert_eq!(stat.num_stopped_total, 7);
    }

    #[test]
    fn aria2_state_serializes_camel_case() {
        let state = Aria2State {
            mode: "managed".into(),
            rpc_url: "http://127.0.0.1:6800/jsonrpc".into(),
            rpc_port: 6800,
            preferred_port: 6800,
            port_shifted: true,
            process_running: true,
            available: true,
            last_error: None,
            version: Some("1.37.0".into()),
            loaded_tracker_count: 12,
            ..Aria2State::default()
        };
        let v = serde_json::to_value(&state).unwrap();
        assert_eq!(v["mode"], "managed");
        assert_eq!(v["processRunning"], true);
        assert_eq!(v["portShifted"], true);
        assert_eq!(v["preferredPort"], 6800);
        assert_eq!(v["rpcPort"], 6800);
        assert_eq!(v["rpcUrl"], "http://127.0.0.1:6800/jsonrpc");
        assert_eq!(v["loadedTrackerCount"], 12);
        assert_eq!(v["available"], true);
        assert!(v.get("lastError").is_some());
    }

    #[test]
    fn combine_task_path_handles_absolute_relative_and_empty() {
        assert_eq!(
            combine_task_path("D:\\Downloads", "D:\\Downloads\\a.iso"),
            "D:\\Downloads\\a.iso"
        );
        assert_eq!(
            combine_task_path("D:\\Downloads", "a.iso"),
            "D:\\Downloads\\a.iso"
        );
        assert_eq!(combine_task_path("D:\\Downloads", ""), "D:\\Downloads");
        assert_eq!(combine_task_path("", "C:\\x\\a.bin"), "C:\\x\\a.bin");
        assert_eq!(combine_task_path("", ""), "");
    }

    #[test]
    fn decode_torrent_base64_validates() {
        let ok = decode_torrent_base64("ZDE6YW5ub3VuY2U=").unwrap();
        assert_eq!(ok, b"d1:announce".to_vec());
        assert!(decode_torrent_base64("  ").is_err());
        assert!(decode_torrent_base64("!!!notbase64!!!").is_err());
    }

    #[test]
    fn torrent_file_validation_size_and_base64_construction() {
        let root =
            std::env::temp_dir().join(format!("useful-tool-torrent-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();

        // Uppercase extension must be accepted case-insensitively.
        let torrent = root.join("sample.TORRENT");
        std::fs::write(&torrent, b"d1:announce").unwrap();
        let bytes = read_torrent_file(&torrent, MAX_TORRENT_FILE_BYTES).unwrap();
        assert_eq!(bytes, b"d1:announce".to_vec());
        let encoded = encode_torrent_base64(&bytes);
        assert_eq!(encoded, "ZDE6YW5ub3VuY2U=");
        assert_eq!(decode_torrent_base64(&encoded).unwrap(), bytes);

        // Wrong extension.
        let text = root.join("not-a-torrent.txt");
        std::fs::write(&text, b"hello").unwrap();
        let error = read_torrent_file(&text, MAX_TORRENT_FILE_BYTES).unwrap_err();
        assert!(error.starts_with("E_INVALID_TORRENT"), "{error}");

        // Empty file.
        let empty = root.join("empty.torrent");
        std::fs::write(&empty, b"").unwrap();
        assert!(read_torrent_file(&empty, MAX_TORRENT_FILE_BYTES)
            .unwrap_err()
            .contains("为空"));

        // Oversize branch: use a tiny cap instead of allocating a 32 MB file.
        let error = read_torrent_file(&torrent, 4).unwrap_err();
        assert!(error.contains("过大"), "{error}");
        assert_eq!(MAX_TORRENT_FILE_BYTES, 32 * 1024 * 1024);

        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn build_torrent_options_passes_dir_and_limits() {
        let opts = build_torrent_options(
            &test_config(),
            "D:\\Default",
            Some("E:\\Seeds"),
            Some(512),
            Some(64),
        );
        assert_eq!(opts["dir"], "E:\\Seeds");
        assert_eq!(opts["split"], "8");
        assert_eq!(opts["max-connection-per-server"], "4");
        assert_eq!(opts["max-download-limit"], "512K");
        assert_eq!(opts["max-upload-limit"], "64K");

        let fallback = build_torrent_options(&test_config(), "D:\\Default", None, None, None);
        assert_eq!(fallback["dir"], "D:\\Default");
        assert!(fallback.get("max-download-limit").is_none());
    }

    #[test]
    fn build_add_uri_options_handles_newline_injection() {
        let mut req = sample_request();
        req.referer = Some("https://x\r\nX-Evil: 1".into());
        let opts = build_add_uri_options(&req, &test_config());
        let headers = opts["header"].as_array().unwrap();
        assert!(headers.iter().all(|h| !h.as_str().unwrap().contains('\n')));
    }

    #[test]
    fn normalize_task_missing_fields_defaults() {
        let task = normalize_task(&json!({}));
        assert_eq!(task.gid, "");
        assert_eq!(task.status, "unknown");
        assert_eq!(task.total_length, 0);
        assert!(task.files.is_empty());
    }
}
