# Useful Tool · 设计合规与信息架构（Phase 0 → Phase 2A）

> 唯一设计依据：`docs/DESIGN.md`（`C:\Users\LinOcean\Downloads\DESIGN.md` 的逐字归档副本，v: alpha，589 行；SHA-256 一致）。
> 本文只记录「从规范到桌面原型」的映射规则，不新增品牌色，不引入第二套视觉语言。
> Phase 1.6 当前模块边界、侧栏槽位与 PluginPolicy 见 §6；§3–§5 为 Phase 0–1.5 历史基线（其中独立「扩展插件」分组与 3 个示范插件条目已被 §6 取代）。

## 1. 从 DESIGN.md 直接读取的 Token

### 1.1 Colors（原文值，未改动）

| Token | Hex | 原型里的用途 |
|---|---|---|
| primary | `#cc785c` | 主按钮、当前选项、强调标记 |
| primary-active | `#a9583e` | 主按钮按下态 |
| primary-disabled | `#e6dfd8` | 禁用主按钮 / hairline 同色 |
| ink | `#141413` | 标题与主文字 |
| body | `#3d3d3a` | 正文 |
| body-strong | `#252523` | 强调段落 |
| muted | `#6c6a64` | 次级文字 |
| muted-soft | `#8e8b82` | 说明、编号 |
| hairline | `#e6dfd8` | 1px 描边 |
| hairline-soft | `#ebe6df` | 同层分隔线 |
| canvas | `#faf9f5` | 浅色主题页面底色 |
| surface-soft | `#f5f0e8` | 软分区底色 |
| surface-card | `#efe9de` | 内容卡片 |
| surface-cream-strong | `#e8e0d2` | 选中态 / 强调块 |
| surface-dark | `#181715` | 终端、dark 卡片、暗色主题底色 |
| surface-dark-elevated | `#252320` | 暗色卡片 / 暗色主题卡片 |
| surface-dark-soft | `#1f1e1b` | 暗色区块内底 |
| on-primary | `#ffffff` | 珊瑚底上的文字 |
| on-dark | `#faf9f5` | 暗底主文字 |
| on-dark-soft | `#a09d96` | 暗底次文字 |
| accent-teal | `#5db8a6` | 连接 / 在线 / 语法高亮 |
| accent-amber | `#e8a55a` | 警告类提示 / 语法高亮 |
| success | `#5db872` | 成功状态点 |
| warning | `#d4a017` | 警告状态点 |
| error | `#c64545` | 错误状态点 |

### 1.2 Typography（原文字号 / 字重 / 行高 / 字距）

- display-xl 64/400/1.05/-1.5px · display-lg 48/400/1.1/-1px · display-md 36/400/1.15/-0.5px · display-sm 28/400/1.2/-0.3px
- title-lg 22/500 · title-md 18/500 · title-sm 16/500 · body-md 16/400/1.55 · body-sm 14/400/1.55
- caption 13/500 · caption-uppercase 12/500/1.5px · code 14/400/1.6 · button 14/500 · nav-link 14/500
- 字体栈：display → `"Copernicus", "Tiempos Headline", "Cormorant Garamond", "Noto Serif SC", serif`（按原文 Note：Copernicus 不可得时用 Cormorant Garamond 500 近似，中文落 Noto Serif SC）
- 正文 → `"StyreneB", "Inter", "Noto Sans SC", sans-serif`；代码 → `"JetBrains Mono", ui-monospace, monospace`
- 展示字严格 weight 400（外部字体 Cormorant 按原文 Note 用 500 补偿），不使用粗体衬线。

### 1.3 Rounded / Spacing

- rounded: xs 4 · sm 6 · md 8 · lg 12 · xl 16 · pill/full 9999
- spacing: xxs 4 · xs 8 · sm 12 · md 16 · lg 24 · xl 32 · xxl 48 · section 96
- 卡片内边距 24–32；按钮高 40、padding 12×20、圆角 8；输入高 40、padding 10×14、圆角 8。
- 阴影克制：仅 `0 1px 3px rgba(20,20,19,0.08)`，绝大多数深度来自 cream / dark 的色块对比。

## 2. DESIGN.md 未覆盖的桌面控件 —— 同源延展规则

原文档是 marketing surface，未定义桌面应用态。以下控件全部只用上面的 Token 推导：

| 控件 | 规则 |
|---|---|
| 侧边栏导航 | canvas 底 + hairline 右边；组标签用 caption-uppercase muted；选中项 = `category-tab-active`（surface-card 底、ink 字、8px 圆角、8×14 padding），左侧 2px coral 标记 |
| 开关 Toggle | 36×20 pill：关 = surface-cream-strong 轨 + canvas 滑块；开 = primary 轨 + on-primary 滑块 |
| 滑动条 Slider | 4px 轨 hairline，已选段 primary，16px thumb = canvas 圆点 + primary 2px 边 |
| 抽屉 Drawer | canvas 底，hairline 左边，12px 圆角，32px 内边距；遮罩 = `rgba(20,20,19,.32)` |
| 数据表格 | 表头 caption-uppercase muted + hairline-soft 下划线；行高 48；hover 行 surface-soft；数字/路径用 JetBrains Mono |
| 文件拖拽区 | 1.5px dashed hairline，canvas 底，12px 圆角；拖入高亮 = primary 边 + primary 8% 底 |
| 托盘菜单 | surface-dark 底、on-dark 字、12px 圆角、24px 内边距；菜单项 8px 圆角，hover surface-dark-elevated |
| 数据可视化 | 仅用 accent-teal / accent-amber / primary / success / warning / error；面积图用 CSS 渐变到透明 |
| 暗色应用态 | 把语义角色映射到原文暗色 Token：canvas→surface-dark `#181715`；surface-soft→surface-dark-soft `#1f1e1b`；surface-card→surface-dark-elevated `#252320`；ink→on-dark `#faf9f5`；muted→on-dark-soft `#a09d96`。hairline 在暗色用 `rgba(250,249,245,.14)`（on-dark 的 14% alpha，非新色相） |
| 暗色态 surface-dark 卡片 | `--c-surface-dark`：全局 light = `#181715`；dark = surface-dark-soft `#1f1e1b`。`.bg-surface-dark` / `[data-surface="dark"]` 作用域内（light+dark）统一 = `#1f1e1b`，并补 `1px solid rgba(250,249,245,.14)` inset outline。覆盖工作台内存环、侧栏核心引擎块、TerminalWindow、Toast 与各页 dark 卡 |
| 局部暗色卡语义作用域（定稿微调 II） | `tokens.css` 把完整暗色语义变量表同时挂在 `:root[data-theme="dark"]`, `.bg-surface-dark`, `[data-surface="dark"]`：`ink→on-dark #faf9f5`、`muted→on-dark-soft #a09d96`、`hairline→rgba(250,249,245,.14)`、`hairline-soft→rgba(...,.08)` 及全部 soft 底色。浅色页里的暗卡内 Badge（`text-ink`）不再变黑、说明文字不再串浅色 muted。`button-secondary-on-dark` 新 Button variant：`#252320` 底 + `#faf9f5` 字 + 1px 暗色 hairline 边（= `surface-dark-elevated` + `on-dark` + `hairline`） |
| 状态色文字 | 只用状态色作圆点 / 描边 / 图标 / 浅色底（同色 12% alpha），文字保持 ink，避免新色阶 |
| KPI 数值 | `.type-display-*` 与 `.ut-tnum` 统一 `font-variant-numeric: lining-nums tabular-nums`（Cormorant Garamond 含该 OpenType 特性，实测 1 从旧式小写数字变为等高）；正文继承同设置。若换字体则数值位回退 Inter / JetBrains Mono |

**不引入**：任何紫色、冷灰、纯白画布、饱和蓝青、外部默认主题或浏览器原生控件皮肤。

## 3. 信息架构（6 大分组 → 17 个页面）

| 分组 | 页面 | 关键动效 / 状态 |
|---|---|---|
| 工作台 | Dashboard | 四态状态卡（校园网 / 代理 / 核心组件 / 插件）、活跃下载、内存环、书签快捷启动、剪贴板速览、日志摘录；单一释放内存入口；可配置问候语（默认「你好，欢迎回来。」） |
| 网络中心 | 校园网认证 | 状态机：在线/认证中/断网重连；DPAPI 凭据；心跳日志；模板导入弹窗 |
| 网络中心 | 系统代理 | 系统代理开关、规则/全局/直连、TUN 开关、节点选择、测速中、流量图 |
| 网络中心 | 网络工具 | 3 Tab：一键修复（确认→执行→结果）、端口占用（搜索/释放确认）、Hosts 方案编辑与生效 |
| 传输与媒体 | 下载器 | 任务表、筛选、新建任务弹窗、任务详情抽屉、进度推进、限速 |
| 传输与媒体 | 网页视频 | 链接解析中→解析结果→选择清晰度/字幕→加入队列→yt-dlp 终端日志 |
| 传输与媒体 | 音乐解锁 | 拖拽区→文件队列→解密中→完成；输出目录与元数据选项 |
| 文件与效率 | 多网盘 | 挂载列表、文件浏览、搜索、直链复制反馈、WebDAV 启停 |
| 文件与效率 | 格式转换 | 拖拽区、目标格式选择、FFmpeg/Pandoc 按需下载状态、转换队列 |
| 文件与效率 | 书签管理 | 浏览器来源、扫描模拟（进度→死链/重复结果）、分类整理 |
| 文件与效率 | 剪贴板 | 搜索、类型筛选、置顶片段、敏感应用过滤开关 |
| 系统维护 | 内存清理 | 内存环、一键释放动画、阈值滑杆、定时清理、快捷键 |
| 系统维护 | 开机自启 | 注册表/启动文件夹表格、启停 Toggle、风险 badge、定位/删除 |
| 底座与设置 | 插件中心 | 3 个官方示范插件卡、启停、manifest 详情抽屉、安装本地插件弹窗 |
| 底座与设置 | 示范插件视图 | 文件哈希校验 / 局域网文件互传 / 二维码生成识别（统一 Token 注入） |
| 底座与设置 | 组件管理 | 7 个核心组件、健康检测、按需下载进度、更新/停止 |
| 底座与设置 | 日志中心 | 模块/级别筛选、搜索、暗色终端、自动滚动、复制、导出 |
| 底座与设置 | 全局设置 | 浅色/深色/跟随系统、开机静默自启、托盘菜单预览、便携模式、快捷键、配置导入导出 |

另有 `#/design-system` 设计规范页：展示 token 与组件样例（从设置页进入）。

## 4. 约束对照（红线）

- ✅ 不使用 iframe / 不嵌入任何第三方原版 WebUI；所有模块均用统一组件重绘。
- ✅ 全站只读同一套 CSS 变量（`src/styles/tokens.css`），暗色态由同一套变量换肤，无硬编码第二套颜色。
- ✅ 插件页通过宿主注入的同一组 CSS Token（`--color-*` 变量 + `data-plugin-view` 容器）渲染。
- ✅ 纯前端交互原型：无业务后端系统调用，页面数据为可点击演示数据；没有假称已接入系统能力。
- ✅ 不实现 Filee 的全局快捷键拖拽呼出悬浮环；所有操作在应用内。

## 5. Phase 1.5 体验与缩放合规

### 5.1 字体阅读舒适度（字体族、字重、层级不变）

- 字体族不改：display 仍为 Cormorant Garamond / Noto Serif SC，正文 Inter，代码 JetBrains Mono；衬线 display 仍 400（Cormorant 500 补偿），正文仍 400–500。
- 只放宽桌面高分屏下偏小的字号下限：body 14→**15px**；body-sm 14→**15px**；caption 13→**13.5px**；caption-uppercase 12→**12.5px**；code/button/nav 14→**15px**；任意小于 12px 的次级说明归一到 **≥12px**，12px → 12.5px，12.5 → 13px。视觉层级（display 64/48/36/28、title 22/18/16）与原规范值保持不变。
- 不做行距、字距、字重或色彩变更；文字仍继承 DESIGN.md 的 ink / body / muted 三层。

### 5.2 全局界面缩放

- 档位：`90% / 100% / 110% / 115% / 125%`，默认 100%；`AppConfig.zoomPercent` + `config.json`，浏览器回退 `localStorage['ut-zoom']`。
- 快捷键：`Ctrl + =`（放大一档）、`Ctrl + -`（缩小一档）、`Ctrl + 0`（复位 100%），每次变动 Toast「界面缩放：N%」。
- 双模落地：Tauri 桌面端 `window_set_zoom` 调 WebView2 原生 `Webview::set_zoom(scale)`（文字、图标、圆角、间距等比无损缩放）；纯浏览器 `document.documentElement.style.zoom = percent/100` 等价回退，`main.tsx` 首帧前恢复避免闪动。
- 防溢出：侧栏 nav 设有 `min-height:0; overflow-y:auto`，`.ut-sidebar-scroll` 使用 4px 暖灰细滚动条（`color-mix(var(--c-muted-soft))`，暗色随 Token 自动换色）与 `scroll-behavior:smooth`；底部「核心引擎」卡位于滚动容器之外 `shrink-0` 固定贴底。115%/125% 或动态插件增多时导航内部滚动，不截断、不横向溢出。

### 5.3 插件中心克制用色与管理台

- `#/plugins` 重做为桌面管理台：仅顶部右上角 **1 颗**珊瑚橙主按钮「安装本地插件」；营销横幅、「扩展，不割裂」、「插件规范 · 三步接入」三栏宣传卡、每卡满宽珊瑚橙「打开 →」全部移除。
- `已安装` | `开发与规范` 两 Tab + 关键词搜索 + 状态筛选胶囊（全部 / 已启用 / 已禁用 / 已固定侧栏）+ 打开插件目录 / 重新扫描；紧凑管理行右侧仅启用 Toggle、侧栏图钉、Manifest 详情抽屉、外部插件卸载、极克制次级跳转图标（仅启用时）。
- 左侧栏在「系统维护」与「底座与设置」之间动态渲染「扩展插件」分组：只展示 `enabled && pinned` 的插件，按 `manifest.sidebar.order` 排序，`sidebar.label` 显示，折叠状态写入 `AppConfig.sidebarCollapsed.extensions`；禁用/取消固定/卸载实时更新并安全跳回插件中心。取消固定但仍启用的插件仍在 `Ctrl K` 命令面板可检索。
- 插件状态持久化 `AppConfig.pluginStates[id] = { enabled, pinned }`。

### 5.4 引擎设置与路径

- 三级路径全部入 `AppConfig`：全局 `componentRoot`（默认 `bin/`）、7 个 `componentPaths[id]` 本机 `.exe` 覆盖（优先使用并免重复下载，可一键恢复托管路径）、`moduleDirs`（aria2Download / ytdlpDownload / ncmOutput + ncmSameSource / openlistData / converterOutput）。
- 组件页每行「配置」与六个业务页右上角「引擎设置」共用唯一实例 `EngineSettingsDrawer`（`AppContext.engineDrawer`）；Tab 1 常用图形化设置覆盖 7 引擎全部核心选项，Tab 2 高级与原始配置使用 `TerminalWindow`（DESIGN.md `code-window-card` 暗色代码窗）编辑 `rawConfig` + `extraArgs`，带打开配置目录与恢复默认。
- Aria2 Tab 含运行模式（内置托管 / 外部 Motrix RPC）、RPC、并发、分片、上下行限速、Tracker 订阅与一键同步计数、UA、端口冲突自动顺延；FFmpeg/Pandoc 共用硬件加速 / 线程 / 质量预设同构配置。

### 5.5 内存清理（MemReduct 对齐）与 cURL

- `#/memory` 暴露 5 个 Win32 可清理区域复选：`working_set` 工作集、`system_file_cache` 系统文件缓存、`standby_list` 待机列表、`low_priority_standby_list` 低优先级待机列表、`modified_page_list` 修改页列表；`AppConfig.memoryClean.areas` 持久化，至少保留 1 个。
- `#/downloader` 新建任务 Modal 支持粘贴 cURL：`src/lib/curl.ts::parseCurlCommand` 纯前端解析 URL、请求头、Referer、User-Agent、Authorization、Cookie 并回填预览（不执行命令）；Aria2 Tracker / 外部 RPC 设置见同一引擎设置抽屉。

### 5.6 插件规范 v1.1

- `sidebar.defaultPinned?: boolean`（三个示范插件 `true`）；6 项新声明式权限：`overlay.window`、`input.global_shortcut`、`input.monitor`、`clipboard.guard`、`vault.fs`、`http.proxy`，仍 deny by default。
- `http.proxy` 强制声明顶层 `allowedHosts`（域名或本地 host:port 白名单，接受 `*.` 子域、`localhost:port`、`127.0.0.1:port`），无 `http.proxy` 时不得出现 allowedHosts；非法 scheme/path/query/userinfo/port 直接 validation error。详见 `docs/PLUGIN_SPEC.md` 的 Host IPC SDK 契约与安全红线。

## 6. Phase 1.6 模块化边界与插件信任策略

- **常驻核心仅 5 业务 + 4 平台**：工作台、系统代理、下载器、剪贴板、内存清理；插件中心、组件管理、日志中心、全局设置。其余 8 个原业务模块与 3 个示例插件统一为标准 `plugins-builtin/` 预装插件（11 个 manifest，全部默认 `enabled:true, pinned:true`）；不再有独立「扩展插件」分组。
- **侧栏槽位**：`sidebar.group` ∈ `network` / `media` / `files` / `system` / `extra`（缺省 `extra`）；`workspace`/`platform` 为受保护分组，声明即拒绝。组内排序：常驻核心永远置顶 → `enabled && pinned` 插件按 `sidebar.order` 升序 → `id` 字典序。五个业务分组标题可折叠，`AppConfig.sidebarCollapsed` 持久化（旧 `extensions` 自动迁移 `extra`）；`extra` 0 项时隐藏。取消固定但启用的插件仍可从 Ctrl K 按名称或 `keywords` 直达。
- **manifest v1.2 三关键字**：`sidebar.group`、`capabilityScope`（sandbox 缺省 / native，native 必填非空 `nativeBindings` 白名单，sandbox 禁止携带）、`keywords?: string[]`（插件中心搜索 + Ctrl K 同源）。`nativeBindings` 合法枚举：`dpapi:campus-auth`、`helper:network`、`helper:hosts`、`helper:autostart`、`registry:startup`、`sidecar:yt-dlp`、`sidecar:ncmdump`、`sidecar:openlist`、`sidecar:ffmpeg`、`sidecar:pandoc`。
- **PluginPolicy**：`PluginPolicy` trait + `PermissivePersonalPolicy`（默认，`pluginTrustMode:"permissive"`）与 `StrictSandboxPolicy`（`strict`）；`origin:builtin|local` 由物理扫描目录硬标，不从 manifest 读取。strict 仅允许 builtin 使用 native/nativeBindings，local 申请即 `policy_blocked=true` 并带 `policy_errors` 原因（UI 行内红显，不可静默绕过）；permissive 不强行区分来源。`AppConfig.pluginTrustMode` 持久化，设置页「插件与安全」双卡 + Switch，插件中心显示策略状态胶囊，点击直达设置。
- **插件中心**：保留 Phase1.5 管理台风格和唯一珊瑚橙「安装本地插件」主按钮；增加目标分组（全部分组/网络中心/传输与媒体/文件与效率/系统维护/拓展工具）、状态组合筛选、keywords 搜索、`→ 挂载位置`徽章、`原生绑定` 能力层标签、strict 来源 `预装/外部` 与拦截原因。开发与规范 Tab 更新 v1.2。
- **跨页联动**：禁用 `useful.campus-auth` → 工作台校园网状态卡隐藏且 4→3 列自洽、设置托盘预览与 Rust 托盘菜单同步隐藏；禁用 `useful.bookmarks` → 工作台「常用书签·快捷启动」卡隐藏且最近剪贴板扩为 12 列；组件管理 7 行标归属：mihomo/aria2c 核心自带，openlist→useful.cloud-drive、ytdlp→useful.video-downloader、ncmdump→useful.ncm-unlock、ffmpeg/pandoc→useful.file-converter，所属插件关闭时行降权并显示「对应插件未启用」。
- **兼容**：先版 `sidebarCollapsed.extensions` 自动迁到 `extra`，其余 AppConfig 字段/插件状态向后兼容；既有 21 条路由开箱即用，115%/125% 缩放无横向溢出。

## 7. Phase 1.7 · Bento 工作台与插件卡片 Co-Design

- **规范层**：`PLUGIN_SPEC.md` v1.3 增设「工作台卡片与接口同步设计规范（Co-Design Mandate）」：任何具备 `entry` 的插件必须同步交付 `dashboardWidgets`（1–2 项，不想占首页则 `defaultVisible:false`）、覆盖全部 `supportedSizes` 的响应式视图，以及 `PluginWidgetContract<TState>` 数据/动作接口。字段 fail-closed：id `a-z0-9-` 且同插件唯一（全局 key `pluginId:widgetId`）、`surface∈control|telemetry|content`、`supportedSizes` 非空去重枚举、`defaultSize∈supportedSizes`、`refreshMode∈push|poll|manual` 且 poll 的 `refreshIntervalMs≥2000`、`actions` 白名单 `a-z0-9-`。卡片离画布 / 插件禁用 / 窗口最小化到托盘 → 宿主 suspend，插件必须停止轮询或高频动画（`onVisibilityChange(false)`）。
- **Bento 网格**：`Dashboard.tsx` 重生于 `src/pages/workspace/Dashboard.tsx`；`BentoCanvas` 桌面 4 列、单格基准高 168px（gap `compact 12 / normal 16 / relaxed 20`），每卡保存 `{ key,x,y,w,h,visible,style }` 至 `AppConfig.dashboardLayout`（`config.json` + `localStorage`）。Pointer Events 拖拽：暖珊瑚虚线 Ghost + 自动磁吸，`moveCard` 将被挤占卡逐行下推、绝不重叠；`resize-handle` 右下角拖拽吸附 `supportedSizes` 并实时显示 `W × H` 徽标；`size-pill` 一键变形；每卡「← ↑ ↓ →」无障碍微调与「一键整理紧凑」；125%/窄视口用 `responsiveDisplayCards` 派生 2 列渲染但绝不改写底层 4 列持久坐标。
- **三语义材质（同源 Token）**：`control → cream`（light `surface-card #efe9de` / dark `#252320`）；`telemetry → dark`（`.bg-surface-dark` 暖炭 `#1f1e1b` + `rgba(250,249,245,.14)` 1px outline + `#faf9f5` 字）；`content → outline`（canvas 底 + 1px hairline）。`surfaceOverride` 可覆盖为 `auto|cream|dark|outline|coral`；`coral` 固定 `callout-card-coral #cc785c` + `#ffffff` 字（仅此焦点卡高饱和，建议全页最多一张）；`accent` 仅 `primary #cc785c / teal #5db8a6 / amber #e8a55a / ink`。新增 CSS `.bento-backdrop-dot` 6% 暖灰点阵 / `.bento-backdrop-grid` 淡细网格 / `.bento-surface-coral` 语义变量作用域，全部来自 tokens，无新色相、无随机壁纸、无廉价渐变。
- **美化系统**：单卡画笔浮层（材质/点缀/compactHeader/hideSubtitle/恢复）、画布美化抽屉（backdrop `plain|dot-grid|fine-grid` / gap / radius `md 8 | lg 12 | xl 16`）、三套版面预设「经典平衡（默认）」「极简专注（全细描边+精简核心卡）」「暗色遥测风（高对比暗卡重心）」+ 恢复默认布局，全部写 `AppConfig.dashboardLayout` 并刷新持久化。
- **卡片库与 0 插件自愈**：`+ 添加卡片` 抽屉按「核心自带」7 / 「已启用插件」11 分组，显示 defaultSize 与默认材质，添加找空位/移出回库；被禁用或严格策略拦截的插件卡自动隐藏。禁用全部 11 插件后仅 6 张默认核心卡，`compactLayout` 自动紧凑、无重叠无残缺、零 pageerror；`platform.logs` 等默认入库核心卡仍可添加。插件中心行新增「卡片 1」+ 支持尺寸徽章，Manifest 抽屉展示完整 `dashboardWidgets` 声明与 `PluginWidgetContract` v1.3 开发规范。

## 8. Phase 1.8 · 动态托盘、编辑态遮挡精修与进阶底座

- **编辑态遮挡精修（3 处）**：`+ 添加卡片` 不再图标/文字双加号，按钮文本为纯「添加卡片」。编辑态不再用任何 `position:absolute` 控件覆盖卡面：`BentoCanvas` 的 `bento-edit-bar-*` 流式顶部条自带拖拽手柄 + 卡片标题（`bento-edit-title-*`，超长省略并有 title）+ 尺寸胶囊 + 画笔 + `×` 移出按钮；`widget-shell` 在 `editing=true` 时隐藏原普通顶栏/副标题；底部 `bento-edit-footer-*` 流式页脚放 `微调 ← ↑ ↓ →` 与缩放角标。容器是 flex column，bar/shell/footer 三段互不重叠；1×1 窄卡下标题、pill、画笔、移除的 BoundingBox 与任何文本 0 交叠。视觉仍沿 DESIGN.md 的 1px hairline、暖米/暖炭语义与 12px 文字。
- **动态托盘（v1.4）**：`trayItems` 是 manifest 声明式字段（单插件 ≤2），有三段结构：顶部核心区（固定 4 条，0 插件也完整）、中部插件动态区（>4 可见项自动折叠至 `更多插件操作 ▸` 二级子菜单）、底部系统区（全局设置 / 安全退出）。`#/settings` 的「托盘菜单配置器」保留暖炭黑托盘菜单预览材质（`bg-surface-dark`、`text-on-dark`/`text-on-dark-soft`、`text-accent-teal`、`text-error` 安全退出），左 390px 预览 + 右配置列；核心常驻 4 项只读，已启用插件 tray 项 5 行支持 Switch 显隐、↑↓ 排序、恢复默认，视觉与既有设置卡片/SectionHeading/Badge/Switch 同源。
- **进阶底座**：`system.wallpaper` 追加为唯一 v1.4 权限（普通用户、opt-in、审计、不涉 UAC）；`mail:imap-smtp`、`sidecar:translucenttb` 仅白名单登记不写业务。`#/components` 新增独立「可选扩展组件」区（`component-extension-translucenttb`，非 7 核心计数）：明确标出 GPL-3.0 独立进程隔离、按需下载、支持本机路径指定、仅在对应插件启用时生效、不计入 7 个核心默认引擎健康告警；`THIRD_PARTY_NOTICES.md` §2A 列明 GPL-3.0 边界与不静态/动态链接。

## 9. Phase 2A · 系统维护与网络底座真实原生能力

- **提权与双模边界不变**：主窗仍普通权限；`ut-helper --pipe <name>` 经一次性 Named Pipe（当前用户 SID + Administrators DACL）与 `ShellExecuteExW(runas, SW_HIDE)` 完成单条 NDJSON 交换；`ERROR_CANCELLED`→`E_UAC_DECLINED` 不重试。所有新增 Tauri Command/Event 仍收口 `src/lib/bridge.ts` 的 `memory` / `campusAuth` / `startup` / `network` 命名空间，浏览器 `isTauri()===false` 时原 76 项 UI 演示零回归。
- **四模块真实化**：`memory.rs` GlobalMemoryStatusEx+GetPerformanceInfo（可见2s/托盘10s）→ `memory_get_telemetry` / `memory_clean_now`（五区+前后差+历史）→ `MemoryCleaner` page、`core.memory` Bento 卡与托盘摘要统一；`campus_auth.rs` 独立 Dr.COM（DPAPI、模板、204/302 探活、2→4→8→16→32→60退避、guard 只随 enabled&&policy）→ CampusAuth 页 + `useful.campus-auth` Bento/托盘；`startup.rs` 四源注册表/启动夹 + StartupApproved 12-byte 位；`network_tools.rs` GetExtendedTcpTable/UdpTable 端口（不调 netstat）+ hosts profiles。
- **UI 表现沿用 Token**：页面只把真实数据挂到既有 DESIGN 控件与 testid，不新增视觉体系；内存精度数字仍 `.ut-tnum`，新增真实 source 徽标为 `data-testid="memory-live-source" data-source="tauri|demo"`。真实 UI 仅在 isTauri 分支启用，非 Tauri 演示文本逐字保留。
