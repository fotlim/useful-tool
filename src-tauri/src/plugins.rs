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
    "overlay.window",
    "input.global_shortcut",
    "input.monitor",
    "clipboard.guard",
    "vault.fs",
    "http.proxy",
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSidebar {
    pub label: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub order: Option<i32>,
    #[serde(default)]
    pub default_pinned: Option<bool>,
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
    pub allowed_hosts: Vec<String>,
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
    pub sidebar: Option<PluginSidebar>,
    pub allowed_hosts: Vec<String>,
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

fn valid_host_port(port: &str) -> bool {
    !port.is_empty()
        && port.len() <= 5
        && port.bytes().all(|b| b.is_ascii_digit())
        && port.parse::<u16>().is_ok_and(|p| p >= 1)
}

/// Validate one `allowedHosts` entry: a domain, a `*.` subdomain wildcard, an IPv4,
/// or `localhost`, with an optional `:port` (1..=65535). Bracketed IPv6 is allowed
/// as `[::1]` / `[::1]:8080`. Schemes, paths, queries, userinfo, whitespace and
/// malformed ports are rejected.
pub fn valid_allowed_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 255 {
        return false;
    }
    if host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }

    let host_part = if let Some(rest) = host.strip_prefix('[') {
        let Some((v6, tail)) = rest.split_once(']') else {
            return false;
        };
        if v6.parse::<std::net::Ipv6Addr>().is_err() {
            return false;
        }
        if tail.is_empty() {
            return true;
        }
        return tail.strip_prefix(':').is_some_and(valid_host_port);
    } else {
        match host.matches(':').count() {
            0 => host,
            1 => {
                let (name, port) = host.split_once(':').expect("checked single colon");
                if !valid_host_port(port) {
                    return false;
                }
                name
            }
            _ => return false,
        }
    };

    if host_part.is_empty() || host_part.len() > 253 {
        return false;
    }
    let (name, wildcard) = match host_part.strip_prefix("*.") {
        Some(rest) => (rest, true),
        None => (host_part, false),
    };
    if !wildcard && name.eq_ignore_ascii_case("localhost") {
        return true;
    }
    if !name.contains('.') {
        return false;
    }
    for label in name.split('.') {
        if label.is_empty() || label.len() > 63 {
            return false;
        }
        if label.starts_with('-') || label.ends_with('-') {
            return false;
        }
        if !label
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return false;
        }
    }
    true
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
    let has_http_proxy = manifest.permissions.iter().any(|p| p == "http.proxy");
    if has_http_proxy && manifest.allowed_hosts.is_empty() {
        e.push("allowedHosts is required for http.proxy".into());
    }
    if !has_http_proxy && !manifest.allowed_hosts.is_empty() {
        e.push("allowedHosts must only be declared together with http.proxy".into());
    }
    let mut seen_hosts = std::collections::HashSet::new();
    for host in &manifest.allowed_hosts {
        if !valid_allowed_host(host) {
            e.push(format!("invalid allowedHosts entry: {host}"));
        } else if !seen_hosts.insert(host.as_str()) {
            e.push(format!("duplicate allowedHosts entry: {host}"));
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
                    sidebar: m.sidebar.clone(),
                    allowed_hosts: m.allowed_hosts.clone(),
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
                sidebar: None,
                allowed_hosts: vec![],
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
            assert_eq!(
                p.sidebar.as_ref().and_then(|s| s.default_pinned),
                Some(true),
                "{} must opt into sidebar.defaultPinned",
                p.id
            );
            assert!(p.allowed_hosts.is_empty());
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
            allowed_hosts: vec![],
            executable: None,
        };
        let errs = validate_manifest(&m, Path::new("."));
        assert!(errs.len() >= 4);
    }

    fn temp_plugin_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "useful-tool-plugins-test-{}-{tag}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("ui")).unwrap();
        std::fs::write(dir.join("ui").join("index.html"), "<html></html>").unwrap();
        dir
    }

    fn manifest_with(permissions: &[&str], allowed_hosts: &[&str]) -> PluginManifest {
        PluginManifest {
            schema_version: Some(1),
            id: "useful.test-plugin".into(),
            name: "Test Plugin".into(),
            version: "1.0.0".into(),
            description: "test".into(),
            entry: "ui/index.html".into(),
            icon: None,
            sidebar: None,
            permissions: permissions.iter().map(|p| (*p).to_string()).collect(),
            host_api: vec![],
            allowed_hosts: allowed_hosts.iter().map(|h| (*h).to_string()).collect(),
            executable: None,
        }
    }

    #[test]
    fn permission_whitelist_includes_six_v15_permissions() {
        let new_ones = [
            "overlay.window",
            "input.global_shortcut",
            "input.monitor",
            "clipboard.guard",
            "vault.fs",
            "http.proxy",
        ];
        for p in new_ones {
            assert!(PERMISSIONS.contains(&p), "missing permission: {p}");
        }
        assert_eq!(PERMISSIONS.len(), 16);
        assert!(PERMISSIONS.contains(&"theme.tokens"));
        assert!(PERMISSIONS.contains(&"process.exec"));
    }

    #[test]
    fn accepts_all_six_new_permissions_with_valid_allowed_hosts() {
        let dir = temp_plugin_dir("accept-six");
        let m = manifest_with(
            &[
                "overlay.window",
                "input.global_shortcut",
                "input.monitor",
                "clipboard.guard",
                "vault.fs",
                "http.proxy",
            ],
            &[
                "api.open-meteo.com",
                "*.open-meteo.com",
                "127.0.0.1:8080",
                "localhost:11434",
                "[::1]:8080",
            ],
        );
        let errs = validate_manifest(&m, &dir);
        assert!(errs.is_empty(), "{errs:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_http_proxy_without_allowed_hosts() {
        let dir = temp_plugin_dir("proxy-no-hosts");
        let m = manifest_with(&["http.proxy"], &[]);
        let errs = validate_manifest(&m, &dir);
        assert!(
            errs.iter()
                .any(|e| e == "allowedHosts is required for http.proxy"),
            "{errs:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_allowed_hosts_without_http_proxy() {
        let dir = temp_plugin_dir("hosts-no-proxy");
        let m = manifest_with(&["fs.read"], &["api.open-meteo.com"]);
        let errs = validate_manifest(&m, &dir);
        assert!(
            errs.iter()
                .any(|e| e == "allowedHosts must only be declared together with http.proxy"),
            "{errs:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn valid_allowed_host_accepts_domains_and_local_ports() {
        for host in [
            "api.open-meteo.com",
            "*.open-meteo.com",
            "127.0.0.1",
            "localhost",
            "127.0.0.1:8080",
            "localhost:11434",
            "[::1]:8080",
            "example.com:65535",
        ] {
            assert!(valid_allowed_host(host), "should accept {host:?}");
        }
    }

    #[test]
    fn valid_allowed_host_rejects_malformed_entries() {
        for host in [
            "",
            "http://api.open-meteo.com",
            "https://api.open-meteo.com/path",
            "api.open-meteo.com/path",
            "api.open-meteo.com?x=1",
            "api.open-meteo.com#frag",
            "api open-meteo.com",
            "*",
            "user@api.open-meteo.com",
            "api.open-meteo.com:0",
            "api.open-meteo.com:65536",
            "api.open-meteo.com:abc",
            "api.open-meteo.com:",
            ":8080",
            "api..open-meteo.com",
            "-bad.open-meteo.com",
            "bad-.open-meteo.com",
            ".open-meteo.com",
            "open-meteo",
            "api_open-meteo.com",
            "[::1]:99999",
        ] {
            assert!(!valid_allowed_host(host), "should reject {host:?}");
        }
    }

    #[test]
    fn rejects_invalid_allowed_hosts_entries() {
        let dir = temp_plugin_dir("bad-host");
        let m = manifest_with(&["http.proxy"], &["https://api.open-meteo.com/path"]);
        let errs = validate_manifest(&m, &dir);
        assert!(
            errs.iter()
                .any(|e| e.contains("invalid allowedHosts entry")),
            "{errs:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deserializes_v15_manifest_fields_in_camel_case() {
        let raw = r#"{
            "id": "useful.test-plugin",
            "name": "Test",
            "version": "1.0.0",
            "description": "test",
            "entry": "ui/index.html",
            "sidebar": { "label": "Test", "order": 5, "defaultPinned": true },
            "permissions": ["http.proxy"],
            "allowedHosts": ["api.open-meteo.com"]
        }"#;
        let m: PluginManifest = serde_json::from_str(raw).unwrap();
        assert_eq!(m.sidebar.unwrap().default_pinned, Some(true));
        assert_eq!(m.allowed_hosts, vec!["api.open-meteo.com".to_string()]);
    }
}
