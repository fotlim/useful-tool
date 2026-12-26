//! Phase 2D-1: local plugin installation lifecycle.
//!
//! External plugins live outside the repository under `<dataDir>/plugins/<id>/`.
//! Installation is a two-step flow: `plugin_inspect_local` validates the source
//! directory or zip package without touching the plugin root, then
//! `plugin_install_local` verifies the explicit permission grant, copies the
//! package with Zip-Slip protection, persists `pluginGrants`, and refreshes the UI.

use crate::app_state::{AppConfig, AppState, PluginGrant, PluginState};
use crate::plugins::{
    apply_policy, is_safe_relative, policy_for_mode, validate_manifest, PluginManifest,
    PluginOrigin, PluginView, MANIFEST_FILE,
};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

const MAX_UI_BYTES: u64 = 2 * 1024 * 1024;

/// RAII temp directory used while inspecting a zip package.
#[derive(Debug)]
struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Debug)]
pub struct PreparedLocalPlugin {
    pub plugin: PluginView,
    pub manifest: PluginManifest,
    pub manifest_sha256: String,
    pub source_dir: PathBuf,
    _temp: Option<TempDir>,
}

fn find_manifest_dir(root: &Path) -> Result<PathBuf, String> {
    if root.join(MANIFEST_FILE).is_file() {
        return Ok(root.to_path_buf());
    }
    let children = fs::read_dir(root)
        .map_err(|e| format!("read plugin package: {e}"))?
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .map(|entry| entry.path())
        .collect::<Vec<_>>();
    if children.len() == 1 && children[0].join(MANIFEST_FILE).is_file() {
        return Ok(children[0].clone());
    }
    Err(format!(
        "manifest.json not found in package root: {}",
        root.display()
    ))
}

fn extract_zip_safe(archive_path: &Path, target: &Path) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|e| format!("open zip: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("read zip: {e}"))?;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|e| format!("read zip entry {index}: {e}"))?;
        let Some(relative) = entry.enclosed_name() else {
            return Err(format!("unsafe zip entry path: {}", entry.name()));
        };
        if let Some(mode) = entry.unix_mode() {
            // Reject symlinks explicitly; following them could escape the package root.
            if mode & 0o170000 == 0o120000 {
                return Err(format!("unsafe zip symlink entry: {}", entry.name()));
            }
        }
        let destination = target.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&destination).map_err(|e| format!("create zip dir: {e}"))?;
            continue;
        }
        if let Some(parent) = destination.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create zip parent: {e}"))?;
        }
        let mut out = File::create(&destination).map_err(|e| format!("create zip file: {e}"))?;
        io::copy(&mut entry, &mut out).map_err(|e| format!("extract zip file: {e}"))?;
    }
    Ok(())
}

fn plugin_view_from_manifest(
    manifest: &PluginManifest,
    dir: &Path,
    sha256: &str,
    policy_mode: &str,
    validation_errors: Vec<String>,
) -> PluginView {
    let mut view = PluginView {
        id: manifest.id.clone(),
        name: manifest.name.clone(),
        version: manifest.version.clone(),
        description: manifest.description.clone(),
        entry: manifest.entry.clone(),
        permissions: manifest.permissions.clone(),
        host_api: manifest.host_api.clone(),
        sidebar: manifest.sidebar.clone(),
        allowed_hosts: manifest.allowed_hosts.clone(),
        enabled: true,
        valid: validation_errors.is_empty(),
        errors: validation_errors,
        dir: dir.to_string_lossy().into_owned(),
        origin: PluginOrigin::Local,
        capability_scope: manifest
            .capability_scope
            .as_deref()
            .unwrap_or("sandbox")
            .to_string(),
        native_bindings: manifest.native_bindings.clone(),
        keywords: manifest.keywords.clone().unwrap_or_default(),
        dashboard_widgets: manifest.dashboard_widgets.clone(),
        tray_items: manifest.tray_items.clone(),
        policy_blocked: false,
        policy_errors: vec![],
        manifest_sha256: Some(sha256.to_string()),
        reauth_required: false,
    };
    let policy = policy_for_mode(policy_mode);
    apply_policy(policy.as_ref(), &mut view);
    view
}

/// Inspect a directory or zip package without modifying the plugin root.
pub fn prepare_local_plugin(
    source: &Path,
    policy_mode: &str,
) -> Result<PreparedLocalPlugin, String> {
    let source = fs::canonicalize(source).map_err(|e| format!("source not found: {e}"))?;
    let (root, temp) = if source.is_dir() {
        (source.clone(), None)
    } else if source.is_file()
        && source
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case("zip"))
    {
        let temp_dir =
            TempDir(std::env::temp_dir().join(format!("useful-tool-plugin-{}", Uuid::new_v4())));
        fs::create_dir_all(&temp_dir.0).map_err(|e| format!("create temp dir: {e}"))?;
        extract_zip_safe(&source, &temp_dir.0)?;
        (temp_dir.0.clone(), Some(temp_dir))
    } else if source.is_file() && source.file_name().is_some_and(|name| name == MANIFEST_FILE) {
        (
            source.parent().unwrap_or(Path::new(".")).to_path_buf(),
            None,
        )
    } else {
        return Err(
            "source must be a plugin directory, a .zip package, or a manifest.json path".into(),
        );
    };

    let plugin_dir = find_manifest_dir(&root)?;
    let manifest_path = plugin_dir.join(MANIFEST_FILE);
    let raw = fs::read(&manifest_path).map_err(|e| format!("read manifest.json: {e}"))?;
    let sha256 = crate::components::sha256_hex(&raw);
    let manifest: PluginManifest =
        serde_json::from_slice(&raw).map_err(|e| format!("invalid manifest.json: {e}"))?;
    let errors = validate_manifest(&manifest, &plugin_dir);
    let plugin = plugin_view_from_manifest(&manifest, &plugin_dir, &sha256, policy_mode, errors);
    Ok(PreparedLocalPlugin {
        plugin,
        manifest,
        manifest_sha256: sha256,
        source_dir: plugin_dir,
        _temp: temp,
    })
}

fn copy_dir_safe(source: &Path, target: &Path) -> Result<(), String> {
    fs::create_dir_all(target).map_err(|e| format!("create staging dir: {e}"))?;
    for entry in fs::read_dir(source)
        .map_err(|e| format!("read plugin dir: {e}"))?
        .flatten()
    {
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|e| format!("stat plugin entry: {e}"))?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "unsafe symlink in plugin package: {}",
                path.display()
            ));
        }
        let destination = target.join(entry.file_name());
        if meta.is_dir() {
            copy_dir_safe(&path, &destination)?;
        } else if meta.is_file() {
            fs::copy(&path, &destination).map_err(|e| format!("copy plugin file: {e}"))?;
        }
    }
    Ok(())
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis() as u64)
        .unwrap_or(0)
}

fn missing_permissions(declared: &[String], granted: &[String]) -> Vec<String> {
    let granted: HashSet<&str> = granted.iter().map(String::as_str).collect();
    declared
        .iter()
        .filter(|permission| !granted.contains(permission.as_str()))
        .cloned()
        .collect()
}

#[tauri::command]
pub async fn plugin_inspect_local(
    state: tauri::State<'_, AppState>,
    source_path: String,
) -> Result<PluginView, String> {
    let policy_mode = state.snapshot().config.plugin_trust_mode;
    tauri::async_runtime::spawn_blocking(move || {
        prepare_local_plugin(Path::new(&source_path), &policy_mode).map(|prepared| prepared.plugin)
    })
    .await
    .map_err(|e| format!("inspect task failed: {e}"))?
}

/// Synchronous install core (validation, permission gate, safe copy). Kept free of
/// Tauri state so unit tests can exercise the complete filesystem lifecycle.
pub fn install_local_plugin_files(
    data_dir: &Path,
    source_path: &Path,
    granted_permissions: &[String],
    policy_mode: &str,
) -> Result<(PluginView, PluginGrant), String> {
    let prepared = prepare_local_plugin(source_path, policy_mode)?;
    if !prepared.plugin.valid {
        return Err(format!(
            "E_PLUGIN_INVALID: {}",
            prepared.plugin.errors.join("; ")
        ));
    }
    if prepared.plugin.policy_blocked {
        return Err(format!(
            "E_POLICY_BLOCKED: {}",
            prepared.plugin.policy_errors.join("; ")
        ));
    }
    let missing = missing_permissions(&prepared.manifest.permissions, granted_permissions);
    if !missing.is_empty() {
        return Err(format!(
            "E_PERMISSION_DENIED: 缺少显式授权的权限: {}",
            missing.join(", ")
        ));
    }

    let plugin_id = prepared.plugin.id.clone();
    let target = data_dir.join("plugins").join(&plugin_id);
    if target.exists() && !target.is_dir() {
        return Err(format!("E_PLUGIN_TARGET_INVALID: {plugin_id}"));
    }
    if target.is_dir() {
        let source_canonical = fs::canonicalize(&prepared.source_dir)
            .map_err(|error| format!("canonical source: {error}"))?;
        let target_canonical =
            fs::canonicalize(&target).map_err(|error| format!("canonical target: {error}"))?;
        if source_canonical == target_canonical {
            return Err("E_PLUGIN_SOURCE_IS_TARGET: 不能从已安装目录覆盖自身".into());
        }
    }
    let staging = data_dir
        .join("plugins")
        .join(format!(".staging-{}", Uuid::new_v4()));
    fs::create_dir_all(staging.parent().unwrap_or(Path::new(".")))
        .map_err(|e| format!("create plugins root: {e}"))?;
    copy_dir_safe(&prepared.source_dir, &staging)?;
    if target.is_dir() {
        let backup = data_dir
            .join("plugins")
            .join(format!(".backup-{}", Uuid::new_v4()));
        fs::rename(&target, &backup).map_err(|e| format!("backup old plugin dir: {e}"))?;
        if let Err(error) = fs::rename(&staging, &target) {
            let _ = fs::rename(&backup, &target);
            return Err(format!("activate updated plugin dir: {error}"));
        }
        let _ = fs::remove_dir_all(&backup);
    } else {
        fs::rename(&staging, &target).map_err(|e| format!("activate plugin dir: {e}"))?;
    }
    let grant = PluginGrant {
        granted_permissions: prepared.manifest.permissions.clone(),
        manifest_sha256: prepared.manifest_sha256.clone(),
        installed_at: now_ms(),
    };
    let mut plugin = prepared.plugin;
    plugin.dir = target.to_string_lossy().into_owned();
    plugin.reauth_required = false;
    Ok((plugin, grant))
}

/// Install a local plugin after explicit per-permission consent.
pub async fn install_local_plugin(
    app: &AppHandle,
    data_dir: &Path,
    source_path: &str,
    granted_permissions: &[String],
    policy_mode: &str,
) -> Result<PluginView, String> {
    let data_dir_for_task = data_dir.to_path_buf();
    let source = PathBuf::from(source_path);
    let granted = granted_permissions.to_vec();
    let policy_mode = policy_mode.to_string();
    let (plugin, grant) = tauri::async_runtime::spawn_blocking(move || {
        install_local_plugin_files(&data_dir_for_task, &source, &granted, &policy_mode)
    })
    .await
    .map_err(|e| format!("install task failed: {e}"))??;
    let plugin_id = plugin.id.clone();
    let target = data_dir.join("plugins").join(&plugin_id);
    let state = app.state::<AppState>();
    let previous = state.snapshot().config;
    let mut next = previous.clone();
    next.plugin_grants.insert(plugin_id.clone(), grant);
    let pinned = plugin
        .sidebar
        .as_ref()
        .and_then(|sidebar| sidebar.default_pinned)
        .unwrap_or(false);
    next.plugin_states
        .entry(plugin_id.clone())
        .or_insert(PluginState {
            enabled: true,
            pinned,
        });
    if let Err(error) = state.save(&next) {
        let _ = fs::remove_dir_all(&target);
        return Err(format!("E_CONFIG_SAVE: {error}"));
    }
    *state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = next;

    let _ = app.emit("useful-tool://plugins-changed", &plugin_id);
    let _ = crate::tray::refresh_tray_menu(app);
    Ok(plugin)
}

#[tauri::command]
pub async fn plugin_install_local(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    source_path: String,
    granted_permissions: Vec<String>,
) -> Result<PluginView, String> {
    let policy_mode = state.snapshot().config.plugin_trust_mode;
    let data_dir = state.data_dir.clone();
    install_local_plugin(
        &app,
        &data_dir,
        &source_path,
        &granted_permissions,
        &policy_mode,
    )
    .await
}

/// Pure filesystem/config cleanup used by both the command and unit tests.
pub fn uninstall_local_plugin_at(
    data_dir: &Path,
    builtin_root: &Path,
    config: &mut AppConfig,
    plugin_id: &str,
) -> Result<(), String> {
    if !is_safe_relative(plugin_id) || plugin_id.contains('/') || plugin_id.contains('\\') {
        return Err("E_INVALID_PLUGIN_ID".into());
    }
    let builtin_exists = crate::plugins::scan_plugins(builtin_root)
        .into_iter()
        .any(|plugin| plugin.id == plugin_id);
    if builtin_exists {
        return Err("E_BUILTIN_PROTECTED: 内置插件不能卸载".into());
    }
    let plugin_dir = data_dir.join("plugins").join(plugin_id);
    if !plugin_dir.is_dir() {
        return Err("E_PLUGIN_NOT_FOUND".into());
    }
    fs::remove_dir_all(&plugin_dir).map_err(|e| format!("remove plugin dir: {e}"))?;
    let _ = fs::remove_dir_all(data_dir.join("plugin-storage").join(plugin_id));
    let _ = fs::remove_dir_all(data_dir.join("plugin-cache").join(plugin_id));
    config.plugin_grants.remove(plugin_id);
    config.plugin_authorized_dirs.remove(plugin_id);
    config.plugin_states.remove(plugin_id);
    config
        .dashboard_layout
        .cards
        .retain(|card| !card.key.starts_with(&format!("{plugin_id}:")));
    let prefix = format!("{plugin_id}:");
    config
        .tray_menu
        .hidden
        .retain(|key| !key.starts_with(&prefix));
    config
        .tray_menu
        .order
        .retain(|key| !key.starts_with(&prefix));
    Ok(())
}

#[tauri::command]
pub async fn plugin_uninstall_local(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    let data_dir = state.data_dir.clone();
    let builtin_root = crate::plugins::default_plugins_root();
    let plugin_id = id.clone();
    let _ = app.emit("useful-tool://plugin-suspend", &plugin_id);
    let previous = state.snapshot().config;
    let mut next = previous.clone();
    let mut next_for_task = next.clone();
    next = tauri::async_runtime::spawn_blocking(move || {
        uninstall_local_plugin_at(&data_dir, &builtin_root, &mut next_for_task, &plugin_id)?;
        Ok::<_, String>(next_for_task)
    })
    .await
    .map_err(|e| format!("uninstall task failed: {e}"))??;
    if let Err(error) = state.save(&next) {
        return Err(format!("E_CONFIG_SAVE: {error}"));
    }
    *state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = next;
    let _ = app.emit("useful-tool://plugins-changed", &id);
    let _ = crate::tray::refresh_tray_menu(&app);
    Ok(true)
}

#[tauri::command]
pub fn plugin_read_ui(
    state: tauri::State<'_, AppState>,
    plugin_id: String,
    relative_path: String,
) -> Result<String, String> {
    if !is_safe_relative(&relative_path) {
        return Err("E_PATH_TRAVERSAL".into());
    }
    let snapshot = state.snapshot();
    let plugins = crate::plugins::plugins_list_with_roots_and_grants(
        &crate::plugins::default_plugins_root(),
        &state.data_dir.join("plugins"),
        &snapshot.config.plugin_trust_mode,
        &snapshot.config.plugin_grants,
    );
    let plugin = plugins
        .into_iter()
        .find(|plugin| plugin.id == plugin_id)
        .ok_or_else(|| "E_PLUGIN_NOT_FOUND".to_string())?;
    if plugin.origin != PluginOrigin::Local
        || !plugin.valid
        || plugin.policy_blocked
        || plugin.reauth_required
    {
        return Err("E_PLUGIN_BLOCKED".into());
    }
    let root = fs::canonicalize(&plugin.dir).map_err(|e| format!("plugin dir: {e}"))?;
    let target =
        fs::canonicalize(root.join(&relative_path)).map_err(|e| format!("ui file: {e}"))?;
    if !target.starts_with(&root) {
        return Err("E_PATH_TRAVERSAL".into());
    }
    let meta = fs::metadata(&target).map_err(|e| format!("ui metadata: {e}"))?;
    if meta.len() > MAX_UI_BYTES {
        return Err("E_UI_TOO_LARGE".into());
    }
    fs::read_to_string(&target).map_err(|e| format!("read ui: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "useful-tool-plugin-install-test-{}-{tag}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn write_plugin_dir(root: &Path) -> PathBuf {
        let dir = root.join("wallpaper");
        fs::create_dir_all(dir.join("ui")).unwrap();
        fs::create_dir_all(dir.join("widgets")).unwrap();
        fs::write(
            dir.join(MANIFEST_FILE),
            r#"{
                "schemaVersion": 1,
                "id": "useful.wallpaper",
                "name": "今日壁纸",
                "version": "1.0.0",
                "description": "test wallpaper plugin",
                "entry": "ui/index.html",
                "sidebar": {"label":"今日壁纸","group":"extra","defaultPinned":true},
                "capabilityScope": "sandbox",
                "permissions": ["system.wallpaper","http.proxy","storage.kv"],
                "hostApi": ["theme.tokens"],
                "allowedHosts": ["cn.bing.com"],
                "dashboardWidgets": [{
                    "id":"daily-wallpaper","title":"今日壁纸","description":"test",
                    "entry":"widgets/daily-wallpaper.html","surface":"telemetry",
                    "supportedSizes":["1x1","2x1","2x2"],"defaultSize":"2x1",
                    "defaultVisible":false,"refreshMode":"manual","actions":["next-wallpaper"]
                }],
                "trayItems": [{"id":"next-wallpaper","label":"换一张壁纸","kind":"action","actionId":"next-wallpaper"}]
            }"#,
        )
        .unwrap();
        fs::write(
            dir.join("ui/index.html"),
            "<html><body>wallpaper</body></html>",
        )
        .unwrap();
        fs::write(
            dir.join("widgets/daily-wallpaper.html"),
            "<html><body>widget</body></html>",
        )
        .unwrap();
        dir
    }

    fn zip_plugin(source: &Path, zip_path: &Path) {
        let file = File::create(zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for relative in [
            MANIFEST_FILE,
            "ui/index.html",
            "widgets/daily-wallpaper.html",
        ] {
            let data = fs::read(source.join(relative)).unwrap();
            writer.start_file(relative, options).unwrap();
            writer.write_all(&data).unwrap();
        }
        writer.finish().unwrap();
    }

    fn zip_slip_package(zip_path: &Path) {
        let file = File::create(zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        writer.start_file("../evil.txt", options).unwrap();
        writer.write_all(b"evil").unwrap();
        writer.finish().unwrap();
    }

    #[test]
    fn inspect_directory_and_zip_calculate_sha_and_mark_local() {
        let root = temp_root("inspect");
        let source = write_plugin_dir(&root);
        let directory = prepare_local_plugin(&source, "strict").unwrap();
        assert_eq!(directory.plugin.origin, PluginOrigin::Local);
        assert!(directory.plugin.valid, "{:?}", directory.plugin.errors);
        assert!(!directory.plugin.policy_blocked);
        assert_eq!(directory.manifest_sha256.len(), 64);

        let zip_path = root.join("plugin.zip");
        zip_plugin(&source, &zip_path);
        let packaged = prepare_local_plugin(&zip_path, "strict").unwrap();
        assert_eq!(packaged.plugin.id, "useful.wallpaper");
        assert_eq!(packaged.manifest_sha256, directory.manifest_sha256);
        assert_eq!(packaged.plugin.origin, PluginOrigin::Local);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn zip_slip_is_rejected() {
        let root = temp_root("zip-slip");
        let zip_path = root.join("evil.zip");
        zip_slip_package(&zip_path);
        let error = prepare_local_plugin(&zip_path, "permissive").unwrap_err();
        assert!(error.contains("unsafe zip entry path"), "{error}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_permission_is_reported() {
        let declared = vec!["system.wallpaper".to_string(), "http.proxy".to_string()];
        assert_eq!(
            missing_permissions(&declared, &["system.wallpaper".to_string()]),
            vec!["http.proxy".to_string()]
        );
    }

    #[test]
    fn install_core_requires_all_permissions_and_copies_local_plugin() {
        let root = temp_root("install-core");
        let source = write_plugin_dir(&root);
        let data_dir = root.join("data");
        let permissions = vec![
            "system.wallpaper".to_string(),
            "http.proxy".to_string(),
            "storage.kv".to_string(),
        ];
        let error = install_local_plugin_files(&data_dir, &source, &permissions[..1], "permissive")
            .unwrap_err();
        assert!(error.starts_with("E_PERMISSION_DENIED"), "{error}");
        let (plugin, grant) =
            install_local_plugin_files(&data_dir, &source, &permissions, "strict").unwrap();
        assert_eq!(plugin.origin, PluginOrigin::Local);
        assert_eq!(plugin.id, "useful.wallpaper");
        assert_eq!(grant.granted_permissions.len(), 3);
        assert_eq!(grant.manifest_sha256.len(), 64);
        assert!(data_dir
            .join("plugins/useful.wallpaper/ui/index.html")
            .is_file());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn install_core_overwrites_same_id_and_refreshes_manifest_sha() {
        let root = temp_root("install-update");
        let source = write_plugin_dir(&root);
        let data_dir = root.join("data");
        let permissions = vec![
            "system.wallpaper".to_string(),
            "http.proxy".to_string(),
            "storage.kv".to_string(),
        ];
        let (_, first_grant) =
            install_local_plugin_files(&data_dir, &source, &permissions, "permissive").unwrap();
        std::fs::write(
            source.join("ui/index.html"),
            "<html><body>wallpaper v2</body></html>",
        )
        .unwrap();
        let manifest_path = source.join(MANIFEST_FILE);
        let manifest = std::fs::read_to_string(&manifest_path)
            .unwrap()
            .replace("\"version\": \"1.0.0\"", "\"version\": \"1.0.1\"");
        std::fs::write(&manifest_path, manifest).unwrap();
        let (plugin, second_grant) =
            install_local_plugin_files(&data_dir, &source, &permissions, "permissive").unwrap();
        assert_eq!(plugin.id, "useful.wallpaper");
        assert_ne!(first_grant.manifest_sha256, second_grant.manifest_sha256);
        let installed =
            std::fs::read_to_string(data_dir.join("plugins/useful.wallpaper/ui/index.html"))
                .unwrap();
        assert!(installed.contains("wallpaper v2"));
        let backups = fs::read_dir(data_dir.join("plugins"))
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().starts_with(".backup-"))
            .count();
        assert_eq!(backups, 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn uninstall_cleans_plugin_dir_storage_grant_and_state() {
        let root = temp_root("uninstall");
        let data_dir = root.join("data");
        let builtin_root = root.join("builtin");
        fs::create_dir_all(&builtin_root).unwrap();
        let plugin_dir = data_dir.join("plugins/useful.wallpaper");
        fs::create_dir_all(&plugin_dir).unwrap();
        fs::write(plugin_dir.join(MANIFEST_FILE), "{}").unwrap();
        fs::create_dir_all(data_dir.join("plugin-storage/useful.wallpaper")).unwrap();
        fs::write(
            data_dir.join("plugin-storage/useful.wallpaper/kv.json"),
            "{}",
        )
        .unwrap();
        let mut config = AppConfig::default();
        config.plugin_grants.insert(
            "useful.wallpaper".into(),
            PluginGrant {
                granted_permissions: vec!["system.wallpaper".into()],
                manifest_sha256: "abc".into(),
                installed_at: 1,
            },
        );
        config.plugin_states.insert(
            "useful.wallpaper".into(),
            PluginState {
                enabled: true,
                pinned: true,
            },
        );
        config
            .plugin_authorized_dirs
            .insert("useful.wallpaper".into(), vec!["C:\\Pictures".into()]);
        config
            .dashboard_layout
            .cards
            .push(crate::app_state::DashboardCardLayout {
                key: "useful.wallpaper:daily-wallpaper".into(),
                x: 0,
                y: 0,
                w: 2,
                h: 1,
                visible: true,
                style: Default::default(),
            });
        uninstall_local_plugin_at(&data_dir, &builtin_root, &mut config, "useful.wallpaper")
            .unwrap();
        assert!(!plugin_dir.exists());
        assert!(!data_dir.join("plugin-storage/useful.wallpaper").exists());
        assert!(!config.plugin_grants.contains_key("useful.wallpaper"));
        assert!(!config.plugin_states.contains_key("useful.wallpaper"));
        assert!(!config
            .plugin_authorized_dirs
            .contains_key("useful.wallpaper"));
        assert!(!config
            .dashboard_layout
            .cards
            .iter()
            .any(|card| card.key.starts_with("useful.wallpaper:")));
        let _ = fs::remove_dir_all(&root);
    }
}
