# Useful Tool 插件规范 v1.1（Phase 1.5）

> 状态：Phase 1.5 已实现 `plugins::scan_plugins` / `plugins::plugin_validate_json`（`src-tauri/src/plugins.rs`）。
> 适用：`plugins-builtin/` 三个官方示范插件 + 用户本地插件。
> 核心原则：**扩展不割裂** —— 插件不是另一个应用，必须继承宿主同一套 DESIGN.md Token、组件与交互。
> v1.1 变更：新增六项权限（§3）、`sidebar.defaultPinned` 与 `allowedHosts` 字段（§2）、六项新权限的 Host IPC SDK 契约与安全红线（§4）。

## 1. 目录约定

```
plugins-builtin/<目录名>/
├─ manifest.json     # 必需；本文件定义的插件清单
├─ ui/index.html      # manifest.entry 指向的入口视图
└─ icon.svg           # manifest.icon 可选
```

- 官方示范包放仓库根 `plugins-builtin/`，随仓库分发。
- 用户本地插件安装到 `<dataDir>/plugins/<id>/`（`dataDir` 见 `app_state::AppSnapshot.data_dir`）。
- 一个插件一个独立目录，目录名建议用 `id` 的最后一段（`hash-check` 等，非强制）。
- `entry` 只能是插件目录内的相对路径，禁止 `..`、盘符和绝对路径。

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
| `sidebar` | object | 否 | 侧边栏入口：`{ "label": "...", "icon": "fingerprint", "order": 10, "defaultPinned": true }`；`defaultPinned`（可选 boolean）表示安装后是否默认固定到侧边栏，缺省 `false` |
| `permissions` | string[] | 是 | 最小权限声明（见 §3 白名单） |
| `hostApi` | string[] | 否 | 用到的宿主 IPC 能力（见 §4 白名单） |
| `allowedHosts` | string[] | 否 | `http.proxy` 的域名 / 本地主机:端口白名单；只能与 `http.proxy` 一同声明（校验规则见下） |
| `executable` | string | 否 | 可选本地可执行入口：插件目录内相对路径；只允许通过 Host SDK 受控调用 |

> Rust 侧结构见 `src-tauri/src/plugins.rs::PluginManifest`（`serde(rename_all = "camelCase")`）。
> 校验失败时 `PluginView.valid=false`，`errors` 列出全部原因；未知权限 / hostApi 一律拒绝。

**`sidebar.defaultPinned`（v1.1）**

- 可选 boolean，JSON 字段名 `defaultPinned`（camelCase）；省略时按 `false` 处理。
- `true` = 插件安装后默认固定到侧边栏；只是初始值，用户可在插件管理里取消固定（状态保存在 `AppConfig.pluginStates.<id>.pinned`）。

**`allowedHosts` 校验规则（v1.1，fail-closed）**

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

## 5. 加载、校验与生命周期

1. 插件中心 `plugins_list` 调 `plugins::scan_plugins(default_plugins_root())`：读 `manifest.json` → `serde_json` → `validate_manifest`（id / semver / entry 存在 / 权限白名单 / hostApi 白名单 / `allowedHosts` 配套与格式 / 路径逃逸）。
2. `valid=false` 的插件禁用且不可打开；`errors` 显示原因。
3. 启用 / 停用只改许可状态；停用或卸载时宿主立即注销该插件 v1.1 的全部能力资源（overlay 关闭、快捷键注销、输入订阅取消、剪贴板守卫定时器停止）。卸载清除 `storage.kv` 与下载缓存。
4. Phase 1.5 只落契约与 manifest 校验；`window.usefulTool` 的 IPC 真实绑定后续实现（当前提供 `plugins_list`、`plugin_validate_json` 两个 Tauri command）。

## 6. 官方示范插件（`plugins-builtin/` 三个真实 manifest）

| 目录 | id | name | version | permissions | hostApi | sidebar.defaultPinned |
|---|---|---|---|---|---|---|
| `hash-check` | `useful.hash-check` | 文件哈希校验 | 1.2.0 | `fs.read`, `clipboard.write` | `theme.tokens` | `true` |
| `lan-share` | `useful.lan-share` | 局域网文件互传 | 1.0.3 | `network.local`, `fs.write` | `theme.tokens`, `tray.notify` | `true` |
| `qr-kit` | `useful.qr-kit` | 二维码工具 | 1.1.0 | `clipboard.read`, `fs.write` | `theme.tokens` | `true` |

三个官方示范插件的 `sidebar.defaultPinned` 均为 `true`（安装后默认固定在侧边栏）。
完整示例见 [`plugins-builtin/hash-check/manifest.json`](../plugins-builtin/hash-check/manifest.json)。

## 7. 安全与合规

- 插件是**本地用户明确安装**的代码：不自动下载、不静默更新；安装包必须带 `manifest.json` 的 `sha256` 校验记录（Phase 2 实现）。
- 插件视图与宿主共享同一个 WebView，所有能力经 Host SDK 代理；不给插件直接 Node/FS/Tauri 全局对象。
- 插件不能声明 `admin`/`helper` 级权限；提权操作只经宿主 `helper_client` 的固定白名单，插件不可直接调用。
- v1.1 六项新权限同为高风险能力：安装时逐项明示并确认；宿主按 §4.2 的专项红线逐调用校验并审计。
- 文档与样例遵循 `DESIGN.md` 的 DESIGN Tokens（见 `docs/DESIGN_COMPLIANCE.md`）。
