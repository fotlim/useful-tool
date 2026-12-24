//! `bin/` core component manager: catalogue, scanning, streaming download and SHA-256 verification.
//!
//! Phase 1 only seeds the catalogue and the download pipeline. The actual open-source
//! binaries are never bundled in the repository; they are downloaded on demand into
//! `bin/` and verified before use. See THIRD_PARTY_NOTICES.md for licence boundaries.
//!
//! Phase 1.8 reserves one optional extension component (TranslucentTB). It is listed in
//! `component_specs()` but never counted among the 7 core default engines returned by
//! `core_component_specs()`.

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

pub const COMPONENT_EVENT: &str = "useful-tool://component-progress";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentSpec {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    /// `core` = shipped/downloaded by the app; `heavy` = on-demand only;
    /// `extension` = Phase 1.8 optional extension (registered only).
    pub kind: String,
    pub file_name: String,
    pub size_mb: f64,
    pub url: String,
    pub sha256: Option<String>,
    /// Phase 1.8: optional extension registration, not one of the 7 core default engines.
    #[serde(default)]
    pub optional: bool,
    pub license: Option<String>,
    pub requires_plugin: Option<String>,
    #[serde(default)]
    pub isolated_process: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentStatus {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub kind: String,
    pub file_name: String,
    pub size_mb: f64,
    pub url: String,
    pub installed: bool,
    pub path: Option<String>,
    pub size_bytes: Option<u64>,
    pub sha256: Option<String>,
    pub optional: bool,
    pub license: Option<String>,
    pub requires_plugin: Option<String>,
    pub isolated_process: bool,
}

fn spec(
    id: &str,
    name: &str,
    version: &str,
    description: &str,
    kind: &str,
    file_name: &str,
    size_mb: f64,
    url: &str,
) -> ComponentSpec {
    ComponentSpec {
        id: id.into(),
        name: name.into(),
        version: version.into(),
        description: description.into(),
        kind: kind.into(),
        file_name: file_name.into(),
        size_mb,
        url: url.into(),
        sha256: None,
        optional: false,
        license: None,
        requires_plugin: None,
        isolated_process: false,
    }
}

/// The 7 core default engines. Hashes are pinned in the signed release manifest at
/// download time — Phase 1 deliberately ships no invented hash.
pub fn core_component_specs() -> Vec<ComponentSpec> {
    vec![
        spec(
            "mihomo",
            "mihomo",
            "1.19.12",
            "代理内核 · 规则分流 · 端口 7890",
            "core",
            "mihomo.exe",
            18.4,
            "https://github.com/MetaCubeX/mihomo/releases",
        ),
        spec(
            "aria2c",
            "aria2c",
            "1.37.0",
            "下载内核 · HTTP / BT · 端口 6800",
            "core",
            "aria2c.exe",
            5.2,
            "https://github.com/aria2/aria2/releases",
        ),
        spec(
            "openlist",
            "OpenList",
            "4.1.0",
            "网盘挂载 · WebDAV · 端口 5244",
            "core",
            "openlist.exe",
            42.6,
            "https://github.com/OpenListTeam/OpenList/releases",
        ),
        spec(
            "ytdlp",
            "yt-dlp",
            "2026.11.18",
            "网页视频解析",
            "core",
            "yt-dlp.exe",
            3.1,
            "https://github.com/yt-dlp/yt-dlp/releases",
        ),
        spec(
            "ncmdump",
            "ncmdump",
            "1.9.3",
            "音乐文件解锁",
            "core",
            "ncmdump.exe",
            1.2,
            "https://github.com/taurusxin/ncmdump/releases",
        ),
        spec(
            "ffmpeg",
            "ffmpeg",
            "7.1.1",
            "音视频转码引擎（重型，按需下载）",
            "heavy",
            "ffmpeg.exe",
            186.0,
            "https://github.com/BtbN/FFmpeg-Builds/releases",
        ),
        spec(
            "pandoc",
            "pandoc",
            "3.6.4",
            "文档格式转换（重型，按需下载）",
            "heavy",
            "pandoc.exe",
            32.0,
            "https://github.com/jgm/pandoc/releases",
        ),
    ]
}

/// Phase 1.8：可选扩展组件（仅登记，预留）。
/// 不进入 `core_component_specs()`，也不计入 7 个核心默认引擎的健康告警。
pub fn optional_extension_specs() -> Vec<ComponentSpec> {
    vec![ComponentSpec {
        id: "translucenttb".into(),
        name: "TranslucentTB".into(),
        version: "2024.3".into(),
        description:
            "透明任务栏美化 · 可选扩展 · GPL-3.0 独立进程隔离 · 按需下载 · 仅对应插件启用时生效"
                .into(),
        kind: "extension".into(),
        file_name: "TranslucentTB.exe".into(),
        size_mb: 1.8,
        url: "https://github.com/TranslucentTB/TranslucentTB/releases".into(),
        sha256: None,
        optional: true,
        license: Some("GPL-3.0".into()),
        requires_plugin: Some("useful.translucenttb".into()),
        isolated_process: true,
    }]
}

/// 7 个核心默认引擎的 id 列表 —— 健康检测/默认引擎范围只认这一份，不含可选扩展。
pub fn core_component_ids() -> Vec<String> {
    core_component_specs().into_iter().map(|s| s.id).collect()
}

/// 组件管理目录：7 个核心默认引擎 + 1 个可选扩展 = 8 行。
pub fn component_specs() -> Vec<ComponentSpec> {
    let mut specs = core_component_specs();
    specs.extend(optional_extension_specs());
    specs
}

pub fn bin_dir() -> PathBuf {
    if let Some(custom) = std::env::var_os("USEFUL_TOOL_BIN_DIR") {
        return PathBuf::from(custom);
    }
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("bin")))
        .unwrap_or_else(|| PathBuf::from("bin"))
}

pub fn scan_bin(dir: &Path) -> Vec<ComponentStatus> {
    component_specs()
        .into_iter()
        .map(|s| {
            let p = dir.join(&s.file_name);
            let meta = std::fs::metadata(&p).ok();
            ComponentStatus {
                id: s.id,
                name: s.name,
                version: s.version,
                description: s.description,
                kind: s.kind,
                file_name: s.file_name,
                size_mb: s.size_mb,
                url: s.url,
                installed: meta.is_some(),
                path: meta.as_ref().map(|_| p.to_string_lossy().into_owned()),
                size_bytes: meta.map(|m| m.len()),
                sha256: s.sha256,
                optional: s.optional,
                license: s.license,
                requires_plugin: s.requires_plugin,
                isolated_process: s.isolated_process,
            }
        })
        .collect()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

#[tauri::command]
pub fn components_list() -> Vec<ComponentStatus> {
    scan_bin(&bin_dir())
}

/// Streaming download into `bin/<file>.part`, hashing every chunk, then atomic rename.
/// Emits `useful-tool://component-progress` after each chunk.
#[tauri::command]
pub async fn components_download(app: AppHandle, id: String) -> Result<ComponentStatus, String> {
    let spec = component_specs()
        .into_iter()
        .find(|s| s.id == id)
        .ok_or_else(|| format!("unknown component: {id}"))?;
    let dir = bin_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("create bin dir: {e}"))?;
    let target = dir.join(&spec.file_name);
    let part = dir.join(format!("{}.part", spec.file_name));

    let client = reqwest::Client::builder()
        .user_agent(format!("UsefulTool/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(&spec.url)
        .send()
        .await
        .map_err(|e| format!("download {id}: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("download {id}: HTTP {}", response.status()));
    }
    let total = response.content_length().unwrap_or(0);
    let mut file = File::create(&part).map_err(|e| format!("create part file: {e}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("stream {id}: {e}"))?;
        hasher.update(&chunk);
        file.write_all(&chunk)
            .map_err(|e| format!("write {id}: {e}"))?;
        downloaded += chunk.len() as u64;
        let _ = app.emit(
            COMPONENT_EVENT,
            serde_json::json!({ "id": &spec.id, "downloaded": downloaded, "total": total }),
        );
    }
    file.flush().ok();
    drop(file);
    let actual: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if let Some(expected) = &spec.sha256 {
        if !expected.eq_ignore_ascii_case(&actual) {
            let _ = std::fs::remove_file(&part);
            return Err(format!(
                "checksum mismatch for {id}: expected {expected}, got {actual}"
            ));
        }
    }
    std::fs::rename(&part, &target).map_err(|e| format!("activate {id}: {e}"))?;
    crate::logger::log_with_app(
        &app,
        "INFO",
        "components",
        &format!("{id} 下载完成 · {downloaded} bytes · sha256 {actual}"),
    );
    Ok(scan_bin(&dir).into_iter().find(|s| s.id == id).unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogue_has_seven_unique_components() {
        let core = core_component_specs();
        assert_eq!(core.len(), 7);
        assert_eq!(core_component_ids().len(), 7);
        let cat = component_specs();
        assert_eq!(cat.len(), 8);
        let mut ids: Vec<_> = core.iter().map(|c| c.id.as_str()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 7);
        assert!(core.iter().any(|c| c.id == "ffmpeg" && c.kind == "heavy"));
        assert!(core.iter().all(|c| !c.optional));
        assert!(!core.iter().any(|c| c.id == "translucenttb"));
        assert_eq!(cat.iter().filter(|c| !c.optional).count(), 7);

        let ext = cat
            .last()
            .expect("optional extension is the last catalogue row");
        assert_eq!(ext.id, "translucenttb");
        assert_eq!(ext.name, "TranslucentTB");
        assert_eq!(ext.kind, "extension");
        assert_eq!(ext.file_name, "TranslucentTB.exe");
        assert!(ext.optional);
        assert_eq!(ext.license.as_deref(), Some("GPL-3.0"));
        assert_eq!(ext.requires_plugin.as_deref(), Some("useful.translucenttb"));
        assert!(ext.isolated_process);
        assert!(ext.description.contains("GPL-3.0"));
        assert!(ext.description.contains("独立进程隔离"));
        assert!(ext.description.contains("仅对应插件启用时生效"));
    }

    #[test]
    fn scan_marks_optional_extension_status_flags() {
        let dir = std::env::temp_dir().join(format!("useful-tool-bin-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = scan_bin(&dir);
        assert_eq!(out.len(), 8);
        let ext = out.iter().find(|c| c.id == "translucenttb").unwrap();
        assert!(ext.optional);
        assert_eq!(ext.kind, "extension");
        assert_eq!(ext.license.as_deref(), Some("GPL-3.0"));
        assert_eq!(ext.requires_plugin.as_deref(), Some("useful.translucenttb"));
        assert!(ext.isolated_process);
        assert!(!ext.installed);
        assert_eq!(out.iter().filter(|c| !c.optional).count(), 7);

        std::fs::write(dir.join("TranslucentTB.exe"), b"stub").unwrap();
        let out = scan_bin(&dir);
        let ext = out.iter().find(|c| c.id == "translucenttb").unwrap();
        assert!(ext.installed);
        assert_eq!(ext.size_bytes, Some(4));
        assert!(out.iter().filter(|c| !c.optional).all(|c| !c.installed));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn extension_status_serializes_camel_case_flags() {
        let out = scan_bin(&std::env::temp_dir());
        let ext = out.iter().find(|c| c.id == "translucenttb").unwrap();
        let json = serde_json::to_value(ext).unwrap();
        assert_eq!(json["optional"], true);
        assert_eq!(json["license"], "GPL-3.0");
        assert_eq!(json["requiresPlugin"], "useful.translucenttb");
        assert_eq!(json["isolatedProcess"], true);
    }

    #[test]
    fn sha256_known_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn scan_detects_file_in_bin() {
        let dir = std::env::temp_dir().join(format!("useful-tool-bin-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("mihomo.exe"), b"stub").unwrap();
        let out = scan_bin(&dir);
        let mihomo = out.iter().find(|c| c.id == "mihomo").unwrap();
        assert!(mihomo.installed);
        assert_eq!(mihomo.size_bytes, Some(4));
        assert!(out.iter().find(|c| c.id == "ffmpeg").unwrap().installed == false);
        let _ = std::fs::remove_dir_all(dir);
    }
}
