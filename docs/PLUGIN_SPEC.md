# Useful Tool 插件规范 v1.2（Phase 1.6）

> 状态：Phase 1.6 已实现 `plugins::scan_plugins` / `scan_plugins_with_origin` / `scan_plugins_with_policy` / `plugin_validate_json`（`src-tauri/src/plugins.rs`）。
> 适用：`plugins-builtin/` 十一个官方内置插件 + 用户本地插件。
> 核心原则：**扩展不割裂** —— 插件不是另一个应用，必须继承宿主同一套 DESIGN.md Token、组件与交互。
> v1.2 变更：新增 `sidebar.group` 分组（§2.1）、`capabilityScope` / `nativeBindings` 能力范围（§2.2）、`keywords`（§2.3）、`PluginOrigin` 与 `PluginPolicy` 信任策略（§5.2）；内置插件由 3 个扩为 11 个（§6）。
> v1.1 变更：新增六项权限（§3）、`sidebar.defaultPinned` 与 `allowedHosts` 字段（§2）、六项新权限的 Host IPC SDK 契约与安全红线（§4）。

## 1. 目录约定

```
plugins-builtin/<目录名>/
├─ manifest.json     # 必需；本文件定义的插件清单
├─ ui/index.html      # manifest.entry 指向的入口视图
└─ icon.svg           # manifest.icon 可选
```

- 官方内置包放仓库根 `plugins-builtin/`，随仓库分发，`origin = builtin`。
- 用户本地插件安装到 `<dataDir>/plugins/<id>/`，`origin = local`（`dataDir` 见 `app_state::AppSnapshot.data_dir`）。`plugins::local_plugins_root()` 返回 `USEFUL_TOOL_PLUGINS_LOCAL_DIR`（若设置）或 `app_state::default_data_dir().join("plugins")`。
- 一个插件一个独立目录，目录名建议用 `id` 的最后一段（`campus-auth`、`hash-check` 等，非强制）。
- `entry` 只能是插件目录内的相对路径，禁止 `..`、盘符和绝对路径。
- `origin` 是扫描器按物理来源根目录（`plugins-builtin/` vs `<dataDir>/plugins`）赋的硬元数据，**绝不从 manifest 读取**（§5.2）。

## 2. manifest.json 字段

| 字段 | 类型 | 必填 | 约束 |
|---|---|---|---|
| `schemaVersion` | number | 否 | 当前为 `1` |
| `id` | string | 是 | 全局唯一，小写反向域名式：`useful.hash-check`（只允许 `a-z0-9.-`，须含 `.`） |
| `name` | string | 是 | 显示名称（插件卡 / 侧栏入口） |
| `version` | string | 是 | 语义化版本 `x.y.z` |
| `description` | string | 是 | 一句话说明 |
| `entry` | string | 是 | 入口 HTML 相对路径，如 `ui/index.html`，文件必须存在 |
| `icon` | string | 否 | 图标文件相对名，缺省用默认拼图图标 |
| `sidebar` | object | 否 | 侧栏入口：`{ "label": "...", "icon": "fingerprint", "order": 10, "defaultPinned": true, "group": "network" }`；`label` 必填；`group` 可选，缺省 `extra`（§2.1）；`defaultPinned` 缺省 `false`（§2.4） |
| `capabilityScope` | string | 否 | 能力范围：`sandbox`（缺省）或 `native`（§2.2） |
| `nativeBindings` | string[] | 否 | 原生能力绑定声明；仅 `capabilityScope: "native"` 时允许且必须非空；`sandbox` 时禁止声明（§2.2） |
| `keywords` | string[] | 否 | 搜索关键词（Ctrl K / 命令面板）；选择提供时必须 1–24 条、每条去空白非空、≤32 字符、无控制符、忽略大小写不重复（§2.3） |
| `permissions` | string[] | 是 | 最小权限声明（见 §3 白名单） |
| `hostApi` | string[] | 否 | 用到的宿主 IPC 能力（见 §4 白名单） |
| `allowedHosts` | string[] | 否 | `http.proxy` 的域名 / 本地主机:端口白名单；只能与 `http.proxy` 一同声明（校验规则见 §2.5） |
| `executable` | string | 否 | 可选本地可执行入口：插件目录内相对路径；只允许通过 Host SDK 受控调用 |

> Rust 侧结构见 `src-tauri/src/plugins.rs::PluginManifest`（`serde(rename_all = "camelCase")`）。
> 校验失败时 `PluginView.valid=false`，`errors` 列出全部原因；未知权限 / hostApi 一律拒绝。
> 所有 v1.2 新字段都 `#[serde(default)]`：旧 manifest 不写也合法（`group` 缺省 `extra`、`capabilityScope` 缺省 `sandbox`、`nativeBindings` 缺省空、`keywords` 缺省空）。

### 2.1 `sidebar.group`（v1.2）

`sidebar.group` 是可选字符串，决定插件条目挂载到侧栏的哪个分组。只允许以下五个可分配业务组（`SIDEBAR_GROUPS`，按显示顺序）：

| `sidebar.group` | 侧栏分组 |
|---|---|
| `network` | 网络中心 |
| `media` | 传输与媒体 |
| `files` | 文件与效率 |
| `system` | 系统维护 |
| `extra` | 拓展工具（缺省落点） |

以下两个是宿主保留的**受保护组**（`PROTECTED_SIDEBAR_GROUPS`），插件永远不可声明，也不可新建其他组：

| 受保护组 | 含义 |
|---|---|
| `workspace` | 工作台（宿主常驻） |
| `platform` | 底座与设置（宿主常驻） |

- `sidebar.group` 省略（或整个 `sidebar` 省略）→ 有效分组为 `extra`：`effective_sidebar_group(side) -> &str` 在 `side` 为 `None` 或 `side.group` 为 `None` 时返回 `"extra"`，否则返回 `group.as_deref().unwrap_or("extra")`。
- fail-closed：`sidebar.group` 若为 `workspace` / `platform` → 校验错误包含 `protected sidebar.group: <value>`（如 `protected sidebar.group: workspace`）；其他不在 `SIDEBAR_GROUPS` 的任意值 → `invalid sidebar.group: <value>`（如 `invalid sidebar.group: marketing`）。空字符串同样无效。
- **排序**：宿主侧栏的组顺序固定为 `workspace → network → media → files → system → extra → platform`。每组内先渲染宿主常驻项，再渲染插件项；插件项按 `sidebar.order` 升序（缺省按 `0` 参与排序），`sidebar.order` 相同的按 `id` 字典序（`a < b`）。`sidebar.group` 只能选已有组，不能创建新组。
- 五个业务组均可折叠（折叠状态在 `AppConfig.sidebarCollapsed`，按组 id 存 boolean）；`workspace` / `platform` 常驻不折叠。`extra` 组无插件时不显示。

### 2.2 `capabilityScope` 与 `nativeBindings`（v1.2）

`capabilityScope` 声明插件的能力范围，可选值 `CAPABILITY_SCOPES = ["sandbox", "native"]`；省略时**有效值为 `sandbox`**。

| `capabilityScope` | 含义 |
|---|---|
| `sandbox`（缺省） | 纯 WebView 沙箱：只用 `permissions` / `hostApi` 白名单内的宿主能力，不得声明任何 `nativeBindings` |
| `native` | 允许通过 `nativeBindings` 中声明的宿主持有原生能力（DPAPI、helper、注册表、sidecar 等） |

`nativeBindings` 只能取 `NATIVE_BINDINGS` 白名单中的值（共 10 个）：

| `nativeBinding` | 含义 |
|---|---|
| `dpapi:campus-auth` | 校园网凭据的 DPAPI 加密存储 |
| `helper:network` | 经宿主 helper 执行受控网络操作 |
| `helper:hosts` | 经宿主 helper 读写 Hosts |
| `helper:autostart` | 经宿主 helper 管理开机自启 |
| `registry:startup` | 读写注册表启动项（Run） |
| `sidecar:yt-dlp` | 调用 yt-dlp sidecar |
| `sidecar:ncmdump` | 调用 ncmdump sidecar |
| `sidecar:openlist` | 调用 OpenList sidecar |
| `sidecar:ffmpeg` | 调用 ffmpeg sidecar |
| `sidecar:pandoc` | 调用 pandoc sidecar |

校验矩阵（fail-closed，全部错误累计进 `errors`）：

| `capabilityScope` | `nativeBindings` | 结果 |
|---|---|---|
| 省略（有效 `sandbox`） | 省略 / 空 | 通过，`PluginView.capabilityScope == "sandbox"` |
| 省略 / `sandbox` | 非空 | 错误 `nativeBindings are forbidden for capabilityScope sandbox` |
| `sandbox` | 空 | 通过 |
| `native` | 空 / 省略 | 错误 `capabilityScope native requires non-empty nativeBindings` |
| `native` | 每一项都在白名单、无重复 | 通过 |
| `native` | 有值不在白名单 | 错误 `unknown nativeBinding: <value>` |
| `native` | 同一值重复（至少两次） | 错误 `duplicate nativeBinding: <value>` |
| 其他任意字符串 | — | 错误 `invalid capabilityScope: <value>` |

- 有效 scope = `capability_scope.as_deref().unwrap_or("sandbox")`；`PluginView.capability_scope` 始终是有效值字符串（省略时为 `"sandbox"`，不写 null）。
- `nativeBindings` 只是**声明**；是否放行由 `PluginPolicy` 再判（§5.2）。

### 2.3 `keywords`（v1.2）

可选字符串数组，用于 Ctrl K 命令面板 / 插件搜索的补充关键词；不授予任何能力。省略时为 `None`，`PluginView.keywords` 归一为 `[]`。

`keywords: Some(v)` 时必须同时满足（任一不满足即产生包含 `keywords` 字样的校验错误）：

- 非空数组，且条目数 ≤ 24；
- 每一项 `trim()` 后非空（纯空白条目拒绝）；
- 每一项不含控制字符 / 换行（`\n`、`\r`、`\t` 等）；
- 每一项的 Unicode 字符数 ≤ 32；
- 忽略大小写后不得重复（如 `"Hash"` 与 `"hash"` 冲突）。

`keywords` 省略是合法的（等价于没有补充关键词）。

### 2.4 `sidebar.defaultPinned`（v1.1）

- 可选 boolean，JSON 字段名 `defaultPinned`（camelCase）；省略时按 `false` 处理。
- `true` = 插件安装后默认固定到侧边栏；只是初始值，用户可在插件管理里取消固定（状态保存在 `AppConfig.pluginStates.<id>.pinned`）。

### 2.5 `allowedHosts` 校验规则（v1.1，fail-closed）

- 仅当 `permissions` 含 `http.proxy` 时才允许声明：声明了 `http.proxy` 但 `allowedHosts` 为空 → `allowedHosts is required for http.proxy`；未声明 `http.proxy` 却给了 `allowedHosts` → `allowedHosts must only be declared together with http.proxy`。
- 每个条目必须是 `host` 或 `host:port`：域名（`api.open-meteo.com`）、最左 `*.` 通配子域（`*.open-meteo.com`）、IPv4（`127.0.0.1`）、`localhost`（可带 `:port`）。端口范围 1–65535，如 `127.0.0.1:8080`、`localhost:11434`；IPv6 写作 `[::1]:8080`。
- 拒绝：scheme（`http://`）、路径 `/`、query `?`、fragment `#`、空白 / 控制字符、`@` userinfo、裸 `*`、空条目、非法端口、重复条目。
- 主机名标签只允许 ASCII 字母数字与 `-`，1–63 字符，首尾不得为 `-`，不得出现 `..`；非 `localhost` 至少含一个 `.`。
- 匹配：URL 的 host + port 与白名单条目精确匹配（域名大小写不敏感；`*.open-meteo.com` 只匹配其子域，不匹配 apex `open-meteo.com`；未写端口的条目只匹配协议默认端口）；重定向逐跳重新校验。

## 3. 权限白名单（`permissions`）

| 权限 | 含义 | 约束 |
|---|---|---|
| `fs.read` | 读取用户经文件选择器确认的文件 | 不给目录遍历能力 |
| `fs.write` | 写入用户确认的输出位置 | 只能写用户确认的目录 |
| `clipboard.read` | 用户点击「粘贴」时读取剪贴板文本 | 不后台轮询 |
| `clipboard.write` | 把结果写入系统剪贴板 | 用户操作触发 |
| `network.local` | 同局域网 UDP 发现 / 连接 | 不出公网 |
| `tray.notify` | 发送系统托盘通知 | 需用户可见 |
| `dialog.open` | 打开系统文件选择框 | — |
| `storage.kv` | 插件私有键值存储 | 卸载即清除 |
| `process.exec` | 受控子进程调用 | 单独声明、参数经宿主白名单校验 |
| `theme.tokens` | 读取宿主注入的 CSS 变量 | 纯读取 |
| `overlay.window` | 桌面悬浮窗：创建宿主托管的无边框 overlay 视图 | 不可聚焦、默认点击穿透、禁止屏幕捕获 |
| `input.global_shortcut` | 注册全局快捷键 | 仅插件启用期间生效，停用即注销 |
| `input.monitor` | 订阅全局输入事件回调 | 仅插件启用期间生效，停用自动退订 |
| `clipboard.guard` | 剪贴板守卫：写入敏感文本，到期自动清除并跳过剪贴板历史 | 必须 `sensitive: true`；到期自动清除 |
| `vault.fs` | 插件私有加密保险库：读 / 写 / 导入 / 导出 | 仅本插件 vault 目录；导入导出需用户确认 |
| `http.proxy` | 经宿主代理发起受限 HTTP 请求 | 仅 `allowedHosts` 白名单 host:port；逐跳校验 |

**默认拒绝（deny by default）**：未在 `permissions` 声明或不在上表的能力一律不授权。
安装时逐项展示给用户，确认后写入许可记录；未知权限直接使 manifest 校验失败。

v1.1 的六项新权限全部是 **opt-in**：安装时逐项向用户确认，只有插件启用（enabled）时才激活；插件停用 / 卸载时宿主立即回收全部能力（见 §4）。任何权限都不提供 raw shell / 驱动接口。

## 4. 宿主 IPC SDK（Host IPC SDK）

宿主向 `data-plugin-view` 容器注入统一 CSS 变量（`--c-*` `--ut-*`）与下面的只读全局对象 `window.usefulTool`：

| API | 签名 | 说明 |
|---|---|---|
| `tray.notify` | `tray.notify({ title, body })` | 发送一条系统托盘通知 |
| `dialog.open` | `dialog.open({ filters, multiple })` | 打开系统文件选择对话框 |
| `storage.kv` | `storage.kv.get(key)` / `storage.kv.set(key, value)` | 插件私有键值存储，卸载即清除 |
| `process.exec` | `process.exec(command, args)` | 受控子进程，须单独声明 `process.exec` 权限 |
| `theme.tokens` | `theme.tokens()` | 读取宿主注入的 `--c-*` 变量，浅色 / 深色自动换肤 |

约定：

- 插件页面必须放 `data-plugin-view` 容器；只引用宿主 CSS 变量，**禁止硬编码颜色 / 字体 / 第二套 UI 库**。
- 所有 IPC 调用先 `权限检查 → 参数校验 → 审计日志`；无权限返回 `E_PERMISSION_DENIED`。
- `process.exec` 没有 shell 字符串：只接受 `{ command(相对插件目录/白名单可执行), args[] }`，不经过 `cmd /c`。
- `theme.tokens()` 返回当前主题的 `--c-*` 快照；主题切换时宿主派发 `useful-tool://theme-changed`，插件无需重载页面。
- v1.1 六项新权限的 SDK 命名空间同样挂在 `window.usefulTool` 下，调用前宿主必须已验证对应 permission 且插件处于 enabled 状态。

### 4.1 v1.1 新增权限的 Host IPC SDK 契约

| 权限 | Host API | 契约 |
|---|---|---|
| `overlay.window` | `overlay.open({ width, height, transparent, clickThrough })` → `handle`；`overlay.setClickThrough(handle, bool)`；`overlay.close(handle)` | 宿主托管的无边框悬浮窗（尺寸有上限）。窗口不可聚焦（non-focusable）、不进入任务栏、默认点击穿透（click-through）；不提供任何屏幕捕获 API。插件停用 / 卸载时宿主立刻关闭全部 overlay。 |
| `input.global_shortcut` | `shortcut.register(accelerator, handler)` → `unregister()`；`shortcut.unregister(accelerator)` | 只注册本插件声明的快捷键，accelerator 必须是带修饰键的组合；冲突返回 `E_CONFLICT`；插件停用 / 卸载时全部自动注销。 |
| `input.monitor` | `monitor.subscribe(callback)` → 返回 `unsubscribe()` 函数 | 仅插件启用且已授权时收到事件（`{ type, key, time }` 摘要，不含输入文本）；返回值是取消订阅函数；插件停用 / 卸载（unmount）时宿主自动取消该插件全部订阅。 |
| `clipboard.guard` | `clipboard.guard.write(text, { ttlMs, sensitive: true })`；`clipboard.guard.clear()` | 写入后到期自动清除（若剪贴板仍是本插件写入的内容）；必须标记敏感：设置 `ExcludeClipboardContentFromMonitorProcessing` / `CanIncludeInClipboardHistory=false`，跳过 Windows 剪贴板历史与云同步。`ttlMs` 有上下限。 |
| `vault.fs` | `vault.read(name)` / `vault.write(name, data)` / `vault.import()` / `vault.export(name)` | 只能读写该插件专属的加密 vault 目录（`<dataDir>/vault/<pluginId>/`）；`name` 只接受逻辑文件名，拒绝 `..`、路径分隔符与绝对路径（禁止直接文件路径穿越）；import / export 必须走用户确认的系统文件对话框；数据加密存储。 |
| `http.proxy` | `http.request({ url, method, headers, body, timeoutMs })` → `{ status, headers, body }` | 只允许 http/https URL；URL 的 host + port 必须与 manifest `allowedHosts` 的条目精确匹配（见 §2）。每次重定向逐跳重新校验，指向非白名单 host 的跳转直接拒绝；宿主强制 timeout 与响应体大小上限。 |

### 4.2 v1.1 安全红线

- **默认拒绝（deny by default）**：未在 `permissions` 声明、未在安装时逐项向用户确认的权限一律 `E_PERMISSION_DENIED`；未知权限使 manifest 校验失败。
- **opt-in，仅启用时生效**：权限只在插件 enabled 时激活；插件停用 / 卸载立即卸载全部资源（overlay 关闭、快捷键注销、monitor 订阅取消、剪贴板守卫定时器停止），重新启用须重新检查许可记录。
- **宿主每次调用都校验（host validates every call）**：权限 → 参数 → 审计，任一步失败即拒绝；插件传入的路径、URL、尺寸、回调一律不可信。
- **`http.proxy`**：URL host + port 与 `allowedHosts` 精确匹配（只有 `*.` 通配规则可匹配子域）；每次重定向逐跳重检，禁止跳转非白名单 host；强制 timeout 与响应体大小上限。
- **`overlay.window`**：非聚焦（non-focusable）、默认点击穿透（click-through）、不进入任务栏、禁止屏幕捕获；不能模拟输入。
- **`clipboard.guard`**：敏感写入必须 `sensitive: true`；到期自动清除并标记敏感，跳过剪贴板历史（clipboard history skip）与云同步。
- **`vault.fs`**：每插件独立 vault 目录、加密存储；禁止直接文件路径与 `..` 路径穿越；导入导出必须用户确认对话框。
- **全量审计（all audit logged）**：所有 v1.1 新权限的 IPC 调用写宿主审计日志（插件 id、权限、API、结果、耗时），失败同样记录。
- **没有例外通道**：不存在 raw shell、任意命令、驱动加载 / 内核接口；`process.exec` 仍只按既有受控白名单契约执行，新权限不得绕过。

## 5. 加载、校验、策略与生命周期

### 5.1 扫描、校验与 `PluginView`

1. `plugins::scan_plugins(root)` → `scan_plugins_with_origin(root, PluginOrigin::Builtin)`（向后兼容，等同内置扫描）。
2. `plugins::scan_plugins_with_origin(root, origin)`：读 `root` 下每个子目录的 `manifest.json` → `serde_json` → `validate_manifest`（id / semver / entry 存在 / 权限白名单 / hostApi 白名单 / `allowedHosts` 配套与格式 / `sidebar.group` / `capabilityScope` / `nativeBindings` / `keywords` / 路径逃逸）。成功行与解析失败行的 `origin` **都**取调用方传入的 `origin`。
3. `plugins::scan_plugins_with_policy(root, origin, policy)`：对 `scan_plugins_with_origin` 的每一行执行 `apply_policy(policy, plugin)`。
4. `plugins::plugins_list(root)` 保持原行为：`default_plugins_root()` 的 builtin 扫描（`scan_plugins`）；`plugins::plugin_validate_json(raw)` 解析 manifest JSON。
5. `valid=false` 的插件禁用且不可打开；`errors` 显示原因。`policy_blocked=true` 的插件同样被策略拦截（`policy_errors` 给出原因），两类状态相互独立：`valid` 只看 manifest 校验，`policyBlocked` 只看策略判定。

```rust
pub fn scan_plugins(root: &Path) -> Vec<PluginView>;                       // = Builtin
pub fn scan_plugins_with_origin(root: &Path, origin: PluginOrigin) -> Vec<PluginView>;
pub fn scan_plugins_with_policy(root: &Path, origin: PluginOrigin, policy: &dyn PluginPolicy) -> Vec<PluginView>;
pub fn local_plugins_root() -> PathBuf;
```

`PluginView`（全部 `serde(rename_all = "camelCase")`）：

| 字段（JSON） | 类型 | 说明 |
|---|---|---|
| `id` / `name` / `version` / `description` / `entry` | string | 来自 manifest |
| `permissions` / `hostApi` / `allowedHosts` | string[] | 来自 manifest；`hostApi` 的 JSON 名为 camelCase |
| `sidebar` | object \| null | `PluginSidebar`（含 `group`） |
| `enabled` | boolean | 默认 true；`valid=false` 时 false |
| `valid` | boolean | manifest 校验是否通过 |
| `errors` | string[] | manifest 校验错误 |
| `dir` | string | 物理目录 |
| `origin` | `"builtin"` \| `"local"` | **硬物理目录元数据**：扫描器按来源根目录赋，绝不从 manifest 读（§5.2） |
| `capabilityScope` | string | 有效值；省略 manifest 字段时恒为 `"sandbox"` |
| `nativeBindings` | string[] | 来自 manifest，缺省 `[]` |
| `keywords` | string[] | 来自 manifest，`None` 归一为 `[]` |
| `policyBlocked` | boolean | `apply_policy` 后 = `!decision.allowed`（扫描默认 false） |
| `policyErrors` | string[] | `apply_policy` 后 = `decision.errors`（扫描默认 `[]`） |

扫描成功行的新字段：`capability_scope` = 有效字符串、`native_bindings` / `keywords` 来自 manifest（`keywords.unwrap_or_default()`）、`policy_blocked=false`、`policy_errors=[]`。解析失败行也填默认：`capability_scope="sandbox"`、`native_bindings=[]`、`keywords=[]`、`policy_blocked=false`、`policy_errors=[]`，且 `origin` 同样有值。

### 5.2 `PluginOrigin` 与 `PluginPolicy`（v1.2）

```rust
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PluginOrigin { Builtin, Local }        // as_str() → "builtin" / "local"

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct PolicyDecision { pub allowed: bool, pub errors: Vec<String> }

pub trait PluginPolicy: Send + Sync {
    fn name(&self) -> &'static str;
    fn evaluate(&self, plugin: &PluginView) -> PolicyDecision;
}
pub struct PermissivePersonalPolicy;
pub struct StrictSandboxPolicy;
pub fn policy_for_mode(mode: &str) -> Box<dyn PluginPolicy>;
pub fn apply_policy(policy: &dyn PluginPolicy, plugin: &mut PluginView);
```

**`origin` 是硬物理目录元数据（hard physical directory metadata），绝不从 manifest 读取、也绝不信任 manifest 内容**：manifest 没有 `origin` 字段；只有 `scan_plugins_with_origin(root, origin)` 的调用方（内置根 = `PluginOrigin::Builtin`，本地根 = `PluginOrigin::Local`）能决定它，且成功行和 parse-error 行都会带上。

| 策略 | `policy_for_mode` 输入 | builtin + native | local + sandbox | local + native / 有 nativeBindings |
|---|---|---:|---:|---:|
| `PermissivePersonalPolicy` | `"permissive"`（默认）或任意未知值 | allowed | allowed | allowed |
| `StrictSandboxPolicy` | `"strict"` | allowed | allowed | **blocked**：`allowed=false`，`errors` 非空并含 `StrictSandboxPolicy` |

- `PermissivePersonalPolicy`：对每个插件（builtin / local 均可）返回 `PolicyDecision { allowed: true, errors: vec![] }`，无论是否声明 native。
- `StrictSandboxPolicy`：当 `origin == Local` 且（`capability_scope == "native"` 或 `!native_bindings.is_empty()`）时返回 `allowed=false` 且 `errors` 为非空明确字符串（含 `StrictSandboxPolicy`）；`origin == Builtin` 的 native 插件允许，`origin == Local` 的 sandbox 插件允许。
- `policy_for_mode(mode)`：`"strict"` → `StrictSandboxPolicy`；`"permissive"` 及其它任意值 → `PermissivePersonalPolicy`。**信任模式默认 permissive**：`AppConfig.pluginTrustMode` 缺省 `"permissive"`，仅 `"strict"` 为严格隔离；非法值 normalize 回 `"permissive"`。
- `apply_policy(policy, plugin)`：`plugin.policy_errors = decision.errors`、`plugin.policy_blocked = !decision.allowed`，不得静默忽略判定。
- 策略只影响 `policyBlocked` / `policyErrors`，不改 `valid` / `errors`；UI 与执行侧均须同时要求 `valid && !policyBlocked`。

## 6. 官方内置插件（`plugins-builtin/`，共 11 个）

Phase 1.6 的导航是「**5 个业务核心 + 4 个平台底座**」常驻 + 11 个内置插件动态挂载：

- **5 个业务核心**（宿主常驻，不走插件）：工作台（`workspace`）、系统代理（`network`）、下载器（`media`）、剪贴板（`files`）、内存清理（`system`）。
- **4 个平台底座**（`platform`）：插件中心、组件管理、日志中心、全局设置。
- 其余 8 个原业务页面与 3 个原示范插件全部由 `plugins-builtin/<name>/manifest.json` 的 `sidebar.group` 动态挂入五个可分配业务组：网络中心（`network`）2 个、传输与媒体（`media`）2 个、文件与效率（`files`）3 个、系统维护（`system`）1 个、拓展工具（`extra`）3 个。

### 6.1 内置插件布局表（id / group / order / scope / bindings / keywords）

| 目录 | id | name | group | order | capabilityScope | nativeBindings | keywords |
|---|---|---|---:|---|---|---|---|
| `campus-auth` | `useful.campus-auth` | 校园网认证 | `network` | 10 | `native` | `dpapi:campus-auth`, `helper:network` | drcom、校园网、自动登录、心跳、认证、campus |
| `network-tools` | `useful.network-tools` | 网络工具 | `network` | 20 | `native` | `helper:network`, `helper:hosts` | 端口、hosts、dns、winsock、网络修复、网络工具、network |
| `video-downloader` | `useful.video-downloader` | 网页视频 | `media` | 10 | `native` | `sidecar:yt-dlp` | yt-dlp、视频下载、网页视频、bilibili、字幕、video |
| `ncm-unlock` | `useful.ncm-unlock` | 音乐解锁 | `media` | 20 | `native` | `sidecar:ncmdump` | ncmdump、ncm、网易云、音乐解锁、音乐、ncm-unlock |
| `cloud-drive` | `useful.cloud-drive` | 多网盘 | `files` | 10 | `native` | `sidecar:openlist` | openlist、webdav、网盘、云盘、挂载、cloud |
| `file-converter` | `useful.file-converter` | 格式转换 | `files` | 20 | `native` | `sidecar:ffmpeg`, `sidecar:pandoc` | ffmpeg、pandoc、格式转换、转码、音视频、converter |
| `bookmarks` | `useful.bookmarks` | 书签管理 | `files` | 30 | `sandbox` | — | 书签、死链、重复、chrome、edge、firefox、bookmark |
| `startup-manager` | `useful.startup-manager` | 开机自启 | `system` | 10 | `native` | `registry:startup`, `helper:autostart` | 启动项、注册表、开机、自启、startup |
| `hash-check` | `useful.hash-check` | 文件哈希校验 | `extra` | 10 | `sandbox` | — | 哈希、md5、sha1、sha256、校验、hash |
| `lan-share` | `useful.lan-share` | 局域网文件互传 | `extra` | 20 | `sandbox` | — | 局域网、文件互传、局域网传输、lan、send |
| `qr-kit` | `useful.qr-kit` | 二维码工具 | `extra` | 30 | `sandbox` | — | 二维码、qrcode、qr、扫码、生成 |

`bookmarks` 是唯一显式写 `"capabilityScope": "sandbox"` 且**没有** `nativeBindings` 属性的新插件（其余 sandbox 插件缺省即 sandbox，也都不写 `nativeBindings`）。

### 6.2 内置插件权限 / hostApi

| 目录 | permissions | hostApi | sidebar.defaultPinned |
|---|---|---|---:|
| `campus-auth` | `network.local`, `storage.kv` | `theme.tokens`, `tray.notify` | `true` |
| `network-tools` | `network.local`, `storage.kv` | `theme.tokens` | `true` |
| `video-downloader` | `fs.write`, `process.exec` | `theme.tokens` | `true` |
| `ncm-unlock` | `fs.read`, `fs.write`, `process.exec` | `theme.tokens` | `true` |
| `cloud-drive` | `fs.read`, `fs.write`, `network.local` | `theme.tokens` | `true` |
| `file-converter` | `fs.read`, `fs.write`, `process.exec` | `theme.tokens` | `true` |
| `bookmarks` | `fs.read`, `storage.kv` | `theme.tokens` | `true` |
| `startup-manager` | `storage.kv` | `theme.tokens` | `true` |
| `hash-check` | `fs.read`, `clipboard.write` | `theme.tokens` | `true` |
| `lan-share` | `network.local`, `fs.write` | `theme.tokens`, `tray.notify` | `true` |
| `qr-kit` | `clipboard.read`, `fs.write` | `theme.tokens` | `true` |

- 11 个内置插件 `version` 均为该 manifest 的当前版本（新 8 个为 `1.0.0`，`hash-check` `1.2.0`、`lan-share` `1.0.3`、`qr-kit` `1.1.0`），`defaultPinned` 均为 `true`（安装后默认固定在侧边栏）。
- 完整示例见 [`plugins-builtin/hash-check/manifest.json`](../plugins-builtin/hash-check/manifest.json) 与 [`plugins-builtin/campus-auth/manifest.json`](../plugins-builtin/campus-auth/manifest.json)。

## 7. 安全与合规

- 插件是**本地用户明确安装**的代码：不自动下载、不静默更新；安装包必须带 `manifest.json` 的 `sha256` 校验记录（Phase 2 实现）。
- 插件视图与宿主共享同一个 WebView，所有能力经 Host SDK 代理；不给插件直接 Node/FS/Tauri 全局对象。
- 插件不能声明 `admin`/`helper` 级权限；提权操作只经宿主 `helper_client` 的固定白名单，插件不可直接调用。
- v1.1 六项新权限同为高风险能力：安装时逐项明示并确认；宿主按 §4.2 的专项红线逐调用校验并审计。
- v1.2 `capabilityScope: "native"` 只是声明所需原生能力的门槛，不绕过 `permissions` / `hostApi` 白名单；`nativeBindings` 必须命中 `NATIVE_BINDINGS` 固定白名单（未知一律 fail-closed）。
- v1.2 `origin` 是扫描器物理目录元数据，不接受 manifest 自报；`StrictSandboxPolicy` 只允许内置插件用 native，本地插件申请 native 即 `policyBlocked`。默认信任模式 `permissive` 面向个人自用，允许本地插件声明 native；公开分享场景请切 `strict`。
- 文档与样例遵循 `DESIGN.md` 的 DESIGN Tokens（见 `docs/DESIGN_COMPLIANCE.md`）。

## 8. 变更记录

- **v1.2（Phase 1.6）**：新增 `sidebar.group`（`SIDEBAR_GROUPS` 五组 + `PROTECTED_SIDEBAR_GROUPS` 两组）、`capabilityScope` / `nativeBindings`（`CAPABILITY_SCOPES`、`NATIVE_BINDINGS` 十项）、`keywords` 校验、`PluginOrigin` / `PluginPolicy` / `policy_for_mode` / `apply_policy`、`scan_plugins_with_origin` / `scan_plugins_with_policy` / `local_plugins_root`；内置插件 3 → 11。
- **v1.1（Phase 1.5）**：新增六项权限、`sidebar.defaultPinned`、`allowedHosts`、六项新权限的 SDK 契约与安全红线。
- **v1.0（Phase 1）**：初版 manifest 校验与 3 个示范插件。
