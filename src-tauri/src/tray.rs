//! System tray: icon, right-click menu and left-click show main window.
//! These are the Phase 1 tray actions; Phase 2 modules will consume the emitted events.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, Emitter, Manager};

pub const TRAY_EVENT: &str = "useful-tool://tray";

pub fn setup_tray(app: &App) -> tauri::Result<()> {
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
    let campus = MenuItem::with_id(
        app,
        "tray-campus-status",
        "校园网认证 · 状态",
        true,
        None::<&str>,
    )?;
    let clipboard = MenuItem::with_id(app, "tray-clipboard", "打开剪贴板", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "tray-quit", "退出 Useful Tool", true, None::<&str>)?;
    let menu = Menu::with_items(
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
    )?;

    let _tray = TrayIconBuilder::with_id("useful-tool-tray")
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

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn emit_action(app: &tauri::AppHandle, action: &str) {
    let _ = app.emit(TRAY_EVENT, action);
    crate::logger::log_with_app(app, "INFO", "tray", &format!("tray action: {action}"));
}
