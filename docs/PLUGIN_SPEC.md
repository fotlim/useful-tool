# Useful Tool 插件规范 v1（Phase 1）

> 状态：Phase 1 底座已实现 `plugins::scan_plugins` / `plugins::plugin_validate_json`（`src-tauri/src/plugins.rs`）。
> 适用：`plugins-builtin/` 三个官方示范插件 + 用户本地插件。
> 核心原则：**扩展不割裂** —— 插件不是另一个应用，必须继承宿主同一套 DESIGN.md Token、组件与交互。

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
| `sidebar` | object | 否 | 侧边栏入口：`{ "label": "...", "icon": "fingerprint", "order": 10 }` |
| `permissions` | string[] | 是 | 最小权限声明（见 §3 白名单） |
| `hostApi` | string[] | 否 | 用到的宿主 IPC 能力（见 §4 白名单） |
| `executable` | string | 否 | 可选本地可执行入口：插件目录内相对路径；只允许通过 Host SDK 受控调用 |

> Rust 侧结构见 `src-tauri/src/plugins.rs::PluginManifest`（`serde(rename_all = "camelCase")`）。
> 校验失败时 `PluginView.valid=false`，`errors` 列出全部原因；未知权限 / hostApi 一律拒绝。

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

**默认拒绝（deny by default）**：未在 `permissions` 声明或不在上表的能力一律不授权。
安装时逐项展示给用户，确认后写入许可记录；未知权限直接使 manifest 校验失败。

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
- 所有 IPC 调用先 `权限检查 → 参数校验 → 审记日志`；无权限返回 `E_PERMISSION_DENIED`。
- `process.exec` 没有 shell 字符串：只接受 `{ command(相对插件目录/白名单可执行), args[] }`，不经过 `cmd /c`。
- `theme.tokens()` 返回当前主题的 `--c-*` 快照；主题切换时宿主派发 `useful-tool://theme-changed`，插件无需重载页面。

## 5. 加载、校验与生命周期

1. 插件中心 `plugins_list` 调 `plugins::scan_plugins(default_plugins_root())`：读 `manifest.json` → `serde_json` → `validate_manifest`（id/semver/entry 存在/权限白名单/路径逃逸）。
2. `valid=false` 的插件禁用且不可打开；`errors` 显示原因。
3. 启用/停用只改许可状态；卸载清除 `storage.kv` 与下载缓存。
4. Phase 2 才把 `window.usefulTool` 的 IPC 绑定到真实前端；Phase 1 提供契约、扫描与校验实现（`plugins_list`、`plugin_validate_json` 两个 Tauri command）。

## 6. 官方示范插件（`plugins-builtin/` 三个真实 manifest）

| 目录 | id | name | version | permissions | hostApi |
|---|---|---|---|---|---|
| `hash-check` | `useful.hash-check` | 文件哈希校验 | 1.2.0 | `fs.read`, `clipboard.write` | `theme.tokens` |
| `lan-share` | `useful.lan-share` | 局域网文件互传 | 1.0.3 | `network.local`, `fs.write` | `theme.tokens`, `tray.notify` |
| `qr-kit` | `useful.qr-kit` | 二维码工具 | 1.1.0 | `clipboard.read`, `fs.write` | `theme.tokens` |

完整示例见 [`plugins-builtin/hash-check/manifest.json`](../plugins-builtin/hash-check/manifest.json)。

## 7. 安全与合规

- 插件是**本地用户明确安装**的代码：不自动下载、不静默更新；安装包必须带 `manifest.json` 的 `sha256` 校验记录（Phase 2 实现）。
- 插件视图与宿主共享同一个 WebView，所有能力经 Host SDK 代理；不给插件直接 Node/FS/Tauri 全局对象。
- 插件不能声明 `admin`/`helper` 级权限；提权操作只经宿主 `helper_client` 的固定白名单，插件不可直接调用。
- 文档与样例遵循 `DESIGN.md` 的 DESIGN Tokens（见 `docs/DESIGN_COMPLIANCE.md`）。
