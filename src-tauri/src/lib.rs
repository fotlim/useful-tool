//! Useful Tool — Tauri v2 application entry and module wiring.
//! Phase 1.5: interaction/experience foundation. Business engines stay in Phase 2.

pub mod app_state;
pub mod components;
pub mod helper_client;
pub mod logger;
pub mod plugins;
pub mod sidecar;
pub mod tray;
pub mod window_commands;

use tauri::Manager;

/// Build and run the desktop application.
///
/// Privilege boundary: this process stays a normal user (no admin manifest).
/// Only `crates/ut-helper` (launched on demand with UAC) may perform elevated actions.
pub fn run() {
    tauri::Builder::default()
        // Must be the first plugin: a second launch focuses the existing main window.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--silent".into()]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state::AppState::new())
        .manage(sidecar::SidecarManager::new())
        .invoke_handler(tauri::generate_handler![
            app_state::app_get_snapshot,
            app_state::app_set_config,
            app_state::app_reset_config,
            logger::logs_query,
            logger::logs_clear,
            sidecar::sidecar_list,
            sidecar::sidecar_stop,
            components::components_list,
            components::components_download,
            plugins::plugins_list,
            plugins::plugin_validate_json,
            helper_client::helper_actions,
            helper_client::helper_available,
            helper_client::helper_call,
            window_commands::window_set_zoom,
            window_commands::app_open_path,
            tray::tray_refresh,
        ])
        .setup(|app| {
            logger::log_with_app(
                app.handle(),
                "INFO",
                "app",
                "Useful Tool 启动 · Phase 1.5 体验底座",
            );
            if let Err(err) = tray::setup_tray(app) {
                logger::log_with_app(
                    app.handle(),
                    "WARN",
                    "tray",
                    &format!("托盘初始化失败: {err}"),
                );
            } else {
                logger::log_with_app(app.handle(), "INFO", "tray", "托盘菜单已就绪");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.app_handle().state::<app_state::AppState>();
                if state.close_to_tray() {
                    api.prevent_close();
                    let _ = window.hide();
                    logger::log_info("window", "关闭主窗口 → 最小化到托盘");
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Useful Tool");
}
