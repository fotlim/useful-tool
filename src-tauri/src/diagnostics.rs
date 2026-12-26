//! 环境自检（M4）：端口占用、核心组件、数据目录读写与 ut-helper 可用性。
//!
//! 所有阻塞操作（TCP 探测、组件路径解析、磁盘写入、文件查找）都通过
//! `crate::async_util::run_blocking` 隔离到 blocking 线程池。本命令只做只读探测，
//! 不启动任何引擎常驻进程，也不修改用户配置。

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};
use tauri::{Manager, State};

use crate::app_state::{AppConfig, AppState};
use crate::components::{core_component_specs, resolve_component_binary};
use crate::sidecar::SidecarManager;

const HEALTH_FILE_NAME: &str = ".health";
const HEALTH_FILE_CONTENT: &[u8] = b"useful-tool-health";
const HELPER_FILE_NAME: &str = "ut-helper.exe";
/// 同一进程内并发自检时串行化临时文件读写，避免互相删掉对方的 `.health`。
static DATA_PROBE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 单项体检状态，序列化为 `ok` / `warn` / `error`。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HealthStatus {
    Ok,
    Warn,
    Error,
}

/// 环境自检的单项结果（前端 camelCase 直接消费）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvHealthItem {
    pub key: String,
    pub label: String,
    pub status: HealthStatus,
    pub message: String,
    pub suggestion: String,
}

impl EnvHealthItem {
    fn new(
        key: impl Into<String>,
        label: impl Into<String>,
        status: HealthStatus,
        message: impl Into<String>,
        suggestion: impl Into<String>,
    ) -> Self {
        Self {
            key: key.into(),
            label: label.into(),
            status,
            message: message.into(),
            suggestion: suggestion.into(),
        }
    }

    fn ok(key: impl Into<String>, label: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(key, label, HealthStatus::Ok, message, "")
    }

    fn warn(
        key: impl Into<String>,
        label: impl Into<String>,
        message: impl Into<String>,
        suggestion: impl Into<String>,
    ) -> Self {
        Self::new(key, label, HealthStatus::Warn, message, suggestion)
    }

    fn error(
        key: impl Into<String>,
        label: impl Into<String>,
        message: impl Into<String>,
        suggestion: impl Into<String>,
    ) -> Self {
        Self::new(key, label, HealthStatus::Error, message, suggestion)
    }
}

// ---------------------------------------------------------------------------
// 端口状态
// ---------------------------------------------------------------------------

/// 端口三态：空闲 / 本应用占用 / 外部进程占用。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PortStatus {
    Free,
    OccupiedExternal,
    App,
}

/// 纯判定函数：是否监听 + 是否由本应用托管。
///
/// 本应用未监听时一律视为空闲；监听且由 SidecarManager / 代理运行态确认归属时
/// 视为 App，否则视为外部占用。无法判断的探测结果不进入此函数，由调用方单独标记。
pub fn classify_port(listening: bool, app_owned: bool) -> PortStatus {
    if !listening {
        PortStatus::Free
    } else if app_owned {
        PortStatus::App
    } else {
        PortStatus::OccupiedExternal
    }
}

struct PortCheck {
    port: u16,
    key: &'static str,
    label: &'static str,
    engine: &'static str,
}

const PORT_CHECKS: [PortCheck; 3] = [
    PortCheck {
        port: 7890,
        key: "port-7890",
        label: "mihomo 代理端口 7890",
        engine: "mihomo",
    },
    PortCheck {
        port: 6800,
        key: "port-6800",
        label: "aria2 下载端口 6800",
        engine: "aria2c",
    },
    PortCheck {
        port: 5244,
        key: "port-5244",
        label: "OpenList 网盘端口 5244",
        engine: "OpenList",
    },
];

/// `Some(true)` = 已监听，`Some(false)` = 空闲，`None` = 无法可靠判断。
///
/// 先尝试绑定回环地址：绑定成功说明端口空闲；绑定失败后再用 TCP connect 确认
/// 是否真的有进程在监听（某些 Windows 保留端口会出现“绑定失败但无人监听”）。
fn probe_port(port: u16) -> Option<bool> {
    if TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok() {
        return Some(false);
    }
    if crate::proxy::port_is_listening(port) {
        Some(true)
    } else {
        None
    }
}

struct OwnedPorts {
    ports: HashSet<u16>,
    /// SidecarManager 是否可读；读不到时不能武断判定“外部进程占用”。
    reliable: bool,
}

fn check_ports(owned: &OwnedPorts) -> Vec<EnvHealthItem> {
    PORT_CHECKS
        .iter()
        .map(|check| {
            match probe_port(check.port) {
                Some(false) => EnvHealthItem::ok(
                    check.key,
                    check.label,
                    format!("端口 {} 空闲，{} 可以随时启动", check.port, check.engine),
                ),
                Some(true) => match classify_port(true, owned.ports.contains(&check.port)) {
                    PortStatus::App => EnvHealthItem::ok(
                        check.key,
                        check.label,
                        format!("端口 {} 由本应用（{}）占用，运行正常", check.port, check.engine),
                    ),
                    PortStatus::OccupiedExternal if owned.reliable => EnvHealthItem::warn(
                        check.key,
                        check.label,
                        format!(
                            "外部进程冲突：端口 {} 已被其他进程监听，{} 可能无法启动",
                            check.port, check.engine
                        ),
                        format!(
                            "可在「网络工具 → 端口」定位占用进程；如非必需，请关闭该进程或调整 {} 的监听端口",
                            check.engine
                        ),
                    ),
                    PortStatus::OccupiedExternal => EnvHealthItem::warn(
                        check.key,
                        check.label,
                        format!(
                            "端口 {} 已监听，但无法确认是否由本应用占用",
                            check.port
                        ),
                        "请打开「网络工具 → 端口」核对占用进程后再决定是否处理",
                    ),
                    PortStatus::Free => unreachable!("probe_port 已确认端口处于监听状态"),
                },
                None => EnvHealthItem::warn(
                    check.key,
                    check.label,
                    format!(
                        "端口 {} 绑定失败，但 TCP 连接探测无响应，无法判断占用方",
                        check.port
                    ),
                    "稍后重试；若持续出现，请检查 Windows 保留端口范围（netsh int ipv4 show excludedportrange protocol=tcp）",
                ),
            }
        })
        .collect()
}

/// 汇总本应用托管的端口：SidecarManager 的端口映射 + TUN 模式 mihomo + 托管 aria2。
fn collect_owned_ports(app: &tauri::AppHandle) -> OwnedPorts {
    let mut owned = HashSet::new();
    let manager = app.try_state::<SidecarManager>();
    let reliable = manager.is_some();
    if let Some(manager) = manager {
        for entry in manager.list() {
            if entry.running {
                if let Some(port) = entry.port {
                    owned.insert(port);
                }
            }
        }
    }
    // TUN 模式由提权 helper 启动独立 mihomo，不在 SidecarManager 里；用代理运行态补足。
    let proxy = crate::proxy::proxy_state_snapshot();
    if proxy.running && proxy.tun_enabled && proxy.mixed_port != 0 {
        owned.insert(proxy.mixed_port);
    }
    OwnedPorts {
        ports: owned,
        reliable,
    }
}

// ---------------------------------------------------------------------------
// 核心组件
// ---------------------------------------------------------------------------

/// 组件体检顺序固定，方便前端与用户按业务顺序阅读。
const COMPONENT_ORDER: [&str; 7] = [
    "mihomo", "aria2c", "openlist", "ytdlp", "ffmpeg", "pandoc", "ncmdump",
];

/// 组件缺失统一为黄色警告：核心引擎可按需下载，重型组件（ffmpeg/pandoc）更是按需安装。
pub fn component_status_level(installed: bool) -> HealthStatus {
    if installed {
        HealthStatus::Ok
    } else {
        HealthStatus::Warn
    }
}

fn check_components(config: &AppConfig) -> Vec<EnvHealthItem> {
    let specs = core_component_specs();
    let mut items = Vec::with_capacity(COMPONENT_ORDER.len());
    for id in COMPONENT_ORDER {
        let Some(spec) = specs.iter().find(|spec| spec.id == id) else {
            continue;
        };
        // resolve_component_binary 负责三级路径解析（componentPaths → <root>/<id>/ → <root>/）
        // 并复用 components 模块的版本探测缓存；这里只检查是否已安装，不启动引擎进程。
        let resolved = resolve_component_binary(id, config);
        let status = component_status_level(resolved.installed);
        let key = format!("component-{id}");
        let (message, suggestion) = if resolved.installed {
            let version = resolved
                .version
                .as_deref()
                .filter(|value| !value.trim().is_empty())
                .map(|value| format!(" · v{value}"))
                .unwrap_or_default();
            (format!("已安装{version}"), String::new())
        } else {
            let heavy = spec.kind == "heavy";
            (
                if heavy {
                    "未安装（重型按需组件，仅在使用对应功能时需要）".to_string()
                } else {
                    "未安装（需要时可在组件管理下载）".to_string()
                },
                format!("前往「组件管理」下载 {}", spec.file_name),
            )
        };
        items.push(EnvHealthItem::new(
            key,
            spec.name.clone(),
            status,
            message,
            suggestion,
        ));
    }
    items
}

// ---------------------------------------------------------------------------
// 数据目录 / ut-helper
// ---------------------------------------------------------------------------

/// 在数据目录写读删一个 `.health` 临时文件，验证真实可写性。
pub fn probe_data_dir(data_dir: &Path) -> Result<(), String> {
    let _guard = DATA_PROBE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    fs::create_dir_all(data_dir).map_err(|err| format!("创建数据目录失败：{err}"))?;
    let probe_path = data_dir.join(HEALTH_FILE_NAME);
    fs::write(&probe_path, HEALTH_FILE_CONTENT)
        .map_err(|err| format!("写入检测文件失败：{err}"))?;
    let bytes = match fs::read(&probe_path) {
        Ok(bytes) => bytes,
        Err(err) => {
            let _ = fs::remove_file(&probe_path);
            return Err(format!("读取检测文件失败：{err}"));
        }
    };
    if let Err(err) = fs::remove_file(&probe_path) {
        return Err(format!("检测文件写入成功但删除失败：{err}"));
    }
    if bytes != HEALTH_FILE_CONTENT {
        return Err("检测文件内容校验失败".to_string());
    }
    Ok(())
}

/// ut-helper 候选路径：环境变量覆盖 → 应用目录 → 资源目录。
pub fn helper_candidates(app_dir: &Path, resource_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let mut push = |path: PathBuf| {
        if !path.as_os_str().is_empty() && !candidates.iter().any(|existing| existing == &path) {
            candidates.push(path);
        }
    };
    if let Some(custom) = std::env::var_os("USEFUL_TOOL_HELPER") {
        push(PathBuf::from(custom));
    }
    push(app_dir.join(HELPER_FILE_NAME));
    if let Some(resource_dir) = resource_dir {
        push(resource_dir.join(HELPER_FILE_NAME));
        push(resource_dir.join("bin").join(HELPER_FILE_NAME));
    }
    candidates
}

/// 返回第一个真实存在的 ut-helper 路径。
pub fn locate_helper(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates
        .iter()
        .find(|candidate| candidate.is_file())
        .cloned()
}

fn check_data_dir(data_dir: &Path) -> EnvHealthItem {
    match probe_data_dir(data_dir) {
        Ok(()) => EnvHealthItem::ok(
            "data-dir",
            "数据目录读写权限",
            format!("数据目录可读写：{}", data_dir.display()),
        ),
        Err(message) => EnvHealthItem::error(
            "data-dir",
            "数据目录读写权限",
            message,
            "检查目录权限与磁盘剩余空间；必要时在设置中更换数据目录或以便携模式启动",
        ),
    }
}

fn check_helper(app_dir: &Path, resource_dir: Option<&Path>) -> EnvHealthItem {
    let candidates = helper_candidates(app_dir, resource_dir);
    match locate_helper(&candidates) {
        Some(path) => EnvHealthItem::ok(
            "ut-helper",
            "ut-helper 提权助手",
            format!("已找到：{}", path.display()),
        ),
        None => EnvHealthItem::warn(
            "ut-helper",
            "ut-helper 提权助手",
            "未找到 ut-helper.exe，TUN 模式与部分系统维护功能不可用",
            "请确认安装包完整解压；开发环境请先构建 crates/ut-helper 并把产物放到应用目录",
        ),
    }
}

// ---------------------------------------------------------------------------
// 命令入口
// ---------------------------------------------------------------------------

/// 一键环境自检：端口 → 核心组件 → 数据目录 → ut-helper。
///
/// 所有阻塞探测都在 `run_blocking` 内完成，避免卡住 Tauri 主线程。
#[tauri::command]
pub async fn env_health_check(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<EnvHealthItem>, String> {
    let config = state
        .config
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let data_dir = state.data_dir.clone();

    let app_for_ports = app.clone();
    let ports_task = crate::async_util::run_blocking("diagnostics.ports", move || {
        let owned = collect_owned_ports(&app_for_ports);
        check_ports(&owned)
    });

    let config_for_components = config.clone();
    let components_task = crate::async_util::run_blocking("diagnostics.components", move || {
        check_components(&config_for_components)
    });

    let data_dir_for_check = data_dir;
    let data_task = crate::async_util::run_blocking("diagnostics.data_dir", move || {
        check_data_dir(&data_dir_for_check)
    });

    let app_for_helper = app.clone();
    let helper_task = crate::async_util::run_blocking("diagnostics.helper", move || {
        let resource_dir = app_for_helper.path().resource_dir().ok();
        let app_dir = std::env::current_exe()
            .ok()
            .and_then(|path| path.parent().map(Path::to_path_buf))
            .unwrap_or_else(|| PathBuf::from("."));
        check_helper(&app_dir, resource_dir.as_deref())
    });

    let (ports, components, data_dir_item, helper_item) =
        tokio::join!(ports_task, components_task, data_task, helper_task);

    let mut items = Vec::with_capacity(12);
    items.extend(ports?);
    items.extend(components?);
    items.push(data_dir_item?);
    items.push(helper_item?);
    Ok(items)
}

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_temp_dir(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "useful-tool-diagnostics-{tag}-{}",
            std::process::id()
        ))
    }

    #[test]
    fn classify_port_free_when_not_listening() {
        assert_eq!(classify_port(false, false), PortStatus::Free);
        assert_eq!(classify_port(false, true), PortStatus::Free);
    }

    #[test]
    fn classify_port_app_when_owned() {
        assert_eq!(classify_port(true, true), PortStatus::App);
    }

    #[test]
    fn classify_port_external_when_foreign() {
        assert_eq!(classify_port(true, false), PortStatus::OccupiedExternal);
    }

    #[test]
    fn data_dir_probe_writes_and_removes_health_file() {
        let root = unique_temp_dir("data");
        let _ = fs::remove_dir_all(&root);
        let data_dir = root.join("data");
        probe_data_dir(&data_dir).expect("临时数据目录应可写");
        assert!(data_dir.is_dir());
        assert!(!data_dir.join(HEALTH_FILE_NAME).exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn helper_lookup_missing_returns_none() {
        let root = unique_temp_dir("helper-missing");
        let _ = fs::remove_dir_all(&root);
        let candidates = vec![
            root.join(HELPER_FILE_NAME),
            root.join("resources").join(HELPER_FILE_NAME),
        ];
        assert!(locate_helper(&candidates).is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn helper_lookup_finds_existing_binary() {
        let root = unique_temp_dir("helper-found");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let helper = root.join(HELPER_FILE_NAME);
        fs::write(&helper, b"fake-helper").unwrap();
        assert_eq!(locate_helper(&[helper.clone()]), Some(helper));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn component_missing_is_warn() {
        assert_eq!(component_status_level(false), HealthStatus::Warn);
        assert_eq!(component_status_level(true), HealthStatus::Ok);
    }

    #[test]
    fn env_health_item_serializes_lowercase_status() {
        let item = EnvHealthItem::ok("port-7890", "mihomo 代理端口", "端口空闲");
        let value = serde_json::to_value(&item).unwrap();
        assert_eq!(value["key"], "port-7890");
        assert_eq!(value["status"], "ok");
        assert_eq!(value["message"], "端口空闲");
    }
}
