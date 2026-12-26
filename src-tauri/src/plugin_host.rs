//! Phase 2D-1: restricted host capabilities for external local plugins.
//!
//! Every command is fail-closed: plugin enabled + valid + policy-allowed + matching
//! manifest grant + explicit permission. HTTP calls validate every redirect hop,
//! enforce timeout and response size limits, and write audit logs.

use crate::app_state::{AppConfig, AppState};
use crate::image_utils;
use crate::plugins::{plugins_list_with_roots_and_grants, PluginOrigin, PluginView};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use url::Url;

const TEXT_LIMIT: usize = 4 * 1024 * 1024;
const IMAGE_LIMIT: usize = 25 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 15_000;
const MAX_TIMEOUT_MS: u64 = 30_000;
const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp"];

#[derive(Clone, Debug, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct HttpProxyRequest {
    pub url: String,
    pub method: Option<String>,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpProxyResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageCacheResult {
    pub path: String,
    pub bytes: u64,
    pub content_type: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DialogOptions {
    pub directory: bool,
    pub multiple: bool,
    pub title: Option<String>,
    pub default_name: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogResult {
    pub paths: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyPayload {
    pub plugin_id: String,
    pub title: String,
    pub body: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedImage {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedImageList {
    pub files: Vec<AuthorizedImage>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedImageData {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
}

/// Resolve a plugin for host execution and verify its live enablement/grant state.
pub fn plugin_for_host(
    state: &AppState,
    plugin_id: &str,
) -> Result<(PluginView, AppConfig), String> {
    let config = state.snapshot().config;
    let plugins = plugins_list_with_roots_and_grants(
        &crate::plugins::default_plugins_root(),
        &state.data_dir.join("plugins"),
        &config.plugin_trust_mode,
        &config.plugin_grants,
    );
    let plugin = plugins
        .into_iter()
        .find(|plugin| plugin.id == plugin_id)
        .ok_or_else(|| "E_PLUGIN_NOT_FOUND".to_string())?;
    if !plugin.valid {
        return Err(format!("E_PLUGIN_INVALID: {}", plugin.errors.join("; ")));
    }
    if plugin.policy_blocked {
        return Err(format!(
            "E_POLICY_BLOCKED: {}",
            plugin.policy_errors.join("; ")
        ));
    }
    if plugin.reauth_required {
        return Err("E_PERMISSION_DENIED: 插件授权已失效，请重新授权".into());
    }
    let enabled = config
        .plugin_states
        .get(plugin_id)
        .map(|state| state.enabled)
        .unwrap_or(true);
    if !enabled {
        return Err("E_PERMISSION_DENIED: 插件已禁用".into());
    }
    Ok((plugin, config))
}

/// Verify one declared permission and, for local plugins, its persisted user grant.
pub fn ensure_plugin_permission(
    plugin: &PluginView,
    config: &AppConfig,
    permission: &str,
) -> Result<(), String> {
    if !plugin.permissions.iter().any(|value| value == permission) {
        return Err(format!("E_PERMISSION_DENIED: 未声明权限 {permission}"));
    }
    if plugin.origin == PluginOrigin::Local {
        let grant = config
            .plugin_grants
            .get(&plugin.id)
            .ok_or_else(|| "E_PERMISSION_DENIED: 缺少安装授权记录".to_string())?;
        if !grant
            .granted_permissions
            .iter()
            .any(|value| value == permission)
        {
            return Err(format!("E_PERMISSION_DENIED: 未授予权限 {permission}"));
        }
    }
    Ok(())
}

fn timeout_from(value: Option<u64>) -> Duration {
    Duration::from_millis(
        value
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(1_000, MAX_TIMEOUT_MS),
    )
}

fn host_matches_entry(host: &str, url_port: u16, scheme: &str, entry: &str) -> bool {
    let host = host.trim_matches(['[', ']']).to_ascii_lowercase();
    let mut entry_host = entry;
    let mut entry_port: Option<u16> = None;
    if let Some(rest) = entry.strip_prefix('[') {
        if let Some((inside, tail)) = rest.split_once(']') {
            entry_host = inside;
            if let Some(port) = tail.strip_prefix(':') {
                entry_port = port.parse().ok();
            }
        }
    } else if entry.matches(':').count() == 1 {
        let (name, port) = entry.rsplit_once(':').expect("checked colon");
        entry_host = name;
        entry_port = port.parse().ok();
    }
    let entry_host = entry_host.to_ascii_lowercase();
    let default_port = if scheme == "https" { 443 } else { 80 };
    let host_match = if let Some(suffix) = entry_host.strip_prefix("*.") {
        host != suffix && host.ends_with(&format!(".{suffix}"))
    } else {
        host == entry_host
    };
    host_match
        && match entry_port {
            Some(port) => url_port == port,
            None => url_port == default_port,
        }
}

/// Validate a URL and its host[:port] against the manifest allow-list. This is used
/// for the initial URL and for every redirect hop.
pub fn url_allowed(url: &Url, allowed_hosts: &[String]) -> bool {
    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let port = url.port_or_known_default().unwrap_or(0);
    allowed_hosts
        .iter()
        .any(|entry| host_matches_entry(host, port, scheme, entry))
}

fn build_http_client(
    allowed_hosts: Vec<String>,
    timeout: Duration,
) -> Result<reqwest::Client, String> {
    let policy = reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() > 8 {
            return attempt.stop();
        }
        if url_allowed(attempt.url(), &allowed_hosts) {
            attempt.follow()
        } else {
            attempt.error(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "E_HOST_NOT_ALLOWED: redirect target is not in allowedHosts",
            ))
        }
    });
    reqwest::Client::builder()
        .timeout(timeout)
        // Plugin HTTP is host-mediated and intentionally direct; system proxy settings
        // must not silently change the allow-list destination.
        .no_proxy()
        .redirect(policy)
        .build()
        .map_err(|error| format!("build http client: {error}"))
}

fn ensure_response_limit(content_length: Option<u64>, limit: usize) -> Result<(), String> {
    if content_length.is_some_and(|length| length > limit as u64) {
        return Err("E_RESPONSE_TOO_LARGE".into());
    }
    Ok(())
}

fn status_headers(response: &reqwest::Response) -> HashMap<String, String> {
    response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.as_str().to_string(), value.to_string()))
        })
        .collect()
}

/// Internal HTTP text/JSON request with explicit allowed hosts. Kept separate from
/// Tauri state so redirect/limit behaviour is unit-testable.
pub async fn http_request_with_limits(
    request: &HttpProxyRequest,
    allowed_hosts: &[String],
    limit: usize,
) -> Result<HttpProxyResponse, String> {
    let url = Url::parse(&request.url).map_err(|_| "E_INVALID_URL: URL 解析失败".to_string())?;
    if !url_allowed(&url, allowed_hosts) {
        return Err("E_HOST_NOT_ALLOWED: 目标 host 不在 allowedHosts".into());
    }
    let client = build_http_client(allowed_hosts.to_vec(), timeout_from(request.timeout_ms))?;
    let method = request
        .method
        .as_deref()
        .unwrap_or("GET")
        .to_ascii_uppercase();
    let method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|_| "E_INVALID_METHOD: 不支持的 HTTP 方法".to_string())?;
    let mut builder = client.request(method, url);
    if let Some(headers) = &request.headers {
        for (name, value) in headers {
            builder = builder.header(name, value);
        }
    }
    if let Some(body) = &request.body {
        builder = builder.body(body.clone());
    }
    let response = builder.send().await.map_err(|error| {
        if error.is_redirect() || error.to_string().contains("E_HOST_NOT_ALLOWED") {
            "E_HOST_NOT_ALLOWED: 重定向目标不在 allowedHosts".to_string()
        } else if error.is_timeout() {
            "E_TIMEOUT: 请求超时".to_string()
        } else {
            format!("E_HTTP: {error}")
        }
    })?;
    let status = response.status().as_u16();
    let headers = status_headers(&response);
    ensure_response_limit(response.content_length(), limit)?;
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("E_HTTP_BODY: {error}"))?;
    if bytes.len() > limit {
        return Err("E_RESPONSE_TOO_LARGE".into());
    }
    let body = String::from_utf8_lossy(&bytes).into_owned();
    Ok(HttpProxyResponse {
        status,
        headers,
        body,
    })
}

#[tauri::command]
pub async fn plugin_host_http_request(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    request: HttpProxyRequest,
) -> Result<HttpProxyResponse, String> {
    let started = Instant::now();
    let result = async {
        let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
        ensure_plugin_permission(&plugin, &config, "http.proxy")?;
        http_request_with_limits(&request, &plugin.allowed_hosts, TEXT_LIMIT).await
    }
    .await;
    let host = Url::parse(&request.url)
        .ok()
        .and_then(|url| url.host_str().map(ToString::to_string))
        .unwrap_or_default();
    match &result {
        Ok(response) => crate::logger::log_with_app(
            &app,
            "INFO",
            "plugins",
            &format!(
                "http.proxy plugin={plugin_id} host={host} status={} elapsed={}ms",
                response.status,
                started.elapsed().as_millis()
            ),
        ),
        Err(error) => crate::logger::log_with_app(
            &app,
            "WARN",
            "plugins",
            &format!(
                "http.proxy plugin={plugin_id} host={host} error={error} elapsed={}ms",
                started.elapsed().as_millis()
            ),
        ),
    };
    result
}

fn safe_file_name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty()
        || name.len() > 180
        || name.contains(['/', '\\'])
        || name.contains("..")
        || name.chars().any(|c| c.is_control())
    {
        return Err("E_INVALID_FILENAME".into());
    }
    Ok(name.to_string())
}

fn filename_from_url(url: &Url) -> String {
    url.path_segments()
        .and_then(|segments| segments.filter(|segment| !segment.is_empty()).next_back())
        .map(|value| value.to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "image.jpg".into())
}

fn image_cache_filename(requested: &str, bytes: &[u8]) -> Result<String, String> {
    let format = image_utils::detect_format(bytes).ok_or_else(|| {
        "E_INVALID_IMAGE: 下载内容不是支持的图片格式（PNG / JPEG / WebP / BMP）".to_string()
    })?;
    let extension = image_utils::extension_for_format(format)
        .ok_or_else(|| "E_INVALID_IMAGE: 不支持的图片格式".to_string())?;
    let safe = safe_file_name(requested)?;
    let stem = Path::new(&safe)
        .file_stem()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .unwrap_or("image");
    Ok(format!("{stem}.{extension}"))
}

#[tauri::command]
pub async fn plugin_host_http_download(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    request: HttpProxyRequest,
) -> Result<ImageCacheResult, String> {
    let started = Instant::now();
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "http.proxy")?;
    let url = Url::parse(&request.url).map_err(|_| "E_INVALID_URL: URL 解析失败".to_string())?;
    if !url_allowed(&url, &plugin.allowed_hosts) {
        return Err("E_HOST_NOT_ALLOWED: 目标 host 不在 allowedHosts".into());
    }
    let client = build_http_client(
        plugin.allowed_hosts.clone(),
        timeout_from(request.timeout_ms),
    )?;
    let response = client.get(url.clone()).send().await.map_err(|error| {
        if error.is_redirect() || error.to_string().contains("E_HOST_NOT_ALLOWED") {
            "E_HOST_NOT_ALLOWED: 重定向目标不在 allowedHosts".to_string()
        } else if error.is_timeout() {
            "E_TIMEOUT: 请求超时".to_string()
        } else {
            format!("E_HTTP: {error}")
        }
    })?;
    if !response.status().is_success() {
        return Err(format!("E_HTTP_STATUS: {}", response.status()));
    }
    ensure_response_limit(response.content_length(), IMAGE_LIMIT)?;
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("E_HTTP_BODY: {error}"))?;
    if bytes.len() > IMAGE_LIMIT {
        return Err("E_RESPONSE_TOO_LARGE".into());
    }
    let requested_name = request
        .headers
        .as_ref()
        .and_then(|headers| headers.get("x-filename"))
        .cloned();
    let requested = requested_name
        .or_else(|| request.body.clone())
        .unwrap_or_else(|| filename_from_url(&url));
    let filename = image_cache_filename(&requested, &bytes)?;
    let cache_dir = state.data_dir.join("plugin-cache").join(&plugin_id);
    std::fs::create_dir_all(&cache_dir).map_err(|error| format!("create plugin cache: {error}"))?;
    let target = cache_dir.join(&filename);
    std::fs::write(&target, &bytes).map_err(|error| format!("write plugin cache: {error}"))?;
    crate::logger::log_with_app(
        &app,
        "INFO",
        "plugins",
        &format!(
            "http.download plugin={plugin_id} host={} bytes={} elapsed={}ms",
            url.host_str().unwrap_or_default(),
            bytes.len(),
            started.elapsed().as_millis()
        ),
    );
    Ok(ImageCacheResult {
        path: target.to_string_lossy().into_owned(),
        bytes: bytes.len() as u64,
        content_type,
    })
}

fn storage_file(state: &AppState, plugin_id: &str) -> Result<PathBuf, String> {
    if !crate::plugins::is_safe_relative(plugin_id) || plugin_id.contains(['/', '\\']) {
        return Err("E_INVALID_PLUGIN_ID".into());
    }
    Ok(state
        .data_dir
        .join("plugin-storage")
        .join(plugin_id)
        .join("kv.json"))
}

fn read_storage(path: &Path) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    if !path.is_file() {
        return Ok(serde_json::Map::new());
    }
    let raw =
        std::fs::read_to_string(path).map_err(|error| format!("read plugin storage: {error}"))?;
    match serde_json::from_str::<serde_json::Value>(&raw) {
        Ok(serde_json::Value::Object(map)) => Ok(map),
        _ => Ok(serde_json::Map::new()),
    }
}

fn write_storage(
    path: &Path,
    map: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("create plugin storage: {error}"))?;
    }
    let raw = serde_json::to_string_pretty(&serde_json::Value::Object(map.clone()))
        .map_err(|error| format!("serialize plugin storage: {error}"))?;
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, raw).map_err(|error| format!("write plugin storage: {error}"))?;
    std::fs::rename(&temp, path).map_err(|error| format!("activate plugin storage: {error}"))
}

fn ensure_storage_key(key: &str) -> Result<(), String> {
    if key.is_empty() || key.len() > 128 || key.chars().any(|c| c.is_control()) {
        return Err("E_INVALID_KEY".into());
    }
    Ok(())
}

#[tauri::command]
pub fn plugin_storage_get(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    key: String,
) -> Result<serde_json::Value, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "storage.kv")?;
    ensure_storage_key(&key)?;
    let path = storage_file(&state, &plugin_id)?;
    let map = read_storage(&path)?;
    Ok(map.get(&key).cloned().unwrap_or(serde_json::Value::Null))
}

#[tauri::command]
pub fn plugin_storage_set(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    key: String,
    value: serde_json::Value,
) -> Result<bool, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "storage.kv")?;
    ensure_storage_key(&key)?;
    let path = storage_file(&state, &plugin_id)?;
    let mut map = read_storage(&path)?;
    map.insert(key, value);
    write_storage(&path, &map)?;
    Ok(true)
}

#[tauri::command]
pub fn plugin_storage_delete(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    key: String,
) -> Result<bool, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "storage.kv")?;
    ensure_storage_key(&key)?;
    let path = storage_file(&state, &plugin_id)?;
    let mut map = read_storage(&path)?;
    map.remove(&key);
    write_storage(&path, &map)?;
    Ok(true)
}

#[tauri::command]
pub fn plugin_storage_list(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
) -> Result<serde_json::Value, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "storage.kv")?;
    let path = storage_file(&state, &plugin_id)?;
    Ok(serde_json::Value::Object(read_storage(&path)?))
}

fn normalize_dir(path: &Path) -> Result<PathBuf, String> {
    let canonical =
        std::fs::canonicalize(path).map_err(|error| format!("E_INVALID_DIR: {error}"))?;
    if !canonical.is_dir() {
        return Err("E_INVALID_DIR: 不是目录".into());
    }
    Ok(canonical)
}

fn authorized_dir(config: &AppConfig, plugin_id: &str, dir: &Path) -> Result<PathBuf, String> {
    let canonical = normalize_dir(dir)?;
    let allowed = config
        .plugin_authorized_dirs
        .get(plugin_id)
        .cloned()
        .unwrap_or_default();
    if allowed.iter().any(|root| {
        Path::new(root)
            .canonicalize()
            .ok()
            .is_some_and(|root| canonical.starts_with(root))
    }) {
        Ok(canonical)
    } else {
        Err("E_DIR_NOT_AUTHORIZED".into())
    }
}

#[tauri::command]
pub async fn plugin_host_dialog_open(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    options: DialogOptions,
) -> Result<DialogResult, String> {
    let (plugin, _config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &_config, "dialog.open")?;
    let app_for_task = app.clone();
    let directory = options.directory;
    let multiple = options.multiple;
    let title = options.title.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let mut dialog = app_for_task.dialog().file();
        if let Some(title) = title {
            dialog = dialog.set_title(&title);
        }
        if directory {
            if multiple {
                dialog
                    .blocking_pick_folders()
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|path| path.into_path().ok())
                    .collect::<Vec<_>>()
            } else {
                dialog
                    .blocking_pick_folder()
                    .and_then(|path| path.into_path().ok())
                    .into_iter()
                    .collect()
            }
        } else if multiple {
            dialog
                .blocking_pick_files()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|path| path.into_path().ok())
                .collect()
        } else {
            dialog
                .blocking_pick_file()
                .and_then(|path| path.into_path().ok())
                .into_iter()
                .collect()
        }
    })
    .await
    .map_err(|error| format!("dialog task failed: {error}"))?;
    if directory {
        let state_config = state.snapshot().config;
        let mut config = state_config;
        let entry = config
            .plugin_authorized_dirs
            .entry(plugin_id.clone())
            .or_default();
        for path in &picked {
            let value = path.to_string_lossy().into_owned();
            if !entry.iter().any(|existing| existing == &value) {
                entry.push(value);
            }
        }
        state.save(&config)?;
        *state
            .config
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = config;
    }
    Ok(DialogResult {
        paths: picked
            .into_iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect(),
    })
}

#[tauri::command]
pub async fn plugin_host_dialog_save(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    options: DialogOptions,
) -> Result<DialogResult, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "dialog.open")?;
    let app_for_task = app.clone();
    let title = options.title.clone();
    let default_name = options.default_name.clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let mut dialog = app_for_task.dialog().file();
        if let Some(title) = title {
            dialog = dialog.set_title(&title);
        }
        if let Some(name) = default_name {
            dialog = dialog.set_file_name(&name);
        }
        dialog
            .blocking_save_file()
            .and_then(|path| path.into_path().ok())
    })
    .await
    .map_err(|error| format!("dialog task failed: {error}"))?;
    if let Some(parent) = path.as_deref().and_then(Path::parent) {
        if parent.is_dir() {
            let mut config = state.snapshot().config;
            let entry = config
                .plugin_authorized_dirs
                .entry(plugin_id.clone())
                .or_default();
            let value = parent.to_string_lossy().into_owned();
            if !entry.iter().any(|existing| existing == &value) {
                entry.push(value);
            }
            state.save(&config)?;
            *state
                .config
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = config;
        }
    }
    Ok(DialogResult {
        paths: path
            .into_iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect(),
    })
}

#[tauri::command]
pub fn plugin_host_fs_list_images(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    dir_path: String,
) -> Result<AuthorizedImageList, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "fs.read")?;
    let dir = authorized_dir(&config, &plugin_id, Path::new(&dir_path))?;
    let mut files = Vec::new();
    for entry in std::fs::read_dir(&dir)
        .map_err(|error| format!("read authorized dir: {error}"))?
        .flatten()
    {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|value| value.to_str()) else {
            continue;
        };
        if !IMAGE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()) {
            continue;
        }
        let meta = entry
            .metadata()
            .map_err(|error| format!("image metadata: {error}"))?;
        files.push(AuthorizedImage {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: path.to_string_lossy().into_owned(),
            size: meta.len(),
            modified: meta
                .modified()
                .ok()
                .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|value| value.as_millis() as u64)
                .unwrap_or(0),
        });
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(AuthorizedImageList { files })
}

#[tauri::command]
pub fn plugin_host_fs_read_image(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    dir_path: String,
    file_name: String,
) -> Result<AuthorizedImageData, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "fs.read")?;
    let dir = authorized_dir(&config, &plugin_id, Path::new(&dir_path))?;
    let safe = safe_file_name(&file_name)?;
    if !Path::new(&safe)
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
    {
        return Err("E_PATH_TRAVERSAL".into());
    }
    let path = dir.join(&safe);
    if !path.is_file() {
        return Err("E_FILE_NOT_FOUND".into());
    }
    let meta = std::fs::metadata(&path).map_err(|error| format!("image metadata: {error}"))?;
    if meta.len() > 16 * 1024 * 1024 {
        return Err("E_FILE_TOO_LARGE".into());
    }
    let bytes = std::fs::read(&path).map_err(|error| format!("read image: {error}"))?;
    let mime = match path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        _ => "application/octet-stream",
    };
    let (width, height) = image::image_dimensions(&path).unwrap_or((0, 0));
    use base64::Engine;
    Ok(AuthorizedImageData {
        data_url: format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ),
        width,
        height,
    })
}

#[tauri::command]
pub async fn plugin_host_fs_save_image(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    source_path: String,
    default_name: Option<String>,
) -> Result<DialogResult, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "fs.write")?;
    let source = std::fs::canonicalize(&source_path).map_err(|error| format!("source: {error}"))?;
    let allowed = config
        .plugin_authorized_dirs
        .get(&plugin_id)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|value| Path::new(&value).canonicalize().ok())
        .any(|root| source.starts_with(root))
        || source.starts_with(state.data_dir.join("plugin-cache").join(&plugin_id));
    if !allowed {
        return Err("E_PATH_NOT_AUTHORIZED".into());
    }
    let options = DialogOptions {
        default_name,
        ..Default::default()
    };
    plugin_host_dialog_save(app, state, plugin_id, options).await
}

#[tauri::command]
pub fn plugin_host_notify(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    title: String,
    body: String,
) -> Result<bool, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "tray.notify")?;
    let payload = NotifyPayload {
        plugin_id: plugin_id.clone(),
        title,
        body,
    };
    let _ = app.emit("useful-tool://plugin-notify", payload);
    crate::logger::log_with_app(
        &app,
        "INFO",
        "plugins",
        &format!("tray.notify plugin={plugin_id}"),
    );
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(url: &str) -> HttpProxyRequest {
        HttpProxyRequest {
            url: url.into(),
            ..Default::default()
        }
    }

    #[test]
    fn allowed_host_matching_respects_scheme_port_and_wildcards() {
        let allowed = vec![
            "cn.bing.com".to_string(),
            "*.wallhaven.cc".to_string(),
            "127.0.0.1:8080".to_string(),
        ];
        assert!(url_allowed(
            &Url::parse("https://cn.bing.com/HPImageArchive.aspx").unwrap(),
            &allowed
        ));
        assert!(url_allowed(
            &Url::parse("https://th.wallhaven.cc/x").unwrap(),
            &allowed
        ));
        assert!(!url_allowed(
            &Url::parse("https://wallhaven.cc/x").unwrap(),
            &allowed
        ));
        assert!(!url_allowed(
            &Url::parse("http://cn.bing.com:8080/x").unwrap(),
            &allowed
        ));
        assert!(url_allowed(
            &Url::parse("http://127.0.0.1:8080/x").unwrap(),
            &allowed
        ));
        assert!(!url_allowed(
            &Url::parse("http://127.0.0.1:9090/x").unwrap(),
            &allowed
        ));
        assert!(!url_allowed(
            &Url::parse("ftp://cn.bing.com/x").unwrap(),
            &allowed
        ));
    }

    #[test]
    fn response_limit_fails_closed() {
        assert!(ensure_response_limit(Some(4), 4).is_ok());
        assert_eq!(
            ensure_response_limit(Some(5), 4).unwrap_err(),
            "E_RESPONSE_TOO_LARGE"
        );
    }

    #[test]
    fn png_download_bytes_get_png_cache_extension_not_jpg() {
        let image = image::RgbaImage::from_pixel(2, 2, image::Rgba([9, 9, 9, 255]));
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        assert_eq!(
            image_cache_filename("wallpaper-demo.jpg", &bytes.into_inner()).unwrap(),
            "wallpaper-demo.png"
        );
        assert_eq!(
            image_cache_filename("not-an-image.jpg", b"plain bytes").unwrap_err(),
            "E_INVALID_IMAGE: 下载内容不是支持的图片格式（PNG / JPEG / WebP / BMP）"
        );
    }

    #[test]
    fn permission_helper_requires_declared_and_granted_permission() {
        let mut plugin = crate::plugins::PluginView {
            id: "useful.wallpaper".into(),
            name: "今日壁纸".into(),
            version: "1.0.0".into(),
            description: "test".into(),
            entry: "ui/index.html".into(),
            permissions: vec!["http.proxy".into(), "system.wallpaper".into()],
            host_api: vec![],
            sidebar: None,
            allowed_hosts: vec!["cn.bing.com".into()],
            enabled: true,
            valid: true,
            errors: vec![],
            dir: ".".into(),
            origin: PluginOrigin::Local,
            capability_scope: "sandbox".into(),
            native_bindings: vec![],
            keywords: vec![],
            dashboard_widgets: vec![],
            tray_items: vec![],
            policy_blocked: false,
            policy_errors: vec![],
            manifest_sha256: Some("sha".into()),
            reauth_required: false,
        };
        let mut config = AppConfig::default();
        config.plugin_grants.insert(
            plugin.id.clone(),
            crate::app_state::PluginGrant {
                granted_permissions: vec!["system.wallpaper".into()],
                manifest_sha256: "sha".into(),
                installed_at: 1,
            },
        );
        assert!(ensure_plugin_permission(&plugin, &config, "system.wallpaper").is_ok());
        assert_eq!(
            ensure_plugin_permission(&plugin, &config, "http.proxy").unwrap_err(),
            "E_PERMISSION_DENIED: 未授予权限 http.proxy"
        );
        plugin.permissions = vec![];
        assert!(ensure_plugin_permission(&plugin, &config, "system.wallpaper").is_err());
    }

    #[test]
    fn authorized_directory_requires_exact_allowlist_root() {
        let root = std::env::temp_dir().join(format!(
            "useful-tool-plugin-dir-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let mut config = AppConfig::default();
        assert_eq!(
            authorized_dir(&config, "useful.wallpaper", &root).unwrap_err(),
            "E_DIR_NOT_AUTHORIZED"
        );
        config.plugin_authorized_dirs.insert(
            "useful.wallpaper".into(),
            vec![root.to_string_lossy().into_owned()],
        );
        assert!(authorized_dir(&config, "useful.wallpaper", &root).is_ok());
        assert!(authorized_dir(&config, "useful.wallpaper", &root.join("missing")).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn redirect_to_non_allowlisted_host_is_blocked() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let response =
                    "HTTP/1.1 302 Found\r\nLocation: http://evil.invalid/blocked\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                let _ = stream.write_all(response.as_bytes());
            }
        });
        let allowed = vec![format!("127.0.0.1:{port}")];
        let error = http_request_with_limits(
            &request(&format!("http://127.0.0.1:{port}/start")),
            &allowed,
            TEXT_LIMIT,
        )
        .await
        .unwrap_err();
        assert!(error.contains("E_HOST_NOT_ALLOWED"), "{error}");
    }
}
