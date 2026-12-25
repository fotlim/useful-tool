//! Phase 2C — 核心自带：离线剪贴板历史与隐私防线。
//!
//! 设计边界：
//! - 历史与设置只落在 `<dataDir>/clipboard/`，原子写（tmp + rename），图片与缩略图为 PNG；
//! - 监听使用 Windows 消息专用窗口 + `AddClipboardFormatListener`，不做高频定时轮询；
//! - 隐私优先：敏感来源进程、`ExcludeClipboardContentFromMonitorProcessing`、
//!   `CanIncludeInClipboardHistory` 任一命中即跳过本次采集；
//! - 所有 Win32 剪贴板访问都只在真实命令 / 监听线程触发；单元测试只触达纯函数和临时目录。

use crate::app_state::AppState;
use crate::logger;
use image::{ImageFormat, RgbaImage};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

pub const CLIPBOARD_EVENT: &str = "useful-tool://clipboard-updated";
pub const EVENT_MAX_ENTRIES: usize = 200;
pub const MAX_TEXT_BYTES: usize = 1024 * 1024; // 1 MiB
pub const MAX_PREVIEW_CHARS: usize = 200;
pub const THUMB_MAX_EDGE: u32 = 256;
pub const SELF_SUPPRESS_WINDOW_MS: u64 = 800;
pub const OPEN_RETRY_COUNT: usize = 3;
pub const OPEN_RETRY_DELAY_MS: u64 = 30;
pub const MAX_IMAGE_BYTES_DEFAULT: u64 = 10 * 1024 * 1024;
pub const MAX_IMAGE_CACHE_BYTES_DEFAULT: u64 = 200 * 1024 * 1024;
pub const MAX_IMAGE_PIXELS: u64 = 64_000_000;
pub const MAX_CLIPBOARD_DIB_BYTES: usize = 300 * 1024 * 1024;

const FMT_EXCLUDE: &str = "ExcludeClipboardContentFromMonitorProcessing";
const FMT_CAN_INCLUDE: &str = "CanIncludeInClipboardHistory";
const DIB_BI_RGB: u32 = 0;
const DIB_BI_BITFIELDS: u32 = 3;
const BUILTIN_PASSWORD_MANAGERS: &[&str] = &[
    "1Password",
    "Bitwarden",
    "KeePass",
    "KeePassXC",
    "LastPass",
    "Dashlane",
    "ProtonPass",
    "Keeper",
    "Enpass",
];

// ---------------------------------------------------------------------------
// 1) 数据模型
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ClipEntry {
    pub id: String,
    pub kind: String,
    pub content: String,
    pub preview: String,
    pub source: String,
    pub timestamp_ms: u64,
    pub pinned: bool,
    pub size_bytes: u64,
    pub image_path: Option<String>,
    pub thumb_path: Option<String>,
    pub files: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ClipboardSettings {
    pub enabled: bool,
    pub max_items: u32,
    pub ignore_password_managers: bool,
    pub sensitive_apps: Vec<String>,
    pub max_image_bytes: u64,
    pub max_image_cache_bytes: u64,
}

impl Default for ClipboardSettings {
    fn default() -> Self {
        let mut apps: Vec<String> = BUILTIN_PASSWORD_MANAGERS
            .iter()
            .map(|s| s.to_string())
            .collect();
        apps.push("微信".into());
        apps.push("支付宝".into());
        Self {
            enabled: true,
            max_items: 500,
            ignore_password_managers: true,
            sensitive_apps: apps,
            max_image_bytes: MAX_IMAGE_BYTES_DEFAULT,
            max_image_cache_bytes: MAX_IMAGE_CACHE_BYTES_DEFAULT,
        }
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardState {
    pub enabled: bool,
    pub item_count: usize,
    pub pinned_count: usize,
    pub max_items: u32,
    pub ignore_password_managers: bool,
    pub sensitive_apps: Vec<String>,
    pub db_path: String,
    pub image_dir: String,
    pub total_bytes: u64,
    pub max_image_bytes: u64,
    pub max_image_cache_bytes: u64,
    pub listener_active: bool,
}

// ---------------------------------------------------------------------------
// 2) 纯函数：分类、隐私匹配、LRU、图像缓存、预览/截断
// ---------------------------------------------------------------------------

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn starts_with_ignore_ascii_case(s: &str, prefix: &str) -> bool {
    s.len() >= prefix.len() && s.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

/// 文本分类：链接（单行 http/https）> 代码（多行 + 代码特征 / shell 提示符）> 普通文本。
pub fn classify_text(text: &str) -> &'static str {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return "text";
    }
    let has_newline = trimmed.contains('\n') || trimmed.contains('\r');
    if !has_newline
        && (starts_with_ignore_ascii_case(trimmed, "http://")
            || starts_with_ignore_ascii_case(trimmed, "https://"))
    {
        return "link";
    }
    const CODE_TOKENS: &[&str] = &[
        "{", "}", ";", "=>", "function", "const ", "def ", "SELECT ", "import ", "fn ",
    ];
    // 单行箭头函数是明确代码特征（不以换行判定，避免把普通单行文本误判为代码）。
    if trimmed.contains("=>") {
        return "code";
    }
    let has_code_token = CODE_TOKENS.iter().any(|token| trimmed.contains(token));
    if has_newline && has_code_token {
        return "code";
    }
    if looks_like_shell_prompt(trimmed) {
        return "code";
    }
    "text"
}

fn looks_like_shell_prompt(text: &str) -> bool {
    let first_line = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .trim_start();
    if first_line.starts_with("$ ")
        || first_line == "$"
        || first_line.starts_with("> ")
        || first_line.starts_with("❯ ")
        || first_line.starts_with("λ ")
        || first_line == ">"
    {
        return true;
    }
    if let Some(pos) = first_line.find('>') {
        let head = first_line[..pos].trim_end();
        if starts_with_ignore_ascii_case(head, "ps ") || starts_with_ignore_ascii_case(head, "ps") {
            if head.eq_ignore_ascii_case("ps") || head.starts_with("PS ") || head.starts_with("ps ")
            {
                return true;
            }
        }
        let bytes = head.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            return true;
        }
    }
    if let Some(token) = first_line.split_whitespace().next() {
        if token.contains('@') && (token.ends_with('$') || token.ends_with('#')) {
            return true;
        }
    }
    false
}

/// 归一化进程名：取 basename、去 `.exe`、转小写。
fn normalize_process_name(name: &str) -> String {
    let trimmed = name.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let base = trimmed.rsplit(['\\', '/']).next().unwrap_or(trimmed).trim();
    let lower = base.to_lowercase();
    let stripped = lower.strip_suffix(".exe").unwrap_or(&lower);
    stripped.trim().to_string()
}

/// 应用标识：在进程名归一化基础上补齐本地化别名（微信/WeChat、支付宝/Alipay）。
fn app_identity(name: &str) -> String {
    let normalized = normalize_process_name(name);
    match normalized.as_str() {
        "微信" | "weixin" | "wechat" => "wechat".into(),
        "支付宝" | "alipay" => "alipay".into(),
        "proton pass" => "protonpass".into(),
        _ => normalized,
    }
}

pub fn process_matches_sensitive(process_name: &str, list: &[String], ignore_pm: bool) -> bool {
    let process = app_identity(process_name);
    if process.is_empty() || process == "unknown" {
        return false;
    }
    if list.iter().any(|app| app_identity(app) == process) {
        return true;
    }
    if ignore_pm
        && BUILTIN_PASSWORD_MANAGERS
            .iter()
            .any(|pm| app_identity(pm) == process)
    {
        return true;
    }
    false
}

pub fn should_skip_privacy_formats(exclude_present: bool, can_include_value: Option<u32>) -> bool {
    exclude_present || can_include_value == Some(0)
}

pub fn guard_should_clear(written: &str, current: &str, expired: bool) -> bool {
    expired && written == current
}

/// LRU：entries 头部最新、尾部最旧；超限时从尾部淘汰非置顶条目，置顶免疫。
/// 返回被淘汰的条目（按淘汰顺序），图片文件清理由调用方按返回条目执行。
pub fn apply_lru(entries: &mut Vec<ClipEntry>, max_items: usize) -> Vec<ClipEntry> {
    let mut evicted = Vec::new();
    while entries.len() > max_items {
        let Some(index) = entries.iter().rposition(|entry| !entry.pinned) else {
            break;
        };
        evicted.push(entries.remove(index));
    }
    evicted
}

fn image_cache_bytes(entries: &[ClipEntry]) -> u64 {
    entries
        .iter()
        .filter(|entry| entry.kind == "image" && entry.image_path.is_some())
        .fold(0u64, |acc, entry| acc.saturating_add(entry.size_bytes))
}

/// 图片缓存超限：按最旧非置顶图片条目清理；置顶图片免疫。
/// 返回被清理的图片条目（同样由调用方删除对应文件）。
pub fn enforce_image_cache(
    entries: &mut Vec<ClipEntry>,
    max_image_cache_bytes: u64,
) -> Vec<ClipEntry> {
    let mut removed = Vec::new();
    loop {
        let total = image_cache_bytes(entries);
        if total <= max_image_cache_bytes {
            break;
        }
        let candidate = entries
            .iter()
            .enumerate()
            .filter(|(_, entry)| {
                entry.kind == "image" && !entry.pinned && entry.image_path.is_some()
            })
            .min_by(|(index_a, a), (index_b, b)| {
                a.timestamp_ms
                    .cmp(&b.timestamp_ms)
                    .then_with(|| index_b.cmp(index_a))
            })
            .map(|(index, _)| index);
        let Some(index) = candidate else {
            break;
        };
        removed.push(entries.remove(index));
    }
    removed
}

fn filter_and_sort_entries(
    entries: &[ClipEntry],
    query: Option<&str>,
    kind: Option<&str>,
    limit: Option<u32>,
) -> Vec<ClipEntry> {
    let query_lower = query
        .map(|value| value.trim().to_lowercase())
        .filter(|value| !value.is_empty());
    let kind_lower = kind
        .map(|value| value.trim().to_lowercase())
        .filter(|value| !value.is_empty() && value != "all");
    let mut result: Vec<ClipEntry> = entries
        .iter()
        .filter(|entry| {
            let kind_ok = kind_lower
                .as_deref()
                .map(|expected| entry.kind.eq_ignore_ascii_case(expected))
                .unwrap_or(true);
            let query_ok = query_lower
                .as_deref()
                .map(|needle| {
                    entry.content.to_lowercase().contains(needle)
                        || entry.source.to_lowercase().contains(needle)
                })
                .unwrap_or(true);
            kind_ok && query_ok
        })
        .cloned()
        .collect();
    result.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| b.timestamp_ms.cmp(&a.timestamp_ms))
    });
    if let Some(limit) = limit {
        result.truncate(limit as usize);
    }
    result
}

fn truncate_utf8_to_bytes(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}

fn build_preview(content: &str) -> String {
    let collapsed = content.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= MAX_PREVIEW_CHARS {
        return collapsed;
    }
    let prefix: String = collapsed.chars().take(MAX_PREVIEW_CHARS - 1).collect();
    format!("{prefix}…")
}

fn normalize_sensitive_apps(apps: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in apps {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = app_identity(trimmed);
        if key.is_empty() || !seen.insert(key) {
            continue;
        }
        out.push(trimmed.to_string());
    }
    out
}

fn resolve_text_kind(text: &str, forced: Option<&str>) -> &'static str {
    match forced
        .map(|value| value.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("text") => "text",
        Some("code") => "code",
        Some("link") => "link",
        _ => classify_text(text),
    }
}

fn normalize_capture_source(source: Option<String>) -> String {
    let Some(raw) = source else {
        return "unknown".into();
    };
    let normalized = normalize_process_name(&raw);
    if normalized.is_empty() {
        "unknown".into()
    } else {
        normalized
    }
}

fn hash_bytes_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn hash_file_hex(path: &Path) -> Option<String> {
    fs::read(path).ok().map(|bytes| hash_bytes_hex(&bytes))
}

// ---------------------------------------------------------------------------
// 3) 纯函数：DIB 编解码 / CF_HDROP 构造（单测不碰真实剪贴板）
// ---------------------------------------------------------------------------

fn read_u16_le(data: &[u8], offset: usize) -> Option<u16> {
    let slice = data.get(offset..offset.checked_add(2)?)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(data: &[u8], offset: usize) -> Option<u32> {
    let slice = data.get(offset..offset.checked_add(4)?)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_i32_le(data: &[u8], offset: usize) -> Option<i32> {
    read_u32_le(data, offset).map(|value| value as i32)
}

fn expand5(value: u32) -> u8 {
    ((value << 3) | (value >> 2)) as u8
}

fn mask_channel(value: u32, mask: u32) -> u8 {
    if mask == 0 {
        return 0;
    }
    let shift = mask.trailing_zeros();
    let max = mask >> shift;
    if max == 0 {
        return 0;
    }
    let component = (value & mask) >> shift;
    (((component as u64) * 255 + (max as u64) / 2) / max as u64) as u8
}

/// 解析 CF_DIB 字节（BITMAPINFOHEADER 及 V2/V3/V4/V5 扩展头），输出 RGBA。
/// 支持 1/4/8 位调色板、16/24/32 位 BI_RGB 以及 16/32 位 BI_BITFIELDS；
/// 自动处理自下而上 / 自上而下与 4 字节行对齐。
pub fn decode_dib_to_rgba(data: &[u8]) -> Result<RgbaImage, String> {
    if data.len() < 40 {
        return Err("DIB 数据不足 40 字节".into());
    }
    let header_size = read_u32_le(data, 0).unwrap();
    if header_size < 40 {
        return Err(format!("不支持的 DIB 头大小 {header_size}"));
    }
    let width_i = read_i32_le(data, 4).unwrap();
    let height_i = read_i32_le(data, 8).unwrap();
    let planes = read_u16_le(data, 12).unwrap();
    let bit_count = read_u16_le(data, 14).unwrap();
    let compression = read_u32_le(data, 18 - 2).unwrap();
    let clr_used = read_u32_le(data, 32).unwrap();
    if planes != 1 {
        return Err(format!("不支持的 DIB planes={planes}"));
    }
    if width_i <= 0 || height_i == 0 {
        return Err(format!("非法 DIB 尺寸 {width_i}×{height_i}"));
    }
    let width = width_i as u32;
    let height = height_i.unsigned_abs();
    let top_down = height_i < 0;
    let pixels = width as u64 * height as u64;
    if pixels == 0 || pixels > MAX_IMAGE_PIXELS {
        return Err(format!("DIB 像素数 {pixels} 超过上限 {MAX_IMAGE_PIXELS}"));
    }
    if !matches!(bit_count, 1 | 4 | 8 | 16 | 24 | 32) {
        return Err(format!("不支持的 DIB 位深 {bit_count}"));
    }
    let header_size_usize = header_size as usize;
    if header_size_usize > data.len() {
        return Err("DIB 头长度超过数据长度".into());
    }
    let mut offset = header_size_usize;
    let mut masks = [0u32; 4];
    let mut palette: Vec<[u8; 3]> = Vec::new();
    match compression {
        DIB_BI_RGB => {
            if bit_count <= 8 {
                let count = if clr_used > 0 && clr_used <= 256 {
                    clr_used as usize
                } else {
                    1usize << bit_count
                };
                let palette_bytes = count.checked_mul(4).ok_or("DIB 调色板尺寸溢出")?;
                if offset
                    .checked_add(palette_bytes)
                    .map(|end| end > data.len())
                    .unwrap_or(true)
                {
                    return Err("DIB 调色板数据不足".into());
                }
                for index in 0..count {
                    let base = offset + index * 4;
                    palette.push([data[base + 2], data[base + 1], data[base]]);
                }
                offset += palette_bytes;
            }
        }
        DIB_BI_BITFIELDS => {
            if bit_count != 16 && bit_count != 32 {
                return Err(format!("BI_BITFIELDS 不支持位深 {bit_count}"));
            }
            if header_size >= 56 {
                if data.len() < 56 {
                    return Err("DIB 位域头数据不足".into());
                }
                masks[0] = read_u32_le(data, 40).unwrap();
                masks[1] = read_u32_le(data, 44).unwrap();
                masks[2] = read_u32_le(data, 48).unwrap();
                masks[3] = read_u32_le(data, 52).unwrap();
            } else if header_size >= 52 {
                masks[0] = read_u32_le(data, 40).unwrap();
                masks[1] = read_u32_le(data, 44).unwrap();
                masks[2] = read_u32_le(data, 48).unwrap();
            } else {
                if data.len() < 52 {
                    return Err("DIB 位域掩码数据不足".into());
                }
                masks[0] = read_u32_le(data, 40).unwrap();
                masks[1] = read_u32_le(data, 44).unwrap();
                masks[2] = read_u32_le(data, 48).unwrap();
                offset = 52;
            }
        }
        other => return Err(format!("不支持的 DIB 压缩方式 {other}")),
    }
    let row_bits = width as u64 * bit_count as u64;
    let stride_u64 = ((row_bits + 31) / 32) * 4;
    let stride = usize::try_from(stride_u64).map_err(|_| "DIB 行跨度溢出")?;
    let pixel_bytes = stride
        .checked_mul(height as usize)
        .ok_or("DIB 像素数据尺寸溢出")?;
    let end = offset.checked_add(pixel_bytes).ok_or("DIB 数据长度溢出")?;
    if end > data.len() {
        return Err("DIB 像素数据不足".into());
    }
    let width_usize = width as usize;
    let height_usize = height as usize;
    let mut rgba = vec![0u8; width_usize * height_usize * 4];
    let mut any_nonzero_alpha = false;
    for y in 0..height_usize {
        let source_y = if top_down { y } else { height_usize - 1 - y };
        let row_start = offset + source_y * stride;
        let row = &data[row_start..row_start + stride];
        for x in 0..width_usize {
            let (red, green, blue, alpha) = match bit_count {
                24 => {
                    let p = x * 3;
                    (row[p + 2], row[p + 1], row[p], 255)
                }
                32 => {
                    let p = x * 4;
                    if compression == DIB_BI_RGB {
                        let alpha = row[p + 3];
                        if alpha != 0 {
                            any_nonzero_alpha = true;
                        }
                        (row[p + 2], row[p + 1], row[p], alpha)
                    } else {
                        let value = read_u32_le(row, p).unwrap();
                        let a = if masks[3] != 0 {
                            mask_channel(value, masks[3])
                        } else {
                            255
                        };
                        (
                            mask_channel(value, masks[0]),
                            mask_channel(value, masks[1]),
                            mask_channel(value, masks[2]),
                            a,
                        )
                    }
                }
                16 => {
                    let value = read_u16_le(row, x * 2).unwrap() as u32;
                    if compression == DIB_BI_RGB {
                        (
                            expand5((value >> 10) & 0x1f),
                            expand5((value >> 5) & 0x1f),
                            expand5(value & 0x1f),
                            255,
                        )
                    } else {
                        (
                            mask_channel(value, masks[0]),
                            mask_channel(value, masks[1]),
                            mask_channel(value, masks[2]),
                            255,
                        )
                    }
                }
                bits @ (1 | 4 | 8) => {
                    let palette_index = match bits {
                        8 => row[x] as usize,
                        4 => {
                            let byte = row[x / 2];
                            if x % 2 == 0 {
                                (byte >> 4) as usize
                            } else {
                                (byte & 0x0f) as usize
                            }
                        }
                        _ => {
                            let byte = row[x / 8];
                            ((byte >> (7 - (x % 8))) & 1) as usize
                        }
                    };
                    let color = palette.get(palette_index).copied().unwrap_or([0, 0, 0]);
                    (color[0], color[1], color[2], 255)
                }
                _ => unreachable!("bit_count 已校验"),
            };
            let target = (y * width_usize + x) * 4;
            rgba[target] = red;
            rgba[target + 1] = green;
            rgba[target + 2] = blue;
            rgba[target + 3] = alpha;
        }
    }
    if bit_count == 32 && compression == DIB_BI_RGB && !any_nonzero_alpha {
        for pixel in rgba.chunks_exact_mut(4) {
            pixel[3] = 255;
        }
    }
    RgbaImage::from_raw(width, height, rgba).ok_or_else(|| "构造 RGBA 图像失败".into())
}

/// 将 RGBA 打包为 32 位 BI_RGB CF_DIB（自下而上，4 字节行对齐）。
pub fn build_dib_from_rgba(rgba: &RgbaImage) -> Result<Vec<u8>, String> {
    let (width, height) = rgba.dimensions();
    if width == 0 || height == 0 {
        return Err("图片尺寸为空".into());
    }
    if width > i32::MAX as u32 || height > i32::MAX as u32 {
        return Err("图片尺寸超过 DIB 表示范围".into());
    }
    let row_bytes = (width as usize).checked_mul(4).ok_or("DIB 行字节数溢出")?;
    let image_bytes = row_bytes
        .checked_mul(height as usize)
        .ok_or("DIB 像素字节数溢出")?;
    let size_image = u32::try_from(image_bytes).map_err(|_| "DIB 像素字节数超过 u32")?;
    if rgba.as_raw().len() != image_bytes {
        return Err("RGBA 缓冲区长度与尺寸不一致".into());
    }
    let mut out = Vec::with_capacity(40 + image_bytes);
    out.extend_from_slice(&40u32.to_le_bytes());
    out.extend_from_slice(&(width as i32).to_le_bytes());
    out.extend_from_slice(&(height as i32).to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&32u16.to_le_bytes());
    out.extend_from_slice(&DIB_BI_RGB.to_le_bytes());
    out.extend_from_slice(&size_image.to_le_bytes());
    for _ in 0..4 {
        out.extend_from_slice(&0u32.to_le_bytes());
    }
    let raw = rgba.as_raw();
    for y in (0..height as usize).rev() {
        let start = y * row_bytes;
        for pixel in raw[start..start + row_bytes].chunks_exact(4) {
            out.push(pixel[2]);
            out.push(pixel[1]);
            out.push(pixel[0]);
            out.push(pixel[3]);
        }
    }
    Ok(out)
}

/// 构造 CF_HDROP 数据：DROPFILES(20 字节，fWide=1) + UTF-16 双 NUL 结尾路径列表。
pub fn build_hdrop_bytes(paths: &[String]) -> Result<Vec<u8>, String> {
    if paths.is_empty() {
        return Err("文件列表为空".into());
    }
    let mut out = Vec::new();
    out.extend_from_slice(&20u32.to_le_bytes()); // pFiles
    out.extend_from_slice(&0i32.to_le_bytes()); // pt.x
    out.extend_from_slice(&0i32.to_le_bytes()); // pt.y
    out.extend_from_slice(&0i32.to_le_bytes()); // fNC = FALSE
    out.extend_from_slice(&1i32.to_le_bytes()); // fWide = TRUE
    for path in paths {
        for unit in path.encode_utf16() {
            out.extend_from_slice(&unit.to_le_bytes());
        }
        out.extend_from_slice(&0u16.to_le_bytes());
    }
    out.extend_from_slice(&0u16.to_le_bytes());
    Ok(out)
}

// ---------------------------------------------------------------------------
// 4) 持久化与 Store
// ---------------------------------------------------------------------------

fn clipboard_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("clipboard")
}

fn history_path(data_dir: &Path) -> PathBuf {
    clipboard_dir(data_dir).join("history.json")
}

fn settings_path(data_dir: &Path) -> PathBuf {
    clipboard_dir(data_dir).join("settings.json")
}

fn images_dir(data_dir: &Path) -> PathBuf {
    clipboard_dir(data_dir).join("images")
}

fn thumbs_dir(data_dir: &Path) -> PathBuf {
    clipboard_dir(data_dir).join("thumbs")
}

fn absolute_dir(data_dir: &Path) -> PathBuf {
    if data_dir.is_absolute() {
        data_dir.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(data_dir))
            .unwrap_or_else(|_| data_dir.to_path_buf())
    }
}

/// 原子写：同目录随机临时文件写入后 rename；Windows 目标存在时先删旧文件再重试。
fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("创建目录 {} 失败: {e}", parent.display()))?;
    }
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| format!("atomic_write: 非法路径 {}", path.display()))?;
    let temp = path.with_file_name(format!(".{name}.{}.tmp", Uuid::new_v4().simple()));
    fs::write(&temp, bytes).map_err(|e| format!("写入临时文件 {} 失败: {e}", temp.display()))?;
    match fs::rename(&temp, path) {
        Ok(()) => Ok(()),
        Err(first) => {
            let _ = fs::remove_file(path);
            fs::rename(&temp, path).map_err(|e| {
                let _ = fs::remove_file(&temp);
                format!(
                    "原子替换 {} 失败: {e} (首次 rename: {first})",
                    path.display()
                )
            })
        }
    }
}

fn load_settings_from(data_dir: &Path) -> ClipboardSettings {
    let path = settings_path(data_dir);
    match fs::read_to_string(&path) {
        Ok(raw) => match serde_json::from_str::<ClipboardSettings>(&raw) {
            Ok(mut settings) => {
                settings.sensitive_apps = normalize_sensitive_apps(settings.sensitive_apps);
                settings
            }
            Err(err) => {
                logger::log_warn("clipboard", &format!("设置文件解析失败，使用默认值: {err}"));
                ClipboardSettings::default()
            }
        },
        Err(_) => ClipboardSettings::default(),
    }
}

fn save_settings_to(data_dir: &Path, settings: &ClipboardSettings) -> Result<(), String> {
    let bytes =
        serde_json::to_vec_pretty(settings).map_err(|e| format!("序列化剪贴板设置失败: {e}"))?;
    atomic_write(&settings_path(data_dir), &bytes)
}

fn load_history_from(data_dir: &Path) -> Vec<ClipEntry> {
    let path = history_path(data_dir);
    match fs::read_to_string(&path) {
        Ok(raw) => match serde_json::from_str::<Vec<ClipEntry>>(&raw) {
            Ok(entries) => entries,
            Err(err) => {
                logger::log_warn(
                    "clipboard",
                    &format!("历史文件解析失败，忽略损坏内容: {err}"),
                );
                Vec::new()
            }
        },
        Err(_) => Vec::new(),
    }
}

fn save_history_to(data_dir: &Path, entries: &[ClipEntry]) -> Result<(), String> {
    let bytes =
        serde_json::to_vec_pretty(entries).map_err(|e| format!("序列化剪贴板历史失败: {e}"))?;
    atomic_write(&history_path(data_dir), &bytes)
}

fn safe_cache_file_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

/// 只删除本模块自己的缓存文件：路径由 dataDir + 合法 id 重新构造，避免历史文件被篡改后误删任意文件。
fn remove_entry_cache_files(data_dir: &Path, entry: &ClipEntry) {
    if !safe_cache_file_id(&entry.id) {
        return;
    }
    let file_name = format!("{}.png", entry.id);
    let _ = fs::remove_file(images_dir(data_dir).join(&file_name));
    let _ = fs::remove_file(thumbs_dir(data_dir).join(&file_name));
}

struct ClipboardStore {
    data_dir: PathBuf,
    settings: ClipboardSettings,
    entries: Vec<ClipEntry>,
}

impl ClipboardStore {
    fn empty() -> Self {
        Self {
            data_dir: PathBuf::new(),
            settings: ClipboardSettings::default(),
            entries: Vec::new(),
        }
    }

    fn load(data_dir: &Path) -> Self {
        let data_dir = absolute_dir(data_dir);
        let _ = fs::create_dir_all(images_dir(&data_dir));
        let _ = fs::create_dir_all(thumbs_dir(&data_dir));
        let settings = load_settings_from(&data_dir);
        let entries = load_history_from(&data_dir);
        let mut store = Self {
            data_dir,
            settings,
            entries,
        };
        store.normalize_loaded();
        store
    }

    fn normalize_loaded(&mut self) {
        let evicted = apply_lru(&mut self.entries, self.settings.max_items as usize);
        for entry in &evicted {
            remove_entry_cache_files(&self.data_dir, entry);
        }
        let cache_removed = enforce_image_cache_in_store(self);
        if !evicted.is_empty() || !cache_removed.is_empty() {
            if let Err(err) = self.save_history() {
                logger::log_warn("clipboard", &format!("整理历史后保存失败: {err}"));
            }
        }
    }

    fn save_settings(&self) -> Result<(), String> {
        save_settings_to(&self.data_dir, &self.settings)
    }

    fn save_history(&self) -> Result<(), String> {
        save_history_to(&self.data_dir, &self.entries)
    }

    fn total_bytes(&self) -> u64 {
        self.entries
            .iter()
            .fold(0u64, |acc, entry| acc.saturating_add(entry.size_bytes))
    }

    fn state(&self) -> ClipboardState {
        let base = clipboard_dir(&self.data_dir);
        ClipboardState {
            enabled: self.settings.enabled,
            item_count: self.entries.len(),
            pinned_count: self.entries.iter().filter(|entry| entry.pinned).count(),
            max_items: self.settings.max_items,
            ignore_password_managers: self.settings.ignore_password_managers,
            sensitive_apps: self.settings.sensitive_apps.clone(),
            db_path: base.join("history.json").to_string_lossy().into_owned(),
            image_dir: base.join("images").to_string_lossy().into_owned(),
            total_bytes: self.total_bytes(),
            max_image_bytes: self.settings.max_image_bytes,
            max_image_cache_bytes: self.settings.max_image_cache_bytes,
            listener_active: LISTENER_ACTIVE.load(Ordering::SeqCst),
        }
    }
}

fn enforce_image_cache_in_store(store: &mut ClipboardStore) -> Vec<ClipEntry> {
    let removed = enforce_image_cache(&mut store.entries, store.settings.max_image_cache_bytes);
    for entry in &removed {
        remove_entry_cache_files(&store.data_dir, entry);
    }
    removed
}

fn entries_are_duplicate(
    existing: &ClipEntry,
    new_entry: &ClipEntry,
    image_dedup_hash: Option<&str>,
) -> bool {
    if existing.kind != new_entry.kind {
        return false;
    }
    match existing.kind.as_str() {
        "image" => {
            if existing.content != new_entry.content {
                return false;
            }
            let Some(expected_hash) = image_dedup_hash else {
                return false;
            };
            let Some(path) = existing.image_path.as_deref() else {
                return false;
            };
            hash_file_hex(Path::new(path))
                .map(|actual| actual == expected_hash)
                .unwrap_or(false)
        }
        "files" => existing.files == new_entry.files,
        _ => existing.content == new_entry.content,
    }
}

/// 插入或去重提升：文本按 kind+content，文件按 files 列表，图片按尺寸描述 + PNG 哈希。
/// 返回 (最终条目, 是否新增)；重复时仅更新时间戳并移到最前，保留原 id / pinned / 图片路径。
fn insert_entry(
    store: &mut ClipboardStore,
    new_entry: ClipEntry,
    image_dedup_hash: Option<&str>,
) -> Result<(ClipEntry, bool), String> {
    if let Some(index) = store
        .entries
        .iter()
        .position(|existing| entries_are_duplicate(existing, &new_entry, image_dedup_hash))
    {
        let mut existing = store.entries.remove(index);
        existing.timestamp_ms = new_entry.timestamp_ms;
        store.entries.insert(0, existing.clone());
        remove_entry_cache_files(&store.data_dir, &new_entry);
        store.save_history()?;
        return Ok((existing, false));
    }
    let new_id = new_entry.id.clone();
    store.entries.insert(0, new_entry);
    let evicted = apply_lru(&mut store.entries, store.settings.max_items as usize);
    for entry in &evicted {
        remove_entry_cache_files(&store.data_dir, entry);
    }
    let _cache_removed = enforce_image_cache_in_store(store);
    store.save_history()?;
    if let Some(found) = store
        .entries
        .iter()
        .find(|entry| entry.id == new_id)
        .cloned()
    {
        Ok((found, true))
    } else {
        Err("E_EVICTED_BY_LIMIT: 条目超过保留上限或图片缓存上限，已丢弃".into())
    }
}

fn encode_png(image: &RgbaImage) -> Result<Vec<u8>, String> {
    let mut cursor = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(image.clone())
        .write_to(&mut cursor, ImageFormat::Png)
        .map_err(|e| format!("PNG 编码失败: {e}"))?;
    Ok(cursor.into_inner())
}

fn thumbnail_dimensions(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    if width == 0 || height == 0 {
        return (1, 1);
    }
    if width >= height {
        let target_width = width.min(max_edge);
        let target_height = (((height as u64 * target_width as u64) + (width as u64 / 2))
            / width as u64)
            .max(1) as u32;
        (target_width, target_height)
    } else {
        let target_height = height.min(max_edge);
        let target_width = (((width as u64 * target_height as u64) + (height as u64 / 2))
            / height as u64)
            .max(1) as u32;
        (target_width, target_height)
    }
}

fn make_thumbnail(image: &RgbaImage) -> RgbaImage {
    let (width, height) = image.dimensions();
    let (target_width, target_height) = thumbnail_dimensions(width, height, THUMB_MAX_EDGE);
    image::imageops::thumbnail(image, target_width, target_height)
}

// ---------------------------------------------------------------------------
// 5) 全局状态、事件与日志
// ---------------------------------------------------------------------------

static STORE: OnceLock<Mutex<ClipboardStore>> = OnceLock::new();
static APP_HANDLE: OnceLock<Mutex<Option<AppHandle>>> = OnceLock::new();
static LISTENER_ACTIVE: AtomicBool = AtomicBool::new(false);
static NEXT_GUARD_TOKEN: AtomicU64 = AtomicU64::new(1);
static SELF_SUPPRESS_UNTIL_MS: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
struct SelfWriteRecord {
    token: u64,
    content_hash: String,
}

static SELF_WRITE: Mutex<Option<SelfWriteRecord>> = Mutex::new(None);

fn load_store_to_global(data_dir: &Path) -> usize {
    let loaded = ClipboardStore::load(data_dir);
    let count = loaded.entries.len();
    let cell = STORE.get_or_init(|| Mutex::new(ClipboardStore::empty()));
    {
        let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
        *guard = loaded;
    }
    count
}

fn ensure_store(data_dir: &Path) {
    if STORE.get().is_none() {
        let _ = load_store_to_global(data_dir);
    }
}

fn lock_store() -> MutexGuard<'static, ClipboardStore> {
    let cell = STORE.get_or_init(|| Mutex::new(ClipboardStore::empty()));
    cell.lock().unwrap_or_else(|e| e.into_inner())
}

fn with_store<R>(f: impl FnOnce(&mut ClipboardStore) -> R) -> Option<R> {
    let cell = STORE.get()?;
    let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    Some(f(&mut guard))
}

fn set_app_handle(app: AppHandle) {
    let cell = APP_HANDLE.get_or_init(|| Mutex::new(None));
    *cell.lock().unwrap_or_else(|e| e.into_inner()) = Some(app);
}

fn current_app_handle() -> Option<AppHandle> {
    let cell = APP_HANDLE.get()?;
    cell.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn clear_app_handle() {
    if let Some(cell) = APP_HANDLE.get() {
        *cell.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

fn is_self_suppressed() -> bool {
    let until = SELF_SUPPRESS_UNTIL_MS.load(Ordering::SeqCst);
    until != 0 && now_ms() < until
}

fn mark_self_suppression() {
    let until = now_ms().saturating_add(SELF_SUPPRESS_WINDOW_MS);
    SELF_SUPPRESS_UNTIL_MS.store(until, Ordering::SeqCst);
}

fn invalidate_guard_record() {
    let mut guard = SELF_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    *guard = None;
}

fn guard_record_matches(token: u64, hash: &str) -> bool {
    let guard = SELF_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .as_ref()
        .map(|record| record.token == token && record.content_hash == hash)
        .unwrap_or(false)
}

fn clear_guard_record_if(token: u64, hash: &str) {
    let mut guard = SELF_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    if guard
        .as_ref()
        .map(|record| record.token == token && record.content_hash == hash)
        .unwrap_or(false)
    {
        *guard = None;
    }
}

fn list_all_sorted() -> Vec<ClipEntry> {
    with_store(|store| filter_and_sort_entries(&store.entries, None, None, None))
        .unwrap_or_default()
}

fn broadcast_clipboard_updated(app: &AppHandle) {
    let payload: Vec<ClipEntry> = list_all_sorted()
        .into_iter()
        .take(EVENT_MAX_ENTRIES)
        .collect();
    let _ = app.emit(CLIPBOARD_EVENT, payload);
}

fn safe_log_text(value: &str, max_chars: usize) -> String {
    value
        .chars()
        .filter(|ch| !ch.is_control())
        .take(max_chars)
        .collect()
}

fn log_capture(app: &AppHandle, entry: &ClipEntry) {
    let source = safe_log_text(&entry.source, 64);
    let message = format!(
        "记录 {} · 来源 {} · {} 字节",
        entry.kind, source, entry.size_bytes
    );
    logger::log_with_app(app, "INFO", "clipboard", &message);
}

// ---------------------------------------------------------------------------
// 6) 文本 / 文件 / 图片入库（与平台无关的公共路径）
// ---------------------------------------------------------------------------

fn record_text(
    app: &AppHandle,
    text: String,
    source: Option<String>,
    kind_override: Option<String>,
    enforce_privacy: bool,
) -> Result<ClipEntry, String> {
    let settings = with_store(|store| store.settings.clone())
        .ok_or_else(|| "E_NOT_INITIALIZED: 剪贴板存储尚未初始化".to_string())?;
    let source_name = normalize_capture_source(source);
    if enforce_privacy
        && process_matches_sensitive(
            &source_name,
            &settings.sensitive_apps,
            settings.ignore_password_managers,
        )
    {
        return Err("E_SENSITIVE_SOURCE: 来源应用命中敏感规则，已跳过".into());
    }
    let truncated = truncate_utf8_to_bytes(&text, MAX_TEXT_BYTES);
    if truncated.trim().is_empty() {
        return Err("E_EMPTY_TEXT: 文本为空，已忽略".into());
    }
    let kind = resolve_text_kind(&truncated, kind_override.as_deref());
    let size_bytes = truncated.len() as u64;
    let preview = build_preview(&truncated);
    let entry = ClipEntry {
        id: Uuid::new_v4().to_string(),
        kind: kind.to_string(),
        content: truncated,
        preview,
        source: source_name,
        timestamp_ms: now_ms(),
        pinned: false,
        size_bytes,
        image_path: None,
        thumb_path: None,
        files: Vec::new(),
    };
    let saved = {
        let mut store = lock_store();
        let (entry, _is_new) = insert_entry(&mut store, entry, None)?;
        entry
    };
    broadcast_clipboard_updated(app);
    log_capture(app, &saved);
    Ok(saved)
}

fn record_files(app: &AppHandle, paths: Vec<String>, source: String) -> Result<ClipEntry, String> {
    let files: Vec<String> = paths.into_iter().filter(|path| !path.is_empty()).collect();
    if files.is_empty() {
        return Err("E_EMPTY_FILES: 文件列表为空，已忽略".into());
    }
    let content = files.join("\n");
    let preview = build_preview(&content);
    let size_bytes = files
        .iter()
        .filter_map(|path| fs::metadata(path).ok())
        .fold(0u64, |acc, meta| acc.saturating_add(meta.len()));
    let source_name = normalize_capture_source(Some(source));
    let entry = ClipEntry {
        id: Uuid::new_v4().to_string(),
        kind: "files".into(),
        content,
        preview,
        source: source_name,
        timestamp_ms: now_ms(),
        pinned: false,
        size_bytes,
        image_path: None,
        thumb_path: None,
        files,
    };
    let saved = {
        let mut store = lock_store();
        let (entry, _is_new) = insert_entry(&mut store, entry, None)?;
        entry
    };
    broadcast_clipboard_updated(app);
    log_capture(app, &saved);
    Ok(saved)
}

fn record_image(app: &AppHandle, rgba: RgbaImage, source: String) -> Result<ClipEntry, String> {
    let (max_image_bytes, data_dir) =
        with_store(|store| (store.settings.max_image_bytes, store.data_dir.clone()))
            .ok_or_else(|| "E_NOT_INITIALIZED: 剪贴板存储尚未初始化".to_string())?;
    let (width, height) = rgba.dimensions();
    if width == 0 || height == 0 {
        return Err("E_EMPTY_IMAGE: 图片尺寸为空，已忽略".into());
    }
    let png_bytes = encode_png(&rgba)?;
    if png_bytes.len() as u64 > max_image_bytes {
        return Err(format!(
            "E_IMAGE_TOO_LARGE: 图片 {} 字节超过单张上限 {} 字节",
            png_bytes.len(),
            max_image_bytes
        ));
    }
    let thumbnail = make_thumbnail(&rgba);
    let thumb_bytes = encode_png(&thumbnail)?;
    let id = Uuid::new_v4().to_string();
    let image_path = images_dir(&data_dir).join(format!("{id}.png"));
    let thumb_path = thumbs_dir(&data_dir).join(format!("{id}.png"));
    atomic_write(&image_path, &png_bytes)?;
    if let Err(err) = atomic_write(&thumb_path, &thumb_bytes) {
        let _ = fs::remove_file(&image_path);
        return Err(err);
    }
    let content = format!("图片 {width} × {height}");
    let preview = build_preview(&content);
    let entry = ClipEntry {
        id,
        kind: "image".into(),
        content,
        preview,
        source: normalize_capture_source(Some(source)),
        timestamp_ms: now_ms(),
        pinned: false,
        size_bytes: png_bytes.len() as u64,
        image_path: Some(image_path.to_string_lossy().into_owned()),
        thumb_path: Some(thumb_path.to_string_lossy().into_owned()),
        files: Vec::new(),
    };
    let image_hash = hash_bytes_hex(&png_bytes);
    let saved = {
        let mut store = lock_store();
        let (entry, _is_new) = insert_entry(&mut store, entry, Some(&image_hash))?;
        entry
    };
    broadcast_clipboard_updated(app);
    log_capture(app, &saved);
    Ok(saved)
}

// ---------------------------------------------------------------------------
// 7) Windows 真实实现：监听线程、Win32 剪贴板读写、隐私读取、守卫
// ---------------------------------------------------------------------------

#[cfg(windows)]
mod win {
    use super::*;
    use std::ffi::c_void;
    use std::mem::size_of;
    use std::ptr;
    use std::sync::atomic::{AtomicIsize, AtomicU32};
    use std::sync::mpsc::{self, SyncSender};
    use std::thread::JoinHandle;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, GlobalFree, ERROR_CLASS_ALREADY_EXISTS, HGLOBAL, HWND, LPARAM,
        LRESULT, WPARAM,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS,
    };
    use windows_sys::Win32::System::DataExchange::{
        AddClipboardFormatListener, CloseClipboard, EmptyClipboard, EnumClipboardFormats,
        GetClipboardData, IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW,
        RemoveClipboardFormatListener, SetClipboardData,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
    };
    use windows_sys::Win32::System::Ole::{CF_BITMAP, CF_DIB, CF_HDROP, CF_UNICODETEXT};
    use windows_sys::Win32::System::Threading::{
        GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::Shell::{DragQueryFileW, HDROP};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetDesktopWindow,
        GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, IsWindow, PostMessageW,
        PostQuitMessage, PostThreadMessageW, RegisterClassExW, TranslateMessage, HWND_MESSAGE, MSG,
        WM_CLIPBOARDUPDATE, WM_CLOSE, WM_DESTROY, WNDCLASSEXW,
    };

    static CLIPBOARD_HWND: AtomicIsize = AtomicIsize::new(0);
    static CLIPBOARD_THREAD_ID: AtomicU32 = AtomicU32::new(0);
    static LISTENER_THREAD: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

    struct ClipboardSession;

    impl Drop for ClipboardSession {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }

    fn wide_null(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn open_clipboard_with_retry(owner: HWND) -> Option<ClipboardSession> {
        let mut last_error = 0;
        for attempt in 0..=OPEN_RETRY_COUNT {
            if unsafe { OpenClipboard(owner) } != 0 {
                return Some(ClipboardSession);
            }
            last_error = unsafe { GetLastError() };
            if attempt < OPEN_RETRY_COUNT {
                std::thread::sleep(Duration::from_millis(OPEN_RETRY_DELAY_MS));
            }
        }
        logger::log_warn(
            "clipboard",
            &format!("OpenClipboard 重试 {OPEN_RETRY_COUNT} 次后失败，错误码 {last_error}"),
        );
        None
    }

    fn clipboard_owner_hwnd() -> HWND {
        let stored = CLIPBOARD_HWND.load(Ordering::SeqCst) as HWND;
        if !stored.is_null() {
            stored
        } else {
            unsafe { GetDesktopWindow() }
        }
    }

    fn register_clipboard_format(name: &str) -> u32 {
        let wide = wide_null(name);
        unsafe { RegisterClipboardFormatW(wide.as_ptr()) }
    }

    fn foreground_process_name() -> String {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_null() {
                return "unknown".into();
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 {
                return "unknown".into();
            }
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return "unknown".into();
            }
            let mut buffer = vec![0u16; 1024];
            let mut size = buffer.len() as u32;
            let ok = QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut size);
            CloseHandle(process);
            if ok == 0 || size == 0 {
                return "unknown".into();
            }
            let full_path = String::from_utf16_lossy(&buffer[..size as usize]);
            let normalized = normalize_process_name(&full_path);
            if normalized.is_empty() {
                "unknown".into()
            } else {
                normalized
            }
        }
    }

    // ---- 消息窗口与监听线程 ------------------------------------------------

    unsafe extern "system" fn clipboard_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_CLIPBOARDUPDATE => {
                let panicked = std::panic::catch_unwind(handle_clipboard_update).is_err();
                if panicked {
                    logger::log_warn("clipboard", "剪贴板监听回调发生异常，已隔离");
                }
                0
            }
            WM_CLOSE => {
                unsafe {
                    RemoveClipboardFormatListener(hwnd);
                    DestroyWindow(hwnd);
                }
                0
            }
            WM_DESTROY => {
                unsafe {
                    PostQuitMessage(0);
                }
                0
            }
            _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
        }
    }

    fn run_listener_thread(tx: SyncSender<Result<(), String>>) {
        unsafe {
            let hinstance = GetModuleHandleW(ptr::null());
            let class_name = wide_null("UsefulToolClipboardListener");
            let window_title = wide_null("Useful Tool Clipboard Listener");
            let mut window_class: WNDCLASSEXW = std::mem::zeroed();
            window_class.cbSize = size_of::<WNDCLASSEXW>() as u32;
            window_class.lpfnWndProc = Some(clipboard_wndproc);
            window_class.hInstance = hinstance;
            window_class.lpszClassName = class_name.as_ptr();
            if RegisterClassExW(&window_class) == 0 {
                let error = GetLastError();
                if error != ERROR_CLASS_ALREADY_EXISTS {
                    let _ = tx.send(Err(format!("RegisterClassExW 失败，错误码 {error}")));
                    return;
                }
            }
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                window_title.as_ptr(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                ptr::null_mut(),
                hinstance,
                ptr::null(),
            );
            if hwnd.is_null() {
                let error = GetLastError();
                let _ = tx.send(Err(format!("CreateWindowExW 失败，错误码 {error}")));
                return;
            }
            if AddClipboardFormatListener(hwnd) == 0 {
                let error = GetLastError();
                DestroyWindow(hwnd);
                let _ = tx.send(Err(format!(
                    "AddClipboardFormatListener 失败，错误码 {error}"
                )));
                return;
            }
            CLIPBOARD_HWND.store(hwnd as isize, Ordering::SeqCst);
            CLIPBOARD_THREAD_ID.store(GetCurrentThreadId(), Ordering::SeqCst);
            LISTENER_ACTIVE.store(true, Ordering::SeqCst);
            let _ = tx.send(Ok(()));

            let mut msg: MSG = std::mem::zeroed();
            loop {
                let result = GetMessageW(&mut msg, ptr::null_mut(), 0, 0);
                if result == -1 || result == 0 {
                    break;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let stored = CLIPBOARD_HWND.load(Ordering::SeqCst) as HWND;
            if !stored.is_null() {
                RemoveClipboardFormatListener(stored);
                if IsWindow(stored) != 0 {
                    DestroyWindow(stored);
                }
            }
            CLIPBOARD_HWND.store(0, Ordering::SeqCst);
            CLIPBOARD_THREAD_ID.store(0, Ordering::SeqCst);
            LISTENER_ACTIVE.store(false, Ordering::SeqCst);
        }
    }

    fn join_listener_thread() {
        if CLIPBOARD_THREAD_ID.load(Ordering::SeqCst) == unsafe { GetCurrentThreadId() } {
            return;
        }
        let handle = {
            let mut slot = LISTENER_THREAD.lock().unwrap_or_else(|e| e.into_inner());
            slot.take()
        };
        if let Some(handle) = handle {
            let _ = handle.join();
        }
    }

    pub(super) fn start_listener() -> Result<(), String> {
        if LISTENER_ACTIVE.load(Ordering::SeqCst) {
            return Ok(());
        }
        {
            let slot = LISTENER_THREAD.lock().unwrap_or_else(|e| e.into_inner());
            if slot.is_some() {
                return Ok(());
            }
        }
        let (tx, rx) = mpsc::sync_channel::<Result<(), String>>(1);
        let handle = std::thread::Builder::new()
            .name("clipboard-listener".into())
            .spawn(move || run_listener_thread(tx))
            .map_err(|e| format!("创建剪贴板监听线程失败: {e}"))?;
        {
            let mut slot = LISTENER_THREAD.lock().unwrap_or_else(|e| e.into_inner());
            *slot = Some(handle);
        }
        match rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(())) => Ok(()),
            Ok(Err(err)) => {
                join_listener_thread();
                Err(err)
            }
            Err(err) => {
                let hwnd = CLIPBOARD_HWND.load(Ordering::SeqCst);
                if hwnd != 0 && unsafe { PostMessageW(hwnd as HWND, WM_CLOSE, 0, 0) } == 0 {
                    let thread_id = CLIPBOARD_THREAD_ID.load(Ordering::SeqCst);
                    if thread_id != 0 {
                        unsafe {
                            PostThreadMessageW(
                                thread_id,
                                windows_sys::Win32::UI::WindowsAndMessaging::WM_QUIT,
                                0,
                                0,
                            );
                        }
                    }
                }
                join_listener_thread();
                Err(format!("等待剪贴板监听线程就绪超时: {err}"))
            }
        }
    }

    pub(super) fn stop_listener() {
        let current_thread = unsafe { GetCurrentThreadId() };
        let thread_id = CLIPBOARD_THREAD_ID.load(Ordering::SeqCst);
        let hwnd = CLIPBOARD_HWND.load(Ordering::SeqCst) as HWND;
        if !hwnd.is_null() {
            if unsafe { PostMessageW(hwnd, WM_CLOSE, 0, 0) } == 0
                && thread_id != 0
                && thread_id != current_thread
            {
                unsafe {
                    PostThreadMessageW(
                        thread_id,
                        windows_sys::Win32::UI::WindowsAndMessaging::WM_QUIT,
                        0,
                        0,
                    );
                }
            }
        } else if thread_id != 0 && thread_id != current_thread {
            unsafe {
                PostThreadMessageW(
                    thread_id,
                    windows_sys::Win32::UI::WindowsAndMessaging::WM_QUIT,
                    0,
                    0,
                );
            }
        }
        if thread_id != current_thread {
            join_listener_thread();
        }
        LISTENER_ACTIVE.store(false, Ordering::SeqCst);
    }

    // ---- 读取系统剪贴板 ----------------------------------------------------

    fn clipboard_format_present_locked(target: u32) -> bool {
        if target == 0 {
            return false;
        }
        unsafe {
            let mut format = EnumClipboardFormats(0);
            while format != 0 {
                if format == target {
                    return true;
                }
                format = EnumClipboardFormats(format);
            }
        }
        false
    }

    fn read_registered_dword_locked(format: u32) -> Option<u32> {
        unsafe {
            let handle = GetClipboardData(format);
            if handle.is_null() {
                return None;
            }
            let size = GlobalSize(handle);
            if size < 4 {
                return None;
            }
            let ptr = GlobalLock(handle);
            if ptr.is_null() {
                return None;
            }
            let mut bytes = [0u8; 4];
            ptr::copy_nonoverlapping(ptr as *const u8, bytes.as_mut_ptr(), 4);
            GlobalUnlock(handle);
            Some(u32::from_le_bytes(bytes))
        }
    }

    fn read_privacy_formats_locked() -> (bool, Option<u32>) {
        let exclude_id = register_clipboard_format(FMT_EXCLUDE);
        let can_include_id = register_clipboard_format(FMT_CAN_INCLUDE);
        let exclude_present = exclude_id != 0
            && (unsafe { IsClipboardFormatAvailable(exclude_id) } != 0
                || clipboard_format_present_locked(exclude_id));
        let can_include_present = can_include_id != 0
            && (unsafe { IsClipboardFormatAvailable(can_include_id) } != 0
                || clipboard_format_present_locked(can_include_id));
        let can_include_value = if can_include_present {
            Some(read_registered_dword_locked(can_include_id).unwrap_or(0))
        } else {
            None
        };
        (exclude_present, can_include_value)
    }

    fn read_global_bytes_locked(format: u32) -> Option<Vec<u8>> {
        unsafe {
            let handle = GetClipboardData(format);
            if handle.is_null() {
                return None;
            }
            let size = GlobalSize(handle);
            if size == 0 {
                return None;
            }
            if format == CF_DIB as u32 && size > MAX_CLIPBOARD_DIB_BYTES {
                logger::log_warn(
                    "clipboard",
                    &format!("剪贴板 DIB 数据 {size} 字节超过安全上限，已跳过"),
                );
                return None;
            }
            let ptr = GlobalLock(handle);
            if ptr.is_null() {
                return None;
            }
            let bytes = std::slice::from_raw_parts(ptr as *const u8, size).to_vec();
            GlobalUnlock(handle);
            Some(bytes)
        }
    }

    fn read_unicode_text_locked(unit_limit: Option<usize>) -> Option<String> {
        unsafe {
            let handle = GetClipboardData(CF_UNICODETEXT as u32);
            if handle.is_null() {
                return None;
            }
            let size = GlobalSize(handle);
            if size < 2 {
                return None;
            }
            let ptr = GlobalLock(handle);
            if ptr.is_null() {
                return None;
            }
            let total_units = size / 2;
            let units_to_read = unit_limit.unwrap_or(total_units).min(total_units);
            let units = std::slice::from_raw_parts(ptr as *const u16, units_to_read);
            let length = units
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(units_to_read);
            let text = String::from_utf16_lossy(&units[..length]);
            GlobalUnlock(handle);
            Some(text)
        }
    }

    fn read_hdrop_locked() -> Option<Vec<String>> {
        unsafe {
            let handle = GetClipboardData(CF_HDROP as u32);
            if handle.is_null() {
                return None;
            }
            let hdrop = handle as HDROP;
            let count = DragQueryFileW(hdrop, u32::MAX, ptr::null_mut(), 0);
            if count == 0 {
                return None;
            }
            let mut paths = Vec::new();
            for index in 0..count.min(10_000) {
                let length = DragQueryFileW(hdrop, index, ptr::null_mut(), 0);
                if length == 0 {
                    continue;
                }
                let mut buffer = vec![0u16; length as usize + 1];
                let copied = DragQueryFileW(hdrop, index, buffer.as_mut_ptr(), length + 1);
                if copied == 0 {
                    continue;
                }
                let path = String::from_utf16_lossy(&buffer[..copied as usize]);
                if !path.is_empty() {
                    paths.push(path);
                }
            }
            if paths.is_empty() {
                None
            } else {
                Some(paths)
            }
        }
    }

    fn read_bitmap_rgba_locked() -> Option<RgbaImage> {
        unsafe {
            let handle = GetClipboardData(CF_BITMAP as u32);
            if handle.is_null() {
                return None;
            }
            let mut bitmap: BITMAP = std::mem::zeroed();
            let got = GetObjectW(
                handle,
                size_of::<BITMAP>() as i32,
                &mut bitmap as *mut BITMAP as *mut c_void,
            );
            if got == 0 || bitmap.bmWidth <= 0 || bitmap.bmHeight <= 0 {
                return None;
            }
            let width = bitmap.bmWidth;
            let height = bitmap.bmHeight;
            if width as u64 * height as u64 > MAX_IMAGE_PIXELS {
                logger::log_warn("clipboard", "CF_BITMAP 像素数超过上限，已跳过");
                return None;
            }
            let row_bytes = (width as usize).checked_mul(4)?;
            let pixel_bytes = row_bytes.checked_mul(height as usize)?;
            let mut buffer = vec![0u8; pixel_bytes];
            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = width;
            info.bmiHeader.biHeight = height;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            info.bmiHeader.biCompression = BI_RGB;
            info.bmiHeader.biSizeImage = pixel_bytes as u32;
            let screen_dc = GetDC(ptr::null_mut());
            if screen_dc.is_null() {
                return None;
            }
            let scanned = GetDIBits(
                screen_dc,
                handle,
                0,
                height as u32,
                buffer.as_mut_ptr() as *mut c_void,
                &mut info,
                DIB_RGB_COLORS,
            );
            ReleaseDC(ptr::null_mut(), screen_dc);
            if scanned <= 0 {
                return None;
            }
            let width_usize = width as usize;
            let height_usize = height as usize;
            let mut rgba = vec![0u8; width_usize * height_usize * 4];
            for y in 0..height_usize {
                let source_row = height_usize - 1 - y;
                let source_start = source_row * row_bytes;
                for x in 0..width_usize {
                    let source = source_start + x * 4;
                    let target = (y * width_usize + x) * 4;
                    rgba[target] = buffer[source + 2];
                    rgba[target + 1] = buffer[source + 1];
                    rgba[target + 2] = buffer[source];
                    rgba[target + 3] = 255;
                }
            }
            RgbaImage::from_raw(width as u32, height as u32, rgba)
        }
    }

    enum RawClipboardPayload {
        Files(Vec<String>),
        Text(String),
        Dib(Vec<u8>),
        Bitmap(RgbaImage),
        Empty,
    }

    enum CapturedPayload {
        Files(Vec<String>),
        Text(String),
        Image(RgbaImage),
    }

    fn read_raw_payload_locked() -> RawClipboardPayload {
        unsafe {
            if IsClipboardFormatAvailable(CF_HDROP as u32) != 0 {
                if let Some(paths) = read_hdrop_locked() {
                    return RawClipboardPayload::Files(paths);
                }
            }
            if IsClipboardFormatAvailable(CF_UNICODETEXT as u32) != 0 {
                if let Some(text) = read_unicode_text_locked(Some(MAX_TEXT_BYTES)) {
                    let truncated = truncate_utf8_to_bytes(&text, MAX_TEXT_BYTES);
                    if !truncated.trim().is_empty() {
                        return RawClipboardPayload::Text(truncated);
                    }
                }
            }
            if IsClipboardFormatAvailable(CF_DIB as u32) != 0 {
                if let Some(bytes) = read_global_bytes_locked(CF_DIB as u32) {
                    return RawClipboardPayload::Dib(bytes);
                }
            }
            if IsClipboardFormatAvailable(CF_BITMAP as u32) != 0 {
                if let Some(image) = read_bitmap_rgba_locked() {
                    return RawClipboardPayload::Bitmap(image);
                }
            }
        }
        RawClipboardPayload::Empty
    }

    fn read_system_clipboard_payload() -> Option<CapturedPayload> {
        let _session = open_clipboard_with_retry(ptr::null_mut())?;
        let (exclude_present, can_include_value) = read_privacy_formats_locked();
        if should_skip_privacy_formats(exclude_present, can_include_value) {
            return None;
        }
        let raw = read_raw_payload_locked();
        drop(_session);
        match raw {
            RawClipboardPayload::Files(paths) => Some(CapturedPayload::Files(paths)),
            RawClipboardPayload::Text(text) => Some(CapturedPayload::Text(text)),
            RawClipboardPayload::Dib(bytes) => match decode_dib_to_rgba(&bytes) {
                Ok(image) => Some(CapturedPayload::Image(image)),
                Err(err) => {
                    logger::log_warn("clipboard", &format!("CF_DIB 解码失败，已跳过: {err}"));
                    None
                }
            },
            RawClipboardPayload::Bitmap(image) => Some(CapturedPayload::Image(image)),
            RawClipboardPayload::Empty => None,
        }
    }

    fn read_current_clipboard_text() -> Option<String> {
        let _session = open_clipboard_with_retry(ptr::null_mut())?;
        read_unicode_text_locked(None)
    }

    // ---- 监听回调 ----------------------------------------------------------

    fn handle_clipboard_update() {
        if is_self_suppressed() {
            return;
        }
        let Some(app) = current_app_handle() else {
            return;
        };
        let Some(settings) = with_store(|store| store.settings.clone()) else {
            return;
        };
        if !settings.enabled {
            return;
        }
        let source = foreground_process_name();
        if process_matches_sensitive(
            &source,
            &settings.sensitive_apps,
            settings.ignore_password_managers,
        ) {
            logger::log_with_app(
                &app,
                "INFO",
                "clipboard",
                "隐私过滤命中，跳过本次剪贴板更新",
            );
            return;
        }
        let Some(payload) = read_system_clipboard_payload() else {
            return;
        };
        if is_self_suppressed() {
            return;
        }
        match payload {
            CapturedPayload::Text(text) => {
                if let Err(err) = record_text(&app, text, Some(source), None, false) {
                    logger::log_with_app(
                        &app,
                        "WARN",
                        "clipboard",
                        &format!("文本采集跳过: {err}"),
                    );
                }
            }
            CapturedPayload::Files(paths) => {
                if let Err(err) = record_files(&app, paths, source) {
                    logger::log_with_app(
                        &app,
                        "WARN",
                        "clipboard",
                        &format!("文件采集跳过: {err}"),
                    );
                }
            }
            CapturedPayload::Image(image) => {
                if let Err(err) = record_image(&app, image, source) {
                    logger::log_with_app(
                        &app,
                        "WARN",
                        "clipboard",
                        &format!("图片采集跳过: {err}"),
                    );
                }
            }
        }
    }

    // ---- 写入系统剪贴板 ----------------------------------------------------

    enum ClipboardWritePayload<'a> {
        Text(&'a str),
        Files(&'a [String]),
        Dib(&'a [u8]),
    }

    fn set_clipboard_global_locked(format: u32, bytes: &[u8]) -> Result<(), String> {
        unsafe {
            let hmem: HGLOBAL = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes.len().max(1));
            if hmem.is_null() {
                return Err("GlobalAlloc 分配剪贴板内存失败".into());
            }
            let dst = GlobalLock(hmem);
            if dst.is_null() {
                GlobalFree(hmem);
                return Err("GlobalLock 失败".into());
            }
            if !bytes.is_empty() {
                ptr::copy_nonoverlapping(bytes.as_ptr(), dst as *mut u8, bytes.len());
            }
            GlobalUnlock(hmem);
            let result = SetClipboardData(format, hmem);
            if result.is_null() {
                let error = GetLastError();
                GlobalFree(hmem);
                return Err(format!(
                    "SetClipboardData(format={format}) 失败，错误码 {error}"
                ));
            }
            Ok(())
        }
    }

    fn set_privacy_formats_locked() -> bool {
        let zero = [0u8; 4];
        let mut any_ok = false;
        let exclude_id = register_clipboard_format(FMT_EXCLUDE);
        if exclude_id != 0 && set_clipboard_global_locked(exclude_id, &zero).is_ok() {
            any_ok = true;
        }
        let can_include_id = register_clipboard_format(FMT_CAN_INCLUDE);
        if can_include_id != 0 && set_clipboard_global_locked(can_include_id, &zero).is_ok() {
            any_ok = true;
        }
        if !any_ok {
            logger::log_warn(
                "clipboard",
                "隐私剪贴板格式标记失败，本次写入可能被 Windows 历史记录",
            );
        }
        any_ok
    }

    fn write_payload(payload: &ClipboardWritePayload<'_>) -> Result<(), String> {
        let owner = clipboard_owner_hwnd();
        if owner.is_null() {
            return Err("E_CLIPBOARD_OWNER: 无法获取剪贴板所有者窗口".into());
        }
        let session = open_clipboard_with_retry(owner).ok_or_else(|| {
            format!("E_CLIPBOARD_BUSY: 剪贴板被其他程序占用，重试 {OPEN_RETRY_COUNT} 次后失败")
        })?;
        unsafe {
            if EmptyClipboard() == 0 {
                return Err(format!(
                    "E_CLIPBOARD_EMPTY: EmptyClipboard 失败，错误码 {}",
                    GetLastError()
                ));
            }
        }
        match payload {
            ClipboardWritePayload::Text(text) => {
                let mut units: Vec<u16> = text.encode_utf16().collect();
                units.push(0);
                let mut bytes = Vec::with_capacity(units.len() * 2);
                for unit in units {
                    bytes.extend_from_slice(&unit.to_le_bytes());
                }
                set_clipboard_global_locked(CF_UNICODETEXT as u32, &bytes)?;
            }
            ClipboardWritePayload::Files(paths) => {
                let bytes = build_hdrop_bytes(paths)?;
                set_clipboard_global_locked(CF_HDROP as u32, &bytes)?;
            }
            ClipboardWritePayload::Dib(bytes) => {
                set_clipboard_global_locked(CF_DIB as u32, bytes)?;
            }
        }
        let _ = set_privacy_formats_locked();
        mark_self_suppression();
        drop(session);
        Ok(())
    }

    fn clear_system_clipboard() -> bool {
        let owner = clipboard_owner_hwnd();
        if owner.is_null() {
            return false;
        }
        let Some(_session) = open_clipboard_with_retry(owner) else {
            return false;
        };
        unsafe { EmptyClipboard() != 0 }
    }

    pub(super) fn guard_write(text: String, ttl_ms: u64) -> Result<bool, String> {
        let hash = hash_bytes_hex(text.as_bytes());
        let token = NEXT_GUARD_TOKEN.fetch_add(1, Ordering::SeqCst);
        {
            let mut slot = SELF_WRITE.lock().unwrap_or_else(|e| e.into_inner());
            *slot = Some(SelfWriteRecord {
                token,
                content_hash: hash.clone(),
            });
        }
        if let Err(err) = write_payload(&ClipboardWritePayload::Text(&text)) {
            clear_guard_record_if(token, &hash);
            return Err(err);
        }
        if ttl_ms > 0 {
            let written = text.clone();
            let timer_hash = hash.clone();
            let spawn_result = std::thread::Builder::new()
                .name("clipboard-guard-ttl".into())
                .spawn(move || {
                    std::thread::sleep(Duration::from_millis(ttl_ms));
                    expire_guard(token, written, timer_hash);
                });
            if let Err(err) = spawn_result {
                let cleared = clear_guard_now(token, &hash);
                return Err(format!(
                    "E_GUARD_TIMER: 自动清除线程启动失败（{err}），{}",
                    if cleared {
                        "已立即清空剪贴板"
                    } else {
                        "立即清空失败"
                    }
                ));
            }
        }
        Ok(true)
    }

    fn clear_guard_now(token: u64, hash: &str) -> bool {
        if !guard_record_matches(token, hash) {
            return false;
        }
        mark_self_suppression();
        let cleared = clear_system_clipboard();
        if cleared {
            clear_guard_record_if(token, hash);
        }
        cleared
    }

    fn expire_guard(token: u64, written: String, hash: String) {
        if !guard_record_matches(token, &hash) {
            return;
        }
        let Some(current) = read_current_clipboard_text() else {
            return;
        };
        if !guard_should_clear(&written, &current, true) {
            return;
        }
        if !guard_record_matches(token, &hash) {
            return;
        }
        mark_self_suppression();
        if clear_system_clipboard() {
            clear_guard_record_if(token, &hash);
        }
    }

    pub(super) fn paste(entry: &ClipEntry) -> Result<bool, String> {
        match entry.kind.as_str() {
            "text" | "link" | "code" => guard_write(entry.content.clone(), 0),
            "files" => {
                if entry.files.is_empty() {
                    return Err("E_EMPTY_FILES: 文件列表为空".into());
                }
                invalidate_guard_record();
                write_payload(&ClipboardWritePayload::Files(&entry.files))?;
                Ok(true)
            }
            "image" => {
                let path = entry
                    .image_path
                    .as_deref()
                    .ok_or_else(|| "E_IMAGE_MISSING: 图片缓存路径不存在".to_string())?;
                let decoded = image::open(path)
                    .map_err(|e| format!("E_IMAGE_READ: 读取图片缓存失败: {e}"))?;
                let rgba = decoded.to_rgba8();
                let dib = build_dib_from_rgba(&rgba)?;
                invalidate_guard_record();
                write_payload(&ClipboardWritePayload::Dib(&dib))?;
                Ok(true)
            }
            other => Err(format!("E_UNSUPPORTED_KIND: 不支持的条目类型 {other}")),
        }
    }
}

// ---------------------------------------------------------------------------
// 8) 平台无关的公开入口与 Tauri 命令
// ---------------------------------------------------------------------------

#[cfg(not(windows))]
fn paste_entry_to_system(_entry: &ClipEntry) -> Result<bool, String> {
    Err("E_UNSUPPORTED: 系统剪贴板仅支持 Windows".into())
}

#[cfg(windows)]
fn paste_entry_to_system(entry: &ClipEntry) -> Result<bool, String> {
    win::paste(entry)
}

/// 启动时调用：读取历史/设置并注册系统剪贴板监听。
pub fn init_clipboard(app: &AppHandle, data_dir: &Path) {
    let count = load_store_to_global(data_dir);
    set_app_handle(app.clone());
    #[cfg(windows)]
    {
        match win::start_listener() {
            Ok(()) => {
                logger::log_with_app(
                    app,
                    "INFO",
                    "clipboard",
                    &format!("剪贴板历史已加载 · {count} 条 · 系统监听已启动"),
                );
            }
            Err(err) => {
                logger::log_with_app(
                    app,
                    "WARN",
                    "clipboard",
                    &format!("剪贴板历史已加载 · {count} 条 · 监听启动失败: {err}"),
                );
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        logger::log_with_app(
            app,
            "INFO",
            "clipboard",
            &format!("剪贴板历史已加载 · {count} 条 · 当前平台不提供系统监听"),
        );
    }
}

/// 退出时清理：通知监听线程退出并移除监听、销毁消息窗口。
pub fn shutdown_clipboard() {
    #[cfg(windows)]
    {
        win::stop_listener();
    }
    clear_app_handle();
    logger::log_info("clipboard", "剪贴板监听已停止");
}

/// 可选 Tauri 命令别名，供 lead 决定是否注册。
#[tauri::command]
pub fn clipboard_shutdown() {
    shutdown_clipboard();
}

/// 敏感文本/密码守卫写入：真实写系统剪贴板，附 Exclude / CanInclude=0 标记并自抑制；
/// `ttl_ms > 0` 时到期仅在剪贴板文本仍等于本次写入内容时清空。
#[cfg(windows)]
pub fn clipboard_guard_write(text: String, ttl_ms: u64) -> Result<bool, String> {
    win::guard_write(text, ttl_ms)
}

#[cfg(not(windows))]
pub fn clipboard_guard_write(_text: String, _ttl_ms: u64) -> Result<bool, String> {
    Err("E_UNSUPPORTED: 系统剪贴板仅支持 Windows".into())
}

#[tauri::command]
pub fn clipboard_get_state(state: State<'_, AppState>) -> ClipboardState {
    ensure_store(&state.data_dir);
    let store = lock_store();
    store.state()
}

#[tauri::command]
pub fn clipboard_list(
    state: State<'_, AppState>,
    query: Option<String>,
    kind: Option<String>,
    limit: Option<u32>,
) -> Vec<ClipEntry> {
    ensure_store(&state.data_dir);
    let store = lock_store();
    filter_and_sort_entries(&store.entries, query.as_deref(), kind.as_deref(), limit)
}

#[tauri::command]
pub fn clipboard_set_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> ClipboardState {
    ensure_store(&state.data_dir);
    let result = {
        let mut store = lock_store();
        store.settings.enabled = enabled;
        if let Err(err) = store.save_settings() {
            logger::log_with_app(
                &app,
                "ERROR",
                "clipboard",
                &format!("保存剪贴板设置失败: {err}"),
            );
        }
        store.state()
    };
    logger::log_with_app(
        &app,
        "INFO",
        "clipboard",
        if enabled {
            "剪贴板监听已启用"
        } else {
            "剪贴板监听已暂停"
        },
    );
    result
}

#[tauri::command]
pub fn clipboard_set_sensitive_apps(
    app: AppHandle,
    state: State<'_, AppState>,
    apps: Vec<String>,
    ignore_pm: bool,
) -> ClipboardState {
    ensure_store(&state.data_dir);
    let normalized = normalize_sensitive_apps(apps);
    let result = {
        let mut store = lock_store();
        store.settings.sensitive_apps = normalized;
        store.settings.ignore_password_managers = ignore_pm;
        if let Err(err) = store.save_settings() {
            logger::log_with_app(
                &app,
                "ERROR",
                "clipboard",
                &format!("保存剪贴板设置失败: {err}"),
            );
        }
        store.state()
    };
    logger::log_with_app(
        &app,
        "INFO",
        "clipboard",
        &format!(
            "隐私规则已更新 · 敏感应用 {} 个 · 忽略密码管理器={}",
            result.sensitive_apps.len(),
            result.ignore_password_managers
        ),
    );
    result
}

#[tauri::command]
pub fn clipboard_delete(app: AppHandle, state: State<'_, AppState>, id: String) -> Vec<ClipEntry> {
    ensure_store(&state.data_dir);
    let outcome = with_store(|store| {
        let Some(index) = store.entries.iter().position(|entry| entry.id == id) else {
            return Ok(None);
        };
        let removed = store.entries.remove(index);
        remove_entry_cache_files(&store.data_dir, &removed);
        store.save_history().map(|_| Some(removed))
    })
    .unwrap_or(Ok(None));
    match outcome {
        Ok(Some(entry)) => {
            logger::log_with_app(
                &app,
                "INFO",
                "clipboard",
                &format!("已删除剪贴板条目 · kind={}", entry.kind),
            );
        }
        Ok(None) => {}
        Err(err) => {
            logger::log_with_app(
                &app,
                "ERROR",
                "clipboard",
                &format!("删除条目后保存失败: {err}"),
            );
        }
    }
    broadcast_clipboard_updated(&app);
    list_all_sorted()
}

#[tauri::command]
pub fn clipboard_clear_history(
    app: AppHandle,
    state: State<'_, AppState>,
    keep_pinned: bool,
) -> Vec<ClipEntry> {
    ensure_store(&state.data_dir);
    let removed_count = {
        let mut store = lock_store();
        let mut removed = Vec::new();
        if keep_pinned {
            let mut kept = Vec::new();
            for entry in store.entries.drain(..) {
                if entry.pinned {
                    kept.push(entry);
                } else {
                    removed.push(entry);
                }
            }
            store.entries = kept;
        } else {
            removed.append(&mut store.entries);
        }
        for entry in &removed {
            remove_entry_cache_files(&store.data_dir, entry);
        }
        let count = removed.len();
        if let Err(err) = store.save_history() {
            logger::log_with_app(
                &app,
                "ERROR",
                "clipboard",
                &format!("清空历史后保存失败: {err}"),
            );
        }
        count
    };
    logger::log_with_app(
        &app,
        "INFO",
        "clipboard",
        &format!(
            "已{}剪贴板历史 · 删除 {} 条",
            if keep_pinned {
                "清理非置顶"
            } else {
                "清空"
            },
            removed_count
        ),
    );
    broadcast_clipboard_updated(&app);
    list_all_sorted()
}

#[tauri::command]
pub fn clipboard_toggle_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<ClipEntry, String> {
    ensure_store(&state.data_dir);
    let outcome = with_store(|store| -> Result<ClipEntry, String> {
        let index = store
            .entries
            .iter()
            .position(|entry| entry.id == id)
            .ok_or_else(|| "E_NOT_FOUND: 剪贴板条目不存在".to_string())?;
        store.entries[index].pinned = !store.entries[index].pinned;
        let updated = store.entries[index].clone();
        store.save_history()?;
        Ok(updated)
    })
    .unwrap_or_else(|| Err("E_NOT_INITIALIZED: 剪贴板存储尚未初始化".into()));
    match &outcome {
        Ok(entry) => {
            logger::log_with_app(
                &app,
                "INFO",
                "clipboard",
                &format!(
                    "{}剪贴板条目 · kind={}",
                    if entry.pinned {
                        "已置顶"
                    } else {
                        "已取消置顶"
                    },
                    entry.kind
                ),
            );
            broadcast_clipboard_updated(&app);
        }
        Err(err) => {
            logger::log_with_app(&app, "WARN", "clipboard", &format!("切换置顶失败: {err}"));
        }
    }
    outcome
}

#[tauri::command]
pub fn clipboard_paste(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    ensure_store(&state.data_dir);
    let entry = {
        let store = lock_store();
        store
            .entries
            .iter()
            .find(|entry| entry.id == id)
            .cloned()
            .ok_or_else(|| "E_NOT_FOUND: 剪贴板条目不存在".to_string())?
    };
    let pasted = paste_entry_to_system(&entry)?;
    if pasted {
        logger::log_with_app(
            &app,
            "INFO",
            "clipboard",
            &format!(
                "回贴剪贴板条目 · kind={} · {} 字节",
                entry.kind, entry.size_bytes
            ),
        );
    }
    Ok(pasted)
}

#[tauri::command]
pub fn clipboard_capture_text(
    app: AppHandle,
    state: State<'_, AppState>,
    text: String,
    source: Option<String>,
    kind: Option<String>,
) -> Result<ClipEntry, String> {
    ensure_store(&state.data_dir);
    record_text(&app, text, source, kind, true)
}

#[tauri::command]
pub fn clipboard_guard_write_command(
    state: State<'_, AppState>,
    text: String,
    ttl_ms: u64,
) -> Result<bool, String> {
    ensure_store(&state.data_dir);
    let length = text.len();
    let result = clipboard_guard_write(text, ttl_ms);
    match &result {
        Ok(_) => logger::log_info(
            "clipboard",
            &format!("守卫写入剪贴板 · {length} 字节 · ttlMs={ttl_ms}"),
        ),
        Err(err) => logger::log_warn("clipboard", &format!("守卫写入剪贴板失败: {err}")),
    }
    result
}

// ---------------------------------------------------------------------------
// 9) 单元测试（只碰纯函数与临时目录，不碰真实系统剪贴板）
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn make_entry(id: &str, kind: &str, content: &str, ts: u64, pinned: bool) -> ClipEntry {
        ClipEntry {
            id: id.into(),
            kind: kind.into(),
            content: content.into(),
            preview: build_preview(content),
            source: "test".into(),
            timestamp_ms: ts,
            pinned,
            size_bytes: content.len() as u64,
            image_path: None,
            thumb_path: None,
            files: if kind == "files" {
                vec![content.into()]
            } else {
                Vec::new()
            },
        }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "useful-tool-clipboard-{tag}-{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn classify_text_links_and_plain_text() {
        assert_eq!(
            classify_text("https://github.com/LinOcean/useful-tool"),
            "link"
        );
        assert_eq!(classify_text("  http://example.com/a?b=1  "), "link");
        assert_eq!(classify_text("HTTPS://EXAMPLE.COM/path"), "link");
        assert_eq!(classify_text("https://example.com\nnext line"), "text");
        assert_eq!(classify_text("明天 10:00 组会，3F 东会议室"), "text");
        assert_eq!(classify_text(""), "text");
        assert_eq!(classify_text("   \n\t "), "text");
        assert_eq!(classify_text("https://example.com 会议链接"), "link");
    }

    #[test]
    fn classify_text_code_and_shell_prompts() {
        assert_eq!(
            classify_text("fn main() {\n    println!(\"hi\");\n}"),
            "code"
        );
        assert_eq!(classify_text("const x = 1;\nconst y = 2;"), "code");
        assert_eq!(
            classify_text("const [theme, setTheme] = useState<ThemeSetting>(\"light\")\n"),
            "text"
        );
        assert_eq!(
            classify_text("SELECT id, title\nFROM bookmarks WHERE id = 1;"),
            "code"
        );
        assert_eq!(classify_text("import os\nprint(os.getcwd())"), "code");
        assert_eq!(classify_text("def foo():\n    return 1"), "code");
        assert_eq!(classify_text("let f = x => x + 1\n"), "code");
        assert_eq!(classify_text("$ ls -la"), "code");
        assert_eq!(classify_text("PS C:\\Users\\Lin> Get-ChildItem"), "code");
        assert_eq!(classify_text("C:\\Users\\Lin> dir"), "code");
        assert_eq!(classify_text("user@host:~$ echo hi"), "code");
        assert_eq!(classify_text("pnpm create vite@latest useful-tool"), "text");
    }

    #[test]
    fn process_matches_sensitive_exe_case_and_aliases() {
        let list = vec!["1Password".to_string(), "微信".to_string()];
        assert!(process_matches_sensitive("1Password.exe", &list, true));
        assert!(process_matches_sensitive("1password", &list, true));
        assert!(process_matches_sensitive("1PASSWORD.EXE", &list, true));
        assert!(process_matches_sensitive(
            "C:\\Program Files\\1Password\\1Password.exe",
            &list,
            true
        ));
        assert!(process_matches_sensitive("微信.exe", &list, false));
        assert!(process_matches_sensitive("WeChat.exe", &list, false));
        assert!(process_matches_sensitive(
            "alipay.exe",
            &["支付宝".to_string()],
            false
        ));
        assert!(!process_matches_sensitive("chrome.exe", &list, true));
        assert!(!process_matches_sensitive("unknown", &list, true));
        assert!(process_matches_sensitive("Bitwarden.exe", &[], true));
        assert!(!process_matches_sensitive("Bitwarden.exe", &[], false));
        assert!(process_matches_sensitive(
            "Bitwarden.exe",
            &["bitwarden.exe".to_string()],
            false
        ));
        assert!(!process_matches_sensitive(
            "notepad.exe",
            &["1Password".to_string()],
            true
        ));
    }

    #[test]
    fn privacy_formats_matrix() {
        assert!(should_skip_privacy_formats(true, None));
        assert!(should_skip_privacy_formats(true, Some(1)));
        assert!(should_skip_privacy_formats(false, Some(0)));
        assert!(!should_skip_privacy_formats(false, Some(1)));
        assert!(!should_skip_privacy_formats(false, None));
    }

    #[test]
    fn guard_should_clear_only_when_expired_and_equal() {
        assert!(guard_should_clear("secret", "secret", true));
        assert!(!guard_should_clear("secret", "secret", false));
        assert!(!guard_should_clear("secret", "secret2", true));
        assert!(!guard_should_clear("secret", "", true));
    }

    #[test]
    fn apply_lru_evicts_tail_and_respects_limit() {
        let mut entries = vec![
            make_entry("a", "text", "a", 100, false),
            make_entry("b", "text", "b", 90, false),
            make_entry("c", "text", "c", 80, false),
            make_entry("d", "text", "d", 70, false),
        ];
        let evicted = apply_lru(&mut entries, 2);
        assert_eq!(entries.len(), 2);
        assert_eq!(
            entries.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),
            vec!["a", "b"]
        );
        assert_eq!(
            evicted.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),
            vec!["d", "c"]
        );
    }

    #[test]
    fn apply_lru_pinned_entries_are_immune() {
        let mut entries = vec![
            make_entry("a", "text", "a", 100, false),
            make_entry("pin1", "text", "p1", 90, true),
            make_entry("c", "text", "c", 80, false),
            make_entry("pin2", "text", "p2", 70, true),
        ];
        let evicted = apply_lru(&mut entries, 2);
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().all(|entry| entry.pinned));
        assert!(entries.iter().any(|entry| entry.id == "pin1"));
        assert!(entries.iter().any(|entry| entry.id == "pin2"));
        assert_eq!(evicted.len(), 2);
        assert_eq!(evicted[0].id, "c");
        assert_eq!(evicted[1].id, "a");

        let mut pinned_only = vec![
            make_entry("p1", "text", "p1", 10, true),
            make_entry("p2", "text", "p2", 9, true),
            make_entry("p3", "text", "p3", 8, true),
        ];
        let evicted = apply_lru(&mut pinned_only, 1);
        assert!(evicted.is_empty());
        assert_eq!(pinned_only.len(), 3);
    }

    #[test]
    fn image_cache_limit_evicts_oldest_non_pinned_and_removes_files() {
        let dir = temp_dir("cache");
        let mut store = ClipboardStore::load(&dir);
        store.settings.max_image_cache_bytes = 100;
        let mut old = make_entry("old", "image", "图片 10 × 10", 1000, false);
        old.size_bytes = 80;
        let mut pinned = make_entry("pinned", "image", "图片 20 × 20", 1100, true);
        pinned.size_bytes = 80;
        let mut recent = make_entry("recent", "image", "图片 30 × 30", 1200, false);
        recent.size_bytes = 40;
        for entry in [&mut old, &mut pinned, &mut recent] {
            let image_path = images_dir(&dir).join(format!("{}.png", entry.id));
            let thumb_path = thumbs_dir(&dir).join(format!("{}.png", entry.id));
            fs::create_dir_all(image_path.parent().unwrap()).unwrap();
            fs::create_dir_all(thumb_path.parent().unwrap()).unwrap();
            fs::write(&image_path, b"img").unwrap();
            fs::write(&thumb_path, b"thumb").unwrap();
            entry.image_path = Some(image_path.to_string_lossy().into_owned());
            entry.thumb_path = Some(thumb_path.to_string_lossy().into_owned());
        }
        store.entries = vec![recent, pinned, old];
        let removed = enforce_image_cache_in_store(&mut store);
        assert_eq!(
            removed.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),
            vec!["old", "recent"]
        );
        assert_eq!(store.entries.len(), 1);
        assert_eq!(store.entries[0].id, "pinned");
        assert!(!images_dir(&dir).join("old.png").exists());
        assert!(!thumbs_dir(&dir).join("old.png").exists());
        assert!(!images_dir(&dir).join("recent.png").exists());
        assert!(images_dir(&dir).join("pinned.png").exists());
        assert!(thumbs_dir(&dir).join("pinned.png").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn insert_entry_dedup_updates_timestamp_moves_front_and_keeps_pin() {
        let dir = temp_dir("dedup");
        let mut store = ClipboardStore::load(&dir);
        let (first, is_new) = insert_entry(
            &mut store,
            make_entry("id-a", "text", "hello", 1000, false),
            None,
        )
        .unwrap();
        assert!(is_new);
        assert_eq!(first.id, "id-a");
        insert_entry(
            &mut store,
            make_entry("id-b", "text", "world", 2000, false),
            None,
        )
        .unwrap();
        store.entries[1].pinned = true; // id-a 置顶，验证去重保留 pinned
        let (touched, is_new) = insert_entry(
            &mut store,
            make_entry("id-c", "text", "hello", 3000, false),
            None,
        )
        .unwrap();
        assert!(!is_new);
        assert_eq!(touched.id, "id-a");
        assert_eq!(touched.timestamp_ms, 3000);
        assert!(touched.pinned);
        assert_eq!(store.entries.len(), 2);
        assert_eq!(store.entries[0].id, "id-a");
        assert_eq!(store.entries[0].timestamp_ms, 3000);
        assert_eq!(store.entries[1].id, "id-b");
        assert!(store.entries[0].pinned);
        assert!(!store.entries[1].pinned);

        // 文件类型按相同 files 列表去重
        insert_entry(
            &mut store,
            make_entry("f1", "files", "C:\\a.txt", 4000, false),
            None,
        )
        .unwrap();
        let (files_touched, files_new) = insert_entry(
            &mut store,
            make_entry("f2", "files", "C:\\a.txt", 5000, false),
            None,
        )
        .unwrap();
        assert!(!files_new);
        assert_eq!(files_touched.id, "f1");
        assert_eq!(files_touched.timestamp_ms, 5000);
        assert_eq!(store.entries.len(), 3);
        let reloaded = ClipboardStore::load(&dir);
        assert_eq!(reloaded.entries.len(), 3);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn search_kind_limit_and_pinned_sorting() {
        let entries = vec![
            make_entry(
                "1",
                "link",
                "https://github.com/LinOcean/useful-tool",
                100,
                false,
            ),
            make_entry("2", "text", "明天组会通知", 90, false),
            make_entry("3", "code", "git push origin main", 300, false),
            make_entry("4", "image", "图片 10 × 10", 250, false),
        ];
        let mut entries_with_source = entries;
        entries_with_source[0].source = "chrome".into();
        entries_with_source[1].source = "微信".into();
        entries_with_source[1].pinned = true;
        entries_with_source[2].source = "Windows Terminal".into();
        entries_with_source[3].source = "截图工具".into();

        let all = filter_and_sort_entries(&entries_with_source, None, None, None);
        assert_eq!(
            all.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),
            vec!["2", "3", "4", "1"]
        );
        let empty_query =
            filter_and_sort_entries(&entries_with_source, Some("   "), Some("all"), None);
        assert_eq!(empty_query.len(), 4);
        let by_content =
            filter_and_sort_entries(&entries_with_source, Some("git push"), None, None);
        assert_eq!(by_content.len(), 1);
        assert_eq!(by_content[0].id, "3");
        let by_source = filter_and_sort_entries(&entries_with_source, Some("微信"), None, None);
        assert_eq!(by_source.len(), 1);
        assert_eq!(by_source[0].id, "2");
        let code_only = filter_and_sort_entries(&entries_with_source, None, Some("code"), None);
        assert_eq!(code_only.len(), 1);
        assert_eq!(code_only[0].id, "3");
        let limited = filter_and_sort_entries(&entries_with_source, None, None, Some(2));
        assert_eq!(
            limited.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),
            vec!["2", "3"]
        );
        assert!(
            filter_and_sort_entries(&entries_with_source, Some("no-such-item"), None, None)
                .is_empty()
        );
    }

    #[test]
    fn settings_persist_atomically_and_reload_camel_case() {
        let dir = temp_dir("settings");
        let mut store = ClipboardStore::load(&dir);
        store.settings.enabled = false;
        store.settings.max_items = 42;
        store.settings.ignore_password_managers = false;
        store.settings.sensitive_apps = normalize_sensitive_apps(vec![
            "  Custom.exe ".into(),
            "".into(),
            "   ".into(),
            "微信".into(),
            "custom".into(),
            "支付宝.exe".into(),
        ]);
        store.save_settings().unwrap();
        let raw = fs::read_to_string(settings_path(&dir)).unwrap();
        assert!(raw.contains("\"ignorePasswordManagers\": false"));
        assert!(raw.contains("\"maxImageCacheBytes\""));
        let loaded = ClipboardStore::load(&dir);
        assert!(!loaded.settings.enabled);
        assert_eq!(loaded.settings.max_items, 42);
        assert!(!loaded.settings.ignore_password_managers);
        assert_eq!(
            loaded.settings.sensitive_apps,
            vec![
                "Custom.exe".to_string(),
                "微信".to_string(),
                "支付宝.exe".to_string()
            ]
        );
        assert_eq!(loaded.settings.max_image_bytes, MAX_IMAGE_BYTES_DEFAULT);
        assert_eq!(
            loaded.settings.max_image_cache_bytes,
            MAX_IMAGE_CACHE_BYTES_DEFAULT
        );
        let leftovers: Vec<String> = fs::read_dir(clipboard_dir(&dir))
            .unwrap()
            .filter_map(|item| item.ok())
            .map(|item| item.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "不应遗留临时文件: {leftovers:?}");
        let state = loaded.state();
        assert_eq!(state.item_count, 0);
        assert_eq!(state.max_items, 42);
        assert_eq!(state.db_path, history_path(&dir).to_string_lossy());
        assert_eq!(state.image_dir, images_dir(&dir).to_string_lossy());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn preview_is_bounded_and_truncates_utf8_safely() {
        let long = "a".repeat(1000);
        let preview = build_preview(&long);
        assert_eq!(preview.chars().count(), MAX_PREVIEW_CHARS);
        assert!(preview.ends_with('…'));
        assert_eq!(
            build_preview("line1\n\n  line2\tline3"),
            "line1 line2 line3"
        );
        let cjk_long = "鲸".repeat(300);
        let preview_cjk = build_preview(&cjk_long);
        assert!(preview_cjk.chars().count() <= MAX_PREVIEW_CHARS);

        let text = "中".repeat(MAX_TEXT_BYTES / 3 + 100);
        let cut = truncate_utf8_to_bytes(&text, MAX_TEXT_BYTES);
        assert!(cut.len() <= MAX_TEXT_BYTES);
        assert_eq!(cut.len() % 3, 0);
        assert!(std::str::from_utf8(cut.as_bytes()).is_ok());
        let ascii = "x".repeat(MAX_TEXT_BYTES + 50);
        let cut_ascii = truncate_utf8_to_bytes(&ascii, MAX_TEXT_BYTES);
        assert_eq!(cut_ascii.len(), MAX_TEXT_BYTES);
        assert_eq!(truncate_utf8_to_bytes("abc", 10), "abc");
    }

    #[test]
    fn dib_rgba_roundtrip_32bpp() {
        let source = RgbaImage::from_raw(
            2,
            2,
            vec![
                255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 64, 10, 20, 30, 255,
            ],
        )
        .unwrap();
        let dib = build_dib_from_rgba(&source).unwrap();
        assert_eq!(read_u32_le(&dib, 0), Some(40));
        assert_eq!(read_i32_le(&dib, 4), Some(2));
        assert_eq!(read_i32_le(&dib, 8), Some(2));
        assert_eq!(read_u16_le(&dib, 14), Some(32));
        assert_eq!(read_u32_le(&dib, 16), Some(DIB_BI_RGB));
        let decoded = decode_dib_to_rgba(&dib).unwrap();
        assert_eq!(decoded.dimensions(), (2, 2));
        assert_eq!(decoded.as_raw().as_slice(), source.as_raw().as_slice());
    }

    #[test]
    fn dib_decode_24bpp_bottom_up_row_alignment() {
        // 2×2、24 位、自下而上：每行 6 字节 + 2 字节对齐 padding = 8 字节。
        let mut dib = Vec::new();
        dib.extend_from_slice(&40u32.to_le_bytes());
        dib.extend_from_slice(&2i32.to_le_bytes());
        dib.extend_from_slice(&2i32.to_le_bytes());
        dib.extend_from_slice(&1u16.to_le_bytes());
        dib.extend_from_slice(&24u16.to_le_bytes());
        dib.extend_from_slice(&DIB_BI_RGB.to_le_bytes());
        dib.extend_from_slice(&16u32.to_le_bytes());
        for _ in 0..4 {
            dib.extend_from_slice(&0u32.to_le_bytes());
        }
        // bottom row: red, green
        dib.extend_from_slice(&[0, 0, 255, 0, 255, 0, 0, 0]);
        // top row: blue, white
        dib.extend_from_slice(&[255, 0, 0, 255, 255, 255, 0, 0]);
        let decoded = decode_dib_to_rgba(&dib).unwrap();
        assert_eq!(decoded.dimensions(), (2, 2));
        assert_eq!(
            &decoded.as_raw()[0..8],
            &[0, 0, 255, 255, 255, 255, 255, 255]
        );
        assert_eq!(&decoded.as_raw()[8..16], &[255, 0, 0, 255, 0, 255, 0, 255]);
        let mut broken = dib;
        broken.truncate(40 + 8);
        assert!(decode_dib_to_rgba(&broken).is_err());
    }

    #[test]
    fn hdrop_bytes_layout_is_wide_double_null_terminated() {
        let bytes =
            build_hdrop_bytes(&["C:\\a.txt".to_string(), "C:\\b c.txt".to_string()]).unwrap();
        assert_eq!(read_u32_le(&bytes, 0), Some(20));
        assert_eq!(read_u32_le(&bytes, 16), Some(1)); // fWide = TRUE
        let units: Vec<u16> = bytes[20..]
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        assert_eq!(units.last().copied(), Some(0));
        assert_eq!(units.iter().filter(|unit| **unit == 0).count(), 3);
        assert!(build_hdrop_bytes(&[]).is_err());
    }

    #[test]
    fn thumbnail_dimensions_keep_longest_edge_under_256() {
        assert_eq!(thumbnail_dimensions(1440, 900, 256), (256, 160));
        assert_eq!(thumbnail_dimensions(300, 100, 256), (256, 85));
        assert_eq!(thumbnail_dimensions(100, 50, 256), (100, 50));
        assert_eq!(thumbnail_dimensions(100, 300, 256), (85, 256));
        let image = RgbaImage::from_raw(300, 100, vec![128u8; 300 * 100 * 4]).unwrap();
        let thumb = make_thumbnail(&image);
        assert_eq!(thumb.dimensions(), (256, 85));
    }
}
