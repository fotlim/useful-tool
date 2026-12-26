//! Useful Tool — Tauri v2 application entry and module wiring.
//! Phase 1.5: interaction/experience foundation. Business engines stay in Phase 2.

pub mod app_state;
pub mod async_util;
pub mod bookmarks;
pub mod campus_auth;
pub mod clipboard;
pub mod cloud_drive;
pub mod components;
pub mod config;
pub mod converter;
pub mod diagnostics;
pub mod downloader;
pub mod helper_client;
pub mod image_utils;
pub mod logger;
pub mod logs;
pub mod memory;
pub mod ncm;
pub mod network_tools;
pub mod plugin_host;
pub mod plugin_install;
pub mod plugins;
pub mod proxy;
pub mod sidecar;
pub mod startup;
pub mod tray;
pub mod video;
pub mod wallpaper_host;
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
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        crate::memory::shortcut_memory_clean(app);
                    }
                })
                .build(),
        )
        .manage(app_state::AppState::new())
        .manage(sidecar::SidecarManager::new())
        .invoke_handler(tauri::generate_handler![
            app_state::app_get_snapshot,
            app_state::app_launched_silent,
            app_state::app_set_config,
            app_state::app_reset_config,
            config::config_export_safe,
            config::config_import_safe,
            memory::memory_get_telemetry,
            memory::memory_clean_now,
            memory::memory_history_command,
            proxy::proxy_get_state,
            proxy::proxy_start,
            proxy::proxy_stop,
            proxy::proxy_restart,
            proxy::proxy_set_mode,
            proxy::proxy_select_node,
            proxy::proxy_delay_test,
            proxy::proxy_refresh_state,
            proxy::proxy_set_system_proxy,
            proxy::proxy_set_tun,
            proxy::proxy_cleanup_stale,
            proxy::proxy_subscriptions_list,
            proxy::proxy_subscription_save,
            proxy::proxy_subscription_delete,
            proxy::proxy_subscription_select,
            proxy::proxy_subscription_update,
            proxy::proxy_import_yaml,
            downloader::aria2_get_state,
            downloader::aria2_start,
            downloader::aria2_stop,
            downloader::aria2_restart,
            downloader::aria2_list_tasks,
            downloader::aria2_get_task,
            downloader::aria2_add_uri,
            downloader::aria2_add_torrent,
            downloader::aria2_add_torrent_file,
            downloader::aria2_task_action,
            downloader::aria2_pause,
            downloader::aria2_unpause,
            downloader::aria2_remove,
            downloader::aria2_force_remove,
            downloader::aria2_get_global_stat,
            downloader::aria2_change_global_option,
            downloader::aria2_set_global_limit,
            downloader::aria2_sync_trackers,
            downloader::aria2_get_trackers,
            downloader::aria2_open_task_folder,
            video::video_get_engine_status,
            video::video_parse_url,
            video::video_enqueue_download,
            video::video_cancel,
            video::video_get_queue,
            video::video_clear_finished,
            video::video_remove_task,
            video::video_open_output,
            ncm::ncm_expand_paths,
            ncm::ncm_enqueue,
            ncm::ncm_start,
            ncm::ncm_get_queue,
            ncm::ncm_cancel_all,
            ncm::ncm_clear_finished,
            ncm::ncm_remove_task,
            ncm::ncm_open_output,
            ncm::ncm_get_engine_status,
            campus_auth::campus_auth_save_credentials,
            campus_auth::campus_auth_credential_info,
            campus_auth::campus_auth_clear_credentials,
            campus_auth::campus_auth_get_template,
            campus_auth::campus_auth_save_template,
            campus_auth::campus_auth_template_export,
            campus_auth::campus_auth_template_import,
            campus_auth::campus_auth_get_status,
            campus_auth::campus_auth_disconnect,
            campus_auth::campus_auth_login,
            campus_auth::campus_auth_list_presets,
            campus_auth::campus_auth_apply_preset,
            campus_auth::campus_auth_list_probe_urls,
            campus_auth::campus_auth_get_network_settings,
            campus_auth::campus_auth_set_network_settings,
            campus_auth::campus_auth_list_network_adapters,
            campus_auth::campus_auth_diagnose_probe,
            campus_auth::campus_auth_diagnose_login,
            cloud_drive::cloud_drive_get_state,
            cloud_drive::cloud_drive_start,
            cloud_drive::cloud_drive_stop,
            cloud_drive::cloud_drive_restart,
            cloud_drive::cloud_drive_set_webdav,
            cloud_drive::cloud_drive_list_mounts,
            cloud_drive::cloud_drive_list_dir,
            cloud_drive::cloud_drive_search,
            cloud_drive::cloud_drive_get_link,
            cloud_drive::cloud_drive_add_local_mount,
            cloud_drive::cloud_drive_webdav_status,
            cloud_drive::cloud_drive_driver_list,
            cloud_drive::cloud_drive_storage_create,
            cloud_drive::cloud_drive_storage_update,
            cloud_drive::cloud_drive_storage_set_enabled,
            cloud_drive::cloud_drive_storage_delete,
            cloud_drive::cloud_drive_open_console,
            converter::converter_get_engine_status,
            converter::converter_get_formats,
            converter::converter_probe_paths,
            converter::converter_enqueue,
            converter::converter_start,
            converter::converter_cancel,
            converter::converter_get_queue,
            converter::converter_clear_finished,
            converter::converter_remove_task,
            converter::converter_open_output,
            diagnostics::env_health_check,
            bookmarks::bookmarks_discover_sources,
            bookmarks::bookmarks_load,
            bookmarks::bookmarks_import_html,
            bookmarks::bookmarks_load_file,
            bookmarks::bookmarks_start_scan,
            bookmarks::bookmarks_cancel_scan,
            bookmarks::bookmarks_get_items,
            bookmarks::bookmarks_get_scan_summary,
            bookmarks::bookmarks_check_browser_running,
            bookmarks::bookmarks_clean_selected,
            bookmarks::bookmarks_list_backups,
            bookmarks::bookmarks_restore_backup,
            bookmarks::bookmarks_export_html,
            bookmarks::bookmarks_get_pinned,
            bookmarks::bookmarks_toggle_pinned,
            bookmarks::bookmarks_open_url,
            clipboard::clipboard_get_state,
            clipboard::clipboard_list,
            clipboard::clipboard_set_enabled,
            clipboard::clipboard_set_sensitive_apps,
            clipboard::clipboard_delete,
            clipboard::clipboard_clear_history,
            clipboard::clipboard_toggle_pin,
            clipboard::clipboard_paste,
            clipboard::clipboard_capture_text,
            clipboard::clipboard_guard_write_command,
            startup::startup_scan,
            startup::startup_scan_items,
            startup::startup_summary,
            startup::startup_set_enabled,
            startup::startup_open_location,
            startup::startup_get_own_autostart,
            startup::startup_set_own_autostart,
            network_tools::network_ports,
            network_tools::network_kill_process,
            network_tools::network_run_repair,
            network_tools::hosts_profiles_list,
            network_tools::hosts_profiles_save,
            network_tools::hosts_profiles_preview,
            network_tools::hosts_profiles_apply,
            network_tools::hosts_profiles_restore,
            network_tools::hosts_read_current,
            logger::logs_query,
            logger::logs_clear,
            logs::logs_modules,
            logs::logs_export,
            sidecar::sidecar_list,
            sidecar::sidecar_stop,
            components::components_list,
            components::components_resolve,
            components::components_check_versions,
            components::components_download,
            components::components_cancel_download,
            plugins::plugins_list,
            plugins::plugin_validate_json,
            plugin_install::plugin_inspect_local,
            plugin_install::plugin_install_local,
            plugin_install::plugin_uninstall_local,
            plugin_install::plugin_read_ui,
            plugin_host::plugin_host_http_request,
            plugin_host::plugin_host_http_download,
            plugin_host::plugin_storage_get,
            plugin_host::plugin_storage_set,
            plugin_host::plugin_storage_delete,
            plugin_host::plugin_storage_list,
            plugin_host::plugin_host_dialog_open,
            plugin_host::plugin_host_dialog_save,
            plugin_host::plugin_host_fs_list_images,
            plugin_host::plugin_host_fs_read_image,
            plugin_host::plugin_host_fs_save_image,
            plugin_host::plugin_host_notify,
            wallpaper_host::plugin_wallpaper_set_desktop,
            wallpaper_host::plugin_wallpaper_set_lockscreen,
            wallpaper_host::plugin_wallpaper_get_current,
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
                "Useful Tool 启动 · Phase 2A 系统维护与网络底座",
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
            memory::start_memory_monitor(app.handle().clone());
            {
                let data_dir = app.state::<app_state::AppState>().data_dir.clone();
                clipboard::init_clipboard(app.handle(), &data_dir);
            }
            campus_auth::start_campus_guard_supervisor(app.handle().clone());
            proxy::init_on_startup(app.handle());
            proxy::start_proxy_monitor(app.handle().clone());
            downloader::start_aria2_monitor(app.handle().clone());
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            if let Err(err) = app.global_shortcut().register("Ctrl+Shift+M") {
                logger::log_with_app(
                    app.handle(),
                    "WARN",
                    "memory",
                    &format!("全局快捷键 Ctrl+Shift+M 注册失败: {err}"),
                );
            }
            if startup::launched_with_silent() {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            // M3：冷启动防隐身兜底。主窗口以 visible=false 启动，由前端在首帧后调用
            // bridge.window.show() 显窗；若前端异常未调用，1500ms 后强制显示。
            // 静默自启（--silent）刻意保持隐藏，交给托盘唤出，不参与该兜底。
            if !startup::launched_with_silent() {
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    // 轮询期间一旦观察到窗口已显示就立即退出，避免用户在前 1.5s 内
                    // 关闭到托盘后又被兜底逻辑重新唤起。
                    for _ in 0..15 {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                        if let Some(window) = app_handle.get_webview_window("main") {
                            if window.is_visible().unwrap_or(false) {
                                return;
                            }
                        }
                    }
                    if let Some(window) = app_handle.get_webview_window("main") {
                        let visible = window.is_visible().unwrap_or(false);
                        if !visible {
                            let _ = window.show();
                            let _ = window.set_focus();
                            logger::log_with_app(
                                &app_handle,
                                "WARN",
                                "app",
                                "冷启动兜底：前端 1.5s 未显窗，已强制显示主窗口",
                            );
                        }
                    }
                });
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
        .build(tauri::generate_context!())
        .expect("error while building Useful Tool")
        .run(|app_handle, event| {
            if matches!(
                event,
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
            ) {
                proxy::shutdown_for_exit(Some(app_handle));
                cloud_drive::shutdown(app_handle);
                clipboard::shutdown_clipboard();
            }
        });
}
