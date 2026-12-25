//! Phase 2C：OpenList 多网盘真实引擎（预装插件 `useful.cloud-drive`）。
//!
//! 设计边界（AGPL 红线）：
//! - 本模块不引入、不复制、不链接 OpenList 源码；OpenList 只作为独立子进程运行，
//!   通过 `http://127.0.0.1:<port>` 的 HTTP API 交互。
//! - 组件解析统一走 `components::resolve_component_binary("openlist", ...)`，
//!   进程托管统一走 `SidecarManager::spawn_with_logging`（普通权限 Job Object）。
//! - 管理员密码只以 Windows DPAPI 密文保存在 `<dataDir>/secrets/openlist.dpapi`，
//!   明文只在本模块内部用于自动登录，绝不写入日志、配置、事件或前端快照。
//!
//! OpenList v4.2.10 配置 / WebDAV 调查结论（只读参考公开源码，用于对齐字段与边界）：
//! - 配置文件真实字段是 `scheme.address` / `scheme.http_port`（旧版本才是 `scheme.port`），
//!   本模块兼容写入 `port` 与 `http_port`，并固定 `https_port=-1`、`force_https=false`、
//!   `tls.enable=false`，确保只监听 `127.0.0.1` 的 HTTP 明文端口。
//! - `server/router.go` 无条件注册 `WebDav(g.Group("/dav"))`，`server/webdav.go` 的前缀也
//!   硬编码为 `/dav`：v4.2.10 没有原生全局 WebDAV 开关，也没有可配置的 WebDAV 路径。
//!   因此 `webdav_enabled` 会持久化并真实影响状态 / `webdav_url` / 前端与托盘显示，
//!   但无法真正关闭 OpenList 的 `/dav` 端点；自定义 `webdav_path` 只影响展示 URL。

use crate::app_state::{AppConfig, AppState};
use crate::components::{resolve_component_binary, ResolvedComponent};
use crate::sidecar::SidecarManager;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

// ---------------------------------------------------------------------------
// 0) 常量
// ---------------------------------------------------------------------------

pub const CLOUD_PLUGIN_ID: &str = "useful.cloud-drive";
pub const CLOUD_LOG_MODULE: &str = "cloud-drive";
pub const CLOUD_STATUS_EVENT: &str = "useful-tool://cloud-drive-status";
pub const OPENLIST_SIDECAR_NAME: &str = "openlist";
pub const OPENLIST_COMPONENT_ID: &str = "openlist";
pub const OPENLIST_USERNAME: &str = "admin";
pub const OPENLIST_SECRET_FILE: &str = "openlist.dpapi";
pub const OPENLIST_DPAPI_ENTROPY: &[u8] = b"useful-tool:openlist:v1";
pub const OPENLIST_READY_TIMEOUT_MS: u64 = 8000;
pub const OPENLIST_ADMIN_SET_TIMEOUT_SECS: u64 = 15;
pub const OPENLIST_DEFAULT_WEBDAV_PATH: &str = "/dav";

// ---------------------------------------------------------------------------
// 1) 数据模型（序列化统一 camelCase）
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudDriveState {
    pub plugin_enabled: bool,
    pub installed: bool,
    pub running: bool,
    pub pid: Option<u32>,
    pub port: u16,
    pub listen_url: String,
    pub allow_lan: bool,
    pub webdav_enabled: bool,
    pub webdav_url: Option<String>,
    pub webdav_path: String,
    pub admin_initialized: bool,
    pub version: Option<String>,
    pub data_dir: String,
    pub last_error: Option<String>,
}

impl Default for CloudDriveState {
    fn default() -> Self {
        Self {
            plugin_enabled: true,
            installed: false,
            running: false,
            pid: None,
            port: 5244,
            listen_url: "http://127.0.0.1:5244".to_string(),
            allow_lan: false,
            webdav_enabled: true,
            webdav_url: Some(format!(
                "http://127.0.0.1:5244{OPENLIST_DEFAULT_WEBDAV_PATH}"
            )),
            webdav_path: OPENLIST_DEFAULT_WEBDAV_PATH.to_string(),
            admin_initialized: false,
            version: None,
            data_dir: String::new(),
            last_error: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudStorage {
    pub id: String,
    pub mount_path: String,
    pub driver: String,
    pub status: String,
    pub order: u32,
    pub remark: String,
    pub disabled: bool,
    pub total_space: u64,
    pub used_space: u64,
    /// OpenList `status` 字段在初始化失败时会直接写入错误文本，这里单独派生一份。
    #[serde(default)]
    pub error: Option<String>,
    /// 原始 storage 对象：编辑挂载时用于回填 schema 未覆盖的 common 字段。
    /// 注意：其中的 `addition` 可能包含网盘凭据，只在本机前端展示，不写日志。
    #[serde(default)]
    pub raw: Value,
}

/// `/api/admin/driver/list` 归一化后的单个驱动字段（common / additional 合并）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct OpenListDriverField {
    pub name: String,
    #[serde(rename = "type")]
    pub field_type: String,
    pub default: String,
    pub options: String,
    pub required: bool,
    pub help: String,
    /// `common`（存储级字段）或 `additional`（驱动凭据字段）。
    pub group: String,
}

/// `/api/admin/driver/list` 归一化后的驱动描述。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct OpenListDriverInfo {
    pub name: String,
    pub driver: String,
    pub description: String,
    pub config: Option<Value>,
    pub fields: Vec<OpenListDriverField>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudFileItem {
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
    pub modified: String,
    pub created: String,
    pub sign: String,
    pub thumb: String,
    /// OpenList 的 JSON 字段名是 `type`（整数枚举转成可读字符串）。
    #[serde(rename = "type")]
    pub file_type: String,
    pub hash: String,
    pub parent: String,
    pub path: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudListResult {
    pub content: Vec<CloudFileItem>,
    pub total: u32,
    pub page: u32,
    pub per_page: u32,
    pub read_only: bool,
    pub write: bool,
    pub provider: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudSearchResult {
    pub content: Vec<CloudFileItem>,
    pub total: u32,
    pub page: u32,
    pub per_page: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudLinkResult {
    pub name: String,
    pub raw_url: String,
    pub size: u64,
    pub is_dir: bool,
    pub sign: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WebDavStatus {
    pub enabled: bool,
    pub running: bool,
    pub url: Option<String>,
    pub path: String,
    pub port: u16,
}

// ---------------------------------------------------------------------------
// 2) 通用小工具与纯解析函数
// ---------------------------------------------------------------------------

fn json_u64(value: Option<&Value>) -> u64 {
    match value {
        Some(Value::Number(number)) => {
            if let Some(v) = number.as_u64() {
                v
            } else if let Some(v) = number.as_i64() {
                if v > 0 {
                    v as u64
                } else {
                    0
                }
            } else {
                number
                    .as_f64()
                    .filter(|v| *v > 0.0)
                    .map(|v| v as u64)
                    .unwrap_or(0)
            }
        }
        Some(Value::String(text)) => text.trim().parse::<u64>().unwrap_or(0),
        _ => 0,
    }
}

fn json_string(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => {
            if text == "0001-01-01T00:00:00Z" {
                String::new()
            } else {
                text.clone()
            }
        }
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

/// 规范化 OpenList 虚拟路径：保证以 `/` 开头，去掉尾部多余 `/`。
fn normalize_path(raw: &str) -> String {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return "/".to_string();
    }
    let mut path = if trimmed.starts_with('/') {
        trimmed
    } else {
        format!("/{trimmed}")
    };
    while path.len() > 1 && path.ends_with('/') {
        path.pop();
    }
    path
}

fn normalize_webdav_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return OPENLIST_DEFAULT_WEBDAV_PATH.to_string();
    }
    normalize_path(trimmed)
}

fn join_path(parent: &str, name: &str) -> String {
    let parent = normalize_path(parent);
    let name = name.trim_matches('/');
    if name.is_empty() {
        return parent;
    }
    if parent == "/" {
        format!("/{name}")
    } else {
        format!("{parent}/{name}")
    }
}

fn parse_file_type(raw: Option<&Value>, is_dir: bool) -> String {
    match raw {
        Some(Value::String(text)) if !text.trim().is_empty() => text.trim().to_string(),
        Some(Value::Number(number)) => match number.as_i64().unwrap_or(0) {
            1 => "folder",
            2 => "video",
            3 => "audio",
            4 => "text",
            5 => "image",
            _ => "unknown",
        }
        .to_string(),
        _ => {
            if is_dir {
                "folder".to_string()
            } else {
                "unknown".to_string()
            }
        }
    }
}

pub fn parse_storage(value: &Value) -> CloudStorage {
    let id = match value.get("id") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        _ => String::new(),
    };
    let details = value.get("mount_details");
    let total_space = json_u64(details.and_then(|d| d.get("total_space")))
        .max(json_u64(value.get("total_space")));
    let used_space =
        json_u64(details.and_then(|d| d.get("used_space"))).max(json_u64(value.get("used_space")));
    let status = value
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let error = value
        .get("error")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
        .or_else(|| {
            let trimmed = status.trim();
            if trimmed.is_empty()
                || trimmed.eq_ignore_ascii_case("work")
                || trimmed.eq_ignore_ascii_case("disabled")
                || trimmed.eq_ignore_ascii_case("online")
            {
                None
            } else {
                Some(trimmed.to_string())
            }
        });
    CloudStorage {
        id,
        mount_path: value
            .get("mount_path")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        driver: value
            .get("driver")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        status,
        order: json_u64(value.get("order")).min(u32::MAX as u64) as u32,
        remark: value
            .get("remark")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        disabled: value
            .get("disabled")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        total_space,
        used_space,
        error,
        raw: value.clone(),
    }
}

fn value_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.trim().to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        Some(Value::Number(number)) => number.to_string(),
        _ => String::new(),
    }
}

/// OpenList driver Item.type → 前端可渲染类型：string→text、text→textarea、bool→boolean。
fn normalize_driver_field_type(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "string" => "text".to_string(),
        "text" | "textarea" | "longtext" | "multiline" => "textarea".to_string(),
        "bool" | "boolean" | "switch" => "boolean".to_string(),
        "number" | "int" | "integer" | "float" => "number".to_string(),
        "select" | "enum" => "select".to_string(),
        "file" => "file".to_string(),
        "folder" | "dir" | "directory" => "folder".to_string(),
        other => other.to_string(),
    }
}

fn parse_driver_fields(value: Option<&Value>, group: &str) -> Vec<OpenListDriverField> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut fields = Vec::new();
    for item in items {
        let Some(name) = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
        else {
            continue;
        };
        let raw_type = item.get("type").and_then(Value::as_str).unwrap_or("");
        fields.push(OpenListDriverField {
            name: name.to_string(),
            field_type: normalize_driver_field_type(raw_type),
            default: value_text(item.get("default")),
            options: value_text(item.get("options")),
            required: item
                .get("required")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            help: value_text(item.get("help")),
            group: group.to_string(),
        });
    }
    fields
}

fn push_unique_fields(target: &mut Vec<OpenListDriverField>, source: Vec<OpenListDriverField>) {
    for field in source {
        if !target.iter().any(|existing| existing.name == field.name) {
            target.push(field);
        }
    }
}

/// 收集驱动 schema：兼容 v4 的 `{common, additional, config}` 以及部分 fork 的 `fields/items`。
fn collect_driver_fields(entry: &Value) -> Vec<OpenListDriverField> {
    let mut fields = Vec::new();
    push_unique_fields(
        &mut fields,
        parse_driver_fields(entry.get("common"), "common"),
    );
    push_unique_fields(
        &mut fields,
        parse_driver_fields(entry.get("additional"), "additional"),
    );
    push_unique_fields(
        &mut fields,
        parse_driver_fields(entry.get("fields"), "common"),
    );
    push_unique_fields(
        &mut fields,
        parse_driver_fields(entry.get("items"), "common"),
    );
    // 少数 v4 fork 把 schema 直接放在 config 数组里。
    push_unique_fields(
        &mut fields,
        parse_driver_fields(entry.get("config"), "common"),
    );
    if let Some(config) = entry.get("config") {
        push_unique_fields(
            &mut fields,
            parse_driver_fields(config.get("common"), "common"),
        );
        push_unique_fields(
            &mut fields,
            parse_driver_fields(config.get("additional"), "additional"),
        );
        push_unique_fields(
            &mut fields,
            parse_driver_fields(config.get("fields"), "common"),
        );
        push_unique_fields(
            &mut fields,
            parse_driver_fields(config.get("items"), "common"),
        );
    }
    fields
}

/// 归一化单个驱动项。`name_hint` 是 v4 map 形态里的 key（驱动 ID）。
pub fn parse_driver_info(name_hint: &str, value: &Value) -> OpenListDriverInfo {
    let config = value.get("config").filter(|config| config.is_object());
    let driver = value
        .get("driver")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|driver| !driver.is_empty())
        .map(str::to_string)
        .or_else(|| {
            value
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| name_hint.to_string());
    let name = value
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .or_else(|| {
            config
                .and_then(|config| config.get("name"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| driver.clone());
    let description = value
        .get("description")
        .or_else(|| value.get("desc"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
        .or_else(|| {
            config
                .and_then(|config| config.get("alert").or_else(|| config.get("description")))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_default();
    OpenListDriverInfo {
        name,
        driver,
        description,
        config: config.cloned(),
        fields: collect_driver_fields(value),
    }
}

/// 解析 `/api/admin/driver/list` 的 data：兼容 v4 的 map 形态和数组形态。
pub fn parse_driver_list(data: &Value) -> Vec<OpenListDriverInfo> {
    let mut drivers = match data {
        Value::Array(items) => items
            .iter()
            .map(|item| {
                let hint = item
                    .get("driver")
                    .and_then(Value::as_str)
                    .or_else(|| item.get("name").and_then(Value::as_str))
                    .unwrap_or("");
                parse_driver_info(hint, item)
            })
            .collect::<Vec<_>>(),
        Value::Object(map) => map
            .iter()
            .map(|(key, item)| parse_driver_info(key, item))
            .collect::<Vec<_>>(),
        _ => Vec::new(),
    };
    drivers.sort_by(|left, right| {
        left.driver
            .to_ascii_lowercase()
            .cmp(&right.driver.to_ascii_lowercase())
    });
    drivers
}

fn parse_storage_id(id: &str) -> Result<u64, String> {
    id.trim()
        .parse::<u64>()
        .map_err(|_| format!("E_INVALID_ARG: 存储 id 必须是数字（收到 {id:?}）"))
}

/// 把前端提交的 payload 归一化为 OpenList v4 `model.Storage`：
/// - `addition` 允许对象或字符串，最终统一为 JSON 字符串；
/// - 补齐 v4 常用默认值，避免 update 时把未提交字段清零；
/// - `mount_path` 统一以 `/` 开头。
pub fn normalize_storage_payload(payload: &Value) -> Result<Value, String> {
    let source = payload
        .as_object()
        .ok_or_else(|| "E_INVALID_ARG: 存储配置必须是 JSON 对象".to_string())?;
    let driver = source
        .get("driver")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|driver| !driver.is_empty())
        .ok_or_else(|| "E_INVALID_ARG: driver 不能为空".to_string())?;
    let mount_path = source
        .get("mount_path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .ok_or_else(|| "E_INVALID_ARG: mount_path 不能为空".to_string())?;
    let mut body = source.clone();
    body.insert("driver".to_string(), json!(driver));
    body.insert("mount_path".to_string(), json!(normalize_path(mount_path)));
    match body.get("addition").cloned() {
        None | Some(Value::Null) => {
            body.insert("addition".to_string(), json!("{}"));
        }
        Some(Value::String(_)) => {}
        Some(Value::Object(_)) => {
            let text = serde_json::to_string(body.get("addition").expect("addition is present"))
                .map_err(|e| format!("E_INVALID_ARG: addition 序列化失败: {e}"))?;
            body.insert("addition".to_string(), json!(text));
        }
        Some(_) => {
            return Err("E_INVALID_ARG: addition 必须是 JSON 对象或字符串".to_string());
        }
    }
    let defaults: [(&str, Value); 10] = [
        ("order", json!(0)),
        ("cache_expiration", json!(30)),
        ("status", json!("work")),
        ("disabled", json!(false)),
        ("order_by", json!("name")),
        ("order_direction", json!("asc")),
        ("extract_folder", json!("")),
        ("webdav_policy", json!("native_proxy")),
        ("enable_sign", json!(false)),
        ("disable_index", json!(false)),
    ];
    for (key, value) in defaults {
        if !body.contains_key(key) {
            body.insert(key.to_string(), value);
        }
    }
    Ok(Value::Object(body))
}

pub fn parse_file_item(obj: &Value, parent_path: &str) -> CloudFileItem {
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let is_dir = obj.get("is_dir").and_then(Value::as_bool).unwrap_or(false);
    let parent = normalize_path(parent_path);
    let hash = match obj.get("hashinfo") {
        Some(Value::String(text)) if !text.is_empty() => text.clone(),
        _ => match obj.get("hash_info") {
            Some(Value::Object(map)) if !map.is_empty() => {
                serde_json::to_string(map).unwrap_or_default()
            }
            _ => String::new(),
        },
    };
    let path = join_path(&parent, &name);
    CloudFileItem {
        file_type: parse_file_type(obj.get("type"), is_dir),
        name,
        size: json_u64(obj.get("size")),
        is_dir,
        modified: json_string(obj.get("modified")),
        created: json_string(obj.get("created")),
        sign: json_string(obj.get("sign")),
        thumb: json_string(obj.get("thumb")),
        hash,
        parent,
        path,
    }
}

pub fn parse_search_item(node: &Value, fallback_parent: &str) -> CloudFileItem {
    let parent = node
        .get("parent")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(normalize_path)
        .unwrap_or_else(|| normalize_path(fallback_parent));
    let name = node
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let is_dir = node.get("is_dir").and_then(Value::as_bool).unwrap_or(false);
    let path = join_path(&parent, &name);
    CloudFileItem {
        file_type: parse_file_type(node.get("type"), is_dir),
        name,
        size: json_u64(node.get("size")),
        is_dir,
        modified: String::new(),
        created: String::new(),
        sign: String::new(),
        thumb: String::new(),
        hash: String::new(),
        parent,
        path,
    }
}

pub fn parse_list_result(
    data: &Value,
    parent_path: &str,
    page: u32,
    per_page: u32,
) -> CloudListResult {
    let content = data
        .get("content")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let items = content
        .iter()
        .map(|obj| parse_file_item(obj, parent_path))
        .collect();
    let write = data.get("write").and_then(Value::as_bool).unwrap_or(false);
    let total = json_u64(data.get("total")).min(u32::MAX as u64) as u32;
    let provider = data
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    CloudListResult {
        content: items,
        total,
        page,
        per_page,
        read_only: !write,
        write,
        provider,
    }
}

// ---------------------------------------------------------------------------
// 3) 本地 HTTP 客户端 OpenListClient（强制 no_proxy 直连回环）
// ---------------------------------------------------------------------------

#[derive(Default)]
struct ClientAuth {
    token: Option<String>,
    credentials: Option<(String, String)>,
}

#[derive(Clone)]
pub struct OpenListClient {
    base_url: String,
    http: reqwest::Client,
    auth: Arc<Mutex<ClientAuth>>,
}

impl std::fmt::Debug for OpenListClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OpenListClient")
            .field("base_url", &self.base_url)
            .finish_non_exhaustive()
    }
}

fn code_of(json: &Value) -> Option<i64> {
    json.get("code").and_then(|code| {
        code.as_i64()
            .or_else(|| code.as_str().and_then(|text| text.parse::<i64>().ok()))
    })
}

fn response_is_unauthorized(status: u16, parsed: Option<&Value>) -> bool {
    status == 401 || parsed.and_then(code_of) == Some(401)
}

fn parse_api_response(status: u16, parsed: Option<Value>) -> Result<Value, String> {
    let Some(json) = parsed else {
        return if (200..300).contains(&status) {
            Err("E_OPENLIST_API: 响应不是有效 JSON".to_string())
        } else {
            Err(format!("E_OPENLIST_API: HTTP {status}"))
        };
    };
    let message = json.get("message").and_then(Value::as_str).unwrap_or("");
    match code_of(&json) {
        Some(200) => Ok(json.get("data").cloned().unwrap_or(Value::Null)),
        Some(code) => Err(format!("E_OPENLIST_API: {code} {message}")),
        None => {
            if status == 401 {
                Err(format!("E_OPENLIST_API: 401 {message}"))
            } else if !(200..300).contains(&status) {
                Err(format!("E_OPENLIST_API: HTTP {status}"))
            } else {
                Err("E_OPENLIST_API: 响应缺少 code 字段".to_string())
            }
        }
    }
}

impl OpenListClient {
    pub fn new(port: u16) -> Self {
        Self::with_base_url(&format!("http://127.0.0.1:{port}"))
    }

    /// 构造客户端：`.no_proxy()` 强制直连，忽略系统 / 环境变量代理，避免回环请求被代理劫持。
    pub fn with_base_url(base_url: &str) -> Self {
        let http = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(30))
            .build()
            .expect("build OpenList HTTP client");
        Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            http,
            auth: Arc::new(Mutex::new(ClientAuth::default())),
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    fn auth_lock(&self) -> MutexGuard<'_, ClientAuth> {
        self.auth.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn has_token(&self) -> bool {
        self.auth_lock().token.is_some()
    }

    pub fn invalidate_token(&self) {
        self.auth_lock().token = None;
    }

    /// 轻量就绪探针：`GET /ping` 只要能拿到任意 HTTP 响应就说明监听已就绪。
    pub async fn ping(&self) -> bool {
        let url = format!("{}/ping", self.base_url);
        self.http
            .get(url)
            .timeout(Duration::from_millis(900))
            .send()
            .await
            .is_ok()
    }

    async fn send_raw(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<&Value>,
        token: Option<&str>,
    ) -> Result<(u16, Option<Value>), String> {
        let url = format!("{}{}", self.base_url, path);
        let mut builder = self.http.request(method, &url);
        if let Some(token) = token {
            // OpenList v4 直接读取 Authorization 头的原始 token（JWT / admin token），不带 Bearer。
            builder = builder.header(reqwest::header::AUTHORIZATION, token);
        }
        if let Some(payload) = body {
            builder = builder.json(payload);
        }
        let response = builder
            .send()
            .await
            .map_err(|e| format!("E_OPENLIST_NETWORK: 请求 {path} 失败: {e}"))?;
        let status = response.status().as_u16();
        let text = response
            .text()
            .await
            .map_err(|e| format!("E_OPENLIST_NETWORK: 读取 {path} 响应失败: {e}"))?;
        let parsed = if text.trim().is_empty() {
            None
        } else {
            serde_json::from_str::<Value>(text.trim()).ok()
        };
        Ok((status, parsed))
    }

    async fn do_login(&self, username: &str, password: &str) -> Result<String, String> {
        let payload = json!({"username": username, "password": password});
        let (status, parsed) = self
            .send_raw(
                reqwest::Method::POST,
                "/api/auth/login",
                Some(&payload),
                None,
            )
            .await?;
        if response_is_unauthorized(status, parsed.as_ref()) {
            let message = parsed
                .as_ref()
                .and_then(|json| json.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("");
            return Err(if message.is_empty() {
                "E_OPENLIST_LOGIN_UNAUTHORIZED: 管理员登录返回 401".to_string()
            } else {
                format!("E_OPENLIST_LOGIN_UNAUTHORIZED: 管理员登录返回 401: {message}")
            });
        }
        let data = parse_api_response(status, parsed)?;
        let token = data
            .get("token")
            .and_then(Value::as_str)
            .filter(|token| !token.is_empty())
            .map(str::to_string)
            .ok_or_else(|| "E_OPENLIST_API: 登录响应缺少 token".to_string())?;
        {
            let mut auth = self.auth_lock();
            auth.token = Some(token.clone());
            auth.credentials = Some((username.to_string(), password.to_string()));
        }
        Ok(token)
    }

    /// 登录并缓存 token（密码只留在内存里用于 401 自动续期，不暴露、不落日志）。
    pub async fn login(&self, username: &str, password: &str) -> Result<String, String> {
        self.do_login(username, password).await
    }

    /// `GET /api/public/init_status`：OpenList v4 安装向导状态（是否已存在管理员账号）。
    pub async fn init_status(&self) -> Result<bool, String> {
        let (status, parsed) = self
            .send_raw(reqwest::Method::GET, "/api/public/init_status", None, None)
            .await?;
        let data = parse_api_response(status, parsed)?;
        Ok(data
            .get("initialized")
            .and_then(Value::as_bool)
            .unwrap_or(false))
    }

    /// `POST /api/public/init/setup`：仅在系统尚未初始化时创建管理员账号。
    pub async fn init_setup(&self, username: &str, password: &str) -> Result<(), String> {
        let payload = json!({"username": username, "password": password});
        let (status, parsed) = self
            .send_raw(
                reqwest::Method::POST,
                "/api/public/init/setup",
                Some(&payload),
                None,
            )
            .await?;
        parse_api_response(status, parsed).map(|_| ())
    }

    async fn ensure_token(&self) -> Result<String, String> {
        let (token, credentials) = {
            let auth = self.auth_lock();
            (auth.token.clone(), auth.credentials.clone())
        };
        if let Some(token) = token {
            return Ok(token);
        }
        let Some((username, password)) = credentials else {
            return Err("E_OPENLIST_NOT_LOGGED_IN: 尚未登录 OpenList".to_string());
        };
        self.do_login(&username, &password).await
    }

    /// 带鉴权的 API 请求：遇到 HTTP 401 或 JSON `code == 401` 时重新登录一次并重试一次。
    async fn authorized_request(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Value, String> {
        let token = self.ensure_token().await?;
        let (status, parsed) = self
            .send_raw(method.clone(), path, body, Some(&token))
            .await?;
        if response_is_unauthorized(status, parsed.as_ref()) {
            let credentials = self.auth_lock().credentials.clone();
            let Some((username, password)) = credentials else {
                return Err(
                    "E_OPENLIST_NOT_LOGGED_IN: OpenList 登录已失效且没有可续期凭据".to_string(),
                );
            };
            let new_token = self.do_login(&username, &password).await?;
            let (retry_status, retry_parsed) =
                self.send_raw(method, path, body, Some(&new_token)).await?;
            return parse_api_response(retry_status, retry_parsed);
        }
        parse_api_response(status, parsed)
    }

    /// 读取 `GET /api/admin/storage/list`，解析 `data.content` 与 `data.total`。
    pub async fn list_storages(&self) -> Result<Vec<CloudStorage>, String> {
        let data = self
            .authorized_request(reqwest::Method::GET, "/api/admin/storage/list", None)
            .await?;
        let content = data
            .get("content")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        Ok(content.iter().map(parse_storage).collect())
    }

    /// 读取 `GET /api/admin/driver/list`，归一化 v4 的 map 形态与数组形态。
    pub async fn driver_list(&self) -> Result<Vec<OpenListDriverInfo>, String> {
        let data = self
            .authorized_request(reqwest::Method::GET, "/api/admin/driver/list", None)
            .await?;
        Ok(parse_driver_list(&data))
    }

    /// 新增存储：`POST /api/admin/storage/create`，payload 为 OpenList v4 model.Storage 字段。
    pub async fn storage_create(&self, payload: &Value) -> Result<Value, String> {
        self.authorized_request(
            reqwest::Method::POST,
            "/api/admin/storage/create",
            Some(payload),
        )
        .await
    }

    /// 更新存储：`POST /api/admin/storage/update`，body 必须带数字 id。
    pub async fn storage_update(&self, id: &str, payload: &Value) -> Result<Value, String> {
        let id_value = parse_storage_id(id)?;
        let mut body = payload
            .as_object()
            .cloned()
            .ok_or_else(|| "E_INVALID_ARG: 存储配置必须是 JSON 对象".to_string())?;
        body.insert("id".to_string(), json!(id_value));
        self.authorized_request(
            reqwest::Method::POST,
            "/api/admin/storage/update",
            Some(&Value::Object(body)),
        )
        .await
    }

    /// 启用/禁用存储：v4.2.10 使用 query 参数 `?id=<数字>`，不是 JSON body。
    pub async fn storage_enable(&self, id: &str, enabled: bool) -> Result<(), String> {
        let id_value = parse_storage_id(id)?;
        let action = if enabled { "enable" } else { "disable" };
        self.authorized_request(
            reqwest::Method::POST,
            &format!("/api/admin/storage/{action}?id={id_value}"),
            None,
        )
        .await
        .map(|_| ())
    }

    /// 删除存储：v4.2.10 使用 query 参数 `?id=<数字>`。
    pub async fn storage_delete(&self, id: &str) -> Result<(), String> {
        let id_value = parse_storage_id(id)?;
        self.authorized_request(
            reqwest::Method::POST,
            &format!("/api/admin/storage/delete?id={id_value}"),
            None,
        )
        .await
        .map(|_| ())
    }

    /// 列出目录：`POST /api/fs/list`。
    pub async fn fs_list(
        &self,
        path: &str,
        page: u32,
        per_page: u32,
        refresh: bool,
    ) -> Result<CloudListResult, String> {
        let page = page.max(1);
        let per_page = per_page.clamp(1, 1000);
        let normalized = normalize_path(path);
        let payload = json!({
            "path": normalized,
            "password": "",
            "page": page,
            "per_page": per_page,
            "refresh": refresh,
        });
        let data = self
            .authorized_request(reqwest::Method::POST, "/api/fs/list", Some(&payload))
            .await?;
        Ok(parse_list_result(&data, &normalized, page, per_page))
    }

    /// 搜索：`POST /api/fs/search`，固定 `scope: 0`（全部）。
    pub async fn fs_search(
        &self,
        keyword: &str,
        parent: &str,
        page: u32,
        per_page: u32,
    ) -> Result<CloudSearchResult, String> {
        let page = page.max(1);
        let per_page = per_page.clamp(1, 1000);
        let parent = normalize_path(parent);
        let payload = json!({
            "parent": parent,
            "keywords": keyword,
            "scope": 0,
            "page": page,
            "per_page": per_page,
            "password": "",
        });
        let data = self
            .authorized_request(reqwest::Method::POST, "/api/fs/search", Some(&payload))
            .await?;
        let content = data
            .get("content")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let items = content
            .iter()
            .map(|node| parse_search_item(node, &parent))
            .collect();
        let total = json_u64(data.get("total")).min(u32::MAX as u64) as u32;
        Ok(CloudSearchResult {
            content: items,
            total,
            page,
            per_page,
        })
    }

    /// 获取单文件信息与直链：`POST /api/fs/get`。
    pub async fn fs_get(&self, path: &str) -> Result<CloudLinkResult, String> {
        let normalized = normalize_path(path);
        let payload = json!({"path": normalized, "password": ""});
        let data = self
            .authorized_request(reqwest::Method::POST, "/api/fs/get", Some(&payload))
            .await?;
        let name = data
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let raw_url = data
            .get("raw_url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let size = json_u64(data.get("size"));
        let is_dir = data.get("is_dir").and_then(Value::as_bool).unwrap_or(false);
        let sign = data
            .get("sign")
            .and_then(Value::as_str)
            .filter(|sign| !sign.is_empty())
            .map(str::to_string);
        Ok(CloudLinkResult {
            name,
            raw_url,
            size,
            is_dir,
            sign,
        })
    }

    /// 新增本地目录挂载：`POST /api/admin/storage/create`。
    ///
    /// 说明：OpenList v4.2.10 的 Local 驱动没有原生只读开关，`read_only` 仅为保持命令签名
    /// 兼容而保留，不会写入 `addition`，也无法由 OpenList 强制只读（边界见报告）。
    pub async fn add_local_storage(
        &self,
        name: &str,
        mount_path: &str,
        local_path: &str,
        _read_only: bool,
    ) -> Result<CloudStorage, String> {
        let mount_path = normalize_path(mount_path);
        let addition = json!({
            "root_folder_path": local_path,
            "mkdir_perm": "777",
        })
        .to_string();
        let payload = json!({
            "mount_path": mount_path,
            "order": 0,
            "driver": "Local",
            "cache_expiration": 30,
            "status": "work",
            "addition": addition,
            "remark": name,
            "disabled": false,
            "order_by": "name",
            "order_direction": "asc",
            "extract_folder": "",
            "webdav_policy": "native_proxy",
            "enable_sign": false,
        });
        let data = self
            .authorized_request(
                reqwest::Method::POST,
                "/api/admin/storage/create",
                Some(&payload),
            )
            .await?;
        let id = match data.get("id") {
            Some(Value::Number(number)) => number.to_string(),
            Some(Value::String(text)) => text.clone(),
            _ => String::new(),
        };
        Ok(CloudStorage {
            id,
            mount_path,
            driver: "Local".to_string(),
            status: "work".to_string(),
            order: 0,
            remark: name.to_string(),
            disabled: false,
            total_space: 0,
            used_space: 0,
            error: None,
            raw: json!({}),
        })
    }

    /// 尽力读取 `/api/public/settings` 里的 version 字段（拿不到就返回 None）。
    pub async fn fetch_version(&self) -> Option<String> {
        let (status, parsed) = self
            .send_raw(reqwest::Method::GET, "/api/public/settings", None, None)
            .await
            .ok()?;
        if status != 200 {
            return None;
        }
        let json = parsed?;
        let data = json.get("data")?;
        data.get("version")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|version| !version.is_empty())
            .map(str::to_string)
    }
}

// ---------------------------------------------------------------------------
// 4) config.json 合并（纯函数 + 落盘）
// ---------------------------------------------------------------------------

fn ensure_json_object_child<'a>(
    obj: &'a mut serde_json::Map<String, Value>,
    key: &str,
) -> &'a mut serde_json::Map<String, Value> {
    let needs_reset = !matches!(obj.get(key), Some(Value::Object(_)));
    if needs_reset {
        obj.insert(key.to_string(), Value::Object(serde_json::Map::new()));
    }
    match obj.get_mut(key) {
        Some(Value::Object(map)) => map,
        _ => unreachable!("child object inserted above"),
    }
}

/// 合并已有 OpenList `config.json`：保留所有其它字段，强制：
/// - `scheme.address = "127.0.0.1"`
/// - `scheme.port = port`、`scheme.http_port = port`（兼容旧版与 v4.2.10）
/// - `scheme.https_port = -1`、`scheme.force_https = false`
/// - `tls.enable = false`
pub fn build_openlist_config(existing: Option<&str>, port: u16) -> Result<Value, String> {
    let mut root = match existing.map(str::trim).filter(|raw| !raw.is_empty()) {
        Some(raw) => {
            let parsed: Value = serde_json::from_str(raw)
                .map_err(|e| format!("E_OPENLIST_CONFIG: 现有 config.json 解析失败: {e}"))?;
            match parsed {
                Value::Object(map) => Value::Object(map),
                _ => return Err("E_OPENLIST_CONFIG: config.json 顶层必须是 JSON 对象".to_string()),
            }
        }
        None => Value::Object(serde_json::Map::new()),
    };
    let obj = match root.as_object_mut() {
        Some(map) => map,
        None => return Err("E_OPENLIST_CONFIG: config.json 顶层必须是 JSON 对象".to_string()),
    };
    {
        let scheme = ensure_json_object_child(obj, "scheme");
        scheme.insert("address".to_string(), json!("127.0.0.1"));
        scheme.insert("port".to_string(), json!(port));
        scheme.insert("http_port".to_string(), json!(port));
        scheme.insert("https_port".to_string(), json!(-1));
        scheme.insert("force_https".to_string(), json!(false));
    }
    {
        let tls = ensure_json_object_child(obj, "tls");
        tls.insert("enable".to_string(), json!(false));
    }
    Ok(root)
}

fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("E_IO: 创建目录 {} 失败: {e}", parent.display()))?;
    }
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("file");
    let tmp = path.with_file_name(format!("{name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    fs::write(&tmp, bytes).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("E_IO: 写入 {} 失败: {e}", tmp.display())
    })?;
    match fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(first) => {
            // Windows 上目标存在时 rename 可能失败，删掉旧文件再试一次。
            let _ = fs::remove_file(path);
            fs::rename(&tmp, path).map_err(|e| {
                let _ = fs::remove_file(&tmp);
                format!("E_IO: 替换 {} 失败: {e}（首次: {first}）", path.display())
            })
        }
    }
}

/// `<dataDir>/openlist`：OpenList 的数据目录（数据库、日志、config.json 都在这里）。
pub fn openlist_data_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("openlist")
}

/// `<dataDir>/openlist/config.json`。
pub fn openlist_config_path(data_dir: &Path) -> PathBuf {
    openlist_data_dir(data_dir).join("config.json")
}

/// `<dataDir>/secrets/openlist.dpapi`。
pub fn admin_secret_path(data_dir: &Path) -> PathBuf {
    data_dir.join("secrets").join(OPENLIST_SECRET_FILE)
}

/// 读取已有 config.json（如有）→ 合并受管字段 → 原子写回 `<dataDir>/openlist/config.json`。
pub fn write_openlist_config(data_dir: &Path, port: u16) -> Result<PathBuf, String> {
    let path = openlist_config_path(data_dir);
    let existing = match fs::read_to_string(&path) {
        Ok(raw) => Some(raw),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => {
            return Err(format!(
                "E_OPENLIST_CONFIG: 读取 {} 失败: {e}",
                path.display()
            ))
        }
    };
    let merged = build_openlist_config(existing.as_deref(), port)?;
    let body = serde_json::to_string_pretty(&merged)
        .map_err(|e| format!("E_OPENLIST_CONFIG: 序列化 config.json 失败: {e}"))?;
    write_bytes_atomic(&path, body.as_bytes())?;
    Ok(path)
}

// ---------------------------------------------------------------------------
// 5) Extra CLI Args 过滤（只允许追加非受管参数）
// ---------------------------------------------------------------------------

/// 允许用户追加的 OpenList 参数里，禁止覆盖受管值或改变监听/安全边界的 flag 名。
const DANGEROUS_OPENLIST_FLAGS: &[&str] = &[
    "data",
    "data-dir",
    "datadir",
    "config",
    "config-path",
    "port",
    "http-port",
    "https-port",
    "host",
    "hostname",
    "addr",
    "address",
    "listen",
    "bind",
    "scheme",
    "tls",
    "cert-file",
    "key-file",
    "unix-file",
    "force-https",
    "webdav",
    "dav",
    "force-bin-dir",
    "no-prefix",
    "d",
];

fn flag_name_of(token: &str) -> Option<&str> {
    if !token.starts_with('-') || token == "-" || token == "--" {
        return None;
    }
    let trimmed = token.trim_start_matches('-');
    let name = trimmed.split('=').next().unwrap_or("");
    if name.is_empty() {
        None
    } else {
        Some(name)
    }
}

fn is_dangerous_openlist_flag(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    DANGEROUS_OPENLIST_FLAGS
        .iter()
        .any(|dangerous| *dangerous == lower)
}

/// 过滤已词法化的 argv：危险 flag（含 `--flag=value` 与 `--flag value` 两种形式）及其值整组丢弃。
pub fn filter_safe_extra_args(args: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut skip_value = false;
    for arg in args {
        if skip_value {
            skip_value = false;
            // 危险 flag 后面紧跟的是另一个 flag：不吞掉它，继续按 flag 判断。
            if !arg.trim_start().starts_with('-') {
                continue;
            }
        }
        let token = arg.trim();
        if token.is_empty() || token == "--" {
            continue;
        }
        if let Some(name) = flag_name_of(token) {
            if is_dangerous_openlist_flag(name) {
                if !token.contains('=') {
                    skip_value = true;
                }
                continue;
            }
            out.push(arg.clone());
        } else {
            out.push(arg.clone());
        }
    }
    out
}

/// 使用 `crate::proxy::parse_extra_cli_args`（不经过 shell，fail-closed）后再做危险参数过滤。
pub fn openlist_extra_cli_args(raw: &str) -> Vec<String> {
    let parsed = crate::proxy::parse_extra_cli_args(raw);
    filter_safe_extra_args(&parsed)
}

// ---------------------------------------------------------------------------
// 6) 管理员密码：DPAPI 密文 + 首次 CLI 初始化
// ---------------------------------------------------------------------------

/// 生成高熵随机密码（两次 uuid v4 拼接 = 64 位十六进制，约 256 bit 熵），无 shell 特殊字符。
pub fn generate_admin_password() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn save_admin_password(data_dir: &Path, password: &str) -> Result<(), String> {
    let blob =
        crate::campus_auth::dpapi_protect(password.as_bytes(), Some(OPENLIST_DPAPI_ENTROPY))?;
    write_bytes_atomic(&admin_secret_path(data_dir), &blob)
}

/// 读取并解密已保存的管理员密码（只给内部登录用，绝不写日志 / 事件）。
pub fn read_admin_password(data_dir: &Path) -> Result<String, String> {
    let path = admin_secret_path(data_dir);
    let blob = fs::read(&path)
        .map_err(|e| format!("E_OPENLIST_SECRET_READ: 读取管理员密码密文失败: {e}"))?;
    if blob.is_empty() {
        return Err("E_OPENLIST_SECRET_DECODE: 管理员密码密文为空".to_string());
    }
    let plain = crate::campus_auth::dpapi_unprotect(&blob, Some(OPENLIST_DPAPI_ENTROPY))?;
    let password = String::from_utf8(plain)
        .map_err(|_| "E_OPENLIST_SECRET_DECODE: 管理员密码密文不是有效 UTF-8".to_string())?;
    if password.is_empty() {
        return Err("E_OPENLIST_SECRET_DECODE: 管理员密码为空".to_string());
    }
    Ok(password)
}

/// 去掉终端 ANSI 控制序列（CSI / OSC）与 CR，供成功判定与日志输出使用。
fn strip_ansi_escapes(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    // CSI：吞到 0x40..=0x7e 的终止字节。
                    while let Some(c) = chars.next() {
                        if ('\u{40}'..='\u{7e}').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    // OSC：吞到 BEL 或 ST（ESC \）。
                    while let Some(c) = chars.next() {
                        if c == '\u{07}' {
                            break;
                        }
                        if c == '\u{1b}' {
                            if chars.peek() == Some(&'\\') {
                                chars.next();
                            }
                            break;
                        }
                    }
                }
                _ => {
                    chars.next();
                }
            }
            continue;
        }
        if ch != '\r' {
            out.push(ch);
        }
    }
    out
}

/// OpenList admin set 的致命 / 用法关键字（小写比较）。
/// v4.2.10 的 `setAdminPassword` 会吞错并仍返回 0，因此不能只看退出码。
const ADMIN_SET_FATAL_MARKERS: &[&str] = &[
    "fata",
    "erro",
    "fatal",
    "panic",
    "usage:",
    "usage of",
    "unknown flag",
    "unknown command",
    "error:",
];

/// 纯函数：退出码为 0 且清理 ANSI 后的合并输出不含致命 / 用法关键字即视为“无明确失败”。
/// 密码是否真正生效由后续登录 / 401 自愈验证，这里不再匹配固定成功文案。
fn admin_set_output_looks_success(exit_ok: bool, output: &str) -> bool {
    if !exit_ok {
        return false;
    }
    let cleaned = strip_ansi_escapes(output).to_ascii_lowercase();
    !ADMIN_SET_FATAL_MARKERS
        .iter()
        .any(|marker| cleaned.contains(marker))
}

fn truncate_tail(text: &str, max_chars: usize) -> String {
    let mut chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return text.to_string();
    }
    let tail: String = chars
        .split_off(chars.len() - max_chars)
        .into_iter()
        .collect();
    format!("…{tail}")
}

/// 清洗 admin set 输出：先清 ANSI，再剔除密码行 / 密码明文。
/// OpenList CLI 会把新密码打印到 stdout，任何日志 / 错误 / 前端消息都不得包含它。
fn sanitize_admin_output(text: &str, password: &str) -> String {
    let cleaned = strip_ansi_escapes(text);
    let mut kept = Vec::new();
    for line in cleaned.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("password") || (!password.is_empty() && trimmed.contains(password)) {
            continue;
        }
        kept.push(trimmed.to_string());
    }
    let joined = kept.join(" | ");
    truncate_tail(&joined, 600)
}

/// 失败时返回精简诊断摘要（已去除密码行 / 密码明文）。
fn evaluate_admin_set_output(
    exit_code: Option<i32>,
    stdout: &str,
    stderr: &str,
    password: &str,
) -> Result<(), String> {
    let merged = format!("{stdout}\n{stderr}");
    if admin_set_output_looks_success(exit_code == Some(0), &merged) {
        return Ok(());
    }
    let safe_stderr = sanitize_admin_output(stderr, password);
    let safe_stdout = sanitize_admin_output(stdout, password);
    let mut parts = Vec::new();
    if !safe_stdout.is_empty() {
        parts.push(format!("stdout: {safe_stdout}"));
    }
    if !safe_stderr.is_empty() {
        parts.push(format!("stderr: {safe_stderr}"));
    }
    let summary = if parts.is_empty() {
        "无输出".to_string()
    } else {
        parts.join(" | ")
    };
    Err(format!(
        "E_OPENLIST_ADMIN_SET: admin set 判定失败（exit={exit_code:?}）: {summary}"
    ))
}

fn log_admin_set_failure(app: Option<&AppHandle>, detail: &str) {
    match app {
        Some(app) => {
            crate::logger::log_with_app(app, "ERROR", "cloud_drive", detail);
        }
        None => crate::logger::log_error("cloud_drive", detail),
    }
}

/// 运行 `<binary> --data <dataDir>/openlist admin set <pwd>`：无 shell、CREATE_NO_WINDOW，最多 15 秒。
/// 与 server 使用完全相同的绝对 `--data <dataDir>/openlist`，并把 cwd 固定到该目录。
/// stdout/stderr 由后台线程读取后做判定；失败时把 exit code + 清理 ANSI 后的输出写入统一日志，
/// 密码行 / 密码明文始终脱敏。
fn run_admin_set(
    binary: &Path,
    data_dir: &Path,
    password: &str,
    app: Option<&AppHandle>,
) -> Result<(), String> {
    let openlist_dir = openlist_data_dir(data_dir);
    fs::create_dir_all(&openlist_dir)
        .map_err(|e| format!("E_OPENLIST_ADMIN_SET: 创建 OpenList 数据目录失败: {e}"))?;
    let mut command = Command::new(binary);
    command
        .current_dir(&openlist_dir)
        .arg("--data")
        .arg(&openlist_dir)
        .arg("admin")
        .arg("set")
        .arg(password)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => {
            let detail = format!("OpenList admin set 启动失败: {e}");
            log_admin_set_failure(app, &detail);
            return Err(format!("E_OPENLIST_ADMIN_SET: 启动 admin set 失败: {e}"));
        }
    };
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let mut stdout_reader = stdout_pipe.map(|mut pipe| {
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = pipe.read_to_string(&mut text);
            text
        })
    });
    let mut stderr_reader = stderr_pipe.map(|mut pipe| {
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = pipe.read_to_string(&mut text);
            text
        })
    });
    let mut read_outputs = || {
        let stdout = stdout_reader
            .take()
            .and_then(|handle| handle.join().ok())
            .unwrap_or_default();
        let stderr = stderr_reader
            .take()
            .and_then(|handle| handle.join().ok())
            .unwrap_or_default();
        (stdout, stderr)
    };
    let deadline = Instant::now() + Duration::from_secs(OPENLIST_ADMIN_SET_TIMEOUT_SECS);
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code(),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = read_outputs();
                    log_admin_set_failure(
                        app,
                        &format!(
                            "OpenList admin set 超时（{} 秒），进程已终止",
                            OPENLIST_ADMIN_SET_TIMEOUT_SECS
                        ),
                    );
                    return Err(format!(
                        "E_OPENLIST_ADMIN_SET: admin set 超时（{} 秒）",
                        OPENLIST_ADMIN_SET_TIMEOUT_SECS
                    ));
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = read_outputs();
                log_admin_set_failure(app, &format!("OpenList admin set 等待失败: {e}"));
                return Err(format!("E_OPENLIST_ADMIN_SET: 等待 admin set 失败: {e}"));
            }
        }
    };
    let (stdout, stderr) = read_outputs();
    let merged = format!("{stdout}\n{stderr}");
    if admin_set_output_looks_success(exit_code == Some(0), &merged) {
        return Ok(());
    }
    let safe_stdout = sanitize_admin_output(&stdout, password);
    let safe_stderr = sanitize_admin_output(&stderr, password);
    log_admin_set_failure(
        app,
        &format!(
            "OpenList admin set 失败 exit={exit_code:?} stdout:{} stderr:{}",
            if safe_stdout.is_empty() {
                "<空>"
            } else {
                &safe_stdout
            },
            if safe_stderr.is_empty() {
                "<空>"
            } else {
                &safe_stderr
            }
        ),
    );
    evaluate_admin_set_output(exit_code, &stdout, &stderr, password)
}

/// 读取（或首次生成并保存）OpenList 管理员密码。
///
/// - 密文已存在：DPAPI 解密后返回，不调用 CLI；
/// - 密文不存在：生成高熵随机密码 → `<binary> --data <dir> admin set <pwd>` 预写入
///   （明确失败返回 E_OPENLIST_ADMIN_SET）→ DPAPI 加密写入
///   `<dataDir>/secrets/openlist.dpapi` → 服务就绪后再由安装向导接口兜底创建 admin。
///   密码明文只在内存中使用，绝不写日志 / 事件 / 前端快照。
pub fn ensure_admin_password(
    data_dir: &Path,
    binary: &Path,
    app: Option<&AppHandle>,
) -> Result<String, String> {
    let path = admin_secret_path(data_dir);
    if path.is_file() {
        return read_admin_password(data_dir);
    }
    let password = generate_admin_password();
    run_admin_set(binary, data_dir, &password, app)?;
    crate::logger::log_info(CLOUD_LOG_MODULE, "OpenList 管理员密码已通过 CLI 初始化");
    save_admin_password(data_dir, &password)?;
    Ok(password)
}

// ---------------------------------------------------------------------------
// 7) 运行态与派生状态
// ---------------------------------------------------------------------------

pub struct CloudRuntime {
    pub state: CloudDriveState,
    pub client: Option<OpenListClient>,
    pub base_dir: Option<PathBuf>,
}

impl Default for CloudRuntime {
    fn default() -> Self {
        Self {
            state: CloudDriveState::default(),
            client: None,
            base_dir: None,
        }
    }
}

static CLOUD_RUNTIME: OnceLock<Mutex<CloudRuntime>> = OnceLock::new();

fn runtime_lock() -> MutexGuard<'static, CloudRuntime> {
    CLOUD_RUNTIME
        .get_or_init(|| Mutex::new(CloudRuntime::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

fn log_cloud(app: Option<&AppHandle>, level: &str, message: &str) {
    match app {
        Some(app) => {
            crate::logger::log_with_app(app, level, CLOUD_LOG_MODULE, message);
        }
        None => match level {
            "WARN" => crate::logger::log_warn(CLOUD_LOG_MODULE, message),
            "ERROR" => crate::logger::log_error(CLOUD_LOG_MODULE, message),
            _ => crate::logger::log_info(CLOUD_LOG_MODULE, message),
        },
    }
}

fn emit_status(app: Option<&AppHandle>, state: &CloudDriveState) {
    if let Some(app) = app {
        let _ = app.emit(CLOUD_STATUS_EVENT, state);
    }
}

fn configured_plugin_enabled(config: &AppConfig) -> bool {
    config
        .plugin_states
        .get(CLOUD_PLUGIN_ID)
        .map(|state| state.enabled)
        .unwrap_or(true)
}

/// 预装插件 `useful.cloud-drive` 的启用闸门：缺省视为启用，显式禁用返回 E_PLUGIN_DISABLED。
pub fn plugin_allows_cloud(config: &AppConfig) -> Result<(), String> {
    if configured_plugin_enabled(config) {
        Ok(())
    } else {
        Err("E_PLUGIN_DISABLED: 插件 useful.cloud-drive 已禁用，请到插件中心启用后再试".to_string())
    }
}

/// 结合当前 AppConfig 与运行态组装对外状态（纯函数，便于测试）。
fn assemble_state(
    config: &AppConfig,
    base_dir: &Path,
    runtime: &CloudRuntime,
    pre_resolved: Option<&ResolvedComponent>,
) -> CloudDriveState {
    let resolved_owned = if pre_resolved.is_none() {
        Some(resolve_component_binary(OPENLIST_COMPONENT_ID, config))
    } else {
        None
    };
    let resolved = pre_resolved
        .or(resolved_owned.as_ref())
        .expect("resolved component is available");
    let open_cfg = &config.engine_settings.openlist;
    let running = runtime.state.running;
    let port = if running {
        runtime.state.port
    } else {
        open_cfg.listen_port
    };
    let webdav_path = normalize_webdav_path(&open_cfg.webdav_path);
    let webdav_enabled = open_cfg.webdav_enabled;
    let webdav_url = if webdav_enabled {
        Some(format!("http://127.0.0.1:{port}{webdav_path}"))
    } else {
        None
    };
    let admin_initialized =
        open_cfg.admin_password_initialized || admin_secret_path(base_dir).is_file();
    CloudDriveState {
        plugin_enabled: configured_plugin_enabled(config),
        installed: resolved.installed,
        running,
        pid: if running { runtime.state.pid } else { None },
        port,
        listen_url: format!("http://127.0.0.1:{port}"),
        // 安全边界：OpenList 始终只由本模块绑定 127.0.0.1，即使配置里写了 allowLan 也不生效。
        allow_lan: false,
        webdav_enabled,
        webdav_url,
        webdav_path,
        admin_initialized,
        version: runtime
            .state
            .version
            .clone()
            .or_else(|| resolved.version.clone()),
        data_dir: openlist_data_dir(base_dir).to_string_lossy().into_owned(),
        last_error: runtime.state.last_error.clone(),
    }
}

fn webdav_status_from(config: &AppConfig, runtime: &CloudRuntime) -> WebDavStatus {
    let open_cfg = &config.engine_settings.openlist;
    let running = runtime.state.running;
    let port = if running {
        runtime.state.port
    } else {
        open_cfg.listen_port
    };
    let path = normalize_webdav_path(&open_cfg.webdav_path);
    let enabled = open_cfg.webdav_enabled;
    WebDavStatus {
        enabled,
        running,
        url: if enabled {
            Some(format!("http://127.0.0.1:{port}{path}"))
        } else {
            None
        },
        path,
        port,
    }
}

fn running_client() -> Result<OpenListClient, String> {
    let runtime = runtime_lock();
    if !runtime.state.running {
        return Err("E_OPENLIST_NOT_RUNNING: OpenList 未运行，请先启动多网盘服务".to_string());
    }
    runtime.client.clone().ok_or_else(|| {
        "E_OPENLIST_NOT_RUNNING: OpenList 客户端尚未初始化，请重新启动多网盘服务".to_string()
    })
}

fn record_start_error(
    app: Option<&AppHandle>,
    config: &AppConfig,
    base_dir: &Path,
    resolved: &ResolvedComponent,
    message: &str,
) {
    let snapshot = {
        let mut runtime = runtime_lock();
        runtime.state.running = false;
        runtime.state.pid = None;
        runtime.state.version = resolved.version.clone();
        runtime.client = None;
        runtime.state.last_error = Some(message.to_string());
        let snapshot = assemble_state(config, base_dir, &runtime, Some(resolved));
        runtime.state = snapshot.clone();
        snapshot
    };
    emit_status(app, &snapshot);
    log_cloud(app, "WARN", message);
}

async fn wait_for_openlist_ready(client: &OpenListClient, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if client.ping().await {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

fn is_login_unauthorized(message: &str) -> bool {
    message.starts_with("E_OPENLIST_LOGIN_UNAUTHORIZED")
}

/// OpenList v4.2.10 不会再自动创建默认管理员：全新数据目录需要走安装向导接口
/// `POST /api/public/init/setup` 创建 admin。失败不在这里硬判死，交给后续登录 / 401 自愈做最终验证。
async fn ensure_admin_initialized(
    app: Option<&AppHandle>,
    client: &OpenListClient,
    password: &str,
) {
    match client.init_status().await {
        Ok(true) => {}
        Ok(false) => match client.init_setup(OPENLIST_USERNAME, password).await {
            Ok(()) => log_cloud(
                app,
                "INFO",
                "OpenList 首次初始化：管理员账号已通过安装接口创建",
            ),
            Err(e) => log_cloud(
                app,
                "WARN",
                &format!("OpenList 安装接口创建管理员失败（继续尝试登录）: {e}"),
            ),
        },
        Err(e) => log_cloud(
            app,
            "WARN",
            &format!("读取 OpenList 初始化状态失败（继续尝试登录）: {e}"),
        ),
    }
}

/// 首次登录：成功直接返回；遇到 401 时执行一次 `heal`（停进程 → admin set → 重启），
/// 等待服务重新就绪后再登录一次。返回自愈后新的 sidecar 状态（未自愈则为 None）。
async fn login_with_optional_heal<F, Fut>(
    app: Option<&AppHandle>,
    client: &OpenListClient,
    password: &str,
    heal: F,
) -> Result<Option<crate::sidecar::SidecarStatus>, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<crate::sidecar::SidecarStatus, String>>,
{
    match client.login(OPENLIST_USERNAME, password).await {
        Ok(_) => return Ok(None),
        Err(e) if !is_login_unauthorized(&e) => {
            return Err(format!(
                "E_OPENLIST_LOGIN: OpenList 已就绪但管理员登录验证失败: {e}"
            ));
        }
        Err(_) => {}
    }
    log_cloud(
        app,
        "WARN",
        "OpenList 首次登录返回 401，开始自动自愈：停止进程 → 重新 admin set → 重启服务",
    );
    let status = heal()
        .await
        .map_err(|e| format!("E_OPENLIST_LOGIN_SYNC: 首次登录 401，自愈失败: {e}"))?;
    if !wait_for_openlist_ready(client, Duration::from_millis(OPENLIST_READY_TIMEOUT_MS)).await {
        return Err(format!(
            "E_OPENLIST_LOGIN_SYNC: 首次登录 401，重新 admin set 后 OpenList 在 {} 秒内未重新就绪",
            OPENLIST_READY_TIMEOUT_MS / 1000
        ));
    }
    match client.login(OPENLIST_USERNAME, password).await {
        Ok(_) => {
            log_cloud(app, "INFO", "OpenList 401 自愈成功：管理员密码已重新同步");
            Ok(Some(status))
        }
        Err(e) => Err(format!(
            "E_OPENLIST_LOGIN_SYNC: 首次登录 401，重新 admin set 并重启后仍登录失败: {e}"
        )),
    }
}

// ---------------------------------------------------------------------------
// 8) 启动 / 停止 / 重启 内部实现
// ---------------------------------------------------------------------------

async fn start_inner(
    app: Option<&AppHandle>,
    app_state: Option<&AppState>,
    base_dir: &Path,
    config: &AppConfig,
    sm: &SidecarManager,
) -> Result<CloudDriveState, String> {
    if let Err(message) = plugin_allows_cloud(config) {
        log_cloud(app, "WARN", &message);
        return Err(message);
    }

    let resolved = resolve_component_binary(OPENLIST_COMPONENT_ID, config);
    let binary = match resolved
        .path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        Some(path) => PathBuf::from(path),
        None => {
            let message =
                "E_COMPONENT_MISSING: 未找到 OpenList 内核，请到组件管理下载 OpenList".to_string();
            record_start_error(app, config, base_dir, &resolved, &message);
            return Err(message);
        }
    };

    let port = config.engine_settings.openlist.listen_port;
    if port == 0 {
        let message =
            "E_PORT_IN_USE: 监听端口配置无效（0），请到引擎设置中修改监听端口".to_string();
        record_start_error(app, config, base_dir, &resolved, &message);
        return Err(message);
    }

    // 已在运行（且 sidecar 仍存活）：直接返回当前状态。
    {
        let mut runtime = runtime_lock();
        if runtime.state.running {
            let sidecar_alive = sm
                .list()
                .iter()
                .any(|entry| entry.name == OPENLIST_SIDECAR_NAME && entry.running);
            if sidecar_alive {
                return Ok(assemble_state(config, base_dir, &runtime, Some(&resolved)));
            }
            runtime.state.running = false;
            runtime.state.pid = None;
            runtime.client = None;
        }
    }

    let openlist_dir = openlist_data_dir(base_dir);
    if let Err(e) = fs::create_dir_all(&openlist_dir) {
        let message = format!(
            "E_IO: 创建 OpenList 数据目录 {} 失败: {e}",
            openlist_dir.display()
        );
        record_start_error(app, config, base_dir, &resolved, &message);
        return Err(message);
    }

    // 端口占用检测：仅探测回环地址，探测用 listener 立即释放。
    match std::net::TcpListener::bind(("127.0.0.1", port)) {
        Ok(listener) => drop(listener),
        Err(e) => {
            let message = format!("E_PORT_IN_USE: 端口 {port} 已被占用，无法启动 OpenList（{e}）");
            record_start_error(app, config, base_dir, &resolved, &message);
            return Err(message);
        }
    }

    if let Err(message) = write_openlist_config(base_dir, port) {
        record_start_error(app, config, base_dir, &resolved, &message);
        return Err(message);
    }

    // 管理员密码（DPAPI 读取或首次生成 + CLI 初始化）；明文绝不进入日志/事件/错误消息。
    let admin_password = {
        let base_for_admin = base_dir.to_path_buf();
        let binary_for_admin = binary.clone();
        let app_for_admin = app.cloned();
        match tokio::task::spawn_blocking(move || {
            ensure_admin_password(&base_for_admin, &binary_for_admin, app_for_admin.as_ref())
        })
        .await
        {
            Ok(Ok(password)) => password,
            Ok(Err(e)) => {
                let message = format!("E_OPENLIST_ADMIN: 读取/初始化 OpenList 管理员密码失败: {e}");
                record_start_error(app, config, base_dir, &resolved, &message);
                return Err(message);
            }
            Err(e) => {
                let message = format!("E_OPENLIST_ADMIN: 管理员密码初始化任务失败: {e}");
                record_start_error(app, config, base_dir, &resolved, &message);
                return Err(message);
            }
        }
    };

    // 首次初始化后持久化 adminPasswordInitialized=true（不保存任何密码材料）。
    if let Some(state) = app_state {
        let mut guard = state.config.lock().unwrap_or_else(|e| e.into_inner());
        if !guard.engine_settings.openlist.admin_password_initialized {
            guard.engine_settings.openlist.admin_password_initialized = true;
            let snapshot_config = guard.clone();
            drop(guard);
            if let Err(e) = state.save(&snapshot_config) {
                log_cloud(
                    app,
                    "WARN",
                    &format!("持久化 adminPasswordInitialized 标记失败: {e}"),
                );
            }
        }
    }

    // 固定参数：server --data <dataDir>/openlist；额外参数先词法化再过滤危险 flag。
    let mut args: Vec<String> = vec![
        "server".to_string(),
        "--data".to_string(),
        openlist_dir.to_string_lossy().into_owned(),
    ];
    if let Some(advanced) = config.engine_advanced.get(OPENLIST_COMPONENT_ID) {
        args.extend(openlist_extra_cli_args(&advanced.extra_args));
    }

    let _ = sm.stop(OPENLIST_SIDECAR_NAME);
    let spawn_result = match app {
        Some(handle) => sm.spawn_with_logging(
            OPENLIST_SIDECAR_NAME,
            &binary,
            &args,
            Some(port),
            handle.clone(),
            CLOUD_LOG_MODULE,
        ),
        None => sm.spawn(OPENLIST_SIDECAR_NAME, &binary, &args, Some(port)),
    };
    let mut status = match spawn_result {
        Ok(status) => status,
        Err(e) => {
            let message = format!("E_SIDECAR_START: 启动 OpenList 失败: {e}");
            record_start_error(app, config, base_dir, &resolved, &message);
            return Err(message);
        }
    };

    {
        let mut runtime = runtime_lock();
        runtime.base_dir = Some(base_dir.to_path_buf());
        runtime.state.running = true;
        runtime.state.pid = status.pid;
        runtime.state.port = port;
        runtime.state.version = resolved.version.clone();
        runtime.state.last_error = None;
        runtime.client = None;
    }

    let client = OpenListClient::new(port);
    if !wait_for_openlist_ready(&client, Duration::from_millis(OPENLIST_READY_TIMEOUT_MS)).await {
        let _ = sm.stop(OPENLIST_SIDECAR_NAME);
        let message = format!(
            "E_OPENLIST_TIMEOUT: OpenList 在 {} 秒内未在 127.0.0.1:{port} 就绪",
            OPENLIST_READY_TIMEOUT_MS / 1000
        );
        record_start_error(app, config, base_dir, &resolved, &message);
        return Err(message);
    }

    // v4.2.10 全新数据目录没有 admin 用户，先走安装向导接口；已有 admin 时该调用只读状态。
    ensure_admin_initialized(app, &client, &admin_password).await;

    let heal_result = login_with_optional_heal(app, &client, &admin_password, || async {
        // 1) 停掉旧 sidecar（404 / not running 视为已停止）
        if let Err(e) = sm.stop(OPENLIST_SIDECAR_NAME) {
            if !e.contains("not running") {
                return Err(format!("停止旧 OpenList 进程失败: {e}"));
            }
        }
        // 给 Windows 一点时间释放端口与数据库文件句柄。
        tokio::time::sleep(Duration::from_millis(300)).await;
        // 2) 用 DPAPI 中保存的同一密码重新执行 admin set（与 server 相同的 --data 目录 / cwd）。
        let admin_data_dir = base_dir.to_path_buf();
        let admin_binary = binary.clone();
        let admin_password = admin_password.clone();
        let admin_app = app.cloned();
        match tokio::task::spawn_blocking(move || {
            run_admin_set(
                &admin_binary,
                &admin_data_dir,
                &admin_password,
                admin_app.as_ref(),
            )
        })
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(e)) => return Err(format!("重新执行 admin set 失败: {e}")),
            Err(e) => return Err(format!("重新执行 admin set 任务失败: {e}")),
        }
        // 3) 用完全相同的数据目录参数重启 server。
        let restarted = match app {
            Some(handle) => sm.spawn_with_logging(
                OPENLIST_SIDECAR_NAME,
                &binary,
                &args,
                Some(port),
                handle.clone(),
                CLOUD_LOG_MODULE,
            ),
            None => sm.spawn(OPENLIST_SIDECAR_NAME, &binary, &args, Some(port)),
        };
        restarted.map_err(|e| format!("重启 OpenList 失败: {e}"))
    })
    .await;
    match heal_result {
        Ok(Some(healed_status)) => status = healed_status,
        Ok(None) => {}
        Err(message) => {
            let _ = sm.stop(OPENLIST_SIDECAR_NAME);
            record_start_error(app, config, base_dir, &resolved, &message);
            return Err(message);
        }
    }
    drop(admin_password);

    let detected_version = client.fetch_version().await;
    let snapshot = {
        let mut runtime = runtime_lock();
        runtime.client = Some(client);
        runtime.state.running = true;
        runtime.state.pid = status.pid;
        runtime.state.port = port;
        runtime.state.version = detected_version.or_else(|| resolved.version.clone());
        runtime.state.last_error = None;
        let snapshot = assemble_state(config, base_dir, &runtime, Some(&resolved));
        runtime.state = snapshot.clone();
        snapshot
    };
    emit_status(app, &snapshot);
    log_cloud(
        app,
        "INFO",
        &format!(
            "OpenList 已启动 pid={:?} 监听={}（仅 127.0.0.1）",
            snapshot.pid, snapshot.listen_url
        ),
    );
    Ok(snapshot)
}

fn perform_stop(sm: Option<&SidecarManager>) -> Result<(), String> {
    if let Some(sm) = sm {
        if let Err(e) = sm.stop(OPENLIST_SIDECAR_NAME) {
            if !e.contains("not running") {
                return Err(format!("E_SIDECAR_STOP: 停止 OpenList 失败: {e}"));
            }
        }
    }
    Ok(())
}

fn stop_and_emit(
    app: Option<&AppHandle>,
    config: &AppConfig,
    base_dir: &Path,
    sm: Option<&SidecarManager>,
) -> Result<CloudDriveState, String> {
    let stop_result = perform_stop(sm);
    let snapshot = {
        let mut runtime = runtime_lock();
        runtime.state.running = false;
        runtime.state.pid = None;
        runtime.client = None;
        runtime.state.last_error = stop_result.as_ref().err().cloned();
        let snapshot = assemble_state(config, base_dir, &runtime, None);
        runtime.state = snapshot.clone();
        snapshot
    };
    emit_status(app, &snapshot);
    match stop_result {
        Ok(()) => {
            log_cloud(app, "INFO", "OpenList 已停止");
            Ok(snapshot)
        }
        Err(message) => {
            log_cloud(app, "WARN", &message);
            Err(message)
        }
    }
}

// ---------------------------------------------------------------------------
// 9) 插件生命周期
// ---------------------------------------------------------------------------

fn emit_config_snapshot(app: &AppHandle, config: &AppConfig) {
    let base_dir = app
        .try_state::<AppState>()
        .map(|state| state.data_dir.clone())
        .or_else(|| runtime_lock().base_dir.clone())
        .unwrap_or_default();
    let snapshot = {
        let runtime = runtime_lock();
        assemble_state(config, &base_dir, &runtime, None)
    };
    emit_status(Some(app), &snapshot);
}

/// 配置变化钩子：
/// - 插件被禁用且 OpenList 正在运行 → 立即停止 sidecar 并 emit 状态；
/// - 运行中监听端口变化 → 记录需要重启（不中断当前连接）；
/// - WebDAV 等设置变化 → 重新 emit 派生状态，保证前端 / 托盘看到最新值。
pub fn on_config_changed(app: Option<&AppHandle>, config: &AppConfig) {
    if !configured_plugin_enabled(config) {
        let running = runtime_lock().state.running;
        if running {
            if let Some(app) = app {
                match app.try_state::<SidecarManager>() {
                    Some(sm) => {
                        let base_dir = app
                            .try_state::<AppState>()
                            .map(|state| state.data_dir.clone())
                            .or_else(|| runtime_lock().base_dir.clone())
                            .unwrap_or_default();
                        let sm_ref: &SidecarManager = &sm;
                        if let Err(err) = stop_and_emit(Some(app), config, &base_dir, Some(sm_ref))
                        {
                            log_cloud(
                                Some(app),
                                "WARN",
                                &format!("插件禁用后停止 OpenList 失败: {err}"),
                            );
                        }
                    }
                    None => {
                        let snapshot = {
                            let mut runtime = runtime_lock();
                            runtime.state.running = false;
                            runtime.state.pid = None;
                            runtime.client = None;
                            runtime.state.last_error = None;
                            let base_dir = runtime.base_dir.clone().unwrap_or_default();
                            let snapshot = assemble_state(config, &base_dir, &runtime, None);
                            runtime.state = snapshot.clone();
                            snapshot
                        };
                        emit_status(Some(app), &snapshot);
                    }
                }
            } else {
                log_cloud(
                    None,
                    "WARN",
                    "插件 useful.cloud-drive 已禁用，但缺少 AppHandle，无法停止 OpenList 进程",
                );
            }
        } else if let Some(app) = app {
            emit_config_snapshot(app, config);
        }
        return;
    }

    let port_changed = {
        let runtime = runtime_lock();
        if runtime.state.running {
            let configured_port = config.engine_settings.openlist.listen_port;
            if configured_port != runtime.state.port {
                Some((runtime.state.port, configured_port))
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some((active_port, configured_port)) = port_changed {
        log_cloud(
            app,
            "WARN",
            &format!(
                "OpenList 正在端口 {active_port} 运行，配置监听端口已变更为 {configured_port}；重启多网盘服务后生效"
            ),
        );
    }
    if let Some(app) = app {
        emit_config_snapshot(app, config);
    }
}

/// 应用退出时停止 OpenList sidecar（幂等）。
pub fn shutdown(app: &AppHandle) {
    let was_running = runtime_lock().state.running;
    let sm = app.try_state::<SidecarManager>();
    let sm_ref: Option<&SidecarManager> = sm.as_deref();
    if !was_running {
        let _ = perform_stop(sm_ref);
        return;
    }
    let base_dir = app
        .try_state::<AppState>()
        .map(|state| state.data_dir.clone())
        .or_else(|| runtime_lock().base_dir.clone())
        .unwrap_or_default();
    let config = app
        .try_state::<AppState>()
        .map(|state| {
            state
                .config
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        })
        .unwrap_or_default();
    if let Err(err) = stop_and_emit(Some(app), &config, &base_dir, sm_ref) {
        log_cloud(
            Some(app),
            "WARN",
            &format!("退出时停止 OpenList 异常: {err}"),
        );
    }
}

// ---------------------------------------------------------------------------
// 10) Tauri 命令
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn cloud_drive_get_state(state: State<'_, AppState>) -> CloudDriveState {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let runtime = runtime_lock();
    assemble_state(&config, &state.data_dir, &runtime, None)
}

#[tauri::command]
pub async fn cloud_drive_start(
    app: AppHandle,
    state: State<'_, AppState>,
    sm: State<'_, SidecarManager>,
) -> Result<CloudDriveState, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let base_dir = state.data_dir.clone();
    let state_ref: &AppState = &state;
    let sm_ref: &SidecarManager = &sm;
    start_inner(Some(&app), Some(state_ref), &base_dir, &config, sm_ref).await
}

#[tauri::command]
pub fn cloud_drive_stop(
    app: AppHandle,
    state: State<'_, AppState>,
    sm: State<'_, SidecarManager>,
) -> Result<CloudDriveState, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let base_dir = state.data_dir.clone();
    let sm_ref: &SidecarManager = &sm;
    stop_and_emit(Some(&app), &config, &base_dir, Some(sm_ref))
}

#[tauri::command]
pub async fn cloud_drive_restart(
    app: AppHandle,
    state: State<'_, AppState>,
    sm: State<'_, SidecarManager>,
) -> Result<CloudDriveState, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let base_dir = state.data_dir.clone();
    let sm_ref: &SidecarManager = &sm;
    let was_running = runtime_lock().state.running
        || sm_ref
            .list()
            .iter()
            .any(|entry| entry.name == OPENLIST_SIDECAR_NAME && entry.running);
    if was_running {
        let _ = stop_and_emit(Some(&app), &config, &base_dir, Some(sm_ref));
    }
    let state_ref: &AppState = &state;
    start_inner(Some(&app), Some(state_ref), &base_dir, &config, sm_ref).await
}

#[tauri::command]
pub fn cloud_drive_set_webdav(
    app: AppHandle,
    state: State<'_, AppState>,
    sm: State<'_, SidecarManager>,
    enabled: bool,
) -> Result<CloudDriveState, String> {
    let _ = &sm;
    let config = {
        let mut guard = state.config.lock().unwrap_or_else(|e| e.into_inner());
        guard.engine_settings.openlist.webdav_enabled = enabled;
        let config = guard.clone();
        drop(guard);
        state
            .save(&config)
            .map_err(|e| format!("E_CONFIG_SAVE: 保存 WebDAV 开关失败: {e}"))?;
        config
    };
    let snapshot = {
        let mut runtime = runtime_lock();
        let snapshot = assemble_state(&config, &state.data_dir, &runtime, None);
        runtime.state = snapshot.clone();
        snapshot
    };
    emit_status(Some(&app), &snapshot);
    log_cloud(
        Some(&app),
        "INFO",
        &format!(
            "WebDAV 开关已{}（已持久化到 config.engineSettings.openlist.webdavEnabled；OpenList v4.2.10 无原生 /dav 关闭参数，仅影响状态与入口显示）",
            if enabled { "启用" } else { "停用" }
        ),
    );
    Ok(snapshot)
}

#[tauri::command]
pub async fn cloud_drive_list_mounts(
    state: State<'_, AppState>,
) -> Result<Vec<CloudStorage>, String> {
    let _ = &state;
    let client = running_client()?;
    client.list_storages().await
}

#[tauri::command]
pub async fn cloud_drive_list_dir(
    state: State<'_, AppState>,
    path: String,
    page: Option<u32>,
    per_page: Option<u32>,
    refresh: Option<bool>,
) -> Result<CloudListResult, String> {
    let _ = &state;
    let client = running_client()?;
    client
        .fs_list(
            &path,
            page.unwrap_or(1),
            per_page.unwrap_or(100),
            refresh.unwrap_or(false),
        )
        .await
}

#[tauri::command]
pub async fn cloud_drive_search(
    state: State<'_, AppState>,
    keyword: String,
    path: Option<String>,
    page: Option<u32>,
    per_page: Option<u32>,
) -> Result<CloudSearchResult, String> {
    let _ = &state;
    let keyword = keyword.trim().to_string();
    if keyword.is_empty() {
        return Err("E_INVALID_ARG: 搜索关键词不能为空".to_string());
    }
    let client = running_client()?;
    let parent = path.unwrap_or_else(|| "/".to_string());
    client
        .fs_search(&keyword, &parent, page.unwrap_or(1), per_page.unwrap_or(50))
        .await
}

#[tauri::command]
pub async fn cloud_drive_get_link(
    state: State<'_, AppState>,
    path: String,
) -> Result<CloudLinkResult, String> {
    let _ = &state;
    let client = running_client()?;
    client.fs_get(&path).await
}

#[tauri::command]
pub async fn cloud_drive_add_local_mount(
    state: State<'_, AppState>,
    name: String,
    mount_path: String,
    local_path: String,
    read_only: Option<bool>,
) -> Result<CloudStorage, String> {
    let _ = &state;
    let name = name.trim().to_string();
    let local_path = local_path.trim().to_string();
    if name.is_empty() {
        return Err("E_INVALID_ARG: 挂载名称不能为空".to_string());
    }
    if local_path.is_empty() {
        return Err("E_INVALID_ARG: 本地目录不能为空".to_string());
    }
    let mount_path = normalize_path(&mount_path);
    let client = running_client()?;
    client
        .add_local_storage(&name, &mount_path, &local_path, read_only.unwrap_or(false))
        .await
}

#[tauri::command]
pub fn cloud_drive_webdav_status(state: State<'_, AppState>) -> WebDavStatus {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let runtime = runtime_lock();
    webdav_status_from(&config, &runtime)
}

#[tauri::command]
pub async fn cloud_drive_driver_list(
    state: State<'_, AppState>,
) -> Result<Vec<OpenListDriverInfo>, String> {
    let _ = &state;
    running_client()?.driver_list().await
}

#[tauri::command]
pub async fn cloud_drive_storage_create(
    state: State<'_, AppState>,
    payload: Value,
) -> Result<Value, String> {
    let _ = &state;
    let body = normalize_storage_payload(&payload)?;
    running_client()?.storage_create(&body).await
}

#[tauri::command]
pub async fn cloud_drive_storage_update(
    state: State<'_, AppState>,
    id: String,
    payload: Value,
) -> Result<Value, String> {
    let _ = &state;
    let body = normalize_storage_payload(&payload)?;
    running_client()?.storage_update(&id, &body).await
}

#[tauri::command]
pub async fn cloud_drive_storage_set_enabled(
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<bool, String> {
    let _ = &state;
    running_client()?.storage_enable(&id, enabled).await?;
    Ok(true)
}

#[tauri::command]
pub async fn cloud_drive_storage_delete(
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    let _ = &state;
    running_client()?.storage_delete(&id).await?;
    Ok(true)
}

fn openlist_console_url(config: &AppConfig, runtime: &CloudRuntime) -> String {
    let port = if runtime.state.running {
        runtime.state.port
    } else {
        config.engine_settings.openlist.listen_port
    };
    format!("http://127.0.0.1:{port}")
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
            "E_OPEN_FAILED: ShellExecuteW 打开 OpenList 控制台失败（code {code}）"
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
        .map_err(|e| format!("E_OPEN_FAILED: 打开 OpenList 控制台失败: {e}"))
}

#[tauri::command]
pub fn cloud_drive_open_console(state: State<'_, AppState>) -> Result<bool, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let runtime = runtime_lock();
    let url = openlist_console_url(&config, &runtime);
    drop(runtime);
    launch_url_external(&url)?;
    crate::logger::log_info(
        CLOUD_LOG_MODULE,
        &format!("已在浏览器打开 OpenList 本地控制台 {url}"),
    );
    Ok(true)
}

// ---------------------------------------------------------------------------
// 11) 单元测试（全部基于临时目录 / loopback mock，不真实启动 OpenList）
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    // -------- loopback mock HTTP server --------

    #[derive(Clone, Debug)]
    struct MockRequest {
        method: String,
        path: String,
        headers: HashMap<String, String>,
        body: Vec<u8>,
    }

    impl MockRequest {
        fn header(&self, name: &str) -> Option<&str> {
            self.headers
                .get(&name.to_ascii_lowercase())
                .map(String::as_str)
        }

        fn json(&self) -> Value {
            serde_json::from_slice(&self.body).expect("mock request body must be JSON")
        }
    }

    struct MockResponse {
        status: u16,
        body: String,
        content_type: &'static str,
    }

    impl MockResponse {
        fn ok_json(value: Value) -> Self {
            Self {
                status: 200,
                body: value.to_string(),
                content_type: "application/json",
            }
        }

        fn raw(status: u16, body: &str) -> Self {
            Self {
                status,
                body: body.to_string(),
                content_type: "application/json",
            }
        }
    }

    struct MockServer {
        port: u16,
        requests: Arc<Mutex<Vec<MockRequest>>>,
        stop: Arc<AtomicBool>,
        join: Option<std::thread::JoinHandle<()>>,
    }

    impl MockServer {
        fn start<F>(handler: F) -> Self
        where
            F: Fn(&MockRequest) -> MockResponse + Send + Sync + 'static,
        {
            let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind loopback mock");
            listener
                .set_nonblocking(true)
                .expect("nonblocking accept for stop checks");
            let port = listener.local_addr().expect("mock addr").port();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let stop = Arc::new(AtomicBool::new(false));
            let handler = Arc::new(handler);
            let requests_thread = requests.clone();
            let stop_thread = stop.clone();
            let join = std::thread::spawn(move || {
                while !stop_thread.load(Ordering::SeqCst) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            // Windows 上 accept 出来的 socket 可能继承非阻塞模式，显式切回阻塞。
                            let _ = stream.set_nonblocking(false);
                            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                            let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                            if let Some(request) = read_mock_request(&stream) {
                                requests_thread
                                    .lock()
                                    .unwrap_or_else(|e| e.into_inner())
                                    .push(request.clone());
                                let response = handler(&request);
                                write_mock_response(stream, &response);
                            }
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            std::thread::sleep(Duration::from_millis(5));
                        }
                        Err(_) => break,
                    }
                }
            });
            Self {
                port,
                requests,
                stop,
                join: Some(join),
            }
        }

        fn base_url(&self) -> String {
            format!("http://127.0.0.1:{}", self.port)
        }

        fn client(&self) -> OpenListClient {
            OpenListClient::with_base_url(&self.base_url())
        }

        fn requests(&self) -> Vec<MockRequest> {
            self.requests
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        }

        fn requests_for(&self, path: &str) -> Vec<MockRequest> {
            self.requests()
                .into_iter()
                .filter(|request| request.path == path)
                .collect()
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

    fn find_header_end(buf: &[u8]) -> Option<usize> {
        buf.windows(4).position(|window| window == b"\r\n\r\n")
    }

    fn read_mock_request(mut stream: &TcpStream) -> Option<MockRequest> {
        let mut buf: Vec<u8> = Vec::new();
        let mut chunk = [0u8; 4096];
        let header_end = loop {
            let n = stream.read(&mut chunk).ok()?;
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&chunk[..n]);
            if let Some(pos) = find_header_end(&buf) {
                break pos + 4;
            }
            if buf.len() > 1024 * 1024 {
                return None;
            }
        };
        let head = String::from_utf8_lossy(&buf[..header_end - 4]).to_string();
        let mut lines = head.lines();
        let request_line = lines.next()?;
        let mut parts = request_line.split_whitespace();
        let method = parts.next()?.to_string();
        let path = parts.next()?.to_string();
        let mut headers = HashMap::new();
        for line in lines {
            if let Some((name, value)) = line.split_once(':') {
                headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
            }
        }
        let content_length = headers
            .get("content-length")
            .and_then(|value| value.parse::<usize>().ok())
            .unwrap_or(0);
        let mut body = buf[header_end..].to_vec();
        while body.len() < content_length {
            let n = stream.read(&mut chunk).ok()?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..n]);
        }
        body.truncate(content_length);
        Some(MockRequest {
            method,
            path,
            headers,
            body,
        })
    }

    fn write_mock_response(mut stream: TcpStream, response: &MockResponse) {
        let reason = match response.status {
            200 => "OK",
            401 => "Unauthorized",
            404 => "Not Found",
            502 => "Bad Gateway",
            _ => "Status",
        };
        let head = format!(
            "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            response.status,
            reason,
            response.content_type,
            response.body.as_bytes().len()
        );
        let _ = stream.write_all(head.as_bytes());
        let _ = stream.write_all(response.body.as_bytes());
        let _ = stream.flush();
        let _ = stream.shutdown(std::net::Shutdown::Both);
    }

    fn login_success_handler(request: &MockRequest, token: &str) -> MockResponse {
        let body = request.json();
        if body["username"] == OPENLIST_USERNAME && body["password"] == "good-password" {
            MockResponse::ok_json(json!({
                "code": 200,
                "message": "success",
                "data": {"token": token}
            }))
        } else {
            MockResponse::ok_json(json!({
                "code": 401,
                "message": "Invalid username or password",
                "data": null
            }))
        }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("useful-tool-cloud-{tag}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    // -------- 1) 数据模型序列化 --------

    #[test]
    fn models_serialize_with_camel_case_and_type_key() {
        let state = CloudDriveState {
            plugin_enabled: true,
            installed: true,
            running: true,
            pid: Some(4321),
            port: 5244,
            listen_url: "http://127.0.0.1:5244".into(),
            allow_lan: false,
            webdav_enabled: false,
            webdav_url: None,
            webdav_path: "/dav".into(),
            admin_initialized: true,
            version: Some("v4.2.10".into()),
            data_dir: "D:\\data\\openlist".into(),
            last_error: None,
        };
        let value = serde_json::to_value(&state).unwrap();
        for key in [
            "pluginEnabled",
            "installed",
            "running",
            "pid",
            "port",
            "listenUrl",
            "allowLan",
            "webdavEnabled",
            "webdavUrl",
            "webdavPath",
            "adminInitialized",
            "version",
            "dataDir",
            "lastError",
        ] {
            assert!(value.get(key).is_some(), "missing camelCase key {key}");
        }
        assert!(value.get("webdav_url").is_none());
        assert!(value["webdavUrl"].is_null());
        assert_eq!(value["listenUrl"], "http://127.0.0.1:5244");
        let back: CloudDriveState = serde_json::from_value(value).unwrap();
        assert_eq!(back, state);

        let storage = CloudStorage {
            id: "3".into(),
            mount_path: "/local".into(),
            driver: "Local".into(),
            status: "work".into(),
            order: 1,
            remark: "本地".into(),
            disabled: false,
            total_space: 1024,
            used_space: 256,
            error: None,
            raw: json!({"id": 3, "mount_path": "/local", "driver": "Local"}),
        };
        let storage_json = serde_json::to_value(&storage).unwrap();
        assert_eq!(storage_json["mountPath"], "/local");
        assert_eq!(storage_json["totalSpace"], 1024);
        assert_eq!(storage_json["usedSpace"], 256);
        assert!(storage_json["error"].is_null());
        assert_eq!(storage_json["raw"]["driver"], "Local");
        assert!(storage_json.get("mount_path").is_none());

        let link = CloudLinkResult {
            name: "a.txt".into(),
            raw_url: "http://127.0.0.1:5244/p/a.txt".into(),
            size: 3,
            is_dir: false,
            sign: Some("s".into()),
        };
        let link_json = serde_json::to_value(&link).unwrap();
        assert_eq!(link_json["rawUrl"], "http://127.0.0.1:5244/p/a.txt");
        assert_eq!(link_json["isDir"], false);
        assert_eq!(link_json["sign"], "s");

        let list = CloudListResult {
            content: vec![],
            total: 5,
            page: 1,
            per_page: 20,
            read_only: true,
            write: false,
            provider: "Local".into(),
        };
        let list_json = serde_json::to_value(&list).unwrap();
        assert_eq!(list_json["perPage"], 20);
        assert_eq!(list_json["readOnly"], true);
        assert_eq!(list_json["provider"], "Local");
        assert!(list_json.get("per_page").is_none());

        let dav = WebDavStatus {
            enabled: true,
            running: false,
            url: Some("http://127.0.0.1:5244/dav".into()),
            path: "/dav".into(),
            port: 5244,
        };
        let dav_json = serde_json::to_value(&dav).unwrap();
        assert_eq!(dav_json["enabled"], true);
        assert_eq!(dav_json["url"], "http://127.0.0.1:5244/dav");
        assert_eq!(dav_json["path"], "/dav");
        assert_eq!(dav_json["port"], 5244);
    }

    // -------- 2) 纯解析函数 --------

    #[test]
    fn parse_helpers_cover_storage_list_and_search_nodes() {
        let storage = parse_storage(&json!({
            "id": 3,
            "mount_path": "/local",
            "driver": "Local",
            "status": "work",
            "order": 2,
            "remark": "本机",
            "disabled": false,
            "mount_details": {"total_space": 1000, "used_space": 400, "free_space": 600}
        }));
        assert_eq!(storage.id, "3");
        assert_eq!(storage.mount_path, "/local");
        assert_eq!(storage.driver, "Local");
        assert_eq!(storage.status, "work");
        assert_eq!(storage.order, 2);
        assert_eq!(storage.remark, "本机");
        assert!(!storage.disabled);
        assert_eq!(storage.total_space, 1000);
        assert_eq!(storage.used_space, 400);
        assert!(storage.error.is_none());
        assert_eq!(storage.raw["mount_path"], "/local");

        let failed = parse_storage(&json!({
            "id": 9,
            "mount_path": "/broken",
            "driver": "AliyundriveOpen",
            "status": "failed to init: token expired"
        }));
        assert_eq!(
            failed.error.as_deref(),
            Some("failed to init: token expired")
        );

        let list = parse_list_result(
            &json!({
                "content": [
                    {
                        "name": "文件夹", "size": 0, "is_dir": true,
                        "modified": "2026-01-01T00:00:00Z", "created": "0001-01-01T00:00:00Z",
                        "sign": "", "thumb": "", "type": 1, "hashinfo": "", "hash_info": {}
                    },
                    {
                        "name": "a.png", "size": 321, "is_dir": false,
                        "modified": "2026-01-02T00:00:00Z", "created": "2026-01-01T00:00:00Z",
                        "sign": "s", "thumb": "t", "type": 5, "hash_info": {"md5": "cafebabe"}
                    }
                ],
                "total": 7, "write": false, "provider": "Local"
            }),
            "/photos/",
            1,
            50,
        );
        assert_eq!(list.total, 7);
        assert_eq!(list.page, 1);
        assert_eq!(list.per_page, 50);
        assert!(list.read_only);
        assert!(!list.write);
        assert_eq!(list.provider, "Local");
        assert_eq!(list.content.len(), 2);
        assert_eq!(list.content[0].path, "/photos/文件夹");
        assert_eq!(list.content[0].parent, "/photos");
        assert_eq!(list.content[0].file_type, "folder");
        assert_eq!(list.content[0].created, "");
        assert_eq!(list.content[1].file_type, "image");
        assert_eq!(list.content[1].size, 321);
        assert_eq!(list.content[1].hash, "{\"md5\":\"cafebabe\"}");
        assert_eq!(list.content[1].path, "/photos/a.png");
        let item_json = serde_json::to_value(&list.content[0]).unwrap();
        assert_eq!(item_json["type"], "folder");
        assert_eq!(item_json["isDir"], true);
        assert!(item_json.get("file_type").is_none());
        assert!(item_json.get("fileType").is_none());

        let node = parse_search_item(
            &json!({"parent": "docs/", "name": "report.pdf", "is_dir": false, "size": 55, "type": 4}),
            "/",
        );
        assert_eq!(node.parent, "/docs");
        assert_eq!(node.path, "/docs/report.pdf");
        assert_eq!(node.file_type, "text");
        assert_eq!(node.size, 55);
        let fallback = parse_search_item(
            &json!({"name": "top.txt", "is_dir": false, "size": 1}),
            "/fallback",
        );
        assert_eq!(fallback.parent, "/fallback");
        assert_eq!(fallback.path, "/fallback/top.txt");
    }

    // -------- 3) config.json 合并 --------

    #[test]
    fn config_merge_forces_loopback_and_keeps_other_fields() {
        let existing = r#"{
            "scheme": {"address": "0.0.0.0", "http_port": 6000, "https_port": 6001, "force_https": true, "unix_file": ""},
            "tls": {"enable": true, "cert_file": "c.pem"},
            "jwt_secret": "keep-me",
            "database": {"type": "sqlite3", "db_file": "custom.db"},
            "custom_flag": {"nested": [1, 2, 3]}
        }"#;
        let merged = build_openlist_config(Some(existing), 5244).unwrap();
        assert_eq!(merged["scheme"]["address"], "127.0.0.1");
        assert_eq!(merged["scheme"]["port"], 5244);
        assert_eq!(merged["scheme"]["http_port"], 5244);
        assert_eq!(merged["scheme"]["https_port"], -1);
        assert_eq!(merged["scheme"]["force_https"], false);
        assert_eq!(merged["scheme"]["unix_file"], "");
        assert_eq!(merged["tls"]["enable"], false);
        assert_eq!(merged["tls"]["cert_file"], "c.pem");
        assert_eq!(merged["jwt_secret"], "keep-me");
        assert_eq!(merged["database"]["type"], "sqlite3");
        assert_eq!(merged["database"]["db_file"], "custom.db");
        assert_eq!(merged["custom_flag"]["nested"], json!([1, 2, 3]));

        let fresh = build_openlist_config(None, 5300).unwrap();
        assert_eq!(fresh["scheme"]["address"], "127.0.0.1");
        assert_eq!(fresh["scheme"]["http_port"], 5300);
        assert_eq!(fresh["tls"]["enable"], false);

        let blank = build_openlist_config(Some("   "), 5301).unwrap();
        assert_eq!(blank["scheme"]["address"], "127.0.0.1");
        assert!(build_openlist_config(Some("not json"), 5244)
            .unwrap_err()
            .starts_with("E_OPENLIST_CONFIG"));
        assert!(build_openlist_config(Some("[1,2]"), 5244)
            .unwrap_err()
            .starts_with("E_OPENLIST_CONFIG"));
    }

    #[test]
    fn write_openlist_config_merges_existing_file_atomically() {
        let dir = temp_dir("config-file");
        let path = openlist_config_path(&dir);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(
            &path,
            r#"{"scheme":{"address":"0.0.0.0","http_port":5244},"jwt_secret":"abc","temp_dir":"D:\\tmp"}"#,
        )
        .unwrap();
        let written = write_openlist_config(&dir, 5344).unwrap();
        assert_eq!(written, path);
        let merged: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(merged["scheme"]["address"], "127.0.0.1");
        assert_eq!(merged["scheme"]["port"], 5344);
        assert_eq!(merged["scheme"]["http_port"], 5344);
        assert_eq!(merged["scheme"]["https_port"], -1);
        assert_eq!(merged["scheme"]["force_https"], false);
        assert_eq!(merged["tls"]["enable"], false);
        assert_eq!(merged["jwt_secret"], "abc");
        assert_eq!(merged["temp_dir"], "D:\\tmp");
        let _ = fs::remove_dir_all(&dir);
    }

    // -------- 4) Extra CLI Args 过滤 --------

    #[test]
    fn extra_cli_args_drop_dangerous_flags_and_keep_safe_ones() {
        let raw = "--debug --data C:\\evil --port 7000 --host 0.0.0.0 --force-bin-dir -d --log-std --no-prefix --config=/tmp/cfg.json --force-https --tls --addr 1.2.3.4 --dev";
        let args = openlist_extra_cli_args(raw);
        assert_eq!(
            args,
            vec![
                "--debug".to_string(),
                "--log-std".to_string(),
                "--dev".to_string()
            ]
        );
        // `--no-prefix` 会让无前缀的环境变量参与 OpenList 配置，可能间接改写监听参数，一并过滤。
        assert!(openlist_extra_cli_args("--no-prefix --debug")
            .iter()
            .all(|arg| arg != "--no-prefix"));
        // 危险 flag 后面紧跟另一个 flag 时，不能把后一个 flag 当成值吞掉。
        let args = openlist_extra_cli_args("--port --debug --host=0.0.0.0 --log-std");
        assert_eq!(args, vec!["--debug".to_string(), "--log-std".to_string()]);
        // shell 连接符 / 未闭合引号 fail-closed 为空。
        assert!(openlist_extra_cli_args("--debug | whoami").is_empty());
        assert!(openlist_extra_cli_args("--debug 'unterminated").is_empty());
        assert!(openlist_extra_cli_args("   ").is_empty());
        // token 级过滤。
        let filtered = filter_safe_extra_args(&[
            "--data".into(),
            "/d".into(),
            "--webdav=false".into(),
            "--dav".into(),
            "x".into(),
            "--debug".into(),
            "value".into(),
        ]);
        assert_eq!(filtered, vec!["--debug".to_string(), "value".to_string()]);
        assert!(filter_safe_extra_args(&["-d".into(), "--force-bin-dir".into()]).is_empty());
    }

    // -------- 5) DPAPI 管理员密码往返 --------

    #[test]
    fn admin_password_dpapi_roundtrip_keeps_plaintext_off_disk() {
        let base = temp_dir("dpapi");
        let fake_binary = base.join("missing-openlist.exe");
        // 首次初始化时 admin set 失败必须返回明确错误，且不能保存未生效的密码。
        let failed = ensure_admin_password(&base, &fake_binary, None).unwrap_err();
        assert!(failed.starts_with("E_OPENLIST_ADMIN_SET"));
        assert!(!admin_secret_path(&base).exists());

        // 模拟已成功执行过 admin set 后写入 DPAPI 密文。
        let first = generate_admin_password();
        assert_eq!(first.len(), 64);
        assert!(first.chars().all(|c| c.is_ascii_hexdigit()));
        let secret_path = admin_secret_path(&base);
        save_admin_password(&base, &first).unwrap();
        assert!(secret_path.is_file());
        let raw = fs::read(&secret_path).unwrap();
        assert!(!raw.is_empty());
        assert!(
            !raw.windows(first.len())
                .any(|window| window == first.as_bytes()),
            "plaintext password must not appear in DPAPI blob"
        );
        let plain =
            crate::campus_auth::dpapi_unprotect(&raw, Some(OPENLIST_DPAPI_ENTROPY)).unwrap();
        assert_eq!(String::from_utf8(plain).unwrap(), first);
        assert!(crate::campus_auth::dpapi_unprotect(&raw, Some(b"useful-tool:wrong")).is_err());

        let second = ensure_admin_password(&base, &fake_binary, None).expect("second call");
        assert_eq!(second, first);
        assert_eq!(read_admin_password(&base).unwrap(), first);

        let other = generate_admin_password();
        assert_eq!(other.len(), 64);
        assert_ne!(other, first);

        let mut files = Vec::new();
        collect_files(&base, &mut files);
        assert_eq!(files, vec![secret_path]);
        let _ = fs::remove_dir_all(&base);
    }

    fn collect_files(dir: &Path, out: &mut Vec<PathBuf>) {
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    collect_files(&path, out);
                } else {
                    out.push(path);
                }
            }
        }
    }

    // -------- 6) 插件门控与状态组装 --------

    #[test]
    fn plugin_gate_and_state_assembly_reflect_config() {
        let mut config = AppConfig::default();
        assert!(plugin_allows_cloud(&config).is_ok());
        config.engine_settings.openlist.listen_port = 5344;
        config.engine_settings.openlist.allow_lan = true;
        config.engine_settings.openlist.webdav_path = "dav-root/".into();
        let base =
            std::env::temp_dir().join(format!("useful-tool-cloud-state-{}", uuid::Uuid::new_v4()));
        let runtime = CloudRuntime::default();
        let state = assemble_state(&config, &base, &runtime, None);
        assert!(state.plugin_enabled);
        assert!(!state.running);
        assert!(!state.installed);
        assert_eq!(state.port, 5344);
        assert_eq!(state.listen_url, "http://127.0.0.1:5344");
        assert_eq!(state.webdav_path, "/dav-root");
        assert_eq!(
            state.webdav_url.as_deref(),
            Some("http://127.0.0.1:5344/dav-root")
        );
        assert!(!state.allow_lan);
        assert!(!state.admin_initialized);
        assert_eq!(state.data_dir, openlist_data_dir(&base).to_string_lossy());
        let dav = webdav_status_from(&config, &runtime);
        assert!(dav.enabled);
        assert!(!dav.running);
        assert_eq!(dav.url.as_deref(), Some("http://127.0.0.1:5344/dav-root"));
        assert_eq!(dav.path, "/dav-root");
        assert_eq!(dav.port, 5344);

        config.engine_settings.openlist.webdav_enabled = false;
        let running_runtime = CloudRuntime {
            state: CloudDriveState {
                running: true,
                pid: Some(99),
                port: 5344,
                ..CloudDriveState::default()
            },
            client: None,
            base_dir: None,
        };
        let running_state = assemble_state(&config, &base, &running_runtime, None);
        assert!(running_state.running);
        assert_eq!(running_state.pid, Some(99));
        assert!(!running_state.webdav_enabled);
        assert!(running_state.webdav_url.is_none());
        let dav_off = webdav_status_from(&config, &running_runtime);
        assert!(!dav_off.enabled);
        assert!(dav_off.running);
        assert!(dav_off.url.is_none());

        config
            .plugin_states
            .get_mut(CLOUD_PLUGIN_ID)
            .unwrap()
            .enabled = false;
        let err = plugin_allows_cloud(&config).unwrap_err();
        assert!(err.starts_with("E_PLUGIN_DISABLED"));
        let disabled_state = assemble_state(&config, &base, &runtime, None);
        assert!(!disabled_state.plugin_enabled);

        config.plugin_states.remove(CLOUD_PLUGIN_ID);
        assert!(plugin_allows_cloud(&config).is_ok());
    }

    // -------- 7) OpenListClient：登录 / 续期 / 各 API --------

    #[tokio::test]
    async fn client_login_caches_token_and_sends_raw_authorization_header() {
        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("GET", "/ping") => MockResponse {
                status: 200,
                body: "pong".into(),
                content_type: "text/plain",
            },
            ("POST", "/api/auth/login") => match req.json() {
                body if body["username"] == "admin" && body["password"] == "s3cret" => {
                    MockResponse::ok_json(json!({
                        "code": 200,
                        "message": "success",
                        "data": {"token": "raw-token-abc"}
                    }))
                }
                _ => MockResponse::ok_json(json!({
                    "code": 401,
                    "message": "Invalid username or password",
                    "data": null
                })),
            },
            ("GET", "/api/admin/storage/list") => {
                if req.header("authorization") == Some("raw-token-abc") {
                    MockResponse::ok_json(json!({
                        "code": 200,
                        "message": "success",
                        "data": {
                            "content": [
                                {
                                    "id": 1, "mount_path": "/local", "driver": "Local",
                                    "status": "work", "order": 0, "remark": "本机目录",
                                    "disabled": false,
                                    "mount_details": {"total_space": 2048, "used_space": 512, "free_space": 1536}
                                },
                                {
                                    "id": "7", "mount_path": "/cloud", "driver": "AliyundriveOpen",
                                    "status": "error", "order": 3, "remark": "阿里",
                                    "disabled": true
                                }
                            ],
                            "total": 2
                        }
                    }))
                } else {
                    MockResponse::ok_json(json!({
                        "code": 401,
                        "message": "unauthorized",
                        "data": null
                    }))
                }
            }
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });

        let client = server.client();
        assert_eq!(client.base_url(), server.base_url());
        assert!(client.ping().await);
        assert!(!client.has_token());
        assert_eq!(
            client.list_storages().await.unwrap_err(),
            "E_OPENLIST_NOT_LOGGED_IN: 尚未登录 OpenList"
        );
        assert_eq!(
            client.login("admin", "wrong").await.unwrap_err(),
            "E_OPENLIST_LOGIN_UNAUTHORIZED: 管理员登录返回 401: Invalid username or password"
        );
        assert!(!client.has_token());

        let token = client.login("admin", "s3cret").await.unwrap();
        assert_eq!(token, "raw-token-abc");
        assert!(client.has_token());

        let storages = client.list_storages().await.unwrap();
        assert_eq!(storages.len(), 2);
        assert_eq!(storages[0].id, "1");
        assert_eq!(storages[0].mount_path, "/local");
        assert_eq!(storages[0].driver, "Local");
        assert_eq!(storages[0].status, "work");
        assert_eq!(storages[0].order, 0);
        assert_eq!(storages[0].remark, "本机目录");
        assert!(!storages[0].disabled);
        assert_eq!(storages[0].total_space, 2048);
        assert_eq!(storages[0].used_space, 512);
        assert!(storages[0].error.is_none());
        assert_eq!(storages[1].id, "7");
        assert_eq!(storages[1].driver, "AliyundriveOpen");
        assert_eq!(storages[1].status, "error");
        assert_eq!(storages[1].order, 3);
        assert!(storages[1].disabled);
        assert_eq!(storages[1].total_space, 0);

        let logins = server.requests_for("/api/auth/login");
        assert_eq!(logins.len(), 2);
        assert_eq!(logins[0].method, "POST");
        assert_eq!(
            logins[0].json(),
            json!({"username": "admin", "password": "wrong"})
        );
        assert_eq!(
            logins[1].json(),
            json!({"username": "admin", "password": "s3cret"})
        );
        let lists = server.requests_for("/api/admin/storage/list");
        assert_eq!(lists.len(), 1);
        let auth = lists[0].header("authorization").unwrap();
        assert_eq!(auth, "raw-token-abc");
        assert!(!auth.starts_with("Bearer "));
    }

    #[tokio::test]
    async fn client_renews_token_on_http_401_and_body_code_401_once() {
        let logins = Arc::new(AtomicUsize::new(0));
        let seen_storage_auth = Arc::new(Mutex::new(Vec::<String>::new()));
        let logins_handler = logins.clone();
        let seen_handler = seen_storage_auth.clone();
        let server = MockServer::start(move |req| match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/auth/login") => {
                let n = logins_handler.fetch_add(1, Ordering::SeqCst) + 1;
                MockResponse::ok_json(json!({
                    "code": 200,
                    "message": "success",
                    "data": {"token": format!("tok-{n}")}
                }))
            }
            ("GET", "/api/admin/storage/list") => {
                let auth = req.header("authorization").unwrap_or("").to_string();
                seen_handler
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .push(auth.clone());
                if auth == "tok-1" {
                    // 变体 A：HTTP 状态码 401。
                    MockResponse::raw(401, r#"{"code":401,"message":"token expired","data":null}"#)
                } else if auth == "tok-2" {
                    MockResponse::ok_json(json!({
                        "code": 200, "message": "success",
                        "data": {"content": [], "total": 0}
                    }))
                } else {
                    MockResponse::raw(
                        401,
                        r#"{"code":401,"message":"unexpected token","data":null}"#,
                    )
                }
            }
            ("POST", "/api/fs/list") => {
                // 变体 B：HTTP 200，但 JSON code == 401。
                let auth = req.header("authorization").unwrap_or("").to_string();
                if auth == "tok-2" {
                    MockResponse::ok_json(json!({
                        "code": 401, "message": "expired in body", "data": null
                    }))
                } else if auth == "tok-3" {
                    MockResponse::ok_json(json!({
                        "code": 200, "message": "success",
                        "data": {"content": [], "total": 0, "write": false, "provider": "Local"}
                    }))
                } else {
                    MockResponse::ok_json(json!({
                        "code": 401, "message": "unexpected token", "data": null
                    }))
                }
            }
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });

        let client = server.client();
        client.login("admin", "pw").await.unwrap();
        assert!(client.list_storages().await.unwrap().is_empty());
        let list = client.fs_list("/", 1, 10, false).await.unwrap();
        assert!(list.content.is_empty());

        assert_eq!(logins.load(Ordering::SeqCst), 3);
        assert_eq!(
            *seen_storage_auth.lock().unwrap_or_else(|e| e.into_inner()),
            vec!["tok-1".to_string(), "tok-2".to_string()]
        );
        let fs_requests = server.requests_for("/api/fs/list");
        assert_eq!(fs_requests.len(), 2);
        assert_eq!(fs_requests[0].header("authorization"), Some("tok-2"));
        assert_eq!(fs_requests[1].header("authorization"), Some("tok-3"));
        let storage_requests = server.requests_for("/api/admin/storage/list");
        assert_eq!(storage_requests.len(), 2);
        assert_eq!(storage_requests[0].header("authorization"), Some("tok-1"));
        assert_eq!(storage_requests[1].header("authorization"), Some("tok-2"));
    }

    #[tokio::test]
    async fn client_fs_list_posts_expected_body_and_parses_result() {
        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/auth/login") => login_success_handler(req, "tok-list"),
            ("POST", "/api/fs/list") => {
                let body = req.json();
                MockResponse::ok_json(json!({
                    "code": 200,
                    "message": "success",
                    "data": {
                        "content": [
                            {
                                "name": "子目录", "size": 0, "is_dir": true,
                                "modified": "2026-12-20T08:00:00Z",
                                "created": "2026-12-19T08:00:00Z",
                                "sign": "", "thumb": "", "type": 1,
                                "hashinfo": "", "hash_info": {}
                            },
                            {
                                "name": "clip.mp4", "size": 12345, "is_dir": false,
                                "modified": "2026-12-21T09:30:00Z",
                                "created": "0001-01-01T00:00:00Z",
                                "sign": "sig-1",
                                "thumb": "http://127.0.0.1:5244/d/docs/clip.mp4",
                                "type": 2,
                                "hashinfo": "sha1:deadbeef",
                                "hash_info": {"sha1": "deadbeef"}
                            }
                        ],
                        "total": 42, "readme": "", "header": "",
                        "write": body["page"] == 2,
                        "write_content_bypass": false,
                        "provider": "Local"
                    }
                }))
            }
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });

        let client = server.client();
        client.login("admin", "good-password").await.unwrap();
        let list = client.fs_list("docs/", 2, 20, true).await.unwrap();
        assert_eq!(list.total, 42);
        assert_eq!(list.page, 2);
        assert_eq!(list.per_page, 20);
        assert!(list.write);
        assert!(!list.read_only);
        assert_eq!(list.provider, "Local");
        assert_eq!(list.content.len(), 2);
        assert_eq!(list.content[0].name, "子目录");
        assert!(list.content[0].is_dir);
        assert_eq!(list.content[0].file_type, "folder");
        assert_eq!(list.content[0].size, 0);
        assert_eq!(list.content[0].modified, "2026-12-20T08:00:00Z");
        assert_eq!(list.content[0].created, "2026-12-19T08:00:00Z");
        assert_eq!(list.content[0].parent, "/docs");
        assert_eq!(list.content[0].path, "/docs/子目录");
        assert_eq!(list.content[1].name, "clip.mp4");
        assert!(!list.content[1].is_dir);
        assert_eq!(list.content[1].file_type, "video");
        assert_eq!(list.content[1].size, 12345);
        assert_eq!(list.content[1].created, "");
        assert_eq!(list.content[1].sign, "sig-1");
        assert_eq!(
            list.content[1].thumb,
            "http://127.0.0.1:5244/d/docs/clip.mp4"
        );
        assert_eq!(list.content[1].hash, "sha1:deadbeef");
        assert_eq!(list.content[1].path, "/docs/clip.mp4");

        let listed = server.requests_for("/api/fs/list");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].method, "POST");
        assert_eq!(listed[0].header("authorization"), Some("tok-list"));
        assert_eq!(
            listed[0].json(),
            json!({"path": "/docs", "password": "", "page": 2, "per_page": 20, "refresh": true})
        );
    }

    #[tokio::test]
    async fn client_fs_search_posts_expected_body_and_parses_nodes() {
        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/auth/login") => login_success_handler(req, "tok-search"),
            ("POST", "/api/fs/search") => MockResponse::ok_json(json!({
                "code": 200,
                "message": "success",
                "data": {
                    "content": [
                        {"parent": "/work", "name": "报告.docx", "is_dir": false, "size": 99, "type": 4},
                        {"parent": "/work/sub", "name": "报告备份", "is_dir": true, "size": 0, "type": 1},
                        {"name": "无父目录.txt", "is_dir": false, "size": 7, "type": 4}
                    ],
                    "total": 3
                }
            })),
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });

        let client = server.client();
        client.login("admin", "good-password").await.unwrap();
        let result = client.fs_search("报告", "work/", 1, 10).await.unwrap();
        assert_eq!(result.total, 3);
        assert_eq!(result.page, 1);
        assert_eq!(result.per_page, 10);
        assert_eq!(result.content.len(), 3);
        assert_eq!(result.content[0].parent, "/work");
        assert_eq!(result.content[0].path, "/work/报告.docx");
        assert_eq!(result.content[0].file_type, "text");
        assert_eq!(result.content[0].size, 99);
        assert!(!result.content[0].is_dir);
        assert_eq!(result.content[1].parent, "/work/sub");
        assert_eq!(result.content[1].path, "/work/sub/报告备份");
        assert_eq!(result.content[1].file_type, "folder");
        assert!(result.content[1].is_dir);
        assert_eq!(result.content[2].parent, "/work");
        assert_eq!(result.content[2].path, "/work/无父目录.txt");
        // 搜索节点本身没有时间 / 签名 / 缩略图字段。
        assert!(result.content[0].modified.is_empty());
        assert!(result.content[0].sign.is_empty());

        let searched = server.requests_for("/api/fs/search");
        assert_eq!(searched.len(), 1);
        assert_eq!(searched[0].method, "POST");
        assert_eq!(searched[0].header("authorization"), Some("tok-search"));
        assert_eq!(
            searched[0].json(),
            json!({
                "parent": "/work",
                "keywords": "报告",
                "scope": 0,
                "page": 1,
                "per_page": 10,
                "password": ""
            })
        );
    }

    #[tokio::test]
    async fn client_fs_get_returns_direct_link_and_sign() {
        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/auth/login") => login_success_handler(req, "tok-get"),
            ("POST", "/api/fs/get") => {
                let body = req.json();
                if body["path"] == "/a/b.txt" {
                    MockResponse::ok_json(json!({
                        "code": 200,
                        "message": "success",
                        "data": {
                            "name": "b.txt",
                            "raw_url": "http://127.0.0.1:5244/p/a/b.txt?sign=xyz",
                            "size": 2048,
                            "is_dir": false,
                            "sign": "xyz"
                        }
                    }))
                } else {
                    MockResponse::ok_json(json!({
                        "code": 200,
                        "message": "success",
                        "data": {"name": "dir", "raw_url": "", "size": 0, "is_dir": true, "sign": ""}
                    }))
                }
            }
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });

        let client = server.client();
        client.login("admin", "good-password").await.unwrap();
        let file_link = client.fs_get("a/b.txt").await.unwrap();
        assert_eq!(
            file_link,
            CloudLinkResult {
                name: "b.txt".into(),
                raw_url: "http://127.0.0.1:5244/p/a/b.txt?sign=xyz".into(),
                size: 2048,
                is_dir: false,
                sign: Some("xyz".into()),
            }
        );
        let dir_link = client.fs_get("/dir/").await.unwrap();
        assert_eq!(dir_link.name, "dir");
        assert!(dir_link.raw_url.is_empty());
        assert_eq!(dir_link.size, 0);
        assert!(dir_link.is_dir);
        assert_eq!(dir_link.sign, None);

        let gets = server.requests_for("/api/fs/get");
        assert_eq!(gets.len(), 2);
        assert_eq!(gets[0].json(), json!({"path": "/a/b.txt", "password": ""}));
        assert_eq!(gets[1].json(), json!({"path": "/dir", "password": ""}));
        assert!(gets
            .iter()
            .all(|request| request.header("authorization") == Some("tok-get")));
    }

    #[tokio::test]
    async fn client_add_local_storage_posts_v4_payload() {
        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/auth/login") => login_success_handler(req, "tok-create"),
            ("POST", "/api/admin/storage/create") => MockResponse::ok_json(json!({
                "code": 200,
                "message": "success",
                "data": {"id": 9}
            })),
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });

        let client = server.client();
        client.login("admin", "good-password").await.unwrap();
        let created = client
            .add_local_storage("资料", "mnt/data/", "D:\\Files\\Docs", true)
            .await
            .unwrap();
        assert_eq!(
            created,
            CloudStorage {
                id: "9".into(),
                mount_path: "/mnt/data".into(),
                driver: "Local".into(),
                status: "work".into(),
                order: 0,
                remark: "资料".into(),
                disabled: false,
                total_space: 0,
                used_space: 0,
                error: None,
                raw: json!({}),
            }
        );

        let creates = server.requests_for("/api/admin/storage/create");
        assert_eq!(creates.len(), 1);
        assert_eq!(creates[0].method, "POST");
        assert_eq!(creates[0].header("authorization"), Some("tok-create"));
        let body = creates[0].json();
        assert_eq!(body["mount_path"], "/mnt/data");
        assert_eq!(body["order"], 0);
        assert_eq!(body["driver"], "Local");
        assert_eq!(body["cache_expiration"], 30);
        assert_eq!(body["status"], "work");
        assert_eq!(body["remark"], "资料");
        assert_eq!(body["disabled"], false);
        assert_eq!(body["order_by"], "name");
        assert_eq!(body["order_direction"], "asc");
        assert_eq!(body["extract_folder"], "");
        assert_eq!(body["webdav_policy"], "native_proxy");
        assert_eq!(body["enable_sign"], false);
        let addition_raw = body["addition"]
            .as_str()
            .expect("addition must be a JSON string");
        let addition: Value = serde_json::from_str(addition_raw).unwrap();
        assert_eq!(addition["root_folder_path"], "D:\\Files\\Docs");
        assert_eq!(addition["mkdir_perm"], "777");
        assert_eq!(addition.as_object().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn client_maps_api_errors_to_e_openlist_api() {
        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/auth/login") => login_success_handler(req, "tok-err"),
            ("POST", "/api/admin/storage/create") => MockResponse::ok_json(json!({
                "code": 500,
                "message": "mount path already exists",
                "data": null
            })),
            ("POST", "/api/fs/get") => MockResponse {
                status: 502,
                body: "<html>bad gateway</html>".into(),
                content_type: "text/html",
            },
            ("POST", "/api/fs/list") => MockResponse::ok_json(json!({
                "code": 403, "message": "password is incorrect", "data": null
            })),
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });

        let unauth = server.client();
        assert_eq!(
            unauth.login("admin", "bad").await.unwrap_err(),
            "E_OPENLIST_LOGIN_UNAUTHORIZED: 管理员登录返回 401: Invalid username or password"
        );
        assert!(unauth.login("admin", "good-password").await.is_ok());
        assert_eq!(
            unauth
                .add_local_storage("x", "/x", "D:\\x", false)
                .await
                .unwrap_err(),
            "E_OPENLIST_API: 500 mount path already exists"
        );
        assert_eq!(
            unauth.fs_get("/a.txt").await.unwrap_err(),
            "E_OPENLIST_API: HTTP 502"
        );
        assert_eq!(
            unauth.fs_list("/secret", 1, 10, false).await.unwrap_err(),
            "E_OPENLIST_API: 403 password is incorrect"
        );
    }

    // -------- 8) .no_proxy()：即使代理环境变量指向死端口也直连 127.0.0.1 --------

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    struct EnvGuard {
        saved: Vec<(&'static str, Option<std::ffi::OsString>)>,
    }

    impl EnvGuard {
        fn set(vars: &[(&'static str, Option<&str>)]) -> Self {
            let mut saved = Vec::with_capacity(vars.len());
            for (key, value) in vars {
                saved.push((*key, std::env::var_os(key)));
                match value {
                    Some(value) => std::env::set_var(key, value),
                    None => std::env::remove_var(key),
                }
            }
            Self { saved }
        }
    }

    impl Drop for EnvGuard {
        fn drop(&mut self) {
            for (key, value) in &self.saved {
                match value {
                    Some(value) => std::env::set_var(key, value),
                    None => std::env::remove_var(key),
                }
            }
        }
    }

    #[tokio::test]
    async fn client_forces_no_proxy_direct_loopback_connection() {
        let _env_lock = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dead_proxy = Some("http://127.0.0.1:1");
        let _env_guard = EnvGuard::set(&[
            ("ALL_PROXY", dead_proxy),
            ("all_proxy", dead_proxy),
            ("HTTP_PROXY", dead_proxy),
            ("http_proxy", dead_proxy),
            ("HTTPS_PROXY", dead_proxy),
            ("https_proxy", dead_proxy),
            ("NO_PROXY", None),
            ("no_proxy", None),
        ]);

        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/auth/login") => login_success_handler(req, "tok-direct"),
            ("GET", "/api/admin/storage/list") => {
                assert_eq!(req.header("authorization"), Some("tok-direct"));
                MockResponse::ok_json(json!({
                    "code": 200,
                    "message": "success",
                    "data": {
                        "content": [{
                            "id": 1, "mount_path": "/local", "driver": "Local",
                            "status": "work", "order": 0, "remark": "直连",
                            "disabled": false
                        }],
                        "total": 1
                    }
                }))
            }
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });

        // 客户端在代理环境变量污染期间构建，仍必须直连 loopback mock。
        let client = server.client();
        assert!(client.ping().await);
        client.login("admin", "good-password").await.unwrap();
        let storages = client.list_storages().await.unwrap();
        assert_eq!(storages.len(), 1);
        assert_eq!(storages[0].remark, "直连");
        assert_eq!(server.requests().len(), 3);
    }

    // -------- 9) 驱动列表：兼容 v4 map 形态与数组形态 --------

    #[test]
    fn parse_driver_list_supports_v4_map_and_array_shapes() {
        let map_payload = json!({
            "Local": {
                "common": [
                    {"name": "mount_path", "type": "string", "default": "", "required": true, "help": "挂载路径"},
                    {"name": "order", "type": "number", "default": "0", "required": false, "help": ""}
                ],
                "additional": [
                    {"name": "root_folder_path", "type": "folder", "default": "", "required": true, "help": "本地目录"}
                ],
                "config": {"name": "Local", "local_sort": true, "only_proxy": false}
            },
            "WebDav": {
                "common": [{"name": "mount_path", "type": "string", "required": true}],
                "additional": [
                    {"name": "vendor", "type": "select", "options": "other,sharepoint", "default": "other"}
                ],
                "config": {"name": "WebDav"}
            }
        });
        let drivers = parse_driver_list(&map_payload);
        assert_eq!(drivers.len(), 2);
        let local = drivers
            .iter()
            .find(|driver| driver.driver == "Local")
            .expect("Local driver");
        assert_eq!(local.name, "Local");
        assert_eq!(local.config.as_ref().unwrap()["local_sort"], true);
        assert_eq!(local.fields.len(), 3);
        let root = local
            .fields
            .iter()
            .find(|field| field.name == "root_folder_path")
            .expect("root_folder_path");
        assert_eq!(root.field_type, "folder");
        assert_eq!(root.group, "additional");
        let order = local
            .fields
            .iter()
            .find(|field| field.name == "order")
            .unwrap();
        assert_eq!(order.field_type, "number");
        let webdav = drivers
            .iter()
            .find(|driver| driver.driver == "WebDav")
            .expect("WebDav driver");
        assert_eq!(webdav.fields[0].field_type, "text");
        assert_eq!(
            webdav
                .fields
                .iter()
                .find(|field| field.name == "vendor")
                .unwrap()
                .field_type,
            "select"
        );

        // 数组形态：{name, driver, description, config?}，config 内也可携带 common/additional。
        let array_payload = json!([{
            "name": "本地存储",
            "driver": "Local",
            "description": "本机磁盘",
            "config": {
                "common": [{"name": "mount_path", "type": "string", "required": true}],
                "additional": [{"name": "root_folder_path", "type": "folder"}]
            }
        }]);
        let drivers = parse_driver_list(&array_payload);
        assert_eq!(drivers.len(), 1);
        assert_eq!(drivers[0].name, "本地存储");
        assert_eq!(drivers[0].driver, "Local");
        assert_eq!(drivers[0].description, "本机磁盘");
        assert_eq!(drivers[0].fields.len(), 2);
    }

    #[tokio::test]
    async fn client_driver_list_reads_v4_map_and_normalizes_fields() {
        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/auth/login") => login_success_handler(req, "tok-driver"),
            ("GET", "/api/admin/driver/list") => {
                if req.header("authorization") != Some("tok-driver") {
                    return MockResponse::raw(401, "{\"code\":401,\"message\":\"unauthorized\"}");
                }
                MockResponse::ok_json(json!({
                    "code": 200,
                    "message": "success",
                    "data": {
                        "Local": {
                            "common": [
                                {"name": "mount_path", "type": "string", "required": true, "help": "挂载路径"},
                                {"name": "order", "type": "number", "default": "0"}
                            ],
                            "additional": [
                                {"name": "root_folder_path", "type": "folder", "default": "", "required": true, "help": "本地目录"}
                            ],
                            "config": {"name": "Local", "local_sort": true}
                        }
                    }
                }))
            }
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });
        let client = server.client();
        client.login("admin", "good-password").await.unwrap();
        let drivers = client.driver_list().await.unwrap();
        assert_eq!(drivers.len(), 1);
        assert_eq!(drivers[0].driver, "Local");
        assert_eq!(drivers[0].fields.len(), 3);
        assert_eq!(
            drivers[0]
                .fields
                .iter()
                .find(|field| field.name == "root_folder_path")
                .unwrap()
                .group,
            "additional"
        );
    }

    // -------- 10) 存储 CRUD：v4 真实路径（enable/disable/delete 使用 ?id=） --------

    #[tokio::test]
    async fn client_storage_crud_uses_v4_endpoints_and_query_ids() {
        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/auth/login") => login_success_handler(req, "tok-crud"),
            ("POST", "/api/admin/storage/create") => MockResponse::ok_json(json!({
                "code": 200, "message": "success", "data": {"id": 42}
            })),
            ("POST", "/api/admin/storage/update") => {
                MockResponse::ok_json(json!({"code": 200, "message": "success", "data": null}))
            }
            ("POST", path) if path.starts_with("/api/admin/storage/enable?id=") => {
                MockResponse::ok_json(json!({"code": 200, "message": "success", "data": null}))
            }
            ("POST", path) if path.starts_with("/api/admin/storage/disable?id=") => {
                MockResponse::ok_json(json!({"code": 200, "message": "success", "data": null}))
            }
            ("POST", path) if path.starts_with("/api/admin/storage/delete?id=") => {
                MockResponse::ok_json(json!({"code": 200, "message": "success", "data": null}))
            }
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });
        let client = server.client();
        client.login("admin", "good-password").await.unwrap();
        let payload = normalize_storage_payload(&json!({
            "driver": "Local",
            "mount_path": "mnt/data",
            "addition": {"root_folder_path": "D:\\Files", "mkdir_perm": "777"},
            "remark": "资料"
        }))
        .unwrap();
        let created = client.storage_create(&payload).await.unwrap();
        assert_eq!(created["id"], 42);
        client.storage_update("42", &payload).await.unwrap();
        client.storage_enable("42", true).await.unwrap();
        client.storage_enable("42", false).await.unwrap();
        client.storage_delete("42").await.unwrap();
        assert!(client
            .storage_update("not-a-number", &payload)
            .await
            .is_err());

        let creates = server.requests_for("/api/admin/storage/create");
        assert_eq!(creates.len(), 1);
        let create_body = creates[0].json();
        assert_eq!(create_body["driver"], "Local");
        assert_eq!(create_body["mount_path"], "/mnt/data");
        assert_eq!(
            create_body["addition"]
                .as_str()
                .unwrap()
                .contains("root_folder_path"),
            true
        );
        assert_eq!(create_body["cache_expiration"], 30);

        let updates = server.requests_for("/api/admin/storage/update");
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].json()["id"], 42);

        assert_eq!(
            server
                .requests_for("/api/admin/storage/enable?id=42")
                .first()
                .map(|request| request.method.as_str()),
            Some("POST")
        );
        assert_eq!(
            server
                .requests_for("/api/admin/storage/disable?id=42")
                .first()
                .map(|request| request.method.as_str()),
            Some("POST")
        );
        assert_eq!(
            server
                .requests_for("/api/admin/storage/delete?id=42")
                .first()
                .map(|request| request.method.as_str()),
            Some("POST")
        );
    }

    #[test]
    fn normalize_storage_payload_serializes_addition_and_defaults() {
        let body = normalize_storage_payload(&json!({
            "driver": "Local",
            "mount_path": "mnt/data",
            "addition": {"root_folder_path": "D:\\Files"}
        }))
        .unwrap();
        assert_eq!(body["mount_path"], "/mnt/data");
        assert!(body["addition"]
            .as_str()
            .unwrap()
            .contains("root_folder_path"));
        assert_eq!(body["cache_expiration"], 30);
        assert_eq!(body["status"], "work");
        assert_eq!(body["disabled"], false);
        assert!(normalize_storage_payload(&json!({"driver": "", "mount_path": "/"})).is_err());
        assert!(normalize_storage_payload(&json!({"driver": "Local", "mount_path": " "})).is_err());
        assert!(normalize_storage_payload(&json!({
            "driver": "Local", "mount_path": "/", "addition": [1, 2]
        }))
        .is_err());
    }

    // -------- 11) 401 自愈：第一次登录 401 → admin set 成功 → 第二次 200 --------

    #[tokio::test]
    async fn client_login_401_self_heals_once_and_retries_login() {
        let login_attempts = Arc::new(AtomicUsize::new(0));
        let login_attempts_handler = login_attempts.clone();
        let server = MockServer::start(move |req| match (req.method.as_str(), req.path.as_str()) {
            ("GET", "/ping") => MockResponse {
                status: 200,
                body: "pong".into(),
                content_type: "text/plain",
            },
            ("POST", "/api/auth/login") => {
                let attempt = login_attempts_handler.fetch_add(1, Ordering::SeqCst);
                if attempt == 0 {
                    MockResponse::raw(
                        401,
                        "{\"code\":401,\"message\":\"Invalid username or password\"}",
                    )
                } else {
                    login_success_handler(req, "tok-healed")
                }
            }
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });
        let client = server.client();
        let heal_calls = Arc::new(AtomicUsize::new(0));
        let heal_calls_closure = heal_calls.clone();
        let healed_status = login_with_optional_heal(None, &client, "good-password", move || {
            let heal_calls = heal_calls_closure.clone();
            async move {
                heal_calls.fetch_add(1, Ordering::SeqCst);
                Ok(crate::sidecar::SidecarStatus {
                    name: OPENLIST_SIDECAR_NAME.to_string(),
                    pid: Some(1234),
                    running: true,
                    port: Some(5244),
                    started_at: 0,
                })
            }
        })
        .await
        .expect("self-heal should succeed");
        assert_eq!(heal_calls.load(Ordering::SeqCst), 1);
        assert_eq!(login_attempts.load(Ordering::SeqCst), 2);
        assert!(healed_status.is_some());
        assert!(client.has_token());
    }

    #[tokio::test]
    async fn login_self_heal_failure_returns_e_openlist_login_sync() {
        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("GET", "/ping") => MockResponse {
                status: 200,
                body: "pong".into(),
                content_type: "text/plain",
            },
            ("POST", "/api/auth/login") => MockResponse::raw(
                401,
                "{\"code\":401,\"message\":\"Invalid username or password\"}",
            ),
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });
        let client = server.client();
        let error = login_with_optional_heal(None, &client, "good-password", || async {
            Err("重新执行 admin set 失败: E_OPENLIST_ADMIN_SET: 模拟失败".to_string())
        })
        .await
        .expect_err("must fail");
        assert!(error.starts_with("E_OPENLIST_LOGIN_SYNC"));
        assert!(error.contains("E_OPENLIST_ADMIN_SET"));
    }

    #[tokio::test]
    async fn client_init_status_and_setup_use_v4_public_endpoints() {
        let server = MockServer::start(|req| match (req.method.as_str(), req.path.as_str()) {
            ("GET", "/api/public/init_status") => MockResponse::ok_json(json!({
                "code": 200,
                "message": "success",
                "data": {"initialized": false}
            })),
            ("POST", "/api/public/init/setup") => MockResponse::ok_json(json!({
                "code": 200,
                "message": "success",
                "data": null
            })),
            _ => MockResponse::raw(404, "{\"code\":404,\"message\":\"not found\"}"),
        });
        let client = server.client();
        assert!(!client.init_status().await.unwrap());
        client
            .init_setup(OPENLIST_USERNAME, "generated-password-123")
            .await
            .unwrap();
        let requests = server.requests_for("/api/public/init/setup");
        assert_eq!(requests.len(), 1);
        let body = requests[0].json();
        assert_eq!(body["username"], OPENLIST_USERNAME);
        assert_eq!(body["password"], "generated-password-123");
    }

    #[test]
    fn admin_set_output_looks_success_covers_success_usage_erro_fata_and_unknown_flag() {
        // 成功：真实 v4.2.10 成功输出（含 ANSI 的 INFO stderr + 打印密码的 stdout）。
        assert!(admin_set_output_looks_success(
            true,
            "admin user has been updated:\nusername: admin\npassword: super-secret\n\u{1b}[36mINFO\u{1b}[0m[2026-01-01] reading config file"
        ));
        // 无任何输出、退出码 0：不匹配固定成功文案，视为“无明确失败”（后续登录验证）。
        assert!(admin_set_output_looks_success(true, ""));
        // Usage / 帮助输出。
        assert!(!admin_set_output_looks_success(
            true,
            "Usage:\n  openlist admin set [flags]"
        ));
        // logrus ERRO（即使退出码 0）。
        assert!(!admin_set_output_looks_success(
            true,
            "ERRO[2026-01-01] failed get admin user: record not found"
        ));
        // logrus FATA。
        assert!(!admin_set_output_looks_success(
            true,
            "FATA[2026-01-01] failed to load config"
        ));
        // Cobra unknown flag。
        assert!(!admin_set_output_looks_success(
            true,
            "Error: unknown flag: --data"
        ));
        // 非 0 退出码永远失败。
        assert!(!admin_set_output_looks_success(
            false,
            "admin user has been updated:"
        ));
        // ANSI 清理后仍能识别 ERRO。
        assert!(!admin_set_output_looks_success(
            true,
            "\u{1b}[31mERRO\u{1b}[0m[2026-01-01] failed update admin user"
        ));
    }

    #[test]
    fn admin_set_output_strips_ansi_and_never_leaks_password() {
        let ansi = "\u{1b}[36mINFO\u{1b}[0m[2026-01-01 10:00:00] reading config file\r\n";
        assert_eq!(
            strip_ansi_escapes(ansi),
            "INFO[2026-01-01 10:00:00] reading config file\n"
        );
        let password = "super-secret-password";
        let err = evaluate_admin_set_output(
            Some(0),
            "admin user has been updated:\nusername: admin\npassword: super-secret-password",
            "\u{1b}[31mERRO\u{1b}[0m[2026-01-01] failed update admin user: db locked",
            password,
        )
        .unwrap_err();
        assert!(err.starts_with("E_OPENLIST_ADMIN_SET"));
        assert!(!err.contains(password), "error text leaked password: {err}");
        assert!(
            !err.contains("password:"),
            "error text leaked password line: {err}"
        );
        assert!(err.contains("failed update admin user"));
        // 密码出现在普通消息里也必须脱敏。
        let sanitized = sanitize_admin_output("prefix super-secret-password suffix", password);
        assert!(!sanitized.contains(password));
        assert!(!sanitize_admin_output("\u{1b}[31mboom\u{1b}[0m", password).contains('\u{1b}'));
        // 非 0 退出码也要返回诊断摘要且不含密码。
        let err =
            evaluate_admin_set_output(Some(1), "password: super-secret-password", "", password)
                .unwrap_err();
        assert!(err.starts_with("E_OPENLIST_ADMIN_SET"));
        assert!(!err.contains(password));
    }
}
