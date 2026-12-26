//! Plugin host: scan `plugins-builtin/` + user plugin directories, validate `manifest.json`
//! against the Phase 1 plugin contract. See docs/PLUGIN_SPEC.md.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const MANIFEST_FILE: &str = "manifest.json";
pub const HOST_API: &[&str] = &[
    "theme.tokens",
    "ui.toast",
    "tray.notify",
    "dialog.open",
    "storage.kv",
    "process.exec",
    "http.proxy",
    "system.wallpaper",
    "fs.read",
    "fs.write",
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
    "system.wallpaper",
];
pub const SIDEBAR_GROUPS: &[&str] = &["network", "media", "files", "system", "extra"];
pub const PROTECTED_SIDEBAR_GROUPS: &[&str] = &["workspace", "platform"];
pub const CAPABILITY_SCOPES: &[&str] = &["sandbox", "native"];
pub const DASHBOARD_WIDGET_SURFACES: &[&str] = &["control", "telemetry", "content"];
pub const DASHBOARD_WIDGET_SIZES: &[&str] = &["1x1", "2x1", "1x2", "2x2", "4x1"];
pub const DASHBOARD_REFRESH_MODES: &[&str] = &["push", "poll", "manual"];
pub const TRAY_ITEM_KINDS: &[&str] = &["status", "toggle", "action"];
pub const NATIVE_BINDINGS: &[&str] = &[
    "dpapi:campus-auth",
    "helper:network",
    "helper:hosts",
    "helper:autostart",
    "registry:startup",
    "sidecar:yt-dlp",
    "sidecar:ncmdump",
    "sidecar:openlist",
    "sidecar:ffmpeg",
    "sidecar:pandoc",
    "mail:imap-smtp",
    "sidecar:translucenttb",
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
    #[serde(default)]
    pub group: Option<String>,
}

/// One `dashboardWidgets[]` entry (PLUGIN_SPEC v1.3 / Phase 1.7).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct DashboardWidgetSpec {
    pub id: String,
    pub title: String,
    pub description: String,
    pub entry: String,
    pub surface: String,
    pub supported_sizes: Vec<String>,
    pub default_size: String,
    pub default_visible: bool,
    pub order: Option<i32>,
    pub refresh_mode: String,
    pub refresh_interval_ms: Option<u64>,
    pub actions: Vec<String>,
}

impl Default for DashboardWidgetSpec {
    fn default() -> Self {
        Self {
            id: String::new(),
            title: String::new(),
            description: String::new(),
            entry: String::new(),
            surface: String::new(),
            supported_sizes: Vec::new(),
            default_size: String::new(),
            default_visible: false,
            order: None,
            refresh_mode: String::new(),
            refresh_interval_ms: None,
            actions: Vec::new(),
        }
    }
}

impl DashboardWidgetSpec {
    /// Canvas key of this widget: `<pluginId>:<widgetId>`.
    pub fn global_key(&self, plugin_id: &str) -> String {
        widget_global_key(plugin_id, &self.id)
    }
}

/// Global key shared by host layout entries (`DashboardCardLayout.key`) and manifests.
pub fn widget_global_key(plugin_id: &str, widget_id: &str) -> String {
    format!("{plugin_id}:{widget_id}")
}

/// One `trayItems[]` entry (PLUGIN_SPEC v1.4 / Phase 1.8).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct TrayItemSpec {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub action_id: Option<String>,
    pub default_visible: Option<bool>,
    pub order: Option<i32>,
}

impl Default for TrayItemSpec {
    fn default() -> Self {
        Self {
            id: String::new(),
            label: String::new(),
            kind: String::new(),
            action_id: None,
            default_visible: None,
            order: None,
        }
    }
}

impl TrayItemSpec {
    /// Global key of this tray item: `<pluginId>:<itemId>`.
    pub fn global_key(&self, plugin_id: &str) -> String {
        tray_item_global_key(plugin_id, &self.id)
    }
}

/// Global key shared by `AppConfig.trayMenu.hidden/order` and manifest `trayItems[]` ids.
pub fn tray_item_global_key(plugin_id: &str, item_id: &str) -> String {
    format!("{plugin_id}:{item_id}")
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
    pub capability_scope: Option<String>,
    #[serde(default)]
    pub native_bindings: Vec<String>,
    #[serde(default)]
    pub keywords: Option<Vec<String>>,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub host_api: Vec<String>,
    #[serde(default)]
    pub allowed_hosts: Vec<String>,
    #[serde(default)]
    pub executable: Option<String>,
    #[serde(default)]
    pub dashboard_widgets: Vec<DashboardWidgetSpec>,
    #[serde(default)]
    pub tray_items: Vec<TrayItemSpec>,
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
    pub origin: PluginOrigin,
    pub capability_scope: String,
    pub native_bindings: Vec<String>,
    pub keywords: Vec<String>,
    pub dashboard_widgets: Vec<DashboardWidgetSpec>,
    pub tray_items: Vec<TrayItemSpec>,
    pub policy_blocked: bool,
    pub policy_errors: Vec<String>,
    /// Phase 2D-1: SHA-256 of the physical manifest.json for local plugins.
    pub manifest_sha256: Option<String>,
    /// Phase 2D-1: local plugin without a matching persisted grant; privileged host
    /// calls are rejected until the user re-approves the manifest.
    pub reauth_required: bool,
}

/// Where a plugin was discovered. `origin` is hard physical directory metadata assigned by
/// the scanner from the root it was read from — never read from, or trusted from, a manifest.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PluginOrigin {
    Builtin,
    Local,
}

impl PluginOrigin {
    pub fn as_str(&self) -> &'static str {
        match self {
            PluginOrigin::Builtin => "builtin",
            PluginOrigin::Local => "local",
        }
    }
}

/// Result of a `PluginPolicy` evaluation for one scanned plugin.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct PolicyDecision {
    pub allowed: bool,
    pub errors: Vec<String>,
}

/// A trust policy evaluated after manifest validation. It can block an otherwise valid
/// manifest through `PluginView.policy_blocked` / `policy_errors`.
pub trait PluginPolicy: Send + Sync {
    fn name(&self) -> &'static str;
    fn evaluate(&self, plugin: &PluginView) -> PolicyDecision;
}

/// Default personal trust mode: every plugin is allowed, builtin or local, native or sandbox.
pub struct PermissivePersonalPolicy;

impl PluginPolicy for PermissivePersonalPolicy {
    fn name(&self) -> &'static str {
        "PermissivePersonalPolicy"
    }

    fn evaluate(&self, _plugin: &PluginView) -> PolicyDecision {
        PolicyDecision {
            allowed: true,
            errors: Vec::new(),
        }
    }
}

/// Strict sandbox mode: local plugins may not request native capability; builtin plugins
/// remain trusted and local sandbox plugins stay allowed.
pub struct StrictSandboxPolicy;

impl PluginPolicy for StrictSandboxPolicy {
    fn name(&self) -> &'static str {
        "StrictSandboxPolicy"
    }

    fn evaluate(&self, plugin: &PluginView) -> PolicyDecision {
        if plugin.origin == PluginOrigin::Local
            && (plugin.capability_scope == "native" || !plugin.native_bindings.is_empty())
        {
            PolicyDecision {
                allowed: false,
                errors: vec![format!(
                    "StrictSandboxPolicy: local plugin {} cannot use native capabilities (capabilityScope={}, nativeBindings={:?})",
                    plugin.id, plugin.capability_scope, plugin.native_bindings
                )],
            }
        } else {
            PolicyDecision {
                allowed: true,
                errors: Vec::new(),
            }
        }
    }
}

/// Resolve the configured trust mode. `"strict"` → StrictSandboxPolicy; `"permissive"`
/// (the default) and any unknown value → PermissivePersonalPolicy.
pub fn policy_for_mode(mode: &str) -> Box<dyn PluginPolicy> {
    if mode == "strict" {
        Box::new(StrictSandboxPolicy)
    } else {
        Box::new(PermissivePersonalPolicy)
    }
}

/// Apply a policy in place. The decision is never dropped: `policy_errors` receives the
/// full error list and `policy_blocked` mirrors `!allowed`.
pub fn apply_policy(policy: &dyn PluginPolicy, plugin: &mut PluginView) {
    let decision = policy.evaluate(plugin);
    plugin.policy_errors = decision.errors;
    plugin.policy_blocked = !decision.allowed;
}

/// Effective sidebar group for a sidebar block: omitted group (or no sidebar) → `extra`.
pub fn effective_sidebar_group(side: Option<&PluginSidebar>) -> &str {
    side.and_then(|s| s.group.as_deref()).unwrap_or("extra")
}

pub fn is_safe_relative(rel: &str) -> bool {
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

fn valid_widget_action(action: &str) -> bool {
    !action.is_empty()
        && action
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Validate the PLUGIN_SPEC v1.3 `dashboardWidgets[]` block. Every manifest with a
/// front-end `entry` must co-design 1..=2 dashboard widgets for the Bento workspace.
fn validate_dashboard_widgets(manifest: &PluginManifest, errors: &mut Vec<String>) {
    let count = manifest.dashboard_widgets.len();
    if !manifest.entry.is_empty() && !(1..=2).contains(&count) {
        errors.push("dashboardWidgets must contain 1..=2 item(s)".into());
    }

    let mut seen_ids = std::collections::HashSet::new();
    for (index, widget) in manifest.dashboard_widgets.iter().enumerate() {
        let at = format!("dashboardWidgets[{index}]");
        let id_valid = !widget.id.is_empty()
            && widget
                .id
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
        if !id_valid {
            errors.push(format!("{at}.id must be non-empty lowercase a-z0-9-"));
        } else if !seen_ids.insert(widget.id.as_str()) {
            errors.push(format!("duplicate dashboardWidgets id: {}", widget.id));
        }
        if widget.title.trim().is_empty() {
            errors.push(format!("{at}.title is required"));
        }
        if widget.description.trim().is_empty() {
            errors.push(format!("{at}.description is required"));
        }
        if !is_safe_relative(&widget.entry) {
            errors.push("widget.entry must be a safe relative path without traversal".into());
        }
        if !DASHBOARD_WIDGET_SURFACES.contains(&widget.surface.as_str()) {
            errors.push(format!(
                "invalid dashboardWidgets surface: {}",
                widget.surface
            ));
        }
        if widget.supported_sizes.is_empty() {
            errors.push("supportedSizes must be non-empty".into());
        }
        let mut seen_sizes = std::collections::HashSet::new();
        for size in &widget.supported_sizes {
            if !DASHBOARD_WIDGET_SIZES.contains(&size.as_str()) {
                errors.push(format!("invalid dashboardWidget size: {size}"));
            } else if !seen_sizes.insert(size.as_str()) {
                errors.push(format!("duplicate supportedSizes: {size}"));
            }
        }
        if !DASHBOARD_WIDGET_SIZES.contains(&widget.default_size.as_str())
            || !widget.supported_sizes.contains(&widget.default_size)
        {
            errors.push("defaultSize must be in supportedSizes".into());
        }
        if !DASHBOARD_REFRESH_MODES.contains(&widget.refresh_mode.as_str()) {
            errors.push(format!(
                "invalid dashboardWidgets refreshMode: {}",
                widget.refresh_mode
            ));
        }
        if widget.refresh_mode == "poll" {
            if widget.refresh_interval_ms.is_none_or(|ms| ms < 2000) {
                errors.push("refreshIntervalMs must be >= 2000 when refreshMode is poll".into());
            }
        } else if widget.refresh_interval_ms.is_some_and(|ms| ms < 2000) {
            errors.push("refreshIntervalMs must be >= 2000".into());
        }
        let mut seen_actions = std::collections::HashSet::new();
        for action in &widget.actions {
            if !valid_widget_action(action) {
                errors.push(format!("invalid dashboardWidget action: {action}"));
            } else if !seen_actions.insert(action.as_str()) {
                errors.push(format!("duplicate dashboardWidget action: {action}"));
            }
        }
    }
}

fn valid_tray_item_ident(value: &str) -> bool {
    !value.is_empty()
        && value
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Validate the PLUGIN_SPEC v1.4 `trayItems[]` block. Zero items is allowed (a plugin
/// need not contribute to the tray); more than two is rejected. Fail closed.
fn validate_tray_items(manifest: &PluginManifest, errors: &mut Vec<String>) {
    if manifest.tray_items.len() > 2 {
        errors.push("trayItems must contain at most 2 item(s)".into());
    }
    let mut seen_ids = std::collections::HashSet::new();
    for (index, item) in manifest.tray_items.iter().enumerate() {
        let at = format!("trayItems[{index}]");
        if !valid_tray_item_ident(&item.id) {
            errors.push(format!("{at}.id must be non-empty lowercase a-z0-9-"));
        } else if !seen_ids.insert(item.id.as_str()) {
            errors.push(format!("duplicate trayItems id: {}", item.id));
        }
        if item.label.trim().is_empty() {
            errors.push(format!("{at}.label is required"));
        } else if item.label.chars().count() > 32 {
            errors.push(format!("{at}.label must be at most 32 characters"));
        }
        if !TRAY_ITEM_KINDS.contains(&item.kind.as_str()) {
            errors.push(format!("invalid trayItems kind: {}", item.kind));
        }
        if (item.kind == "toggle" || item.kind == "action") && item.action_id.is_none() {
            errors.push("trayItems actionId is required for kind toggle/action".into());
        }
        if let Some(action_id) = item.action_id.as_deref() {
            if !valid_tray_item_ident(action_id) {
                errors.push(format!("{at}.actionId must be lowercase a-z0-9-"));
            }
        }
    }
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
        if let Some(group) = side.group.as_deref() {
            if PROTECTED_SIDEBAR_GROUPS.contains(&group) {
                e.push(format!("protected sidebar.group: {group}"));
            } else if !SIDEBAR_GROUPS.contains(&group) {
                e.push(format!("invalid sidebar.group: {group}"));
            }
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
    let capability_scope = manifest.capability_scope.as_deref().unwrap_or("sandbox");
    if let Some(scope) = manifest.capability_scope.as_deref() {
        if !CAPABILITY_SCOPES.contains(&scope) {
            e.push(format!("invalid capabilityScope: {scope}"));
        }
    }
    match capability_scope {
        "native" => {
            if manifest.native_bindings.is_empty() {
                e.push("capabilityScope native requires non-empty nativeBindings".into());
            } else {
                let mut seen_bindings = std::collections::HashSet::new();
                for binding in &manifest.native_bindings {
                    if !NATIVE_BINDINGS.contains(&binding.as_str()) {
                        e.push(format!("unknown nativeBinding: {binding}"));
                    } else if !seen_bindings.insert(binding.as_str()) {
                        e.push(format!("duplicate nativeBinding: {binding}"));
                    }
                }
            }
        }
        "sandbox" => {
            if !manifest.native_bindings.is_empty() {
                e.push("nativeBindings are forbidden for capabilityScope sandbox".into());
            }
        }
        _ => {}
    }
    if let Some(keywords) = &manifest.keywords {
        if keywords.is_empty() {
            e.push("keywords must not be empty".into());
        }
        if keywords.len() > 24 {
            e.push(format!(
                "keywords must have at most 24 entries (got {})",
                keywords.len()
            ));
        }
        let mut seen_keywords = std::collections::HashSet::new();
        for keyword in keywords {
            if keyword.trim().is_empty() {
                e.push("keywords entries must not be blank".into());
            }
            if keyword.chars().any(|c| c.is_control()) {
                e.push(format!(
                    "keywords entry must not contain control characters: {keyword:?}"
                ));
            }
            if keyword.chars().count() > 32 {
                e.push(format!(
                    "keywords entry is longer than 32 characters: {keyword}"
                ));
            }
            if !seen_keywords.insert(keyword.to_lowercase()) {
                e.push(format!("duplicate keywords entry: {keyword}"));
            }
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
    validate_dashboard_widgets(manifest, &mut e);
    validate_tray_items(manifest, &mut e);
    e
}

/// Backwards-compatible builtin scan: same as `scan_plugins_with_origin(root, PluginOrigin::Builtin)`.
pub fn scan_plugins(root: &Path) -> Vec<PluginView> {
    scan_plugins_with_origin(root, PluginOrigin::Builtin)
}

/// Scan `root` and mark every row (success and parse-error alike) with the hard physical
/// directory metadata `origin`. `origin` is never read from the manifest.
pub fn scan_plugins_with_origin(root: &Path, origin: PluginOrigin) -> Vec<PluginView> {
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
                    origin,
                    capability_scope: m
                        .capability_scope
                        .as_deref()
                        .unwrap_or("sandbox")
                        .to_string(),
                    native_bindings: m.native_bindings.clone(),
                    keywords: m.keywords.clone().unwrap_or_default(),
                    dashboard_widgets: m.dashboard_widgets.clone(),
                    tray_items: m.tray_items.clone(),
                    policy_blocked: false,
                    policy_errors: vec![],
                    manifest_sha256: None,
                    reauth_required: false,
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
                origin,
                capability_scope: "sandbox".into(),
                native_bindings: vec![],
                keywords: vec![],
                dashboard_widgets: vec![],
                tray_items: vec![],
                policy_blocked: false,
                policy_errors: vec![],
                manifest_sha256: None,
                reauth_required: false,
            }),
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// Scan and immediately evaluate a `PluginPolicy` against every row.
pub fn scan_plugins_with_policy(
    root: &Path,
    origin: PluginOrigin,
    policy: &dyn PluginPolicy,
) -> Vec<PluginView> {
    let mut out = scan_plugins_with_origin(root, origin);
    for plugin in &mut out {
        apply_policy(policy, plugin);
    }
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

/// Root of user-installed local plugins: `USEFUL_TOOL_PLUGINS_LOCAL_DIR` or `<dataDir>/plugins`.
pub fn local_plugins_root() -> PathBuf {
    if let Some(custom) = std::env::var_os("USEFUL_TOOL_PLUGINS_LOCAL_DIR") {
        return PathBuf::from(custom);
    }
    crate::app_state::default_data_dir().join("plugins")
}

#[tauri::command]
pub fn plugins_list(
    state: tauri::State<'_, crate::app_state::AppState>,
    root: Option<String>,
) -> Vec<PluginView> {
    let mode = state.snapshot().config.plugin_trust_mode;
    if let Some(root) = root {
        let policy = policy_for_mode(&mode);
        return scan_plugins_with_policy(
            &PathBuf::from(root),
            PluginOrigin::Builtin,
            policy.as_ref(),
        );
    }
    let snapshot = state.snapshot();
    plugins_list_with_roots_and_grants(
        &default_plugins_root(),
        &state.data_dir.join("plugins"),
        &mode,
        &snapshot.config.plugin_grants,
    )
}

/// Scan both physical roots, stamp their origin from the directory, then evaluate the
/// configured trust policy so blocked rows are never silently allowed.
pub fn plugins_list_with_roots(
    builtin_root: &Path,
    local_root: &Path,
    trust_mode: &str,
) -> Vec<PluginView> {
    plugins_list_with_roots_and_grants(
        builtin_root,
        local_root,
        trust_mode,
        &std::collections::HashMap::new(),
    )
}

/// Phase 2D-1: scan both roots and bind local plugin trust to persisted manifest
/// grants. A missing or mismatched grant marks the plugin `reauthRequired`; host
/// capabilities fail closed until the user re-approves it.
pub fn plugins_list_with_roots_and_grants(
    builtin_root: &Path,
    local_root: &Path,
    trust_mode: &str,
    grants: &std::collections::HashMap<String, crate::app_state::PluginGrant>,
) -> Vec<PluginView> {
    let policy = policy_for_mode(trust_mode);
    let mut list = scan_plugins_with_policy(builtin_root, PluginOrigin::Builtin, policy.as_ref());
    if local_root.is_dir() {
        let mut local = scan_plugins_with_policy(local_root, PluginOrigin::Local, policy.as_ref());
        for plugin in &mut local {
            let manifest_path = Path::new(&plugin.dir).join(MANIFEST_FILE);
            let actual = std::fs::read(&manifest_path)
                .ok()
                .map(|bytes| crate::components::sha256_hex(&bytes));
            plugin.manifest_sha256 = actual.clone();
            plugin.reauth_required = match (&actual, grants.get(&plugin.id)) {
                (Some(actual), Some(grant)) => !actual.eq_ignore_ascii_case(&grant.manifest_sha256),
                _ => true,
            };
        }
        list.extend(local);
    }
    list.sort_by(|a, b| a.id.cmp(&b.id));
    list
}

#[tauri::command]
pub fn plugin_validate_json(raw: String) -> Result<PluginManifest, String> {
    serde_json::from_str::<PluginManifest>(&raw).map_err(|e| format!("invalid manifest.json: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_state::AppConfig;

    #[test]
    fn builtin_manifests_are_all_valid() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins-builtin");
        let list = scan_plugins(&root);
        assert_eq!(list.len(), 11, "expected 11 builtin plugins: {list:?}");
        for p in &list {
            assert!(p.valid, "{} -> {:?}", p.id, p.errors);
            assert_eq!(p.origin, PluginOrigin::Builtin, "{}", p.id);
            assert_eq!(
                p.sidebar.as_ref().and_then(|s| s.default_pinned),
                Some(true),
                "{} must opt into sidebar.defaultPinned",
                p.id
            );
            assert!(!p.keywords.is_empty(), "{} needs search keywords", p.id);
            assert!(
                (1..=2).contains(&p.dashboard_widgets.len()),
                "{} must declare 1..=2 dashboardWidgets",
                p.id
            );
            assert!(!p.policy_blocked);
            assert!(p.policy_errors.is_empty());
            assert!(p.allowed_hosts.is_empty());
        }
        let expected: [(&str, &str, i32, &str, &[&str]); 11] = [
            (
                "useful.campus-auth",
                "network",
                10,
                "native",
                &["dpapi:campus-auth", "helper:network"],
            ),
            (
                "useful.network-tools",
                "network",
                20,
                "native",
                &["helper:network", "helper:hosts"],
            ),
            (
                "useful.video-downloader",
                "media",
                10,
                "native",
                &["sidecar:yt-dlp"],
            ),
            (
                "useful.ncm-unlock",
                "media",
                20,
                "native",
                &["sidecar:ncmdump"],
            ),
            (
                "useful.cloud-drive",
                "files",
                10,
                "native",
                &["sidecar:openlist"],
            ),
            (
                "useful.file-converter",
                "files",
                20,
                "native",
                &["sidecar:ffmpeg", "sidecar:pandoc"],
            ),
            ("useful.bookmarks", "files", 30, "sandbox", &[]),
            (
                "useful.startup-manager",
                "system",
                10,
                "native",
                &["registry:startup", "helper:autostart"],
            ),
            ("useful.hash-check", "extra", 10, "sandbox", &[]),
            ("useful.lan-share", "extra", 20, "sandbox", &[]),
            ("useful.qr-kit", "extra", 30, "sandbox", &[]),
        ];
        for (id, group, order, scope, bindings) in expected {
            let p = list
                .iter()
                .find(|p| p.id == id)
                .unwrap_or_else(|| panic!("missing builtin: {id}"));
            assert_eq!(
                p.sidebar.as_ref().and_then(|s| s.group.as_deref()),
                Some(group),
                "{id} group"
            );
            assert_eq!(p.sidebar.as_ref().and_then(|s| s.order), Some(order));
            assert_eq!(p.capability_scope, scope, "{id} scope");
            assert_eq!(
                p.native_bindings,
                bindings
                    .iter()
                    .map(|b| (*b).to_string())
                    .collect::<Vec<_>>(),
                "{id} bindings"
            );
        }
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
            capability_scope: None,
            native_bindings: vec![],
            keywords: None,
            permissions: vec!["root.all".into()],
            host_api: vec!["nope".into()],
            allowed_hosts: vec![],
            executable: None,
            dashboard_widgets: vec![valid_widget()],
            tray_items: vec![],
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

    fn valid_widget() -> DashboardWidgetSpec {
        DashboardWidgetSpec {
            id: "test-widget".into(),
            title: "Test Widget".into(),
            description: "A widget used by the plugin validator tests.".into(),
            entry: "widgets/test-widget.html".into(),
            surface: "control".into(),
            supported_sizes: vec!["1x1".into(), "2x1".into()],
            default_size: "1x1".into(),
            default_visible: false,
            order: Some(10),
            refresh_mode: "manual".into(),
            refresh_interval_ms: None,
            actions: vec!["do-thing".into()],
        }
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
            capability_scope: None,
            native_bindings: vec![],
            keywords: None,
            permissions: permissions.iter().map(|p| (*p).to_string()).collect(),
            host_api: vec![],
            allowed_hosts: allowed_hosts.iter().map(|h| (*h).to_string()).collect(),
            executable: None,
            dashboard_widgets: vec![valid_widget()],
            tray_items: vec![],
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
        assert_eq!(PERMISSIONS.len(), 17);
        assert!(PERMISSIONS.contains(&"theme.tokens"));
        assert!(PERMISSIONS.contains(&"process.exec"));
    }

    #[test]
    fn host_api_accepts_ui_toast_and_keeps_old_manifests_compatible() {
        assert!(HOST_API.contains(&"ui.toast"));
        let dir = temp_plugin_dir("ui-toast-optional");
        let mut m = manifest_with(&[], &[]);
        m.host_api = vec!["ui.toast".into()];
        assert!(validate_manifest(&m, &dir).is_empty());
        m.host_api.clear();
        assert!(validate_manifest(&m, &dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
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

    fn manifest_with_sidebar_group(group: Option<&str>) -> PluginManifest {
        let mut m = manifest_with(&[], &[]);
        m.sidebar = Some(PluginSidebar {
            label: "Test".into(),
            icon: None,
            order: None,
            default_pinned: None,
            group: group.map(str::to_string),
        });
        m
    }

    fn manifest_with_capability(scope: Option<&str>, bindings: &[&str]) -> PluginManifest {
        let mut m = manifest_with(&[], &[]);
        m.capability_scope = scope.map(str::to_string);
        m.native_bindings = bindings.iter().map(|b| (*b).to_string()).collect();
        m
    }

    fn manifest_with_keywords(keywords: Option<Vec<String>>) -> PluginManifest {
        let mut m = manifest_with(&[], &[]);
        m.keywords = keywords;
        m
    }

    fn write_manifest(dir: &Path, manifest: &PluginManifest) {
        std::fs::write(
            dir.join(MANIFEST_FILE),
            serde_json::to_string_pretty(manifest).unwrap(),
        )
        .unwrap();
    }

    fn temp_plugins_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "useful-tool-plugins-scan-test-{}-{tag}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn plugin_dir_in(root: &Path, name: &str) -> PathBuf {
        let dir = root.join(name);
        std::fs::create_dir_all(dir.join("ui")).unwrap();
        std::fs::write(dir.join("ui").join("index.html"), "<html></html>").unwrap();
        dir
    }

    fn policy_view(
        origin: PluginOrigin,
        capability_scope: &str,
        native_bindings: &[&str],
    ) -> PluginView {
        PluginView {
            id: "useful.policy-test".into(),
            name: "Policy Test".into(),
            version: "1.0.0".into(),
            description: "test".into(),
            entry: "ui/index.html".into(),
            permissions: vec![],
            host_api: vec![],
            sidebar: None,
            allowed_hosts: vec![],
            enabled: true,
            valid: true,
            errors: vec![],
            dir: ".".into(),
            origin,
            capability_scope: capability_scope.into(),
            native_bindings: native_bindings.iter().map(|b| (*b).to_string()).collect(),
            keywords: vec![],
            dashboard_widgets: vec![valid_widget()],
            tray_items: vec![],
            policy_blocked: false,
            policy_errors: vec![],
            manifest_sha256: None,
            reauth_required: false,
        }
    }

    #[test]
    fn sidebar_group_accepts_five_business_groups_and_defaults_to_extra() {
        let dir = temp_plugin_dir("sidebar-group-ok");
        for group in SIDEBAR_GROUPS {
            let m = manifest_with_sidebar_group(Some(group));
            let errs = validate_manifest(&m, &dir);
            assert!(errs.is_empty(), "{group} -> {errs:?}");
            assert_eq!(effective_sidebar_group(m.sidebar.as_ref()), *group);
        }
        let m = manifest_with_sidebar_group(None);
        assert!(validate_manifest(&m, &dir).is_empty());
        assert_eq!(effective_sidebar_group(m.sidebar.as_ref()), "extra");
        assert_eq!(effective_sidebar_group(None), "extra");
        assert_eq!(SIDEBAR_GROUPS.len(), 5);
        assert_eq!(PROTECTED_SIDEBAR_GROUPS, &["workspace", "platform"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sidebar_group_rejects_protected_and_unknown_groups() {
        let dir = temp_plugin_dir("sidebar-group-bad");
        for group in PROTECTED_SIDEBAR_GROUPS {
            let m = manifest_with_sidebar_group(Some(group));
            let errs = validate_manifest(&m, &dir);
            assert!(
                errs.iter()
                    .any(|e| e.contains("protected sidebar.group") && e.contains(group)),
                "{group}: {errs:?}"
            );
        }
        let errs = validate_manifest(&manifest_with_sidebar_group(Some("marketing")), &dir);
        assert!(
            errs.iter().any(|e| e == "invalid sidebar.group: marketing"),
            "{errs:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn capability_scope_defaults_to_sandbox_and_forbids_native_bindings() {
        let dir = temp_plugin_dir("capability-sandbox");
        let plain = manifest_with(&[], &[]);
        assert_eq!(plain.capability_scope, None);
        assert!(validate_manifest(&plain, &dir).is_empty());
        assert_eq!(CAPABILITY_SCOPES, &["sandbox", "native"]);

        for scope in [None, Some("sandbox")] {
            let m = manifest_with_capability(scope, &["helper:network"]);
            let errs = validate_manifest(&m, &dir);
            assert!(
                errs.iter()
                    .any(|e| e == "nativeBindings are forbidden for capabilityScope sandbox"),
                "{scope:?}: {errs:?}"
            );
        }
        let explicit = manifest_with_capability(Some("sandbox"), &[]);
        assert!(validate_manifest(&explicit, &dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn capability_scope_native_requires_whitelisted_unique_nonempty_bindings() {
        let dir = temp_plugin_dir("capability-native");
        let empty = manifest_with_capability(Some("native"), &[]);
        let errs = validate_manifest(&empty, &dir);
        assert!(
            errs.iter()
                .any(|e| e == "capabilityScope native requires non-empty nativeBindings"),
            "{errs:?}"
        );

        let valid = manifest_with_capability(Some("native"), &["helper:network", "sidecar:yt-dlp"]);
        assert!(validate_manifest(&valid, &dir).is_empty());
        for binding in NATIVE_BINDINGS.iter().copied() {
            let m = manifest_with_capability(Some("native"), &[binding]);
            let errs = validate_manifest(&m, &dir);
            assert!(errs.is_empty(), "{binding}: {errs:?}");
        }
        assert_eq!(NATIVE_BINDINGS.len(), 12);

        let unknown = manifest_with_capability(Some("native"), &["helper:network", "magic:portal"]);
        assert!(validate_manifest(&unknown, &dir)
            .iter()
            .any(|e| e == "unknown nativeBinding: magic:portal"));
        let duplicate =
            manifest_with_capability(Some("native"), &["helper:network", "helper:network"]);
        assert!(validate_manifest(&duplicate, &dir)
            .iter()
            .any(|e| e.contains("duplicate nativeBinding")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_capability_scope_value_is_rejected() {
        let dir = temp_plugin_dir("capability-invalid");
        let m = manifest_with_capability(Some("godmode"), &[]);
        let errs = validate_manifest(&m, &dir);
        assert!(
            errs.iter().any(|e| e == "invalid capabilityScope: godmode"),
            "{errs:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn keywords_none_and_clean_lists_are_accepted() {
        let dir = temp_plugin_dir("keywords-ok");
        assert!(validate_manifest(&manifest_with(&[], &[]), &dir).is_empty());
        let clean = manifest_with_keywords(Some(vec!["哈希".into(), "md5".into(), "SHA1".into()]));
        assert!(validate_manifest(&clean, &dir).is_empty());
        let maxed =
            manifest_with_keywords(Some((0..24).map(|i| format!("keyword-{i:02}")).collect()));
        assert!(validate_manifest(&maxed, &dir).is_empty());
        let boundary = manifest_with_keywords(Some(vec!["x".repeat(32)]));
        assert!(validate_manifest(&boundary, &dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn keywords_validation_rejects_bad_lists() {
        let dir = temp_plugin_dir("keywords-bad");
        let empty = manifest_with_keywords(Some(vec![]));
        assert!(validate_manifest(&empty, &dir)
            .iter()
            .any(|e| e.contains("keywords")));

        let too_many =
            manifest_with_keywords(Some((0..25).map(|i| format!("keyword-{i:02}")).collect()));
        assert!(validate_manifest(&too_many, &dir)
            .iter()
            .any(|e| e.contains("keywords")));

        for keyword in ["   ".to_string(), "line\nbreak".to_string(), "x".repeat(33)] {
            let m = manifest_with_keywords(Some(vec![keyword.clone()]));
            let errs = validate_manifest(&m, &dir);
            assert!(
                errs.iter().any(|e| e.contains("keywords")),
                "{keyword:?}: {errs:?}"
            );
        }
        let duplicate = manifest_with_keywords(Some(vec!["Hash".into(), "hash".into()]));
        assert!(
            validate_manifest(&duplicate, &dir)
                .iter()
                .any(|e| e.contains("keywords") && e.contains("duplicate")),
            "case-insensitive duplicate keywords must fail"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn permissive_personal_policy_allows_local_native_plugin() {
        let policy = PermissivePersonalPolicy;
        assert_eq!(policy.name(), "PermissivePersonalPolicy");
        let mut plugin = policy_view(PluginOrigin::Local, "native", &["helper:network"]);
        let decision = policy.evaluate(&plugin);
        assert!(decision.allowed);
        assert!(decision.errors.is_empty());
        apply_policy(&policy, &mut plugin);
        assert!(!plugin.policy_blocked);
        assert!(plugin.policy_errors.is_empty());
    }

    #[test]
    fn strict_sandbox_policy_blocks_local_native_but_allows_builtin_native_and_local_sandbox() {
        let policy = StrictSandboxPolicy;
        let mut local_native = policy_view(PluginOrigin::Local, "native", &["helper:network"]);
        let decision = policy.evaluate(&local_native);
        assert!(!decision.allowed);
        assert!(!decision.errors.is_empty());
        assert!(decision
            .errors
            .iter()
            .any(|e| e.contains("StrictSandboxPolicy")));
        apply_policy(&policy, &mut local_native);
        assert!(local_native.policy_blocked);
        assert_eq!(local_native.policy_errors, decision.errors);

        for allowed in [
            policy_view(PluginOrigin::Builtin, "native", &["sidecar:yt-dlp"]),
            policy_view(PluginOrigin::Local, "sandbox", &[]),
        ] {
            let d = policy.evaluate(&allowed);
            assert!(d.allowed, "{:?}", allowed.native_bindings);
            assert!(d.errors.is_empty());
        }
        assert!(
            !policy
                .evaluate(&policy_view(
                    PluginOrigin::Local,
                    "sandbox",
                    &["helper:network"]
                ))
                .allowed
        );
        assert!(
            !policy
                .evaluate(&policy_view(PluginOrigin::Local, "native", &[]))
                .allowed
        );
    }

    #[test]
    fn policy_for_mode_resolves_strict_permissive_and_unknown_default() {
        assert_eq!(policy_for_mode("strict").name(), "StrictSandboxPolicy");
        assert_eq!(
            policy_for_mode("permissive").name(),
            "PermissivePersonalPolicy"
        );
        assert_eq!(
            policy_for_mode("anything-else").name(),
            "PermissivePersonalPolicy"
        );
        let local_native = policy_view(PluginOrigin::Local, "native", &[]);
        assert!(!policy_for_mode("strict").evaluate(&local_native).allowed);
        assert!(
            policy_for_mode("permissive")
                .evaluate(&local_native)
                .allowed
        );
    }

    #[test]
    fn scan_plugins_with_origin_marks_builtin_and_local_rows() {
        assert_eq!(PluginOrigin::Builtin.as_str(), "builtin");
        assert_eq!(PluginOrigin::Local.as_str(), "local");
        let builtin_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins-builtin");
        let builtin_list = scan_plugins_with_origin(&builtin_root, PluginOrigin::Builtin);
        assert_eq!(builtin_list.len(), 11);
        assert!(builtin_list
            .iter()
            .all(|p| p.origin == PluginOrigin::Builtin));
        assert!(scan_plugins(&builtin_root)
            .iter()
            .all(|p| p.origin == PluginOrigin::Builtin));

        let root = temp_plugins_root("origin-local");
        let dir = plugin_dir_in(&root, "local-plugin");
        write_manifest(&dir, &manifest_with(&[], &[]));
        let local = scan_plugins_with_origin(&root, PluginOrigin::Local);
        assert_eq!(local.len(), 1);
        assert_eq!(local[0].origin, PluginOrigin::Local);
        assert!(local[0].valid, "{:?}", local[0].errors);
        assert_eq!(local[0].capability_scope, "sandbox");
        assert!(local[0].native_bindings.is_empty());
        assert!(local[0].keywords.is_empty());
        assert!(!local[0].policy_blocked);
        assert!(local[0].policy_errors.is_empty());
        let as_builtin = scan_plugins_with_origin(&root, PluginOrigin::Builtin);
        assert_eq!(as_builtin[0].origin, PluginOrigin::Builtin);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_plugins_with_origin_marks_parse_error_rows() {
        let root = temp_plugins_root("origin-parse-error");
        let dir = plugin_dir_in(&root, "broken-plugin");
        std::fs::write(dir.join(MANIFEST_FILE), "{ not json").unwrap();
        let list = scan_plugins_with_origin(&root, PluginOrigin::Local);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].origin, PluginOrigin::Local);
        assert!(!list[0].valid);
        assert_eq!(list[0].capability_scope, "sandbox");
        assert!(list[0].native_bindings.is_empty());
        assert!(list[0].keywords.is_empty());
        assert!(!list[0].policy_blocked);
        assert!(list[0].policy_errors.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn scan_plugins_with_policy_applies_policy_to_each_row() {
        let root = temp_plugins_root("policy-scan");
        let dir = plugin_dir_in(&root, "policy-plugin");
        write_manifest(
            &dir,
            &manifest_with_capability(Some("native"), &["helper:network"]),
        );
        let blocked = scan_plugins_with_policy(&root, PluginOrigin::Local, &StrictSandboxPolicy);
        assert_eq!(blocked.len(), 1);
        assert!(blocked[0].valid);
        assert!(blocked[0].policy_blocked);
        assert!(!blocked[0].policy_errors.is_empty());
        let allowed =
            scan_plugins_with_policy(&root, PluginOrigin::Local, &PermissivePersonalPolicy);
        assert!(!allowed[0].policy_blocked);
        assert!(allowed[0].policy_errors.is_empty());

        let builtin_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins-builtin");
        let builtin =
            scan_plugins_with_policy(&builtin_root, PluginOrigin::Builtin, &StrictSandboxPolicy);
        assert_eq!(builtin.len(), 11);
        assert!(builtin.iter().all(|p| !p.policy_blocked));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn deserializes_v16_manifest_fields_in_camel_case() {
        let raw = r#"{
            "id": "useful.test-plugin",
            "name": "Test",
            "version": "1.0.0",
            "description": "test",
            "entry": "ui/index.html",
            "sidebar": { "label": "Test", "group": "network" },
            "capabilityScope": "native",
            "nativeBindings": ["helper:network"],
            "keywords": ["测试", "test"]
        }"#;
        let m: PluginManifest = serde_json::from_str(raw).unwrap();
        assert_eq!(m.sidebar.unwrap().group.as_deref(), Some("network"));
        assert_eq!(m.capability_scope.as_deref(), Some("native"));
        assert_eq!(m.native_bindings, vec!["helper:network".to_string()]);
        assert_eq!(
            m.keywords,
            Some(vec!["测试".to_string(), "test".to_string()])
        );
    }

    fn widget_manifest(widgets: Vec<DashboardWidgetSpec>) -> PluginManifest {
        let mut m = manifest_with(&[], &[]);
        m.dashboard_widgets = widgets;
        m
    }

    fn widget_with_id(id: &str) -> DashboardWidgetSpec {
        let mut w = valid_widget();
        w.id = id.into();
        w.entry = format!("widgets/{id}.html");
        w
    }

    #[test]
    fn dashboard_widgets_are_required_and_capped_at_two() {
        let dir = temp_plugin_dir("widgets-count");
        let empty = widget_manifest(vec![]);
        let errs = validate_manifest(&empty, &dir);
        assert!(
            errs.iter()
                .any(|e| e == "dashboardWidgets must contain 1..=2 item(s)"),
            "{errs:?}"
        );

        let two = widget_manifest(vec![valid_widget(), widget_with_id("test-widget-2")]);
        let errs = validate_manifest(&two, &dir);
        assert!(errs.is_empty(), "{errs:?}");

        let three = widget_manifest(vec![
            valid_widget(),
            widget_with_id("test-widget-2"),
            widget_with_id("test-widget-3"),
        ]);
        let errs = validate_manifest(&three, &dir);
        assert!(
            errs.iter()
                .any(|e| e == "dashboardWidgets must contain 1..=2 item(s)"),
            "{errs:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dashboard_widgets_reject_bad_ids_titles_and_descriptions() {
        let dir = temp_plugin_dir("widgets-fields");
        for id in ["", "Bad-Id", "bad_id", "bad id"] {
            let m = widget_manifest(vec![widget_with_id(id)]);
            let errs = validate_manifest(&m, &dir);
            assert!(
                errs.iter().any(|e| e.contains(".id must be")),
                "{id:?}: {errs:?}"
            );
        }
        let duplicate = widget_manifest(vec![valid_widget(), valid_widget()]);
        let errs = validate_manifest(&duplicate, &dir);
        assert!(
            errs.iter()
                .any(|e| e == "duplicate dashboardWidgets id: test-widget"),
            "{errs:?}"
        );

        let mut blank_title = valid_widget();
        blank_title.title = " ".into();
        let errs = validate_manifest(&widget_manifest(vec![blank_title]), &dir);
        assert!(errs
            .iter()
            .any(|e| e == "dashboardWidgets[0].title is required"));

        let mut blank_description = valid_widget();
        blank_description.description = "".into();
        let errs = validate_manifest(&widget_manifest(vec![blank_description]), &dir);
        assert!(errs
            .iter()
            .any(|e| e == "dashboardWidgets[0].description is required"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dashboard_widgets_reject_bad_sizes_and_default_size() {
        let dir = temp_plugin_dir("widgets-sizes");
        let mut empty_sizes = valid_widget();
        empty_sizes.supported_sizes.clear();
        let errs = validate_manifest(&widget_manifest(vec![empty_sizes]), &dir);
        assert!(errs.iter().any(|e| e == "supportedSizes must be non-empty"));

        let mut bad_size = valid_widget();
        bad_size.supported_sizes = vec!["1x1".into(), "3x3".into()];
        let errs = validate_manifest(&widget_manifest(vec![bad_size]), &dir);
        assert!(
            errs.iter()
                .any(|e| e == "invalid dashboardWidget size: 3x3"),
            "{errs:?}"
        );

        let mut duplicate = valid_widget();
        duplicate.supported_sizes = vec!["1x1".into(), "1x1".into()];
        let errs = validate_manifest(&widget_manifest(vec![duplicate]), &dir);
        assert!(
            errs.iter().any(|e| e == "duplicate supportedSizes: 1x1"),
            "{errs:?}"
        );

        let mut default_not_supported = valid_widget();
        default_not_supported.default_size = "2x2".into();
        let errs = validate_manifest(&widget_manifest(vec![default_not_supported]), &dir);
        assert!(
            errs.iter()
                .any(|e| e == "defaultSize must be in supportedSizes"),
            "{errs:?}"
        );

        let mut default_invalid = valid_widget();
        default_invalid.default_size = "3x3".into();
        let errs = validate_manifest(&widget_manifest(vec![default_invalid]), &dir);
        assert!(
            errs.iter()
                .any(|e| e == "defaultSize must be in supportedSizes"),
            "{errs:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dashboard_widgets_validate_surface_and_refresh_mode() {
        let dir = temp_plugin_dir("widgets-surface-refresh");
        for surface in DASHBOARD_WIDGET_SURFACES {
            let mut w = valid_widget();
            w.surface = (*surface).into();
            assert!(validate_manifest(&widget_manifest(vec![w]), &dir).is_empty());
        }
        let mut bad_surface = valid_widget();
        bad_surface.surface = "chart".into();
        let errs = validate_manifest(&widget_manifest(vec![bad_surface]), &dir);
        assert!(
            errs.iter()
                .any(|e| e == "invalid dashboardWidgets surface: chart"),
            "{errs:?}"
        );

        let mut bad_mode = valid_widget();
        bad_mode.refresh_mode = "auto".into();
        let errs = validate_manifest(&widget_manifest(vec![bad_mode]), &dir);
        assert!(
            errs.iter()
                .any(|e| e == "invalid dashboardWidgets refreshMode: auto"),
            "{errs:?}"
        );

        let mut poll_missing = valid_widget();
        poll_missing.refresh_mode = "poll".into();
        let errs = validate_manifest(&widget_manifest(vec![poll_missing.clone()]), &dir);
        assert!(
            errs.iter()
                .any(|e| e == "refreshIntervalMs must be >= 2000 when refreshMode is poll"),
            "{errs:?}"
        );
        poll_missing.refresh_interval_ms = Some(1999);
        let errs = validate_manifest(&widget_manifest(vec![poll_missing.clone()]), &dir);
        assert!(
            errs.iter()
                .any(|e| e == "refreshIntervalMs must be >= 2000 when refreshMode is poll"),
            "{errs:?}"
        );
        poll_missing.refresh_interval_ms = Some(2000);
        assert!(validate_manifest(&widget_manifest(vec![poll_missing]), &dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dashboard_widgets_validate_entry_and_actions() {
        let dir = temp_plugin_dir("widgets-entry-actions");
        for entry in [
            "../evil.html",
            "/abs.html",
            "C:\\abs.html",
            "widgets\\..\\x.html",
            "",
        ] {
            let mut w = valid_widget();
            w.entry = entry.into();
            let errs = validate_manifest(&widget_manifest(vec![w]), &dir);
            assert!(
                errs.iter()
                    .any(|e| e == "widget.entry must be a safe relative path without traversal"),
                "{entry:?}: {errs:?}"
            );
        }
        let mut no_actions = valid_widget();
        no_actions.actions.clear();
        assert!(validate_manifest(&widget_manifest(vec![no_actions]), &dir).is_empty());

        for action in ["Do Thing", "do_thing", "", "UPPER"] {
            let mut w = valid_widget();
            w.actions = vec![action.into()];
            let errs = validate_manifest(&widget_manifest(vec![w]), &dir);
            assert!(
                errs.iter()
                    .any(|e| e == &format!("invalid dashboardWidget action: {action}")),
                "{action:?}: {errs:?}"
            );
        }
        let mut duplicate = valid_widget();
        duplicate.actions = vec!["do-thing".into(), "do-thing".into()];
        let errs = validate_manifest(&widget_manifest(vec![duplicate]), &dir);
        assert!(
            errs.iter()
                .any(|e| e == "duplicate dashboardWidget action: do-thing"),
            "{errs:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn widget_global_key_and_widget_defaults() {
        assert_eq!(
            widget_global_key("useful.campus-auth", "campus-auth"),
            "useful.campus-auth:campus-auth"
        );
        let w = valid_widget();
        assert_eq!(
            w.global_key("useful.test-plugin"),
            "useful.test-plugin:test-widget"
        );
        let d = DashboardWidgetSpec::default();
        assert!(d.id.is_empty() && d.title.is_empty() && d.description.is_empty());
        assert!(d.entry.is_empty() && d.surface.is_empty());
        assert!(d.supported_sizes.is_empty() && d.default_size.is_empty());
        assert!(!d.default_visible && d.order.is_none());
        assert!(d.refresh_mode.is_empty() && d.refresh_interval_ms.is_none());
        assert!(d.actions.is_empty());
        assert_eq!(
            DASHBOARD_WIDGET_SURFACES,
            &["control", "telemetry", "content"]
        );
        assert_eq!(DASHBOARD_WIDGET_SIZES, &["1x1", "2x1", "1x2", "2x2", "4x1"]);
        assert_eq!(DASHBOARD_REFRESH_MODES, &["push", "poll", "manual"]);
    }

    #[test]
    fn builtin_dashboard_widgets_match_v13_spec() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins-builtin");
        let list = scan_plugins(&root);
        assert_eq!(list.len(), 11);
        let expected: [(
            &str,
            &str,
            &str,
            &str,
            &str,
            &[&str],
            &str,
            bool,
            i32,
            &str,
            Option<u64>,
            &[&str],
        ); 11] = [
            (
                "useful.campus-auth",
                "campus-auth",
                "校园网认证",
                "当前认证状态与心跳，一键重连或断开。",
                "control",
                &["1x1", "2x1"],
                "1x1",
                true,
                10,
                "poll",
                Some(5000),
                &["reconnect", "disconnect"],
            ),
            (
                "useful.network-tools",
                "network-tools",
                "网络快修与端口",
                "一键刷新 DNS、切换 Hosts 与端口占用概览。",
                "control",
                &["1x1", "2x1"],
                "1x1",
                false,
                30,
                "manual",
                None,
                &["flush-dns", "switch-hosts"],
            ),
            (
                "useful.video-downloader",
                "video-downloader",
                "快捷视频解析",
                "粘贴视频链接，快捷解析清晰度与字幕。",
                "content",
                &["2x1", "4x1"],
                "2x1",
                false,
                40,
                "manual",
                None,
                &["quick-parse"],
            ),
            (
                "useful.ncm-unlock",
                "ncm-unlock",
                "NCM 快捷解锁",
                "选择 .ncm 文件，快速解锁为通用音频。",
                "content",
                &["1x1", "2x1"],
                "1x1",
                false,
                50,
                "manual",
                None,
                &["pick-ncm"],
            ),
            (
                "useful.cloud-drive",
                "cloud-drive",
                "多网盘与 WebDAV",
                "网盘挂载状态与 WebDAV 服务快捷开关。",
                "control",
                &["1x1", "2x1"],
                "1x1",
                false,
                60,
                "manual",
                None,
                &["toggle-webdav"],
            ),
            (
                "useful.file-converter",
                "file-converter",
                "格式快转",
                "选择格式，调用 FFmpeg / Pandoc 快速转换。",
                "content",
                &["1x1", "2x1"],
                "1x1",
                false,
                70,
                "manual",
                None,
                &["pick-convert"],
            ),
            (
                "useful.bookmarks",
                "bookmarks",
                "常用书签 · 快捷启动",
                "最近书签快捷入口，点击直接打开。",
                "content",
                &["2x1", "2x2", "4x1"],
                "2x2",
                true,
                20,
                "manual",
                None,
                &["open-bookmark"],
            ),
            (
                "useful.startup-manager",
                "startup-manager",
                "开机项概览",
                "开机启动项数量与风险概览，一键重新扫描。",
                "control",
                &["1x1", "2x1"],
                "1x1",
                false,
                80,
                "manual",
                None,
                &["rescan-startup"],
            ),
            (
                "useful.hash-check",
                "hash-check",
                "文件哈希快验",
                "选择文件，快速计算 MD5 / SHA1 / SHA256。",
                "content",
                &["1x1", "2x1"],
                "1x1",
                false,
                90,
                "manual",
                None,
                &["pick-file-hash"],
            ),
            (
                "useful.lan-share",
                "lan-share",
                "局域网快传",
                "局域网快传状态、接收开关与地址复制。",
                "control",
                &["1x1", "2x1"],
                "1x1",
                false,
                100,
                "manual",
                None,
                &["toggle-receive", "copy-addr"],
            ),
            (
                "useful.qr-kit",
                "qr-kit",
                "快捷二维码",
                "从剪贴板生成二维码，或快速识别图片二维码。",
                "content",
                &["1x1", "2x1"],
                "1x1",
                false,
                110,
                "manual",
                None,
                &["from-clipboard"],
            ),
        ];
        let mut total = 0;
        for (
            plugin_id,
            id,
            title,
            description,
            surface,
            sizes,
            default_size,
            default_visible,
            order,
            refresh_mode,
            refresh_interval_ms,
            actions,
        ) in expected
        {
            let p = list
                .iter()
                .find(|p| p.id == plugin_id)
                .unwrap_or_else(|| panic!("missing builtin: {plugin_id}"));
            assert_eq!(p.dashboard_widgets.len(), 1, "{plugin_id} widget count");
            let w = &p.dashboard_widgets[0];
            assert_eq!(w.id, id, "{plugin_id} widget id");
            assert_eq!(w.title, title, "{plugin_id} widget title");
            assert_eq!(w.description, description, "{plugin_id} widget description");
            assert_eq!(w.surface, surface, "{plugin_id} widget surface");
            assert_eq!(
                w.supported_sizes,
                sizes.iter().map(|s| (*s).to_string()).collect::<Vec<_>>(),
                "{plugin_id} widget sizes"
            );
            assert_eq!(
                w.default_size, default_size,
                "{plugin_id} widget default size"
            );
            assert_eq!(
                w.default_visible, default_visible,
                "{plugin_id} defaultVisible"
            );
            assert_eq!(w.order, Some(order), "{plugin_id} widget order");
            assert_eq!(w.refresh_mode, refresh_mode, "{plugin_id} refreshMode");
            assert_eq!(
                w.refresh_interval_ms, refresh_interval_ms,
                "{plugin_id} refreshIntervalMs"
            );
            assert_eq!(
                w.actions,
                actions.iter().map(|a| (*a).to_string()).collect::<Vec<_>>(),
                "{plugin_id} widget actions"
            );
            assert_eq!(w.global_key(plugin_id), widget_global_key(plugin_id, id));
            assert!(
                Path::new(&p.dir).join(&w.entry).is_file(),
                "{plugin_id} widget view missing: {}",
                w.entry
            );
            total += 1;
        }
        assert_eq!(total, 11);
        let mut visible: Vec<&str> = list
            .iter()
            .flat_map(|p| p.dashboard_widgets.iter())
            .filter(|w| w.default_visible)
            .map(|w| w.id.as_str())
            .collect();
        visible.sort();
        assert_eq!(visible, vec!["bookmarks", "campus-auth"]);
    }

    #[test]
    fn deserializes_v17_dashboard_widgets_in_camel_case() {
        let raw = r#"{
            "id": "useful.test-plugin",
            "name": "Test",
            "version": "1.0.0",
            "description": "test",
            "entry": "ui/index.html",
            "dashboardWidgets": [{
                "id": "campus-auth",
                "title": "校园网认证",
                "description": "当前认证状态与心跳，一键重连或断开。",
                "entry": "widgets/campus-auth.html",
                "surface": "control",
                "supportedSizes": ["1x1", "2x1"],
                "defaultSize": "1x1",
                "defaultVisible": true,
                "order": 10,
                "refreshMode": "poll",
                "refreshIntervalMs": 5000,
                "actions": ["reconnect", "disconnect"]
            }]
        }"#;
        let m: PluginManifest = serde_json::from_str(raw).unwrap();
        assert_eq!(m.dashboard_widgets.len(), 1);
        let w = &m.dashboard_widgets[0];
        assert_eq!(w.id, "campus-auth");
        assert_eq!(w.supported_sizes, vec!["1x1", "2x1"]);
        assert_eq!(w.default_size, "1x1");
        assert!(w.default_visible);
        assert_eq!(w.order, Some(10));
        assert_eq!(w.refresh_mode, "poll");
        assert_eq!(w.refresh_interval_ms, Some(5000));
        assert_eq!(w.actions, vec!["reconnect", "disconnect"]);
        assert_eq!(w.global_key(&m.id), "useful.test-plugin:campus-auth");
        let json = serde_json::to_value(w).unwrap();
        assert!(json.get("supportedSizes").is_some());
        assert!(json.get("defaultSize").is_some());
        assert!(json.get("defaultVisible").is_some());
        assert!(json.get("refreshMode").is_some());
        assert!(json.get("refreshIntervalMs").is_some());
    }

    fn tray_item(id: &str, kind: &str, action_id: Option<&str>) -> TrayItemSpec {
        TrayItemSpec {
            id: id.into(),
            label: format!("Tray {id}"),
            kind: kind.into(),
            action_id: action_id.map(str::to_string),
            default_visible: Some(true),
            order: Some(10),
        }
    }

    fn tray_manifest(items: Vec<TrayItemSpec>) -> PluginManifest {
        let mut m = manifest_with(&[], &[]);
        m.tray_items = items;
        m
    }

    #[test]
    fn phase18_builtin_tray_items_match_v14_spec() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins-builtin");
        let list = scan_plugins(&root);
        assert_eq!(list.len(), 11);
        for p in &list {
            assert!(p.valid, "{} -> {:?}", p.id, p.errors);
        }
        let total: usize = list.iter().map(|p| p.tray_items.len()).sum();
        assert_eq!(total, 5, "exactly five builtin tray items");
        let declared: Vec<&str> = list
            .iter()
            .filter(|p| !p.tray_items.is_empty())
            .map(|p| p.id.as_str())
            .collect();
        assert_eq!(
            declared,
            vec![
                "useful.campus-auth",
                "useful.cloud-drive",
                "useful.lan-share",
                "useful.network-tools"
            ]
        );

        let expected: Vec<(
            &str,
            Vec<(&str, &str, &str, Option<&str>, Option<bool>, Option<i32>)>,
        )> = vec![
            (
                "useful.campus-auth",
                vec![
                    (
                        "campus-status",
                        "校园网在线状态",
                        "status",
                        None,
                        Some(true),
                        Some(10),
                    ),
                    (
                        "campus-reconnect",
                        "立即重连",
                        "action",
                        Some("reconnect"),
                        Some(true),
                        Some(20),
                    ),
                ],
            ),
            (
                "useful.cloud-drive",
                vec![(
                    "webdav-toggle",
                    "WebDAV 服务开关",
                    "toggle",
                    Some("toggle-webdav"),
                    Some(true),
                    Some(30),
                )],
            ),
            (
                "useful.lan-share",
                vec![(
                    "lan-receive",
                    "局域网接收开关",
                    "toggle",
                    Some("toggle-receive"),
                    Some(true),
                    Some(40),
                )],
            ),
            (
                "useful.network-tools",
                vec![(
                    "flush-dns",
                    "快速刷新 DNS",
                    "action",
                    Some("flush-dns"),
                    Some(true),
                    Some(50),
                )],
            ),
        ];
        for (plugin_id, expected_items) in expected {
            let p = list.iter().find(|p| p.id == plugin_id).unwrap();
            assert_eq!(p.tray_items.len(), expected_items.len(), "{plugin_id}");
            for (index, (id, label, kind, action_id, default_visible, order)) in
                expected_items.iter().enumerate()
            {
                let item = &p.tray_items[index];
                assert_eq!(item.id, *id, "{plugin_id} item id");
                assert_eq!(item.label, *label, "{plugin_id} item label");
                assert_eq!(item.kind, *kind, "{plugin_id} item kind");
                assert_eq!(item.action_id.as_deref(), *action_id);
                assert_eq!(item.default_visible, *default_visible);
                assert_eq!(item.order, *order);
                assert_eq!(
                    item.global_key(plugin_id),
                    tray_item_global_key(plugin_id, id)
                );
            }
        }
        let cfg = AppConfig::default();
        assert_eq!(cfg.plugin_states.len(), 11);
        for p in &list {
            assert_eq!(
                cfg.plugin_states.get(&p.id).map(|s| s.enabled),
                Some(true),
                "{} must be enabled by default so its tray items show",
                p.id
            );
        }
    }

    #[test]
    fn phase18_tray_items_allow_zero_to_two_and_reject_three() {
        let dir = temp_plugin_dir("tray-count");
        assert!(validate_manifest(&tray_manifest(vec![]), &dir).is_empty());
        assert!(validate_manifest(
            &tray_manifest(vec![tray_item("status-one", "status", None)]),
            &dir
        )
        .is_empty());
        assert!(validate_manifest(
            &tray_manifest(vec![
                tray_item("status-one", "status", None),
                tray_item("toggle-one", "toggle", Some("toggle-one")),
            ]),
            &dir
        )
        .is_empty());
        let errs = validate_manifest(
            &tray_manifest(vec![
                tray_item("one", "status", None),
                tray_item("two", "status", None),
                tray_item("three", "status", None),
            ]),
            &dir,
        );
        assert!(
            errs.iter()
                .any(|e| e.contains("trayItems must contain at most 2 item(s)")),
            "{errs:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn phase18_tray_items_accept_all_valid_kinds_and_require_action_ids() {
        let dir = temp_plugin_dir("tray-kinds");
        assert_eq!(TRAY_ITEM_KINDS, &["status", "toggle", "action"]);
        let status = tray_item("status-one", "status", None);
        assert!(validate_manifest(&tray_manifest(vec![status]), &dir).is_empty());
        let status_with_action = tray_item("status-one", "status", Some("still-valid"));
        assert!(validate_manifest(&tray_manifest(vec![status_with_action]), &dir).is_empty());
        for kind in ["toggle", "action"] {
            let valid = tray_item("kite-one", kind, Some("do-it"));
            assert!(validate_manifest(&tray_manifest(vec![valid]), &dir).is_empty());
            let missing = tray_item("kite-one", kind, None);
            let errs = validate_manifest(&tray_manifest(vec![missing]), &dir);
            assert!(
                errs.iter()
                    .any(|e| e == "trayItems actionId is required for kind toggle/action"),
                "{kind}: {errs:?}"
            );
        }
        for bad_kind in ["button", "Status", "", "toggle "] {
            let m = tray_manifest(vec![tray_item("bad-kind", bad_kind, Some("do-it"))]);
            let errs = validate_manifest(&m, &dir);
            assert!(
                errs.iter()
                    .any(|e| e == &format!("invalid trayItems kind: {bad_kind}")),
                "{bad_kind:?}: {errs:?}"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn phase18_tray_items_reject_bad_action_ids_ids_labels_and_duplicates() {
        let dir = temp_plugin_dir("tray-fields");
        for bad_action in ["", "Bad-Action", "bad_action", "bad action"] {
            let mut item = tray_item("status-one", "status", Some(bad_action));
            item.action_id = Some(bad_action.into());
            let errs = validate_manifest(&tray_manifest(vec![item]), &dir);
            assert!(
                errs.iter().any(|e| e.contains(".actionId must be")),
                "{bad_action:?}: {errs:?}"
            );
        }
        for bad_id in ["", "Bad-Id", "bad_id", "bad id"] {
            let mut item = tray_item("ok", "status", None);
            item.id = bad_id.into();
            let errs = validate_manifest(&tray_manifest(vec![item]), &dir);
            assert!(
                errs.iter().any(|e| e.contains(".id must be")),
                "{bad_id:?}: {errs:?}"
            );
        }
        let duplicate = tray_manifest(vec![
            tray_item("dup", "status", None),
            tray_item("dup", "status", None),
        ]);
        let errs = validate_manifest(&duplicate, &dir);
        assert!(
            errs.iter().any(|e| e == "duplicate trayItems id: dup"),
            "{errs:?}"
        );

        let mut blank_label = tray_item("blank-label", "status", None);
        blank_label.label = "   ".into();
        let errs = validate_manifest(&tray_manifest(vec![blank_label]), &dir);
        assert!(errs.iter().any(|e| e.contains(".label is required")));
        let mut long_label = tray_item("long-label", "status", None);
        long_label.label = "x".repeat(33);
        let errs = validate_manifest(&tray_manifest(vec![long_label]), &dir);
        assert!(errs.iter().any(|e| e.contains("at most 32")), "{errs:?}");
        let mut boundary_label = tray_item("boundary-label", "status", None);
        boundary_label.label = "x".repeat(32);
        assert!(validate_manifest(&tray_manifest(vec![boundary_label]), &dir).is_empty());

        let mut optional = tray_item("optional-fields", "status", None);
        optional.default_visible = None;
        optional.order = Some(i32::MIN);
        assert!(validate_manifest(&tray_manifest(vec![optional]), &dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn phase18_tray_item_spec_default_and_camel_case_deserialization() {
        let d = TrayItemSpec::default();
        assert!(d.id.is_empty() && d.label.is_empty() && d.kind.is_empty());
        assert!(d.action_id.is_none() && d.default_visible.is_none() && d.order.is_none());
        let raw = r#"{
            "id": "useful.test-plugin",
            "name": "Test",
            "version": "1.0.0",
            "description": "test",
            "entry": "ui/index.html",
            "trayItems": [{
                "id": "campus-status",
                "label": "校园网在线状态",
                "kind": "status",
                "defaultVisible": true,
                "order": 10
            }, {
                "id": "campus-reconnect",
                "label": "立即重连",
                "kind": "action",
                "actionId": "reconnect",
                "defaultVisible": true,
                "order": 20
            }]
        }"#;
        let m: PluginManifest = serde_json::from_str(raw).unwrap();
        assert_eq!(m.tray_items.len(), 2);
        assert_eq!(m.tray_items[0].id, "campus-status");
        assert_eq!(m.tray_items[0].kind, "status");
        assert_eq!(m.tray_items[0].default_visible, Some(true));
        assert_eq!(m.tray_items[0].order, Some(10));
        assert_eq!(m.tray_items[1].action_id.as_deref(), Some("reconnect"));
        assert_eq!(
            m.tray_items[1].global_key(&m.id),
            "useful.test-plugin:campus-reconnect"
        );
        let json = serde_json::to_value(&m.tray_items[1]).unwrap();
        assert!(json.get("actionId").is_some());
        assert!(json.get("defaultVisible").is_some());
        let missing: PluginManifest = serde_json::from_str(
            r#"{"id":"useful.test-plugin","name":"T","version":"1.0.0","description":"d","entry":"ui/index.html"}"#,
        )
        .unwrap();
        assert!(missing.tray_items.is_empty());
    }

    #[test]
    fn phase18_system_wallpaper_permission_is_whitelisted_and_unknown_still_rejected() {
        let dir = temp_plugin_dir("p18-wallpaper-permission");
        assert!(PERMISSIONS.contains(&"system.wallpaper"));
        let m = manifest_with(&["system.wallpaper"], &[]);
        assert!(validate_manifest(&m, &dir).is_empty());
        let unknown = manifest_with(&["system.wallpaper", "system.unknown"], &[]);
        assert!(validate_manifest(&unknown, &dir)
            .iter()
            .any(|e| e == "unknown permission: system.unknown"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn phase18_new_native_bindings_are_accepted_in_native_scope_manifest() {
        let dir = temp_plugin_dir("p18-native-bindings");
        for binding in ["mail:imap-smtp", "sidecar:translucenttb"] {
            assert!(NATIVE_BINDINGS.contains(&binding), "missing {binding}");
            let m = manifest_with_capability(Some("native"), &[binding]);
            assert!(validate_manifest(&m, &dir).is_empty(), "{binding}");
        }
        let both =
            manifest_with_capability(Some("native"), &["mail:imap-smtp", "sidecar:translucenttb"]);
        assert!(validate_manifest(&both, &dir).is_empty());
        let bad = manifest_with_capability(Some("native"), &["mail:imap-smtp", "mail:unknown"]);
        assert!(validate_manifest(&bad, &dir)
            .iter()
            .any(|e| e == "unknown nativeBinding: mail:unknown"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn phase2d1_wallpaper_local_sandbox_is_allowed_under_strict_policy() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins-packages");
        let list = scan_plugins_with_policy(&root, PluginOrigin::Local, &StrictSandboxPolicy);
        let wallpaper = list
            .iter()
            .find(|plugin| plugin.id == "useful.wallpaper")
            .expect("useful.wallpaper package should be discovered under plugins-packages");
        assert!(wallpaper.valid, "{:?}", wallpaper.errors);
        assert_eq!(wallpaper.origin, PluginOrigin::Local);
        assert_eq!(wallpaper.capability_scope, "sandbox");
        assert!(!wallpaper.policy_blocked);
        assert_eq!(wallpaper.dashboard_widgets.len(), 1);
        assert_eq!(wallpaper.tray_items.len(), 2);
        assert!(HOST_API.contains(&"http.proxy"));
        assert!(HOST_API.contains(&"system.wallpaper"));
    }

    #[test]
    fn phase2d1_tampered_local_manifest_marks_reauth_required() {
        let root = temp_plugins_root("reauth");
        let dir = plugin_dir_in(&root, "local-demo");
        std::fs::write(
            dir.join(MANIFEST_FILE),
            r#"{"id":"local.demo","name":"Demo","version":"1.0.0","description":"d","entry":"ui/index.html","permissions":[]}"#,
        )
        .unwrap();
        let mut grants = std::collections::HashMap::new();
        grants.insert(
            "local.demo".into(),
            crate::app_state::PluginGrant {
                granted_permissions: vec![],
                manifest_sha256: "deadbeef".into(),
                installed_at: 1,
            },
        );
        let views = plugins_list_with_roots_and_grants(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../plugins-builtin")
                .as_path(),
            &root,
            "permissive",
            &grants,
        );
        let demo = views
            .iter()
            .find(|plugin| plugin.id == "local.demo")
            .expect("local plugin");
        assert_eq!(demo.origin, PluginOrigin::Local);
        assert!(demo.reauth_required);
        let _ = std::fs::remove_dir_all(&root);
    }
}
