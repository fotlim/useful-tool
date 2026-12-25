//! Useful Tool Phase 2C — 预装插件 `useful.file-converter` 的离线格式转换引擎。
//!
//! 三层能力：
//! 1. 内置零外部依赖转换：图片（image）、结构化数据（JSON/YAML/TOML/CSV）、Markdown → HTML；
//! 2. 重型引擎：FFmpeg（音视频，进度/硬件编码回退/取消）、Pandoc（文档）；
//! 3. 全局转换队列 + Tauri 命令 + 事件（`useful-tool://converter-task` / `converter-queue`）。
//!
//! 所有外部进程都通过 `tokio::process::Command` 直接 spawn（无 shell、Windows 下
//! CREATE_NO_WINDOW），用户高级参数只作为 argv token 传入并经过过滤。

use crate::app_state::{AppConfig, AppState, EngineAdvanced, FormatEngineConfig};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::sync::{mpsc, watch};

pub const CONVERTER_PLUGIN_ID: &str = "useful.file-converter";
pub const CONVERTER_TASK_EVENT: &str = "useful-tool://converter-task";
pub const CONVERTER_QUEUE_EVENT: &str = "useful-tool://converter-queue";
pub const E_PDF_UNSUPPORTED: &str = "E_UNSUPPORTED: PDF 输出需要 LaTeX 引擎，本版本未内置";
pub const E_PDF_NO_TEXT_LAYER: &str =
    "E_PDF_NO_TEXT_LAYER: 未检测到可编辑文字层，该 PDF 可能是扫描件，暂不支持 OCR";
pub const E_PDF_ENCRYPTED: &str = "E_PDF_ENCRYPTED: PDF 已加密或受密码保护，无法提取文字";

const STATUS_PENDING: &str = "pending";
const STATUS_CONVERTING: &str = "converting";
const STATUS_DONE: &str = "done";
const STATUS_FAILED: &str = "failed";
const STATUS_CANCELLED: &str = "cancelled";
const STATUS_SKIPPED: &str = "skipped";

const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(200);
const MAX_STDERR_TAIL_CHARS: usize = 800;
const MAX_STDERR_LINES: usize = 80;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/* --------------------------------------------------------------------------
A. 数据模型
-------------------------------------------------------------------------- */

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ConverterEngineStatus {
    pub plugin_enabled: bool,
    pub ffmpeg_available: bool,
    pub ffmpeg_path: Option<String>,
    pub ffmpeg_version: Option<String>,
    pub pandoc_available: bool,
    pub pandoc_path: Option<String>,
    pub pandoc_version: Option<String>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConverterFileInfo {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub kind: String,
    pub size_bytes: u64,
    pub suggested_targets: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ConvertRequest {
    pub input_path: String,
    pub target_format: String,
    pub output_dir: Option<String>,
    pub conflict_policy: Option<String>,
    pub same_source: Option<bool>,
    pub quality: Option<u8>,
    pub max_width: Option<u32>,
    pub max_height: Option<u32>,
    pub audio_bitrate_kbps: Option<u32>,
    pub video_bitrate_kbps: Option<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConvertTask {
    pub id: String,
    pub source_path: String,
    pub output_path: Option<String>,
    pub file_name: String,
    pub kind: String,
    pub from_format: String,
    pub target_format: String,
    pub status: String,
    pub progress: f64,
    pub speed: f64,
    pub speed_text: String,
    pub eta_sec: Option<u64>,
    pub error: Option<String>,
    pub message: Option<String>,
    pub created_at_ms: u64,
    pub started_at_ms: Option<u64>,
    pub finished_at_ms: Option<u64>,
    pub size_bytes: u64,
    pub output_size_bytes: Option<u64>,
    pub engine: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegProgress {
    pub percent: f64,
    pub speed: f64,
    pub eta_sec: Option<u64>,
}

/* --------------------------------------------------------------------------
小工具
-------------------------------------------------------------------------- */

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn os_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn path_key(path: &Path) -> String {
    path.to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase()
}

fn extension_lower(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
        .unwrap_or_default()
}

/// 目标格式规范化：去空白、去前导点、小写；`markdown` 规范化为 `md`。
pub fn normalize_target_format(raw: &str) -> String {
    let lower = raw.trim().trim_start_matches('.').to_ascii_lowercase();
    match lower.as_str() {
        "markdown" => "md".to_string(),
        _ => lower,
    }
}

fn is_valid_format_token(token: &str) -> bool {
    !token.is_empty() && token.chars().all(|c| c.is_ascii_alphanumeric())
}

/* --------------------------------------------------------------------------
B. 扩展名分类 / 目标建议 / 引擎路由
-------------------------------------------------------------------------- */

pub fn kind_for_extension(ext: &str) -> &'static str {
    let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    match lower.as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "ico" | "gif" | "tif" | "tiff" => "image",
        "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a" | "opus" | "wma" | "aif" | "aiff"
        | "alac" => "audio",
        "mp4" | "mkv" | "webm" | "mov" | "avi" | "wmv" | "flv" | "m4v" | "ts" | "mpeg" | "mpg"
        | "3gp" | "ogv" => "video",
        "md" | "markdown" | "html" | "htm" | "txt" | "docx" | "doc" | "odt" | "rtf" | "epub"
        | "tex" | "latex" | "rst" | "org" | "pdf" => "doc",
        "json" | "yaml" | "yml" | "toml" | "csv" => "data",
        _ => "data",
    }
}

/// 统一能力映射使用的规范化目标 token（小写、无点）。
const IMAGE_TARGET_TOKENS: &[&str] = &["png", "jpg", "webp", "bmp", "ico", "gif", "tiff"];
const AUDIO_TARGET_TOKENS: &[&str] = &["mp3", "wav", "flac", "aac", "ogg"];
const VIDEO_TARGET_TOKENS: &[&str] = &["mp4", "mkv", "webm", "gif"];
const DOC_TARGET_TOKENS: &[&str] = &["html", "txt", "docx", "epub", "md"];
const DATA_TARGET_TOKENS: &[&str] = &["json", "yaml", "toml", "csv"];
const PDF_TARGET_TOKENS: &[&str] = &["txt", "md"];

/// `converter_get_formats` 暴露给前端的全部输入扩展名。
const SUPPORTED_INPUT_EXTENSIONS: &[&str] = &[
    "pdf", "docx", "md", "markdown", "html", "htm", "txt", "epub", "doc", "odt", "rtf", "tex",
    "latex", "rst", "org", "png", "jpg", "jpeg", "webp", "bmp", "ico", "gif", "tif", "tiff", "mp3",
    "wav", "flac", "aac", "ogg", "m4a", "opus", "wma", "aif", "aiff", "alac", "mp4", "mkv", "webm",
    "mov", "avi", "wmv", "flv", "m4v", "ts", "mpeg", "mpg", "3gp", "ogv", "json", "yaml", "yml",
    "toml", "csv",
];

/// 源扩展名归一化：用于「排除自身」判断（jpeg/jpg、markdown/md 等同族）。
fn canonical_format_key(ext: &str) -> String {
    let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    match lower.as_str() {
        "jpeg" => "jpg".to_string(),
        "markdown" => "md".to_string(),
        "htm" => "html".to_string(),
        "tif" => "tiff".to_string(),
        "yml" => "yaml".to_string(),
        "latex" => "tex".to_string(),
        _ => lower,
    }
}

fn is_doc_input_ext(ext: &str) -> bool {
    matches!(
        ext,
        "pdf"
            | "docx"
            | "md"
            | "markdown"
            | "html"
            | "htm"
            | "txt"
            | "epub"
            | "doc"
            | "odt"
            | "rtf"
            | "tex"
            | "latex"
            | "rst"
            | "org"
    )
}

fn display_target_label(token: &str) -> String {
    match token {
        "md" => "Markdown".to_string(),
        "jpg" => "JPG".to_string(),
        "webp" => "WebP".to_string(),
        "webm" => "WebM".to_string(),
        "tiff" => "TIFF".to_string(),
        "html" => "HTML".to_string(),
        "png" => "PNG".to_string(),
        "bmp" => "BMP".to_string(),
        "ico" => "ICO".to_string(),
        "gif" => "GIF".to_string(),
        other => other.to_ascii_uppercase(),
    }
}

pub fn suggested_targets_for_kind(kind: &str) -> Vec<String> {
    let targets: &[&str] = match kind {
        "image" => IMAGE_TARGET_TOKENS,
        "audio" => AUDIO_TARGET_TOKENS,
        "video" => VIDEO_TARGET_TOKENS,
        "doc" => DOC_TARGET_TOKENS,
        _ => DATA_TARGET_TOKENS,
    };
    targets
        .iter()
        .map(|token| display_target_label(token))
        .collect()
}

/// 统一能力映射：给定输入扩展名，返回规范化目标 token 列表。
///
/// 规则与前端 `src/lib/converter-formats.ts` 的 `CONVERTER_TARGETS` 同源：
/// - PDF 输入只允许纯本地文字提取到 TXT / Markdown（不含 OCR，也不允许 PDF 输出）；
/// - 文档子集（docx/md/html/txt/epub 等）不输出 PDF；
/// - 同一格式排除自身（jpeg≡jpg、markdown≡md、yml≡yaml、tif≡tiff、htm≡html）；
/// - CSV → TOML 属于现有能力明确不支持的方向，不展示。
pub fn allowed_targets_for_extension(ext: &str) -> Vec<&'static str> {
    let raw = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    if raw.is_empty() {
        return Vec::new();
    }
    if raw == "pdf" {
        return PDF_TARGET_TOKENS.to_vec();
    }
    let key = canonical_format_key(&raw);
    let base: &[&str] = if is_image_ext(&raw) {
        IMAGE_TARGET_TOKENS
    } else if is_data_ext(&raw) {
        DATA_TARGET_TOKENS
    } else if kind_for_extension(&raw) == "audio" {
        AUDIO_TARGET_TOKENS
    } else if kind_for_extension(&raw) == "video" {
        VIDEO_TARGET_TOKENS
    } else if is_doc_input_ext(&raw) {
        DOC_TARGET_TOKENS
    } else {
        return Vec::new();
    };
    let mut targets: Vec<&'static str> = base.iter().copied().filter(|t| *t != key).collect();
    if key == "csv" {
        targets.retain(|target| *target != "toml");
    }
    targets
}

fn is_image_ext(ext: &str) -> bool {
    matches!(
        ext,
        "png" | "jpg" | "jpeg" | "webp" | "bmp" | "ico" | "gif" | "tif" | "tiff"
    )
}

fn is_data_ext(ext: &str) -> bool {
    matches!(ext, "json" | "yaml" | "yml" | "toml" | "csv")
}

fn is_markdown_ext(ext: &str) -> bool {
    matches!(ext, "md" | "markdown")
}

fn is_audio_target(ext: &str) -> bool {
    matches!(ext, "mp3" | "wav" | "flac" | "aac" | "ogg" | "m4a")
}

fn is_video_target(ext: &str) -> bool {
    matches!(
        ext,
        "mp4"
            | "mkv"
            | "webm"
            | "mov"
            | "avi"
            | "gif"
            | "m4v"
            | "flv"
            | "wmv"
            | "ts"
            | "mpeg"
            | "mpg"
            | "3gp"
            | "ogv"
    )
}

fn is_doc_target(ext: &str) -> bool {
    matches!(ext, "html" | "htm" | "txt" | "md" | "docx" | "epub")
}

fn canonical_data_format(ext: &str) -> Option<&'static str> {
    match ext
        .trim()
        .trim_start_matches('.')
        .to_ascii_lowercase()
        .as_str()
    {
        "json" => Some("json"),
        "yaml" | "yml" => Some("yaml"),
        "toml" => Some("toml"),
        "csv" => Some("csv"),
        _ => None,
    }
}

/// 判断一次转换该由哪个引擎完成，并在入队前完成格式/能力校验。
///
/// 返回 `"builtin"` / `"ffmpeg"` / `"pandoc"`。
pub fn engine_for_conversion(from_ext: &str, target_format: &str) -> Result<&'static str, String> {
    let from = from_ext.trim().trim_start_matches('.').to_ascii_lowercase();
    let target = normalize_target_format(target_format);
    if target.is_empty() {
        return Err("E_UNSUPPORTED: 目标格式不能为空".into());
    }
    if target == "pdf" {
        return Err(E_PDF_UNSUPPORTED.into());
    }
    if !is_valid_format_token(&target) {
        return Err(format!("E_UNSUPPORTED: 非法目标格式：{target_format}"));
    }
    if from == "pdf" {
        if target == "txt" || target == "md" {
            return Ok("builtin");
        }
        return Err(format!(
            "E_UNSUPPORTED: PDF 输入仅支持提取为 TXT 或 Markdown，当前 {from} → {target}"
        ));
    }
    let src_kind = kind_for_extension(&from);
    match src_kind {
        "image" => {
            if is_image_ext(&target) {
                Ok("builtin")
            } else {
                Err(format!(
                    "E_UNSUPPORTED: 不支持的格式转换：{from} → {target}"
                ))
            }
        }
        "data" => {
            if is_data_ext(&from) && is_data_ext(&target) {
                if from == "csv" && canonical_data_format(&target) == Some("toml") {
                    return Err("E_UNSUPPORTED: CSV 转换为 TOML 不支持（TOML 顶层必须是表，无法表示 CSV 行数组）".into());
                }
                Ok("builtin")
            } else {
                Err(format!(
                    "E_UNSUPPORTED: 不支持的格式转换：{from} → {target}"
                ))
            }
        }
        "audio" => {
            if is_audio_target(&target) || is_video_target(&target) {
                Ok("ffmpeg")
            } else {
                Err(format!(
                    "E_UNSUPPORTED: 不支持的格式转换：{from} → {target}"
                ))
            }
        }
        "video" => {
            if is_video_target(&target) || is_audio_target(&target) {
                Ok("ffmpeg")
            } else {
                Err(format!(
                    "E_UNSUPPORTED: 不支持的格式转换：{from} → {target}"
                ))
            }
        }
        "doc" => {
            if !is_doc_target(&target) {
                return Err(format!(
                    "E_UNSUPPORTED: 不支持的格式转换：{from} → {target}"
                ));
            }
            if is_markdown_ext(&from) && target == "html" {
                Ok("builtin")
            } else {
                Ok("pandoc")
            }
        }
        _ => Err(format!(
            "E_UNSUPPORTED: 不支持的格式转换：{from} → {target}"
        )),
    }
}

/* --------------------------------------------------------------------------
C1. 内置图片转换
-------------------------------------------------------------------------- */

fn resize_within(
    image: image::DynamicImage,
    max_width: Option<u32>,
    max_height: Option<u32>,
) -> image::DynamicImage {
    let w = image.width();
    let h = image.height();
    if w == 0 || h == 0 {
        return image;
    }
    let limit_w = max_width.filter(|v| *v > 0).unwrap_or(w);
    let limit_h = max_height.filter(|v| *v > 0).unwrap_or(h);
    if w <= limit_w && h <= limit_h {
        return image;
    }
    let scale = (limit_w as f64 / w as f64)
        .min(limit_h as f64 / h as f64)
        .min(1.0);
    let nw = ((w as f64 * scale).round() as u32).max(1).min(limit_w);
    let nh = ((h as f64 * scale).round() as u32).max(1).min(limit_h);
    if nw == w && nh == h {
        image
    } else {
        image.resize_exact(nw, nh, image::imageops::FilterType::Lanczos3)
    }
}

fn encode_image(
    image: &image::DynamicImage,
    target: &str,
    quality: Option<u8>,
) -> Result<Vec<u8>, String> {
    use image::codecs::bmp::BmpEncoder;
    use image::codecs::gif::GifEncoder;
    use image::codecs::ico::IcoEncoder;
    use image::codecs::jpeg::JpegEncoder;
    use image::codecs::png::PngEncoder;
    use image::codecs::tiff::TiffEncoder;
    use image::codecs::webp::WebPEncoder;
    use image::{ExtendedColorType, ImageEncoder};

    let encode_err = |e: image::ImageError| format!("E_IMAGE_ENCODE: 无法编码为 {target}：{e}");
    match target {
        "png" => {
            let rgba = image.to_rgba8();
            let mut out = Vec::new();
            PngEncoder::new(&mut out)
                .write_image(
                    rgba.as_raw(),
                    rgba.width(),
                    rgba.height(),
                    ExtendedColorType::Rgba8,
                )
                .map_err(encode_err)?;
            Ok(out)
        }
        "jpg" | "jpeg" => {
            let rgb = image.to_rgb8();
            let q = quality.unwrap_or(88).clamp(1, 100);
            let mut out = Vec::new();
            JpegEncoder::new_with_quality(&mut out, q)
                .write_image(
                    rgb.as_raw(),
                    rgb.width(),
                    rgb.height(),
                    ExtendedColorType::Rgb8,
                )
                .map_err(encode_err)?;
            Ok(out)
        }
        "webp" => {
            let rgba = image.to_rgba8();
            let mut out = Vec::new();
            WebPEncoder::new_lossless(&mut out)
                .write_image(
                    rgba.as_raw(),
                    rgba.width(),
                    rgba.height(),
                    ExtendedColorType::Rgba8,
                )
                .map_err(encode_err)?;
            Ok(out)
        }
        "bmp" => {
            let rgba = image.to_rgba8();
            let mut out = Vec::new();
            BmpEncoder::new(&mut out)
                .encode(
                    rgba.as_raw(),
                    rgba.width(),
                    rgba.height(),
                    ExtendedColorType::Rgba8,
                )
                .map_err(encode_err)?;
            Ok(out)
        }
        "ico" => {
            let fitted = resize_within(image.clone(), Some(256), Some(256));
            let rgba = fitted.to_rgba8();
            let mut out = Vec::new();
            IcoEncoder::new(&mut out)
                .write_image(
                    rgba.as_raw(),
                    rgba.width(),
                    rgba.height(),
                    ExtendedColorType::Rgba8,
                )
                .map_err(encode_err)?;
            Ok(out)
        }
        "gif" => {
            let rgba = image.to_rgba8();
            let mut out = Vec::new();
            {
                let mut encoder = GifEncoder::new(&mut out);
                encoder
                    .encode(
                        rgba.as_raw(),
                        rgba.width(),
                        rgba.height(),
                        ExtendedColorType::Rgba8,
                    )
                    .map_err(encode_err)?;
            }
            Ok(out)
        }
        "tif" | "tiff" => {
            let rgba = image.to_rgba8();
            let mut cursor = std::io::Cursor::new(Vec::new());
            TiffEncoder::new(&mut cursor)
                .write_image(
                    rgba.as_raw(),
                    rgba.width(),
                    rgba.height(),
                    ExtendedColorType::Rgba8,
                )
                .map_err(encode_err)?;
            Ok(cursor.into_inner())
        }
        _ => Err(format!("E_UNSUPPORTED: 不支持的图片目标格式：{target}")),
    }
}

/// 真实图片转换：ImageReader 解码（按内容猜测格式）→ 可选等比缩放 → 目标编码器写文件。
pub fn convert_image_file(
    input: &Path,
    output: &Path,
    target_format: &str,
    quality: Option<u8>,
    max_width: Option<u32>,
    max_height: Option<u32>,
) -> Result<(), String> {
    let target = normalize_target_format(target_format);
    if !is_image_ext(&target) {
        return Err(format!(
            "E_UNSUPPORTED: 不支持的图片目标格式：{target_format}"
        ));
    }
    let reader = image::ImageReader::open(input)
        .map_err(|e| format!("E_IMAGE_OPEN: 无法打开图片 {}：{e}", input.display()))?
        .with_guessed_format()
        .map_err(|e| format!("E_IMAGE_FORMAT: 无法识别图片格式 {}：{e}", input.display()))?;
    let image = reader
        .decode()
        .map_err(|e| format!("E_IMAGE_DECODE: 无法解码图片 {}：{e}", input.display()))?;
    let image = resize_within(image, max_width, max_height);
    let bytes = encode_image(&image, &target, quality)?;
    write_output_bytes(output, &bytes)
}

fn write_output_bytes(output: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = output.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("E_OUTPUT_DIR: 无法创建输出目录 {}：{e}", parent.display()))?;
        }
    }
    std::fs::write(output, bytes)
        .map_err(|e| format!("E_WRITE_OUTPUT: 无法写入 {}：{e}", output.display()))
}

/* --------------------------------------------------------------------------
C2. 内置结构化数据转换
-------------------------------------------------------------------------- */

fn strip_bom(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

fn parse_json_value(text: &str) -> Result<serde_json::Value, String> {
    serde_json::from_str(strip_bom(text)).map_err(|e| format!("E_PARSE_JSON: JSON 解析失败：{e}"))
}

fn yaml_to_json_value(text: &str) -> Result<serde_json::Value, String> {
    let yaml: serde_yaml::Value = serde_yaml::from_str(strip_bom(text))
        .map_err(|e| format!("E_PARSE_YAML: YAML 解析失败：{e}"))?;
    serde_json::to_value(&yaml)
        .map_err(|e| format!("E_PARSE_YAML: YAML 包含无法映射为 JSON 的键或值：{e}"))
}

fn toml_to_json_value(text: &str) -> Result<serde_json::Value, String> {
    let value: toml::Value =
        toml::from_str(strip_bom(text)).map_err(|e| format!("E_PARSE_TOML: TOML 解析失败：{e}"))?;
    serde_json::to_value(&value).map_err(|e| format!("E_PARSE_TOML: TOML 无法映射为 JSON：{e}"))
}

fn json_type_name(value: &serde_json::Value) -> &'static str {
    match value {
        serde_json::Value::Null => "null",
        serde_json::Value::Bool(_) => "布尔值",
        serde_json::Value::Number(_) => "数字",
        serde_json::Value::String(_) => "字符串",
        serde_json::Value::Array(_) => "数组",
        serde_json::Value::Object(_) => "对象",
    }
}

fn parse_csv_to_json(text: &str) -> Result<serde_json::Value, String> {
    let text = strip_bom(text);
    if text.trim().is_empty() {
        return Ok(serde_json::Value::Array(Vec::new()));
    }
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(true)
        .flexible(true)
        .from_reader(text.as_bytes());
    let headers = reader
        .headers()
        .map_err(|e| format!("E_PARSE_CSV: 读取 CSV 表头失败：{e}"))?
        .clone();
    let mut rows = Vec::new();
    for (index, record) in reader.records().enumerate() {
        let record =
            record.map_err(|e| format!("E_PARSE_CSV: 第 {} 行解析失败：{e}", index + 2))?;
        let mut map = serde_json::Map::new();
        for (col, header) in headers.iter().enumerate() {
            let field = record.get(col).unwrap_or("");
            map.insert(
                header.to_string(),
                serde_json::Value::String(field.to_string()),
            );
        }
        rows.push(serde_json::Value::Object(map));
    }
    Ok(serde_json::Value::Array(rows))
}

fn json_to_toml_string(value: &serde_json::Value) -> Result<String, String> {
    let toml_value = toml::Value::try_from(value).map_err(|e| {
        format!("E_CONVERT_TOML: 无法转换为 TOML（TOML 不支持 null 或超范围数值）：{e}")
    })?;
    if !matches!(toml_value, toml::Value::Table(_)) {
        return Err("E_CONVERT_TOML: TOML 文档顶层必须是对象（table）".into());
    }
    toml::to_string(&toml_value).map_err(|e| format!("E_CONVERT_TOML: 无法序列化 TOML：{e}"))
}

fn csv_cell(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => String::new(),
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Bool(b) => b.to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::Array(_) | serde_json::Value::Object(_) => {
            serde_json::to_string(value).unwrap_or_default()
        }
    }
}

fn json_value_to_csv(value: &serde_json::Value) -> Result<String, String> {
    let rows = value.as_array().ok_or_else(|| {
        format!(
            "E_CSV_NOT_ARRAY: 转换为 CSV 需要顶层是数组（当前为{}）",
            json_type_name(value)
        )
    })?;
    let mut headers: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut objects: Vec<&serde_json::Map<String, serde_json::Value>> =
        Vec::with_capacity(rows.len());
    for (idx, row) in rows.iter().enumerate() {
        let Some(object) = row.as_object() else {
            return Err(format!(
                "E_CSV_NOT_OBJECT: 转换为 CSV 要求顶层数组的元素都是对象（第 {} 项为{}）",
                idx + 1,
                json_type_name(row)
            ));
        };
        for key in object.keys() {
            if seen.insert(key.clone()) {
                headers.push(key.clone());
            }
        }
        objects.push(object);
    }
    if headers.is_empty() {
        return Ok(String::new());
    }
    let mut out: Vec<u8> = Vec::new();
    {
        let mut writer = csv::WriterBuilder::new().from_writer(&mut out);
        writer
            .write_record(headers.iter().map(|s| s.as_str()))
            .map_err(|e| format!("E_CONVERT_CSV: 写入 CSV 表头失败：{e}"))?;
        for object in objects {
            let fields: Vec<String> = headers
                .iter()
                .map(|header| object.get(header).map(csv_cell).unwrap_or_default())
                .collect();
            writer
                .write_record(fields.iter().map(|s| s.as_str()))
                .map_err(|e| format!("E_CONVERT_CSV: 写入 CSV 行失败：{e}"))?;
        }
        writer
            .flush()
            .map_err(|e| format!("E_CONVERT_CSV: 刷新 CSV 输出失败：{e}"))?;
    }
    String::from_utf8(out).map_err(|e| format!("E_CONVERT_CSV: CSV 输出不是合法 UTF-8：{e}"))
}

/// 纯内容级数据转换（json / yaml / yml / toml / csv）。
pub fn convert_data_content(from: &str, target: &str, content: &str) -> Result<String, String> {
    let from_fmt = canonical_data_format(from)
        .ok_or_else(|| format!("E_UNSUPPORTED: 不支持的数据源格式：{from}"))?;
    let to_fmt = canonical_data_format(target)
        .ok_or_else(|| format!("E_UNSUPPORTED: 不支持的数据目标格式：{target}"))?;
    if from_fmt == "csv" && to_fmt == "toml" {
        return Err(
            "E_UNSUPPORTED: CSV 转换为 TOML 不支持（TOML 顶层必须是表，无法表示 CSV 行数组）"
                .into(),
        );
    }
    let value: serde_json::Value = match from_fmt {
        "json" => parse_json_value(content)?,
        "yaml" => yaml_to_json_value(content)?,
        "toml" => toml_to_json_value(content)?,
        "csv" => parse_csv_to_json(content)?,
        _ => unreachable!("canonical data format"),
    };
    match to_fmt {
        "json" => {
            let mut text = serde_json::to_string_pretty(&value)
                .map_err(|e| format!("E_CONVERT_JSON: 无法序列化 JSON：{e}"))?;
            text.push('\n');
            Ok(text)
        }
        "yaml" => serde_yaml::to_string(&value)
            .map_err(|e| format!("E_CONVERT_YAML: 无法序列化 YAML：{e}")),
        "toml" => json_to_toml_string(&value),
        "csv" => json_value_to_csv(&value),
        _ => unreachable!("canonical data format"),
    }
}

/* --------------------------------------------------------------------------
C3. 内置 Markdown → 静态 HTML
-------------------------------------------------------------------------- */

const HTML_STYLE: &str = r#"
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 2.5rem 1.25rem;
  background: #f7f8fa;
  color: #1f2933;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
  line-height: 1.75;
}
article.markdown-body {
  max-width: 860px;
  margin: 0 auto;
  padding: 2rem 2.25rem;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
}
h1, h2, h3, h4, h5, h6 { line-height: 1.3; margin: 1.6em 0 0.6em; font-weight: 650; }
h1 { font-size: 2rem; border-bottom: 1px solid #e5e7eb; padding-bottom: 0.35em; }
h2 { font-size: 1.5rem; }
h3 { font-size: 1.25rem; }
p { margin: 0.8em 0; }
a { color: #0f62fe; text-decoration: none; }
a:hover { text-decoration: underline; }
code {
  padding: 0.15em 0.38em;
  border-radius: 4px;
  background: #f1f3f5;
  font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
  font-size: 0.9em;
}
pre {
  margin: 1em 0;
  padding: 1rem 1.15rem;
  overflow-x: auto;
  background: #161b22;
  color: #e6edf3;
  border-radius: 8px;
  line-height: 1.55;
}
pre code { padding: 0; background: transparent; color: inherit; font-size: 0.9em; }
blockquote {
  margin: 1em 0;
  padding: 0.1rem 1rem;
  border-left: 4px solid #0f62fe;
  background: #f5f8ff;
  color: #334155;
}
ul, ol { margin: 0.8em 0; padding-left: 1.6rem; }
li { margin: 0.25em 0; }
hr { margin: 1.8em 0; border: 0; border-top: 1px solid #e5e7eb; }
"#;

fn push_escaped(out: &mut String, c: char) {
    match c {
        '&' => out.push_str("&amp;"),
        '<' => out.push_str("&lt;"),
        '>' => out.push_str("&gt;"),
        '"' => out.push_str("&quot;"),
        '\'' => out.push_str("&#39;"),
        _ => out.push(c),
    }
}

fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 8);
    for c in text.chars() {
        push_escaped(&mut out, c);
    }
    out
}

fn sanitize_href(raw: &str) -> String {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("javascript:")
        || lower.starts_with("vbscript:")
        || lower.starts_with("data:")
    {
        "#".into()
    } else {
        trimmed.to_string()
    }
}

fn render_inline(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    render_inline_chars(&chars)
}

fn render_inline_chars(chars: &[char]) -> String {
    let mut out = String::new();
    let mut i = 0usize;
    let n = chars.len();
    while i < n {
        let c = chars[i];
        match c {
            '`' => {
                if let Some(rel) = chars[i + 1..].iter().position(|&x| x == '`') {
                    let mut code = String::new();
                    for &ch in &chars[i + 1..i + 1 + rel] {
                        push_escaped(&mut code, ch);
                    }
                    out.push_str("<code>");
                    out.push_str(&code);
                    out.push_str("</code>");
                    i = i + 1 + rel + 1;
                } else {
                    push_escaped(&mut out, '`');
                    i += 1;
                }
            }
            '*' => {
                if i + 1 < n && chars[i + 1] == '*' {
                    let rest = &chars[i + 2..];
                    if let Some(rel) = rest.windows(2).position(|w| w[0] == '*' && w[1] == '*') {
                        if rel > 0 {
                            out.push_str("<strong>");
                            out.push_str(&render_inline_chars(&rest[..rel]));
                            out.push_str("</strong>");
                            i = i + 2 + rel + 2;
                            continue;
                        }
                    }
                    out.push_str("**");
                    i += 2;
                } else if let Some(rel) = chars[i + 1..].iter().position(|&x| x == '*') {
                    if rel > 0 {
                        out.push_str("<em>");
                        out.push_str(&render_inline_chars(&chars[i + 1..i + 1 + rel]));
                        out.push_str("</em>");
                        i = i + 1 + rel + 1;
                    } else {
                        push_escaped(&mut out, '*');
                        i += 1;
                    }
                } else {
                    push_escaped(&mut out, '*');
                    i += 1;
                }
            }
            '[' => {
                let mut close_label = None;
                let mut j = i + 1;
                while j < n {
                    if chars[j] == ']' && j + 1 < n && chars[j + 1] == '(' {
                        close_label = Some(j);
                        break;
                    }
                    j += 1;
                }
                if let Some(j) = close_label {
                    let mut close_url = None;
                    let mut k = j + 2;
                    while k < n {
                        if chars[k] == ')' {
                            close_url = Some(k);
                            break;
                        }
                        k += 1;
                    }
                    if let Some(k) = close_url {
                        let label: String = chars[i + 1..j].iter().collect();
                        let url: String = chars[j + 2..k].iter().collect();
                        out.push_str("<a href=\"");
                        out.push_str(&escape_html(&sanitize_href(&url)));
                        out.push_str("\">");
                        out.push_str(&render_inline(&label));
                        out.push_str("</a>");
                        i = k + 1;
                        continue;
                    }
                }
                push_escaped(&mut out, '[');
                i += 1;
            }
            '\\' if i + 1 < n
                && matches!(
                    chars[i + 1],
                    '\\' | '`'
                        | '*'
                        | '_'
                        | '{'
                        | '}'
                        | '['
                        | ']'
                        | '('
                        | ')'
                        | '#'
                        | '+'
                        | '-'
                        | '.'
                        | '!'
                        | '|'
                        | '>'
                ) =>
            {
                push_escaped(&mut out, chars[i + 1]);
                i += 2;
            }
            _ => {
                push_escaped(&mut out, c);
                i += 1;
            }
        }
    }
    out
}

fn fence_open(line: &str) -> Option<(char, usize, String)> {
    let t = line.trim_start();
    let ch = t.chars().next()?;
    if ch != '`' && ch != '~' {
        return None;
    }
    let count = t.chars().take_while(|&c| c == ch).count();
    if count < 3 {
        return None;
    }
    let info = t[count..].trim();
    let lang_raw = info.split_whitespace().next().unwrap_or("");
    let lang: String = lang_raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '+' | '#' | '.'))
        .collect();
    Some((ch, count, lang))
}

fn fence_close(line: &str, ch: char, min: usize) -> bool {
    let t = line.trim();
    let count = t.chars().take_while(|&c| c == ch).count();
    count >= min && count == t.chars().count()
}

fn parse_heading(line: &str) -> Option<(usize, String)> {
    let t = line.trim_start();
    let level = t.chars().take_while(|&c| c == '#').count();
    if level == 0 || level > 6 {
        return None;
    }
    let rest = &t[level..];
    if !rest.is_empty() && !rest.starts_with(' ') && !rest.starts_with('\t') {
        return None;
    }
    let mut text = rest.trim().to_string();
    while text.ends_with('#') {
        text.pop();
    }
    Some((level, text.trim().to_string()))
}

fn is_hr(trimmed: &str) -> bool {
    let mut chars = trimmed.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !matches!(first, '-' | '*' | '_') {
        return false;
    }
    let all_same = chars.clone().all(|c| c == first);
    all_same && trimmed.chars().count() >= 3
}

fn parse_unordered_item(line: &str) -> Option<&str> {
    let t = line.trim_start();
    for marker in ['-', '*', '+'] {
        if let Some(rest) = t.strip_prefix(marker) {
            if rest.starts_with(' ') || rest.starts_with('\t') {
                return Some(rest.trim_start());
            }
        }
    }
    None
}

fn parse_ordered_item(line: &str) -> Option<&str> {
    let t = line.trim_start();
    let digits = t.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits == 0 {
        return None;
    }
    let rest = t[digits..].strip_prefix('.')?;
    if rest.starts_with(' ') || rest.starts_with('\t') {
        Some(rest.trim_start())
    } else {
        None
    }
}

fn is_block_start(line: &str) -> bool {
    let trimmed = line.trim_start();
    fence_open(line).is_some()
        || parse_heading(line).is_some()
        || trimmed.starts_with('>')
        || parse_unordered_item(line).is_some()
        || parse_ordered_item(line).is_some()
        || is_hr(line.trim())
}

fn render_markdown_blocks(markdown: &str) -> String {
    let normalized = markdown.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.split('\n').collect();
    let mut out = String::new();
    let mut i = 0usize;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();
        if trimmed.is_empty() {
            i += 1;
            continue;
        }
        if let Some((fence_ch, fence_len, lang)) = fence_open(line) {
            let mut code_lines: Vec<&str> = Vec::new();
            i += 1;
            while i < lines.len() {
                if fence_close(lines[i], fence_ch, fence_len) {
                    i += 1;
                    break;
                }
                code_lines.push(lines[i]);
                i += 1;
            }
            out.push_str("<pre><code");
            if !lang.is_empty() {
                out.push_str(" class=\"language-");
                out.push_str(&escape_html(&lang));
                out.push('"');
            }
            out.push('>');
            out.push_str(&escape_html(&code_lines.join("\n")));
            out.push_str("</code></pre>\n");
            continue;
        }
        if let Some((level, text)) = parse_heading(line) {
            out.push_str(&format!("<h{level}>"));
            out.push_str(&render_inline(&text));
            out.push_str(&format!("</h{level}>\n"));
            i += 1;
            continue;
        }
        if is_hr(trimmed) {
            out.push_str("<hr>\n");
            i += 1;
            continue;
        }
        if line.trim_start().starts_with('>') {
            let mut quote_lines: Vec<&str> = Vec::new();
            while i < lines.len() {
                let l = lines[i];
                let t = l.trim_start();
                if let Some(rest) = t.strip_prefix('>') {
                    let rest = rest.strip_prefix(' ').unwrap_or(rest);
                    quote_lines.push(rest);
                    i += 1;
                } else {
                    break;
                }
            }
            out.push_str("<blockquote>\n");
            out.push_str(&render_markdown_blocks(&quote_lines.join("\n")));
            out.push_str("</blockquote>\n");
            continue;
        }
        if let Some(item) = parse_unordered_item(line) {
            let _ = item;
            out.push_str("<ul>\n");
            while i < lines.len() {
                if let Some(item) = parse_unordered_item(lines[i]) {
                    out.push_str("<li>");
                    out.push_str(&render_inline(item));
                    out.push_str("</li>\n");
                    i += 1;
                } else {
                    break;
                }
            }
            out.push_str("</ul>\n");
            continue;
        }
        if parse_ordered_item(line).is_some() {
            out.push_str("<ol>\n");
            while i < lines.len() {
                if let Some(item) = parse_ordered_item(lines[i]) {
                    out.push_str("<li>");
                    out.push_str(&render_inline(item));
                    out.push_str("</li>\n");
                    i += 1;
                } else {
                    break;
                }
            }
            out.push_str("</ol>\n");
            continue;
        }
        let mut para: Vec<&str> = Vec::new();
        while i < lines.len() {
            let l = lines[i];
            if l.trim().is_empty() {
                break;
            }
            if !para.is_empty() && is_block_start(l) {
                break;
            }
            para.push(l.trim());
            i += 1;
        }
        if !para.is_empty() {
            out.push_str("<p>");
            out.push_str(&render_inline(&para.join(" ")));
            out.push_str("</p>\n");
        }
    }
    out
}

/// 内置轻量 Markdown → 完整静态 HTML 文档（带内联基础 CSS）。
pub fn markdown_to_html(markdown: &str) -> String {
    let body = render_markdown_blocks(markdown);
    format!(
        "<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>Converted Document</title>\n<style>{HTML_STYLE}</style>\n</head>\n<body>\n<article class=\"markdown-body\">\n{body}</article>\n</body>\n</html>\n"
    )
}

/* --------------------------------------------------------------------------
C4. 内置 PDF 文字提取（纯本地文字层，无 OCR）
-------------------------------------------------------------------------- */

/// PDF 文本整理：统一换行、去掉分页符、压缩过多空行；保留段落空行与原始行结构。
fn clean_pdf_page_text(raw: &str) -> String {
    let normalized = raw
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\u{000C}', "\n")
        .replace('\u{2028}', "\n")
        .replace('\u{2029}', "\n");
    let mut lines: Vec<&str> = Vec::new();
    let mut pending_blank = false;
    for line in normalized.split('\n') {
        let trimmed = line.trim_end();
        if trimmed.trim().is_empty() {
            if !lines.is_empty() {
                pending_blank = true;
            }
            continue;
        }
        if pending_blank {
            lines.push("");
            pending_blank = false;
        }
        lines.push(trimmed);
    }
    lines.join("\n").trim().to_string()
}

fn has_effective_text(text: &str) -> bool {
    text.chars()
        .any(|c| !c.is_whitespace() && !matches!(c, '\u{0000}' | '\u{000C}' | '\u{FFFD}'))
}

/// 将 pdf-extract 的错误分类为稳定的产品错误码；加密/密码保护不 panic。
fn classify_pdf_extract_error(err: &pdf_extract::OutputError) -> String {
    let encrypted = match err {
        pdf_extract::OutputError::PdfError(inner) => match inner {
            pdf_extract::Error::AlreadyEncrypted
            | pdf_extract::Error::InvalidPassword
            | pdf_extract::Error::Decryption(_)
            | pdf_extract::Error::UnsupportedSecurityHandler(_) => true,
            other => {
                let text = other.to_string().to_ascii_lowercase();
                text.contains("encrypt") || text.contains("password")
            }
        },
        other => {
            let text = other.to_string().to_ascii_lowercase();
            text.contains("encrypt") || text.contains("password")
        }
    };
    if encrypted {
        E_PDF_ENCRYPTED.to_string()
    } else {
        format!("E_PDF_PARSE: 无法解析 PDF：{err}")
    }
}

fn extract_pdf_pages(input: &Path) -> Result<Vec<String>, String> {
    let bytes = std::fs::read(input)
        .map_err(|e| format!("E_READ_INPUT: 无法读取 PDF {}：{e}", input.display()))?;
    if bytes.is_empty() {
        return Err("E_PDF_PARSE: PDF 文件为空".into());
    }
    let extracted = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        pdf_extract::extract_text_from_mem_by_pages(&bytes)
    }))
    .map_err(|_| "E_PDF_PARSE: PDF 解析器异常终止（文件可能损坏）".to_string())?;
    let pages = extracted.map_err(|e| classify_pdf_extract_error(&e))?;
    Ok(pages
        .into_iter()
        .map(|page| clean_pdf_page_text(&page))
        .collect())
}

/// PDF → TXT / Markdown。纯本地文字层提取；Markdown 按页使用 `\n\n---\n\n` 分隔。
pub fn convert_pdf_file(input: &Path, output: &Path, target_format: &str) -> Result<(), String> {
    let target = normalize_target_format(target_format);
    if !matches!(target.as_str(), "txt" | "md") {
        return Err(format!(
            "E_UNSUPPORTED: PDF 输入仅支持提取为 TXT 或 Markdown，当前目标：{target_format}"
        ));
    }
    let pages = extract_pdf_pages(input)?;
    let non_empty: Vec<&str> = pages
        .iter()
        .map(String::as_str)
        .filter(|page| has_effective_text(page))
        .collect();
    if non_empty.is_empty() {
        return Err(E_PDF_NO_TEXT_LAYER.to_string());
    }
    let mut content = if target == "md" {
        non_empty.join("\n\n---\n\n")
    } else {
        non_empty.join("\n\n")
    };
    content.push('\n');
    write_output_bytes(output, content.as_bytes())
}

/* --------------------------------------------------------------------------
B. 内置转换总入口
-------------------------------------------------------------------------- */

/// 内置转换（图片 / 数据 / Markdown→HTML）：写文件到 `output`，不经过队列。
pub fn convert_builtin(
    input: &Path,
    output: &Path,
    request: &ConvertRequest,
) -> Result<(), String> {
    let from = extension_lower(input);
    let target = normalize_target_format(&request.target_format);
    let engine = engine_for_conversion(&from, &target)?;
    if engine != "builtin" {
        return Err(format!(
            "E_UNSUPPORTED: 内置引擎不支持 {from} → {target}（需要 {engine}）"
        ));
    }
    match kind_for_extension(&from) {
        "image" => convert_image_file(
            input,
            output,
            &target,
            request.quality,
            request.max_width,
            request.max_height,
        ),
        "data" => {
            let content = std::fs::read_to_string(input).map_err(|e| {
                format!(
                    "E_READ_INPUT: 无法读取输入文件 {}（需 UTF-8）：{e}",
                    input.display()
                )
            })?;
            let converted = convert_data_content(&from, &target, &content)?;
            write_output_bytes(output, converted.as_bytes())
        }
        "doc" => {
            if from == "pdf" {
                convert_pdf_file(input, output, &target)
            } else if is_markdown_ext(&from) && target == "html" {
                let content = std::fs::read_to_string(input).map_err(|e| {
                    format!(
                        "E_READ_INPUT: 无法读取输入文件 {}（需 UTF-8）：{e}",
                        input.display()
                    )
                })?;
                let html = markdown_to_html(&content);
                write_output_bytes(output, html.as_bytes())
            } else {
                Err(format!(
                    "E_UNSUPPORTED: 内置引擎仅支持 Markdown → HTML，当前 {from} → {target}"
                ))
            }
        }
        _ => Err(format!(
            "E_UNSUPPORTED: 不支持的格式转换：{from} → {target}"
        )),
    }
}

/* --------------------------------------------------------------------------
D. 命令行参数过滤 / FFmpeg / Pandoc 参数构建
-------------------------------------------------------------------------- */

fn token_has_shell_danger(token: &str) -> bool {
    token
        .chars()
        .any(|c| c.is_control() || matches!(c, '|' | '&' | ';' | '>' | '<' | '`' | '$'))
}

/// 逐行 tokenize rawConfig：支持单/双引号、行内 `#` 注释；不做 shell 展开。
/// 失败的词法（未闭合引号、非空白控制字符）整行返回空。
fn tokenize_raw_cli_line(raw_line: &str) -> Vec<String> {
    if raw_line
        .chars()
        .any(|c| c.is_control() && !c.is_whitespace())
    {
        return Vec::new();
    }
    let mut out: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut in_token = false;
    let mut chars = raw_line.chars().peekable();
    while let Some(c) = chars.next() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
                continue;
            }
            if q == '"' && c == '\\' {
                match chars.peek().copied() {
                    Some('"') | Some('\\') => {
                        cur.push(chars.next().unwrap_or_default());
                        in_token = true;
                    }
                    Some(_) => {
                        cur.push('\\');
                        in_token = true;
                    }
                    None => return Vec::new(),
                }
                continue;
            }
            cur.push(c);
            in_token = true;
        } else if c == '\'' || c == '"' {
            quote = Some(c);
            in_token = true;
        } else if c == '#' {
            break;
        } else if c.is_whitespace() {
            if in_token {
                out.push(std::mem::take(&mut cur));
                in_token = false;
            }
        } else {
            cur.push(c);
            in_token = true;
        }
    }
    if quote.is_some() {
        return Vec::new();
    }
    if in_token {
        out.push(cur);
    }
    out
}

fn raw_config_token_groups(raw: &str) -> Vec<Vec<String>> {
    let mut groups = Vec::new();
    for line in raw.lines() {
        let tokens = tokenize_raw_cli_line(line);
        if !tokens.is_empty() {
            groups.push(tokens);
        }
    }
    groups
}

fn is_ffmpeg_no_value_flag(head_lower: &str) -> bool {
    matches!(
        head_lower,
        "-hide_banner"
            | "-y"
            | "-n"
            | "-nostats"
            | "-nostdin"
            | "-vn"
            | "-an"
            | "-sn"
            | "-dn"
            | "-shortest"
            | "-re"
            | "-copyts"
            | "-start_at_zero"
            | "-ignore_unknown"
            | "-accurate_seek"
            | "-noaccurate_seek"
            | "-stats"
            | "-benchmark"
            | "-benchmark_all"
            | "-version"
            | "-h"
            | "-help"
            | "-v"
    )
}

/// 过滤 FFmpeg 用户 token：
/// - 拦截 `-i` / `-progress` / `-filter_script` / `-filter_complex_script`（含其值）；
/// - 拒绝 shell 连接符/控制字符 token；
/// - 丢弃没有被任何选项消费的裸 token（防止被 ffmpeg 当成额外输入/输出路径）。
fn filter_ffmpeg_tokens(tokens: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < tokens.len() {
        let token = &tokens[i];
        if token.is_empty() || token_has_shell_danger(token) {
            i += 1;
            continue;
        }
        if token.starts_with('-') && token != "-" {
            let head = token
                .split('=')
                .next()
                .unwrap_or(token)
                .to_ascii_lowercase();
            if matches!(
                head.as_str(),
                "-i" | "-progress" | "-filter_script" | "-filter_complex_script"
            ) {
                let has_eq = token.contains('=');
                let mut advance = 1usize;
                if !has_eq {
                    if let Some(next) = tokens.get(i + 1) {
                        if !next.starts_with('-') {
                            advance = 2;
                        }
                    }
                }
                i += advance;
                continue;
            }
            let has_eq = token.contains('=');
            let flag = is_ffmpeg_no_value_flag(&head);
            out.push(token.clone());
            i += 1;
            if !has_eq && !flag {
                if let Some(next) = tokens.get(i) {
                    if !next.starts_with('-') && !next.is_empty() && !token_has_shell_danger(next) {
                        out.push(next.clone());
                        i += 1;
                    }
                }
            }
            continue;
        }
        // 裸 token：只会作为上一选项的值在选项分支里消费；到这里说明它没有归属。
        i += 1;
    }
    out
}

fn is_pandoc_no_value_flag(head_lower: &str) -> bool {
    matches!(
        head_lower,
        "--standalone"
            | "-s"
            | "--toc"
            | "--number-sections"
            | "-n"
            | "--self-contained"
            | "--embed-resources"
            | "--sandbox"
            | "--verbose"
            | "--quiet"
            | "--fail-if-warnings"
            | "--citeproc"
            | "--ascii"
            | "--incremental"
            | "--reference-links"
            | "--chapters"
            | "--version"
            | "-v"
            | "-h"
            | "--help"
            | "--list-input-formats"
            | "--list-output-formats"
            | "--list-extensions"
            | "--list-highlight-languages"
            | "--list-highlight-styles"
    )
}

/// 过滤 Pandoc 用户 token：拦截 `-o/--output`、`-i/--input`（含其值）与危险连接符。
fn filter_pandoc_tokens(tokens: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < tokens.len() {
        let token = &tokens[i];
        if token.is_empty() || token_has_shell_danger(token) {
            i += 1;
            continue;
        }
        if token.starts_with('-') && token != "-" {
            let head = token
                .split('=')
                .next()
                .unwrap_or(token)
                .to_ascii_lowercase();
            if matches!(head.as_str(), "-o" | "--output" | "-i" | "--input") {
                let has_eq = token.contains('=');
                let mut advance = 1usize;
                if !has_eq {
                    if let Some(next) = tokens.get(i + 1) {
                        if !next.starts_with('-') {
                            advance = 2;
                        }
                    }
                }
                i += advance;
                continue;
            }
            let has_eq = token.contains('=');
            let flag = is_pandoc_no_value_flag(&head);
            out.push(token.clone());
            i += 1;
            if !has_eq && !flag {
                if let Some(next) = tokens.get(i) {
                    if !next.starts_with('-') && !next.is_empty() && !token_has_shell_danger(next) {
                        out.push(next.clone());
                        i += 1;
                    }
                }
            }
            continue;
        }
        i += 1;
    }
    out
}

fn preset_crf(preset: &str) -> (&'static str, u32) {
    match preset.trim().to_ascii_lowercase().as_str() {
        "high" => ("slow", 18),
        "fast" => ("veryfast", 28),
        _ => ("medium", 23),
    }
}

fn explicit_hw_encoder(target: &str, cfg: &FormatEngineConfig) -> Option<&'static str> {
    if target == "gif" || target == "webm" || is_audio_target(target) {
        return None;
    }
    match cfg
        .hardware_acceleration
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "nvenc" => Some("h264_nvenc"),
        "qsv" => Some("h264_qsv"),
        "amf" => Some("h264_amf"),
        _ => None,
    }
}

/// 构建 FFmpeg 真实 argv（无 argv[0]）。
///
/// 固定前缀：`-hide_banner -y -i <input> -progress pipe:1 -nostats`；
/// 之后是受管编码参数 + 过滤后的 rawConfig/extraArgs，最后是输出路径。
pub fn build_ffmpeg_args(
    input: impl AsRef<Path>,
    output: impl AsRef<Path>,
    request: &ConvertRequest,
    cfg: &FormatEngineConfig,
    advanced: &EngineAdvanced,
) -> Vec<String> {
    let input_s = os_string(input.as_ref());
    let output_s = os_string(output.as_ref());
    let target = normalize_target_format(&request.target_format);
    let preset = cfg.quality_preset.trim().to_ascii_lowercase();
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-y".into(),
        "-i".into(),
        input_s,
        "-progress".into(),
        "pipe:1".into(),
        "-nostats".into(),
    ];

    if is_audio_target(&target) {
        args.push("-vn".into());
        let codec = match target.as_str() {
            "mp3" => "libmp3lame",
            "wav" => "pcm_s16le",
            "flac" => "flac",
            "aac" => "aac",
            "ogg" => "libvorbis",
            "m4a" => "aac",
            _ => "aac",
        };
        args.push("-c:a".into());
        args.push(codec.into());
        if !matches!(target.as_str(), "wav" | "flac") {
            let kbps = request.audio_bitrate_kbps.filter(|v| *v > 0).unwrap_or(192);
            args.push("-b:a".into());
            args.push(format!("{kbps}k"));
        }
        if cfg.thread_limit > 0 {
            args.push("-threads".into());
            args.push(cfg.thread_limit.to_string());
        }
    } else if target == "gif" {
        args.push("-vf".into());
        args.push("fps=12,scale=480:-1".into());
        args.push("-an".into());
        if cfg.thread_limit > 0 {
            args.push("-threads".into());
            args.push(cfg.thread_limit.to_string());
        }
    } else {
        let explicit = explicit_hw_encoder(&target, cfg);
        if target == "webm" {
            args.push("-c:v".into());
            args.push("libvpx-vp9".into());
            let (_, crf) = preset_crf(&preset);
            args.push("-b:v".into());
            args.push("0".into());
            args.push("-crf".into());
            args.push(crf.to_string());
        } else if let Some(encoder) = explicit {
            args.push("-c:v".into());
            args.push(encoder.into());
            let kbps = request
                .video_bitrate_kbps
                .filter(|v| *v > 0)
                .unwrap_or(4000);
            args.push("-b:v".into());
            args.push(format!("{kbps}k"));
        } else {
            let (x264_preset, crf) = preset_crf(&preset);
            args.push("-c:v".into());
            args.push("libx264".into());
            args.push("-preset".into());
            args.push(x264_preset.into());
            args.push("-crf".into());
            args.push(crf.to_string());
        }
        if cfg.thread_limit > 0 {
            args.push("-threads".into());
            args.push(cfg.thread_limit.to_string());
        }
        if target == "webm" {
            args.push("-c:a".into());
            args.push("libopus".into());
        } else {
            args.push("-c:a".into());
            args.push("aac".into());
        }
    }

    for group in raw_config_token_groups(&advanced.raw_config) {
        args.extend(filter_ffmpeg_tokens(group));
    }
    let extra = crate::proxy::parse_extra_cli_args(&advanced.extra_args);
    args.extend(filter_ffmpeg_tokens(extra));
    args.push(output_s);
    args
}

fn pandoc_from_format(ext: &str) -> String {
    match ext {
        "md" | "markdown" => "gfm".into(),
        "docx" => "docx".into(),
        "html" | "htm" => "html".into(),
        "txt" => "plain".into(),
        "epub" => "epub".into(),
        other => other.to_string(),
    }
}

fn pandoc_to_format(target: &str) -> String {
    match target {
        "html" | "htm" => "html5".into(),
        "txt" => "plain".into(),
        "md" | "markdown" => "gfm".into(),
        "docx" => "docx".into(),
        "epub" => "epub".into(),
        other => other.to_string(),
    }
}

/// 构建 Pandoc 真实 argv：`input -o output -f <from> -t <to>` + 过滤后的高级参数。
///
/// PDF 输出在转换规划阶段直接返回 `E_UNSUPPORTED`，不会走到这里。
pub fn build_pandoc_args(
    input: impl AsRef<Path>,
    output: impl AsRef<Path>,
    target_format: &str,
    cfg: &FormatEngineConfig,
    advanced: &EngineAdvanced,
) -> Vec<String> {
    let _ = cfg;
    let input_path = input.as_ref();
    let from_ext = extension_lower(input_path);
    let from_fmt = pandoc_from_format(&from_ext);
    let to_fmt = pandoc_to_format(&normalize_target_format(target_format));
    let mut args: Vec<String> = vec![
        os_string(input_path),
        "-o".into(),
        os_string(output.as_ref()),
        "-f".into(),
        from_fmt,
        "-t".into(),
        to_fmt,
    ];
    for group in raw_config_token_groups(&advanced.raw_config) {
        args.extend(filter_pandoc_tokens(group));
    }
    let extra = crate::proxy::parse_extra_cli_args(&advanced.extra_args);
    args.extend(filter_pandoc_tokens(extra));
    args
}

/* --------------------------------------------------------------------------
E. FFmpeg 进度 / 时长解析（纯函数）
-------------------------------------------------------------------------- */

static FFMPEG_DURATION_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)").expect("valid ffmpeg duration regex")
});

/// 从 ffmpeg stderr 的 `Duration: HH:MM:SS.xx` 里解析总时长（秒）。
pub fn parse_ffmpeg_duration(line: &str) -> Option<f64> {
    let caps = FFMPEG_DURATION_RE.captures(line)?;
    let hours: f64 = caps.get(1)?.as_str().parse().ok()?;
    let minutes: f64 = caps.get(2)?.as_str().parse().ok()?;
    let seconds: f64 = caps.get(3)?.as_str().parse().ok()?;
    let total = hours * 3600.0 + minutes * 60.0 + seconds;
    if total.is_finite() && total > 0.0 {
        Some(total)
    } else {
        None
    }
}

fn parse_ffmpeg_clock(raw: &str) -> Option<f64> {
    let t = raw.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("n/a") {
        return None;
    }
    if t.contains(':') {
        let mut total = 0.0f64;
        let mut parts = 0usize;
        for part in t.split(':') {
            let value: f64 = part.trim().parse().ok()?;
            total = total * 60.0 + value;
            parts += 1;
        }
        if parts >= 2 && total.is_finite() {
            Some(total)
        } else {
            None
        }
    } else {
        t.parse::<f64>().ok().filter(|v| v.is_finite())
    }
}

/// 解析一行（或由多行拼成的进度块）FFmpeg `-progress` 输出，返回进度快照。
///
/// - `out_time_us=` / `out_time_ms=` 都按**微秒**处理（ffmpeg 的 out_time_ms 实际是微秒）；
/// - `out_time=HH:MM:SS.ffffff` 作为兼容补充；
/// - `speed=1.23x` 写入 `speed`，与时间、总时长一起计算 `eta_sec`；
/// - `progress=end` → `percent=100`、`eta_sec=Some(0)`；单独的 `progress=continue` 返回 None；
/// - 只含 speed 的单行返回 percent=0、speed=该值、eta=None（调用方合并时保留旧百分比）。
pub fn parse_ffmpeg_progress_line(line: &str, duration_secs: f64) -> Option<FfmpegProgress> {
    let mut time_secs: Option<f64> = None;
    let mut speed: Option<f64> = None;
    let mut reached_end = false;
    let mut recognized = false;
    for raw_line in line.lines() {
        for token in raw_line.split_whitespace() {
            let Some((key, value)) = token.split_once('=') else {
                continue;
            };
            let key = key.trim().to_ascii_lowercase();
            let value = value.trim();
            match key.as_str() {
                "out_time_us" | "out_time_ms" => {
                    if let Ok(us) = value.parse::<f64>() {
                        if us.is_finite() && us >= 0.0 {
                            time_secs = Some(us / 1_000_000.0);
                            recognized = true;
                        }
                    }
                }
                "out_time" => {
                    if let Some(secs) = parse_ffmpeg_clock(value) {
                        time_secs = Some(secs);
                        recognized = true;
                    }
                }
                "speed" => {
                    let trimmed = value.trim_end_matches(['x', 'X']).trim();
                    if let Ok(sp) = trimmed.parse::<f64>() {
                        if sp.is_finite() && sp >= 0.0 {
                            speed = Some(sp);
                            recognized = true;
                        }
                    }
                }
                "progress" => {
                    if value.eq_ignore_ascii_case("end") {
                        reached_end = true;
                        recognized = true;
                    }
                }
                _ => {}
            }
        }
    }
    if !recognized {
        return None;
    }
    let duration_ok = duration_secs.is_finite() && duration_secs > 0.0;
    let mut percent = match time_secs {
        Some(t) if duration_ok => ((t / duration_secs) * 100.0).clamp(0.0, 100.0),
        _ => 0.0,
    };
    let mut eta_sec: Option<u64> = None;
    if let (Some(t), Some(sp)) = (time_secs, speed) {
        if duration_ok && sp > 0.0 {
            let remaining = (duration_secs - t).max(0.0);
            eta_sec = Some((remaining / sp).ceil() as u64);
        }
    }
    if reached_end {
        percent = 100.0;
        eta_sec = Some(0);
    }
    Some(FfmpegProgress {
        percent,
        speed: speed.unwrap_or(0.0),
        eta_sec,
    })
}

/* --------------------------------------------------------------------------
F. 输出路径 / 冲突策略
-------------------------------------------------------------------------- */

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConflictResolution {
    Use(PathBuf),
    Rename(PathBuf),
    Overwrite(PathBuf),
    Skip(PathBuf),
}

/// 冲突策略规范化为 `rename` / `overwrite` / `skip`；缺省/未知策略回退 `rename`。
pub fn normalize_conflict_policy(policy: Option<&str>) -> &'static str {
    match policy.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "overwrite" => "overwrite",
        "skip" => "skip",
        _ => "rename",
    }
}

/// 生成 `stem (1).ext`、`stem (2).ext` 中第一个磁盘上尚不存在的路径。
pub fn next_rename_path(final_path: &Path) -> PathBuf {
    let parent = final_path.parent().unwrap_or_else(|| Path::new(""));
    let stem = final_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "output".into());
    let ext = final_path
        .extension()
        .map(|e| e.to_string_lossy().into_owned());
    for index in 1..=9999u32 {
        let name = match &ext {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        let candidate = parent.join(name);
        if !candidate.exists() {
            return candidate;
        }
    }
    parent.join(match &ext {
        Some(ext) => format!("{stem} (9999).{ext}"),
        None => format!("{stem} (9999)"),
    })
}

fn next_rename_available(final_path: &Path, reserved: &HashSet<String>) -> PathBuf {
    let parent = final_path.parent().unwrap_or_else(|| Path::new(""));
    let stem = final_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "output".into());
    let ext = final_path
        .extension()
        .map(|e| e.to_string_lossy().into_owned());
    for index in 1..=9999u32 {
        let name = match &ext {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        let candidate = parent.join(name);
        if !candidate.exists() && !reserved.contains(&path_key(&candidate)) {
            return candidate;
        }
    }
    parent.join(match &ext {
        Some(ext) => format!("{stem} (9999).{ext}"),
        None => format!("{stem} (9999)"),
    })
}

/// 纯文件系统冲突决策（测试用与执行前参考）：
/// 不存在 → `Use`；存在时按 skip/overwrite/rename 返回对应结果。
pub fn plan_conflict_path(final_path: &Path, policy: &str) -> ConflictResolution {
    if !final_path.exists() {
        return ConflictResolution::Use(final_path.to_path_buf());
    }
    match normalize_conflict_policy(Some(policy)) {
        "skip" => ConflictResolution::Skip(final_path.to_path_buf()),
        "overwrite" => ConflictResolution::Overwrite(final_path.to_path_buf()),
        _ => ConflictResolution::Rename(next_rename_path(final_path)),
    }
}

/// 计算最终输出路径（不含冲突处理）：
/// same_source=true → 源目录；否则 request.output_dir → moduleDirs.converterOutput。
pub fn output_path_for(
    source: &Path,
    target_format: &str,
    request: &ConvertRequest,
    config: &AppConfig,
) -> Result<PathBuf, String> {
    let canonical_target = normalize_target_format(target_format);
    let dir: PathBuf = if request.same_source.unwrap_or(false) {
        source
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."))
    } else if let Some(dir) = request
        .output_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        PathBuf::from(dir)
    } else {
        let configured = config.module_dirs.converter_output.trim();
        if configured.is_empty() {
            return Err("E_OUTPUT_DIR: 未配置转换输出目录".into());
        }
        PathBuf::from(configured)
    };
    let stem = source
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "output".into());
    Ok(dir.join(format!("{stem}.{canonical_target}")))
}

/* --------------------------------------------------------------------------
G. 引擎探测 / 插件门控
-------------------------------------------------------------------------- */

pub fn plugin_allows_converter(config: &AppConfig) -> Result<(), String> {
    let enabled = config
        .plugin_states
        .get(CONVERTER_PLUGIN_ID)
        .map(|state| state.enabled)
        .unwrap_or(true);
    if enabled {
        Ok(())
    } else {
        Err(format!(
            "E_PLUGIN_DISABLED: 插件 {CONVERTER_PLUGIN_ID} 已禁用，请到插件中心启用后再试"
        ))
    }
}

/// 缺引擎错误文案（ffmpeg / pandoc 精确文案；其他引擎给出通用 E_ENGINE_MISSING）。
pub fn missing_engine_error(engine: &str) -> String {
    match engine {
        "ffmpeg" => {
            "E_ENGINE_MISSING: ffmpeg 未安装，请到组件管理下载 FFmpeg（组件 ID: ffmpeg）".into()
        }
        "pandoc" => {
            "E_ENGINE_MISSING: pandoc 未安装，请到组件管理下载 Pandoc（组件 ID: pandoc）".into()
        }
        other => format!("E_ENGINE_MISSING: {other} 未安装，请到组件管理下载（组件 ID: {other}）"),
    }
}

/// 通过 components::resolve_component_binary 定位重型引擎；缺失返回 E_ENGINE_MISSING。
pub fn require_engine_binary(engine: &str, config: &AppConfig) -> Result<PathBuf, String> {
    let resolved = crate::components::resolve_component_binary(engine, config);
    if resolved.installed {
        if let Some(path) = resolved.path {
            if !path.trim().is_empty() {
                return Ok(PathBuf::from(path));
            }
        }
    }
    Err(missing_engine_error(engine))
}

/// 组装引擎状态（只读快照；不启动任何常驻进程）。
pub fn engine_status_for_config(config: &AppConfig) -> ConverterEngineStatus {
    let plugin_enabled = plugin_allows_converter(config).is_ok();
    let ffmpeg = crate::components::resolve_component_binary("ffmpeg", config);
    let pandoc = crate::components::resolve_component_binary("pandoc", config);
    let ffmpeg_available = ffmpeg.installed
        && ffmpeg
            .path
            .as_deref()
            .map(|p| !p.trim().is_empty())
            .unwrap_or(false);
    let pandoc_available = pandoc.installed
        && pandoc
            .path
            .as_deref()
            .map(|p| !p.trim().is_empty())
            .unwrap_or(false);
    let ffmpeg_path = if ffmpeg_available {
        ffmpeg.path.clone()
    } else {
        None
    };
    let ffmpeg_version = if ffmpeg_available {
        ffmpeg.version.clone()
    } else {
        None
    };
    let pandoc_path = if pandoc_available {
        pandoc.path.clone()
    } else {
        None
    };
    let pandoc_version = if pandoc_available {
        pandoc.version.clone()
    } else {
        None
    };
    let mut parts: Vec<String> = Vec::new();
    if !plugin_enabled {
        parts.push("插件 useful.file-converter 已禁用，请到插件中心启用".into());
    }
    if let (true, Some(path)) = (ffmpeg_available, ffmpeg_path.as_deref()) {
        let ver = ffmpeg_version.as_deref().unwrap_or("未知版本");
        parts.push(format!("FFmpeg {ver} 已就绪（{path}）"));
    } else {
        parts.push(
            "未检测到 FFmpeg：音视频转换不可用，请到组件管理下载 FFmpeg（组件 ID: ffmpeg）".into(),
        );
    }
    if let (true, Some(path)) = (pandoc_available, pandoc_path.as_deref()) {
        let ver = pandoc_version.as_deref().unwrap_or("未知版本");
        parts.push(format!("Pandoc {ver} 已就绪（{path}）"));
    } else {
        parts.push(
            "未检测到 Pandoc：文档转换不可用，请到组件管理下载 Pandoc（组件 ID: pandoc）".into(),
        );
    }
    if plugin_enabled {
        parts.push("图片与结构化数据转换由内置引擎提供（零外部依赖）".into());
    }
    ConverterEngineStatus {
        plugin_enabled,
        ffmpeg_available,
        ffmpeg_path,
        ffmpeg_version,
        pandoc_available,
        pandoc_path,
        pandoc_version,
        message: parts.join("；"),
    }
}

/* --------------------------------------------------------------------------
H. 队列 / 状态 / 事件
-------------------------------------------------------------------------- */

#[derive(Default)]
struct ConverterQueue {
    tasks: Vec<ConvertTask>,
    requests: HashMap<String, ConvertRequest>,
    cancels: HashMap<String, watch::Sender<bool>>,
    summary_notified: bool,
}

static CONVERTER_QUEUE: OnceLock<Mutex<ConverterQueue>> = OnceLock::new();
static LAST_APP: OnceLock<AppHandle> = OnceLock::new();

fn queue_lock() -> MutexGuard<'static, ConverterQueue> {
    CONVERTER_QUEUE
        .get_or_init(|| Mutex::new(ConverterQueue::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

fn remember_app(app: &AppHandle) {
    let _ = LAST_APP.set(app.clone());
}

fn queue_snapshot() -> Vec<ConvertTask> {
    queue_lock().tasks.clone()
}

fn is_terminal_status(status: &str) -> bool {
    matches!(
        status,
        STATUS_DONE | STATUS_FAILED | STATUS_CANCELLED | STATUS_SKIPPED
    )
}

fn is_active_status(status: &str) -> bool {
    matches!(status, STATUS_PENDING | STATUS_CONVERTING)
}

fn emit_task(app: &AppHandle, task: &ConvertTask) {
    let _ = app.emit(CONVERTER_TASK_EVENT, task);
}

fn emit_queue(app: &AppHandle, snapshot: &[ConvertTask]) {
    let _ = app.emit(CONVERTER_QUEUE_EVENT, snapshot.to_vec());
}

fn log_batch_summary(app: &AppHandle, snapshot: &[ConvertTask]) {
    let total = snapshot.len();
    let count = |status: &str| snapshot.iter().filter(|t| t.status == status).count();
    let (done, failed, cancelled, skipped) = (
        count(STATUS_DONE),
        count(STATUS_FAILED),
        count(STATUS_CANCELLED),
        count(STATUS_SKIPPED),
    );
    let level = if failed > 0 {
        "ERROR"
    } else if cancelled > 0 {
        "WARN"
    } else {
        "INFO"
    };
    crate::logger::log_with_app(
        app,
        level,
        "converter",
        &format!(
            "转换队列全部结束 · 共 {total} 个 · 完成 {done} · 失败 {failed} · 已取消 {cancelled} · 已跳过 {skipped}"
        ),
    );
}

/// 全部任务进入终态时返回 true 且只生效一次。
fn claim_batch_summary() -> Option<Vec<ConvertTask>> {
    let mut guard = queue_lock();
    if guard.tasks.is_empty()
        || guard.tasks.iter().any(|t| is_active_status(&t.status))
        || guard.summary_notified
    {
        return None;
    }
    guard.summary_notified = true;
    Some(guard.tasks.clone())
}

fn maybe_batch_finished(app: &AppHandle) {
    if let Some(snapshot) = claim_batch_summary() {
        emit_queue(app, &snapshot);
        log_batch_summary(app, &snapshot);
    }
}

fn apply_ffmpeg_progress(task_id: &str, progress: &FfmpegProgress) -> Option<ConvertTask> {
    let mut guard = queue_lock();
    let task = guard
        .tasks
        .iter_mut()
        .find(|t| t.id == task_id && t.status == STATUS_CONVERTING)?;
    task.progress = progress.percent.clamp(0.0, 100.0);
    task.speed = if progress.speed.is_finite() {
        progress.speed.max(0.0)
    } else {
        0.0
    };
    task.speed_text = if task.speed > 0.0 {
        format!("{:.2}x", task.speed)
    } else {
        "—".into()
    };
    task.eta_sec = progress.eta_sec;
    Some(task.clone())
}

fn update_converting_task<F>(task_id: &str, f: F) -> Option<ConvertTask>
where
    F: FnOnce(&mut ConvertTask),
{
    let mut guard = queue_lock();
    let task = guard
        .tasks
        .iter_mut()
        .find(|t| t.id == task_id && t.status == STATUS_CONVERTING)?;
    f(task);
    Some(task.clone())
}

/* --------------------------------------------------------------------------
I. 入队 / 启动 / 取消 / 队列命令
-------------------------------------------------------------------------- */

fn build_pending_task(prepared: &PreparedRequest, now: u64) -> ConvertTask {
    let skipped = prepared.skip;
    ConvertTask {
        id: format!("convert-{}", uuid::Uuid::new_v4().simple()),
        source_path: prepared.source_string.clone(),
        output_path: Some(os_string(&prepared.planned_output)),
        file_name: prepared.file_name.clone(),
        kind: prepared.kind.to_string(),
        from_format: prepared.from_format.clone(),
        target_format: prepared.target.clone(),
        status: if skipped {
            STATUS_SKIPPED.to_string()
        } else {
            STATUS_PENDING.to_string()
        },
        progress: 0.0,
        speed: 0.0,
        speed_text: String::new(),
        eta_sec: None,
        error: None,
        message: if skipped {
            Some(skipped_message("目标文件已存在"))
        } else {
            None
        },
        created_at_ms: now,
        started_at_ms: None,
        finished_at_ms: if skipped { Some(now) } else { None },
        size_bytes: prepared.size_bytes,
        output_size_bytes: None,
        engine: prepared.engine.to_string(),
    }
}

struct PreparedRequest {
    request: ConvertRequest,
    source_string: String,
    file_name: String,
    from_format: String,
    kind: &'static str,
    target: String,
    engine: &'static str,
    planned_output: PathBuf,
    skip: bool,
    size_bytes: u64,
}

fn skipped_message(detail: &str) -> String {
    format!("E_SKIPPED: {detail}，已跳过")
}

fn validate_source_file(
    input_path: &str,
) -> Result<(PathBuf, String, String, String, String, u64), String> {
    let trimmed = input_path.trim();
    if trimmed.is_empty() {
        return Err("E_INPUT_NOT_FOUND: 输入文件为空".into());
    }
    let source = PathBuf::from(trimmed);
    let metadata = match std::fs::metadata(&source) {
        Ok(meta) if meta.is_file() => meta,
        _ => {
            return Err(format!("E_INPUT_NOT_FOUND: 输入文件不存在：{trimmed}"));
        }
    };
    let file_name = source
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| trimmed.to_string());
    let ext = extension_lower(&source);
    let kind = kind_for_extension(&ext).to_string();
    Ok((
        source,
        trimmed.to_string(),
        file_name,
        ext,
        kind,
        metadata.len(),
    ))
}

fn reserved_output_keys(guard: &ConverterQueue) -> HashSet<String> {
    guard
        .tasks
        .iter()
        .filter(|t| is_active_status(&t.status))
        .filter_map(|t| t.output_path.as_deref())
        .map(|p| path_key(Path::new(p)))
        .collect()
}

/// 入队前校验并规划输出（不修改队列）。返回 (准备项, 需要的重型引擎集合)。
fn prepare_requests(
    config: &AppConfig,
    requests: Vec<ConvertRequest>,
) -> Result<Vec<PreparedRequest>, String> {
    let mut reserved = reserved_output_keys(&queue_lock());
    let mut prepared: Vec<PreparedRequest> = Vec::with_capacity(requests.len());
    for request in requests {
        let (source, source_string, file_name, from_format, kind, size_bytes) =
            validate_source_file(&request.input_path)?;
        let target = normalize_target_format(&request.target_format);
        let engine = engine_for_conversion(&from_format, &target)?;
        let planned_output = output_path_for(&source, &target, &request, config)?;
        let policy = normalize_conflict_policy(request.conflict_policy.as_deref());
        let final_key = path_key(&planned_output);
        let occupied = planned_output.exists() || reserved.contains(&final_key);
        let mut skip = false;
        let planned = if occupied {
            match policy {
                "skip" => {
                    skip = true;
                    planned_output.clone()
                }
                "overwrite" => {
                    if final_key == path_key(&source) {
                        return Err("E_OUTPUT_SAME_AS_SOURCE: 覆盖模式会破坏源文件，请更换输出目录或目标格式".into());
                    }
                    planned_output.clone()
                }
                _ => next_rename_available(&planned_output, &reserved),
            }
        } else {
            planned_output.clone()
        };
        if let Some(parent) = planned.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| {
                    format!("E_OUTPUT_DIR: 无法创建输出目录 {}：{e}", parent.display())
                })?;
            }
        }
        reserved.insert(path_key(&planned));
        prepared.push(PreparedRequest {
            request,
            source_string,
            file_name,
            from_format,
            kind: match kind.as_str() {
                "image" => "image",
                "audio" => "audio",
                "video" => "video",
                "doc" => "doc",
                _ => "data",
            },
            target,
            engine,
            planned_output: planned,
            skip,
            size_bytes,
        });
    }
    Ok(prepared)
}

#[tauri::command]
pub fn converter_probe_paths(paths: Vec<String>) -> Vec<ConverterFileInfo> {
    let mut out = Vec::new();
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = PathBuf::from(trimmed);
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let ext = extension_lower(&path);
        let kind = kind_for_extension(&ext);
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| trimmed.to_string());
        let targets = allowed_targets_for_extension(&ext);
        let suggested_targets = if targets.is_empty() {
            suggested_targets_for_kind(kind)
        } else {
            targets
                .iter()
                .map(|token| display_target_label(token))
                .collect()
        };
        out.push(ConverterFileInfo {
            path: trimmed.to_string(),
            name,
            ext: ext.clone(),
            kind: kind.to_string(),
            size_bytes: meta.len(),
            suggested_targets,
        });
    }
    out
}

#[tauri::command]
pub fn converter_get_formats() -> serde_json::Value {
    let mut formats = serde_json::Map::new();
    for ext in SUPPORTED_INPUT_EXTENSIONS {
        formats.insert(
            (*ext).to_string(),
            serde_json::json!(allowed_targets_for_extension(ext)),
        );
    }
    serde_json::Value::Object(formats)
}

#[tauri::command]
pub fn converter_get_engine_status(state: State<'_, AppState>) -> ConverterEngineStatus {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    engine_status_for_config(&config)
}

#[tauri::command]
pub fn converter_enqueue(
    app: AppHandle,
    state: State<'_, AppState>,
    requests: Vec<ConvertRequest>,
) -> Result<Vec<ConvertTask>, String> {
    remember_app(&app);
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    plugin_allows_converter(&config)?;
    if requests.is_empty() {
        return Ok(queue_snapshot());
    }
    let prepared = prepare_requests(&config, requests)?;
    let need_ffmpeg = prepared.iter().any(|p| p.engine == "ffmpeg");
    let need_pandoc = prepared.iter().any(|p| p.engine == "pandoc");
    if need_ffmpeg {
        require_engine_binary("ffmpeg", &config)?;
    }
    if need_pandoc {
        require_engine_binary("pandoc", &config)?;
    }

    let now = now_ms();
    let mut added: Vec<ConvertTask> = Vec::with_capacity(prepared.len());
    let snapshot;
    {
        let mut guard = queue_lock();
        guard.summary_notified = false;
        for item in prepared {
            let task = build_pending_task(&item, now);
            if !item.skip {
                guard.requests.insert(task.id.clone(), item.request);
            }
            guard.tasks.push(task.clone());
            added.push(task);
        }
        snapshot = guard.tasks.clone();
    }
    for task in &added {
        emit_task(&app, task);
    }
    emit_queue(&app, &snapshot);
    crate::logger::log_with_app(
        &app,
        "INFO",
        "converter",
        &format!("已加入 {} 个转换任务", added.len()),
    );
    if let Some(done_snapshot) = claim_batch_summary() {
        log_batch_summary(&app, &done_snapshot);
    }
    Ok(snapshot)
}

#[tauri::command]
pub fn converter_start(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<ConvertTask>, String> {
    remember_app(&app);
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    plugin_allows_converter(&config)?;

    let pending_ids: Vec<String> = queue_lock()
        .tasks
        .iter()
        .filter(|t| t.status == STATUS_PENDING)
        .map(|t| t.id.clone())
        .collect();
    if pending_ids.is_empty() {
        return Ok(queue_snapshot());
    }

    let need_ffmpeg = queue_lock()
        .tasks
        .iter()
        .any(|t| t.status == STATUS_PENDING && t.engine == "ffmpeg");
    let need_pandoc = queue_lock()
        .tasks
        .iter()
        .any(|t| t.status == STATUS_PENDING && t.engine == "pandoc");
    let ffmpeg_bin: Option<Result<PathBuf, String>> = if need_ffmpeg {
        Some(require_engine_binary("ffmpeg", &config))
    } else {
        None
    };
    let pandoc_bin: Option<Result<PathBuf, String>> = if need_pandoc {
        Some(require_engine_binary("pandoc", &config))
    } else {
        None
    };

    struct Started {
        id: String,
        request: ConvertRequest,
        cancel_rx: watch::Receiver<bool>,
    }
    let now = now_ms();
    let mut started: Vec<Started> = Vec::new();
    let mut failed_plan: Vec<ConvertTask> = Vec::new();
    let snapshot;
    {
        let mut guard = queue_lock();
        guard.summary_notified = false;
        for id in pending_ids {
            let Some(index) = guard.tasks.iter().position(|t| t.id == id) else {
                continue;
            };
            if guard.tasks[index].status != STATUS_PENDING {
                continue;
            }
            let Some(request) = guard.requests.get(&id).cloned() else {
                let task = &mut guard.tasks[index];
                task.status = STATUS_FAILED.into();
                task.error = Some("E_TASK_PLAN_MISSING: 转换参数丢失，请重新加入队列".into());
                task.message = Some("转换参数丢失".into());
                task.finished_at_ms = Some(now);
                failed_plan.push(task.clone());
                continue;
            };
            let (tx, rx) = watch::channel(false);
            guard.cancels.insert(id.clone(), tx);
            let task = &mut guard.tasks[index];
            task.status = STATUS_CONVERTING.into();
            task.started_at_ms = Some(now);
            task.error = None;
            task.speed = 0.0;
            task.speed_text.clear();
            task.eta_sec = None;
            task.message = Some("正在转换…".into());
            task.progress = if task.engine == "pandoc" { 50.0 } else { 0.0 };
            started.push(Started {
                id: id.clone(),
                request,
                cancel_rx: rx,
            });
        }
        snapshot = guard.tasks.clone();
    }
    for task in &failed_plan {
        emit_task(&app, task);
    }
    let mut to_emit: Vec<ConvertTask> = Vec::new();
    for entry in &started {
        if let Some(task) = queue_lock().tasks.iter().find(|t| t.id == entry.id) {
            to_emit.push(task.clone());
        }
    }
    for task in &to_emit {
        emit_task(&app, task);
    }
    for entry in started {
        let app_child = app.clone();
        let config_child = config.clone();
        let ffmpeg_child = ffmpeg_bin.clone();
        let pandoc_child = pandoc_bin.clone();
        tauri::async_runtime::spawn(async move {
            run_converter_task(
                app_child,
                entry.id,
                config_child,
                entry.request,
                ffmpeg_child,
                pandoc_child,
                entry.cancel_rx,
            )
            .await;
        });
    }
    Ok(snapshot)
}

struct CancelOutcome {
    snapshot: Vec<ConvertTask>,
    changed_tasks: Vec<ConvertTask>,
    affected: usize,
}

fn cancel_in_queue(task_id: Option<&str>) -> CancelOutcome {
    let now = now_ms();
    let mut guard = queue_lock();
    let mut changed_tasks: Vec<ConvertTask> = Vec::new();
    let mut affected = 0usize;
    if let Some(id) = task_id {
        if let Some(index) = guard.tasks.iter().position(|t| t.id == id) {
            match guard.tasks[index].status.as_str() {
                STATUS_PENDING => {
                    let task = &mut guard.tasks[index];
                    task.status = STATUS_CANCELLED.into();
                    task.finished_at_ms = Some(now);
                    task.message = Some("已取消".into());
                    task.error = None;
                    task.speed = 0.0;
                    task.speed_text.clear();
                    task.eta_sec = None;
                    changed_tasks.push(task.clone());
                    guard.requests.remove(id);
                    affected = 1;
                }
                STATUS_CONVERTING => {
                    if let Some(tx) = guard.cancels.get(id) {
                        let _ = tx.send(true);
                        affected = 1;
                    } else {
                        let task = &mut guard.tasks[index];
                        task.status = STATUS_CANCELLED.into();
                        task.finished_at_ms = Some(now);
                        task.message = Some("已取消".into());
                        changed_tasks.push(task.clone());
                        guard.requests.remove(id);
                        affected = 1;
                    }
                }
                _ => {}
            }
        }
    } else {
        let mut pending_cancel_ids: Vec<String> = Vec::new();
        for index in 0..guard.tasks.len() {
            match guard.tasks[index].status.as_str() {
                STATUS_PENDING => {
                    let task = &mut guard.tasks[index];
                    task.status = STATUS_CANCELLED.into();
                    task.finished_at_ms = Some(now);
                    task.message = Some("已取消".into());
                    task.error = None;
                    task.speed = 0.0;
                    task.speed_text.clear();
                    task.eta_sec = None;
                    changed_tasks.push(task.clone());
                    pending_cancel_ids.push(task.id.clone());
                    affected += 1;
                }
                STATUS_CONVERTING => {
                    let id = guard.tasks[index].id.clone();
                    if let Some(tx) = guard.cancels.get(&id) {
                        let _ = tx.send(true);
                        affected += 1;
                    } else {
                        let task = &mut guard.tasks[index];
                        task.status = STATUS_CANCELLED.into();
                        task.finished_at_ms = Some(now);
                        task.message = Some("已取消".into());
                        changed_tasks.push(task.clone());
                        pending_cancel_ids.push(id);
                        affected += 1;
                    }
                }
                _ => {}
            }
        }
        for id in pending_cancel_ids {
            guard.requests.remove(&id);
        }
    }
    CancelOutcome {
        snapshot: guard.tasks.clone(),
        changed_tasks,
        affected,
    }
}

#[tauri::command]
pub fn converter_cancel(
    app: AppHandle,
    task_id: Option<String>,
) -> Result<Vec<ConvertTask>, String> {
    remember_app(&app);
    let outcome = cancel_in_queue(task_id.as_deref());
    for task in &outcome.changed_tasks {
        emit_task(&app, task);
    }
    emit_queue(&app, &outcome.snapshot);
    Ok(outcome.snapshot)
}

#[tauri::command]
pub fn converter_get_queue() -> Vec<ConvertTask> {
    queue_snapshot()
}

#[tauri::command]
pub fn converter_clear_finished(app: AppHandle) -> Vec<ConvertTask> {
    remember_app(&app);
    let snapshot;
    let removed: usize;
    {
        let mut guard = queue_lock();
        let before = guard.tasks.len();
        let removed_ids: Vec<String> = guard
            .tasks
            .iter()
            .filter(|t| is_terminal_status(&t.status))
            .map(|t| t.id.clone())
            .collect();
        guard.tasks.retain(|t| !is_terminal_status(&t.status));
        for id in &removed_ids {
            guard.requests.remove(id);
            guard.cancels.remove(id);
        }
        removed = before - guard.tasks.len();
        if guard.tasks.is_empty() {
            guard.summary_notified = false;
        }
        snapshot = guard.tasks.clone();
    }
    if removed > 0 {
        emit_queue(&app, &snapshot);
    }
    snapshot
}

#[tauri::command]
pub fn converter_remove_task(app: AppHandle, task_id: String) -> Result<Vec<ConvertTask>, String> {
    remember_app(&app);
    let snapshot;
    {
        let mut guard = queue_lock();
        let Some(index) = guard.tasks.iter().position(|t| t.id == task_id) else {
            return Err(format!("E_TASK_NOT_FOUND: 未找到转换任务：{task_id}"));
        };
        if guard.tasks[index].status == STATUS_CONVERTING {
            return Err(format!(
                "E_TASK_ACTIVE: 任务正在转换中，无法移除：{task_id}"
            ));
        }
        let removed = guard.tasks.remove(index);
        guard.requests.remove(&removed.id);
        guard.cancels.remove(&removed.id);
        snapshot = guard.tasks.clone();
    }
    emit_queue(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn converter_open_output(
    state: State<'_, AppState>,
    task_id: Option<String>,
) -> Result<bool, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let dir: PathBuf = if let Some(id) = task_id.as_deref() {
        let guard = queue_lock();
        let Some(task) = guard.tasks.iter().find(|t| t.id == id) else {
            return Err(format!("E_NOT_FOUND: 未找到转换任务：{id}"));
        };
        if let Some(output) = task.output_path.as_deref() {
            let out_path = PathBuf::from(output);
            out_path.parent().map(Path::to_path_buf).unwrap_or(out_path)
        } else {
            let configured = config.module_dirs.converter_output.trim();
            if configured.is_empty() {
                return Err("E_NOT_FOUND: 任务尚未产生输出目录".into());
            }
            PathBuf::from(configured)
        }
    } else {
        let configured = config.module_dirs.converter_output.trim();
        if configured.is_empty() {
            return Err("E_NOT_FOUND: 未配置转换输出目录".into());
        }
        PathBuf::from(configured)
    };
    if !dir.is_dir() {
        return Err(format!("E_NOT_FOUND: 输出目录不存在：{}", dir.display()));
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("E_OPEN_FAILED: 无法打开输出目录 {}：{e}", dir.display()))?;
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        Err("E_UNSUPPORTED: converter_open_output 仅支持 Windows".into())
    }
}

/// 配置变更回调：插件禁用时取消全部等待/进行中任务，返回受影响任务数。
/// 调用方应在释放 config 锁之后调用。
pub fn on_config_changed(config: &AppConfig) -> usize {
    if plugin_allows_converter(config).is_err() {
        crate::logger::log_warn(
            "converter",
            "useful.file-converter 已禁用 → 取消全部转换队列任务",
        );
        let outcome = cancel_in_queue(None);
        if let Some(app) = LAST_APP.get() {
            for task in &outcome.changed_tasks {
                emit_task(app, task);
            }
            emit_queue(app, &outcome.snapshot);
        }
        outcome.affected
    } else {
        0
    }
}

/* --------------------------------------------------------------------------
J. 真实执行（内置 / FFmpeg / Pandoc）
-------------------------------------------------------------------------- */

enum TaskCompletion {
    Done {
        output_path: PathBuf,
        output_size: u64,
        message: Option<String>,
    },
    Skipped {
        output_path: PathBuf,
        message: String,
    },
    Failed {
        error: String,
        message: String,
    },
    Cancelled,
}

enum PreparedOutput {
    Run(PathBuf),
    Skip(PathBuf),
}

fn update_task_output_path(task_id: &str, path: &Path) {
    let mut guard = queue_lock();
    if let Some(task) = guard.tasks.iter_mut().find(|t| t.id == task_id) {
        task.output_path = Some(os_string(path));
    }
}

/// 执行前重新核对冲突策略（处理入队后磁盘变化；overwrite 在此删除旧目标）。
fn prepare_execution_output(
    task_id: &str,
    source: &Path,
    planned: &Path,
    request: &ConvertRequest,
) -> Result<PreparedOutput, String> {
    let policy = normalize_conflict_policy(request.conflict_policy.as_deref());
    if let Some(parent) = planned.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("E_OUTPUT_DIR: 无法创建输出目录 {}：{e}", parent.display()))?;
        }
    }
    if !planned.exists() {
        return Ok(PreparedOutput::Run(planned.to_path_buf()));
    }
    match policy {
        "skip" => Ok(PreparedOutput::Skip(planned.to_path_buf())),
        "overwrite" => {
            if path_key(planned) == path_key(source) {
                return Err(
                    "E_OUTPUT_SAME_AS_SOURCE: 覆盖模式会破坏源文件，请更换输出目录或目标格式"
                        .into(),
                );
            }
            std::fs::remove_file(planned).map_err(|e| {
                format!("E_OVERWRITE: 无法删除已存在目标 {}：{e}", planned.display())
            })?;
            Ok(PreparedOutput::Run(planned.to_path_buf()))
        }
        _ => {
            let reserved: HashSet<String> = {
                let guard = queue_lock();
                guard
                    .tasks
                    .iter()
                    .filter(|t| t.id != task_id && is_active_status(&t.status))
                    .filter_map(|t| t.output_path.as_deref())
                    .map(|p| path_key(Path::new(p)))
                    .collect()
            };
            let new_path = next_rename_available(planned, &reserved);
            update_task_output_path(task_id, &new_path);
            Ok(PreparedOutput::Run(new_path))
        }
    }
}

fn failed_prepare(error: String) -> TaskCompletion {
    let message = if error.starts_with("E_OUTPUT_SAME_AS_SOURCE") {
        "输出路径与源文件相同"
    } else if error.starts_with("E_OVERWRITE") {
        "无法覆盖已存在的目标文件"
    } else {
        "无法准备输出文件"
    };
    TaskCompletion::Failed {
        error,
        message: message.into(),
    }
}

fn failed_missing_engine(engine: &str, error: String) -> TaskCompletion {
    let message = if engine == "ffmpeg" {
        "缺少 FFmpeg 引擎"
    } else {
        "缺少 Pandoc 引擎"
    };
    TaskCompletion::Failed {
        error,
        message: message.into(),
    }
}

async fn run_builtin_worker(
    task_id: &str,
    task: &ConvertTask,
    request: &ConvertRequest,
    cancel_rx: &mut watch::Receiver<bool>,
) -> TaskCompletion {
    let source = PathBuf::from(&task.source_path);
    let Some(planned_str) = task.output_path.as_deref() else {
        return TaskCompletion::Failed {
            error: "E_OUTPUT_PATH_MISSING: 任务缺少输出路径".into(),
            message: "缺少输出路径".into(),
        };
    };
    let planned = PathBuf::from(planned_str);
    let output = match prepare_execution_output(task_id, &source, &planned, request) {
        Ok(PreparedOutput::Run(path)) => path,
        Ok(PreparedOutput::Skip(path)) => {
            return TaskCompletion::Skipped {
                output_path: path,
                message: skipped_message("目标文件已存在"),
            }
        }
        Err(error) => return failed_prepare(error),
    };
    if *cancel_rx.borrow() {
        return TaskCompletion::Cancelled;
    }
    let input = source.clone();
    let out = output.clone();
    let req = request.clone();
    let join = tokio::task::spawn_blocking(move || convert_builtin(&input, &out, &req));
    let result = match join.await {
        Ok(result) => result,
        Err(e) => Err(format!("E_CONVERT_TASK: 内置转换任务异常终止：{e}")),
    };
    if *cancel_rx.borrow() {
        if path_key(&output) != path_key(&source) {
            let _ = tokio::fs::remove_file(&output).await;
        }
        return TaskCompletion::Cancelled;
    }
    match result {
        Ok(()) => {
            let size = std::fs::metadata(&output).map(|m| m.len()).unwrap_or(0);
            TaskCompletion::Done {
                output_path: output,
                output_size: size,
                message: Some("转换完成".into()),
            }
        }
        Err(error) => {
            if path_key(&output) != path_key(&source) {
                let _ = tokio::fs::remove_file(&output).await;
            }
            TaskCompletion::Failed {
                error,
                message: "内置转换失败".into(),
            }
        }
    }
}

enum FfmpegAttemptOutcome {
    Success,
    Failed { exit_code: i32, stderr_tail: String },
    Cancelled,
    SpawnFailed(String),
}

fn push_stderr_line(tail_lines: &mut VecDeque<String>, line: &str) {
    let trimmed = line.trim_end();
    if trimmed.is_empty() {
        return;
    }
    tail_lines.push_back(trimmed.to_string());
    while tail_lines.len() > MAX_STDERR_LINES {
        tail_lines.pop_front();
    }
}

fn tail_text(tail_lines: &VecDeque<String>, max_chars: usize) -> String {
    let joined = tail_lines
        .iter()
        .map(|s| s.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let joined = joined.trim();
    if joined.is_empty() {
        return String::new();
    }
    let count = joined.chars().count();
    if count <= max_chars {
        return joined.to_string();
    }
    let start = count - max_chars;
    joined
        .chars()
        .skip(start)
        .collect::<String>()
        .trim()
        .to_string()
}

/// 跑一次 FFmpeg 子进程：解析 stderr Duration、stdout -progress 键值、200ms 节流 emit。
async fn run_ffmpeg_attempt(
    app: &AppHandle,
    task_id: &str,
    program: &Path,
    args: &[String],
    cancel_rx: &mut watch::Receiver<bool>,
) -> FfmpegAttemptOutcome {
    if *cancel_rx.borrow() {
        return FfmpegAttemptOutcome::Cancelled;
    }
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => return FfmpegAttemptOutcome::SpawnFailed(format!("{e}")),
    };

    let (line_tx, mut line_rx) = mpsc::unbounded_channel::<(bool, String)>();
    if let Some(stdout) = child.stdout.take() {
        let tx = line_tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if tx.send((false, line)).is_err() {
                    break;
                }
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let tx = line_tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if tx.send((true, line)).is_err() {
                    break;
                }
            }
        });
    }
    drop(line_tx);

    let mut duration_secs: Option<f64> = None;
    let mut tail_lines: VecDeque<String> = VecDeque::new();
    let mut progress_block: Vec<String> = Vec::new();
    let mut last_emit: Option<Instant> = None;
    let exit_status: Option<std::process::ExitStatus>;

    let mut flush_block = |block: &mut Vec<String>, force_emit: bool, duration: f64| {
        if block.is_empty() {
            return;
        }
        let joined = block.join("\n");
        block.clear();
        if let Some(progress) = parse_ffmpeg_progress_line(&joined, duration) {
            if let Some(updated) = apply_ffmpeg_progress(task_id, &progress) {
                let should_emit = force_emit
                    || last_emit
                        .map(|t| t.elapsed() >= PROGRESS_EMIT_INTERVAL)
                        .unwrap_or(true);
                if should_emit {
                    emit_task(app, &updated);
                    last_emit = Some(Instant::now());
                }
            }
        }
    };

    loop {
        tokio::select! {
            changed = cancel_rx.changed() => {
                if changed.is_err() || *cancel_rx.borrow() {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    return FfmpegAttemptOutcome::Cancelled;
                }
            }
            maybe = line_rx.recv() => {
                match maybe {
                    Some((is_stderr, line)) => {
                        if is_stderr {
                            if duration_secs.is_none() {
                                if let Some(d) = parse_ffmpeg_duration(&line) {
                                    duration_secs = Some(d);
                                }
                            }
                            push_stderr_line(&mut tail_lines, &line);
                        } else {
                            let trimmed = line.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            let is_delimiter = trimmed.starts_with("progress=");
                            let is_end = trimmed.eq_ignore_ascii_case("progress=end");
                            progress_block.push(trimmed.to_string());
                            if is_delimiter {
                                flush_block(
                                    &mut progress_block,
                                    is_end,
                                    duration_secs.unwrap_or(0.0),
                                );
                            }
                        }
                    }
                    None => {
                        exit_status = child.wait().await.ok();
                        flush_block(&mut progress_block, true, duration_secs.unwrap_or(0.0));
                        break;
                    }
                }
            }
        }
    }

    match exit_status {
        Some(status) if status.success() => FfmpegAttemptOutcome::Success,
        Some(status) => FfmpegAttemptOutcome::Failed {
            exit_code: status.code().unwrap_or(-1),
            stderr_tail: tail_text(&tail_lines, MAX_STDERR_TAIL_CHARS),
        },
        None => FfmpegAttemptOutcome::Failed {
            exit_code: -1,
            stderr_tail: tail_text(&tail_lines, MAX_STDERR_TAIL_CHARS),
        },
    }
}

async fn run_ffmpeg_worker(
    app: &AppHandle,
    task_id: &str,
    task: &ConvertTask,
    request: &ConvertRequest,
    config: &AppConfig,
    ffmpeg_bin: &Option<Result<PathBuf, String>>,
    cancel_rx: &mut watch::Receiver<bool>,
) -> TaskCompletion {
    let program = match ffmpeg_bin {
        Some(Ok(path)) => path.clone(),
        Some(Err(error)) => return failed_missing_engine("ffmpeg", error.clone()),
        None => return failed_missing_engine("ffmpeg", missing_engine_error("ffmpeg")),
    };
    let source = PathBuf::from(&task.source_path);
    let Some(planned_str) = task.output_path.as_deref() else {
        return TaskCompletion::Failed {
            error: "E_OUTPUT_PATH_MISSING: 任务缺少输出路径".into(),
            message: "缺少输出路径".into(),
        };
    };
    let planned = PathBuf::from(planned_str);
    let output = match prepare_execution_output(task_id, &source, &planned, request) {
        Ok(PreparedOutput::Run(path)) => path,
        Ok(PreparedOutput::Skip(path)) => {
            return TaskCompletion::Skipped {
                output_path: path,
                message: skipped_message("目标文件已存在"),
            }
        }
        Err(error) => return failed_prepare(error),
    };
    let cfg = &config.engine_settings.ffmpeg;
    let advanced = config
        .engine_advanced
        .get("ffmpeg")
        .cloned()
        .unwrap_or_default();
    let target = normalize_target_format(&request.target_format);
    let explicit_encoder = explicit_hw_encoder(&target, cfg);
    let mut retried_auto = false;
    let mut args = build_ffmpeg_args(&source, &output, request, cfg, &advanced);

    loop {
        match run_ffmpeg_attempt(app, task_id, &program, &args, cancel_rx).await {
            FfmpegAttemptOutcome::Success => {
                if !output.is_file() {
                    return TaskCompletion::Failed {
                        error: format!(
                            "E_NO_OUTPUT: ffmpeg 退出成功但未生成输出文件：{}",
                            output.display()
                        ),
                        message: "转换未生成输出文件".into(),
                    };
                }
                let size = std::fs::metadata(&output).map(|m| m.len()).unwrap_or(0);
                return TaskCompletion::Done {
                    output_path: output,
                    output_size: size,
                    message: Some("转换完成".into()),
                };
            }
            FfmpegAttemptOutcome::Cancelled => {
                if path_key(&output) != path_key(&source) {
                    let _ = tokio::fs::remove_file(&output).await;
                }
                return TaskCompletion::Cancelled;
            }
            FfmpegAttemptOutcome::SpawnFailed(error) => {
                return TaskCompletion::Failed {
                    error: format!("E_FFMPEG_SPAWN: 无法启动 ffmpeg: {error}"),
                    message: "无法启动 FFmpeg".into(),
                };
            }
            FfmpegAttemptOutcome::Failed {
                exit_code,
                stderr_tail,
            } => {
                if let Some(encoder) = explicit_encoder {
                    if path_key(&output) != path_key(&source) {
                        let _ = tokio::fs::remove_file(&output).await;
                    }
                    let tail = if stderr_tail.is_empty() {
                        format!("退出码 {exit_code}")
                    } else {
                        stderr_tail
                    };
                    return TaskCompletion::Failed {
                        error: format!(
                            "E_HW_ENCODER: {encoder} 编码失败：{tail}；可在引擎设置切换 CPU 或 none 回退"
                        ),
                        message: "硬件编码失败".into(),
                    };
                }
                let is_auto = cfg
                    .hardware_acceleration
                    .trim()
                    .eq_ignore_ascii_case("auto");
                if is_auto && !retried_auto {
                    retried_auto = true;
                    if path_key(&output) != path_key(&source) {
                        let _ = tokio::fs::remove_file(&output).await;
                    }
                    let mut fallback_cfg = cfg.clone();
                    fallback_cfg.hardware_acceleration = "cpu".into();
                    args = build_ffmpeg_args(&source, &output, request, &fallback_cfg, &advanced);
                    if let Some(updated) = update_converting_task(task_id, |t| {
                        t.progress = 0.0;
                        t.speed = 0.0;
                        t.speed_text.clear();
                        t.eta_sec = None;
                        t.message = Some("首次编码失败，自动回退 CPU（libx264）重试…".into());
                    }) {
                        emit_task(app, &updated);
                    }
                    continue;
                }
                if path_key(&output) != path_key(&source) {
                    let _ = tokio::fs::remove_file(&output).await;
                }
                let detail = if stderr_tail.is_empty() {
                    format!("ffmpeg 退出码 {exit_code}")
                } else {
                    format!("ffmpeg 退出码 {exit_code}：{stderr_tail}")
                };
                return TaskCompletion::Failed {
                    error: format!("E_FFMPEG_FAILED: {detail}"),
                    message: "FFmpeg 转换失败".into(),
                };
            }
        }
    }
}

async fn run_pandoc_worker(
    app: &AppHandle,
    task_id: &str,
    task: &ConvertTask,
    request: &ConvertRequest,
    config: &AppConfig,
    pandoc_bin: &Option<Result<PathBuf, String>>,
    cancel_rx: &mut watch::Receiver<bool>,
) -> TaskCompletion {
    let program = match pandoc_bin {
        Some(Ok(path)) => path.clone(),
        Some(Err(error)) => return failed_missing_engine("pandoc", error.clone()),
        None => return failed_missing_engine("pandoc", missing_engine_error("pandoc")),
    };
    let source = PathBuf::from(&task.source_path);
    let Some(planned_str) = task.output_path.as_deref() else {
        return TaskCompletion::Failed {
            error: "E_OUTPUT_PATH_MISSING: 任务缺少输出路径".into(),
            message: "缺少输出路径".into(),
        };
    };
    let planned = PathBuf::from(planned_str);
    let output = match prepare_execution_output(task_id, &source, &planned, request) {
        Ok(PreparedOutput::Run(path)) => path,
        Ok(PreparedOutput::Skip(path)) => {
            return TaskCompletion::Skipped {
                output_path: path,
                message: skipped_message("目标文件已存在"),
            }
        }
        Err(error) => return failed_prepare(error),
    };
    if *cancel_rx.borrow() {
        return TaskCompletion::Cancelled;
    }
    let _ = app;
    let cfg = &config.engine_settings.pandoc;
    let advanced = config
        .engine_advanced
        .get("pandoc")
        .cloned()
        .unwrap_or_default();
    let args = build_pandoc_args(&source, &output, &request.target_format, cfg, &advanced);

    let mut cmd = tokio::process::Command::new(&program);
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            return TaskCompletion::Failed {
                error: format!("E_PANDOC_SPAWN: 无法启动 pandoc: {e}"),
                message: "无法启动 Pandoc".into(),
            }
        }
    };
    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let stdout_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(pipe) = stdout_pipe.as_mut() {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        buf
    });
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(pipe) = stderr_pipe.as_mut() {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        buf
    });

    let mut cancelled = false;
    let wait_result = tokio::select! {
        res = child.wait() => Some(res),
        changed = cancel_rx.changed() => {
            if changed.is_err() || *cancel_rx.borrow() {
                cancelled = true;
            }
            None
        }
    };
    if cancelled {
        let _ = child.kill().await;
        let _ = child.wait().await;
        let _ = stdout_task.await;
        let _ = stderr_task.await;
        if path_key(&output) != path_key(&source) {
            let _ = tokio::fs::remove_file(&output).await;
        }
        return TaskCompletion::Cancelled;
    }
    let status = match wait_result {
        Some(Ok(status)) => status,
        Some(Err(e)) => {
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            if path_key(&output) != path_key(&source) {
                let _ = tokio::fs::remove_file(&output).await;
            }
            return TaskCompletion::Failed {
                error: format!("E_PANDOC_WAIT: 等待 pandoc 进程失败：{e}"),
                message: "Pandoc 执行失败".into(),
            };
        }
        None => {
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            return TaskCompletion::Cancelled;
        }
    };
    let _stdout = stdout_task.await.unwrap_or_default();
    let stderr = String::from_utf8_lossy(&stderr_task.await.unwrap_or_default()).into_owned();
    let stderr_trim = stderr.trim();
    if !status.success() {
        if path_key(&output) != path_key(&source) {
            let _ = tokio::fs::remove_file(&output).await;
        }
        let tail = if stderr_trim.is_empty() {
            format!("pandoc 退出码 {}", status.code().unwrap_or(-1))
        } else {
            let chars: Vec<char> = stderr_trim.chars().collect();
            let start = chars.len().saturating_sub(MAX_STDERR_TAIL_CHARS);
            format!(
                "pandoc 退出码 {}：{}",
                status.code().unwrap_or(-1),
                chars[start..].iter().collect::<String>()
            )
        };
        return TaskCompletion::Failed {
            error: format!("E_PANDOC_FAILED: {tail}"),
            message: "Pandoc 转换失败".into(),
        };
    }
    if !output.is_file() {
        return TaskCompletion::Failed {
            error: format!(
                "E_NO_OUTPUT: pandoc 退出成功但未生成输出文件：{}",
                output.display()
            ),
            message: "转换未生成输出文件".into(),
        };
    }
    let size = std::fs::metadata(&output).map(|m| m.len()).unwrap_or(0);
    TaskCompletion::Done {
        output_path: output,
        output_size: size,
        message: Some("转换完成".into()),
    }
}

async fn run_converter_task(
    app: AppHandle,
    task_id: String,
    config: AppConfig,
    request: ConvertRequest,
    ffmpeg_bin: Option<Result<PathBuf, String>>,
    pandoc_bin: Option<Result<PathBuf, String>>,
    mut cancel_rx: watch::Receiver<bool>,
) {
    let task = queue_lock().tasks.iter().find(|t| t.id == task_id).cloned();
    let Some(task) = task else {
        return;
    };
    if task.status != STATUS_CONVERTING {
        return;
    }
    let completion = if *cancel_rx.borrow() {
        TaskCompletion::Cancelled
    } else {
        match task.engine.as_str() {
            "builtin" => run_builtin_worker(&task_id, &task, &request, &mut cancel_rx).await,
            "ffmpeg" => {
                run_ffmpeg_worker(
                    &app,
                    &task_id,
                    &task,
                    &request,
                    &config,
                    &ffmpeg_bin,
                    &mut cancel_rx,
                )
                .await
            }
            "pandoc" => {
                run_pandoc_worker(
                    &app,
                    &task_id,
                    &task,
                    &request,
                    &config,
                    &pandoc_bin,
                    &mut cancel_rx,
                )
                .await
            }
            other => TaskCompletion::Failed {
                error: format!("E_UNSUPPORTED: 未知转换引擎：{other}"),
                message: "不支持的转换引擎".into(),
            },
        }
    };
    finalize_task(&app, &task_id, completion);
}

fn finalize_task(app: &AppHandle, task_id: &str, completion: TaskCompletion) {
    let now = now_ms();
    let updated: Option<ConvertTask> = {
        let mut guard = queue_lock();
        guard.cancels.remove(task_id);
        guard.requests.remove(task_id);
        let Some(task) = guard.tasks.iter_mut().find(|t| t.id == task_id) else {
            return;
        };
        match completion {
            TaskCompletion::Done {
                output_path,
                output_size,
                message,
            } => {
                task.status = STATUS_DONE.into();
                task.output_path = Some(os_string(&output_path));
                task.output_size_bytes = Some(output_size);
                task.progress = 100.0;
                task.speed = 0.0;
                task.speed_text.clear();
                task.eta_sec = None;
                task.error = None;
                task.message = Some(message.unwrap_or_else(|| "转换完成".into()));
                task.finished_at_ms = Some(now);
            }
            TaskCompletion::Skipped {
                output_path,
                message,
            } => {
                task.status = STATUS_SKIPPED.into();
                task.output_path = Some(os_string(&output_path));
                task.speed = 0.0;
                task.speed_text.clear();
                task.eta_sec = None;
                task.error = None;
                task.message = Some(message);
                task.finished_at_ms = Some(now);
            }
            TaskCompletion::Failed { error, message } => {
                task.status = STATUS_FAILED.into();
                task.speed = 0.0;
                task.speed_text.clear();
                task.eta_sec = None;
                task.error = Some(error);
                task.message = Some(message);
                task.finished_at_ms = Some(now);
            }
            TaskCompletion::Cancelled => {
                task.status = STATUS_CANCELLED.into();
                task.speed = 0.0;
                task.speed_text.clear();
                task.eta_sec = None;
                task.message = Some("已取消".into());
                task.finished_at_ms = Some(now);
            }
        }
        Some(task.clone())
    };
    if let Some(task) = updated {
        emit_task(app, &task);
        match task.status.as_str() {
            STATUS_DONE => {
                crate::logger::log_with_app(
                    app,
                    "INFO",
                    "converter",
                    &format!(
                        "转换完成: {} -> {} ({} bytes)",
                        task.source_path,
                        task.output_path.as_deref().unwrap_or(""),
                        task.output_size_bytes.unwrap_or(0)
                    ),
                );
            }
            STATUS_SKIPPED => {
                crate::logger::log_with_app(
                    app,
                    "INFO",
                    "converter",
                    &format!(
                        "已跳过: {}（{}）",
                        task.source_path,
                        task.message.as_deref().unwrap_or("目标文件已存在")
                    ),
                );
            }
            STATUS_FAILED => {
                crate::logger::log_with_app(
                    app,
                    "ERROR",
                    "converter",
                    &format!(
                        "转换失败: {}: {}",
                        task.source_path,
                        task.error.as_deref().unwrap_or("未知错误")
                    ),
                );
            }
            STATUS_CANCELLED => {
                crate::logger::log_with_app(
                    app,
                    "INFO",
                    "converter",
                    &format!("已取消: {}", task.source_path),
                );
            }
            _ => {}
        }
    }
    maybe_batch_finished(app);
}

/* --------------------------------------------------------------------------
K. 单元测试（不依赖真实 ffmpeg / pandoc）
-------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, Rgba, RgbaImage};
    use std::fs;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "useful-tool-converter-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn request(input: &Path, target: &str) -> ConvertRequest {
        ConvertRequest {
            input_path: os_string(input),
            target_format: target.into(),
            ..Default::default()
        }
    }

    fn has_pair(args: &[String], a: &str, b: &str) -> bool {
        args.windows(2).any(|w| w[0] == a && w[1] == b)
    }

    fn has(args: &[String], needle: &str) -> bool {
        args.iter().any(|a| a == needle)
    }

    fn read_pixels(path: &Path) -> (u32, u32, Vec<u8>) {
        let image = image::ImageReader::open(path)
            .unwrap()
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap();
        let rgba = image.to_rgba8();
        (rgba.width(), rgba.height(), rgba.into_raw())
    }

    /// 构造最小合法文本 PDF（Helvetica + 每页一行 ASCII 文本），用于离线闭环测试。
    fn build_text_pdf(pages: &[&str]) -> Vec<u8> {
        let page_count = pages.len().max(1);
        let font_id = 3 + page_count * 2;
        let kids: Vec<String> = (0..page_count)
            .map(|index| format!("{} 0 R", 3 + index * 2))
            .collect();
        let mut objects: Vec<String> = Vec::new();
        objects.push("<< /Type /Catalog /Pages 2 0 R >>".to_string());
        objects.push(format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            page_count
        ));
        for (index, text) in pages.iter().enumerate() {
            let content_id = 4 + index * 2;
            objects.push(format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 {font_id} 0 R >> >> /Contents {content_id} 0 R >>"
            ));
            let escaped = text
                .replace('\\', "\\\\")
                .replace('(', "\\(")
                .replace(')', "\\)");
            let content = format!("BT /F1 24 Tf 72 720 Td ({escaped}) Tj ET");
            objects.push(format!(
                "<< /Length {} >>\nstream\n{}\nendstream",
                content.len(),
                content
            ));
        }
        objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string());

        let mut pdf: Vec<u8> = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
        let mut offsets = Vec::with_capacity(objects.len());
        for (index, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", index + 1, object).as_bytes());
        }
        let xref_start = pdf.len();
        pdf.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
        );
        for offset in offsets {
            pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
        }
        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
                objects.len() + 1,
                xref_start
            )
            .as_bytes(),
        );
        pdf
    }

    #[test]
    fn png_to_webp_lossless_and_webp_to_png_pixels_equal() {
        let dir = temp_dir("webp");
        let png = dir.join("sample.png");
        let webp = dir.join("sample.webp");
        let png2 = dir.join("back.png");
        let img: RgbaImage = RgbaImage::from_fn(5, 4, |x, y| {
            Rgba([
                (x * 41 + 7) as u8,
                (y * 53 + 11) as u8,
                ((x * y * 17 + 90) % 256) as u8,
                if (x + y) % 3 == 0 { 128 } else { 255 },
            ])
        });
        DynamicImage::ImageRgba8(img.clone()).save(&png).unwrap();

        convert_builtin(&png, &webp, &request(&png, "WebP")).unwrap();
        assert!(webp.is_file());
        let (w, h, pixels) = read_pixels(&webp);
        assert_eq!((w, h), (5, 4));
        assert_eq!(pixels, img.into_raw());

        convert_builtin(&webp, &png2, &request(&webp, "PNG")).unwrap();
        let (w2, h2, pixels2) = read_pixels(&png2);
        assert_eq!((w2, h2), (5, 4));
        assert_eq!(pixels2, pixels);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn jpeg_bmp_gif_tiff_encoders_decode_with_expected_dimensions() {
        let dir = temp_dir("image-codecs");
        let png = dir.join("in.png");
        let img: RgbaImage = RgbaImage::from_fn(6, 4, |x, y| {
            Rgba([(x * 30) as u8, (y * 50) as u8, 160, 255])
        });
        DynamicImage::ImageRgba8(img).save(&png).unwrap();
        for (target, ext) in [
            ("JPG", "jpg"),
            ("BMP", "bmp"),
            ("GIF", "gif"),
            ("TIFF", "tiff"),
        ] {
            let out = dir.join(format!("out.{ext}"));
            let mut req = request(&png, target);
            if target == "JPG" {
                req.quality = Some(92);
            }
            convert_builtin(&png, &out, &req).unwrap();
            assert!(out.is_file(), "{ext} output missing");
            assert!(fs::metadata(&out).unwrap().len() > 0);
            let (w, h, _) = read_pixels(&out);
            assert_eq!((w, h), (6, 4), "{ext} dimensions");
        }
        // JPEG 是真实有损编码：解码尺寸正确且非纯黑。
        let (_, _, jpeg_pixels) = read_pixels(&dir.join("out.jpg"));
        assert!(jpeg_pixels.iter().any(|&v| v > 20));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn ico_encoder_resizes_large_images_to_256_and_keeps_aspect() {
        let dir = temp_dir("ico");
        let png = dir.join("big.png");
        let ico = dir.join("icon.ico");
        let img: RgbaImage = RgbaImage::from_fn(300, 200, |x, y| {
            Rgba([(x % 256) as u8, (y % 256) as u8, 80, 255])
        });
        DynamicImage::ImageRgba8(img).save(&png).unwrap();
        convert_image_file(&png, &ico, "ICO", None, None, None).unwrap();
        assert!(ico.is_file());
        let (w, h, _) = read_pixels(&ico);
        assert!(w <= 256 && h <= 256);
        assert_eq!(w, 256);
        assert_eq!(h, 171);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn image_resize_respects_max_bounds_without_upscaling() {
        let dir = temp_dir("resize");
        let png = dir.join("src.png");
        let out = dir.join("resized.png");
        let img: RgbaImage = RgbaImage::from_fn(8, 4, |x, y| {
            Rgba([(x * 20) as u8, (y * 40) as u8, 100, 255])
        });
        DynamicImage::ImageRgba8(img).save(&png).unwrap();
        convert_image_file(&png, &out, "png", None, Some(4), None).unwrap();
        let (w, h, _) = read_pixels(&out);
        assert_eq!((w, h), (4, 2));
        convert_image_file(&png, &out, "png", None, None, Some(2)).unwrap();
        let (w, h, _) = read_pixels(&out);
        assert_eq!((w, h), (4, 2));
        convert_image_file(&png, &out, "png", None, Some(100), Some(100)).unwrap();
        let (w, h, _) = read_pixels(&out);
        assert_eq!((w, h), (8, 4));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn json_yaml_roundtrip_keeps_values_equal() {
        let original = serde_json::json!({
            "name": "小鲸鱼",
            "count": 3,
            "ratio": 1.5,
            "enabled": true,
            "tags": ["a", "b", "c"],
            "nested": {"x": 10, "y": [1, 2, 3]}
        });
        let json_text = serde_json::to_string(&original).unwrap();
        let yaml = convert_data_content("json", "yaml", &json_text).unwrap();
        let yaml_value: serde_yaml::Value = serde_yaml::from_str(&yaml).unwrap();
        let yaml_as_json = serde_json::to_value(&yaml_value).unwrap();
        assert_eq!(yaml_as_json, original);
        let back = convert_data_content("yaml", "json", &yaml).unwrap();
        let back_value: serde_json::Value = serde_json::from_str(&back).unwrap();
        assert_eq!(back_value, original);
    }

    #[test]
    fn json_toml_roundtrip_and_yaml_to_toml() {
        let original = serde_json::json!({
            "title": "config",
            "port": 8080,
            "ratio": 1.25,
            "debug": false,
            "hosts": ["a", "b"],
            "server": {"host": "127.0.0.1", "tls": true}
        });
        let json_text = serde_json::to_string(&original).unwrap();
        let toml_text = convert_data_content("json", "toml", &json_text).unwrap();
        assert!(toml_text.contains("port = 8080"));
        assert!(toml_text.contains("[server]"));
        let back_json = convert_data_content("toml", "json", &toml_text).unwrap();
        let back_value: serde_json::Value = serde_json::from_str(&back_json).unwrap();
        assert_eq!(back_value, original);

        let yaml = "name: whale\nport: 7890\nnested:\n  ok: true\n";
        let toml_from_yaml = convert_data_content("yaml", "toml", yaml).unwrap();
        assert!(toml_from_yaml.contains("name = \"whale\""));
        let json_from_toml = convert_data_content("toml", "json", &toml_from_yaml).unwrap();
        let value: serde_json::Value = serde_json::from_str(&json_from_toml).unwrap();
        assert_eq!(value["port"], 7890);
        assert_eq!(value["nested"]["ok"], true);
    }

    #[test]
    fn csv_to_json_and_yaml_supports_bom_and_header_objects() {
        let csv_text = "\u{feff}name,age,city\nAlice,30,Beijing\nBob,25,Shanghai\n";
        let json_text = convert_data_content("csv", "json", csv_text).unwrap();
        let value: serde_json::Value = serde_json::from_str(&json_text).unwrap();
        let rows = value.as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["name"], "Alice");
        assert_eq!(rows[0]["age"], "30");
        assert_eq!(rows[1]["city"], "Shanghai");
        assert!(rows[0].get("\u{feff}name").is_none());

        let yaml_text = convert_data_content("csv", "yaml", csv_text).unwrap();
        let yaml_value: serde_yaml::Value = serde_yaml::from_str(&yaml_text).unwrap();
        let yaml_as_json = serde_json::to_value(&yaml_value).unwrap();
        assert_eq!(yaml_as_json, value);
    }

    #[test]
    fn json_array_to_csv_uses_union_of_object_headers() {
        let json_text = r#"[
            {"name":"Alice","age":30},
            {"name":"Bob","city":"Shanghai","note":"a,b"}
        ]"#;
        let csv_text = convert_data_content("json", "csv", json_text).unwrap();
        let mut reader = csv::ReaderBuilder::new()
            .has_headers(true)
            .flexible(true)
            .from_reader(csv_text.as_bytes());
        let headers: Vec<String> = reader
            .headers()
            .unwrap()
            .iter()
            .map(str::to_string)
            .collect();
        let mut sorted = headers.clone();
        sorted.sort();
        assert_eq!(sorted, vec!["age", "city", "name", "note"]);
        let records: Vec<csv::StringRecord> = reader.records().map(|r| r.unwrap()).collect();
        assert_eq!(records.len(), 2);
        let name_idx = headers.iter().position(|h| h == "name").unwrap();
        let age_idx = headers.iter().position(|h| h == "age").unwrap();
        let city_idx = headers.iter().position(|h| h == "city").unwrap();
        let note_idx = headers.iter().position(|h| h == "note").unwrap();
        assert_eq!(&records[0][name_idx], "Alice");
        assert_eq!(&records[0][age_idx], "30");
        assert_eq!(&records[0][city_idx], "");
        assert_eq!(&records[1][name_idx], "Bob");
        assert_eq!(&records[1][age_idx], "");
        assert_eq!(&records[1][city_idx], "Shanghai");
        assert_eq!(&records[1][note_idx], "a,b");

        let yaml_sequence = "- name: A\n  value: 1\n- name: B\n  value: 2\n";
        let yaml_csv = convert_data_content("yaml", "csv", yaml_sequence).unwrap();
        assert!(yaml_csv.contains("name,value"));
        assert!(yaml_csv.contains("A,1"));
        assert!(yaml_csv.contains("B,2"));
    }

    #[test]
    fn csv_target_requires_top_level_array_and_objects() {
        let err = convert_data_content("json", "csv", r#"{"a":1}"#).unwrap_err();
        assert!(err.contains("E_CSV_NOT_ARRAY"));
        assert!(err.contains("顶层"));
        assert!(err.contains("数组"));
        let err2 = convert_data_content("json", "csv", r#"[1,2]"#).unwrap_err();
        assert!(err2.contains("E_CSV_NOT_OBJECT"));
        assert!(err2.contains("对象"));
        let err3 = convert_data_content("csv", "toml", "a,b\n1,2\n").unwrap_err();
        assert!(err3.starts_with("E_UNSUPPORTED"));
        assert!(err3.contains("TOML"));
    }

    #[test]
    fn markdown_to_html_renders_required_blocks_and_escapes_html() {
        let markdown = r#"# 主标题

这是一个包含 **粗体**、*斜体* 和 `行内代码` 的段落，以及 [示例链接](https://example.com/a?x=1&y=2)。

> 引用里的 <b>标签</b> 会被转义。

- 第一项
- 第二项 with **加粗**

1. 步骤一
2. 步骤二

```rust
fn main() { println!("<script>alert(1)</script>"); }
```

结尾段落 **不是粗体** 的 raw <div> 文本。
"#;
        let html = markdown_to_html(markdown);
        assert!(html.starts_with("<!doctype html>"));
        assert!(html.contains("<style>"));
        assert!(html.contains("</html>"));
        assert!(html.contains("<h1>主标题</h1>"));
        assert!(html.contains("<strong>粗体</strong>"));
        assert!(html.contains("<em>斜体</em>"));
        assert!(html.contains("<code>行内代码</code>"));
        assert!(html.contains("<a href=\"https://example.com/a?x=1&amp;y=2\">示例链接</a>"));
        assert!(html.contains("<blockquote>"));
        assert!(html.contains("&lt;b&gt;标签&lt;/b&gt;"));
        assert!(!html.contains("<b>标签</b>"));
        assert!(html.contains("<ul>"));
        assert!(html.contains("<li>第一项</li>"));
        assert!(html.contains("<strong>加粗</strong>"));
        assert!(html.contains("<ol>"));
        assert!(html.contains("<li>步骤一</li>"));
        assert!(html.contains("<pre><code class=\"language-rust\">"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;div&gt;"));
        assert!(html.contains("<strong>不是粗体</strong>"));
    }

    #[test]
    fn markdown_fenced_code_does_not_format_inner_markdown_and_blocks_js_links() {
        let html = markdown_to_html(
            "```\n**not bold** `not code` [x](javascript:alert(1))\n```\n\n[x](javascript:alert(1))\n",
        );
        assert!(html.contains("**not bold** `not code`"));
        assert!(!html.contains("<strong>not bold</strong>"));
        // 代码块里的 javascript: 文本按原文展示（不会变成可点击链接）。
        assert!(html.contains("javascript:alert(1)"));
        assert!(!html.contains("<a href=\"javascript:"));
        assert!(html.contains("<a href=\"#\">x</a>"));
    }

    #[test]
    fn build_ffmpeg_args_audio_targets_and_lossless_ignore_bitrate() {
        let cfg = FormatEngineConfig::default();
        let adv = EngineAdvanced::default();
        let mut req = request(Path::new("in.wav"), "MP3");
        let args = build_ffmpeg_args("in.wav", "out.mp3", &req, &cfg, &adv);
        assert_eq!(
            &args[..7],
            &[
                "-hide_banner",
                "-y",
                "-i",
                "in.wav",
                "-progress",
                "pipe:1",
                "-nostats"
            ]
        );
        assert!(has(&args, "-vn"));
        assert!(has_pair(&args, "-c:a", "libmp3lame"));
        assert!(has_pair(&args, "-b:a", "192k"));
        assert_eq!(args.last().map(String::as_str), Some("out.mp3"));

        req.audio_bitrate_kbps = Some(320);
        let args = build_ffmpeg_args("in.wav", "out.mp3", &req, &cfg, &adv);
        assert!(has_pair(&args, "-b:a", "320k"));

        for (target, codec) in [
            ("WAV", "pcm_s16le"),
            ("FLAC", "flac"),
            ("AAC", "aac"),
            ("OGG", "libvorbis"),
            ("M4A", "aac"),
        ] {
            let mut req = request(Path::new("in.mp3"), target);
            req.audio_bitrate_kbps = Some(256);
            let args = build_ffmpeg_args("in.mp3", "out.bin", &req, &cfg, &adv);
            assert!(has_pair(&args, "-c:a", codec), "{target} codec");
            if target == "WAV" || target == "FLAC" {
                assert!(
                    !has(&args, "-b:a"),
                    "{target} lossless should ignore bitrate"
                );
            } else {
                assert!(has_pair(&args, "-b:a", "256k"));
            }
        }
    }

    #[test]
    fn build_ffmpeg_args_video_software_presets_threads_webm_gif() {
        let adv = EngineAdvanced::default();
        let mut cfg = FormatEngineConfig::default();
        cfg.hardware_acceleration = "auto".into();
        cfg.quality_preset = "balanced".into();
        cfg.thread_limit = 4;
        let req = request(Path::new("in.mkv"), "MP4");
        let args = build_ffmpeg_args("in.mkv", "out.mp4", &req, &cfg, &adv);
        assert!(has_pair(&args, "-c:v", "libx264"));
        assert!(has_pair(&args, "-preset", "medium"));
        assert!(has_pair(&args, "-crf", "23"));
        assert!(has_pair(&args, "-threads", "4"));
        assert_eq!(args.last().map(String::as_str), Some("out.mp4"));

        cfg.quality_preset = "high".into();
        let req = request(Path::new("in.mov"), "MP4");
        let args = build_ffmpeg_args("in.mov", "out.mp4", &req, &cfg, &adv);
        assert!(has_pair(&args, "-preset", "slow"));
        assert!(has_pair(&args, "-crf", "18"));

        cfg.quality_preset = "fast".into();
        let req = request(Path::new("in.mov"), "MKV");
        let args = build_ffmpeg_args("in.mov", "out.mkv", &req, &cfg, &adv);
        assert!(has_pair(&args, "-preset", "veryfast"));
        assert!(has_pair(&args, "-crf", "28"));

        let req = request(Path::new("in.mp4"), "WebM");
        let args = build_ffmpeg_args("in.mp4", "out.webm", &req, &cfg, &adv);
        assert!(has_pair(&args, "-c:v", "libvpx-vp9"));
        assert!(!has(&args, "libx264"));

        let req = request(Path::new("in.mp4"), "GIF");
        let args = build_ffmpeg_args("in.mp4", "out.gif", &req, &cfg, &adv);
        assert!(has_pair(&args, "-vf", "fps=12,scale=480:-1"));
        assert!(has(&args, "-an"));
        assert!(has_pair(&args, "-threads", "4"));
        assert_eq!(args.last().map(String::as_str), Some("out.gif"));
    }

    #[test]
    fn build_ffmpeg_args_hardware_encoders_and_bitrate() {
        let adv = EngineAdvanced::default();
        let req = request(Path::new("in.mkv"), "MP4");

        let mut cfg = FormatEngineConfig::default();
        cfg.hardware_acceleration = "nvenc".into();
        let args = build_ffmpeg_args("in.mkv", "out.mp4", &req, &cfg, &adv);
        assert!(has_pair(&args, "-c:v", "h264_nvenc"));
        assert!(has_pair(&args, "-b:v", "4000k"));
        assert!(!has(&args, "-crf"));

        cfg.hardware_acceleration = "qsv".into();
        let mut req2 = req.clone();
        req2.video_bitrate_kbps = Some(6500);
        let args = build_ffmpeg_args("in.mkv", "out.mp4", &req2, &cfg, &adv);
        assert!(has_pair(&args, "-c:v", "h264_qsv"));
        assert!(has_pair(&args, "-b:v", "6500k"));

        cfg.hardware_acceleration = "amf".into();
        let args = build_ffmpeg_args("in.mkv", "out.mp4", &req, &cfg, &adv);
        assert!(has_pair(&args, "-c:v", "h264_amf"));

        for hw in ["auto", "none", "cpu"] {
            cfg.hardware_acceleration = hw.into();
            let args = build_ffmpeg_args("in.mkv", "out.mp4", &req, &cfg, &adv);
            assert!(has_pair(&args, "-c:v", "libx264"), "{hw}");
            assert!(!has(&args, "h264_nvenc"));
        }
    }

    #[test]
    fn build_ffmpeg_args_filters_dangerous_raw_and_extra_tokens() {
        let cfg = FormatEngineConfig::default();
        let adv = EngineAdvanced {
            raw_config: "# comment line\n-movflags +faststart\n-i evil-input.mp4\n-progress pipe:2\n-filter_complex_script evil-script.txt\n-c:v libx264\n-b:v 1200k && calc\n| whoami\n".into(),
            extra_args: "-i evil-extra.mp4 -movflags +faststart".into(),
        };
        let req = request(Path::new("in.mkv"), "MP4");
        let args = build_ffmpeg_args("in.mkv", "out.mp4", &req, &cfg, &adv);
        assert!(has_pair(&args, "-movflags", "+faststart"));
        assert!(has_pair(&args, "-c:v", "libx264"));
        assert!(has_pair(&args, "-b:v", "1200k"));
        for bad in [
            "evil-input.mp4",
            "evil-script.txt",
            "evil-extra.mp4",
            "pipe:2",
            "&&",
            "calc",
            "|",
            "whoami",
            "-filter_complex_script",
        ] {
            assert!(
                !args.iter().any(|a| a == bad),
                "dangerous token leaked: {bad}"
            );
        }
        // 只允许受管前缀里的那个 -i 和 -progress。
        assert_eq!(args.iter().filter(|a| *a == "-i").count(), 1);
        assert_eq!(args.iter().filter(|a| *a == "-progress").count(), 1);
        assert!(has_pair(&args, "-progress", "pipe:1"));
        assert_eq!(args.last().map(String::as_str), Some("out.mp4"));

        // extraArgs 走 parse_extra_cli_args：含 shell 连接符整段 fail-closed。
        let adv2 = EngineAdvanced {
            raw_config: String::new(),
            extra_args: "-movflags +faststart && calc".into(),
        };
        let args2 = build_ffmpeg_args("in.mkv", "out.mp4", &req, &cfg, &adv2);
        assert!(!args2.iter().any(|a| a.contains("calc") || a.contains("&&")));
        assert_eq!(args2.last().map(String::as_str), Some("out.mp4"));
    }

    #[test]
    fn parse_ffmpeg_progress_us_ms_speed_eta_and_end() {
        let p = parse_ffmpeg_progress_line("out_time_us=2500000", 10.0).unwrap();
        assert!((p.percent - 25.0).abs() < 1e-9);
        assert_eq!(p.speed, 0.0);
        assert_eq!(p.eta_sec, None);

        // out_time_ms 在 ffmpeg 里实际也是微秒，绝不能按毫秒换算成 500000%。
        let p = parse_ffmpeg_progress_line("out_time_ms=5000000", 10.0).unwrap();
        assert!((p.percent - 50.0).abs() < 1e-9);

        let block =
            "frame=10\nout_time_us=5000000\nout_time_ms=5000000\nspeed=2.0x\nprogress=continue";
        let p = parse_ffmpeg_progress_line(block, 10.0).unwrap();
        assert!((p.percent - 50.0).abs() < 1e-9);
        assert!((p.speed - 2.0).abs() < 1e-9);
        assert_eq!(p.eta_sec, Some(3)); // 剩余 5 秒 / 2.0x = 2.5 → ceil 3

        let p = parse_ffmpeg_progress_line("speed=1.23x", 10.0).unwrap();
        assert!((p.speed - 1.23).abs() < 1e-9);
        assert!((p.percent - 0.0).abs() < 1e-9);

        let p = parse_ffmpeg_progress_line("progress=end", 10.0).unwrap();
        assert_eq!(p.percent, 100.0);
        assert_eq!(p.eta_sec, Some(0));

        assert!(parse_ffmpeg_progress_line("progress=continue", 10.0).is_none());
        assert!(parse_ffmpeg_progress_line("frame=1\nfps=24", 10.0).is_none());
        assert!(parse_ffmpeg_progress_line("not a progress line", 10.0).is_none());
        let overflow = parse_ffmpeg_progress_line("out_time_us=99999999", 10.0).unwrap();
        assert_eq!(overflow.percent, 100.0);
    }

    #[test]
    fn parse_ffmpeg_duration_reads_stderr_banner() {
        let line = "  Duration: 00:01:02.50, start: 0.000000, bitrate: 1280 kb/s";
        let d = parse_ffmpeg_duration(line).unwrap();
        assert!((d - 62.5).abs() < 1e-9);
        assert_eq!(parse_ffmpeg_duration("Duration: N/A, bitrate: N/A"), None);
        assert_eq!(parse_ffmpeg_duration("no duration here"), None);
    }

    #[test]
    fn build_pandoc_args_maps_formats_and_filters_dangerous_options() {
        let cfg = FormatEngineConfig::default();
        let adv = EngineAdvanced::default();
        let args = build_pandoc_args("doc.md", "doc.html", "HTML", &cfg, &adv);
        assert_eq!(
            &args[..7],
            &["doc.md", "-o", "doc.html", "-f", "gfm", "-t", "html5"]
        );
        let args = build_pandoc_args("doc.docx", "doc.txt", "TXT", &cfg, &adv);
        assert!(has_pair(&args, "-f", "docx"));
        assert!(has_pair(&args, "-t", "plain"));
        let args = build_pandoc_args("doc.htm", "doc.md", "Markdown", &cfg, &adv);
        assert!(has_pair(&args, "-f", "html"));
        assert!(has_pair(&args, "-t", "gfm"));
        let args = build_pandoc_args("book.epub", "out.docx", "DOCX", &cfg, &adv);
        assert!(has_pair(&args, "-f", "epub"));
        assert!(has_pair(&args, "-t", "docx"));

        let adv = EngineAdvanced {
            raw_config: "# pandoc comment\n--standalone\n--wrap=preserve\n-o evil.html\n--output=evil2.html\n-i evil.md\n--input evil2.md\n--toc\n--css style.css\n-oops && calc\n".into(),
            extra_args: "-o evil3.html --output=evil4.html --number-sections".into(),
        };
        let args = build_pandoc_args("doc.md", "out.html", "html", &cfg, &adv);
        assert!(has(&args, "--standalone"));
        assert!(has(&args, "--wrap=preserve"));
        assert!(has(&args, "--toc"));
        assert!(has_pair(&args, "--css", "style.css"));
        assert!(has(&args, "--number-sections"));
        for bad in [
            "evil.html",
            "evil2.html",
            "evil.md",
            "evil2.md",
            "oops",
            "calc",
            "evil3.html",
            "evil4.html",
            "&&",
        ] {
            assert!(
                !args.iter().any(|a| a == bad),
                "dangerous token leaked: {bad}"
            );
        }
        assert_eq!(args.iter().filter(|a| *a == "-o").count(), 1);
        assert_eq!(args.iter().filter(|a| *a == "--output").count(), 0);
        assert_eq!(args.iter().filter(|a| *a == "--input").count(), 0);
        assert_eq!(args.iter().filter(|a| *a == "-i").count(), 0);

        // extraArgs 带连接符时 fail-closed（parse_extra_cli_args 返回空）。
        let adv2 = EngineAdvanced {
            raw_config: String::new(),
            extra_args: "--toc && calc".into(),
        };
        let args2 = build_pandoc_args("doc.md", "out.html", "html", &cfg, &adv2);
        assert!(!args2.iter().any(|a| a.contains("calc") || a.contains("&&")));
    }

    #[test]
    fn missing_engine_errors_and_pdf_unsupported_contract() {
        let dir = temp_dir("missing-engine");
        let mut cfg = AppConfig::default();
        cfg.component_root = os_string(&dir);
        cfg.component_paths.clear();
        let ffmpeg_err = require_engine_binary("ffmpeg", &cfg).unwrap_err();
        assert_eq!(
            ffmpeg_err,
            "E_ENGINE_MISSING: ffmpeg 未安装，请到组件管理下载 FFmpeg（组件 ID: ffmpeg）"
        );
        let pandoc_err = require_engine_binary("pandoc", &cfg).unwrap_err();
        assert_eq!(
            pandoc_err,
            "E_ENGINE_MISSING: pandoc 未安装，请到组件管理下载 Pandoc（组件 ID: pandoc）"
        );
        assert!(ffmpeg_err.starts_with("E_ENGINE_MISSING"));
        assert_eq!(
            engine_for_conversion("docx", "PDF").unwrap_err(),
            "E_UNSUPPORTED: PDF 输出需要 LaTeX 引擎，本版本未内置"
        );
        assert_eq!(engine_for_conversion("png", "webp").unwrap(), "builtin");
        assert_eq!(engine_for_conversion("png", "JPG").unwrap(), "builtin");
        assert_eq!(engine_for_conversion("json", "yaml").unwrap(), "builtin");
        assert_eq!(
            engine_for_conversion("markdown", "HTML").unwrap(),
            "builtin"
        );
        assert_eq!(engine_for_conversion("docx", "html").unwrap(), "pandoc");
        assert_eq!(engine_for_conversion("md", "txt").unwrap(), "pandoc");
        assert_eq!(engine_for_conversion("mp4", "webm").unwrap(), "ffmpeg");
        assert_eq!(engine_for_conversion("mp3", "flac").unwrap(), "ffmpeg");
        assert!(engine_for_conversion("png", "mp3").is_err());
        assert!(engine_for_conversion("pdf", "html").is_err());
        assert_eq!(engine_for_conversion("pdf", "txt").unwrap(), "builtin");
        assert_eq!(engine_for_conversion("pdf", "markdown").unwrap(), "builtin");
        assert!(engine_for_conversion("pdf", "docx").is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn allowed_targets_mapping_covers_pdf_and_document_subset() {
        assert_eq!(allowed_targets_for_extension("pdf"), vec!["txt", "md"]);
        assert_eq!(allowed_targets_for_extension(".PDF"), vec!["txt", "md"]);

        let docx = allowed_targets_for_extension("docx");
        assert!(!docx.contains(&"pdf"));
        assert!(!docx.contains(&"docx"));
        assert!(docx.contains(&"html"));
        assert!(docx.contains(&"md"));

        let markdown = allowed_targets_for_extension("markdown");
        assert!(!markdown.contains(&"pdf"));
        assert!(!markdown.contains(&"md"));
        assert!(markdown.contains(&"html"));
        assert_eq!(
            allowed_targets_for_extension("jpeg"),
            allowed_targets_for_extension("jpg")
        );
        assert!(!allowed_targets_for_extension("jpg").contains(&"jpg"));
        assert!(!allowed_targets_for_extension("csv").contains(&"toml"));
        assert!(!allowed_targets_for_extension("unknown-ext").contains(&"pdf"));
    }

    #[test]
    fn converter_formats_command_exposes_pdf_and_documents() {
        let formats = converter_get_formats();
        assert_eq!(formats["pdf"], serde_json::json!(["txt", "md"]));
        let docx = formats["docx"].as_array().unwrap();
        assert!(!docx.iter().any(|value| value == "pdf"));
        assert!(!docx.iter().any(|value| value == "docx"));
        assert!(formats["mp4"]
            .as_array()
            .unwrap()
            .iter()
            .any(|value| value.as_str() == Some("webm")));
    }

    #[test]
    fn pdf_text_layer_extracts_to_txt_and_markdown() {
        let dir = temp_dir("pdf-text");
        let pdf = dir.join("sample.pdf");
        fs::write(&pdf, build_text_pdf(&["Hello PDF", "Second page"])).unwrap();

        let txt = dir.join("sample.txt");
        convert_builtin(&pdf, &txt, &request(&pdf, "TXT")).unwrap();
        let txt_text = fs::read_to_string(&txt).unwrap();
        assert!(txt_text.contains("Hello PDF"));
        assert!(txt_text.contains("Second page"));
        assert!(!txt_text.contains("---"));

        let md = dir.join("sample.md");
        convert_builtin(&pdf, &md, &request(&pdf, "Markdown")).unwrap();
        let md_text = fs::read_to_string(&md).unwrap();
        assert!(md_text.contains("Hello PDF"));
        assert!(md_text.contains("Second page"));
        assert!(md_text.contains("\n\n---\n\n"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn pdf_without_text_layer_is_rejected_without_empty_output() {
        let dir = temp_dir("pdf-empty");
        let pdf = dir.join("scan.pdf");
        fs::write(&pdf, build_text_pdf(&[""])).unwrap();
        let output = dir.join("scan.txt");
        let err = convert_builtin(&pdf, &output, &request(&pdf, "txt")).unwrap_err();
        assert_eq!(err, E_PDF_NO_TEXT_LAYER);
        assert!(!output.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn pdf_encrypted_errors_classify_to_stable_code() {
        use pdf_extract::{Error as PdfError, OutputError};
        assert_eq!(
            classify_pdf_extract_error(&OutputError::PdfError(PdfError::InvalidPassword)),
            E_PDF_ENCRYPTED
        );
        assert_eq!(
            classify_pdf_extract_error(&OutputError::PdfError(PdfError::AlreadyEncrypted)),
            E_PDF_ENCRYPTED
        );
        assert_eq!(
            classify_pdf_extract_error(&OutputError::PdfError(
                PdfError::UnsupportedSecurityHandler(vec![1, 2, 3])
            )),
            E_PDF_ENCRYPTED
        );
        let parse = classify_pdf_extract_error(&OutputError::PdfError(PdfError::Syntax(
            "not a pdf".into(),
        )));
        assert!(parse.starts_with("E_PDF_PARSE"));
    }

    #[test]
    fn plugin_gate_disables_converter_and_engine_status_reports_it() {
        let dir = temp_dir("plugin-gate");
        let mut cfg = AppConfig::default();
        cfg.component_root = os_string(&dir);
        cfg.component_paths.clear();
        assert!(plugin_allows_converter(&cfg).is_ok());
        let status = engine_status_for_config(&cfg);
        assert!(status.plugin_enabled);
        assert!(!status.ffmpeg_available);
        assert!(!status.pandoc_available);
        assert!(status.ffmpeg_path.is_none());
        assert!(status.message.contains("FFmpeg"));

        cfg.plugin_states.insert(
            CONVERTER_PLUGIN_ID.into(),
            crate::app_state::PluginState {
                enabled: false,
                pinned: true,
            },
        );
        let err = plugin_allows_converter(&cfg).unwrap_err();
        assert!(err.starts_with("E_PLUGIN_DISABLED"));
        assert!(err.contains(CONVERTER_PLUGIN_ID));
        let status = engine_status_for_config(&cfg);
        assert!(!status.plugin_enabled);
        assert!(status.message.contains("已禁用"));
        // 队列为空时，禁用配置回调返回 0。
        assert_eq!(on_config_changed(&cfg), 0);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn conflict_policies_rename_overwrite_skip_on_existing_target() {
        let dir = temp_dir("conflict");
        let target = dir.join("report.txt");
        fs::write(&target, b"old").unwrap();
        assert_eq!(
            plan_conflict_path(&target, "skip"),
            ConflictResolution::Skip(target.clone())
        );
        assert_eq!(
            plan_conflict_path(&target, "overwrite"),
            ConflictResolution::Overwrite(target.clone())
        );
        let renamed = dir.join("report (1).txt");
        assert_eq!(
            plan_conflict_path(&target, "rename"),
            ConflictResolution::Rename(renamed.clone())
        );
        assert_eq!(
            plan_conflict_path(&target, "unknown-policy"),
            ConflictResolution::Rename(renamed.clone())
        );
        fs::write(&renamed, b"one").unwrap();
        assert_eq!(
            plan_conflict_path(&target, "rename"),
            ConflictResolution::Rename(dir.join("report (2).txt"))
        );
        let missing = dir.join("new.txt");
        assert_eq!(
            plan_conflict_path(&missing, "skip"),
            ConflictResolution::Use(missing.clone())
        );
        assert_eq!(normalize_conflict_policy(None), "rename");
        assert_eq!(normalize_conflict_policy(Some("SKIP")), "skip");
        assert_eq!(normalize_conflict_policy(Some("overwrite")), "overwrite");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn output_path_resolution_respects_same_source_request_dir_and_markdown_ext() {
        let dir = temp_dir("output-path");
        let source = dir.join("notes.markdown");
        let mut cfg = AppConfig::default();
        cfg.module_dirs.converter_output = os_string(&dir.join("configured"));

        let req = request(&source, "HTML");
        let path = output_path_for(&source, "markdown", &req, &cfg).unwrap();
        assert_eq!(path, dir.join("configured").join("notes.md"));
        let path = output_path_for(&source, "HTML", &req, &cfg).unwrap();
        assert_eq!(path, dir.join("configured").join("notes.html"));

        let mut req_same = request(&source, "JPG");
        req_same.same_source = Some(true);
        let path = output_path_for(&source, "JPG", &req_same, &cfg).unwrap();
        assert_eq!(path, dir.join("notes.jpg"));

        let custom = dir.join("custom-out");
        let mut req_custom = request(&source, "WebP");
        req_custom.output_dir = Some(os_string(&custom));
        let path = output_path_for(&source, "WebP", &req_custom, &cfg).unwrap();
        assert_eq!(path, custom.join("notes.webp"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn probe_paths_filters_non_files_and_classifies_kind_targets() {
        let dir = temp_dir("probe");
        let files = [
            ("photo.PNG", "image"),
            ("voice.mp3", "audio"),
            ("clip.mp4", "video"),
            ("report.docx", "doc"),
            ("data.json", "data"),
        ];
        let mut paths: Vec<String> = Vec::new();
        for (name, _) in files {
            let p = dir.join(name);
            fs::write(&p, b"0123456789").unwrap();
            paths.push(os_string(&p));
        }
        paths.push(os_string(&dir.join("missing.png")));
        paths.push(os_string(&dir));
        let infos = converter_probe_paths(paths);
        assert_eq!(infos.len(), files.len());
        for (info, (name, kind)) in infos.iter().zip(files) {
            assert_eq!(info.name, name);
            assert_eq!(info.kind, kind);
            assert_eq!(info.size_bytes, 10);
            assert_eq!(info.ext, extension_lower(Path::new(name)));
            let expected = match kind {
                "image" => vec!["JPG", "WebP", "BMP", "ICO", "GIF", "TIFF"],
                "audio" => vec!["WAV", "FLAC", "AAC", "OGG"],
                "video" => vec!["MKV", "WebM", "GIF"],
                "doc" => vec!["HTML", "TXT", "EPUB", "Markdown"],
                _ => vec!["YAML", "TOML", "CSV"],
            };
            assert_eq!(info.suggested_targets, expected);
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn models_serialize_with_camel_case_contract() {
        let task = ConvertTask {
            id: "convert-1".into(),
            source_path: "C:\\in.png".into(),
            output_path: Some("C:\\out.webp".into()),
            file_name: "in.png".into(),
            kind: "image".into(),
            from_format: "png".into(),
            target_format: "webp".into(),
            status: "pending".into(),
            progress: 0.0,
            speed: 0.0,
            speed_text: String::new(),
            eta_sec: None,
            error: None,
            message: None,
            created_at_ms: 123,
            started_at_ms: None,
            finished_at_ms: None,
            size_bytes: 42,
            output_size_bytes: None,
            engine: "builtin".into(),
        };
        let value = serde_json::to_value(&task).unwrap();
        assert_eq!(value["sourcePath"], "C:\\in.png");
        assert_eq!(value["outputPath"], "C:\\out.webp");
        assert_eq!(value["targetFormat"], "webp");
        assert_eq!(value["speedText"], "");
        assert_eq!(value["etaSec"], serde_json::Value::Null);
        assert_eq!(value["createdAtMs"], 123);
        assert_eq!(value["sizeBytes"], 42);
        assert_eq!(value["outputSizeBytes"], serde_json::Value::Null);
        assert!(value.get("target_format").is_none());

        let req: ConvertRequest = serde_json::from_str(
            r#"{"inputPath":"a.png","targetFormat":"JPG","sameSource":true,"maxWidth":800,"audioBitrateKbps":128}"#,
        )
        .unwrap();
        assert_eq!(req.input_path, "a.png");
        assert_eq!(req.target_format, "JPG");
        assert_eq!(req.same_source, Some(true));
        assert_eq!(req.max_width, Some(800));
        assert_eq!(req.audio_bitrate_kbps, Some(128));
        assert_eq!(req.conflict_policy, None);

        let info = ConverterFileInfo {
            path: "a".into(),
            name: "a".into(),
            ext: "png".into(),
            kind: "image".into(),
            size_bytes: 1,
            suggested_targets: vec!["PNG".into()],
        };
        let iv = serde_json::to_value(info).unwrap();
        assert_eq!(iv["sizeBytes"], 1);
        assert_eq!(iv["suggestedTargets"][0], "PNG");
    }
}
