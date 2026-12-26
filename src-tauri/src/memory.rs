//! Phase 2A — 真实内存遥测、内存清理编排与自动清理策略。
//!
//! 数据来源（Windows）：
//! - `GlobalMemoryStatusEx`：物理内存总量 / 可用量 / `dwMemoryLoad`，给出
//!   `total_mb`、`available_mb`、`used_mb`、`usage_percent`。
//! - `GetPerformanceInfo`：`SystemCache`、`CommitTotal`、`CommitLimit`、
//!   `ProcessCount`、`HandleCount`、`ThreadCount`，按 `PageSize` 换算为 MB / 个数。
//!
//! 诚实性说明（estimates — 不是精确测量）：
//! - Windows 没有公开的「待机列表大小」查询 API。`standby_estimate_mb`（兼容字段
//!   `standby_mb`）只是把 `system_cache_mb / 2` 当作数量级提示的**粗略估算**，
//!   不是测量值，不能用于精确判断；`system_cache_mb` / `cache_mb` 本身是
//!   `GetPerformanceInfo.SystemCache * PageSize` 的真实读数。
//! - 「已修改页面列表」同样没有公开 API 可读：`modified_mb` 恒为 0，表示未知 /
//!   不可得，不伪造数据。
//! - `GlobalMemoryStatusEx` 失败或非 Windows：返回零值 + `source: "fallback"`，不冒充
//!   真实数据。`GetPerformanceInfo` 单独失败时保留真实内存总量 / 用量，性能字段为 0。
//!
//! 对外命令（由 lib.rs 的 `generate_handler!` 注册）：
//! - `memory_get_telemetry() -> MemoryTelemetry`
//! - `memory_clean_now(app: tauri::AppHandle, state: tauri::State<'_, AppState>,
//!    areas: Option<Vec<String>>) -> Result<MemoryCleanResult, String>`
//! - `memory_history_command() -> Vec<MemoryHistoryEntry>`（可选注册）
//!
//! `memory_get_telemetry` 是高频探测：内置 400ms 进程内 TTL 缓存 +
//! `tokio::sync::Mutex` single-flight；内存清理（命令/快捷键/托盘/自动策略）
//! 完成后会 bust 缓存，避免读到清理前的旧快照。
//!
//! 事件：
//! - `useful-tool://memory-telemetry` → `MemoryTelemetry`
//! - `useful-tool://memory-history`   → 完整历史快照 `Vec<MemoryHistoryEntry>`（旧 → 新）

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

pub const MEMORY_TELEMETRY_EVENT: &str = "useful-tool://memory-telemetry";
pub const MEMORY_HISTORY_EVENT: &str = "useful-tool://memory-history";

/// 阈值自动清理的防抖冷却：两次自动尝试之间至少间隔 120 秒。
pub const AUTO_CLEAN_COOLDOWN_MS: u64 = 120_000;
pub const MEMORY_HISTORY_LIMIT: usize = 50;
pub const MEMORY_POLL_VISIBLE_MS: u64 = 2_000;
pub const MEMORY_POLL_HIDDEN_MS: u64 = 10_000;
/// 高频探测 `memory_get_telemetry` 的进程内 TTL 缓存（毫秒）。
/// 前端页面/托盘短时间内的重复调用直接复用同一份采样，避免反复打 Win32 API。
pub const MEMORY_TELEMETRY_CACHE_TTL_MS: u64 = 400;
/// `schedule == "interval"`（每 30 分钟）的间隔。
pub const SCHEDULE_INTERVAL_MS: u64 = 30 * 60 * 1000;
/// `schedule == "daily"` 的间隔（自上次定时清理起 24 小时；不是墙钟 04:00 闹钟）。
pub const SCHEDULE_DAILY_MS: u64 = 24 * 60 * 60 * 1000;

const BYTES_PER_MB: u64 = 1024 * 1024;

/// 当前 Unix 毫秒时间戳。
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 内存遥测快照（camelCase 序列化给前端）。
///
/// 字段来源见模块头注释。`standby_*` 是估算值（estimates），`modified_mb`
/// 在公开 API 下不可得，恒为 0。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryTelemetry {
    /// 物理内存总量：`ullTotalPhys / 1 MiB`。
    pub total_mb: u64,
    /// 已用 = `total_mb - available_mb`（舍入后的 MB 口径）。
    pub used_mb: u64,
    /// 可用：`ullAvailPhys / 1 MiB`。
    pub available_mb: u64,
    /// 占用百分比（0..=100，两位小数），由 `used_mb / total_mb` 计算。
    pub usage_percent: f64,
    /// 系统缓存（`GetPerformanceInfo.SystemCache * PageSize`，真实读数）。
    /// `system_cache_mb` 是同值别名。
    pub cache_mb: u64,
    /// **估算值**，不是测量结果：= `system_cache_mb / 2`。
    /// 等同于 `standby_estimate_mb`，保留该字段名以兼容遥测结构。
    pub standby_mb: u64,
    /// 已修改页面列表：公开 API 不可得，恒为 0（unknown，不伪造）。
    pub modified_mb: u64,
    /// 进程数：`GetPerformanceInfo.ProcessCount`。
    pub process_count: u32,
    /// Unix 毫秒时间戳。
    pub timestamp_ms: u64,
    /// `"windows"` = 真实 Win32 采样；`"fallback"` = 采样不可用时的零值占位。
    pub source: String,

    /// 同 `cache_mb`：来自 `GetPerformanceInfo.SystemCache * PageSize` 的真实读数。
    #[serde(default)]
    pub system_cache_mb: u64,
    /// `system_cache_mb / 2` 的**粗略估算**（estimates），不可当作精确待机列表大小。
    #[serde(default)]
    pub standby_estimate_mb: u64,
    /// 提交内存（`GetPerformanceInfo.CommitTotal * PageSize`）。
    #[serde(default)]
    pub commit_mb: u64,
    /// 提交上限（`GetPerformanceInfo.CommitLimit * PageSize`）。
    #[serde(default)]
    pub commit_limit_mb: u64,
    /// 进程句柄数（`GetPerformanceInfo.HandleCount`）。
    #[serde(default)]
    pub handle_count: u32,
    /// 线程数（`GetPerformanceInfo.ThreadCount`）。
    #[serde(default)]
    pub thread_count: u32,
    /// 系统页大小，字节（`GetPerformanceInfo.PageSize`）。
    #[serde(default)]
    pub page_size_bytes: u64,
}

// ---------------------------------------------------------------------------
// 高频遥测缓存 + single-flight
// ---------------------------------------------------------------------------

/// 进程内单值 TTL 缓存：`get` 只在 `now_ms - stored_at < ttl_ms` 时命中。
///
/// 只做短小的快照 bookkeeping（std `Mutex` 持锁时间不跨 await），真正的
/// 并发去重由 [`MEMORY_TELEMETRY_FLIGHT`]（`tokio::sync::Mutex`）负责。
#[derive(Debug)]
pub struct TtlCache<T> {
    ttl_ms: u64,
    entry: Option<(u64, T)>,
}

impl<T> TtlCache<T> {
    pub fn new(ttl_ms: u64) -> Self {
        Self {
            ttl_ms,
            entry: None,
        }
    }

    pub fn ttl_ms(&self) -> u64 {
        self.ttl_ms
    }
}

impl<T: Clone> TtlCache<T> {
    /// 命中返回克隆值；等于 TTL 边界即视为过期。
    pub fn get(&self, now_ms: u64) -> Option<T> {
        let (stored_at, value) = self.entry.as_ref()?;
        if now_ms.saturating_sub(*stored_at) < self.ttl_ms {
            Some(value.clone())
        } else {
            None
        }
    }

    pub fn put(&mut self, now_ms: u64, value: T) {
        self.entry = Some((now_ms, value));
    }

    pub fn clear(&mut self) {
        self.entry = None;
    }
}

static MEMORY_TELEMETRY_CACHE: Lazy<Mutex<TtlCache<MemoryTelemetry>>> =
    Lazy::new(|| Mutex::new(TtlCache::new(MEMORY_TELEMETRY_CACHE_TTL_MS)));
/// 异步单飞锁：同一时刻只允许一个真实采样，其余并发调用等锁后优先读缓存。
static MEMORY_TELEMETRY_FLIGHT: Lazy<tokio::sync::Mutex<()>> =
    Lazy::new(|| tokio::sync::Mutex::new(()));

/// 清除遥测缓存；内存清理等写操作会改变真实内存状态，必须调用。
pub fn invalidate_memory_telemetry_cache() {
    MEMORY_TELEMETRY_CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear();
}

/// 先查 TTL 缓存，未命中则抢异步单飞锁并二次检查；只有真正执行 `sample` 的
/// 那一路会写回缓存。`sample` 返回 future，便于生产代码把阻塞采样塞进
/// `spawn_blocking`，也便于单测注入计数/延迟。
async fn get_or_sample<T, S, F>(
    cache: &Mutex<TtlCache<T>>,
    flight: &tokio::sync::Mutex<()>,
    now_ms: u64,
    sample: S,
) -> T
where
    T: Clone + Send,
    S: FnOnce() -> F + Send,
    F: Future<Output = T> + Send,
{
    if let Some(value) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(now_ms) {
        return value;
    }

    let _flight = flight.lock().await;
    if let Some(value) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(now_ms) {
        return value;
    }

    let value = sample().await;
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .put(now_ms, value.clone());
    value
}

/// `GlobalMemoryStatusEx` 原始字段的纯换算结果。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MemoryStatusValues {
    pub total_mb: u64,
    pub used_mb: u64,
    pub available_mb: u64,
    /// 0..=100，两位小数，基于 MB 口径的 `used_mb / total_mb`。
    pub usage_percent: f64,
    /// `MEMORYSTATUSEX.dwMemoryLoad` 原值（API 的整数百分比，0..=100，截断）。
    pub dw_memory_load: u32,
}

/// 纯函数：把 `GlobalMemoryStatusEx` 的字节数换算成 MB 与占用百分比。
///
/// `used_mb = total_mb - available_mb`（先各自除以 1 MiB 再相减，保证三个字段
/// 自洽）；`available_bytes` 超过 `total_bytes` 时按 `total_bytes` 截断。
/// `dw_memory_load` 只是原样带回的 API 整数百分比，不参与小数百分比计算
/// （两者可能因取整相差 1 个百分点）。
pub fn parse_memory_status_values(
    total_bytes: u64,
    available_bytes: u64,
    dw_memory_load: u32,
) -> MemoryStatusValues {
    let total_mb = total_bytes / BYTES_PER_MB;
    let available_mb = available_bytes.min(total_bytes) / BYTES_PER_MB;
    let used_mb = total_mb.saturating_sub(available_mb);
    let usage_percent = if total_mb == 0 {
        0.0
    } else {
        ((used_mb as f64 / total_mb as f64) * 100.0 * 100.0).round() / 100.0
    };
    MemoryStatusValues {
        total_mb,
        used_mb,
        available_mb,
        usage_percent: usage_percent.clamp(0.0, 100.0),
        dw_memory_load: dw_memory_load.min(100),
    }
}

/// 用 Win32 `GlobalMemoryStatusEx` + `GetPerformanceInfo` 采样一次真实遥测。
///
/// Windows 上成功时 `source == "windows"`；任一 API 失败或非 Windows 平台返回
/// 零值 + `source == "fallback"`。
pub fn sample_memory_telemetry() -> MemoryTelemetry {
    #[cfg(windows)]
    {
        if let Some(telemetry) = sample_memory_telemetry_windows() {
            return telemetry;
        }
    }
    MemoryTelemetry {
        timestamp_ms: now_ms(),
        source: "fallback".to_string(),
        ..Default::default()
    }
}

#[cfg(windows)]
fn sample_memory_telemetry_windows() -> Option<MemoryTelemetry> {
    use std::mem::size_of;
    use windows_sys::Win32::System::ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION};
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let mut status = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: `status` points to a properly sized, zero-initialised MEMORYSTATUSEX.
    let status_ok = unsafe { GlobalMemoryStatusEx(&mut status) };
    if status_ok == 0 {
        return None;
    }

    let values = parse_memory_status_values(
        status.ullTotalPhys,
        status.ullAvailPhys,
        status.dwMemoryLoad,
    );

    let mut perf = PERFORMANCE_INFORMATION {
        cb: size_of::<PERFORMANCE_INFORMATION>() as u32,
        ..Default::default()
    };
    // SAFETY: `perf` is sized by `cb` = size_of::<PERFORMANCE_INFORMATION>().
    let perf_ok = unsafe { GetPerformanceInfo(&mut perf, perf.cb) } != 0;

    let (
        system_cache_mb,
        commit_mb,
        commit_limit_mb,
        process_count,
        handle_count,
        thread_count,
        page_size_bytes,
    ) = if perf_ok {
        let page = perf.PageSize as u64;
        (
            (perf.SystemCache as u64).saturating_mul(page) / BYTES_PER_MB,
            (perf.CommitTotal as u64).saturating_mul(page) / BYTES_PER_MB,
            (perf.CommitLimit as u64).saturating_mul(page) / BYTES_PER_MB,
            perf.ProcessCount,
            perf.HandleCount,
            perf.ThreadCount,
            page,
        )
    } else {
        (0, 0, 0, 0, 0, 0, 0)
    };

    // Deliberately coarse estimate: Windows has no public standby-list size API.
    let standby_estimate_mb = system_cache_mb / 2;

    Some(MemoryTelemetry {
        total_mb: values.total_mb,
        used_mb: values.used_mb,
        available_mb: values.available_mb,
        usage_percent: values.usage_percent,
        cache_mb: system_cache_mb,
        standby_mb: standby_estimate_mb,
        modified_mb: 0,
        process_count,
        timestamp_ms: now_ms(),
        source: "windows".to_string(),
        system_cache_mb,
        standby_estimate_mb,
        commit_mb,
        commit_limit_mb,
        handle_count,
        thread_count,
        page_size_bytes,
    })
}

/// 历史记录（最近 50 次成功清理，旧 → 新）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryHistoryEntry {
    pub timestamp_ms: u64,
    /// 清理后的内存占用百分比。
    pub percent: f64,
    pub freed_mb: u64,
    pub areas: Vec<String>,
    /// `"success"`（或 helper 返回的 `data.status`）。
    pub status: String,
}

/// 全局历史环形缓冲（最近 [`MEMORY_HISTORY_LIMIT`] 条）。
pub static HISTORY: Lazy<Mutex<VecDeque<MemoryHistoryEntry>>> =
    Lazy::new(|| Mutex::new(VecDeque::with_capacity(MEMORY_HISTORY_LIMIT)));

/// 返回历史快照（旧 → 新）。最多 50 条。
pub fn memory_history() -> Vec<MemoryHistoryEntry> {
    HISTORY
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .cloned()
        .collect()
}

/// 清空历史（测试 / 用户主动清空用）。
pub fn clear_memory_history() {
    HISTORY.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

fn push_memory_history(entry: MemoryHistoryEntry) -> Vec<MemoryHistoryEntry> {
    let mut guard = HISTORY.lock().unwrap_or_else(|e| e.into_inner());
    while guard.len() >= MEMORY_HISTORY_LIMIT {
        guard.pop_front();
    }
    guard.push_back(entry);
    guard.iter().cloned().collect()
}

/// `memory_clean_now` / 自动清理 / 快捷键共用的清理结果。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryCleanResult {
    /// 本次调用是否完成（成功返回必为 true；错误走 `Err(String)`）。
    pub success: bool,
    /// helper 是否以管理员 token 运行，且深度清理所需两个特权均已启用。
    /// 旧 helper 不返回该字段时按 `false`（未提权）处理，绝不冒充已提权。
    #[serde(default)]
    pub elevated: bool,
    /// 系统缓存是否拿到真实前后采样；false 表示 helper 未提供可信读数。
    #[serde(default)]
    pub cache_available: bool,
    /// 待机列表是否通过 `NtQuerySystemInformation(SystemMemoryListInformation=80)`
    /// 拿到真实前后采样；false 表示不可用（不伪造 0 MB）。
    #[serde(default)]
    pub standby_available: bool,
    pub before: MemoryTelemetry,
    pub after: MemoryTelemetry,
    /// `max(0, before.used_mb - after.used_mb)`：真实测得的已用内存降幅（MB）。
    pub freed_mb: u64,
    /// 系统缓存释放量（MB）：仅当 `cache_available` 为 true 时有效；优先取
    /// helper 的 `cacheFreedMb`，缺省按 before/after 的真实 SystemCache 差值兜底。
    /// 不可用时为 0（未知，不是真实测量值）。
    #[serde(default)]
    pub cache_freed_mb: u64,
    /// 待机列表释放量（MB）**真实值**：仅当 `standby_available` 为 true 时有效，
    /// 来自 helper 的 `NtQuerySystemInformation(SystemMemoryListInformation=80)` 前后差。
    /// 不可用时为 0（未知，绝不用 SystemCache/2 估算冒充）。
    #[serde(default)]
    pub standby_freed_mb: u64,
    /// 本次请求清理的区域（来自 `AppConfig.memoryClean.areas`）。
    pub areas: Vec<String>,
    /// helper `data.areasStatus` 原样透传（可能为数组 / 对象）；helper 未返回时为 null。
    pub areas_status: serde_json::Value,
    /// helper `data.status`（缺省 "success"）；当未提权或缓存/待机采样不可用时，
    /// 会把 `done`/`success` 降级为 `"degraded"`，供前端显示“未提权跳过”。
    pub status: String,
    /// 面向用户的摘要（helper `data.message` 或默认文案）。
    pub message: String,
    /// helper 调用耗时（毫秒）。
    pub elapsed_ms: u64,
    /// 完成时刻的 Unix 毫秒时间戳。
    pub timestamp_ms: u64,
}

/// 计算 `freed_mb = max(0, before.used_mb - after.used_mb)`（下溢按 0）。
pub fn compute_freed_mb(before: &MemoryTelemetry, after: &MemoryTelemetry) -> u64 {
    before.used_mb.saturating_sub(after.used_mb)
}

fn helper_opt_u64(data: &serde_json::Value, key: &str) -> Option<u64> {
    data.get(key).and_then(serde_json::Value::as_u64)
}

/// helper 是否提权：优先读显式 `elevated`；旧 helper 没有该字段时，
/// 退化为「privileges 数组非空且全部 ok」判断（旧协议至少含三个特权）。
fn helper_elevated(data: &serde_json::Value) -> bool {
    if let Some(value) = data.get("elevated").and_then(serde_json::Value::as_bool) {
        return value;
    }
    data.get("privileges")
        .and_then(serde_json::Value::as_array)
        .map(|entries| {
            !entries.is_empty()
                && entries
                    .iter()
                    .all(|entry| entry.get("ok").and_then(serde_json::Value::as_bool) == Some(true))
        })
        .unwrap_or(false)
}

/// 把 helper 返回的 `data` 组装成 `MemoryCleanResult`（纯函数，便于单测）。
pub fn build_memory_clean_result(
    before: MemoryTelemetry,
    after: MemoryTelemetry,
    areas: Vec<String>,
    data: &serde_json::Value,
    elapsed_ms: u64,
) -> MemoryCleanResult {
    let freed_mb = compute_freed_mb(&before, &after);
    let timestamp_ms = after.timestamp_ms;
    let elevated = helper_elevated(data);
    let cache_helper = helper_opt_u64(data, "cacheFreedMb");
    let telemetry_cache_real = before.source == "windows" && after.source == "windows";
    let cache_available = data
        .get("cacheAvailable")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(cache_helper.is_some() || telemetry_cache_real);
    // 只有 helper 明确说可用时才回填；旧 helper 有数值，或前后遥测均为真实
    // Windows 采样时，允许用 before/after 的 SystemCache 差值兜底（两者都是真实读数）。
    let cache_freed_mb = if cache_available {
        cache_helper.unwrap_or_else(|| before.system_cache_mb.saturating_sub(after.system_cache_mb))
    } else {
        0
    };
    let standby_helper = helper_opt_u64(data, "standbyFreedMb");
    let standby_available = data
        .get("standbyAvailable")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(standby_helper.is_some());
    // 待机列表没有可靠兜底：旧的 `standby_estimate_mb` 只是 SystemCache/2 的估算，
    // 绝不能在不可用时冒充真实释放量。
    let standby_freed_mb = if standby_available {
        standby_helper.unwrap_or(0)
    } else {
        0
    };
    let success = data
        .get("success")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true);
    let areas_status = data
        .get("areasStatus")
        .cloned()
        .or_else(|| data.get("areas_status").cloned())
        .unwrap_or(serde_json::Value::Null);
    let mut status = data
        .get("status")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("success")
        .to_string();
    let mut message = data
        .get("message")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("内存清理完成")
        .to_string();
    let degraded = !elevated || !cache_available || !standby_available;
    if degraded {
        if matches!(status.as_str(), "done" | "success" | "partial") {
            status = "degraded".to_string();
        }
        if message == "内存清理完成" {
            message = "未提权或深度清理数据不可用：系统缓存/待机已跳过".to_string();
        }
    }
    MemoryCleanResult {
        success,
        elevated,
        cache_available,
        standby_available,
        before,
        after,
        freed_mb,
        cache_freed_mb,
        standby_freed_mb,
        areas,
        areas_status,
        status,
        message,
        elapsed_ms,
        timestamp_ms,
    }
}

/// helper 错误字符串的 code 部分（`"E_X: detail"` → `"E_X"`）。
pub fn helper_error_code(raw: &str) -> &str {
    raw.trim()
        .split_once(':')
        .map(|(code, _)| code.trim())
        .unwrap_or(raw.trim())
}

/// 是否 `E_UAC_DECLINED`（用户拒绝 UAC）。
pub fn is_uac_declined_error(raw: &str) -> bool {
    helper_error_code(raw) == "E_UAC_DECLINED"
}

/// 把 `helper_client::call_helper` 的原始错误串映射成面向用户的错误信息。
/// 始终保留 `CODE:` 前缀，前端可据 code 分支。
pub fn map_memory_clean_error(raw: &str) -> String {
    let trimmed = raw.trim();
    let code = helper_error_code(trimmed);
    let detail = trimmed.split_once(':').map(|(_, d)| d.trim()).unwrap_or("");
    match code {
        "E_UAC_DECLINED" => {
            "E_UAC_DECLINED: 用户取消了管理员授权，内存清理未执行；自动清理已暂停。".to_string()
        }
        "E_TIMEOUT" => "E_TIMEOUT: 内存清理超时，请稍后重试。".to_string(),
        "E_HELPER_MISSING" => {
            "E_HELPER_MISSING: 未找到提权助手 ut-helper.exe，请先构建或重新安装。".to_string()
        }
        "E_INVALID_PARAMS" => {
            if detail.is_empty() {
                "E_INVALID_PARAMS: 清理区域参数无效。".to_string()
            } else {
                format!("E_INVALID_PARAMS: 清理区域参数无效（{detail}）")
            }
        }
        "E_FORBIDDEN_ACTION" => "E_FORBIDDEN_ACTION: 该操作不在提权白名单内。".to_string(),
        "E_INTERNAL" => {
            if detail.is_empty() {
                "E_INTERNAL: 内存清理执行失败。".to_string()
            } else {
                format!("E_INTERNAL: 内存清理执行失败（{detail}）")
            }
        }
        _ => trimmed.to_string(),
    }
}

// ---------------------------------------------------------------------------
// 自动清理策略（纯函数 + 全局 UAC 暂停闸）
// ---------------------------------------------------------------------------

static UAC_PAUSED: AtomicBool = AtomicBool::new(false);
static UAC_DECLINED_AT_MS: AtomicU64 = AtomicU64::new(0);

/// 记录一次 `E_UAC_DECLINED`：置 `UAC_PAUSED`，自动清理从此暂停（直到显式 reset
/// 或重启）。只记录第一次的 timestamp；重复调用不改变首次时间？——这里采用最近一次。
pub fn record_uac_declined(now_ms: u64) {
    UAC_DECLINED_AT_MS.store(now_ms, Ordering::SeqCst);
    UAC_PAUSED.store(true, Ordering::SeqCst);
}

/// 自动清理是否因用户拒绝 UAC 而暂停。
pub fn is_uac_paused() -> bool {
    UAC_PAUSED.load(Ordering::SeqCst)
}

/// 最近一次记录 `E_UAC_DECLINED` 的时间（0 = 无记录）。
pub fn last_uac_declined_ms() -> u64 {
    UAC_DECLINED_AT_MS.load(Ordering::SeqCst)
}

/// 清除 UAC 暂停闸（用户主动重试 / 测试复位）。
pub fn reset_uac_pause() {
    UAC_PAUSED.store(false, Ordering::SeqCst);
    UAC_DECLINED_AT_MS.store(0, Ordering::SeqCst);
}

/// 阈值自动清理判定（纯函数）：
///
/// `auto_clean && threshold ∈ 1..=100 && usage_percent >= threshold
///   && now_ms - last_auto_ms >= AUTO_CLEAN_COOLDOWN_MS`
///
/// `last_auto_ms == 0` 表示从未自动清理（允许首次触发）；时钟回拨时按未到冷却处理。
pub fn should_auto_clean(
    telemetry: &MemoryTelemetry,
    cfg: &crate::app_state::MemoryCleanConfig,
    now_ms: u64,
    last_auto_ms: u64,
) -> bool {
    if !cfg.auto_clean {
        return false;
    }
    if cfg.threshold == 0 || cfg.threshold > 100 {
        return false;
    }
    if !telemetry.usage_percent.is_finite() || telemetry.usage_percent < 0.0 {
        return false;
    }
    if telemetry.usage_percent < cfg.threshold as f64 {
        return false;
    }
    now_ms.saturating_sub(last_auto_ms) >= AUTO_CLEAN_COOLDOWN_MS
}

/// 完整闸门：未处于 UAC 暂停且阈值的 `should_auto_clean` 为真。
pub fn auto_clean_allowed(
    telemetry: &MemoryTelemetry,
    cfg: &crate::app_state::MemoryCleanConfig,
    now_ms: u64,
    last_auto_ms: u64,
) -> bool {
    !is_uac_paused() && should_auto_clean(telemetry, cfg, now_ms, last_auto_ms)
}

/// 定时清理的间隔（毫秒）。`"interval"` = 每 30 分钟，`"daily"` = 24 小时。
/// `"off"` 或未知值返回 `None`。
pub fn schedule_cadence_ms(schedule: &str) -> Option<u64> {
    match schedule.to_ascii_lowercase().as_str() {
        "interval" | "30m" | "every30m" => Some(SCHEDULE_INTERVAL_MS),
        "daily" => Some(SCHEDULE_DAILY_MS),
        _ => None,
    }
}

/// 定时清理是否到期（纯函数）。`last_scheduled_ms == 0` 视为从未执行 → 立即到期。
pub fn should_scheduled_clean(
    cfg: &crate::app_state::MemoryCleanConfig,
    now_ms: u64,
    last_scheduled_ms: u64,
) -> bool {
    match schedule_cadence_ms(&cfg.schedule) {
        Some(cadence) => now_ms.saturating_sub(last_scheduled_ms) >= cadence,
        None => false,
    }
}

/// 主窗口当前是否可见（无 main 窗口 / 查询失败都按可见处理 → 2s 轮询）。
fn main_window_visible(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .map(|w| w.is_visible().unwrap_or(true))
        .unwrap_or(true)
}

/// 当前应使用的轮询间隔：可见 2s，隐藏 / 最小化到托盘 10s。
fn poll_interval_ms(visible: bool) -> u64 {
    if visible {
        MEMORY_POLL_VISIBLE_MS
    } else {
        MEMORY_POLL_HIDDEN_MS
    }
}

// ---------------------------------------------------------------------------
// 清理执行
// ---------------------------------------------------------------------------

/// `memory_clean_now` 的公共实现：读 config 的 areas 并调用 helper，成功记历史
/// 并发事件；遇到 `E_UAC_DECLINED` 记录 UAC 暂停闸并返回映射后的错误。
fn memory_clean_with_areas(app: &AppHandle, areas: &[String]) -> Result<MemoryCleanResult, String> {
    let before = sample_memory_telemetry();
    let started = std::time::Instant::now();
    crate::logger::log_with_app(
        app,
        "INFO",
        "memory",
        &format!("开始内存清理：{} 个区域", areas.len()),
    );

    let result = match crate::helper_client::call_helper(
        "memory.clean",
        serde_json::json!({ "areas": areas }),
    ) {
        Ok(data) => {
            let after = sample_memory_telemetry();
            let elapsed_ms = started.elapsed().as_millis() as u64;
            let result =
                build_memory_clean_result(before, after.clone(), areas.to_vec(), &data, elapsed_ms);
            let history = push_memory_history(MemoryHistoryEntry {
                timestamp_ms: result.timestamp_ms,
                percent: result.after.usage_percent,
                freed_mb: result.freed_mb,
                areas: areas.to_vec(),
                status: result.status.clone(),
            });
            let _ = app.emit(MEMORY_TELEMETRY_EVENT, &after);
            let _ = app.emit(MEMORY_HISTORY_EVENT, &history);
            crate::logger::log_with_app(
                app,
                "INFO",
                "memory",
                &format!(
                    "内存清理完成：已用物理内存释放 {} MB，待机释放 {} MB（可用={}），系统缓存释放 {} MB（可用={}），elevated={}，占用 {}% → {}%，耗时 {} ms",
                    result.freed_mb,
                    result.standby_freed_mb,
                    result.standby_available,
                    result.cache_freed_mb,
                    result.cache_available,
                    result.elevated,
                    result.before.usage_percent,
                    result.after.usage_percent,
                    result.elapsed_ms
                ),
            );
            Ok(result)
        }
        Err(raw) => {
            let message = map_memory_clean_error(&raw);
            if is_uac_declined_error(&raw) {
                record_uac_declined(now_ms());
                crate::logger::log_with_app(
                    app,
                    "WARN",
                    "memory",
                    &format!("内存清理被用户拒绝 UAC，自动清理已暂停：{message}"),
                );
            } else {
                crate::logger::log_with_app(
                    app,
                    "WARN",
                    "memory",
                    &format!("内存清理失败：{message}"),
                );
            }
            Err(message)
        }
    };
    // 所有清理入口（命令 / 快捷键 / 托盘 / 自动清理）都会走到这里：
    // 清完必须 bust 遥测缓存，避免后续 400ms 内读到清理前的旧快照。
    invalidate_memory_telemetry_cache();
    result
}

/// 读 `app` 里已注册的 `AppState` 快照的 `memoryClean.areas` 并执行清理。
pub fn memory_clean_from_app(app: &AppHandle) -> Result<MemoryCleanResult, String> {
    let state = app
        .try_state::<crate::app_state::AppState>()
        .ok_or_else(|| "E_STATE_MISSING: AppState 尚未注册".to_string())?;
    let areas = state.snapshot().config.memory_clean.areas;
    memory_clean_with_areas(app, &areas)
}

/// 全局快捷键入口（在 lib.rs 的 global-shortcut handler 里调用）。
///
/// 记录 INFO 日志并在后台任务中执行清理；不阻塞事件回调。
pub fn shortcut_memory_clean(app: &AppHandle) {
    crate::logger::log_with_app(app, "INFO", "memory", "全局快捷键触发内存清理");
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let task_handle = handle.clone();
        let _ = crate::async_util::run_blocking("memory.shortcut_clean", move || {
            memory_clean_from_app(&task_handle)
        })
        .await;
        invalidate_memory_telemetry_cache();
    });
}

/// `shortcut_memory_clean` 的别名（两个名字都可以接）。
pub fn trigger_memory_clean(app: &AppHandle) {
    shortcut_memory_clean(app);
}

/// 解析 `memory_clean_now` 的可选 `areas`：
/// - `None` → 使用 `AppState` 快照里已持久化的 `memoryClean.areas`；
/// - `Some(list)` → 使用调用方传入的选区，并按五区白名单做 fail-closed 校验
///   （非空、不重复、只能是 `working_set` 等五个枚举）。
pub fn resolve_memory_clean_areas(
    requested: Option<Vec<String>>,
    configured: &[String],
) -> Result<Vec<String>, String> {
    match requested {
        None => Ok(configured.to_vec()),
        Some(areas) => {
            crate::helper_client::validate_memory_clean_params(
                &serde_json::json!({ "areas": &areas }),
            )
            .map_err(|message| format!("E_INVALID_PARAMS: {message}"))?;
            Ok(areas)
        }
    }
}

// ---------------------------------------------------------------------------
// Tauri 命令
// ---------------------------------------------------------------------------

async fn telemetry_cached() -> MemoryTelemetry {
    get_or_sample(
        &MEMORY_TELEMETRY_CACHE,
        &MEMORY_TELEMETRY_FLIGHT,
        now_ms(),
        || async {
            match crate::async_util::run_blocking("memory.get_telemetry", sample_memory_telemetry)
                .await
            {
                Ok(telemetry) => telemetry,
                Err(_) => MemoryTelemetry {
                    timestamp_ms: now_ms(),
                    source: "fallback".to_string(),
                    ..Default::default()
                },
            }
        },
    )
    .await
}

/// 立即读取一次真实内存遥测（400ms 内复用同一份采样，并发调用单飞）。
#[tauri::command]
pub async fn memory_get_telemetry() -> MemoryTelemetry {
    telemetry_cached().await
}

/// 读取 `AppConfig.memoryClean.areas` 并调用提权 helper 执行 `memory.clean`。
///
/// 成功：采样 before/after，`freed_mb = max(0, before.used - after.used)`，
/// 记录历史并 emit 遥测 + 历史事件。
/// 失败：返回映射后的错误串；`E_UAC_DECLINED` 时置全局 UAC 暂停。
/// `areas` 为 `Some` 时优先使用调用方传入的选区（仍按五区白名单 fail-closed 校验）；
/// 为 `None` 时回退到 `AppState` 里已持久化的 `memoryClean.areas`。
#[tauri::command]
pub async fn memory_clean_now(
    app: AppHandle,
    state: tauri::State<'_, crate::app_state::AppState>,
    areas: Option<Vec<String>>,
) -> Result<MemoryCleanResult, String> {
    let configured = state.snapshot().config.memory_clean.areas;
    let selected = resolve_memory_clean_areas(areas, &configured)?;
    // State 借用到此结束；阻塞清理整体挪到 blocking 线程池。
    invalidate_memory_telemetry_cache();
    let app_handle = app.clone();
    let outcome = crate::async_util::run_blocking("memory.clean_now", move || {
        memory_clean_with_areas(&app_handle, &selected)
    })
    .await;
    // 无论 helper 成功与否都 bust，避免缓存里留下清理前的旧采样。
    invalidate_memory_telemetry_cache();
    outcome?
}

/// 返回最近 50 条清理历史（旧 → 新）。可选注册为命令。
#[tauri::command]
pub async fn memory_history_command() -> Vec<MemoryHistoryEntry> {
    crate::async_util::run_blocking("memory.history", memory_history)
        .await
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// 监控循环
// ---------------------------------------------------------------------------

/// 启动后台内存监控任务（每 2s 可见 / 10s 隐藏轮询，emit 遥测；同时执行自动清理
/// 策略）。重复调用请由调用方保证只调一次。
pub fn start_memory_monitor(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        memory_monitor_loop(app).await;
    });
}

async fn memory_monitor_loop(app: AppHandle) {
    let mut last_auto_ms: u64 = 0;
    let mut last_scheduled_ms: u64 = now_ms();
    loop {
        let telemetry =
            match crate::async_util::run_blocking("memory.monitor_sample", sample_memory_telemetry)
                .await
            {
                Ok(telemetry) => telemetry,
                Err(_) => MemoryTelemetry {
                    timestamp_ms: now_ms(),
                    source: "fallback".to_string(),
                    ..Default::default()
                },
            };
        let _ = app.emit(MEMORY_TELEMETRY_EVENT, &telemetry);

        if let Some(state) = app.try_state::<crate::app_state::AppState>() {
            let cfg = state.snapshot().config.memory_clean;
            if !is_uac_paused() {
                let threshold_due =
                    should_auto_clean(&telemetry, &cfg, telemetry.timestamp_ms, last_auto_ms);
                let scheduled_due =
                    should_scheduled_clean(&cfg, telemetry.timestamp_ms, last_scheduled_ms);
                if threshold_due || scheduled_due {
                    last_auto_ms = telemetry.timestamp_ms;
                    if scheduled_due {
                        last_scheduled_ms = telemetry.timestamp_ms;
                    }
                    let task_app = app.clone();
                    let task_areas = cfg.areas.clone();
                    let _ = crate::async_util::run_blocking("memory.monitor_clean", move || {
                        memory_clean_with_areas(&task_app, &task_areas)
                    })
                    .await;
                    invalidate_memory_telemetry_cache();
                }
            }
        }

        let interval = poll_interval_ms(main_window_visible(&app));
        tokio::time::sleep(Duration::from_millis(interval)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_state::MemoryCleanConfig;

    fn telemetry_at(percent: f64) -> MemoryTelemetry {
        MemoryTelemetry {
            total_mb: 16_000,
            used_mb: (16_000.0 * percent / 100.0) as u64,
            available_mb: 16_000 - (16_000.0 * percent / 100.0) as u64,
            usage_percent: percent,
            ..Default::default()
        }
    }

    #[cfg(windows)]
    #[test]
    fn memory_telemetry_has_positive_total() {
        let t = sample_memory_telemetry();
        assert!(t.total_mb > 0, "total_mb should be positive: {t:?}");
        assert!((0.0..=100.0).contains(&t.usage_percent));
        assert_eq!(t.source, "windows");
        assert!(t.used_mb <= t.total_mb);
        assert_eq!(t.used_mb, t.total_mb - t.available_mb);
        assert!(t.timestamp_ms > 0);
        assert!(
            t.process_count > 0,
            "GetPerformanceInfo should give a process count"
        );
        println!("memory telemetry sample: {t:?}");
    }

    #[test]
    fn parse_memory_status_values_yields_consistent_percent() {
        let v = parse_memory_status_values(16 * BYTES_PER_MB, 4 * BYTES_PER_MB, 25);
        assert_eq!(v.total_mb, 16);
        assert_eq!(v.available_mb, 4);
        assert_eq!(v.used_mb, 12);
        assert!(
            (v.usage_percent - 75.0).abs() < f64::EPSILON,
            "{}",
            v.usage_percent
        );
        assert_eq!(v.dw_memory_load, 25);

        // available > total clamps; total 0 gives 0% rather than NaN.
        let clamped = parse_memory_status_values(2 * BYTES_PER_MB, 99 * BYTES_PER_MB, 3);
        assert_eq!(clamped.available_mb, 2);
        assert_eq!(clamped.used_mb, 0);
        assert_eq!(clamped.usage_percent, 0.0);
        let zero = parse_memory_status_values(0, 0, 42);
        assert_eq!(zero.usage_percent, 0.0);
    }

    #[test]
    fn auto_clean_respects_threshold_and_cooldown() {
        let cfg = MemoryCleanConfig {
            auto_clean: true,
            threshold: 85,
            ..Default::default()
        };
        let hot = telemetry_at(85.0);
        assert!(should_auto_clean(&hot, &cfg, 1_000_000, 0));

        // below threshold
        assert!(!should_auto_clean(&telemetry_at(84.9), &cfg, 1_000_000, 0));
        // disabled
        let mut off = cfg.clone();
        off.auto_clean = false;
        assert!(!should_auto_clean(&hot, &off, 1_000_000, 0));
        // invalid threshold
        for bad in [0u32, 101u32] {
            let mut c = cfg.clone();
            c.threshold = bad;
            assert!(!should_auto_clean(&hot, &c, 1_000_000, 0));
        }
        // cooldown boundary
        assert!(!should_auto_clean(
            &hot,
            &cfg,
            1_000_000 + AUTO_CLEAN_COOLDOWN_MS - 1,
            1_000_000
        ));
        assert!(should_auto_clean(
            &hot,
            &cfg,
            1_000_000 + AUTO_CLEAN_COOLDOWN_MS,
            1_000_000
        ));
        // clock going backwards is not a free pass
        assert!(!should_auto_clean(&hot, &cfg, 999, 1_000_000));
    }

    #[test]
    fn uac_declined_pauses_scheduler() {
        reset_uac_pause();
        assert!(!is_uac_paused());
        let cfg = MemoryCleanConfig {
            auto_clean: true,
            threshold: 85,
            ..Default::default()
        };
        let hot = telemetry_at(95.0);
        assert!(auto_clean_allowed(&hot, &cfg, 1_000_000, 0));

        record_uac_declined(1_234_567);
        assert!(is_uac_paused());
        assert_eq!(last_uac_declined_ms(), 1_234_567);
        assert!(!auto_clean_allowed(&hot, &cfg, 2_000_000, 0));
        // 纯 should_auto_clean itself remains stateless / unchanged
        assert!(should_auto_clean(&hot, &cfg, 2_000_000, 0));

        reset_uac_pause();
        assert!(!is_uac_paused());
        assert_eq!(last_uac_declined_ms(), 0);
        assert!(auto_clean_allowed(&hot, &cfg, 2_000_000, 0));
    }

    #[test]
    fn telemetry_serializes_camel_case_with_estimate_names() {
        let t = telemetry_at(50.0);
        let v = serde_json::to_value(&t).unwrap();
        for key in [
            "totalMb",
            "usedMb",
            "availableMb",
            "usagePercent",
            "cacheMb",
            "standbyMb",
            "modifiedMb",
            "processCount",
            "timestampMs",
            "source",
            "systemCacheMb",
            "standbyEstimateMb",
        ] {
            assert!(v.get(key).is_some(), "missing {key}: {v}");
        }
        assert!(v.get("total_mb").is_none());
    }

    #[test]
    fn freed_mb_is_never_negative_and_matches_before_minus_after() {
        let before = MemoryTelemetry {
            used_mb: 900,
            ..Default::default()
        };
        let after = MemoryTelemetry {
            used_mb: 600,
            ..Default::default()
        };
        assert_eq!(compute_freed_mb(&before, &after), 300);
        assert_eq!(compute_freed_mb(&after, &before), 0);
        assert_eq!(compute_freed_mb(&before, &before), 0);

        let data = serde_json::json!({"status": "ok", "message": "done", "areasStatus": [{"area":"working_set","ok":true}]});
        let result =
            build_memory_clean_result(before, after, vec!["working_set".into()], &data, 42);
        assert!(result.success);
        assert_eq!(result.freed_mb, 300);
        assert_eq!(result.areas_status[0]["area"], "working_set");
        assert_eq!(result.status, "ok");
        assert_eq!(result.message, "done");
        assert_eq!(result.elapsed_ms, 42);
    }

    #[test]
    fn clean_result_reports_cache_and_standby_freed_mb() {
        let before = MemoryTelemetry {
            used_mb: 1000,
            system_cache_mb: 800,
            standby_estimate_mb: 400,
            cache_mb: 800,
            standby_mb: 400,
            source: "windows".into(),
            ..Default::default()
        };
        let after = MemoryTelemetry {
            used_mb: 700,
            system_cache_mb: 300,
            standby_estimate_mb: 150,
            cache_mb: 300,
            standby_mb: 150,
            source: "windows".into(),
            ..Default::default()
        };
        let data = serde_json::json!({
            "status": "done",
            "elevated": true,
            "cacheAvailable": true,
            "standbyAvailable": true,
            "freedMb": 300,
            "cacheFreedMb": 500,
            "standbyFreedMb": 250
        });
        let result = build_memory_clean_result(
            before.clone(),
            after.clone(),
            vec!["working_set".into()],
            &data,
            200,
        );
        assert_eq!(result.freed_mb, 300);
        assert!(result.elevated);
        assert!(result.cache_available);
        assert!(result.standby_available);
        assert_eq!(result.cache_freed_mb, 500);
        assert_eq!(result.standby_freed_mb, 250);
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["elevated"], true);
        assert_eq!(value["cacheAvailable"], true);
        assert_eq!(value["standbyAvailable"], true);
        assert_eq!(value["cacheFreedMb"], 500);
        assert_eq!(value["standbyFreedMb"], 250);

        // Helper 未返回差值、但前后遥测都是真实 Windows 采样：缓存允许真实差值兜底；
        // 待机估算不是真实测量，必须保持 unavailable。
        let fallback = build_memory_clean_result(
            before.clone(),
            after.clone(),
            vec!["system_file_cache".into()],
            &serde_json::json!({}),
            0,
        );
        assert!(!fallback.elevated);
        assert!(fallback.cache_available);
        assert_eq!(fallback.cache_freed_mb, 500);
        assert!(!fallback.standby_available);
        assert_eq!(fallback.standby_freed_mb, 0);
        assert_eq!(fallback.status, "degraded");

        // 释放量增大时按 0 截断，不出现负数或下溢。
        let increased = build_memory_clean_result(
            after,
            before,
            vec![],
            &serde_json::json!({
                "elevated": true,
                "cacheAvailable": true,
                "standbyAvailable": true,
                "cacheFreedMb": 0,
                "standbyFreedMb": 0
            }),
            0,
        );
        assert_eq!(increased.cache_freed_mb, 0);
        assert_eq!(increased.standby_freed_mb, 0);

        // 即使缓存/待机采样都可用，只要 helper 未提权，整体也必须降级，
        // 不能把非管理员的基本清理冒充成完整深度清理。
        let basic = build_memory_clean_result(
            MemoryTelemetry::default(),
            MemoryTelemetry::default(),
            vec!["working_set".into()],
            &serde_json::json!({
                "status": "done",
                "elevated": false,
                "cacheAvailable": true,
                "standbyAvailable": true,
                "cacheFreedMb": 1,
                "standbyFreedMb": 2
            }),
            0,
        );
        assert!(!basic.elevated);
        assert_eq!(basic.status, "degraded");
        assert_eq!(basic.cache_freed_mb, 1);
        assert_eq!(basic.standby_freed_mb, 2);
    }

    #[test]
    fn clean_result_marks_unavailable_values_instead_of_fake_zero() {
        let before = MemoryTelemetry {
            used_mb: 1000,
            system_cache_mb: 800,
            standby_estimate_mb: 400,
            source: "windows".into(),
            ..Default::default()
        };
        let after = MemoryTelemetry {
            used_mb: 900,
            system_cache_mb: 700,
            standby_estimate_mb: 350,
            source: "windows".into(),
            ..Default::default()
        };
        let data = serde_json::json!({
            "status": "done",
            "success": true,
            "elevated": false,
            "cacheAvailable": false,
            "standbyAvailable": false,
            "cacheFreedMb": null,
            "standbyFreedMb": null,
            "standbyError": "NtQuerySystemInformation(80) NTSTATUS 0xC0000061"
        });
        let result =
            build_memory_clean_result(before, after, vec!["standby_list".into()], &data, 10);
        assert!(!result.elevated);
        assert!(!result.cache_available);
        assert!(!result.standby_available);
        assert_eq!(result.cache_freed_mb, 0);
        assert_eq!(result.standby_freed_mb, 0);
        assert_eq!(result.status, "degraded");
        assert!(result.message.contains("未提权"));
    }

    #[test]
    fn clean_result_new_availability_fields_are_backward_compatible() {
        let result = MemoryCleanResult {
            success: true,
            elevated: false,
            cache_available: false,
            standby_available: false,
            before: MemoryTelemetry::default(),
            after: MemoryTelemetry::default(),
            freed_mb: 0,
            cache_freed_mb: 0,
            standby_freed_mb: 0,
            areas: vec![],
            areas_status: serde_json::Value::Null,
            status: "success".into(),
            message: "done".into(),
            elapsed_ms: 0,
            timestamp_ms: 0,
        };
        let mut value = serde_json::to_value(&result).unwrap();
        // 旧版序列化结果没有三个新字段时，反序列化必须默认 false，不报错。
        value.as_object_mut().unwrap().remove("elevated");
        value.as_object_mut().unwrap().remove("cacheAvailable");
        value.as_object_mut().unwrap().remove("standbyAvailable");
        let decoded: MemoryCleanResult = serde_json::from_value(value).unwrap();
        assert!(!decoded.elevated);
        assert!(!decoded.cache_available);
        assert!(!decoded.standby_available);
    }

    #[test]
    fn memory_history_is_bounded_to_50_and_newest_last() {
        clear_memory_history();
        for i in 0..55u64 {
            push_memory_history(MemoryHistoryEntry {
                timestamp_ms: i,
                percent: 10.0,
                freed_mb: i,
                areas: vec![],
                status: "success".into(),
            });
        }
        let h = memory_history();
        assert_eq!(h.len(), MEMORY_HISTORY_LIMIT);
        assert_eq!(h.first().unwrap().timestamp_ms, 5);
        assert_eq!(h.last().unwrap().timestamp_ms, 54);
        clear_memory_history();
    }

    #[test]
    fn uac_error_is_detected_and_mapped_with_code_prefix() {
        assert!(is_uac_declined_error("E_UAC_DECLINED: user cancelled"));
        assert!(is_uac_declined_error("E_UAC_DECLINED"));
        assert!(!is_uac_declined_error("E_TIMEOUT: nope"));
        let mapped = map_memory_clean_error("E_UAC_DECLINED: user cancelled");
        assert!(mapped.starts_with("E_UAC_DECLINED:"));
        assert!(map_memory_clean_error("E_TIMEOUT: x").starts_with("E_TIMEOUT:"));
        assert_eq!(map_memory_clean_error("weird"), "weird");
        assert_eq!(helper_error_code("E_INTERNAL: x: y"), "E_INTERNAL");
    }

    #[test]
    fn poll_interval_is_2s_visible_and_10s_hidden() {
        assert_eq!(
            poll_interval_ms(true),
            Duration::from_secs(2).as_millis() as u64
        );
        assert_eq!(
            poll_interval_ms(false),
            Duration::from_secs(10).as_millis() as u64
        );
    }

    #[test]
    fn scheduled_clean_uses_schedule_cadence() {
        let cfg = MemoryCleanConfig {
            schedule: "interval".into(),
            ..Default::default()
        };
        assert!(!should_scheduled_clean(&cfg, 1_000_000, 1_000_000));
        assert!(should_scheduled_clean(
            &cfg,
            1_000_000 + SCHEDULE_INTERVAL_MS,
            1_000_000
        ));
        let off = MemoryCleanConfig {
            schedule: "off".into(),
            ..Default::default()
        };
        assert!(!should_scheduled_clean(&off, u64::MAX, 0));
        assert_eq!(schedule_cadence_ms("daily"), Some(SCHEDULE_DAILY_MS));
        assert_eq!(schedule_cadence_ms("bogus"), None);
    }

    #[test]
    fn optional_clean_areas_override_config_and_validate_whitelist() {
        let configured = vec!["working_set".to_string(), "standby_list".to_string()];
        assert_eq!(
            resolve_memory_clean_areas(None, &configured).unwrap(),
            configured
        );
        assert_eq!(
            resolve_memory_clean_areas(Some(vec!["system_file_cache".into()]), &configured)
                .unwrap(),
            vec!["system_file_cache".to_string()]
        );
        assert!(resolve_memory_clean_areas(Some(vec![]), &configured).is_err());
        assert!(resolve_memory_clean_areas(Some(vec!["bogus".into()]), &configured).is_err());
        assert!(resolve_memory_clean_areas(
            Some(vec!["working_set".into(), "working_set".into()]),
            &configured
        )
        .is_err());
    }

    #[test]
    fn telemetry_ttl_cache_hits_then_expires_at_boundary() {
        let mut cache = TtlCache::new(MEMORY_TELEMETRY_CACHE_TTL_MS);
        assert_eq!(cache.ttl_ms(), MEMORY_TELEMETRY_CACHE_TTL_MS);

        let start = 10_000u64;
        cache.put(start, telemetry_at(61.0));
        assert!(cache.get(start).is_some());
        let hit = cache
            .get(start + MEMORY_TELEMETRY_CACHE_TTL_MS - 1)
            .expect("TTL 内应命中");
        assert_eq!(hit.usage_percent, 61.0);
        assert!(
            cache.get(start + MEMORY_TELEMETRY_CACHE_TTL_MS).is_none(),
            "等于 TTL 边界应过期"
        );
        assert!(cache
            .get(start + MEMORY_TELEMETRY_CACHE_TTL_MS + 1)
            .is_none());

        cache.put(start + 1_000, telemetry_at(62.0));
        assert_eq!(cache.get(start + 1_000).unwrap().usage_percent, 62.0);
        cache.clear();
        assert!(cache.get(start + 1_000).is_none());
    }

    #[tokio::test]
    async fn telemetry_single_flight_dedupes_two_concurrent_probes() {
        let cache = Mutex::new(TtlCache::new(MEMORY_TELEMETRY_CACHE_TTL_MS));
        let flight = tokio::sync::Mutex::new(());
        let calls = std::sync::Arc::new(AtomicU64::new(0));

        async fn sample_once(calls: std::sync::Arc<AtomicU64>) -> MemoryTelemetry {
            calls.fetch_add(1, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(20)).await;
            MemoryTelemetry {
                usage_percent: 61.0,
                ..Default::default()
            }
        }

        let first = get_or_sample(&cache, &flight, 1_000, || sample_once(calls.clone()));
        let second = get_or_sample(&cache, &flight, 1_000, || sample_once(calls.clone()));
        let (a, b) = tokio::join!(first, second);
        assert_eq!(a.usage_percent, 61.0);
        assert_eq!(b.usage_percent, 61.0);
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "两次并发探测只能真实采样一次"
        );
    }
}
