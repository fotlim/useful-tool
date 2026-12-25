# 提权 Helper 协议与安全白名单（`useful-tool-helper/v1`）

> 适用：`crates/ut-helper`（独立可执行文件，按需 UAC）+ `src-tauri/src/helper_client.rs`（普通权限主进程的客户端）。
> 硬性红线：**主窗口进程永远普通用户权限**，不写 `requireAdministrator` manifest、不整体提权。
> 只有本协议白名单内的精确 action 可以跨过权限边界；任何 shell 字符串、任意路径、任意命令一律拒绝。

## 1. 权限模型

- 主应用以普通用户运行 —— 保证 Windows 资源管理器文件拖到窗口中始终可用（不被 UIPI 拦截）。
- 需要管理员权限的操作（内存深度清理 `memory.clean`、TUN 模式、Winsock / TCP-IP / ARP 重置、`HKLM` 开机项、Hosts 写入）只通过 `ut-helper.exe --pipe <name>`（Windows Named Pipe，Phase 2A 主路径）或 `ut-helper.exe --stdio`（测试/兼容）调用；UAC 由 `ShellExecuteExW(lpVerb="runas")` 触发。
- 用户拒绝 UAC → 请求立即以 `E_UAC_DECLINED` 失败，主界面可继续使用，不重试循环。
- Helper 默认是 **one-shot**：读一条 JSON 请求 → 校验 → 执行/拒绝 → 输出一行 JSON → 进程退出。无常驻服务。
- **例外（Phase 2B）**：`proxy.tun_enable` 成功后 helper 会驻留托管 mihomo，直到主进程退出或收到 stop 信号（`<dataDir>/mihomo/tun.stop`）；详见 §9.2 与 §10。其余 12 个 action 仍为一次性调用。
- 主进程绝不把用户输入拼成命令行：提权路径 `ShellExecuteExW` 的 `lpParameters` 只含固定字符串 `--pipe <name>`（name 为随机 UUID），JSON 只经 Named Pipe 传递；legacy `--stdio` 路径只用 stdin 传 JSON。

## 2. 传输

- 主入口（Phase 2A 起）：`ut-helper.exe --pipe <name>` 连接主端创建的一次性 Named Pipe `\\.\pipe\<name>`（名字形如 `\\.\pipe\useful-tool-helper-<uuid>`）；读一条 NDJSON 请求行 → `handle_line` → 写一条 JSON 响应行 → 退出。单次交换，stdout 不输出其他内容。Phase 2B 例外：`proxy.tun_enable` 成功响应后 helper 驻留托管 mihomo 直到主进程退出或 stop 文件出现（§9.2、§10）。详见 §9.1。
- 兼容入口：`ut-helper.exe --stdio`（标准输入恰一条 UTF-8 JSON 行，标准输出恰一条 JSON 行；可多行循环）。
- 辅助入口：`ut-helper.exe --describe` 打印 `{protocol,version,phase,actions,memoryCleanAreas,autostartRoots}`；`--version` 打印版本。`memoryCleanAreas` 是 `memory.clean` 的 `areas` 枚举全集：`working_set`、`system_file_cache`、`standby_list`、`low_priority_standby_list`、`modified_page_list`。Phase 2A 起 `phase="2A"`，Phase 2B 起 `phase="2B"`；`actions` 仍为 13 个，其中 `proxy.tun_enable`/`proxy.tun_disable` 已真实实现（见 §9.2、§9.3）。
- 消息是单行 NDJSON，不允许额外换行；普通请求最大 1 MiB（`hosts.apply` 的 `content` 例外 ≤2 MiB）。

## 3. 请求（Request）

```json
{
  "v": 1,
  "id": "6f8f2c74-8b63-4e60-9a9d-6aaf4f0b3a11",
  "nonce": "e9f6a19f6f8f4e0b9a9d6aaf4f0b3a11",
  "action": "memory.trim_working_set",
  "params": { "pid": 4820 },
  "timeout_ms": 30000
}
```

| 字段 | 必填 | 约束 |
|---|---|---|
| `v` | 是 | 必须 `1`（`useful-tool-helper/v1`） |
| `id` | 是 | UUID v4；响应必须原样回显，防串包 |
| `nonce` | 是 | 16 字节随机数；单次有效，TTL 60 秒，防重放 |
| `action` | 是 | 必须与 §5 白名单**精确字符串**匹配（不做前缀匹配） |
| `params` | 否 | 严格按 action 的参数 schema 校验，多余字段拒绝 |
| `timeout_ms` | 否 | 默认 30000，最大 60000；主端在连接成功后按此等待 helper 退出，超时 `TerminateProcess`。`proxy.tun_enable` 成功时例外：主端立即返回，不等待 helper 退出（§9.2） |

## 4. 响应（Response）

成功：

```json
{ "v": "useful-tool-helper/v1", "id": "<同请求 id>", "ok": true, "data": { "..." : "..." } }
```

失败：

```json
{ "v": "useful-tool-helper/v1", "id": "<同请求 id>", "ok": false,
  "error": { "code": "E_FORBIDDEN_ACTION", "message": "action not in allowlist: ..." } }
```

| 错误码 | 含义 |
|---|---|
| `E_PROTOCOL` | JSON 非法 / 缺 v/id/nonce / 版本不对 |
| `E_FORBIDDEN_ACTION` | action 不在白名单 |
| `E_INVALID_PARAMS` | 参数不在该 action 的 schema 内 |
| `E_UAC_DECLINED` | 用户拒绝 UAC（主端包装） |
| `E_TIMEOUT` | 超过 `timeout_ms` |
| `E_INTERNAL` | 执行失败（message 不含凭据） |

## 5. 安全白名单（唯一允许的 action，共 13 个）

| action | params | 备注 |
|---|---|---|
| `memory.trim_working_set` | `{ pid?: number }` | 只对该 pid（缺省为系统空闲进程）调用 EmptyWorkingSet；≤1 个 pid/次 |
| `memory.clean` | `{ "areas": string[] }` | 只清理 `areas` 指定的内存区域。枚举（区分大小写）：`working_set`（进程工作集）、`system_file_cache`（系统文件缓存）、`standby_list`（待机列表）、`low_priority_standby_list`（低优先级待机列表）、`modified_page_list`（已修改页面列表）。`areas` 必须非空、元素唯一、全部来自该枚举；`params` 只允许 `areas` 一个字段，多余字段拒绝（严格白名单，fail-closed）。 |
| `net.flush_dns` | `{}` | `DnsFlushResolverCache` / `ipconfig /flushdns` 等价 |
| `net.reset_winsock` | `{}` | Winsock catalog reset，提示需重启 |
| `net.reset_tcpip` | `{}` | TCP/IP stack reset，提示需重启 |
| `net.clear_arp` | `{}` | `netsh.exe interface ip delete arpcache`（Phase 2A 新增，固定绝对路径 argv） |
| `net.reset_network_adapter` | `{ "name": "以太网" }` | `ipconfig.exe /renew`；name 仅做校验、不进入 argv |
| `net.reset_proxy` | `{}` | 清理残留 ProxyEnable / AutoConfigURL |
| `hosts.apply` | `{ "content": "..." }` | 目标固定 `%SystemRoot%\\System32\\drivers\\etc\\hosts`；content ≤2 MiB；先自动备份 hosts.bak-<epoch-ms> |
| `hosts.restore` | `{}` | 用最近备份还原 |
| `autostart.set_hklm` | `{ "root": "hklm", "name": "Useful Tool", "enabled": true, "command": "..." }` | root 五选一白名单（见 §9.2）；Run 走 REG_SZ，StartupApproved 走 12 字节 REG_BINARY |
| `proxy.tun_enable` | `{ binary, config, dataDir, mainPid }` | 严格校验（见 §9.2）：真实启动受控 mihomo（固定 argv、独立 Job Object KILL_ON_JOB_CLOSE）+ 驻留回收；成功后 helper 驻留直到主进程退出或 stop 文件出现 |
| `proxy.tun_disable` | `{ dataDir }` | 只接受 `dataDir`；写 `<dataDir>/mihomo/tun.stop` 通知驻留 helper 回收 |

**明确禁止**：任意 `exec`、任意 PowerShell / cmd 字符串、任意文件路径、注册表任意键、服务安装、驱动加载、网络下载。
白名单常量在 `src-tauri/src/helper_client.rs::ALLOWED_ACTIONS` 与 `crates/ut-helper/src/main.rs::ALLOWED_ACTIONS` 必须逐项一致（两处都用同一张表，PR 改一处必须同步另一处 + 测试）。

`memory.clean` 的 `areas` 精确枚举：`working_set`、`system_file_cache`、`standby_list`、`low_priority_standby_list`、`modified_page_list`。
必须非空、不得重复、元素必须是字符串；`params` 只能是 `{ "areas": [...] }`，任何缺失 / 未知 / 重复 / 非字符串 / 多余字段 → `E_INVALID_PARAMS`。完整枚举以 `--describe` 的 `memoryCleanAreas` 为准。

## 6. 校验顺序（helper 内，fail-closed）

1. 解析 JSON → `v==1`、`id`、`nonce` 非空 → 否则 `E_PROTOCOL`。
2. `timeout_ms <= 60000`。
3. `action` 精确白名单 → 否则 `E_FORBIDDEN_ACTION`。
4. 按 action 的 params schema 校验（类型/长度/字符集，如 adapter name 只允许中文/字母/数字/空格，最长 64）。
5. 仅在确认后进入 `execute_action`（Phase 2A 起为真实 Win32 动作；单动作内部失败用 data 的 `ok:false` 明细）。
6. 任何未预期错误 → `E_INTERNAL`，不泄露路径/Token；完整堆栈只写 helper 私有审计日志。

### 6.1 `memory.clean` 的严格参数校验（fail-closed）

- `params` 必须是 JSON object，且键集合只能是 `{"areas"}`：缺 `areas`、空数组、非字符串元素、未知区域、重复区域、任何多余字段 → `E_INVALID_PARAMS`。
- `areas` 的枚举全集（`MEMORY_CLEAN_AREAS`，顺序无关）：`working_set`、`system_file_cache`、`standby_list`、`low_priority_standby_list`、`modified_page_list`。
- 客户端 `helper_client::build_request("memory.clean", ...)` 发请求前先跑 `validate_memory_clean_params`，非法直接返回 `E_INVALID_PARAMS: ...`（不进入 helper）；`ut-helper` 在白名单检查之后再次按同一 schema 校验，非法返回 `E_INVALID_PARAMS` → 双重 fail-closed。
- `ut-helper --describe` 的 `memoryCleanAreas` 必须等于 `helper_client::MEMORY_CLEAN_AREAS` 与 `ut-helper::MEMORY_CLEAN_AREAS`（也与 `app_state::MEMORY_AREA_IDS` 一致），UI 用该字段渲染可勾选区域。

## 7. 审计与可观测性

- 主进程：每次调用写统一日志总线 `logger::log_with_app(..., "INFO"/"WARN", "helper", ...)`：action、结果、耗时、请求 id（不含 nonce/敏感参数）。
- Helper：退出前向 `%LOCALAPPDATA%\\UsefulTool\\helper-audit.log` 追加一行（time,id,action,ok,error.code），不记录 params 内的 hosts 内容。
- 连续 3 次 `E_UAC_DECLINED` 只提示用户，绝不自动重启 UAC。

## 8. 相关文件

- 客户端：`src-tauri/src/helper_client.rs`（`is_action_allowed` / `build_request` / `validate_response` / `helper_call` / `call_helper_elevated` / `call_helper_auto` / `map_shell_execute_error` / `pipe_name_for` / Phase 2B：`build_tun_enable_params` / `request_tun_disable` / `clear_tun_stop` / `tun_stop_file`）
- Helper：`crates/ut-helper/src/main.rs`（`--pipe <name>` / `--stdio` / `--describe` / `--version`）
- 前端桥接：`src/lib/bridge.ts` → `invoke('helper_call', ...)`（仅主窗口调用）

## 9. Phase 2A：真实提权链与 Win32 动作（Phase 2B 延续）

> 协议串保持 `useful-tool-helper/v1` 不变；`--describe` 在 Phase 2A 为 `"phase": "2A"`，Phase 2B 起为 `"phase": "2B"`；`actions` 仍 13 个（Phase 2A 新增 `net.clear_arp`，Phase 2B 将 `proxy.tun_enable`/`proxy.tun_disable` 升级为真实实现，不增减 action）。
> `--stdio` 多行语义与 Phase 1 完全一致；`--pipe <name>` 主入口在 Phase 2B 起对 `proxy.tun_enable` 成功响应后驻留（见 §9.2、§10）。

### 9.1 Named Pipe 握手（`call_helper_elevated`）

1. 主端 `Uuid::new_v4()` → `pipe_name_for(uuid)` = `\\.\pipe\useful-tool-helper-<uuid>`（`PIPE_NAME_PREFIX` 固定前缀；总长 = 前缀 + 36 字符 UUID）。
2. 主端先 `CreateNamedPipeW(name, PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT, nMaxInstances=1, 64 KiB out / 64 KiB in, 0, &sa)`。
3. **DACL**：`OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY)` → `GetTokenInformation(TokenUser)` → `ConvertSidToStringSidW` 得当前用户 SID；SDDL `D:P(A;;GA;;;<sid>)(A;;GA;;;BA)`（保护 DACL，只有当前用户 SID 与内置 Administrators 两个 ACE，均 GENERIC_ALL）→ `ConvertStringSecurityDescriptorToSecurityDescriptorW(SDDL_REVISION_1=1)` → `SECURITY_ATTRIBUTES.lpSecurityDescriptor`。创建后立即 `LocalFree` 描述符。其它用户不能连接。
4. `ShellExecuteExW`：`fMask=SEE_MASK_NOCLOSEPROCESS`、`lpVerb="runas"`、`lpFile=helper_path()`（当前 exe 同目录的 `ut-helper.exe`，可用 `USEFUL_TOOL_HELPER` 覆盖）、`lpParameters="--pipe <name>"`、`nShow=SW_HIDE`。成功拿 `hProcess`。
5. `ShellExecuteExW` 失败：`GetLastError()==1223`（`ERROR_CANCELLED`）→ 返回以 `E_UAC_DECLINED: ` 开头的错误（`map_shell_execute_error(1223)` = `E_UAC_DECLINED: user cancelled UAC elevation`）；**绝不自动重试/循环**。其它错误码 → `E_HELPER_LAUNCH: ShellExecuteExW failed (<code>)`。helper 不存在 → `E_HELPER_MISSING: ...`。
6. 主端 `ConnectNamedPipe`（阻塞等连接；`GetLastError()==ERROR_PIPE_CONNECTED(535)` 视为已连接）；连接后写一行 JSON 请求（`File::write_all` + `\n`），`BufReader::read_line` 读到换行，`validate_response(raw, expected_id)` 校验 id → 成功取 `data` / 失败还原 `{code}: {message}`。
7. `WaitForSingleObject(hProcess, timeout_ms)`，超时 → `E_TIMEOUT: ...`（并 `TerminateProcess`）；`GetExitCodeProcess` 非 0 → `E_HELPER_EXIT: ...`。所有路径 `Drop` 关闭 pipe handle 与 process handle。
8. helper 侧 `--pipe <name>`：`std::fs::OpenOptions::new().read(true).write(true).open("\\.\pipe\<name>")` → 读一个 NDJSON 请求行 → `handle_line` → 写一行 JSON + `\n` → 退出。**stdout 不输出任何其它内容**（错误只写 stderr）。
9. `helper_call` 在 Windows 默认走 `call_helper_auto` → `call_helper_elevated`；`USEFUL_TOOL_HELPER_STDIO=1` 或非 Windows 回退旧的 `call_helper`（`ut-helper.exe --stdio`）用于测试/兼容。
10. 超时：请求 `timeout_ms` 默认 30000、最大 60000，约束连接成功后的等待与进程回收。UAC 提示期间 `ConnectNamedPipe` 同步阻塞等待用户选择，不自动取消/重试。

### 9.2 动作响应（`data`）

顶层 envelope 仍为 `{"v":"useful-tool-helper/v1","id":"...","ok":true,"data":...}`；参数/白名单错误仍为 `ok:false` + `error.code`（`E_PROTOCOL` / `E_FORBIDDEN_ACTION` / `E_INVALID_PARAMS`）。动作内部失败在 data 内用 `ok:false`/`message` 明细，顶层仍 `ok:true`；`execute_action` 的 panic 被 `catch_unwind` 转 `E_INTERNAL`。

#### memory.clean

请求 `{"areas":[...]}`（5 区严格白名单同 §6.1）。先 `OpenProcessToken` + `LookupPrivilegeValueW` + `AdjustTokenPrivileges` 启用 `SeProfileSingleProcessPrivilege`、`SeIncreaseQuotaPrivilege`，`GlobalMemoryStatusEx` 取 before/after。响应：

```json
{"action":"memory.clean","status":"done",
 "areas":[{"area":"working_set","ok":true,"message":"..."}],
 "before":{"totalMb":31900,"availableMb":11800},
 "after":{"totalMb":31900,"availableMb":15600},
 "freedMb":3800,
 "privileges":[{"name":"SeProfileSingleProcessPrivilege","ok":true,"message":"enabled"}]}
```

| area | Win32 实现 |
|---|---|
| `working_set` | `EnumProcesses` → `OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_SET_QUOTA)` → `EmptyWorkingSet`（逐进程） |
| `system_file_cache` | `SetSystemFileCacheSize(usize::MAX, usize::MAX, 0)` |
| `standby_list` | `NtSetSystemInformation(SystemMemoryListInformation=80, MemoryPurgeStandbyList=4)` |
| `low_priority_standby_list` | 同上 command 5 |
| `modified_page_list` | 同上 command 3（MemoryFlushModifiedList） |

单 area 失败 → 该条 `ok:false` + `message`，顶层仍 `ok:true`。`memory.trim_working_set`：`{pid?:u32}` → `OpenProcess` + `EmptyWorkingSet` → `{"action":"memory.trim_working_set","status":"done","pid":n,"ok":true,"message":"..."}`。

#### net.*（固定绝对路径 argv，无 shell）

程序统一 `%SystemRoot%\System32\<program>`（`std::process::Command::new(path).args([...])`，`CREATE_NO_WINDOW`，不经 cmd.exe/PowerShell，无字符串拼接）：

| action | argv | requiresRestart |
|---|---|---|
| `net.flush_dns` | `ipconfig.exe /flushdns` | false |
| `net.reset_winsock` | `netsh.exe winsock reset` | true |
| `net.reset_tcpip` | `netsh.exe int ip reset` | true |
| `net.clear_arp` | `netsh.exe interface ip delete arpcache` | false |
| `net.reset_proxy` | `netsh.exe winhttp reset proxy` | false |
| `net.reset_network_adapter` | `ipconfig.exe /renew` | false |

响应：`{"action":"net.flush_dns","steps":[{"name":"ipconfig /flushdns","ok":true,"exitCode":0,"output":"..."}],"requiresRestart":false,"ok":true}`；`output` 合并 stdout/stderr、截断至 4000 字符。`net.reset_network_adapter` 的可选 `name` 仅做 ≤64 字符白名单校验（中文/字母/数字/空格/-/_），绝不进入 argv。

#### hosts.apply / hosts.restore

- `hosts.apply` params 必须**只含** `content`（string，≤2 MiB = 2,097,152 字节）；多余字段 / 缺失 / 非 string → `E_INVALID_PARAMS`。目标固定 `%SystemRoot%\System32\drivers\etc\hosts`。
- 备份：原文件先原样写到同目录 `hosts.bak-<epoch-ms>`（毫秒时间戳；若同名已存在则追加 `-1`、`-2`…）。返回 `{"applied":true,"path":"...","backup":"...\\hosts.bak-1735...","bytes":N,"lines":N}`（原文件不存在则 `backup:null`）。
- 写入：同目录临时文件 `.hosts.tmp-<pid>-<ms>` → `fs::rename` 原子替换（失败清理临时文件）。
- `hosts.restore` params 必须为空（`{}`/null，其余 `E_INVALID_PARAMS`）；从同目录所有 `hosts.bak-*` 取 mtime 最新（相同按名字）原样写回（临时文件+rename）→ `{"restored":true,"path":"...","backup":"...","bytes":N}`；无备份 → `E_INTERNAL: hosts.restore: no hosts.bak-* backup found`。

#### autostart.set_hklm

params 仅可含 `root`, `name`, `enabled`, `command?`；`root` 必须是以下精确小写之一（省略默认 `hklm`），否则 `E_INVALID_PARAMS`：

| root | HKLM 路径 | 写入 |
|---|---|---|
| `hklm` | `SOFTWARE\Microsoft\Windows\CurrentVersion\Run` | `enabled:true` 需非空 `command` → REG_SZ 值名 `name`；`enabled:false` 删除值 |
| `wow6432` | `SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run` | 同上 |
| `startup_approved_run` | `SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run` | REG_BINARY 12 字节，首字节 0x02=enabled / 0x03=disabled，值名 `name` |
| `startup_approved_run32` | `SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32` | 同上（HKLM 的 WOW6432 Run32） |
| `startup_approved_folder` | `SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder` | 同上 |

`name` 非空、≤128 字符、不得含反斜杠或 NUL；未知字段一律 `E_INVALID_PARAMS`。响应 `{"action":"autostart.set_hklm","root":"hklm","name":"Useful Tool","enabled":true,"status":"done","valueType":"REG_SZ"}`（disabled/run 删值多 `"removed":true|false`）。

#### proxy.tun_enable / proxy.tun_disable（Phase 2B 真实协议）

**`proxy.tun_enable`** params 必须**恰好**含 4 个字段 `{binary, config, dataDir, mainPid}`，任何缺字段 / 多余字段 / 类型错误 → `E_INVALID_PARAMS`（fail-closed）：

| 字段 | 校验 |
|---|---|
| `dataDir` | 非空字符串、不含 NUL、绝对路径、必须是已存在目录；其下 `mihomo` 必须已存在且为目录（canonicalize 后比较） |
| `config` | 非空字符串、不含 NUL、绝对路径、必须是已存在文件；`canonicalize(config).parent()` 必须等于 `canonicalize(dataDir/mihomo)`（或 `<dataDir>/mihomo`），否则拒绝——`..` 穿越、`mihomo-evil` 前缀目录、目录外文件均被拒 |
| `binary` | 非空字符串、不含 NUL、绝对路径、必须是已存在文件；文件名必须为 `mihomo.exe`（忽略大小写，原始路径与 canonical 路径双重校验）；头两字节必须为 PE 魔数 `MZ` |
| `mainPid` | 必须为正整数 `u32`（>0）；不得等于 helper 自身 PID；校验阶段只做数值校验，真正运行时才 `OpenProcess(SYNCHRONIZE, ...)` |

执行步骤（仅在上述校验全部通过后）：

1. 若已有活动 TUN 运行时 → 拒绝（`a TUN runtime is already active`）。
2. 先删除陈旧 stop 文件 `<dataDir>/mihomo/tun.stop`（不存在视为成功；真实 IO 错误拒绝启动），避免新 helper 立即退出。
3. `OpenProcess(SYNCHRONIZE, mainPid)` 打开主进程句柄，用于监测主进程退出。
4. 以**固定 argv** 启动 mihomo：`<binary> -d <dataDir> -f <config>`（`CREATE_NO_WINDOW`，stdin/stdout/stderr 均 `NUL`，无 shell、无用户拼接文本）。
5. 创建独立 Job Object 并以 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 配置，把刚启动的 mihomo 子进程 `AssignProcessToJobObject`（失败则 kill/reap 子进程并关闭句柄）。
6. 返回成功响应：

```json
{"action":"proxy.tun_enable","status":"running","pid":12345,"helperPid":23456,"stopFile":"<dataDir>\\mihomo\\tun.stop"}
```

`--pipe` 模式下 helper 写出该响应后**不退出**：驻留循环每 100 ms 检查 ① stop 文件 `<dataDir>/mihomo/tun.stop` 是否存在 ② 主进程 PID 句柄是否已 signaled（`WaitForSingleObject(main_handle, 0) == WAIT_OBJECT_0`）③ mihomo 子进程是否已退出（`try_wait`）。任一触发即进入统一 `Drop` 清理：`TerminateJobObject` → `child.wait()` → `CloseHandle(job)` + `CloseHandle(main_handle)` → 删除 stop 文件 → helper 退出。

**`proxy.tun_disable`** params 只允许 `{dataDir}`：非空字符串、不含 NUL、绝对路径、已存在目录，多余字段 → `E_INVALID_PARAMS`。执行：确保 `<dataDir>/mihomo` 目录存在并写入 stop 文件（内容 `stop`），返回：

```json
{"action":"proxy.tun_disable","status":"stopping","stopFile":"<dataDir>\\mihomo\\tun.stop"}
```

该动作本身无需提权——主进程用 `helper_client::request_tun_disable(&data_dir)` 直接写同一个 stop 文件即可让驻留 helper 回收；`clear_tun_stop(&data_dir)` 在下次 `tun_enable` 前清理陈旧标记（不存在视为成功）；`tun_stop_file(&data_dir)` 返回 `<dataDir>/mihomo/tun.stop`；`build_tun_enable_params(binary, config, data_dir, main_pid)` 生成恰好 4 字段的 params 对象。

客户端 `call_helper_elevated`：对 `proxy.tun_enable`，读到成功响应（`ok:true`、`data.action=="proxy.tun_enable"`、`data.status=="running"`）后**立即返回该 data，不 `WaitForSingleObject` 等待 helper 退出**（仅关闭自己持有的 process handle）；其余 action 仍按 `timeout_ms` 等待 helper 退出并检查退出码。

### 9.3 `--describe`（Phase 2B）

返回 `"phase":"2B"`；`actions` 13 项不变（含 `net.clear_arp`，且 `proxy.tun_enable`/`proxy.tun_disable` 已真实实现）；`memoryCleanAreas` 仍 5 项；`autostartRoots` 为 `["hklm","wow6432","startup_approved_run","startup_approved_run32","startup_approved_folder"]`。

## 10. Phase 2B 更新摘要

- **ut-helper `PHASE="2B"`**：`--describe` 的 `phase` 由 `"2A"` 升级为 `"2B"`；协议串 `useful-tool-helper/v1` 不变；白名单仍 13 个 action。`proxy.tun_enable` 在 kill-on-close Job Object 中真实启动受控 mihomo，`--pipe` 回包后驻留至主进程退出或 stop 文件出现，`Drop` 统一 `TerminateJobObject` + 回收 + 删 stop 文件；`proxy.tun_disable` 写 stop 文件。
- **主进程 SidecarManager 新增 `spawn_with_logging`**：仅用于普通权限 sidecar（mihomo / aria2c）的 stdout/stderr 行捕获并写入统一日志总线（mihomo 记 `module="proxy"`），**不改变提权边界**——主进程仍普通用户，提权动作仍只走 ut-helper 白名单。
- **`USEFUL_TOOL_HELPER_STDIO=1` / `--stdio`**：保持 one-shot 多行测试语义，**不驻留**，仅 dev / 测试 / 非 Windows 回退使用；驻留托管只在 `--pipe` 主路径生效。
- **TUN 生命周期接线**：`proxy::proxy_set_tun` 经 `call_helper_auto("proxy.tun_enable", ...)` 启动、关闭时 `request_tun_disable` 写 stop；`lib.rs` 退出钩子 `proxy::shutdown_for_exit` 强制还原系统代理 + 停 sidecar + 写 tun stop。
