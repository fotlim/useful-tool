# Useful Tool

> 面向 Windows 10/11 (x64) 的多功能桌面聚合工具箱 —— **Tauri v2 + React 19 + TypeScript + Tailwind CSS v4**。
> 唯一视觉依据：[docs/DESIGN.md](./docs/DESIGN.md)（`C:\Users\LinOcean\Downloads\DESIGN.md` 的逐字归档副本）。
> GitHub：https://github.com/fotlim/useful-tool

**当前阶段：Phase 2D-1 外部本地插件运行时已完成。** 在 Phase 2C / 2D-0 / 2D-0.1 / 2D-0.2 的 20 页响应式底座与全量 Smoke 之上，新增本地插件安装 / 权限授权 / 卸载回收、受控 `http.proxy`、`system.wallpaper`、受控目录、`LocalPluginView` / `LocalWidgetView` 通用宿主，并交付首个真实外部插件 `useful.wallpaper`（今日壁纸，三 Provider + Bento 卡片 + 托盘项）。

![工作台 · 浅色](./screenshots/01-dashboard-light.png)

![Phase 1.5 · 新版插件中心管理台](./screenshots/38-phase15-plugins-management.png)

![Phase 1.6 · 侧栏模块化槽位分布](./screenshots/45-phase16-sidebar-slots.png)

![Phase 1.7 · Bento 工作台（浅色）](./screenshots/51-phase17-bento-light.png)

![Phase 1.8 · 托盘菜单配置器](./screenshots/61-phase18-tray-configurator.png)

## Phase 1 底座一览

| 交付 | 位置 | 说明 |
|---|---|---|
| Tauri v2 工程 | `src-tauri/` | 无边框主窗口 1440×900 · 单实例 · 普通用户权限 · capability 白名单 |
| 配置与便携模式 | `src-tauri/src/app_state.rs` | `AppConfig` + `config.json` 持久化 + `portable.flag` / `USEFUL_TOOL_PORTABLE` → `data/` |
| 系统托盘 | `src-tauri/src/tray.rs` | 显示主窗口 / 系统代理切换 / 一键释放内存 / 校园网状态 / 剪贴板 / 退出 |
| Sidecar 管家 | `src-tauri/src/sidecar.rs` | 子进程生命周期 + Win32 Job Object `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`（退出即回收） |
| 统一日志总线 | `src-tauri/src/logger.rs` | 2048 条环形缓冲 + `useful-tool://log` 实时事件 |
| 核心组件管理 | `src-tauri/src/components.rs` | 7 个组件清单 · 扫描 `bin/` · 流式下载 · SHA-256 校验 |
| 插件系统底座 | `src-tauri/src/plugins.rs` + `plugins-builtin/` | manifest 扫描 / 校验 / 权限白名单；11 个预装插件真实 manifest |
| 提权 Helper 协议 | `src-tauri/src/helper_client.rs` + `crates/ut-helper/` | 独立 elevated helper · `useful-tool-helper/v1` · 安全白名单 |
| 双模桥接 | `src/lib/bridge.ts` | Tauri 内 `invoke`/`listen`；纯浏览器回退内存演示数据；扩展后 61 项 smoke 全过 |
| CI / 发布骨架 | `.github/workflows/ci.yml` | 前端 typecheck/build + Rust fmt/check/test + Windows Release（NSIS/MSI） |

详细协议：[PLUGIN_SPEC.md](./docs/PLUGIN_SPEC.md) · [HELPER_PROTOCOL.md](./docs/HELPER_PROTOCOL.md) · [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## Phase 1.5 交付一览

| 改造 | 落点 | 关键结果 |
|---|---|---|
| 字体舒适度 + 全局界面缩放 | `src/index.css` · `src/lib/app-context.tsx` · `src-tauri/src/window_commands.rs` | 正文 15px / caption 13.5px 起，字体族与字重不变；`90/100/110/115/125%` 档位（默认 100）入 `AppConfig.zoomPercent` 与 `localStorage`；`Ctrl + =` / `Ctrl + -` / `Ctrl + 0` + Toast；Tauri `window_set_zoom` → WebView2 原生 `Webview::set_zoom`，浏览器根 `zoom` 回退。侧栏内部 4px 暖灰细滚动条 + 核心引擎卡固定贴底。 |
| 插件中心重做 + 动态扩展插件分组 | `src/pages/platform/Plugins.tsx` · `src/components/AppShell.tsx` · `src/lib/app-config.ts` | 已安装/开发与规范双 Tab、搜索 + 四态筛选胶囊、打开目录/重新扫描、紧凑管理行；全页仅右上角 1 颗珊瑚橙「安装本地插件」；无营销横幅/三栏/满宽打开按钮。侧栏在「系统维护」与「底座与设置」间按 manifest `sidebar.icon/label/order` 渲染 `enabled && pinned` 插件，组标题可折叠（`AppConfig.sidebarCollapsed.extensions`），启停/固定实时联动，取消固定仍可 Ctrl K 直达。 |
| 三级路径 + 统一引擎设置抽屉 | `src/components/EngineSettingsDrawer.tsx` · `src/components/PathField.tsx` · `src/pages/platform/Components.tsx` · 6 个业务页 | `componentRoot`（默认 bin/）、7 个 `componentPaths[id]` 本机 exe 覆盖 + 恢复托管路径、`moduleDirs` 五个业务输出目录全部入 `AppConfig`。组件每行「配置」与 Proxy/Downloader/Video/Ncm/Cloud/Converter 右上角「引擎设置」共用同一抽屉实例：Tab 1 七引擎核心图形化设置完整在线；Tab 2 `TerminalWindow` 暗色代码窗编辑原生片段 + Extra CLI Args + 打开配置目录/恢复默认。 |
| 下载器强化（Motrix 体验） | `src/pages/media/Downloader.tsx` · `src/lib/curl.ts` · Aria2 配置模型 | 新建任务支持粘贴 cURL，前端纯解析 URL / Referer / User-Agent / Authorization / Cookie 并回填预览（不执行）；Aria2 抽屉含内置托管/外部 Aria2·Motrix RPC 切换、多 Tracker 订阅源、一键同步与已加载计数、端口冲突自动顺延。 |
| 插件规范 v1.1 + `memory.clean` | `docs/PLUGIN_SPEC.md` · `src-tauri/src/plugins.rs` · `docs/HELPER_PROTOCOL.md` · `helper_client.rs` · `crates/ut-helper` | `sidebar.defaultPinned` 三个示范插件均 true；新增 6 权限 `overlay.window` / `input.global_shortcut` / `input.monitor` / `clipboard.guard` / `vault.fs` / `http.proxy`；`http.proxy` 强制 `allowedHosts` 白名单校验。Helper 白名单新增 `memory.clean`，`areas` 仅允许 5 个 Win32 区域枚举，fail-closed；内存页五区域勾选入 `AppConfig.memoryClean.areas`。 |

## Phase 1.6 交付一览

| 改造 | 落点 | 关键结果 |
|---|---|---|
| 5 核常驻 + 11 预装插件 | `src/lib/routes.ts` · `plugins-builtin/` · `src-tauri/src/app_state.rs` | 常驻只有工作台 / 系统代理 / 下载器 / 剪贴板 / 内存清理 + 插件中心 / 组件管理 / 日志中心 / 全局设置；`useful.campus-auth` / `useful.network-tools` / `useful.video-downloader` / `useful.ncm-unlock` / `useful.cloud-drive` / `useful.file-converter` / `useful.bookmarks` / `useful.startup-manager` 与既有 `useful.hash-check` / `useful.lan-share` / `useful.qr-kit` 共 11 个标准 manifest 预装，默认全部 `enabled:true, pinned:true`。 |
| 插件规范 v1.2 | `docs/PLUGIN_SPEC.md` · `src-tauri/src/plugins.rs` · 11 个 `manifest.json` | 三关键字：`sidebar.group ∈ network/media/files/system/extra`（`workspace`/`platform` 保护拒绝，缺省 extra；组内 core 置顶后按 order→id）；`capabilityScope: sandbox|native` 与 `nativeBindings` 白名单配套校验（native 必填非空，sandbox 禁止）；`keywords` 入插件中心搜索与 Ctrl K。 |
| PluginPolicy 与信任模式 | `src-tauri/src/plugins.rs` · `src/lib/plugin-policy.ts` · `src/pages/platform/Settings.tsx` · `src/pages/platform/Plugins.tsx` | `PluginPolicy` trait + `PermissivePersonalPolicy`（默认：所有合法插件一视同仁，local 也可 native）+ `StrictSandboxPolicy`（仅 builtin 可用 native，local 申请 native/nativeBindings 被策略拦截并标原因）；`origin` 由物理扫描目录硬标 builtin/local 不可伪造；`AppConfig.pluginTrustMode` 落盘；Settings「插件与安全」开关 + 插件中心策略胶囊/严格态预装·外部来源/拦截块。 |
| 左侧栏槽位重构 | `src/components/AppShell.tsx` · `src/lib/app-context.tsx` | 删除独立「扩展插件」组：五业务分组（network/media/files/system/extra）标题皆可折叠且持久化 `sidebarCollapsed`；组内常驻 core 永远置顶，随后 `enabled && pinned` 插件按 order→id；启停/固定实时联动，被禁用/严格策略拦截时自动跳插件中心；取消固定仍可 Ctrl K 按名称或 keywords 直达。 |
| 插件中心 11 项管理台 | `src/pages/platform/Plugins.tsx` | 保持 Phase1.5 无营销/唯一「安装本地插件」主按钮；新增目标分组筛选（全部分组 + 五槽）与状态组合、keywords 搜索；行内「→ 挂载位置」徽章、`原生绑定` 能力层、strict 来源与拦截原因；生成 v1.2 开发规范 Tab；本地插件支持 sandbox/native 安装演示并跨导航持久化。 |
| 跨页与托盘联动 | `src/pages/Dashboard.tsx` · `src/pages/platform/Components.tsx` · `src-tauri/src/tray.rs` · `src/pages/platform/Settings.tsx` | 禁用 `useful.campus-auth` → 工作台校园网状态卡/托盘项/设置托盘预览同步隐藏且状态网格 3 列；禁用 `useful.bookmarks` → 常用书签卡隐藏、剪贴板卡扩 12 列；组件管理 7 行标归属（mihomo/aria2c 核心自带，其余 5 个标插件 ID+启用态，插件关闭降权「对应插件未启用」）。 |

## Phase 1.7 交付一览

| 改造 | 落点 | 关键结果 |
|---|---|---|
| 插件规范 v1.3 · Co-Design Mandate | `docs/PLUGIN_SPEC.md` · `src-tauri/src/plugins.rs` · `plugins-builtin/*/manifest.json` | 任何有 `entry` 的插件强制 `dashboardWidgets` 1–2 项：id/title/description/entry/surface/supportedSizes/defaultSize/defaultVisible/order/refreshMode/refreshIntervalMs/actions 全字段 fail-closed（非法尺寸·surface·动作·路径穿越·poll<2000ms 均拒绝）；11 个预装插件各 1 张，含默认上墙 campus-auth / bookmarks 与 9 张默认入库卡片。 |
| Widget SDK 与契约 | `src/lib/widget-sdk.ts` · `src/components/bento/widget-contracts.ts` | `PluginWidgetContract<TState>`：getSnapshot(ctx) / onAction(actionId,payload?)（宿主 actions 白名单校验 + WIDGET_ACTION_LOG 审计）/ onResize? / onVisibilityChange?；宿主 `window.usefulTool.widget`：emitState / invokeAction / navigateToPlugin / getSize / onSizeChange；18 张 card 全部有契约（7 核心 + 11 插件），未声明 action 抛 `E_WIDGET_ACTION_FORBIDDEN`；可见性/禁用低占用 suspend。 |
| 4 列磁吸 Bento 引擎 | `src/components/bento/BentoCanvas.tsx` · `layout.ts` · `src/pages/workspace/Dashboard.tsx` | 4 列 × 168px 坐标，卡片 `{key,x,y,w,h,visible,style}`；Pointer Events 拖拽 + 珊瑚虚线 Ghost + 碰撞下推；右下角拖拽缩放角标（吸附 supportedSizes、W×H 徽标）；尺寸快切胶囊、方向微调按钮、一键整理紧凑、2 列窄视口/125% 回退（底层4列保存不变）。 |
| 核心 / 插件多尺寸卡片 | `src/components/bento/{core-widgets,plugin-widgets,widget-definitions}.tsx` | 7 核心微控制台（proxy 快切模式、memory 37→29.5 释放、downloads 单条暂停/继续、clipboard 回贴、components、plugins、logs）+ 11 插件卡：每张覆盖全部 supportedSizes、标题直达、单个高频操作走 WidgetContract.onAction。 |
| 同源美化与卡片库 | `src/components/bento/BentoCanvas.tsx` · `src/pages/workspace/Dashboard.tsx` · `src/lib/app-config.ts` · `src-tauri/src/app_state.rs` | `AppConfig.dashboardLayout`：backdrop plain/dot-grid/fine-grid、gap compact/normal/relaxed、radius md/lg/xl、preset；单卡 surfaceOverride auto/cream/dark/outline/coral + accent primary/teal/amber/ink + compactHeader/hideSubtitle；三套 Presets + 恢复默认；卡片库 18 张（核心自带 / 已启用插件分组）、添加和移出；0 插件自动紧凑自愈；全量持久化与旧 config 兼容。 |

## Phase 1.8 交付一览

| 改造 | 落点 | 关键结果 |
|---|---|---|
| Phase 1.7 编辑态 3 处遮挡精修 | `src/components/bento/BentoCanvas.tsx` · `widget-shell.tsx` · `src/pages/workspace/Dashboard.tsx` | 「添加卡片」去掉双加号；编辑态用**流式**顶部操控条（拖拽手柄 + 标题 + 尺寸胶囊 + 画笔 + 移出）替代绝对定位，并隐藏普通副标题；方向微调放入底部独立流式页脚；BBox 与内容零交叠（1×1 窄卡不压文字）。 |
| PLUGIN_SPEC v1.4 · `trayItems` | `docs/PLUGIN_SPEC.md` · `src-tauri/src/plugins.rs` · `plugins-builtin/{campus-auth,cloud-drive,lan-share,network-tools}/manifest.json` | `TrayItemSpec`：单插件最多 2 项；id `a-z0-9-` 唯一、label ≤32、kind `status|toggle|action`、toggle|action 必填 `actionId`、`defaultVisible` 缺省 true、`order?`；4 个预装插件合计 5 条（campus-auth 2 / cloud-drive 1 / lan-share 1 / network-tools 1）。新增 `system.wallpaper`（17 权限）与 `mail:imap-smtp` / `sidecar:translucenttb`（12 native bindings）。 |
| 三段式动态托盘菜单 | `src-tauri/src/tray.rs` · `src-tauri/src/app_state.rs` · `src/lib/tray-menu.ts` · `src/lib/app-context.tsx` | 顶部核心区（显示/隐藏主窗口、系统代理开关、一键释放内存、打开剪贴板）+ 中部插件动态区（enabled&&valid&&!policyBlocked，按 `AppConfig.trayMenu` hidden/order）+ 底部系统区（全局设置、安全退出）；可见插件项 >4 自动折叠：前4置顶 + `更多插件操作`子菜单；`tray_refresh` → `tray.set_menu(...)` 实时重建（202 配置变化即触发）。 |
| 设置页托盘菜单配置器 | `src/components/TrayMenuConfigurator.tsx` · `src/pages/platform/Settings.tsx` | 暖炭三段式实时预览；核心常驻 4 只读、已启用插件 tray 5 行：Switch 显隐 → `trayMenu.hidden`、↑↓ 排序 → `trayMenu.order`；`更多插件操作`可展开；恢复默认；`AppConfig.trayMenu`（Rust+TS+localStorage）持久化且旧 config 兼容。 |
| 进阶插件底座预留 | `src-tauri/src/plugins.rs` · `src-tauri/src/components.rs` · `src/pages/platform/Components.tsx` · `THIRD_PARTY_NOTICES.md` | 7 个二线插件仅规范/登记不写业务；`system.wallpaper`（普通用户、opt-in、审计）；`mail:imap-smtp` / `sidecar:translucenttb` 绑定说明；`component_specs()` 新增 `translucenttb` 可选扩展（kind extension、optional、GPL-3.0、requiresPlugin useful.translucenttb、isolatedProcess）—— `core_component_specs()` 仍7个、不计核心健康告警；#/components 独立区显示 GPL-3.0 独立进程隔离等标注。 |

## Phase 2A 交付一览

| 改造 | 落点 | 关键结果 |
|---|---|---|
| ut-helper 真实 UAC Named Pipe 链路 | `crates/ut-helper/src/main.rs` · `src-tauri/src/helper_client.rs` · `docs/HELPER_PROTOCOL.md` | `--stdio` 保留；新增 `--pipe <name>` 单次 NDJSON 往返；`helper_client::call_helper_elevated` 创建随机 `\\.\pipe\useful-tool-helper-<uuid>`（当前用户 SID + Administrators DACL）、`ShellExecuteExW(runas, SW_HIDE)`、`ERROR_CANCELLED→E_UAC_DECLINED` 不重试；白名单 13 actions（新增 `net.clear_arp`）。 |
| ut-helper Win32 白名单动作 | `crates/ut-helper/src/main.rs` | `memory.clean` 五区真 Win32（SeProfileSingleProcessPrivilege/SeIncreaseQuotaPrivilege、EmptyWorkingSet、NtSetSystemInformation 待机/低优先级/修改页、SetSystemFileCacheSize）返回前后内存差；`net.flush_dns/reset_winsock/reset_tcpip/reset_proxy/reset_network_adapter/clear_arp` 固定绝对路径参数数组无 shell；`hosts.apply/restore` 自动 `hosts.bak-<ts>` 备份原子写/回滚；`autostart.set_hklm` 只允许4个 root 含 `startup_approved_run32`；`proxy.tun_*` 在 Phase 2A 仅预留，Phase 2B 已交付真实托管（见下方 Phase 2B 表）。 |
| 核心 `memory.rs` 真实内存遥测与调度 | `src-tauri/src/memory.rs` · `src/pages/system/MemoryCleaner.tsx` · `core.memory` Bento | `GlobalMemoryStatusEx`+`GetPerformanceInfo`（真实 total/used/usage/cache/standby estimate）2s可见→10s托盘；`memory_clean_now` → `memory.clean` + 前后差 + 50条真实历史 + 2s/10s事件；阈值/定时自动清理+120s防抖、E_UAC_DECLINED暂停当前周期；全局快捷键 Ctrl+Shift+M 用 tauri-plugin-global-shortcut；托盘核心区「一键释放内存·已用 x%」实时刷新。 |
| 预装插件 `campus_auth.rs` 独立 Dr.COM 方案 | `src-tauri/src/campus_auth.rs` · `src/pages/network/CampusAuth.tsx` · `useful.campus-auth` Bento/托盘 | 独立设计不引用 campus-net；DPAPI(`CryptProtectData`) 密文 `<dataDir>/secrets/campus-auth.dpapi`+仅掩码；Dr.COM 默认模板/变量替换/成功规则/cURL抓包→模板/JSON导入导出；Tokio supervisor 仅 enabled&&policy allowed，204/302探活、2→4→8→16→32→60 退避、托盘通知+日志+`useful-tool://campus-auth-status`；托盘文案实时「校园网在线状态·已认证」且立即重连真实执行。 |
| 预装插件 `startup.rs` 开机自启 | `src-tauri/src/startup.rs` · `src/pages/system/Startup.tsx` · `useful.startup-manager` Bento | 真读 HKCU/HKLM/WOW6432 Run + 用户/公共 Startup 文件夹 + StartupApproved(Run/Run32/StartupFolder) 二进制位编解码；HKCU写 StartupApproved、HKLM经helper；explorer /select 定位；缺失/Temp 风险徽章；`--silent` 自启 HKCU Run 并启动隐藏主窗；Bento真实统计+rescan。 |
| 预装插件 `network_tools.rs` 网络工具 | `src-tauri/src/network_tools.rs` · `src/pages/network/NetworkTools.tsx` · `useful.network-tools` Bento/托盘 | 6修复项映射 helper（dns/winsock/tcpip/arp/winhttp/adapter）+ 逐项实时 `network-repair-progress`；`GetExtendedTcpTable`/`GetExtendedUdpTable` 原生监听端口（无 netstat）含 IPv4/6、PID/进程路径、isOwnApp/isSidecar/isSystemCritical、安全 kill 硬拒PID≤4/自身；hosts-profiles.json 多方案合并预览→hosts.apply 备份→hosts.restore；托盘「快速刷新 DNS」真实执行。 |
| 前端双模桥接 | `src/lib/bridge.ts` · `src/components/bento/{core-widgets,plugin-widgets}.tsx` | 新增15类型+ bridge.memory/campusAuth/startup/network 全部方法及 mockInvoke 回退；所有页面 isTauri 门控接真，非 Tauri 原演示行为 100% 保留；Bento core.memory 接遥测与 cleanNow，campus/startup/network 卡接真实动作。 |

**Gate P2A**：`cargo fmt --all -- --check` 通过；`cargo check --workspace --all-targets` 0 error；`cargo test --workspace` **147 passed**（useful-tool lib 130 + ut-helper 17）0 failed——含 DPAPI 往返、模板替换/cURL、204/302 loopback状态机、回退序列、memory遥测、StartupApproved位编解码、Hosts合并、Named Pipe协议、新白名单、禁用 guard 停等专项；`pnpm typecheck` 0；`pnpm build` 2301 modules；`pnpm smoke` **76 / 76** 无回归；`cargo build --workspace` 与 `tauri build --debug --no-bundle` 成功（见下）。真实只读实测：内存 total 32664MB/used 21229MB/64.99%/cache 9749MB；端口 108 条 IPv4/IPv6；启动项 7条；hosts 可读。

## Phase 2B 交付一览

| 改造 | 落点 | 关键结果 |
|---|---|---|
| 核心组件管理升级 | `src-tauri/src/components.rs` · `src/pages/platform/Components.tsx` | `resolve_component_binary(id,&AppConfig) -> ResolvedComponent{id,path,installed,source(custom\|managed\|missing),version,versionSource}`；三级路径优先级 `componentPaths[id]`（缺失不回落）→ `<componentRoot>/<id>/<exe>` → legacy `<componentRoot>/<exe>`；版本探测 3s 超时（`mihomo -v` / `aria2c --version` / `yt-dlp --version` / `ncmdump -v` / `ffmpeg -version` / `pandoc --version`）；官方直链 + SHA-256 全量固定（mihomo v1.19.36 zip、yt-dlp 2026.12.12 exe、ncmdump 2.0.1 x64 zip、ffmpeg latest zip；aria2 1.37.0 win-64bit zip 官方 API 未发布 digest，已实测固定 `67d01530…b288`）；流式下载 `.part`、进度事件 `useful-tool://component-progress`（phase `downloading`/`verifying`/`extracting`/`done`/`error`，字段 `percent`/`speedBps`/`etaSec`）、SHA-256 校验、zip（防 ZipSlip）/gz/裸 exe 原子解压到目标；探测 `127.0.0.1:mixedPort` 可连则走代理下载；新增 `components_resolve`、`components_check_versions`、`components_cancel_download`（后端取消令牌清理 `.part`）与 `force` 强制更新，`components_list`/`components_download` 改接 `AppState`。 |
| 系统代理引擎（Mihomo） | `src-tauri/src/proxy.rs` · `src/pages/network/Proxy.tsx` | 订阅管理（`profiles.json` + `profiles/<id>.yaml`，URL 导入 / 本地 YAML 导入 / 选择 / 删除 / 更新）；`merge_mihomo_config` 图形设置权威深合并 `rawConfig` 片段 + 外部控制器强制 `127.0.0.1`；`parse_extra_cli_args` 安全词法；`SidecarManager` 普通权限启动 `mihomo -d <dataDir>/mihomo -f runtime-config.yaml`（带日志捕获 `spawn_with_logging` 写 `module="proxy"`）；Clash REST 客户端（Bearer `secret`，`/proxies`、`PATCH /configs` mode、`PUT /proxies/:group`、`/proxies/:name/delay` 并发测速、`/traffic` NDJSON）；WinINet 系统代理（HKCU `Internet Settings` + `InternetSetOptionW` 39/37，首次开启快照 `<dataDir>/proxy-backup.json`，关闭/安全退出强制还原，`staleBackup` 启动检测 + `proxy_cleanup_stale` 一键清理）；TUN 模式经 ut-helper `proxy.tun_enable/disable`；事件 `useful-tool://proxy-status` / `useful-tool://proxy-traffic`；17 个 `proxy_*` 命令（`proxy_get_state`/`proxy_start`/`proxy_stop`/`proxy_restart`/`proxy_set_mode`/`proxy_select_node`/`proxy_delay_test`/`proxy_refresh_state`/`proxy_set_system_proxy`/`proxy_set_tun`/`proxy_cleanup_stale`/`proxy_subscriptions_list`/`proxy_subscription_save`/`proxy_subscription_delete`/`proxy_subscription_select`/`proxy_subscription_update`/`proxy_import_yaml`）。 |
| 强化下载器引擎（Aria2 · Motrix 能力） | `src-tauri/src/downloader.rs` · `src/pages/media/Downloader.tsx` | 内置托管 / 外部 RPC（仅 loopback）双模式；`synthesize_aria2_conf` 图形值权威 + `rawConfig` 覆盖 + `find_free_rpc_port`/`choose_aria2_port`（`auto-shift`/`prompt`/`fail`）；完整 JSON-RPC 2.0 客户端（`addUri` 透传 `header`/`referer`/`user-agent`/`cookie`/`dir`/`out`、`addTorrent` base64、`pause`/`unpause`/`remove`/`forceRemove`、`tellActive`/`tellWaiting`/`tellStopped`、`tellStatus`、`getGlobalStat`、`changeGlobalOption` 限速热生效）；Tracker 订阅拉取清洗去重合并持久化 `<dataDir>/aria2/trackers.txt` 并经 `changeGlobalOption` 注入；`aria2_open_task_folder` `explorer /select`；事件 `useful-tool://aria2-status`；19 个命令 `aria2_get_state`/`aria2_start`/`aria2_stop`/`aria2_restart`/`aria2_list_tasks`/`aria2_get_task`/`aria2_add_uri`/`aria2_add_torrent`/`aria2_task_action`/`aria2_pause`/`aria2_unpause`/`aria2_remove`/`aria2_force_remove`/`aria2_get_global_stat`/`aria2_change_global_option`/`aria2_set_global_limit`/`aria2_sync_trackers`/`aria2_get_trackers`/`aria2_open_task_folder`。 |
| 网页视频引擎（yt-dlp） | `src-tauri/src/video.rs` · `src/pages/media/VideoDownload.tsx` | `--dump-single-json --no-warnings --skip-download` 解析 `VideoInfo`（`formats`/`subtitles` 等）；`build args` 支持 `--proxy`（`mihomo`/`system`/`none`）、`--cookies-from-browser`、格式 / 纯音频提取 / embed subs / thumbnail / metadata / 文件名模板 / 输出目录 `moduleDirs.ytdlpDownload`，ffmpeg 探测注入 `--ffmpeg-location` 或 `E_FFMPEG_MISSING` 提示；串行队列 + `watch` 取消 + stdout/stderr 行解析进度、事件 `useful-tool://video-task` / `useful-tool://video-log` / `useful-tool://video-queue`；插件 `useful.video-downloader` 禁用拒绝启动并在 config 变化时取消进行中队列；8 个 `video_*` 命令（`video_get_engine_status`/`video_parse_url`/`video_enqueue_download`/`video_cancel`/`video_get_queue`/`video_clear_finished`/`video_remove_task`/`video_open_output`）。 |
| 音乐解锁引擎（ncmdump） | `src-tauri/src/ncm.rs` · `src/pages/media/NcmUnlock.tsx` | 递归展开 `.ncm`；同名策略 `skip`/`overwrite`/`rename`（` (1)` 追加）；`build_ncmdump_args` 过滤 v2.0.1 不存在的 `--recursive`/`--keep-metadata`/`--keep-cover`/`--threads` 与危险参数，只传 `-o <staging> ...extra <source>`；`Semaphore` worker 池并发 = `threads` 1..32；输出目录统一 `ncmOutput`（不存在自动创建，旧 `ncmSameSource` 字段仅兼容反序列化、不参与路径决策）；120s 超时 + `watch` 取消；状态 `waiting`/`decrypting`/`done`/`failed`/`skipped`/`cancelled`；事件 `useful-tool://ncm-task` / `useful-tool://ncm-queue`；插件 `useful.ncm-unlock` gating；9 个 `ncm_*` 命令（`ncm_expand_paths`/`ncm_enqueue`/`ncm_start`/`ncm_get_queue`/`ncm_cancel_all`/`ncm_clear_finished`/`ncm_remove_task`/`ncm_open_output`/`ncm_get_engine_status`）。 |
| ut-helper Phase 2B · TUN 托管 | `crates/ut-helper/src/main.rs` · `src-tauri/src/helper_client.rs` · `src-tauri/src/lib.rs` · `src-tauri/src/tray.rs` · `docs/HELPER_PROTOCOL.md` | `proxy.tun_enable` params 仅 `{binary,config,dataDir,mainPid}`：`dataDir` 绝对存在且含 `mihomo` 目录、`config` canonical parent == `dataDir/mihomo`、`binary` 绝对存在且文件名 `mihomo.exe`（忽略大小写）+ 头两字节 `MZ`、`mainPid>0` 且 ≠ helper、多余字段 `E_INVALID_PARAMS`；固定 argv `-d <dataDir> -f <config>`；独立 Job Object `KILL_ON_JOB_CLOSE`；helper 回包后驻留监听主进程 PID（`OpenProcess(SYNCHRONIZE)`）与 stop 文件 `<dataDir>/mihomo/tun.stop`，触发后 `TerminateJobObject` + 清理并删 stop 文件；`proxy.tun_disable` params 仅 `{dataDir}`；`helper_client` 导出 `build_tun_enable_params`/`request_tun_disable`/`clear_tun_stop`/`tun_stop_file`；`call_helper_elevated` 对 `proxy.tun_enable` 成功即返回不等 helper 退出；`--describe` `phase="2B"`；`lib.rs` 退出钩子 `proxy::shutdown_for_exit` 强制还原系统代理 + 停 sidecar + TUN stop；托盘核心区「系统代理：已开启（点击关闭）/ 已关闭（点击开启）」真实切换与刷新。 |
| 前端桥接与页面接真（2B） | `src/lib/bridge.ts` · `src/pages/network/Proxy.tsx` · `src/pages/media/{Downloader,VideoDownload,NcmUnlock}.tsx` · `src/pages/platform/Components.tsx` · `src/components/EngineSettingsDrawer.tsx` · `src/components/bento/{core-widgets,plugin-widgets}.tsx` | `bridge.ts` 新增 `proxy`/`downloader`/`video`/`ncm` 命名空间与全部 TS 类型 + 浏览器 fallback mock；Proxy / Downloader / VideoDownload / NcmUnlock / Components 页面与 `EngineSettingsDrawer`（Tracker 同步真调用）`isTauri` 门控接真；Bento `core.proxy`/`core.downloads`/`video`/`ncm` 卡接真实数据与动作；浏览器演示行为 100% 保留。 |

**Gate P2B**：`cargo fmt --all -- --check` 通过；`cargo check --workspace --all-targets` 0 error；`cargo test --workspace` **357 passed / 0 failed**（useful-tool lib 323 + ut-helper 34）；`pnpm typecheck` 0 error；`pnpm build` 成功；`pnpm smoke`（Web 回退）**76 passed / 0 failed**。模块测试数：components 27、proxy 24、downloader 41、video 41、ncm 42、campus_auth 39、ut-helper 34、helper_client 19。tauri build 体积与实跑验证见「验证」段 Phase 2B Gate。

## Phase 2A-fix 交付一览

| 改造 | 落点 | 关键结果 |
|---|---|---|
| 校园网多网关后端升级 | `src-tauri/src/campus_auth.rs` | `{{timestamp_ms}}` 单请求冻结；变换管线 `{{password\|transform[:arg]}}`：`rc4_hex:<var_or_key>`（明文 trim、密钥 UTF-16 码元周期 256 字节、标准 RC4 KSA+PRGA、每码元与 `sbox[c]` 异或 `{:02x}` 小写 hex、空密钥 fail-closed）、`base64`、`md5_hex`、`url_encode`；预设 `drcom`/`sangfor`/`custom`（`campus_auth_list_presets`、`campus_auth_apply_preset(presetId,gatewayUrl)`）；深信服默认 `http://1.1.1.4`，`POST <gateway>/ac_portal/login.php` 表单 `opr=pwdLogin, userName={{account}}, pwd={{password\|rc4_hex:timestamp_ms}}, auth_tag={{timestamp_ms}}, rememberPwd=1` + 四请求头（Content-Type / X-Requested-With / Origin / Referer）；响应忽略 MIME UTF-8→GBK 提取 JSON，`success:true` 成功、`success:false` 取 `msg` 归类业务拒登 `businessRejected` 并停止指数退避不自动重试；注销 `opr=logout`（可模板覆盖 `logoutUrl`/`logoutForm`）接入「断开认证」；探活 URL 内置 gstatic `generate_204` / msftconnecttest `redirect` 可切换并持久化 `<dataDir>/campus-auth-network.json`；所有探活/登录/注销/诊断 client 显式 `.no_proxy()`；`GetAdaptersAddresses` 枚举 IPv4 网卡（`friendlyName`/`description`/`ipv4`/`isUp`/`isVirtual`/`isRndis`/`recommended`/`ifIndex`）`campus_auth_list_network_adapters`，绑定网卡每请求动态重取 IPv4 `local_address`，断开/不存在直接安全离线；诊断命令 `campus_auth_diagnose_probe` / `campus_auth_diagnose_login` 返回脱敏报告；无任何真实手机号/学号/密码，未引用 campus-net。 |
| 校园网认证页升级（2A-fix） | `src/pages/network/CampusAuth.tsx` | 新增预设选择器 / 网关根地址 / 探活地址下拉 / 绑定网卡下拉 / 诊断探活与试登按钮 / 暗色终端输出；无任何真实手机号学号密码，未引用 campus-net。 |

## Phase 2C 交付一览

| 改造 | 落点 | 关键结果 |
|---|---|---|
| 离线剪贴板历史 | `src-tauri/src/clipboard.rs` · `src/pages/file/Clipboard.tsx` · `src/components/bento/core-widgets.tsx` | Win32 消息窗（`HWND_MESSAGE`）+ `AddClipboardFormatListener` 事件驱动、零轮询；文本 / 链接 / 代码 / 图片（CF_DIB→PNG 落盘+缩略图）/ `CF_HDROP` 文件列表；前台进程敏感应用过滤（`GetForegroundWindow`+`QueryFullProcessImageNameW`）、`ExcludeClipboardContentFromMonitorProcessing` 与 `CanIncludeInClipboardHistory=0` 隐私格式跳过；`clipboard_guard_write(text, ttl_ms)` 自忽略标记 + 到期内容一致才清空；`<dataDir>/clipboard/history.json` 原子持久化、默认 500 条 LRU、置顶免疫、搜索/类型筛选/删除/清空、回贴抑制、`useful-tool://clipboard-updated` 事件；10 个命令。 |
| OpenList 多网盘 | `src-tauri/src/cloud_drive.rs` · `src/pages/file/CloudDrive.tsx` · `src/components/bento/plugin-widgets.tsx` | OpenList v4.2.10 独立 `openlist.exe`（SidecarManager Job Object、普通权限、仅 `127.0.0.1`）；首次初始化随机管理员密码经 `admin set` 设置并以 DPAPI 加密存 `<dataDir>/secrets/openlist.dpapi`；本地 HTTP 客户端强制 `.no_proxy()`，登录/续期 JWT、存储列表、目录分页、搜索、直链、本地挂载；WebDAV 地址与开关状态；11 个命令；AGPL-3.0 隔离边界见 `THIRD_PARTY_NOTICES.md`。 |
| 离线格式转换 | `src-tauri/src/converter.rs` · `src/pages/file/Converter.tsx` · `src/components/bento/plugin-widgets.tsx` | 内置图片互转（PNG/JPEG/WebP/BMP/ICO/GIF/TIFF，质量/缩放）与 JSON↔YAML↔TOML↔CSV、Markdown→静态 HTML；重型 `ffmpeg`（`-progress pipe:1` 真实进度/速度、硬件加速预设、失败提示 CPU 回退）与 `pandoc`（参数组装/白名单过滤）；缺引擎返回 `E_ENGINE_MISSING` 驱动组件下载提示条；队列、单任务/全队列取消、冲突策略 rename/overwrite/skip、输出目录策略、`useful-tool://converter-task` / `converter-queue` 事件；9 个命令。 |
| 多浏览器书签 | `src-tauri/src/bookmarks.rs` · `src/pages/file/Bookmarks.tsx` · `src/components/bento/plugin-widgets.tsx` | Chromium 系（Chrome/Edge/Brave/Vivaldi）`User Data/*/Bookmarks` 与 Firefox `places.sqlite`（先复制临时目录再只读打开）自动发现；Netscape HTML 导入/导出；规范化 URL 去重；有界并发死链扫描（HEAD→GET Range 回退、8s 超时、取消、`ok/redirect/dead/restricted` 分级、进度事件）；Chromium 清理自动备份 `<dataDir>/bookmarks-backups/` + 原子回写 + 最近备份恢复；置顶收藏 `pinned-bookmarks.json` 与 `open-bookmark` 仅 http/https 白名单；16 个命令。 |
| 组件管理器补齐 | `src-tauri/src/components.rs` | OpenList v4.2.10 `openlist-windows-amd64.zip`（SHA-256 `e5317fb1…7c81`）+ Pandoc 3.15 `pandoc-windows-x86_64.zip`（SHA-256 `e2a4ef90…1247`）官方源与校验；OpenList 安装后同步保存上游 LICENSE 到 `<componentRoot>/openlist/LICENSE`；Pandoc 嵌套 zip 内 exe 定位。 |
| 前端桥接与页面真接线（2C） | `src/lib/bridge.ts` · `src/pages/file/{Clipboard,CloudDrive,Converter,Bookmarks}.tsx` · `src/components/bento/{core-widgets,plugin-widgets}.tsx` · `src-tauri/src/lib.rs` · `src-tauri/src/tray.rs` | `bridge.ts` 新增 4 命名空间 46 命令 + 6 事件订阅 + 全量浏览器 mock；四页 `isTauri` 门控接真；Bento `core.clipboard` 回贴、`cloud-drive` WebDAV 开关、`file-converter` 选文件、`bookmarks` 置顶；托盘「打开剪贴板」跳转与 WebDAV 勾选真实刷新；`app_set_config`/`app_reset_config` 接入 cloud/converter/bookmarks 生命周期钩子。 |

**Gate P2C**：`cargo fmt --all -- --check` 通过；`cargo check --workspace --all-targets` 0 error；`cargo test --workspace` **451 passed / 0 failed**（useful-tool lib 414 + ut-helper 37）；模块单测：clipboard 16、converter 24、bookmarks 26、cloud_drive 15、proxy 27、components 30、campus_auth 39、ut-helper 37；`pnpm typecheck` 0 error；`pnpm build` 成功；`pnpm smoke`（Web 回退）**77 passed / 0 failed**。

## Phase 2C-Hotfix 交付一览

| 修复 | 落点 | 关键结果 |
|---|---|---|
| MemReduct 级内存清理 | `crates/ut-helper/src/main.rs` · `src-tauri/src/memory.rs` · `src/pages/system/MemoryCleaner.tsx` · `src/components/bento/core-widgets.tsx` | 启用 `SeProfileSingleProcessPrivilege` / `SeIncreaseQuotaPrivilege` / `SeDebugPrivilege`（单项失败不阻断）；严格按 `working_set`(`MemoryEmptyWorkingSets=2`) → `modified_page_list`(3) → `system_file_cache`(`SystemFileCacheInformation=21`+`SetSystemFileCacheSize(MAX,MAX,0)`) → `standby_list`(4) → `low_priority_standby_list`(5) 顺序执行，末尾尝试 `SystemCombinePhysicalMemoryInformation=130`（旧系统静默跳过）；清理后等待 150ms 再采样 `GlobalMemoryStatusEx`+`GetPerformanceInfo`，返回「已用物理内存释放量」与「待机/系统缓存释放量」，在内存页、`core.memory` 卡片与日志中真实呈现。 |
| 命令行黑框消除 | `crates/ut-helper/src/main.rs` · `src-tauri/src/{helper_client,startup,window_commands,sidecar,components,downloader,video,ncm,proxy,cloud_drive,converter}.rs` · `package.json` | `ut-helper` 补 `windows_subsystem="windows"`（release）；全仓库 `Command::new` 统一 `CREATE_NO_WINDOW`；`package.json` 新增 `tauri:build:exe` = `tauri build --no-bundle`；README 注明 release 免安装运行方式。 |
| 无边框窗口拖动 | `src/components/AppShell.tsx` · `src-tauri/capabilities/default.json` | 顶栏/品牌区/面包屑空白挂 `data-tauri-drag-region`；`onMouseDown` 兜底 `startDragging()`（跳过 `button/input/a/select/textarea/[data-no-drag]`）；双击空白切换最大化/还原；窗口权限四项齐全。 |
| 校园网真实连接详情 | `src-tauri/src/campus_auth.rs` · `src/pages/network/CampusAuth.tsx` | `GetAdaptersAddresses` 采集 IPv4/默认网关/DNS/物理 MAC/名称与描述；`CampusAuthStatus` 始终填充 `localIp`/`adapterName`/`gatewayIp`/`dnsServers`/`macAddress`（绑定优先，否则推荐活跃物理网卡）；页面清除假数据、Tauri 模式全真实展示；「绑定网卡」与「探活地址」折叠进默认收起的「高级网络选项」；smoke 适配折叠。 |
| Clash 订阅校验与热重载 | `src-tauri/src/proxy.rs` · `src/pages/network/Proxy.tsx` | 订阅拉取带 `clash.meta` UA、跟随重定向、解析 `Subscription-Userinfo`；严格校验 Clash YAML（非空 `proxies` 或 `proxy-providers`），Base64/HTML/损坏 YAML 返回 `E_SUBSCRIPTION_NOT_CLASH_YAML` 且不保存；`merge_mihomo_config` 保留 `proxies`/`proxy-groups`/`proxy-providers`/`rule-providers`/`rules`；运行中 `PUT /configs?force=true` 热重载（失败回退重启）+ `/proxies`/`/providers/proxies` 刷新与 1s/3s/6s 补刷；未启动静态 YAML 预览；过滤 `DIRECT`/`REJECT`/`PASS`/`PASS-RULE` 等内置项并提取真实策略组；Proxy 页新增策略组切换/独立测速/内联错误。 |

## Phase 2C-Hotfix2 交付一览

| 修复 | 落点 | 关键结果 |
|---|---|---|
| 全站页头统一 | `src/components/ui.tsx` · 6 个引擎业务页 | `PageHeader` 左右双栏不折行；只读引擎状态胶囊与标题同行；右侧最多三槽：辅助操作 → 主按钮 → 「引擎设置」固定最右；「重启内核」统一为「重启引擎」。 |
| 书签 Bento 原生唤起 | `src/components/bento/plugin-widgets.tsx` · `src-tauri/src/bookmarks.rs` | 卡片读取真实置顶/书签数据，桌面态直接 `bookmarks_open_url`；裸域名自动补 `https://`；Windows 改用 `ShellExecuteW(open, SW_SHOWNORMAL)`，失败返回明确错误并 Toast。 |
| 组件下载进度与 OpenList 启停 | `src/pages/platform/Components.tsx` · `src-tauri/src/components.rs` | 事件按组件 ID 独立进度槽 + 单调非递减；后端同组件并发下载锁 `E_DOWNLOAD_IN_PROGRESS`；Tauri 不启动演示定时器；OpenList 开关直接走 `cloud_drive_start/stop`，插件禁用明确提示。 |
| Aria2 启动与未启动态 | `src-tauri/src/downloader.rs` · `src/pages/media/Downloader.tsx` | 启动前创建下载目录/`aria2.session`，conf 审计 Windows 非法选项；5 秒轮询每轮 `try_wait`，秒退立即返回 `E_ARIA2_EXITED` 与 stderr；错误横幅 16px 间距 + 内联「立即启动 Aria2」；Tauri 未运行清空峰值/演示折线与上传占位，刷新移入任务列表工具栏。 |
| yt-dlp 稳定性 | `src-tauri/src/video.rs` · `src/pages/media/VideoDownload.tsx` | 默认不使用浏览器 Cookie，新增本地 `cookies.txt` 导入；`PYTHONUTF8`/`PYTHONIOENCODING`/`Stdio::null`/`--no-color --newline --windows-filenames --encoding utf-8`；下载前建目录；字幕默认不勾，勾选加 `--sleep-subtitles 2`，429 自动去字幕重试保视频；Cookie 锁库中文提示 + 一键无 Cookie 重试；修复重复 ERROR 与 `[ERROR] ` 空格；移除失效抖音示例。 |
| 音乐解锁统一输出目录 | `src-tauri/src/ncm.rs` · `src/pages/media/NcmUnlock.tsx` · `EngineSettingsDrawer.tsx` | 移除同源目录开关；一律写入 `moduleDirs.ncmOutput` 并自动 `create_dir_all`；旧 `ncmSameSource` 仅兼容反序列化、不参与路径；页面/抽屉输出目录双向绑定并支持选择器。 |
| 纯 Rust PDF 提取与格式真相源 | `src-tauri/src/converter.rs` · `src/lib/converter-formats.ts` · `src/pages/file/Converter.tsx` | `pdf-extract` 在 `spawn_blocking` 内提取 PDF→TXT/Markdown（UTF-8、分页/空行整理、Markdown `---` 分页）；`E_PDF_NO_TEXT_LAYER` / `E_PDF_ENCRYPTED`；`.pdf` 只允许 TXT/Markdown；文档格式不含 PDF 且排除自身；顶部胶囊批量套用兼容文件、混合态不覆盖；行内下拉暗色 `colorScheme`。 |
| OpenList 401 与动态挂载 | `src-tauri/src/cloud_drive.rs` · `src/pages/file/CloudDrive.tsx` · `src/lib/bridge.ts` | `admin set` 与 `server` 统一绝对 `--data`，严格校验退出码/stderr/成功标记；首次 401 自动停服→重设密码→重启→重登；WebDAV 副标题仅在运行且启用时显示已开启；驱动列表 Schema 动态表单 + 存储 create/update/enable/disable/delete + 本地控制台入口。 |
| 全站文件拖拽视觉 | `src/hooks/useTauriFileDrop.ts` · `src/lib/bridge.ts` · `Converter.tsx` · `NcmUnlock.tsx` | 完整监听 `enter/over/leave/drop`，按 `devicePixelRatio` 换算坐标；珊瑚橙虚线高亮 + 「松开鼠标导入文件」；拖离还原；松手 Toast；格式转换/音乐解锁接入并保留浏览器拖拽。 |
| 系统代理自动拉起与组件路径 | `src-tauri/src/proxy.rs` · `src-tauri/src/app_state.rs` | 开启系统代理前若已安装但未运行，自动启动 mihomo 并最多 3 秒等 `mixedPort`；失败透出具体原因；非便携默认 `componentRoot=<dataDir>/bin`。 |
| 托盘稳定性 | `src-tauri/src/tray.rs` · `src-tauri/src/memory.rs` | 编译期内嵌 `icons/32x32.png` 解码为 RGBA（不依赖运行期路径/default_window_icon）；菜单签名缓存 Diff，签名一致跳过 `set_menu`；移除内存遥测每 2 秒刷新托盘的高频调用。 |
| 移除设计规范页 | `src/lib/routes.ts` · `src/App.tsx` · `src/components/AppShell.tsx` · `scripts/smoke.mjs` | 删除 `#/design-system` 路由、侧栏/命令面板入口、页面组件与 smoke 断言；旧 hash 自动回落到工作台；全局 CSS / Design Tokens 不动。 |

## Phase 2C-Hotfix2.1 交付一览

### 引擎与日志收口

| 修复 | 落点 | 关键结果 |
|---|---|---|
| Aria2 `rpc-secret` 与删除/种子 | `src-tauri/src/downloader.rs` · `src/pages/media/Downloader.tsx` | 空 secret 自动生成 32 hex 持久化，conf 不写空值；`forceRemove → removeDownloadResult → saveSession` 两段幂等删除 + `removed` 过滤；`aria2_add_torrent_file` 校验扩展名/≤32MB 并 Base64 导入；下载器双 Tab + `useTauriFileDrop` 种子直投 + 删除乐观移除。 |
| OpenList `admin set` 判定 | `src-tauri/src/cloud_drive.rs` | v4.2.10 参数顺序核验；退出码 0 + ANSI 清理后无 `FATA/ERRO/Usage:/unknown flag/Error:` 即通过；失败写 `cloud_drive` ERROR 日志并脱敏摘要；补 `init_status`/`init/setup` 首启管理员初始化。 |
| yt-dlp Cookie 与封面 | `src-tauri/src/video.rs` · `src/pages/media/VideoDownload.tsx` | `cookieMode=auto` 按站点路由（公开站空 Cookie、强依赖站 cookies.txt/Edge/Chrome）、`cookieDefaultBrowser`/`cookieDomains`；封面默认不勾，封面转码失败自动去参数重试保视频，`--ffmpeg-location` 固定注入。 |
| 深度内存清理 | `crates/ut-helper/src/main.rs` · `src-tauri/src/memory.rs` · `src/pages/system/MemoryCleaner.tsx` | Mem Reduct 5 步顺序 + `NtQuerySystemInformation(80)` 真实待机统计 + 特权/NTSTATUS 错误透出；`elevated/cacheAvailable/standbyAvailable`；未提权显示「系统缓存/待机：未提权跳过」+ 一键提权。 |
| 日志中心真实流 | `src-tauri/src/logs.rs` · `src/pages/platform/Logs.tsx` · `src/lib/bridge.ts` | Tauri 桌面态彻底移除模拟定时器与假日志；`logs_modules`/`logs_export` + 真实 query/subscribe/clear/export；空态与模块/级别/搜索基于真实环形缓冲。 |

### 响应式与版面精修（Hotfix2.1-UI）

| 修复 | 落点 | 关键结果 |
|---|---|---|
| 窗口与外壳防线 | `src-tauri/tauri.conf.json` · `src/components/AppShell.tsx` · `src/index.css` | 主窗口最小 **760×560**；TopBar 面包屑单行截断、搜索框弹性收缩、右侧控件 `shrink-0`；Sidebar 三段 Flex（Brand / 可滚动 nav / 底部引擎卡），<1080px 自动 64px 图标栏 + 手动展开；`#ut-main` 声明 `container-type:inline-size; container-name:main`。 |
| PageHeader 防骑标题 | `src/components/ui.tsx` | 标题/眉标/按钮同一 Flex 行且按钮组可整体换行；简介移出双栏、独占整行（`max-w-[960px]`），任何宽度不被按钮挤压成竖条。 |
| 多栏与卡片防溢出 | Proxy / Downloader / Video / NcmUnlock / Clipboard / CloudDrive / Dashboard | 基于 `<main>` 容器查询降列：Proxy 顶部/底部件 12→1；Downloader 4 KPI→2×2、任务表内滚；Video 队列表内滚；NCM/Clipboard/Cloud 双栏→单列、KPI→2×2、文件表窄屏隐藏低优先列；Bento 渲染层 ≥960→4 / 560–959→2 / <560→1（持久化 4 列配置不变）。 |
| 书签 & 校园网减法 | `src/pages/file/Bookmarks.tsx` · `src/pages/network/CampusAuth.tsx` | 书签页头三按钮统一、移除假只读标签、文案与数字单源（来源行合计=体检总数）、<760 单列；校园网删除在线时长/守护参数/阈值重复、连接详情并入左卡、3 列指标防撞、<760 单列。 |
| 全站多视口防崩 Smoke | `scripts/smoke.mjs` | 1440×900 / 1024×720 / 760×720 遍历 9 核心页：无横向溢出、面包屑单行≤32px、PageHeader 按钮不与标题/眉标相交、简介宽度≥内容区 75%、侧栏底部不遮导航、Proxy「添加订阅」不越卡右界。 |

## Phase 2C-Hotfix2.2 交付一览

| 修复 | 落点 | 关键结果 |
|---|---|---|
| 组件管理防卡顿 | `src-tauri/src/components.rs` · `src-tauri/src/async_util.rs` · `src/pages/platform/Components.tsx` | 组件命令全部 async，文件/版本探测走 `spawn_blocking` 并行；版本指纹缓存键 `(id, canonical_path, size, mtime_ms)`，尺寸/时间不变 0ms 命中，下载或手动重检失效；同路径 `tokio::sync::Mutex` single-flight + 列表 750ms TTL；前端模块级 SWR 首帧直出、请求序号丢弃过期回包、刷新/检测/启停/下载全部 pending 防连点。 |
| 高频探测异步化 | `memory.rs` · `sidecar.rs` · `startup.rs` · `network_tools.rs` | 28 个命令 async 化，阻塞段 `run_blocking`；内存遥测/sidecar 列表 400ms TTL + single-flight，清理/启停主动 bust；`std::sync::Mutex` 不跨 await。 |
| React 可中断切页 | `src/lib/app-context.tsx` · `src/components/AppShell.tsx` | `navigate`/`hashchange` 走 `startTransition`；Sidebar/TopBar memo + 显式 props，AppShell 根不订阅 context；快速连点 30 次最终路由正确、侧栏/顶栏不重建、0 pageerror。 |
| 多网盘内嵌教程 | `src/pages/file/CloudDrive.tsx` | 添加挂载弹窗左表单 + 右教程面板（<760 手风琴）；阿里云/百度/夸克/OneDrive/WebDAV/本地 6 类 3 步教程实时联动；mount_path 自动前导 `/`、root 默认值、错误中文化；空态与弹窗教程入口、OpenList 存储页外链、115/123/PikPak 兜底。 |

## Phase 2D-0 无人值守收口

| 里程碑 | 交付 | 关键结果 |
|---|---|---|
| M1 容错与全站响应式 | `src/components/ErrorBoundary.tsx` · `AppShell.tsx` · 剩余 9 页 | 内容区页面级 ErrorBoundary（重试/返回工作台/复制报错，侧栏顶栏不白屏、切页重置）；网络工具/格式转换/开机自启/文件哈希/局域网互传/二维码/插件中心/日志中心/全局设置全部容器查询防崩；smoke 三视口覆盖 **全站 19 页**。 |
| M2 Ctrl+K 快捷指令 | `src/components/AppShell.tsx` · `scripts/smoke.mjs` | 页面索引 20 条 + 中文/英文/别名/拼音首字母模糊匹配；10 个即时动作（内存清理、系统代理、校园网认证、主题、侧栏折叠、三引擎重启、新建下载/视频）；最近使用 localStorage 5 条；完整键盘/ARIA 支持。 |
| M3 冷启动与开屏 | `tauri.conf.json` · `lib.rs` · `index.html` · `SplashOverlay.tsx` · `Settings.tsx` | 主窗口 `visible:false` + 匹配底色 + 1500ms Rust 强制显窗兜底；index.html 在 React 前按主题设置底色；500ms Editorial 开屏（点击/Esc 跳过、reduced-motion/webdriver 跳过）；设置新增「启动时显示开屏入场动效」并持久化。 |
| M4 安全备份与自检 | `src-tauri/src/config.rs` · `diagnostics.rs` · `Settings.tsx` · `Components.tsx` | 配置快照导出强制脱敏（rpcSecret/cookiesFile/adminPassword/engineAdvanced/mihomo.secret），导入严格 Schema + 自动 `.bak` + 保留本机密钥；环境自检检查 7890/6800/5244 端口、7 组件、数据目录写权限与 ut-helper，组件页 Modal 展示绿黄红建议。 |

## Phase 2D-0.1 / 2D-0.2 窄窗收口

- `Downloader` 页头统一为「重启引擎 + 引擎设置」两按钮，状态胶囊独立标题下方；空队列 KPI 显示「空闲」，快速输入条 `min-w-[220px] flex-wrap`。
- `MemoryCleaner` 上半区与下半区均按 `<main> < 820px` 单列；规则卡阈值文案拆分、快捷键行防出界；释放明细容量 `shrink-0 whitespace-nowrap`，原理代码窗 `overflow-x-auto`。
- `Components` 宽容器五列网格首列 `minmax(180px, 1.8fr)`；窄容器隐藏表头改流式卡片，路径改为全宽单行 `truncate` 路径条；扩展卡上下全宽；`translucenttb` 扩展卡与底部健康检测防撞。
- `CloudDrive` OpenList 服务卡 `flex-wrap justify-between`，按钮组 `flex-wrap shrink-0`，控制台按钮精简为「打开本地控制台」。
- `Logs` 终端工具栏 `whitespace-nowrap` + 按钮分组换行；窄容器双行日志正文、`overflow-wrap:anywhere`，宽容器单行分栏。
- `scripts/smoke.mjs` 三视口覆盖 **20/20 页**，新增引擎设置对齐、内存修改按钮零裁切、路径/徽标单行、日志正文零横向截断、组件名/版本与 OpenList 状态/版本零相交断言。

## Phase 2D-1 外部本地插件运行时

| 能力 | 落点 | 关键结果 |
|---|---|---|
| 本地插件安装 / 授权 / 卸载 | `src-tauri/src/plugin_install.rs` · `app_state.rs` · `plugins.rs` · `Plugins.tsx` | 支持目录或 `.zip`；`plugin_inspect_local` 返回 manifest 摘要、权限、allowedHosts、工作台卡片、托盘项、SHA-256、valid/policyBlocked；`plugin_install_local` 强制逐项授权、防 Zip-Slip、原子安装 `<dataDir>/plugins/<id>/` 并持久化 `pluginGrants`；`plugin_uninstall_local` 仅允许外部插件并清理目录 / KV / 授权 / 侧栏 / 托盘 / 工作台卡片。外部 `origin` 由扫描目录硬标，manifest 篡改标记需重新授权。 |
| 受限 Host SDK | `src-tauri/src/plugin_host.rs` · `wallpaper_host.rs` · `LocalPluginHost.tsx` | `http.proxy` 初始 URL + 每跳重定向白名单、15s/30s 超时、文本 4MiB / 图片 25MiB 上限与审计；`system.wallpaper` 桌面 HKCU+SystemParametersInfoW、WebP 自动转 PNG、锁屏 WinRT 优先且失败给出中文提示，全程普通用户；`storage.kv` / `dialog` / 受控图片目录 / `tray.notify` / 主题 Token / `widget.*` 全部经 sandbox iframe `postMessage` 桥，不暴露原始 Tauri 全局。 |
| 今日壁纸 | `plugins-packages/wallpaper/` | 独立包（非 `plugins-builtin`）：Bing 每日 / Wallhaven 精选 / 本地画册三 Provider + 自定义 JSON 源预留；Editorial Minimalism 主页面与 Bento `1x1/2x1/2x2` 卡片；托盘「换一张壁纸」「每日自动换壁纸」；`PROVIDERS.md` 统一 `WallpaperProvider` / `ProviderRegistry` 接口。 |

**Phase 2D-1.1 壁纸终版热修**：图片统一按文件头魔数识别（PNG/JPEG/WebP/BMP），PNG 字节误存为 `.jpg` 时自动落到真实 `.png` 缓存路径；`http.downloadToCache` 按真实图片格式落盘；同 ID 本地插件支持安全覆盖更新；宿主新增 `src/styles/ut-plugin-base.css` 自动注入所有外部插件 iframe，统一 PageHeader / 按钮 / Tabs / 输入框 / Card 的 Editorial 组件语义；今日壁纸主页面已按 65%:35% 首屏双栏、380px 预览限高与暖炭信息栏重排。

**本地插件两步安装体验**

```powershell
pnpm plugin:pack:wallpaper      # → plugins-packages/dist/useful.wallpaper-1.0.0.zip + .sha256
```

1. 打开 `#/plugins` → 右上角「安装本地插件」→ 选择目录或 `.zip`（可在输入框填入 `plugins-packages/dist/useful.wallpaper-1.0.0.zip`）。
2. 「检查插件」→ 逐项勾选 8 项权限并确认 allowedHosts / SHA-256 / 工作台卡片与托盘项 → 「确认授权并安装」。安装后侧栏「拓展工具」出现「今日壁纸」，可进入 `#/local-plugin/useful.wallpaper`；工作台编辑 → 添加卡片可加入「今日壁纸」Bento 卡。

### 铁律（Phase 1 底座，Phase 1.5 / 1.6 / 1.7 / 1.8 延续）

- **界面同源**：Phase 1 零重写平移 Phase 0 定稿（含 `.bg-surface-dark` 作用域修复）；Phase 1.5 只做本指令的体验升级，继续只用 `tokens.css`。
- **主进程绝不整体提权**：主窗口普通用户运行，确保 Tauri v2 `onDragDropEvent` 文件拖拽不被 UIPI 拦截；提权只走 `crates/ut-helper` 的固定白名单。
 - **严格控界**：Phase 2A 实装 ut-helper + 内存清理 / 校园网认证 / 开机自启 / 网络工具；Phase 2B 已交付 Mihomo / Aria2 / yt-dlp / ncmdump 四项真实引擎、组件管理器真实下载解压、统一引擎设置抽屉真生效与托盘/Bento 联动，并同步完成 Phase 2A-fix 校园网多网关升级；Phase 2C 已交付剪贴板、OpenList 多网盘、离线格式转换、多浏览器书签与组件 openlist/pandoc 官方源；Phase 2C-Hotfix / Hotfix2 / Hotfix2.1 完成实机引擎、日志与全站响应式收口，Hotfix2.1-UI 锁定 760×560 最小窗口与容器查询布局。
- **双模桥接**：所有后端调用收口 `src/lib/bridge.ts`，浏览器下缓存内存演示数据，76 项 UI smoke 全过。

## 快速开始

环境：Node.js ≥ 20，pnpm 11。Tauri 桌面开发另需 Rust stable + MSVC Build Tools + WebView2。

```powershell
cd useful-tool
pnpm install
pnpm dev          # http://127.0.0.1:4173（另开一个终端跑下面的 smoke / shots）
pnpm build        # tsc --noEmit + vite build → dist/
pnpm preview      # 预览构建产物（默认 4173，先停 dev）
pnpm smoke        # Playwright 冒烟（需要本机 Edge，dev 或 preview 均 89/89）
pnpm shots        # 重拍 65 张最终截图（含 Phase 1.8 的 4 张新图，需要 dev 在 4173）
pnpm tauri:dev    # Tauri v2 桌面开发（beforeDevCommand = pnpm dev, devUrl = 127.0.0.1:4173）
pnpm tauri:build  # 打 Windows 安装包（NSIS/MSI 骨架）
pnpm tauri:build:exe  # 本地免安装 Release（target/release/useful-tool.exe + ut-helper.exe）
cargo test --manifest-path src-tauri/Cargo.toml --workspace   # Rust 单元测试
```

日常无黑框运行请使用 `target/release/useful-tool.exe`（同目录附带 `ut-helper.exe`）。

`pnpm smoke` 默认打 `http://127.0.0.1:4173`，可设 `SMOKE_BASE=http://127.0.0.1:4174` 测 preview。
`pnpm install` 完成后 `node_modules` 约 250MB；交付里的 `dist/` 可直接用 `pnpm preview` 看。

`vite.config.ts` 设置了 `base: './'`，`dist/` 是纯静态产物：用 `pnpm preview` 或任意静态服务器以 http 访问（浏览器对 `file://` 的 ES module 有 CORS 限制，不要直接双击打开）。
入口路由是 hash 形式：`http://127.0.0.1:4173/#/dashboard`、`#/proxy`、`#/plugins`……
顶栏的搜索框或 `Ctrl K` 可打开全局命令面板，跳到任意页面并支持快捷切换主题。

## 信息架构 · 5 大业务槽位 + 平台底座（20 条路由开箱即用）

> Phase 1.6：常驻自带核心 = 5 业务核心 + 4 平台底座，其余 8 个业务页面均为 `plugins-builtin/*/manifest.json` 预装插件，按 `sidebar.group` 动态挂载；以下为全部 20 条路由能力。

| 分组 | 路由 | 页面 | 关键交互状态 |
|---|---|---|---|
| 工作台 | `#/dashboard` | 工作台 | 4 列磁吸 Bento：默认 8 张核心/插件卡（proxy / memory / components / downloads / campus-auth / plugins / clipboard / bookmarks），拖拽 / 缩放 / 美化 / 卡片库 / 0 插件自愈 |
| 网络中心 | `#/campus-auth` | 校园网认证 | 在线→认证中→已认证状态机、模拟断网、DPAPI 凭据、心跳日志、模板导入 |
| 网络中心 | `#/proxy` | 系统代理 | 系统代理开关、规则/全局/直连、TUN 开关、节点选择、测速中、流量图 |
| 网络中心 | `#/network-tools` | 网络工具 | 一键修复（确认→执行→结果）、端口占用搜索/释放、Hosts 方案编辑 |
| 传输与媒体 | `#/downloader` | 下载器 | 任务表筛选、新建任务（链接/磁力/种子/cURL 解析回填）、任务详情抽屉、进度推进、全局限速、引擎设置 |
| 传输与媒体 | `#/video` | 网页视频 | 链接解析中→结果卡→清晰度/字幕选择→加入队列→yt-dlp 终端 |
| 传输与媒体 | `#/ncm` | 音乐解锁 | 拖拽区→文件队列→解密中→完成、输出目录与元数据选项 |
| 文件与效率 | `#/cloud` | 多网盘 | 挂载列表、文件浏览、搜索、直链复制、WebDAV 启停 |
| 文件与效率 | `#/converter` | 格式转换 | 拖拽区、目标格式选择、FFmpeg/Pandoc 按需下载、转换队列 |
| 文件与效率 | `#/bookmarks` | 书签管理 | 浏览器来源、扫描模拟（进度→死链/重复）、分类整理、清理所选 |
| 文件与效率 | `#/clipboard` | 剪贴板 | 搜索、类型筛选、置顶片段、敏感应用隐私过滤 |
| 系统维护 | `#/memory` | 内存清理 | RingGauge、一键释放动画、五类 Win32 可清理区域勾选（持久化）、阈值滑杆、定时清理、快捷键 |
| 系统维护 | `#/startup` | 开机自启 | 注册表/启动文件夹表格、启停 Toggle、风险 badge、定位/删除 |
| 底座与设置 | `#/plugins` | 插件中心 | 已安装 / 开发与规范 双 Tab、搜索与状态筛选、启用/固定侧栏图钉、manifest 详情抽屉、安装本地插件；全页仅 1 颗主按钮 |
| 拓展工具 | `#/plugin-hash` / `#/plugin-lan` / `#/plugin-qr` | 预装示例插件视图 | 文件哈希校验 / 局域网文件互传 / 二维码生成识别（宿主 Token 注入） |
| 底座与设置 | `#/components` | 组件管理 | 全局仓库目录、7 个组件本机 exe 路径覆盖/恢复托管路径、每行配置按钮、健康检测、按需下载进度、更新/停止 |
| 底座与设置 | `#/logs` | 日志中心 | 模块/级别筛选、搜索、终端、自动滚动、复制、导出 |
| 底座与设置 | `#/settings` | 全局设置 | 外观三主题、界面缩放 5 档、全局组件仓库目录、插件与安全（个人宽松/严格隔离 PluginPolicy 开关）、开机静默自启、托盘菜单配置器（三段式预览/显隐/排序/折叠/恢复默认）、便携模式、快捷键、配置导入导出 |

## 必看的 6 个关键交互状态

1. **浅 / 深色切换**：顶栏右上角太阳/月亮一键换肤；`#/settings` → 外观 三选一（浅色 / 深色 / 跟随系统），`localStorage` 持久化。暗色应用态完全由 DESIGN.md 的 surface-dark 系列 Token 同源映射。
2. **拖拽区**：`#/ncm` 的大拖拽区可点击选择文件 → 文件表 → 开始解锁顺序流转；`#/converter` 的拖拽区点选后加入 3 个示例文件并选目标格式；`#/plugin-hash` 有同样的拖拽体验。
3. **终端日志**：`#/logs` 的完整日志中心（模块 / 级别 / 搜索真实筛选、自动滚动、复制、导出）；`#/campus-auth`、`#/network-tools`、`#/video` 也各有暗色 code-window-card。
4. **组件下载管理**：`#/components` → ffmpeg 行点「下载」看进度条增长、速度/ETA、完成后变已安装；`#/converter` 顶部还有 FFmpeg 按需下载条。
5. **书签扫描模拟**：`#/bookmarks` → 点「开始扫描」看进度 → 结果统计（2,847 总 / 37 失效 / 128 重复）→ 死链 tab / 重复项 tab。
6. **插件中心与槽位侧栏**：`#/plugins` → 管理台行内启停/图钉固定（直接归入 network/media/files/system/extra 对应业务组，即时增减）、目标分组+状态组合筛选、`keywords` 搜索、挂载位置/原生绑定/策略状态；全页只有右上角 1 颗主按钮「安装本地插件」；五个业务组标题可折叠、状态持久化。

其它全局交互：`Ctrl K` 命令面板（模糊搜索 + 方向键 + Enter）、所有操作的 Toast 反馈、Modal / Drawer（Esc 关闭）、按钮禁用态、表格 hover、Switch / Slider / Tabs。

## 定稿前 4 处微调（2026-12-24）

1. **暗色态 surface-dark 卡片边界**：`--c-surface-dark` 全局 light = `#181715`、dark = surface-dark-soft `#1f1e1b`；`.bg-surface-dark` / `[data-surface="dark"]` 作用域内统一映射 `#1f1e1b`，并补 `1px solid rgba(250,249,245,.14)` inset outline；工作台内存环卡、侧栏「核心引擎」块、TerminalWindow 不再融进 `#181715` 画布。
2. **KPI 数值字体**：`.type-display-*` 与 `.ut-tnum` 统一 `font-variant-numeric: lining-nums tabular-nums`，修掉 `37%`、`5 / 7` 等数字高低不齐；Cormorant Garamond 实测含特性，无需回退（若换字体则数值位回退 Inter / JetBrains Mono）。
3. **侧边栏 1440×900 首屏可达**：导航项高 32、组距/标签间距收紧，`nav.scrollHeight === nav.clientHeight === 693`；插件中心、组件管理、日志中心、全局设置无需滚动即可点击。
4. **工作台去重与通用化**：移除页头重复的「一键释放内存」按钮（只保留内存环卡里的「释放 2.4 GB」）；顶部 4 张状态卡改为校园网 / 系统代理 / 核心组件 5 / 7 / 插件 3 / 3，不再和下方的内存与下载面板重复；另外，`全局设置 → 外观主题 → 工作台问候语` 可配置，默认「你好，欢迎回来。」，`localStorage` 持久化，无硬编码姓氏。

## 定稿微调 II · 浅色局部暗卡语义作用域（2026-12-24）

1. **作用域 Token（根治）**：`tokens.css` 把完整暗色语义变量表同时挂在 `:root[data-theme="dark"]`、`.bg-surface-dark`、`[data-surface="dark"]` 上。浅色页的局部暗卡内 `text-ink` → `#faf9f5`（on-dark）、`text-muted` → `#a09d96`（on-dark-soft）、`border-hairline` → `rgba(250,249,245,.14)`，并带全部 soft 底色；工作台内存卡「● 可清理」徽章、说明文字与「释放 2.4 GB」按钮的计算样式与深色模式 34 号图一致。新增 `Button` variant `secondary-on-dark`：`#252320` 底 + `#faf9f5` 字 + 1px 暗色细边。
2. **内存演示数据自洽**：初始 `37%` ↔ `11.8 / 31.9 GB`（37% × 31.9 = 11.8）；释放 2.4 GB 后 `29.5%` ↔ `9.4 / 31.9 GB`。`MemoryCleaner` 的历史记录/进度/文案同步。「可回收 2.4 GB ≈ 当前已用 11.8 GB 的 20.3%」保持成立。
3. **回归**：`pnpm smoke` 新增「浅色 .bg-surface-dark 内 Badge 与次级文本的计算文字色为浅色」断言并更新数值断言；重拍 `01-dashboard-light.png`、`35-micro-kpi-numerals.png` 及全套截图。

## 设计规范落地

详见 [`docs/DESIGN_COMPLIANCE.md`](./docs/DESIGN_COMPLIANCE.md)：原文字段 → CSS 变量 → 桌面控件延展的逐条映射。

- 色彩：原文 `colors` 全部 25 个 token 逐字抄录到 `src/styles/tokens.css`，无新色相。
- 字体：`Cormorant Garamond`（原文 Note 指定的 Copernicus 开源替代，500 补偿）作 display；`Inter` 作正文；`JetBrains Mono` 作代码；中文衬线 `Noto Serif SC`。全部本地打包（@fontsource），可离线。
- 圆角 / 间距：4/6/8/12/16/9999；4px 基准；卡片 24–32 padding；按钮高 40。
- 桌面控件同源延展：侧栏导航、Toggle、Slider、Drawer、数据表格、拖拽区、托盘菜单、完整暗色应用态（规则见合规文档）。
- **没有** iframe，没有第三方原版 WebUI，没有第二套视觉语言；插件视图也引用同一组 CSS 变量（`data-plugin-view`）。
- **没有** 复刻 Filee 的全局快捷键拖拽呼出悬浮环——所有操作都在应用内。

## 目录

```
useful-tool/
├─ README.md                        ← 本文件
├─ .gitignore                       ← 排除 node_modules/ dist/ target/ bin/ data/ *.log 本地凭据
├─ .github/workflows/ci.yml        ← 前端 typecheck/build + Rust check/test + Windows Release 骨架
├─ docs/
│  ├─ DESIGN.md                     ← 唯一视觉规范归档副本（与 Downloads 原文同 SHA-256）
│  ├─ DESIGN_COMPLIANCE.md          ← Token 映射 + 信息架构 + 红线对照
│  ├─ PLUGIN_SPEC.md                ← 插件规范 v1.4 + trayItems / sidebar.group / capabilityScope / PluginPolicy / dashboardWidgets / 11 预装清单
│  └─ HELPER_PROTOCOL.md            ← 提权 Helper 协议 + 安全白名单
├─ screenshots/                     ← 关键页面截图（1440×900）
│    ├─ 00-contact-sheet.png         ← 23 张主页面总览
│    ├─ 01–23                        ← 逐页截图（01/02 为同一页浅/深色）
│    ├─ 24–33                        ← 关键交互状态截图（命令面板/解析/扫描/下载/抽屉…）
│    ├─ 34–37                        ← 4 处定稿微调的放大确认（暗卡边界 / KPI 数字 / 侧栏 / 问候语）
│    ├─ 38–44                        ← Phase 1.5 新图（插件管理台/动态侧栏/引擎抽屉/缩放 125%/开发规范/cURL/内存区域）
│    └─ 45–50                        ← Phase 1.6 新图（侧栏槽位分布/11 项插件中心/信任模式开关/严格隔离拦截/工作台自适应/组件归属）
├─ src/                             ← Phase 2B 前端（真实模块接线 + 双模桥接 + Bento 工作台）
│  ├─ main.tsx / App.tsx / index.css / styles/tokens.css
│  ├─ lib/{app-context.tsx,app-config.ts,plugin-policy.ts,curl.ts,routes.ts,bridge.ts}
│  ├─ lib/widget-sdk.ts              ← PluginWidgetContract + window.usefulTool.widget
│  ├─ lib/tray-menu.ts                ← trayItems 动态菜单视图模型（显隐 / 排序 / >4折叠）
│  ├─ components/bento/              ← BentoCanvas/layout/widget-definitions/widget-contracts/core-widgets/plugin-widgets
│  ├─ components/TrayMenuConfigurator.tsx  ← 设置页托盘菜单配置器
│  ├─ components/                    ← AppShell + EngineSettingsDrawer + PathField + UI Kit + charts
│  └─ pages/workspace/Dashboard.tsx   ← 4 列磁吸 Bento 编排；其余 20 个页面文件
├─ Cargo.toml / Cargo.lock           ← Cargo workspace（src-tauri + crates/ut-helper）
├─ src-tauri/
│  ├─ Cargo.toml / build.rs / tauri.conf.json
│  ├─ capabilities/default.json
│  ├─ icons/
│  └─ src/{main.rs,lib.rs,app_state.rs,window_commands.rs,tray.rs,sidecar.rs,logger.rs,components.rs,plugins.rs,helper_client.rs,memory.rs,campus_auth.rs,startup.rs,network_tools.rs,proxy.rs,downloader.rs,video.rs,ncm.rs}
├─ crates/ut-helper/                 ← 独立提权 helper（--pipe UAC Named Pipe + --stdio 测试）,真实 Win32 白名单动作
├─ plugins-builtin/                  ← 11 个预装插件 manifest（8 业务模块 + hash-check / lan-share / qr-kit）
├─ scripts/{shot.mjs,capture-finals.mjs,smoke.mjs}
├─ THIRD_PARTY_NOTICES.md            ← 三方许可 + OpenList AGPL-3.0 / TranslucentTB GPL-3.0 独立进程隔离
├─ package.json / pnpm-lock.yaml / vite.config.ts / tsconfig.json / index.html
└─ dist/                              ← 已构建的静态产物
```

## 验证

- `pnpm typecheck`（tsc --noEmit）通过，0 error
- `pnpm build` 通过，产出 `dist/`（2301 modules）
- `pnpm smoke`：**76 passed / 0 failed** —— Phase1.5/1.6/1.7 全量 70 项保留；新增覆盖编辑态无双加号/流式条与页脚 BBox 0 交叠、托盘配置器默认三段式与 >4 折叠、显隐/排序/恢复默认持久化、禁用 campus 托盘同步移除、全禁用 0 插件核心区完整、PLUGIN_SPEC v1.4 新白名单与 TranslucentTB 可选扩展渲染，以及 Phase 2C 校园网高级选项折叠；Phase 2C-Hotfix2 移除设计规范页后同步减少 1 条路由断言。
- 截图：`screenshots/` 65 个文件（headless Edge，1440×900 主图；长图 1200/1600×1440）；重拍 01–33 与既有 P1.5/P1.6/P1.7 图，新增 `60-phase18-edit-chrome.png`、`61-phase18-tray-configurator.png`、`62-phase18-tray-more-expanded.png`、`63-phase18-translucenttb-extension.png`。完整清单：`00-contact-sheet.png`、`00-states-contact-sheet.png`、`01-dashboard-light.png`、`02-dashboard-dark.png`、`03-campus-auth.png`、`04-proxy.png`、`05-network-tools.png`、`06-downloader.png`、`07-video.png`、`08-ncm-unlock.png`、`09-cloud-drive.png`、`10-converter.png`、`11-bookmarks.png`、`12-clipboard.png`、`13-memory-cleaner.png`、`14-startup.png`、`15-plugins.png`、`16-plugin-hash.png`、`17-plugin-lan.png`、`18-plugin-qr.png`、`19-components.png`、`20-logs.png`、`21-settings-light.png`、`22-settings-dark.png`、`24-command-palette.png`、`25-video-parsed.png`、`26-bookmarks-scan.png`、`27-ncm-added.png`、`28-converter-queue.png`、`29-components-downloading.png`、`30-downloader-drawer.png`、`31-plugin-hash-result.png`、`32-log-filter.png`、`33-memory-released.png`、`34-micro-dark-card-boundary.png`、`35-micro-kpi-numerals.png`、`36-micro-sidebar-reachable.png`、`37-micro-greeting-setting.png`、`38-phase15-plugins-management.png`、`39-phase15-extensions-sidebar.png`、`40-phase15-engine-settings-drawer.png`、`41-phase15-zoom-125.png`、`42-phase15-plugin-dev-spec.png`、`43-phase15-curl-preview.png`、`44-phase15-memory-areas.png`、`45-phase16-sidebar-slots.png`、`46-phase16-plugins-center.png`、`47-phase16-plugin-trust-mode.png`、`48-phase16-strict-blocked-local.png`、`49-phase16-dashboard-adaptive.png`、`50-phase16-components-ownership.png`、`51-phase17-bento-light.png`、`52-phase17-bento-dark.png`、`53-phase17-edit-drag-ghost.png`、`54-phase17-resize-badge.png`、`55-phase17-card-style-panel.png`、`56-phase17-canvas-beauty-panel.png`、`57-phase17-card-library.png`、`58-phase17-zero-plugin.png`、`59-phase17-telemetry-preset.png`、`60-phase18-edit-chrome.png`、`61-phase18-tray-configurator.png`、`62-phase18-tray-more-expanded.png`、`63-phase18-translucenttb-extension.png`。
- Phase 1.8 Rust：`cargo fmt --all -- --check` 通过；`cargo check --workspace` 0 error；`cargo test --workspace` **83 passed**（useful-tool 76 + ut-helper 7）。新增覆盖 trayItems 合法加载/超2/非法 kind/缺 actionId 拒绝、托盘>4自动折叠、`system.wallpaper`、`mail:imap-smtp`、`sidecar:translucenttb` 白名单、AppConfig.trayMenu 持久化/旧配置兼容、TranslucentTB 可选扩展 flags。
- Tauri CLI `2.13.1 info`：WebView2 `159.0.4402.78` ✔ · MSVC Visual Studio 生成工具 2022 ✔ · rustc 1.100.1 ✔。
- Phase 2A 构建：`cargo build --manifest-path src-tauri/Cargo.toml --workspace` 成功；`tauri build --debug --no-bundle` 成功，最终 `target/debug/useful-tool.exe` **29,455,360 bytes**，同目录 `ut-helper.exe` **961,024 bytes**。
- Phase 2B + Phase 2A-fix Rust：`cargo fmt --all -- --check` 通过；`cargo check --workspace --all-targets` 0 error；`cargo test --workspace` **357 passed / 0 failed**（useful-tool lib 323 + ut-helper 34）。模块测试数：components 27、proxy 24、downloader 41、video 41、ncm 42、campus_auth 39、ut-helper 34、helper_client 19。
- Phase 2B + Phase 2A-fix 前端：`pnpm typecheck` 0 error；`pnpm build` 成功；`pnpm smoke`（Web 回退）**76 passed / 0 failed**。
- Phase 2B + Phase 2A-fix 构建：`cargo build --manifest-path src-tauri/Cargo.toml --workspace` 成功；`tauri build --debug --no-bundle` 成功，最终 `target/debug/useful-tool.exe` **38,380,032 bytes**，同目录 `ut-helper.exe` **1,046,528 bytes**；`ut-helper --describe` 实测 `phase="2B"`、13 actions、`autostartRoots` 5 项。
- 本机非破坏性验证：`components_list` 真实扫描 7 项（含 `componentPaths` 本机路径覆盖与缺失不回落）；Mihomo / Aria2 配置合成与 Clash REST / JSON-RPC 经本地 loopback mock 联调；`campus_auth_list_network_adapters` 真实枚举本机 IPv4 网卡；系统代理快照/还原数据结构与 Aria2 端口顺延单测通过；未执行任何写注册表、Hosts 写入或 UAC 提权操作，验证前后无 `mihomo`/`aria2c` 孤儿进程、系统代理未被污染。
- Phase 2C + Phase 2C-Hotfix Rust：`cargo fmt --all -- --check` 通过；`cargo check --workspace --all-targets` 0 error；`cargo test --workspace` **451 passed / 0 failed**（useful-tool lib 414 + ut-helper 37）。模块测试数：clipboard 16、converter 24、bookmarks 26、cloud_drive 15、proxy 27、components 30、campus_auth 39、ut-helper 37。
- Phase 2C + Phase 2C-Hotfix 前端：`pnpm typecheck` 0 error；`pnpm build` 成功；`pnpm smoke`（Web 回退）**77 passed / 0 failed**。
- Phase 2C + Phase 2C-Hotfix Release 构建：`cargo build --release --workspace` 成功；`tauri build --no-bundle` 成功，最终 `target/release/useful-tool.exe` **36,151,808 bytes**，同目录 `ut-helper.exe` **666,624 bytes**。
- Phase 2C 本机非破坏性验证：剪贴板模块 16 项单测（分类/敏感进程/隐私格式/守卫/LRU/置顶）、书签模块 26 项单测（Chromium 解析回写备份、Firefox 临时拷贝只读、loopback 死链分级、URL 去重、open-url 白名单）、格式转换 24 项单测（PNG↔WebP 与 JSON↔YAML 真实转换、ffmpeg 参数/进度解析、pandoc 参数过滤）、OpenList 15 项 loopback mock；`campus_auth_list_network_adapters` 真实枚举本机 IPv4/网关/DNS/MAC。本机未安装真实 openlist/ffmpeg/pandoc，未做真实引擎端到端；未写注册表/Hosts、未触发 UAC，验证前后无 `openlist`/`ffmpeg`/`pandoc`/`mihomo`/`aria2c` 孤儿进程、系统代理未被污染。
- Phase 2C-Hotfix2 Rust：`cargo fmt --all -- --check` 通过；`cargo check --workspace --all-targets` 0 error；`cargo test --workspace` **481 passed / 0 failed**（useful-tool lib 444 + ut-helper 37）。模块测试数：downloader 46、video 48、converter 29、cloud_drive 22、ncm 45、proxy 28、components 30、campus_auth 39、ut-helper 37。
- Phase 2C-Hotfix2 前端：`pnpm typecheck` 0 error；`pnpm build` 成功；`pnpm smoke`（Web 回退）**76 passed / 0 failed**。
- Phase 2C-Hotfix2 Release 构建：`cargo build --release --workspace` 成功；`tauri build --no-bundle` 成功，最终 `target/release/useful-tool.exe` **38,808,576 bytes**，同目录 `ut-helper.exe` **666,624 bytes**。
- Phase 2C-Hotfix2 本机验证：Agent 用等价 `aria2.conf` 实跑 aria2c 1.37.0 验证 `aria2.getVersion` 返回 1.37.0 且未提前退出；下载器失败态模拟确认 `E_ARIA2_START_TIMEOUT` 详情、内联启动按钮、`0.0 MB/s` / `0 KB/s` 无演示残留；Converter 用双页文本 PDF 验证 TXT/Markdown 闭环，扫描件返回 `E_PDF_NO_TEXT_LAYER`、加密分类返回 `E_PDF_ENCRYPTED`；OpenList 401 自愈与存储 CRUD 用 loopback mock 验证；Tauri 托盘图标测试校验宽高与非空 RGBA 像素。本机未安装真实 openlist/pandoc，真实网盘授权与 UAC 未在无人值守下验证。
- Phase 2C-Hotfix2.1 Rust：`cargo fmt --all -- --check` 通过；`cargo check --workspace --all-targets` 0 error；`cargo test --workspace` **516 passed / 0 failed**（useful-tool lib 475 + ut-helper 41）；本阶段仅改 `tauri.conf.json` 窗口最小尺寸，未改 Rust 业务功能。模块测试数：downloader 57、video 58、cloud_drive 24、logs 5、memory 14、ut-helper 41。
- Phase 2C-Hotfix2.1-UI 前端：`pnpm typecheck` 0 error；`pnpm build` 成功；`pnpm smoke`（Web 回退）**82 passed / 0 failed**。新增多视口硬防崩：1440×900 / 1024×720 / 760×720 遍历 9 核心页，校验无横向溢出、面包屑单行 ≤32px、PageHeader 按钮不与标题/眉标相交、简介宽度 ≥内容区 75%、侧栏底部不遮导航且末项完整可见、Proxy「添加订阅」不越卡右界；另含书签双栏/单列、校园网三列指标不裁切等 3 条版面断言。
- Phase 2C-Hotfix2.1 Release 构建：`cargo build --release --workspace` 成功；`tauri build --no-bundle` 成功，最终 `target/release/useful-tool.exe` **34,903,040 bytes**，同目录 `ut-helper.exe` **650,752 bytes**。
- 项目目录已从 `C:\Users\LinOcean\Documents\deepseek-harness\小应用开发\useful-tool` 迁移至 **`F:\useful-tool`**；C 盘旧目录已核对全部文件 SHA-256 一致后删除，C 盘释放约 36 GB。

> 说明：纯浏览器回退（`pnpm dev` / Playwright）中数据仍是内存演示数据，刷新重置、拖拽为模拟（`click to choose`）；在 Tauri 桌面容器内，前端经 `src/lib/bridge.ts` 走真实 `invoke` / `listen`，窗口控制与 `onDragDropEvent` 已接上。Phase 2C 已将剪贴板、OpenList、格式转换、书签全部接入，后续 Phase 2D 再接三个示例插件与第二梯队进阶插件。
