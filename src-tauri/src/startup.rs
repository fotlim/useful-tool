//! Useful Tool — Phase 2A module 4: `useful.startup-manager` (real Windows startup manager).
//!
//! Scans the five real Windows startup locations (read-only):
//!
//! | `source`         | location                                                          |
//! |------------------|-------------------------------------------------------------------|
//! | `hkcu_run`       | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`              |
//! | `hklm_run`       | `HKLM\Software\Microsoft\Windows\CurrentVersion\Run`              |
//! | `wow6432_run`    | `HKLM\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run`  |
//! | `startup_user`   | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`         |
//! | `startup_common` | `%PROGRAMDATA%\Microsoft\Windows\Start Menu\Programs\Startup`     |
//!
//! Windows does not store the enabled flag in the `Run` value itself. Task
//! Manager disables an entry by writing a 12-byte `StartupApproved` binary
//! (first byte `0x02` = enabled, `0x03` = disabled) under
//! `...\Explorer\StartupApproved\{Run,Run32,StartupFolder}`. We follow that
//! convention: toggling never edits the original `Run` value.
//!
//! The main process is never elevated. Per-user entries (`hkcu_run`,
//! `startup_user`) are written in-process. Elevated entries go through the
//! allowlisted helper action `autostart.set_hklm` with params:
//!
//! ```json
//! {"root": "startup_approved_run" | "startup_approved_run32" | "startup_approved_folder",
//!  "name": "<StartupItem.name>", "enabled": true, "command": "<StartupItem.command>"}
//! ```
//!
//! `hklm_run` -> `startup_approved_run`, `wow6432_run` -> `startup_approved_run32`,
//! `startup_common` -> `startup_approved_folder`. (The helper's `hklm`/`wow6432`
//! roots are for writing the Run value; this module never does that.)
//!
//! Tauri commands exported for `lib.rs` registration: `startup_scan`,
//! `startup_scan_items`, `startup_summary`, `startup_set_enabled`,
//! `startup_open_location`, `startup_get_own_autostart`,
//! `startup_set_own_autostart`.

use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::path::{Path, PathBuf};
use winreg::enums::*;
use winreg::types::FromRegValue;
use winreg::{RegKey, RegValue, HKEY};

pub const SOURCE_HKCU_RUN: &str = "hkcu_run";
pub const SOURCE_HKLM_RUN: &str = "hklm_run";
pub const SOURCE_WOW6432_RUN: &str = "wow6432_run";
pub const SOURCE_STARTUP_USER: &str = "startup_user";
pub const SOURCE_STARTUP_COMMON: &str = "startup_common";

/// Display/ranking order used by `scan_startup_items()` (source includes no duplicates).
pub const STARTUP_SOURCE_ORDER: [&str; 5] = [
    SOURCE_HKCU_RUN,
    SOURCE_HKLM_RUN,
    SOURCE_WOW6432_RUN,
    SOURCE_STARTUP_USER,
    SOURCE_STARTUP_COMMON,
];

pub const RISK_NONE: &str = "none";
pub const RISK_WARNING: &str = "warning";
pub const RISK_DANGER: &str = "danger";

pub const REASON_FILE_MISSING: &str = "文件不存在";
pub const REASON_TEMP_PATH: &str = "路径位于临时目录";
pub const REASON_DOWNLOADS_PATH: &str = "路径位于下载目录";

pub const RUN_KEY_PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub const RUN_WOW6432_KEY_PATH: &str = r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run";

pub const STARTUP_APPROVED_RUN_PATH: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
pub const STARTUP_APPROVED_RUN32_PATH: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32";
pub const STARTUP_APPROVED_STARTUP_FOLDER_PATH: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder";

pub const LOCATION_HKCU_RUN: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
pub const LOCATION_HKLM_RUN: &str = r"HKLM\Software\Microsoft\Windows\CurrentVersion\Run";
pub const LOCATION_WOW6432_RUN: &str =
    r"HKLM\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run";

/// Name of our own `HKCU\...\Run` value (for the `--silent` autostart).
pub const OWN_AUTOSTART_NAME: &str = "UsefulTool";
pub const OWN_AUTOSTART_ARG: &str = "--silent";

/// One row shown by the startup manager page.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StartupItem {
    /// Stable id: `{source}:{name}`.
    pub id: String,
    pub name: String,
    pub command: String,
    /// One of `hkcu_run` / `hklm_run` / `wow6432_run` / `startup_user` / `startup_common`.
    pub source: String,
    pub enabled: bool,
    /// Registry key path or the startup-folder path.
    pub location: String,
    /// Extracted executable (registry) or the shortcut/file path (startup folder).
    pub file_path: Option<String>,
    pub file_exists: bool,
    /// `none` / `warning` / `danger`.
    pub risk_level: String,
    pub risk_reasons: Vec<String>,
    /// Best-effort `CompanyName` from the executable's version resource.
    pub publisher: Option<String>,
}

/// Counts for the Bento `useful.startup-manager:startup-manager` widget.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct StartupSummary {
    pub total: usize,
    pub enabled: usize,
    pub risky: usize,
}

fn source_rank(source: &str) -> usize {
    STARTUP_SOURCE_ORDER
        .iter()
        .position(|s| *s == source)
        .unwrap_or(usize::MAX)
}

fn startup_item_id(source: &str, name: &str) -> String {
    format!("{source}:{name}")
}

// ---------------------------------------------------------------------------
// StartupApproved binary codec
// ---------------------------------------------------------------------------

/// Decode a `StartupApproved` binary blob.
///
/// Windows uses a 12-byte REG_BINARY value whose first byte is `0x02` for an
/// enabled entry and `0x03` for a disabled one (the remaining bytes are a
/// FILETIME/zero padding). Anything malformed is treated as enabled, which is
/// also the default when no StartupApproved record exists.
pub fn decode_startup_approved(bytes: &[u8]) -> bool {
    match bytes.first() {
        Some(0x03) => false,
        Some(0x02) => true,
        _ => true,
    }
}

/// Encode an enabled/disabled flag as the 12-byte `StartupApproved` blob.
pub fn encode_startup_approved(enabled: bool) -> Vec<u8> {
    let mut bytes = vec![0u8; 12];
    bytes[0] = if enabled { 0x02 } else { 0x03 };
    bytes
}

fn read_approved_value(root: HKEY, subkey: &str, name: &str) -> Option<bool> {
    let key = RegKey::predef(root).open_subkey(subkey).ok()?;
    let value = key.get_raw_value(name).ok()?;
    Some(decode_startup_approved(&value.bytes))
}

/// Read the per-user `StartupApproved` record for a Run entry (`is_file=false`)
/// or a startup-folder file (`is_file=true`). `None` means no record exists
/// (a missing record is equivalent to enabled).
pub fn read_startup_approved(name: &str, is_file: bool) -> Option<bool> {
    let subkey = if is_file {
        STARTUP_APPROVED_STARTUP_FOLDER_PATH
    } else {
        STARTUP_APPROVED_RUN_PATH
    };
    read_approved_value(HKEY_CURRENT_USER, subkey, name)
}

fn startup_approved_state(source: &str, name: &str) -> Option<bool> {
    match source {
        SOURCE_HKCU_RUN => read_approved_value(HKEY_CURRENT_USER, STARTUP_APPROVED_RUN_PATH, name),
        SOURCE_HKLM_RUN => read_approved_value(HKEY_LOCAL_MACHINE, STARTUP_APPROVED_RUN_PATH, name)
            .or_else(|| read_approved_value(HKEY_CURRENT_USER, STARTUP_APPROVED_RUN_PATH, name)),
        SOURCE_WOW6432_RUN => {
            read_approved_value(HKEY_LOCAL_MACHINE, STARTUP_APPROVED_RUN32_PATH, name).or_else(
                || read_approved_value(HKEY_CURRENT_USER, STARTUP_APPROVED_RUN32_PATH, name),
            )
        }
        SOURCE_STARTUP_USER => read_approved_value(
            HKEY_CURRENT_USER,
            STARTUP_APPROVED_STARTUP_FOLDER_PATH,
            name,
        ),
        SOURCE_STARTUP_COMMON => read_approved_value(
            HKEY_LOCAL_MACHINE,
            STARTUP_APPROVED_STARTUP_FOLDER_PATH,
            name,
        )
        .or_else(|| {
            read_approved_value(
                HKEY_CURRENT_USER,
                STARTUP_APPROVED_STARTUP_FOLDER_PATH,
                name,
            )
        }),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Path / command helpers
// ---------------------------------------------------------------------------

/// Expand `%VAR%` environment references using the Win32 expansion rules.
pub fn expand_env_vars(input: &str) -> String {
    if !input.contains('%') {
        return input.to_string();
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Environment::ExpandEnvironmentStringsW;
        let wide: Vec<u16> = input.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let needed = ExpandEnvironmentStringsW(wide.as_ptr(), std::ptr::null_mut(), 0);
            if needed == 0 {
                return input.to_string();
            }
            let mut buffer = vec![0u16; needed as usize];
            let written =
                ExpandEnvironmentStringsW(wide.as_ptr(), buffer.as_mut_ptr(), needed as u32);
            if written == 0 || written > needed {
                return input.to_string();
            }
            let len = (written as usize).saturating_sub(1);
            String::from_utf16_lossy(&buffer[..len])
        }
    }
    #[cfg(not(windows))]
    {
        input.to_string()
    }
}

/// Extract the executable part of a `Run` command string.
///
/// Quoted paths may contain spaces: `"C:\Program Files\App\app.exe" --flag`.
/// For an unquoted command we try the longest whitespace-delimited prefix that
/// is an existing file first, then fall back to the first token.
pub fn extract_executable(command: &str) -> String {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let expanded = expand_env_vars(trimmed);
    let expanded = expanded.trim();

    if let Some(rest) = expanded.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return rest[..end].trim().to_string();
        }
        return rest.trim().to_string();
    }
    if let Some(rest) = expanded.strip_prefix('\'') {
        if let Some(end) = rest.find('\'') {
            return rest[..end].trim().to_string();
        }
        return rest.trim().to_string();
    }

    // Unquoted path with spaces: prefer the longest prefix that actually exists.
    for (idx, ch) in expanded.char_indices().rev() {
        if ch.is_whitespace() {
            let candidate = expanded[..idx].trim_end();
            if !candidate.is_empty() && Path::new(candidate).is_file() {
                return candidate.to_string();
            }
        }
    }
    expanded.split_whitespace().next().unwrap_or("").to_string()
}

/// Heuristic risk reasons for an already-extracted file path. Empty = no risk.
pub fn is_risky_path(path: &str) -> Vec<String> {
    let normalized = path.replace('/', "\\").to_ascii_lowercase();
    let parts: Vec<&str> = normalized.split('\\').filter(|p| !p.is_empty()).collect();
    let mut reasons = Vec::new();
    if parts.iter().any(|p| *p == "temp" || *p == "tmp") {
        reasons.push(REASON_TEMP_PATH.to_string());
    }
    if parts.iter().any(|p| *p == "downloads") {
        reasons.push(REASON_DOWNLOADS_PATH.to_string());
    }
    reasons
}

/// Combine path heuristics with the file-existence check.
pub fn assess_startup_risk(path: &str, file_exists: bool) -> (String, Vec<String>) {
    let mut reasons = is_risky_path(path);
    if !file_exists {
        reasons.insert(0, REASON_FILE_MISSING.to_string());
    }
    let level = if reasons.is_empty() {
        RISK_NONE
    } else if reasons.len() >= 2 {
        RISK_DANGER
    } else {
        RISK_WARNING
    };
    (level.to_string(), reasons)
}

fn resolve_existing_file(executable: &str) -> Option<PathBuf> {
    let raw = executable.trim().trim_matches('"');
    if raw.is_empty() {
        return None;
    }
    let direct = PathBuf::from(raw);
    if direct.is_file() {
        return Some(direct);
    }
    if direct.is_absolute() {
        return None;
    }

    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_var));
    }
    if let Some(root) = std::env::var_os("SystemRoot") {
        let root = PathBuf::from(root);
        dirs.push(root.join("System32"));
        dirs.push(root);
    }

    let has_ext = direct.extension().is_some();
    for dir in dirs {
        let candidate = dir.join(&direct);
        if candidate.is_file() {
            return Some(candidate);
        }
        if !has_ext {
            for ext in ["exe", "bat", "cmd", "com"] {
                let with_ext = dir.join(format!("{raw}.{ext}"));
                if with_ext.is_file() {
                    return Some(with_ext);
                }
            }
        }
    }
    None
}

/// Best-effort file `CompanyName` from the version resource (None if absent).
#[cfg(windows)]
fn file_publisher(path: &str) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
    };

    if path.is_empty() {
        return None;
    }
    let wide: Vec<u16> = std::ffi::OsStr::new(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut dummy_handle: u32 = 0;
    let size = unsafe { GetFileVersionInfoSizeW(wide.as_ptr(), &mut dummy_handle) };
    if size == 0 {
        return None;
    }
    let mut block = vec![0u8; size as usize];
    let ok = unsafe {
        GetFileVersionInfoW(
            wide.as_ptr(),
            0,
            size,
            block.as_mut_ptr() as *mut core::ffi::c_void,
        )
    };
    if ok == 0 {
        return None;
    }

    let mut translations: Vec<(u16, u16)> = Vec::new();
    let translation_query: Vec<u16> = "\\VarFileInfo\\Translation"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
    let mut len: u32 = 0;
    let ok = unsafe {
        VerQueryValueW(
            block.as_ptr() as *const core::ffi::c_void,
            translation_query.as_ptr(),
            &mut ptr,
            &mut len,
        )
    };
    if ok != 0 && !ptr.is_null() && len >= 4 {
        let words = unsafe { std::slice::from_raw_parts(ptr as *const u16, (len as usize) / 2) };
        for pair in words.chunks_exact(2) {
            translations.push((pair[0], pair[1]));
        }
    }
    if translations.is_empty() {
        translations.push((0x0409, 0x04b0));
    }

    for (lang, codepage) in translations {
        let query = format!("\\StringFileInfo\\{lang:04x}{codepage:04x}\\CompanyName");
        let query: Vec<u16> = query.encode_utf16().chain(std::iter::once(0)).collect();
        let mut value_ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut value_len: u32 = 0;
        let ok = unsafe {
            VerQueryValueW(
                block.as_ptr() as *const core::ffi::c_void,
                query.as_ptr(),
                &mut value_ptr,
                &mut value_len,
            )
        };
        if ok == 0 || value_ptr.is_null() || value_len == 0 {
            continue;
        }
        let words =
            unsafe { std::slice::from_raw_parts(value_ptr as *const u16, value_len as usize) };
        let end = words.iter().position(|c| *c == 0).unwrap_or(words.len());
        let publisher = String::from_utf16_lossy(&words[..end]).trim().to_string();
        if !publisher.is_empty() {
            return Some(publisher);
        }
    }
    None
}

#[cfg(not(windows))]
fn file_publisher(_path: &str) -> Option<String> {
    None
}

// ---------------------------------------------------------------------------
// Scan
// ---------------------------------------------------------------------------

fn registry_value_text(value: &RegValue<'_>) -> Option<String> {
    match &value.vtype {
        REG_SZ | REG_EXPAND_SZ | REG_MULTI_SZ => String::from_reg_value(value).ok(),
        _ => None,
    }
}

fn build_registry_item(
    source: &str,
    name: &str,
    command: String,
    enabled: bool,
    location: &str,
) -> StartupItem {
    let executable = extract_executable(&command);
    let (file_path, file_exists) = if executable.is_empty() {
        (None, false)
    } else if let Some(resolved) = resolve_existing_file(&executable) {
        (Some(resolved.to_string_lossy().into_owned()), true)
    } else {
        (Some(executable.clone()), false)
    };
    let publisher = if file_exists {
        file_publisher(file_path.as_deref().unwrap_or(""))
    } else {
        None
    };
    let (risk_level, risk_reasons) =
        assess_startup_risk(file_path.as_deref().unwrap_or(""), file_exists);

    StartupItem {
        id: startup_item_id(source, name),
        name: name.to_string(),
        command,
        source: source.to_string(),
        enabled,
        location: location.to_string(),
        file_path,
        file_exists,
        risk_level,
        risk_reasons,
        publisher,
    }
}

fn scan_registry_run(hive: HKEY, subkey: &str, source: &str, location: &str) -> Vec<StartupItem> {
    let root = RegKey::predef(hive);
    let key = match root.open_subkey(subkey) {
        Ok(key) => key,
        Err(_) => return Vec::new(),
    };
    let mut items = Vec::new();
    for entry in key.enum_values().flatten() {
        let (name, value) = entry;
        if name.trim().is_empty() {
            continue;
        }
        let Some(raw_command) = registry_value_text(&value) else {
            continue;
        };
        let command = expand_env_vars(raw_command.trim());
        if command.trim().is_empty() {
            continue;
        }
        let enabled = startup_approved_state(source, &name).unwrap_or(true);
        items.push(build_registry_item(
            source, &name, command, enabled, location,
        ));
    }
    items
}

pub fn startup_user_dir() -> Option<PathBuf> {
    let base = std::env::var_os("APPDATA").map(PathBuf::from).or_else(|| {
        std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("AppData").join("Roaming"))
    })?;
    Some(
        base.join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join("Startup"),
    )
}

pub fn startup_common_dir() -> Option<PathBuf> {
    let base = std::env::var_os("PROGRAMDATA")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("SystemDrive")
                .map(|d| PathBuf::from(format!("{}\\ProgramData", d.to_string_lossy())))
        })?;
    Some(
        base.join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join("Startup"),
    )
}

fn scan_startup_folder(folder: &Path, source: &str) -> Vec<StartupItem> {
    let entries = match std::fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(_) => return Vec::new(),
    };
    let location = folder.to_string_lossy().into_owned();
    let mut items = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = match path.file_name().and_then(|n| n.to_str()) {
            Some(name) => name.to_string(),
            None => continue,
        };
        if name.eq_ignore_ascii_case("desktop.ini") {
            continue;
        }
        let path_string = path.to_string_lossy().into_owned();
        let enabled = startup_approved_state(source, &name).unwrap_or(true);
        let (risk_level, risk_reasons) = assess_startup_risk(&path_string, true);
        let publisher = file_publisher(&path_string);
        items.push(StartupItem {
            id: startup_item_id(source, &name),
            name,
            command: path_string.clone(),
            source: source.to_string(),
            enabled,
            location: location.clone(),
            file_path: Some(path_string),
            file_exists: true,
            risk_level,
            risk_reasons,
            publisher,
        });
    }
    items
}

/// Read every real startup source and return the merged, deterministic list.
///
/// This function is read-only: it never creates a key or a value.
pub fn scan_startup_items() -> Vec<StartupItem> {
    let mut items = Vec::new();
    items.extend(scan_registry_run(
        HKEY_CURRENT_USER,
        RUN_KEY_PATH,
        SOURCE_HKCU_RUN,
        LOCATION_HKCU_RUN,
    ));
    items.extend(scan_registry_run(
        HKEY_LOCAL_MACHINE,
        RUN_KEY_PATH,
        SOURCE_HKLM_RUN,
        LOCATION_HKLM_RUN,
    ));
    items.extend(scan_registry_run(
        HKEY_LOCAL_MACHINE,
        RUN_WOW6432_KEY_PATH,
        SOURCE_WOW6432_RUN,
        LOCATION_WOW6432_RUN,
    ));
    if let Some(dir) = startup_user_dir() {
        items.extend(scan_startup_folder(&dir, SOURCE_STARTUP_USER));
    }
    if let Some(dir) = startup_common_dir() {
        items.extend(scan_startup_folder(&dir, SOURCE_STARTUP_COMMON));
    }

    items.sort_by(|a, b| {
        source_rank(&a.source)
            .cmp(&source_rank(&b.source))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    // Defensive: ids are documented as stable and unique.
    let mut seen = std::collections::HashSet::new();
    items.retain(|item| seen.insert(item.id.clone()));
    items
}

/// Aggregate counts for the Bento widget.
pub fn summarize_startup_items(items: &[StartupItem]) -> StartupSummary {
    StartupSummary {
        total: items.len(),
        enabled: items.iter().filter(|i| i.enabled).count(),
        risky: items.iter().filter(|i| i.risk_level != RISK_NONE).count(),
    }
}

// ---------------------------------------------------------------------------
// Toggle (write)
// ---------------------------------------------------------------------------

fn write_startup_approved(is_file: bool, name: &str, enabled: bool) -> Result<(), String> {
    let subkey = if is_file {
        STARTUP_APPROVED_STARTUP_FOLDER_PATH
    } else {
        STARTUP_APPROVED_RUN_PATH
    };
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (key, _) = hkcu
        .create_subkey(subkey)
        .map_err(|e| format!("打开 HKCU StartupApproved 失败: {e}"))?;
    let bytes = encode_startup_approved(enabled);
    let raw = RegValue {
        bytes: Cow::Owned(bytes),
        vtype: REG_BINARY,
    };
    key.set_raw_value(name, &raw)
        .map_err(|e| format!("写入 StartupApproved 失败: {e}"))?;
    Ok(())
}

/// Elevated roots accepted by the helper's `autostart.set_hklm` action.
///
/// - `hklm_run`       -> `startup_approved_run`
/// - `wow6432_run`    -> `startup_approved_run32`
/// - `startup_common` -> `startup_approved_folder`
fn helper_root_for_source(source: &str) -> Option<&'static str> {
    match source {
        SOURCE_HKLM_RUN => Some("startup_approved_run"),
        SOURCE_WOW6432_RUN => Some("startup_approved_run32"),
        SOURCE_STARTUP_COMMON => Some("startup_approved_folder"),
        _ => None,
    }
}

/// Toggle one startup item's enabled state.
///
/// `hkcu_run` / `startup_user` write the HKCU `StartupApproved` binary
/// in-process. `hklm_run` / `wow6432_run` / `startup_common` call the elevated
/// helper action `autostart.set_hklm` with
/// `{"root": <see helper_root_for_source>, "name": item.name, "enabled": enabled,
///   "command": item.command}`. The original `Run` value is never modified.
pub fn set_startup_item_enabled(item: &StartupItem, enabled: bool) -> Result<(), String> {
    match item.source.as_str() {
        SOURCE_HKCU_RUN => write_startup_approved(false, &item.name, enabled),
        SOURCE_STARTUP_USER => write_startup_approved(true, &item.name, enabled),
        SOURCE_HKLM_RUN | SOURCE_WOW6432_RUN | SOURCE_STARTUP_COMMON => {
            let root = helper_root_for_source(&item.source)
                .ok_or_else(|| format!("未知启动项来源: {}", item.source))?;
            let params = serde_json::json!({
                "root": root,
                "name": item.name,
                "enabled": enabled,
                "command": item.command,
            });
            crate::helper_client::call_helper("autostart.set_hklm", params)
                .map(|_| ())
                .map_err(|e| format!("helper autostart.set_hklm 失败: {e}"))
        }
        other => Err(format!("未知启动项来源: {other}")),
    }
}

// ---------------------------------------------------------------------------
// Own silent autostart (HKCU\...\Run value "UsefulTool" -> "<exe>" --silent)
// ---------------------------------------------------------------------------

fn own_autostart_command() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| format!("获取当前程序路径失败: {e}"))?;
    Ok(format!("\"{}\" {OWN_AUTOSTART_ARG}", exe.display()))
}

/// Write/remove our own HKCU `Run` value: `UsefulTool` = `"<current_exe>" --silent`.
pub fn set_own_silent_autostart(enabled: bool) -> Result<(), String> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if enabled {
        let (key, _) = hkcu
            .create_subkey(RUN_KEY_PATH)
            .map_err(|e| format!("打开 HKCU Run 失败: {e}"))?;
        let command = own_autostart_command()?;
        key.set_value(OWN_AUTOSTART_NAME, &command)
            .map_err(|e| format!("写入 HKCU Run 失败: {e}"))?;
        // An old explicit disable record would override the Run value.
        if let Ok(approved) = hkcu.open_subkey(STARTUP_APPROVED_RUN_PATH) {
            let _ = approved.delete_value(OWN_AUTOSTART_NAME);
        }
    } else {
        match hkcu.open_subkey_with_flags(RUN_KEY_PATH, KEY_SET_VALUE) {
            Ok(key) => match key.delete_value(OWN_AUTOSTART_NAME) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("删除 HKCU Run 失败: {e}")),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("打开 HKCU Run 失败: {e}")),
        }
        if let Ok(approved) = hkcu.open_subkey(STARTUP_APPROVED_RUN_PATH) {
            let _ = approved.delete_value(OWN_AUTOSTART_NAME);
        }
    }
    Ok(())
}

/// True when our `UsefulTool` HKCU Run value exists and is not disabled.
pub fn own_silent_autostart_enabled() -> bool {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let Ok(key) = hkcu.open_subkey(RUN_KEY_PATH) else {
        return false;
    };
    let Ok(command) = key.get_value::<String, _>(OWN_AUTOSTART_NAME) else {
        return false;
    };
    if command.trim().is_empty() {
        return false;
    }
    read_approved_value(
        HKEY_CURRENT_USER,
        STARTUP_APPROVED_RUN_PATH,
        OWN_AUTOSTART_NAME,
    )
    .unwrap_or(true)
}

/// True if the process was started with the `--silent` flag (any position).
pub fn should_start_silent(args: &[String]) -> bool {
    args.iter().any(|a| a.trim() == OWN_AUTOSTART_ARG)
}

/// `should_start_silent` applied to the real process command line.
pub fn launched_with_silent() -> bool {
    let args: Vec<String> = std::env::args().collect();
    should_start_silent(&args)
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn startup_scan() -> Vec<StartupItem> {
    crate::async_util::run_blocking("startup.scan", scan_startup_items)
        .await
        .unwrap_or_default()
}

/// Alias kept because the Phase 2A plan also referred to this command name.
#[tauri::command]
pub async fn startup_scan_items() -> Vec<StartupItem> {
    crate::async_util::run_blocking("startup.scan_items", scan_startup_items)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn startup_summary() -> StartupSummary {
    crate::async_util::run_blocking("startup.summary", || {
        summarize_startup_items(&scan_startup_items())
    })
    .await
    .unwrap_or_default()
}

/// Toggle by stable id: fresh scan -> find -> `set_startup_item_enabled` -> rescan.
#[tauri::command]
pub async fn startup_set_enabled(id: String, enabled: bool) -> Result<Vec<StartupItem>, String> {
    let outcome = crate::async_util::run_blocking("startup.set_enabled", move || {
        let items = scan_startup_items();
        let item = items
            .iter()
            .find(|item| item.id == id)
            .ok_or_else(|| format!("未找到启动项: {id}"))?;
        set_startup_item_enabled(item, enabled)?;
        Ok(scan_startup_items())
    })
    .await?;
    outcome
}

#[tauri::command]
pub async fn startup_open_location(id: String) -> Result<(), String> {
    let outcome = crate::async_util::run_blocking("startup.open_location", move || {
        let items = scan_startup_items();
        let item = items
            .iter()
            .find(|item| item.id == id)
            .ok_or_else(|| format!("未找到启动项: {id}"))?;
        open_startup_item_location(item)
    })
    .await?;
    outcome
}

fn spawn_explorer(args: &[&str]) -> Result<(), String> {
    let mut command = std::process::Command::new("explorer.exe");
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("启动 explorer.exe 失败: {e}"))
}

fn open_startup_item_location(item: &StartupItem) -> Result<(), String> {
    if let Some(path) = item.file_path.as_deref().filter(|p| !p.is_empty()) {
        if Path::new(path).exists() {
            let arg = format!("/select,{path}");
            return spawn_explorer(&[&arg]);
        }
        if let Some(parent) = Path::new(path).parent().filter(|p| p.exists()) {
            return spawn_explorer(&[&parent.to_string_lossy()]);
        }
    }
    if (item.source == SOURCE_STARTUP_USER || item.source == SOURCE_STARTUP_COMMON)
        && Path::new(&item.location).exists()
    {
        return spawn_explorer(&[&item.location]);
    }
    Err(format!("找不到可定位的文件: {}", item.name))
}

#[tauri::command]
pub async fn startup_get_own_autostart() -> bool {
    crate::async_util::run_blocking("startup.get_own_autostart", own_silent_autostart_enabled)
        .await
        .unwrap_or(false)
}

#[tauri::command]
pub async fn startup_set_own_autostart(enabled: bool) -> Result<bool, String> {
    let outcome = crate::async_util::run_blocking("startup.set_own_autostart", move || {
        set_own_silent_autostart(enabled)?;
        Ok(own_silent_autostart_enabled())
    })
    .await?;
    outcome
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_approved_bit_codec() {
        let enabled = encode_startup_approved(true);
        assert_eq!(enabled.len(), 12);
        assert_eq!(enabled[0], 0x02);
        assert!(enabled[1..].iter().all(|b| *b == 0));
        assert!(decode_startup_approved(&enabled));

        let disabled = encode_startup_approved(false);
        assert_eq!(disabled.len(), 12);
        assert_eq!(disabled[0], 0x03);
        assert!(disabled[1..].iter().all(|b| *b == 0));
        assert!(!decode_startup_approved(&disabled));

        // Missing/malformed data defaults to enabled.
        assert!(decode_startup_approved(&[]));
        assert!(decode_startup_approved(&[
            0x02, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8
        ]));
        assert!(!decode_startup_approved(&[
            0x03, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8
        ]));
    }

    #[test]
    fn extract_executable_quoted_and_unquoted() {
        assert_eq!(
            extract_executable(r#""C:\Program Files\Useful Tool\useful-tool.exe" --silent"#),
            r"C:\Program Files\Useful Tool\useful-tool.exe"
        );
        assert_eq!(
            extract_executable(r"C:\Windows\System32\notepad.exe /f"),
            r"C:\Windows\System32\notepad.exe"
        );
        assert_eq!(
            extract_executable("  \"C:\\Windows\\System32\\notepad.exe\"  "),
            r"C:\Windows\System32\notepad.exe"
        );
        assert_eq!(extract_executable(""), "");
        assert_eq!(extract_executable("notepad.exe -a"), "notepad.exe");

        let expanded = expand_env_vars(r"%SystemRoot%\System32\notepad.exe --x");
        if let Some(root) = std::env::var_os("SystemRoot") {
            assert!(expanded
                .to_lowercase()
                .starts_with(&root.to_string_lossy().to_lowercase()));
        }
        assert_eq!(
            extract_executable(&expanded),
            format!(
                "{}\\System32\\notepad.exe",
                std::env::var("SystemRoot").unwrap_or_default()
            )
        );
    }

    #[test]
    fn risk_flags_detect_missing_and_temp() {
        let temp = is_risky_path(r"C:\Users\lin\AppData\Local\Temp\drop\loader.exe");
        assert_eq!(temp, vec![REASON_TEMP_PATH.to_string()]);
        let downloads = is_risky_path(r"C:\Users\lin\Downloads\setup.exe");
        assert_eq!(downloads, vec![REASON_DOWNLOADS_PATH.to_string()]);
        assert!(is_risky_path(r"C:\Windows\System32\notepad.exe").is_empty());

        let (level, reasons) = assess_startup_risk(r"C:\Windows\System32\notepad.exe", false);
        assert_eq!(level, RISK_WARNING);
        assert!(reasons.contains(&REASON_FILE_MISSING.to_string()));

        let (level, reasons) = assess_startup_risk(r"C:\Windows\System32\notepad.exe", true);
        assert_eq!(level, RISK_NONE);
        assert!(reasons.is_empty());
    }

    #[test]
    fn startup_scan_is_safe_and_read_only() {
        let items = scan_startup_items();
        let mut seen = std::collections::HashSet::new();
        let mut last_rank = 0usize;
        for item in &items {
            assert!(seen.insert(item.id.clone()), "duplicate id: {}", item.id);
            assert_eq!(item.id, format!("{}:{}", item.source, item.name));
            assert!(STARTUP_SOURCE_ORDER.contains(&item.source.as_str()));
            assert!(matches!(
                item.risk_level.as_str(),
                RISK_NONE | RISK_WARNING | RISK_DANGER
            ));
            let rank = source_rank(&item.source);
            assert!(rank >= last_rank);
            last_rank = rank;
        }
        // Calling again must not mutate and must not panic even when keys are absent.
        let again = scan_startup_items();
        assert_eq!(items.len(), again.len());
    }

    #[test]
    fn silent_flag_detection() {
        let args = vec!["useful-tool.exe".to_string(), "--silent".to_string()];
        assert!(should_start_silent(&args));
        assert!(!should_start_silent(&["useful-tool.exe".to_string()]));
        assert!(!should_start_silent(&["--silent-mode".to_string()]));
        assert!(!should_start_silent(&[]));
    }

    #[test]
    fn startup_item_serde_is_camel_case() {
        let item = StartupItem {
            id: "hkcu_run:Demo".into(),
            name: "Demo".into(),
            command: "\"C:\\Demo\\demo.exe\" --run".into(),
            source: SOURCE_HKCU_RUN.into(),
            enabled: true,
            location: LOCATION_HKCU_RUN.into(),
            file_path: Some("C:\\Demo\\demo.exe".into()),
            file_exists: true,
            risk_level: RISK_NONE.into(),
            risk_reasons: vec![],
            publisher: None,
        };
        let value = serde_json::to_value(&item).unwrap();
        for key in [
            "id",
            "name",
            "command",
            "source",
            "enabled",
            "location",
            "filePath",
            "fileExists",
            "riskLevel",
            "riskReasons",
            "publisher",
        ] {
            assert!(value.get(key).is_some(), "missing {key}");
        }
        assert!(value.get("file_path").is_none());
        assert!(value.get("risk_level").is_none());
    }

    #[test]
    fn startup_summary_counts_enabled_and_risky() {
        fn item(risk: &str, enabled: bool) -> StartupItem {
            StartupItem {
                id: format!("hkcu_run:{risk}{enabled}"),
                name: format!("{risk}{enabled}"),
                command: String::new(),
                source: SOURCE_HKCU_RUN.into(),
                enabled,
                location: LOCATION_HKCU_RUN.into(),
                file_path: None,
                file_exists: false,
                risk_level: risk.into(),
                risk_reasons: vec![],
                publisher: None,
            }
        }
        let items = vec![
            item(RISK_NONE, true),
            item(RISK_WARNING, false),
            item(RISK_NONE, true),
        ];
        let s = summarize_startup_items(&items);
        assert_eq!(
            s,
            StartupSummary {
                total: 3,
                enabled: 2,
                risky: 1
            }
        );
    }

    #[test]
    fn helper_root_mapping_covers_elevated_sources() {
        assert_eq!(
            helper_root_for_source(SOURCE_HKLM_RUN),
            Some("startup_approved_run")
        );
        assert_eq!(
            helper_root_for_source(SOURCE_WOW6432_RUN),
            Some("startup_approved_run32")
        );
        assert_eq!(
            helper_root_for_source(SOURCE_STARTUP_COMMON),
            Some("startup_approved_folder")
        );
        assert_eq!(helper_root_for_source(SOURCE_HKCU_RUN), None);
    }
}
