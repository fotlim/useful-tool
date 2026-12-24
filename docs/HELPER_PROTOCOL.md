# 提权 Helper 协议与安全白名单（`useful-tool-helper/v1`）

> 适用：`crates/ut-helper`（独立可执行文件，按需 UAC）+ `src-tauri/src/helper_client.rs`（普通权限主进程的客户端）。
> 硬性红线：**主窗口进程永远普通用户权限**，不写 `requireAdministrator` manifest、不整体提权。
> 只有本协议白名单内的精确 action 可以跨过权限边界；任何 shell 字符串、任意路径、任意命令一律拒绝。

## 1. 权限模型

- 主应用以普通用户运行 —— 保证 Windows 资源管理器文件拖到窗口中始终可用（不被 UIPI 拦截）。
- 需要管理员权限的操作（内存深度清理 `memory.clean`、TUN 模式、Winsock / TCP-IP 重置、`HKLM` 开机项、Hosts 写入）只通过 `ut-helper.exe --stdio` 一次性调用；UAC 由 `ShellExecuteEx(lpVerb="runas")` 触发。
- 用户拒绝 UAC → 请求立即以 `E_UAC_DECLINED` 失败，主界面可继续使用，不重试循环。
- Helper 是 **one-shot**：读一条 JSON 请求 → 校验 → 执行/拒绝 → 输出一行 JSON → 进程退出。无常驻进程、无服务。
- 主进程绝不把用户输入拼成命令行；`Command::new(helper_path).arg("--stdio")`，只通过 stdin 传 JSON。

## 2. 传输

- 入口：`ut-helper.exe --stdio`（标准输入恰一条 UTF-8 JSON 行，标准输出恰一条 JSON 行）。
- 辅助入口：`ut-helper.exe --describe` 打印 `{protocol,version,actions,memoryCleanAreas}`；`--version` 打印版本。`memoryCleanAreas` 是 `memory.clean` 的 `areas` 枚举全集：`working_set`、`system_file_cache`、`standby_list`、`low_priority_standby_list`、`modified_page_list`。
- 后续可换 Windows Named Pipe `\\.\pipe\useful-tool-helper`，协议 JSON 不变；管道 ACL 仅当前用户 SID。
- 消息是单行 NDJSON，不允许额外换行；最大 1 MiB（`hosts.apply` 例外 ≤512 KiB）。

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
| `timeout_ms` | 否 | 默认 30000，最大 60000；超时 helper 自行退出并由主端杀进程 |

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

## 5. 安全白名单（唯一允许的 action，共 12 个）

| action | params | 备注 |
|---|---|---|
| `memory.trim_working_set` | `{ pid?: number }` | 只对该 pid（缺省为系统空闲进程）调用 EmptyWorkingSet；≤1 个 pid/次 |
| `memory.clean` | `{ "areas": string[] }` | 只清理 `areas` 指定的内存区域。枚举（区分大小写）：`working_set`（进程工作集）、`system_file_cache`（系统文件缓存）、`standby_list`（待机列表）、`low_priority_standby_list`（低优先级待机列表）、`modified_page_list`（已修改页面列表）。`areas` 必须非空、元素唯一、全部来自该枚举；`params` 只允许 `areas` 一个字段，多余字段拒绝（严格白名单，fail-closed）。 |
| `net.flush_dns` | `{}` | `DnsFlushResolverCache` / `ipconfig /flushdns` 等价 |
| `net.reset_winsock` | `{}` | Winsock catalog reset，提示需重启 |
| `net.reset_tcpip` | `{}` | TCP/IP stack reset，提示需重启 |
| `net.reset_network_adapter` | `{ "name": "以太网" }` | name 来自白名单适配器枚举，不任意拼命令 |
| `net.reset_proxy` | `{}` | 清理残留 ProxyEnable / AutoConfigURL |
| `hosts.apply` | `{ "content": "..." }` | 目标固定 `%SystemRoot%\\System32\\drivers\\etc\\hosts`；先自动备份 hosts.bak-<时间戳> |
| `hosts.restore` | `{}` | 用最近备份还原 |
| `autostart.set_hklm` | `{ "name": "Useful Tool", "enabled": true }` | 只允许固定 value 名及固定可执行路径（当前 exe 路径由主端传，helper 校验） |
| `proxy.tun_enable` | `{}` | 创建 Wintun 网卡（Phase 2 实现） |
| `proxy.tun_disable` | `{}` | 删除 Wintun 网卡 |

**明确禁止**：任意 `exec`、任意 PowerShell / cmd 字符串、任意文件路径、注册表任意键、服务安装、驱动加载、网络下载。
白名单常量在 `src-tauri/src/helper_client.rs::ALLOWED_ACTIONS` 与 `crates/ut-helper/src/main.rs::ALLOWED_ACTIONS` 必须逐项一致（两处都用同一张表，PR 改一处必须同步另一处 + 测试）。

`memory.clean` 的 `areas` 精确枚举：`working_set`、`system_file_cache`、`standby_list`、`low_priority_standby_list`、`modified_page_list`。
必须非空、不得重复、元素必须是字符串；`params` 只能是 `{ "areas": [...] }`，任何缺失 / 未知 / 重复 / 非字符串 / 多余字段 → `E_INVALID_PARAMS`。完整枚举以 `--describe` 的 `memoryCleanAreas` 为准。

## 6. 校验顺序（helper 内，fail-closed）

1. 解析 JSON → `v==1`、`id`、`nonce` 非空 → 否则 `E_PROTOCOL`。
2. `timeout_ms <= 60000`。
3. `action` 精确白名单 → 否则 `E_FORBIDDEN_ACTION`。
4. 按 action 的 params schema 校验（类型/长度/字符集，如 adapter name 只允许中文/字母/数字/空格，最长 64）。
5. 仅在确认后进入处理函数（Phase 1 返回 `accepted-skeleton`，处理函数 Phase 2 接入并逐项评审）。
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

- 客户端：`src-tauri/src/helper_client.rs`（`is_action_allowed` / `build_request` / `validate_response` / `helper_call`）
- Helper：`crates/ut-helper/src/main.rs`（`--stdio` / `--describe` / `--version`）
- 前端桥接：`src/lib/bridge.ts` → `invoke('helper_call', ...)`（仅主窗口调用）
