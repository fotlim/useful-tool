//! System tray: icon, right-click menu and left-click show main window.
//! Phase 1.6: the “校园网认证 · 状态” entry is dynamically shown only when
//! `useful.campus-auth` is enabled (the tray is rebuilt via `tray_refresh`).

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, Runtime};

pub const TRAY_EVENT: &str = "useful-tool://tray";
pub const TRAY_ID: &str = "useful-tool-tray";
pub const CAMPUS_PLUGIN_ID: &str = "useful.campus-auth";

/// Pure helper so tray visibility is unit-testable without a running Tauri app.
pub fn campus_auth_tray_visible(config: &crate::app_state::AppConfig) -> bool {
    config
        .plugin_states
        .get(CAMPUS_PLUGIN_ID)
        .map(|s| s.enabled)
        .unwrap_or(true)
}

fn campus_auth_enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    campus_auth_tray_visible(&app.state::<crate::app_state::AppState>().snapshot().config)
}

fn build_tray_menu<R: Runtime>(app: &AppHandle<R>, campus_enabled: bool) -> tauri::Result<Menu<R>> {
    let show = MenuItem::with_id(app, "tray-show", "显示主窗口", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let toggle_proxy = MenuItem::with_id(
        app,
        "tray-toggle-proxy",
        "系统代理 · 切换",
        true,
        None::<&str>,
    )?;
    let release_memory = MenuItem::with_id(
        app,
        "tray-release-memory",
        "一键释放内存",
        true,
        None::<&str>,
    )?;
    let clipboard = MenuItem::with_id(app, "tray-clipboard", "打开剪贴板", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "tray-quit", "退出 Useful Tool", true, None::<&str>)?;

    if campus_enabled {
        let campus = MenuItem::with_id(
            app,
            "tray-campus-status",
            "校园网认证 · 状态",
            true,
            None::<&str>,
        )?;
        Menu::with_items(
            app,
            &[
                &show,
                &sep1,
                &toggle_proxy,
                &release_memory,
                &campus,
                &clipboard,
                &sep2,
                &quit,
            ],
        )
    } else {
        Menu::with_items(
            app,
            &[
                &show,
                &sep1,
                &toggle_proxy,
                &release_memory,
                &clipboard,
                &sep2,
                &quit,
            ],
        )
    }
}

/// Rebuild tray menu from current AppConfig (called after plugin state changes).
pub fn refresh_tray_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let menu = build_tray_menu(app, campus_auth_enabled(app))?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu))?;
    }
    Ok(())
}

#[tauri::command]
pub fn tray_refresh(app: AppHandle) -> Result<(), String> {
    refresh_tray_menu(&app).map_err(|e| e.to_string())
}

pub fn setup_tray(app: &App) -> tauri::Result<()> {
    let menu = build_tray_menu(app.handle(), campus_auth_enabled(app.handle()))?;
    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Useful Tool")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-show" => show_main_window(app),
            "tray-toggle-proxy" => emit_action(app, "toggle-proxy"),
            "tray-release-memory" => emit_action(app, "release-memory"),
            "tray-campus-status" => emit_action(app, "campus-status"),
            "tray-clipboard" => emit_action(app, "open-clipboard"),
            "tray-quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn emit_action(app: &AppHandle, action: &str) {
    let _ = app.emit(TRAY_EVENT, action);
    crate::logger::log_with_app(app, "INFO", "tray", &format!("tray action: {action}"));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_state::AppConfig;

    #[test]
    fn campus_auth_tray_visible_follows_plugin_state() {
        let mut cfg = AppConfig::default();
        assert!(campus_auth_tray_visible(&cfg));
        cfg.plugin_states.get_mut(CAMPUS_PLUGIN_ID).unwrap().enabled = false;
        assert!(!campus_auth_tray_visible(&cfg));
    }

    #[test]
    fn missing_campus_auth_defaults_to_visible_for_first_install() {
        let mut cfg = AppConfig::default();
        cfg.plugin_states.remove(CAMPUS_PLUGIN_ID);
        assert!(campus_auth_tray_visible(&cfg));
    }
}
