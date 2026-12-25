//! Useful Tool — Phase 2C: `useful.bookmarks` multi-browser bookmarks engine.
//!
//! Safety invariants:
//! - Discovery and parsing are read-only. Firefox `places.sqlite` is never opened at its
//!   original path: it is copied to a unique temporary directory first and opened read-only.
//! - Only Chromium `Bookmarks` files may be written. Before any write we create an exact
//!   backup plus `.meta.json`; writes use a same-directory temp file and rename, and restore
//!   the backup if the write fails.
//! - Logs never include full bookmark URLs with query strings.

use crate::app_state::{AppConfig, AppState};
use futures_util::{stream::FuturesUnordered, StreamExt};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};
use url::Url;
use uuid::Uuid;

pub const BOOKMARKS_PLUGIN_ID: &str = "useful.bookmarks";
pub const BOOKMARKS_SCAN_PROGRESS_EVENT: &str = "useful-tool://bookmarks-scan-progress";
pub const BOOKMARKS_PINNED_EVENT: &str = "useful-tool://bookmarks-pinned-updated";
pub const PINNED_FILE: &str = "pinned-bookmarks.json";
pub const BACKUPS_DIR: &str = "bookmarks-backups";

const CHROMIUM_EPOCH_OFFSET_MS: i64 = 11_644_473_600_000;
const DEFAULT_SCAN_CONCURRENCY: usize = 16;
const MAX_SCAN_CONCURRENCY: usize = 64;
const SCAN_TIMEOUT_SECS: u64 = 8;
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 UsefulTool/0.1";

/// Global cancellation flag for an in-flight bookmark scan.
pub static SCAN_CANCEL: AtomicBool = AtomicBool::new(false);
static SCAN_ACTIVE: AtomicBool = AtomicBool::new(false);

static LAST_ITEMS: Lazy<Mutex<Vec<BookmarkEntry>>> = Lazy::new(|| Mutex::new(Vec::new()));
static LAST_SCAN_SUMMARY: Lazy<Mutex<Option<BookmarkScanSummary>>> = Lazy::new(|| Mutex::new(None));

/* --------------------------------------------------------------------------
 * A. Data models
 * -------------------------------------------------------------------------- */

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkSource {
    pub id: String,
    pub browser: String,
    pub profile: String,
    pub name: String,
    /// `chromium` | `firefox` | `html`
    pub kind: String,
    pub path: String,
    pub count: usize,
    pub exists: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkEntry {
    pub id: String,
    pub source_id: String,
    pub title: String,
    pub url: String,
    pub folder: String,
    pub source: String,
    pub added_at_ms: Option<i64>,
    /// `unknown` | `ok` | `redirect` | `dead` | `restricted`
    pub status: String,
    pub http_status: Option<u16>,
    pub final_url: Option<String>,
    pub error: Option<String>,
    pub duplicate: bool,
    pub duplicate_of: Option<String>,
    pub pinned: bool,
}

impl BookmarkEntry {
    fn new_unknown(
        id: String,
        source_id: &str,
        source_name: &str,
        title: String,
        url: String,
        folder: String,
        added_at_ms: Option<i64>,
    ) -> Self {
        Self {
            id,
            source_id: source_id.to_string(),
            title,
            url,
            folder,
            source: source_name.to_string(),
            added_at_ms,
            status: "unknown".into(),
            http_status: None,
            final_url: None,
            error: None,
            duplicate: false,
            duplicate_of: None,
            pinned: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkScanSummary {
    pub total: usize,
    pub ok: usize,
    pub redirect: usize,
    pub dead: usize,
    pub restricted: usize,
    pub duplicates: usize,
    pub elapsed_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkScanProgress {
    pub scanned: usize,
    pub total: usize,
    pub ok: usize,
    pub redirect: usize,
    pub dead: usize,
    pub restricted: usize,
    pub duplicates: usize,
    pub done: bool,
    pub current_url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkCleanResult {
    pub removed: usize,
    pub remaining: usize,
    pub backup_path: String,
    pub browser_running: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkBackupInfo {
    pub file_name: String,
    pub path: String,
    pub browser: String,
    pub profile: String,
    pub timestamp_ms: u64,
    pub size_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PinnedBookmark {
    pub id: String,
    pub title: String,
    pub url: String,
    pub domain: String,
    pub added_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserRunningInfo {
    pub browser: String,
    pub running: bool,
    pub processes: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BookmarkBackupMeta {
    original_path: String,
    browser: String,
    profile: String,
    created_at_ms: u64,
}

/* --------------------------------------------------------------------------
 * Shared helpers
 * -------------------------------------------------------------------------- */

fn lock_config(guard: &Mutex<AppConfig>) -> std::sync::MutexGuard<'_, AppConfig> {
    guard.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn log_book(app: Option<&AppHandle>, level: &str, message: &str) {
    if let Some(app) = app {
        let _ = crate::logger::log_with_app(app, level, "bookmarks", message);
    } else {
        match level {
            "ERROR" => crate::logger::log_error("bookmarks", message),
            "WARN" => crate::logger::log_warn("bookmarks", message),
            _ => crate::logger::log_info("bookmarks", message),
        }
    }
}

/// Redacted URL for logs: scheme + host + port + path, never query/userinfo/fragment.
fn redact_url_for_log(url: &str) -> String {
    match Url::parse(url.trim()) {
        Ok(parsed) => {
            let host = parsed.host_str().unwrap_or("");
            let port = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
            format!("{}://{}{}{}", parsed.scheme(), host, port, parsed.path())
        }
        Err(_) => "(invalid-url)".into(),
    }
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("创建目录失败 ({}): {e}", parent.display()))?;
        }
    }
    let file_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("file");
    let tmp = path.with_file_name(format!(".{file_name}.{}.tmp", Uuid::new_v4()));
    let write_result = (|| -> Result<(), String> {
        let mut file = fs::File::create(&tmp)
            .map_err(|e| format!("创建临时文件失败 ({}): {e}", tmp.display()))?;
        file.write_all(bytes)
            .map_err(|e| format!("写入临时文件失败 ({}): {e}", tmp.display()))?;
        file.sync_all()
            .map_err(|e| format!("刷盘临时文件失败 ({}): {e}", tmp.display()))?;
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("原子替换失败 ({}): {err}", path.display()));
    }
    Ok(())
}

/// Read, parse and deduplicate entries from a Chromium `Bookmarks` JSON string.
pub fn parse_chromium_bookmarks(
    raw: &str,
    source_id: &str,
    source_name: &str,
) -> Result<Vec<BookmarkEntry>, String> {
    let root: Value =
        serde_json::from_str(raw).map_err(|e| format!("无效的 Chromium Bookmarks JSON: {e}"))?;
    let roots = root
        .get("roots")
        .and_then(Value::as_object)
        .ok_or_else(|| "Chromium Bookmarks 缺少 roots 对象".to_string())?;
    let mut entries = Vec::new();
    let mut url_index = 0usize;
    for key in ["bookmark_bar", "other", "synced"] {
        if let Some(node) = roots.get(key) {
            let folder = node
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(key)
                .to_string();
            collect_chromium_node(
                node,
                &folder,
                source_id,
                source_name,
                &mut url_index,
                &mut entries,
            );
        }
    }
    Ok(entries)
}

fn chromium_time_to_unix_ms(value: &Value) -> Option<i64> {
    let micros = match value {
        Value::String(s) => s.trim().parse::<i64>().ok()?,
        Value::Number(n) => n.as_i64()?,
        _ => return None,
    };
    if micros <= 0 {
        return None;
    }
    Some(micros / 1000 - CHROMIUM_EPOCH_OFFSET_MS)
}

fn collect_chromium_node(
    node: &Value,
    folder: &str,
    source_id: &str,
    source_name: &str,
    url_index: &mut usize,
    out: &mut Vec<BookmarkEntry>,
) {
    let node_type = node.get("type").and_then(Value::as_str).unwrap_or("");
    let name = node
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if node_type == "url" {
        let Some(url) = node.get("url").and_then(Value::as_str).map(str::trim) else {
            return;
        };
        if url.is_empty() {
            return;
        }
        let index = *url_index;
        *url_index += 1;
        let guid = node
            .get("guid")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let id = match guid {
            Some(g) => g.to_string(),
            None => format!("{source_id}:{index}"),
        };
        let added_at_ms = node.get("date_added").and_then(chromium_time_to_unix_ms);
        out.push(BookmarkEntry::new_unknown(
            id,
            source_id,
            source_name,
            name.to_string(),
            url.to_string(),
            folder.to_string(),
            added_at_ms,
        ));
    } else if let Some(children) = node.get("children").and_then(Value::as_array) {
        let child_folder = if name.is_empty() { folder } else { name };
        for child in children {
            collect_chromium_node(child, child_folder, source_id, source_name, url_index, out);
        }
    }
}

/* --------------------------------------------------------------------------
 * C. URL normalization / duplicate marking
 * -------------------------------------------------------------------------- */

fn percent_decode_loose(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(hi), Some(lo)) = (hi, lo) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn is_tracking_param(key_lower: &str) -> bool {
    if key_lower.starts_with("utm_") || key_lower.starts_with("spm_") {
        return true;
    }
    matches!(
        key_lower,
        "fbclid"
            | "gclid"
            | "dclid"
            | "gbraid"
            | "wbraid"
            | "msclkid"
            | "mc_cid"
            | "mc_eid"
            | "spm"
            | "scm"
            | "vd_source"
            | "igshid"
            | "yclid"
            | "twclid"
            | "ttclid"
            | "li_fat_id"
            | "mkt_tok"
            | "_hsenc"
            | "_hsmi"
            | "_openstat"
            | "vero_id"
            | "wickedid"
            | "oly_anon_id"
            | "oly_enc_id"
            | "rb_clickid"
            | "s_cid"
            | "elqtrackid"
    )
}

/// Canonical URL used for duplicate grouping.
/// - http/https: lowercase scheme/host, strip host trailing dot, default port, fragment,
///   tracking query params, sort remaining query params by key, trim trailing path slashes.
/// - Everything else: original string trimmed.
pub fn normalize_url(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let Ok(mut parsed) = Url::parse(trimmed) else {
        return trimmed.to_string();
    };
    let scheme = parsed.scheme().to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return trimmed.to_string();
    }

    if let Some(host) = parsed.host_str().map(|h| h.to_string()) {
        let cleaned = host.trim_end_matches('.').to_ascii_lowercase();
        if !cleaned.is_empty() && cleaned != host {
            let _ = parsed.set_host(Some(&cleaned));
        }
    }
    if (scheme == "http" && parsed.port() == Some(80))
        || (scheme == "https" && parsed.port() == Some(443))
    {
        let _ = parsed.set_port(None);
    }
    parsed.set_fragment(None);

    if let Some(query) = parsed.query().map(str::to_string) {
        let mut pairs: Vec<(String, Option<String>, String)> = Vec::new();
        for part in query.split('&').filter(|p| !p.is_empty()) {
            let (raw_key, raw_value) = match part.split_once('=') {
                Some((k, v)) => (k, Some(v.to_string())),
                None => (part, None),
            };
            let decoded_key = percent_decode_loose(raw_key).to_ascii_lowercase();
            if is_tracking_param(&decoded_key) {
                continue;
            }
            pairs.push((raw_key.to_string(), raw_value, decoded_key));
        }
        pairs.sort_by(|a, b| {
            a.2.cmp(&b.2)
                .then_with(|| a.0.cmp(&b.0))
                .then_with(|| a.1.cmp(&b.1))
        });
        if pairs.is_empty() {
            parsed.set_query(None);
        } else {
            let rebuilt = pairs
                .iter()
                .map(|(k, v, _)| match v {
                    Some(val) => format!("{k}={val}"),
                    None => k.clone(),
                })
                .collect::<Vec<_>>()
                .join("&");
            parsed.set_query(Some(&rebuilt));
        }
    }

    let path = parsed.path().to_string();
    if path.len() > 1 {
        let trimmed_path = path.trim_end_matches('/');
        let new_path = if trimmed_path.is_empty() {
            "/"
        } else {
            trimmed_path
        };
        if new_path != path {
            parsed.set_path(new_path);
        }
    }
    parsed.to_string()
}

/// Mark duplicate entries using [`normalize_url`]. Returns the number of duplicates.
pub fn mark_duplicates(entries: &mut [BookmarkEntry]) -> usize {
    let mut primary: HashMap<String, String> = HashMap::new();
    let mut duplicates = 0usize;
    for entry in entries.iter_mut() {
        entry.duplicate = false;
        entry.duplicate_of = None;
        let key = normalize_url(&entry.url);
        if key.is_empty() {
            continue;
        }
        if let Some(first_id) = primary.get(&key) {
            entry.duplicate = true;
            entry.duplicate_of = Some(first_id.clone());
            duplicates += 1;
        } else {
            primary.insert(key, entry.id.clone());
        }
    }
    duplicates
}

fn html_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn decode_html_entity(entity: &str) -> Option<String> {
    let lower = entity.to_ascii_lowercase();
    match lower.as_str() {
        "amp" => return Some("&".into()),
        "lt" => return Some("<".into()),
        "gt" => return Some(">".into()),
        "quot" => return Some("\"".into()),
        "apos" => return Some("'".into()),
        "nbsp" => return Some("\u{00a0}".into()),
        _ => {}
    }
    if let Some(hex) = lower.strip_prefix("#x") {
        return u32::from_str_radix(hex, 16)
            .ok()
            .and_then(char::from_u32)
            .map(|c| c.to_string());
    }
    if let Some(dec) = lower.strip_prefix('#') {
        return dec
            .parse::<u32>()
            .ok()
            .and_then(char::from_u32)
            .map(|c| c.to_string());
    }
    None
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            if entity.len() <= 12 {
                if let Some(decoded) = decode_html_entity(entity) {
                    out.push_str(&decoded);
                    rest = &after[semi + 1..];
                    continue;
                }
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn strip_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn find_case_insensitive(haystack: &str, needle_lower: &str) -> Option<usize> {
    haystack.to_ascii_lowercase().find(needle_lower)
}

fn read_until_closing(rest: &str, closing_tag_lower: &str) -> (String, usize) {
    match find_case_insensitive(rest, closing_tag_lower) {
        Some(pos) => (rest[..pos].to_string(), pos + closing_tag_lower.len()),
        None => (rest.to_string(), rest.len()),
    }
}

fn find_tag_end(after_lt: &str) -> Option<usize> {
    let mut quote: Option<char> = None;
    for (idx, ch) in after_lt.char_indices() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => {}
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            None if ch == '>' => return Some(idx),
            _ => {}
        }
    }
    None
}

fn get_attr(attrs: &str, name: &str) -> Option<String> {
    let bytes = attrs.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    while i < len {
        while i < len && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        let start = i;
        while i < len
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'>'
            && bytes[i] != b'/'
        {
            i += 1;
        }
        if start == i {
            i += 1;
            continue;
        }
        let key = &attrs[start..i];
        while i < len && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = String::new();
        if i < len && bytes[i] == b'=' {
            i += 1;
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < len && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let vstart = i;
                while i < len && bytes[i] != quote {
                    i += 1;
                }
                value = attrs[vstart..i].to_string();
                if i < len {
                    i += 1;
                }
            } else {
                let vstart = i;
                while i < len && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                    i += 1;
                }
                value = attrs[vstart..i].to_string();
            }
        }
        if key.eq_ignore_ascii_case(name) {
            return Some(value);
        }
    }
    None
}

/// Parse Netscape bookmark HTML (`<!DOCTYPE NETSCAPE-Bookmark-file-1>`).
pub fn parse_netscape_html(html: &str, source_id: &str, source_name: &str) -> Vec<BookmarkEntry> {
    let mut entries = Vec::new();
    let mut folder_stack: Vec<String> = Vec::new();
    let mut pending_folder: Option<String> = None;
    let mut rest = html;
    let mut index = 0usize;

    while let Some(lt) = rest.find('<') {
        let after = &rest[lt + 1..];
        if after.starts_with("!--") {
            match after.find("-->") {
                Some(end) => rest = &after[end + 3..],
                None => break,
            }
            continue;
        }
        let Some(gt) = find_tag_end(after) else {
            break;
        };
        let inner = &after[..gt];
        rest = &after[gt + 1..];
        let trimmed = inner.trim_start();
        let closing = trimmed.starts_with('/');
        let body = trimmed.strip_prefix('/').unwrap_or(trimmed).trim_start();
        let name_end = body
            .find(|c: char| c.is_whitespace() || c == '/')
            .unwrap_or(body.len());
        let tag = body[..name_end].to_ascii_lowercase();
        let attrs = &body[name_end..];

        match tag.as_str() {
            "h3" if !closing => {
                let (text, consumed) = read_until_closing(rest, "</h3>");
                rest = &rest[consumed..];
                let clean = decode_html_entities(&strip_tags(&text)).trim().to_string();
                pending_folder = Some(clean);
            }
            "dl" => {
                if closing {
                    folder_stack.pop();
                } else {
                    folder_stack.push(pending_folder.take().unwrap_or_default());
                }
            }
            "a" if !closing => {
                let (text, consumed) = read_until_closing(rest, "</a>");
                rest = &rest[consumed..];
                let title = decode_html_entities(&strip_tags(&text)).trim().to_string();
                let Some(href) = get_attr(attrs, "href") else {
                    continue;
                };
                let url = decode_html_entities(href.trim()).trim().to_string();
                if url.is_empty() {
                    continue;
                }
                let added_at_ms = get_attr(attrs, "add_date")
                    .and_then(|v| v.trim().parse::<i64>().ok())
                    .filter(|secs| *secs > 0)
                    .map(|secs| secs * 1000);
                let folder = folder_stack.last().cloned().unwrap_or_default();
                let id = format!("{source_id}:{index}");
                index += 1;
                entries.push(BookmarkEntry::new_unknown(
                    id,
                    source_id,
                    source_name,
                    title,
                    url,
                    folder,
                    added_at_ms,
                ));
            }
            _ => {}
        }
    }
    entries
}

/// Parse a Firefox `places.sqlite` via an isolated read-only temporary copy.
pub fn parse_firefox_places(path: &Path) -> Result<Vec<BookmarkEntry>, String> {
    if !path.is_file() {
        return Err(format!(
            "E_FILE_NOT_FOUND: Firefox places.sqlite 不存在: {}",
            path.display()
        ));
    }
    let tmp_dir = std::env::temp_dir().join(format!("useful-tool-bookmarks-{}", Uuid::new_v4()));
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建 Firefox 临时副本目录失败: {e}"))?;
    let copied = tmp_dir.join("places.sqlite");
    if let Err(err) = fs::copy(path, &copied) {
        let _ = fs::remove_dir_all(&tmp_dir);
        return Err(format!("复制 Firefox places.sqlite 到临时目录失败: {err}"));
    }

    let result = (|| -> Result<Vec<BookmarkEntry>, String> {
        let conn = rusqlite::Connection::open_with_flags(
            &copied,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| format!("只读打开 places.sqlite 临时副本失败: {e}"))?;

        let mut folder_map: HashMap<i64, String> = HashMap::new();
        if let Ok(mut folder_stmt) =
            conn.prepare("SELECT id, title FROM moz_bookmarks WHERE type = 2")
        {
            if let Ok(rows) = folder_stmt.query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, Option<String>>(1)?))
            }) {
                for row in rows.flatten() {
                    if let Some(title) = row.1 {
                        if !title.trim().is_empty() {
                            folder_map.insert(row.0, title);
                        }
                    }
                }
            }
        }

        let profile = path
            .parent()
            .and_then(|p| p.file_name())
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "default".into());
        let source_id = format!("firefox:{profile}");

        let mut stmt = conn
            .prepare(
                "SELECT b.id, b.title, b.parent, b.dateAdded, p.url \
                 FROM moz_bookmarks b JOIN moz_places p ON p.id=b.fk \
                 WHERE b.type=1 ORDER BY b.id",
            )
            .map_err(|e| format!("查询 Firefox 书签失败: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                let id: i64 = row.get(0)?;
                let title: Option<String> = row.get(1)?;
                let parent: Option<i64> = row.get(2)?;
                let date_added: Option<i64> = row.get(3)?;
                let url: Option<String> = row.get(4)?;
                Ok((id, title, parent, date_added, url))
            })
            .map_err(|e| format!("读取 Firefox 书签行失败: {e}"))?;

        let mut entries = Vec::new();
        for row in rows {
            let (id, title, parent, date_added, url) =
                row.map_err(|e| format!("读取 Firefox 书签行失败: {e}"))?;
            let Some(url) = url.map(|u| u.trim().to_string()).filter(|u| !u.is_empty()) else {
                continue;
            };
            let folder = parent
                .and_then(|pid| folder_map.get(&pid).cloned())
                .unwrap_or_default();
            let added_at_ms = date_added
                .filter(|micros| *micros > 0)
                .map(|micros| micros / 1000);
            entries.push(BookmarkEntry::new_unknown(
                format!("{source_id}:{id}"),
                &source_id,
                "Firefox",
                title.unwrap_or_default(),
                url,
                folder,
                added_at_ms,
            ));
        }
        Ok(entries)
    })();

    // `conn` lives inside the closure above and is dropped before cleanup runs.
    let _ = fs::remove_dir_all(&tmp_dir);
    result
}

fn source_id_for_file(path: &Path) -> String {
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "bookmarks".into());
    format!("file:{file_name}")
}

/// Load a user-specified bookmark file, detecting Chromium JSON, Firefox places.sqlite
/// (always via temporary copy) or Netscape HTML.
pub fn load_bookmark_file(
    path: &Path,
    source_name: Option<&str>,
) -> Result<Vec<BookmarkEntry>, String> {
    if !path.is_file() {
        return Err(format!(
            "E_FILE_NOT_FOUND: 书签文件不存在: {}",
            path.display()
        ));
    }
    let display_name = source_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            path.file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "手动导入".into())
        });

    let mut head = [0u8; 16];
    let mut file =
        fs::File::open(path).map_err(|e| format!("打开书签文件失败 ({}): {e}", path.display()))?;
    let read = file
        .read(&mut head)
        .map_err(|e| format!("读取书签文件失败: {e}"))?;
    drop(file);
    if read >= 16 && &head[..16] == b"SQLite format 3\0" {
        let mut entries = parse_firefox_places(path)?;
        for entry in &mut entries {
            entry.source = display_name.clone();
        }
        return Ok(entries);
    }

    let raw = fs::read_to_string(path).map_err(|e| format!("读取书签文件失败: {e}"))?;
    let trimmed = raw.trim_start_matches('\u{feff}').trim_start();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let source_id = source_id_for_file(path);

    if ext == "json" || trimmed.starts_with('{') || trimmed.starts_with('[') {
        return parse_chromium_bookmarks(trimmed, &source_id, &display_name);
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("netscape-bookmark-file-1")
        || (lower.contains("<dl") && lower.contains("<a "))
        || ext == "html"
        || ext == "htm"
    {
        return Ok(parse_netscape_html(&raw, &source_id, &display_name));
    }
    Err("E_UNSUPPORTED_FORMAT: 无法识别书签文件格式（支持 Chromium JSON、Firefox places.sqlite、Netscape HTML）".into())
}

/* --------------------------------------------------------------------------
 * B. Discovery (read-only; never writes to browser data)
 * -------------------------------------------------------------------------- */

const CHROMIUM_BROWSERS: [(&str, &str, &[&str]); 4] = [
    ("chrome", "Chrome", &["Google", "Chrome", "User Data"]),
    ("edge", "Edge", &["Microsoft", "Edge", "User Data"]),
    (
        "brave",
        "Brave",
        &["BraveSoftware", "Brave-Browser", "User Data"],
    ),
    ("vivaldi", "Vivaldi", &["Vivaldi", "User Data"]),
];

fn chromium_browser_display(key: &str) -> Option<&'static str> {
    CHROMIUM_BROWSERS
        .iter()
        .find(|(k, _, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, display, _)| *display)
}

fn discover_sources_in(
    local_app_data: Option<&Path>,
    app_data: Option<&Path>,
) -> Vec<BookmarkSource> {
    let mut sources = Vec::new();
    if let Some(local) = local_app_data {
        for (key, display, parts) in CHROMIUM_BROWSERS.iter() {
            let user_data = parts
                .iter()
                .fold(local.to_path_buf(), |acc, seg| acc.join(*seg));
            let Ok(read) = fs::read_dir(&user_data) else {
                continue;
            };
            let mut profiles: Vec<PathBuf> = read
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.is_dir() && path.join("Bookmarks").is_file())
                .collect();
            profiles.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
            for profile_dir in profiles {
                let profile = profile_dir
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let path = profile_dir.join("Bookmarks");
                let id = format!("chromium:{key}:{profile}");
                let name = format!("{display} · {profile}");
                let count = fs::read_to_string(&path)
                    .ok()
                    .and_then(|raw| parse_chromium_bookmarks(&raw, &id, &name).ok())
                    .map(|items| items.len())
                    .unwrap_or(0);
                sources.push(BookmarkSource {
                    id,
                    browser: (*display).to_string(),
                    profile,
                    name,
                    kind: "chromium".into(),
                    path: path.to_string_lossy().into_owned(),
                    count,
                    exists: true,
                });
            }
        }
    }
    if let Some(roaming) = app_data {
        let profiles_root = roaming.join("Mozilla").join("Firefox").join("Profiles");
        if let Ok(read) = fs::read_dir(&profiles_root) {
            let mut dirs: Vec<PathBuf> = read
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.is_dir() && path.join("places.sqlite").is_file())
                .collect();
            dirs.sort();
            for dir in dirs {
                let profile = dir
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let path = dir.join("places.sqlite");
                let count = parse_firefox_places(&path)
                    .map(|items| items.len())
                    .unwrap_or(0);
                sources.push(BookmarkSource {
                    id: format!("firefox:{profile}"),
                    browser: "Firefox".into(),
                    profile: profile.clone(),
                    name: format!("Firefox · {profile}"),
                    kind: "firefox".into(),
                    path: path.to_string_lossy().into_owned(),
                    count,
                    exists: true,
                });
            }
        }
    }
    sources
}

fn env_local_app_data() -> Option<PathBuf> {
    if let Some(value) = std::env::var_os("LOCALAPPDATA") {
        if !value.is_empty() {
            return Some(PathBuf::from(value));
        }
    }
    std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("AppData").join("Local"))
}

fn env_roaming_app_data() -> Option<PathBuf> {
    if let Some(value) = std::env::var_os("APPDATA") {
        if !value.is_empty() {
            return Some(PathBuf::from(value));
        }
    }
    std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("AppData").join("Roaming"))
}

/* --------------------------------------------------------------------------
 * D. Concurrent dead-link scanning
 * -------------------------------------------------------------------------- */

/// Map an HTTP status code to the bookmark health bucket.
pub fn classify_http_status(status: u16) -> &'static str {
    match status {
        200..=299 => "ok",
        300..=399 => "redirect",
        404 | 410 => "dead",
        403 | 429 => "restricted",
        400..=599 => "dead",
        _ => "dead",
    }
}

/// Scan one bookmark URL. Never reads a response body.
pub async fn scan_one_bookmark(
    client: &reqwest::Client,
    url: &str,
) -> (String, Option<u16>, Option<String>, Option<String>) {
    let trimmed = url.trim();
    let parsed = Url::parse(trimmed).ok();
    let is_http = parsed
        .as_ref()
        .map(|u| (u.scheme() == "http" || u.scheme() == "https") && u.host_str().is_some())
        .unwrap_or(false);
    if !is_http {
        return (
            "restricted".into(),
            None,
            None,
            Some("非 HTTP 链接，未扫描".into()),
        );
    }

    let head_result = client.head(trimmed).send().await;
    let response_result = match head_result {
        Ok(resp) => {
            let code = resp.status().as_u16();
            if code == 405 || code == 501 {
                drop(resp);
                client
                    .get(trimmed)
                    .header(reqwest::header::RANGE, "bytes=0-0")
                    .send()
                    .await
            } else {
                Ok(resp)
            }
        }
        Err(_) => {
            client
                .get(trimmed)
                .header(reqwest::header::RANGE, "bytes=0-0")
                .send()
                .await
        }
    };

    let response = match response_result {
        Ok(resp) => resp,
        Err(err) => {
            let message = if err.is_timeout() {
                "请求超时".to_string()
            } else if err.is_connect() {
                "连接失败".to_string()
            } else if err.is_redirect() {
                "重定向次数过多".to_string()
            } else {
                let text = err.without_url().to_string();
                if text.trim().is_empty() {
                    "网络请求失败".into()
                } else {
                    text
                }
            };
            return ("dead".into(), None, None, Some(message));
        }
    };

    let code = response.status().as_u16();
    let final_obj = response.url().clone();
    drop(response);

    let redirected = match parsed.clone() {
        Some(mut initial) => {
            initial.set_fragment(None);
            let mut fin = final_obj.clone();
            fin.set_fragment(None);
            initial != fin
        }
        None => final_obj.as_str() != trimmed,
    };
    let final_url = if redirected {
        Some(final_obj.to_string())
    } else {
        None
    };
    let mut status = classify_http_status(code).to_string();
    if redirected && (200..=299).contains(&code) {
        status = "redirect".into();
    }
    (status, Some(code), final_url, None)
}

async fn build_scan_client(use_proxy: bool, mixed_port: u16) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(SCAN_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::limited(10));
    if use_proxy && mixed_port != 0 {
        let addr = std::net::SocketAddr::from(([127, 0, 0, 1], mixed_port));
        let probe = tokio::time::timeout(
            Duration::from_millis(300),
            tokio::net::TcpStream::connect(addr),
        )
        .await;
        if let Ok(Ok(_stream)) = probe {
            if let Ok(proxy) = reqwest::Proxy::all(format!("http://127.0.0.1:{mixed_port}")) {
                builder = builder.proxy(proxy);
            } else {
                builder = builder.no_proxy();
            }
        } else {
            builder = builder.no_proxy();
        }
    } else {
        builder = builder.no_proxy();
    }
    builder
        .build()
        .map_err(|e| format!("构建书签扫描 HTTP 客户端失败: {e}"))
}

async fn run_scan_with_client<F>(
    entries: &mut [BookmarkEntry],
    client: reqwest::Client,
    concurrency: usize,
    mut on_progress: F,
) -> BookmarkScanSummary
where
    F: FnMut(&BookmarkScanProgress),
{
    let started = Instant::now();
    let total = entries.len();
    for entry in entries.iter_mut() {
        entry.status = "unknown".into();
        entry.http_status = None;
        entry.final_url = None;
        entry.error = None;
    }
    let duplicates = entries.iter().filter(|e| e.duplicate).count();
    let concurrency = concurrency.clamp(1, MAX_SCAN_CONCURRENCY);
    let semaphore = Arc::new(tokio::sync::Semaphore::new(concurrency));
    let client = Arc::new(client);
    let mut tasks = FuturesUnordered::new();
    for (index, entry) in entries.iter().enumerate() {
        let url = entry.url.clone();
        let sem = semaphore.clone();
        let cli = client.clone();
        tasks.push(async move {
            if SCAN_CANCEL.load(Ordering::SeqCst) {
                return (index, None);
            }
            let permit = match sem.acquire_owned().await {
                Ok(permit) => permit,
                Err(_) => return (index, None),
            };
            if SCAN_CANCEL.load(Ordering::SeqCst) {
                drop(permit);
                return (index, None);
            }
            let result = scan_one_bookmark(&cli, &url).await;
            drop(permit);
            (index, Some(result))
        });
    }

    let mut progress = BookmarkScanProgress {
        scanned: 0,
        total,
        ok: 0,
        redirect: 0,
        dead: 0,
        restricted: 0,
        duplicates,
        done: total == 0,
        current_url: None,
    };
    on_progress(&progress);
    let mut last_emit = Instant::now();

    while let Some((index, outcome)) = tasks.next().await {
        if let Some((status, http_status, final_url, error)) = outcome {
            let entry = &mut entries[index];
            entry.status = status.clone();
            entry.http_status = http_status;
            entry.final_url = final_url;
            entry.error = error;
            progress.scanned += 1;
            match status.as_str() {
                "ok" => progress.ok += 1,
                "redirect" => progress.redirect += 1,
                "restricted" => progress.restricted += 1,
                _ => progress.dead += 1,
            }
            progress.current_url = Some(entry.url.clone());
        }
        if SCAN_CANCEL.load(Ordering::SeqCst) {
            break;
        }
        progress.done = progress.scanned >= total;
        let now = Instant::now();
        if progress.done
            || total <= 64
            || now.duration_since(last_emit) >= Duration::from_millis(150)
        {
            on_progress(&progress);
            last_emit = now;
        }
    }
    if !progress.done {
        progress.done = true;
        on_progress(&progress);
    }

    BookmarkScanSummary {
        total,
        ok: progress.ok,
        redirect: progress.redirect,
        dead: progress.dead,
        restricted: progress.restricted,
        duplicates,
        elapsed_ms: started.elapsed().as_millis() as u64,
    }
}

/// Concurrently scan `entries` in place. Cancellation leaves unprocessed entries `unknown`.
pub async fn scan_bookmarks(
    app: Option<&AppHandle>,
    entries: &mut [BookmarkEntry],
    concurrency: usize,
    use_proxy: bool,
) -> BookmarkScanSummary {
    let mixed_port = app
        .and_then(|handle| handle.try_state::<AppState>())
        .map(|state| lock_config(&state.config).engine_settings.mihomo.mixed_port)
        .unwrap_or(7890);

    SCAN_CANCEL.store(false, Ordering::SeqCst);
    SCAN_ACTIVE.store(true, Ordering::SeqCst);
    let client = match build_scan_client(use_proxy, mixed_port).await {
        Ok(client) => client,
        Err(err) => {
            SCAN_ACTIVE.store(false, Ordering::SeqCst);
            log_book(app, "ERROR", &format!("初始化扫描客户端失败: {err}"));
            let total = entries.len();
            let duplicates = entries.iter().filter(|e| e.duplicate).count();
            let progress = BookmarkScanProgress {
                scanned: 0,
                total,
                ok: 0,
                redirect: 0,
                dead: 0,
                restricted: 0,
                duplicates,
                done: true,
                current_url: None,
            };
            if let Some(app) = app {
                let _ = app.emit(BOOKMARKS_SCAN_PROGRESS_EVENT, &progress);
            }
            return BookmarkScanSummary {
                total,
                duplicates,
                ..Default::default()
            };
        }
    };

    let summary = run_scan_with_client(entries, client, concurrency, |progress| {
        if let Some(app) = app {
            let _ = app.emit(BOOKMARKS_SCAN_PROGRESS_EVENT, progress);
        }
    })
    .await;
    SCAN_ACTIVE.store(false, Ordering::SeqCst);
    summary
}

/* --------------------------------------------------------------------------
 * E. Browser process detection / Chromium safe cleanup / backups
 * -------------------------------------------------------------------------- */

fn browser_identity(browser: &str) -> Option<(&'static str, &'static str)> {
    let trimmed = browser.trim();
    let lower = trimmed.to_ascii_lowercase();
    let key = lower.strip_suffix(".exe").unwrap_or(&lower);
    match key {
        "chrome" | "google chrome" | "chromium" => Some(("Chrome", "chrome.exe")),
        "edge" | "msedge" | "microsoft edge" => Some(("Edge", "msedge.exe")),
        "brave" | "brave browser" => Some(("Brave", "brave.exe")),
        "vivaldi" => Some(("Vivaldi", "vivaldi.exe")),
        "firefox" | "mozilla firefox" => Some(("Firefox", "firefox.exe")),
        _ => None,
    }
}

/// Expected executable basename for a browser brand.
pub fn browser_exe_name(browser: &str) -> Option<&'static str> {
    browser_identity(browser).map(|(_, exe)| exe)
}

/// Pure matcher used by process detection (case-insensitive, accepts full paths).
pub fn browser_process_matches(browser: &str, exe: &str) -> bool {
    let Some(expected) = browser_exe_name(browser) else {
        return false;
    };
    let file = exe.rsplit(['\\', '/']).next().unwrap_or(exe).trim();
    file.eq_ignore_ascii_case(expected)
}

#[cfg(windows)]
fn enumerate_processes() -> Vec<(String, u32)> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    let mut out = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
            return out;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snapshot, &mut entry);
        while ok != 0 {
            let end = entry
                .szExeFile
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
            if !name.is_empty() {
                out.push((name, entry.th32ProcessID));
            }
            ok = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
    }
    out
}

#[cfg(not(windows))]
fn enumerate_processes() -> Vec<(String, u32)> {
    Vec::new()
}

/// Check whether any process of the given browser brand is currently running.
pub fn check_browser_running(browser: &str) -> BrowserRunningInfo {
    match browser_identity(browser) {
        Some((display, _)) => {
            let processes: Vec<String> = enumerate_processes()
                .into_iter()
                .filter(|(name, _)| browser_process_matches(display, name))
                .map(|(name, _)| name)
                .collect();
            BrowserRunningInfo {
                browser: display.to_string(),
                running: !processes.is_empty(),
                processes,
            }
        }
        None => BrowserRunningInfo {
            browser: browser.trim().to_string(),
            running: false,
            processes: Vec::new(),
        },
    }
}

fn sanitize_file_component(input: &str) -> String {
    let cleaned: String = input
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cleaned = cleaned.trim_matches('.').trim_matches('_').to_string();
    if cleaned.is_empty() {
        "unknown".into()
    } else {
        cleaned
    }
}

fn meta_path_for_backup(backup_path: &Path) -> Result<PathBuf, String> {
    let file_name = backup_path
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .ok_or_else(|| "备份文件名无效".to_string())?;
    let stem = file_name
        .strip_suffix(".json")
        .filter(|s| !s.ends_with(".meta"))
        .ok_or_else(|| "备份文件名必须以 .json 结尾".to_string())?;
    Ok(backup_path.with_file_name(format!("{stem}.meta.json")))
}

fn value_id_string(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

struct CleanContext<'a> {
    source_id: &'a str,
    targets: &'a HashSet<String>,
    url_index: usize,
    removed: usize,
    remaining: usize,
}

/// Remove matching URL nodes in-place, preserving folder nodes. Returns true if this node
/// itself should be removed from its parent's `children` array.
fn clean_chromium_node(node: &mut Value, ctx: &mut CleanContext<'_>) -> bool {
    let node_type = node
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if node_type == "url" {
        let index = ctx.url_index;
        ctx.url_index += 1;
        let guid = node
            .get("guid")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let parse_id = guid
            .clone()
            .unwrap_or_else(|| format!("{}:{index}", ctx.source_id));
        let numeric_or_text_id = value_id_string(node.get("id"));
        let matched = ctx.targets.contains(&parse_id)
            || ctx.targets.iter().any(|t| {
                guid.as_deref() == Some(t.as_str())
                    || numeric_or_text_id.as_deref() == Some(t.as_str())
            });
        if matched {
            ctx.removed += 1;
            true
        } else {
            ctx.remaining += 1;
            false
        }
    } else {
        if let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) {
            let mut i = 0;
            while i < children.len() {
                let remove = clean_chromium_node(&mut children[i], ctx);
                if remove {
                    children.remove(i);
                } else {
                    i += 1;
                }
            }
        }
        false
    }
}

/// Core testable Chromium clean implementation. The command layer does plugin gating and
/// discovery/process probing before calling this.
fn clean_selected_for_source(
    app: Option<&AppHandle>,
    data_dir: &Path,
    source: &BookmarkSource,
    bookmark_ids: &[String],
    force: bool,
    running: BrowserRunningInfo,
) -> Result<BookmarkCleanResult, String> {
    if source.kind == "firefox" {
        return Err("E_READONLY_SOURCE: Firefox places.sqlite 只读，请使用导出 HTML".into());
    }
    if source.kind != "chromium" {
        return Err("E_READONLY_SOURCE: 仅 Chromium 系书签支持安全回写".into());
    }
    if running.running && !force {
        return Err(format!(
            "E_BROWSER_RUNNING: {} 正在运行，请先关闭或确认强制写回",
            running.browser
        ));
    }
    if bookmark_ids.is_empty() {
        return Err("E_EMPTY_SELECTION: 未选择要清理的书签".into());
    }
    let original_path = Path::new(&source.path);
    if !original_path.is_file() {
        return Err(format!(
            "E_SOURCE_MISSING: 书签文件不存在: {}",
            original_path.display()
        ));
    }

    let original_bytes =
        fs::read(original_path).map_err(|e| format!("读取 Chromium Bookmarks 失败: {e}"))?;
    let original_text = std::str::from_utf8(&original_bytes)
        .map_err(|_| "E_INVALID_BOOKMARK_FILE: Bookmarks 不是有效的 UTF-8 文本".to_string())?;
    let original_text = original_text.trim_start_matches('\u{feff}');
    let mut root: Value = serde_json::from_str(original_text)
        .map_err(|e| format!("E_INVALID_BOOKMARK_FILE: 解析 Chromium Bookmarks 失败: {e}"))?;
    let roots = root
        .get_mut("roots")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| "E_INVALID_BOOKMARK_FILE: Chromium Bookmarks 缺少 roots 对象".to_string())?;

    let targets: HashSet<String> = bookmark_ids.iter().cloned().collect();
    let mut ctx = CleanContext {
        source_id: &source.id,
        targets: &targets,
        url_index: 0,
        removed: 0,
        remaining: 0,
    };
    for key in ["bookmark_bar", "other", "synced"] {
        if let Some(node) = roots.get_mut(key) {
            clean_chromium_node(node, &mut ctx);
        }
    }
    if ctx.removed == 0 {
        return Err("E_NOT_FOUND: 未找到匹配的书签节点，原文件未修改".into());
    }
    // Chromium's checksum algorithm isn't reliably reproducible here; dropping it makes
    // Chromium recompute on next load instead of writing a wrong checksum.
    if let Some(obj) = root.as_object_mut() {
        obj.remove("checksum");
    }
    let remaining = ctx.remaining;
    let removed = ctx.removed;
    let new_text = serde_json::to_string_pretty(&root)
        .map_err(|e| format!("序列化清理后的 Bookmarks 失败: {e}"))?;
    // Safety check: serialized result must parse again.
    let reparsed = parse_chromium_bookmarks(&new_text, &source.id, &source.name)
        .map_err(|e| format!("E_INTERNAL: 清理结果校验失败: {e}"))?;
    if reparsed.len() != remaining {
        return Err("E_INTERNAL: 清理后书签数量校验不一致，原文件未修改".into());
    }

    let backups_dir = data_dir.join(BACKUPS_DIR);
    fs::create_dir_all(&backups_dir).map_err(|e| format!("创建书签备份目录失败: {e}"))?;
    let browser_file = sanitize_file_component(&source.browser.to_ascii_lowercase());
    let profile_file = sanitize_file_component(&source.profile);
    let mut timestamp_ms = now_ms();
    let (backup_path, meta_path) = loop {
        let base = format!("{browser_file}-{profile_file}-{timestamp_ms}");
        let backup = backups_dir.join(format!("{base}.json"));
        let meta = backups_dir.join(format!("{base}.meta.json"));
        if !backup.exists() && !meta.exists() {
            break (backup, meta);
        }
        timestamp_ms += 1;
    };

    atomic_write(&backup_path, &original_bytes)
        .map_err(|e| format!("写入书签备份失败，原文件未修改: {e}"))?;
    let meta = BookmarkBackupMeta {
        original_path: source.path.clone(),
        browser: source.browser.clone(),
        profile: source.profile.clone(),
        created_at_ms: timestamp_ms,
    };
    let meta_json =
        serde_json::to_string_pretty(&meta).map_err(|e| format!("序列化备份元数据失败: {e}"))?;
    if let Err(err) = atomic_write(&meta_path, meta_json.as_bytes()) {
        let _ = fs::remove_file(&backup_path);
        return Err(format!("写入备份元数据失败，原文件未修改: {err}"));
    }

    if let Err(write_err) = atomic_write(original_path, new_text.as_bytes()) {
        let _ = fs::copy(&backup_path, original_path);
        let _ = fs::write(original_path, &original_bytes);
        log_book(
            app,
            "ERROR",
            &format!("清理写回失败，已从备份恢复原文件: {write_err}"),
        );
        return Err(format!(
            "E_WRITE_FAILED: 写回失败，已从备份恢复原文件: {write_err}"
        ));
    }

    log_book(
        app,
        "INFO",
        &format!(
            "已清理 {} 书签 {} 条，剩余 {} 条，备份 {}",
            source.name,
            removed,
            remaining,
            backup_path
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default()
        ),
    );
    Ok(BookmarkCleanResult {
        removed,
        remaining,
        backup_path: backup_path.to_string_lossy().into_owned(),
        browser_running: running.running,
    })
}

fn list_backups_in(data_dir: &Path) -> Vec<BookmarkBackupInfo> {
    let backups_dir = data_dir.join(BACKUPS_DIR);
    let Ok(read) = fs::read_dir(&backups_dir) else {
        return Vec::new();
    };
    let mut infos = Vec::new();
    for entry in read.flatten() {
        let meta_path = entry.path();
        let name = meta_path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let Some(stem) = name.strip_suffix(".meta.json") else {
            continue;
        };
        if !meta_path.is_file() {
            continue;
        }
        let backup_name = format!("{stem}.json");
        let backup_path = backups_dir.join(&backup_name);
        let Ok(size_bytes) = fs::metadata(&backup_path).map(|m| m.len()) else {
            continue;
        };
        let meta = fs::read_to_string(&meta_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<BookmarkBackupMeta>(&raw).ok());
        let Some(meta) = meta else {
            crate::logger::log_warn("bookmarks", &format!("跳过损坏的备份元数据: {name}"));
            continue;
        };
        infos.push(BookmarkBackupInfo {
            file_name: backup_name,
            path: backup_path.to_string_lossy().into_owned(),
            browser: meta.browser,
            profile: meta.profile,
            timestamp_ms: meta.created_at_ms,
            size_bytes,
        });
    }
    infos.sort_by(|a, b| {
        b.timestamp_ms
            .cmp(&a.timestamp_ms)
            .then_with(|| b.file_name.cmp(&a.file_name))
    });
    infos
}

fn restore_backup_in(data_dir: &Path, backup_path: &str) -> Result<bool, String> {
    let backups_dir = data_dir.join(BACKUPS_DIR);
    let canonical_backups = fs::canonicalize(&backups_dir)
        .map_err(|_| "E_BACKUP_DIR_NOT_FOUND: 书签备份目录不存在".to_string())?;
    let requested = PathBuf::from(backup_path.trim());
    if requested
        .file_name()
        .map(|n| n.to_string_lossy().ends_with(".meta.json"))
        .unwrap_or(false)
    {
        return Err("E_BACKUP_PATH_INVALID: 请传入备份文件路径而不是 .meta.json".into());
    }
    let canonical_backup = fs::canonicalize(&requested)
        .map_err(|_| "E_BACKUP_NOT_FOUND: 备份文件不存在".to_string())?;
    if !canonical_backup.starts_with(&canonical_backups) {
        return Err("E_BACKUP_PATH_INVALID: 备份路径不在允许的备份目录内".into());
    }
    if !canonical_backup.is_file() {
        return Err("E_BACKUP_NOT_FOUND: 备份文件不存在".into());
    }
    let meta_path = meta_path_for_backup(&canonical_backup)
        .map_err(|_| "E_BACKUP_PATH_INVALID: 备份文件名无效".to_string())?;
    if !meta_path.is_file() {
        return Err("E_BACKUP_META_NOT_FOUND: 备份元数据不存在".into());
    }
    let meta_raw =
        fs::read_to_string(&meta_path).map_err(|e| format!("读取备份元数据失败: {e}"))?;
    let meta: BookmarkBackupMeta = serde_json::from_str(&meta_raw)
        .map_err(|e| format!("E_BACKUP_META_INVALID: 备份元数据无效: {e}"))?;
    let original = PathBuf::from(&meta.original_path);
    if !original.is_absolute() {
        return Err("E_BACKUP_META_INVALID: originalPath 必须为绝对路径".into());
    }
    let backup_bytes = fs::read(&canonical_backup).map_err(|e| format!("读取备份文件失败: {e}"))?;
    if backup_bytes.is_empty()
        || serde_json::from_slice::<Value>(&backup_bytes)
            .map(|v| !v.is_object())
            .unwrap_or(true)
    {
        return Err("E_BACKUP_CORRUPT: 备份文件不是有效的 Chromium Bookmarks JSON".into());
    }

    if original.is_file() {
        let original_name = original
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Bookmarks".into());
        let pre_restore =
            original.with_file_name(format!("{original_name}.pre-restore-{}", now_ms()));
        if let Err(err) = fs::copy(&original, &pre_restore) {
            crate::logger::log_warn(
                "bookmarks",
                &format!("创建恢复前副本失败（继续恢复）: {err}"),
            );
        }
    }
    atomic_write(&original, &backup_bytes)
        .map_err(|e| format!("E_RESTORE_WRITE: 恢复备份失败: {e}"))?;
    crate::logger::log_info(
        "bookmarks",
        &format!(
            "已从备份 {} 恢复书签",
            canonical_backup
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default()
        ),
    );
    Ok(true)
}

/* --------------------------------------------------------------------------
 * F. Pinned bookmarks / opening URLs / export
 * -------------------------------------------------------------------------- */

/// Extract the host component from a URL (lowercase, without trailing dot/port).
pub fn extract_domain(url: &str) -> String {
    let Ok(parsed) = Url::parse(url.trim()) else {
        return String::new();
    };
    parsed
        .host_str()
        .map(|h| h.trim_end_matches('.').to_ascii_lowercase())
        .unwrap_or_default()
}

/// Validate that a URL is safe to open externally: only http/https, no control chars.
pub fn validate_open_url(url: &str) -> Result<Url, String> {
    if url.chars().any(|c| c.is_control()) {
        return Err("E_INVALID_URL: URL 不能包含控制字符".into());
    }
    let raw = url.trim();
    if raw.is_empty() {
        return Err("E_INVALID_URL: URL 不能为空".into());
    }
    // 允许用户输入裸域名（如 example.com）：自动补 https://；带非 http(s) scheme 仍拒绝。
    let has_explicit_scheme = raw
        .find(':')
        .map(|idx| {
            idx > 0
                && raw[..idx]
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        })
        .unwrap_or(false);
    let candidate = if has_explicit_scheme {
        raw.to_string()
    } else if let Some(rest) = raw.strip_prefix("//") {
        format!("https://{rest}")
    } else {
        format!("https://{raw}")
    };
    let parsed = Url::parse(&candidate).map_err(|e| format!("E_INVALID_URL: URL 格式无效: {e}"))?;
    let scheme = parsed.scheme().to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err(format!(
            "E_UNSUPPORTED_SCHEME: 仅允许打开 http/https 链接（收到 {scheme}:）"
        ));
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err("E_INVALID_URL: URL 缺少主机名".into());
    }
    Ok(parsed)
}

#[cfg(windows)]
fn launch_url_external(url: &str) -> Result<(), String> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let operation: Vec<u16> = "open\0".encode_utf16().collect();
    let target: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    let code = result as isize;
    if code <= 32 {
        Err(format!(
            "E_OPEN_FAILED: ShellExecuteW 打开默认浏览器失败（code {code}）"
        ))
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn launch_url_external(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("E_OPEN_FAILED: 打开默认浏览器失败: {e}"))
}

fn pinned_path(data_dir: &Path) -> PathBuf {
    data_dir.join(PINNED_FILE)
}

fn read_pinned(data_dir: &Path) -> Result<Vec<PinnedBookmark>, String> {
    let path = pinned_path(data_dir);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("读取置顶书签失败: {e}"))?;
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<PinnedBookmark>>(&raw).map_err(|e| format!("解析置顶书签失败: {e}"))
}

fn write_pinned(data_dir: &Path, pins: &[PinnedBookmark]) -> Result<(), String> {
    let raw = serde_json::to_string_pretty(pins).map_err(|e| format!("序列化置顶书签失败: {e}"))?;
    atomic_write(&pinned_path(data_dir), raw.as_bytes())
}

fn toggle_pinned_in(
    data_dir: &Path,
    mut bookmark: PinnedBookmark,
) -> Result<Vec<PinnedBookmark>, String> {
    let mut pins = read_pinned(data_dir)?;
    if let Some(pos) = pins
        .iter()
        .position(|p| p.id == bookmark.id || p.url == bookmark.url)
    {
        pins.remove(pos);
        write_pinned(data_dir, &pins)?;
        return Ok(pins);
    }
    if bookmark.url.trim().is_empty() {
        return Err("E_INVALID_BOOKMARK: 置顶书签 URL 不能为空".into());
    }
    bookmark.url = bookmark.url.trim().to_string();
    bookmark.domain = extract_domain(&bookmark.url);
    if bookmark.id.trim().is_empty() {
        bookmark.id = format!("pin-{}", Uuid::new_v4());
    }
    if bookmark.added_at_ms == 0 {
        bookmark.added_at_ms = now_ms();
    }
    pins.push(bookmark);
    write_pinned(data_dir, &pins)?;
    Ok(pins)
}

fn apply_pinned_flags(entries: &mut [BookmarkEntry], pins: &[PinnedBookmark]) {
    for entry in entries.iter_mut() {
        entry.pinned = pins.iter().any(|p| p.id == entry.id || p.url == entry.url);
    }
}

fn update_cached_pin_flags(pins: &[PinnedBookmark]) {
    let mut cache = LAST_ITEMS.lock().unwrap_or_else(|e| e.into_inner());
    apply_pinned_flags(&mut cache, pins);
}

fn build_netscape_html(entries: &[BookmarkEntry]) -> String {
    let mut out = String::new();
    out.push_str("<!DOCTYPE NETSCAPE-Bookmark-file-1>\n");
    out.push_str("<!-- This is an automatically generated file. It will be read and overwritten. DO NOT EDIT! -->\n");
    out.push_str("<META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">\n");
    out.push_str("<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n");
    for entry in entries {
        let add_date = entry
            .added_at_ms
            .filter(|ms| *ms >= 0)
            .map(|ms| format!(" ADD_DATE=\"{}\"", ms / 1000))
            .unwrap_or_default();
        out.push_str(&format!(
            "    <DT><A HREF=\"{}\"{}>{}</A>\n",
            html_escape(&entry.url),
            add_date,
            html_escape(&entry.title)
        ));
    }
    out.push_str("</DL><p>\n");
    out
}

fn export_html_in(
    data_dir: &Path,
    entries: Option<Vec<BookmarkEntry>>,
    output_path: Option<String>,
) -> Result<String, String> {
    let list = match entries {
        Some(list) => list,
        None => LAST_ITEMS.lock().unwrap_or_else(|e| e.into_inner()).clone(),
    };
    let html = build_netscape_html(&list);
    let path = match output_path {
        Some(p) if !p.trim().is_empty() => PathBuf::from(p),
        _ => data_dir.join(format!("bookmarks-export-{}.html", now_ms())),
    };
    atomic_write(&path, html.as_bytes())?;
    Ok(path.to_string_lossy().into_owned())
}

/* --------------------------------------------------------------------------
 * Loading / plugin gating
 * -------------------------------------------------------------------------- */

/// Gate for the built-in `useful.bookmarks` plugin. Missing state means enabled.
pub fn plugin_allows_bookmarks(config: &AppConfig) -> Result<(), String> {
    let enabled = config
        .plugin_states
        .get(BOOKMARKS_PLUGIN_ID)
        .map(|state| state.enabled)
        .unwrap_or(true);
    if enabled {
        Ok(())
    } else {
        Err("E_PLUGIN_DISABLED: 插件 useful.bookmarks 已禁用，请到插件中心启用后再试".into())
    }
}

/// Called after config changes. Disabling the plugin cancels an in-flight scan.
pub fn on_config_changed(config: &AppConfig) -> bool {
    if plugin_allows_bookmarks(config).is_err() {
        SCAN_CANCEL.store(true, Ordering::SeqCst);
        crate::logger::log_warn(
            "bookmarks",
            "useful.bookmarks 已禁用 → 取消进行中的书签扫描",
        );
        true
    } else {
        false
    }
}

fn collect_entries(source_ids: Option<&[String]>) -> Result<Vec<BookmarkEntry>, String> {
    let sources = bookmarks_discover_sources();
    if sources.is_empty() {
        return Ok(Vec::new());
    }
    let selected: Vec<&BookmarkSource> = match source_ids {
        Some(ids) => {
            let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
            sources
                .iter()
                .filter(|source| wanted.contains(source.id.as_str()))
                .collect()
        }
        None => sources.iter().collect(),
    };
    if selected.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let mut errors = Vec::new();
    for source in selected {
        let result = match source.kind.as_str() {
            "chromium" => fs::read_to_string(&source.path)
                .map_err(|e| format!("读取书签文件失败: {e}"))
                .and_then(|raw| parse_chromium_bookmarks(&raw, &source.id, &source.name)),
            "firefox" => parse_firefox_places(Path::new(&source.path)),
            other => Err(format!("未知书签来源类型: {other}")),
        };
        match result {
            Ok(mut entries) => {
                for entry in &mut entries {
                    entry.source_id = source.id.clone();
                    entry.source = source.name.clone();
                }
                out.extend(entries);
            }
            Err(err) => {
                crate::logger::log_warn(
                    "bookmarks",
                    &format!("解析书签来源 {} 失败: {err}", source.id),
                );
                errors.push(format!("{}: {err}", source.id));
            }
        }
    }
    if out.is_empty() && !errors.is_empty() {
        return Err(format!(
            "E_PARSE_FAILED: 选中的书签来源解析失败: {}",
            errors.join("; ")
        ));
    }
    Ok(out)
}

fn cache_items(entries: Vec<BookmarkEntry>) {
    *LAST_ITEMS.lock().unwrap_or_else(|e| e.into_inner()) = entries;
}

fn invalidate_scan_summary() {
    *LAST_SCAN_SUMMARY.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/* --------------------------------------------------------------------------
 * G. Tauri commands (registered by lib.rs)
 * -------------------------------------------------------------------------- */

#[tauri::command]
pub fn bookmarks_discover_sources() -> Vec<BookmarkSource> {
    let local = env_local_app_data();
    let roaming = env_roaming_app_data();
    discover_sources_in(local.as_deref(), roaming.as_deref())
}

#[tauri::command]
pub fn bookmarks_load(source_ids: Option<Vec<String>>) -> Result<Vec<BookmarkEntry>, String> {
    let mut entries = collect_entries(source_ids.as_deref())?;
    let duplicates = mark_duplicates(&mut entries);
    let total = entries.len();
    let sources: HashSet<String> = entries.iter().map(|e| e.source_id.clone()).collect();
    cache_items(entries.clone());
    invalidate_scan_summary();
    let message = format!(
        "加载 {} 个来源，共 {} 条书签（重复 {} 条）",
        sources.len(),
        total,
        duplicates
    );
    crate::logger::log_info("bookmarks", &message);
    Ok(entries)
}

#[tauri::command]
pub fn bookmarks_import_html(
    path: Option<String>,
    content: Option<String>,
    source_name: Option<String>,
) -> Result<Vec<BookmarkEntry>, String> {
    let html = match content {
        Some(content) => content,
        None => match path {
            Some(path) if !path.trim().is_empty() => fs::read_to_string(path.trim())
                .map_err(|e| format!("读取 HTML 书签文件失败: {e}"))?,
            _ => return Err("E_INVALID_INPUT: 需要提供 path 或 content".into()),
        },
    };
    let name = source_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "导入的 HTML 书签".into());
    let mut entries = parse_netscape_html(&html, "html:import", &name);
    let duplicates = mark_duplicates(&mut entries);
    let total = entries.len();
    cache_items(entries.clone());
    invalidate_scan_summary();
    crate::logger::log_info(
        "bookmarks",
        &format!(
            "导入 Netscape HTML 书签 {} 条（重复 {} 条）",
            total, duplicates
        ),
    );
    Ok(entries)
}

#[tauri::command]
pub fn bookmarks_load_file(
    path: String,
    source_name: Option<String>,
) -> Result<Vec<BookmarkEntry>, String> {
    let mut entries = load_bookmark_file(Path::new(path.trim()), source_name.as_deref())?;
    let duplicates = mark_duplicates(&mut entries);
    let total = entries.len();
    cache_items(entries.clone());
    invalidate_scan_summary();
    crate::logger::log_info(
        "bookmarks",
        &format!("加载手动书签文件 {} 条（重复 {} 条）", total, duplicates),
    );
    Ok(entries)
}

#[tauri::command]
pub async fn bookmarks_start_scan(
    app: AppHandle,
    state: State<'_, AppState>,
    source_ids: Option<Vec<String>>,
    concurrency: Option<u32>,
    use_system_proxy: Option<bool>,
) -> Result<BookmarkScanSummary, String> {
    let data_dir = state.data_dir.clone();
    {
        let config = lock_config(&state.config);
        plugin_allows_bookmarks(&config)?;
    }
    if SCAN_ACTIVE.load(Ordering::SeqCst) {
        return Err("E_SCAN_RUNNING: 已有书签扫描正在进行中".into());
    }
    log_book(Some(&app), "INFO", "开始扫描书签链接");
    let mut entries = collect_entries(source_ids.as_deref())?;
    mark_duplicates(&mut entries);
    let pins = read_pinned(&data_dir).unwrap_or_default();
    apply_pinned_flags(&mut entries, &pins);
    let concurrency = concurrency
        .map(|c| c as usize)
        .unwrap_or(DEFAULT_SCAN_CONCURRENCY)
        .clamp(1, MAX_SCAN_CONCURRENCY);
    let use_proxy = use_system_proxy.unwrap_or(true);
    let summary = scan_bookmarks(Some(&app), &mut entries, concurrency, use_proxy).await;
    cache_items(entries);
    *LAST_SCAN_SUMMARY.lock().unwrap_or_else(|e| e.into_inner()) = Some(summary.clone());
    let scanned = summary.ok + summary.redirect + summary.dead + summary.restricted;
    let level = if scanned < summary.total {
        "WARN"
    } else {
        "INFO"
    };
    log_book(
        Some(&app),
        level,
        &format!(
            "书签扫描结束：已扫描 {}/{} 条（可用 {}，重定向 {}，死链 {}，受限 {}，重复 {}），用时 {} ms",
            scanned,
            summary.total,
            summary.ok,
            summary.redirect,
            summary.dead,
            summary.restricted,
            summary.duplicates,
            summary.elapsed_ms
        ),
    );
    Ok(summary)
}

#[tauri::command]
pub fn bookmarks_cancel_scan() -> bool {
    let was_active = SCAN_ACTIVE.load(Ordering::SeqCst);
    SCAN_CANCEL.store(true, Ordering::SeqCst);
    if was_active {
        crate::logger::log_warn("bookmarks", "用户取消书签扫描");
    }
    was_active
}

#[tauri::command]
pub fn bookmarks_get_items() -> Vec<BookmarkEntry> {
    LAST_ITEMS.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
pub fn bookmarks_get_scan_summary() -> Option<BookmarkScanSummary> {
    LAST_SCAN_SUMMARY
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

fn browser_from_source_id(source_id: &str) -> Option<String> {
    if let Some(profile) = source_id.strip_prefix("firefox:") {
        if !profile.is_empty() {
            return Some("Firefox".into());
        }
    }
    if let Some(rest) = source_id.strip_prefix("chromium:") {
        if let Some(key) = rest.split(':').next() {
            if let Some(display) = chromium_browser_display(key) {
                return Some(display.to_string());
            }
        }
    }
    None
}

#[tauri::command]
pub fn bookmarks_check_browser_running(source_id: String) -> Result<BrowserRunningInfo, String> {
    let sources = bookmarks_discover_sources();
    let browser = sources
        .iter()
        .find(|s| s.id == source_id)
        .map(|s| s.browser.clone())
        .or_else(|| browser_from_source_id(&source_id))
        .ok_or_else(|| format!("E_SOURCE_NOT_FOUND: 未找到书签来源 {source_id}"))?;
    Ok(check_browser_running(&browser))
}

#[tauri::command]
pub fn bookmarks_clean_selected(
    app: AppHandle,
    state: State<'_, AppState>,
    source_id: String,
    bookmark_ids: Vec<String>,
    force: Option<bool>,
) -> Result<BookmarkCleanResult, String> {
    {
        let config = lock_config(&state.config);
        plugin_allows_bookmarks(&config)?;
    }
    let sources = bookmarks_discover_sources();
    let source = sources
        .into_iter()
        .find(|s| s.id == source_id)
        .ok_or_else(|| format!("E_SOURCE_NOT_FOUND: 未找到书签来源 {source_id}"))?;
    let running = check_browser_running(&source.browser);
    let result = clean_selected_for_source(
        Some(&app),
        &state.data_dir,
        &source,
        &bookmark_ids,
        force.unwrap_or(false),
        running,
    )?;
    let targets: HashSet<&str> = bookmark_ids.iter().map(String::as_str).collect();
    {
        let mut cache = LAST_ITEMS.lock().unwrap_or_else(|e| e.into_inner());
        cache
            .retain(|entry| !(entry.source_id == source_id && targets.contains(entry.id.as_str())));
    }
    Ok(result)
}

#[tauri::command]
pub fn bookmarks_list_backups(state: State<'_, AppState>) -> Vec<BookmarkBackupInfo> {
    list_backups_in(&state.data_dir)
}

#[tauri::command]
pub fn bookmarks_restore_backup(
    state: State<'_, AppState>,
    backup_path: String,
) -> Result<bool, String> {
    restore_backup_in(&state.data_dir, &backup_path)
}

#[tauri::command]
pub fn bookmarks_export_html(
    state: State<'_, AppState>,
    entries: Option<Vec<BookmarkEntry>>,
    output_path: Option<String>,
) -> Result<String, String> {
    let path = export_html_in(&state.data_dir, entries, output_path)?;
    crate::logger::log_info("bookmarks", &format!("已导出书签 HTML: {path}"));
    Ok(path)
}

#[tauri::command]
pub fn bookmarks_get_pinned(state: State<'_, AppState>) -> Vec<PinnedBookmark> {
    match read_pinned(&state.data_dir) {
        Ok(pins) => {
            update_cached_pin_flags(&pins);
            pins
        }
        Err(err) => {
            crate::logger::log_warn("bookmarks", &format!("读取置顶书签失败: {err}"));
            Vec::new()
        }
    }
}

#[tauri::command]
pub fn bookmarks_toggle_pinned(
    app: AppHandle,
    state: State<'_, AppState>,
    bookmark: PinnedBookmark,
) -> Vec<PinnedBookmark> {
    match toggle_pinned_in(&state.data_dir, bookmark) {
        Ok(pins) => {
            update_cached_pin_flags(&pins);
            let _ = app.emit(BOOKMARKS_PINNED_EVENT, &pins);
            log_book(
                Some(&app),
                "INFO",
                &format!("置顶书签已更新：{} 条", pins.len()),
            );
            pins
        }
        Err(err) => {
            log_book(Some(&app), "ERROR", &format!("更新置顶书签失败: {err}"));
            read_pinned(&state.data_dir).unwrap_or_default()
        }
    }
}

#[tauri::command]
pub fn bookmarks_open_url(url: String) -> Result<bool, String> {
    let parsed = validate_open_url(&url)?;
    let host = parsed.host_str().unwrap_or("").to_string();
    launch_url_external(parsed.as_str()).map_err(|err| {
        crate::logger::log_error("bookmarks", &format!("打开书签链接失败 host={host}: {err}"));
        err
    })?;
    crate::logger::log_info("bookmarks", &format!("打开书签链接 host={host}"));
    Ok(true)
}

// Keep the redaction helper referenced in non-test builds where debug logging is added.
#[allow(dead_code)]
fn _redact_for_log(url: &str) -> String {
    redact_url_for_log(url)
}

/* --------------------------------------------------------------------------
 * H. Unit tests (all fixtures live in temporary directories; real browser data
 * directories are never read or modified).
 * -------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::net::{SocketAddr, TcpListener, TcpStream};
    use std::sync::atomic::AtomicUsize;
    use std::thread;

    static SCAN_TEST_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));
    static FIREFOX_TEMP_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

    fn scan_lock() -> std::sync::MutexGuard<'static, ()> {
        SCAN_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ut-bm-fixture-{}-{}-{}",
            tag,
            std::process::id(),
            Uuid::new_v4()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    const GUID_1: &str = "11111111-1111-4111-8111-111111111111";
    const GUID_2: &str = "22222222-2222-4222-8222-222222222222";
    const GUID_3: &str = "33333333-3333-4333-8333-333333333333";
    const GUID_4: &str = "44444444-4444-4444-8444-444444444444";
    const GUID_5: &str = "55555555-5555-4555-8555-555555555555";

    fn sample_chromium_json() -> String {
        format!(
            r#"{{
  "checksum": "deadbeefchecksum",
  "roots": {{
    "bookmark_bar": {{
      "children": [
        {{
          "date_added": "13300000000000000",
          "guid": "{GUID_1}",
          "id": "10",
          "name": "Example",
          "type": "url",
          "url": "https://example.com/a"
        }},
        {{
          "children": [
            {{
              "date_added": "13300000001000000",
              "guid": "{GUID_2}",
              "id": "12",
              "name": "Rust",
              "type": "url",
              "url": "https://www.rust-lang.org/"
            }},
            {{
              "date_added": "0",
              "guid": "{GUID_3}",
              "id": "13",
              "name": "Rust Docs",
              "type": "url",
              "url": "https://doc.rust-lang.org/"
            }}
          ],
          "guid": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          "id": "11",
          "name": "开发工具",
          "type": "folder"
        }}
      ],
      "guid": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      "id": "1",
      "name": "Bookmarks bar",
      "type": "folder"
    }},
    "other": {{
      "children": [
        {{
          "date_added": "13300000002000000",
          "guid": "{GUID_4}",
          "id": "21",
          "name": "Blog",
          "type": "url",
          "url": "https://blog.example.com/"
        }},
        {{
          "id": "22",
          "name": "No Guid",
          "type": "url",
          "url": "https://noguid.example/"
        }}
      ],
      "guid": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      "id": "2",
      "name": "Other bookmarks",
      "type": "folder"
    }},
    "synced": {{
      "children": [
        {{
          "children": [
            {{
              "date_added": "13300000003000000",
              "guid": "{GUID_5}",
              "id": "32",
              "name": "Read Later",
              "type": "url",
              "url": "https://read.example.com/"
            }}
          ],
          "guid": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          "id": "31",
          "name": "Read",
          "type": "folder"
        }}
      ],
      "guid": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      "id": "3",
      "name": "Mobile bookmarks",
      "type": "folder"
    }}
  }},
  "sync_metadata": "keep-me",
  "version": 1
}}"#
        )
    }

    fn sample_netscape_html() -> &'static str {
        r#"<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" PERSONAL_TOOLBAR_FOLDER="true">书签栏</H3>
    <DL><p>
        <DT><A HREF="https://example.com/a?x=1&amp;y=2" ADD_DATE="1700000000">Example &amp; Co</A>
        <DT><H3>开发 &lt;工具&gt;</H3>
        <DL><p>
            <DT><A HREF='https://www.rust-lang.org/' ADD_DATE="1700000001">Rust &quot;语言&quot;</A>
        </DL><p>
        <DT><A HREF="https://after.example.com/">After</A>
    </DL><p>
    <DT><A HREF="https://root.example.com/">Root Link</A>
</DL><p>
"#
    }

    fn make_source(path: &Path) -> BookmarkSource {
        BookmarkSource {
            id: "chromium:edge:Default".into(),
            browser: "Edge".into(),
            profile: "Default".into(),
            name: "Edge · Default".into(),
            kind: "chromium".into(),
            path: path.to_string_lossy().into_owned(),
            count: 6,
            exists: true,
        }
    }

    fn not_running(browser: &str) -> BrowserRunningInfo {
        BrowserRunningInfo {
            browser: browser.into(),
            running: false,
            processes: Vec::new(),
        }
    }

    fn running(browser: &str) -> BrowserRunningInfo {
        BrowserRunningInfo {
            browser: browser.into(),
            running: true,
            processes: vec!["msedge.exe".into()],
        }
    }

    fn create_firefox_db(path: &Path) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT);
             CREATE TABLE moz_bookmarks (
                 id INTEGER PRIMARY KEY,
                 type INTEGER,
                 fk INTEGER,
                 title TEXT,
                 parent INTEGER,
                 dateAdded INTEGER
             );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO moz_bookmarks (id, type, fk, title, parent, dateAdded) VALUES (1, 2, NULL, ?1, 0, 0)",
            ["书签工具栏"],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO moz_bookmarks (id, type, fk, title, parent, dateAdded) VALUES (2, 2, NULL, ?1, 1, 0)",
            ["开发"],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO moz_places (id, url) VALUES (100, 'https://www.rust-lang.org/')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO moz_bookmarks (id, type, fk, title, parent, dateAdded) VALUES (10, 1, 100, ?1, 2, 1700000000000000)",
            ["Rust"],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO moz_places (id, url) VALUES (101, 'https://example.com/')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO moz_bookmarks (id, type, fk, title, parent, dateAdded) VALUES (11, 1, 101, ?1, 0, 1700000001000000)",
            ["Example"],
        )
        .unwrap();
        drop(conn);
    }

    fn test_client(timeout_ms: u64) -> reqwest::Client {
        reqwest::Client::builder()
            .timeout(Duration::from_millis(timeout_ms))
            .redirect(reqwest::redirect::Policy::limited(10))
            .no_proxy()
            .build()
            .unwrap()
    }

    #[derive(Default)]
    struct MockState {
        active: AtomicUsize,
        max_active: AtomicUsize,
        requests: AtomicUsize,
    }

    struct MockServer {
        addr: SocketAddr,
        state: Arc<MockState>,
        stop: Arc<AtomicBool>,
        join: Option<thread::JoinHandle<()>>,
    }

    impl MockServer {
        fn start(slow_ms: u64) -> Self {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            listener.set_nonblocking(true).unwrap();
            let addr = listener.local_addr().unwrap();
            let state = Arc::new(MockState::default());
            let stop = Arc::new(AtomicBool::new(false));
            let st = state.clone();
            let sp = stop.clone();
            let join = thread::spawn(move || {
                while !sp.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let _ = stream.set_nonblocking(false);
                            let st2 = st.clone();
                            thread::spawn(move || handle_mock_conn(stream, st2, slow_ms));
                        }
                        Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(5));
                        }
                        Err(_) => break,
                    }
                }
            });
            Self {
                addr,
                state,
                stop,
                join: Some(join),
            }
        }

        fn base(&self) -> String {
            format!("http://{}", self.addr)
        }
    }

    impl Drop for MockServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(join) = self.join.take() {
                let _ = join.join();
            }
        }
    }

    fn handle_mock_conn(mut stream: TcpStream, state: Arc<MockState>, slow_ms: u64) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
        let active_now = state.active.fetch_add(1, Ordering::SeqCst) + 1;
        state.max_active.fetch_max(active_now, Ordering::SeqCst);
        state.requests.fetch_add(1, Ordering::SeqCst);

        let mut buf = Vec::new();
        let mut tmp = [0u8; 1024];
        loop {
            match stream.read(&mut tmp) {
                Ok(0) => break,
                Ok(n) => {
                    buf.extend_from_slice(&tmp[..n]);
                    if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                        break;
                    }
                }
                Err(_) => break,
            }
            if buf.len() > 64 * 1024 {
                break;
            }
        }
        let request = String::from_utf8_lossy(&buf);
        let mut lines = request.lines();
        let first = lines.next().unwrap_or("");
        let mut parts = first.split_whitespace();
        let method = parts.next().unwrap_or("");
        let target = parts.next().unwrap_or("/");
        let path = target.split('?').next().unwrap_or("/");
        let mut range_header = String::new();
        for line in lines {
            if let Some((key, value)) = line.split_once(':') {
                if key.eq_ignore_ascii_case("range") {
                    range_header = value.trim().to_string();
                }
            }
        }
        let (status, reason, extra): (u16, &str, String) = match path {
            "/ok" => (200, "OK", String::new()),
            "/redir" => (302, "Found", "Location: /ok\r\n".into()),
            "/missing" => (404, "Not Found", String::new()),
            "/gone" => (410, "Gone", String::new()),
            "/forbidden" => (403, "Forbidden", String::new()),
            "/limited" => (429, "Too Many Requests", String::new()),
            "/no-head" => {
                if method.eq_ignore_ascii_case("HEAD") {
                    (405, "Method Not Allowed", String::new())
                } else if range_header.eq_ignore_ascii_case("bytes=0-0") {
                    (200, "OK", String::new())
                } else {
                    (400, "Bad Request", String::new())
                }
            }
            "/no-head-501" => {
                if method.eq_ignore_ascii_case("HEAD") {
                    (501, "Not Implemented", String::new())
                } else if range_header.eq_ignore_ascii_case("bytes=0-0") {
                    (200, "OK", String::new())
                } else {
                    (400, "Bad Request", String::new())
                }
            }
            "/slow" => {
                thread::sleep(Duration::from_millis(slow_ms));
                (200, "OK", String::new())
            }
            _ => (404, "Not Found", String::new()),
        };
        let response = format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Length: 0\r\nConnection: close\r\n{extra}\r\n"
        );
        let _ = stream.write_all(response.as_bytes());
        let _ = stream.flush();
        state.active.fetch_sub(1, Ordering::SeqCst);
    }

    fn scan_entries(urls: Vec<String>) -> Vec<BookmarkEntry> {
        urls.into_iter()
            .enumerate()
            .map(|(index, url)| {
                BookmarkEntry::new_unknown(
                    format!("scan:{index}"),
                    "scan:test",
                    "Scan Test",
                    format!("Item {index}"),
                    url,
                    String::new(),
                    None,
                )
            })
            .collect()
    }

    #[test]
    fn chromium_parse_fields_ids_folders_and_dates() {
        let entries = parse_chromium_bookmarks(
            &sample_chromium_json(),
            "chromium:edge:Default",
            "Edge · Default",
        )
        .unwrap();
        assert_eq!(entries.len(), 6);
        assert_eq!(entries[0].id, GUID_1);
        assert_eq!(entries[0].title, "Example");
        assert_eq!(entries[0].url, "https://example.com/a");
        assert_eq!(entries[0].folder, "Bookmarks bar");
        assert_eq!(entries[0].source_id, "chromium:edge:Default");
        assert_eq!(entries[0].source, "Edge · Default");
        assert_eq!(entries[0].added_at_ms, Some(1_655_526_400_000));
        assert_eq!(entries[0].status, "unknown");
        assert!(entries[0].http_status.is_none() && entries[0].final_url.is_none());
        assert_eq!(entries[1].id, GUID_2);
        assert_eq!(entries[1].folder, "开发工具");
        assert_eq!(entries[1].added_at_ms, Some(1_655_526_401_000));
        assert_eq!(entries[2].id, GUID_3);
        assert_eq!(entries[2].added_at_ms, None);
        assert_eq!(entries[3].id, GUID_4);
        assert_eq!(entries[3].folder, "Other bookmarks");
        assert_eq!(entries[4].id, "chromium:edge:Default:4");
        assert_eq!(entries[4].folder, "Other bookmarks");
        assert_eq!(entries[5].id, GUID_5);
        assert_eq!(entries[5].folder, "Read");
    }

    #[test]
    fn chromium_parse_rejects_malformed_or_missing_roots() {
        assert!(parse_chromium_bookmarks("not json", "s", "S").is_err());
        assert!(parse_chromium_bookmarks(r#"{"version":1}"#, "s", "S").is_err());
        let empty = parse_chromium_bookmarks(r#"{"roots":{}}"#, "s", "S").unwrap();
        assert!(empty.is_empty());
    }

    #[test]
    fn clean_chromium_backup_checksum_and_structure() {
        let dir = temp_root("clean");
        let data_dir = dir.join("data");
        let path = dir.join("Bookmarks");
        let original = sample_chromium_json();
        fs::write(&path, &original).unwrap();
        let source = make_source(&path);

        let result = clean_selected_for_source(
            None,
            &data_dir,
            &source,
            &[GUID_1.to_string(), GUID_2.to_string()],
            false,
            not_running("Edge"),
        )
        .unwrap();
        assert_eq!(result.removed, 2);
        assert_eq!(result.remaining, 4);
        assert!(!result.browser_running);

        let cleaned_raw = fs::read_to_string(&path).unwrap();
        let cleaned: Value = serde_json::from_str(&cleaned_raw).unwrap();
        assert!(cleaned.get("checksum").is_none());
        assert_eq!(cleaned["version"], 1);
        assert_eq!(cleaned["sync_metadata"], "keep-me");
        let bar_children = cleaned["roots"]["bookmark_bar"]["children"]
            .as_array()
            .unwrap();
        assert_eq!(bar_children.len(), 1);
        assert_eq!(bar_children[0]["name"], "开发工具");
        assert_eq!(bar_children[0]["children"].as_array().unwrap().len(), 1);
        assert_eq!(bar_children[0]["children"][0]["guid"], GUID_3);
        assert_eq!(
            cleaned["roots"]["other"]["children"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            cleaned["roots"]["synced"]["children"][0]["children"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let reparsed = parse_chromium_bookmarks(&cleaned_raw, &source.id, &source.name).unwrap();
        assert_eq!(reparsed.len(), 4);
        assert!(reparsed.iter().all(|e| e.id != GUID_1 && e.id != GUID_2));

        let backup_path = PathBuf::from(&result.backup_path);
        assert!(backup_path.starts_with(data_dir.join(BACKUPS_DIR)));
        assert_eq!(fs::read(&backup_path).unwrap(), original.as_bytes());
        let backup_name = backup_path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(backup_name.starts_with("edge-Default-"));
        assert!(backup_name.ends_with(".json"));
        let meta_path = backup_path.with_file_name(format!(
            "{}.meta.json",
            backup_name.trim_end_matches(".json")
        ));
        let meta: Value = serde_json::from_str(&fs::read_to_string(&meta_path).unwrap()).unwrap();
        assert_eq!(meta["originalPath"], source.path);
        assert_eq!(meta["browser"], "Edge");
        assert_eq!(meta["profile"], "Default");
        let stamp = meta["createdAtMs"].as_u64().unwrap();
        assert!(backup_name.contains(&stamp.to_string()));
        assert_eq!(fs::read_dir(data_dir.join(BACKUPS_DIR)).unwrap().count(), 2);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn clean_chromium_matches_numeric_and_fallback_ids() {
        let dir = temp_root("clean-ids");
        let data_dir = dir.join("data");
        let path = dir.join("Bookmarks");
        fs::write(&path, sample_chromium_json()).unwrap();
        let source = make_source(&path);

        let numeric = clean_selected_for_source(
            None,
            &data_dir,
            &source,
            &["12".to_string()],
            false,
            not_running("Edge"),
        )
        .unwrap();
        assert_eq!(numeric.removed, 1);
        assert_eq!(numeric.remaining, 5);
        let after_numeric = fs::read_to_string(&path).unwrap();
        assert!(!after_numeric.contains(GUID_2));
        assert!(after_numeric.contains("开发工具"));

        fs::write(&path, sample_chromium_json()).unwrap();
        let fallback = clean_selected_for_source(
            None,
            &data_dir,
            &source,
            &["chromium:edge:Default:4".to_string()],
            false,
            not_running("Edge"),
        )
        .unwrap();
        assert_eq!(fallback.removed, 1);
        assert_eq!(fallback.remaining, 5);
        let after_fallback = fs::read_to_string(&path).unwrap();
        assert!(!after_fallback.contains("No Guid"));
        assert!(after_fallback.contains(GUID_4));

        let missing = clean_selected_for_source(
            None,
            &data_dir,
            &source,
            &["does-not-exist".to_string()],
            false,
            not_running("Edge"),
        );
        assert!(missing.unwrap_err().starts_with("E_NOT_FOUND"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn clean_chromium_blocks_running_browser_and_firefox_readonly() {
        let dir = temp_root("clean-guards");
        let data_dir = dir.join("data");
        let path = dir.join("Bookmarks");
        let original = sample_chromium_json();
        fs::write(&path, &original).unwrap();
        let source = make_source(&path);

        let running_blocked = clean_selected_for_source(
            None,
            &data_dir,
            &source,
            &[GUID_1.to_string()],
            false,
            running("Edge"),
        );
        assert_eq!(
            running_blocked.unwrap_err(),
            "E_BROWSER_RUNNING: Edge 正在运行，请先关闭或确认强制写回"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        assert!(!data_dir.join(BACKUPS_DIR).exists());

        let mut firefox = source.clone();
        firefox.kind = "firefox".into();
        firefox.browser = "Firefox".into();
        let readonly = clean_selected_for_source(
            None,
            &data_dir,
            &firefox,
            &[GUID_1.to_string()],
            true,
            not_running("Firefox"),
        );
        assert_eq!(
            readonly.unwrap_err(),
            "E_READONLY_SOURCE: Firefox places.sqlite 只读，请使用导出 HTML"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), original);

        let forced = clean_selected_for_source(
            None,
            &data_dir,
            &source,
            &[GUID_1.to_string()],
            true,
            running("Edge"),
        )
        .unwrap();
        assert_eq!(forced.removed, 1);
        assert!(forced.browser_running);
        assert!(!fs::read_to_string(&path).unwrap().contains(GUID_1));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn firefox_places_copy_readonly_parse_and_cleanup() {
        let _guard = FIREFOX_TEMP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp_root("firefox");
        let db = dir.join("abc.default-release").join("places.sqlite");
        create_firefox_db(&db);
        let before_bytes = fs::read(&db).unwrap();

        let before_temp: HashSet<String> = fs::read_dir(std::env::temp_dir())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with("useful-tool-bookmarks-"))
            .collect();

        let entries = parse_firefox_places(&db).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].title, "Rust");
        assert_eq!(entries[0].url, "https://www.rust-lang.org/");
        assert_eq!(entries[0].folder, "开发");
        assert_eq!(entries[0].added_at_ms, Some(1_700_000_000_000));
        assert_eq!(entries[0].source, "Firefox");
        assert_eq!(entries[0].source_id, "firefox:abc.default-release");
        assert_eq!(entries[0].id, "firefox:abc.default-release:10");
        assert_eq!(entries[1].title, "Example");
        assert_eq!(entries[1].folder, "");
        assert_eq!(entries[1].added_at_ms, Some(1_700_000_001_000));

        let after_bytes = fs::read(&db).unwrap();
        assert_eq!(before_bytes, after_bytes);
        let after_temp: HashSet<String> = fs::read_dir(std::env::temp_dir())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with("useful-tool-bookmarks-"))
            .collect();
        assert_eq!(
            before_temp, after_temp,
            "temporary copy directory must be removed"
        );

        let loaded = load_bookmark_file(&db, Some("手动 Firefox")).unwrap();
        assert_eq!(loaded.len(), 2);
        assert!(loaded.iter().all(|e| e.source == "手动 Firefox"));
        assert_eq!(fs::read(&db).unwrap(), before_bytes);
        assert!(parse_firefox_places(&dir.join("missing.sqlite")).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn discovery_finds_chromium_and_firefox_sources_in_temp_layout() {
        let _guard = FIREFOX_TEMP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp_root("discover");
        let local = dir.join("Local");
        let roaming = dir.join("Roaming");
        let chrome = local
            .join("Google")
            .join("Chrome")
            .join("User Data")
            .join("Default");
        fs::create_dir_all(&chrome).unwrap();
        fs::write(chrome.join("Bookmarks"), sample_chromium_json()).unwrap();
        let edge = local
            .join("Microsoft")
            .join("Edge")
            .join("User Data")
            .join("Profile 1");
        fs::create_dir_all(&edge).unwrap();
        fs::write(edge.join("Bookmarks"), sample_chromium_json()).unwrap();
        let ff = roaming
            .join("Mozilla")
            .join("Firefox")
            .join("Profiles")
            .join("xyz.default-release");
        create_firefox_db(&ff.join("places.sqlite"));

        let sources = discover_sources_in(Some(&local), Some(&roaming));
        assert_eq!(sources.len(), 3);
        let chrome_source = sources
            .iter()
            .find(|s| s.id == "chromium:chrome:Default")
            .unwrap();
        assert_eq!(chrome_source.browser, "Chrome");
        assert_eq!(chrome_source.profile, "Default");
        assert_eq!(chrome_source.kind, "chromium");
        assert_eq!(chrome_source.count, 6);
        assert!(chrome_source.exists);
        assert_eq!(PathBuf::from(&chrome_source.path), chrome.join("Bookmarks"));
        let edge_source = sources
            .iter()
            .find(|s| s.id == "chromium:edge:Profile 1")
            .unwrap();
        assert_eq!(edge_source.browser, "Edge");
        assert_eq!(edge_source.profile, "Profile 1");
        assert_eq!(edge_source.count, 6);
        let ff_source = sources
            .iter()
            .find(|s| s.id == "firefox:xyz.default-release")
            .unwrap();
        assert_eq!(ff_source.browser, "Firefox");
        assert_eq!(ff_source.profile, "xyz.default-release");
        assert_eq!(ff_source.kind, "firefox");
        assert_eq!(ff_source.count, 2);
        assert_eq!(PathBuf::from(&ff_source.path), ff.join("places.sqlite"));

        let none = discover_sources_in(Some(&dir.join("nope")), None);
        assert!(none.is_empty());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn netscape_html_parses_nested_folders_entities_and_dates() {
        let entries = parse_netscape_html(sample_netscape_html(), "html:test", "Imported");
        assert_eq!(entries.len(), 4);
        assert_eq!(entries[0].id, "html:test:0");
        assert_eq!(entries[0].title, "Example & Co");
        assert_eq!(entries[0].url, "https://example.com/a?x=1&y=2");
        assert_eq!(entries[0].folder, "书签栏");
        assert_eq!(entries[0].added_at_ms, Some(1_700_000_000_000));
        assert_eq!(entries[0].source, "Imported");
        assert_eq!(entries[1].title, "Rust \"语言\"");
        assert_eq!(entries[1].url, "https://www.rust-lang.org/");
        assert_eq!(entries[1].folder, "开发 <工具>");
        assert_eq!(entries[1].added_at_ms, Some(1_700_000_001_000));
        assert_eq!(entries[2].title, "After");
        assert_eq!(entries[2].folder, "书签栏");
        assert_eq!(entries[2].added_at_ms, None);
        assert_eq!(entries[3].title, "Root Link");
        assert_eq!(entries[3].folder, "");
        assert_eq!(entries[3].id, "html:test:3");
    }

    #[test]
    fn load_bookmark_file_detects_json_html_and_sqlite() {
        let _guard = FIREFOX_TEMP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = temp_root("load-file");
        let json_path = dir.join("Bookmarks.json");
        fs::write(&json_path, sample_chromium_json()).unwrap();
        let json_entries = load_bookmark_file(&json_path, Some("JSON 导入")).unwrap();
        assert_eq!(json_entries.len(), 6);
        assert!(json_entries.iter().all(|e| e.source == "JSON 导入"));
        assert_eq!(json_entries[0].id, GUID_1);

        let html_path = dir.join("bookmarks.html");
        fs::write(&html_path, sample_netscape_html()).unwrap();
        let html_entries = load_bookmark_file(&html_path, None).unwrap();
        assert_eq!(html_entries.len(), 4);
        assert_eq!(html_entries[0].source, "bookmarks.html");
        assert_eq!(html_entries[0].folder, "书签栏");

        let sqlite_path = dir.join("places.sqlite");
        create_firefox_db(&sqlite_path);
        let sqlite_entries = load_bookmark_file(&sqlite_path, Some("DB 导入")).unwrap();
        assert_eq!(sqlite_entries.len(), 2);
        assert!(sqlite_entries.iter().all(|e| e.source == "DB 导入"));

        let bogus = dir.join("bogus.txt");
        fs::write(&bogus, "hello world").unwrap();
        assert!(load_bookmark_file(&bogus, None)
            .unwrap_err()
            .starts_with("E_UNSUPPORTED_FORMAT"));
        assert!(load_bookmark_file(&dir.join("missing.html"), None).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn normalize_url_rules_and_sorting() {
        assert_eq!(
            normalize_url(
                "  HTTPS://Example.COM.:443/Path/To/?utm_source=x&b=2&a=1&fbclid=z&spm_id_from=top#frag  "
            ),
            "https://example.com/Path/To?a=1&b=2"
        );
        assert_eq!(
            normalize_url("http://Example.com:80/a/?gclid=1&mc_eid=2&spm=3&keep=ok#top"),
            "http://example.com/a?keep=ok"
        );
        assert_eq!(
            normalize_url("http://example.com:80"),
            "http://example.com/"
        );
        assert_eq!(
            normalize_url("https://example.com/"),
            "https://example.com/"
        );
        assert_eq!(normalize_url("https://example.com"), "https://example.com/");
        assert_eq!(
            normalize_url("https://example.com/a/b///"),
            "https://example.com/a/b"
        );
        assert_eq!(
            normalize_url("https://example.com/?utm_source=x&utm_medium=y"),
            "https://example.com/"
        );
        assert_eq!(
            normalize_url("https://example.com/a?z=1&a=2&UTM_Campaign=spring&A=3"),
            "https://example.com/a?A=3&a=2&z=1"
        );
        assert_eq!(
            normalize_url("  FTP://Example.COM/Path/  "),
            "FTP://Example.COM/Path/"
        );
        assert_eq!(normalize_url("   "), "");
    }

    #[test]
    fn mark_duplicates_groups_multiple_sets_and_resets() {
        let mut entries = scan_entries(vec![
            "https://Example.com/a/?utm_source=1".into(),
            "https://example.com/a".into(),
            "https://example.com/b".into(),
            "HTTPS://example.com:443/b/#x".into(),
            "https://example.com/a?utm_medium=z&fbclid=q".into(),
            "https://other.example.com/b".into(),
            "javascript:void(0)".into(),
            " javascript:void(0) ".into(),
        ]);
        let duplicates = mark_duplicates(&mut entries);
        assert_eq!(duplicates, 4);
        assert!(!entries[0].duplicate && entries[0].duplicate_of.is_none());
        assert!(entries[1].duplicate && entries[1].duplicate_of.as_deref() == Some("scan:0"));
        assert!(!entries[2].duplicate);
        assert!(entries[3].duplicate && entries[3].duplicate_of.as_deref() == Some("scan:2"));
        assert!(entries[4].duplicate && entries[4].duplicate_of.as_deref() == Some("scan:0"));
        assert!(!entries[5].duplicate);
        assert!(!entries[6].duplicate);
        assert!(entries[7].duplicate && entries[7].duplicate_of.as_deref() == Some("scan:6"));

        entries[1].duplicate = true;
        entries[1].duplicate_of = Some("stale".into());
        let again = mark_duplicates(&mut entries[..2]);
        assert_eq!(again, 1);
        assert!(entries[1].duplicate);
        assert_eq!(entries[1].duplicate_of.as_deref(), Some("scan:0"));
    }

    #[test]
    fn classify_http_status_matrix() {
        for code in [200, 201, 204, 299] {
            assert_eq!(classify_http_status(code), "ok");
        }
        for code in [300, 301, 302, 307, 308, 399] {
            assert_eq!(classify_http_status(code), "redirect");
        }
        for code in [400, 401, 404, 405, 410, 418, 451, 500, 502, 503, 599] {
            assert_eq!(classify_http_status(code), "dead");
        }
        for code in [403, 429] {
            assert_eq!(classify_http_status(code), "restricted");
        }
    }

    #[tokio::test]
    async fn scan_one_bookmark_statuses_redirect_and_final_url() {
        let _guard = scan_lock();
        let server = MockServer::start(100);
        let base = server.base();
        let client = test_client(3000);

        let (status, code, final_url, error) =
            scan_one_bookmark(&client, &format!("{base}/ok")).await;
        assert_eq!(status, "ok");
        assert_eq!(code, Some(200));
        assert_eq!(final_url, None);
        assert_eq!(error, None);

        let expected_final = format!("{base}/ok");
        let (status, code, final_url, error) =
            scan_one_bookmark(&client, &format!("{base}/redir")).await;
        assert_eq!(status, "redirect");
        assert_eq!(code, Some(200));
        assert_eq!(final_url.as_deref(), Some(expected_final.as_str()));
        assert_eq!(error, None);

        for (path, expected_status, expected_code, has_error) in [
            ("/missing", "dead", 404u16, false),
            ("/gone", "dead", 410u16, false),
            ("/forbidden", "restricted", 403u16, false),
            ("/limited", "restricted", 429u16, false),
        ] {
            let (status, code, final_url, error) =
                scan_one_bookmark(&client, &format!("{base}{path}")).await;
            assert_eq!(status, expected_status, "{path}");
            assert_eq!(code, Some(expected_code), "{path}");
            assert_eq!(final_url, None, "{path}");
            assert_eq!(error.is_some(), has_error, "{path}");
        }
    }

    #[tokio::test]
    async fn scan_one_bookmark_head_fallback_uses_get_range() {
        let _guard = scan_lock();
        let server = MockServer::start(50);
        let base = server.base();
        let client = test_client(3000);

        for path in ["/no-head", "/no-head-501"] {
            let (status, code, final_url, error) =
                scan_one_bookmark(&client, &format!("{base}{path}")).await;
            assert_eq!(status, "ok", "{path}: {error:?}");
            assert_eq!(code, Some(200), "{path}");
            assert_eq!(final_url, None, "{path}");
            assert_eq!(error, None, "{path}");
        }
        assert!(server.state.requests.load(Ordering::SeqCst) >= 4);
    }

    #[tokio::test]
    async fn scan_one_bookmark_non_http_is_restricted_without_request() {
        let _guard = scan_lock();
        let client = test_client(1000);
        for url in [
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
            "data:text/html,hi",
            "mailto:user@example.com",
            "ftp://example.com/file",
            "",
            "not a url",
        ] {
            let (status, code, final_url, error) = scan_one_bookmark(&client, url).await;
            assert_eq!(status, "restricted", "{url:?}");
            assert_eq!(code, None, "{url:?}");
            assert_eq!(final_url, None, "{url:?}");
            assert_eq!(error.as_deref(), Some("非 HTTP 链接，未扫描"), "{url:?}");
        }
    }

    #[tokio::test]
    async fn scan_one_bookmark_timeout_is_dead_with_error() {
        let _guard = scan_lock();
        let server = MockServer::start(600);
        let base = server.base();
        let client = test_client(120);
        let (status, code, final_url, error) =
            scan_one_bookmark(&client, &format!("{base}/slow")).await;
        assert_eq!(status, "dead");
        assert_eq!(code, None);
        assert_eq!(final_url, None);
        assert!(error.is_some());
    }

    #[tokio::test]
    async fn scan_summary_counts_statuses_and_progress() {
        let _guard = scan_lock();
        SCAN_CANCEL.store(false, Ordering::SeqCst);
        let server = MockServer::start(50);
        let base = server.base();
        let mut entries = scan_entries(vec![
            format!("{base}/ok"),
            format!("{base}/redir"),
            format!("{base}/missing"),
            format!("{base}/gone"),
            format!("{base}/forbidden"),
            format!("{base}/limited"),
            "javascript:alert(1)".into(),
        ]);
        entries[6].duplicate = true;
        entries[6].duplicate_of = Some("scan:0".into());
        let client = test_client(3000);
        let mut progress_updates: Vec<BookmarkScanProgress> = Vec::new();
        let summary = run_scan_with_client(&mut entries, client, 4, |p| {
            progress_updates.push(p.clone());
        })
        .await;

        assert_eq!(summary.total, 7);
        assert_eq!(summary.ok, 1);
        assert_eq!(summary.redirect, 1);
        assert_eq!(summary.dead, 2);
        assert_eq!(summary.restricted, 3);
        assert_eq!(summary.duplicates, 1);
        assert!(summary.elapsed_ms < 3000);

        assert_eq!(entries[0].status, "ok");
        assert_eq!(entries[0].http_status, Some(200));
        assert_eq!(entries[1].status, "redirect");
        assert_eq!(entries[1].http_status, Some(200));
        assert_eq!(
            entries[1].final_url.as_deref(),
            Some(format!("{base}/ok").as_str())
        );
        assert_eq!(entries[2].status, "dead");
        assert_eq!(entries[3].http_status, Some(410));
        assert_eq!(entries[4].status, "restricted");
        assert_eq!(entries[5].http_status, Some(429));
        assert_eq!(entries[6].status, "restricted");
        assert_eq!(entries[6].error.as_deref(), Some("非 HTTP 链接，未扫描"));

        assert!(progress_updates.len() >= 2);
        assert_eq!(progress_updates.first().unwrap().scanned, 0);
        assert!(!progress_updates.first().unwrap().done);
        for pair in progress_updates.windows(2) {
            assert!(pair[1].scanned >= pair[0].scanned);
        }
        let last = progress_updates.last().unwrap();
        assert!(last.done);
        assert_eq!(last.scanned, 7);
        assert_eq!(last.total, 7);
        assert_eq!(last.ok, 1);
        assert_eq!(last.redirect, 1);
        assert_eq!(last.dead, 2);
        assert_eq!(last.restricted, 3);
        assert_eq!(last.duplicates, 1);
        assert!(last.current_url.is_some());
    }

    #[tokio::test]
    async fn scan_bookmarks_respects_semaphore_concurrency_limit() {
        let _guard = scan_lock();
        SCAN_CANCEL.store(false, Ordering::SeqCst);
        let server = MockServer::start(140);
        let base = server.base();
        let urls: Vec<String> = (0..9).map(|i| format!("{base}/slow?i={i}")).collect();
        let mut entries = scan_entries(urls);
        let client = test_client(4000);
        let mut progress_updates = Vec::new();
        let summary = run_scan_with_client(&mut entries, client, 3, |p| {
            progress_updates.push(p.clone());
        })
        .await;
        assert_eq!(summary.ok, 9);
        assert_eq!(summary.total, 9);
        let max_active = server.state.max_active.load(Ordering::SeqCst);
        assert!(
            max_active <= 3,
            "max concurrent connections {max_active} exceeded limit 3"
        );
        assert!(
            max_active >= 2,
            "expected actual concurrency, got max_active={max_active}"
        );
        let last = progress_updates.last().unwrap();
        assert!(last.done);
        assert_eq!(last.scanned, 9);
        assert_eq!(last.ok, 9);
        assert!(entries.iter().all(|e| e.status == "ok"));
    }

    #[tokio::test]
    async fn scan_cancel_leaves_remaining_entries_unknown() {
        let _guard = scan_lock();
        SCAN_CANCEL.store(false, Ordering::SeqCst);
        let server = MockServer::start(400);
        let base = server.base();
        let mut entries = scan_entries(
            (0..12)
                .map(|i| format!("{base}/slow?i={i}"))
                .collect::<Vec<_>>(),
        );
        let handle = tokio::spawn(async move {
            let summary = scan_bookmarks(None, &mut entries, 2, false).await;
            (summary, entries)
        });
        let mut active_seen = false;
        for _ in 0..100 {
            if SCAN_ACTIVE.load(Ordering::SeqCst) {
                active_seen = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(active_seen, "scan should become active");
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert!(bookmarks_cancel_scan());
        let (summary, entries) = handle.await.unwrap();
        assert_eq!(summary.total, 12);
        let scanned = summary.ok + summary.redirect + summary.dead + summary.restricted;
        assert!(
            scanned < 12,
            "cancelled scan should stop early, scanned={scanned}"
        );
        assert!(entries.iter().any(|e| e.status == "unknown"));
        assert!(!SCAN_ACTIVE.load(Ordering::SeqCst));
    }

    #[test]
    fn browser_process_matching_matrix() {
        assert_eq!(browser_exe_name("Chrome"), Some("chrome.exe"));
        assert_eq!(browser_exe_name("Edge"), Some("msedge.exe"));
        assert_eq!(browser_exe_name("Brave"), Some("brave.exe"));
        assert_eq!(browser_exe_name("Vivaldi"), Some("vivaldi.exe"));
        assert_eq!(browser_exe_name("Firefox"), Some("firefox.exe"));
        assert_eq!(browser_exe_name("Unknown"), None);

        assert!(browser_process_matches("Edge", "msedge.exe"));
        assert!(browser_process_matches("msedge", "MSEDGE.EXE"));
        assert!(browser_process_matches(
            "chrome",
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
        ));
        assert!(!browser_process_matches("Chrome", "msedge.exe"));
        assert!(!browser_process_matches("Brave", "chrome.exe"));
        assert!(!browser_process_matches("Firefox", "firefox.exe.bak"));
        assert!(!browser_process_matches("Unknown", "chrome.exe"));
        assert!(browser_process_matches("vivaldi", "vivaldi.exe"));
    }

    #[test]
    fn open_url_validation_accepts_http_https_only() {
        assert_eq!(
            validate_open_url("https://example.com/a?b=1#frag")
                .unwrap()
                .as_str(),
            "https://example.com/a?b=1#frag"
        );
        assert_eq!(
            validate_open_url("HTTP://Example.COM:80/")
                .unwrap()
                .as_str(),
            "http://example.com/"
        );
        assert_eq!(
            validate_open_url("  https://example.com/x  ")
                .unwrap()
                .host_str(),
            Some("example.com")
        );
        assert_eq!(
            validate_open_url("example.com/path").unwrap().as_str(),
            "https://example.com/path"
        );
        for bad in [
            "",
            "   ",
            "javascript:alert(1)",
            "JAVASCRIPT:alert(1)",
            "file:///C:/Windows/win.ini",
            "data:text/html,<script>alert(1)</script>",
            "ms-settings:privacy",
            "vbscript:msgbox(1)",
            "ftp://example.com/file",
            "mailto:user@example.com",
            "https://example.com/\nInjected: yes",
            "https://example.com/\u{0000}",
            "https://example.com/\t",
            "http://",
        ] {
            assert!(validate_open_url(bad).is_err(), "should reject {bad:?}");
        }
    }

    #[test]
    fn pinned_toggle_persists_camel_case_and_extracts_domain() {
        let dir = temp_root("pinned");
        assert_eq!(
            extract_domain("https://WWW.Example.com:8443/path?x=1"),
            "www.example.com"
        );
        assert_eq!(
            extract_domain("http://sub.example.com./a"),
            "sub.example.com"
        );
        assert_eq!(
            extract_domain("https://user:pass@example.com/"),
            "example.com"
        );
        assert_eq!(extract_domain("https://[::1]:8443/a"), "[::1]");
        assert_eq!(extract_domain("not a url"), "");
        assert_eq!(extract_domain("javascript:alert(1)"), "");

        let first = PinnedBookmark {
            id: "pin-1".into(),
            title: "Example".into(),
            url: "https://www.example.com/a?x=1".into(),
            domain: "wrong.example".into(),
            added_at_ms: 1_700_000_000_000,
        };
        let pins = toggle_pinned_in(&dir, first.clone()).unwrap();
        assert_eq!(pins.len(), 1);
        assert_eq!(pins[0].domain, "www.example.com");
        assert_eq!(pins[0].added_at_ms, 1_700_000_000_000);
        assert_eq!(pins[0].url, first.url);
        assert_eq!(pins[0].title, "Example");

        let raw = fs::read_to_string(dir.join(PINNED_FILE)).unwrap();
        let parsed: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(parsed.as_array().unwrap().len(), 1);
        assert_eq!(parsed[0]["addedAtMs"], 1_700_000_000_000u64);
        assert_eq!(parsed[0]["domain"], "www.example.com");
        assert!(parsed[0].get("added_at_ms").is_none());
        assert_eq!(read_pinned(&dir).unwrap(), pins);

        // Same URL with a different id removes the existing pin.
        let same_url = PinnedBookmark {
            id: "other-id".into(),
            title: "Dup".into(),
            url: "https://www.example.com/a?x=1".into(),
            domain: String::new(),
            added_at_ms: 0,
        };
        let pins = toggle_pinned_in(&dir, same_url).unwrap();
        assert!(pins.is_empty());
        assert!(read_pinned(&dir).unwrap().is_empty());

        // Toggle by id removes even if the URL differs.
        toggle_pinned_in(&dir, first.clone()).unwrap();
        let same_id = PinnedBookmark {
            id: "pin-1".into(),
            title: "Changed".into(),
            url: "https://other.example.org/".into(),
            domain: String::new(),
            added_at_ms: 0,
        };
        let pins = toggle_pinned_in(&dir, same_id).unwrap();
        assert!(pins.is_empty());

        let generated = PinnedBookmark {
            id: "".into(),
            title: "No Time".into(),
            url: "https://docs.rs/".into(),
            domain: String::new(),
            added_at_ms: 0,
        };
        let pins = toggle_pinned_in(&dir, generated).unwrap();
        assert_eq!(pins.len(), 1);
        assert!(!pins[0].id.is_empty());
        assert_eq!(pins[0].domain, "docs.rs");
        assert!(pins[0].added_at_ms > 0);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn backup_restore_roundtrip_and_path_validation() {
        let dir = temp_root("restore");
        let data_dir = dir.join("data");
        let path = dir.join("Bookmarks");
        let original = sample_chromium_json();
        fs::write(&path, &original).unwrap();
        let source = make_source(&path);
        let clean = clean_selected_for_source(
            None,
            &data_dir,
            &source,
            &[GUID_1.to_string()],
            false,
            not_running("Edge"),
        )
        .unwrap();
        assert_ne!(fs::read_to_string(&path).unwrap(), original);
        let backups = list_backups_in(&data_dir);
        assert_eq!(backups.len(), 1);
        let backup = &backups[0];
        assert_eq!(backup.path, clean.backup_path);
        assert!(backup.file_name.starts_with("edge-Default-"));
        assert_eq!(backup.browser, "Edge");
        assert_eq!(backup.profile, "Default");
        assert_eq!(backup.size_bytes, original.as_bytes().len() as u64);
        assert!(backup.file_name.ends_with(".json"));

        // Reject paths outside the backup directory, meta paths, and missing files.
        let outside = dir.join("outside.json");
        fs::write(&outside, sample_chromium_json()).unwrap();
        let outside_err = restore_backup_in(&data_dir, &outside.to_string_lossy()).unwrap_err();
        assert!(outside_err.starts_with("E_BACKUP_PATH_INVALID"));
        let meta_style = backup.path.replace(".json", ".meta.json");
        let meta_err = restore_backup_in(&data_dir, &meta_style).unwrap_err();
        assert!(meta_err.starts_with("E_BACKUP_PATH_INVALID"));
        let missing_err = restore_backup_in(
            &data_dir,
            &data_dir
                .join(BACKUPS_DIR)
                .join("missing.json")
                .to_string_lossy(),
        )
        .unwrap_err();
        assert!(missing_err.starts_with("E_BACKUP_NOT_FOUND"));
        assert_ne!(fs::read_to_string(&path).unwrap(), original);

        let restored = restore_backup_in(&data_dir, &backup.path).unwrap();
        assert!(restored);
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        let pre_restore_count = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".pre-restore-"))
            .count();
        assert!(pre_restore_count >= 1);
        assert_eq!(fs::read(&backup.path).unwrap(), original.as_bytes());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn export_html_escapes_and_roundtrips() {
        let dir = temp_root("export");
        let entries = vec![
            BookmarkEntry::new_unknown(
                "e1".into(),
                "s1",
                "S",
                "A & B <script>\"x\" 'y'".into(),
                "https://example.com/?a=1&b=2".into(),
                String::new(),
                Some(1_700_000_000_000),
            ),
            BookmarkEntry::new_unknown(
                "e2".into(),
                "s1",
                "S",
                "No date".into(),
                "https://example.org/path".into(),
                String::new(),
                None,
            ),
        ];
        let path = export_html_in(&dir, Some(entries.clone()), None).unwrap();
        let path_buf = PathBuf::from(&path);
        assert!(path_buf.starts_with(&dir));
        let file_name = path_buf.file_name().unwrap().to_string_lossy().into_owned();
        assert!(file_name.starts_with("bookmarks-export-"));
        assert!(file_name.ends_with(".html"));
        let html = fs::read_to_string(&path).unwrap();
        assert!(html.starts_with("<!DOCTYPE NETSCAPE-Bookmark-file-1>"));
        assert!(html.contains("<DL><p>"));
        assert!(html.contains(
            "<DT><A HREF=\"https://example.com/?a=1&amp;b=2\" ADD_DATE=\"1700000000\">A &amp; B &lt;script&gt;&quot;x&quot; &#39;y&#39;</A>"
        ));
        assert!(html.contains("<DT><A HREF=\"https://example.org/path\">No date</A>"));
        assert!(!html.contains("<script>"));

        let parsed = parse_netscape_html(&html, "export:test", "Export");
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].title, entries[0].title);
        assert_eq!(parsed[0].url, entries[0].url);
        assert_eq!(parsed[0].added_at_ms, Some(1_700_000_000_000));
        assert_eq!(parsed[0].folder, "");
        assert_eq!(parsed[1].title, "No date");
        assert_eq!(parsed[1].added_at_ms, None);

        let custom = dir.join("nested").join("custom.html");
        let custom_path = export_html_in(
            &dir,
            Some(entries),
            Some(custom.to_string_lossy().into_owned()),
        )
        .unwrap();
        assert_eq!(custom_path, custom.to_string_lossy());
        assert!(custom.is_file());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn plugin_gate_defaults_enabled_and_cancel_on_disable() {
        let _guard = scan_lock();
        SCAN_CANCEL.store(false, Ordering::SeqCst);
        let mut config = AppConfig::default();
        assert!(plugin_allows_bookmarks(&config).is_ok());
        config.plugin_trust_mode = "strict".into();
        assert!(plugin_allows_bookmarks(&config).is_ok());
        config.plugin_states.remove(BOOKMARKS_PLUGIN_ID);
        assert!(plugin_allows_bookmarks(&config).is_ok());
        assert!(!on_config_changed(&config));

        let mut disabled = AppConfig::default();
        disabled
            .plugin_states
            .get_mut(BOOKMARKS_PLUGIN_ID)
            .unwrap()
            .enabled = false;
        let err = plugin_allows_bookmarks(&disabled).unwrap_err();
        assert!(err.starts_with("E_PLUGIN_DISABLED"));
        assert!(err.contains("useful.bookmarks"));
        assert!(on_config_changed(&disabled));
        assert!(SCAN_CANCEL.load(Ordering::SeqCst));
        SCAN_CANCEL.store(false, Ordering::SeqCst);
    }

    #[test]
    fn browser_from_source_id_and_domain_helpers_are_bounded() {
        assert_eq!(
            browser_from_source_id("chromium:edge:Default").as_deref(),
            Some("Edge")
        );
        assert_eq!(
            browser_from_source_id("chromium:brave:Profile 1").as_deref(),
            Some("Brave")
        );
        assert_eq!(
            browser_from_source_id("chromium:vivaldi:Default").as_deref(),
            Some("Vivaldi")
        );
        assert_eq!(
            browser_from_source_id("firefox:abc.default").as_deref(),
            Some("Firefox")
        );
        assert!(browser_from_source_id("chromium:unknown:Default").is_none());
        assert!(browser_from_source_id("other").is_none());
        assert_eq!(
            redact_url_for_log("https://example.com/a?token=secret#frag"),
            "https://example.com/a"
        );
        assert_eq!(redact_url_for_log("not a url"), "(invalid-url)");
    }
}
