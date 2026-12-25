//! Useful Tool Phase 2B — 预装插件 `useful.video-downloader` 的 yt-dlp 真实引擎。
//!
//! 覆盖四块：
//! 1. yt-dlp 参数构建（代理 / cookies / 画质 / 容器 / 字幕 / 元数据 / ffmpeg / 高级配置）；
//! 2. `--dump-single-json` 的解析（`VideoInfo` / `VideoFormat` / `SubtitleTrack`）；
//! 3. 下载队列模型 + 真子进程生命周期（进度解析、日志事件、取消、队列串行调度）；
//! 4. 引擎状态探测与插件 gating。
//!
//! 所有「纯函数」都可单独测试；真正 spawn yt-dlp 的路径在命令入口里。
//! 本模块不会在模块加载时访问网络或启动进程。

use once_cell::sync::{Lazy, OnceCell};
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::app_state::{AppConfig, AppState};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::{mpsc, watch};

/* --------------------------------------------------------------------------
Public constants & events
-------------------------------------------------------------------------- */

pub const VIDEO_PLUGIN_ID: &str = "useful.video-downloader";
pub const VIDEO_TASK_EVENT: &str = "useful-tool://video-task";
pub const VIDEO_LOG_EVENT: &str = "useful-tool://video-log";
pub const VIDEO_QUEUE_EVENT: &str = "useful-tool://video-queue";

/// yt-dlp `--progress-template` 的自定义机器可读进度行标记。
const PROGRESS_MARKER: &str = "__UT_PROGRESS__";
/// `download:` 前缀表示只替换下载阶段的进度输出；字段含义依次是
/// 百分比 / 已下载字节 / 总字节 / 估算总字节 / 速度(B/s) / 剩余秒数。
const PROGRESS_TEMPLATE: &str = "download:__UT_PROGRESS__ %(progress._percent_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s";
const MAX_CONCURRENT_DOWNLOADS: usize = 1;
const MAX_TASK_LOG_LINES: usize = 200;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// yt-dlp 是 Python 程序：Windows 下必须强制 UTF-8，否则中文路径/标题会按系统 ANSI
/// 代码页处理，轻则日志乱码，重则触发 `[Errno 22] Invalid argument` 导致下载失败。
pub const YTDLP_ENV_PAIRS: [(&str, &str); 2] =
    [("PYTHONUTF8", "1"), ("PYTHONIOENCODING", "utf-8:replace")];

/// yt-dlp 字幕被站点限流时的日志特征；命中后允许去掉字幕参数重试一次视频本体。
const SUBTITLE_RATE_LIMIT_MARKER: &str = "Unable to download video subtitles";
/// 字幕降级重试后的统一提示（写入日志，前端据此 toast）。
pub const SUBTITLE_RATE_LIMIT_NOTICE: &str = "字幕被限流 (429) 已自动跳过，继续下载视频";
/// 封面后处理失败降级重试后的统一提示（写入日志，前端据此 toast）。
pub const THUMBNAIL_FALLBACK_NOTICE: &str = "封面保存失败，已保留视频本体";

/* --------------------------------------------------------------------------
Data model (serde camelCase —— 与前端 TS 的字段名逐一对齐)
-------------------------------------------------------------------------- */

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoFormat {
    pub format_id: String,
    pub ext: String,
    pub resolution: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub vcodec: Option<String>,
    pub acodec: Option<String>,
    pub filesize: Option<u64>,
    pub filesize_approx: Option<u64>,
    pub tbr: Option<f64>,
    pub protocol: Option<String>,
    pub note: Option<String>,
    pub quality_label: Option<String>,
    pub has_video: bool,
    pub has_audio: bool,
}

impl Default for VideoFormat {
    fn default() -> Self {
        Self {
            format_id: String::new(),
            ext: String::new(),
            resolution: String::new(),
            width: None,
            height: None,
            fps: None,
            vcodec: None,
            acodec: None,
            filesize: None,
            filesize_approx: None,
            tbr: None,
            protocol: None,
            note: None,
            quality_label: None,
            has_video: false,
            has_audio: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SubtitleTrack {
    pub lang: String,
    pub name: String,
    pub ext: String,
    /// 来自 yt-dlp 的 `automatic_captions`（自动生成）时为 true。
    pub is_auto: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoInfo {
    pub id: String,
    pub title: String,
    pub description: String,
    pub uploader: String,
    pub uploader_url: Option<String>,
    pub duration_sec: f64,
    pub thumbnail: Option<String>,
    pub view_count: Option<u64>,
    pub like_count: Option<u64>,
    pub is_live: bool,
    pub formats: Vec<VideoFormat>,
    pub subtitles: Vec<SubtitleTrack>,
    // 页面结果卡用得上的补充字段（都来自 yt-dlp 的原始 JSON，缺省为 None/空）。
    pub webpage_url: Option<String>,
    pub upload_date: Option<String>,
    pub duration_string: Option<String>,
    pub comment_count: Option<u64>,
    pub channel_follower_count: Option<u64>,
    pub tags: Vec<String>,
    /// Phase 2C-Hotfix2.1：本次解析实际使用的 Cookie 策略标签（如 `自动 · 空 Cookie`）。
    pub cookie_strategy: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoProgress {
    pub percent: f64,
    pub download_speed_bps: u64,
    pub eta_sec: Option<u64>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
}

/// 兼容别名：进度解析器返回的就是队列里的 `VideoProgress`。
pub type YtDlpProgress = VideoProgress;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoTask {
    pub id: String,
    pub url: String,
    pub title: String,
    pub thumbnail: Option<String>,
    pub status: String,
    pub progress: VideoProgress,
    pub file_path: Option<String>,
    pub file_size: Option<u64>,
    pub format_summary: String,
    pub subtitle_langs: Vec<String>,
    /// Phase 2C-Hotfix2.1：本次下载实际使用的 Cookie 策略标签。
    pub cookie_strategy: String,
    pub error: Option<String>,
    pub created_at_ms: u64,
    pub started_at_ms: Option<u64>,
    pub finished_at_ms: Option<u64>,
    /// 只做进程内快照/日志用途，不随队列事件序列化（避免队列 payload 过大）。
    #[serde(skip)]
    pub log: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoEngineStatus {
    pub available: bool,
    pub version: Option<String>,
    pub path: Option<String>,
    pub ffmpeg_available: bool,
    pub ffmpeg_path: Option<String>,
    pub message: String,
    pub plugin_enabled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoDownloadRequest {
    pub url: String,
    pub title: Option<String>,
    pub thumbnail: Option<String>,
    /// 来自 `VideoInfo.formats[i].formatId` 的精确格式 id。
    pub format_id: Option<String>,
    /// UI 画质档位：`"2160p"` / `"1080p"` / `"720p"` / `"audio"`（也可只写高度，如 `"1080"`）。
    pub quality: Option<String>,
    pub audio_only: bool,
    /// `"mp4"` / `"mkv"` / `"webm"` / `"best"`；空串时回落到 YtDlpConfig.format。
    pub container: String,
    pub embed_subs: Option<bool>,
    pub embed_thumbnail: Option<bool>,
    pub embed_metadata: Option<bool>,
    pub subtitle_langs: Vec<String>,
    /// 可选：覆盖 moduleDirs.ytdlpDownload。
    pub output_dir: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VideoLogEvent {
    pub task_id: String,
    pub line: String,
    pub level: String,
    pub stream: String,
    pub timestamp_ms: u64,
}

/// Cookie 路由决策：`strategy_label` 回传前端展示，`args` 原样拼进 yt-dlp argv。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct CookieDecision {
    pub strategy_label: String,
    pub args: Vec<String>,
}

/* --------------------------------------------------------------------------
URL 校验
-------------------------------------------------------------------------- */

/// 只接受 http:// 或 https:// 开头的普通 URL；必须带 host，不能有空白/控制字符，
/// 也不能以 `-` 开头（防止被 yt-dlp 当成命令行选项）。
pub fn validate_video_url(raw: &str) -> Result<String, String> {
    let url = raw.trim();
    if url.is_empty() {
        return Err("E_INVALID_URL: 视频链接不能为空".into());
    }
    if url.len() > 8192 {
        return Err("E_INVALID_URL: 视频链接过长".into());
    }
    if url.starts_with('-') {
        return Err("E_INVALID_URL: 视频链接不能以 - 开头".into());
    }
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("E_INVALID_URL: 视频链接不能包含空白或控制字符".into());
    }
    let lower = url.to_ascii_lowercase();
    let rest = if lower.starts_with("https://") {
        &url[8..]
    } else if lower.starts_with("http://") {
        &url[7..]
    } else {
        return Err("E_INVALID_URL: 仅支持 http:// 或 https:// 开头的视频链接".into());
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host.is_empty() {
        return Err("E_INVALID_URL: 视频链接缺少主机名".into());
    }
    Ok(url.to_string())
}

/* --------------------------------------------------------------------------
数值 / 时间等小工具
-------------------------------------------------------------------------- */

static SIZE_TOKEN_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)^\s*~?\s*([0-9]+(?:\.[0-9]+)?)\s*([a-z]+)?\s*(?:/\s*s)?\s*$").unwrap()
});

/// 把 yt-dlp 打印的体量词（`10.00MiB` / `1.23MiB/s` / `500KiB` / `2GB` …）转成字节。
/// 二进制单位按 1024 进；纯数字（无单位）按字节。无法识别或 `Unknown` 返回 None。
pub fn parse_size_to_bytes(token: &str) -> Option<u64> {
    let t = token.trim().trim_matches(|c| c == ',' || c == '"');
    if t.is_empty() {
        return None;
    }
    let caps = SIZE_TOKEN_RE.captures(t)?;
    let value: f64 = caps.get(1)?.as_str().parse().ok()?;
    let unit = caps
        .get(2)
        .map(|m| m.as_str().to_ascii_lowercase())
        .unwrap_or_default();
    let mult: f64 = match unit.as_str() {
        "" | "b" => 1.0,
        "k" | "kb" | "kib" => 1024.0,
        "m" | "mb" | "mib" => 1024.0 * 1024.0,
        "g" | "gb" | "gib" => 1024.0 * 1024.0 * 1024.0,
        "t" | "tb" | "tib" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        _ => return None,
    };
    let bytes = value * mult;
    if !bytes.is_finite() || bytes < 0.0 {
        return None;
    }
    Some(bytes.round() as u64)
}

/// 解析 `HH:MM:SS` / `MM:SS` / `SS` 形式的 ETA（`Unknown` → None）。
pub fn parse_eta_secs(token: &str) -> Option<u64> {
    let t = token.trim();
    if t.is_empty() || t.eq_ignore_ascii_case("unknown") || t == "--:--" || t == "NA" {
        return None;
    }
    let mut total: u64 = 0;
    let mut parts = 0usize;
    for part in t.split(':') {
        let value: u64 = part.trim().parse().ok()?;
        total = total.saturating_mul(60).saturating_add(value);
        parts += 1;
    }
    if parts == 0 {
        None
    } else {
        Some(total)
    }
}

fn parse_float_or_na(token: &str) -> Option<f64> {
    let t = token.trim();
    if t.is_empty()
        || t.eq_ignore_ascii_case("na")
        || t.eq_ignore_ascii_case("n/a")
        || t.eq_ignore_ascii_case("none")
        || t.eq_ignore_ascii_case("unknown")
    {
        return None;
    }
    t.parse::<f64>().ok()
}

/// 速度的可读文本（给 UI 的 speedText 兜底用）。
pub fn format_speed_text(bps: u64) -> String {
    if bps == 0 {
        return "—".into();
    }
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    let v = bps as f64;
    if v >= GB {
        format!("{:.2} GB/s", v / GB)
    } else if v >= MB {
        format!("{:.1} MB/s", v / MB)
    } else if v >= KB {
        format!("{:.1} KB/s", v / KB)
    } else {
        format!("{bps} B/s")
    }
}

/// ETA 的可读文本（`—` 表示未知）。
pub fn format_eta_text(secs: Option<u64>) -> String {
    match secs {
        None => "—".into(),
        Some(s) => {
            let h = s / 3600;
            let m = (s % 3600) / 60;
            let sec = s % 60;
            if h > 0 {
                format!("{h:02}:{m:02}:{sec:02}")
            } else {
                format!("{m:02}:{sec:02}")
            }
        }
    }
}

/// 把秒数格式化成 `18:42` / `1:02:03`。
pub fn format_duration_secs(secs: f64) -> String {
    if !secs.is_finite() || secs <= 0.0 {
        return "00:00".into();
    }
    let total = secs.trunc() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

fn parse_duration_text(raw: &str) -> Option<f64> {
    let mut total = 0.0f64;
    let mut parts = 0usize;
    for part in raw.split(':') {
        let value: f64 = part.trim().parse().ok()?;
        total = total * 60.0 + value;
        parts += 1;
    }
    if parts == 0 {
        None
    } else {
        Some(total)
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/* --------------------------------------------------------------------------
yt-dlp JSON → VideoInfo
-------------------------------------------------------------------------- */

fn json_u64(value: Option<&serde_json::Value>) -> Option<u64> {
    match value? {
        serde_json::Value::Number(n) => n.as_u64().or_else(|| {
            n.as_f64()
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|v| v.round() as u64)
        }),
        serde_json::Value::String(s) => s.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn json_f64(value: Option<&serde_json::Value>) -> Option<f64> {
    match value? {
        serde_json::Value::Number(n) => n.as_f64(),
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn value_str(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn parse_video_format(value: &serde_json::Value) -> Option<VideoFormat> {
    if !value.is_object() {
        return None;
    }
    let format_id = value_str(value, "format_id").unwrap_or_default();
    let ext = value_str(value, "ext").unwrap_or_default();
    let width = json_u64(value.get("width")).and_then(|v| u32::try_from(v).ok());
    let height = json_u64(value.get("height")).and_then(|v| u32::try_from(v).ok());
    let fps = json_f64(value.get("fps"));

    let vcodec = value_str(value, "vcodec").filter(|s| !s.eq_ignore_ascii_case("none"));
    let acodec = value_str(value, "acodec").filter(|s| !s.eq_ignore_ascii_case("none"));

    let mut resolution = value_str(value, "resolution").unwrap_or_default();
    if resolution.is_empty() {
        resolution = match (width, height) {
            (Some(w), Some(h)) => format!("{w}x{h}"),
            _ => {
                if vcodec.is_none() && acodec.is_some() {
                    "audio only".into()
                } else {
                    String::new()
                }
            }
        };
    }

    let audio_only_label = resolution.to_ascii_lowercase().contains("audio only");
    let has_video = vcodec.is_some() || width.is_some() || height.is_some();
    let has_audio = acodec.is_some() || (vcodec.is_none() && audio_only_label);

    let quality_label = if let Some(h) = height {
        Some(format!("{h}p"))
    } else if audio_only_label {
        Some("audio".into())
    } else {
        None
    };

    Some(VideoFormat {
        format_id,
        ext,
        resolution,
        width,
        height,
        fps,
        vcodec,
        acodec,
        filesize: json_u64(value.get("filesize")),
        filesize_approx: json_u64(value.get("filesize_approx")),
        tbr: json_f64(value.get("tbr")),
        protocol: value_str(value, "protocol"),
        note: value_str(value, "format_note").or_else(|| value_str(value, "note")),
        quality_label,
        has_video,
        has_audio,
    })
}

fn format_rank(f: &VideoFormat) -> (u8, u32, u32, u64) {
    (
        u8::from(f.has_video),
        f.height.unwrap_or(0),
        (f.fps.unwrap_or(0.0).max(0.0) * 1000.0) as u32,
        (f.tbr.unwrap_or(0.0).max(0.0) * 1000.0) as u64,
    )
}

fn parse_subtitle_tracks(value: Option<&serde_json::Value>, is_auto: bool) -> Vec<SubtitleTrack> {
    let Some(map) = value.and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (lang, entries) in map {
        let Some(list) = entries.as_array() else {
            continue;
        };
        let mut best: Option<(u8, String, String)> = None;
        for entry in list {
            let ext = value_str(entry, "ext").unwrap_or_else(|| "vtt".into());
            let score = match ext.to_ascii_lowercase().as_str() {
                "vtt" => 5,
                "srt" => 4,
                "json3" => 3,
                "json" => 2,
                "txt" => 1,
                _ => 0,
            };
            let name = value_str(entry, "name").unwrap_or_default();
            if best.as_ref().map(|b| score > b.0).unwrap_or(true) {
                best = Some((score, ext, name));
            }
        }
        if let Some((_, ext, name)) = best {
            out.push(SubtitleTrack {
                lang: lang.clone(),
                name: if name.is_empty() { lang.clone() } else { name },
                ext,
                is_auto,
            });
        }
    }
    out.sort_by(|a, b| a.lang.cmp(&b.lang));
    out
}

fn format_upload_date(raw: &str) -> String {
    let t = raw.trim();
    if t.len() == 8 && t.chars().all(|c| c.is_ascii_digit()) {
        format!("{}-{}-{}", &t[0..4], &t[4..6], &t[6..8])
    } else {
        t.to_string()
    }
}

/// 解析 `yt-dlp --dump-single-json` 的 stdout。
///
/// 宽容处理：顶层数组（取第一条）、播放列表对象（取 entries[0]）、以及 JSON 前
/// 混入少量非 JSON 输出的情况。解析不出来时返回带 `E_YTDLP_BAD_JSON:` 的错误。
pub fn parse_ytdlp_json(raw: &str) -> Result<VideoInfo, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("E_YTDLP_BAD_JSON: yt-dlp 输出为空".into());
    }

    let mut value: serde_json::Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(first_err) => {
            let start = trimmed.find(|c| c == '{' || c == '[');
            let end = trimmed.rfind(|c| c == '}' || c == ']');
            match (start, end) {
                (Some(s), Some(e)) if s < e => serde_json::from_str(&trimmed[s..=e])
                    .map_err(|e| format!("E_YTDLP_BAD_JSON: {e}"))?,
                _ => return Err(format!("E_YTDLP_BAD_JSON: {first_err}")),
            }
        }
    };

    if let serde_json::Value::Array(items) = &value {
        value = items
            .first()
            .cloned()
            .ok_or_else(|| "E_YTDLP_BAD_JSON: 顶层数组为空".to_string())?;
    }
    // 播放列表：顶层没有 formats，但 entries 是数组 → 取第一条视频。
    if value.get("formats").and_then(|v| v.as_array()).is_none() {
        if let Some(first) = value
            .get("entries")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
        {
            value = first.clone();
        }
    }

    let obj = value
        .as_object()
        .ok_or_else(|| "E_YTDLP_BAD_JSON: 顶层不是 JSON 对象".to_string())?;

    if let Some(err) = obj.get("error").and_then(|v| v.as_str()) {
        if !err.trim().is_empty() {
            return Err(format!("E_YTDLP_FAILED: {err}"));
        }
    }

    let id = value_str(&value, "id").unwrap_or_default();
    let mut title = value_str(&value, "title")
        .or_else(|| value_str(&value, "fulltitle"))
        .unwrap_or_default();
    if title.is_empty() {
        title = id.clone();
    }
    if id.is_empty() && title.is_empty() {
        return Err("E_YTDLP_BAD_JSON: 缺少 id/title 字段".into());
    }

    let mut formats: Vec<VideoFormat> = obj
        .get("formats")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(parse_video_format).collect())
        .unwrap_or_default();
    formats.sort_by_key(|f| std::cmp::Reverse(format_rank(f)));

    let mut subtitles = parse_subtitle_tracks(obj.get("subtitles"), false);
    subtitles.extend(parse_subtitle_tracks(obj.get("automatic_captions"), true));

    let thumbnail = value_str(&value, "thumbnail").or_else(|| {
        obj.get("thumbnails")
            .and_then(|v| v.as_array())
            .and_then(|a| a.iter().rev().find_map(|t| value_str(t, "url")))
    });

    let duration_sec = json_f64(obj.get("duration"))
        .or_else(|| value_str(&value, "duration_string").and_then(|s| parse_duration_text(&s)))
        .unwrap_or(0.0);

    let uploader = value_str(&value, "uploader")
        .or_else(|| value_str(&value, "channel"))
        .or_else(|| value_str(&value, "uploader_id"))
        .unwrap_or_default();
    let uploader_url =
        value_str(&value, "uploader_url").or_else(|| value_str(&value, "channel_url"));
    let is_live = obj
        .get("is_live")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || value_str(&value, "live_status")
            .map(|s| s == "is_live")
            .unwrap_or(false);
    let upload_date = value_str(&value, "upload_date").map(|s| format_upload_date(&s));
    let duration_string = value_str(&value, "duration_string")
        .or_else(|| (duration_sec > 0.0).then(|| format_duration_secs(duration_sec)));
    let tags = obj
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    Ok(VideoInfo {
        id,
        title,
        description: value_str(&value, "description").unwrap_or_default(),
        uploader,
        uploader_url,
        duration_sec,
        thumbnail,
        view_count: json_u64(obj.get("view_count")),
        like_count: json_u64(obj.get("like_count")),
        is_live,
        formats,
        subtitles,
        webpage_url: value_str(&value, "webpage_url"),
        upload_date,
        duration_string,
        comment_count: json_u64(obj.get("comment_count")),
        channel_follower_count: json_u64(obj.get("channel_follower_count")),
        tags,
        cookie_strategy: String::new(),
    })
}

/* --------------------------------------------------------------------------
进度行 / 目标文件解析
-------------------------------------------------------------------------- */

fn parse_percent_token(token: &str) -> Option<f64> {
    let t = token.trim().trim_end_matches('%').trim();
    let value: f64 = t.parse().ok()?;
    if value.is_finite() {
        Some(value.clamp(0.0, 100.0))
    } else {
        None
    }
}

fn parse_custom_progress(rest: &str) -> Option<VideoProgress> {
    let parts: Vec<&str> = rest.split('|').collect();
    if parts.len() < 6 {
        return None;
    }
    let percent = parse_percent_token(parts[0])?;
    let downloaded = parse_float_or_na(parts[1]).unwrap_or(0.0).round() as u64;
    let total_bytes = parse_float_or_na(parts[2]).unwrap_or(0.0).round() as u64;
    let total_estimate = parse_float_or_na(parts[3]).unwrap_or(0.0).round() as u64;
    let speed = parse_float_or_na(parts[4]).unwrap_or(0.0).round() as u64;
    let eta = parse_float_or_na(parts[5]).map(|v| v.round() as u64);
    let total = if total_bytes > 0 {
        total_bytes
    } else {
        total_estimate
    };
    let downloaded_bytes = if downloaded > 0 {
        downloaded
    } else if total > 0 {
        ((percent / 100.0) * total as f64).round() as u64
    } else {
        0
    };
    Some(VideoProgress {
        percent,
        download_speed_bps: speed,
        eta_sec: eta,
        downloaded_bytes,
        total_bytes: total,
    })
}

/// 解析 yt-dlp 的一行进度输出。支持：
/// - 自定义 `--progress-template` 的 `__UT_PROGRESS__ 12.3%|已下载|总|估算|速度|ETA`
/// - yt-dlp 默认文本：`[download]  12.3% of   10.00MiB at    1.23MiB/s ETA 00:10`
/// - 完成行：`[download] 100% of 3.2MiB in 00:05`
/// - `~` 估算总量、`Unknown` 速度/ETA、KiB/MiB/GiB 等单位。
pub fn parse_ytdlp_progress(line: &str) -> Option<YtDlpProgress> {
    let text = line.trim();
    if let Some(idx) = text.find(PROGRESS_MARKER) {
        let rest = text[idx + PROGRESS_MARKER.len()..]
            .trim_start_matches(|c: char| c == ':' || c.is_whitespace());
        if let Some(p) = parse_custom_progress(rest) {
            return Some(p);
        }
    }

    let idx = text.find("[download]")?;
    let body = text[idx + "[download]".len()..].trim();
    let mut tokens = body.split_whitespace();
    let first = tokens.next()?;
    if !first.ends_with('%') {
        return None;
    }
    let percent = parse_percent_token(first)?;

    let mut total_bytes: u64 = 0;
    let mut speed: u64 = 0;
    let mut eta: Option<u64> = None;

    while let Some(tok) = tokens.next() {
        match tok.to_ascii_lowercase().as_str() {
            "of" => {
                let mut size_tok = tokens.next()?;
                if size_tok == "~" {
                    size_tok = tokens.next().unwrap_or("");
                }
                total_bytes = parse_size_to_bytes(size_tok).unwrap_or(0);
            }
            "at" => {
                if let Some(s) = tokens.next() {
                    speed = parse_size_to_bytes(s).unwrap_or(0);
                }
            }
            "eta" => {
                if let Some(e) = tokens.next() {
                    eta = parse_eta_secs(e);
                }
            }
            "in" => {
                // `[download] 100% of 3.2MiB in 00:05` → 完成行没有 ETA。
                let _ = tokens.next();
                eta = None;
            }
            _ => {}
        }
    }

    let downloaded_bytes = if total_bytes > 0 {
        ((percent / 100.0) * total_bytes as f64).round() as u64
    } else {
        0
    };
    Some(VideoProgress {
        percent,
        download_speed_bps: speed,
        eta_sec: eta,
        downloaded_bytes,
        total_bytes,
    })
}

/// 从 yt-dlp 的日志行里解析出最终目标文件路径。
///
/// 覆盖：`[download] Destination: ...` / `[ExtractAudio] Destination: ...` /
/// `[Merger] Merging formats into "..."` / `[download] ... has already been downloaded`。
pub fn parse_destination(line: &str) -> Option<String> {
    let text = line.trim();
    if let Some(idx) = text.find("Destination: ") {
        let path = text[idx + "Destination: ".len()..]
            .trim()
            .trim_matches('"')
            .trim();
        if !path.is_empty() {
            return Some(path.to_string());
        }
    }
    for phrase in ["Merging formats into ", "merging formats into "] {
        if let Some(idx) = text.find(phrase) {
            let path = text[idx + phrase.len()..].trim().trim_matches('"').trim();
            if !path.is_empty() {
                return Some(path.to_string());
            }
        }
    }
    if text.contains("has already been downloaded") {
        let after = text.strip_prefix("[download]").unwrap_or(text).trim();
        let suffix = " has already been downloaded";
        if let Some(idx) = after.find(suffix) {
            let path = after[..idx].trim().trim_matches('"').trim();
            if !path.is_empty() {
                return Some(path.to_string());
            }
        }
    }
    None
}

/* --------------------------------------------------------------------------
命令行参数构建
-------------------------------------------------------------------------- */

/// 把 engineAdvanced.rawConfig / extraArgs 的文本切成独立 argv token。
/// 支持单/双引号包住带空格参数，整行 `#` 注释忽略；不做 shell 展开。
pub fn tokenize_cli(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let mut cur = String::new();
        let mut in_single = false;
        let mut in_double = false;
        let mut has_token = false;
        let mut chars = line.chars().peekable();
        while let Some(ch) = chars.next() {
            match ch {
                '\'' if !in_double => {
                    in_single = !in_single;
                    has_token = true;
                }
                '"' if !in_single => {
                    in_double = !in_double;
                    has_token = true;
                }
                '#' if !in_single && !in_double && cur.is_empty() => break,
                c if c.is_whitespace() && !in_single && !in_double => {
                    if has_token || !cur.is_empty() {
                        out.push(std::mem::take(&mut cur));
                        has_token = false;
                    }
                }
                c => {
                    cur.push(c);
                    has_token = true;
                }
            }
        }
        if has_token || !cur.is_empty() {
            out.push(cur);
        }
    }
    out
}

fn normalize_proxy_url(raw: &str) -> Option<String> {
    let v = raw.trim();
    if v.is_empty() {
        return None;
    }
    if v.contains("://") {
        Some(v.to_string())
    } else {
        Some(format!("http://{v}"))
    }
}

/// 从一组 lookup 里按优先级（HTTPS → HTTP → ALL_PROXY）挑系统代理 URL。
/// 单独抽出来便于单测（生产传入闭包读取环境变量）。
pub fn system_proxy_from_lookup<F: Fn(&str) -> Option<String>>(lookup: F) -> Option<String> {
    for key in [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ] {
        if let Some(v) = lookup(key) {
            if let Some(url) = normalize_proxy_url(&v) {
                return Some(url);
            }
        }
    }
    None
}

#[cfg(windows)]
fn system_proxy_from_registry() -> Option<String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu
        .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
        .ok()?;
    let enabled: u32 = key.get_value("ProxyEnable").ok()?;
    if enabled == 0 {
        return None;
    }
    let server: String = key.get_value("ProxyServer").ok()?;
    let server = server.trim();
    if server.is_empty() {
        return None;
    }
    // 形如 "http=host:port;https=host:port" 或单条 "host:port"。
    let first = server.split(';').next()?.trim();
    let candidate = if let Some((_, value)) = first.split_once('=') {
        value.trim()
    } else {
        first
    };
    normalize_proxy_url(candidate)
}

/// 取系统代理 URL：环境变量优先，Windows 下再兜底读 IE 注册表项。
pub fn system_proxy_url() -> Option<String> {
    if let Some(url) = system_proxy_from_lookup(|k| std::env::var(k).ok()) {
        return Some(url);
    }
    #[cfg(windows)]
    {
        if let Some(url) = system_proxy_from_registry() {
            return Some(url);
        }
    }
    None
}

/// 根据 YtDlpConfig.proxyMode 得到要传给 `--proxy` 的值：
/// - mihomo → `http://127.0.0.1:{mixedPort}`
/// - system → 环境变量（或注册表）找到的系统代理；找不到返回 None（不传 --proxy）
/// - none → 空串（yt-dlp 用 `--proxy ""` 明确禁用所有代理）
pub fn resolve_proxy_value(config: &AppConfig) -> Option<String> {
    match config
        .engine_settings
        .ytdlp
        .proxy_mode
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "mihomo" => Some(format!(
            "http://127.0.0.1:{}",
            config.engine_settings.mihomo.mixed_port
        )),
        "system" => system_proxy_url(),
        "none" => Some(String::new()),
        _ => None,
    }
}

fn push_proxy_args(args: &mut Vec<String>, config: &AppConfig) {
    if let Some(proxy) = resolve_proxy_value(config) {
        args.push("--proxy".into());
        args.push(proxy);
    }
}

const AUTO_EMPTY_COOKIE_LABEL: &str = "自动 · 空 Cookie";
const AUTO_COOKIE_FILE_LABEL: &str = "自动 · cookies.txt";
const AUTO_EDGE_COOKIE_LABEL: &str = "自动 · Edge Cookie";
const AUTO_CHROME_COOKIE_LABEL: &str = "自动 · Chrome Cookie";

/// 公开站点：无需登录 Cookie。自动模式下即使配置了 cookies.txt，也强制空 Cookie。
const PUBLIC_VIDEO_SITES: &[&str] = &[
    "bilibili.com",
    "b23.tv",
    "youtube.com",
    "youtu.be",
    "vimeo.com",
    "youtube-nocookie.com",
    "acfun.cn",
    "twitch.tv",
];

fn url_host(url: &str) -> Option<String> {
    url::Url::parse(url.trim())
        .ok()?
        .host_str()
        .map(|host| host.trim_end_matches('.').to_ascii_lowercase())
}

/// 域名匹配：完全相等或子域（`v.douyin.com` 命中 `douyin.com`）。
fn domain_matches_host(host: &str, domain: &str) -> bool {
    let domain = domain
        .trim()
        .trim_start_matches('.')
        .trim_start_matches("*.")
        .to_ascii_lowercase();
    !domain.is_empty() && (host == domain || host.ends_with(&format!(".{domain}")))
}

fn is_public_video_host(host: &str) -> bool {
    PUBLIC_VIDEO_SITES
        .iter()
        .any(|domain| domain_matches_host(host, domain))
}

/// 自动模式默认浏览器：新字段优先，坏值/缺省时兼容旧 `cookiesFromBrowser`。
fn effective_default_browser(config: &AppConfig) -> &'static str {
    match config
        .engine_settings
        .ytdlp
        .cookie_default_browser
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "chrome" => "chrome",
        "edge" => "edge",
        _ => match config
            .engine_settings
            .ytdlp
            .cookies_from_browser
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "chrome" => "chrome",
            _ => "edge",
        },
    }
}

fn cookie_file_args(path: &str) -> Result<Vec<String>, String> {
    let path = path.trim();
    if path.is_empty() {
        return Err(
            "E_COOKIE_FILE_MISSING: 未配置 cookies.txt 路径（请选择 cookies.txt，或改用自动/浏览器 Cookie）"
                .into(),
        );
    }
    if !Path::new(path).is_file() {
        return Err(format!(
            "E_COOKIE_FILE_MISSING: cookies.txt 文件不存在或不可读：{path}（请检查路径，或改用浏览器 Cookies / 无 Cookie）"
        ));
    }
    Ok(vec!["--cookies".into(), path.to_string()])
}

fn auto_cookie_decision(url: &str, config: &AppConfig) -> CookieDecision {
    let ytdlp = &config.engine_settings.ytdlp;
    let host = url_host(url).unwrap_or_default();
    let needs_cookie = !host.is_empty()
        && !is_public_video_host(&host)
        && ytdlp
            .cookie_domains
            .iter()
            .any(|domain| domain_matches_host(&host, domain));
    if !needs_cookie {
        return CookieDecision {
            strategy_label: AUTO_EMPTY_COOKIE_LABEL.into(),
            args: Vec::new(),
        };
    }

    let cookies_file = ytdlp.cookies_file.trim();
    if !cookies_file.is_empty() && Path::new(cookies_file).is_file() {
        return CookieDecision {
            strategy_label: AUTO_COOKIE_FILE_LABEL.into(),
            args: vec!["--cookies".into(), cookies_file.to_string()],
        };
    }

    let (strategy_label, browser) = if effective_default_browser(config) == "chrome" {
        (AUTO_CHROME_COOKIE_LABEL, "chrome")
    } else {
        (AUTO_EDGE_COOKIE_LABEL, "edge")
    };
    CookieDecision {
        strategy_label: strategy_label.into(),
        args: vec!["--cookies-from-browser".into(), browser.into()],
    }
}

/// Phase 2C-Hotfix2.1 —— 按站点智能选择 Cookie：
///
/// - `auto`：公开站点/未知站点 → 空 Cookie；Cookie 强依赖站点（cookieDomains，含子域）
///   → 已存在的 cookies.txt；否则默认浏览器（edge/chrome）。
/// - 手动 `none` / `edge` / `chrome` / `cookies_file` 直接覆盖自动路由；
///   `cookies_file` 缺文件返回 `E_COOKIE_FILE_MISSING`，避免拖到子进程才爆。
pub fn resolve_cookie_strategy(url: &str, config: &AppConfig) -> Result<CookieDecision, String> {
    let mode = config
        .engine_settings
        .ytdlp
        .cookie_mode
        .trim()
        .to_ascii_lowercase();
    match mode.as_str() {
        "none" => Ok(CookieDecision {
            strategy_label: "手动 · 空 Cookie".into(),
            args: Vec::new(),
        }),
        "edge" => Ok(CookieDecision {
            strategy_label: "手动 · Edge Cookie".into(),
            args: vec!["--cookies-from-browser".into(), "edge".into()],
        }),
        "chrome" => Ok(CookieDecision {
            strategy_label: "手动 · Chrome Cookie".into(),
            args: vec!["--cookies-from-browser".into(), "chrome".into()],
        }),
        "cookies_file" => Ok(CookieDecision {
            strategy_label: "手动 · cookies.txt".into(),
            args: cookie_file_args(&config.engine_settings.ytdlp.cookies_file)?,
        }),
        _ => Ok(auto_cookie_decision(url, config)),
    }
}

fn push_cookie_args(args: &mut Vec<String>, config: &AppConfig, url: &str) -> Result<(), String> {
    let decision = resolve_cookie_strategy(url, config)?;
    args.extend(decision.args);
    Ok(())
}

fn push_advanced_args(args: &mut Vec<String>, config: &AppConfig) {
    if let Some(adv) = config.engine_advanced.get("ytdlp") {
        args.extend(tokenize_cli(&adv.raw_config));
        args.extend(tokenize_cli(&adv.extra_args));
    }
}

/// 构建 `yt-dlp --dump-single-json` 的解析参数。
///
/// 非法 URL（非 http/https、以 `-` 开头、含空白/控制字符）返回 `E_INVALID_URL`。
/// 解析阶段不追加 engineAdvanced 的片段：默认片段里有 `--write-subs` 等会落盘的
/// 选项，不能在「只读解析」阶段触发副作用。
pub fn build_ytdlp_info_args(config: &AppConfig, url: &str) -> Result<Vec<String>, String> {
    let url = validate_video_url(url)?;
    let mut args: Vec<String> = vec![
        "--dump-single-json".into(),
        "--no-warnings".into(),
        "--skip-download".into(),
        "--no-playlist".into(),
        "--no-color".into(),
        "--newline".into(),
        "--windows-filenames".into(),
        "--encoding".into(),
        "utf-8".into(),
    ];
    push_proxy_args(&mut args, config);
    push_cookie_args(&mut args, config, &url)?;
    args.push("--".into());
    args.push(url);
    Ok(args)
}

fn effective_container(request: &VideoDownloadRequest, config: &AppConfig) -> String {
    let raw = if request.container.trim().is_empty() {
        config.engine_settings.ytdlp.format.trim()
    } else {
        request.container.trim()
    };
    let lower = raw.to_ascii_lowercase();
    match lower.as_str() {
        "mp4" | "mkv" | "webm" | "best" => lower,
        _ => "best".into(),
    }
}

/// 根据 UI 的「清晰度」/ formatId 生成 yt-dlp 的 `-f` 选择器。
pub fn build_format_selector(request: &VideoDownloadRequest, ffmpeg_available: bool) -> String {
    if request.audio_only {
        return "bestaudio/best".into();
    }
    if let Some(id) = request
        .format_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if ffmpeg_available {
            return format!("{id}+bestaudio/{id}");
        }
        return id.to_string();
    }
    if let Some(q) = request.quality.as_deref().map(str::trim) {
        if q.eq_ignore_ascii_case("audio") {
            return "bestaudio/best".into();
        }
        let digits: String = q.chars().filter(|c| c.is_ascii_digit()).collect();
        if let Ok(height) = digits.parse::<u32>() {
            if ffmpeg_available {
                return format!("bv*[height<={height}]+ba/b[height<={height}]/b");
            }
            return format!("b[height<={height}][ext=mp4]/b[height<={height}]/b");
        }
    }
    if ffmpeg_available {
        "bv*+ba/b".into()
    } else {
        "best[ext=mp4]/best".into()
    }
}

/// 把一次下载请求变成完整的 yt-dlp argv（不含 argv[0] 程序名）。
///
/// 关键约定：
/// - `--newline --progress-template ...`：每行一条机器可读进度（也仍能解析默认文本）；
/// - 容器空 → 回落到 YtDlpConfig.format；`--merge-output-format` 只在 mp4/mkv/webm 时给；
/// - audioOnly → `-f bestaudio/best -x --audio-format m4a --audio-quality 0`；
/// - embed 三开关：请求给了就用请求，没给用 YtDlpConfig 的默认值；
/// - ffmpeg 存在 → `--ffmpeg-location <path>`；不存在不注入（是否允许由 enqueue 把关）；
/// - 最后追加 engineAdvanced.ytdlp.rawConfig + extraArgs 的 token，再把 URL 放 `--` 之后。
pub fn build_download_args(
    request: &VideoDownloadRequest,
    config: &AppConfig,
    output_dir: &Path,
    ffmpeg_path: Option<&Path>,
    url: &str,
) -> Result<Vec<String>, String> {
    let mut args: Vec<String> = vec![
        "--newline".into(),
        "--no-color".into(),
        "--windows-filenames".into(),
        "--encoding".into(),
        "utf-8".into(),
        "--no-warnings".into(),
        "--no-playlist".into(),
        "--progress".into(),
        "--progress-template".into(),
        PROGRESS_TEMPLATE.into(),
    ];

    let container = effective_container(request, config);
    let ffmpeg_ok = ffmpeg_path.is_some();

    if request.audio_only {
        args.push("-f".into());
        args.push("bestaudio/best".into());
        args.push("-x".into());
        args.push("--audio-format".into());
        args.push("m4a".into());
        args.push("--audio-quality".into());
        args.push("0".into());
    } else {
        args.push("-f".into());
        args.push(build_format_selector(request, ffmpeg_ok));
        if container != "best" {
            args.push("--merge-output-format".into());
            args.push(container.clone());
        }
    }

    args.push("-P".into());
    args.push(output_dir.to_string_lossy().into_owned());
    let template = config.engine_settings.ytdlp.filename_template.trim();
    args.push("-o".into());
    args.push(if template.is_empty() {
        "%(title)s.%(ext)s".into()
    } else {
        template.to_string()
    });

    let embed_subs = request
        .embed_subs
        .unwrap_or(config.engine_settings.ytdlp.embed_subs);
    let embed_thumbnail = request
        .embed_thumbnail
        .unwrap_or(config.engine_settings.ytdlp.embed_thumbnail);
    let embed_metadata = request
        .embed_metadata
        .unwrap_or(config.engine_settings.ytdlp.embed_metadata);

    let langs: Vec<String> = request
        .subtitle_langs
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if embed_subs || !langs.is_empty() {
        args.push("--write-subs".into());
        args.push("--write-auto-subs".into());
        args.push("--sleep-subtitles".into());
        args.push("2".into());
        if !langs.is_empty() {
            args.push("--sub-langs".into());
            args.push(langs.join(","));
        } else if embed_subs {
            args.push("--sub-langs".into());
            args.push("all".into());
        }
        if embed_subs {
            args.push("--embed-subs".into());
        }
    }
    if embed_thumbnail {
        args.push("--embed-thumbnail".into());
    }
    if embed_metadata {
        args.push("--embed-metadata".into());
    }
    if let Some(path) = ffmpeg_path {
        args.push("--ffmpeg-location".into());
        args.push(path.to_string_lossy().into_owned());
    }

    push_proxy_args(&mut args, config);
    push_cookie_args(&mut args, config, url)?;
    push_advanced_args(&mut args, config);

    args.push("--".into());
    args.push(url.trim().to_string());
    Ok(args)
}

/* --------------------------------------------------------------------------
yt-dlp 错误归一化 / 字幕 429 降级
-------------------------------------------------------------------------- */

/// 返回 yt-dlp 子进程必须设置的环境变量；单测与真实 spawn 共用同一份真值。
pub fn ytdlp_env_pairs() -> [(&'static str, &'static str); 2] {
    YTDLP_ENV_PAIRS
}

fn apply_ytdlp_env(cmd: &mut tokio::process::Command) {
    for (key, value) in ytdlp_env_pairs() {
        cmd.env(key, value);
    }
}

/// 提取 yt-dlp 输出中最有诊断价值的一行：优先最后一条含 `error` 的行。
fn last_error_line(raw: &str) -> String {
    let lines: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    for line in lines.iter().rev() {
        if line.to_ascii_lowercase().contains("error") {
            return (*line).to_string();
        }
    }
    lines.last().copied().unwrap_or("").to_string()
}

/// 把 yt-dlp 的原始错误归一化成稳定的中文错误码。
///
/// - Cookie 数据库锁：`E_COOKIE_DB_LOCKED`（提示改用 cookies.txt / 无 Cookie）
/// - Windows 中文路径/非法文件名：`E_ERRNO_22`
///
/// 其余错误保持原始文本（调用方补 `E_YTDLP_FAILED` 前缀）。
pub fn normalize_ytdlp_error(raw: &str) -> String {
    let line = last_error_line(raw);
    let lower = raw.to_ascii_lowercase();
    if lower.contains("could not copy") || lower.contains("cookie database") {
        return "E_COOKIE_DB_LOCKED: 浏览器 Cookie 数据库被占用或无法复制，yt-dlp 读取失败；建议改用 cookies.txt 或无 Cookie 后重试".into();
    }
    if lower.contains("errno 22") || lower.contains("invalid argument") {
        return "E_ERRNO_22: 文件名或路径包含 Windows 无法处理的字符（[Errno 22] Invalid argument）；已启用 --windows-filenames 与 UTF-8 输出，请检查保存目录或文件名模板后重试".into();
    }
    line
}

/// 是否为「字幕下载被限流」：同一行同时命中字幕失败标记与 HTTP 429。
pub fn is_subtitle_rate_limit_error(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.contains(SUBTITLE_RATE_LIMIT_MARKER.to_ascii_lowercase().as_str())
        && lower.contains("429")
}

fn has_subtitle_args(args: &[String]) -> bool {
    args.iter().any(|arg| {
        matches!(
            arg.as_str(),
            "--write-subs"
                | "--write-auto-subs"
                | "--embed-subs"
                | "--sub-langs"
                | "--sub-format"
                | "--convert-subs"
        ) || arg.starts_with("--sub-langs=")
            || arg.starts_with("--sub-format=")
            || arg.starts_with("--convert-subs=")
    })
}

/// 去掉所有字幕相关参数，保留视频/音频/封面/元数据等其余参数。
pub fn strip_subtitle_args(args: &[String]) -> Vec<String> {
    const WITH_VALUE: &[&str] = &[
        "--sub-langs",
        "--sub-format",
        "--convert-subs",
        "--sleep-subtitles",
    ];
    const FLAGS: &[&str] = &[
        "--write-subs",
        "--write-auto-subs",
        "--embed-subs",
        "--no-write-subs",
        "--no-write-auto-subs",
        "--no-embed-subs",
    ];
    let mut out = Vec::with_capacity(args.len());
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        if WITH_VALUE.contains(&arg) {
            index += 2;
            continue;
        }
        if FLAGS.contains(&arg) {
            index += 1;
            continue;
        }
        if arg.starts_with("--sub-langs=")
            || arg.starts_with("--sub-format=")
            || arg.starts_with("--convert-subs=")
        {
            index += 1;
            continue;
        }
        out.push(args[index].clone());
        index += 1;
    }
    out
}

/// 字幕 429 降级重试决策：命中限流、原参数确实带字幕、且尚未重试过才重试。
pub fn should_retry_without_subtitles(
    subtitle_rate_limited: bool,
    has_subtitle_args: bool,
    already_retried: bool,
) -> bool {
    subtitle_rate_limited && has_subtitle_args && !already_retried
}

/* --------------------------------------------------------------------------
封面后处理降级（EmbedThumbnail / ThumbnailsConvertor / webp→jpg）
-------------------------------------------------------------------------- */

/// 是否为封面后处理错误：命中 `[EmbedThumbnail]` / `[ThumbnailsConvertor]` /
/// `Could not convert thumbnail` / `webp` 转 `jpg` 等，且带 ERROR/WARNING 语义。
///
/// 只有整次 yt-dlp 尝试失败时才会触发降级重试，因此这里负责把「视频本体可下载、
/// 仅封面后处理失败」的场景从普通错误里识别出来，避免封面问题连坐视频。
pub fn is_thumbnail_processing_error(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    let errorish = [
        "error",
        "failed",
        "failure",
        "unable",
        "could not",
        "cannot",
        "can't",
        "unsupported",
        "not supported",
        "invalid",
        "not found",
        "no such file",
        "missing",
    ]
    .iter()
    .any(|keyword| lower.contains(keyword));
    let marker = lower.contains("[embedthumbnail]")
        || lower.contains("[thumbnailsconvertor]")
        || lower.contains("could not convert thumbnail");
    let webp_to_jpg = lower.contains("webp") && (lower.contains("jpg") || lower.contains("jpeg"));
    if lower.contains("could not convert thumbnail") {
        return true;
    }
    if marker && errorish {
        return true;
    }
    if webp_to_jpg && errorish {
        return true;
    }
    lower.contains("thumbnail") && lower.contains("convert") && errorish
}

/// 原参数是否带封面相关选项（用于决定是否值得降级重试）。
fn has_thumbnail_args(args: &[String]) -> bool {
    args.iter().any(|arg| {
        matches!(
            arg.as_str(),
            "--embed-thumbnail"
                | "--write-thumbnail"
                | "--write-all-thumbnails"
                | "--no-embed-thumbnail"
                | "--no-write-thumbnail"
                | "--convert-thumbnails"
        ) || arg.starts_with("--convert-thumbnails=")
    })
}

/// 去掉封面相关参数，保留视频/音频/字幕/元数据等其余参数。
pub fn strip_thumbnail_args(args: &[String]) -> Vec<String> {
    const WITH_VALUE: &[&str] = &["--convert-thumbnails"];
    const FLAGS: &[&str] = &[
        "--embed-thumbnail",
        "--write-thumbnail",
        "--write-all-thumbnails",
        "--no-embed-thumbnail",
        "--no-write-thumbnail",
    ];
    let mut out = Vec::with_capacity(args.len());
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        if WITH_VALUE.contains(&arg) {
            index += 2;
            continue;
        }
        if FLAGS.contains(&arg) {
            index += 1;
            continue;
        }
        if arg.starts_with("--convert-thumbnails=") {
            index += 1;
            continue;
        }
        out.push(args[index].clone());
        index += 1;
    }
    out
}

/// 封面降级重试决策：命中封面错误、原参数确实带封面、且尚未重试过才重试。
pub fn should_retry_without_thumbnail(
    thumbnail_failed: bool,
    has_thumbnail_args: bool,
    already_retried: bool,
) -> bool {
    thumbnail_failed && has_thumbnail_args && !already_retried
}

fn summarize_request(request: &VideoDownloadRequest, config: &AppConfig) -> String {
    let container = effective_container(request, config);
    if request.audio_only {
        return "仅音频 · M4A".into();
    }
    let label = request
        .quality
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| {
            request
                .format_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| format!("format {s}"))
        })
        .unwrap_or_else(|| "最佳画质".into());
    format!("{label} · {}", container.to_uppercase())
}

fn resolve_output_dir(request: &VideoDownloadRequest, config: &AppConfig) -> PathBuf {
    if let Some(dir) = request
        .output_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return PathBuf::from(dir);
    }
    let configured = config.module_dirs.ytdlp_download.trim();
    if configured.is_empty() {
        PathBuf::from("downloads")
    } else {
        PathBuf::from(configured)
    }
}

/* --------------------------------------------------------------------------
插件 gating / 组件路径 / 引擎状态
-------------------------------------------------------------------------- */

/// 预装插件 `useful.video-downloader` 的启用闸门。
/// 缺省（pluginStates 里没有这一项）视为启用；显式 enabled == false → E_PLUGIN_DISABLED。
/// 该插件是 builtin + capabilityScope native，strict / permissive 两种信任模式都放行。
pub fn plugin_allows_video(config: &AppConfig) -> Result<(), String> {
    let enabled = config
        .plugin_states
        .get(VIDEO_PLUGIN_ID)
        .map(|state| state.enabled)
        .unwrap_or(true);
    if enabled {
        Ok(())
    } else {
        Err("E_PLUGIN_DISABLED: 插件 useful.video-downloader 已禁用，请到插件中心启用后再试".into())
    }
}

fn component_file_name(component_id: &str) -> String {
    crate::components::core_component_specs()
        .into_iter()
        .find(|spec| spec.id == component_id)
        .map(|spec| spec.file_name)
        .unwrap_or_else(|| format!("{component_id}.exe"))
}

/// 组件可执行文件定位：优先走统一的 `components::resolve_component_binary`
/// （componentPaths → componentRoot/<id>/<file> → componentRoot/<file>），
/// 再补一层 PATH 搜索（用户自行装过 yt-dlp / ffmpeg 的兜底）。
pub fn resolve_component_path(config: &AppConfig, component_id: &str) -> Option<PathBuf> {
    let resolved = crate::components::resolve_component_binary(component_id, config);
    if resolved.installed {
        if let Some(path) = resolved.path {
            if !path.is_empty() {
                return Some(PathBuf::from(path));
            }
        }
    }
    // 用户显式指定了本机路径但文件缺失/失效：不静默回落 PATH，避免误用系统里另一份二进制。
    if resolved.source == "custom" {
        return None;
    }
    let file_name = component_file_name(component_id);
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let candidate = dir.join(&file_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn catalog_component_version(component_id: &str) -> Option<String> {
    crate::components::core_component_specs()
        .into_iter()
        .find(|spec| spec.id == component_id)
        .map(|spec| spec.version)
}

/// 纯函数组装引擎状态（给命令与单测共用）。
pub fn build_engine_status(
    config: &AppConfig,
    ytdlp_path: Option<&Path>,
    ffmpeg_path: Option<&Path>,
    version: Option<&str>,
) -> VideoEngineStatus {
    let plugin_enabled = plugin_allows_video(config).is_ok();
    let available = ytdlp_path.is_some();
    let ffmpeg_available = ffmpeg_path.is_some();
    let mut parts: Vec<String> = Vec::new();
    if !plugin_enabled {
        parts.push("插件 useful.video-downloader 已禁用，请到插件中心启用".into());
    }
    if let Some(path) = ytdlp_path {
        let ver = version.unwrap_or("未知版本");
        parts.push(format!("yt-dlp {ver} 已就绪（{}）", path.display()));
    } else {
        parts.push("未检测到 yt-dlp，请到组件管理下载 yt-dlp 组件（组件 ID: ytdlp）".into());
    }
    if ffmpeg_available {
        parts.push("FFmpeg 已就绪".into());
    } else {
        parts.push("未检测到 FFmpeg：音视频混流、字幕嵌入与音频提取不可用，请到组件管理下载 ffmpeg（组件 ID: ffmpeg）".into());
    }
    VideoEngineStatus {
        available,
        version: version.map(|v| v.to_string()),
        path: ytdlp_path.map(|p| p.to_string_lossy().into_owned()),
        ffmpeg_available,
        ffmpeg_path: ffmpeg_path.map(|p| p.to_string_lossy().into_owned()),
        message: parts.join("；"),
        plugin_enabled,
    }
}

/// 同步探测 `yt-dlp --version`（最多等 3 秒；超时/失败就退回目录里的版本号）。
fn query_ytdlp_version(path: &Path) -> Option<String> {
    let path = path.to_path_buf();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut cmd = std::process::Command::new(&path);
        cmd.arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let value = cmd
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .next()
                    .map(|s| s.trim().to_string())
            })
            .filter(|s| !s.is_empty());
        let _ = tx.send(value);
    });
    rx.recv_timeout(Duration::from_secs(3)).ok().flatten()
}

/// `video_get_engine_status` 的命令实现：可用性 + 版本 + ffmpeg 探测。
/// 同步返回（不经过 async command 的 Result 包装），前端直接拿 VideoEngineStatus。
#[tauri::command]
pub fn video_get_engine_status(state: State<'_, AppState>) -> VideoEngineStatus {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let ytdlp = resolve_component_path(&config, "ytdlp");
    let ffmpeg = resolve_component_path(&config, "ffmpeg");
    let version = match &ytdlp {
        Some(path) => query_ytdlp_version(path).or_else(|| catalog_component_version("ytdlp")),
        None => None,
    };
    build_engine_status(
        &config,
        ytdlp.as_deref(),
        ffmpeg.as_deref(),
        version.as_deref(),
    )
}

/* --------------------------------------------------------------------------
队列状态（进程内全局）
-------------------------------------------------------------------------- */

struct DownloadPlan {
    program: PathBuf,
    args: Vec<String>,
    /// 真正 spawn 前再 `create_dir_all` 一次：排队期间目录可能被用户删掉。
    output_dir: PathBuf,
}

struct VideoQueueState {
    /// 新任务在最前（UI 的队列就是新加的在上）。
    tasks: Vec<VideoTask>,
    /// 只有正在跑的任务才有 watch sender；存在即占用一个并发槽。
    cancel_senders: HashMap<String, watch::Sender<bool>>,
    /// 已创建但还没轮到启动的 argv。
    plans: HashMap<String, DownloadPlan>,
}

impl VideoQueueState {
    fn new() -> Self {
        Self {
            tasks: Vec::new(),
            cancel_senders: HashMap::new(),
            plans: HashMap::new(),
        }
    }
}

static VIDEO_QUEUE: Lazy<Mutex<VideoQueueState>> = Lazy::new(|| Mutex::new(VideoQueueState::new()));
static LAST_APP: OnceCell<AppHandle> = OnceCell::new();

fn lock_queue() -> std::sync::MutexGuard<'static, VideoQueueState> {
    VIDEO_QUEUE.lock().unwrap_or_else(|e| e.into_inner())
}

fn remember_app(app: &AppHandle) {
    let _ = LAST_APP.set(app.clone());
}

fn is_terminal_status(status: &str) -> bool {
    matches!(status, "completed" | "failed" | "cancelled")
}

fn emit_task(app: &AppHandle, task: &VideoTask) {
    let _ = app.emit(VIDEO_TASK_EVENT, task);
}

fn emit_queue(app: &AppHandle) {
    let snapshot = lock_queue().tasks.clone();
    let _ = app.emit(VIDEO_QUEUE_EVENT, snapshot);
}

fn emit_video_log(app: &AppHandle, task_id: &str, line: &str, level: &str, stream: &str) {
    let payload = VideoLogEvent {
        task_id: task_id.to_string(),
        line: line.to_string(),
        level: level.to_string(),
        stream: stream.to_string(),
        timestamp_ms: now_ms(),
    };
    let _ = app.emit(VIDEO_LOG_EVENT, payload);
}

fn append_task_log(task_id: &str, line: &str) {
    let mut q = lock_queue();
    if let Some(task) = q.tasks.iter_mut().find(|t| t.id == task_id) {
        task.log.push(line.to_string());
        if task.log.len() > MAX_TASK_LOG_LINES {
            let overflow = task.log.len() - MAX_TASK_LOG_LINES;
            task.log.drain(0..overflow);
        }
    }
}

fn classify_log_level(line: &str) -> &'static str {
    let upper = line.to_ascii_uppercase();
    if upper.contains("ERROR") {
        "ERROR"
    } else if upper.contains("WARNING") || upper.contains("WARN") {
        "WARN"
    } else {
        "INFO"
    }
}

fn is_processing_line(line: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "[Merger]",
        "[ExtractAudio]",
        "[EmbedSubtitle]",
        "[EmbedThumbnail]",
        "[Metadata]",
        "[VideoConvertor]",
        "[VideoRemuxer]",
        "[FixupM3u8]",
        "[FixupM4a]",
        "[FixupTimestamp]",
        "[SplitChapters]",
        "[SubtitlesConvertor]",
        "[ThumbnailsConvertor]",
    ];
    PREFIXES.iter().any(|p| line.trim_start().starts_with(p))
}

/// 把一行 stdout/stderr 应用到一个 task 上（进度 / 目标路径 / processing 状态）。
/// 返回可能是错误原因的原始行。
fn process_output_line(
    app: &AppHandle,
    task_id: &str,
    is_stderr: bool,
    line: &str,
) -> Option<String> {
    let line = line.trim_end_matches(['\r', '\n']);
    if line.trim().is_empty() {
        return None;
    }
    append_task_log(task_id, line);
    let level = classify_log_level(line);
    let stream = if is_stderr { "stderr" } else { "stdout" };
    emit_video_log(app, task_id, line, level, stream);

    if let Some(progress) = parse_ytdlp_progress(line) {
        let updated = {
            let mut q = lock_queue();
            q.tasks
                .iter_mut()
                .find(|t| t.id == task_id && !is_terminal_status(&t.status))
                .map(|t| {
                    t.progress = progress;
                    t.clone()
                })
        };
        if let Some(task) = updated {
            emit_task(app, &task);
        }
        return None;
    }

    if let Some(path) = parse_destination(line) {
        let updated = {
            let mut q = lock_queue();
            q.tasks.iter_mut().find(|t| t.id == task_id).map(|t| {
                t.file_path = Some(path.clone());
                if let Ok(meta) = std::fs::metadata(&path) {
                    t.file_size = Some(meta.len());
                }
                t.clone()
            })
        };
        if let Some(task) = updated {
            emit_task(app, &task);
        }
        return None;
    }

    if is_processing_line(line) {
        let updated = {
            let mut q = lock_queue();
            q.tasks.iter_mut().find(|t| t.id == task_id).and_then(|t| {
                if is_terminal_status(&t.status) || t.status == "processing" {
                    None
                } else {
                    t.status = "processing".into();
                    Some(t.clone())
                }
            })
        };
        if let Some(task) = updated {
            emit_task(app, &task);
        }
        return None;
    }

    if !is_stderr || level == "ERROR" {
        crate::logger::log_with_app(app, level, "video", &format!("[{task_id}] {line}"));
    }
    if level == "ERROR" {
        Some(line.to_string())
    } else {
        None
    }
}

fn complete_task(app: &AppHandle, task_id: &str) {
    let updated = {
        let mut q = lock_queue();
        q.cancel_senders.remove(task_id);
        q.plans.remove(task_id);
        q.tasks.iter_mut().find(|t| t.id == task_id).map(|t| {
            t.status = "completed".into();
            t.progress.percent = 100.0;
            t.progress.download_speed_bps = 0;
            t.progress.eta_sec = None;
            if t.progress.total_bytes > 0 && t.progress.downloaded_bytes == 0 {
                t.progress.downloaded_bytes = t.progress.total_bytes;
            }
            if t.file_size.is_none() && t.progress.total_bytes > 0 {
                t.file_size = Some(t.progress.total_bytes);
            }
            t.error = None;
            t.finished_at_ms = Some(now_ms());
            t.clone()
        })
    };
    if let Some(task) = &updated {
        emit_task(app, task);
        emit_video_log(app, task_id, "下载完成", "OK", "stdout");
    }
    start_next_queued(app);
}

/// 把任务标记为失败。`emit_log` 为 false 时不再重复输出错误日志
/// （原始 ERROR 行已经由 `process_output_line` 写过一次）。
fn fail_task(app: &AppHandle, task_id: &str, error: String, emit_log: bool) {
    let updated = {
        let mut q = lock_queue();
        q.cancel_senders.remove(task_id);
        q.plans.remove(task_id);
        q.tasks.iter_mut().find(|t| t.id == task_id).map(|t| {
            t.status = "failed".into();
            t.error = Some(error);
            t.progress.download_speed_bps = 0;
            t.progress.eta_sec = None;
            t.finished_at_ms = Some(now_ms());
            t.clone()
        })
    };
    if let Some(task) = &updated {
        emit_task(app, task);
        if emit_log {
            let line = task.error.clone().unwrap_or_default();
            crate::logger::log_with_app(app, "ERROR", "video", &format!("[{task_id}] {line}"));
            emit_video_log(app, task_id, &line, "ERROR", "stderr");
        }
    }
    start_next_queued(app);
}

/// 字幕 429 降级提示：写入任务日志并发一条 WARN 事件，前端收到后 toast。
fn emit_subtitle_rate_limit_notice(app: &AppHandle, task_id: &str) {
    append_task_log(task_id, SUBTITLE_RATE_LIMIT_NOTICE);
    let updated = {
        let mut q = lock_queue();
        q.tasks.iter_mut().find(|t| t.id == task_id).map(|t| {
            if !t.format_summary.contains("字幕已跳过") {
                t.format_summary = if t.format_summary.trim().is_empty() {
                    "字幕已跳过(429)".into()
                } else {
                    format!("{} · 字幕已跳过(429)", t.format_summary)
                };
            }
            t.clone()
        })
    };
    if let Some(task) = updated {
        emit_task(app, &task);
    }
    crate::logger::log_with_app(
        app,
        "WARN",
        "video",
        &format!("[{task_id}] {SUBTITLE_RATE_LIMIT_NOTICE}"),
    );
    emit_video_log(app, task_id, SUBTITLE_RATE_LIMIT_NOTICE, "WARN", "stderr");
}

/// 封面降级提示：写入任务日志并发一条 WARN 事件，前端收到后 toast。
fn emit_thumbnail_fallback_notice(app: &AppHandle, task_id: &str) {
    append_task_log(task_id, THUMBNAIL_FALLBACK_NOTICE);
    let updated = {
        let mut q = lock_queue();
        q.tasks.iter_mut().find(|t| t.id == task_id).map(|t| {
            if !t.format_summary.contains("封面已跳过") {
                t.format_summary = if t.format_summary.trim().is_empty() {
                    "封面已跳过".into()
                } else {
                    format!("{} · 封面已跳过", t.format_summary)
                };
            }
            t.clone()
        })
    };
    if let Some(task) = updated {
        emit_task(app, &task);
    }
    crate::logger::log_with_app(
        app,
        "WARN",
        "video",
        &format!("[{task_id}] {THUMBNAIL_FALLBACK_NOTICE}"),
    );
    emit_video_log(app, task_id, THUMBNAIL_FALLBACK_NOTICE, "WARN", "stderr");
}

fn cancel_task_outcome(app: &AppHandle, task_id: &str) {
    let updated = {
        let mut q = lock_queue();
        q.cancel_senders.remove(task_id);
        q.plans.remove(task_id);
        q.tasks.iter_mut().find(|t| t.id == task_id).map(|t| {
            if !is_terminal_status(&t.status) {
                t.status = "cancelled".into();
                t.finished_at_ms = Some(now_ms());
                t.progress.download_speed_bps = 0;
                t.progress.eta_sec = None;
            }
            t.clone()
        })
    };
    if let Some(task) = &updated {
        emit_task(app, task);
        emit_video_log(app, task_id, "任务已取消", "WARN", "stdout");
    }
    start_next_queued(app);
}

struct AttemptResult {
    success: bool,
    cancelled: bool,
    code: i32,
    last_error: Option<String>,
    subtitle_rate_limited: bool,
    thumbnail_failed: bool,
}

/// 跑一次 yt-dlp 子进程：spawn → 两个 reader 把 stdout/stderr 行送 channel →
/// select 读行 / 取消信号 / 进程结束。失败时保留最后一条 ERROR 原文。
async fn run_ytdlp_attempt(
    app: &AppHandle,
    task_id: &str,
    program: &Path,
    args: &[String],
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<AttemptResult, String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args);
    apply_ytdlp_env(&mut cmd);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("E_YTDLP_SPAWN: 无法启动 yt-dlp: {e}"))?;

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

    let mut last_error: Option<String> = None;
    let mut cancelled = false;
    let mut subtitle_rate_limited = false;
    let mut thumbnail_failed = false;
    let mut exit_status: Option<std::process::ExitStatus> = None;

    loop {
        tokio::select! {
            changed = cancel_rx.changed() => {
                if changed.is_err() || *cancel_rx.borrow() {
                    cancelled = true;
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    break;
                }
            }
            maybe = line_rx.recv() => {
                match maybe {
                    Some((is_stderr, line)) => {
                        if is_subtitle_rate_limit_error(&line) {
                            subtitle_rate_limited = true;
                        }
                        if is_thumbnail_processing_error(&line) {
                            thumbnail_failed = true;
                        }
                        if let Some(err) = process_output_line(app, task_id, is_stderr, &line) {
                            last_error = Some(err);
                        }
                    }
                    None => {
                        exit_status = child.wait().await.ok();
                        break;
                    }
                }
            }
        }
    }

    Ok(AttemptResult {
        success: exit_status.map(|status| status.success()).unwrap_or(false),
        cancelled,
        code: exit_status.and_then(|status| status.code()).unwrap_or(-1),
        last_error,
        subtitle_rate_limited,
        thumbnail_failed,
    })
}

/// 真正跑一条下载：spawn yt-dlp → 行读取 → 退出判定。
///
/// 字幕 429 降级：如果本次命中「Unable to download video subtitles」且包含 429，
/// 且原参数带字幕，则去掉全部字幕参数后再试一次视频本体；成功时标记 completed
/// 并写入「字幕被限流 (429) 已自动跳过，继续下载视频」。
async fn run_download_task(
    app: AppHandle,
    task_id: String,
    plan: DownloadPlan,
    mut cancel_rx: watch::Receiver<bool>,
) {
    if let Err(error) = std::fs::create_dir_all(&plan.output_dir) {
        fail_task(
            &app,
            &task_id,
            format!(
                "E_OUTPUT_DIR: 无法创建输出目录 {}: {error}",
                plan.output_dir.display()
            ),
            true,
        );
        return;
    }

    let mut args = plan.args.clone();
    let mut subtitle_retried = false;
    let mut thumbnail_retried = false;

    loop {
        let result =
            match run_ytdlp_attempt(&app, &task_id, &plan.program, &args, &mut cancel_rx).await {
                Ok(result) => result,
                Err(error) => {
                    fail_task(&app, &task_id, error, true);
                    return;
                }
            };

        if result.cancelled {
            cancel_task_outcome(&app, &task_id);
            return;
        }

        if result.success {
            if result.subtitle_rate_limited {
                emit_subtitle_rate_limit_notice(&app, &task_id);
            }
            if thumbnail_retried {
                emit_thumbnail_fallback_notice(&app, &task_id);
            }
            complete_task(&app, &task_id);
            return;
        }

        if should_retry_without_subtitles(
            result.subtitle_rate_limited,
            has_subtitle_args(&args),
            subtitle_retried,
        ) {
            emit_subtitle_rate_limit_notice(&app, &task_id);
            args = strip_subtitle_args(&args);
            subtitle_retried = true;
            continue;
        }

        if should_retry_without_thumbnail(
            result.thumbnail_failed,
            has_thumbnail_args(&args),
            thumbnail_retried,
        ) {
            args = strip_thumbnail_args(&args);
            thumbnail_retried = true;
            continue;
        }

        let detail = result
            .last_error
            .as_deref()
            .map(normalize_ytdlp_error)
            .unwrap_or_else(|| format!("yt-dlp 退出码 {}", result.code));
        let final_error =
            if detail.starts_with("E_COOKIE_DB_LOCKED") || detail.starts_with("E_ERRNO_22") {
                detail
            } else {
                format!("E_YTDLP_FAILED: {detail}")
            };
        // 原始 ERROR 行已经由 process_output_line 写过一次，这里不再重复同一段文本。
        fail_task(&app, &task_id, final_error, result.last_error.is_none());
        return;
    }
}

/// 取下一个 queued 任务并启动（串行队列，一次只跑一个）。
fn start_next_queued(app: &AppHandle) {
    loop {
        let chosen = {
            let mut q = lock_queue();
            if q.cancel_senders.len() >= MAX_CONCURRENT_DOWNLOADS {
                return;
            }
            let Some(idx) = q.tasks.iter().position(|t| t.status == "queued") else {
                return;
            };
            let id = q.tasks[idx].id.clone();
            let Some(plan) = q.plans.remove(&id) else {
                q.tasks[idx].status = "failed".into();
                q.tasks[idx].error =
                    Some("E_VIDEO_PLAN_MISSING: 下载参数丢失，请重新加入队列".into());
                q.tasks[idx].finished_at_ms = Some(now_ms());
                continue;
            };
            q.tasks[idx].status = "downloading".into();
            q.tasks[idx].started_at_ms = Some(now_ms());
            q.tasks[idx].error = None;
            let (tx, rx) = watch::channel(false);
            q.cancel_senders.insert(id.clone(), tx);
            (id, plan, rx, q.tasks[idx].clone())
        };
        let (id, plan, rx, snapshot) = chosen;
        emit_task(app, &snapshot);
        let app_child = app.clone();
        tauri::async_runtime::spawn(async move {
            run_download_task(app_child, id, plan, rx).await;
        });
        return;
    }
}

/* --------------------------------------------------------------------------
队列命令
-------------------------------------------------------------------------- */

/// 解析一个视频链接（只读：--dump-single-json --skip-download），60 秒超时。
#[tauri::command]
pub async fn video_parse_url(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
) -> Result<VideoInfo, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    plugin_allows_video(&config)?;
    let ytdlp = resolve_component_path(&config, "ytdlp").ok_or_else(|| {
        "E_COMPONENT_MISSING: 未检测到 yt-dlp，请到组件管理下载 yt-dlp 组件（组件 ID: ytdlp）"
            .to_string()
    })?;
    let args = build_ytdlp_info_args(&config, &url)?;
    let cookie_strategy = resolve_cookie_strategy(&url, &config)?.strategy_label;

    let mut cmd = tokio::process::Command::new(&ytdlp);
    cmd.args(&args);
    apply_ytdlp_env(&mut cmd);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = match tokio::time::timeout(Duration::from_secs(60), cmd.output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => return Err(format!("E_YTDLP_SPAWN: 无法启动 yt-dlp: {e}")),
        Err(_) => return Err("E_YTDLP_TIMEOUT: yt-dlp 解析超时（60 秒）".into()),
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: String = stderr
            .trim()
            .chars()
            .rev()
            .take(2000)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        let normalized = normalize_ytdlp_error(&tail);
        if normalized.starts_with("E_COOKIE_DB_LOCKED") || normalized.starts_with("E_ERRNO_22") {
            return Err(normalized);
        }
        return Err(format!(
            "E_YTDLP_FAILED: yt-dlp 退出码 {} · {}",
            output.status.code().unwrap_or(-1),
            normalized
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut info = parse_ytdlp_json(&stdout)?;
    info.cookie_strategy = cookie_strategy;
    crate::logger::log_with_app(
        &app,
        "INFO",
        "video",
        &format!(
            "解析成功 · {} · {} 个格式 · {}",
            info.title,
            info.formats.len(),
            info.cookie_strategy
        ),
    );
    Ok(info)
}

/// 新建一个下载任务并加入队列。立即返回 task（初始为 queued；有空位时会立刻转
/// downloading）。会先做插件 gating / URL 校验 / 组件 / FFmpeg 检查。
#[tauri::command]
pub fn video_enqueue_download(
    app: AppHandle,
    state: State<'_, AppState>,
    request: VideoDownloadRequest,
) -> Result<VideoTask, String> {
    remember_app(&app);
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    plugin_allows_video(&config)?;
    let url = validate_video_url(&request.url)?;
    let ytdlp = resolve_component_path(&config, "ytdlp").ok_or_else(|| {
        "E_COMPONENT_MISSING: 未检测到 yt-dlp，请到组件管理下载 yt-dlp 组件（组件 ID: ytdlp）"
            .to_string()
    })?;

    let ffmpeg = resolve_component_path(&config, "ffmpeg");
    if ffmpeg.is_none() {
        return Err(
            "E_FFMPEG_MISSING: 未检测到 FFmpeg，无法进行音视频无损混流、字幕嵌入或音频提取；请到组件管理下载 ffmpeg 组件（组件 ID: ffmpeg）".into(),
        );
    }

    let output_dir = resolve_output_dir(&request, &config);
    std::fs::create_dir_all(&output_dir).map_err(|e| {
        format!(
            "E_OUTPUT_DIR: 无法创建输出目录 {}: {e}",
            output_dir.display()
        )
    })?;

    let args = build_download_args(&request, &config, &output_dir, ffmpeg.as_deref(), &url)?;
    let cookie_strategy = resolve_cookie_strategy(&url, &config)?.strategy_label;
    let now = now_ms();
    let task = VideoTask {
        id: format!("video-{}", uuid::Uuid::new_v4()),
        url: url.clone(),
        title: request
            .title
            .clone()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| url.clone()),
        thumbnail: request.thumbnail.clone(),
        status: "queued".into(),
        progress: VideoProgress::default(),
        file_path: None,
        file_size: None,
        format_summary: summarize_request(&request, &config),
        subtitle_langs: request.subtitle_langs.clone(),
        cookie_strategy,
        error: None,
        created_at_ms: now,
        started_at_ms: None,
        finished_at_ms: None,
        log: Vec::new(),
    };

    {
        let mut q = lock_queue();
        q.tasks.insert(0, task.clone());
        q.plans.insert(
            task.id.clone(),
            DownloadPlan {
                program: ytdlp,
                args,
                output_dir: output_dir.clone(),
            },
        );
    }
    emit_task(&app, &task);
    let _ = crate::logger::log_with_app(
        &app,
        "INFO",
        "video",
        &format!(
            "已加入下载队列 · {} · {} · {}",
            task.title, task.format_summary, task.cookie_strategy
        ),
    );
    start_next_queued(&app);

    let latest = lock_queue()
        .tasks
        .iter()
        .find(|t| t.id == task.id)
        .cloned()
        .unwrap_or(task);
    Ok(latest)
}

/// 取消一个任务（queued 直接 cancelled；downloading/processing 发 kill 信号由 worker
/// 收尾）。返回是否确实发出了取消。
#[tauri::command]
pub fn video_cancel(app: AppHandle, task_id: String) -> Result<bool, String> {
    remember_app(&app);
    let (changed, snapshot) = {
        let mut q = lock_queue();
        let Some(idx) = q.tasks.iter().position(|t| t.id == task_id) else {
            return Ok(false);
        };
        if is_terminal_status(&q.tasks[idx].status) {
            return Ok(false);
        }
        if q.tasks[idx].status == "queued" {
            q.plans.remove(&task_id);
            q.tasks[idx].status = "cancelled".into();
            q.tasks[idx].finished_at_ms = Some(now_ms());
            (true, Some(q.tasks[idx].clone()))
        } else if let Some(tx) = q.cancel_senders.get(&task_id) {
            let _ = tx.send(true);
            (true, None)
        } else {
            q.tasks[idx].status = "cancelled".into();
            q.tasks[idx].finished_at_ms = Some(now_ms());
            (true, Some(q.tasks[idx].clone()))
        }
    };
    if let Some(task) = snapshot {
        emit_task(&app, &task);
        start_next_queued(&app);
    }
    Ok(changed)
}

/// 按新加入在前的顺序返回整个队列快照。
#[tauri::command]
pub fn video_get_queue() -> Vec<VideoTask> {
    lock_queue().tasks.clone()
}

/// 清除所有已结束（completed / failed / cancelled）的任务，返回清除数量。
#[tauri::command]
pub fn video_clear_finished(app: AppHandle) -> usize {
    let before = {
        let mut q = lock_queue();
        let before = q.tasks.len();
        q.tasks.retain(|t| !is_terminal_status(&t.status));
        before - q.tasks.len()
    };
    if before > 0 {
        emit_queue(&app);
    }
    before
}

/// 移除一条任务（进行中的会先发取消信号）。返回是否存在过。
#[tauri::command]
pub fn video_remove_task(app: AppHandle, task_id: String) -> bool {
    let (existed, snapshot) = {
        let mut q = lock_queue();
        if let Some(tx) = q.cancel_senders.get(&task_id) {
            let _ = tx.send(true);
        }
        q.plans.remove(&task_id);
        let Some(idx) = q.tasks.iter().position(|t| t.id == task_id) else {
            return false;
        };
        let removed = q.tasks.remove(idx);
        (true, removed)
    };
    if existed {
        let _ = app.emit(
            "useful-tool://video-task-removed",
            serde_json::json!({ "taskId": snapshot.id }),
        );
        emit_queue(&app);
    }
    existed
}

/// 用资源管理器打开该任务文件所在目录（无 task_id 时打开配置的默认下载目录）。
#[tauri::command]
pub fn video_open_output(
    state: State<'_, AppState>,
    task_id: Option<String>,
) -> Result<bool, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let mut dir: Option<PathBuf> = None;
    if let Some(id) = task_id.as_deref() {
        let q = lock_queue();
        if let Some(task) = q.tasks.iter().find(|t| t.id == id) {
            if let Some(fp) = task.file_path.as_deref() {
                let p = PathBuf::from(fp);
                dir = Some(p.parent().map(Path::to_path_buf).unwrap_or(p));
            }
        }
    }
    let dir = dir.unwrap_or_else(|| PathBuf::from(config.module_dirs.ytdlp_download.trim()));
    if dir.as_os_str().is_empty() {
        return Err("E_EMPTY_PATH: 输出目录为空".into());
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("E_OUTPUT_DIR: {e}"))?;
    crate::window_commands::app_open_path(dir.to_string_lossy().into_owned())
}

/* --------------------------------------------------------------------------
配置变更联动
-------------------------------------------------------------------------- */

/// 配置变更回调：插件被禁用时，取消所有进行中的队列任务。
/// 调用方（app_state 的 set_config/reset）必须在释放 config 锁之后调用。
pub fn on_config_changed(config: &AppConfig) -> usize {
    if plugin_allows_video(config).is_err() {
        crate::logger::log_warn(
            "video",
            "useful.video-downloader 已禁用 → 取消进行中的下载队列",
        );
        cancel_all()
    } else {
        0
    }
}

/// 取消所有非终态任务（queued 直接标 cancelled；进行中发 watch 信号，worker 收尾）。
/// 返回受影响的任务数。
pub fn cancel_all() -> usize {
    let mut count = 0usize;
    let mut cancelled_now: Vec<VideoTask> = Vec::new();
    {
        let mut q = lock_queue();
        q.plans.clear();
        for idx in 0..q.tasks.len() {
            let id = q.tasks[idx].id.clone();
            let status = q.tasks[idx].status.clone();
            if status == "queued" {
                q.tasks[idx].status = "cancelled".into();
                q.tasks[idx].finished_at_ms = Some(now_ms());
                cancelled_now.push(q.tasks[idx].clone());
                count += 1;
            } else if !is_terminal_status(&status) {
                if let Some(tx) = q.cancel_senders.get(&id) {
                    let _ = tx.send(true);
                    count += 1;
                }
            }
        }
    }
    if let Some(app) = LAST_APP.get() {
        for task in &cancelled_now {
            emit_task(app, task);
        }
    }
    count
}

/* --------------------------------------------------------------------------
Tests
-------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn cfg() -> AppConfig {
        AppConfig::default()
    }

    fn has_pair(args: &[String], a: &str, b: &str) -> bool {
        args.windows(2).any(|w| w[0] == a && w[1] == b)
    }

    fn has(args: &[String], needle: &str) -> bool {
        args.iter().any(|a| a == needle)
    }

    fn base_request() -> VideoDownloadRequest {
        VideoDownloadRequest {
            url: "https://www.bilibili.com/video/BV1GJ411x7h7".into(),
            title: Some("测试视频".into()),
            container: "mp4".into(),
            embed_subs: Some(false),
            embed_thumbnail: Some(false),
            embed_metadata: Some(false),
            ..Default::default()
        }
    }

    const SAMPLE_JSON: &str = r#"{
      "id": "BV1GJ411x7h7",
      "title": "【4K】DeepSeek V4 技术报告精读：MLA 注意力、MoE 路由与长上下文",
      "description": "从 MLA 注意力到 MoE 路由，一期视频讲透 DeepSeek V4 技术报告。",
      "uploader": "科技小鲸鱼",
      "uploader_url": "https://space.bilibili.com/12345",
      "duration": 1122.5,
      "duration_string": "18:42",
      "thumbnail": "https://i.example/thumb.jpg",
      "view_count": 1284000,
      "like_count": 86000,
      "is_live": false,
      "webpage_url": "https://www.bilibili.com/video/BV1GJ411x7h7",
      "upload_date": "20261218",
      "comment_count": 2341,
      "channel_follower_count": 324000,
      "tags": ["科技", "深度解析", "开源模型"],
      "formats": [
        {"format_id": "137", "ext": "mp4", "resolution": "1920x1080", "width": 1920, "height": 1080,
         "fps": 60, "vcodec": "avc1.640028", "acodec": "none", "filesize": 486000000,
         "tbr": 4800.5, "protocol": "https", "format_note": "1080p60"},
        {"format_id": "140", "ext": "m4a", "resolution": "audio only", "acodec": "mp4a.40.2",
         "vcodec": "none", "filesize_approx": 48000000, "tbr": 129.5, "protocol": "https"},
        {"format_id": "18", "ext": "mp4", "resolution": "1280x720", "width": 1280, "height": 720,
         "fps": 30, "vcodec": "avc1", "acodec": "mp4a", "filesize": 218000000, "tbr": 900.2,
         "protocol": "https", "format_note": "720p"}
      ],
      "subtitles": {
        "zh-Hans": [{"ext": "vtt", "url": "https://sub.example/zh.vtt", "name": "中文（人工校对）"}],
        "en": [{"ext": "srt", "url": "https://sub.example/en.srt", "name": "English"}]
      },
      "automatic_captions": {
        "zh-Hans": [{"ext": "json3", "url": "https://sub.example/auto.json3"}]
      }
    }"#;

    // ---------- parse_ytdlp_json ----------

    #[test]
    fn parse_ytdlp_json_full_sample_parses_metadata_and_formats() {
        let info = parse_ytdlp_json(SAMPLE_JSON).unwrap();
        assert_eq!(info.id, "BV1GJ411x7h7");
        assert!(info.title.contains("DeepSeek V4"));
        assert_eq!(info.uploader, "科技小鲸鱼");
        assert_eq!(
            info.uploader_url.as_deref(),
            Some("https://space.bilibili.com/12345")
        );
        assert_eq!(info.duration_sec, 1122.5);
        assert_eq!(info.duration_string.as_deref(), Some("18:42"));
        assert_eq!(
            info.thumbnail.as_deref(),
            Some("https://i.example/thumb.jpg")
        );
        assert_eq!(info.view_count, Some(1284000));
        assert_eq!(info.like_count, Some(86000));
        assert!(!info.is_live);
        assert_eq!(info.comment_count, Some(2341));
        assert_eq!(info.channel_follower_count, Some(324000));
        assert_eq!(info.upload_date.as_deref(), Some("2026-12-18"));
        assert_eq!(info.tags.len(), 3);
        assert_eq!(info.formats.len(), 3);

        let f137 = info.formats.iter().find(|f| f.format_id == "137").unwrap();
        assert_eq!(f137.width, Some(1920));
        assert_eq!(f137.height, Some(1080));
        assert_eq!(f137.fps, Some(60.0));
        assert_eq!(f137.vcodec.as_deref(), Some("avc1.640028"));
        assert_eq!(f137.acodec, None);
        assert_eq!(f137.filesize, Some(486000000));
        assert_eq!(f137.tbr, Some(4800.5));
        assert_eq!(f137.quality_label.as_deref(), Some("1080p"));
        assert!(f137.has_video);
        assert!(!f137.has_audio);

        let f140 = info.formats.iter().find(|f| f.format_id == "140").unwrap();
        assert_eq!(f140.resolution, "audio only");
        assert_eq!(f140.filesize, None);
        assert_eq!(f140.filesize_approx, Some(48000000));
        assert!(!f140.has_video);
        assert!(f140.has_audio);

        let f18 = info.formats.iter().find(|f| f.format_id == "18").unwrap();
        assert!(f18.has_video && f18.has_audio);
    }

    #[test]
    fn parse_ytdlp_json_handles_missing_optional_fields() {
        let raw = r#"{"id":"x","title":"t","formats":[]}"#;
        let info = parse_ytdlp_json(raw).unwrap();
        assert_eq!(info.id, "x");
        assert_eq!(info.description, "");
        assert_eq!(info.uploader, "");
        assert_eq!(info.duration_sec, 0.0);
        assert_eq!(info.view_count, None);
        assert_eq!(info.like_count, None);
        assert!(!info.is_live);
        assert!(info.formats.is_empty());
        assert!(info.subtitles.is_empty());
        assert_eq!(info.thumbnail, None);
    }

    #[test]
    fn parse_ytdlp_json_handles_subtitles_and_automatic_captions() {
        let info = parse_ytdlp_json(SAMPLE_JSON).unwrap();
        let manual: Vec<_> = info.subtitles.iter().filter(|s| !s.is_auto).collect();
        let auto: Vec<_> = info.subtitles.iter().filter(|s| s.is_auto).collect();
        assert_eq!(manual.len(), 2);
        assert_eq!(auto.len(), 1);
        assert!(manual
            .iter()
            .any(|s| s.lang == "zh-Hans" && s.name == "中文（人工校对）" && s.ext == "vtt"));
        assert!(manual.iter().any(|s| s.lang == "en" && s.ext == "srt"));
        assert_eq!(auto[0].lang, "zh-Hans");
        assert_eq!(auto[0].ext, "json3");
    }

    #[test]
    fn parse_ytdlp_json_rejects_garbage_and_empty() {
        assert!(parse_ytdlp_json("")
            .unwrap_err()
            .starts_with("E_YTDLP_BAD_JSON"));
        assert!(parse_ytdlp_json("not json at all").is_err());
        assert!(parse_ytdlp_json("{}").is_err());
        let err = parse_ytdlp_json(r#"{"error":"This video is unavailable"}"#).unwrap_err();
        assert!(err.starts_with("E_YTDLP_FAILED"));
    }

    #[test]
    fn parse_ytdlp_json_unwraps_playlist_entries() {
        let raw = r#"{"_type":"playlist","title":"list","entries":[{"id":"v1","title":"one","duration":1,"formats":[]},{"id":"v2"}]}"#;
        let info = parse_ytdlp_json(raw).unwrap();
        assert_eq!(info.id, "v1");
        assert_eq!(info.title, "one");
    }

    #[test]
    fn parse_ytdlp_json_accepts_top_level_array_and_embedded_json() {
        let arr = r#"[{"id":"a","title":"A","formats":[]}]"#;
        assert_eq!(parse_ytdlp_json(arr).unwrap().id, "a");
        let noisy = "WARNING: something\n{\"id\":\"b\",\"title\":\"B\"}\n";
        assert_eq!(parse_ytdlp_json(noisy).unwrap().id, "b");
    }

    #[test]
    fn parse_ytdlp_json_sorts_video_formats_best_first() {
        let info = parse_ytdlp_json(SAMPLE_JSON).unwrap();
        assert_eq!(info.formats[0].format_id, "137");
        let ids: Vec<_> = info.formats.iter().map(|f| f.format_id.as_str()).collect();
        assert_eq!(ids, vec!["137", "18", "140"]);
    }

    #[test]
    fn parse_ytdlp_json_number_strings_are_tolerated() {
        let raw = r#"{"id":"n","title":"N","view_count":"42","duration":"90.5","formats":[]}"#;
        let info = parse_ytdlp_json(raw).unwrap();
        assert_eq!(info.view_count, Some(42));
        assert_eq!(info.duration_sec, 90.5);
    }

    // ---------- parse_ytdlp_progress / units ----------

    #[test]
    fn parse_progress_default_line() {
        let p = parse_ytdlp_progress("[download]  12.3% of   10.00MiB at    1.23MiB/s ETA 00:10")
            .unwrap();
        assert!((p.percent - 12.3).abs() < 1e-9);
        assert_eq!(p.total_bytes, 10 * 1024 * 1024);
        assert_eq!(p.download_speed_bps, 1_289_748);
        assert_eq!(p.eta_sec, Some(10));
        assert_eq!(p.downloaded_bytes, 1_289_748);
    }

    #[test]
    fn parse_progress_completed_in_line() {
        let p = parse_ytdlp_progress("[download] 100% of 3.2MiB in 00:05").unwrap();
        assert_eq!(p.percent, 100.0);
        assert_eq!(p.total_bytes, 3_355_443);
        assert_eq!(p.downloaded_bytes, p.total_bytes);
        assert_eq!(p.download_speed_bps, 0);
        assert_eq!(p.eta_sec, None);
    }

    #[test]
    fn parse_progress_handles_units_unknown_and_estimate_tilde() {
        let p = parse_ytdlp_progress("[download]   1.5% of  2.00GiB at  500.00KiB/s ETA 01:23:45")
            .unwrap();
        assert_eq!(p.total_bytes, 2 * 1024 * 1024 * 1024);
        assert_eq!(p.download_speed_bps, 512_000);
        assert_eq!(p.eta_sec, Some(5025));

        let q = parse_ytdlp_progress("[download]  50.0% of ~ 100.00MiB at Unknown B/s ETA Unknown")
            .unwrap();
        assert_eq!(q.percent, 50.0);
        assert_eq!(q.total_bytes, 100 * 1024 * 1024);
        assert_eq!(q.download_speed_bps, 0);
        assert_eq!(q.eta_sec, None);
    }

    #[test]
    fn parse_progress_custom_template_line() {
        let p =
            parse_ytdlp_progress("__UT_PROGRESS__  42.5%|1234567|10000000|NA|2048000|37").unwrap();
        assert_eq!(p.percent, 42.5);
        assert_eq!(p.downloaded_bytes, 1234567);
        assert_eq!(p.total_bytes, 10_000_000);
        assert_eq!(p.download_speed_bps, 2_048_000);
        assert_eq!(p.eta_sec, Some(37));
    }

    #[test]
    fn parse_progress_ignores_non_progress_lines() {
        assert!(parse_ytdlp_progress("[download] Destination: D:\\Videos\\a.mp4").is_none());
        assert!(parse_ytdlp_progress("[info] Available formats for x").is_none());
        assert!(parse_ytdlp_progress("some random text").is_none());
        assert!(parse_ytdlp_progress(
            "[download] 0.0% of ~ 12.00MiB at  1.00MiB/s ETA 00:12 (frag 0/1)"
        )
        .is_some());
    }

    #[test]
    fn parse_size_and_eta_helpers() {
        assert_eq!(parse_size_to_bytes("1.23MiB"), Some(1_289_748));
        assert_eq!(parse_size_to_bytes("500.00KiB"), Some(512_000));
        assert_eq!(parse_size_to_bytes("2.00GiB"), Some(2 * 1024 * 1024 * 1024));
        assert_eq!(parse_size_to_bytes("1024B"), Some(1024));
        assert_eq!(parse_size_to_bytes("Unknown"), None);
        assert_eq!(parse_eta_secs("00:10"), Some(10));
        assert_eq!(parse_eta_secs("01:23:45"), Some(5025));
        assert_eq!(parse_eta_secs("Unknown"), None);
        assert_eq!(format_speed_text(0), "—");
        assert_eq!(format_speed_text(1024), "1.0 KB/s");
        assert_eq!(format_eta_text(Some(5025)), "01:23:45");
        assert_eq!(format_duration_secs(1122.5), "18:42");
    }

    #[test]
    fn parse_destination_all_forms() {
        assert_eq!(
            parse_destination("[download] Destination: D:\\Videos\\a.mp4").as_deref(),
            Some("D:\\Videos\\a.mp4")
        );
        assert_eq!(
            parse_destination("[Merger] Merging formats into \"D:\\Videos\\a.mp4\"").as_deref(),
            Some("D:\\Videos\\a.mp4")
        );
        assert_eq!(
            parse_destination("[download] D:\\Videos\\a.mp4 has already been downloaded")
                .as_deref(),
            Some("D:\\Videos\\a.mp4")
        );
        assert_eq!(
            parse_destination("[ExtractAudio] Destination: D:\\Videos\\a.m4a").as_deref(),
            Some("D:\\Videos\\a.m4a")
        );
        assert_eq!(
            parse_destination("[download] 12.3% of 10MiB at 1MiB/s ETA 00:01"),
            None
        );
    }

    // ---------- args: info ----------

    #[test]
    fn build_info_args_default_mihomo_proxy_and_manual_edge_cookies() {
        let mut c = cfg();
        c.engine_settings.ytdlp.cookie_mode = "edge".into();
        c.engine_settings.ytdlp.cookies_from_browser = "edge".into();
        let args =
            build_ytdlp_info_args(&c, "https://www.bilibili.com/video/BV1GJ411x7h7").unwrap();
        assert_eq!(args[0], "--dump-single-json");
        assert!(has(&args, "--no-warnings"));
        assert!(has(&args, "--skip-download"));
        assert!(has(&args, "--no-playlist"));
        assert!(has(&args, "--no-color"));
        assert!(has(&args, "--newline"));
        assert!(has(&args, "--windows-filenames"));
        assert!(has_pair(&args, "--encoding", "utf-8"));
        assert!(has_pair(&args, "--proxy", "http://127.0.0.1:7890"));
        assert!(has_pair(&args, "--cookies-from-browser", "edge"));
        assert_eq!(args[args.len() - 2], "--");
        assert_eq!(
            args[args.len() - 1],
            "https://www.bilibili.com/video/BV1GJ411x7h7"
        );
    }

    #[test]
    fn build_info_args_uses_configured_mixed_port_and_none_proxy() {
        let mut c = cfg();
        c.engine_settings.mihomo.mixed_port = 7899;
        let args = build_ytdlp_info_args(&c, "https://example.com/v").unwrap();
        assert!(has_pair(&args, "--proxy", "http://127.0.0.1:7899"));

        c.engine_settings.ytdlp.proxy_mode = "none".into();
        let args = build_ytdlp_info_args(&c, "https://example.com/v").unwrap();
        assert!(has_pair(&args, "--proxy", ""));
    }

    #[test]
    fn build_info_args_skips_cookies_when_none() {
        let mut c = cfg();
        c.engine_settings.ytdlp.cookie_mode = "none".into();
        c.engine_settings.ytdlp.cookies_from_browser = "none".into();
        let args = build_ytdlp_info_args(&c, "https://example.com/v").unwrap();
        assert!(!has(&args, "--cookies-from-browser"));
        assert!(!has(&args, "--cookies"));
    }

    #[test]
    fn build_info_args_rejects_bad_urls() {
        let c = cfg();
        assert!(build_ytdlp_info_args(&c, "ftp://example.com/x")
            .unwrap_err()
            .contains("E_INVALID_URL"));
        assert!(build_ytdlp_info_args(&c, "--exec=whoami")
            .unwrap_err()
            .contains("E_INVALID_URL"));
        assert!(build_ytdlp_info_args(&c, "https://exa mple.com")
            .unwrap_err()
            .contains("E_INVALID_URL"));
        assert!(build_ytdlp_info_args(&c, "https://").is_err());
        assert!(build_ytdlp_info_args(&c, "").is_err());
    }

    #[test]
    fn system_proxy_lookup_precedence_and_normalization() {
        let hit = system_proxy_from_lookup(|k| {
            if k == "HTTP_PROXY" {
                Some("127.0.0.1:8080".into())
            } else if k == "HTTPS_PROXY" {
                Some("http://127.0.0.1:7890".into())
            } else {
                None
            }
        });
        assert_eq!(hit.as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(
            system_proxy_from_lookup(|k| (k == "HTTP_PROXY").then(|| "127.0.0.1:8080".to_string()))
                .as_deref(),
            Some("http://127.0.0.1:8080")
        );
        assert_eq!(system_proxy_from_lookup(|_| None), None);
    }

    // ---------- args: download ----------

    #[test]
    fn build_download_args_basic_contains_progress_and_output() {
        let c = cfg();
        let req = base_request();
        let out = Path::new("D:\\Videos\\Downloads");
        let args = build_download_args(&req, &c, out, None, "https://example.com/v").unwrap();
        assert!(has(&args, "--newline"));
        assert!(has(&args, "--no-color"));
        assert!(has(&args, "--windows-filenames"));
        assert!(has_pair(&args, "--encoding", "utf-8"));
        assert!(has(&args, "--progress"));
        assert!(has_pair(&args, "--progress-template", PROGRESS_TEMPLATE));
        // ffmpeg 不在时走单文件回退选择器（真实 enqueue 会因 E_FFMPEG_MISSING 拒绝）。
        assert!(has_pair(&args, "-f", "best[ext=mp4]/best"));
        assert!(has_pair(&args, "-P", "D:\\Videos\\Downloads"));
        assert!(has_pair(&args, "-o", "%(title)s.%(ext)s"));
        assert!(has_pair(&args, "--merge-output-format", "mp4"));
        assert_eq!(args[args.len() - 2], "--");
        assert_eq!(args[args.len() - 1], "https://example.com/v");
    }

    #[test]
    fn build_download_args_embeds_and_ffmpeg_location() {
        let c = cfg();
        let mut req = base_request();
        req.embed_subs = Some(true);
        req.embed_thumbnail = Some(true);
        req.embed_metadata = Some(true);
        req.subtitle_langs = vec!["zh-Hans".into(), "en".into()];
        let ff = Path::new("C:\\Tools\\ffmpeg.exe");
        let args = build_download_args(
            &req,
            &c,
            Path::new("out"),
            Some(ff),
            "https://example.com/v",
        )
        .unwrap();
        assert!(has(&args, "--embed-subs"));
        assert!(has_pair(&args, "--sleep-subtitles", "2"));
        assert!(has(&args, "--embed-thumbnail"));
        assert!(has(&args, "--embed-metadata"));
        assert!(has_pair(&args, "--sub-langs", "zh-Hans,en"));
        assert!(has_pair(
            &args,
            "--ffmpeg-location",
            "C:\\Tools\\ffmpeg.exe"
        ));
    }

    #[test]
    fn build_download_args_uses_config_defaults_when_request_flags_absent() {
        // Phase 2C-Hotfix2.1：封面默认关闭，字幕/元数据保持默认开启。
        let c = cfg();
        let mut req = base_request();
        req.embed_subs = None;
        req.embed_thumbnail = None;
        req.embed_metadata = None;
        let args =
            build_download_args(&req, &c, Path::new("out"), None, "https://example.com/v").unwrap();
        assert!(has(&args, "--embed-subs"));
        assert!(has_pair(&args, "--sleep-subtitles", "2"));
        assert!(!has(&args, "--embed-thumbnail"));
        assert!(has(&args, "--embed-metadata"));
        assert!(has_pair(&args, "--sub-langs", "all"));
    }

    #[test]
    fn build_download_args_audio_only_extracts_m4a() {
        let mut req = base_request();
        req.audio_only = true;
        let args = build_download_args(
            &req,
            &cfg(),
            Path::new("out"),
            None,
            "https://example.com/v",
        )
        .unwrap();
        assert!(has_pair(&args, "-f", "bestaudio/best"));
        assert!(has(&args, "-x"));
        assert!(has_pair(&args, "--audio-format", "m4a"));
        assert!(has(&args, "--audio-quality"));
        assert!(!has(&args, "--merge-output-format"));
    }

    #[test]
    fn build_download_args_container_defaults_from_config_and_best_skips_merge() {
        let mut c = cfg();
        c.engine_settings.ytdlp.format = "webm".into();
        let mut req = base_request();
        req.container = String::new();
        let args =
            build_download_args(&req, &c, Path::new("out"), None, "https://example.com/v").unwrap();
        assert!(has_pair(&args, "--merge-output-format", "webm"));
        req.container = "best".into();
        let args =
            build_download_args(&req, &c, Path::new("out"), None, "https://example.com/v").unwrap();
        assert!(!has(&args, "--merge-output-format"));
    }

    #[test]
    fn build_download_args_format_selector_variants() {
        let c = cfg();
        let mut req = base_request();
        req.format_id = Some("137".into());
        assert_eq!(build_format_selector(&req, true), "137+bestaudio/137");
        assert_eq!(build_format_selector(&req, false), "137");
        req.format_id = None;
        req.quality = Some("1080p".into());
        assert_eq!(
            build_format_selector(&req, true),
            "bv*[height<=1080]+ba/b[height<=1080]/b"
        );
        assert_eq!(
            build_format_selector(&req, false),
            "b[height<=1080][ext=mp4]/b[height<=1080]/b"
        );
        req.quality = None;
        assert_eq!(build_format_selector(&req, true), "bv*+ba/b");
        assert_eq!(build_format_selector(&req, false), "best[ext=mp4]/best");
        let _ = c;
    }

    #[test]
    fn build_download_args_appends_raw_config_and_extra_args_tokens() {
        let mut c = cfg();
        let adv = c.engine_advanced.get_mut("ytdlp").unwrap();
        adv.raw_config =
            "# comment line\n--write-thumbnail\n--user-agent \"My Agent\"\n--limit-rate '2M'"
                .into();
        adv.extra_args = "--retries 3 --sponsorblock-mark all".into();
        let args = build_download_args(
            &base_request(),
            &c,
            Path::new("out"),
            None,
            "https://example.com/v",
        )
        .unwrap();
        assert!(has(&args, "--write-thumbnail"));
        assert!(has_pair(&args, "--user-agent", "My Agent"));
        assert!(has_pair(&args, "--limit-rate", "2M"));
        assert!(has_pair(&args, "--retries", "3"));
        assert!(has_pair(&args, "--sponsorblock-mark", "all"));
        assert!(!args.iter().any(|a| a.contains("comment")));
    }

    #[test]
    fn tokenize_cli_handles_quotes_and_comments() {
        let t = tokenize_cli("--a 1 2\n# skip me\n--b 'hello world'\n--c \"x y\"");
        assert_eq!(t, vec!["--a", "1", "2", "--b", "hello world", "--c", "x y"]);
        assert!(tokenize_cli("  \n# only comment\n").is_empty());
    }

    #[test]
    fn build_download_args_none_proxy_passes_empty_and_cookies_optional() {
        let mut c = cfg();
        c.engine_settings.ytdlp.proxy_mode = "none".into();
        c.engine_settings.ytdlp.cookie_mode = "none".into();
        c.engine_settings.ytdlp.cookies_from_browser = "none".into();
        let args = build_download_args(
            &base_request(),
            &c,
            Path::new("out"),
            None,
            "https://example.com/v",
        )
        .unwrap();
        assert!(has_pair(&args, "--proxy", ""));
        assert!(!has(&args, "--cookies-from-browser"));
        assert!(!has(&args, "--sleep-subtitles"));
    }

    #[test]
    fn build_download_args_manual_cookie_modes_override_auto() {
        let dir =
            std::env::temp_dir().join(format!("useful-tool-video-cookie-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let cookies = dir.join("cookies.txt");
        std::fs::write(&cookies, b"# Netscape HTTP Cookie File\n").unwrap();
        let cookies_text = cookies.to_string_lossy().into_owned();

        let mut c = cfg();
        // 手动 cookies_file 模式：即使同时配置了浏览器，也只用 cookies.txt。
        c.engine_settings.ytdlp.cookie_mode = "cookies_file".into();
        c.engine_settings.ytdlp.cookies_from_browser = "edge".into();
        c.engine_settings.ytdlp.cookies_file = cookies_text.clone();
        let args = build_download_args(
            &base_request(),
            &c,
            Path::new("out"),
            None,
            "https://example.com/v",
        )
        .unwrap();
        assert!(has_pair(&args, "--cookies", &cookies_text));
        assert!(!has(&args, "--cookies-from-browser"));

        // 手动 none：即使文件仍配置，也不传任何 Cookie。
        c.engine_settings.ytdlp.cookie_mode = "none".into();
        let args = build_download_args(
            &base_request(),
            &c,
            Path::new("out"),
            None,
            "https://example.com/v",
        )
        .unwrap();
        assert!(!has(&args, "--cookies"));
        assert!(!has(&args, "--cookies-from-browser"));

        // 手动 edge：直接覆盖 cookies.txt 文件。
        c.engine_settings.ytdlp.cookie_mode = "edge".into();
        c.engine_settings.ytdlp.cookies_from_browser = "edge".into();
        let args = build_download_args(
            &base_request(),
            &c,
            Path::new("out"),
            None,
            "https://example.com/v",
        )
        .unwrap();
        assert!(has_pair(&args, "--cookies-from-browser", "edge"));
        assert!(!has(&args, "--cookies"));

        // 手动 chrome。
        c.engine_settings.ytdlp.cookie_mode = "chrome".into();
        let args = build_download_args(
            &base_request(),
            &c,
            Path::new("out"),
            None,
            "https://example.com/v",
        )
        .unwrap();
        assert!(has_pair(&args, "--cookies-from-browser", "chrome"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cookie_file_missing_is_rejected_before_spawn() {
        let mut c = cfg();
        c.engine_settings.ytdlp.cookie_mode = "cookies_file".into();
        c.engine_settings.ytdlp.cookies_file = "Z:\\definitely-missing\\cookies.txt".to_string();
        let err = build_download_args(
            &base_request(),
            &c,
            Path::new("out"),
            None,
            "https://example.com/v",
        )
        .unwrap_err();
        assert!(err.starts_with("E_COOKIE_FILE_MISSING"));
        assert!(err.contains("cookies.txt"));
        let err = build_ytdlp_info_args(&c, "https://example.com/v").unwrap_err();
        assert!(err.starts_with("E_COOKIE_FILE_MISSING"));
    }

    // ---------- Cookie 智能路由 ----------

    #[test]
    fn ytdlp_cookie_defaults_are_auto_edge_and_domains() {
        let c = cfg();
        let y = &c.engine_settings.ytdlp;
        assert_eq!(y.cookie_mode, "auto");
        assert_eq!(y.cookie_default_browser, "edge");
        assert_eq!(
            y.cookie_domains,
            vec!["douyin.com", "xiaohongshu.com", "weibo.com"]
        );
        assert!(!y.embed_thumbnail);
    }

    #[test]
    fn auto_cookie_public_sites_use_empty_cookie() {
        let c = cfg();
        for url in [
            "https://www.bilibili.com/video/BV1GJ411x7h7",
            "https://b23.tv/abc",
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ",
            "https://vimeo.com/123456",
        ] {
            let decision = resolve_cookie_strategy(url, &c).unwrap();
            assert_eq!(decision.strategy_label, "自动 · 空 Cookie", "{url}");
            assert!(decision.args.is_empty(), "{url}");
        }
    }

    #[test]
    fn auto_cookie_strong_sites_use_default_browser_with_subdomains() {
        let mut c = cfg();
        for url in [
            "https://www.douyin.com/video/1",
            "https://v.douyin.com/abc",
            "https://m.xiaohongshu.com/explore/1",
            "https://weibo.com/tv/show/1",
        ] {
            let decision = resolve_cookie_strategy(url, &c).unwrap();
            assert_eq!(decision.strategy_label, "自动 · Edge Cookie", "{url}");
            assert!(has_pair(&decision.args, "--cookies-from-browser", "edge"));
        }

        c.engine_settings.ytdlp.cookie_default_browser = "chrome".into();
        let decision = resolve_cookie_strategy("https://www.douyin.com/video/1", &c).unwrap();
        assert_eq!(decision.strategy_label, "自动 · Chrome Cookie");
        assert!(has_pair(&decision.args, "--cookies-from-browser", "chrome"));
    }

    #[test]
    fn auto_cookie_custom_domains_match_subdomain_and_unknown_is_empty() {
        let mut c = cfg();
        c.engine_settings
            .ytdlp
            .cookie_domains
            .push("Example.COM".into());
        let decision = resolve_cookie_strategy("https://video.example.com/watch/1", &c).unwrap();
        assert_eq!(decision.strategy_label, "自动 · Edge Cookie");
        let decision = resolve_cookie_strategy("https://example.com/watch/1", &c).unwrap();
        assert_eq!(decision.strategy_label, "自动 · Edge Cookie");
        let decision = resolve_cookie_strategy("https://notexample.com/watch/1", &c).unwrap();
        assert_eq!(decision.strategy_label, "自动 · 空 Cookie");
        assert!(decision.args.is_empty());
        let decision = resolve_cookie_strategy("https://www.youtube.com/watch?v=x", &c).unwrap();
        assert_eq!(decision.strategy_label, "自动 · 空 Cookie");
        assert!(decision.args.is_empty());
    }

    #[test]
    fn auto_cookie_prefers_existing_file_and_falls_back_when_missing() {
        let dir =
            std::env::temp_dir().join(format!("useful-tool-video-cookie-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let cookies = dir.join("cookies.txt");
        std::fs::write(&cookies, b"# Netscape HTTP Cookie File\n").unwrap();
        let cookies_text = cookies.to_string_lossy().into_owned();

        let mut c = cfg();
        c.engine_settings.ytdlp.cookies_file = cookies_text.clone();
        // 公开站点优先空 Cookie，即使已有 cookies.txt。
        let public =
            resolve_cookie_strategy("https://www.bilibili.com/video/BV1GJ411x7h7", &c).unwrap();
        assert_eq!(public.strategy_label, "自动 · 空 Cookie");
        assert!(public.args.is_empty());
        let decision = resolve_cookie_strategy("https://www.douyin.com/video/1", &c).unwrap();
        assert_eq!(decision.strategy_label, "自动 · cookies.txt");
        assert!(has_pair(&decision.args, "--cookies", &cookies_text));

        c.engine_settings.ytdlp.cookies_file =
            dir.join("missing.txt").to_string_lossy().into_owned();
        let decision = resolve_cookie_strategy("https://www.douyin.com/video/1", &c).unwrap();
        assert_eq!(decision.strategy_label, "自动 · Edge Cookie");
        assert!(has_pair(&decision.args, "--cookies-from-browser", "edge"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn manual_cookies_file_missing_path_or_file_errors() {
        let mut c = cfg();
        c.engine_settings.ytdlp.cookie_mode = "cookies_file".into();
        let err = resolve_cookie_strategy("https://example.com/v", &c).unwrap_err();
        assert!(err.starts_with("E_COOKIE_FILE_MISSING"));
        c.engine_settings.ytdlp.cookies_file = "Z:\\definitely-missing\\cookies.txt".into();
        let err = resolve_cookie_strategy("https://example.com/v", &c).unwrap_err();
        assert!(err.starts_with("E_COOKIE_FILE_MISSING"));
        assert!(err.contains("cookies.txt"));
    }

    #[test]
    fn build_args_route_cookies_by_host_in_auto_mode() {
        let c = cfg();
        let douyin = build_download_args(
            &base_request(),
            &c,
            Path::new("out"),
            None,
            "https://www.douyin.com/video/1",
        )
        .unwrap();
        assert!(has_pair(&douyin, "--cookies-from-browser", "edge"));
        let bilibili = build_download_args(
            &base_request(),
            &c,
            Path::new("out"),
            None,
            "https://www.bilibili.com/video/BV1GJ411x7h7",
        )
        .unwrap();
        assert!(!has(&bilibili, "--cookies"));
        assert!(!has(&bilibili, "--cookies-from-browser"));
        let info = build_ytdlp_info_args(&c, "https://www.douyin.com/video/1").unwrap();
        assert!(has_pair(&info, "--cookies-from-browser", "edge"));
    }

    // ---------- 封面降级 ----------

    #[test]
    fn thumbnail_processing_errors_are_detected() {
        assert!(is_thumbnail_processing_error(
            "WARNING: [ThumbnailsConvertor] Unable to convert thumbnail from webp to jpg"
        ));
        assert!(is_thumbnail_processing_error(
            "ERROR: [EmbedThumbnail] Could not write thumbnail: Permission denied"
        ));
        assert!(is_thumbnail_processing_error(
            "ERROR: Could not convert thumbnail with ffmpeg: Invalid argument"
        ));
        assert!(is_thumbnail_processing_error(
            "WARNING: thumbnail conversion failed for cover.webp -> cover.jpg"
        ));
        assert!(!is_thumbnail_processing_error(
            "[ThumbnailsConvertor] Converting thumbnail \"cover.webp\" to jpg"
        ));
        assert!(!is_thumbnail_processing_error(
            "[Merger] Merging formats into \"a.mp4\""
        ));
    }

    #[test]
    fn strip_thumbnail_args_removes_cover_flags_only() {
        let args: Vec<String> = [
            "--embed-thumbnail",
            "--write-thumbnail",
            "--convert-thumbnails",
            "jpg",
            "--write-all-thumbnails",
            "--embed-metadata",
            "-f",
            "137+bestaudio/137",
            "--sub-langs",
            "zh-Hans",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert!(has_thumbnail_args(&args));
        let stripped = strip_thumbnail_args(&args);
        assert!(!has_thumbnail_args(&stripped));
        assert!(!has(&stripped, "--convert-thumbnails"));
        assert!(!has(&stripped, "jpg"));
        assert!(has(&stripped, "--embed-metadata"));
        assert!(has_pair(&stripped, "-f", "137+bestaudio/137"));
        assert!(has_pair(&stripped, "--sub-langs", "zh-Hans"));

        let equals_form = vec![
            "--convert-thumbnails=jpg".to_string(),
            "--embed-thumbnail".to_string(),
            "--embed-metadata".to_string(),
        ];
        assert_eq!(
            strip_thumbnail_args(&equals_form),
            vec!["--embed-metadata".to_string()]
        );
    }

    #[test]
    fn thumbnail_retry_decision_only_once() {
        assert!(should_retry_without_thumbnail(true, true, false));
        assert!(!should_retry_without_thumbnail(true, false, false));
        assert!(!should_retry_without_thumbnail(true, true, true));
        assert!(!should_retry_without_thumbnail(false, true, false));
    }

    #[test]
    fn ytdlp_env_pairs_force_utf8_output() {
        let pairs = ytdlp_env_pairs();
        assert_eq!(pairs.len(), 2);
        assert!(pairs
            .iter()
            .any(|(key, value)| *key == "PYTHONUTF8" && *value == "1"));
        assert!(pairs
            .iter()
            .any(|(key, value)| *key == "PYTHONIOENCODING" && *value == "utf-8:replace"));
    }

    #[test]
    fn subtitle_429_detection_and_retry_decision() {
        assert!(is_subtitle_rate_limit_error(
            "WARNING: Unable to download video subtitles for 'zh-Hans': HTTP Error 429: Too Many Requests"
        ));
        assert!(!is_subtitle_rate_limit_error(
            "WARNING: Unable to download video subtitles for 'en': HTTP Error 404: Not Found"
        ));
        assert!(!is_subtitle_rate_limit_error(
            "ERROR: Unable to download video: HTTP Error 429"
        ));

        let args: Vec<String> = [
            "--write-subs",
            "--write-auto-subs",
            "--sleep-subtitles",
            "2",
            "--sub-langs",
            "zh-Hans,en",
            "-f",
            "137+bestaudio/137",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert!(has_subtitle_args(&args));
        let stripped = strip_subtitle_args(&args);
        assert!(!has_subtitle_args(&stripped));
        assert!(!has_pair(&stripped, "--sleep-subtitles", "2"));
        assert!(has_pair(&stripped, "-f", "137+bestaudio/137"));

        assert!(should_retry_without_subtitles(true, true, false));
        assert!(!should_retry_without_subtitles(true, false, false));
        assert!(!should_retry_without_subtitles(true, true, true));
        assert!(!should_retry_without_subtitles(false, true, false));
    }

    #[test]
    fn cookie_database_lock_error_is_classified_with_chinese_hint() {
        let raw = "WARNING: [youtube] something\nERROR: Could not copy Chrome cookie database. See https://github.com/yt-dlp/yt-dlp/issues/7271 for more info";
        let normalized = normalize_ytdlp_error(raw);
        assert!(normalized.starts_with("E_COOKIE_DB_LOCKED"));
        assert!(normalized.contains("cookies.txt"));
        assert!(normalized.contains("无 Cookie"));
        assert!(!normalized.contains("E_YTDLP_FAILED"));

        let from_other_case = normalize_ytdlp_error(
            "ERROR: failed to read cookie database from C:\\Users\\LinOcean\\Cookies",
        );
        assert!(from_other_case.starts_with("E_COOKIE_DB_LOCKED"));
    }

    #[test]
    fn errno_22_is_translated_to_actionable_chinese() {
        let normalized = normalize_ytdlp_error(
            "ERROR: [Errno 22] Invalid argument: 'D:\\\\视频\\\\标题：合集.mp4'",
        );
        assert!(normalized.starts_with("E_ERRNO_22"));
        assert!(normalized.contains("windows-filenames"));
        assert!(normalized.contains("UTF-8"));
    }

    #[test]
    fn normalize_error_keeps_only_one_diagnostic_line() {
        let raw = "WARNING: something\nERROR: [youtube] Video unavailable\n  extra context";
        assert_eq!(
            normalize_ytdlp_error(raw),
            "ERROR: [youtube] Video unavailable"
        );
    }

    // ---------- gating ----------

    #[test]
    fn plugin_gate_blocks_disabled_and_defaults_enabled() {
        let mut c = cfg();
        assert!(plugin_allows_video(&c).is_ok());
        c.plugin_states.get_mut(VIDEO_PLUGIN_ID).unwrap().enabled = false;
        let err = plugin_allows_video(&c).unwrap_err();
        assert!(err.starts_with("E_PLUGIN_DISABLED"));
        assert!(err.contains("useful.video-downloader"));
    }

    #[test]
    fn plugin_gate_missing_state_defaults_to_enabled_and_strict_still_allowed() {
        let mut c = cfg();
        c.plugin_states.remove(VIDEO_PLUGIN_ID);
        assert!(plugin_allows_video(&c).is_ok());
        c.plugin_trust_mode = "strict".into();
        assert!(plugin_allows_video(&c).is_ok());
    }

    #[test]
    fn on_config_changed_returns_without_error_when_enabled() {
        assert_eq!(on_config_changed(&cfg()), 0);
    }

    // ---------- engine status ----------

    #[test]
    fn engine_status_reports_missing_components_with_actionable_message() {
        let st = build_engine_status(&cfg(), None, None, None);
        assert!(!st.available);
        assert!(!st.ffmpeg_available);
        assert!(st.plugin_enabled);
        assert!(st.message.contains("组件管理"));
        assert!(st.message.contains("ytdlp"));
        assert!(st.message.contains("ffmpeg"));
        assert_eq!(st.path, None);
    }

    #[test]
    fn engine_status_reports_available_and_ffmpeg() {
        let st = build_engine_status(
            &cfg(),
            Some(Path::new("C:\\bin\\yt-dlp.exe")),
            Some(Path::new("C:\\bin\\ffmpeg.exe")),
            Some("2026.11.18"),
        );
        assert!(st.available);
        assert!(st.ffmpeg_available);
        assert_eq!(st.version.as_deref(), Some("2026.11.18"));
        assert_eq!(st.path.as_deref(), Some("C:\\bin\\yt-dlp.exe"));
        assert!(st.message.contains("已就绪"));
        assert!(st.message.contains("FFmpeg 已就绪"));
    }

    #[test]
    fn engine_status_marks_plugin_disabled() {
        let mut c = cfg();
        c.plugin_states.get_mut(VIDEO_PLUGIN_ID).unwrap().enabled = false;
        let st = build_engine_status(&c, Some(Path::new("x")), Some(Path::new("y")), Some("v"));
        assert!(!st.plugin_enabled);
        assert!(st.message.contains("已禁用"));
        assert!(st.available); // 二进制存在仍是 true；调用方按 plugin_enabled 判断
    }

    #[test]
    fn resolve_component_path_uses_component_paths_override() {
        let dir = std::env::temp_dir().join(format!("useful-tool-video-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("yt-dlp.exe");
        std::fs::write(&fake, b"stub").unwrap();
        let mut c = cfg();
        c.component_paths
            .insert("ytdlp".into(), fake.to_string_lossy().into_owned());
        let got = resolve_component_path(&c, "ytdlp").expect("override path resolved");
        assert_eq!(
            std::fs::canonicalize(got).unwrap(),
            std::fs::canonicalize(&fake).unwrap()
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_component_path_uses_component_root_when_absolute() {
        let dir =
            std::env::temp_dir().join(format!("useful-tool-video-root-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("ffmpeg.exe");
        std::fs::write(&fake, b"stub").unwrap();
        let mut c = cfg();
        c.component_root = dir.to_string_lossy().into_owned();
        let got = resolve_component_path(&c, "ffmpeg").expect("root path resolved");
        assert_eq!(
            std::fs::canonicalize(got).unwrap(),
            std::fs::canonicalize(&fake).unwrap()
        );
        assert_eq!(resolve_component_path(&c, "ytdlp"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // ---------- serialization shape ----------

    #[test]
    fn video_task_serializes_camel_case_contract() {
        let task = VideoTask {
            id: "video-1".into(),
            url: "https://example.com/v".into(),
            title: "t".into(),
            thumbnail: None,
            status: "downloading".into(),
            progress: VideoProgress {
                percent: 12.3,
                download_speed_bps: 100,
                eta_sec: Some(5),
                downloaded_bytes: 10,
                total_bytes: 100,
            },
            file_path: Some("C:\\a.mp4".into()),
            file_size: Some(99),
            format_summary: "1080p · MP4".into(),
            subtitle_langs: vec!["en".into()],
            cookie_strategy: "自动 · 空 Cookie".into(),
            error: None,
            created_at_ms: 1,
            started_at_ms: Some(2),
            finished_at_ms: None,
            log: vec!["secret".into()],
        };
        let v: Value = serde_json::to_value(&task).unwrap();
        assert_eq!(v["progress"]["downloadSpeedBps"], 100);
        assert_eq!(v["progress"]["etaSec"], 5);
        assert_eq!(v["filePath"], "C:\\a.mp4");
        assert_eq!(v["formatSummary"], "1080p · MP4");
        assert_eq!(v["subtitleLangs"][0], "en");
        assert_eq!(v["cookieStrategy"], "自动 · 空 Cookie");
        assert_eq!(v["createdAtMs"], 1);
        assert!(v.get("log").is_none()); // 不随队列事件序列化
    }

    #[test]
    fn video_format_and_info_serialize_camel_case() {
        let info = parse_ytdlp_json(SAMPLE_JSON).unwrap();
        let v = serde_json::to_value(&info).unwrap();
        assert_eq!(v["durationSec"], 1122.5);
        assert_eq!(v["viewCount"], 1284000);
        assert_eq!(v["isLive"], false);
        assert_eq!(v["formats"][0]["formatId"], "137");
        assert_eq!(v["formats"][0]["hasVideo"], true);
        assert!(v["formats"][0].get("filesizeApprox").is_some());
        assert_eq!(v["subtitles"][0]["isAuto"], false);
        assert_eq!(v["cookieStrategy"], "");
    }

    #[test]
    fn video_download_request_deserializes_from_frontend_json() {
        let raw = r#"{"url":"https://example.com/v","title":"标题","formatId":"137","audioOnly":false,"container":"mp4","embedSubs":true,"embedThumbnail":false,"embedMetadata":true,"subtitleLangs":["zh-Hans"]}"#;
        let req: VideoDownloadRequest = serde_json::from_str(raw).unwrap();
        assert_eq!(req.url, "https://example.com/v");
        assert_eq!(req.format_id.as_deref(), Some("137"));
        assert_eq!(req.embed_subs, Some(true));
        assert_eq!(req.embed_thumbnail, Some(false));
        assert_eq!(req.subtitle_langs, vec!["zh-Hans"]);
        assert_eq!(req.quality, None);
        assert_eq!(req.audio_only, false);
    }

    #[test]
    fn request_summary_and_output_dir_behave() {
        let c = cfg();
        let req = base_request();
        assert_eq!(summarize_request(&req, &c), "最佳画质 · MP4");
        assert_eq!(
            resolve_output_dir(&req, &c),
            PathBuf::from("D:\\Videos\\Downloads")
        );
        let mut r2 = req.clone();
        r2.quality = Some("1080p".into());
        assert_eq!(summarize_request(&r2, &c), "1080p · MP4");
        r2.audio_only = true;
        assert_eq!(summarize_request(&r2, &c), "仅音频 · M4A");
    }
}
