//! Unified log bus: bounded ring buffer + real-time `useful-tool://log` event push.
//! Phase 1 skeleton — Phase 2 modules call `log_*` with their module name.

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

pub const LOG_EVENT: &str = "useful-tool://log";
pub const DEFAULT_CAPACITY: usize = 2048;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub seq: u64,
    pub timestamp: u64,
    pub level: String,
    pub module: String,
    pub message: String,
}

pub struct LogBuffer {
    capacity: usize,
    next_seq: AtomicU64,
    items: Mutex<VecDeque<LogEntry>>,
}

impl LogBuffer {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            next_seq: AtomicU64::new(1),
            items: Mutex::new(VecDeque::with_capacity(capacity)),
        }
    }

    pub fn push(&self, level: &str, module: &str, message: &str) -> LogEntry {
        let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
        let entry = LogEntry {
            seq,
            timestamp: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            level: level.to_ascii_uppercase(),
            module: module.to_string(),
            message: message.to_string(),
        };
        let mut guard = self.items.lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= self.capacity {
            guard.pop_front();
        }
        guard.push_back(entry.clone());
        entry
    }

    pub fn snapshot(
        &self,
        limit: usize,
        module: Option<&str>,
        level: Option<&str>,
    ) -> Vec<LogEntry> {
        let guard = self.items.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .iter()
            .filter(|e| {
                module
                    .map(|m| m.is_empty() || e.module.eq_ignore_ascii_case(m))
                    .unwrap_or(true)
            })
            .filter(|e| {
                level
                    .map(|l| l.is_empty() || e.level.eq_ignore_ascii_case(l))
                    .unwrap_or(true)
            })
            .rev()
            .take(limit)
            .cloned()
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect()
    }

    pub fn clear(&self) {
        self.items.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

pub static LOGS: Lazy<LogBuffer> = Lazy::new(|| LogBuffer::new(DEFAULT_CAPACITY));

pub fn log_with_app(app: &AppHandle, level: &str, module: &str, message: &str) -> LogEntry {
    let entry = LOGS.push(level, module, message);
    let _ = app.emit(LOG_EVENT, &entry);
    entry
}

pub fn log_info(module: &str, message: &str) {
    LOGS.push("INFO", module, message);
}

pub fn log_warn(module: &str, message: &str) {
    LOGS.push("WARN", module, message);
}

pub fn log_error(module: &str, message: &str) {
    LOGS.push("ERROR", module, message);
}

#[tauri::command]
pub fn logs_query(
    limit: Option<usize>,
    module: Option<String>,
    level: Option<String>,
) -> Vec<LogEntry> {
    LOGS.snapshot(
        limit.unwrap_or(200).min(2000),
        module.as_deref(),
        level.as_deref(),
    )
}

#[tauri::command]
pub fn logs_clear() {
    LOGS.clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_is_bounded_and_ordered() {
        let buf = LogBuffer::new(3);
        for i in 0..5 {
            buf.push("INFO", "test", &format!("line {i}"));
        }
        let out = buf.snapshot(100, None, None);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].message, "line 2");
        assert_eq!(out[2].message, "line 4");
    }

    #[test]
    fn filters_by_module_and_level() {
        let buf = LogBuffer::new(10);
        buf.push("INFO", "campus", "ok");
        buf.push("WARN", "proxy", "slow");
        assert_eq!(buf.snapshot(10, Some("proxy"), None).len(), 1);
        assert_eq!(buf.snapshot(10, None, Some("warn")).len(), 1);
        assert_eq!(buf.snapshot(10, Some("campus"), Some("INFO")).len(), 1);
    }
}
