//! Phase 2B — 真实 ncmdump 音乐解锁引擎。
//!
//! 真实 CLI 是 ncmdump v2.0.1（src/cli/main.cpp）：
//!   `ncmdump [OPTIONS] <files...>`
//! 只支持 `-o/--output <dir>`、`-d/--directory <dir>`、`-r/--recursive`、
//! `-m/--remove`、`-v/--version`、`-h/--help`。
//!
//! 因此本模块的边界很明确：
//! - 并发由本模块的 tokio worker 池实现（engineSettings.ncmdump.threads，1–32），
//!   不是 CLI 参数；
//! - keepMetadata / keepCover 是设置与任务结果上的策略记录。v2.0.1 的 ncmdump 始终
//!   写 metadata 与 cover，没有可以关闭它们的开关，本模块绝不向 CLI 伪造
//!   `--keep-metadata` / `--keep-cover`；
//! - 默认 engineAdvanced 里的 `--recursive` / `--keep-metadata` / `--keep-cover`
//!   会在参数组装时被解释掉：递归由 `expand_ncm_paths` 自己完成，keep 两行只是设置别名；
//! - 用户 Extra CLI Args / rawConfig 里除受管参数外的其他 token 原样传给 CLI；
//! - 每个任务独占一个 staging 目录（`<dataDir>/ncm-staging/<taskId>/`），成功后按
//!   conflictPolicy 落盘（skip / overwrite / rename → `stem (1).ext`），失败不留残渣。
//! - 最终输出统一写入 `moduleDirs.ncmOutput`（目录不存在时自动 create_dir_all）；
//!   `moduleDirs.ncmSameSource` 仅为旧 config.json 的反序列化兼容字段，不再参与路径决策。
//!
//! 对外命令（由 lib.rs 的 generate_handler! 注册）：
//! - `ncm_expand_paths(paths) -> Result<Vec<String>, String>`
//! - `ncm_enqueue(app, paths, state) -> Result<Vec<NcmTask>, String>`
//! - `ncm_start(app, state) -> Result<Vec<NcmTask>, String>`
//! - `ncm_get_queue() -> Vec<NcmTask>`
//! - `ncm_cancel_all(app) -> Result<Vec<NcmTask>, String>`
//! - `ncm_clear_finished(app) -> Vec<NcmTask>`
//! - `ncm_remove_task(app, task_id) -> Result<Vec<NcmTask>, String>`
//! - `ncm_open_output(task_id, state) -> Result<bool, String>`
//! - `ncm_get_engine_status(state) -> NcmEngineStatus`
//!
//! 事件：
//! - `useful-tool://ncm-task`  → 单条 NcmTask（每次状态变化）
//! - `useful-tool://ncm-queue` → Vec<NcmTask>（全量队列快照）

use crate::app_state::{AppConfig, AppState, EngineAdvanced, NcmDumpConfig};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncReadExt;
use tokio::sync::{watch, Semaphore};

pub const NCM_PLUGIN_ID: &str = "useful.ncm-unlock";
pub const NCM_TASK_EVENT: &str = "useful-tool://ncm-task";
pub const NCM_QUEUE_EVENT: &str = "useful-tool://ncm-queue";
pub const E_PLUGIN_DISABLED: &str = "E_PLUGIN_DISABLED";
pub const E_COMPONENT_MISSING: &str = "E_COMPONENT_MISSING";
/// 单个 ncmdump 子进程的硬超时。
pub const NCM_TASK_TIMEOUT_MS: u64 = 120_000;
/// worker 池并发上限（用户 threads 设置会被夹到 1..=32）。
pub const NCM_MAX_THREADS: u32 = 32;

pub const STATUS_WAITING: &str = "waiting";
pub const STATUS_DECRYPTING: &str = "decrypting";
pub const STATUS_DONE: &str = "done";
pub const STATUS_FAILED: &str = "failed";
pub const STATUS_SKIPPED: &str = "skipped";
pub const STATUS_CANCELLED: &str = "cancelled";

/* --------------------------------------------------------------------------
Time / small helpers
-------------------------------------------------------------------------- */

/// 当前 Unix 毫秒时间戳。
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn os_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// 路径去重键：Windows 大小写不敏感，统一分隔符后比较。
fn path_key(path: &Path) -> String {
    path.to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase()
}

fn sort_dedupe_paths(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<PathBuf> = Vec::with_capacity(paths.len());
    for p in paths {
        if seen.insert(path_key(&p)) {
            out.push(p);
        }
    }
    out.sort_by_key(|p| path_key(p));
    out
}

/// `*.ncm` 扩展名判断，大小写不敏感。
pub fn is_ncm_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("ncm"))
        .unwrap_or(false)
}

/* --------------------------------------------------------------------------
1) Path expansion
-------------------------------------------------------------------------- */

fn walk_ncm(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let file_type = match entry.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        // 不跟随目录符号链接，避免环路。
        if file_type.is_dir() {
            walk_ncm(&path, out);
        } else if file_type.is_file() && is_ncm_path(&path) {
            out.push(path);
        }
    }
}

/// 递归收集目录下的 .ncm 文件（扩展名大小写不敏感，按路径排序、去重）。
pub fn collect_ncm_in_dir(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if !dir.is_dir() {
        return out;
    }
    walk_ncm(dir, &mut out);
    sort_dedupe_paths(out)
}

/// 把用户传入的路径（文件或目录）展开成 .ncm 文件列表。
///
/// - 文件：仅当扩展名是 .ncm（大小写不敏感）才收录；
/// - 目录：`collect_ncm_in_dir` 递归展开；
/// - 不存在 / 非 .ncm / 不可读：静默忽略；最终排序去重。
pub fn expand_ncm_paths(paths: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<PathBuf> = Vec::new();
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = PathBuf::from(trimmed);
        match std::fs::metadata(&path) {
            Ok(meta) if meta.is_file() => {
                if is_ncm_path(&path) {
                    out.push(path);
                }
            }
            Ok(meta) if meta.is_dir() => out.extend(collect_ncm_in_dir(&path)),
            _ => {}
        }
    }
    Ok(sort_dedupe_paths(out)
        .into_iter()
        .map(|p| os_string(&p))
        .collect())
}

/* --------------------------------------------------------------------------
2) Conflict policy (pure planning)
-------------------------------------------------------------------------- */

/// `plan_conflict_path` 的纯决策结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConflictOutcome {
    /// 目标不存在，直接写到该路径。
    Use(PathBuf),
    /// 冲突策略为 skip：跳过这个最终路径。
    Skip(PathBuf),
    /// 冲突策略为 overwrite：覆盖这个最终路径（调用方负责先删已有文件）。
    Overwrite(PathBuf),
    /// 冲突策略为 rename：写入这个已经空出来的新路径。
    Rename(PathBuf),
}

/// 兼容别名：`ConflictDecision` 与 `ConflictOutcome` 是同一个枚举。
pub type ConflictDecision = ConflictOutcome;

/// 生成 `stem (1).ext`、`stem (2).ext` ... 中第一个尚不存在的路径。
pub fn next_rename_path(final_path: &Path) -> PathBuf {
    let parent = final_path.parent().unwrap_or_else(|| Path::new(""));
    let stem = final_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "output".to_string());
    let ext = final_path
        .extension()
        .map(|e| e.to_string_lossy().into_owned());
    for index in 1..=9999u32 {
        let name = match &ext {
            Some(ext) => format!("{stem} ({index}).{ext}"),
            None => format!("{stem} ({index})"),
        };
        let candidate = parent.join(name);
        if !candidate.exists() {
            return candidate;
        }
    }
    // 理论上到不了：用最后一个候选兜底。
    parent.join(match &ext {
        Some(ext) => format!("{stem} (9999).{ext}"),
        None => format!("{stem} (9999)"),
    })
}

/// 纯函数：给定最终目标路径与冲突策略，决定怎么落盘。
///
/// - `skip`：存在 → `Skip(final)`；
/// - `overwrite`：存在 → `Overwrite(final)`；
/// - `rename`：存在 → `Rename(stem (1).ext)`（一直递增到空位）；
/// - 其它未知策略按默认的 `rename` 处理。
pub fn plan_conflict_path(final_path: &Path, policy: &str) -> ConflictOutcome {
    if !final_path.exists() {
        return ConflictOutcome::Use(final_path.to_path_buf());
    }
    let normalized = policy.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "skip" => ConflictOutcome::Skip(final_path.to_path_buf()),
        "overwrite" => ConflictOutcome::Overwrite(final_path.to_path_buf()),
        _ => ConflictOutcome::Rename(next_rename_path(final_path)),
    }
}

/// `plan_conflict_path` 的别名（语义相同）。
pub fn resolve_conflict(final_path: &Path, policy: &str) -> ConflictOutcome {
    plan_conflict_path(final_path, policy)
}

/// 计算某条 ncmdump 产物的最终目标路径（只做目录/文件名，不处理冲突）。
///
/// 目录：一律使用 `moduleDirs.ncmOutput`；`moduleDirs.ncmSameSource` 仅为旧配置兼容字段，
/// 不参与任何路径决策。未配置输出目录时防御性退回源文件所在目录。
/// 文件名：使用产物自己的文件名（ncmdump 会给 .flac 或 .mp3，不能拿源文件 .ncm 顶替）。
pub fn resolve_output_path(source: &Path, produced_file: &Path, config: &AppConfig) -> PathBuf {
    let configured = config.module_dirs.ncm_output.trim();
    let dir: PathBuf = if configured.is_empty() {
        source
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from(""))
    } else {
        PathBuf::from(configured)
    };
    let name = produced_file
        .file_name()
        .map(PathBuf::from)
        .unwrap_or_else(|| produced_file.to_path_buf());
    dir.join(name)
}

/* --------------------------------------------------------------------------
3) Argument assembly
-------------------------------------------------------------------------- */

/// 参数组装结果：真正的 argv 数组 + 给用户看的解释性 warnings。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NcmArgSet {
    pub args: Vec<String>,
    pub warnings: Vec<String>,
}

fn push_warning(warnings: &mut Vec<String>, message: String) {
    if !warnings.iter().any(|w| w == &message) {
        warnings.push(message);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BlockedKind {
    Output,
    Directory,
    Remove,
    Recursive,
    Version,
    Help,
    KeepMetadata,
    KeepCover,
    Threads,
}

fn classify_blocked(token: &str) -> Option<(BlockedKind, bool)> {
    let head = token
        .split('=')
        .next()
        .unwrap_or(token)
        .to_ascii_lowercase();
    let (kind, takes_value) = match head.as_str() {
        "-o" | "--output" => (BlockedKind::Output, true),
        "-d" | "--directory" => (BlockedKind::Directory, true),
        "-m" | "--remove" => (BlockedKind::Remove, false),
        "-r" | "--recursive" => (BlockedKind::Recursive, false),
        "-v" | "--version" => (BlockedKind::Version, false),
        "-h" | "--help" => (BlockedKind::Help, false),
        "--keep-metadata" | "--keepmetadata" | "--preserve-meta" | "--preserve-metadata" => {
            (BlockedKind::KeepMetadata, false)
        }
        "--keep-cover" | "--keepcover" => (BlockedKind::KeepCover, false),
        "--threads" | "-t" | "--jobs" => (BlockedKind::Threads, true),
        _ => return None,
    };
    Some((kind, takes_value))
}

fn blocked_warning(kind: BlockedKind, token: &str, config: &NcmDumpConfig) -> String {
    match kind {
        BlockedKind::Output | BlockedKind::Directory => format!(
            "已忽略用户输出/目录参数 {token}：输出目录由程序按设置统一传入 -o（每任务 staging）"
        ),
        BlockedKind::Remove => format!(
            "已忽略 {token}：为保护原始 .ncm 文件，引擎禁止 --remove"
        ),
        BlockedKind::Recursive => {
            format!("已忽略 {token}：程序已递归展开目录中的 .ncm 文件")
        }
        BlockedKind::Version | BlockedKind::Help => {
            format!("已忽略 {token}：该参数由引擎控制，不允许透传")
        }
        BlockedKind::KeepMetadata => format!(
            "已忽略 {token}：ncmdump v2.0.1 没有 --keep-metadata 选项，元数据固定保留"
        ),
        BlockedKind::KeepCover => format!(
            "已忽略 {token}：ncmdump v2.0.1 没有 --keep-cover 选项，封面固定保留"
        ),
        BlockedKind::Threads => format!(
            "已忽略 {token}：ncmdump v2.0.1 没有 --threads 选项，并发由本程序 worker 池控制（threads={}）",
            config.threads
        ),
    }
}

fn filter_user_tokens(
    tokens: Vec<String>,
    config: &NcmDumpConfig,
    warnings: &mut Vec<String>,
) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < tokens.len() {
        let token = &tokens[i];
        if let Some((kind, takes_value)) = classify_blocked(token) {
            push_warning(warnings, blocked_warning(kind, token, config));
            let has_equals = token.contains('=');
            i += if takes_value && !has_equals && i + 1 < tokens.len() {
                2
            } else {
                1
            };
            continue;
        }
        out.push(token.clone());
        i += 1;
    }
    out
}

/// 把一行配置文本按命令行规则切成 token：
/// - `'...'` / `"..."` 引号内的空格保留；
/// - `#` 开头（token 边界）的剩余内容视为注释；
/// - Windows 路径里的反斜杠保持原样，只有反斜杠后跟空白/引号/反斜杠才转义。
pub fn tokenize_cli_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut has_token = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                } else if c == '\\' && q == '"' {
                    match chars.peek().copied() {
                        Some('"') | Some('\\') => {
                            cur.push(chars.next().unwrap());
                        }
                        _ => cur.push(c),
                    }
                } else {
                    cur.push(c);
                }
            }
            None => {
                if c.is_whitespace() {
                    if has_token || !cur.is_empty() {
                        out.push(std::mem::take(&mut cur));
                        has_token = false;
                    }
                } else if c == '#' && !has_token && cur.is_empty() {
                    break;
                } else if c == '\'' || c == '"' {
                    quote = Some(c);
                    has_token = true;
                } else if c == '\\' {
                    match chars.peek().copied() {
                        Some(n) if n.is_whitespace() || n == '\'' || n == '"' || n == '\\' => {
                            cur.push(chars.next().unwrap());
                            has_token = true;
                        }
                        _ => {
                            cur.push(c);
                            has_token = true;
                        }
                    }
                } else {
                    cur.push(c);
                    has_token = true;
                }
            }
        }
    }
    if has_token || !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// 把多行 rawConfig 文本切成 token（逐行处理，跳过 # 注释行）。
pub fn tokenize_cli_args(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in input.lines() {
        out.extend(tokenize_cli_line(line));
    }
    out
}

/// Extra CLI Args 的 tokenizer（与 rawConfig 同一套引号规则）。
pub fn parse_extra_cli_args(raw: &str) -> Vec<String> {
    tokenize_cli_args(raw)
}

/// 组装 ncmdump v2.0.1 的真实参数数组（无 shell，纯 argv）。
///
/// 固定前缀是 `-o <output_dir>`，最后追加源文件名；中间只保留 rawConfig / extraArgs
/// 里不被拦截的 token。受管参数（-o/--output、-d/--directory、-r/--recursive、
/// -m/--remove、-v/--version、-h/--help、伪造的 keep/threads 选项）会被过滤并写进
/// `NcmArgSet::warnings`。
pub fn build_ncmdump_arg_set(
    source_path: &Path,
    output_dir: &Path,
    config: &NcmDumpConfig,
    advanced: &EngineAdvanced,
) -> NcmArgSet {
    let mut warnings = Vec::new();
    let mut args = vec!["-o".to_string(), os_string(output_dir)];

    let raw_tokens = tokenize_cli_args(&advanced.raw_config);
    let extra_tokens = parse_extra_cli_args(&advanced.extra_args);
    let mut user_tokens = filter_user_tokens(raw_tokens, config, &mut warnings);
    user_tokens.extend(filter_user_tokens(extra_tokens, config, &mut warnings));
    args.extend(user_tokens);
    args.push(os_string(source_path));

    if !config.keep_metadata {
        push_warning(
            &mut warnings,
            "keepMetadata=false 无法关闭：ncmdump v2.0.1 固定写入元数据（该字段仅记录为设置策略）"
                .into(),
        );
    }
    if !config.keep_cover {
        push_warning(
            &mut warnings,
            "keepCover=false 无法关闭：ncmdump v2.0.1 固定写入封面（该字段仅记录为设置策略）"
                .into(),
        );
    }

    NcmArgSet { args, warnings }
}

/// 只要 argv 数组的便捷封装（等价于 `build_ncmdump_arg_set(...).args`）。
pub fn build_ncmdump_args(
    source_path: &Path,
    output_dir: &Path,
    config: &NcmDumpConfig,
    advanced: &EngineAdvanced,
) -> Vec<String> {
    build_ncmdump_arg_set(source_path, output_dir, config, advanced).args
}

/// threads 夹到 1..=32（worker 池并发数）。
pub fn clamp_threads(threads: u32) -> u32 {
    threads.clamp(1, NCM_MAX_THREADS)
}

/* --------------------------------------------------------------------------
4) Task model / queue state
-------------------------------------------------------------------------- */

/// 一条 NCM 解锁任务。camelCase 序列化。
///
/// 除核心字段外还保留 NcmUnlock.tsx 当前示例数据的 UI 别名：
/// `name`（= fileName）、`size`（human readable）、`sizeMB`、`output`（= outputPath）。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NcmTask {
    pub id: String,
    pub source_path: String,
    pub output_path: Option<String>,
    pub status: String,
    pub file_name: String,
    /// UI 别名：与 file_name 相同。
    pub name: String,
    /// UI 别名：`32.4 MB` 这样的显示文本。
    pub size: String,
    /// UI 别名：MB 数值（保留 1 位小数）。
    #[serde(rename = "sizeMB")]
    pub size_mb: f64,
    /// UI 别名：同 output_path（没有则空串）。
    pub output: String,
    pub duration_ms: Option<u64>,
    pub message: Option<String>,
    pub error: Option<String>,
    /// 0..=100 的粗粒度进度（无逐帧解析，只标记阶段）。
    pub progress: u8,
    pub added_at_ms: u64,
    pub started_at_ms: Option<u64>,
    pub finished_at_ms: Option<u64>,
    /// 任务创建时记录的 keepMetadata 策略（ncmdump v2.0.1 实际固定保留）。
    pub keep_metadata: bool,
    /// 任务创建时记录的 keepCover 策略。
    pub keep_cover: bool,
}

/// 字节数格式化成界面用的 `32.4 MB` / `12.3 KB`。
pub fn format_file_size(bytes: u64) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else {
        format!("{bytes} B")
    }
}

fn size_mb_of(bytes: u64) -> f64 {
    ((bytes as f64 / (1024.0 * 1024.0)) * 10.0).round() / 10.0
}

fn new_task(source: &Path, source_string: &str, config: &AppConfig, now: u64) -> NcmTask {
    let file_name = source
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| source_string.to_string());
    let bytes = std::fs::metadata(source).map(|m| m.len()).unwrap_or(0);
    NcmTask {
        id: format!("ncm-{}", uuid::Uuid::new_v4().simple()),
        source_path: source_string.to_string(),
        output_path: None,
        status: STATUS_WAITING.to_string(),
        name: file_name.clone(),
        file_name,
        size: format_file_size(bytes),
        size_mb: size_mb_of(bytes),
        output: String::new(),
        duration_ms: None,
        message: None,
        error: None,
        progress: 0,
        added_at_ms: now,
        started_at_ms: None,
        finished_at_ms: None,
        keep_metadata: config.engine_settings.ncmdump.keep_metadata,
        keep_cover: config.engine_settings.ncmdump.keep_cover,
    }
}

static QUEUE: Lazy<Mutex<Vec<NcmTask>>> = Lazy::new(|| Mutex::new(Vec::new()));

fn queue_lock() -> std::sync::MutexGuard<'static, Vec<NcmTask>> {
    QUEUE.lock().unwrap_or_else(|e| e.into_inner())
}

/// 当前队列的完整快照（按入队顺序，旧 → 新）。
pub fn queue_snapshot() -> Vec<NcmTask> {
    queue_lock().clone()
}

fn emit_task(app: &AppHandle, task: &NcmTask) {
    let _ = app.emit(NCM_TASK_EVENT, task);
}

fn emit_queue_snapshot(app: &AppHandle) {
    let snapshot = queue_snapshot();
    let _ = app.emit(NCM_QUEUE_EVENT, &snapshot);
}

fn update_task_if<F>(id: &str, expected_status: &str, f: F) -> Option<NcmTask>
where
    F: FnOnce(&mut NcmTask),
{
    let mut guard = queue_lock();
    let task = guard.iter_mut().find(|t| t.id == id)?;
    if task.status != expected_status {
        return None;
    }
    f(task);
    Some(task.clone())
}

/* --------------------------------------------------------------------------
4b) Plugin gate + config change hook
-------------------------------------------------------------------------- */

/// pluginStates["useful.ncm-unlock"].enabled 必须为 true；缺失按默认启用的宽松策略处理。
pub fn ensure_plugin_enabled(config: &AppConfig) -> Result<(), String> {
    let enabled = config
        .plugin_states
        .get(NCM_PLUGIN_ID)
        .map(|state| state.enabled)
        .unwrap_or(true);
    if enabled {
        Ok(())
    } else {
        Err(format!(
            "{E_PLUGIN_DISABLED}: 插件 {NCM_PLUGIN_ID} 已禁用，无法使用音乐解锁"
        ))
    }
}

/// 把 waiting / decrypting 任务标记为 cancelled（纯状态函数，供命令与测试共用）。
fn mark_active_cancelled(tasks: &mut [NcmTask], now: u64, message: &str) -> usize {
    let mut changed = 0usize;
    for task in tasks.iter_mut() {
        if task.status == STATUS_WAITING || task.status == STATUS_DECRYPTING {
            task.status = STATUS_CANCELLED.to_string();
            task.finished_at_ms = Some(now);
            task.message = Some(message.to_string());
            task.progress = 0;
            changed += 1;
        }
    }
    changed
}

fn cancel_queued_tasks(message: &str) -> Vec<NcmTask> {
    if let Some(tx) = RUN_CONTROL
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .cancel_tx
        .clone()
    {
        let _ = tx.send(true);
    }
    let mut guard = queue_lock();
    mark_active_cancelled(&mut guard, now_ms(), message);
    guard.clone()
}

/// app_set_config 之后由 app_state 调用：插件被禁用 → 取消整个队列。
/// 返回是否触发了取消。
pub fn on_config_changed(config: &AppConfig) -> bool {
    if ensure_plugin_enabled(config).is_err() {
        cancel_queued_tasks("插件已禁用，任务已取消");
        true
    } else {
        false
    }
}

/* --------------------------------------------------------------------------
4c) Engine status
-------------------------------------------------------------------------- */

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NcmEngineStatus {
    pub plugin_enabled: bool,
    pub installed: bool,
    pub component_path: Option<String>,
    pub component_source: String,
    pub version: Option<String>,
    pub running: bool,
    pub threads: u32,
    pub queue_total: usize,
    pub queue_waiting: usize,
    pub queue_decrypting: usize,
    pub queue_done: usize,
    pub queue_failed: usize,
    pub conflict_policy: String,
    pub keep_metadata: bool,
    pub keep_cover: bool,
    pub notes: Vec<String>,
}

/// 引擎状态：组件是否就绪 + 队列计数 + 当前策略（给 UI 的只读快照）。
pub fn get_engine_status(config: &AppConfig) -> NcmEngineStatus {
    let resolved = crate::components::resolve_component_binary("ncmdump", config);
    let snapshot = queue_snapshot();
    let count = |status: &str| snapshot.iter().filter(|t| t.status == status).count();
    let running = RUN_CONTROL
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .running;
    NcmEngineStatus {
        plugin_enabled: ensure_plugin_enabled(config).is_ok(),
        installed: resolved.installed,
        component_path: resolved.path.clone(),
        component_source: resolved.source.clone(),
        version: resolved.version.clone(),
        running,
        threads: clamp_threads(config.engine_settings.ncmdump.threads),
        queue_total: snapshot.len(),
        queue_waiting: count(STATUS_WAITING),
        queue_decrypting: count(STATUS_DECRYPTING),
        queue_done: count(STATUS_DONE),
        queue_failed: count(STATUS_FAILED),
        conflict_policy: config.engine_settings.ncmdump.conflict_policy.clone(),
        keep_metadata: config.engine_settings.ncmdump.keep_metadata,
        keep_cover: config.engine_settings.ncmdump.keep_cover,
        notes: vec![
            "ncmdump v2.0.1 固定写入 metadata/cover；keepMetadata/keepCover 仅记录为设置策略，不传 CLI"
                .to_string(),
            "线程并发由本程序 worker 池实现（threads 1–32），CLI 没有 --threads".to_string(),
            "冲突策略 skip / overwrite / rename 由本程序落盘前处理（rename → stem (1).ext）"
                .to_string(),
        ],
    }
}

/* --------------------------------------------------------------------------
4d) Worker pool / real execution
-------------------------------------------------------------------------- */

#[derive(Default)]
struct RunControl {
    running: bool,
    generation: u64,
    cancel_tx: Option<watch::Sender<bool>>,
}

static RUN_CONTROL: Lazy<Mutex<RunControl>> = Lazy::new(|| Mutex::new(RunControl::default()));

fn run_control_lock() -> std::sync::MutexGuard<'static, RunControl> {
    RUN_CONTROL.lock().unwrap_or_else(|e| e.into_inner())
}

/// 每个任务独占的 staging 目录：`<dataDir>/ncm-staging/<taskId>/`。
pub fn staging_dir(data_dir: &Path, task_id: &str) -> PathBuf {
    data_dir.join("ncm-staging").join(task_id)
}

/// 去掉 ANSI 颜色控制序列（ncmdump 的 BOLDGREEN 等宏即使重定向也会输出）。
pub fn strip_ansi_codes(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                while let Some(n) = chars.next() {
                    if ('@'..='~').contains(&n) {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

/// 解析 ncmdump stdout 的 `[Done] 'src' -> 'out'` 行，取出产物路径。
pub fn parse_done_output(stdout: &str) -> Option<PathBuf> {
    for raw_line in stdout.lines() {
        let line = strip_ansi_codes(raw_line);
        let Some(pos) = line.find("[Done]") else {
            continue;
        };
        let rest = line[pos + "[Done]".len()..].trim_start();
        let Some(arrow) = rest.find("->") else {
            continue;
        };
        let after = rest[arrow + 2..].trim_start();
        let after = after.strip_prefix('\'').unwrap_or(after);
        let Some(end) = after.rfind('\'') else {
            continue;
        };
        let path = after[..end].trim();
        if !path.is_empty() {
            return Some(PathBuf::from(path));
        }
    }
    None
}

fn collect_audio_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            collect_audio_files(&path, out);
        } else if file_type.is_file() {
            let is_audio = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("flac") || e.eq_ignore_ascii_case("mp3"))
                .unwrap_or(false);
            if is_audio {
                out.push(path);
            }
        }
    }
}

/// stdout 没解析出路径时的兜底：在 staging 里找 .flac / .mp3。
pub fn find_produced_audio(dir: &Path) -> Option<PathBuf> {
    let mut files = Vec::new();
    collect_audio_files(dir, &mut files);
    files.sort_by_key(|p| path_key(p));
    files.into_iter().next()
}

fn summarize_output(stderr_text: &str, stdout_text: &str) -> String {
    let clean_err = strip_ansi_codes(stderr_text);
    let clean_out = strip_ansi_codes(stdout_text);
    let detail = if clean_err.trim().is_empty() {
        clean_out
    } else {
        clean_err
    };
    let line = detail
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("无输出");
    line.chars().take(500).collect()
}

async fn wait_for_cancel(rx: &mut watch::Receiver<bool>) {
    loop {
        if *rx.borrow() {
            return;
        }
        match rx.changed().await {
            Ok(()) => continue,
            Err(_) => std::future::pending::<()>().await,
        }
    }
}

async fn move_into_place(from: &Path, to: &Path) -> std::io::Result<()> {
    if let Some(parent) = to.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    match tokio::fs::rename(from, to).await {
        Ok(()) => Ok(()),
        Err(_) => {
            // 跨卷时 rename 失败 → copy + 删 staging 原件。
            tokio::fs::copy(from, to).await?;
            let _ = tokio::fs::remove_file(from).await;
            Ok(())
        }
    }
}

/// 确保最终输出目录存在（不存在时 `create_dir_all`；空路径不处理）。
///
/// 落盘前显式调用，保证 `moduleDirs.ncmOutput` 指向的新目录也能直接接收产物。
pub fn ensure_output_dir(dir: &Path) -> std::io::Result<()> {
    if dir.as_os_str().is_empty() {
        return Ok(());
    }
    std::fs::create_dir_all(dir)
}

enum TaskOutcome {
    Done(PathBuf),
    Skipped(PathBuf),
    Failed { error: String, message: String },
    Cancelled,
}

async fn execute_decrypt_task(
    app: &AppHandle,
    task: &NcmTask,
    config: &AppConfig,
    data_dir: &Path,
    cancel_rx: &mut watch::Receiver<bool>,
) -> TaskOutcome {
    let staging = staging_dir(data_dir, &task.id);
    let outcome = execute_decrypt_inner(app, task, config, &staging, cancel_rx).await;
    let _ = tokio::fs::remove_dir_all(&staging).await;
    outcome
}

async fn execute_decrypt_inner(
    app: &AppHandle,
    task: &NcmTask,
    config: &AppConfig,
    staging: &Path,
    cancel_rx: &mut watch::Receiver<bool>,
) -> TaskOutcome {
    let _ = tokio::fs::remove_dir_all(staging).await;
    if let Err(e) = tokio::fs::create_dir_all(staging).await {
        return TaskOutcome::Failed {
            error: format!("E_STAGING: 无法创建临时目录 {}: {e}", staging.display()),
            message: "无法创建临时目录".to_string(),
        };
    }

    let advanced = config
        .engine_advanced
        .get("ncmdump")
        .cloned()
        .unwrap_or_default();
    let arg_set = build_ncmdump_arg_set(
        Path::new(&task.source_path),
        staging,
        &config.engine_settings.ncmdump,
        &advanced,
    );
    for warning in &arg_set.warnings {
        crate::logger::log_with_app(
            app,
            "WARN",
            "ncm",
            &format!("{}: {warning}", task.file_name),
        );
    }

    let Some(exe) = resolve_ncmdump_exe(config) else {
        return TaskOutcome::Failed {
            error: format!("{E_COMPONENT_MISSING}: 未找到 ncmdump 可执行文件"),
            message: "未找到 ncmdump 组件".to_string(),
        };
    };

    let mut command = tokio::process::Command::new(&exe);
    command
        .args(&arg_set.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => {
            return TaskOutcome::Failed {
                error: format!("E_SPAWN_FAILED: 无法启动 ncmdump: {e}"),
                message: "无法启动 ncmdump".to_string(),
            };
        }
    };

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let stdout_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(pipe) = stdout_pipe.as_mut() {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(pipe) = stderr_pipe.as_mut() {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let mut cancelled = false;
    let mut timed_out = false;
    let wait_result = tokio::select! {
        res = child.wait() => Some(res),
        _ = wait_for_cancel(cancel_rx) => { cancelled = true; None }
        _ = tokio::time::sleep(Duration::from_millis(NCM_TASK_TIMEOUT_MS)) => { timed_out = true; None }
    };

    if cancelled || timed_out {
        let _ = child.kill().await;
        let _ = child.wait().await;
        let _ = stdout_task.await;
        let _ = stderr_task.await;
        if cancelled {
            return TaskOutcome::Cancelled;
        }
        return TaskOutcome::Failed {
            error: format!(
                "E_TIMEOUT: ncmdump 超过 {} 秒未结束，已终止",
                NCM_TASK_TIMEOUT_MS / 1000
            ),
            message: "解密超时".to_string(),
        };
    }

    let status = match wait_result {
        Some(Ok(status)) => status,
        Some(Err(e)) => {
            return TaskOutcome::Failed {
                error: format!("E_WAIT_FAILED: 等待 ncmdump 失败: {e}"),
                message: "ncmdump 执行失败".to_string(),
            };
        }
        None => unreachable!(),
    };
    let stdout_text = stdout_task.await.unwrap_or_default();
    let stderr_text = stderr_task.await.unwrap_or_default();
    let clean_stderr = strip_ansi_codes(&stderr_text);

    if !status.success() {
        let detail = summarize_output(&stderr_text, &stdout_text);
        return TaskOutcome::Failed {
            error: format!(
                "ncmdump 退出码 {}: {detail}",
                status
                    .code()
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "?".into())
            ),
            message: "ncmdump 执行失败".to_string(),
        };
    }
    if clean_stderr.to_ascii_lowercase().contains("[exception]")
        || clean_stderr.to_ascii_lowercase().contains("[error]")
    {
        return TaskOutcome::Failed {
            error: summarize_output(&stderr_text, &stdout_text),
            message: "ncmdump 报告错误".to_string(),
        };
    }

    let produced = match parse_done_output(&stdout_text) {
        Some(path) => path,
        None => match find_produced_audio(staging) {
            Some(path) => path,
            None => {
                return TaskOutcome::Failed {
                    error: format!(
                        "E_NO_OUTPUT: ncmdump 未产出音频文件 · {}",
                        summarize_output(&stderr_text, &stdout_text)
                    ),
                    message: "没有生成音频文件".to_string(),
                };
            }
        },
    };
    let produced = if produced.is_absolute() {
        produced
    } else {
        staging.join(produced)
    };
    if !produced.is_file() {
        return TaskOutcome::Failed {
            error: format!(
                "E_NO_OUTPUT: 找不到 ncmdump 输出文件 {}",
                produced.display()
            ),
            message: "没有生成音频文件".to_string(),
        };
    }

    let final_path = resolve_output_path(Path::new(&task.source_path), &produced, config);
    if let Some(parent) = final_path.parent() {
        if let Err(e) = ensure_output_dir(parent) {
            return TaskOutcome::Failed {
                error: format!("E_OUTPUT_DIR: 无法创建输出目录 {}: {e}", parent.display()),
                message: "无法创建输出目录".to_string(),
            };
        }
    }
    match plan_conflict_path(&final_path, &config.engine_settings.ncmdump.conflict_policy) {
        ConflictOutcome::Skip(path) => TaskOutcome::Skipped(path),
        ConflictOutcome::Overwrite(path) => {
            match tokio::fs::remove_file(&path).await {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => {
                    return TaskOutcome::Failed {
                        error: format!("E_OVERWRITE: 无法删除已存在文件 {}: {e}", path.display()),
                        message: "覆盖失败".to_string(),
                    };
                }
            }
            match move_into_place(&produced, &path).await {
                Ok(()) => TaskOutcome::Done(path),
                Err(e) => TaskOutcome::Failed {
                    error: format!("E_MOVE: 移动输出文件失败: {e}"),
                    message: "保存输出文件失败".to_string(),
                },
            }
        }
        ConflictOutcome::Use(path) | ConflictOutcome::Rename(path) => {
            match move_into_place(&produced, &path).await {
                Ok(()) => TaskOutcome::Done(path),
                Err(e) => TaskOutcome::Failed {
                    error: format!("E_MOVE: 移动输出文件失败: {e}"),
                    message: "保存输出文件失败".to_string(),
                },
            }
        }
    }
}

async fn run_one_task(
    app: AppHandle,
    task_id: String,
    config: AppConfig,
    data_dir: PathBuf,
    semaphore: Arc<Semaphore>,
    mut cancel_rx: watch::Receiver<bool>,
) {
    let Ok(_permit) = semaphore.acquire().await else {
        return;
    };
    if *cancel_rx.borrow() {
        return;
    }

    let started = now_ms();
    let Some(started_task) = update_task_if(&task_id, STATUS_WAITING, |task| {
        task.status = STATUS_DECRYPTING.to_string();
        task.started_at_ms = Some(started);
        task.progress = 50;
        task.message = Some("正在解密…".to_string());
        task.error = None;
    }) else {
        return;
    };
    emit_task(&app, &started_task);
    crate::logger::log_with_app(
        &app,
        "INFO",
        "ncm",
        &format!("开始解密: {}", started_task.source_path),
    );

    let outcome =
        execute_decrypt_task(&app, &started_task, &config, &data_dir, &mut cancel_rx).await;
    let now = now_ms();
    let duration = now.saturating_sub(started);

    match outcome {
        TaskOutcome::Done(path) => {
            let path_string = os_string(&path);
            if let Some(task) = update_task_if(&task_id, STATUS_DECRYPTING, |task| {
                task.status = STATUS_DONE.to_string();
                task.output_path = Some(path_string.clone());
                task.output = path_string.clone();
                task.progress = 100;
                task.duration_ms = Some(duration);
                task.finished_at_ms = Some(now);
                task.message = Some("解锁完成".to_string());
                task.error = None;
            }) {
                emit_task(&app, &task);
                crate::logger::log_with_app(
                    &app,
                    "INFO",
                    "ncm",
                    &format!(
                        "解锁完成: {} -> {} ({duration} ms)",
                        task.source_path,
                        path.display()
                    ),
                );
            }
        }
        TaskOutcome::Skipped(path) => {
            let path_string = os_string(&path);
            if let Some(task) = update_task_if(&task_id, STATUS_DECRYPTING, |task| {
                task.status = STATUS_SKIPPED.to_string();
                task.output_path = Some(path_string.clone());
                task.output = path_string.clone();
                task.progress = 100;
                task.duration_ms = Some(duration);
                task.finished_at_ms = Some(now);
                task.message = Some("同名文件已存在，已跳过".to_string());
            }) {
                emit_task(&app, &task);
                crate::logger::log_with_app(
                    &app,
                    "INFO",
                    "ncm",
                    &format!("已跳过（同名已存在）: {}", task.source_path),
                );
            }
        }
        TaskOutcome::Failed { error, message } => {
            if let Some(task) = update_task_if(&task_id, STATUS_DECRYPTING, |task| {
                task.status = STATUS_FAILED.to_string();
                task.progress = 0;
                task.duration_ms = Some(duration);
                task.finished_at_ms = Some(now);
                task.message = Some(message);
                task.error = Some(error);
            }) {
                emit_task(&app, &task);
                crate::logger::log_with_app(
                    &app,
                    "ERROR",
                    "ncm",
                    &format!(
                        "解密失败: {}: {}",
                        task.source_path,
                        task.error.as_deref().unwrap_or("")
                    ),
                );
            }
        }
        TaskOutcome::Cancelled => {
            if let Some(task) = update_task_if(&task_id, STATUS_DECRYPTING, |task| {
                task.status = STATUS_CANCELLED.to_string();
                task.progress = 0;
                task.duration_ms = Some(duration);
                task.finished_at_ms = Some(now);
                task.message = Some("已取消".to_string());
            }) {
                emit_task(&app, &task);
                crate::logger::log_with_app(
                    &app,
                    "INFO",
                    "ncm",
                    &format!("已取消: {}", task.source_path),
                );
            }
        }
    }
}

fn fail_waiting_tasks(app: &AppHandle, error: &str) -> Vec<NcmTask> {
    let now = now_ms();
    let changed: Vec<NcmTask> = {
        let mut guard = queue_lock();
        for task in guard.iter_mut() {
            if task.status == STATUS_WAITING {
                task.status = STATUS_FAILED.to_string();
                task.error = Some(error.to_string());
                task.message = Some("无法开始：ncmdump 组件不可用".to_string());
                task.finished_at_ms = Some(now);
            }
        }
        guard.clone()
    };
    for task in changed.iter().filter(|t| t.error.as_deref() == Some(error)) {
        emit_task(app, task);
    }
    emit_queue_snapshot(app);
    changed
}

/// 解析 ncmdump 可执行文件：走 components 的统一解析；路径为空时只对 non-custom
/// 的缺失态做本地兜底（custom 路径配置失效时保持缺失，不静默回落到托管路径）。
fn resolve_ncmdump_exe(config: &AppConfig) -> Option<String> {
    let resolved = crate::components::resolve_component_binary("ncmdump", config);
    if let Some(path) = resolved.path {
        if !path.trim().is_empty() {
            return Some(path);
        }
    }
    if resolved.source == "custom" {
        return None;
    }
    let root = config.component_root.trim();
    let root = if root.is_empty() { "bin" } else { root };
    let root_path = PathBuf::from(root);
    let dir = if root_path.is_absolute() {
        root_path
    } else {
        std::env::current_exe().ok()?.parent()?.join(root_path)
    };
    for candidate in [
        dir.join("ncmdump").join("ncmdump.exe"),
        dir.join("ncmdump.exe"),
    ] {
        if candidate.is_file() {
            return Some(os_string(&candidate));
        }
    }
    None
}

/* --------------------------------------------------------------------------
5) Tauri commands
-------------------------------------------------------------------------- */

#[tauri::command]
pub fn ncm_expand_paths(paths: Vec<String>) -> Result<Vec<String>, String> {
    expand_ncm_paths(&paths)
}

#[tauri::command]
pub fn ncm_enqueue(
    app: AppHandle,
    paths: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<NcmTask>, String> {
    let config = state.snapshot().config;
    ensure_plugin_enabled(&config)?;
    let expanded = expand_ncm_paths(&paths)?;
    let now = now_ms();

    let snapshot = {
        let mut guard = queue_lock();
        let mut blocked: HashSet<String> = guard
            .iter()
            .filter(|t| t.status == STATUS_WAITING || t.status == STATUS_DECRYPTING)
            .map(|t| path_key(Path::new(&t.source_path)))
            .collect();
        let mut added = 0usize;
        for source_string in &expanded {
            let source = Path::new(source_string);
            if !blocked.insert(path_key(source)) {
                continue;
            }
            guard.push(new_task(source, source_string, &config, now));
            added += 1;
        }
        if added > 0 {
            crate::logger::log_with_app(
                &app,
                "INFO",
                "ncm",
                &format!(
                    "已加入解锁队列: {added} 个文件（队列共 {} 个）",
                    guard.len()
                ),
            );
        }
        guard.clone()
    };
    emit_queue_snapshot(&app);
    Ok(snapshot)
}

#[tauri::command]
pub async fn ncm_start(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<NcmTask>, String> {
    let config = state.snapshot().config;
    ensure_plugin_enabled(&config)?;
    let data_dir = state.data_dir.clone();

    let waiting_ids: Vec<String> = queue_snapshot()
        .into_iter()
        .filter(|t| t.status == STATUS_WAITING)
        .map(|t| t.id)
        .collect();
    if waiting_ids.is_empty() {
        return Ok(queue_snapshot());
    }

    if resolve_ncmdump_exe(&config).is_none() {
        let error = format!(
            "{E_COMPONENT_MISSING}: 未找到 ncmdump 可执行文件，请先在「组件管理」下载 ncmdump"
        );
        crate::logger::log_with_app(&app, "ERROR", "ncm", &error);
        return Ok(fail_waiting_tasks(&app, &error));
    }

    let threads = clamp_threads(config.engine_settings.ncmdump.threads);
    let (generation, cancel_rx) = {
        let mut run = run_control_lock();
        if run.running {
            return Ok(queue_snapshot());
        }
        let (tx, rx) = watch::channel(false);
        run.running = true;
        run.generation += 1;
        run.cancel_tx = Some(tx);
        (run.generation, rx)
    };

    crate::logger::log_with_app(
        &app,
        "INFO",
        "ncm",
        &format!(
            "开始解锁队列: {} 个任务 · 并发 {threads}",
            waiting_ids.len()
        ),
    );

    let semaphore = Arc::new(Semaphore::new(threads as usize));
    let app_for_pool = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut handles = Vec::new();
        for task_id in waiting_ids {
            let app_one = app_for_pool.clone();
            let config_one = config.clone();
            let data_dir_one = data_dir.clone();
            let semaphore_one = semaphore.clone();
            let rx_one = cancel_rx.clone();
            handles.push(tauri::async_runtime::spawn(async move {
                run_one_task(
                    app_one,
                    task_id,
                    config_one,
                    data_dir_one,
                    semaphore_one,
                    rx_one,
                )
                .await;
            }));
        }
        for handle in handles {
            let _ = handle.await;
        }
        {
            let mut run = run_control_lock();
            if run.generation == generation {
                run.running = false;
                run.cancel_tx = None;
            }
        }
        emit_queue_snapshot(&app_for_pool);
    });

    Ok(queue_snapshot())
}

#[tauri::command]
pub fn ncm_get_queue() -> Vec<NcmTask> {
    queue_snapshot()
}

#[tauri::command]
pub fn ncm_cancel_all(app: AppHandle) -> Result<Vec<NcmTask>, String> {
    let snapshot = cancel_queued_tasks("已取消");
    for task in snapshot.iter().filter(|t| t.status == STATUS_CANCELLED) {
        emit_task(&app, task);
    }
    emit_queue_snapshot(&app);
    Ok(snapshot)
}

#[tauri::command]
pub fn ncm_clear_finished(app: AppHandle) -> Vec<NcmTask> {
    let snapshot = {
        let mut guard = queue_lock();
        guard.retain(|t| t.status == STATUS_WAITING || t.status == STATUS_DECRYPTING);
        guard.clone()
    };
    emit_queue_snapshot(&app);
    snapshot
}

#[tauri::command]
pub fn ncm_remove_task(app: AppHandle, task_id: String) -> Result<Vec<NcmTask>, String> {
    let snapshot = {
        let mut guard = queue_lock();
        let Some(index) = guard.iter().position(|t| t.id == task_id) else {
            return Err(format!("E_TASK_NOT_FOUND: 找不到任务 {task_id}"));
        };
        if guard[index].status == STATUS_DECRYPTING {
            return Err("E_TASK_ACTIVE: 任务正在解密中，不能移除".to_string());
        }
        guard.remove(index);
        guard.clone()
    };
    emit_queue_snapshot(&app);
    Ok(snapshot)
}

/// 打开某条任务输出文件所在的目录（task_id 为空 → 模块默认输出目录）。
#[tauri::command]
pub fn ncm_open_output(
    task_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let target = match task_id {
        Some(id) => {
            let queue = queue_snapshot();
            let Some(task) = queue.iter().find(|t| t.id == id) else {
                return Err(format!("E_TASK_NOT_FOUND: 找不到任务 {id}"));
            };
            let Some(output) = task.output_path.as_deref() else {
                return Err(format!("E_TASK_NO_OUTPUT: 任务 {id} 还没有输出文件"));
            };
            let path = PathBuf::from(output);
            if path.is_file() {
                path.parent().map(Path::to_path_buf).unwrap_or(path)
            } else {
                path
            }
        }
        None => {
            let config = state.snapshot().config;
            let raw = config.module_dirs.ncm_output.trim();
            if raw.is_empty() {
                return Err("E_NO_OUTPUT_DIR: 未配置输出目录".to_string());
            }
            PathBuf::from(raw)
        }
    };
    if !target.exists() {
        return Err(format!("E_NOT_FOUND: {} 不存在", target.display()));
    }
    crate::window_commands::app_open_path(os_string(&target))
}

#[tauri::command]
pub fn ncm_get_engine_status(state: State<'_, AppState>) -> NcmEngineStatus {
    get_engine_status(&state.snapshot().config)
}

/* --------------------------------------------------------------------------
Tests
-------------------------------------------------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "useful-tool-ncm-test-{label}-{}-{}",
            std::process::id(),
            TMP_SEQ.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(path: &Path) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(path, b"x").unwrap();
    }

    fn sample_task(id: &str, status: &str) -> NcmTask {
        NcmTask {
            id: id.to_string(),
            source_path: r"C:\Music\demo.ncm".to_string(),
            status: status.to_string(),
            file_name: "demo.ncm".to_string(),
            name: "demo.ncm".to_string(),
            size: "1.0 KB".to_string(),
            size_mb: 0.0,
            progress: 0,
            ..Default::default()
        }
    }

    #[test]
    fn ncm_extension_is_case_insensitive() {
        assert!(is_ncm_path(Path::new("a.ncm")));
        assert!(is_ncm_path(Path::new("a.NCM")));
        assert!(is_ncm_path(Path::new("a.Ncm")));
        assert!(!is_ncm_path(Path::new("a.mp3")));
        assert!(!is_ncm_path(Path::new("ncm")));
    }

    #[test]
    fn collect_ncm_in_dir_recurses_filters_and_sorts() {
        let dir = temp_dir("collect");
        touch(&dir.join("b.ncm"));
        touch(&dir.join("a.NCM"));
        touch(&dir.join("note.txt"));
        touch(&dir.join("sub").join("c.ncm"));
        touch(&dir.join("sub").join("deep").join("d.Ncm"));
        touch(&dir.join("sub").join("deep").join("x.mp3"));
        let found = collect_ncm_in_dir(&dir);
        let names: Vec<String> = found
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["a.NCM", "b.ncm", "c.ncm", "d.Ncm"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn collect_ncm_in_dir_missing_is_empty() {
        let missing = std::env::temp_dir().join("useful-tool-ncm-definitely-missing-dir");
        assert!(collect_ncm_in_dir(&missing).is_empty());
    }

    #[test]
    fn expand_ncm_paths_mixes_file_dir_and_missing() {
        let dir = temp_dir("expand");
        let file = dir.join("direct.ncm");
        touch(&file);
        touch(&dir.join("sub").join("nested.ncm"));
        touch(&dir.join("sub").join("skip.txt"));
        let missing = dir.join("missing");
        let inputs = vec![
            file.to_string_lossy().into_owned(),
            dir.to_string_lossy().into_owned(),
            missing.to_string_lossy().into_owned(),
            "  ".to_string(),
        ];
        let out = expand_ncm_paths(&inputs).unwrap();
        assert_eq!(out.len(), 2);
        assert!(out.iter().any(|p| p.ends_with("direct.ncm")));
        assert!(out.iter().any(|p| p.ends_with("nested.ncm")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn expand_ncm_paths_dedupes_repeated_entries() {
        let dir = temp_dir("dedupe");
        let file = dir.join("x.ncm");
        touch(&file);
        let s = file.to_string_lossy().into_owned();
        let out = expand_ncm_paths(&[s.clone(), s.clone()]).unwrap();
        assert_eq!(out.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn expand_ncm_paths_ignores_non_ncm_and_handles_empty() {
        let dir = temp_dir("ignore");
        let txt = dir.join("readme.txt");
        touch(&txt);
        assert!(expand_ncm_paths(&[txt.to_string_lossy().into_owned()])
            .unwrap()
            .is_empty());
        assert!(expand_ncm_paths(&[]).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn conflict_no_existing_is_use_for_all_policies() {
        let dir = temp_dir("conflict-use");
        for policy in ["skip", "overwrite", "rename"] {
            let p = dir.join(format!("new-{policy}.flac"));
            assert_eq!(plan_conflict_path(&p, policy), ConflictOutcome::Use(p));
        }
    }

    #[test]
    fn conflict_skip_existing_returns_skip() {
        let dir = temp_dir("conflict-skip");
        let p = dir.join("song.flac");
        touch(&p);
        assert_eq!(
            plan_conflict_path(&p, "skip"),
            ConflictOutcome::Skip(p.clone())
        );
        assert_eq!(resolve_conflict(&p, "skip"), ConflictOutcome::Skip(p));
    }

    #[test]
    fn conflict_overwrite_existing_returns_overwrite() {
        let dir = temp_dir("conflict-overwrite");
        let p = dir.join("song.flac");
        touch(&p);
        assert_eq!(
            plan_conflict_path(&p, "overwrite"),
            ConflictOutcome::Overwrite(p.clone())
        );
        assert_eq!(
            resolve_conflict(&p, "overwrite"),
            ConflictOutcome::Overwrite(p)
        );
    }

    #[test]
    fn conflict_rename_increments_suffix() {
        let dir = temp_dir("conflict-rename");
        let p = dir.join("song.flac");
        touch(&p);
        assert_eq!(
            plan_conflict_path(&p, "rename"),
            ConflictOutcome::Rename(dir.join("song (1).flac"))
        );
        touch(&dir.join("song (1).flac"));
        assert_eq!(
            plan_conflict_path(&p, "rename"),
            ConflictOutcome::Rename(dir.join("song (2).flac"))
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn conflict_rename_works_without_extension() {
        let dir = temp_dir("conflict-noext");
        let p = dir.join("song");
        touch(&p);
        assert_eq!(
            plan_conflict_path(&p, "rename"),
            ConflictOutcome::Rename(dir.join("song (1)"))
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn conflict_unknown_policy_falls_back_to_rename() {
        let dir = temp_dir("conflict-unknown");
        let p = dir.join("song.flac");
        touch(&p);
        assert_eq!(
            plan_conflict_path(&p, "bogus"),
            ConflictOutcome::Rename(dir.join("song (1).flac"))
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_output_path_default_uses_configured_output_dir() {
        let config = AppConfig::default();
        assert!(!config.module_dirs.ncm_same_source);
        let got = resolve_output_path(
            Path::new(r"C:\Music\A\song.ncm"),
            Path::new(r"Z:\staging\whatever\song.flac"),
            &config,
        );
        assert_eq!(got, PathBuf::from(r"D:\Music\Unlocked\song.flac"));
    }

    #[test]
    fn resolve_output_path_ignores_ncm_same_source_true() {
        let mut config = AppConfig::default();
        config.module_dirs.ncm_same_source = true;
        config.module_dirs.ncm_output = r"D:\Music\Unlocked".to_string();
        let got = resolve_output_path(
            Path::new(r"C:\Music\A\song.ncm"),
            Path::new(r"Z:\staging\whatever\song.flac"),
            &config,
        );
        assert_eq!(got, PathBuf::from(r"D:\Music\Unlocked\song.flac"));
    }

    #[test]
    fn resolve_output_path_custom_directory() {
        let mut config = AppConfig::default();
        config.module_dirs.ncm_output = r"D:\Music\Unlocked".to_string();
        let got = resolve_output_path(
            Path::new(r"C:\Music\A\song.ncm"),
            Path::new(r"Z:\staging\song.mp3"),
            &config,
        );
        assert_eq!(got, PathBuf::from(r"D:\Music\Unlocked\song.mp3"));
    }

    #[test]
    fn resolve_output_path_uses_produced_file_name() {
        let config = AppConfig::default();
        let got = resolve_output_path(
            Path::new(r"C:\Music\song.ncm"),
            Path::new(r"C:\stage\weird-name.flac"),
            &config,
        );
        assert_eq!(got.file_name().unwrap(), "weird-name.flac");
        assert_eq!(got.parent().unwrap(), Path::new(r"D:\Music\Unlocked"));
    }

    #[test]
    fn ncm_output_missing_directory_is_created() {
        let root = temp_dir("create-output");
        let output = root.join("Nested").join("Unlocked");
        assert!(!output.exists());
        let mut config = AppConfig::default();
        config.module_dirs.ncm_output = output.to_string_lossy().into_owned();
        let final_path = resolve_output_path(
            Path::new(r"C:\Music\song.ncm"),
            Path::new(r"C:\staging\song.flac"),
            &config,
        );
        assert_eq!(final_path, output.join("song.flac"));
        ensure_output_dir(final_path.parent().unwrap()).unwrap();
        assert!(output.is_dir());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_config_json_with_ncm_same_source_true_deserializes() {
        let raw = r#"{
            "moduleDirs": {
                "ncmOutput": "D:\\Music\\Legacy",
                "ncmSameSource": true
            }
        }"#;
        let config: AppConfig = serde_json::from_str(raw).expect("旧 config.json 应可反序列化");
        assert!(config.module_dirs.ncm_same_source);
        assert_eq!(config.module_dirs.ncm_output, r"D:\Music\Legacy");
        let got = resolve_output_path(
            Path::new(r"C:\Music\A\song.ncm"),
            Path::new(r"Z:\staging\song.flac"),
            &config,
        );
        assert_eq!(got, PathBuf::from(r"D:\Music\Legacy\song.flac"));
    }

    #[test]
    fn tokenize_cli_args_handles_quotes_and_comments() {
        let input = "# comment line\n\"C:\\Program Files\\a b\"\n--x 'y z' # trailing\n--flag=1\n";
        let got = tokenize_cli_args(input);
        assert_eq!(
            got,
            vec![
                "C:\\Program Files\\a b".to_string(),
                "--x".to_string(),
                "y z".to_string(),
                "--flag=1".to_string()
            ]
        );
    }

    #[test]
    fn tokenize_cli_args_preserves_windows_paths() {
        let got = tokenize_cli_args("--out D:\\Music\\Unlocked\n");
        assert_eq!(
            got,
            vec!["--out".to_string(), "D:\\Music\\Unlocked".to_string()]
        );
    }

    #[test]
    fn tokenize_cli_args_handles_empty_quoted_token() {
        let got = tokenize_cli_args("--label \"\" done\n");
        assert_eq!(
            got,
            vec!["--label".to_string(), "".to_string(), "done".to_string()]
        );
    }

    #[test]
    fn build_ncmdump_args_default_advanced_is_just_output_and_source() {
        let config = NcmDumpConfig::default();
        let advanced = EngineAdvanced::default();
        let args = build_ncmdump_args(
            Path::new(r"C:\Music\song.ncm"),
            Path::new(r"C:\stage\t1"),
            &config,
            &advanced,
        );
        assert_eq!(
            args,
            vec![
                r"-o".to_string(),
                r"C:\stage\t1".to_string(),
                r"C:\Music\song.ncm".to_string()
            ]
        );
    }

    #[test]
    fn build_ncmdump_args_filters_default_keep_flags_and_recursive() {
        let config = NcmDumpConfig::default();
        let advanced = EngineAdvanced {
            raw_config: "# ncmdump 行为覆盖片段\n--recursive\n--keep-metadata\n--keep-cover".into(),
            extra_args: String::new(),
        };
        let set = build_ncmdump_arg_set(Path::new("a.ncm"), Path::new("out"), &config, &advanced);
        assert_eq!(
            set.args,
            vec!["-o".to_string(), "out".to_string(), "a.ncm".to_string()]
        );
        assert!(!set.args.iter().any(|a| a.contains("keep")));
        assert!(!set.args.iter().any(|a| a == "--recursive"));
        assert!(set.warnings.len() >= 3);
    }

    #[test]
    fn build_ncmdump_args_passes_custom_extra_flag() {
        let config = NcmDumpConfig::default();
        let advanced = EngineAdvanced {
            raw_config: String::new(),
            extra_args: "--foo bar".into(),
        };
        let args = build_ncmdump_args(Path::new("a.ncm"), Path::new("out"), &config, &advanced);
        assert!(args.contains(&"--foo".to_string()));
        assert!(args.contains(&"bar".to_string()));
    }

    #[test]
    fn build_ncmdump_args_blocks_output_override_and_remove() {
        let config = NcmDumpConfig::default();
        let advanced = EngineAdvanced {
            raw_config: String::new(),
            extra_args: "--output evil -d D:\\evil --directory=D:\\evil2 -m --remove -o evil3"
                .into(),
        };
        let args = build_ncmdump_args(Path::new("a.ncm"), Path::new("out"), &config, &advanced);
        assert_eq!(args.iter().filter(|a| *a == "-o").count(), 1);
        assert_eq!(args[0], "-o");
        assert_eq!(args[1], "out");
        assert_eq!(args.last().unwrap(), "a.ncm");
        assert!(!args.iter().any(|a| a.contains("evil")));
        assert!(!args
            .iter()
            .any(|a| a == "-m" || a == "--remove" || a == "-d" || a == "--directory"));
    }

    #[test]
    fn build_ncmdump_args_blocks_threads_variants() {
        let config = NcmDumpConfig::default();
        let advanced = EngineAdvanced {
            raw_config: "--threads 8\n--threads=16".into(),
            extra_args: "-t 4 --jobs 2".into(),
        };
        let args = build_ncmdump_args(Path::new("a.ncm"), Path::new("out"), &config, &advanced);
        assert_eq!(
            args,
            vec!["-o".to_string(), "out".to_string(), "a.ncm".to_string()]
        );
    }

    #[test]
    fn build_ncmdump_arg_set_warns_about_setting_aliases() {
        let config = NcmDumpConfig::default();
        let advanced = EngineAdvanced {
            raw_config: "--keep-metadata\n--keep-cover\n--threads 8".into(),
            extra_args: String::new(),
        };
        let set = build_ncmdump_arg_set(Path::new("a.ncm"), Path::new("out"), &config, &advanced);
        let joined = set.warnings.join("\n");
        assert!(joined.contains("--keep-metadata"));
        assert!(joined.contains("--keep-cover"));
        assert!(joined.contains("threads"));
    }

    #[test]
    fn build_ncmdump_args_notes_keep_metadata_false_cannot_disable() {
        let config = NcmDumpConfig {
            keep_metadata: false,
            keep_cover: false,
            ..NcmDumpConfig::default()
        };
        let set = build_ncmdump_arg_set(
            Path::new("a.ncm"),
            Path::new("out"),
            &config,
            &EngineAdvanced::default(),
        );
        assert!(!set.args.iter().any(|a| a.contains("keep")));
        let joined = set.warnings.join("\n");
        assert!(joined.contains("keepMetadata=false"));
        assert!(joined.contains("keepCover=false"));
    }

    #[test]
    fn build_ncmdump_args_keeps_quoted_extra_value() {
        let config = NcmDumpConfig::default();
        let advanced = EngineAdvanced {
            raw_config: String::new(),
            extra_args: "--foo \"hello world\"".into(),
        };
        let args = build_ncmdump_args(Path::new("a.ncm"), Path::new("out"), &config, &advanced);
        assert!(args.contains(&"hello world".to_string()));
    }

    #[test]
    fn build_ncmdump_args_blocks_version_and_help() {
        let config = NcmDumpConfig::default();
        let advanced = EngineAdvanced {
            raw_config: "--version --help -v -h".into(),
            extra_args: String::new(),
        };
        let args = build_ncmdump_args(Path::new("a.ncm"), Path::new("out"), &config, &advanced);
        assert_eq!(args.len(), 3);
    }

    #[test]
    fn clamp_threads_bounds() {
        assert_eq!(clamp_threads(0), 1);
        assert_eq!(clamp_threads(1), 1);
        assert_eq!(clamp_threads(4), 4);
        assert_eq!(clamp_threads(33), 32);
        assert_eq!(clamp_threads(9999), 32);
    }

    #[test]
    fn ncm_task_serializes_camel_case_aliases() {
        let task = sample_task("ncm-1", STATUS_WAITING);
        let value = serde_json::to_value(&task).unwrap();
        assert_eq!(value["id"], "ncm-1");
        assert_eq!(value["sourcePath"], r"C:\Music\demo.ncm");
        assert!(value.get("file_name").is_none());
        assert_eq!(value["fileName"], "demo.ncm");
        assert_eq!(value["name"], "demo.ncm");
        assert_eq!(value["sizeMB"], 0.0);
        assert_eq!(value["addedAtMs"], 0);
        assert_eq!(value["status"], "waiting");
        assert!(value.get("outputPath").is_some());
    }

    #[test]
    fn ncm_task_template_uses_source_file_name_and_size() {
        let dir = temp_dir("task");
        let file = dir.join("晴天 - 周杰伦.ncm");
        std::fs::write(&file, vec![0u8; 2 * 1024 * 1024]).unwrap();
        let config = AppConfig::default();
        let task = new_task(&file, &file.to_string_lossy(), &config, 1234);
        assert_eq!(task.file_name, "晴天 - 周杰伦.ncm");
        assert_eq!(task.name, "晴天 - 周杰伦.ncm");
        assert_eq!(task.size_mb, 2.0);
        assert_eq!(task.size, "2.0 MB");
        assert_eq!(task.status, STATUS_WAITING);
        assert_eq!(task.added_at_ms, 1234);
        assert!(task.keep_metadata);
        assert!(task.keep_cover);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn format_file_size_units() {
        assert_eq!(format_file_size(512), "512 B");
        assert_eq!(format_file_size(2048), "2.0 KB");
        assert_eq!(format_file_size(32 * 1024 * 1024), "32.0 MB");
    }

    #[test]
    fn ensure_plugin_enabled_blocks_disabled() {
        let mut config = AppConfig::default();
        config.plugin_states.get_mut(NCM_PLUGIN_ID).unwrap().enabled = false;
        let err = ensure_plugin_enabled(&config).unwrap_err();
        assert!(err.contains(E_PLUGIN_DISABLED));
    }

    #[test]
    fn ensure_plugin_enabled_allows_enabled_and_missing_key() {
        let config = AppConfig::default();
        assert!(ensure_plugin_enabled(&config).is_ok());
        let mut config2 = AppConfig::default();
        config2.plugin_states.remove(NCM_PLUGIN_ID);
        assert!(ensure_plugin_enabled(&config2).is_ok());
    }

    #[test]
    fn mark_active_cancelled_turns_waiting_and_decrypting_to_cancelled() {
        let mut tasks = vec![
            sample_task("1", STATUS_WAITING),
            sample_task("2", STATUS_DECRYPTING),
            sample_task("3", STATUS_DONE),
        ];
        let changed = mark_active_cancelled(&mut tasks, 500, "已取消");
        assert_eq!(changed, 2);
        assert_eq!(tasks[0].status, STATUS_CANCELLED);
        assert_eq!(tasks[1].status, STATUS_CANCELLED);
        assert_eq!(tasks[2].status, STATUS_DONE);
        assert_eq!(tasks[0].finished_at_ms, Some(500));
    }

    #[test]
    fn on_config_changed_cancels_queue_when_plugin_disabled() {
        {
            let mut guard = queue_lock();
            guard.clear();
            guard.push(sample_task("1", STATUS_WAITING));
            guard.push(sample_task("2", STATUS_DECRYPTING));
            guard.push(sample_task("3", STATUS_DONE));
        }
        let mut config = AppConfig::default();
        config.plugin_states.get_mut(NCM_PLUGIN_ID).unwrap().enabled = false;
        assert!(on_config_changed(&config));
        let snapshot = queue_snapshot();
        assert_eq!(snapshot[0].status, STATUS_CANCELLED);
        assert_eq!(snapshot[1].status, STATUS_CANCELLED);
        assert_eq!(snapshot[2].status, STATUS_DONE);
        queue_lock().clear();
        assert!(!on_config_changed(&AppConfig::default()));
    }

    #[test]
    fn parse_done_output_extracts_path() {
        let out = "\u{1b}[1;32m[Done] \u{1b}[0m'C:\\Music\\a.ncm' -> 'C:\\Music\\a.flac'\n";
        assert_eq!(
            parse_done_output(out),
            Some(PathBuf::from(r"C:\Music\a.flac"))
        );
    }

    #[test]
    fn parse_done_output_ignores_other_lines() {
        assert_eq!(
            parse_done_output("noise\n[Warn] 'x' missing metadata\n"),
            None
        );
        assert_eq!(parse_done_output(""), None);
    }

    #[test]
    fn strip_ansi_codes_removes_color_escapes() {
        let got = strip_ansi_codes("\u{1b}[1;32m[Done]\u{1b}[0m plain");
        assert_eq!(got, "[Done] plain");
    }

    #[test]
    fn find_produced_audio_falls_back() {
        let dir = temp_dir("audio");
        touch(&dir.join("x.txt"));
        touch(&dir.join("nested").join("out.flac"));
        assert_eq!(
            find_produced_audio(&dir),
            Some(dir.join("nested").join("out.flac"))
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn staging_dir_layout() {
        let got = staging_dir(Path::new(r"C:\data"), "ncm-abc");
        assert_eq!(got, PathBuf::from(r"C:\data\ncm-staging\ncm-abc"));
    }

    #[test]
    fn clear_finished_keeps_only_active_tasks() {
        let mut tasks = vec![
            sample_task("1", STATUS_WAITING),
            sample_task("2", STATUS_DECRYPTING),
            sample_task("3", STATUS_DONE),
            sample_task("4", STATUS_FAILED),
            sample_task("5", STATUS_SKIPPED),
            sample_task("6", STATUS_CANCELLED),
        ];
        tasks.retain(|t| t.status == STATUS_WAITING || t.status == STATUS_DECRYPTING);
        assert_eq!(tasks.len(), 2);
    }

    #[test]
    fn built_args_do_not_duplicate_output_option() {
        let config = NcmDumpConfig::default();
        let advanced = EngineAdvanced {
            raw_config: "--output x\n--output=y".into(),
            extra_args: "-o z".into(),
        };
        let args = build_ncmdump_args(Path::new("a.ncm"), Path::new("out"), &config, &advanced);
        assert_eq!(args.iter().filter(|a| *a == "-o").count(), 1);
        assert_eq!(args.iter().filter(|a| *a == "out").count(), 1);
    }
}
