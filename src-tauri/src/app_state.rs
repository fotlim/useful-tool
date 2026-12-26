//! App-wide configuration and portable-mode data directory resolution.
//!
//! The main process always runs at normal user privilege (see docs/HELPER_PROTOCOL.md).
//! Secrets (campus credentials) are never stored here — they belong to Windows DPAPI.
//! Phase 1.5 expands `AppConfig` into the single source of truth for zoom, plugin pin
//! state, component paths, engine settings and memory-cleanup areas.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

pub const CONFIG_FILE: &str = "config.json";
pub const PORTABLE_MARKER: &str = "portable.flag";
pub const DEFAULT_GREETING: &str = "你好，欢迎回来。";
pub const ZOOM_LEVELS: &[u32] = &[90, 100, 110, 115, 125];
pub const DEFAULT_YTDLP_COOKIE_DOMAINS: [&str; 3] = ["douyin.com", "xiaohongshu.com", "weibo.com"];
pub const MEMORY_AREA_IDS: &[&str] = &[
    "working_set",
    "system_file_cache",
    "standby_list",
    "low_priority_standby_list",
    "modified_page_list",
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct PluginState {
    pub enabled: bool,
    pub pinned: bool,
}

impl Default for PluginState {
    fn default() -> Self {
        Self {
            enabled: true,
            pinned: false,
        }
    }
}

/// Phase 2D-1: persisted user grant for an installed local plugin. The manifest hash
/// must match on every scan; a mismatch blocks privileged host calls until re-approved.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PluginGrant {
    pub granted_permissions: Vec<String>,
    pub manifest_sha256: String,
    pub installed_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct ModuleDirs {
    pub aria2_download: String,
    pub ytdlp_download: String,
    pub ncm_output: String,
    pub ncm_same_source: bool,
    pub openlist_data: String,
    pub converter_output: String,
}

impl Default for ModuleDirs {
    fn default() -> Self {
        Self {
            aria2_download: "D:\\Downloads".into(),
            ytdlp_download: "D:\\Videos\\Downloads".into(),
            ncm_output: "D:\\Music\\Unlocked".into(),
            ncm_same_source: false,
            openlist_data: "D:\\UsefulTool\\data\\openlist".into(),
            converter_output: "D:\\UsefulTool\\output".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct MihomoConfig {
    pub mixed_port: u16,
    pub http_port: u16,
    pub socks_port: u16,
    pub external_controller_port: u16,
    pub secret: String,
    pub allow_lan: bool,
    pub ipv6: bool,
    pub dns_mode: String,
    pub tun_stack: String,
    pub geoip_url: String,
    pub geosite_url: String,
}

impl Default for MihomoConfig {
    fn default() -> Self {
        Self {
            mixed_port: 7890,
            http_port: 7891,
            socks_port: 7892,
            external_controller_port: 9090,
            secret: String::new(),
            allow_lan: false,
            ipv6: false,
            dns_mode: "fake-ip".into(),
            tun_stack: "mixed".into(),
            geoip_url:
                "https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geoip.dat"
                    .into(),
            geosite_url:
                "https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geosite.dat"
                    .into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Aria2Config {
    pub mode: String,
    pub rpc_url: String,
    pub rpc_port: u16,
    pub rpc_secret: String,
    pub max_concurrent_downloads: u32,
    pub split: u32,
    pub max_connections: u32,
    pub global_download_limit_kbps: u32,
    pub global_upload_limit_kbps: u32,
    pub tracker_subscriptions: Vec<String>,
    pub loaded_tracker_count: u32,
    pub user_agent: String,
    pub port_conflict_policy: String,
}

impl Default for Aria2Config {
    fn default() -> Self {
        Self {
            mode: "managed".into(),
            rpc_url: "http://127.0.0.1:6800/jsonrpc".into(),
            rpc_port: 6800,
            rpc_secret: String::new(),
            max_concurrent_downloads: 5,
            split: 16,
            max_connections: 16,
            global_download_limit_kbps: 0,
            global_upload_limit_kbps: 0,
            tracker_subscriptions: vec![
                "https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt"
                    .into(),
                "https://raw.githubusercontent.com/XIU2/TrackersListCollection/master/best.txt"
                    .into(),
            ],
            loaded_tracker_count: 0,
            user_agent: "UsefulTool/1.5 (Windows NT 10.0; Win64; x64)".into(),
            port_conflict_policy: "auto-shift".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct OpenListConfig {
    pub listen_port: u16,
    pub allow_lan: bool,
    pub webdav_enabled: bool,
    pub webdav_path: String,
    pub admin_password_initialized: bool,
}

impl Default for OpenListConfig {
    fn default() -> Self {
        Self {
            listen_port: 5244,
            allow_lan: false,
            webdav_enabled: true,
            webdav_path: "/dav".into(),
            admin_password_initialized: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct YtDlpConfig {
    pub filename_template: String,
    pub proxy_mode: String,
    /// Phase 2C-Hotfix2.1：Cookie 路由模式。
    /// `auto` 按域名智能选择；`none` / `edge` / `chrome` / `cookies_file` 为手动覆盖。
    pub cookie_mode: String,
    /// 自动模式下 Cookie 强依赖站点默认读取的浏览器（edge / chrome）。
    pub cookie_default_browser: String,
    /// 自动模式下需要 Cookie 的域名（含子域匹配）；默认即抖音/小红书/微博。
    pub cookie_domains: Vec<String>,
    /// 旧版字段：保留以兼容历史 config.json，手动模式优先读新字段。
    pub cookies_from_browser: String,
    #[serde(default)]
    pub cookies_file: String,
    pub format: String,
    pub embed_subs: bool,
    pub embed_thumbnail: bool,
    pub embed_metadata: bool,
}

impl Default for YtDlpConfig {
    fn default() -> Self {
        Self {
            filename_template: "%(title)s.%(ext)s".into(),
            proxy_mode: "mihomo".into(),
            cookie_mode: "auto".into(),
            cookie_default_browser: "edge".into(),
            cookie_domains: DEFAULT_YTDLP_COOKIE_DOMAINS
                .iter()
                .map(|s| s.to_string())
                .collect(),
            cookies_from_browser: "none".into(),
            cookies_file: String::new(),
            format: "mp4".into(),
            embed_subs: true,
            embed_thumbnail: false,
            embed_metadata: true,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct NcmDumpConfig {
    pub conflict_policy: String,
    pub keep_metadata: bool,
    pub keep_cover: bool,
    pub threads: u32,
}

impl Default for NcmDumpConfig {
    fn default() -> Self {
        Self {
            conflict_policy: "rename".into(),
            keep_metadata: true,
            keep_cover: true,
            threads: 4,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct FormatEngineConfig {
    pub hardware_acceleration: String,
    pub thread_limit: u32,
    pub quality_preset: String,
}

impl Default for FormatEngineConfig {
    fn default() -> Self {
        Self {
            hardware_acceleration: "auto".into(),
            thread_limit: 0,
            quality_preset: "balanced".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct EngineSettings {
    pub mihomo: MihomoConfig,
    pub aria2c: Aria2Config,
    pub openlist: OpenListConfig,
    pub ytdlp: YtDlpConfig,
    pub ncmdump: NcmDumpConfig,
    pub ffmpeg: FormatEngineConfig,
    pub pandoc: FormatEngineConfig,
}

impl Default for EngineSettings {
    fn default() -> Self {
        Self {
            mihomo: MihomoConfig::default(),
            aria2c: Aria2Config::default(),
            openlist: OpenListConfig::default(),
            ytdlp: YtDlpConfig::default(),
            ncmdump: NcmDumpConfig::default(),
            ffmpeg: FormatEngineConfig::default(),
            pandoc: FormatEngineConfig::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct EngineAdvanced {
    pub raw_config: String,
    pub extra_args: String,
}

impl Default for EngineAdvanced {
    fn default() -> Self {
        Self {
            raw_config: String::new(),
            extra_args: String::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryCleanConfig {
    pub areas: Vec<String>,
    pub auto_clean: bool,
    pub threshold: u32,
    pub schedule: String,
}

impl Default for MemoryCleanConfig {
    fn default() -> Self {
        Self {
            areas: MEMORY_AREA_IDS.iter().map(|s| s.to_string()).collect(),
            auto_clean: true,
            threshold: 85,
            schedule: "off".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct WidgetStyleConfig {
    pub surface_override: String,
    pub accent: String,
    pub compact_header: bool,
    pub hide_subtitle: bool,
}

impl Default for WidgetStyleConfig {
    fn default() -> Self {
        Self {
            surface_override: "auto".into(),
            accent: "primary".into(),
            compact_header: false,
            hide_subtitle: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct DashboardCardLayout {
    pub key: String,
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    pub visible: bool,
    pub style: WidgetStyleConfig,
}

impl Default for DashboardCardLayout {
    fn default() -> Self {
        Self {
            key: String::new(),
            x: 0,
            y: 0,
            w: 1,
            h: 1,
            visible: false,
            style: WidgetStyleConfig::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct DashboardLayoutConfig {
    pub backdrop: String,
    pub gap: String,
    pub radius: String,
    pub preset: String,
    pub cards: Vec<DashboardCardLayout>,
}

impl Default for DashboardLayoutConfig {
    fn default() -> Self {
        let specs: [(&str, i32, i32, u32, u32, bool); 18] = [
            ("core.proxy", 0, 0, 1, 1, true),
            ("core.memory", 1, 0, 2, 1, true),
            ("platform.components", 3, 0, 1, 1, true),
            ("core.downloads", 0, 1, 2, 1, true),
            ("useful.campus-auth:campus-auth", 2, 1, 1, 1, true),
            ("platform.plugins", 3, 1, 1, 1, true),
            ("core.clipboard", 0, 2, 2, 2, true),
            ("useful.bookmarks:bookmarks", 2, 2, 2, 2, true),
            ("platform.logs", 0, 4, 2, 1, false),
            ("useful.network-tools:network-tools", 0, 5, 1, 1, false),
            (
                "useful.video-downloader:video-downloader",
                1,
                5,
                2,
                1,
                false,
            ),
            ("useful.ncm-unlock:ncm-unlock", 3, 5, 1, 1, false),
            ("useful.cloud-drive:cloud-drive", 0, 6, 1, 1, false),
            ("useful.file-converter:file-converter", 1, 6, 1, 1, false),
            ("useful.startup-manager:startup-manager", 2, 6, 1, 1, false),
            ("useful.hash-check:hash-check", 3, 6, 1, 1, false),
            ("useful.lan-share:lan-share", 0, 7, 1, 1, false),
            ("useful.qr-kit:qr-kit", 1, 7, 1, 1, false),
        ];
        Self {
            backdrop: "plain".into(),
            gap: "normal".into(),
            radius: "lg".into(),
            preset: "classic".into(),
            cards: specs
                .into_iter()
                .map(|(key, x, y, w, h, visible)| DashboardCardLayout {
                    key: key.into(),
                    x,
                    y,
                    w,
                    h,
                    visible,
                    style: WidgetStyleConfig::default(),
                })
                .collect(),
        }
    }
}

/// Phase 1.8: user overrides for the dynamic plugin tray menu.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct TrayMenuConfig {
    /// Global tray keys (`<pluginId>:<trayItemId>`) the user has hidden.
    pub hidden: Vec<String>,
    /// Explicit global tray key order; unlisted items fall back to manifest order.
    pub order: Vec<String>,
}

impl Default for TrayMenuConfig {
    fn default() -> Self {
        Self {
            hidden: Vec::new(),
            order: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub theme: String,
    /// M3：启动时是否显示开屏入场动效（默认开启）。
    pub show_splash: bool,
    pub greeting: String,
    pub close_to_tray: bool,
    pub launch_at_login: bool,
    pub silent_autostart: bool,
    pub tray_icon: bool,
    pub portable_mode: bool,
    pub window_width: u32,
    pub window_height: u32,
    pub zoom_percent: u32,
    pub component_root: String,
    pub component_paths: HashMap<String, String>,
    pub module_dirs: ModuleDirs,
    pub plugin_states: HashMap<String, PluginState>,
    /// Phase 2D-1: explicit install-time permission grants keyed by plugin id.
    pub plugin_grants: HashMap<String, PluginGrant>,
    /// Phase 2D-1: user-selected directories per plugin (fs.read allow-list).
    pub plugin_authorized_dirs: HashMap<String, Vec<String>>,
    pub plugin_trust_mode: String,
    pub sidebar_collapsed: HashMap<String, bool>,
    pub dashboard_layout: DashboardLayoutConfig,
    pub tray_menu: TrayMenuConfig,
    pub engine_settings: EngineSettings,
    pub engine_advanced: HashMap<String, EngineAdvanced>,
    pub memory_clean: MemoryCleanConfig,
}

pub fn default_plugin_states() -> HashMap<String, PluginState> {
    [
        "useful.campus-auth",
        "useful.network-tools",
        "useful.video-downloader",
        "useful.ncm-unlock",
        "useful.cloud-drive",
        "useful.file-converter",
        "useful.bookmarks",
        "useful.startup-manager",
        "useful.hash-check",
        "useful.lan-share",
        "useful.qr-kit",
    ]
    .into_iter()
    .map(|id| {
        (
            id.to_string(),
            PluginState {
                enabled: true,
                pinned: true,
            },
        )
    })
    .collect()
}

pub fn default_sidebar_collapsed() -> HashMap<String, bool> {
    ["network", "media", "files", "system", "extra"]
        .into_iter()
        .map(|id| (id.to_string(), false))
        .collect()
}

fn default_engine_advanced() -> HashMap<String, EngineAdvanced> {
    let snippets = [
        (
            "mihomo",
            "# mihomo 覆盖片段（config.yaml）\nmixed-port: 7890\nallow-lan: false\nmode: rule\nlog-level: info\nexternal-controller: 127.0.0.1:9090\ndns:\n  enable: true\n  enhanced-mode: fake-ip",
        ),
        (
            "aria2c",
            "enable-rpc=true\nrpc-listen-all=false\ncontinue=true\nfile-allocation=prealloc\nbt-save-metadata=true\nmax-concurrent-downloads=5\nsplit=16",
        ),
        (
            "openlist",
            "{\n  \"scheme\": { \"address\": \"127.0.0.1\", \"port\": 5244 },\n  \"tls\": { \"enable\": false },\n  \"temp_dir\": \"\"\n}",
        ),
        (
            "ytdlp",
            "# yt-dlp 默认行为覆盖片段\n--no-playlist\n--write-subs\n--write-thumbnail\n--embed-metadata",
        ),
        (
            "ncmdump",
            "# ncmdump 行为覆盖片段\n--recursive\n--keep-metadata\n--keep-cover",
        ),
        (
            "ffmpeg",
            "# FFmpeg 默认参数覆盖片段\n-hide_banner\n-y\n-movflags +faststart",
        ),
        (
            "pandoc",
            "# Pandoc 默认参数覆盖片段\n--standalone\n--wrap=preserve",
        ),
    ];
    snippets
        .into_iter()
        .map(|(id, raw)| {
            (
                id.to_string(),
                EngineAdvanced {
                    raw_config: raw.to_string(),
                    extra_args: String::new(),
                },
            )
        })
        .collect()
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            theme: "light".into(),
            show_splash: true,
            greeting: DEFAULT_GREETING.into(),
            close_to_tray: true,
            launch_at_login: false,
            silent_autostart: true,
            tray_icon: true,
            portable_mode: false,
            window_width: 1440,
            window_height: 900,
            zoom_percent: 100,
            component_root: "bin".into(),
            component_paths: HashMap::new(),
            module_dirs: ModuleDirs::default(),
            plugin_states: default_plugin_states(),
            plugin_grants: HashMap::new(),
            plugin_authorized_dirs: HashMap::new(),
            plugin_trust_mode: "permissive".into(),
            sidebar_collapsed: default_sidebar_collapsed(),
            dashboard_layout: DashboardLayoutConfig::default(),
            tray_menu: TrayMenuConfig::default(),
            engine_settings: EngineSettings::default(),
            engine_advanced: default_engine_advanced(),
            memory_clean: MemoryCleanConfig::default(),
        }
    }
}

impl AppConfig {
    /// Fail-safe normalization for persisted / IPC-provided config.
    pub fn normalize(mut self) -> Self {
        if !ZOOM_LEVELS.contains(&self.zoom_percent) {
            self.zoom_percent = 100;
        }
        if self.component_root.trim().is_empty() {
            self.component_root = "bin".into();
        }
        for (id, state) in default_plugin_states() {
            self.plugin_states.entry(id).or_insert(state);
        }
        if self.plugin_trust_mode != "permissive" && self.plugin_trust_mode != "strict" {
            self.plugin_trust_mode = "permissive".into();
        }
        if let Some(old_extension_collapsed) = self.sidebar_collapsed.remove("extensions") {
            if old_extension_collapsed {
                self.sidebar_collapsed.insert("extra".into(), true);
            }
        }
        for group in ["network", "media", "files", "system", "extra"] {
            self.sidebar_collapsed.entry(group.into()).or_insert(false);
        }
        let hidden = std::mem::take(&mut self.tray_menu.hidden);
        self.tray_menu.hidden = sanitize_tray_menu_keys(hidden);
        let order = std::mem::take(&mut self.tray_menu.order);
        self.tray_menu.order = sanitize_tray_menu_keys(order);
        let layout_defaults = DashboardLayoutConfig::default();
        if !["plain", "dot-grid", "fine-grid"].contains(&self.dashboard_layout.backdrop.as_str()) {
            self.dashboard_layout.backdrop = layout_defaults.backdrop.clone();
        }
        if !["compact", "normal", "relaxed"].contains(&self.dashboard_layout.gap.as_str()) {
            self.dashboard_layout.gap = layout_defaults.gap.clone();
        }
        if !["md", "lg", "xl"].contains(&self.dashboard_layout.radius.as_str()) {
            self.dashboard_layout.radius = layout_defaults.radius.clone();
        }
        if !["classic", "focus", "telemetry", "custom"]
            .contains(&self.dashboard_layout.preset.as_str())
        {
            self.dashboard_layout.preset = "custom".into();
        }
        if self.dashboard_layout.cards.is_empty() {
            self.dashboard_layout = layout_defaults;
        } else {
            for fallback in &layout_defaults.cards {
                if !self
                    .dashboard_layout
                    .cards
                    .iter()
                    .any(|c| c.key == fallback.key)
                {
                    self.dashboard_layout.cards.push(fallback.clone());
                }
            }
            for card in &mut self.dashboard_layout.cards {
                if card.w == 0 {
                    card.w = 1;
                }
                if card.h == 0 {
                    card.h = 1;
                }
                if !["auto", "cream", "dark", "outline", "coral"]
                    .contains(&card.style.surface_override.as_str())
                {
                    card.style.surface_override = "auto".into();
                }
                if !["primary", "teal", "amber", "ink"].contains(&card.style.accent.as_str()) {
                    card.style.accent = "primary".into();
                }
            }
        }
        let allowed = MEMORY_AREA_IDS;
        let mut seen = Vec::new();
        for area in &self.memory_clean.areas {
            if allowed.contains(&area.as_str()) && !seen.contains(area) {
                seen.push(area.clone());
            }
        }
        if seen.is_empty() {
            seen = allowed.iter().map(|s| s.to_string()).collect();
        }
        self.memory_clean.areas = seen;
        let default_adv = default_engine_advanced();
        for (id, adv) in default_adv {
            self.engine_advanced.entry(id).or_insert(adv);
        }
        // Phase 2C-Hotfix2.1：yt-dlp Cookie 路由字段兜底，坏值回落到安全默认。
        let ytdlp = &mut self.engine_settings.ytdlp;
        let cookie_mode = ytdlp.cookie_mode.trim().to_ascii_lowercase();
        ytdlp.cookie_mode =
            if ["auto", "none", "edge", "chrome", "cookies_file"].contains(&cookie_mode.as_str()) {
                cookie_mode
            } else {
                "auto".into()
            };
        let default_browser = ytdlp.cookie_default_browser.trim().to_ascii_lowercase();
        ytdlp.cookie_default_browser = if default_browser == "chrome" {
            "chrome".into()
        } else {
            "edge".into()
        };
        let mut cookie_domains: Vec<String> = Vec::new();
        for raw in std::mem::take(&mut ytdlp.cookie_domains) {
            let domain = raw
                .trim()
                .trim_start_matches('.')
                .trim_start_matches("*.")
                .to_ascii_lowercase();
            if !domain.is_empty() && !cookie_domains.iter().any(|d| d == &domain) {
                cookie_domains.push(domain);
            }
        }
        ytdlp.cookie_domains = cookie_domains;
        self
    }
}

fn sanitize_tray_menu_keys(keys: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    keys.into_iter()
        .filter(|key| !key.trim().is_empty())
        .filter(|key| seen.insert(key.clone()))
        .collect()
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
        let mut config = fs::read_to_string(&config_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<AppConfig>(&raw).ok())
            .unwrap_or_default()
            .normalize();
        // 非便携模式默认组件目录落在稳定的应用数据目录，避免随构建目录变化。
        if !portable && config.component_root == "bin" {
            config.component_root = data_dir.join("bin").to_string_lossy().into_owned();
        }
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

/// M3：前端显窗前的静默自启判定，避免 `--silent` 启动时被开屏逻辑弹出窗口。
#[tauri::command]
pub fn app_launched_silent() -> bool {
    crate::startup::launched_with_silent()
}

#[tauri::command]
pub fn app_set_config(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    config: AppConfig,
) -> Result<AppSnapshot, String> {
    {
        let mut guard = state
            .config
            .lock()
            .map_err(|_| "config lock poisoned".to_string())?;
        *guard = config.normalize();
        state.save(&guard)?;
    }
    let snapshot = state.snapshot();
    crate::campus_auth::sync_guard_with_config(&snapshot.config);
    crate::video::on_config_changed(&snapshot.config);
    crate::ncm::on_config_changed(&snapshot.config);
    crate::cloud_drive::on_config_changed(Some(&app), &snapshot.config);
    crate::converter::on_config_changed(&snapshot.config);
    crate::bookmarks::on_config_changed(&snapshot.config);
    Ok(snapshot)
}

#[tauri::command]
pub fn app_reset_config(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<AppSnapshot, String> {
    {
        let mut guard = state
            .config
            .lock()
            .map_err(|_| "config lock poisoned".to_string())?;
        *guard = AppConfig::default();
        state.save(&guard)?;
    }
    let snapshot = state.snapshot();
    crate::campus_auth::sync_guard_with_config(&snapshot.config);
    crate::video::on_config_changed(&snapshot.config);
    crate::ncm::on_config_changed(&snapshot.config);
    crate::cloud_drive::on_config_changed(Some(&app), &snapshot.config);
    crate::converter::on_config_changed(&snapshot.config);
    crate::bookmarks::on_config_changed(&snapshot.config);
    Ok(snapshot)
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
    fn phase15_defaults_are_complete() {
        let c = AppConfig::default();
        assert!(c.show_splash);
        assert_eq!(c.zoom_percent, 100);
        assert_eq!(c.component_root, "bin");
        assert_eq!(c.plugin_states.len(), 11);
        for state in c.plugin_states.values() {
            assert!(state.enabled && state.pinned);
        }
        assert_eq!(c.plugin_trust_mode, "permissive");
        for group in ["network", "media", "files", "system", "extra"] {
            assert_eq!(c.sidebar_collapsed.get(group), Some(&false));
        }
        assert_eq!(
            c.plugin_states.get("useful.campus-auth").unwrap().pinned,
            true
        );
        assert_eq!(c.engine_settings.mihomo.mixed_port, 7890);
        assert_eq!(c.engine_settings.aria2c.mode, "managed");
        assert_eq!(c.memory_clean.areas.len(), 5);
        assert_eq!(c.engine_advanced.len(), 7);
    }

    #[test]
    fn config_roundtrip_and_save() {
        let dir =
            std::env::temp_dir().join(format!("useful-tool-appstate-{}", uuid::Uuid::new_v4()));
        let state = AppState::from_data_dir(dir.clone(), true);
        assert_eq!(state.snapshot().config.theme, "light");
        let mut config = AppConfig::default();
        config.theme = "dark".into();
        config.show_splash = false;
        config.greeting = "早上好".into();
        config.zoom_percent = 125;
        config.component_root = "D:\\UsefulTool\\bin".into();
        config
            .component_paths
            .insert("ffmpeg".into(), "C:\\Tools\\ffmpeg.exe".into());
        config.plugin_states.insert(
            "useful.hash-check".into(),
            PluginState {
                enabled: true,
                pinned: false,
            },
        );
        config.plugin_trust_mode = "strict".into();
        config.sidebar_collapsed.insert("network".into(), true);
        config.engine_settings.mihomo.mixed_port = 7899;
        config.engine_settings.aria2c.tracker_subscriptions = vec!["https://t.example/list".into()];
        config.memory_clean.areas = vec!["working_set".into(), "standby_list".into()];
        assert_eq!(
            serde_json::to_value(&config).unwrap()["showSplash"],
            serde_json::json!(false)
        );
        state.save(&config).unwrap();
        let state2 = AppState::from_data_dir(dir.clone(), true);
        let loaded = state2.snapshot().config;
        assert_eq!(loaded.theme, "dark");
        assert!(!loaded.show_splash);
        assert_eq!(loaded.greeting, "早上好");
        assert_eq!(loaded.zoom_percent, 125);
        assert_eq!(loaded.component_root, "D:\\UsefulTool\\bin");
        assert_eq!(
            loaded.component_paths.get("ffmpeg").unwrap(),
            "C:\\Tools\\ffmpeg.exe"
        );
        assert!(
            !loaded
                .plugin_states
                .get("useful.hash-check")
                .unwrap()
                .pinned
        );
        assert_eq!(loaded.plugin_trust_mode, "strict");
        assert_eq!(loaded.sidebar_collapsed.get("network"), Some(&true));
        assert_eq!(loaded.engine_settings.mihomo.mixed_port, 7899);
        assert_eq!(loaded.engine_settings.aria2c.tracker_subscriptions.len(), 1);
        assert_eq!(
            loaded.memory_clean.areas,
            vec!["working_set", "standby_list"]
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn old_config_without_phase15_fields_falls_back_to_defaults() {
        let cfg: AppConfig = serde_json::from_str(
            r#"{"theme":"dark","windowWidth":1500,"sidebarCollapsed":{"extensions":true}}"#,
        )
        .unwrap();
        assert_eq!(cfg.zoom_percent, 100);
        assert!(cfg.show_splash);
        assert_eq!(cfg.component_root, "bin");
        assert_eq!(cfg.plugin_states.len(), 11);
        assert_eq!(cfg.plugin_trust_mode, "permissive");
        assert_eq!(cfg.dashboard_layout.cards.len(), 18);
        assert_eq!(cfg.dashboard_layout.backdrop, "plain");
        assert_eq!(cfg.sidebar_collapsed.get("extensions"), Some(&true));
        assert_eq!(cfg.engine_settings.mihomo.dns_mode, "fake-ip");
        assert_eq!(cfg.memory_clean.areas.len(), 5);
        assert_eq!(cfg.window_width, 1500);
    }

    #[test]
    fn ytdlp_cookie_defaults_and_legacy_fields_are_backward_compatible() {
        let cfg: AppConfig = serde_json::from_str(
            r#"{"engineSettings":{"ytdlp":{"cookiesFromBrowser":"chrome","cookiesFile":"D:\\cookies.txt"}}}"#,
        )
        .unwrap();
        let y = cfg.engine_settings.ytdlp;
        assert_eq!(y.cookie_mode, "auto");
        assert_eq!(y.cookie_default_browser, "edge");
        assert_eq!(
            y.cookie_domains,
            vec!["douyin.com", "xiaohongshu.com", "weibo.com"]
        );
        assert!(!y.embed_thumbnail);
        assert_eq!(y.cookies_from_browser, "chrome");
        assert_eq!(y.cookies_file, "D:\\cookies.txt");
    }

    #[test]
    fn normalize_rejects_invalid_zoom_and_unknown_memory_areas() {
        let mut cfg = AppConfig::default();
        cfg.zoom_percent = 137;
        cfg.memory_clean.areas = vec!["working_set".into(), "not_a_real_area".into()];
        let normalized = cfg.normalize();
        assert_eq!(normalized.zoom_percent, 100);
        assert_eq!(normalized.memory_clean.areas, vec!["working_set"]);
    }

    #[test]
    fn phase16_plugin_trust_mode_persists_and_invalid_falls_back() {
        let mut cfg = AppConfig::default();
        assert_eq!(cfg.plugin_trust_mode, "permissive");
        cfg.plugin_trust_mode = "strict".into();
        let normalized = cfg.normalize();
        assert_eq!(normalized.plugin_trust_mode, "strict");
        let dir = std::env::temp_dir().join(format!(
            "useful-tool-appstate-trust-{}",
            uuid::Uuid::new_v4()
        ));
        let state = AppState::from_data_dir(dir.clone(), true);
        state.save(&normalized).unwrap();
        assert_eq!(
            AppState::from_data_dir(dir.clone(), true)
                .snapshot()
                .config
                .plugin_trust_mode,
            "strict"
        );
        let _ = std::fs::remove_dir_all(dir);
        let mut bad = AppConfig::default();
        bad.plugin_trust_mode = "allow-everything".into();
        assert_eq!(bad.normalize().plugin_trust_mode, "permissive");
        assert_eq!(
            AppConfig::default()
                .normalize()
                .sidebar_collapsed
                .get("extra"),
            Some(&false)
        );
    }

    #[test]
    fn phase16_normalize_migrates_legacy_extensions_collapse_to_extra() {
        let mut cfg = AppConfig::default();
        cfg.sidebar_collapsed.insert("extensions".into(), true);
        let normalized = cfg.normalize();
        assert_eq!(normalized.sidebar_collapsed.get("extra"), Some(&true));
        assert!(!normalized.sidebar_collapsed.contains_key("extensions"));
    }

    #[test]
    fn phase17_dashboard_layout_defaults_have_coords_and_styles() {
        let layout = AppConfig::default().dashboard_layout;
        assert_eq!(layout.backdrop, "plain");
        assert_eq!(layout.gap, "normal");
        assert_eq!(layout.radius, "lg");
        assert_eq!(layout.cards.len(), 18);
        assert_eq!(layout.cards.iter().filter(|c| c.visible).count(), 8);
        let memory = layout
            .cards
            .iter()
            .find(|c| c.key == "core.memory")
            .unwrap();
        assert_eq!((memory.x, memory.y, memory.w, memory.h), (1, 0, 2, 1));
        assert_eq!(memory.style.surface_override, "auto");
        assert_eq!(memory.style.accent, "primary");
        assert!(!memory.style.compact_header);
        assert!(!memory.style.hide_subtitle);
        let bookmarks = layout
            .cards
            .iter()
            .find(|c| c.key == "useful.bookmarks:bookmarks")
            .unwrap();
        assert_eq!((bookmarks.w, bookmarks.h, bookmarks.visible), (2, 2, true));
        let qr = layout
            .cards
            .iter()
            .find(|c| c.key == "useful.qr-kit:qr-kit")
            .unwrap();
        assert!(!qr.visible);
    }

    #[test]
    fn phase17_dashboard_layout_roundtrip_and_backward_compatible() {
        let dir = std::env::temp_dir().join(format!(
            "useful-tool-appstate-layout-{}",
            uuid::Uuid::new_v4()
        ));
        let state = AppState::from_data_dir(dir.clone(), true);
        let mut cfg = AppConfig::default();
        cfg.dashboard_layout.backdrop = "dot-grid".into();
        cfg.dashboard_layout.gap = "compact".into();
        cfg.dashboard_layout.radius = "xl".into();
        cfg.dashboard_layout.preset = "custom".into();
        let proxy = cfg
            .dashboard_layout
            .cards
            .iter_mut()
            .find(|c| c.key == "core.proxy")
            .unwrap();
        proxy.x = 2;
        proxy.y = 3;
        proxy.w = 2;
        proxy.style.surface_override = "dark".into();
        proxy.style.accent = "teal".into();
        proxy.style.compact_header = true;
        proxy.style.hide_subtitle = true;
        state.save(&cfg).unwrap();
        let loaded = AppState::from_data_dir(dir.clone(), true)
            .snapshot()
            .config
            .dashboard_layout;
        assert_eq!(loaded.backdrop, "dot-grid");
        assert_eq!(loaded.gap, "compact");
        assert_eq!(loaded.radius, "xl");
        let p = loaded.cards.iter().find(|c| c.key == "core.proxy").unwrap();
        assert_eq!((p.x, p.y, p.w), (2, 3, 2));
        assert_eq!(p.style.surface_override, "dark");
        assert_eq!(p.style.accent, "teal");
        assert!(p.style.compact_header && p.style.hide_subtitle);
        let _ = std::fs::remove_dir_all(dir);
        let old: AppConfig = serde_json::from_str(r#"{"theme":"dark"}"#).unwrap();
        assert_eq!(old.dashboard_layout.cards.len(), 18);
        assert_eq!(old.dashboard_layout.gap, "normal");
    }

    #[test]
    fn phase18_tray_menu_roundtrip_and_backward_compatible() {
        let dir = std::env::temp_dir().join(format!(
            "useful-tool-appstate-tray-menu-{}",
            uuid::Uuid::new_v4()
        ));
        let state = AppState::from_data_dir(dir.clone(), true);
        let mut cfg = AppConfig::default();
        assert_eq!(cfg.tray_menu, TrayMenuConfig::default());
        assert!(cfg.tray_menu.hidden.is_empty() && cfg.tray_menu.order.is_empty());
        cfg.tray_menu.hidden = vec!["useful.campus-auth:campus-reconnect".into()];
        cfg.tray_menu.order = vec![
            "useful.network-tools:flush-dns".into(),
            "useful.campus-auth:campus-status".into(),
        ];
        let json = serde_json::to_value(&cfg).unwrap();
        assert_eq!(
            json["trayMenu"]["hidden"][0],
            "useful.campus-auth:campus-reconnect"
        );
        assert_eq!(json["trayMenu"]["order"].as_array().unwrap().len(), 2);
        state.save(&cfg).unwrap();
        let loaded = AppState::from_data_dir(dir.clone(), true).snapshot().config;
        assert_eq!(loaded.tray_menu, cfg.tray_menu);
        assert_eq!(
            loaded.tray_menu.hidden,
            vec!["useful.campus-auth:campus-reconnect"]
        );
        assert_eq!(
            loaded.tray_menu.order,
            vec![
                "useful.network-tools:flush-dns",
                "useful.campus-auth:campus-status"
            ]
        );
        let _ = std::fs::remove_dir_all(dir);

        let old: AppConfig = serde_json::from_str(r#"{"theme":"dark"}"#).unwrap();
        assert_eq!(old.tray_menu, TrayMenuConfig::default());
        assert!(old.tray_menu.hidden.is_empty());
        assert!(old.tray_menu.order.is_empty());

        let mut dirty = AppConfig::default();
        dirty.tray_menu.hidden = vec![
            "useful.campus-auth:campus-reconnect".into(),
            "useful.campus-auth:campus-reconnect".into(),
            "".into(),
            "   ".into(),
        ];
        dirty.tray_menu.order = vec![
            "useful.network-tools:flush-dns".into(),
            "useful.network-tools:flush-dns".into(),
            " ".into(),
        ];
        let normalized = dirty.normalize();
        assert_eq!(
            normalized.tray_menu.hidden,
            vec!["useful.campus-auth:campus-reconnect"]
        );
        assert_eq!(
            normalized.tray_menu.order,
            vec!["useful.network-tools:flush-dns"]
        );
    }
}
