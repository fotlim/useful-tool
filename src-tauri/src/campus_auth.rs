//! 校园网认证（`useful.campus-auth`）Rust 核心 · Phase 2A
//!
//! 按任务书从零设计的独立实现：
//! - 凭据：Windows DPAPI（`CryptProtectData` / `CryptUnprotectData`）加密后落在
//!   `<dataDir>/secrets/campus-auth.dpapi`，配置文件与日志永不出现明文。
//! - 模板：Dr.COM Web Portal 的可编辑请求模板 + 浏览器 cURL 抓包导入。
//! - 状态：`online | offline | connecting | error | disabled` 状态机。
//! - 守护：仅当 `useful.campus-auth` 插件启用且通过信任策略时才运行；心跳探测
//!   204/302 语义 + 指数退避（2 → 4 → 8 → 16 → 32 → 60 秒封顶）。
//!
//! 本模块不依赖任何外部 campus 模块：输入、输出与状态都在本文件内自洽。

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager, State};

use crate::app_state::{AppConfig, AppState};

// ---------------------------------------------------------------------------
// 常量与小工具
// ---------------------------------------------------------------------------

/// 预装插件 id（与 plugins-builtin/campus-auth/manifest.json 一致）。
pub const CAMPUS_PLUGIN_ID: &str = "useful.campus-auth";
/// 日志模块名（log 中心的模块筛选使用「校园网」）。
pub const CAMPUS_AUTH_MODULE: &str = "campus";
/// 前端可监听的通知事件。
pub const CAMPUS_AUTH_NOTIFICATION_EVENT: &str = "useful-tool://campus-auth-notification";
pub const CAMPUS_AUTH_STATUS_EVENT: &str = "useful-tool://campus-auth-status";
/// 凭据密文文件名；完整路径为 `<dataDir>/secrets/campus-auth.dpapi`。
pub const CREDENTIAL_FILE: &str = "campus-auth.dpapi";
/// 与密文同目录的非敏感元数据（只存账号掩码，不存任何密码材料）。
pub const CREDENTIAL_META_FILE: &str = "campus-auth.meta.json";
/// 模板持久化文件名（位于 `<dataDir>/campus-auth-template.json`）。
pub const TEMPLATE_FILE: &str = "campus-auth-template.json";
pub const SECRETS_DIR: &str = "secrets";
/// DPAPI 的附加熵：把这份密文绑定到 useful-tool 的 campus-auth 用途上。
pub const CAMPUS_DPAPI_ENTROPY: &[u8] = b"useful-tool:campus-auth:v1";
/// 心跳探测地址：期望 204 的公共 generate_204 端点（可在上层配置替换）。
pub const CAMPUS_PROBE_URL: &str = "http://www.gstatic.com/generate_204";
pub const HEARTBEAT_INTERVAL_MS: u64 = 30_000;
pub const LOGIN_TIMEOUT_SECS: u64 = 12;
pub const PROBE_TIMEOUT_SECS: u64 = 2;

/// 状态字段允许的五个取值。
pub const CAMPUS_AUTH_STATES: &[&str] = &["online", "offline", "connecting", "error", "disabled"];

/// 当前 Unix 毫秒时间戳。
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn elapsed_ms(started: Instant) -> u32 {
    started.elapsed().as_millis().min(u32::MAX as u128) as u32
}

pub fn credentials_path(data_dir: &Path) -> PathBuf {
    data_dir.join(SECRETS_DIR).join(CREDENTIAL_FILE)
}

pub fn credential_meta_path(data_dir: &Path) -> PathBuf {
    data_dir.join(SECRETS_DIR).join(CREDENTIAL_META_FILE)
}

pub fn template_path(data_dir: &Path) -> PathBuf {
    data_dir.join(TEMPLATE_FILE)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("E_IO: create {}: {e}", parent.display()))?;
    }
    let mut tmp = path.as_os_str().to_os_string();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    fs::write(&tmp, bytes).map_err(|e| format!("E_IO: write {}: {e}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|e| format!("E_IO: rename {}: {e}", path.display()))
}

// ---------------------------------------------------------------------------
// 1) DPAPI 凭据存储
// ---------------------------------------------------------------------------

/// Windows DPAPI 加密。返回的 blob 只能在同一 Windows 用户（默认 scope）下解开。
///
/// `entropy` 为可选的附加熵（传同一个值才能解开）；传 `None` 则不加熵。
#[cfg(windows)]
pub fn dpapi_protect(data: &[u8], entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    if data.len() > u32::MAX as usize {
        return Err("E_DPAPI: input too large".into());
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let entropy_blob = entropy
        .filter(|e| !e.is_empty())
        .map(|e| CRYPT_INTEGER_BLOB {
            cbData: e.len() as u32,
            pbData: e.as_ptr() as *mut u8,
        });
    let mut output = CRYPT_INTEGER_BLOB::default();
    let result = unsafe {
        CryptProtectData(
            &input,
            std::ptr::null(),
            entropy_blob
                .as_ref()
                .map(|b| b as *const CRYPT_INTEGER_BLOB)
                .unwrap_or(std::ptr::null()),
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if result == 0 {
        return Err(format!(
            "E_DPAPI_PROTECT: CryptProtectData failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    let encrypted = if output.pbData.is_null() {
        Vec::new()
    } else {
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() }
    };
    if !output.pbData.is_null() {
        unsafe {
            let _ = LocalFree(output.pbData as _);
        }
    }
    if encrypted.is_empty() && !data.is_empty() {
        return Err("E_DPAPI_PROTECT: CryptProtectData returned an empty blob".into());
    }
    Ok(encrypted)
}

/// Windows DPAPI 解密，与 [`dpapi_protect`] 对称。
#[cfg(windows)]
pub fn dpapi_unprotect(data: &[u8], entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    if data.len() > u32::MAX as usize {
        return Err("E_DPAPI: input too large".into());
    }
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let entropy_blob = entropy
        .filter(|e| !e.is_empty())
        .map(|e| CRYPT_INTEGER_BLOB {
            cbData: e.len() as u32,
            pbData: e.as_ptr() as *mut u8,
        });
    let mut output = CRYPT_INTEGER_BLOB::default();
    let mut description: *mut u16 = std::ptr::null_mut();
    let result = unsafe {
        CryptUnprotectData(
            &input,
            &mut description,
            entropy_blob
                .as_ref()
                .map(|b| b as *const CRYPT_INTEGER_BLOB)
                .unwrap_or(std::ptr::null()),
            std::ptr::null(),
            std::ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if result == 0 {
        return Err(format!(
            "E_DPAPI_UNPROTECT: CryptUnprotectData failed: {}",
            std::io::Error::last_os_error()
        ));
    }
    let plain = if output.pbData.is_null() {
        Vec::new()
    } else {
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() }
    };
    unsafe {
        if !output.pbData.is_null() {
            let _ = LocalFree(output.pbData as _);
        }
        if !description.is_null() {
            let _ = LocalFree(description as _);
        }
    }
    Ok(plain)
}

// 非 Windows 构建只在开发/单测里用：可逆的弱混淆，明确不是密码学保护。
// 真正的发布目标只有 Windows（Tauri 应用）。
#[cfg(not(windows))]
fn dev_obfuscate(data: &[u8], entropy: Option<&[u8]>) -> Vec<u8> {
    const PREFIX: &[u8] = b"UTDPAPI-DEV-1:";
    let key = entropy.unwrap_or(b"useful-tool-dev");
    let mut out = Vec::with_capacity(PREFIX.len() + data.len());
    out.extend_from_slice(PREFIX);
    for (i, b) in data.iter().enumerate() {
        let k = key[(i % key.len().max(1)) % key.len().max(1)];
        out.push(b ^ k ^ (i as u8));
    }
    out
}

#[cfg(not(windows))]
pub fn dpapi_protect(data: &[u8], entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    Ok(dev_obfuscate(data, entropy))
}

#[cfg(not(windows))]
pub fn dpapi_unprotect(data: &[u8], entropy: Option<&[u8]>) -> Result<Vec<u8>, String> {
    const PREFIX: &[u8] = b"UTDPAPI-DEV-1:";
    if !data.starts_with(PREFIX) {
        return Err("E_DPAPI_UNPROTECT: not a dev DPAPI blob".into());
    }
    let body = &data[PREFIX.len()..];
    let key = entropy.unwrap_or(b"useful-tool-dev");
    Ok(body
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ key[i % key.len().max(1)] ^ (i as u8))
        .collect())
}

/// 加密前的明文数据结构：`{"account":"...","password":"..."}`，整段 JSON 一起进 DPAPI。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct CredentialPayload {
    pub account: String,
    pub password: String,
}

/// 纯函数：把账号密码 JSON 序列化后交给 DPAPI。测试可直接对返回值做往返。
pub fn seal_credentials(
    account: &str,
    password: &str,
    entropy: Option<&[u8]>,
) -> Result<Vec<u8>, String> {
    let payload = CredentialPayload {
        account: account.to_string(),
        password: password.to_string(),
    };
    let plain = serde_json::to_vec(&payload).map_err(|e| format!("E_CREDENTIAL_ENCODE: {e}"))?;
    dpapi_protect(&plain, entropy)
}

/// [`seal_credentials`] 的逆过程。
pub fn unseal_credentials(
    blob: &[u8],
    entropy: Option<&[u8]>,
) -> Result<CredentialPayload, String> {
    let plain = dpapi_unprotect(blob, entropy)?;
    serde_json::from_slice::<CredentialPayload>(&plain)
        .map_err(|e| format!("E_CREDENTIAL_DECODE: {e}"))
}

/// 账号掩码：保留前 2 后 2，中间按原长度补 `*`。例：`1888888889` → `18******89`。
pub fn mask_account(account: &str) -> String {
    let chars: Vec<char> = account.chars().collect();
    let n = chars.len();
    if n == 0 {
        return String::new();
    }
    if n <= 4 {
        return "*".repeat(n);
    }
    let head: String = chars[..2].iter().collect();
    let tail: String = chars[n - 2..].iter().collect();
    format!("{head}{}{tail}", "*".repeat(n - 4))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CampusCredentialInfo {
    pub has_credentials: bool,
    pub account_masked: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CredentialMeta {
    account_masked: String,
}

/// 只读文件元数据，不解密密码。密文存在但元数据缺失时给出保守掩码。
pub fn read_credential_info(data_dir: &Path) -> CampusCredentialInfo {
    let path = credentials_path(data_dir);
    let has = fs::metadata(&path).map(|m| m.len() > 0).unwrap_or(false);
    if !has {
        return CampusCredentialInfo::default();
    }
    let masked = fs::read_to_string(credential_meta_path(data_dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<CredentialMeta>(&raw).ok())
        .map(|m| m.account_masked)
        .unwrap_or_else(|| "****".to_string());
    CampusCredentialInfo {
        has_credentials: true,
        account_masked: masked,
    }
}

/// 写凭据（内部可测入口）：DPAPI 加密 → `<dataDir>/secrets/campus-auth.dpapi`；
/// 同目录只额外写一条账号掩码元数据，不写任何明文账号密码。
pub fn save_credentials_in(
    data_dir: &Path,
    account: &str,
    password: &str,
) -> Result<CampusCredentialInfo, String> {
    let account = account.trim();
    if account.is_empty() {
        return Err("E_ACCOUNT_EMPTY: 账号不能为空".into());
    }
    if password.is_empty() {
        return Err("E_PASSWORD_EMPTY: 密码不能为空".into());
    }
    let blob = seal_credentials(account, password, Some(CAMPUS_DPAPI_ENTROPY))?;
    write_atomic(&credentials_path(data_dir), &blob)?;
    let meta = CredentialMeta {
        account_masked: mask_account(account),
    };
    let meta_raw = serde_json::to_vec(&meta).map_err(|e| e.to_string())?;
    write_atomic(&credential_meta_path(data_dir), &meta_raw)?;
    Ok(CampusCredentialInfo {
        has_credentials: true,
        account_masked: meta.account_masked,
    })
}

/// 读取并解密凭据（只给登录/守护内部用，绝不写日志）。
pub fn load_credentials(data_dir: &Path) -> Result<CredentialPayload, String> {
    let path = credentials_path(data_dir);
    if !path.is_file() {
        return Err("E_NO_CREDENTIALS: 尚未保存校园网凭据".into());
    }
    let blob = fs::read(&path).map_err(|e| format!("E_CREDENTIAL_READ: {e}"))?;
    if blob.is_empty() {
        return Err("E_NO_CREDENTIALS: 校园网凭据文件为空".into());
    }
    unseal_credentials(&blob, Some(CAMPUS_DPAPI_ENTROPY))
}

/// 清除凭据文件与掩码元数据（文件不存在也算成功）。
pub fn clear_credentials_in(data_dir: &Path) -> Result<CampusCredentialInfo, String> {
    for path in [credentials_path(data_dir), credential_meta_path(data_dir)] {
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("E_IO: remove {}: {e}", path.display())),
        }
    }
    Ok(CampusCredentialInfo::default())
}

/// 用磁盘上的凭据文件刷新内存状态的凭据标记（不读明文）。
fn refresh_credential_flags(data_dir: &Path) {
    let info = read_credential_info(data_dir);
    with_status(|s| {
        s.has_credentials = info.has_credentials;
        s.account_masked = info.account_masked;
    });
}

#[tauri::command]
pub fn campus_auth_save_credentials(
    state: State<'_, AppState>,
    account: String,
    password: String,
) -> Result<CampusCredentialInfo, String> {
    let info = save_credentials_in(&state.data_dir, &account, &password)?;
    with_status(|s| {
        s.has_credentials = true;
        s.account_masked = info.account_masked.clone();
    });
    crate::logger::log_info(CAMPUS_AUTH_MODULE, "校园网凭据已加密保存（DPAPI）");
    Ok(info)
}

#[tauri::command]
pub fn campus_auth_credential_info(state: State<'_, AppState>) -> CampusCredentialInfo {
    let info = read_credential_info(&state.data_dir);
    with_status(|s| {
        s.has_credentials = info.has_credentials;
        s.account_masked = info.account_masked.clone();
    });
    info
}

#[tauri::command]
pub fn campus_auth_clear_credentials(
    state: State<'_, AppState>,
) -> Result<CampusCredentialInfo, String> {
    let info = clear_credentials_in(&state.data_dir)?;
    with_status(|s| {
        s.has_credentials = false;
        s.account_masked.clear();
    });
    crate::logger::log_info(CAMPUS_AUTH_MODULE, "校园网凭据已清除");
    Ok(info)
}

// ---------------------------------------------------------------------------
// 2) 请求模板：类型、默认 Dr.COM 模板、渲染
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct HeaderPair {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub value: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TemplatePair {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub value: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SuccessRule {
    pub kind: String,
    #[serde(default)]
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub json_path: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CampusAuthTemplate {
    pub id: String,
    pub name: String,
    pub url: String,
    pub method: String,
    pub encoding: String,
    #[serde(default)]
    pub headers: Vec<HeaderPair>,
    #[serde(default)]
    pub query: Vec<TemplatePair>,
    #[serde(default)]
    pub form: Vec<TemplatePair>,
    #[serde(default)]
    pub success_rules: Vec<SuccessRule>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TemplateContext {
    pub account: String,
    pub password: String,
    pub ip: String,
    pub isp: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RenderedRequest {
    pub url: String,
    pub method: String,
    pub headers: Vec<HeaderPair>,
    pub query_pairs: Vec<TemplatePair>,
    pub form_pairs: Vec<TemplatePair>,
}

const TEMPLATE_PLACEHOLDER_ACCOUNT: &str = "{{account}}";
const TEMPLATE_PLACEHOLDER_PASSWORD: &str = "{{password}}";
const TEMPLATE_PLACEHOLDER_IP: &str = "{{ip}}";
const TEMPLATE_PLACEHOLDER_ISP: &str = "{{isp}}";

/// 单遍替换 `{{account}}` / `{{password}}` / `{{ip}}` / `{{isp}}`。
/// 单遍意味着替换值里自带的 `{{...}}` 文本不会被再次展开（不递归）。
pub fn substitute_placeholders(input: &str, context: &TemplateContext) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < input.len() {
        let rest = &input[i..];
        if rest.starts_with("{{") {
            if let Some(end) = rest[2..].find("}}") {
                let key = &rest[2..2 + end];
                let replacement = match key {
                    "account" => Some(context.account.as_str()),
                    "password" => Some(context.password.as_str()),
                    "ip" => Some(context.ip.as_str()),
                    "isp" => Some(context.isp.as_str()),
                    _ => None,
                };
                if let Some(value) = replacement {
                    out.push_str(value);
                    i += 2 + end + 2;
                    continue;
                }
            }
        }
        if let Some(ch) = rest.chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out
}

/// 用上下文渲染模板：url、header 名/值、query、form 的所有字符串都替换占位符。
pub fn render_template(
    template: &CampusAuthTemplate,
    context: &TemplateContext,
) -> RenderedRequest {
    RenderedRequest {
        url: substitute_placeholders(&template.url, context),
        method: template.method.to_ascii_uppercase(),
        headers: template
            .headers
            .iter()
            .map(|h| HeaderPair {
                name: substitute_placeholders(&h.name, context),
                value: substitute_placeholders(&h.value, context),
            })
            .collect(),
        query_pairs: template
            .query
            .iter()
            .map(|p| TemplatePair {
                name: substitute_placeholders(&p.name, context),
                value: substitute_placeholders(&p.value, context),
            })
            .collect(),
        form_pairs: template
            .form
            .iter()
            .map(|p| TemplatePair {
                name: substitute_placeholders(&p.name, context),
                value: substitute_placeholders(&p.value, context),
            })
            .collect(),
    }
}

/// 中国电信 Dr.COM Web Portal 常见默认模板。
///
/// 常见字段（各校网关参数名略有差异，可在界面用 cURL 抓包导入覆盖）：
/// `DDDDD` 账号、`upass` 密码、`R1/R2/para` 固定参数、`0MKKey` 登录按钮、
/// `wlanuserip` 客户端 IP、`isp` 运营商。
pub fn default_drcom_template() -> CampusAuthTemplate {
    CampusAuthTemplate {
        id: "drcom-web-portal-default".into(),
        name: "中国电信 Dr.COM Web Portal 默认模板".into(),
        url: "http://10.0.0.1/login.cgi".into(),
        method: "POST".into(),
        encoding: "gbk".into(),
        headers: vec![
            HeaderPair {
                name: "Content-Type".into(),
                value: "application/x-www-form-urlencoded; charset=gbk".into(),
            },
            HeaderPair {
                name: "Referer".into(),
                value: "http://10.0.0.1/a79.htm".into(),
            },
        ],
        query: vec![
            TemplatePair {
                name: "callback".into(),
                value: "dr1003".into(),
            },
            TemplatePair {
                name: "wlanuserip".into(),
                value: TEMPLATE_PLACEHOLDER_IP.into(),
            },
            TemplatePair {
                name: "isp".into(),
                value: TEMPLATE_PLACEHOLDER_ISP.into(),
            },
        ],
        form: vec![
            TemplatePair {
                name: "DDDDD".into(),
                value: TEMPLATE_PLACEHOLDER_ACCOUNT.into(),
            },
            TemplatePair {
                name: "upass".into(),
                value: TEMPLATE_PLACEHOLDER_PASSWORD.into(),
            },
            TemplatePair {
                name: "R1".into(),
                value: "0".into(),
            },
            TemplatePair {
                name: "R2".into(),
                value: "1".into(),
            },
            TemplatePair {
                name: "para".into(),
                value: "00".into(),
            },
            TemplatePair {
                name: "0MKKey".into(),
                value: "123456".into(),
            },
            TemplatePair {
                name: "wlanuserip".into(),
                value: TEMPLATE_PLACEHOLDER_IP.into(),
            },
            TemplatePair {
                name: "isp".into(),
                value: TEMPLATE_PLACEHOLDER_ISP.into(),
            },
        ],
        success_rules: vec![
            SuccessRule {
                kind: "keyword".into(),
                value: "登录成功".into(),
                json_path: None,
            },
            SuccessRule {
                kind: "keyword".into(),
                value: "认证成功".into(),
                json_path: None,
            },
            SuccessRule {
                kind: "json".into(),
                value: "ok".into(),
                json_path: Some("result".into()),
            },
        ],
    }
}

/// 取 JSON path 指向的节点。支持 `a.b.c`、`$.a.b`、`data.list[0].name`。
pub fn json_path_get<'a>(root: &'a serde_json::Value, path: &str) -> Option<&'a serde_json::Value> {
    let p = path.trim();
    let p = p.strip_prefix('$').unwrap_or(p);
    if p.is_empty() {
        return Some(root);
    }
    let bytes = p.as_bytes();
    let mut i = 0usize;
    let mut cur = root;
    while i < bytes.len() {
        match bytes[i] {
            b'.' => i += 1,
            b'[' => {
                let end = p[i..].find(']')? + i;
                let inner = p[i + 1..end].trim();
                if inner.starts_with('"') || inner.starts_with('\'') {
                    let key = inner.trim_matches(|c| c == '"' || c == '\'');
                    cur = cur.as_object()?.get(key)?;
                } else {
                    let idx: usize = inner.parse().ok()?;
                    cur = cur.as_array()?.get(idx)?;
                }
                i = end + 1;
            }
            _ => {
                let start = i;
                while i < bytes.len() && bytes[i] != b'.' && bytes[i] != b'[' {
                    i += 1;
                }
                let segment = &p[start..i];
                cur = cur.as_object()?.get(segment)?;
            }
        }
    }
    Some(cur)
}

fn json_value_equals_text(actual: &serde_json::Value, expected: &str) -> bool {
    match serde_json::from_str::<serde_json::Value>(expected) {
        Ok(parsed) => actual == &parsed,
        Err(_) => match actual {
            serde_json::Value::String(s) => s == expected,
            other => other.to_string() == expected,
        },
    }
}

/// 成功规则求值（任一命中即成功；空规则回退为 2xx 成功）。
/// - keyword：响应正文包含 `value`
/// - json：JSON path 上的值等于 `value`
/// - status：HTTP 状态码等于 `value`
pub fn evaluate_success_rules(rules: &[SuccessRule], status_code: u16, body: &str) -> bool {
    if rules.is_empty() {
        return (200..300).contains(&status_code);
    }
    rules.iter().any(|rule| match rule.kind.as_str() {
        "keyword" => !rule.value.is_empty() && body.contains(&rule.value),
        "json" => {
            let Some(path) = rule.json_path.as_deref() else {
                return false;
            };
            let Ok(parsed) = serde_json::from_str::<serde_json::Value>(body) else {
                return false;
            };
            json_path_get(&parsed, path)
                .map(|v| json_value_equals_text(v, &rule.value))
                .unwrap_or(false)
        }
        "status" => rule
            .value
            .trim()
            .parse::<u16>()
            .map(|code| code == status_code)
            .unwrap_or(false),
        _ => false,
    })
}

fn template_invalid(reason: impl Into<String>) -> String {
    format!("E_TEMPLATE_INVALID: {}", reason.into())
}

/// 校验并规范化模板：method → GET|POST、encoding → utf-8|gbk、URL 仅 http(s)。
/// 所有集合字段做上限（≤64/128 条）与空名/换行注入检查。返回规范化后的模板。
pub fn validate_and_normalize_template(
    mut template: CampusAuthTemplate,
) -> Result<CampusAuthTemplate, String> {
    if template.id.trim().is_empty() {
        return Err(template_invalid("id 不能为空"));
    }
    if template.name.trim().is_empty() {
        return Err(template_invalid("name 不能为空"));
    }
    if template.id.chars().count() > 128 || template.name.chars().count() > 128 {
        return Err(template_invalid("id/name 过长"));
    }
    template.method = template.method.trim().to_ascii_uppercase();
    if template.method != "GET" && template.method != "POST" {
        return Err(template_invalid("method 只允许 GET 或 POST"));
    }
    template.encoding = template.encoding.trim().to_ascii_lowercase();
    if template.encoding != "utf-8" && template.encoding != "gbk" {
        return Err(template_invalid("encoding 只允许 utf-8 或 gbk"));
    }
    let sample = TemplateContext {
        account: "account".into(),
        password: "password".into(),
        ip: "127.0.0.1".into(),
        isp: "isp".into(),
    };
    let checked_url = substitute_placeholders(template.url.trim(), &sample);
    if checked_url.is_empty()
        || checked_url
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(template_invalid("url 不能为空或含空白字符"));
    }
    let parsed = reqwest::Url::parse(&checked_url)
        .map_err(|e| template_invalid(format!("url 无效: {e}")))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(template_invalid("url 只允许 http/https"));
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err(template_invalid("url 缺少主机名"));
    }
    if template.headers.len() > 64 {
        return Err(template_invalid("headers 过多"));
    }
    for (i, h) in template.headers.iter().enumerate() {
        if h.name.trim().is_empty() || h.name.len() > 256 {
            return Err(template_invalid(format!("headers[{i}].name 非法")));
        }
        if h.name.contains('\r')
            || h.name.contains('\n')
            || h.value.contains('\r')
            || h.value.contains('\n')
        {
            return Err(template_invalid(format!("headers[{i}] 含换行")));
        }
        reqwest::header::HeaderName::from_bytes(h.name.as_bytes())
            .map_err(|e| template_invalid(format!("headers[{i}].name 非法: {e}")))?;
        reqwest::header::HeaderValue::from_str(&h.value)
            .map_err(|e| template_invalid(format!("headers[{i}].value 非法: {e}")))?;
    }
    for (field, pairs) in [("query", &template.query), ("form", &template.form)] {
        if pairs.len() > 128 {
            return Err(template_invalid(format!("{field} 过多")));
        }
        for (i, p) in pairs.iter().enumerate() {
            if p.name.trim().is_empty() || p.name.len() > 256 || p.value.len() > 8192 {
                return Err(template_invalid(format!("{field}[{i}] 字段非法")));
            }
        }
    }
    if template.success_rules.len() > 32 {
        return Err(template_invalid("successRules 过多"));
    }
    for (i, rule) in template.success_rules.iter().enumerate() {
        match rule.kind.as_str() {
            "keyword" => {
                if rule.value.is_empty() {
                    return Err(template_invalid(format!(
                        "successRules[{i}].value 不能为空"
                    )));
                }
            }
            "json" => {
                if rule.json_path.as_deref().unwrap_or("").trim().is_empty() {
                    return Err(template_invalid(format!("successRules[{i}].jsonPath 必填")));
                }
            }
            "status" => {
                let code: Result<u16, _> = rule.value.trim().parse();
                if !matches!(code, Ok(100..=599)) {
                    return Err(template_invalid(format!(
                        "successRules[{i}].value 不是合法状态码"
                    )));
                }
            }
            other => {
                return Err(template_invalid(format!(
                    "successRules[{i}].kind 不允许: {other}"
                )))
            }
        }
    }
    Ok(template)
}

pub fn load_template(data_dir: &Path) -> CampusAuthTemplate {
    let path = template_path(data_dir);
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(parsed) = serde_json::from_str::<CampusAuthTemplate>(&raw) {
            if let Ok(valid) = validate_and_normalize_template(parsed) {
                return valid;
            }
        }
    }
    default_drcom_template()
}

pub fn save_template_in(
    data_dir: &Path,
    template: CampusAuthTemplate,
) -> Result<CampusAuthTemplate, String> {
    let normalized = validate_and_normalize_template(template)?;
    let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    write_atomic(&template_path(data_dir), raw.as_bytes())?;
    Ok(normalized)
}

#[tauri::command]
pub fn campus_auth_get_template(state: State<'_, AppState>) -> CampusAuthTemplate {
    load_template(&state.data_dir)
}

#[tauri::command]
pub fn campus_auth_save_template(
    state: State<'_, AppState>,
    template: CampusAuthTemplate,
) -> Result<CampusAuthTemplate, String> {
    save_template_in(&state.data_dir, template)
}

#[tauri::command]
pub fn campus_auth_template_export(state: State<'_, AppState>) -> String {
    let template = load_template(&state.data_dir);
    serde_json::to_string_pretty(&template).unwrap_or_default()
}

#[tauri::command]
pub fn campus_auth_template_import(json: String) -> Result<CampusAuthTemplate, String> {
    let parsed: CampusAuthTemplate =
        serde_json::from_str(&json).map_err(|e| format!("E_TEMPLATE_JSON: {e}"))?;
    validate_and_normalize_template(parsed)
}

// ---------------------------------------------------------------------------
// 2b) cURL 抓包 → 模板
// ---------------------------------------------------------------------------

fn curl_err(code: &str, detail: impl std::fmt::Display) -> String {
    format!("E_CURL_{code}: {detail}")
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(input: &str) -> String {
    let b = input.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0usize;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(hi), Some(lo)) = (hex_val(b[i + 1]), hex_val(b[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        if b[i] == b'+' {
            out.push(b' ');
        } else {
            out.push(b[i]);
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn percent_encode_bytes(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len());
    for &b in input {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'*' => {
                out.push(b as char)
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn parse_form_pairs(body: &str) -> Result<Vec<TemplatePair>, String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        return Err(curl_err(
            "BODY",
            "只支持 x-www-form-urlencoded 表单（JSON 请手动建模板）",
        ));
    }
    let mut pairs = Vec::new();
    for part in trimmed.split('&') {
        if part.is_empty() {
            continue;
        }
        let (name, value) = match part.split_once('=') {
            Some((n, v)) => (n, v),
            None => (part, ""),
        };
        pairs.push(TemplatePair {
            name: percent_decode(name),
            value: percent_decode(value),
        });
    }
    Ok(pairs)
}

/// 简单的 shell 风格分词：支持单引号、双引号、反斜杠转义与行尾续行。
fn split_shell_words(input: &str) -> Result<Vec<String>, String> {
    let chars: Vec<char> = input.chars().collect();
    let mut words = Vec::new();
    let mut cur = String::new();
    let mut in_word = false;
    let mut quote: Option<char> = None;
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        match quote {
            None => match c {
                '\'' | '"' => {
                    quote = Some(c);
                    in_word = true;
                }
                '\\' => {
                    i += 1;
                    if i < chars.len() {
                        cur.push(chars[i]);
                        in_word = true;
                    }
                }
                c if c.is_whitespace() => {
                    if in_word {
                        words.push(std::mem::take(&mut cur));
                        in_word = false;
                    }
                }
                _ => {
                    cur.push(c);
                    in_word = true;
                }
            },
            Some('\'') => {
                if c == '\'' {
                    quote = None;
                } else {
                    cur.push(c);
                }
            }
            Some('"') => {
                if c == '"' {
                    quote = None;
                } else if c == '\\' {
                    i += 1;
                    if i < chars.len() {
                        cur.push(chars[i]);
                    }
                } else {
                    cur.push(c);
                }
            }
            _ => unreachable!(),
        }
        i += 1;
    }
    if quote.is_some() {
        return Err(curl_err("QUOTE", "引号未闭合"));
    }
    if in_word {
        words.push(cur);
    }
    Ok(words)
}

fn curl_arg_value(
    tokens: &[String],
    i: &mut usize,
    attached: Option<&str>,
    opt: &str,
) -> Result<String, String> {
    if let Some(v) = attached {
        return Ok(v.to_string());
    }
    *i += 1;
    tokens
        .get(*i)
        .cloned()
        .ok_or_else(|| curl_err("ARG", format!("{opt} 缺少参数")))
}

fn is_account_field(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "ddddd"
            | "username"
            | "user"
            | "userid"
            | "account"
            | "login"
            | "loginname"
            | "email"
            | "mobile"
            | "phone"
            | "studentid"
            | "accountname"
    )
}

fn is_password_field(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "upass" | "password" | "passwd" | "pwd" | "pass" | "userpwd"
    )
}

fn replace_known_secret(value: &str, secret: Option<&str>, placeholder: &str) -> String {
    match secret {
        Some(secret) if !secret.is_empty() && value.contains(secret) => {
            value.replace(secret, placeholder)
        }
        _ => value.to_string(),
    }
}

fn placeholder_pairs(
    pairs: &mut [TemplatePair],
    known_account: Option<&str>,
    known_password: Option<&str>,
) {
    for pair in pairs {
        let lower = pair.name.to_ascii_lowercase();
        if is_account_field(&lower) && !pair.value.is_empty() && !pair.value.contains("{{") {
            pair.value = TEMPLATE_PLACEHOLDER_ACCOUNT.to_string();
            continue;
        }
        if is_password_field(&lower) && !pair.value.is_empty() && !pair.value.contains("{{") {
            pair.value = TEMPLATE_PLACEHOLDER_PASSWORD.to_string();
            continue;
        }
        pair.value = replace_known_secret(&pair.value, known_account, TEMPLATE_PLACEHOLDER_ACCOUNT);
        pair.value =
            replace_known_secret(&pair.value, known_password, TEMPLATE_PLACEHOLDER_PASSWORD);
    }
}

fn placeholder_headers(
    headers: &mut [HeaderPair],
    known_account: Option<&str>,
    known_password: Option<&str>,
) {
    for h in headers {
        h.value = replace_known_secret(&h.value, known_account, TEMPLATE_PLACEHOLDER_ACCOUNT);
        h.value = replace_known_secret(&h.value, known_password, TEMPLATE_PLACEHOLDER_PASSWORD);
    }
}

/// 浏览器 DevTools「Copy as cURL」→ CampusAuthTemplate。
///
/// 支持 `-X/--request`、`-H/--header`、`-d/--data/--data-raw/--data-binary`、
/// `--data-urlencode`、`--url`、`-G/--get`，以及 -A/-e/-b 的常见别名。
/// 已知账号/密码会就地替换成 `{{account}}` / `{{password}}` 占位符；
/// 未提供 known_* 时按常见字段名（DDDDD/upass/username/password…）自动识别。
pub fn parse_curl_to_template(
    curl: &str,
    name: &str,
    known_account: Option<&str>,
    known_password: Option<&str>,
) -> Result<CampusAuthTemplate, String> {
    let normalized = curl.replace("\\\r\n", " ").replace("\\\n", " ");
    let tokens = split_shell_words(&normalized)?;
    if tokens.is_empty() {
        return Err(curl_err("EMPTY", "curl 命令为空"));
    }

    let mut raw_url: Option<String> = None;
    let mut method: Option<String> = None;
    let mut headers: Vec<HeaderPair> = Vec::new();
    let mut data_args: Vec<(String, bool)> = Vec::new();
    let mut get_mode = false;

    let mut i = 0usize;
    while i < tokens.len() {
        let token = &tokens[i];
        let (opt, attached): (String, Option<String>) = if token.starts_with("--") {
            match token.find('=') {
                Some(eq) => (token[..eq].to_string(), Some(token[eq + 1..].to_string())),
                None => (token.clone(), None),
            }
        } else {
            (token.clone(), None)
        };
        match opt.as_str() {
            "-X" | "--request" => {
                let v = curl_arg_value(&tokens, &mut i, attached.as_deref(), &opt)?;
                method = Some(v.trim().to_ascii_uppercase());
            }
            "-H" | "--header" => {
                let v = curl_arg_value(&tokens, &mut i, attached.as_deref(), &opt)?;
                let (hn, hv) = v
                    .split_once(':')
                    .ok_or_else(|| curl_err("HEADER", format!("header 缺少冒号: {v}")))?;
                headers.push(HeaderPair {
                    name: hn.trim().to_string(),
                    value: hv.trim().to_string(),
                });
            }
            "-d" | "--data" | "--data-raw" | "--data-binary" | "--data-ascii" => {
                let v = curl_arg_value(&tokens, &mut i, attached.as_deref(), &opt)?;
                data_args.push((v, false));
            }
            "--data-urlencode" => {
                let v = curl_arg_value(&tokens, &mut i, attached.as_deref(), &opt)?;
                data_args.push((v, true));
            }
            "--url" => {
                let v = curl_arg_value(&tokens, &mut i, attached.as_deref(), &opt)?;
                raw_url = Some(v);
            }
            "-G" | "--get" => get_mode = true,
            "-A" | "--user-agent" => {
                let v = curl_arg_value(&tokens, &mut i, attached.as_deref(), &opt)?;
                headers.push(HeaderPair {
                    name: "User-Agent".into(),
                    value: v,
                });
            }
            "-e" | "--referer" => {
                let v = curl_arg_value(&tokens, &mut i, attached.as_deref(), &opt)?;
                headers.push(HeaderPair {
                    name: "Referer".into(),
                    value: v,
                });
            }
            "-b" | "--cookie" => {
                let v = curl_arg_value(&tokens, &mut i, attached.as_deref(), &opt)?;
                headers.push(HeaderPair {
                    name: "Cookie".into(),
                    value: v,
                });
            }
            "--connect-timeout" | "--max-time" | "--retry" | "-o" | "--output" => {
                let _ = curl_arg_value(&tokens, &mut i, attached.as_deref(), &opt)?;
            }
            t if t.starts_with('-') => { /* 布尔开关与未知选项：忽略 */ }
            _ => {
                if raw_url.is_none()
                    && (token.starts_with("http://") || token.starts_with("https://"))
                {
                    raw_url = Some(token.clone());
                }
            }
        }
        i += 1;
    }

    let raw_url = raw_url.ok_or_else(|| curl_err("URL", "未找到 http(s) URL"))?;
    let mut parsed_url =
        reqwest::Url::parse(&raw_url).map_err(|e| curl_err("URL", format!("URL 无效: {e}")))?;
    if parsed_url.scheme() != "http" && parsed_url.scheme() != "https" {
        return Err(curl_err("URL", "只支持 http/https"));
    }
    let mut query: Vec<TemplatePair> = parsed_url
        .query_pairs()
        .map(|(k, v)| TemplatePair {
            name: k.into_owned(),
            value: v.into_owned(),
        })
        .collect();
    parsed_url.set_query(None);
    parsed_url.set_fragment(None);
    let mut url_string = parsed_url.to_string();

    if data_args.iter().any(|(v, _)| v.starts_with('@')) {
        return Err(curl_err("BODY", "不支持 @文件 形式的 --data"));
    }
    let joined = data_args
        .iter()
        .map(|(v, _)| v.as_str())
        .collect::<Vec<_>>()
        .join("&");
    let mut form = parse_form_pairs(&joined)?;

    let mut form_pairs = if get_mode {
        Vec::new()
    } else {
        std::mem::take(&mut form)
    };
    if get_mode {
        query.append(&mut form);
    }

    let final_method = match method {
        Some(m) => {
            if m != "GET" && m != "POST" {
                return Err(curl_err("METHOD", format!("只支持 GET/POST，收到 {m}")));
            }
            m
        }
        None => {
            if get_mode || data_args.is_empty() {
                "GET".to_string()
            } else {
                "POST".to_string()
            }
        }
    };

    placeholder_pairs(&mut query, known_account, known_password);
    placeholder_pairs(&mut form_pairs, known_account, known_password);
    placeholder_headers(&mut headers, known_account, known_password);
    if let Some(a) = known_account.filter(|v| !v.is_empty()) {
        url_string = url_string.replace(a, TEMPLATE_PLACEHOLDER_ACCOUNT);
    }
    if let Some(p) = known_password.filter(|v| !v.is_empty()) {
        url_string = url_string.replace(p, TEMPLATE_PLACEHOLDER_PASSWORD);
    }

    let has_content_type = headers
        .iter()
        .any(|h| h.name.eq_ignore_ascii_case("content-type"));
    if !has_content_type && !form_pairs.is_empty() {
        headers.push(HeaderPair {
            name: "Content-Type".into(),
            value: "application/x-www-form-urlencoded".into(),
        });
    }
    let encoding = headers
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case("content-type"))
        .map(|h| {
            let lv = h.value.to_ascii_lowercase();
            if lv.contains("gbk") || lv.contains("gb2312") || lv.contains("gb18030") {
                "gbk".to_string()
            } else {
                "utf-8".to_string()
            }
        })
        .unwrap_or_else(|| "utf-8".to_string());

    let template = CampusAuthTemplate {
        id: "curl-import".into(),
        name: if name.trim().is_empty() {
            "cURL 导入模板".to_string()
        } else {
            name.trim().to_string()
        },
        url: url_string,
        method: final_method,
        encoding,
        headers,
        query,
        form: form_pairs,
        success_rules: vec![SuccessRule {
            kind: "status".into(),
            value: "200".into(),
            json_path: None,
        }],
    };
    validate_and_normalize_template(template)
}

// ---------------------------------------------------------------------------
// 3) 状态与登录 / 断开
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CampusAuthStatus {
    /// "online" | "offline" | "connecting" | "error" | "disabled"
    pub state: String,
    pub account_masked: String,
    pub has_credentials: bool,
    pub last_checked_ms: u64,
    pub last_login_ms: u64,
    pub latency_ms: u32,
    pub retry_count: u32,
    pub next_retry_ms: u64,
    pub message: String,
}

impl Default for CampusAuthStatus {
    fn default() -> Self {
        Self {
            state: "disabled".into(),
            account_masked: String::new(),
            has_credentials: false,
            last_checked_ms: 0,
            last_login_ms: 0,
            latency_ms: 0,
            retry_count: 0,
            next_retry_ms: 0,
            message: "校园网守护未启动".into(),
        }
    }
}

/// 全局单例状态：`OnceLock<Mutex<CampusAuthStatus>>`。
pub static CAMPUS_AUTH_STATUS: OnceLock<Mutex<CampusAuthStatus>> = OnceLock::new();

fn status_cell() -> &'static Mutex<CampusAuthStatus> {
    CAMPUS_AUTH_STATUS.get_or_init(|| Mutex::new(CampusAuthStatus::default()))
}

fn with_status<T>(f: impl FnOnce(&mut CampusAuthStatus) -> T) -> T {
    let mut guard = status_cell().lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

/// 当前状态快照（克隆）。
pub fn current_status() -> CampusAuthStatus {
    status_cell()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

/// 手动断开后阻止守护在下一 tick 自动重连；登录会重新打开。
static CAMPUS_MANUAL_DISCONNECT: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn campus_auth_get_status() -> CampusAuthStatus {
    current_status()
}

#[tauri::command]
pub fn campus_auth_disconnect() -> CampusAuthStatus {
    CAMPUS_MANUAL_DISCONNECT.store(true, Ordering::SeqCst);
    stop_campus_guard();
    let now = now_ms();
    with_status(|s| {
        s.state = "offline".into();
        s.message = "已手动断开".into();
        s.last_checked_ms = now;
        s.next_retry_ms = 0;
        s.retry_count = 0;
    });
    current_status()
}

/// 取本机出口 IPv4（UDP connect 只查路由表，不发包）。失败返回 None。
fn detect_local_ipv4() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    Some(socket.local_addr().ok()?.ip().to_string())
}

fn encode_form_pairs(pairs: &[TemplatePair], encoding: &str) -> Result<Vec<u8>, String> {
    let mut out = String::new();
    for (i, pair) in pairs.iter().enumerate() {
        if i > 0 {
            out.push('&');
        }
        out.push_str(&percent_encode_bytes(pair.name.as_bytes()));
        out.push('=');
        let value_bytes: Vec<u8> = if encoding.eq_ignore_ascii_case("gbk") {
            string_to_gbk(&pair.value).unwrap_or_else(|| pair.value.as_bytes().to_vec())
        } else {
            pair.value.as_bytes().to_vec()
        };
        out.push_str(&percent_encode_bytes(&value_bytes));
    }
    Ok(out.into_bytes())
}

fn decode_response_text(
    bytes: &[u8],
    content_type: Option<&str>,
    fallback_encoding: &str,
) -> String {
    let ct = content_type.unwrap_or("").to_ascii_lowercase();
    let gbk = ct.contains("charset=gbk")
        || ct.contains("charset=gb2312")
        || ct.contains("charset=gb18030")
        || (ct.is_empty() && fallback_encoding.eq_ignore_ascii_case("gbk"));
    if gbk {
        if let Some(text) = gbk_to_string(bytes) {
            return text;
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

async fn send_login_request(
    rendered: &RenderedRequest,
    encoding: &str,
) -> Result<(u16, String), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(LOGIN_TIMEOUT_SECS))
        .no_proxy()
        .build()
        .map_err(|e| format!("E_HTTP_CLIENT: {e}"))?;
    let method = rendered.method.to_ascii_uppercase();
    // reqwest 0.13 的 `query` feature 未启用：自己按 x-www-form-urlencoded 规则拼查询串。
    let mut query_pairs: Vec<TemplatePair> = rendered.query_pairs.clone();
    if method == "GET" {
        query_pairs.extend(rendered.form_pairs.iter().cloned());
    }
    let mut url = rendered.url.clone();
    if !query_pairs.is_empty() {
        let qs = encode_form_pairs(&query_pairs, encoding)?;
        let qs = String::from_utf8(qs).map_err(|e| format!("E_HTTP_QUERY: {e}"))?;
        url.push(if url.contains('?') { '&' } else { '?' });
        url.push_str(&qs);
    }
    let mut builder = if method == "GET" {
        client.get(&url)
    } else if method == "POST" {
        client.post(&url)
    } else {
        return Err(format!("E_HTTP_METHOD: 不支持的 method {method}"));
    };
    let mut has_content_type = false;
    for h in &rendered.headers {
        let name = reqwest::header::HeaderName::from_bytes(h.name.as_bytes())
            .map_err(|e| format!("E_HTTP_HEADER: {}: {e}", h.name))?;
        let value = reqwest::header::HeaderValue::from_str(&h.value)
            .map_err(|e| format!("E_HTTP_HEADER: {}: {e}", h.name))?;
        if name.as_str().eq_ignore_ascii_case("content-type") {
            has_content_type = true;
        }
        builder = builder.header(name, value);
    }
    if method == "POST" {
        let body = encode_form_pairs(&rendered.form_pairs, encoding)?;
        if !has_content_type && !rendered.form_pairs.is_empty() {
            builder = builder.header(
                reqwest::header::CONTENT_TYPE,
                "application/x-www-form-urlencoded",
            );
        }
        builder = builder.body(body);
    }
    let response = builder
        .send()
        .await
        .map_err(|e| format!("E_NETWORK: {e}"))?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("E_NETWORK: read body: {e}"))?;
    Ok((
        status,
        decode_response_text(&bytes, content_type.as_deref(), encoding),
    ))
}

/// 登录实现本体（不依赖 Tauri `State`，方便单测与守护循环复用）。
pub async fn campus_auth_login_for_data_dir(data_dir: &Path) -> Result<CampusAuthStatus, String> {
    CAMPUS_MANUAL_DISCONNECT.store(false, Ordering::SeqCst);
    let creds = match load_credentials(data_dir) {
        Ok(c) => c,
        Err(err) => {
            with_status(|s| {
                s.state = "error".into();
                s.has_credentials = false;
                s.message = err.clone();
            });
            return Err(err);
        }
    };
    let template = load_template(data_dir);
    let context = TemplateContext {
        account: creds.account.clone(),
        password: creds.password.clone(),
        ip: detect_local_ipv4().unwrap_or_default(),
        isp: "中国电信".into(),
    };
    let rendered = render_template(&template, &context);
    let masked = mask_account(&creds.account);
    with_status(|s| {
        s.state = "connecting".into();
        s.account_masked = masked.clone();
        s.has_credentials = true;
        s.message = "正在认证…".into();
    });
    let started = Instant::now();
    let response = send_login_request(&rendered, &template.encoding).await;
    let latency = elapsed_ms(started);
    let now = now_ms();
    match response {
        Err(err) => {
            with_status(|s| {
                s.state = "error".into();
                s.last_checked_ms = now;
                s.latency_ms = latency;
                s.account_masked = masked.clone();
                s.has_credentials = true;
                let next = s.retry_count.saturating_add(1);
                s.retry_count = next;
                s.next_retry_ms = now.saturating_add(retry_backoff_secs(next).saturating_mul(1000));
                s.message = err.clone();
            });
            Err(err)
        }
        Ok((status, body)) => {
            if evaluate_success_rules(&template.success_rules, status, &body) {
                with_status(|s| {
                    s.state = "online".into();
                    s.last_checked_ms = now;
                    s.last_login_ms = now;
                    s.latency_ms = latency;
                    s.account_masked = masked.clone();
                    s.has_credentials = true;
                    s.retry_count = 0;
                    s.next_retry_ms = 0;
                    s.message = format!("认证成功（HTTP {status}）");
                });
                Ok(current_status())
            } else {
                let err = format!("E_AUTH_REJECTED: 认证响应未命中成功规则（HTTP {status}）");
                with_status(|s| {
                    s.state = "error".into();
                    s.last_checked_ms = now;
                    s.latency_ms = latency;
                    s.account_masked = masked.clone();
                    s.has_credentials = true;
                    let next = s.retry_count.saturating_add(1);
                    s.retry_count = next;
                    s.next_retry_ms =
                        now.saturating_add(retry_backoff_secs(next).saturating_mul(1000));
                    s.message = err.clone();
                });
                Err(err)
            }
        }
    }
}

#[tauri::command]
pub async fn campus_auth_login(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<CampusAuthStatus, String> {
    let data_dir = state.data_dir.clone();
    let result = campus_auth_login_for_data_dir(&data_dir).await;
    emit_status(&app);
    result
}

// ---------------------------------------------------------------------------
// 4) 心跳探测、退避、守护
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProbeOutcome {
    Online,
    CaptivePortal,
    Offline,
}

/// 对探活 URL 发一次 GET（不跟随重定向、2 秒超时）：
/// - 200/204（2xx）→ Online
/// - 301/302/303/307/308（3xx）→ CaptivePortal（校园网网关劫持/认证页）
/// - 其余状态码、超时、网络错误 → Offline
pub async fn probe_http_status(url: &str) -> ProbeOutcome {
    let client = match reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(PROBE_TIMEOUT_SECS))
        .no_proxy()
        .build()
    {
        Ok(c) => c,
        Err(_) => return ProbeOutcome::Offline,
    };
    match client.get(url).send().await {
        Ok(resp) => match resp.status().as_u16() {
            200..=299 => ProbeOutcome::Online,
            301 | 302 | 303 | 307 | 308 => ProbeOutcome::CaptivePortal,
            _ => ProbeOutcome::Offline,
        },
        Err(_) => ProbeOutcome::Offline,
    }
}

/// 指数退避：0 → 2 → 4 → 8 → 16 → 32 → 60，封顶 60 秒。
/// 入参是「上一档的秒数」（首档传 0）。
pub fn next_backoff_secs(current: u64) -> u64 {
    if current == 0 {
        2
    } else if current < 60 {
        (current.saturating_mul(2)).min(60)
    } else {
        60
    }
}

/// 第 n 次失败（n>=1）对应的退避秒数：2,4,8,16,32,60,60...
pub fn retry_backoff_secs(retry_count: u32) -> u64 {
    let mut current = 0u64;
    for _ in 0..retry_count.max(1) {
        current = next_backoff_secs(current);
    }
    current
}

/// 把一次探测结果写进给定状态（纯函数，单测可传局部状态）。
fn apply_probe_outcome(status: &mut CampusAuthStatus, outcome: ProbeOutcome, at_ms: u64) {
    status.last_checked_ms = at_ms;
    match outcome {
        ProbeOutcome::Online => {
            status.state = "online".into();
            status.retry_count = 0;
            status.next_retry_ms = 0;
            status.message = "网络在线".into();
        }
        ProbeOutcome::CaptivePortal => {
            status.state = "offline".into();
            let next = status.retry_count.saturating_add(1);
            status.retry_count = next;
            status.next_retry_ms =
                at_ms.saturating_add(retry_backoff_secs(next).saturating_mul(1000));
            status.message = "检测到认证门户，需要登录".into();
        }
        ProbeOutcome::Offline => {
            status.state = "offline".into();
            let next = status.retry_count.saturating_add(1);
            status.retry_count = next;
            status.next_retry_ms =
                at_ms.saturating_add(retry_backoff_secs(next).saturating_mul(1000));
            status.message = "网络不可达".into();
        }
    }
}

/// 更新全局状态并返回更新后的快照。
pub fn record_probe_result(outcome: ProbeOutcome) -> CampusAuthStatus {
    let now = now_ms();
    with_status(|s| apply_probe_outcome(s, outcome, now));
    current_status()
}

/// 守护运行开关：`running` 表示守护被允许运行，`generation` 每次 start/stop 递增。
pub struct GuardController {
    pub running: AtomicBool,
    pub generation: AtomicU64,
}

impl GuardController {
    pub const fn new() -> Self {
        Self {
            running: AtomicBool::new(false),
            generation: AtomicU64::new(0),
        }
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// 按配置同步：允许且未运行 → 启动新 generation；不允许且运行 → 停止并递增
    /// generation（旧循环据此视作已取消）。返回同步后「是否允许运行」。
    pub fn sync_with_config(&self, config: &AppConfig) -> bool {
        let allowed = campus_plugin_allowed(config);
        let was_running = self.running.load(Ordering::SeqCst);
        match (allowed, was_running) {
            (true, false) => {
                self.generation.fetch_add(1, Ordering::SeqCst);
                self.running.store(true, Ordering::SeqCst);
            }
            (false, true) => {
                self.running.store(false, Ordering::SeqCst);
                self.generation.fetch_add(1, Ordering::SeqCst);
            }
            _ => {}
        }
        allowed
    }

    pub fn stop(&self) -> bool {
        let was = self.running.swap(false, Ordering::SeqCst);
        if was {
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
        was
    }
}

impl Default for GuardController {
    fn default() -> Self {
        Self::new()
    }
}

pub static CAMPUS_GUARD: OnceLock<GuardController> = OnceLock::new();

pub fn campus_guard() -> &'static GuardController {
    CAMPUS_GUARD.get_or_init(GuardController::new)
}

pub fn guard_is_running() -> bool {
    campus_guard().is_running()
}

pub fn stop_campus_guard() {
    campus_guard().stop();
}

fn synthetic_campus_plugin_view(enabled: bool) -> crate::plugins::PluginView {
    crate::plugins::PluginView {
        id: CAMPUS_PLUGIN_ID.into(),
        name: "校园网认证".into(),
        version: "1.0.0".into(),
        description: "Dr.COM 校园网自动登录、心跳保持与断线重连。".into(),
        entry: "ui/index.html".into(),
        permissions: vec!["network.local".into(), "storage.kv".into()],
        host_api: vec!["theme.tokens".into(), "tray.notify".into()],
        sidebar: None,
        allowed_hosts: Vec::new(),
        enabled,
        valid: true,
        errors: Vec::new(),
        dir: String::new(),
        origin: crate::plugins::PluginOrigin::Builtin,
        capability_scope: "native".into(),
        native_bindings: vec!["dpapi:campus-auth".into(), "helper:network".into()],
        keywords: vec!["drcom".into(), "校园网".into()],
        dashboard_widgets: Vec::new(),
        tray_items: Vec::new(),
        policy_blocked: false,
        policy_errors: Vec::new(),
    }
}

/// 校园网守护是否允许运行：插件启用（缺省视为启用）且通过当前 pluginTrustMode
/// 的策略评估（内置插件在 strict 下仍被信任）。
pub fn campus_plugin_allowed(config: &AppConfig) -> bool {
    let enabled = config
        .plugin_states
        .get(CAMPUS_PLUGIN_ID)
        .map(|state| state.enabled)
        .unwrap_or(true);
    if !enabled {
        return false;
    }
    let policy = crate::plugins::policy_for_mode(&config.plugin_trust_mode);
    policy.evaluate(&synthetic_campus_plugin_view(true)).allowed
}

/// 纯同步入口（含状态镜像）：返回是否允许，并按结果更新 CAMPUS_GUARD 与状态机。
pub fn sync_guard_with_config(config: &AppConfig) -> bool {
    let allowed = campus_guard().sync_with_config(config);
    if !allowed {
        with_status(|s| {
            if s.state != "disabled" {
                s.state = "disabled".into();
                s.message = "插件已禁用，守护已停止".into();
                s.next_retry_ms = 0;
            }
        });
    } else {
        with_status(|s| {
            if s.state == "disabled" {
                s.state = "offline".into();
                s.message = "等待网络检测".into();
                s.next_retry_ms = 0;
            }
        });
    }
    allowed
}

/// 守护失败提示：写日志 + 发通知事件 + 刷新托盘菜单文本。
pub fn on_guard_failure(app: &tauri::AppHandle, message: &str) {
    crate::logger::log_with_app(app, "WARN", CAMPUS_AUTH_MODULE, message);
    let payload = serde_json::json!({
        "title": "校园网认证",
        "body": message,
    });
    let _ = app.emit(CAMPUS_AUTH_NOTIFICATION_EVENT, payload);
    let _ = crate::tray::refresh_tray_menu(app);
}

/// 把当前 CampusAuthStatus 推给前端并刷新托盘状态文案。
pub fn emit_status(app: &tauri::AppHandle) {
    let _ = app.emit(CAMPUS_AUTH_STATUS_EVENT, current_status());
    let _ = crate::tray::refresh_tray_menu(app);
}

/// 托盘状态项显示文本（由托盘/前端按需调用）。
pub fn status_label_for(status: &CampusAuthStatus) -> String {
    let suffix = match status.state.as_str() {
        "online" => "已认证",
        "connecting" => "认证中…",
        "offline" => "已离线",
        "error" => "异常",
        "disabled" => "已禁用",
        _ => "未知",
    };
    format!("校园网在线状态 · {suffix}")
}

pub fn status_label() -> String {
    status_label_for(&current_status())
}

static SUPERVISOR_STARTED: AtomicBool = AtomicBool::new(false);

/// 启动后台守护监督循环（幂等：重复调用只启动一次）。
/// 每秒读 `AppState.snapshot().config`：插件被禁用 → `sync_guard_with_config`
/// 置 stopped + generation 递增，本轮直接跳过；启用时按状态机做心跳/重登。
pub fn start_campus_guard_supervisor(app: tauri::AppHandle) {
    if SUPERVISOR_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        campus_guard_supervisor_loop(app).await;
    });
}

async fn campus_guard_supervisor_loop(app: tauri::AppHandle) {
    let mut ticker = tokio::time::interval(Duration::from_secs(1));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        ticker.tick().await;
        let config = app.state::<AppState>().snapshot().config;
        let allowed = sync_guard_with_config(&config);
        emit_status(&app);
        if !allowed || CAMPUS_MANUAL_DISCONNECT.load(Ordering::SeqCst) {
            continue;
        }
        let data_dir = app.state::<AppState>().data_dir.clone();
        refresh_credential_flags(&data_dir);
        let snapshot = current_status();
        let now = now_ms();
        match snapshot.state.as_str() {
            "disabled" => {
                with_status(|s| {
                    s.state = "offline".into();
                    s.message = "等待网络检测".into();
                    s.next_retry_ms = 0;
                });
            }
            "online" => {
                if now.saturating_sub(snapshot.last_checked_ms) >= HEARTBEAT_INTERVAL_MS {
                    let started = Instant::now();
                    let outcome = probe_http_status(CAMPUS_PROBE_URL).await;
                    let latency = elapsed_ms(started);
                    record_probe_result(outcome);
                    with_status(|s| s.latency_ms = latency);
                    if outcome != ProbeOutcome::Online {
                        on_guard_failure(&app, &current_status().message);
                    }
                }
            }
            "offline" | "error" => {
                if now >= snapshot.next_retry_ms {
                    if snapshot.has_credentials {
                        let _ = campus_auth_login_for_data_dir(&data_dir).await;
                    } else {
                        with_status(|s| s.message = "未配置校园网凭据".into());
                    }
                }
            }
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------
// GBK 辅助（Windows 用 MultiByteToWideChar / WideCharToMultiByte，CodePage 936）
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod gbk_win {
    #[link(name = "kernel32")]
    extern "system" {
        fn MultiByteToWideChar(
            code_page: u32,
            dw_flags: u32,
            lp_multi_byte_str: *const u8,
            cb_multi_byte: i32,
            lp_wide_char_str: *mut u16,
            cch_wide_char: i32,
        ) -> i32;
        fn WideCharToMultiByte(
            code_page: u32,
            dw_flags: u32,
            lp_wide_char_str: *const u16,
            cch_wide_char: i32,
            lp_multi_byte_str: *mut u8,
            cb_multi_byte: i32,
            lp_default_char: *const u8,
            lp_used_default_char: *mut i32,
        ) -> i32;
    }

    pub fn bytes_to_string(bytes: &[u8]) -> Option<String> {
        if bytes.is_empty() {
            return Some(String::new());
        }
        unsafe {
            let needed = MultiByteToWideChar(
                936,
                0,
                bytes.as_ptr(),
                bytes.len() as i32,
                std::ptr::null_mut(),
                0,
            );
            if needed <= 0 {
                return None;
            }
            let mut wide = vec![0u16; needed as usize];
            let written = MultiByteToWideChar(
                936,
                0,
                bytes.as_ptr(),
                bytes.len() as i32,
                wide.as_mut_ptr(),
                needed,
            );
            if written <= 0 {
                return None;
            }
            wide.truncate(written as usize);
            Some(String::from_utf16_lossy(&wide))
        }
    }

    pub fn string_to_bytes(text: &str) -> Option<Vec<u8>> {
        if text.is_empty() {
            return Some(Vec::new());
        }
        let wide: Vec<u16> = text.encode_utf16().collect();
        unsafe {
            let needed = WideCharToMultiByte(
                936,
                0,
                wide.as_ptr(),
                wide.len() as i32,
                std::ptr::null_mut(),
                0,
                std::ptr::null(),
                std::ptr::null_mut(),
            );
            if needed <= 0 {
                return None;
            }
            let mut out = vec![0u8; needed as usize];
            let written = WideCharToMultiByte(
                936,
                0,
                wide.as_ptr(),
                wide.len() as i32,
                out.as_mut_ptr(),
                needed,
                std::ptr::null(),
                std::ptr::null_mut(),
            );
            if written <= 0 {
                return None;
            }
            out.truncate(written as usize);
            Some(out)
        }
    }
}

#[cfg(windows)]
fn gbk_to_string(bytes: &[u8]) -> Option<String> {
    gbk_win::bytes_to_string(bytes)
}

#[cfg(not(windows))]
fn gbk_to_string(_bytes: &[u8]) -> Option<String> {
    None
}

#[cfg(windows)]
fn string_to_gbk(text: &str) -> Option<Vec<u8>> {
    gbk_win::string_to_bytes(text)
}

#[cfg(not(windows))]
fn string_to_gbk(_text: &str) -> Option<Vec<u8>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::thread;

    fn temp_data_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "useful-tool-campus-auth-test-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn spawn_http_once(response: String) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }
        });
        format!("http://{addr}/probe")
    }

    // ---- 1) DPAPI ----

    #[test]
    fn dpapi_roundtrip() {
        let data = b"useful-tool campus-auth dpapi roundtrip \xe4\xb8\xad\xe6\x96\x87";
        let blob = dpapi_protect(data, Some(b"campus-entropy")).expect("dpapi protect");
        assert_ne!(blob, data);
        assert_eq!(
            dpapi_unprotect(&blob, Some(b"campus-entropy")).expect("dpapi unprotect"),
            data
        );
        if cfg!(windows) {
            assert!(dpapi_unprotect(&blob, Some(b"wrong-entropy")).is_err());
        }
        let plain_blob = dpapi_protect(data, None).expect("dpapi protect without entropy");
        assert_eq!(dpapi_unprotect(&plain_blob, None).unwrap(), data);
    }

    #[test]
    fn seal_credentials_roundtrip() {
        let blob = seal_credentials("1888888889", "p@ssw0rd!", Some(CAMPUS_DPAPI_ENTROPY)).unwrap();
        let back = unseal_credentials(&blob, Some(CAMPUS_DPAPI_ENTROPY)).unwrap();
        assert_eq!(back.account, "1888888889");
        assert_eq!(back.password, "p@ssw0rd!");
    }

    #[test]
    fn mask_account_keeps_first_two_and_last_two() {
        assert_eq!(mask_account("1888888889"), "18******89");
        assert_eq!(mask_account("abc"), "***");
        assert_eq!(mask_account(""), "");
    }

    #[test]
    fn credential_file_lifecycle_has_no_plaintext() {
        let dir = temp_data_dir("cred");
        assert!(!read_credential_info(&dir).has_credentials);
        let info = save_credentials_in(&dir, "1888888889", "S3cretPassword!").unwrap();
        assert!(info.has_credentials);
        assert_eq!(info.account_masked, "18******89");
        assert_eq!(
            credentials_path(&dir),
            dir.join("secrets").join("campus-auth.dpapi")
        );
        assert!(credentials_path(&dir).is_file());

        let raw = fs::read(credentials_path(&dir)).unwrap();
        assert!(!raw
            .windows("S3cretPassword!".len())
            .any(|w| w == b"S3cretPassword!"));
        let meta = fs::read_to_string(credential_meta_path(&dir)).unwrap();
        assert!(!meta.contains("S3cretPassword!"));
        assert!(!meta.contains("1888888889"));

        let again = read_credential_info(&dir);
        assert_eq!(again, info);
        let loaded = load_credentials(&dir).unwrap();
        assert_eq!(loaded.account, "1888888889");
        assert_eq!(loaded.password, "S3cretPassword!");

        let cleared = clear_credentials_in(&dir).unwrap();
        assert!(!cleared.has_credentials);
        assert!(!credentials_path(&dir).exists());
        assert!(load_credentials(&dir)
            .unwrap_err()
            .contains("E_NO_CREDENTIALS"));
        let _ = fs::remove_dir_all(&dir);
    }

    // ---- 2) 模板 ----

    #[test]
    fn template_variable_replacement() {
        let template = CampusAuthTemplate {
            id: "tpl-test".into(),
            name: "变量替换测试".into(),
            url: "https://portal.example/{{account}}/login?ip={{ip}}&isp={{isp}}&pw={{password}}"
                .into(),
            method: "post".into(),
            encoding: "UTF-8".into(),
            headers: vec![HeaderPair {
                name: "X-Account".into(),
                value: "{{account}}".into(),
            }],
            query: vec![TemplatePair {
                name: "who".into(),
                value: "{{account}}".into(),
            }],
            form: vec![
                TemplatePair {
                    name: "DDDDD".into(),
                    value: "{{account}}".into(),
                },
                TemplatePair {
                    name: "upass".into(),
                    value: "{{password}}".into(),
                },
                TemplatePair {
                    name: "wlanuserip".into(),
                    value: "{{ip}}".into(),
                },
                TemplatePair {
                    name: "isp".into(),
                    value: "{{isp}}".into(),
                },
            ],
            success_rules: vec![SuccessRule {
                kind: "status".into(),
                value: "200".into(),
                json_path: None,
            }],
        };
        let context = TemplateContext {
            account: "alice@example.com".into(),
            password: "s3cret".into(),
            ip: "10.1.2.3".into(),
            isp: "cernet".into(),
        };
        let rendered = render_template(&template, &context);
        assert_eq!(rendered.method, "POST");
        assert_eq!(
            rendered.url,
            "https://portal.example/alice@example.com/login?ip=10.1.2.3&isp=cernet&pw=s3cret"
        );
        assert_eq!(rendered.headers[0].value, "alice@example.com");
        assert_eq!(rendered.query_pairs[0].value, "alice@example.com");
        assert_eq!(rendered.form_pairs[0].value, "alice@example.com");
        assert_eq!(rendered.form_pairs[1].value, "s3cret");
        assert_eq!(rendered.form_pairs[2].value, "10.1.2.3");
        assert_eq!(rendered.form_pairs[3].value, "cernet");
        // 单遍替换：密码值里自带的占位符不会被递归展开
        let ctx = TemplateContext {
            password: "{{ip}}".into(),
            ..Default::default()
        };
        assert_eq!(substitute_placeholders("{{password}}", &ctx), "{{ip}}");
        assert_eq!(substitute_placeholders("{{unknown}}", &ctx), "{{unknown}}");
    }

    #[test]
    fn default_drcom_template_valid_and_uses_all_placeholders() {
        let t = default_drcom_template();
        let normalized = validate_and_normalize_template(t.clone()).unwrap();
        assert_eq!(normalized.method, "POST");
        assert_eq!(normalized.encoding, "gbk");
        let text = serde_json::to_string(&t).unwrap();
        for placeholder in ["{{account}}", "{{password}}", "{{ip}}", "{{isp}}"] {
            assert!(text.contains(placeholder), "missing {placeholder}");
        }
        let ctx = TemplateContext {
            account: "a".into(),
            password: "p".into(),
            ip: "1.2.3.4".into(),
            isp: "ct".into(),
        };
        let rendered = render_template(&t, &ctx);
        let all = serde_json::to_string(&rendered).unwrap();
        assert!(!all.contains("{{account}}"));
        assert!(!all.contains("{{password}}"));
        assert!(!all.contains("{{ip}}"));
        assert!(!all.contains("{{isp}}"));
        assert!(rendered
            .form_pairs
            .iter()
            .any(|p| p.name == "DDDDD" && p.value == "a"));
        assert!(rendered
            .form_pairs
            .iter()
            .any(|p| p.name == "upass" && p.value == "p"));
    }

    #[test]
    fn success_rules_evaluate_keyword_json_status() {
        assert!(evaluate_success_rules(
            &[SuccessRule {
                kind: "keyword".into(),
                value: "登录成功".into(),
                json_path: None
            }],
            200,
            "xx登录成功yy"
        ));
        assert!(!evaluate_success_rules(
            &[SuccessRule {
                kind: "keyword".into(),
                value: "登录成功".into(),
                json_path: None
            }],
            200,
            "密码错误"
        ));
        let json_rule = SuccessRule {
            kind: "json".into(),
            value: "ok".into(),
            json_path: Some("result".into()),
        };
        assert!(evaluate_success_rules(
            &[json_rule.clone()],
            200,
            r#"{"result":"ok"}"#
        ));
        assert!(!evaluate_success_rules(
            &[json_rule],
            200,
            r#"{"result":"fail"}"#
        ));
        assert!(evaluate_success_rules(
            &[SuccessRule {
                kind: "json".into(),
                value: "0".into(),
                json_path: Some("data.list[0].code".into())
            }],
            200,
            r#"{"data":{"list":[{"code":0}]}}"#
        ));
        assert!(evaluate_success_rules(
            &[SuccessRule {
                kind: "status".into(),
                value: "204".into(),
                json_path: None
            }],
            204,
            ""
        ));
        assert!(!evaluate_success_rules(
            &[SuccessRule {
                kind: "status".into(),
                value: "204".into(),
                json_path: None
            }],
            200,
            ""
        ));
        assert!(evaluate_success_rules(&[], 200, ""));
        assert!(!evaluate_success_rules(&[], 500, ""));
        assert_eq!(
            json_path_get(&serde_json::json!({"a": {"b": [10, 20]}}), "$.a.b[1]"),
            Some(&serde_json::json!(20))
        );
    }

    #[test]
    fn template_validation_rejects_bad_fields() {
        let mut bad = default_drcom_template();
        bad.method = "DELETE".into();
        assert!(validate_and_normalize_template(bad)
            .unwrap_err()
            .contains("method"));
        let mut bad = default_drcom_template();
        bad.encoding = "latin-1".into();
        assert!(validate_and_normalize_template(bad)
            .unwrap_err()
            .contains("encoding"));
        let mut bad = default_drcom_template();
        bad.url = "ftp://10.0.0.1/login".into();
        assert!(validate_and_normalize_template(bad)
            .unwrap_err()
            .contains("http"));
        let mut bad = default_drcom_template();
        bad.success_rules = vec![SuccessRule {
            kind: "json".into(),
            value: "ok".into(),
            json_path: None,
        }];
        assert!(validate_and_normalize_template(bad)
            .unwrap_err()
            .contains("jsonPath"));
        let mut bad = default_drcom_template();
        bad.headers = vec![HeaderPair {
            name: "Bad\r\nName".into(),
            value: "x".into(),
        }];
        assert!(validate_and_normalize_template(bad).is_err());
        assert!(campus_auth_template_import("{".into()).is_err());
    }

    #[test]
    fn template_json_is_camel_case_and_file_roundtrip() {
        let v = serde_json::to_value(default_drcom_template()).unwrap();
        assert!(v.get("successRules").is_some());
        assert!(v["successRules"][2].get("jsonPath").is_some());
        assert!(v["successRules"][0].get("jsonPath").is_none()); // skip_serializing_if none
        let json = serde_json::to_string(&default_drcom_template()).unwrap();
        let parsed = campus_auth_template_import(json).unwrap();
        assert_eq!(parsed, default_drcom_template());

        let dir = temp_data_dir("tpl");
        assert_eq!(load_template(&dir), default_drcom_template());
        let mut changed = default_drcom_template();
        changed.name = "我的模板".into();
        save_template_in(&dir, changed.clone()).unwrap();
        assert_eq!(load_template(&dir).name, "我的模板");
        fs::write(template_path(&dir), b"not json").unwrap();
        assert_eq!(load_template(&dir), default_drcom_template());
        let _ = fs::remove_dir_all(&dir);
    }

    // ---- 2b) cURL 解析 ----

    #[test]
    fn curl_parse() {
        let curl = r#"curl 'http://10.0.0.1/login.cgi?callback=dr1003&wlanuserip=10.1.2.3' \
  -H 'Content-Type: application/x-www-form-urlencoded; charset=gbk' \
  -H 'User-Agent: Mozilla/5.0' \
  --data-raw 'DDDDD=1888888889&upass=hunter2&R1=0&R2=1' \
  -X POST"#;
        let t =
            parse_curl_to_template(curl, "抓包模板", Some("1888888889"), Some("hunter2")).unwrap();
        assert_eq!(t.name, "抓包模板");
        assert_eq!(t.method, "POST");
        assert_eq!(t.encoding, "gbk");
        assert_eq!(t.url, "http://10.0.0.1/login.cgi");
        assert!(t
            .headers
            .iter()
            .any(|h| h.name == "User-Agent" && h.value == "Mozilla/5.0"));
        assert!(t
            .query
            .iter()
            .any(|p| p.name == "callback" && p.value == "dr1003"));
        assert!(t
            .query
            .iter()
            .any(|p| p.name == "wlanuserip" && p.value == "10.1.2.3"));
        assert_eq!(
            t.form.iter().find(|p| p.name == "DDDDD").unwrap().value,
            "{{account}}"
        );
        assert_eq!(
            t.form.iter().find(|p| p.name == "upass").unwrap().value,
            "{{password}}"
        );
        assert_eq!(t.form.iter().find(|p| p.name == "R1").unwrap().value, "0");
        assert_eq!(t.success_rules[0].kind, "status");
    }

    #[test]
    fn curl_parse_data_urlencode_and_get() {
        let curl = r#"curl --get --data-urlencode 'username=alice' --data-urlencode 'password=pa ss' http://portal.example/check"#;
        let t = parse_curl_to_template(curl, "get 模板", Some("alice"), Some("pa ss")).unwrap();
        assert_eq!(t.method, "GET");
        assert!(t.form.is_empty());
        assert!(t
            .query
            .iter()
            .any(|p| p.name == "username" && p.value == "{{account}}"));
        assert!(t
            .query
            .iter()
            .any(|p| p.name == "password" && p.value == "{{password}}"));

        // 不传 known_* 时按常见字段名自动识别占位符
        let curl2 = "curl --data 'DDDDD=bob&upass=pw123' http://10.0.0.1/login";
        let t2 = parse_curl_to_template(curl2, "auto", None, None).unwrap();
        assert_eq!(t2.form[0].value, "{{account}}");
        assert_eq!(t2.form[1].value, "{{password}}");
    }

    #[test]
    fn curl_parse_rejects_bad_input() {
        assert!(parse_curl_to_template("curl -X POST", "x", None, None).is_err());
        assert!(
            parse_curl_to_template("curl -X PUT http://10.0.0.1/x -d 'a=b'", "x", None, None)
                .unwrap_err()
                .contains("METHOD")
        );
        assert!(
            parse_curl_to_template("curl 'http://x' --data-raw '{\"a\":1}'", "x", None, None)
                .is_err()
        );
    }

    // ---- 3) 退避 ----

    #[test]
    fn backoff_sequence() {
        let mut current = 0u64;
        let mut got = Vec::new();
        for _ in 0..7 {
            current = next_backoff_secs(current);
            got.push(current);
        }
        assert_eq!(got, vec![2, 4, 8, 16, 32, 60, 60]);
        assert_eq!(retry_backoff_secs(1), 2);
        assert_eq!(retry_backoff_secs(2), 4);
        assert_eq!(retry_backoff_secs(5), 32);
        assert_eq!(retry_backoff_secs(6), 60);
        assert_eq!(next_backoff_secs(u64::MAX), 60);
    }

    // ---- 4) 回环探测 ----

    #[tokio::test]
    async fn loopback_204_302_probe_state_machine() {
        let url = spawn_http_once(
            "HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
        );
        let online = probe_http_status(&url).await;
        assert_eq!(online, ProbeOutcome::Online);

        let url = spawn_http_once(
            "HTTP/1.1 302 Found\r\nLocation: http://portal.example/login\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
        );
        let captive = probe_http_status(&url).await;
        assert_eq!(captive, ProbeOutcome::CaptivePortal);

        let mut status = CampusAuthStatus {
            state: "offline".into(),
            has_credentials: true,
            ..Default::default()
        };
        apply_probe_outcome(&mut status, online, 1_000);
        assert_eq!(status.state, "online");
        assert_eq!(status.retry_count, 0);
        assert_eq!(status.last_checked_ms, 1_000);
        apply_probe_outcome(&mut status, captive, 2_000);
        assert_eq!(status.state, "offline");
        assert_eq!(status.retry_count, 1);
        assert!(status.message.contains("认证门户"));
        assert!(status.next_retry_ms > 2_000);
        apply_probe_outcome(&mut status, ProbeOutcome::Offline, 3_000);
        assert_eq!(status.state, "offline");
        assert_eq!(status.retry_count, 2);
    }

    #[tokio::test]
    async fn loopback_200_is_online() {
        let url = spawn_http_once(
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".into(),
        );
        assert_eq!(probe_http_status(&url).await, ProbeOutcome::Online);
    }

    // ---- 4b) 守护同步 ----

    #[test]
    fn guard_sync_disabled_stops() {
        let mut cfg = AppConfig::default();
        assert!(campus_plugin_allowed(&cfg));
        let ctl = GuardController::new();
        assert!(!ctl.is_running());
        assert!(ctl.sync_with_config(&cfg));
        assert!(ctl.is_running());
        let g1 = ctl.generation();

        cfg.plugin_states.get_mut(CAMPUS_PLUGIN_ID).unwrap().enabled = false;
        assert!(!campus_plugin_allowed(&cfg));
        assert!(!ctl.sync_with_config(&cfg));
        assert!(!ctl.is_running());
        assert!(ctl.generation() > g1);

        // 再启用 → 新 generation 重启
        cfg.plugin_states.get_mut(CAMPUS_PLUGIN_ID).unwrap().enabled = true;
        assert!(ctl.sync_with_config(&cfg));
        let g2 = ctl.generation();
        assert!(g2 > g1);
        assert!(ctl.stop());
        assert!(!ctl.is_running());
        assert_eq!(ctl.generation(), g2 + 1);
    }

    #[test]
    fn campus_plugin_allowed_honours_enabled_and_trust_mode() {
        let cfg = AppConfig::default();
        assert!(campus_plugin_allowed(&cfg));
        let mut strict = cfg.clone();
        strict.plugin_trust_mode = "strict".into();
        assert!(
            campus_plugin_allowed(&strict),
            "builtin stays trusted in strict"
        );
        let mut missing = cfg.clone();
        missing.plugin_states.remove(CAMPUS_PLUGIN_ID);
        assert!(
            campus_plugin_allowed(&missing),
            "missing state defaults to enabled"
        );
    }

    #[test]
    fn status_label_matches_states() {
        for (state, expect) in [
            ("online", "校园网在线状态 · 已认证"),
            ("offline", "校园网在线状态 · 已离线"),
            ("connecting", "校园网在线状态 · 认证中…"),
            ("error", "校园网在线状态 · 异常"),
            ("disabled", "校园网在线状态 · 已禁用"),
        ] {
            let s = CampusAuthStatus {
                state: state.into(),
                ..Default::default()
            };
            assert_eq!(status_label_for(&s), expect);
        }
    }

    #[test]
    fn credential_info_serde_is_camel_case() {
        let v = serde_json::to_value(CampusCredentialInfo {
            has_credentials: true,
            account_masked: "18******89".into(),
        })
        .unwrap();
        assert_eq!(v["hasCredentials"], true);
        assert_eq!(v["accountMasked"], "18******89");
        let s = serde_json::to_value(CampusAuthStatus::default()).unwrap();
        assert!(s.get("lastCheckedMs").is_some());
        assert!(s.get("nextRetryMs").is_some());
    }

    #[cfg(windows)]
    #[test]
    fn gbk_codec_roundtrip() {
        let text = "登录成功";
        let bytes = string_to_gbk(text).unwrap();
        assert_eq!(gbk_to_string(&bytes).unwrap(), text);
    }

    #[tokio::test]
    async fn login_loopback_success_flow() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel::<String>();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                let _ = tx.send(String::from_utf8_lossy(&buf[..n]).into_owned());
                let body = "登录成功";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        let dir = temp_data_dir("login");
        save_credentials_in(&dir, "1888888889", "hunter2").unwrap();
        let template = CampusAuthTemplate {
            id: "local-login".into(),
            name: "本地登录测试".into(),
            url: format!("http://{addr}/login.cgi"),
            method: "POST".into(),
            encoding: "utf-8".into(),
            headers: vec![],
            query: vec![],
            form: vec![
                TemplatePair {
                    name: "DDDDD".into(),
                    value: "{{account}}".into(),
                },
                TemplatePair {
                    name: "upass".into(),
                    value: "{{password}}".into(),
                },
            ],
            success_rules: vec![SuccessRule {
                kind: "keyword".into(),
                value: "登录成功".into(),
                json_path: None,
            }],
        };
        save_template_in(&dir, template).unwrap();
        let status = campus_auth_login_for_data_dir(&dir).await.unwrap();
        assert_eq!(status.state, "online");
        assert!(status.last_login_ms > 0);
        assert_eq!(status.retry_count, 0);
        let request = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(request.contains("DDDDD=1888888889"));
        assert!(request.contains("upass=hunter2"));
        assert!(request.starts_with("POST "));
        with_status(|s| *s = CampusAuthStatus::default());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn login_without_credentials_is_e_no_credentials() {
        let dir = temp_data_dir("nocred");
        let err = campus_auth_login_for_data_dir(&dir).await.unwrap_err();
        assert!(err.contains("E_NO_CREDENTIALS"));
        with_status(|s| *s = CampusAuthStatus::default());
        let _ = fs::remove_dir_all(&dir);
    }
}
