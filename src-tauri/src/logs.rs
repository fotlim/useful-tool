//! 日志中心后端命令：真实日志模块清单与导出。
//! 只读 `logger::LOGS` 环形缓冲，不改变 logger 的采集 / 推送逻辑。

use crate::app_state::AppState;
use crate::logger::{LogEntry, LOGS};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

/// 返回当前环形缓冲中出现过的模块名（去重 + 升序）。
#[tauri::command]
pub fn logs_modules() -> Vec<String> {
    let entries = LOGS.snapshot(usize::MAX, None, None);
    let modules: BTreeSet<String> = entries
        .into_iter()
        .map(|entry| entry.module.trim().to_string())
        .filter(|module| !module.is_empty())
        .collect();
    modules.into_iter().collect()
}

/// 把当前日志缓冲按 `时间 LEVEL [module] message` 导出到文件。
/// 默认写入 `<dataDir>/logs/export-<timestamp>.log`；`path` 为目录时自动追加文件名。
#[tauri::command]
pub fn logs_export(state: State<'_, AppState>, path: Option<String>) -> Result<String, String> {
    let entries = LOGS.snapshot(usize::MAX, None, None);
    let default_name = default_export_file_name(now_millis());
    let target = resolve_export_path(&state.data_dir, path.as_deref(), &default_name)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("E_LOGS_EXPORT: 创建导出目录 {} 失败: {e}", parent.display()))?;
    }
    fs::write(&target, format_export_lines(&entries))
        .map_err(|e| format!("E_LOGS_EXPORT: 写入日志文件 {} 失败: {e}", target.display()))?;
    Ok(target.to_string_lossy().into_owned())
}

fn resolve_export_path(
    data_dir: &Path,
    requested: Option<&str>,
    default_name: &str,
) -> Result<PathBuf, String> {
    let requested = requested.map(str::trim).filter(|text| !text.is_empty());
    let target = match requested {
        Some(raw) => {
            let candidate = PathBuf::from(raw);
            if candidate.is_dir() {
                candidate.join(default_name)
            } else {
                candidate
            }
        }
        None => data_dir.join("logs").join(default_name),
    };
    if target.is_absolute() {
        Ok(target)
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(target))
            .map_err(|e| format!("E_LOGS_EXPORT: 解析导出路径失败: {e}"))
    }
}

fn format_export_lines(entries: &[LogEntry]) -> String {
    let mut out = String::new();
    for entry in entries {
        out.push_str(&format_export_line(entry));
        out.push('\n');
    }
    out
}

fn format_export_line(entry: &LogEntry) -> String {
    let message = entry.message.replace(['\r', '\n'], " ");
    format!(
        "{} {} [{}] {}",
        format_timestamp_ms(entry.timestamp),
        entry.level,
        entry.module,
        message
    )
}

fn default_export_file_name(timestamp_ms: u64) -> String {
    let formatted = format_timestamp_ms(timestamp_ms);
    let compact: String = formatted
        .chars()
        .filter(|ch| ch.is_ascii_digit() || *ch == '-')
        .collect();
    // formatted: YYYY-MM-DD HH:MM:SS.mmm -> compact: YYYY-MM-DD + HHMMSSmmm
    let (date, time) = compact.split_at(10);
    format!("export-{date}-{time}.log")
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn format_timestamp_ms(timestamp_ms: u64) -> String {
    let total_seconds = (timestamp_ms / 1000) as i64 + local_utc_offset_seconds();
    let millis = timestamp_ms % 1000;
    let days = total_seconds.div_euclid(86_400);
    let seconds_of_day = total_seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = seconds_of_day / 3600;
    let minute = (seconds_of_day % 3600) / 60;
    let second = seconds_of_day % 60;
    format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02}:{second:02}.{millis:03}")
}

/// 当前本地时区相对 UTC 的偏移秒数（采样一次，四舍五入到 15 分钟）。
/// 日志缓冲只保留最近记录，DST 切换边界的影响可以忽略。
fn local_utc_offset_seconds() -> i64 {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::SYSTEMTIME;
        use windows_sys::Win32::System::SystemInformation::GetLocalTime;
        let mut local: SYSTEMTIME = unsafe { std::mem::zeroed() };
        unsafe { GetLocalTime(&mut local) };
        let local_seconds =
            days_from_civil(local.wYear as i64, local.wMonth as u32, local.wDay as u32) * 86_400
                + local.wHour as i64 * 3600
                + local.wMinute as i64 * 60
                + local.wSecond as i64;
        let utc_seconds = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0);
        let diff = local_seconds - utc_seconds;
        ((diff as f64) / 900.0).round() as i64 * 900
    }
    #[cfg(not(windows))]
    {
        0
    }
}

/// Howard Hinnant 的 days_from_civil 算法（1970-01-01 为 0）。
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_prime = ((month + 9) % 12) as i64;
    let day_of_year = (153 * month_prime + 2) / 5 + day as i64 - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// days_from_civil 的逆运算。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * month_prime + 2) / 5 + 1) as u32;
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    } as u32;
    let year = if month <= 2 { year + 1 } else { year };
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_entry(
        seq: u64,
        timestamp: u64,
        level: &str,
        module: &str,
        message: &str,
    ) -> LogEntry {
        LogEntry {
            seq,
            timestamp,
            level: level.to_string(),
            module: module.to_string(),
            message: message.to_string(),
        }
    }

    #[test]
    fn civil_day_roundtrip_handles_epoch_and_leap_day() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(days_from_civil(2024, 2, 29), 19_782);
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
        assert_eq!(days_from_civil(2026, 12, 25), 20_812);
        assert_eq!(civil_from_days(20_812), (2026, 12, 25));
    }

    #[test]
    fn export_line_uses_time_level_module_message_format() {
        let entry = sample_entry(1, 1_766_678_400_000, "INFO", "downloader", "任务已开始");
        let line = format_export_line(&entry);
        assert!(line.ends_with(" INFO [downloader] 任务已开始"));
        assert_eq!(line.matches(" INFO [downloader] ").count(), 1);
        let mut parts = line.splitn(3, ' ');
        let date = parts.next().unwrap();
        let time = parts.next().unwrap();
        assert_eq!(date.len(), 10);
        assert_eq!(&date[4..5], "-");
        assert_eq!(time.len(), 12);
        assert_eq!(&time[8..9], ".");
    }

    #[test]
    fn export_lines_flatten_multiline_messages_and_keep_order() {
        let entries = vec![
            sample_entry(1, 1_766_678_400_000, "INFO", "proxy", "line1"),
            sample_entry(2, 1_766_678_401_000, "ERROR", "cloud_drive", "line2\nline3"),
        ];
        let text = format_export_lines(&entries);
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].contains("[proxy] line1"));
        assert!(lines[1].contains("[cloud_drive] line2 line3"));
    }

    #[test]
    fn default_export_file_name_is_filesystem_safe() {
        let name = default_export_file_name(1_766_678_400_000);
        assert!(name.starts_with("export-"));
        assert!(name.ends_with(".log"));
        assert!(!name.contains(':'));
        assert!(!name.contains(' '));
    }

    #[test]
    fn resolve_export_path_uses_data_dir_or_requested_file() {
        let base = PathBuf::from("D:\\UsefulTool\\data");
        let default = resolve_export_path(&base, None, "export-x.log").unwrap();
        assert_eq!(default, base.join("logs").join("export-x.log"));
        let custom = resolve_export_path(&base, Some("D:\\tmp\\mine.log"), "export-x.log").unwrap();
        assert_eq!(custom, PathBuf::from("D:\\tmp\\mine.log"));
    }
}
