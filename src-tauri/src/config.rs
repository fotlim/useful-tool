//! 安全配置快照导出 / 导入（Phase 2D-0 M4）。
//!
//! 快照只用于迁移非敏感偏好：导出时清空 RPC 密钥、Cookie 路径与全部高级覆盖配置；
//! 导入时严格校验 `schemaVersion`，落盘前恢复当前机器的敏感字段，并把原 `config.json`
//! 备份为 `config.json.bak`。所有文件读写与 JSON 序列化都通过
//! [`crate::async_util::run_blocking`] 隔离，命令实现不会持 std Mutex 跨 await。

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

use crate::app_state::{AppConfig, AppState};

/// 当前快照 schema 版本；不兼容的版本必须拒绝导入。
pub const CONFIG_SNAPSHOT_SCHEMA_VERSION: u32 = 1;

/// 导出文件中声明被脱敏的字段（camelCase，与 config.json 保持一致）。
pub const REDACTED_FIELDS: [&str; 4] = [
    "engineSettings.aria2c.rpcSecret",
    "engineSettings.ytdlp.cookiesFile",
    "engineSettings.openlist.adminPasswordInitialized",
    "engineAdvanced",
];

/// 可安全分享的配置快照文件结构。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSnapshot {
    pub schema_version: u32,
    pub exported_at: String,
    pub redacted_fields: Vec<String>,
    pub config: AppConfig,
}

/// 导入成功后的结果：合并后的配置、备份位置与快照导出时间。
#[derive(Debug, Clone)]
pub struct ImportOutcome {
    pub config: AppConfig,
    pub backup_path: String,
    pub exported_at: String,
}

impl ImportOutcome {
    /// 供前端 toast 展示的成功摘要。
    pub fn summary(&self, config_path: &Path) -> String {
        format!(
            "配置导入完成（schema v{}，导出于 {}）；本机敏感字段已保留，原配置备份于 {}，已写入 {}",
            CONFIG_SNAPSHOT_SCHEMA_VERSION,
            self.exported_at,
            self.backup_path,
            config_path.display()
        )
    }
}

/// 生成脱敏后的内存快照（不落盘，便于单测直接断言）。
pub fn build_safe_snapshot(config: &AppConfig, exported_at: String) -> ConfigSnapshot {
    let mut safe = config.clone();
    // 需求列出的脱敏字段之外，mihomo 外部控制 Secret 同样是本机密钥，导出时一并清空。
    safe.engine_settings.mihomo.secret.clear();
    safe.engine_settings.aria2c.rpc_secret.clear();
    safe.engine_settings.ytdlp.cookies_file.clear();
    safe.engine_settings.openlist.admin_password_initialized = false;
    safe.engine_advanced.clear();
    ConfigSnapshot {
        schema_version: CONFIG_SNAPSHOT_SCHEMA_VERSION,
        exported_at,
        redacted_fields: REDACTED_FIELDS
            .iter()
            .map(|field| (*field).to_string())
            .collect(),
        config: safe,
    }
}

/// 导入配置覆盖非敏感偏好，但恢复当前机器的敏感字段。
pub fn restore_local_sensitive(imported: AppConfig, current: &AppConfig) -> AppConfig {
    let mut next = imported.normalize();
    next.engine_settings.mihomo.secret = current.engine_settings.mihomo.secret.clone();
    next.engine_settings.aria2c.rpc_secret = current.engine_settings.aria2c.rpc_secret.clone();
    next.engine_settings.ytdlp.cookies_file = current.engine_settings.ytdlp.cookies_file.clone();
    next.engine_settings.openlist.admin_password_initialized =
        current.engine_settings.openlist.admin_password_initialized;
    next.engine_advanced = current.engine_advanced.clone();
    next
}

/// 当前 Unix 毫秒时间戳。
pub fn now_epoch_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// RFC3339（UTC，带毫秒）时间文本，例如 `2026-12-26T05:08:55.123Z`。
pub fn format_rfc3339(exported_at_ms: u64) -> String {
    let (year, month, day, hour, minute, second) = utc_parts(exported_at_ms);
    format!(
        "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{:03}Z",
        exported_at_ms % 1000
    )
}

/// 默认快照文件名：`useful-tool-config-YYYYMMDD.json`（UTC 日期）。
pub fn default_snapshot_file_name(exported_at_ms: u64) -> String {
    let (year, month, day, _, _, _) = utc_parts(exported_at_ms);
    format!("useful-tool-config-{year:04}{month:02}{day:02}.json")
}

/// 解析导出路径：
/// - 未指定（或空串）→ `<data_dir>/useful-tool-config-YYYYMMDD.json`
/// - 指定目录 → 目录下使用默认文件名
/// - 指定 `.json` 文件 → 原样使用
/// - 其余路径 → 视作目录，拼接默认文件名
pub fn resolve_export_path(
    data_dir: &Path,
    requested_path: Option<&str>,
    default_file_name: &str,
) -> PathBuf {
    let Some(raw) = requested_path
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return data_dir.join(default_file_name);
    };
    let path = PathBuf::from(raw);
    if path.is_dir() || raw.ends_with('/') || raw.ends_with('\\') {
        path.join(default_file_name)
    } else if path.extension().is_some() {
        path
    } else {
        path.join(default_file_name)
    }
}

/// 导出安全快照并返回实际写入路径。
pub fn export_snapshot(
    config: &AppConfig,
    data_dir: &Path,
    requested_path: Option<&str>,
    exported_at_ms: u64,
) -> Result<String, String> {
    let snapshot = build_safe_snapshot(config, format_rfc3339(exported_at_ms));
    let default_name = default_snapshot_file_name(exported_at_ms);
    let output_path = resolve_export_path(data_dir, requested_path, &default_name);
    let json = serde_json::to_string_pretty(&snapshot)
        .map_err(|error| format!("E_CONFIG_EXPORT: 序列化配置快照失败: {error}"))?;
    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("E_CONFIG_EXPORT: 创建导出目录失败: {error}"))?;
        }
    }
    fs::write(&output_path, json)
        .map_err(|error| format!("E_CONFIG_EXPORT: 写入配置快照失败: {error}"))?;
    Ok(output_path.to_string_lossy().into_owned())
}

/// 读取并严格校验快照文件：版本必须为 1，config 必须能反序列化为 [`AppConfig`]。
pub fn read_snapshot(path: &Path) -> Result<ConfigSnapshot, String> {
    let raw = fs::read_to_string(path)
        .map_err(|error| format!("E_CONFIG_READ: 无法读取配置快照: {error}"))?;
    let snapshot: ConfigSnapshot = serde_json::from_str(&raw)
        .map_err(|error| format!("E_CONFIG_INVALID: 配置快照 JSON 无效: {error}"))?;
    if snapshot.schema_version != CONFIG_SNAPSHOT_SCHEMA_VERSION {
        return Err(format!(
            "E_CONFIG_INVALID: 不支持的 schemaVersion {}（仅支持 {}）",
            snapshot.schema_version, CONFIG_SNAPSHOT_SCHEMA_VERSION
        ));
    }
    Ok(snapshot)
}

/// `config.json` → `config.json.bak`。
fn backup_path_for(config_path: &Path) -> PathBuf {
    let mut path = config_path.as_os_str().to_os_string();
    path.push(".bak");
    PathBuf::from(path)
}

fn write_backup(current: &AppConfig, config_path: &Path, backup_path: &Path) -> Result<(), String> {
    if config_path.is_file() {
        fs::copy(config_path, backup_path)
            .map_err(|error| format!("E_CONFIG_BACKUP: 备份当前配置失败: {error}"))?;
    } else {
        // 首次运行尚未落盘时也保留一份当前内存配置，导入失败仍可回退。
        let raw = serde_json::to_string_pretty(current)
            .map_err(|error| format!("E_CONFIG_BACKUP: 序列化当前配置失败: {error}"))?;
        fs::write(backup_path, raw)
            .map_err(|error| format!("E_CONFIG_BACKUP: 写入配置备份失败: {error}"))?;
    }
    Ok(())
}

fn write_config(config_path: &Path, config: &AppConfig) -> Result<(), String> {
    let raw = serde_json::to_string_pretty(config)
        .map_err(|error| format!("E_CONFIG_SAVE: 序列化配置失败: {error}"))?;
    let tmp_path = config_path.with_extension("json.tmp");
    fs::write(&tmp_path, raw)
        .map_err(|error| format!("E_CONFIG_SAVE: 写入临时配置失败: {error}"))?;
    fs::rename(&tmp_path, config_path)
        .map_err(|error| format!("E_CONFIG_SAVE: 替换配置失败: {error}"))?;
    Ok(())
}

/// 导入快照的完整流程：读取 → 校验 → 备份 → 合并敏感字段 → 落盘。
///
/// 任意一步失败都会在写入 `config.json` 之前返回，当前配置不会被覆盖。
pub fn import_snapshot(
    current: &AppConfig,
    snapshot_path: &Path,
    data_dir: &Path,
    config_path: &Path,
) -> Result<ImportOutcome, String> {
    let snapshot = read_snapshot(snapshot_path)?;
    let next = restore_local_sensitive(snapshot.config, current);
    fs::create_dir_all(data_dir)
        .map_err(|error| format!("E_CONFIG_SAVE: 创建数据目录失败: {error}"))?;
    let backup_path = backup_path_for(config_path);
    write_backup(current, config_path, &backup_path)?;
    write_config(config_path, &next)?;
    Ok(ImportOutcome {
        config: next,
        backup_path: backup_path.to_string_lossy().into_owned(),
        exported_at: snapshot.exported_at,
    })
}

/// 导出安全配置快照；不传 `path` 时写入 `<data_dir>/useful-tool-config-YYYYMMDD.json`。
#[tauri::command]
pub async fn config_export_safe(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<String, String> {
    let config = state.snapshot().config;
    let data_dir = state.data_dir.clone();
    let exported_at_ms = now_epoch_millis();
    crate::async_util::run_blocking("config_export_safe", move || {
        export_snapshot(&config, &data_dir, path.as_deref(), exported_at_ms)
    })
    .await?
}

/// 导入安全配置快照；恢复当前机器敏感字段并生成 `config.json.bak`。
#[tauri::command]
pub async fn config_import_safe(
    state: State<'_, AppState>,
    path: String,
) -> Result<String, String> {
    if path.trim().is_empty() {
        return Err("E_CONFIG_INVALID: 快照路径不能为空".into());
    }
    let current = state.snapshot().config;
    let data_dir = state.data_dir.clone();
    let config_path = state.config_path.clone();
    let outcome = crate::async_util::run_blocking("config_import_safe", move || {
        import_snapshot(&current, Path::new(&path), &data_dir, &config_path)
    })
    .await??;
    // 仅当文件成功写入后才替换内存配置；失败路径不会走到这里。
    {
        let mut guard = state
            .config
            .lock()
            .map_err(|_| "E_CONFIG_SAVE: config lock poisoned".to_string())?;
        *guard = outcome.config.clone();
    }
    // 与 app_set_config 保持一致，通知依赖配置的子系统重新读取。
    let imported = outcome.config.clone();
    crate::campus_auth::sync_guard_with_config(&imported);
    crate::video::on_config_changed(&imported);
    crate::ncm::on_config_changed(&imported);
    crate::converter::on_config_changed(&imported);
    crate::bookmarks::on_config_changed(&imported);
    Ok(outcome.summary(&state.config_path))
}

fn utc_parts(exported_at_ms: u64) -> (i64, u32, u32, u32, u32, u32) {
    let total_seconds = (exported_at_ms / 1000) as i64;
    let days = total_seconds.div_euclid(86_400);
    let seconds_of_day = total_seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    (
        year,
        month,
        day,
        (seconds_of_day / 3600) as u32,
        ((seconds_of_day % 3600) / 60) as u32,
        (seconds_of_day % 60) as u32,
    )
}

/// Howard Hinnant 的 `civil_from_days` 算法（1970-01-01 为 0）。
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
    use crate::app_state::EngineAdvanced;

    fn temp_dir() -> PathBuf {
        std::env::temp_dir().join(format!(
            "useful-tool-config-snapshot-{}",
            uuid::Uuid::new_v4()
        ))
    }

    fn sample_config() -> AppConfig {
        let mut config = AppConfig::default();
        config.theme = "dark".into();
        config.engine_settings.mihomo.secret = "super-secret-mihomo".into();
        config.engine_settings.aria2c.rpc_secret = "super-secret-rpc-token".into();
        config.engine_settings.ytdlp.cookies_file = "D:\\private\\cookies.txt".into();
        config.engine_settings.openlist.admin_password_initialized = true;
        config.engine_advanced.insert(
            "mihomo".into(),
            EngineAdvanced {
                raw_config: "subscription-token: ultra-secret".into(),
                extra_args: "--token ultra-secret".into(),
            },
        );
        config
    }

    #[test]
    fn export_redacts_secrets_and_clears_advanced() {
        let dir = temp_dir();
        let config = sample_config();
        let exported_at_ms = 1_766_678_400_000;
        let output = export_snapshot(&config, &dir, None, exported_at_ms).unwrap();
        let output_path = PathBuf::from(&output);
        assert!(output_path.is_file());
        assert!(output_path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("useful-tool-config-"));
        let raw = fs::read_to_string(&output_path).unwrap();
        assert!(!raw.contains("super-secret-mihomo"));
        assert!(!raw.contains("super-secret-rpc-token"));
        assert!(!raw.contains("cookies.txt"));
        assert!(!raw.contains("ultra-secret"));
        let snapshot: ConfigSnapshot = serde_json::from_str(&raw).unwrap();
        assert_eq!(snapshot.schema_version, CONFIG_SNAPSHOT_SCHEMA_VERSION);
        assert_eq!(
            snapshot.redacted_fields,
            REDACTED_FIELDS
                .iter()
                .map(|field| (*field).to_string())
                .collect::<Vec<_>>()
        );
        assert!(snapshot.config.engine_settings.aria2c.rpc_secret.is_empty());
        assert!(snapshot.config.engine_settings.mihomo.secret.is_empty());
        assert!(snapshot
            .config
            .engine_settings
            .ytdlp
            .cookies_file
            .is_empty());
        assert!(
            !snapshot
                .config
                .engine_settings
                .openlist
                .admin_password_initialized
        );
        assert!(snapshot.config.engine_advanced.is_empty());
        assert!(snapshot.exported_at.ends_with('Z'));
        assert!(snapshot.exported_at.contains('T'));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_preserves_local_secrets_and_creates_backup() {
        let dir = temp_dir();
        let state = AppState::from_data_dir(dir.clone(), true);
        let current = sample_config();
        state.save(&current).unwrap();

        let mut imported = current.clone();
        imported.theme = "light".into();
        imported.greeting = "迁移后的问候".into();
        imported.engine_settings.mihomo.secret.clear();
        imported.engine_settings.aria2c.rpc_secret.clear();
        imported.engine_settings.ytdlp.cookies_file.clear();
        imported.engine_settings.openlist.admin_password_initialized = false;
        imported.engine_advanced.clear();
        let snapshot_path = dir.join("useful-tool-config-20251225.json");
        let snapshot = build_safe_snapshot(&imported, format_rfc3339(1_766_678_400_000));
        fs::write(
            &snapshot_path,
            serde_json::to_string_pretty(&snapshot).unwrap(),
        )
        .unwrap();

        let outcome = import_snapshot(&current, &snapshot_path, &dir, &state.config_path).unwrap();
        assert_eq!(outcome.config.theme, "light");
        assert_eq!(outcome.config.greeting, "迁移后的问候");
        assert_eq!(
            outcome.config.engine_settings.aria2c.rpc_secret,
            "super-secret-rpc-token"
        );
        assert_eq!(
            outcome.config.engine_settings.mihomo.secret,
            "super-secret-mihomo"
        );
        assert_eq!(
            outcome.config.engine_settings.ytdlp.cookies_file,
            "D:\\private\\cookies.txt"
        );
        assert!(
            outcome
                .config
                .engine_settings
                .openlist
                .admin_password_initialized
        );
        assert!(outcome.config.engine_advanced.contains_key("mihomo"));
        assert_eq!(
            outcome
                .config
                .engine_advanced
                .get("mihomo")
                .unwrap()
                .raw_config,
            "subscription-token: ultra-secret"
        );

        let backup = Path::new(&outcome.backup_path);
        assert!(backup.is_file());
        assert!(backup
            .file_name()
            .unwrap()
            .to_string_lossy()
            .ends_with(".json.bak"));
        let backup_raw = fs::read_to_string(backup).unwrap();
        assert!(backup_raw.contains("super-secret-rpc-token"));

        let reloaded = AppState::from_data_dir(dir.clone(), true).snapshot().config;
        assert_eq!(reloaded.theme, "light");
        assert_eq!(reloaded.greeting, "迁移后的问候");
        assert_eq!(
            reloaded.engine_settings.aria2c.rpc_secret,
            "super-secret-rpc-token"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_rejects_corrupt_json_without_touching_config() {
        let dir = temp_dir();
        let state = AppState::from_data_dir(dir.clone(), true);
        let current = sample_config();
        state.save(&current).unwrap();
        let before = fs::read_to_string(&state.config_path).unwrap();

        let bad_path = dir.join("broken.json");
        fs::write(&bad_path, "{ this is not json").unwrap();
        let error = import_snapshot(&current, &bad_path, &dir, &state.config_path).unwrap_err();
        assert!(error.starts_with("E_CONFIG_INVALID"), "{error}");
        assert_eq!(fs::read_to_string(&state.config_path).unwrap(), before);
        assert!(!dir.join("config.json.bak").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_rejects_unsupported_schema_version() {
        let dir = temp_dir();
        let state = AppState::from_data_dir(dir.clone(), true);
        let current = sample_config();
        state.save(&current).unwrap();
        let before = fs::read_to_string(&state.config_path).unwrap();

        let snapshot = ConfigSnapshot {
            schema_version: 2,
            exported_at: "2026-12-26T00:00:00.000Z".into(),
            redacted_fields: Vec::new(),
            config: AppConfig::default(),
        };
        let path = dir.join("future.json");
        fs::write(&path, serde_json::to_string_pretty(&snapshot).unwrap()).unwrap();
        let error = import_snapshot(&current, &path, &dir, &state.config_path).unwrap_err();
        assert!(error.starts_with("E_CONFIG_INVALID"), "{error}");
        assert_eq!(fs::read_to_string(&state.config_path).unwrap(), before);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn custom_export_path_and_timestamp_are_stable() {
        assert_eq!(
            default_snapshot_file_name(1_766_678_400_000),
            "useful-tool-config-20251225.json"
        );
        assert_eq!(
            format_rfc3339(1_766_678_400_123),
            "2025-12-25T16:00:00.123Z"
        );
        let dir = temp_dir();
        let custom = dir.join("nested").join("my-snapshot.json");
        let config = sample_config();
        let output = export_snapshot(
            &config,
            &dir,
            Some(custom.to_string_lossy().as_ref()),
            1_766_678_400_000,
        )
        .unwrap();
        assert_eq!(PathBuf::from(output), custom);
        assert!(custom.is_file());
        let _ = fs::remove_dir_all(&dir);
    }
}
