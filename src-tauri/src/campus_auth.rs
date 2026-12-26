//! 校园网认证（`useful.campus-auth`）Rust 核心 · Phase 2A + 2B
//!
//! 按任务书从零设计的独立实现：
//! - 凭据：Windows DPAPI（`CryptProtectData` / `CryptUnprotectData`）加密后落在
//!   `<dataDir>/secrets/campus-auth.dpapi`，配置文件与日志永不出现明文。
//! - 模板：Dr.COM Web Portal 的可编辑请求模板 + 浏览器 cURL 抓包导入。
//! - 状态：`online | offline | connecting | error | disabled` 状态机。
//! - 守护：仅当 `useful.campus-auth` 插件启用且通过信任策略时才运行；心跳探测
//!   204/302 语义 + 指数退避（2 → 4 → 8 → 16 → 32 → 60 秒封顶）。
//! - Phase 2B：`{{timestamp_ms}}` / 占位符变换管线（rc4_hex/base64/md5_hex/url_encode）、
//!   Sangfor AC 预设与多网关选择、探活 URL 网络设置、网卡绑定（GetAdaptersAddresses）、
//!   注销请求、单步诊断沙箱。
//!
//! 本模块不依赖任何外部 campus 模块：输入、输出与状态都在本文件内自洽。

use serde::{Deserialize, Serialize};
use std::fs;
use std::net::Ipv4Addr;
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
/// 第二个内置探活地址（微软 NCSI 重定向端点，被门户劫持时 302）。
pub const CAMPUS_PROBE_URL_MSFT: &str = "http://www.msftconnecttest.com/redirect";
/// 内置探活列表：默认两项，可在网络设置里切换。
pub const CAMPUS_PROBE_URLS: &[&str] = &[CAMPUS_PROBE_URL, CAMPUS_PROBE_URL_MSFT];
/// 校园网网络设置文件（探活 URL + 绑定网卡）。
pub const NETWORK_SETTINGS_FILE: &str = "campus-auth-network.json";
/// 深信服 AC 网关根地址默认值。
pub const SANGFOR_DEFAULT_GATEWAY: &str = "http://1.1.1.4";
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

/// 账号掩码：保留前 2 后 2，中间按原长度补 `*`。例：`demo_user` → `de*****er`。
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
    /// 网关协议预设：`drcom` | `sangfor` | `custom`（空串按 custom 处理）。
    #[serde(default)]
    pub preset_id: String,
    /// 注销请求 URL；留空 = 复用登录 `url`。
    #[serde(default)]
    pub logout_url: String,
    /// 注销请求表单参数；留空 = 默认 `opr=logout`。
    #[serde(default)]
    pub logout_form: Vec<TemplatePair>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TemplateContext {
    pub account: String,
    pub password: String,
    pub ip: String,
    pub isp: String,
    /// 单次请求渲染前冻结的 13 位毫秒时间戳字符串。
    #[serde(default)]
    pub timestamp_ms: String,
}

impl TemplateContext {
    /// 若还没冻结时间戳，就用当前毫秒时间冻结一份（同一上下文内所有占位符读同一个值）。
    pub fn frozen_now(mut self) -> Self {
        if self.timestamp_ms.is_empty() {
            self.timestamp_ms = now_ms().to_string();
        }
        self
    }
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
const TEMPLATE_PLACEHOLDER_TIMESTAMP_MS: &str = "{{timestamp_ms}}";

fn context_variable<'a>(name: &str, context: &'a TemplateContext) -> Option<&'a str> {
    match name {
        "account" => Some(context.account.as_str()),
        "password" => Some(context.password.as_str()),
        "ip" => Some(context.ip.as_str()),
        "isp" => Some(context.isp.as_str()),
        "timestamp_ms" => Some(context.timestamp_ms.as_str()),
        _ => None,
    }
}

fn apply_template_transform(
    value: &str,
    spec: &str,
    context: &TemplateContext,
) -> Result<String, String> {
    let spec = spec.trim();
    if spec.is_empty() {
        return Err("E_TEMPLATE_TRANSFORM: 空变换".into());
    }
    let (name, arg) = match spec.split_once(':') {
        Some((n, a)) => (n.trim(), Some(a)),
        None => (spec, None),
    };
    match name {
        "rc4_hex" => {
            let arg =
                arg.ok_or_else(|| "E_TEMPLATE_TRANSFORM: rc4_hex 需要密钥参数".to_string())?;
            // `<var_or_key>`：先查当前上下文变量（如 timestamp_ms），否则当字面密钥。
            let key = match context_variable(arg, context) {
                Some(v) => v.to_string(),
                None => arg.to_string(),
            };
            rc4_hex(value, &key)
        }
        "base64" => {
            use base64::Engine as _;
            Ok(base64::engine::general_purpose::STANDARD.encode(value.as_bytes()))
        }
        "md5_hex" => Ok(md5_hex(value)),
        "url_encode" => Ok(urlencoding::encode(value).into_owned()),
        other => Err(format!("E_TEMPLATE_TRANSFORM: 不支持的变换 {other}")),
    }
}

fn evaluate_placeholder_expression(
    expr: &str,
    context: &TemplateContext,
) -> Result<Option<String>, String> {
    let mut parts = expr.split('|');
    let base = parts.next().unwrap_or("").trim();
    let Some(initial) = context_variable(base, context) else {
        return Ok(None);
    };
    let mut value = initial.to_string();
    for spec in parts {
        value = apply_template_transform(&value, spec, context)?;
    }
    Ok(Some(value))
}

/// 带错误传播的占位符替换：`{{name}}` / `{{name|transform[:arg]|...}}`。
/// 未知变量原样保留（与旧版兼容）；变换失败（如 rc4_hex 空密钥）返回 Err（fail-closed）。
pub fn substitute_placeholders_checked(
    input: &str,
    context: &TemplateContext,
) -> Result<String, String> {
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < input.len() {
        let rest = &input[i..];
        if rest.starts_with("{{") {
            if let Some(end) = rest[2..].find("}}") {
                let expr = &rest[2..2 + end];
                if let Some(value) = evaluate_placeholder_expression(expr, context)? {
                    out.push_str(&value);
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
    Ok(out)
}

/// 兼容旧调用方的宽松版：遇到非法变换时原样返回输入（登录/注销路径不用它）。
pub fn substitute_placeholders(input: &str, context: &TemplateContext) -> String {
    substitute_placeholders_checked(input, context).unwrap_or_else(|_| input.to_string())
}

/// 用上下文渲染模板（带错误传播）：url、header 名/值、query、form 的所有字符串都替换占位符。
/// 若 context 还没冻结 timestamp_ms，会先克隆并冻结一个 now_ms()，同一次渲染共用同一个值。
pub fn try_render_template(
    template: &CampusAuthTemplate,
    context: &TemplateContext,
) -> Result<RenderedRequest, String> {
    let mut frozen = context.clone();
    if frozen.timestamp_ms.is_empty() {
        frozen.timestamp_ms = now_ms().to_string();
    }
    let ctx = &frozen;
    let mut headers = Vec::with_capacity(template.headers.len());
    for h in &template.headers {
        headers.push(HeaderPair {
            name: substitute_placeholders_checked(&h.name, ctx)?,
            value: substitute_placeholders_checked(&h.value, ctx)?,
        });
    }
    let mut query_pairs = Vec::with_capacity(template.query.len());
    for p in &template.query {
        query_pairs.push(TemplatePair {
            name: substitute_placeholders_checked(&p.name, ctx)?,
            value: substitute_placeholders_checked(&p.value, ctx)?,
        });
    }
    let mut form_pairs = Vec::with_capacity(template.form.len());
    for p in &template.form {
        form_pairs.push(TemplatePair {
            name: substitute_placeholders_checked(&p.name, ctx)?,
            value: substitute_placeholders_checked(&p.value, ctx)?,
        });
    }
    Ok(RenderedRequest {
        url: substitute_placeholders_checked(&template.url, ctx)?,
        method: template.method.to_ascii_uppercase(),
        headers,
        query_pairs,
        form_pairs,
    })
}

/// 旧签名（返回 RenderedRequest）。成功路径等价于 `try_render_template`；无法渲染时回退为未替换模板。
pub fn render_template(
    template: &CampusAuthTemplate,
    context: &TemplateContext,
) -> RenderedRequest {
    try_render_template(template, context).unwrap_or_else(|_| RenderedRequest {
        url: template.url.clone(),
        method: template.method.to_ascii_uppercase(),
        headers: template.headers.clone(),
        query_pairs: template.query.clone(),
        form_pairs: template.form.clone(),
    })
}

/// `try_render_template` 的别名（语义更直白的 checked 命名）。
pub fn render_template_checked(
    template: &CampusAuthTemplate,
    context: &TemplateContext,
) -> Result<RenderedRequest, String> {
    try_render_template(template, context)
}

// ---------------------------------------------------------------------------
// 2a) 占位符变换：rc4_hex（深信服 AC 密码加密）/ md5_hex / base64 / url_encode
// ---------------------------------------------------------------------------

/// 深信服 AC 门户的密码加密（RC4 变体），输出小写 hex。
///
/// 严格按任务给定算法：
/// 1. 明文先 `trim()`；
/// 2. 密钥按 UTF-16 码元循环填 256 字节 `key[]`（code unit 取低字节，与 JS `charCodeAt % 256` 对拍一致）；
/// 3. 标准 RC4 KSA + PRGA；
/// 4. 明文每个 UTF-16 码元与 PRGA 的 sbox 字节异或，`format!("{:02x}", val)` 拼小写 hex；
/// 5. 密钥为空 fail-closed 返回 Err。
pub fn rc4_hex(plaintext: &str, key: &str) -> Result<String, String> {
    if key.is_empty() {
        return Err("E_RC4_KEY_EMPTY: rc4_hex 密钥为空".into());
    }
    let key_units: Vec<u16> = key.encode_utf16().collect();
    let mut key_bytes = [0u8; 256];
    for (i, slot) in key_bytes.iter_mut().enumerate() {
        *slot = (key_units[i % key_units.len()] & 0xff) as u8;
    }
    let mut sbox: [u8; 256] = [0; 256];
    for (i, slot) in sbox.iter_mut().enumerate() {
        *slot = i as u8;
    }
    let mut j: usize = 0;
    for i in 0..256usize {
        j = (j + sbox[i] as usize + key_bytes[i] as usize) % 256;
        sbox.swap(i, j);
    }
    let mut i: usize = 0;
    let mut j: usize = 0;
    let mut out = String::new();
    for unit in plaintext.trim().encode_utf16() {
        i = (i + 1) % 256;
        j = (j + sbox[i] as usize) % 256;
        sbox.swap(i, j);
        let k = sbox[(sbox[i] as usize + sbox[j] as usize) % 256] as u16;
        out.push_str(&format!("{:02x}", unit ^ k));
    }
    Ok(out)
}

const MD5_S: [u32; 64] = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9,
    14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15,
    21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K: [u32; 64] = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

fn md5_digest(input: &[u8]) -> [u8; 16] {
    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());
    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;
    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, word) in m.iter_mut().enumerate() {
            *word = u32::from_le_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64usize {
            let (f, g) = if i < 16 {
                ((b & c) | (!b & d), i)
            } else if i < 32 {
                ((d & b) | (!d & c), (5 * i + 1) % 16)
            } else if i < 48 {
                (b ^ c ^ d, (3 * i + 5) % 16)
            } else {
                (c ^ (b | !d), (7 * i) % 16)
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(MD5_K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(MD5_S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }
    let mut out = [0u8; 16];
    for (i, word) in [a0, b0, c0, d0].iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_le_bytes());
    }
    out
}

/// MD5 摘要 → 32 位小写 hex（`md5_hex` 占位符变换用）。
pub fn md5_hex(input: &str) -> String {
    let digest = md5_digest(input.as_bytes());
    let mut out = String::with_capacity(32);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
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
        preset_id: "drcom".into(),
        logout_url: String::new(),
        logout_form: Vec::new(),
    }
}

/// 把用户输入的网关根地址规范化为无尾斜杠的 `scheme://host[:port][/path]`。
pub fn normalize_gateway_root(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("E_GATEWAY_EMPTY: 网关根地址不能为空".into());
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("E_GATEWAY_INVALID: 网关根地址不能含空白字符".into());
    }
    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let mut url = reqwest::Url::parse(&candidate)
        .map_err(|e| format!("E_GATEWAY_INVALID: 网关根地址无效: {e}"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("E_GATEWAY_INVALID: 网关根地址只允许 http/https".into());
    }
    if url.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err("E_GATEWAY_INVALID: 网关根地址缺少主机名".into());
    }
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.as_str().trim_end_matches('/').to_string())
}

/// 深信服 AC 门户的开箱即用模板：`<gateway>/ac_portal/login.php` 的 pwdLogin 表单。
pub fn sangfor_template_for_gateway(gateway_url: &str) -> Result<CampusAuthTemplate, String> {
    let root = normalize_gateway_root(gateway_url)?;
    let login_url = format!("{root}/ac_portal/login.php");
    Ok(CampusAuthTemplate {
        id: "sangfor-ac-portal".into(),
        name: "深信服 AC 校园网门户".into(),
        url: login_url.clone(),
        method: "POST".into(),
        encoding: "utf-8".into(),
        headers: vec![
            HeaderPair {
                name: "Content-Type".into(),
                value: "application/x-www-form-urlencoded; charset=UTF-8".into(),
            },
            HeaderPair {
                name: "X-Requested-With".into(),
                value: "XMLHttpRequest".into(),
            },
            HeaderPair {
                name: "Origin".into(),
                value: root.clone(),
            },
            HeaderPair {
                name: "Referer".into(),
                value: format!("{root}/ac_portal/"),
            },
        ],
        query: Vec::new(),
        form: vec![
            TemplatePair {
                name: "opr".into(),
                value: "pwdLogin".into(),
            },
            TemplatePair {
                name: "userName".into(),
                value: TEMPLATE_PLACEHOLDER_ACCOUNT.into(),
            },
            TemplatePair {
                name: "pwd".into(),
                value: "{{password|rc4_hex:timestamp_ms}}".into(),
            },
            TemplatePair {
                name: "auth_tag".into(),
                value: TEMPLATE_PLACEHOLDER_TIMESTAMP_MS.into(),
            },
            TemplatePair {
                name: "rememberPwd".into(),
                value: "1".into(),
            },
        ],
        success_rules: vec![SuccessRule {
            kind: "json".into(),
            value: "true".into(),
            json_path: Some("success".into()),
        }],
        preset_id: "sangfor".into(),
        logout_url: login_url,
        logout_form: vec![TemplatePair {
            name: "opr".into(),
            value: "logout".into(),
        }],
    })
}

/// 深信服 AC 默认网关（`http://1.1.1.4`）的模板。
pub fn default_sangfor_template() -> CampusAuthTemplate {
    sangfor_template_for_gateway(SANGFOR_DEFAULT_GATEWAY)
        .expect("static sangfor default gateway must be a valid URL")
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PresetInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    /// 开箱即用模板；`custom` 没有固定模板（沿用当前已保存模板），为 None。
    pub template: Option<CampusAuthTemplate>,
    pub default_gateway: Option<String>,
}

/// 网关协议预设清单：drcom（既有默认模板）、sangfor（深信服 AC）、custom（自定义）。
pub fn list_presets() -> Vec<PresetInfo> {
    vec![
        PresetInfo {
            id: "drcom".into(),
            name: "Dr.COM Web Portal".into(),
            description: "中国电信 Dr.COM Web Portal 默认模板（字段可按学校 cURL 抓包覆盖）".into(),
            template: Some(default_drcom_template()),
            default_gateway: None,
        },
        PresetInfo {
            id: "sangfor".into(),
            name: "深信服 AC".into(),
            description: "深信服上网行为管理 AC 门户（ac_portal/login.php，密码 RC4 加密）".into(),
            template: Some(default_sangfor_template()),
            default_gateway: Some(SANGFOR_DEFAULT_GATEWAY.into()),
        },
        PresetInfo {
            id: "custom".into(),
            name: "自定义模板".into(),
            description: "保留当前模板，自行编辑或 cURL 抓包导入".into(),
            template: None,
            default_gateway: None,
        },
    ]
}

#[tauri::command]
pub fn campus_auth_list_presets() -> Vec<PresetInfo> {
    list_presets()
}

/// 纯函数：按预设 id 生成模板（`custom` 返回 None 由调用方沿用现有模板）。
pub fn preset_template_for_gateway(
    preset_id: &str,
    gateway_url: Option<&str>,
) -> Result<Option<CampusAuthTemplate>, String> {
    match preset_id {
        "drcom" => {
            let mut template = default_drcom_template();
            if let Some(gateway) = gateway_url.filter(|g| !g.trim().is_empty()) {
                let root = normalize_gateway_root(gateway)?;
                template.url = format!("{root}/login.cgi");
                if let Some(referer) = template
                    .headers
                    .iter_mut()
                    .find(|h| h.name.eq_ignore_ascii_case("referer"))
                {
                    referer.value = format!("{root}/a79.htm");
                }
            }
            Ok(Some(template))
        }
        "sangfor" => Ok(Some(sangfor_template_for_gateway(
            gateway_url.unwrap_or(SANGFOR_DEFAULT_GATEWAY),
        )?)),
        "custom" => Ok(None),
        other => Err(format!("E_PRESET_UNKNOWN: 未知的网关协议预设 {other}")),
    }
}

/// 应用预设并持久化到 `<dataDir>/campus-auth-template.json`。
pub fn apply_preset_for_data_dir(
    data_dir: &Path,
    preset_id: &str,
    gateway_url: Option<&str>,
) -> Result<CampusAuthTemplate, String> {
    match preset_id {
        "custom" => Ok(load_template(data_dir)),
        _ => {
            let template = preset_template_for_gateway(preset_id, gateway_url)?
                .expect("non-custom preset always returns a template");
            save_template_in(data_dir, template)
        }
    }
}

#[tauri::command]
pub fn campus_auth_apply_preset(
    state: State<'_, AppState>,
    preset_id: String,
    gateway_url: Option<String>,
) -> Result<CampusAuthTemplate, String> {
    let template = apply_preset_for_data_dir(&state.data_dir, &preset_id, gateway_url.as_deref())?;
    with_status(|s| {
        s.business_rejected = false;
    });
    crate::logger::log_info(
        CAMPUS_AUTH_MODULE,
        &format!("已应用校园网网关协议预设：{preset_id}"),
    );
    Ok(template)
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

/// 从任意响应文本里抽 JSON：先直接 `serde_json::from_str`，失败则取第一个 `{` 到最后一个 `}`。
/// 深信服 AC 的响应常把 JSON 包在 HTML 里（且 Content-Type 误标 text/html）。
pub fn parse_json_from_text(text: &str) -> Option<serde_json::Value> {
    let trimmed = text.trim().trim_start_matches('\u{feff}').trim();
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) {
        return Some(value);
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<serde_json::Value>(&trimmed[start..=end]).ok()
}

/// 识别深信服 AC 的「业务拒登」：`"success": false` → 返回 `msg`。
pub fn extract_business_rejection_message(body: &str) -> Option<String> {
    let parsed = parse_json_from_text(body)?;
    let success = parsed.get("success")?;
    let rejected = match success {
        serde_json::Value::Bool(b) => !*b,
        serde_json::Value::String(s) => s.eq_ignore_ascii_case("false"),
        _ => false,
    };
    if !rejected {
        return None;
    }
    let message = parsed
        .get("msg")
        .or_else(|| parsed.get("message"))
        .map(|v| match v {
            serde_json::Value::String(s) => s.clone(),
            other => other.to_string(),
        })
        .unwrap_or_default();
    Some(message)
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
            let Some(parsed) = parse_json_from_text(body) else {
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
    template.preset_id = template.preset_id.trim().to_ascii_lowercase();
    if template.preset_id.is_empty() {
        template.preset_id = "custom".into();
    }
    if !matches!(template.preset_id.as_str(), "drcom" | "sangfor" | "custom") {
        return Err(template_invalid("presetId 只允许 drcom/sangfor/custom"));
    }
    let sample = TemplateContext {
        account: "account".into(),
        password: "password".into(),
        ip: "127.0.0.1".into(),
        isp: "isp".into(),
        timestamp_ms: "1700000000000".into(),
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
    template.logout_url = template.logout_url.trim().to_string();
    if !template.logout_url.is_empty() {
        let checked_logout = substitute_placeholders(&template.logout_url, &sample);
        if checked_logout.is_empty()
            || checked_logout
                .chars()
                .any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(template_invalid("logoutUrl 不能含空白字符"));
        }
        let parsed_logout = reqwest::Url::parse(&checked_logout)
            .map_err(|e| template_invalid(format!("logoutUrl 无效: {e}")))?;
        if parsed_logout.scheme() != "http" && parsed_logout.scheme() != "https" {
            return Err(template_invalid("logoutUrl 只允许 http/https"));
        }
        if parsed_logout
            .host_str()
            .map(|h| h.is_empty())
            .unwrap_or(true)
        {
            return Err(template_invalid("logoutUrl 缺少主机名"));
        }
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
    for (field, pairs) in [
        ("query", &template.query),
        ("form", &template.form),
        ("logoutForm", &template.logout_form),
    ] {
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
// 2c) 网络设置：探活 URL 切换 + 绑定网卡（campus-auth-network.json）
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CampusAuthNetworkSettings {
    pub probe_url: String,
    /// 绑定网卡接口名（FriendlyName）。None / 空 = 自动，不绑定。
    pub bound_interface: Option<String>,
}

impl Default for CampusAuthNetworkSettings {
    fn default() -> Self {
        Self {
            probe_url: CAMPUS_PROBE_URL.to_string(),
            bound_interface: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProbeUrlPreset {
    pub id: String,
    pub name: String,
    pub url: String,
}

pub fn probe_url_presets() -> Vec<ProbeUrlPreset> {
    vec![
        ProbeUrlPreset {
            id: "gstatic".into(),
            name: "Google generate_204".into(),
            url: CAMPUS_PROBE_URL.into(),
        },
        ProbeUrlPreset {
            id: "msftconnecttest".into(),
            name: "Microsoft NCSI redirect".into(),
            url: CAMPUS_PROBE_URL_MSFT.into(),
        },
    ]
}

#[tauri::command]
pub fn campus_auth_list_probe_urls() -> Vec<ProbeUrlPreset> {
    probe_url_presets()
}

pub fn network_settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join(NETWORK_SETTINGS_FILE)
}

pub fn normalize_network_settings(
    mut settings: CampusAuthNetworkSettings,
) -> Result<CampusAuthNetworkSettings, String> {
    let probe = settings.probe_url.trim().to_string();
    let probe = if probe.is_empty() {
        CAMPUS_PROBE_URL.to_string()
    } else {
        probe
    };
    if probe.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("E_NETWORK_SETTINGS: probeUrl 不能含空白字符".into());
    }
    let parsed = reqwest::Url::parse(&probe)
        .map_err(|e| format!("E_NETWORK_SETTINGS: probeUrl 无效: {e}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("E_NETWORK_SETTINGS: probeUrl 只允许 http/https".into());
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err("E_NETWORK_SETTINGS: probeUrl 缺少主机名".into());
    }
    settings.probe_url = probe;
    settings.bound_interface = settings
        .bound_interface
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    Ok(settings)
}

pub fn load_network_settings(data_dir: &Path) -> CampusAuthNetworkSettings {
    if let Ok(raw) = fs::read_to_string(network_settings_path(data_dir)) {
        if let Ok(parsed) = serde_json::from_str::<CampusAuthNetworkSettings>(&raw) {
            if let Ok(valid) = normalize_network_settings(parsed) {
                return valid;
            }
        }
    }
    CampusAuthNetworkSettings::default()
}

pub fn save_network_settings_in(
    data_dir: &Path,
    settings: CampusAuthNetworkSettings,
) -> Result<CampusAuthNetworkSettings, String> {
    let normalized = normalize_network_settings(settings)?;
    let raw = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    write_atomic(&network_settings_path(data_dir), raw.as_bytes())?;
    Ok(normalized)
}

#[tauri::command]
pub fn campus_auth_get_network_settings(state: State<'_, AppState>) -> CampusAuthNetworkSettings {
    set_status_data_dir(&state.data_dir);
    load_network_settings(&state.data_dir)
}

#[tauri::command]
pub fn campus_auth_set_network_settings(
    state: State<'_, AppState>,
    settings: CampusAuthNetworkSettings,
) -> Result<CampusAuthNetworkSettings, String> {
    set_status_data_dir(&state.data_dir);
    save_network_settings_in(&state.data_dir, settings)
}

// ---------------------------------------------------------------------------
// 2d) 网卡枚举（Win32 IP Helper GetAdaptersAddresses）+ 绑定解析
// ---------------------------------------------------------------------------

/// Windows 接口类型 `IF_TYPE_LOOPBACK`（回环伪接口）。
pub const IF_TYPE_LOOPBACK: u32 = 24;
/// Windows 接口类型 `IF_TYPE_TUNNEL`（Teredo/ISATAP/6to4 等隧道接口）。
pub const IF_TYPE_TUNNEL: u32 = 131;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkAdapterInfo {
    /// FriendlyName（网卡接口显示名，作为 boundInterface 的唯一键）。
    pub friendly_name: String,
    pub description: String,
    pub ipv4: String,
    /// 该网卡当前 IPv4 默认网关（点分十进制；无则为空串）。
    #[serde(default)]
    pub gateway_ip: String,
    /// 该网卡当前 IPv4 DNS 服务器列表（保持系统返回顺序）。
    #[serde(default)]
    pub dns_servers: Vec<String>,
    /// 物理地址（6 字节 → 大写 AA:BB:CC:DD:EE:FF；无则空串）。
    #[serde(default)]
    pub mac_address: String,
    pub is_up: bool,
    pub is_virtual: bool,
    pub is_rndis: bool,
    pub recommended: bool,
    pub if_index: u32,
}

fn adapter_text_lower(friendly_name: &str, description: &str) -> String {
    format!("{friendly_name} {description}").to_lowercase()
}

/// 纯启发式：是否虚拟网卡 / 是否 RNDIS（手机共享）/ 是否推荐。
pub fn classify_adapter_flags(
    friendly_name: &str,
    description: &str,
    if_type: u32,
    is_up: bool,
    ipv4: &str,
) -> (bool, bool, bool) {
    let text = adapter_text_lower(friendly_name, description);
    let virtual_words = [
        "virtual",
        "vmware",
        "virtualbox",
        "vbox",
        "hyper-v",
        "vethernet",
        "wsl",
        "docker",
        "podman",
        "loopback",
        "tailscale",
        "zerotier",
        "wireguard",
        "wintun",
        "teredo",
        "isatap",
        "6to4",
        "tap-windows",
        "tap-win32",
        "tap adapter",
        "openvpn",
        "anyconnect",
        "sangfor",
        "easyconnect",
        "clash",
        "mihomo",
        "sing-box",
        "utun",
        "nordlynx",
        "npcap",
        "vmnet",
        "host-only",
        "wan miniport",
        "vpn",
        "bluetooth",
        "虚拟",
    ];
    let is_virtual = if_type == IF_TYPE_LOOPBACK
        || if_type == IF_TYPE_TUNNEL
        || virtual_words.iter().any(|w| text.contains(w));
    let is_rndis = text.contains("rndis")
        || text.contains("remote ndis")
        || text.contains("远程 ndis")
        || text.contains("usb 网络")
        || text.contains("usb tethering");
    let recommended = is_up
        && !is_virtual
        && !is_rndis
        && !ipv4.is_empty()
        && !ipv4.starts_with("127.")
        && !ipv4.starts_with("169.254.");
    (is_virtual, is_rndis, recommended)
}

/// 按 FriendlyName 在给定网卡列表里找到当前 IPv4；找不到/断开/无 IPv4 ⇒ E_NIC_OFFLINE。
pub fn resolve_bound_interface_ipv4(
    adapters: &[NetworkAdapterInfo],
    name: &str,
) -> Result<Ipv4Addr, String> {
    let needle = name.trim();
    if needle.is_empty() {
        return Err("E_NIC_OFFLINE: 绑定网卡名为空".into());
    }
    let Some(adapter) = adapters.iter().find(|a| a.friendly_name == needle) else {
        return Err(format!("E_NIC_OFFLINE: 未找到绑定的网卡 {needle}"));
    };
    if !adapter.is_up {
        return Err(format!("E_NIC_OFFLINE: 绑定的网卡 {needle} 未连接"));
    }
    if adapter.ipv4.trim().is_empty() {
        return Err(format!("E_NIC_OFFLINE: 绑定的网卡 {needle} 没有 IPv4 地址"));
    }
    adapter
        .ipv4
        .trim()
        .parse::<Ipv4Addr>()
        .map_err(|e| format!("E_NIC_OFFLINE: 绑定的网卡 {needle} IPv4 无效: {e}"))
}

/// 纯函数：为「连接详情」选择要展示的网卡。
///
/// 优先级：绑定网卡（按 FriendlyName）→ 第一张 recommended → 第一张已连接且物理非 RNDIS 的
/// 有 IPv4 网卡 → 任意有 IPv4 的网卡。绑定名不存在时静默回落到自动选择。
pub fn choose_adapter_for_status<'a>(
    adapters: &'a [NetworkAdapterInfo],
    bound: Option<&str>,
) -> Option<&'a NetworkAdapterInfo> {
    if let Some(name) = bound.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(found) = adapters.iter().find(|a| a.friendly_name == name) {
            return Some(found);
        }
    }
    if let Some(found) = adapters.iter().find(|a| a.recommended) {
        return Some(found);
    }
    if let Some(found) = adapters
        .iter()
        .find(|a| a.is_up && !a.is_virtual && !a.is_rndis && !a.ipv4.trim().is_empty())
    {
        return Some(found);
    }
    adapters.iter().find(|a| !a.ipv4.trim().is_empty())
}

/// 纯函数：根据设置 + 网卡快照解析出本次请求要绑定的本地 IPv4（None = 自动不绑定）。
pub fn resolve_request_binding_from_adapters(
    settings: &CampusAuthNetworkSettings,
    adapters: &[NetworkAdapterInfo],
) -> Result<Option<Ipv4Addr>, String> {
    match settings
        .bound_interface
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None => Ok(None),
        Some(name) => resolve_bound_interface_ipv4(adapters, name).map(Some),
    }
}

/// 每次请求前调用：重新读设置并实时枚举网卡，拿到最新 IPv4。
pub fn resolve_request_binding(data_dir: &Path) -> Result<Option<Ipv4Addr>, String> {
    let settings = load_network_settings(data_dir);
    let adapters = list_network_adapters();
    resolve_request_binding_from_adapters(&settings, &adapters)
}

#[cfg(windows)]
unsafe fn wide_ptr_to_string(ptr: *const u16) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let mut len = 0usize;
    while *ptr.add(len) != 0 {
        len += 1;
    }
    String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
}

#[cfg(windows)]
unsafe fn first_ipv4_of_adapter(
    adapter: &windows_sys::Win32::NetworkManagement::IpHelper::IP_ADAPTER_ADDRESSES_LH,
) -> String {
    use windows_sys::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};
    let mut current = adapter.FirstUnicastAddress;
    while !current.is_null() {
        let entry = &*current;
        if !entry.Address.lpSockaddr.is_null()
            && entry.Address.iSockaddrLength as usize >= std::mem::size_of::<SOCKADDR_IN>()
        {
            let sin = &*(entry.Address.lpSockaddr as *const SOCKADDR_IN);
            if sin.sin_family as u16 == AF_INET {
                let octets = sin.sin_addr.S_un.S_addr.to_ne_bytes();
                return Ipv4Addr::new(octets[0], octets[1], octets[2], octets[3]).to_string();
            }
        }
        current = entry.Next;
    }
    String::new()
}

#[cfg(windows)]
unsafe fn first_gateway_ipv4_of_adapter(
    adapter: &windows_sys::Win32::NetworkManagement::IpHelper::IP_ADAPTER_ADDRESSES_LH,
) -> String {
    use windows_sys::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};
    let mut current = adapter.FirstGatewayAddress;
    while !current.is_null() {
        let entry = &*current;
        if !entry.Address.lpSockaddr.is_null()
            && entry.Address.iSockaddrLength as usize >= std::mem::size_of::<SOCKADDR_IN>()
        {
            let sin = &*(entry.Address.lpSockaddr as *const SOCKADDR_IN);
            if sin.sin_family as u16 == AF_INET {
                let octets = sin.sin_addr.S_un.S_addr.to_ne_bytes();
                return Ipv4Addr::new(octets[0], octets[1], octets[2], octets[3]).to_string();
            }
        }
        current = entry.Next;
    }
    String::new()
}

#[cfg(windows)]
unsafe fn dns_servers_of_adapter(
    adapter: &windows_sys::Win32::NetworkManagement::IpHelper::IP_ADAPTER_ADDRESSES_LH,
) -> Vec<String> {
    use windows_sys::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};
    let mut servers = Vec::new();
    let mut current = adapter.FirstDnsServerAddress;
    while !current.is_null() {
        let entry = &*current;
        if !entry.Address.lpSockaddr.is_null()
            && entry.Address.iSockaddrLength as usize >= std::mem::size_of::<SOCKADDR_IN>()
        {
            let sin = &*(entry.Address.lpSockaddr as *const SOCKADDR_IN);
            if sin.sin_family as u16 == AF_INET {
                let octets = sin.sin_addr.S_un.S_addr.to_ne_bytes();
                servers.push(Ipv4Addr::new(octets[0], octets[1], octets[2], octets[3]).to_string());
            }
        }
        current = entry.Next;
    }
    servers
}

pub fn format_mac_address(bytes: &[u8]) -> String {
    let len = bytes.len().min(8);
    if len == 0 {
        return String::new();
    }
    bytes[..len]
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect::<Vec<_>>()
        .join(":")
}

#[cfg(windows)]
unsafe fn mac_address_of_adapter(
    adapter: &windows_sys::Win32::NetworkManagement::IpHelper::IP_ADAPTER_ADDRESSES_LH,
) -> String {
    let len = (adapter.PhysicalAddressLength as usize).min(8);
    format_mac_address(&adapter.PhysicalAddress[..len])
}

#[cfg(windows)]
pub fn list_network_adapters_checked() -> Result<Vec<NetworkAdapterInfo>, String> {
    use windows_sys::Win32::Foundation::ERROR_BUFFER_OVERFLOW;
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_MULTICAST,
        IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows_sys::Win32::Networking::WinSock::AF_UNSPEC;

    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST;
    let mut size: u32 = 16 * 1024;
    for _ in 0..4 {
        let mut buffer: Vec<u64> = vec![0u64; (size as usize + 7) / 8];
        let ret = unsafe {
            GetAdaptersAddresses(
                AF_UNSPEC as u32,
                flags,
                std::ptr::null(),
                buffer.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH,
                &mut size,
            )
        };
        if ret == ERROR_BUFFER_OVERFLOW {
            continue;
        }
        if ret != 0 {
            return Err(format!(
                "E_ADAPTERS: GetAdaptersAddresses 失败 (code {ret})"
            ));
        }
        let mut out = Vec::new();
        let mut p = buffer.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
        while !p.is_null() {
            unsafe {
                let a = &*p;
                let friendly = wide_ptr_to_string(a.FriendlyName);
                let description = wide_ptr_to_string(a.Description);
                let ipv4 = first_ipv4_of_adapter(a);
                if !ipv4.is_empty() {
                    let is_up = a.OperStatus == IfOperStatusUp;
                    let (is_virtual, is_rndis, recommended) =
                        classify_adapter_flags(&friendly, &description, a.IfType, is_up, &ipv4);
                    out.push(NetworkAdapterInfo {
                        friendly_name: friendly,
                        description,
                        ipv4,
                        gateway_ip: first_gateway_ipv4_of_adapter(a),
                        dns_servers: dns_servers_of_adapter(a),
                        mac_address: mac_address_of_adapter(a),
                        is_up,
                        is_virtual,
                        is_rndis,
                        recommended,
                        if_index: a.Anonymous1.Anonymous.IfIndex,
                    });
                }
                p = a.Next;
            }
        }
        return Ok(out);
    }
    Err("E_ADAPTERS: GetAdaptersAddresses 缓冲区不足".into())
}

#[cfg(not(windows))]
pub fn list_network_adapters_checked() -> Result<Vec<NetworkAdapterInfo>, String> {
    Ok(Vec::new())
}

/// Win32 IP Helper 枚举当前 IPv4 网卡（失败时返回空列表，细节用 checked 版）。
pub fn list_network_adapters() -> Vec<NetworkAdapterInfo> {
    list_network_adapters_checked().unwrap_or_default()
}

#[tauri::command]
pub fn campus_auth_list_network_adapters() -> Vec<NetworkAdapterInfo> {
    list_network_adapters()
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
        preset_id: "custom".into(),
        logout_url: String::new(),
        logout_form: Vec::new(),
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
    /// 最近一次登录被网关明确「业务拒登」（success:false）时置 true：Guard 不得自动重试。
    #[serde(default)]
    pub business_rejected: bool,
    /// 当前选中网卡的 IPv4（无则空串；由 `current_status()` 实时填充）。
    #[serde(default)]
    pub local_ip: String,
    /// 当前选中网卡的 FriendlyName（无则空串）。
    #[serde(default)]
    pub adapter_name: String,
    /// 当前选中网卡的 IPv4 默认网关（无则空串）。
    #[serde(default)]
    pub gateway_ip: String,
    /// 当前选中网卡的 IPv4 DNS 服务器列表。
    #[serde(default)]
    pub dns_servers: Vec<String>,
    /// 当前选中网卡的物理地址（大写 AA:BB:CC:DD:EE:FF；无则空串）。
    #[serde(default)]
    pub mac_address: String,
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
            business_rejected: false,
            local_ip: String::new(),
            adapter_name: String::new(),
            gateway_ip: String::new(),
            dns_servers: Vec::new(),
            mac_address: String::new(),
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

/// `current_status()` 没有 Tauri `State` 参数：首次由命令/事件写入进程级数据目录快照。
static CAMPUS_STATUS_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

fn set_status_data_dir(data_dir: &Path) {
    let _ = CAMPUS_STATUS_DATA_DIR.set(data_dir.to_path_buf());
}

fn status_data_dir() -> PathBuf {
    CAMPUS_STATUS_DATA_DIR
        .get()
        .cloned()
        .unwrap_or_else(crate::app_state::default_data_dir)
}

/// 用真实网卡信息填充状态的「连接详情」字段（纯展示，不改变认证状态机）。
///
/// `current_status()` 可能被守护每秒调用；`GetAdaptersAddresses` 枚举本身很轻，
/// 每次重新读取网络设置可以保证「绑定网卡切换后立即生效」。
fn fill_status_network_info(status: &mut CampusAuthStatus, data_dir: &Path) {
    let settings = load_network_settings(data_dir);
    let adapters = list_network_adapters();
    let Some(adapter) = choose_adapter_for_status(&adapters, settings.bound_interface.as_deref())
    else {
        return;
    };
    status.local_ip = adapter.ipv4.clone();
    status.adapter_name = adapter.friendly_name.clone();
    status.gateway_ip = adapter.gateway_ip.clone();
    status.dns_servers = adapter.dns_servers.clone();
    status.mac_address = adapter.mac_address.clone();
}

/// 当前状态快照（克隆，并实时填充真实网卡信息）。
pub fn current_status() -> CampusAuthStatus {
    let mut status = status_cell()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    fill_status_network_info(&mut status, &status_data_dir());
    status
}

/// 手动断开后阻止守护在下一 tick 自动重连；登录会重新打开。
static CAMPUS_MANUAL_DISCONNECT: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn campus_auth_get_status(state: State<'_, AppState>) -> CampusAuthStatus {
    set_status_data_dir(&state.data_dir);
    current_status()
}

#[tauri::command]
pub async fn campus_auth_disconnect(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<CampusAuthStatus, String> {
    set_status_data_dir(&state.data_dir);
    let result = campus_auth_disconnect_for_data_dir(&state.data_dir).await;
    emit_status(&app);
    result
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

/// 响应解码容错：忽略 Content-Type（常误标 text/html），先按 UTF-8，失败回退 GBK。
fn decode_response_text(
    bytes: &[u8],
    _content_type: Option<&str>,
    _fallback_encoding: &str,
) -> String {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }
    if let Some(text) = gbk_to_string(bytes) {
        return text;
    }
    String::from_utf8_lossy(bytes).into_owned()
}

/// 校园网全链路唯一的 reqwest Client 构造：明确 `.no_proxy()`，可选 `.local_address(ipv4)` 绑定。
fn build_campus_http_client(
    timeout: Duration,
    follow_redirects: bool,
    bind_ipv4: Option<Ipv4Addr>,
) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder().timeout(timeout).no_proxy();
    if !follow_redirects {
        builder = builder.redirect(reqwest::redirect::Policy::none());
    }
    if let Some(ip) = bind_ipv4 {
        builder = builder.local_address(std::net::IpAddr::V4(ip));
    }
    builder.build().map_err(|e| format!("E_HTTP_CLIENT: {e}"))
}

async fn send_rendered_request(
    rendered: &RenderedRequest,
    encoding: &str,
    bind_ipv4: Option<Ipv4Addr>,
    timeout_secs: u64,
) -> Result<(u16, String), String> {
    let client = build_campus_http_client(Duration::from_secs(timeout_secs), true, bind_ipv4)?;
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

async fn send_login_request(
    rendered: &RenderedRequest,
    encoding: &str,
    bind_ipv4: Option<Ipv4Addr>,
) -> Result<(u16, String), String> {
    send_rendered_request(rendered, encoding, bind_ipv4, LOGIN_TIMEOUT_SECS).await
}

/// 登录实现本体（不依赖 Tauri `State`，方便单测与守护循环复用）。
pub async fn campus_auth_login_for_data_dir(data_dir: &Path) -> Result<CampusAuthStatus, String> {
    CAMPUS_MANUAL_DISCONNECT.store(false, Ordering::SeqCst);
    with_status(|s| s.business_rejected = false);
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
    let bind_ipv4 = match resolve_request_binding(data_dir) {
        Ok(bind) => bind,
        Err(err) => {
            with_status(|s| {
                s.state = "offline".into();
                s.has_credentials = true;
                s.account_masked = mask_account(&creds.account);
                s.last_checked_ms = now_ms();
                s.message = err.clone();
                s.next_retry_ms = 0;
            });
            return Err(err);
        }
    };
    let context = TemplateContext {
        account: creds.account.clone(),
        password: creds.password.clone(),
        ip: bind_ipv4
            .map(|ip| ip.to_string())
            .unwrap_or_else(|| detect_local_ipv4().unwrap_or_default()),
        isp: "中国电信".into(),
        timestamp_ms: now_ms().to_string(),
    };
    let rendered = match try_render_template(&template, &context) {
        Ok(rendered) => rendered,
        Err(err) => {
            with_status(|s| {
                s.state = "error".into();
                s.last_checked_ms = now_ms();
                s.message = err.clone();
            });
            return Err(err);
        }
    };
    let masked = mask_account(&creds.account);
    with_status(|s| {
        s.state = "connecting".into();
        s.account_masked = masked.clone();
        s.has_credentials = true;
        s.message = "正在认证…".into();
    });
    let started = Instant::now();
    let response = send_login_request(&rendered, &template.encoding, bind_ipv4).await;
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
                    s.business_rejected = false;
                });
                Ok(current_status())
            } else if let Some(msg) = extract_business_rejection_message(&body) {
                let message = if msg.trim().is_empty() {
                    "业务拒登".to_string()
                } else {
                    format!("业务拒登：{msg}")
                };
                let err = format!("E_AUTH_BUSINESS_REJECTED: {message}");
                with_status(|s| {
                    s.state = "error".into();
                    s.last_checked_ms = now;
                    s.latency_ms = latency;
                    s.account_masked = masked.clone();
                    s.has_credentials = true;
                    // 业务拒登：立即停止指数退避重试，Guard 不得自动重试。
                    s.retry_count = 0;
                    s.next_retry_ms = 0;
                    s.business_rejected = true;
                    s.message = message.clone();
                });
                Err(err)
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
    set_status_data_dir(&data_dir);
    let result = campus_auth_login_for_data_dir(&data_dir).await;
    if result.is_err() {
        let status = current_status();
        if status.business_rejected {
            on_guard_failure(&app, &status.message);
        }
    }
    emit_status(&app);
    result
}

/// 渲染注销请求：`logout_url` 留空 → 复用登录 `url`；`logout_form` 留空 → 默认 `opr=logout`；
/// 方法恒为 POST（高级模板可覆盖注销 URL 与参数）。
pub fn render_logout_request(
    template: &CampusAuthTemplate,
    context: &TemplateContext,
) -> Result<RenderedRequest, String> {
    let mut derived = template.clone();
    derived.url = if template.logout_url.trim().is_empty() {
        template.url.clone()
    } else {
        template.logout_url.trim().to_string()
    };
    if template.logout_form.is_empty() {
        derived.form = vec![TemplatePair {
            name: "opr".into(),
            value: "logout".into(),
        }];
    } else {
        derived.form = template.logout_form.clone();
    }
    derived.method = "POST".into();
    try_render_template(&derived, context)
}

/// 发送一次注销请求（POST）。无凭据时也允许（注销只需 opr=logout）。
pub async fn campus_auth_logout_for_data_dir(data_dir: &Path) -> Result<(u16, String), String> {
    let template = load_template(data_dir);
    let (account, password) = match load_credentials(data_dir) {
        Ok(creds) => (creds.account, creds.password),
        Err(_) => (String::new(), String::new()),
    };
    let bind_ipv4 = resolve_request_binding(data_dir)?;
    let context = TemplateContext {
        account,
        password,
        ip: bind_ipv4
            .map(|ip| ip.to_string())
            .unwrap_or_else(|| detect_local_ipv4().unwrap_or_default()),
        isp: "中国电信".into(),
        timestamp_ms: now_ms().to_string(),
    };
    let rendered = render_logout_request(&template, &context)?;
    send_rendered_request(&rendered, &template.encoding, bind_ipv4, LOGIN_TIMEOUT_SECS).await
}

/// 「断开」按钮的实现：先停 Guard（手动断开闸保持），再真正发送一次注销请求。
pub async fn campus_auth_disconnect_for_data_dir(
    data_dir: &Path,
) -> Result<CampusAuthStatus, String> {
    CAMPUS_MANUAL_DISCONNECT.store(true, Ordering::SeqCst);
    stop_campus_guard();
    let now = now_ms();
    let logout_result = campus_auth_logout_for_data_dir(data_dir).await;
    let message = match &logout_result {
        Ok((status, _)) => format!("已手动断开（注销请求已发送，HTTP {status}）"),
        Err(err) => format!("已手动断开（注销请求失败：{err}）"),
    };
    with_status(|s| {
        s.state = "offline".into();
        s.message = message.clone();
        s.last_checked_ms = now;
        s.next_retry_ms = 0;
        s.retry_count = 0;
        s.business_rejected = false;
    });
    Ok(current_status())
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

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProbeUrlResult {
    pub url: String,
    /// "online" | "captive_portal" | "offline"
    pub outcome: String,
    pub status_code: Option<u16>,
    pub location: Option<String>,
    pub error: Option<String>,
    pub elapsed_ms: u32,
}

impl ProbeUrlResult {
    pub fn outcome_enum(&self) -> ProbeOutcome {
        match self.outcome.as_str() {
            "online" => ProbeOutcome::Online,
            "captive_portal" => ProbeOutcome::CaptivePortal,
            _ => ProbeOutcome::Offline,
        }
    }
}

/// 对探活 URL 发一次 GET（不跟随重定向、2 秒超时、no_proxy、可选 local_address 绑定）。
/// 返回诊断可直显的完整结果：statusCode / location / error / elapsedMs。
pub async fn probe_http_detailed(url: &str, bind_ipv4: Option<Ipv4Addr>) -> ProbeUrlResult {
    let started = Instant::now();
    let client =
        match build_campus_http_client(Duration::from_secs(PROBE_TIMEOUT_SECS), false, bind_ipv4) {
            Ok(client) => client,
            Err(err) => {
                return ProbeUrlResult {
                    url: url.to_string(),
                    outcome: "offline".into(),
                    status_code: None,
                    location: None,
                    error: Some(err),
                    elapsed_ms: elapsed_ms(started),
                }
            }
        };
    match client.get(url).send().await {
        Ok(resp) => {
            let code = resp.status().as_u16();
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            let (outcome, error) = match code {
                200..=299 => ("online", None),
                301 | 302 | 303 | 307 | 308 => ("captive_portal", None),
                _ => ("offline", Some(format!("HTTP {code}"))),
            };
            ProbeUrlResult {
                url: url.to_string(),
                outcome: outcome.into(),
                status_code: Some(code),
                location,
                error,
                elapsed_ms: elapsed_ms(started),
            }
        }
        Err(err) => ProbeUrlResult {
            url: url.to_string(),
            outcome: "offline".into(),
            status_code: None,
            location: None,
            error: Some(err.to_string()),
            elapsed_ms: elapsed_ms(started),
        },
    }
}

/// 对探活 URL 发一次 GET（不跟随重定向、2 秒超时）：
/// - 200/204（2xx）→ Online
/// - 301/302/303/307/308（3xx）→ CaptivePortal（校园网网关劫持/认证页）
/// - 其余状态码、超时、网络错误 → Offline
pub async fn probe_http_status(url: &str) -> ProbeOutcome {
    probe_http_detailed(url, None).await.outcome_enum()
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

/// 纯函数：Guard 此刻是否应该自动尝试登录。
/// 业务拒登（business_rejected）时永不自动重试，必须等用户手动「立即认证」重置。
pub fn guard_should_attempt_login(status: &CampusAuthStatus, now_ms: u64) -> bool {
    !status.business_rejected
        && matches!(status.state.as_str(), "offline" | "error")
        && now_ms >= status.next_retry_ms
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
        manifest_sha256: None,
        reauth_required: false,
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
    set_status_data_dir(&app.state::<AppState>().data_dir);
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
                    let settings = load_network_settings(&data_dir);
                    let adapters = list_network_adapters();
                    let (outcome, bind_error) =
                        match resolve_request_binding_from_adapters(&settings, &adapters) {
                            Ok(bind) => (
                                probe_http_detailed(&settings.probe_url, bind)
                                    .await
                                    .outcome_enum(),
                                None,
                            ),
                            Err(err) => (ProbeOutcome::Offline, Some(err)),
                        };
                    let latency = elapsed_ms(started);
                    record_probe_result(outcome);
                    with_status(|s| s.latency_ms = latency);
                    if let Some(err) = bind_error {
                        with_status(|s| s.message = err);
                    }
                    if outcome != ProbeOutcome::Online {
                        on_guard_failure(&app, &current_status().message);
                    }
                }
            }
            "offline" | "error" => {
                if guard_should_attempt_login(&snapshot, now) {
                    if snapshot.has_credentials {
                        let _ = campus_auth_login_for_data_dir(&data_dir).await;
                        let after = current_status();
                        if after.business_rejected {
                            on_guard_failure(&app, &after.message);
                        }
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
// 4b) 单步诊断沙箱（只读；绝不改正常 status/guard）
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnoseFormField {
    pub name: String,
    pub value_masked: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnoseProbeReport {
    pub bound_interface: Option<String>,
    pub bound_interface_ipv4: Option<String>,
    pub local_ipv4: String,
    pub no_proxy: bool,
    pub probe_url: String,
    pub results: Vec<ProbeUrlResult>,
    pub fail_reason: Option<String>,
    pub adapters: Vec<NetworkAdapterInfo>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiagnoseLoginReport {
    pub attempted: bool,
    pub fail_reason: Option<String>,
    pub bound_interface: Option<String>,
    pub local_ipv4: String,
    pub no_proxy: bool,
    pub account_masked: String,
    pub url: String,
    pub method: String,
    pub header_keys: Vec<String>,
    pub form_field_names: Vec<String>,
    pub form_fields: Vec<DiagnoseFormField>,
    pub http_status: Option<u16>,
    pub decoded_body: String,
    pub parsed_success: Option<bool>,
    pub message: String,
    pub elapsed_ms: u32,
}

fn redact_diagnostic_text(text: &str, account: &str, password: &str) -> String {
    let mut out = text.to_string();
    if !account.is_empty() {
        let masked = mask_account(account);
        out = out.replace(account, &masked);
        let encoded = percent_encode_bytes(account.as_bytes());
        if encoded != account {
            let masked_encoded = percent_encode_bytes(masked.as_bytes());
            out = out.replace(&encoded, &masked_encoded);
            let encoded_lower = encoded.to_ascii_lowercase();
            if encoded_lower != encoded {
                out = out.replace(&encoded_lower, &masked_encoded);
            }
        }
    }
    if !password.is_empty() {
        out = out.replace(password, "***");
        let encoded = percent_encode_bytes(password.as_bytes());
        if encoded != password {
            out = out.replace(&encoded, "***");
            let encoded_lower = encoded.to_ascii_lowercase();
            if encoded_lower != encoded {
                out = out.replace(&encoded_lower, "***");
            }
        }
    }
    out
}

fn diagnostic_form_fields(pairs: &[TemplatePair]) -> Vec<DiagnoseFormField> {
    pairs
        .iter()
        .map(|p| DiagnoseFormField {
            name: p.name.clone(),
            value_masked: if is_account_field(&p.name) {
                mask_account(p.value.trim())
            } else {
                "***".to_string()
            },
        })
        .collect()
}

/// 探活诊断：同时试 CAMPUS_PROBE_URLS 里的两个默认 URL（加当前选中的 URL），返回完整可直显 JSON。
pub async fn diagnose_probe_for_data_dir(data_dir: &Path) -> DiagnoseProbeReport {
    let settings = load_network_settings(data_dir);
    let adapters = list_network_adapters();
    let mut report = DiagnoseProbeReport {
        bound_interface: settings.bound_interface.clone(),
        bound_interface_ipv4: None,
        local_ipv4: detect_local_ipv4().unwrap_or_default(),
        no_proxy: true,
        probe_url: settings.probe_url.clone(),
        results: Vec::new(),
        fail_reason: None,
        adapters: adapters.clone(),
    };
    let bind = match resolve_request_binding_from_adapters(&settings, &adapters) {
        Ok(bind) => bind,
        Err(err) => {
            report.fail_reason = Some(err);
            return report;
        }
    };
    if let Some(ip) = bind {
        report.bound_interface_ipv4 = Some(ip.to_string());
        report.local_ipv4 = ip.to_string();
    }
    let mut urls: Vec<String> = CAMPUS_PROBE_URLS.iter().map(|s| s.to_string()).collect();
    if !urls.contains(&settings.probe_url) {
        urls.insert(0, settings.probe_url.clone());
    }
    for url in urls {
        report.results.push(probe_http_detailed(&url, bind).await);
    }
    report
}

/// 试登诊断：允许实际发送一次登录请求并返回脱敏摘要（不写 status，不触发 guard）。
pub async fn diagnose_login_for_data_dir(data_dir: &Path) -> DiagnoseLoginReport {
    let settings = load_network_settings(data_dir);
    let adapters = list_network_adapters();
    let mut report = DiagnoseLoginReport {
        attempted: false,
        fail_reason: None,
        bound_interface: settings.bound_interface.clone(),
        local_ipv4: String::new(),
        no_proxy: true,
        account_masked: String::new(),
        url: String::new(),
        method: String::new(),
        header_keys: Vec::new(),
        form_field_names: Vec::new(),
        form_fields: Vec::new(),
        http_status: None,
        decoded_body: String::new(),
        parsed_success: None,
        message: String::new(),
        elapsed_ms: 0,
    };
    let bind = match resolve_request_binding_from_adapters(&settings, &adapters) {
        Ok(bind) => bind,
        Err(err) => {
            report.fail_reason = Some(err);
            return report;
        }
    };
    report.local_ipv4 = match bind {
        Some(ip) => ip.to_string(),
        None => detect_local_ipv4().unwrap_or_default(),
    };
    let creds = match load_credentials(data_dir) {
        Ok(creds) => creds,
        Err(err) => {
            report.fail_reason = Some(err);
            return report;
        }
    };
    report.account_masked = mask_account(&creds.account);
    let template = load_template(data_dir);
    let context = TemplateContext {
        account: creds.account.clone(),
        password: creds.password.clone(),
        ip: report.local_ipv4.clone(),
        isp: "中国电信".into(),
        timestamp_ms: now_ms().to_string(),
    };
    let rendered = match try_render_template(&template, &context) {
        Ok(rendered) => rendered,
        Err(err) => {
            report.fail_reason = Some(redact_diagnostic_text(
                &err,
                &creds.account,
                &creds.password,
            ));
            return report;
        }
    };
    report.url = redact_diagnostic_text(&rendered.url, &creds.account, &creds.password);
    report.method = rendered.method.clone();
    report.header_keys = rendered.headers.iter().map(|h| h.name.clone()).collect();
    report.form_field_names = rendered.form_pairs.iter().map(|p| p.name.clone()).collect();
    report.form_fields = diagnostic_form_fields(&rendered.form_pairs);
    report.attempted = true;
    let started = Instant::now();
    let sent = send_login_request(&rendered, &template.encoding, bind).await;
    report.elapsed_ms = elapsed_ms(started);
    match sent {
        Err(err) => {
            let safe = redact_diagnostic_text(&err, &creds.account, &creds.password);
            report.fail_reason = Some(safe.clone());
            report.message = safe;
        }
        Ok((status, body)) => {
            report.http_status = Some(status);
            report.decoded_body = redact_diagnostic_text(&body, &creds.account, &creds.password);
            let parsed = parse_json_from_text(&body);
            let json_success = parsed
                .as_ref()
                .and_then(|v| v.get("success"))
                .and_then(|v| v.as_bool());
            report.parsed_success = json_success.or_else(|| {
                Some(evaluate_success_rules(
                    &template.success_rules,
                    status,
                    &body,
                ))
            });
            report.message = parsed
                .as_ref()
                .and_then(|v| v.get("msg").or_else(|| v.get("message")))
                .map(|v| match v {
                    serde_json::Value::String(s) => {
                        redact_diagnostic_text(s, &creds.account, &creds.password)
                    }
                    other => {
                        redact_diagnostic_text(&other.to_string(), &creds.account, &creds.password)
                    }
                })
                .unwrap_or_default();
        }
    }
    report
}

#[tauri::command]
pub async fn campus_auth_diagnose_probe(
    state: State<'_, AppState>,
) -> Result<DiagnoseProbeReport, String> {
    Ok(diagnose_probe_for_data_dir(&state.data_dir).await)
}

#[tauri::command]
pub async fn campus_auth_diagnose_login(
    state: State<'_, AppState>,
) -> Result<DiagnoseLoginReport, String> {
    Ok(diagnose_login_for_data_dir(&state.data_dir).await)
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

    fn http_response_bytes(status: &str, content_type: &str, body: &[u8]) -> Vec<u8> {
        let mut out = format!(
            "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        out.extend_from_slice(body);
        out
    }

    fn spawn_http_once_bytes(response: Vec<u8>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut buf = [0u8; 8192];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(&response);
                let _ = stream.flush();
            }
        });
        format!("http://{addr}/probe")
    }

    /// 单连接 HTTP server：记录完整请求文本（headers+body），返回 gateway 根地址。
    fn spawn_http_capture(response: Vec<u8>) -> (String, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = mpsc::channel::<String>();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut buf = [0u8; 16384];
                let n = stream.read(&mut buf).unwrap_or(0);
                let _ = tx.send(String::from_utf8_lossy(&buf[..n]).into_owned());
                let _ = stream.write_all(&response);
                let _ = stream.flush();
            }
        });
        (format!("http://{addr}"), rx)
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
        let blob = seal_credentials("demo_user", "demo_pass", Some(CAMPUS_DPAPI_ENTROPY)).unwrap();
        let back = unseal_credentials(&blob, Some(CAMPUS_DPAPI_ENTROPY)).unwrap();
        assert_eq!(back.account, "demo_user");
        assert_eq!(back.password, "demo_pass");
    }

    #[test]
    fn mask_account_keeps_first_two_and_last_two() {
        assert_eq!(mask_account("demo_user"), "de*****er");
        assert_eq!(mask_account("abc"), "***");
        assert_eq!(mask_account(""), "");
    }

    #[test]
    fn credential_file_lifecycle_has_no_plaintext() {
        let dir = temp_data_dir("cred");
        assert!(!read_credential_info(&dir).has_credentials);
        let info = save_credentials_in(&dir, "demo_user", "demo_pass").unwrap();
        assert!(info.has_credentials);
        assert_eq!(info.account_masked, "de*****er");
        assert_eq!(
            credentials_path(&dir),
            dir.join("secrets").join("campus-auth.dpapi")
        );
        assert!(credentials_path(&dir).is_file());

        let raw = fs::read(credentials_path(&dir)).unwrap();
        assert!(!raw.windows("demo_pass".len()).any(|w| w == b"demo_pass"));
        let meta = fs::read_to_string(credential_meta_path(&dir)).unwrap();
        assert!(!meta.contains("demo_pass"));
        assert!(!meta.contains("demo_user"));

        let again = read_credential_info(&dir);
        assert_eq!(again, info);
        let loaded = load_credentials(&dir).unwrap();
        assert_eq!(loaded.account, "demo_user");
        assert_eq!(loaded.password, "demo_pass");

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
            preset_id: "custom".into(),
            logout_url: String::new(),
            logout_form: Vec::new(),
        };
        let context = TemplateContext {
            account: "alice@example.com".into(),
            password: "s3cret".into(),
            ip: "10.1.2.3".into(),
            isp: "cernet".into(),
            timestamp_ms: "1700000000000".into(),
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
            timestamp_ms: "1700000000000".into(),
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
  --data-raw 'DDDDD=demo_user&upass=demo_pass&R1=0&R2=1' \
  -X POST"#;
        let t =
            parse_curl_to_template(curl, "抓包模板", Some("demo_user"), Some("demo_pass")).unwrap();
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
        assert!(s.get("localIp").is_some());
        assert!(s.get("adapterName").is_some());
        assert!(s.get("gatewayIp").is_some());
        assert!(s.get("dnsServers").is_some());
        assert!(s.get("macAddress").is_some());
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
        save_credentials_in(&dir, "demo_user", "demo_pass").unwrap();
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
            preset_id: "custom".into(),
            logout_url: String::new(),
            logout_form: Vec::new(),
        };
        save_template_in(&dir, template).unwrap();
        let status = campus_auth_login_for_data_dir(&dir).await.unwrap();
        assert_eq!(status.state, "online");
        assert!(status.last_login_ms > 0);
        assert_eq!(status.retry_count, 0);
        let request = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(request.contains("DDDDD=demo_user"));
        assert!(request.contains("upass=demo_pass"));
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

    // ---- 5) Phase 2B 模板引擎升级：rc4_hex / 占位符管线 / timestamp_ms ----

    #[test]
    fn rc4_hex_vectors_match_js_reference() {
        // 固定向量按 JS charCodeAt 语义手算/对拍：UTF-16 码元低字节周期填 key，u16 异或后 02x。
        let vectors: &[(&str, &str, &str)] = &[
            ("secret", "key", "7809579f41fb"),
            ("  secret  ", "key", "7809579f41fb"), // 首尾空白被 trim
            ("demo_pass", "1735000000000", "d302017507966dbc49"),
            ("password", "timestamp_ms", "db05a061c0342ed7"),
            ("Password123", "k3y", "2ef5764a98511681731741"),
            ("密码", "key", "5bcd786d"),              // 中文 UTF-16 码元
            ("中文密码", "密钥", "4e81651e5b6378e7"), // 中文 key 也按 UTF-16 码元周期填
            ("a😀b", "key", "6ad851de348f"),          // 代理对（两个 UTF-16 码元）
            ("abc", "a", "71defb"),
            ("a`", "key", "6a0c"), // 前导零字节 <0x10：必须补成 2 位
            ("al", "key", "6a00"), // 零字节 0x00
        ];
        for (plain, key, expected) in vectors {
            assert_eq!(
                rc4_hex(plain, key).unwrap(),
                *expected,
                "rc4_hex({plain:?}, {key:?})"
            );
        }
        assert_eq!(
            rc4_hex("  secret  ", "key").unwrap(),
            rc4_hex("secret", "key").unwrap()
        );
        assert!(rc4_hex("a`", "key").unwrap().ends_with("0c"));
        assert_eq!(rc4_hex("al", "key").unwrap(), "6a00");
        assert!(rc4_hex("secret", "")
            .unwrap_err()
            .contains("E_RC4_KEY_EMPTY"));
        assert_eq!(rc4_hex("   ", "key").unwrap(), "");
    }

    #[test]
    fn placeholder_pipeline_supports_rc4_hex_base64_md5_hex_url_encode() {
        let ctx = TemplateContext {
            account: "demo_user".into(),
            password: "p@ss w0rd".into(),
            ip: "192.168.1.5".into(),
            isp: "ct".into(),
            timestamp_ms: "1735000000000".into(),
        };
        assert_eq!(
            substitute_placeholders_checked("{{account}}", &ctx).unwrap(),
            "demo_user"
        );
        assert_eq!(
            substitute_placeholders_checked("{{password|base64}}", &ctx).unwrap(),
            "cEBzcyB3MHJk"
        );
        assert_eq!(
            substitute_placeholders_checked("{{password|md5_hex}}", &ctx).unwrap(),
            "23dbdf3e325c805dd816b0700c11f831"
        );
        assert_eq!(
            substitute_placeholders_checked("{{password|url_encode}}", &ctx).unwrap(),
            "p%40ss%20w0rd"
        );
        let via_ts =
            substitute_placeholders_checked("{{password|rc4_hex:timestamp_ms}}", &ctx).unwrap();
        assert_eq!(
            via_ts,
            rc4_hex("p@ss w0rd", "1735000000000").unwrap(),
            "rc4_hex:<var> 要查上下文变量"
        );
        assert_ne!(via_ts, rc4_hex("p@ss w0rd", "timestamp_ms").unwrap());
        let literal =
            substitute_placeholders_checked("{{password|rc4_hex:literal_key}}", &ctx).unwrap();
        assert_eq!(literal, rc4_hex("p@ss w0rd", "literal_key").unwrap());
        let chained =
            substitute_placeholders_checked("{{password|rc4_hex:timestamp_ms|base64}}", &ctx)
                .unwrap();
        {
            use base64::Engine as _;
            assert_eq!(
                chained,
                base64::engine::general_purpose::STANDARD.encode(via_ts.as_bytes())
            );
        }
        assert_eq!(
            substitute_placeholders_checked("{{unknown}}", &ctx).unwrap(),
            "{{unknown}}"
        );
        assert!(
            substitute_placeholders_checked("{{password|rc4_hex:}}", &ctx)
                .unwrap_err()
                .contains("E_RC4_KEY_EMPTY")
        );
        assert!(substitute_placeholders_checked("{{password|nope}}", &ctx)
            .unwrap_err()
            .contains("E_TEMPLATE_TRANSFORM"));
        assert_eq!(md5_hex(""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex("abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(md5_hex("中文"), "a7bac2239fcdcb3a067903d8077c4a07");
    }

    #[test]
    fn timestamp_ms_consistent_between_auth_tag_and_pwd() {
        let t = default_sangfor_template();
        let ctx = TemplateContext {
            account: "demo_user".into(),
            password: "demo_pass".into(),
            ip: "192.168.1.5".into(),
            isp: "ct".into(),
            timestamp_ms: "1735000000000".into(),
        };
        let rendered = try_render_template(&t, &ctx).unwrap();
        let field = |name: &str| {
            rendered
                .form_pairs
                .iter()
                .find(|p| p.name == name)
                .unwrap()
                .value
                .clone()
        };
        let auth_tag = field("auth_tag");
        let pwd = field("pwd");
        assert_eq!(auth_tag, "1735000000000");
        assert_eq!(auth_tag.len(), 13);
        assert_eq!(pwd, rc4_hex("demo_pass", &auth_tag).unwrap());

        // 空 timestamp 的上下文：try_render_template 先冻结一个 now_ms()，同一次渲染两处一致。
        let ctx2 = TemplateContext {
            account: "demo_user".into(),
            password: "demo_pass".into(),
            ..Default::default()
        };
        let rendered2 = try_render_template(&t, &ctx2).unwrap();
        let f2 = |name: &str| {
            rendered2
                .form_pairs
                .iter()
                .find(|p| p.name == name)
                .unwrap()
                .value
                .clone()
        };
        let ts2 = f2("auth_tag");
        assert_eq!(ts2.len(), 13);
        assert!(ts2.chars().all(|c| c.is_ascii_digit()));
        assert_eq!(f2("pwd"), rc4_hex("demo_pass", &ts2).unwrap());
    }

    // ---- 6) Phase 2B 多网关预设：Sangfor ----

    #[test]
    fn sangfor_template_valid_and_contains_exact_fields() {
        let t = default_sangfor_template();
        assert_eq!(t.url, "http://1.1.1.4/ac_portal/login.php");
        assert_eq!(t.method, "POST");
        assert_eq!(t.encoding, "utf-8");
        assert_eq!(t.preset_id, "sangfor");
        let headers: Vec<(&str, &str)> = t
            .headers
            .iter()
            .map(|h| (h.name.as_str(), h.value.as_str()))
            .collect();
        assert_eq!(
            headers,
            vec![
                (
                    "Content-Type",
                    "application/x-www-form-urlencoded; charset=UTF-8"
                ),
                ("X-Requested-With", "XMLHttpRequest"),
                ("Origin", "http://1.1.1.4"),
                ("Referer", "http://1.1.1.4/ac_portal/"),
            ]
        );
        let names: Vec<&str> = t.form.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["opr", "userName", "pwd", "auth_tag", "rememberPwd"]
        );
        assert_eq!(t.form[0].value, "pwdLogin");
        assert_eq!(t.form[1].value, "{{account}}");
        assert_eq!(t.form[2].value, "{{password|rc4_hex:timestamp_ms}}");
        assert_eq!(t.form[3].value, "{{timestamp_ms}}");
        assert_eq!(t.form[4].value, "1");
        assert_eq!(t.success_rules.len(), 1);
        assert_eq!(t.success_rules[0].kind, "json");
        assert_eq!(t.success_rules[0].json_path.as_deref(), Some("success"));
        assert_eq!(t.success_rules[0].value, "true");
        validate_and_normalize_template(t.clone()).unwrap();

        let custom = sangfor_template_for_gateway("10.2.3.4:8080/").unwrap();
        assert_eq!(custom.url, "http://10.2.3.4:8080/ac_portal/login.php");
        assert!(custom
            .headers
            .iter()
            .any(|h| h.name == "Origin" && h.value == "http://10.2.3.4:8080"));
        assert!(custom
            .headers
            .iter()
            .any(|h| h.name == "Referer" && h.value == "http://10.2.3.4:8080/ac_portal/"));
        assert!(sangfor_template_for_gateway("ftp://x").is_err());

        let presets = list_presets();
        let ids: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["drcom", "sangfor", "custom"]);
        assert!(presets[1].template.is_some());
        assert!(presets[2].template.is_none());
        assert_eq!(
            preset_template_for_gateway("sangfor", None).unwrap(),
            Some(default_sangfor_template())
        );
        assert_eq!(
            preset_template_for_gateway("drcom", None).unwrap(),
            Some(default_drcom_template())
        );
        assert_eq!(preset_template_for_gateway("custom", None).unwrap(), None);
        assert!(preset_template_for_gateway("nope", None).is_err());
        let dir = temp_data_dir("preset-apply");
        let applied = apply_preset_for_data_dir(&dir, "sangfor", Some("http://10.9.9.9")).unwrap();
        assert_eq!(applied.url, "http://10.9.9.9/ac_portal/login.php");
        assert_eq!(load_template(&dir), applied);
        assert_eq!(
            apply_preset_for_data_dir(&dir, "custom", None).unwrap(),
            applied
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn sangfor_text_html_json_success_flow_and_timestamp_consistency() {
        let body = br#"<html><body><script>var msg = {"success": true, "msg": "ok"};</script></body></html>"#.to_vec();
        let response = http_response_bytes("200 OK", "text/html; charset=UTF-8", &body);
        let (gateway, rx) = spawn_http_capture(response);
        let dir = temp_data_dir("sangfor-ok");
        save_credentials_in(&dir, "demo_user", "demo_pass").unwrap();
        save_template_in(&dir, sangfor_template_for_gateway(&gateway).unwrap()).unwrap();
        let status = campus_auth_login_for_data_dir(&dir).await.unwrap();
        assert_eq!(status.state, "online");
        let request = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(request.starts_with("POST /ac_portal/login.php "));
        let lower = request.to_ascii_lowercase();
        assert!(lower.contains("x-requested-with: xmlhttprequest"));
        assert!(lower.contains("content-type: application/x-www-form-urlencoded; charset=utf-8"));
        let body = request.split("\r\n\r\n").nth(1).unwrap_or("");
        let pairs: Vec<(&str, &str)> = body.split('&').filter_map(|p| p.split_once('=')).collect();
        let names: Vec<&str> = pairs.iter().map(|(n, _)| *n).collect();
        assert_eq!(
            names,
            vec!["opr", "userName", "pwd", "auth_tag", "rememberPwd"]
        );
        assert_eq!(pairs[0].1, "pwdLogin");
        assert_eq!(pairs[1].1, "demo_user");
        assert_eq!(pairs[4].1, "1");
        let pwd = pairs[2].1;
        let auth_tag = pairs[3].1;
        assert_eq!(auth_tag.len(), 13);
        assert_eq!(pwd, rc4_hex("demo_pass", auth_tag).unwrap());
        with_status(|s| *s = CampusAuthStatus::default());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn sangfor_success_false_business_reject_stops_retry() {
        with_status(|s| *s = CampusAuthStatus::default());
        let body = r#"<html><div>{"success": false, "msg": "密码错误"}</div></html>"#
            .as_bytes()
            .to_vec();
        let response = http_response_bytes("200 OK", "text/html; charset=utf-8", &body);
        let (gateway, _rx) = spawn_http_capture(response);
        let dir = temp_data_dir("sangfor-reject");
        save_credentials_in(&dir, "demo_user", "demo_pass").unwrap();
        save_template_in(&dir, sangfor_template_for_gateway(&gateway).unwrap()).unwrap();
        let err = campus_auth_login_for_data_dir(&dir).await.unwrap_err();
        assert!(err.contains("E_AUTH_BUSINESS_REJECTED"));
        assert!(err.contains("业务拒登"));
        assert!(err.contains("密码错误"));
        let status = current_status();
        assert_eq!(status.state, "error");
        assert_eq!(status.retry_count, 0);
        assert_eq!(status.next_retry_ms, 0);
        assert!(status.business_rejected);
        assert!(status.message.contains("业务拒登") && status.message.contains("密码错误"));
        assert!(!guard_should_attempt_login(&status, 9_999_999_999_999));
        with_status(|s| *s = CampusAuthStatus::default());
        let mut normal = CampusAuthStatus::default();
        normal.state = "offline".into();
        assert!(guard_should_attempt_login(&normal, 0));
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn decode_response_text_falls_back_to_gbk_when_content_type_lies() {
        let text = "{\"success\":false,\"msg\":\"账号已停用\"}";
        let bytes = string_to_gbk(text).unwrap();
        let decoded = decode_response_text(&bytes, Some("text/html; charset=utf-8"), "utf-8");
        assert_eq!(decoded, text);
        assert_eq!(
            extract_business_rejection_message(&decoded).as_deref(),
            Some("账号已停用")
        );
        assert!(parse_json_from_text(&format!("<html>{text}</html>")).is_some());
    }

    // ---- 7) Phase 2B 网络设置 / 网卡绑定 ----

    #[test]
    fn network_settings_defaults_roundtrip_serde() {
        assert_eq!(CAMPUS_PROBE_URLS.len(), 2);
        assert!(CAMPUS_PROBE_URLS.contains(&CAMPUS_PROBE_URL));
        assert!(CAMPUS_PROBE_URLS.contains(&CAMPUS_PROBE_URL_MSFT));
        let d = CampusAuthNetworkSettings::default();
        assert_eq!(d.probe_url, CAMPUS_PROBE_URL);
        assert_eq!(d.bound_interface, None);
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(v["probeUrl"], CAMPUS_PROBE_URL);
        assert!(v.get("boundInterface").is_some());
        let presets = probe_url_presets();
        assert_eq!(presets.len(), 2);
        assert!(presets.iter().any(|p| p.url == CAMPUS_PROBE_URL_MSFT));

        let dir = temp_data_dir("netsettings");
        assert_eq!(load_network_settings(&dir), d);
        let wanted = CampusAuthNetworkSettings {
            probe_url: CAMPUS_PROBE_URL_MSFT.into(),
            bound_interface: Some(" WLAN ".into()),
        };
        let saved = save_network_settings_in(&dir, wanted).unwrap();
        assert_eq!(saved.bound_interface.as_deref(), Some("WLAN"));
        assert!(network_settings_path(&dir).is_file());
        assert_eq!(load_network_settings(&dir), saved);
        assert!(save_network_settings_in(
            &dir,
            CampusAuthNetworkSettings {
                probe_url: "not a url".into(),
                bound_interface: None
            }
        )
        .is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn network_adapter_serialization_and_binding_pure() {
        let a = NetworkAdapterInfo {
            friendly_name: "WLAN".into(),
            description: "Intel Wi-Fi".into(),
            ipv4: "192.168.1.23".into(),
            gateway_ip: "192.168.1.1".into(),
            dns_servers: vec!["223.5.5.5".into(), "192.168.1.1".into()],
            mac_address: "D8:BB:C1:4A:2E:71".into(),
            is_up: true,
            is_virtual: false,
            is_rndis: false,
            recommended: true,
            if_index: 7,
        };
        let v = serde_json::to_value(&a).unwrap();
        assert_eq!(v["friendlyName"], "WLAN");
        assert_eq!(v["ipv4"], "192.168.1.23");
        assert_eq!(v["isUp"], true);
        assert_eq!(v["isVirtual"], false);
        assert_eq!(v["isRndis"], false);
        assert_eq!(v["recommended"], true);
        assert!(v.get("ifIndex").is_some());
        assert_eq!(v["gatewayIp"], "192.168.1.1");
        assert_eq!(v["dnsServers"][0], "223.5.5.5");
        assert_eq!(v["macAddress"], "D8:BB:C1:4A:2E:71");
        assert_eq!(
            resolve_bound_interface_ipv4(&[a.clone()], "WLAN").unwrap(),
            Ipv4Addr::new(192, 168, 1, 23)
        );
        assert!(resolve_bound_interface_ipv4(&[a.clone()], "不存在")
            .unwrap_err()
            .starts_with("E_NIC_OFFLINE"));
        let down = NetworkAdapterInfo {
            is_up: false,
            ..a.clone()
        };
        assert!(resolve_bound_interface_ipv4(&[down], "WLAN")
            .unwrap_err()
            .starts_with("E_NIC_OFFLINE"));
        let settings = CampusAuthNetworkSettings::default();
        assert_eq!(
            resolve_request_binding_from_adapters(&settings, &[a.clone()]).unwrap(),
            None
        );
        let bound = CampusAuthNetworkSettings {
            bound_interface: Some("WLAN".into()),
            ..Default::default()
        };
        assert_eq!(
            resolve_request_binding_from_adapters(&bound, &[a.clone()]).unwrap(),
            Some(Ipv4Addr::new(192, 168, 1, 23))
        );
        let (is_virtual, is_rndis, recommended) = classify_adapter_flags(
            "vEthernet (WSL)",
            "Hyper-V Virtual Ethernet",
            6,
            true,
            "172.1.1.1",
        );
        assert!(is_virtual && !is_rndis && !recommended);
        let (_, is_rndis, recommended) = classify_adapter_flags(
            "以太网 3",
            "Remote NDIS based Internet Sharing Device",
            6,
            true,
            "192.168.42.2",
        );
        assert!(is_rndis && !recommended);
    }

    fn adapter_fixture(friendly: &str, ipv4: &str, recommended: bool) -> NetworkAdapterInfo {
        NetworkAdapterInfo {
            friendly_name: friendly.into(),
            description: format!("{friendly} NIC"),
            ipv4: ipv4.into(),
            gateway_ip: "192.168.1.1".into(),
            dns_servers: vec!["223.5.5.5".into()],
            mac_address: "AA:BB:CC:DD:EE:FF".into(),
            is_up: true,
            is_virtual: false,
            is_rndis: false,
            recommended,
            if_index: 1,
        }
    }

    #[test]
    fn choose_adapter_for_status_prefers_bound_then_recommended_then_fallback() {
        let rndis = NetworkAdapterInfo {
            friendly_name: "以太网 3".into(),
            description: "Remote NDIS based Internet Sharing Device".into(),
            ipv4: "192.168.42.2".into(),
            is_virtual: false,
            is_rndis: true,
            recommended: false,
            ..adapter_fixture("以太网 3", "192.168.42.2", false)
        };
        let wlan = adapter_fixture("WLAN", "192.168.1.23", true);
        let eth = adapter_fixture("以太网", "10.0.0.8", false);
        let adapters = vec![rndis.clone(), wlan.clone(), eth.clone()];

        // 绑定优先：即使绑定的是未推荐的物理网卡，也按 FriendlyName 命中。
        assert_eq!(
            choose_adapter_for_status(&adapters, Some(" 以太网 "))
                .map(|a| a.friendly_name.as_str()),
            Some("以太网")
        );
        // 绑定名不存在 → 自动回落到推荐网卡。
        assert_eq!(
            choose_adapter_for_status(&adapters, Some("不存在")).map(|a| a.friendly_name.as_str()),
            Some("WLAN")
        );
        // 无绑定 → 第一张 recommended。
        assert_eq!(
            choose_adapter_for_status(&adapters, None).map(|a| a.friendly_name.as_str()),
            Some("WLAN")
        );
        // 无 recommended → 第一张已连接物理网卡（跳过 RNDIS）。
        let no_recommended = vec![
            rndis,
            NetworkAdapterInfo {
                recommended: false,
                ..wlan
            },
            eth,
        ];
        assert_eq!(
            choose_adapter_for_status(&no_recommended, None).map(|a| a.friendly_name.as_str()),
            Some("WLAN")
        );
        // 只有 RNDIS / 虚拟网卡 → 兜底任意有 IPv4 的网卡。
        let only_rndis = vec![
            NetworkAdapterInfo {
                recommended: false,
                ..adapter_fixture("以太网 3", "192.168.42.2", false)
            },
            NetworkAdapterInfo {
                is_virtual: true,
                recommended: false,
                ..adapter_fixture("vEthernet (WSL)", "172.1.1.1", false)
            },
        ];
        assert_eq!(
            choose_adapter_for_status(&only_rndis, None).map(|a| a.friendly_name.as_str()),
            Some("以太网 3")
        );
        assert!(choose_adapter_for_status(&[], None).is_none());
    }

    #[test]
    fn mac_address_formatting_is_uppercase_colon_separated() {
        assert_eq!(
            format_mac_address(&[0xD8, 0xBB, 0xC1, 0x4A, 0x2E, 0x71]),
            "D8:BB:C1:4A:2E:71"
        );
        assert_eq!(format_mac_address(&[]), "");
        assert_eq!(format_mac_address(&[0x00, 0x01, 0xAB]), "00:01:AB");
        // 超过 8 字节只取前 8 字节，避免异常驱动返回超长地址。
        assert_eq!(
            format_mac_address(&[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
            "01:02:03:04:05:06:07:08"
        );
    }

    #[cfg(windows)]
    #[test]
    fn current_status_fills_real_adapter_ipv4() {
        let adapters = list_network_adapters_checked().unwrap_or_default();
        assert!(
            !adapters.is_empty(),
            "Windows 实测机应至少枚举到一张有 IPv4 的网卡"
        );
        let status = current_status();
        assert!(
            !status.local_ip.is_empty(),
            "未绑定网卡时 current_status().local_ip 必须由推荐网卡填充"
        );
        assert!(
            status.local_ip.parse::<Ipv4Addr>().is_ok(),
            "local_ip 必须是合法 IPv4：{}",
            status.local_ip
        );
        let settings = load_network_settings(&status_data_dir());
        let expected = choose_adapter_for_status(&adapters, settings.bound_interface.as_deref())
            .expect("应能选出展示网卡");
        assert_eq!(status.local_ip, expected.ipv4);
        assert_eq!(status.adapter_name, expected.friendly_name);
    }

    #[tokio::test]
    async fn bound_interface_missing_is_safe_offline() {
        with_status(|s| *s = CampusAuthStatus::default());
        let dir = temp_data_dir("nic-offline");
        save_credentials_in(&dir, "demo_user", "demo_pass").unwrap();
        save_template_in(&dir, default_drcom_template()).unwrap();
        save_network_settings_in(
            &dir,
            CampusAuthNetworkSettings {
                probe_url: CAMPUS_PROBE_URL.into(),
                bound_interface: Some("不存在的网卡-xyz".into()),
            },
        )
        .unwrap();
        assert!(resolve_request_binding(&dir)
            .unwrap_err()
            .starts_with("E_NIC_OFFLINE"));
        let err = campus_auth_login_for_data_dir(&dir).await.unwrap_err();
        assert!(err.starts_with("E_NIC_OFFLINE:"));
        let status = current_status();
        assert_eq!(status.state, "offline");
        assert!(status.message.starts_with("E_NIC_OFFLINE:"));
        with_status(|s| *s = CampusAuthStatus::default());
        let _ = fs::remove_dir_all(&dir);
    }

    // ---- 8) Phase 2B 注销请求 ----

    #[test]
    fn logout_override_renders_custom_url_and_params() {
        let mut t = default_sangfor_template();
        t.logout_url = "http://127.0.0.1:9/custom-logout".into();
        t.logout_form = vec![
            TemplatePair {
                name: "action".into(),
                value: "bye".into(),
            },
            TemplatePair {
                name: "opr".into(),
                value: "logout".into(),
            },
        ];
        let ctx = TemplateContext {
            account: "demo_user".into(),
            password: "demo_pass".into(),
            ..Default::default()
        };
        let r = render_logout_request(&t, &ctx).unwrap();
        assert_eq!(r.url, "http://127.0.0.1:9/custom-logout");
        assert_eq!(r.method, "POST");
        assert_eq!(r.form_pairs[0].name, "action");
        assert_eq!(r.form_pairs[0].value, "bye");
        assert_eq!(r.form_pairs[1].name, "opr");
        assert_eq!(r.form_pairs[1].value, "logout");
        let default_r = render_logout_request(&default_sangfor_template(), &ctx).unwrap();
        assert_eq!(default_r.url, "http://1.1.1.4/ac_portal/login.php");
        assert_eq!(default_r.form_pairs.len(), 1);
        assert_eq!(default_r.form_pairs[0].name, "opr");
        assert_eq!(default_r.form_pairs[0].value, "logout");
    }

    #[tokio::test]
    async fn campus_auth_disconnect_for_data_dir_sends_logout_request() {
        let response = http_response_bytes("200 OK", "application/json", b"{\"success\":true}");
        let (gateway, rx) = spawn_http_capture(response);
        let dir = temp_data_dir("logout");
        save_credentials_in(&dir, "demo_user", "demo_pass").unwrap();
        save_template_in(&dir, sangfor_template_for_gateway(&gateway).unwrap()).unwrap();
        let status = campus_auth_disconnect_for_data_dir(&dir).await.unwrap();
        assert_eq!(status.state, "offline");
        assert!(status.message.contains("注销请求已发送"));
        let request = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(request.starts_with("POST /ac_portal/login.php "));
        let body = request.split("\r\n\r\n").nth(1).unwrap_or("");
        assert!(body.contains("opr=logout"));
        assert!(!body.contains("pwd="));
        with_status(|s| *s = CampusAuthStatus::default());
        let _ = fs::remove_dir_all(&dir);
    }

    // ---- 9) Phase 2B 诊断沙箱 ----

    #[tokio::test]
    async fn diagnose_login_report_redacts_secrets_and_does_not_touch_status() {
        with_status(|s| *s = CampusAuthStatus::default());
        let before = current_status();
        let body = br#"{"success": true, "msg": "ok"}"#.to_vec();
        let response = http_response_bytes("200 OK", "text/html", &body);
        let (gateway, rx) = spawn_http_capture(response);
        let dir = temp_data_dir("diagnose-login");
        save_credentials_in(&dir, "demo_user", "demo_pass").unwrap();
        save_template_in(&dir, sangfor_template_for_gateway(&gateway).unwrap()).unwrap();
        let report = diagnose_login_for_data_dir(&dir).await;
        assert!(report.attempted);
        assert_eq!(report.http_status, Some(200));
        assert_eq!(report.parsed_success, Some(true));
        assert_eq!(report.method, "POST");
        assert_eq!(report.account_masked, "de*****er");
        assert_eq!(report.fail_reason, None);
        assert!(report.header_keys.iter().any(|k| k == "Content-Type"));
        assert!(report.form_field_names.contains(&"userName".to_string()));
        let account_field = report
            .form_fields
            .iter()
            .find(|f| f.name == "userName")
            .unwrap();
        assert_eq!(account_field.value_masked, "de*****er");
        assert!(report
            .form_fields
            .iter()
            .any(|f| f.name == "pwd" && f.value_masked == "***"));
        let json = serde_json::to_string(&report).unwrap();
        assert!(!json.contains("demo_user"));
        assert!(!json.contains("demo_pass"));
        assert!(json.contains("parsedSuccess"));
        assert!(json.contains("decodedBody"));
        assert_eq!(current_status(), before);
        let _ = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn diagnose_login_without_credentials_reports_fail_reason_without_sending() {
        let dir = temp_data_dir("diagnose-nocred");
        let report = diagnose_login_for_data_dir(&dir).await;
        assert!(!report.attempted);
        assert!(report
            .fail_reason
            .unwrap_or_default()
            .contains("E_NO_CREDENTIALS"));
        assert!(report.no_proxy);
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn diagnose_probe_with_missing_bound_interface_reports_fail_reason() {
        let dir = temp_data_dir("diagnose-probe");
        save_network_settings_in(
            &dir,
            CampusAuthNetworkSettings {
                probe_url: CAMPUS_PROBE_URL.into(),
                bound_interface: Some("不存在网卡-diagnose".into()),
            },
        )
        .unwrap();
        let report = diagnose_probe_for_data_dir(&dir).await;
        assert!(report
            .fail_reason
            .unwrap_or_default()
            .starts_with("E_NIC_OFFLINE"));
        assert!(report.results.is_empty());
        assert!(report.no_proxy);
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn probe_http_detailed_reports_status_location_error_elapsed() {
        let url = spawn_http_once_bytes(http_response_bytes("204 No Content", "text/plain", b""));
        let r = probe_http_detailed(&url, None).await;
        assert_eq!(r.outcome, "online");
        assert_eq!(r.status_code, Some(204));
        assert_eq!(r.location, None);
        assert_eq!(r.error, None);
        assert!(r.elapsed_ms < 10_000);

        let resp = b"HTTP/1.1 302 Found\r\nLocation: http://portal.example/login\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_vec();
        let url = spawn_http_once_bytes(resp);
        let r = probe_http_detailed(&url, None).await;
        assert_eq!(r.outcome, "captive_portal");
        assert_eq!(r.status_code, Some(302));
        assert_eq!(r.location.as_deref(), Some("http://portal.example/login"));

        let r = probe_http_detailed("http://127.0.0.1:1/unreachable", None).await;
        assert_eq!(r.outcome, "offline");
        assert!(r.status_code.is_none());
        assert!(r.error.is_some());
    }

    #[test]
    fn list_network_adapters_windows_smoke() {
        let adapters = list_network_adapters_checked();
        println!(
            "network adapters: {}",
            serde_json::to_string_pretty(&adapters).unwrap_or_default()
        );
        let adapters = adapters.unwrap();
        let mut names: Vec<&str> = adapters.iter().map(|a| a.friendly_name.as_str()).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), adapters.len(), "FriendlyName 必须唯一");
        for adapter in &adapters {
            assert!(adapter.ipv4.parse::<Ipv4Addr>().is_ok());
        }
    }
}
