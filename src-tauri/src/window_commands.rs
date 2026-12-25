//! Window-level commands for Phase 1.5: native WebView2 zoom and safe shell reveal.
//!
//! Zoom is implemented by Tauri's `Webview::set_zoom` (the WebView2 `set_zoom` API
//! on Windows), so text, icons, radii and spacing scale losslessly together.
//! The browser preview uses the root CSS zoom fallback in `src/lib/bridge.ts`.

use std::path::PathBuf;
use std::process::Command;

pub const ZOOM_LEVELS: &[u32] = &[90, 100, 110, 115, 125];

/// Set the native WebView2 zoom factor from a whitelisted percentage.
#[tauri::command]
pub fn window_set_zoom(window: tauri::WebviewWindow, zoom_percent: u32) -> Result<(), String> {
    if !ZOOM_LEVELS.contains(&zoom_percent) {
        return Err(format!(
            "E_INVALID_ZOOM: {zoom_percent} is not one of 90/100/110/115/125"
        ));
    }
    let scale = zoom_percent as f64 / 100.0;
    window.set_zoom(scale).map_err(|e| e.to_string())
}

/// Reveal an existing local directory in Windows Explorer (never a shell string).
#[tauri::command]
pub fn app_open_path(path: String) -> Result<bool, String> {
    let raw = path.trim();
    if raw.is_empty() {
        return Err("E_EMPTY_PATH: path is empty".into());
    }
    let target = PathBuf::from(raw);
    if !target.exists() {
        return Err(format!("E_NOT_FOUND: {} does not exist", target.display()));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new("explorer.exe")
            .arg(&target)
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .spawn()
            .map_err(|e| format!("E_OPEN_FAILED: {e}"))?;
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        Err("E_UNSUPPORTED: app_open_path is Windows-only".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    static HAS_WINDOW: AtomicBool = AtomicBool::new(false);

    #[test]
    fn only_supported_zoom_levels_are_whitelisted() {
        for v in [90, 100, 110, 115, 125] {
            assert!(ZOOM_LEVELS.contains(&v));
        }
        assert!(!ZOOM_LEVELS.contains(&80));
        assert!(!ZOOM_LEVELS.contains(&130));
        let _ = HAS_WINDOW.load(Ordering::Relaxed);
    }
}
