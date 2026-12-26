//! System tray: icon, right-click menu and left-click show main window.
//! Phase 1.8: the middle section of the tray menu is driven by PLUGIN_SPEC v1.4
//! `trayItems[]` (enabled + valid + policy-allowed plugins only). At most four items
//! stay inline; the rest fold into the `更多插件操作` submenu.

use std::cmp::Ordering;
use std::sync::Mutex;

use once_cell::sync::Lazy;
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, Runtime};

use crate::app_state::AppConfig;
use crate::plugins::PluginView;

pub const TRAY_EVENT: &str = "useful-tool://tray";
pub const TRAY_PLUGIN_ACTION_EVENT: &str = "useful-tool://tray-plugin-action";
pub const TRAY_ID: &str = "useful-tool-tray";
pub const TRAY_PLUGIN_ITEM_LIMIT: usize = 4;
pub const TRAY_MORE_LABEL: &str = "更多插件操作";
pub const TRAY_PLUGIN_ID_PREFIX: &str = "tray-plugin:";

/// 最近一次真正应用到托盘菜单的签名；内容相同则跳过 `set_menu`，避免 Windows
/// 在右键菜单展开期间重建 HMENU 导致菜单自动收起。
static LAST_MENU_SIGNATURE: Lazy<Mutex<Option<String>>> = Lazy::new(|| Mutex::new(None));

/// One visible, validated plugin-contributed tray item after config overrides.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrayEntry {
    pub key: String,
    pub plugin_id: String,
    pub item_id: String,
    pub label: String,
    pub kind: String,
    pub action_id: Option<String>,
    pub order: i32,
    pub default_visible: bool,
}

impl Default for TrayEntry {
    fn default() -> Self {
        Self {
            key: String::new(),
            plugin_id: String::new(),
            item_id: String::new(),
            label: String::new(),
            kind: String::new(),
            action_id: None,
            order: 1000,
            default_visible: true,
        }
    }
}

fn plugin_tray_enabled(config: &AppConfig, plugin_id: &str) -> bool {
    config
        .plugin_states
        .get(plugin_id)
        .map(|state| state.enabled)
        .unwrap_or(true)
}

/// Collect the plugin tray items that should show in the current menu.
///
/// Only valid, non-policy-blocked plugins whose plugin state is enabled (a missing state
/// still defaults to enabled) contribute. Items declaring `defaultVisible: false` and
/// keys in `config.tray_menu.hidden` are filtered out. Explicit `config.tray_menu.order`
/// keys come first in the order listed; unlisted items sort by manifest `order`
/// (missing → 1000), then plugin id, then manifest item index.
pub fn collect_visible_plugin_tray_items(
    config: &AppConfig,
    plugins: &[PluginView],
) -> Vec<TrayEntry> {
    let mut candidates: Vec<(TrayEntry, usize)> = Vec::new();
    for plugin in plugins {
        if !plugin.valid || plugin.policy_blocked || plugin.reauth_required {
            continue;
        }
        if !plugin_tray_enabled(config, &plugin.id) {
            continue;
        }
        for (index, item) in plugin.tray_items.iter().enumerate() {
            let default_visible = item.default_visible.unwrap_or(true);
            if !default_visible {
                continue;
            }
            let key = item.global_key(&plugin.id);
            if config.tray_menu.hidden.iter().any(|hidden| hidden == &key) {
                continue;
            }
            candidates.push((
                TrayEntry {
                    key,
                    plugin_id: plugin.id.clone(),
                    item_id: item.id.clone(),
                    label: item.label.clone(),
                    kind: item.kind.clone(),
                    action_id: item.action_id.clone(),
                    order: item.order.unwrap_or(1000),
                    default_visible,
                },
                index,
            ));
        }
    }

    candidates.sort_by(|(a, a_index), (b, b_index)| {
        let a_rank = config.tray_menu.order.iter().position(|key| key == &a.key);
        let b_rank = config.tray_menu.order.iter().position(|key| key == &b.key);
        match (a_rank, b_rank) {
            (Some(a_rank), Some(b_rank)) => a_rank.cmp(&b_rank).then_with(|| {
                a.order
                    .cmp(&b.order)
                    .then_with(|| a.plugin_id.cmp(&b.plugin_id))
                    .then_with(|| a_index.cmp(b_index))
            }),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => a
                .order
                .cmp(&b.order)
                .then_with(|| a.plugin_id.cmp(&b.plugin_id))
                .then_with(|| a_index.cmp(b_index)),
        }
    });
    candidates.into_iter().map(|(entry, _)| entry).collect()
}

/// Split visible items into the top-level section (first four) and overflow submenu.
pub fn split_plugin_tray_overflow(items: Vec<TrayEntry>) -> (Vec<TrayEntry>, Vec<TrayEntry>) {
    if items.len() <= TRAY_PLUGIN_ITEM_LIMIT {
        return (items, Vec::new());
    }
    let mut iter = items.into_iter();
    let top: Vec<TrayEntry> = iter.by_ref().take(TRAY_PLUGIN_ITEM_LIMIT).collect();
    (top, iter.collect())
}

pub fn tray_plugin_menu_id(key: &str) -> String {
    format!("{TRAY_PLUGIN_ID_PREFIX}{key}")
}

pub fn tray_plugin_key_from_menu_id(menu_id: &str) -> Option<&str> {
    menu_id.strip_prefix(TRAY_PLUGIN_ID_PREFIX)
}

/// JSON payload carried by `useful-tool://tray-plugin-action`.
pub fn tray_plugin_action_payload(entry: &TrayEntry) -> serde_json::Value {
    serde_json::json!({
        "key": entry.key,
        "pluginId": entry.plugin_id,
        "itemId": entry.item_id,
        "kind": entry.kind,
        "actionId": entry.action_id,
    })
}

fn current_tray_entries<R: Runtime>(app: &AppHandle<R>) -> Vec<TrayEntry> {
    let state = app.state::<crate::app_state::AppState>();
    let cfg = state.snapshot().config;
    let local_root = state.data_dir.join("plugins");
    let plugins = crate::plugins::plugins_list_with_roots_and_grants(
        &crate::plugins::default_plugins_root(),
        &local_root,
        &cfg.plugin_trust_mode,
        &cfg.plugin_grants,
    );
    collect_visible_plugin_tray_items(&cfg, &plugins)
}

fn build_tray_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let config = app.state::<crate::app_state::AppState>().snapshot().config;
    let entries = current_tray_entries(app);
    let (top, more) = split_plugin_tray_overflow(entries);

    // Top core area — always present, even with zero plugin items.
    let show = MenuItem::with_id(app, "tray-show", "显示/隐藏主窗口", true, None::<&str>)?;
    let proxy_state = crate::proxy::proxy_state_snapshot();
    let proxy_label = if proxy_state.system_proxy_enabled {
        "系统代理：已开启（点击关闭）"
    } else {
        "系统代理：已关闭（点击开启）"
    };
    let toggle_proxy =
        MenuItem::with_id(app, "tray-toggle-proxy", proxy_label, true, None::<&str>)?;
    let memory_now = crate::memory::sample_memory_telemetry();
    let memory_label = if memory_now.total_mb > 0 {
        format!("一键释放内存 · 已用 {:.0}%", memory_now.usage_percent)
    } else {
        "一键释放内存".to_string()
    };
    let release_memory =
        MenuItem::with_id(app, "tray-release-memory", memory_label, true, None::<&str>)?;
    let clipboard = MenuItem::with_id(app, "tray-clipboard", "打开剪贴板", true, None::<&str>)?;
    let separator_top = PredefinedMenuItem::separator(app)?;

    // Middle dynamic area — top four visible plugin tray items, then the overflow submenu.
    // `toggle` items are real check menu items (勾选开关); status/action are also
    // CheckMenuItem with checked=false so one homogeneous menu-item type can be ordered.
    let top_items: Vec<CheckMenuItem<R>> = top
        .iter()
        .map(|entry| {
            let label = if entry.key == "useful.campus-auth:campus-status" {
                crate::campus_auth::status_label()
            } else {
                entry.label.clone()
            };
            CheckMenuItem::with_id(
                app,
                tray_plugin_menu_id(&entry.key),
                &label,
                true,
                tray_entry_checked(&config, entry),
                None::<&str>,
            )
        })
        .collect::<tauri::Result<Vec<_>>>()?;
    let more_items: Vec<CheckMenuItem<R>> = more
        .iter()
        .map(|entry| {
            let label = if entry.key == "useful.campus-auth:campus-status" {
                crate::campus_auth::status_label()
            } else {
                entry.label.clone()
            };
            CheckMenuItem::with_id(
                app,
                tray_plugin_menu_id(&entry.key),
                &label,
                true,
                tray_entry_checked(&config, entry),
                None::<&str>,
            )
        })
        .collect::<tauri::Result<Vec<_>>>()?;
    let more_submenu = if more_items.is_empty() {
        None
    } else {
        let more_refs: Vec<&dyn IsMenuItem<R>> = more_items
            .iter()
            .map(|item| item as &dyn IsMenuItem<R>)
            .collect();
        Some(Submenu::with_items(app, TRAY_MORE_LABEL, true, &more_refs)?)
    };
    let separator_bottom = PredefinedMenuItem::separator(app)?;

    // Bottom system area.
    let settings = MenuItem::with_id(app, "tray-settings", "全局设置", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "安全退出", true, None::<&str>)?;

    let mut menu_items: Vec<&dyn IsMenuItem<R>> = vec![
        &show,
        &toggle_proxy,
        &release_memory,
        &clipboard,
        &separator_top,
    ];
    for item in &top_items {
        menu_items.push(item);
    }
    if let Some(submenu) = &more_submenu {
        menu_items.push(submenu);
    }
    menu_items.push(&separator_bottom);
    menu_items.push(&settings);
    menu_items.push(&quit);
    Menu::with_items(app, &menu_items)
}

/// toggle 项的勾选态：WebDAV 服务开关反映真实配置，其余 toggle 保持默认勾选。
pub fn tray_entry_checked(config: &AppConfig, entry: &TrayEntry) -> bool {
    if entry.kind != "toggle" {
        return false;
    }
    if entry.plugin_id == "useful.cloud-drive"
        && entry.action_id.as_deref() == Some("toggle-webdav")
    {
        return config.engine_settings.openlist.webdav_enabled;
    }
    true
}

fn tray_menu_signature<R: Runtime>(app: &AppHandle<R>) -> String {
    let entries = current_tray_entries(app);
    let proxy = crate::proxy::proxy_state_snapshot();
    let memory = crate::memory::sample_memory_telemetry();
    let config = app.state::<crate::app_state::AppState>().snapshot().config;
    format!(
        "{:?}|proxy={}|mem={:.0}|webdav={}|campus={}",
        entries,
        proxy.system_proxy_enabled,
        memory.usage_percent,
        config.engine_settings.openlist.webdav_enabled,
        crate::campus_auth::status_label()
    )
}

/// Rebuild tray menu from current AppConfig (called after plugin state changes).
pub fn refresh_tray_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let signature = tray_menu_signature(app);
    {
        let guard = LAST_MENU_SIGNATURE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.as_deref() == Some(signature.as_str()) {
            return Ok(());
        }
    }
    let menu = build_tray_menu(app)?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu))?;
    }
    *LAST_MENU_SIGNATURE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(signature);
    Ok(())
}

#[tauri::command]
pub fn tray_refresh(app: AppHandle) -> Result<(), String> {
    refresh_tray_menu(&app).map_err(|e| e.to_string())
}

pub fn setup_tray(app: &App) -> tauri::Result<()> {
    let menu = build_tray_menu(app.handle())?;
    let signature = tray_menu_signature(app.handle());
    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Useful Tool")
        .icon(embedded_tray_icon())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| handle_menu_event(app, event.id.as_ref()))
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
    *LAST_MENU_SIGNATURE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(signature);
    Ok(())
}

/// 编译期静态内嵌 32×32 托盘图标，保证 Release 在任意工作目录都有非空图标。
fn embedded_tray_icon() -> tauri::image::Image<'static> {
    let image = image::load_from_memory(include_bytes!("../icons/32x32.png"))
        .expect("embedded 32x32 tray icon must be a valid PNG")
        .into_rgba8();
    let (width, height) = image.dimensions();
    tauri::image::Image::new_owned(image.into_raw(), width, height)
}

fn handle_menu_event(app: &AppHandle, menu_id: &str) {
    match menu_id {
        "tray-show" => show_main_window(app),
        "tray-toggle-proxy" => {
            let enabled = !crate::proxy::proxy_state_snapshot().system_proxy_enabled;
            let app2 = app.clone();
            tauri::async_runtime::spawn(async move {
                match crate::proxy::proxy_set_system_proxy(
                    app2.clone(),
                    app2.state::<crate::app_state::AppState>(),
                    enabled,
                )
                .await
                {
                    Ok(_) => {
                        let _ = refresh_tray_menu(&app2);
                        emit_action(&app2, "toggle-proxy");
                    }
                    Err(err) => {
                        crate::logger::log_with_app(
                            &app2,
                            "WARN",
                            "tray",
                            &format!("托盘切换系统代理失败：{err}"),
                        );
                    }
                }
            });
        }
        "tray-release-memory" => {
            let app2 = app.clone();
            tauri::async_runtime::spawn(async move {
                match crate::memory::memory_clean_from_app(&app2) {
                    Ok(result) => crate::logger::log_with_app(
                        &app2,
                        "INFO",
                        "tray",
                        &format!(
                            "托盘一键释放内存完成：已用物理内存释放 {} MB，待机/系统缓存释放 {} MB",
                            result.freed_mb, result.standby_freed_mb
                        ),
                    ),
                    Err(err) => crate::logger::log_with_app(
                        &app2,
                        "WARN",
                        "tray",
                        &format!("托盘一键释放内存失败：{err}"),
                    ),
                }
            });
            emit_action(app, "release-memory");
        }
        "tray-clipboard" => {
            show_main_window(app);
            emit_action(app, "open-clipboard");
        }
        "tray-settings" => {
            show_main_window(app);
            emit_action(app, "open-settings");
        }
        "tray-quit" => {
            crate::proxy::shutdown_for_exit(Some(app));
            app.exit(0);
        }
        other => {
            if let Some(key) = tray_plugin_key_from_menu_id(other) {
                emit_plugin_tray_action(app, key);
            }
        }
    }
}

fn emit_plugin_tray_action(app: &AppHandle, key: &str) {
    let entries = current_tray_entries(app);
    let Some(entry) = entries.iter().find(|entry| entry.key == key) else {
        return;
    };
    let payload = tray_plugin_action_payload(entry);
    let _ = app.emit(TRAY_PLUGIN_ACTION_EVENT, payload);
    crate::logger::log_with_app(
        app,
        "INFO",
        "tray",
        &format!(
            "tray plugin action: {} key={} pluginId={} itemId={} actionId={}",
            entry.kind,
            entry.key,
            entry.plugin_id,
            entry.item_id,
            entry.action_id.as_deref().unwrap_or("")
        ),
    );
    // Phase 2A：真实点击执行 — 校园网「立即重连」与网络工具「快速刷新 DNS」。
    if entry.plugin_id == "useful.campus-auth" && entry.action_id.as_deref() == Some("reconnect") {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            let data_dir = app2.state::<crate::app_state::AppState>().data_dir.clone();
            match crate::campus_auth::campus_auth_login_for_data_dir(&data_dir).await {
                Ok(status) => {
                    crate::logger::log_with_app(
                        &app2,
                        "INFO",
                        "campus-auth",
                        &format!("托盘立即重连成功：{}", status.message),
                    );
                }
                Err(err) => {
                    crate::logger::log_with_app(
                        &app2,
                        "WARN",
                        "campus-auth",
                        &format!("托盘立即重连失败：{err}"),
                    );
                }
            }
            crate::campus_auth::emit_status(&app2);
        });
    } else if entry.plugin_id == "useful.cloud-drive"
        && entry.action_id.as_deref() == Some("toggle-webdav")
    {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            let enabled = {
                let state = app2.state::<crate::app_state::AppState>();
                !state
                    .snapshot()
                    .config
                    .engine_settings
                    .openlist
                    .webdav_enabled
            };
            match crate::cloud_drive::cloud_drive_set_webdav(
                app2.clone(),
                app2.state::<crate::app_state::AppState>(),
                app2.state::<crate::sidecar::SidecarManager>(),
                enabled,
            ) {
                Ok(_) => {
                    crate::logger::log_with_app(
                        &app2,
                        "INFO",
                        "tray",
                        &format!(
                            "托盘切换 WebDAV 服务开关：{}",
                            if enabled { "开启" } else { "关闭" }
                        ),
                    );
                    let _ = refresh_tray_menu(&app2);
                }
                Err(err) => {
                    crate::logger::log_with_app(
                        &app2,
                        "WARN",
                        "tray",
                        &format!("托盘切换 WebDAV 服务开关失败：{err}"),
                    );
                }
            }
        });
    } else if entry.action_id.as_deref() == Some("flush-dns") {
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            match crate::helper_client::call_helper("net.flush_dns", serde_json::json!({})) {
                Ok(_) => {
                    crate::logger::log_with_app(
                        &app2,
                        "INFO",
                        "network-tools",
                        "托盘快速刷新 DNS 成功",
                    );
                }
                Err(err) => {
                    crate::logger::log_with_app(
                        &app2,
                        "WARN",
                        "network-tools",
                        &format!("托盘快速刷新 DNS 失败：{err}"),
                    );
                }
            }
        });
    }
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
    use crate::plugins::scan_plugins;

    fn builtin_plugins() -> Vec<PluginView> {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins-builtin");
        scan_plugins(&root)
    }

    fn labels(entries: &[TrayEntry]) -> Vec<&str> {
        entries.iter().map(|entry| entry.label.as_str()).collect()
    }

    #[test]
    fn phase18_collect_visible_builtin_tray_items_is_five_in_spec_order() {
        let plugins = builtin_plugins();
        let visible = collect_visible_plugin_tray_items(&AppConfig::default(), &plugins);
        assert_eq!(visible.len(), 5);
        assert_eq!(
            labels(&visible),
            vec![
                "校园网在线状态",
                "立即重连",
                "WebDAV 服务开关",
                "局域网接收开关",
                "快速刷新 DNS"
            ]
        );
        assert_eq!(visible[0].key, "useful.campus-auth:campus-status");
        assert_eq!(visible[0].plugin_id, "useful.campus-auth");
        assert_eq!(visible[0].item_id, "campus-status");
        assert_eq!(visible[0].kind, "status");
        assert_eq!(visible[0].action_id, None);
        assert_eq!(visible[0].order, 10);
        assert!(visible[0].default_visible);
        assert_eq!(visible[1].key, "useful.campus-auth:campus-reconnect");
        assert_eq!(visible[1].action_id.as_deref(), Some("reconnect"));
        assert_eq!(visible[2].kind, "toggle");
        assert_eq!(visible[2].action_id.as_deref(), Some("toggle-webdav"));
        assert_eq!(visible[3].action_id.as_deref(), Some("toggle-receive"));
        assert_eq!(visible[4].action_id.as_deref(), Some("flush-dns"));

        assert_eq!(TRAY_PLUGIN_ITEM_LIMIT, 4);
        assert_eq!(TRAY_MORE_LABEL, "更多插件操作");
        let (top, more) = split_plugin_tray_overflow(visible);
        assert_eq!(
            labels(&top),
            vec![
                "校园网在线状态",
                "立即重连",
                "WebDAV 服务开关",
                "局域网接收开关"
            ]
        );
        assert_eq!(labels(&more), vec!["快速刷新 DNS"]);
    }

    #[test]
    fn phase18_split_plugin_tray_overflow_boundaries() {
        let plugins = builtin_plugins();
        let mut visible = collect_visible_plugin_tray_items(&AppConfig::default(), &plugins);
        let fifth = visible.pop().unwrap();
        assert_eq!(visible.len(), 4);
        let (top, more) = split_plugin_tray_overflow(visible);
        assert_eq!(top.len(), 4);
        assert!(more.is_empty());
        let (top, more) = split_plugin_tray_overflow(vec![fifth.clone()]);
        assert_eq!(top.len(), 1);
        assert!(more.is_empty());
        let (top, more) = split_plugin_tray_overflow(vec![]);
        assert!(top.is_empty() && more.is_empty());
    }

    #[test]
    fn phase18_disabled_or_missing_state_controls_visibility() {
        let plugins = builtin_plugins();
        let mut cfg = AppConfig::default();
        cfg.plugin_states
            .get_mut("useful.campus-auth")
            .unwrap()
            .enabled = false;
        let visible = collect_visible_plugin_tray_items(&cfg, &plugins);
        assert_eq!(visible.len(), 3);
        assert!(visible
            .iter()
            .all(|entry| entry.plugin_id != "useful.campus-auth"));
        assert_eq!(
            labels(&visible),
            vec!["WebDAV 服务开关", "局域网接收开关", "快速刷新 DNS"]
        );

        let mut defaulted = AppConfig::default();
        defaulted.plugin_states.remove("useful.campus-auth");
        let visible = collect_visible_plugin_tray_items(&defaulted, &plugins);
        assert_eq!(visible.len(), 5);
    }

    #[test]
    fn phase18_tray_menu_hidden_filters_webdav_and_avoids_overflow() {
        let plugins = builtin_plugins();
        let mut cfg = AppConfig::default();
        cfg.tray_menu
            .hidden
            .push("useful.cloud-drive:webdav-toggle".into());
        let visible = collect_visible_plugin_tray_items(&cfg, &plugins);
        assert_eq!(visible.len(), 4);
        assert!(!visible.iter().any(|entry| entry.label == "WebDAV 服务开关"));
        let (top, more) = split_plugin_tray_overflow(visible);
        assert_eq!(top.len(), 4);
        assert!(more.is_empty());
    }

    #[test]
    fn phase18_tray_menu_order_puts_explicit_keys_first_then_manifest_order() {
        let plugins = builtin_plugins();
        let mut cfg = AppConfig::default();
        cfg.tray_menu.order = vec!["useful.network-tools:flush-dns".into()];
        let visible = collect_visible_plugin_tray_items(&cfg, &plugins);
        assert_eq!(
            labels(&visible),
            vec![
                "快速刷新 DNS",
                "校园网在线状态",
                "立即重连",
                "WebDAV 服务开关",
                "局域网接收开关"
            ]
        );
        assert_eq!(visible[0].plugin_id, "useful.network-tools");

        cfg.tray_menu.order = vec![
            "useful.lan-share:lan-receive".into(),
            "useful.network-tools:flush-dns".into(),
        ];
        let visible = collect_visible_plugin_tray_items(&cfg, &plugins);
        assert_eq!(
            labels(&visible),
            vec![
                "局域网接收开关",
                "快速刷新 DNS",
                "校园网在线状态",
                "立即重连",
                "WebDAV 服务开关"
            ]
        );
    }

    #[test]
    fn phase18_policy_blocked_and_invalid_plugins_are_excluded() {
        let mut plugins = builtin_plugins();
        plugins
            .iter_mut()
            .find(|plugin| plugin.id == "useful.campus-auth")
            .unwrap()
            .policy_blocked = true;
        let visible = collect_visible_plugin_tray_items(&AppConfig::default(), &plugins);
        assert_eq!(visible.len(), 3);
        assert!(visible
            .iter()
            .all(|entry| entry.plugin_id != "useful.campus-auth"));

        let mut plugins = builtin_plugins();
        plugins
            .iter_mut()
            .find(|plugin| plugin.id == "useful.cloud-drive")
            .unwrap()
            .valid = false;
        let visible = collect_visible_plugin_tray_items(&AppConfig::default(), &plugins);
        assert_eq!(visible.len(), 4);
        assert!(visible.iter().all(|entry| entry.label != "WebDAV 服务开关"));
    }

    #[test]
    fn phase18_default_visible_false_skips_item_and_none_defaults_visible() {
        let mut plugins = builtin_plugins();
        plugins
            .iter_mut()
            .find(|plugin| plugin.id == "useful.cloud-drive")
            .unwrap()
            .tray_items[0]
            .default_visible = Some(false);
        let visible = collect_visible_plugin_tray_items(&AppConfig::default(), &plugins);
        assert_eq!(visible.len(), 4);
        assert!(visible.iter().all(|entry| entry.label != "WebDAV 服务开关"));

        plugins
            .iter_mut()
            .find(|plugin| plugin.id == "useful.cloud-drive")
            .unwrap()
            .tray_items[0]
            .default_visible = None;
        let visible = collect_visible_plugin_tray_items(&AppConfig::default(), &plugins);
        assert_eq!(visible.len(), 5);
    }

    #[test]
    fn phase18_plugin_tray_action_payload_and_menu_id_roundtrip() {
        let plugins = builtin_plugins();
        let visible = collect_visible_plugin_tray_items(&AppConfig::default(), &plugins);
        let payload = tray_plugin_action_payload(&visible[1]);
        assert_eq!(payload["key"], "useful.campus-auth:campus-reconnect");
        assert_eq!(payload["pluginId"], "useful.campus-auth");
        assert_eq!(payload["itemId"], "campus-reconnect");
        assert_eq!(payload["kind"], "action");
        assert_eq!(payload["actionId"], "reconnect");
        assert_eq!(payload.as_object().unwrap().len(), 5);
        assert!(tray_plugin_action_payload(&visible[0])["actionId"].is_null());

        let key = "useful.campus-auth:campus-reconnect";
        let menu_id = tray_plugin_menu_id(key);
        assert_eq!(menu_id, "tray-plugin:useful.campus-auth:campus-reconnect");
        assert_eq!(tray_plugin_key_from_menu_id(&menu_id), Some(key));
        assert_eq!(tray_plugin_key_from_menu_id("tray-show"), None);
    }

    #[test]
    fn embedded_tray_icon_has_real_pixels() {
        let icon = embedded_tray_icon();
        assert!(icon.width() > 0);
        assert!(icon.height() > 0);
        assert!(icon.rgba().iter().any(|byte| *byte != 0));
    }

    #[test]
    fn webdav_toggle_checked_reflects_config() {
        let plugins = builtin_plugins();
        let mut config = AppConfig::default();
        let entries = collect_visible_plugin_tray_items(&config, &plugins);
        let entry = entries
            .iter()
            .find(|entry| entry.action_id.as_deref() == Some("toggle-webdav"))
            .expect("webdav toggle entry");
        config.engine_settings.openlist.webdav_enabled = true;
        assert!(tray_entry_checked(&config, entry));
        config.engine_settings.openlist.webdav_enabled = false;
        assert!(!tray_entry_checked(&config, entry));
    }
}
