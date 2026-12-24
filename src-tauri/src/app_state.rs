//! App-wide configuration and portable-mode data directory resolution.
//!
//! The main process always runs at normal user privilege (see docs/HELPER_PROTOCOL.md).
//! Secrets (campus credentials) are never stored here — they belong to Windows DPAPI.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

pub const CONFIG_FILE: &str = "config.json";
pub const PORTABLE_MARKER: &str = "portable.flag";
pub const DEFAULT_GREETING: &str = "你好，欢迎回来。";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub theme: String,
    pub greeting: String,
    pub close_to_tray: bool,
    pub launch_at_login: bool,
    pub silent_autostart: bool,
    pub tray_icon: bool,
    pub portable_mode: bool,
    pub window_width: u32,
    pub window_height: u32,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            theme: "light".into(),
            greeting: DEFAULT_GREETING.into(),
            close_to_tray: true,
            launch_at_login: false,
            silent_autostart: true,
            tray_icon: true,
            portable_mode: false,
            window_width: 1440,
            window_height: 900,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSnapshot {
    pub version: String,
    pub config: AppConfig,
    pub data_dir: String,
    pub portable: bool,
}

pub struct AppState {
    pub config: Mutex<AppConfig>,
    pub data_dir: PathBuf,
    pub config_path: PathBuf,
    pub portable: bool,
}

fn exe_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Portable mode: `USEFUL_TOOL_PORTABLE=1` or a `portable.flag` file beside the exe.
pub fn is_portable() -> bool {
    if std::env::var("USEFUL_TOOL_PORTABLE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
    {
        return true;
    }
    exe_dir().join(PORTABLE_MARKER).is_file()
}

pub fn default_data_dir() -> PathBuf {
    if let Some(custom) = std::env::var_os("USEFUL_TOOL_DATA_DIR") {
        return PathBuf::from(custom);
    }
    if is_portable() {
        return exe_dir().join("data");
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        return PathBuf::from(appdata).join("UsefulTool").join("data");
    }
    exe_dir().join("data")
}

impl AppState {
    pub fn new() -> Self {
        let data_dir = default_data_dir();
        Self::from_data_dir(data_dir, is_portable())
    }

    pub fn from_data_dir(data_dir: PathBuf, portable: bool) -> Self {
        let config_path = data_dir.join(CONFIG_FILE);
        let config = fs::read_to_string(&config_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<AppConfig>(&raw).ok())
            .unwrap_or_default();
        Self {
            config: Mutex::new(config),
            data_dir,
            config_path,
            portable,
        }
    }

    pub fn snapshot(&self) -> AppSnapshot {
        let config = self
            .config
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        AppSnapshot {
            version: env!("CARGO_PKG_VERSION").to_string(),
            config,
            data_dir: self.data_dir.to_string_lossy().into_owned(),
            portable: self.portable,
        }
    }

    pub fn save(&self, config: &AppConfig) -> Result<(), String> {
        fs::create_dir_all(&self.data_dir).map_err(|e| format!("create data dir: {e}"))?;
        let raw = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
        let tmp = self.config_path.with_extension("json.tmp");
        fs::write(&tmp, raw).map_err(|e| format!("write config: {e}"))?;
        fs::rename(&tmp, &self.config_path).map_err(|e| format!("rename config: {e}"))?;
        Ok(())
    }

    pub fn close_to_tray(&self) -> bool {
        self.config
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .close_to_tray
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

#[tauri::command]
pub fn app_get_snapshot(state: State<'_, AppState>) -> AppSnapshot {
    state.snapshot()
}

#[tauri::command]
pub fn app_set_config(
    state: State<'_, AppState>,
    config: AppConfig,
) -> Result<AppSnapshot, String> {
    {
        let mut guard = state
            .config
            .lock()
            .map_err(|_| "config lock poisoned".to_string())?;
        *guard = config;
        state.save(&guard)?;
    }
    Ok(state.snapshot())
}

#[tauri::command]
pub fn app_reset_config(state: State<'_, AppState>) -> Result<AppSnapshot, String> {
    {
        let mut guard = state
            .config
            .lock()
            .map_err(|_| "config lock poisoned".to_string())?;
        *guard = AppConfig::default();
        state.save(&guard)?;
    }
    Ok(state.snapshot())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_greeting_is_generic() {
        assert_eq!(AppConfig::default().greeting, DEFAULT_GREETING);
        assert!(!AppConfig::default().greeting.contains('林'));
    }

    #[test]
    fn config_roundtrip_and_save() {
        let dir =
            std::env::temp_dir().join(format!("useful-tool-appstate-{}", uuid::Uuid::new_v4()));
        let state = AppState::from_data_dir(dir.clone(), true);
        assert_eq!(state.snapshot().config.theme, "light");
        let mut config = AppConfig::default();
        config.theme = "dark".into();
        config.greeting = "早上好".into();
        state.save(&config).unwrap();
        let state2 = AppState::from_data_dir(dir.clone(), true);
        assert_eq!(state2.snapshot().config.theme, "dark");
        assert_eq!(state2.snapshot().config.greeting, "早上好");
        let _ = std::fs::remove_dir_all(dir);
    }
}
