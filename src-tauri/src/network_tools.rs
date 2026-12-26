//! Phase 2A · 网络工具（useful.network-tools）的真实 Rust 后端。
//!
//! 三块能力：
//! 1. 原生端口表：Windows IP Helper API（GetExtendedTcpTable / GetExtendedUdpTable），
//!    不调用 netstat.exe；进程名走 QueryFullProcessImageNameW + Toolhelp 快照兜底。
//! 2. 一键修复：NetworkTools 页面 6 个修复 id → helper 白名单 action，逐项调用
//!    helper_client::call_helper，并通过 `useful-tool://network-repair-progress` 播报。
//! 3. Hosts 方案：`<dataDir>/hosts-profiles.json` 持久化、多选合并预览、hosts.apply/restore。
//!
//! 权限边界：主进程永远普通用户；需要特权的操作只传固定 action 给 ut-helper。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::app_state::AppState;
use crate::{helper_client, logger};

/// logger::log_with_app 的 module 字段。
pub const NETWORK_TOOLS_MODULE: &str = "network-tools";

/* ============================================================================
A. 原生端口表
========================================================================== */

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortEntry {
    /// "tcp" | "udp"（小写，固定枚举值）。
    pub protocol: String,
    pub local_address: String,
    pub local_port: u16,
    /// 监听表通常为 None；有对端时是 "ip:port" 形式。
    pub remote_address: Option<String>,
    /// TCP 状态名（LISTEN 等）；UDP 无状态，固定 "LISTEN"。
    pub state: String,
    pub pid: u32,
    pub process_name: String,
    pub process_path: Option<String>,
    pub is_own_app: bool,
    /// 启发式：已知 sidecar 引擎进程名，或父进程是本进程。
    pub is_sidecar: bool,
    /// pid <= 4 或命中系统关键进程名单；这类进程拒绝释放。
    pub is_system_critical: bool,
}

/// 命中即拒绝 TerminateProcess 的 Windows 关键进程（比较时大小写不敏感）。
pub const SYSTEM_CRITICAL_PROCESS_NAMES: &[&str] = &[
    "system",
    "registry",
    "memory compression",
    "system idle process",
    "secure system",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "winlogon.exe",
    "services.exe",
    "lsass.exe",
    "svchost.exe",
    "dwm.exe",
    "fontdrvhost.exe",
    "lsaiso.exe",
    "lsm.exe",
];

/// Useful Tool / 核心引擎的 sidecar 进程名（启发式，只用于 UI 高亮，不参与安全判断）。
pub const SIDECAR_PROCESS_NAMES: &[&str] = &[
    "useful-tool-sidecar.exe",
    "mihomo.exe",
    "aria2c.exe",
    "openlist.exe",
    "yt-dlp.exe",
    "ncmdump.exe",
    "ffmpeg.exe",
    "pandoc.exe",
    "translucenttb.exe",
];

fn process_basename(process_name: &str) -> &str {
    process_name
        .rsplit(|c| c == '\\' || c == '/')
        .next()
        .unwrap_or(process_name)
}

/// 是否属于绝对不允许 TerminateProcess 的系统关键进程。
pub fn is_system_critical(pid: u32, process_name: &str) -> bool {
    if pid <= 4 {
        return true;
    }
    let name = process_basename(process_name).to_ascii_lowercase();
    SYSTEM_CRITICAL_PROCESS_NAMES.contains(&name.as_str())
}

fn is_sidecar_process(pid: u32, process_name: &str, parent_pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if parent_pid == std::process::id() && pid != std::process::id() {
        return true;
    }
    let name = process_basename(process_name).to_ascii_lowercase();
    if SIDECAR_PROCESS_NAMES.contains(&name.as_str()) {
        return true;
    }
    if let Ok(raw) = std::env::var("USEFUL_TOOL_SIDECAR_PIDS") {
        if raw
            .split(',')
            .filter_map(|part| part.trim().parse::<u32>().ok())
            .any(|candidate| candidate == pid)
        {
            return true;
        }
    }
    false
}

/// MIB_*ROW.dwLocalAddr 是网络字节序的 IPv4（在 little-endian 的 u32 值形如 0x0100007F）。
/// `u32::from_be` 把它还原成 Ipv4Addr 的大端整数表示。
pub fn format_ipv4(addr: u32) -> String {
    std::net::Ipv4Addr::from(u32::from_be(addr)).to_string()
}

pub fn format_ipv6(bytes: &[u8; 16]) -> String {
    std::net::Ipv6Addr::from(*bytes).to_string()
}

/// dwLocalPort / dwRemotePort：端口存在低 16 位，网络字节序。0x5000 → 80。
pub fn port_from_net_u32(raw: u32) -> u16 {
    u16::from_be(raw as u16)
}

fn tcp_state_name(state: u32) -> String {
    match state {
        1 => "CLOSED".to_string(),
        2 => "LISTEN".to_string(),
        3 => "SYN_SENT".to_string(),
        4 => "SYN_RCVD".to_string(),
        5 => "ESTABLISHED".to_string(),
        6 => "FIN_WAIT1".to_string(),
        7 => "FIN_WAIT2".to_string(),
        8 => "CLOSE_WAIT".to_string(),
        9 => "CLOSING".to_string(),
        10 => "LAST_ACK".to_string(),
        11 => "TIME_WAIT".to_string(),
        12 => "DELETE_TCB".to_string(),
        other => format!("STATE_{other}"),
    }
}

#[derive(Clone, Debug)]
struct RawPort {
    protocol: &'static str,
    local_address: String,
    local_port: u16,
    remote_address: Option<String>,
    state: String,
    pid: u32,
}

#[cfg(windows)]
fn get_extended_table_bytes(tcp: bool, ipv6: bool) -> Option<Vec<u8>> {
    use windows_sys::Win32::Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, GetExtendedUdpTable, TCP_TABLE_OWNER_PID_LISTENER, UDP_TABLE_OWNER_PID,
    };
    use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};

    let family = if ipv6 {
        AF_INET6 as u32
    } else {
        AF_INET as u32
    };
    let mut size: u32 = 0;
    // First call with NULL tells us the required byte size; a table can grow between
    // the size query and the real query, so retry a few times on ERROR_INSUFFICIENT_BUFFER.
    for _ in 0..4 {
        let mut buf: Vec<u8> = vec![0u8; size as usize];
        let table_ptr = if buf.is_empty() {
            std::ptr::null_mut()
        } else {
            buf.as_mut_ptr().cast::<std::ffi::c_void>()
        };
        let code = unsafe {
            if tcp {
                GetExtendedTcpTable(
                    table_ptr,
                    &mut size,
                    0,
                    family,
                    TCP_TABLE_OWNER_PID_LISTENER,
                    0,
                )
            } else {
                GetExtendedUdpTable(table_ptr, &mut size, 0, family, UDP_TABLE_OWNER_PID, 0)
            }
        };
        if code == NO_ERROR {
            return Some(buf);
        }
        if code != ERROR_INSUFFICIENT_BUFFER {
            return None;
        }
    }
    None
}

#[cfg(windows)]
fn table_entry_count(buf: &[u8]) -> usize {
    if buf.len() < 4 {
        return 0;
    }
    let mut head = [0u8; 4];
    head.copy_from_slice(&buf[..4]);
    u32::from_ne_bytes(head) as usize
}

#[cfg(windows)]
fn parse_tcp4_table(buf: &[u8]) -> Vec<RawPort> {
    use windows_sys::Win32::NetworkManagement::IpHelper::MIB_TCPROW_OWNER_PID;

    let row_size = std::mem::size_of::<MIB_TCPROW_OWNER_PID>();
    if buf.len() < 4 || row_size == 0 {
        return Vec::new();
    }
    let count = table_entry_count(buf).min((buf.len() - 4) / row_size);
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let offset = 4 + i * row_size;
        let row = unsafe {
            std::ptr::read_unaligned(buf.as_ptr().add(offset) as *const MIB_TCPROW_OWNER_PID)
        };
        let remote = if row.dwRemoteAddr == 0 && row.dwRemotePort == 0 {
            None
        } else {
            Some(format!(
                "{}:{}",
                format_ipv4(row.dwRemoteAddr),
                port_from_net_u32(row.dwRemotePort)
            ))
        };
        out.push(RawPort {
            protocol: "tcp",
            local_address: format_ipv4(row.dwLocalAddr),
            local_port: port_from_net_u32(row.dwLocalPort),
            remote_address: remote,
            state: tcp_state_name(row.dwState),
            pid: row.dwOwningPid,
        });
    }
    out
}

#[cfg(windows)]
fn parse_tcp6_table(buf: &[u8]) -> Vec<RawPort> {
    use windows_sys::Win32::NetworkManagement::IpHelper::MIB_TCP6ROW_OWNER_PID;

    let row_size = std::mem::size_of::<MIB_TCP6ROW_OWNER_PID>();
    if buf.len() < 4 || row_size == 0 {
        return Vec::new();
    }
    let count = table_entry_count(buf).min((buf.len() - 4) / row_size);
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let offset = 4 + i * row_size;
        let row = unsafe {
            std::ptr::read_unaligned(buf.as_ptr().add(offset) as *const MIB_TCP6ROW_OWNER_PID)
        };
        let remote_zero = row.ucRemoteAddr.iter().all(|b| *b == 0) && row.dwRemotePort == 0;
        let remote = if remote_zero {
            None
        } else {
            Some(format!(
                "[{}]:{}",
                format_ipv6(&row.ucRemoteAddr),
                port_from_net_u32(row.dwRemotePort)
            ))
        };
        out.push(RawPort {
            protocol: "tcp",
            local_address: format_ipv6(&row.ucLocalAddr),
            local_port: port_from_net_u32(row.dwLocalPort),
            remote_address: remote,
            state: tcp_state_name(row.dwState),
            pid: row.dwOwningPid,
        });
    }
    out
}

#[cfg(windows)]
fn parse_udp4_table(buf: &[u8]) -> Vec<RawPort> {
    use windows_sys::Win32::NetworkManagement::IpHelper::MIB_UDPROW_OWNER_PID;

    let row_size = std::mem::size_of::<MIB_UDPROW_OWNER_PID>();
    if buf.len() < 4 || row_size == 0 {
        return Vec::new();
    }
    let count = table_entry_count(buf).min((buf.len() - 4) / row_size);
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let offset = 4 + i * row_size;
        let row = unsafe {
            std::ptr::read_unaligned(buf.as_ptr().add(offset) as *const MIB_UDPROW_OWNER_PID)
        };
        out.push(RawPort {
            protocol: "udp",
            local_address: format_ipv4(row.dwLocalAddr),
            local_port: port_from_net_u32(row.dwLocalPort),
            remote_address: None,
            state: "LISTEN".to_string(),
            pid: row.dwOwningPid,
        });
    }
    out
}

#[cfg(windows)]
fn parse_udp6_table(buf: &[u8]) -> Vec<RawPort> {
    use windows_sys::Win32::NetworkManagement::IpHelper::MIB_UDP6ROW_OWNER_PID;

    let row_size = std::mem::size_of::<MIB_UDP6ROW_OWNER_PID>();
    if buf.len() < 4 || row_size == 0 {
        return Vec::new();
    }
    let count = table_entry_count(buf).min((buf.len() - 4) / row_size);
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let offset = 4 + i * row_size;
        let row = unsafe {
            std::ptr::read_unaligned(buf.as_ptr().add(offset) as *const MIB_UDP6ROW_OWNER_PID)
        };
        out.push(RawPort {
            protocol: "udp",
            local_address: format_ipv6(&row.ucLocalAddr),
            local_port: port_from_net_u32(row.dwLocalPort),
            remote_address: None,
            state: "LISTEN".to_string(),
            pid: row.dwOwningPid,
        });
    }
    out
}

/// QueryFullProcessImageNameW → 完整 exe 路径（带盘符）。失败返回 None。
#[cfg(windows)]
fn query_process_image_path(pid: u32) -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = vec![0u16; 32768];
        let mut len: u32 = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 || len == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }
}

/// Toolhelp 进程快照：pid → (exe 文件名, 父 pid)。作为取不到路径时的 name 兜底。
#[cfg(windows)]
fn process_snapshot_entries() -> std::collections::HashMap<u32, (String, u32)> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    let mut map = std::collections::HashMap::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
            return map;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snapshot, &mut entry);
        while ok != 0 {
            let end = entry
                .szExeFile
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..end]);
            map.insert(entry.th32ProcessID, (name, entry.th32ParentProcessID));
            ok = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
    }
    map
}

#[cfg(not(windows))]
fn process_name_for_pid(_pid: u32) -> Option<String> {
    None
}

#[cfg(windows)]
fn process_name_for_pid(pid: u32) -> Option<String> {
    if let Some((name, _)) = process_snapshot_entries().get(&pid) {
        if !name.is_empty() {
            return Some(name.clone());
        }
    }
    query_process_image_path(pid).map(|path| process_basename(&path).to_string())
}

/// 原生枚举当前 Windows 的 TCP 监听口 + UDP 绑定口。
///
/// - TCP: GetExtendedTcpTable(AF_INET / AF_INET6, TCP_TABLE_OWNER_PID_LISTENER)
/// - UDP: GetExtendedUdpTable(AF_INET / AF_INET6, UDP_TABLE_OWNER_PID)
///
/// 不启动 netstat.exe。任何单个 API 失败都只是该表为空，不会 panic。
#[cfg(windows)]
pub fn list_listening_ports() -> Vec<PortEntry> {
    let mut raws: Vec<RawPort> = Vec::new();
    for ipv6 in [false, true] {
        if let Some(buf) = get_extended_table_bytes(true, ipv6) {
            if ipv6 {
                raws.extend(parse_tcp6_table(&buf));
            } else {
                raws.extend(parse_tcp4_table(&buf));
            }
        }
        if let Some(buf) = get_extended_table_bytes(false, ipv6) {
            if ipv6 {
                raws.extend(parse_udp6_table(&buf));
            } else {
                raws.extend(parse_udp4_table(&buf));
            }
        }
    }

    let snapshot = process_snapshot_entries();
    let own_pid = std::process::id();
    let mut cache: std::collections::HashMap<u32, (String, Option<String>, u32)> =
        std::collections::HashMap::new();
    let mut out = Vec::with_capacity(raws.len());

    for raw in raws {
        let (name, path, parent_pid) = cache
            .entry(raw.pid)
            .or_insert_with(|| {
                let snap = snapshot.get(&raw.pid);
                let path = query_process_image_path(raw.pid);
                let name = path
                    .as_deref()
                    .map(process_basename)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| snap.map(|(name, _)| name.clone()))
                    .unwrap_or_default();
                let parent_pid = snap.map(|(_, parent)| *parent).unwrap_or(0);
                (name, path, parent_pid)
            })
            .clone();

        out.push(PortEntry {
            protocol: raw.protocol.to_string(),
            local_address: raw.local_address,
            local_port: raw.local_port,
            remote_address: raw.remote_address,
            state: raw.state,
            pid: raw.pid,
            process_name: name.clone(),
            process_path: path,
            is_own_app: raw.pid == own_pid,
            is_sidecar: is_sidecar_process(raw.pid, &name, parent_pid),
            is_system_critical: is_system_critical(raw.pid, &name),
        });
    }

    out.sort_by(|a, b| {
        let pa = if a.protocol == "tcp" { 0u8 } else { 1u8 };
        let pb = if b.protocol == "tcp" { 0u8 } else { 1u8 };
        (pa, a.local_port, a.local_address.as_str(), a.pid).cmp(&(
            pb,
            b.local_port,
            b.local_address.as_str(),
            b.pid,
        ))
    });
    out.dedup();
    out
}

#[cfg(not(windows))]
pub fn list_listening_ports() -> Vec<PortEntry> {
    Vec::new()
}

/// 安全地结束一个占用端口的进程。
///
/// 四道门：pid<=4 → 拒绝；pid==自己 → 拒绝；命中系统关键进程名单 → 拒绝；
/// 最后才 OpenProcess(PROCESS_TERMINATE) → TerminateProcess(1) → CloseHandle。
pub fn kill_process_safely(pid: u32) -> Result<(), String> {
    if pid == 0 || pid <= 4 {
        return Err(format!("拒绝：PID {pid} 属于系统关键进程，不可终止"));
    }
    if pid == std::process::id() {
        return Err("拒绝：不能终止 Useful Tool 自身进程".to_string());
    }
    if let Some(name) = process_name_for_pid(pid) {
        if is_system_critical(pid, &name) {
            return Err(format!("拒绝：{name}（PID {pid}）被标记为系统关键进程"));
        }
    }

    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, TerminateProcess, PROCESS_TERMINATE,
        };

        unsafe {
            let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if handle.is_null() {
                return Err(format!(
                    "OpenProcess(PID {pid}) 失败: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let ok = TerminateProcess(handle, 1);
            let err = std::io::Error::last_os_error();
            CloseHandle(handle);
            if ok == 0 {
                return Err(format!("TerminateProcess(PID {pid}) 失败: {err}"));
            }
            Ok(())
        }
    }
    #[cfg(not(windows))]
    {
        Err("仅 Windows 支持终止进程".to_string())
    }
}

#[tauri::command]
pub async fn network_ports() -> Vec<PortEntry> {
    crate::async_util::run_blocking("network.ports", list_listening_ports)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn network_kill_process(pid: u32) -> Result<bool, String> {
    let outcome =
        crate::async_util::run_blocking("network.kill_process", move || kill_process_safely(pid))
            .await?;
    outcome.map(|_| true)
}

/* ============================================================================
B. 一键修复
========================================================================== */

/// 与 src/pages/network/NetworkTools.tsx 的 REPAIR_ITEMS 一一对应：
/// (页面 id, 展示名, ut-helper 白名单 action)。
pub const REPAIR_ACTIONS: &[(&str, &str, &str)] = &[
    ("dns", "刷新 DNS 缓存", "net.flush_dns"),
    ("winsock", "重置 Winsock 目录", "net.reset_winsock"),
    ("tcpip", "重置 TCP/IP 协议栈", "net.reset_tcpip"),
    ("arp", "清理 ARP 缓存", "net.clear_arp"),
    ("winhttp", "清理残留系统代理配置", "net.reset_proxy"),
    ("adapter", "重置网络适配器", "net.reset_network_adapter"),
];

/// 需要重启才生效的 action（与页面「需重启」Badge 一致）。
const REPAIR_RESTART_ACTIONS: &[&str] = &[
    "net.reset_winsock",
    "net.reset_tcpip",
    "net.reset_network_adapter",
];

/// 页面 id 的常见别名（兼容旧调用/英文直译）。
const REPAIR_ALIASES: &[(&str, &str)] = &[
    ("flush_dns", "dns"),
    ("flush-dns", "dns"),
    ("net.flush_dns", "dns"),
    ("reset_winsock", "winsock"),
    ("reset-winsock", "winsock"),
    ("net.reset_winsock", "winsock"),
    ("reset_tcpip", "tcpip"),
    ("reset-tcpip", "tcpip"),
    ("tcp_ip", "tcpip"),
    ("net.reset_tcpip", "tcpip"),
    ("clear_arp", "arp"),
    ("clear-arp", "arp"),
    ("arp_cache", "arp"),
    ("net.clear_arp", "arp"),
    ("proxy", "winhttp"),
    ("reset_proxy", "winhttp"),
    ("reset-proxy", "winhttp"),
    ("system_proxy", "winhttp"),
    ("net.reset_proxy", "winhttp"),
    ("network_adapter", "adapter"),
    ("network-adapter", "adapter"),
    ("reset_adapter", "adapter"),
    ("net.reset_network_adapter", "adapter"),
];

/// 页面 id（含别名）→ helper action id；未知 id 返回 None。
pub fn repair_action_for_id(id: &str) -> Option<&'static str> {
    let key = id.trim().to_ascii_lowercase();
    if let Some((_, _, action)) = REPAIR_ACTIONS
        .iter()
        .find(|(candidate, _, _)| *candidate == key)
    {
        return Some(action);
    }
    let canonical = REPAIR_ALIASES
        .iter()
        .find(|(alias, _)| *alias == key)
        .map(|(_, canonical)| *canonical)?;
    REPAIR_ACTIONS
        .iter()
        .find(|(candidate, _, _)| *candidate == canonical)
        .map(|(_, _, action)| *action)
}

/// 纯映射结果（给 network_run_repair 和测试用）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RepairPlanStep {
    /// 归一化后的页面 id（canonical id）。
    pub id: String,
    pub name: String,
    /// Some(action) 才会真正调 helper；未知项为 None → status=skipped。
    pub action: Option<String>,
    pub requires_restart: bool,
}

/// 把页面传入的 items 清洗/去重后转成有序计划；未知 id 也保留为 action=None 的 skipped 项。
pub fn repair_plan_for(items: &[String]) -> Vec<RepairPlanStep> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut plan = Vec::new();
    for raw in items {
        let key = raw.trim().to_ascii_lowercase();
        if key.is_empty() {
            continue;
        }
        let action = repair_action_for_id(&key);
        let canonical = action.and_then(|a| {
            REPAIR_ACTIONS
                .iter()
                .find(|(_, _, candidate)| *candidate == a)
        });
        let (id, name) = match canonical {
            Some((id, name, _)) => ((*id).to_string(), (*name).to_string()),
            None => (key.clone(), raw.trim().to_string()),
        };
        if !seen.insert(id.clone()) {
            continue;
        }
        plan.push(RepairPlanStep {
            id,
            name,
            action: action.map(str::to_string),
            requires_restart: action
                .map(|a| REPAIR_RESTART_ACTIONS.contains(&a))
                .unwrap_or(false),
        });
    }
    plan
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkRepairStep {
    pub id: String,
    pub name: String,
    /// "ok" | "error" | "skipped"
    pub status: String,
    pub message: String,
    pub output: Option<Value>,
    pub requires_restart: bool,
}

pub const NETWORK_REPAIR_EVENT: &str = "useful-tool://network-repair-progress";

fn emit_repair_progress(app: &AppHandle, index: usize, total: usize, step: &NetworkRepairStep) {
    let payload = serde_json::json!({ "index": index, "total": total, "step": step });
    let _ = app.emit(NETWORK_REPAIR_EVENT, payload);
}

/// 按顺序逐项调用 helper。永不 panic（catch_unwind 兜底），每项都写 logger 并 emit 进度。
/// 阻塞的 helper 子进程调用整体放进 blocking 线程池，避免卡住 Tauri async runtime。
#[tauri::command]
pub async fn network_run_repair(app: AppHandle, items: Vec<String>) -> Vec<NetworkRepairStep> {
    let task_app = app.clone();
    crate::async_util::run_blocking("network.run_repair", move || {
        run_network_repair_blocking(&task_app, items)
    })
    .await
    .unwrap_or_default()
}

fn run_network_repair_blocking(app: &AppHandle, items: Vec<String>) -> Vec<NetworkRepairStep> {
    let plan = repair_plan_for(&items);
    let total = plan.len();
    let mut results: Vec<NetworkRepairStep> = Vec::with_capacity(total);

    if total == 0 {
        logger::log_with_app(
            &app,
            "WARN",
            NETWORK_TOOLS_MODULE,
            "一键修复收到空 items，未执行任何操作",
        );
        return results;
    }

    logger::log_with_app(
        &app,
        "INFO",
        NETWORK_TOOLS_MODULE,
        &format!("开始一键修复 · 共 {total} 项"),
    );

    for (index, plan_step) in plan.iter().enumerate() {
        let step = match &plan_step.action {
            None => NetworkRepairStep {
                id: plan_step.id.clone(),
                name: plan_step.name.clone(),
                status: "skipped".to_string(),
                message: format!("未知修复项，已跳过：{}", plan_step.id),
                output: None,
                requires_restart: plan_step.requires_restart,
            },
            Some(action) => {
                let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    helper_client::call_helper(action, serde_json::json!({}))
                }));
                match outcome {
                    Ok(Ok(value)) => NetworkRepairStep {
                        id: plan_step.id.clone(),
                        name: plan_step.name.clone(),
                        status: "ok".to_string(),
                        message: format!("{} 完成", plan_step.name),
                        output: Some(value),
                        requires_restart: plan_step.requires_restart,
                    },
                    Ok(Err(err)) => NetworkRepairStep {
                        id: plan_step.id.clone(),
                        name: plan_step.name.clone(),
                        status: "error".to_string(),
                        message: err,
                        output: None,
                        requires_restart: plan_step.requires_restart,
                    },
                    Err(_) => NetworkRepairStep {
                        id: plan_step.id.clone(),
                        name: plan_step.name.clone(),
                        status: "error".to_string(),
                        message: "helper 调用 panic（已捕获）".to_string(),
                        output: None,
                        requires_restart: plan_step.requires_restart,
                    },
                }
            }
        };

        let log_line = format!(
            "[{}/{}] {} → {} · {} · {}",
            index + 1,
            total,
            plan_step.name,
            plan_step.action.as_deref().unwrap_or("(skipped)"),
            step.status,
            step.message
        );
        match step.status.as_str() {
            "ok" => {
                logger::log_with_app(&app, "INFO", NETWORK_TOOLS_MODULE, &log_line);
            }
            "skipped" => {
                logger::log_with_app(&app, "WARN", NETWORK_TOOLS_MODULE, &log_line);
            }
            _ => {
                logger::log_with_app(&app, "ERROR", NETWORK_TOOLS_MODULE, &log_line);
            }
        }

        emit_repair_progress(&app, index, total, &step);
        results.push(step);
    }

    let ok_count = results.iter().filter(|s| s.status == "ok").count();
    let error_count = results.iter().filter(|s| s.status == "error").count();
    logger::log_with_app(
        &app,
        if error_count == 0 { "INFO" } else { "WARN" },
        NETWORK_TOOLS_MODULE,
        &format!("一键修复结束 · 成功 {ok_count} / 失败 {error_count} / 共 {total}"),
    );
    results
}

/* ============================================================================
C. Hosts 方案
========================================================================== */

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct HostsProfile {
    pub id: String,
    pub name: String,
    pub content: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct HostsProfilesFile {
    pub profiles: Vec<HostsProfile>,
    /// 上一次启用/选中的方案 id（信息性字段；真正的合并以每个 profile 的 enabled 为准）。
    pub active_profile_id: Option<String>,
}

pub const HOSTS_PROFILES_FILE_NAME: &str = "hosts-profiles.json";
pub const HOSTS_PROFILE_HEADER: &str = "# Managed by Useful Tool — generated hosts profile\n";
/// helper 协议对 hosts.apply 的请求上限是 512 KiB。
pub const MAX_HOSTS_APPLY_BYTES: usize = 512 * 1024;

pub fn hosts_profiles_file_path(data_dir: &Path) -> PathBuf {
    data_dir.join(HOSTS_PROFILES_FILE_NAME)
}

pub fn load_hosts_profiles_file(data_dir: &Path) -> HostsProfilesFile {
    let path = hosts_profiles_file_path(data_dir);
    let raw = match std::fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(_) => return HostsProfilesFile::default(),
    };
    let raw = raw.trim_start_matches('\u{feff}');
    if let Ok(file) = serde_json::from_str::<HostsProfilesFile>(raw) {
        return file;
    }
    match serde_json::from_str::<Vec<HostsProfile>>(raw) {
        Ok(profiles) => HostsProfilesFile {
            profiles,
            active_profile_id: None,
        },
        Err(_) => HostsProfilesFile::default(),
    }
}

pub fn load_hosts_profiles(data_dir: &Path) -> Vec<HostsProfile> {
    load_hosts_profiles_file(data_dir).profiles
}

fn sanitize_hosts_profiles(profiles: &[HostsProfile]) -> Vec<HostsProfile> {
    let mut out = Vec::with_capacity(profiles.len());
    let mut seen: HashSet<String> = HashSet::new();
    for (index, profile) in profiles.iter().enumerate() {
        let mut id = profile.id.trim().to_string();
        if id.is_empty() {
            id = format!("profile-{}", index + 1);
        }
        if !seen.insert(id.clone()) {
            continue;
        }
        let name = profile.name.trim();
        let name = if name.is_empty() {
            id.clone()
        } else {
            name.to_string()
        };
        let content = profile.content.replace("\r\n", "\n").replace('\r', "\n");
        out.push(HostsProfile {
            id,
            name,
            content,
            enabled: profile.enabled,
        });
    }
    out
}

pub fn save_hosts_profiles(data_dir: &Path, profiles: &[HostsProfile]) -> Result<(), String> {
    std::fs::create_dir_all(data_dir).map_err(|e| format!("create data dir: {e}"))?;
    let path = hosts_profiles_file_path(data_dir);
    let normalized = sanitize_hosts_profiles(profiles);
    let previous = load_hosts_profiles_file(data_dir);

    let active_profile_id = previous
        .active_profile_id
        .filter(|id| normalized.iter().any(|p| p.enabled && p.id == *id))
        .or_else(|| normalized.iter().find(|p| p.enabled).map(|p| p.id.clone()));

    let file = HostsProfilesFile {
        profiles: normalized,
        active_profile_id,
    };
    let raw = serde_json::to_string_pretty(&file)
        .map_err(|e| format!("serialize hosts profiles: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, raw.as_bytes()).map_err(|e| format!("write hosts profiles: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("rename hosts profiles: {e}"))?;
    Ok(())
}

fn normalize_hosts_line(raw: &str) -> Option<String> {
    let line = raw.trim().trim_start_matches('\u{feff}').trim();
    if line.is_empty() {
        return None;
    }
    if line == HOSTS_PROFILE_HEADER.trim() {
        return None;
    }
    // 上一轮 merge 生成的区块标题在二次合并时要去掉，避免套娃。
    if line.starts_with("# ===") && line.ends_with("===") {
        return None;
    }
    Some(line.to_string())
}

/// 把所有 enabled=true 的方案按传入顺序合并成一份 hosts 文本；始终以规范头开始。
pub fn merge_hosts_profiles(profiles: &[HostsProfile]) -> String {
    let mut out = String::from(HOSTS_PROFILE_HEADER);
    let mut seen: HashSet<String> = HashSet::new();
    for profile in profiles.iter().filter(|p| p.enabled) {
        let title = if profile.name.trim().is_empty() {
            profile.id.trim()
        } else {
            profile.name.trim()
        };
        out.push_str(&format!("# === {title} ===\n"));
        for raw in profile.content.lines() {
            if let Some(line) = normalize_hosts_line(raw) {
                // 普通记录全局去重（大小写不敏感）；注释行不参与去重。
                if !line.starts_with('#') && !seen.insert(line.to_lowercase()) {
                    continue;
                }
                out.push_str(&line);
                out.push('\n');
            }
        }
    }
    out
}

pub fn preview_hosts(profiles: &[HostsProfile]) -> String {
    merge_hosts_profiles(profiles)
}

/// 统计合并结果里的记录行（非空、非 # 注释）。
pub fn count_hosts_records(text: &str) -> usize {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .count()
}

fn find_string_field(value: &Value, keys: &[&str], depth: usize) -> Option<String> {
    if depth > 3 {
        return None;
    }
    if let Some(obj) = value.as_object() {
        for key in keys {
            if let Some(text) = obj.get(*key).and_then(Value::as_str) {
                if !text.is_empty() {
                    return Some(text.to_string());
                }
            }
        }
        for child in obj.values() {
            if let Some(found) = find_string_field(child, keys, depth + 1) {
                return Some(found);
            }
        }
    }
    if let Some(arr) = value.as_array() {
        for child in arr {
            if let Some(found) = find_string_field(child, keys, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

fn find_backup_path(value: &Value) -> Option<String> {
    find_string_field(
        value,
        &[
            "backupPath",
            "backup_path",
            "backupFile",
            "backup_file",
            "backup",
        ],
        0,
    )
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HostsApplyResult {
    pub ok: bool,
    pub message: String,
    pub backup_path: Option<String>,
    pub record_count: usize,
    pub output: Option<Value>,
}

#[tauri::command]
pub async fn hosts_profiles_list(app: AppHandle) -> Vec<HostsProfile> {
    let data_dir = app.state::<AppState>().data_dir.clone();
    crate::async_util::run_blocking("network.hosts_profiles_list", move || {
        load_hosts_profiles(&data_dir)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn hosts_profiles_save(
    state: State<'_, AppState>,
    profiles: Vec<HostsProfile>,
) -> Result<Vec<HostsProfile>, String> {
    let data_dir = state.data_dir.clone();
    let outcome = crate::async_util::run_blocking("network.hosts_profiles_save", move || {
        let normalized = sanitize_hosts_profiles(&profiles);
        save_hosts_profiles(&data_dir, &normalized)?;
        Ok(normalized)
    })
    .await?;
    outcome
}

#[tauri::command]
pub async fn hosts_profiles_preview(profiles: Vec<HostsProfile>) -> String {
    crate::async_util::run_blocking("network.hosts_profiles_preview", move || {
        preview_hosts(&profiles)
    })
    .await
    .unwrap_or_default()
}

/// 把（传入的或已保存的）多选方案合并后，经 helper 的 hosts.apply 写入。
/// profiles 为 Some 时先持久化再应用；None 时读 `<dataDir>/hosts-profiles.json`。
#[tauri::command]
pub async fn hosts_profiles_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    profiles: Option<Vec<HostsProfile>>,
) -> Result<HostsApplyResult, String> {
    let data_dir = state.data_dir.clone();
    let task_app = app.clone();
    let outcome = crate::async_util::run_blocking("network.hosts_profiles_apply", move || {
        hosts_profiles_apply_blocking(&task_app, &data_dir, profiles)
    })
    .await?;
    outcome
}

fn hosts_profiles_apply_blocking(
    app: &AppHandle,
    data_dir: &Path,
    profiles: Option<Vec<HostsProfile>>,
) -> Result<HostsApplyResult, String> {
    let list = match profiles {
        Some(list) => {
            let normalized = sanitize_hosts_profiles(&list);
            if let Err(err) = save_hosts_profiles(data_dir, &normalized) {
                logger::log_with_app(
                    &app,
                    "ERROR",
                    NETWORK_TOOLS_MODULE,
                    &format!("hosts profiles 保存失败: {err}"),
                );
                return Err(err);
            }
            normalized
        }
        None => load_hosts_profiles(data_dir),
    };

    if !list.iter().any(|p| p.enabled) {
        logger::log_with_app(
            &app,
            "WARN",
            NETWORK_TOOLS_MODULE,
            "hosts.apply 取消：没有启用的 Hosts 方案",
        );
        return Err("没有启用的 Hosts 方案".to_string());
    }

    let merged = merge_hosts_profiles(&list);
    if merged.len() > MAX_HOSTS_APPLY_BYTES {
        let message = format!(
            "合并后的 hosts 内容过大（{} 字节，上限 {} 字节）",
            merged.len(),
            MAX_HOSTS_APPLY_BYTES
        );
        logger::log_with_app(&app, "ERROR", NETWORK_TOOLS_MODULE, &message);
        return Err(message);
    }
    let record_count = count_hosts_records(&merged);

    match helper_client::call_helper("hosts.apply", serde_json::json!({ "content": merged })) {
        Ok(value) => {
            let backup_path = find_backup_path(&value);
            logger::log_with_app(
                &app,
                "INFO",
                NETWORK_TOOLS_MODULE,
                &format!(
                    "hosts.apply 成功 · {record_count} 条记录 · 备份 {}",
                    backup_path.as_deref().unwrap_or("(未返回)")
                ),
            );
            Ok(HostsApplyResult {
                ok: true,
                message: format!("Hosts 已应用 · {record_count} 条记录"),
                backup_path,
                record_count,
                output: Some(value),
            })
        }
        Err(err) => {
            logger::log_with_app(
                &app,
                "ERROR",
                NETWORK_TOOLS_MODULE,
                &format!("hosts.apply 失败: {err}"),
            );
            Err(err)
        }
    }
}

#[tauri::command]
pub async fn hosts_profiles_restore(app: AppHandle) -> Result<HostsApplyResult, String> {
    let task_app = app.clone();
    let outcome = crate::async_util::run_blocking("network.hosts_profiles_restore", move || {
        hosts_profiles_restore_blocking(&task_app)
    })
    .await?;
    outcome
}

fn hosts_profiles_restore_blocking(app: &AppHandle) -> Result<HostsApplyResult, String> {
    match helper_client::call_helper("hosts.restore", serde_json::json!({})) {
        Ok(value) => {
            logger::log_with_app(
                &app,
                "INFO",
                NETWORK_TOOLS_MODULE,
                "hosts.restore 成功 · 已用最近备份还原系统 hosts",
            );
            Ok(HostsApplyResult {
                ok: true,
                message: "Hosts 已从最近备份还原".to_string(),
                backup_path: find_backup_path(&value),
                record_count: 0,
                output: Some(value),
            })
        }
        Err(err) => {
            logger::log_with_app(
                &app,
                "ERROR",
                NETWORK_TOOLS_MODULE,
                &format!("hosts.restore 失败: {err}"),
            );
            Err(err)
        }
    }
}

/// 只读当前系统 hosts 文件（%SystemRoot%\\System32\\drivers\\etc\\hosts）。
pub fn read_system_hosts() -> std::result::Result<String, String> {
    let root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let path = root
        .join("System32")
        .join("drivers")
        .join("etc")
        .join("hosts");
    match std::fs::read(&path) {
        Ok(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(err) => Err(format!("读取系统 hosts 失败（{}）: {err}", path.display())),
    }
}

#[tauri::command]
pub async fn hosts_read_current() -> Result<String, String> {
    let outcome =
        crate::async_util::run_blocking("network.read_system_hosts", read_system_hosts).await?;
    outcome
}

/* ============================================================================
Command aliases（bridge.network 曾用两套命名；两套都保留可调用）
========================================================================== */

#[tauri::command]
pub async fn network_list_ports() -> Vec<PortEntry> {
    network_ports().await
}

#[tauri::command]
pub async fn network_hosts_profiles_list(app: AppHandle) -> Vec<HostsProfile> {
    hosts_profiles_list(app).await
}

#[tauri::command]
pub async fn network_hosts_profiles_save(
    state: State<'_, AppState>,
    profiles: Vec<HostsProfile>,
) -> Result<Vec<HostsProfile>, String> {
    hosts_profiles_save(state, profiles).await
}

#[tauri::command]
pub async fn network_hosts_profiles_preview(profiles: Vec<HostsProfile>) -> String {
    hosts_profiles_preview(profiles).await
}

#[tauri::command]
pub async fn network_hosts_profiles_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    profiles: Option<Vec<HostsProfile>>,
) -> Result<HostsApplyResult, String> {
    hosts_profiles_apply(app, state, profiles).await
}

#[tauri::command]
pub async fn network_hosts_profiles_restore(app: AppHandle) -> Result<HostsApplyResult, String> {
    hosts_profiles_restore(app).await
}

#[tauri::command]
pub async fn network_read_system_hosts() -> Result<String, String> {
    hosts_read_current().await
}

/* ============================================================================
D. Tests
========================================================================== */
mod tests {
    use super::*;

    #[allow(dead_code)]
    fn profile(id: &str, name: &str, content: &str, enabled: bool) -> HostsProfile {
        HostsProfile {
            id: id.to_string(),
            name: name.to_string(),
            content: content.to_string(),
            enabled,
        }
    }

    #[test]
    fn hosts_profiles_merge_respects_enabled() {
        let profiles = vec![
            profile(
                "a",
                "校园网",
                "10.14.0.1 eportal.campus.edu.cn\n# 认证门户",
                true,
            ),
            profile("b", "开发环境", "127.0.0.1 dev.local", false),
            profile("c", "去广告", "0.0.0.0 ad.doubleclick.net", true),
        ];
        let merged = merge_hosts_profiles(&profiles);
        assert!(merged.starts_with(HOSTS_PROFILE_HEADER));
        assert!(merged.contains("# === 校园网 ===\n"));
        assert!(merged.contains("10.14.0.1 eportal.campus.edu.cn"));
        assert!(merged.contains("# === 去广告 ===\n"));
        assert!(merged.contains("0.0.0.0 ad.doubleclick.net"));
        assert!(!merged.contains("dev.local"));
        assert!(!merged.contains("# === 开发环境 ==="));
        assert_eq!(count_hosts_records(&merged), 2);
        assert_eq!(preview_hosts(&profiles), merged);
    }

    #[test]
    fn hosts_profiles_merge_deduplicates_records() {
        let profiles = vec![
            profile("a", "A", "127.0.0.1 dup.local", true),
            profile("b", "B", "127.0.0.1 DUP.local", true),
        ];
        let merged = merge_hosts_profiles(&profiles);
        assert_eq!(merged.matches("dup.local").count(), 1);
        assert_eq!(count_hosts_records(&merged), 1);
    }

    #[test]
    fn hosts_profiles_roundtrip_in_temp_dir() {
        let dir = std::env::temp_dir().join(format!("useful-tool-hosts-{}", uuid::Uuid::new_v4()));
        let profiles = vec![
            profile("a", "校园网", "10.14.0.1 eportal.campus.edu.cn", true),
            profile("b", "开发环境", "127.0.0.1 dev.local", false),
        ];
        save_hosts_profiles(&dir, &profiles).unwrap();
        assert!(hosts_profiles_file_path(&dir).ends_with("hosts-profiles.json"));
        let loaded = load_hosts_profiles(&dir);
        assert_eq!(loaded, profiles);
        let raw = std::fs::read_to_string(hosts_profiles_file_path(&dir)).unwrap();
        let json: Value = serde_json::from_str(&raw).unwrap();
        assert!(json.get("profiles").is_some());
        assert!(json.get("activeProfileId").is_some());
        assert_eq!(json["profiles"][0]["enabled"], true);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn repair_plan_maps_all_checked_ids() {
        // NetworkTools.tsx 的「一键修复」全部 6 个可勾选项。
        let ids: Vec<String> = ["dns", "winsock", "tcpip", "arp", "winhttp", "adapter"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let plan = repair_plan_for(&ids);
        assert_eq!(plan.len(), 6);
        assert_eq!(plan[0].action.as_deref(), Some("net.flush_dns"));
        assert_eq!(plan[1].action.as_deref(), Some("net.reset_winsock"));
        assert_eq!(plan[2].action.as_deref(), Some("net.reset_tcpip"));
        assert_eq!(plan[3].action.as_deref(), Some("net.clear_arp"));
        assert_eq!(plan[4].action.as_deref(), Some("net.reset_proxy"));
        assert_eq!(plan[5].action.as_deref(), Some("net.reset_network_adapter"));
        assert!(plan[0].requires_restart == false);
        assert!(plan[1].requires_restart);
        assert!(plan[2].requires_restart);
        assert!(plan[5].requires_restart);
        for (id, name, action) in REPAIR_ACTIONS {
            assert_eq!(repair_action_for_id(id), Some(*action));
            assert_eq!(repair_plan_for(&[id.to_string()])[0].name, *name);
        }
    }

    #[test]
    fn repair_plan_aliases_dedupe_and_unknown() {
        let ids: Vec<String> = ["proxy", "winhttp", "bogus", "dns", "net.flush_dns"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let plan = repair_plan_for(&ids);
        assert_eq!(plan.len(), 3);
        assert_eq!(plan[0].id, "winhttp");
        assert_eq!(plan[0].action.as_deref(), Some("net.reset_proxy"));
        assert_eq!(plan[1].action, None);
        assert_eq!(plan[1].id, "bogus");
        assert_eq!(plan[2].id, "dns");
        assert_eq!(repair_action_for_id("proxy"), Some("net.reset_proxy"));
        assert_eq!(repair_action_for_id("no-such-id"), None);
    }

    #[test]
    fn port_listing_does_not_panic_on_windows() {
        let ports = list_listening_ports();
        for entry in &ports {
            assert!(entry.protocol == "tcp" || entry.protocol == "udp");
            assert!(entry.local_port > 0);
        }
        #[cfg(windows)]
        assert!(!ports.is_empty(), "Windows 上应能枚举到至少一个监听端口");
    }

    #[test]
    fn system_critical_pid_guard() {
        assert!(kill_process_safely(0).is_err());
        assert!(kill_process_safely(4).is_err());
        assert!(kill_process_safely(std::process::id()).is_err());
        assert!(is_system_critical(4, "System"));
        assert!(is_system_critical(9999, "lsass.exe"));
        assert!(is_system_critical(
            9999,
            "C:\\Windows\\System32\\svchost.exe"
        ));
        assert!(!is_system_critical(9999, "notepad.exe"));
    }

    #[test]
    fn ipv4_conversion_matches_windows_network_order() {
        assert_eq!(format_ipv4(0x0100_007F), "127.0.0.1");
        assert_eq!(format_ipv4(0), "0.0.0.0");
        assert_eq!(port_from_net_u32(0x5000), 80);
        assert_eq!(port_from_net_u32(0x0100), 1);
        assert_eq!(tcp_state_name(2), "LISTEN");
    }

    #[test]
    fn port_entry_serializes_camel_case() {
        let entry = PortEntry {
            protocol: "tcp".into(),
            local_address: "127.0.0.1".into(),
            local_port: 8080,
            remote_address: None,
            state: "LISTEN".into(),
            pid: 1234,
            process_name: "demo.exe".into(),
            process_path: Some("C:\\demo.exe".into()),
            is_own_app: false,
            is_sidecar: false,
            is_system_critical: false,
        };
        let value = serde_json::to_value(&entry).unwrap();
        assert_eq!(value["localAddress"], "127.0.0.1");
        assert_eq!(value["localPort"], 8080);
        assert_eq!(value["isOwnApp"], false);
        assert_eq!(value["isSystemCritical"], false);
        assert_eq!(value["isSidecar"], false);
        assert!(value.get("local_address").is_none());
    }
}
