//! Phase 2D-1: `system.wallpaper` host capability.
//!
//! All wallpaper changes run as the current user. Desktop wallpaper uses the
//! documented HKCU + SystemParametersInfoW path (no UAC); lock screen uses the
//! current-user WinRT UserProfilePersonalizationSettings API through PowerShell
//! and returns a clear Chinese error when Windows policy blocks it.

use crate::app_state::AppState;
use crate::image_utils;
use crate::plugin_host::{ensure_plugin_permission, plugin_for_host};
use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use tauri::AppHandle;

const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp"];
const DEFAULT_FILL_MODE: &str = "fill";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperApplyResult {
    pub ok: bool,
    pub applied_path: String,
    pub converted: bool,
    pub mode: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperCurrent {
    pub desktop_path: String,
    pub lockscreen_path: Option<String>,
}

fn validate_mode(mode: Option<&str>) -> Result<&'static str, String> {
    match mode.unwrap_or(DEFAULT_FILL_MODE) {
        "fill" => Ok("fill"),
        "fit" => Ok("fit"),
        "stretch" => Ok("stretch"),
        "center" => Ok("center"),
        "span" => Ok("span"),
        _ => Err("E_INVALID_MODE: 填充方式只支持 fill/fit/stretch/center/span".into()),
    }
}

fn safe_image_path(
    config: &crate::app_state::AppConfig,
    data_dir: &Path,
    plugin_id: &str,
    raw: &str,
) -> Result<PathBuf, String> {
    let path = Path::new(raw);
    if raw.trim().is_empty()
        || path
            .components()
            .any(|component| matches!(component, Component::ParentDir))
    {
        return Err("E_PATH_TRAVERSAL".into());
    }
    let canonical =
        std::fs::canonicalize(path).map_err(|error| format!("E_FILE_NOT_FOUND: {error}"))?;
    if !canonical.is_file() {
        return Err("E_FILE_NOT_IMAGE".into());
    }
    let extension = canonical
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        return Err("E_INVALID_IMAGE_EXTENSION: 仅支持 jpg/jpeg/png/webp/bmp".into());
    }
    let cache_root = data_dir.join("plugin-cache").join(plugin_id);
    let in_cache = cache_root
        .canonicalize()
        .ok()
        .is_some_and(|root| canonical.starts_with(root));
    let in_authorized = config
        .plugin_authorized_dirs
        .get(plugin_id)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|root| Path::new(&root).canonicalize().ok())
        .any(|root| canonical.starts_with(root));
    if !in_cache && !in_authorized {
        return Err("E_PATH_NOT_AUTHORIZED: 只允许使用插件缓存或用户授权目录内的图片".into());
    }
    Ok(canonical)
}

fn image_ready_for_windows(
    config: &crate::app_state::AppConfig,
    data_dir: &Path,
    plugin_id: &str,
    source: &Path,
) -> Result<(PathBuf, bool), String> {
    let bytes = std::fs::read(source).map_err(|error| format!("E_INVALID_IMAGE: {error}"))?;
    let format = image_utils::detect_format(&bytes).ok_or_else(|| {
        "E_INVALID_IMAGE: 无法识别图片格式（仅支持 PNG / JPEG / WebP / BMP）".to_string()
    })?;
    let actual_extension = image_utils::extension_for_format(format)
        .ok_or_else(|| "E_INVALID_IMAGE: 不支持的图片格式".to_string())?;
    let source_extension = source
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let cache = data_dir.join("plugin-cache").join(plugin_id);
    std::fs::create_dir_all(&cache).map_err(|error| format!("create cache: {error}"))?;
    let stem = source
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("wallpaper");
    if actual_extension == "webp" || source_extension != actual_extension {
        if actual_extension == "webp" {
            let image = image_utils::decode_image(source)?;
            let target = cache.join(format!("{stem}-converted.png"));
            image_utils::save_png(&image, &target)?;
            return Ok((target, true));
        }
        // PNG bytes stored as .jpg (or any other mismatch): keep the original bytes,
        // but expose them through a cache path with the real extension.
        let target = cache.join(format!("{stem}.{actual_extension}"));
        if target != source {
            std::fs::copy(source, &target).map_err(|error| format!("cache image copy: {error}"))?;
        }
        return Ok((target, true));
    }
    // Verify decodability with the magic-byte reader even when extensions agree.
    image_utils::decode_image(source)?;
    let _ = config;
    Ok((source.to_path_buf(), false))
}

#[cfg(windows)]
fn apply_desktop_windows(path: &Path, mode: &str) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::WindowsAndMessaging::SystemParametersInfoW;

    const SPI_SETDESKWALLPAPER: u32 = 0x0014;
    const SPIF_UPDATEINIFILE: u32 = 0x0001;
    const SPIF_SENDCHANGE: u32 = 0x0002;
    let (style, tile) = match mode {
        "fit" => ("6", "0"),
        "stretch" => ("2", "0"),
        "center" => ("0", "0"),
        "span" => ("22", "0"),
        _ => ("10", "0"),
    };
    let hkcu = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let desktop = hkcu
        .open_subkey_with_flags("Control Panel\\Desktop", winreg::enums::KEY_SET_VALUE)
        .map_err(|error| format!("open desktop registry: {error}"))?;
    desktop
        .set_value("WallpaperStyle", &style)
        .map_err(|error| format!("set WallpaperStyle: {error}"))?;
    desktop
        .set_value("TileWallpaper", &tile)
        .map_err(|error| format!("set TileWallpaper: {error}"))?;
    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let result = unsafe {
        SystemParametersInfoW(
            SPI_SETDESKWALLPAPER,
            0,
            wide.as_ptr() as *mut std::ffi::c_void,
            SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
        )
    };
    if result == 0 {
        return Err(format!(
            "E_WALLPAPER_APPLY: SystemParametersInfoW 失败: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn apply_desktop_windows(_path: &Path, _mode: &str) -> Result<(), String> {
    Err("E_WALLPAPER_UNSUPPORTED: 当前平台不支持 Windows 桌面壁纸".into())
}

#[cfg(windows)]
fn apply_lockscreen_windows(path: &Path) -> Result<(), String> {
    use std::process::Command;
    let script = r#"
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.UI.SystemProfile.UserProfilePersonalizationSettings, Windows.UI.SystemProfile, ContentType = WindowsRuntime] | Out-Null
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:UT_WALLPAPER_PATH)) ([Windows.Storage.StorageFile])
$settings = [Windows.UI.SystemProfile.UserProfilePersonalizationSettings]::TryGetCurrent()
if (-not $settings) { throw 'LOCKSCREEN_UNAVAILABLE' }
$ok = Await ($settings.TrySetLockScreenImageAsync($file)) ([bool])
if (-not $ok) { throw 'LOCKSCREEN_REJECTED' }
"#;
    let output = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            script,
        ])
        .env("UT_WALLPAPER_PATH", path)
        .output()
        .map_err(|error| format!("E_LOCKSCREEN_UNSUPPORTED: 无法启动锁屏设置: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        let detail = String::from_utf8_lossy(&output.stderr);
        let message = if detail.contains("LOCKSCREEN_UNAVAILABLE") {
            "当前系统或组策略限制锁屏壁纸 API，未修改锁屏壁纸。"
        } else if detail.contains("LOCKSCREEN_REJECTED") {
            "系统拒绝了锁屏壁纸设置，未修改锁屏壁纸。"
        } else {
            "当前系统未开放锁屏壁纸 API，未修改锁屏壁纸。"
        };
        Err(format!("E_LOCKSCREEN_UNSUPPORTED: {message}"))
    }
}

#[cfg(not(windows))]
fn apply_lockscreen_windows(_path: &Path) -> Result<(), String> {
    Err("E_LOCKSCREEN_UNSUPPORTED: 当前平台不支持 Windows 锁屏壁纸".into())
}

#[cfg(windows)]
fn current_desktop_path() -> Option<String> {
    winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey("Control Panel\\Desktop")
        .ok()
        .and_then(|key| key.get_value::<String, _>("WallPaper").ok())
        .filter(|value| !value.trim().is_empty())
}

#[cfg(not(windows))]
fn current_desktop_path() -> Option<String> {
    None
}

#[tauri::command]
pub async fn plugin_wallpaper_set_desktop(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    path: String,
    mode: Option<String>,
) -> Result<WallpaperApplyResult, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "system.wallpaper")?;
    let mode = validate_mode(mode.as_deref())?;
    let source = safe_image_path(&config, &state.data_dir, &plugin_id, &path)?;
    let (prepared, converted) =
        image_ready_for_windows(&config, &state.data_dir, &plugin_id, &source)?;
    let prepared_for_task = prepared.clone();
    tauri::async_runtime::spawn_blocking(move || apply_desktop_windows(&prepared_for_task, mode))
        .await
        .map_err(|error| format!("wallpaper task failed: {error}"))??;
    crate::logger::log_with_app(
        &app,
        "INFO",
        "plugins",
        &format!(
            "system.wallpaper.desktop plugin={plugin_id} path={} mode={mode} converted={converted}",
            prepared.display()
        ),
    );
    Ok(WallpaperApplyResult {
        ok: true,
        applied_path: prepared.to_string_lossy().into_owned(),
        converted,
        mode: mode.to_string(),
    })
}

#[tauri::command]
pub async fn plugin_wallpaper_set_lockscreen(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    path: String,
) -> Result<WallpaperApplyResult, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "system.wallpaper")?;
    let source = safe_image_path(&config, &state.data_dir, &plugin_id, &path)?;
    let (prepared, converted) =
        image_ready_for_windows(&config, &state.data_dir, &plugin_id, &source)?;
    let prepared_for_task = prepared.clone();
    tauri::async_runtime::spawn_blocking(move || apply_lockscreen_windows(&prepared_for_task))
        .await
        .map_err(|error| format!("wallpaper task failed: {error}"))??;
    crate::logger::log_with_app(
        &app,
        "INFO",
        "plugins",
        &format!(
            "system.wallpaper.lockscreen plugin={plugin_id} path={} converted={converted}",
            prepared.display()
        ),
    );
    Ok(WallpaperApplyResult {
        ok: true,
        applied_path: prepared.to_string_lossy().into_owned(),
        converted,
        mode: "lockscreen".into(),
    })
}

#[tauri::command]
pub fn plugin_wallpaper_get_current(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
) -> Result<WallpaperCurrent, String> {
    let (plugin, config) = plugin_for_host(&state, &plugin_id)?;
    ensure_plugin_permission(&plugin, &config, "system.wallpaper")?;
    Ok(WallpaperCurrent {
        desktop_path: current_desktop_path().unwrap_or_default(),
        lockscreen_path: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_state::AppConfig;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "useful-tool-wallpaper-test-{}-{tag}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn fill_mode_accepts_only_documented_values() {
        assert_eq!(validate_mode(Some("fill")).unwrap(), "fill");
        assert_eq!(validate_mode(Some("span")).unwrap(), "span");
        assert!(validate_mode(Some("cover")).is_err());
        assert!(validate_mode(None).is_ok());
    }

    #[test]
    fn wallpaper_path_rejects_traversal_and_bad_extension() {
        let root = temp_dir("path");
        let cache = root.join("plugin-cache/useful.wallpaper");
        std::fs::create_dir_all(&cache).unwrap();
        let image = cache.join("a.png");
        std::fs::write(&image, b"not-an-image").unwrap();
        let bad = cache.join("a.txt");
        std::fs::write(&bad, b"text").unwrap();
        let config = AppConfig::default();
        assert!(
            safe_image_path(&config, &root, "useful.wallpaper", image.to_str().unwrap()).is_ok()
        );
        assert!(
            safe_image_path(&config, &root, "useful.wallpaper", bad.to_str().unwrap()).is_err()
        );
        assert!(safe_image_path(&config, &root, "useful.wallpaper", "../outside.png").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn wallpaper_path_rejects_unauthorized_external_directory() {
        let root = temp_dir("unauth");
        let outside = root.join("outside.png");
        std::fs::write(&outside, b"data").unwrap();
        let config = AppConfig::default();
        assert_eq!(
            safe_image_path(
                &config,
                &root,
                "useful.wallpaper",
                outside.to_str().unwrap()
            )
            .unwrap_err(),
            "E_PATH_NOT_AUTHORIZED: 只允许使用插件缓存或用户授权目录内的图片"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn png_bytes_named_fake_jpg_are_detected_and_rehomed_to_png() {
        let root = temp_dir("magic");
        let cache = root.join("plugin-cache/useful.wallpaper");
        std::fs::create_dir_all(&cache).unwrap();
        let fake = cache.join("fake.jpg");
        let image = image::RgbaImage::from_pixel(2, 2, image::Rgba([204, 120, 92, 255]));
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(image)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        std::fs::write(&fake, bytes.into_inner()).unwrap();
        let config = AppConfig::default();
        let source = safe_image_path(&config, &root, "useful.wallpaper", fake.to_str().unwrap())
            .expect("fake jpg must pass extension/path precheck");
        let (prepared, converted) =
            image_ready_for_windows(&config, &root, "useful.wallpaper", &source)
                .expect("PNG magic bytes must decode despite .jpg extension");
        assert!(converted);
        assert_eq!(
            prepared.extension().and_then(|value| value.to_str()),
            Some("png")
        );
        assert!(prepared.is_file());
        let _ = std::fs::remove_dir_all(&root);
    }
}
