# Useful Tool 插件规范 v1.4（Phase 1.8）

> 状态：Phase 1.8 在 v1.3 工作台卡片协议之上新增声明式动态托盘菜单 `trayItems[]`（`src-tauri/src/plugins.rs::validate_tray_items` + `src-tauri/src/tray.rs` 三段式菜单）与进阶插件底座白名单。`dashboardWidgets` 校验（`src-tauri/src/plugins.rs::validate_dashboard_widgets`）与工作台卡片接口契约（`src/lib/widget-sdk.ts`）继续有效。
> 适用：`plugins-builtin/` 十一个官方内置插件 + 用户本地插件。
> 核心原则：**扩展不割裂** —— 插件不是另一个应用，必须继承宿主同一套 DESIGN.md Token、组件与交互。
> v1.4 变更：新增 `trayItems[]`（§2.7）与「动态托盘菜单声明规范」（§3A）：`TrayItemSpec` / `tray_item_global_key` / `TRAY_ITEM_KINDS`；新增 `system.wallpaper` 权限（§4）与 `mail:imap-smtp` / `sidecar:translucenttb` 原生绑定（§2.2）；组件管理登记 TranslucentTB 可选扩展（§10）。
> v1.3 变更：新增 `dashboardWidgets[]`（§2.6）与「工作台卡片与接口同步设计规范（Co-Design Mandate）」（§3）：`DashboardWidgetSpec` / `widget_global_key` / `DASHBOARD_WIDGET_SURFACES` / `DASHBOARD_WIDGET_SIZES` / `DASHBOARD_REFRESH_MODES`；11 个内置插件各配 1 张工作台卡片（§3.6）。
> v1.2 变更：新增 `sidebar.group` 分组（§2.1）、`capabilityScope` / `nativeBindings` 能力范围（§2.2）、`keywords`（§2.3）、`PluginOrigin` 与 `PluginPolicy` 信任策略（§6.2）；内置插件由 3 个扩为 11 个（§7）。
> v1.1 变更：新增六项权限（§4）、`sidebar.defaultPinned` 与 `allowedHosts` 字段（§2）、六项新权限的 Host IPC SDK 契约与安全红线（§5）。
> v1.5 / Phase 2D-1.2 变更：新增 `window.usefulTool.ui.toast` 标准应用内轻提示；建立全插件通知规范（§5.3），禁止插件自绘悬浮 Toast / `window.alert` / `window.confirm`。

## 1. 目录约定

```
plugins-builtin/<目录名>/
├─ manifest.json     # 必需；本文件定义的插件清单
├─ ui/index.html      # manifest.entry 指向的入口视图
├─ widgets/<widgetId>.html  # v1.3 工作台卡片视图（dashboardWidgets[].entry 指向）
└─ icon.svg           # manifest.icon 可选
```

- 官方内置包放仓库根 `plugins-builtin/`，随仓库分发，`origin = builtin`。
- 用户本地插件安装到 `<dataDir>/plugins/<id>/`，`origin = local`（`dataDir` 见 `app_state::AppSnapshot.data_dir`）。`plugins::local_plugins_root()` 返回 `USEFUL_TOOL_PLUGINS_LOCAL_DIR`（若设置）或 `app_state::default_data_dir().join("plugins")`。
- 一个插件一个独立目录，目录名建议用 `id` 的最后一段（`campus-auth`、`hash-check` 等，非强制）。
- `entry` 只能是插件目录内的相对路径，禁止 `..`、盘符和绝对路径。
- `origin` 是扫描器按物理来源根目录（`plugins-builtin/` vs `<dataDir>/plugins`）赋的硬元数据，**绝不从 manifest 读取**（§6.2）。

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
| `permissions` | string[] | 是 | 最小权限声明（见 §4 白名单） |
| `hostApi` | string[] | 否 | 用到的宿主 IPC 能力（见 §5 白名单） |
| `allowedHosts` | string[] | 否 | `http.proxy` 的域名 / 本地主机:端口白名单；只能与 `http.proxy` 一同声明（校验规则见 §2.5） |
| `executable` | string | 否 | 可选本地可执行入口：插件目录内相对路径；只允许通过 Host SDK 受控调用 |
| `dashboardWidgets` | DashboardWidgetSpec[] | 是（v1.3） | 工作台卡片声明：任何 `entry` 非空的 manifest 必须 1–2 项（0 项或 >2 项 → `dashboardWidgets must contain 1..=2 item(s)`）；每项字段约束见 §3.2 |
| `trayItems` | TrayItemSpec[] | 否（v1.4） | 声明式动态托盘菜单项：可选，单插件最多 **2** 项（超过直接判为无效 manifest）；字段与校验见 §2.7 |

> Rust 侧结构见 `src-tauri/src/plugins.rs::PluginManifest`（`serde(rename_all = "camelCase")`）。
> 校验失败时 `PluginView.valid=false`，`errors` 列出全部原因；未知权限 / hostApi 一律拒绝。
> 所有 v1.2 新字段都 `#[serde(default)]`：旧 manifest 不写也合法（`group` 缺省 `extra`、`capabilityScope` 缺省 `sandbox`、`nativeBindings` 缺省空、`keywords` 缺省空）。
> v1.3 的 `dashboardWidgets` 同样 `#[serde(default)]`（缺省 `[]`），但 `entry` 非空的 manifest 必须声明 1–2 项，否则校验失败（§3）。
> v1.4 的 `trayItems` 同样 `#[serde(default)]`（缺省 `[]`，最多 2 项）；不声明不占托盘菜单，不强制。`PluginView.tray_items` 同步返回（解析失败行 `[]`）。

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

`nativeBindings` 只能取 `NATIVE_BINDINGS` 白名单中的值（共 12 个）：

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
| `mail:imap-smtp` | v1.4：受控 IMAP/SMTP 与本地 SQLite 同步绑定（纯 Rust 多邮箱聚合插件；配合既有 `vault.fs`、`tray.notify`、`clipboard.guard`） |
| `sidecar:translucenttb` | v1.4：TranslucentTB 透明任务栏独立进程托管（GPL-3.0 隔离、普通权限、`settings.json` 热更新、默认关闭其自带托盘图标由 Useful Tool 统一接管） |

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
- `nativeBindings` 只是**声明**；是否放行由 `PluginPolicy` 再判（§6.2）。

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

### 2.6 `dashboardWidgets`（v1.3）

`dashboardWidgets` 是 v1.3 新增的 manifest 顶层字段，类型 `DashboardWidgetSpec[]`（serde `camelCase`，`#[serde(default)]`）。任何 `entry` 非空的 manifest 必须声明 **1–2 项**；0 项或 >2 项 → `dashboardWidgets must contain 1..=2 item(s)`。字段约束、运行时 `PluginWidgetContract<TState>`、`window.usefulTool.widget` SDK、低占用 suspend 契约与 11 个内置插件卡片表见 §3。Rust 侧对应 `DashboardWidgetSpec` 与 `PluginView.dashboard_widgets`（`#[serde(default)]`）。

### 2.7 `trayItems`（v1.4，声明式动态托盘菜单）

`trayItems` 是 v1.4 新增的 manifest 顶层可选字段，类型 `TrayItemSpec[]`（serde `camelCase`，`#[serde(default)]`）。**单插件最多声明 2 项**：0 项合法（不占托盘菜单），超过 2 项直接判为无效 manifest（`trayItems must contain at most 2 item(s)`）。同插件内 `id` 不得重名；全局键 `<pluginId>:<trayItemId>` = `tray_item_global_key(plugin_id, item_id)` / `TrayItemSpec::global_key(plugin_id)`，与 `AppConfig.trayMenu.hidden/order` 同值。

| 字段 | 类型 | 必填 | 约束 |
|---|---|---|---|
| `id` | string | 是 | 非空，只能 `a-z` / `0-9` / `-`；同插件唯一（重复 → `duplicate trayItems id: <id>`） |
| `label` | string | 是 | 托盘菜单显示文本；`trim()` 非空，Unicode 字符数 ≤ 32（超出 → `trayItems[i].label is longer than 32 characters`） |
| `kind` | string | 是 | 严格枚举 `TRAY_ITEM_KINDS = ["status", "toggle", "action"]`：`status` 状态展示（只读或点击跳页）；`toggle` 带勾选开关；`action` 一键触发动作。非法值 → `invalid trayItems kind: <value>` |
| `actionId` | string? | 条件必填 | `kind == "toggle"` 或 `"action"` 时必填（缺省 → `trayItems actionId is required for kind toggle/action`），且只能 `a-z0-9-`；`status` 可省略。任何已提供的 `actionId` 都校验格式。点击后由宿主统一审计与 `useful-tool://tray-plugin-action` 事件派发。 |
| `defaultVisible` | boolean? | 否 | 安装启用后是否默认进入托盘菜单，**缺省 `true`**；用户可在 `AppConfig.trayMenu.hidden` 中另行隐藏 |
| `order` | number? | 否 | 排序权重（小在前，缺省按 1000 参与排序）；用户 `AppConfig.trayMenu.order` 可覆盖 |

全部约束 fail-closed 累计进 `PluginView.errors`，Rust 侧对应 `TrayItemSpec` / `PluginView.tray_items`（解析失败行 `[]`）。`serde(default)` 使旧 manifest 无需修改；`default_visible: Option<bool>` 缺省由 `unwrap_or(true)` 归一。

## 3. 工作台卡片与接口同步设计规范（Co-Design Mandate）

> Phase 1.7 起，工作台（Bento Dashboard）是插件的第一展示面。**插件与宿主是同一份设计的两个面：有前端入口的插件，必须在同一次交付里把工作台卡片一起设计好**，不能只做 `ui/index.html` 主页面。

### 3.1 强制交付（Co-Design Mandate）

**任何带有前端 `entry` 的插件必须同时交付以下三项，缺一即视为不完整插件（manifest 校验 fail-closed）：**

1. **`dashboardWidgets` 1–2 项**：在 `manifest.json` 顶层声明 1–2 个 `DashboardWidgetSpec`。如果不是“默认就要占工作台”的卡片，`defaultVisible` 必须为 `false`（不默认占用工作台）；`defaultVisible: true` 只留给核心入口（内置插件只有校园网认证、书签管理为 `true`）。
2. **覆盖 `supportedSizes` 全部尺寸的响应式视图**：`entry` 指向的卡片 HTML 必须对 `supportedSizes` 中每一个尺寸都有可用布局，`defaultSize` 是首次放置尺寸。不能声明做不到的尺寸，也不得漏掉已适配的尺寸（`supportedSizes` 必须非空、无重复，且 `defaultSize ∈ supportedSizes`）。
3. **宿主契约快照 + 动作**：按 `src/lib/widget-sdk.ts` 的 `PluginWidgetContract<TState>` 实现 `getSnapshot(ctx)` 与 `onAction(actionId, payload?)`；可选的 `onResize(size)` / `onVisibilityChange(active)` 也要按语义实现。所有可点击微交互必须先在 `actions` 白名单里登记。

「接口同步」的底线：`manifest.json` 的 `dashboardWidgets`、`src/lib/app-config.ts` 的 `DashboardWidgetSpec`、`src/lib/widget-sdk.ts` 的类型三者必须同版本同步修改；改名或增删 action 时一起改，不允许 manifest 声明 `actions: []` 却在页面里偷偷 `invokeAction`。

### 3.2 `dashboardWidgets[]` 字段约束（`DashboardWidgetSpec`，serde `camelCase`）

| 字段 | 类型 | 约束 |
|---|---|---|
| `id` | string | 必填；非空，只能 `a-z` / `0-9` / `-`；同一插件内唯一（重复 → `duplicate dashboardWidgets id: <id>`）。全局 key = `<pluginId>:<widgetId>`：`widget_global_key(plugin_id, widget_id)` / `DashboardWidgetSpec::global_key(plugin_id)`，与 `DashboardCardLayout.key` 同值（如 `useful.campus-auth:campus-auth`）。 |
| `title` | string | 必填，`trim()` 后非空（卡片标题） |
| `description` | string | 必填，`trim()` 后非空（卡片副标题 / 无障碍描述） |
| `entry` | string | 必填，插件目录内安全相对路径：无 `..` 段、无绝对路径、无盘符（`widget.entry must be a safe relative path without traversal`），指向 `widgets/<widgetId>.html` 的卡片视图文件。 |
| `surface` | string | 必填，只能是 `DASHBOARD_WIDGET_SURFACES = ["control", "telemetry", "content"]`（否则 `invalid dashboardWidgets surface: <value>`）。**surface 由宿主统一映射材质，插件不得自定义颜色 / 皮肤**：`control` → 暖米实底控制型微控制台；`telemetry` → 暖炭黑高对比数据遥测卡；`content` → 画布底极简细描边内容卡。 |
| `supportedSizes` | string[] | 必填，非空（`supportedSizes must be non-empty`）；每项必须是 `DASHBOARD_WIDGET_SIZES = ["1x1", "2x1", "1x2", "2x2", "4x1"]` 之一（`invalid dashboardWidget size: <value>`），不得重复（`duplicate supportedSizes: <value>`）；必须覆盖该卡片实际适配的全部尺寸。 |
| `defaultSize` | string | 必填，必须是 `DASHBOARD_WIDGET_SIZES` 之一且属于 `supportedSizes`（否则 `defaultSize must be in supportedSizes`） |
| `defaultVisible` | boolean | 必填 boolean；默认工作台是否放这张卡。非默认卡片必须 `false`。 |
| `order` | number? | 可选整数；卡片库中的排序（内置插件用 10–110，步长 10） |
| `refreshMode` | string | 必填，只能是 `DASHBOARD_REFRESH_MODES = ["push", "poll", "manual"]`（否则 `invalid dashboardWidgets refreshMode: <value>`）：`push` 由插件 `emitState` 主动推；`poll` 由宿主按周期取 `getSnapshot`；`manual` 只在挂载 / 可见 / 用户操作时刷新。 |
| `refreshIntervalMs` | number? | `refreshMode == "poll"` 时必须提供且 `>= 2000`，否则 `refreshIntervalMs must be >= 2000 when refreshMode is poll`；非 poll 可选（若提供也不得 < 2000） |
| `actions` | string[] | 必填，可为空数组（表示无微交互）；每项非空且只能 `a-z` / `0-9` / `-`（`invalid dashboardWidget action: <value>`），不得重复（`duplicate dashboardWidget action: <value>`）。这是宿主唯一认可的动作白名单。 |

补充：顶层 `dashboardWidgets` 长度必须 `1..=2`（`dashboardWidgets must contain 1..=2 item(s)`），对所有 `entry` 非空的 manifest 强制。`DashboardWidgetSpec` 的 `Default` 全空：`id` / `title` / `description` / `entry` / `surface` / `supportedSizes` / `defaultSize` / `refreshMode` / `actions` 为空、`defaultVisible=false`、`order=None`、`refreshIntervalMs=None`。所有枚举值**精确匹配、区分大小写**，fail-closed 累计进 `PluginView.errors`。

### 3.3 运行时卡片接口 `PluginWidgetContract<TState>`

`src/lib/widget-sdk.ts` 定义了每个工作台卡片必须实现的接口：

```ts
export interface WidgetSnapshotContext {
  key: string; pluginId: string; widgetId: string;
  size: DashboardWidgetSize; visible: boolean;
}

export interface PluginWidgetContract<TState = unknown> {
  getSnapshot(ctx: WidgetSnapshotContext): TState | Promise<TState>
  onAction(actionId: string, payload?: unknown): unknown | Promise<unknown>
  onResize?(size: DashboardWidgetSize): void
  onVisibilityChange?(active: boolean): void
}
```

- `getSnapshot(ctx)`：返回最新快照；宿主在挂载、可见性变化、手动刷新和每次 poll 时调用。`ctx` 带 `key` / `pluginId` / `widgetId` / `size` / `visible`。
- `onAction(actionId, payload?)`：宿主**先**按该卡片 `actions` 白名单校验并写审计日志（pluginId、widgetId、actionId、结果、耗时）**后**才交给它；不在白名单的 action 一律拒绝，不得执行。页面侧只能经 `window.usefulTool.widget.invokeAction` 调宿主，不能绕过。
- `onResize?(size)`：卡片从 `supportedSizes` 中任一尺寸吸附 / 切换时被调用；用它切换响应式布局，不能假设只有 `defaultSize`。
- `onVisibilityChange?(active)`：`active=false` 即宿主发出 **suspend**（见 §3.5）；`active=true` 时恢复并在必要时重新 `getSnapshot`。

### 3.4 宿主 SDK：`window.usefulTool.widget`

| 方法 | 签名 | 说明 |
|---|---|---|
| `emitState` | `emitState(state: unknown): void` | 把最新状态推给卡片外框（`useful-tool://widget-state`） |
| `invokeAction` | `invokeAction(actionId: string, payload?: unknown): unknown \| Promise<unknown>` | 请求宿主执行动作；宿主先校验 `actions` 白名单 + 审计日志，再调 `onAction` |
| `navigateToPlugin` | `navigateToPlugin(): void` | 跳到该插件完整页面（「打开插件」） |
| `getSize` | `getSize(): DashboardWidgetSize` | 当前卡片尺寸 |
| `onSizeChange` | `onSizeChange(listener: (size: DashboardWidgetSize) => void): () => void` | 订阅尺寸变化，返回取消订阅函数 |

`widget-sdk.ts` 还导出 `defineWidgetContract<TState>()`、`isWidgetSize()`、`WIDGET_SURFACE_META` 与 `installUsefulToolWidgetSdk()`（宿主安装 `window.usefulTool.widget`，幂等）。卡片必须使用 `data-dashboard-widget` 容器并读取宿主 CSS 变量（`--c-*`），不得硬编码颜色 / 字体 / 第二套 UI 库。工作台只是插件的「另一个视图」，`window.usefulTool` 的其余命名空间照常可用（§5），权限同样按 `permissions` / `hostApi` 校验。

### 3.5 低占用与挂起（suspend）

**低占用是硬要求，不是优化项。** 以下任一情况，宿主向卡片发送 suspend（调用 `onVisibilityChange(false)`）：

- 卡片从工作台画布上被移除 / 隐藏（`visible=false` / 被卸载）；
- 该插件被禁用（`enabled=false`）；
- 主窗口最小化到系统托盘（最小化 ≠ 退出）。

收到 suspend 后，卡片**必须立即停止轮询（`poll` / `setInterval`）、停止高频动画（`requestAnimationFrame` / CSS 无限动画）、注销订阅**，不得在后台继续耗电占 CPU。重新可见时宿主调用 `onVisibilityChange(true)`，卡片才可恢复刷新并重新 `getSnapshot(ctx)`。`refreshMode: "poll"` 的 `refreshIntervalMs` 是活跃期节奏（≥ 2000ms），不得在 suspend 状态空转；宿主也有权在 suspend 时停止对 poll 卡片的调度。所有卡片都必须实现这条低占用契约：卡片不在画布上，就不应该有任何后台工作。

### 3.6 11 个内置插件的 dashboardWidgets 一览

| key（`<pluginId>:<widgetId>`） | title | surface | supportedSizes | defaultSize | defaultVisible | order | actions | refreshMode | refreshIntervalMs |
|---|---|---|---:|---:|---|---:|---|---:|---:|
| `useful.campus-auth:campus-auth` | 校园网认证 | `control` | `1x1`, `2x1` | `1x1` | `true` | 10 | `reconnect`, `disconnect` | `poll` | `5000` |
| `useful.network-tools:network-tools` | 网络快修与端口 | `control` | `1x1`, `2x1` | `1x1` | `false` | 30 | `flush-dns`, `switch-hosts` | `manual` | — |
| `useful.video-downloader:video-downloader` | 快捷视频解析 | `content` | `2x1`, `4x1` | `2x1` | `false` | 40 | `quick-parse` | `manual` | — |
| `useful.ncm-unlock:ncm-unlock` | NCM 快捷解锁 | `content` | `1x1`, `2x1` | `1x1` | `false` | 50 | `pick-ncm` | `manual` | — |
| `useful.cloud-drive:cloud-drive` | 多网盘与 WebDAV | `control` | `1x1`, `2x1` | `1x1` | `false` | 60 | `toggle-webdav` | `manual` | — |
| `useful.file-converter:file-converter` | 格式快转 | `content` | `1x1`, `2x1` | `1x1` | `false` | 70 | `pick-convert` | `manual` | — |
| `useful.bookmarks:bookmarks` | 常用书签 · 快捷启动 | `content` | `2x1`, `2x2`, `4x1` | `2x2` | `true` | 20 | `open-bookmark` | `manual` | — |
| `useful.startup-manager:startup-manager` | 开机项概览 | `control` | `1x1`, `2x1` | `1x1` | `false` | 80 | `rescan-startup` | `manual` | — |
| `useful.hash-check:hash-check` | 文件哈希快验 | `content` | `1x1`, `2x1` | `1x1` | `false` | 90 | `pick-file-hash` | `manual` | — |
| `useful.lan-share:lan-share` | 局域网快传 | `control` | `1x1`, `2x1` | `1x1` | `false` | 100 | `toggle-receive`, `copy-addr` | `manual` | — |
| `useful.qr-kit:qr-kit` | 快捷二维码 | `content` | `1x1`, `2x1` | `1x1` | `false` | 110 | `from-clipboard` | `manual` | — |

上表与 `src/lib/routes.ts::PLUGIN_WIDGET_SPECS` 逐字段一致。11 张卡片视图位于 `plugins-builtin/<目录>/widgets/<widgetId>.html`；`defaultVisible: true` 只有 `campus-auth` 与 `bookmarks` 两张（与 `DEFAULT_DASHBOARD_LAYOUT` 的初始可见插件卡一致）。

## 3A. 动态托盘菜单声明规范（v1.4）

托盘菜单由插件 `trayItems` 声明 + `AppConfig.trayMenu` 用户配置实时构建，**不再硬编码任何非核心功能**（旧「校园网状态」硬编码已移除）。

1. **顶部核心区（0 插件也稳定完整）**：`显示/隐藏主窗口`、`系统代理开关`、`一键释放内存`、`打开剪贴板` —— 始终存在，不来自插件，不可被 `trayMenu` 隐藏。
2. **中部插件动态区**：聚合当前「`valid && enabled && !policyBlocked`」插件声明的 `trayItems`，应用 `AppConfig.trayMenu.hidden`（显隐）与 `AppConfig.trayMenu.order`（排序）；`defaultVisible` 缺省 true。**可见插件项 > 4 条时自动折叠**：前 4 条置顶展示，超出部分收进二级子菜单 **`更多插件操作 ▸`**（`TRAY_PLUGIN_ITEM_LIMIT = 4` / `TRAY_MORE_LABEL = "更多插件操作"`）。禁用插件或策略拦截该插件时其全部 tray 项立即消失。
3. **底部系统区**：`全局设置`、`安全退出`（回收全部 Sidecar 进程并清理代理）—— 始终存在。

每个动态菜单项 id 为 `tray-plugin:<pluginId>:<trayItemId>`；点击后统一以 `useful-tool://tray-plugin-action` 派发 `{ key, pluginId, itemId, kind, actionId }` 并写入 `tray` 模块审计日志（toggle 类使用 Tauri `CheckMenuItem` 勾选菜单项并切换状态、action 类一次性触发、status 类只读或跳页）。任何 `AppConfig` 变化（pluginStates / pluginTrustMode / trayMenu）都经 `tray_refresh` 调用 `tray.set_menu(...)` 实时重建。

`AppConfig.trayMenu: TrayMenuConfig`（Rust + TS 同构，默认 `{ hidden: [], order: [] }`，旧 config 缺省自动兼容）：`hidden` 为被取消勾选的全局 tray key 列表；`order` 为全部已启用插件 tray 项的完整全局 key 排序数组（未列出的按 manifest `order` 缺省排序）。`#/settings` 的「托盘菜单配置器」展示核心常驻项与已启用插件托盘项：逐项勾选显隐、上移/下移排序、预览（>4 显示「更多插件操作」二级折叠）、恢复默认；每次改动写 AppConfig.trayMenu 并立即触发后端重建。

内置插件 `trayItems`（共 5 条 → 默认前 4 条置顶，`useful.network-tools:flush-dns` 收进「更多插件操作」）：

| 全局 key | label | kind | actionId | defaultVisible | order |
|---|---|---|---|---|---:|
| `useful.campus-auth:campus-status` | 校园网在线状态 | `status` | — | true | 10 |
| `useful.campus-auth:campus-reconnect` | 立即重连 | `action` | `reconnect` | true | 20 |
| `useful.cloud-drive:webdav-toggle` | WebDAV 服务开关 | `toggle` | `toggle-webdav` | true | 30 |
| `useful.lan-share:lan-receive` | 局域网接收开关 | `toggle` | `toggle-receive` | true | 40 |
| `useful.network-tools:flush-dns` | 快速刷新 DNS | `action` | `flush-dns` | true | 50 |

其余 7 个内置插件未声明 `trayItems`（缺省空）。上表与 `src/lib/routes.ts::PLUGIN_TRAY_SPECS` 及 4 个 manifest 的 `trayItems` 逐字段一致。

## 4. 权限白名单（`permissions`）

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
| `system.wallpaper` | v1.4：修改当前用户桌面与锁屏背景 | 普通用户权限即可生效，不涉 UAC 提权；必须 opt-in，每次修改写审计日志 |

**默认拒绝（deny by default）**：未在 `permissions` 声明或不在上表的能力一律不授权。
安装时逐项展示给用户，确认后写入许可记录；未知权限直接使 manifest 校验失败。

v1.1 的六项新权限全部是 **opt-in**：安装时逐项向用户确认，只有插件启用（enabled）时才激活；插件停用 / 卸载时宿主立即回收全部能力（见 §5）。任何权限都不提供 raw shell / 驱动接口。

v1.4 新增 `system.wallpaper`（`PERMISSIONS` 现为 17 项）：仅允许修改**当前用户**的桌面与锁屏背景（普通用户权限即可生效，不涉 UAC 提权），遵循 opt-in 与全量审计日志；只用于「拾光风每日壁纸」类进阶插件，未声明该权限的插件调用一律拒绝。

## 5. 宿主 IPC SDK（Host IPC SDK）

宿主向 `data-plugin-view` 容器注入统一 CSS 变量（`--c-*` `--ut-*`）与下面的只读全局对象 `window.usefulTool`：

| API | 签名 | 说明 |
|---|---|---|
| `tray.notify` | `tray.notify({ title, body })` | 发送一条系统托盘通知 |
| `dialog.open` | `dialog.open({ filters, multiple })` | 打开系统文件选择对话框 |
| `storage.kv` | `storage.kv.get(key)` / `storage.kv.set(key, value)` | 插件私有键值存储，卸载即清除 |
| `process.exec` | `process.exec(command, args)` | 受控子进程，须单独声明 `process.exec` 权限 |
| `theme.tokens` | `theme.tokens()` | 读取宿主注入的 `--c-*` 变量，浅色 / 深色自动换肤 |
| `ui.toast` | `ui.toast(string \| { message, level?, durationMs? })` | 标准应用内轻提示；宿主基础 UI 能力，所有 `valid && enabled && !policyBlocked` 插件默认可用，无需申请高风险权限 |

约定：

- 插件页面必须放 `data-plugin-view` 容器；只引用宿主 CSS 变量，**禁止硬编码颜色 / 字体 / 第二套 UI 库**。
- 所有 IPC 调用先 `权限检查 → 参数校验 → 审计日志`；无权限返回 `E_PERMISSION_DENIED`。
- `process.exec` 没有 shell 字符串：只接受 `{ command(相对插件目录/白名单可执行), args[] }`，不经过 `cmd /c`。
- `theme.tokens()` 返回当前主题的 `--c-*` 快照；主题切换时宿主派发 `useful-tool://theme-changed`，插件无需重载页面。
- v1.1 六项新权限的 SDK 命名空间同样挂在 `window.usefulTool` 下，调用前宿主必须已验证对应 permission 且插件处于 enabled 状态。

### 5.3 通知与轻提示统一规范

**分工是硬边界：**

| API | 使用场景 | 权限 | 呈现 |
|---|---|---|---|
| `ui.toast({ message, level?, durationMs? })` | 应用内反馈：保存、复制、收藏、切换、参数更新、前台操作错误 | 无；所有有效启用的插件默认注入 | 宿主右下角全局 Toast；`surface-dark` + `on-dark` + 状态色圆点/图标 |
| `tray.notify({ title, body })` | 系统级 / 重要事件：后台自动轮换完成、需要用户离开当前页面也知道的结果 | 需声明并授权 `tray.notify`，写审计日志 | 系统/托盘重要提醒；同时路由到宿主全局 Toast |

**禁止事项：**

- 插件内部不得自绘 `position: fixed` 悬浮 Toast、提示条或第二套通知组件；不得使用 `window.alert` / `window.confirm`。
- 前台单次点击操作只允许弹 **1 条**宿主全局 Toast；连续重复的 `ui.toast` / `tray.notify` 由宿主按「同插件 + 同 level + 同文案」在 **800ms** 内合并去重。
- 插件必须使用宿主 `ut-plugin-base.css` 的 `.ut-*` 组件和 Token；提示文案保持用户语言，技术错误只写日志或开发模式。

### 5.4 表单控件皮肤规范

外部插件必须完全使用宿主 `ut-plugin-base.css` 提供的 Editorial 控件，**严禁直接使用未替换皮肤的浏览器原生 `<select>`**，也不得自绘与宿主风格不一致的开关：

- **2–4 个固定短选项**：使用 `.ut-segmented` + `.ut-segment`（32px 高、6px 圆角、3px 内边距），选中态使用 `surface-card` + `ink`，禁止使用原生 `<select>` 或大药丸。
- **≥5 个选项或长文本筛选**：使用宿主标准自定义下拉 `.ut-select`（`.ut-select__trigger` + `.ut-select__panel` + `.ut-select__option`），必须支持 Esc、点击外部关闭、键盘可聚焦；禁止依赖浏览器原生弹出菜单，暗色模式下不得出现系统白/灰菜单。
- **开关**：使用 `.ut-switch`（36 × 20px 药丸轨）；开启为珊瑚橙 `#cc785c` 轨 + 纯白滑块，关闭为柔和暖灰轨 + 白色滑块。
- 若插件自定义控件类名，必须映射到上述宿主语义，不得引入第二套颜色/字体/圆角 Token。

### 5.1 v1.1 新增权限的 Host IPC SDK 契约

| 权限 | Host API | 契约 |
|---|---|---|
| `overlay.window` | `overlay.open({ width, height, transparent, clickThrough })` → `handle`；`overlay.setClickThrough(handle, bool)`；`overlay.close(handle)` | 宿主托管的无边框悬浮窗（尺寸有上限）。窗口不可聚焦（non-focusable）、不进入任务栏、默认点击穿透（click-through）；不提供任何屏幕捕获 API。插件停用 / 卸载时宿主立刻关闭全部 overlay。 |
| `input.global_shortcut` | `shortcut.register(accelerator, handler)` → `unregister()`；`shortcut.unregister(accelerator)` | 只注册本插件声明的快捷键，accelerator 必须是带修饰键的组合；冲突返回 `E_CONFLICT`；插件停用 / 卸载时全部自动注销。 |
| `input.monitor` | `monitor.subscribe(callback)` → 返回 `unsubscribe()` 函数 | 仅插件启用且已授权时收到事件（`{ type, key, time }` 摘要，不含输入文本）；返回值是取消订阅函数；插件停用 / 卸载（unmount）时宿主自动取消该插件全部订阅。 |
| `clipboard.guard` | `clipboard.guard.write(text, { ttlMs, sensitive: true })`；`clipboard.guard.clear()` | 写入后到期自动清除（若剪贴板仍是本插件写入的内容）；必须标记敏感：设置 `ExcludeClipboardContentFromMonitorProcessing` / `CanIncludeInClipboardHistory=false`，跳过 Windows 剪贴板历史与云同步。`ttlMs` 有上下限。 |
| `vault.fs` | `vault.read(name)` / `vault.write(name, data)` / `vault.import()` / `vault.export(name)` | 只能读写该插件专属的加密 vault 目录（`<dataDir>/vault/<pluginId>/`）；`name` 只接受逻辑文件名，拒绝 `..`、路径分隔符与绝对路径（禁止直接文件路径穿越）；import / export 必须走用户确认的系统文件对话框；数据加密存储。 |
| `http.proxy` | `http.request({ url, method, headers, body, timeoutMs })` → `{ status, headers, body }` | 只允许 http/https URL；URL 的 host + port 必须与 manifest `allowedHosts` 的条目精确匹配（见 §2）。每次重定向逐跳重新校验，指向非白名单 host 的跳转直接拒绝；宿主强制 timeout 与响应体大小上限。 |

### 5.2 v1.1 安全红线

- **默认拒绝（deny by default）**：未在 `permissions` 声明、未在安装时逐项向用户确认的权限一律 `E_PERMISSION_DENIED`；未知权限使 manifest 校验失败。
- **opt-in，仅启用时生效**：权限只在插件 enabled 时激活；插件停用 / 卸载立即卸载全部资源（overlay 关闭、快捷键注销、monitor 订阅取消、剪贴板守卫定时器停止），重新启用须重新检查许可记录。
- **宿主每次调用都校验（host validates every call）**：权限 → 参数 → 审计，任一步失败即拒绝；插件传入的路径、URL、尺寸、回调一律不可信。
- **`http.proxy`**：URL host + port 与 `allowedHosts` 精确匹配（只有 `*.` 通配规则可匹配子域）；每次重定向逐跳重检，禁止跳转非白名单 host；强制 timeout 与响应体大小上限。
- **`overlay.window`**：非聚焦（non-focusable）、默认点击穿透（click-through）、不进入任务栏、禁止屏幕捕获；不能模拟输入。
- **`clipboard.guard`**：敏感写入必须 `sensitive: true`；到期自动清除并标记敏感，跳过剪贴板历史（clipboard history skip）与云同步。
- **`vault.fs`**：每插件独立 vault 目录、加密存储；禁止直接文件路径与 `..` 路径穿越；导入导出必须用户确认对话框。
- **全量审计（all audit logged）**：所有 v1.1 新权限的 IPC 调用写宿主审计日志（插件 id、权限、API、结果、耗时），失败同样记录。
- **没有例外通道**：不存在 raw shell、任意命令、驱动加载 / 内核接口；`process.exec` 仍只按既有受控白名单契约执行，新权限不得绕过。

## 6. 加载、校验、策略与生命周期

### 6.1 扫描、校验与 `PluginView`

1. `plugins::scan_plugins(root)` → `scan_plugins_with_origin(root, PluginOrigin::Builtin)`（向后兼容，等同内置扫描）。
2. `plugins::scan_plugins_with_origin(root, origin)`：读 `root` 下每个子目录的 `manifest.json` → `serde_json` → `validate_manifest`（id / semver / entry 存在 / 权限白名单 / hostApi 白名单 / `allowedHosts` 配套与格式 / `sidebar.group` / `capabilityScope` / `nativeBindings` / `keywords` / `dashboardWidgets`（1..=2 项，§3.2）/ `trayItems`（≤2 项，§2.7）/ 路径逃逸）。成功行与解析失败行的 `origin` **都**取调用方传入的 `origin`。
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
| `origin` | `"builtin"` \| `"local"` | **硬物理目录元数据**：扫描器按来源根目录赋，绝不从 manifest 读（§6.2） |
| `capabilityScope` | string | 有效值；省略 manifest 字段时恒为 `"sandbox"` |
| `nativeBindings` | string[] | 来自 manifest，缺省 `[]` |
| `keywords` | string[] | 来自 manifest，`None` 归一为 `[]` |
| `dashboardWidgets` | DashboardWidgetSpec[] | 来自 manifest，缺省 `[]`；解析失败行也是 `[]` |
| `trayItems` | TrayItemSpec[] | v1.4 来自 manifest `tray_items`，缺省 `[]`；解析失败行也是 `[]` |
| `policyBlocked` | boolean | `apply_policy` 后 = `!decision.allowed`（扫描默认 false） |
| `policyErrors` | string[] | `apply_policy` 后 = `decision.errors`（扫描默认 `[]`） |

扫描成功行的新字段：`capability_scope` = 有效字符串、`native_bindings` / `keywords` 来自 manifest（`keywords.unwrap_or_default()`）、`dashboard_widgets` 来自 manifest（`m.dashboard_widgets.clone()`）、`policy_blocked=false`、`policy_errors=[]`。解析失败行也填默认：`capability_scope="sandbox"`、`native_bindings=[]`、`keywords=[]`、`dashboard_widgets=[]`、`policy_blocked=false`、`policy_errors=[]`，且 `origin` 同样有值。

### 6.2 `PluginOrigin` 与 `PluginPolicy`（v1.2）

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

## 7. 官方内置插件（`plugins-builtin/`，共 11 个）

Phase 1.6 的导航是「**5 个业务核心 + 4 个平台底座**」常驻 + 11 个内置插件动态挂载：

- **5 个业务核心**（宿主常驻，不走插件）：工作台（`workspace`）、系统代理（`network`）、下载器（`media`）、剪贴板（`files`）、内存清理（`system`）。
- **4 个平台底座**（`platform`）：插件中心、组件管理、日志中心、全局设置。
- 其余 8 个原业务页面与 3 个原示范插件全部由 `plugins-builtin/<name>/manifest.json` 的 `sidebar.group` 动态挂入五个可分配业务组：网络中心（`network`）2 个、传输与媒体（`media`）2 个、文件与效率（`files`）3 个、系统维护（`system`）1 个、拓展工具（`extra`）3 个。

### 7.1 内置插件布局表（id / group / order / scope / bindings / keywords）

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

### 7.2 内置插件权限 / hostApi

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

### 7.3 内置插件工作台卡片

11 个内置插件全部配齐 `dashboardWidgets`（每插件 1 张、合计 11 张）：完整对照表见 §3.6，卡片视图在 `plugins-builtin/<目录>/widgets/<widgetId>.html`。

### 7.4 内置插件 trayItems（v1.4）

4 个有托盘刚需的代表插件声明 `trayItems`（合计 5 项，完整约束与表见 §3A）：`useful.campus-auth` 2 项（`campus-status` 校园网在线状态 `status` + `campus-reconnect` 立即重连 `action`/`reconnect`）、`useful.cloud-drive` 1 项（`webdav-toggle` WebDAV 服务开关 `toggle`/`toggle-webdav`）、`useful.lan-share` 1 项（`lan-receive` 局域网接收开关 `toggle`/`toggle-receive`）、`useful.network-tools` 1 项（`flush-dns` 快速刷新 DNS `action`/`flush-dns`）。其余 7 个预装插件的 `trayItems` 省略/空。默认 5 条可见 → 前 4 条置顶、`more` 子菜单 1 条。

## 8. 安全与合规

- 插件是**本地用户明确安装**的代码：不自动下载、不静默更新；安装包必须带 `manifest.json` 的 `sha256` 校验记录（Phase 2 实现）。
- 插件视图与宿主共享同一个 WebView，所有能力经 Host SDK 代理；不给插件直接 Node/FS/Tauri 全局对象。
- 插件不能声明 `admin`/`helper` 级权限；提权操作只经宿主 `helper_client` 的固定白名单，插件不可直接调用。
- v1.1 六项新权限同为高风险能力：安装时逐项明示并确认；宿主按 §5.2 的专项红线逐调用校验并审计。
- v1.2 `capabilityScope: "native"` 只是声明所需原生能力的门槛，不绕过 `permissions` / `hostApi` 白名单；`nativeBindings` 必须命中 `NATIVE_BINDINGS` 固定白名单（未知一律 fail-closed）。
- v1.2 `origin` 是扫描器物理目录元数据，不接受 manifest 自报；`StrictSandboxPolicy` 只允许内置插件用 native，本地插件申请 native 即 `policyBlocked`。默认信任模式 `permissive` 面向个人自用，允许本地插件声明 native；公开分享场景请切 `strict`。
- v1.3 `dashboardWidgets` / `actions` 只是声明，不授予任何能力；宿主对每个 action 先按 `actions` 白名单校验并写审计日志，再派发 `onAction`（§3.3）。
- v1.3 工作台卡片必须遵守低占用 suspend 契约（§3.5）：卡片移出画布、插件被禁用或主窗口最小化到托盘时立即停止轮询与高频动画。
- v1.4 `trayItems` 只是声明，不授予能力；`kind: toggle|action` 的 `actionId` 必须通过校验，点击统一写审计并派发 `useful-tool://tray-plugin-action`（§3A）。`system.wallpaper` 仅当前用户、opt-in、普通权限、不涉 UAC，每次调用审计。
- v1.4 原生绑定 `mail:imap-smtp` 供纯 Rust 多邮箱聚合插件声明受控 IMAP/SMTP + 本地 SQLite 同步（配合 `vault.fs`、`tray.notify`、`clipboard.guard`）；`sidecar:translucenttb` 采用 GPL-3.0 独立进程隔离、普通权限、读写 settings.json 热更新并默认关闭其自带托盘图标。两者仅登记白名单，尚无业务插件实现。
- v1.4 `components.rs` 的组件清单预留 `translucenttb` 可选扩展（GPL-3.0 独立进程隔离、按需下载/本机路径、仅对应插件启用时生效、不计入 7 个核心默认引擎健康告警）。
- 文档与样例遵循 `DESIGN.md` 的 DESIGN Tokens（见 `docs/DESIGN_COMPLIANCE.md`）。

## 9. 变更记录

- **v1.4（Phase 1.8）**：新增 `trayItems[]`（`TrayItemSpec`、`TRAY_ITEM_KINDS`、`tray_item_global_key`/`TrayItemSpec::global_key`，单插件 ≤2 项 fail-closed 校验）与「动态托盘菜单声明规范」（§3A：顶部核心区 / 中部插件动态区 >4 折叠至「更多插件操作」/ 底部系统区、`AppConfig.trayMenu` 显隐排序配置器、实时 `tray.set_menu`）；权限白名单新增 `system.wallpaper`，原生绑定新增 `mail:imap-smtp` / `sidecar:translucenttb`，`components.rs`/`#/components` 登记 TranslucentTB 可选扩展；4 个内置插件 5 条 trayItems。
- **v1.3（Phase 1.7）**：新增 `dashboardWidgets[]`（`DashboardWidgetSpec`、`DASHBOARD_WIDGET_SURFACES` / `DASHBOARD_WIDGET_SIZES` / `DASHBOARD_REFRESH_MODES`、`widget_global_key` / `DashboardWidgetSpec::global_key`）与 1..=2 项强制校验；新增「工作台卡片与接口同步设计规范（Co-Design Mandate）」（§3）与 `src/lib/widget-sdk.ts` 的 `PluginWidgetContract<TState>` / `window.usefulTool.widget`；11 个内置插件各配 1 张工作台卡片与 `widgets/<widgetId>.html` 视图。
- **v1.2（Phase 1.6）**：新增 `sidebar.group`（`SIDEBAR_GROUPS` 五组 + `PROTECTED_SIDEBAR_GROUPS` 两组）、`capabilityScope` / `nativeBindings`（`CAPABILITY_SCOPES`、`NATIVE_BINDINGS` 十项）、`keywords` 校验、`PluginOrigin` / `PluginPolicy` / `policy_for_mode` / `apply_policy`、`scan_plugins_with_origin` / `scan_plugins_with_policy` / `local_plugins_root`；内置插件 3 → 11。
- **v1.1（Phase 1.5）**：新增六项权限、`sidebar.defaultPinned`、`allowedHosts`、六项新权限的 SDK 契约与安全红线。
- **v1.0（Phase 1）**：初版 manifest 校验与 3 个示范插件。

## 10. 第二梯队 7 个进阶插件底座预留（v1.4，只落规范与登记，不写业务）

为后续按需开发的 7 个进阶插件（本地 `.kdbx` 密码库、离线+划词翻译、多源天气、2D/3D 桌宠、拾光风每日壁纸、TranslucentTB 透明任务栏、纯 Rust 多邮箱聚合）预留最后 3 项底座声明；本阶段**不实现任何业务**：

1. **权限白名单新增 `system.wallpaper`**（`PERMISSIONS`，见 §4）：允许修改当前用户桌面与锁屏背景。普通用户权限即可生效，不涉 UAC 提权；同样遵循 opt-in 与审计日志。
2. **原生绑定白名单新增 `mail:imap-smtp` 与 `sidecar:translucenttb`**（`NATIVE_BINDINGS`，见 §2.2）：
   - `mail:imap-smtp`：供纯 Rust 多邮箱聚合插件声明受控 IMAP/SMTP 与本地 SQLite 同步绑定（配合已有 `vault.fs`、`tray.notify`、`clipboard.guard`）。
   - `sidecar:translucenttb`：供透明任务栏插件采用独立进程托管方案（GPL-3.0 隔离、普通权限运行、读写 `settings.json` 热更新并默认关闭其自带托盘图标由 Useful Tool 统一接管）。
3. **组件管理器扩展位**：`src-tauri/src/components.rs` 的 `component_specs()` 在 7 个核心组件之后登记 `translucenttb` 可选扩展组件（`kind: "extension"`、`optional: true`、`license: "GPL-3.0"`、`requiresPlugin: "useful.translucenttb"`、`isolatedProcess: true`）；`#/components` 以独立「可选扩展组件」区显示。支持按需下载/本机路径指定，明确标注「仅在对应插件启用时生效」「不计入 7 个核心默认引擎健康告警」；同步见 `THIRD_PARTY_NOTICES.md`。`core_component_specs()` 仍只返回 7 个核心组件，健康告警只看这 7 个。

## 11. Phase 2D-1 外部本地插件安装与 Host SDK 运行时

### 11.1 本地安装闭环

- `plugin_inspect_local(source_path)`：接受插件目录、`.zip` 包或其中 `manifest.json` 路径；运行 `validate_manifest` + 当前 `PluginPolicy`，硬标 `origin = local`，返回 `manifestSha256`、`valid/errors`、`policyBlocked/policyErrors` 以及完整权限 / `allowedHosts` / `dashboardWidgets` / `trayItems`。
- `plugin_install_local(source_path, grantedPermissions)`：`grantedPermissions` 必须逐项覆盖 manifest 声明，否则 `E_PERMISSION_DENIED`；Zip-Slip / 符号链接拒绝；先复制到 `<dataDir>/plugins/.staging-<uuid>/` 再原子改名到 `<dataDir>/plugins/<id>/`。安装成功后写入 `AppConfig.pluginGrants[id] = { grantedPermissions, manifestSha256, installedAt }`，并按 `sidebar.defaultPinned` 初始化 `pluginStates[id]`。
- `plugin_uninstall_local(id)`：仅允许 `origin == local`；拒绝 `builtin`；先派发 `useful-tool://plugin-suspend`，再删除插件目录、`plugin-storage/<id>/`（`storage.kv`）、`plugin-cache/<id>/`、`pluginGrants[id]`、`pluginAuthorizedDirs[id]`、`pluginStates[id]` 与对应工作台/托盘配置。
- 扫描合并：`plugins_list` 同时扫描 `plugins-builtin/`（builtin）与 `<dataDir>/plugins/`（local），均执行当前策略；本地 manifest 实际 SHA-256 与 `pluginGrants[id].manifestSha256` 不匹配时置 `reauthRequired=true`，所有受控 Host 调用 fail-closed。

### 11.2 `HOST_API` 白名单（与运行时一致）

`theme.tokens`、`ui.toast`、`tray.notify`、`dialog.open`、`storage.kv`、`process.exec`、`http.proxy`、`system.wallpaper`、`fs.read`、`fs.write`。

Host SDK 的 `window.usefulTool` 由宿主通过 sandbox iframe（`allow-scripts allow-forms`，无 same-origin）以 `postMessage` 注入，**绝不暴露原始 Tauri 全局**；主视图与 `widgets/<widgetId>.html` 均支持：

- `http.request` / `http.downloadToCache`：逐跳 URL 白名单、超时 15s（最大 30s）、文本/JSON ≤4 MiB、图片 ≤25 MiB，写入 `plugin-cache/<id>/`。
- `wallpaper.setDesktop` / `setLockscreen` / `getCurrent`：普通用户权限；桌面走 HKCU + SystemParametersInfoW，锁屏优先 WinRT，失败给出明确中文提示；WebP 自动转 PNG。
- `storage.kv.get/set/delete/list`、`dialog.open/save`、`fs.listAuthorizedImages/readAuthorizedImage/saveImageTo`、`tray.notify`、`theme.tokens`、`widget.*`、`onVisibilityChange(active)`。

所有 `http.proxy` / `system.wallpaper` 调用写 `module = "plugins"` 审计日志；目录读取仅限用户通过 `dialog.open(directory: true)` 明确选择的 `pluginAuthorizedDirs[pluginId]` 白名单内。
