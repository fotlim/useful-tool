//! Plugin host: scan `plugins-builtin/` + user plugin directories, validate `manifest.json`
//! against the Phase 1 plugin contract. See docs/PLUGIN_SPEC.md.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const MANIFEST_FILE: &str = "manifest.json";
pub const HOST_API: &[&str] = &[
    "theme.tokens",
    "tray.notify",
    "dialog.open",
    "storage.kv",
    "process.exec",
];
pub const PERMISSIONS: &[&str] = &[
    "fs.read",
    "fs.write",
    "clipboard.read",
    "clipboard.write",
    "network.local",
    "tray.notify",
    "dialog.open",
    "storage.kv",
    "process.exec",
    "theme.tokens",
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSidebar {
    pub label: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub order: Option<i32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    #[serde(default)]
    pub schema_version: Option<u32>,
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub entry: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub sidebar: Option<PluginSidebar>,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub host_api: Vec<String>,
    #[serde(default)]
    pub executable: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginView {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub entry: String,
    pub permissions: Vec<String>,
    pub host_api: Vec<String>,
    pub enabled: bool,
    pub valid: bool,
    pub errors: Vec<String>,
    pub dir: String,
}

fn is_safe_relative(rel: &str) -> bool {
    if rel.is_empty() || rel.starts_with('/') || rel.starts_with('\\') || rel.contains(':') {
        return false;
    }
    !rel.split(['/', '\\'])
        .any(|part| part == ".." || part.is_empty())
}

pub fn validate_manifest(manifest: &PluginManifest, dir: &Path) -> Vec<String> {
    let mut e = Vec::new();
    let valid_id = !manifest.id.is_empty()
        && manifest
            .id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
        && manifest.id.contains('.');
    if !valid_id {
        e.push("id must be lowercase reverse-domain like useful.hash-check".into());
    }
    if manifest.name.trim().is_empty() {
        e.push("name is required".into());
    }
    let parts: Vec<&str> = manifest.version.split('.').collect();
    if parts.len() != 3 || parts.iter().any(|p| p.parse::<u32>().is_err()) {
        e.push("version must be semver-like x.y.z".into());
    }
    if manifest.description.trim().is_empty() {
        e.push("description is required".into());
    }
    if !is_safe_relative(&manifest.entry) || !manifest.entry.ends_with(".html") {
        e.push("entry must be a safe relative .html path".into());
    } else if !dir.join(&manifest.entry).is_file() {
        e.push(format!("entry file does not exist: {}", manifest.entry));
    }
    if let Some(side) = &manifest.sidebar {
        if side.label.trim().is_empty() {
            e.push("sidebar.label is required when sidebar is present".into());
        }
    }
    for p in &manifest.permissions {
        if !PERMISSIONS.contains(&p.as_str()) {
            e.push(format!("unknown permission: {p}"));
        }
    }
    for api in &manifest.host_api {
        if !HOST_API.contains(&api.as_str()) {
            e.push(format!("unknown hostApi: {api}"));
        }
    }
    if let Some(exec) = &manifest.executable {
        if !is_safe_relative(exec) || (dir.join(exec).extension().is_none()) {
            e.push("executable must be a relative path inside the plugin directory".into());
        }
    }
    e
}

pub fn scan_plugins(root: &Path) -> Vec<PluginView> {
    let read = match std::fs::read_dir(root) {
        Ok(r) => r,
        Err(_) => return Vec::new(),
    };
    let mut out = Vec::new();
    for entry in read.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let manifest_path = dir.join(MANIFEST_FILE);
        let raw = match std::fs::read_to_string(&manifest_path) {
            Ok(s) => s,
            Err(_) => continue,
        };
        match serde_json::from_str::<PluginManifest>(&raw) {
            Ok(m) => {
                let errors = validate_manifest(&m, &dir);
                out.push(PluginView {
                    id: m.id.clone(),
                    name: m.name.clone(),
                    version: m.version.clone(),
                    description: m.description.clone(),
                    entry: m.entry.clone(),
                    permissions: m.permissions.clone(),
                    host_api: m.host_api.clone(),
                    enabled: true,
                    valid: errors.is_empty(),
                    errors,
                    dir: dir.to_string_lossy().into_owned(),
                });
            }
            Err(err) => out.push(PluginView {
                id: dir
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                name: String::new(),
                version: String::new(),
                description: String::new(),
                entry: String::new(),
                permissions: vec![],
                host_api: vec![],
                enabled: false,
                valid: false,
                errors: vec![format!("manifest parse error: {err}")],
                dir: dir.to_string_lossy().into_owned(),
            }),
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

pub fn default_plugins_root() -> PathBuf {
    if let Some(custom) = std::env::var_os("USEFUL_TOOL_PLUGINS_DIR") {
        return PathBuf::from(custom);
    }
    let cwd = std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("plugins-builtin");
    if cwd.exists() {
        return cwd;
    }
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins-builtin")
}

#[tauri::command]
pub fn plugins_list(root: Option<String>) -> Vec<PluginView> {
    let dir = root.map(PathBuf::from).unwrap_or_else(default_plugins_root);
    scan_plugins(&dir)
}

#[tauri::command]
pub fn plugin_validate_json(raw: String) -> Result<PluginManifest, String> {
    serde_json::from_str::<PluginManifest>(&raw).map_err(|e| format!("invalid manifest.json: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_manifests_are_all_valid() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins-builtin");
        let list = scan_plugins(&root);
        assert_eq!(list.len(), 3, "expected 3 builtin plugins: {list:?}");
        for p in &list {
            assert!(p.valid, "{} -> {:?}", p.id, p.errors);
        }
        let ids: Vec<_> = list.iter().map(|p| p.id.as_str()).collect();
        assert!(ids.contains(&"useful.hash-check"));
        assert!(ids.contains(&"useful.lan-share"));
        assert!(ids.contains(&"useful.qr-kit"));
    }

    #[test]
    fn rejects_path_escape_and_unknown_permission() {
        let m = PluginManifest {
            schema_version: Some(1),
            id: "BadId".into(),
            name: "x".into(),
            version: "1".into(),
            description: "".into(),
            entry: "../evil.html".into(),
            icon: None,
            sidebar: None,
            permissions: vec!["root.all".into()],
            host_api: vec!["nope".into()],
            executable: None,
        };
        let errs = validate_manifest(&m, Path::new("."));
        assert!(errs.len() >= 4);
    }
}
