# Useful Tool

> 面向 Windows 10/11 (x64) 的多功能桌面聚合工具箱 —— **Tauri v2 + React 19 + TypeScript + Tailwind CSS v4**。
> 唯一视觉依据：[docs/DESIGN.md](./docs/DESIGN.md)（`C:\Users\LinOcean\Downloads\DESIGN.md` 的逐字归档副本）。
> GitHub：https://github.com/fotlim/useful-tool

**当前阶段：Phase 2A — 系统维护与网络底座真实原生能力。** 正式进入 Phase 2：`ut-helper` 真实 UAC Named Pipe 提权链 + Win32 白名单动作；`memory.rs` 真实内存遥测/清理、`campus_auth.rs` 独立 Dr.COM 方案、`startup.rs` 开机自启、`network_tools.rs` 原生端口与 Hosts 多方案。Mihomo / Aria2 / yt-dlp / ncmdump / OpenList / 格式转换 / 书签 / 剪贴板仍留待 Phase 2B / 2C。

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
| ut-helper Win32 白名单动作 | `crates/ut-helper/src/main.rs` | `memory.clean` 五区真 Win32（SeProfileSingleProcessPrivilege/SeIncreaseQuotaPrivilege、EmptyWorkingSet、NtSetSystemInformation 待机/低优先级/修改页、SetSystemFileCacheSize）返回前后内存差；`net.flush_dns/reset_winsock/reset_tcpip/reset_proxy/reset_network_adapter/clear_arp` 固定绝对路径参数数组无 shell；`hosts.apply/restore` 自动 `hosts.bak-<ts>` 备份原子写/回滚；`autostart.set_hklm` 只允许4个 root 含 `startup_approved_run32`；`proxy.tun_*` 保持2B骨架。 |
| 核心 `memory.rs` 真实内存遥测与调度 | `src-tauri/src/memory.rs` · `src/pages/system/MemoryCleaner.tsx` · `core.memory` Bento | `GlobalMemoryStatusEx`+`GetPerformanceInfo`（真实 total/used/usage/cache/standby estimate）2s可见→10s托盘；`memory_clean_now` → `memory.clean` + 前后差 + 50条真实历史 + 2s/10s事件；阈值/定时自动清理+120s防抖、E_UAC_DECLINED暂停当前周期；全局快捷键 Ctrl+Shift+M 用 tauri-plugin-global-shortcut；托盘核心区「一键释放内存·已用 x%」实时刷新。 |
| 预装插件 `campus_auth.rs` 独立 Dr.COM 方案 | `src-tauri/src/campus_auth.rs` · `src/pages/network/CampusAuth.tsx` · `useful.campus-auth` Bento/托盘 | 独立设计不引用 campus-net；DPAPI(`CryptProtectData`) 密文 `<dataDir>/secrets/campus-auth.dpapi`+仅掩码；Dr.COM 默认模板/变量替换/成功规则/cURL抓包→模板/JSON导入导出；Tokio supervisor 仅 enabled&&policy allowed，204/302探活、2→4→8→16→32→60 退避、托盘通知+日志+`useful-tool://campus-auth-status`；托盘文案实时「校园网在线状态·已认证」且立即重连真实执行。 |
| 预装插件 `startup.rs` 开机自启 | `src-tauri/src/startup.rs` · `src/pages/system/Startup.tsx` · `useful.startup-manager` Bento | 真读 HKCU/HKLM/WOW6432 Run + 用户/公共 Startup 文件夹 + StartupApproved(Run/Run32/StartupFolder) 二进制位编解码；HKCU写 StartupApproved、HKLM经helper；explorer /select 定位；缺失/Temp 风险徽章；`--silent` 自启 HKCU Run 并启动隐藏主窗；Bento真实统计+rescan。 |
| 预装插件 `network_tools.rs` 网络工具 | `src-tauri/src/network_tools.rs` · `src/pages/network/NetworkTools.tsx` · `useful.network-tools` Bento/托盘 | 6修复项映射 helper（dns/winsock/tcpip/arp/winhttp/adapter）+ 逐项实时 `network-repair-progress`；`GetExtendedTcpTable`/`GetExtendedUdpTable` 原生监听端口（无 netstat）含 IPv4/6、PID/进程路径、isOwnApp/isSidecar/isSystemCritical、安全 kill 硬拒PID≤4/自身；hosts-profiles.json 多方案合并预览→hosts.apply 备份→hosts.restore；托盘「快速刷新 DNS」真实执行。 |
| 前端双模桥接 | `src/lib/bridge.ts` · `src/components/bento/{core-widgets,plugin-widgets}.tsx` | 新增15类型+ bridge.memory/campusAuth/startup/network 全部方法及 mockInvoke 回退；所有页面 isTauri 门控接真，非 Tauri 原演示行为 100% 保留；Bento core.memory 接遥测与 cleanNow，campus/startup/network 卡接真实动作。 |

**Gate P2A**：`cargo fmt --all -- --check` 通过；`cargo check --workspace --all-targets` 0 error；`cargo test --workspace` **147 passed**（useful-tool lib 130 + ut-helper 17）0 failed——含 DPAPI 往返、模板替换/cURL、204/302 loopback状态机、回退序列、memory遥测、StartupApproved位编解码、Hosts合并、Named Pipe协议、新白名单、禁用 guard 停等专项；`pnpm typecheck` 0；`pnpm build` 2301 modules；`pnpm smoke` **76 / 76** 无回归；`cargo build --workspace` 与 `tauri build --debug --no-bundle` 成功（见下）。真实只读实测：内存 total 32664MB/used 21229MB/64.99%/cache 9749MB；端口 108 条 IPv4/IPv6；启动项 7条；hosts 可读。

### 铁律（Phase 1 底座，Phase 1.5 / 1.6 / 1.7 / 1.8 延续）

- **界面同源**：Phase 1 零重写平移 Phase 0 定稿（含 `.bg-surface-dark` 作用域修复）；Phase 1.5 只做本指令的体验升级，继续只用 `tokens.css`。
- **主进程绝不整体提权**：主窗口普通用户运行，确保 Tauri v2 `onDragDropEvent` 文件拖拽不被 UIPI 拦截；提权只走 `crates/ut-helper` 的固定白名单。
- **严格控界**：Phase 2A 只实装 ut-helper + 内存清理 / 校园网认证 / 开机自启 / 网络工具，其余一律留待 Phase 2B / 2C。
- **双模桥接**：所有后端调用收口 `src/lib/bridge.ts`，浏览器下缓存内存演示数据，76 项 UI smoke 全过。

## 快速开始

环境：Node.js ≥ 20，pnpm 11。Tauri 桌面开发另需 Rust stable + MSVC Build Tools + WebView2。

```powershell
cd useful-tool
pnpm install
pnpm dev          # http://127.0.0.1:4173（另开一个终端跑下面的 smoke / shots）
pnpm build        # tsc --noEmit + vite build → dist/
pnpm preview      # 预览构建产物（默认 4173，先停 dev）
pnpm smoke        # Playwright 冒烟（需要本机 Edge，dev 或 preview 均 76/76）
pnpm shots        # 重拍 65 张最终截图（含 Phase 1.8 的 4 张新图，需要 dev 在 4173）
pnpm tauri:dev    # Tauri v2 桌面开发（beforeDevCommand = pnpm dev, devUrl = 127.0.0.1:4173）
pnpm tauri:build  # 打 Windows 安装包（NSIS/MSI 骨架）
cargo test --manifest-path src-tauri/Cargo.toml --workspace   # Rust 单元测试
```

`pnpm smoke` 默认打 `http://127.0.0.1:4173`，可设 `SMOKE_BASE=http://127.0.0.1:4174` 测 preview。
`pnpm install` 完成后 `node_modules` 约 250MB；交付里的 `dist/` 可直接用 `pnpm preview` 看。

`vite.config.ts` 设置了 `base: './'`，`dist/` 是纯静态产物：用 `pnpm preview` 或任意静态服务器以 http 访问（浏览器对 `file://` 的 ES module 有 CORS 限制，不要直接双击打开）。
入口路由是 hash 形式：`http://127.0.0.1:4173/#/dashboard`、`#/proxy`、`#/plugins`……
顶栏的搜索框或 `Ctrl K` 可打开全局命令面板，跳到任意页面并支持快捷切换主题。

## 信息架构 · 5 大业务槽位 + 平台底座（21 条路由开箱即用）

> Phase 1.6：常驻自带核心 = 5 业务核心 + 4 平台底座，其余 8 个业务页面均为 `plugins-builtin/*/manifest.json` 预装插件，按 `sidebar.group` 动态挂载；以下为全部 21 条路由能力。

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
| — | `#/design-system` | 设计规范 | DESIGN.md Token 一览与组件样例（设置页/侧栏底部入口） |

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
├─ src/                             ← Phase 2A 前端（真实模块接线 + 双模桥接 + Bento 工作台）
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
│  └─ src/{main.rs,lib.rs,app_state.rs,window_commands.rs,tray.rs,sidecar.rs,logger.rs,components.rs,plugins.rs,helper_client.rs,memory.rs,campus_auth.rs,startup.rs,network_tools.rs}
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
- `pnpm smoke`：**76 passed / 0 failed** —— Phase1.5/1.6/1.7 全量 70 项保留；新增 6 项覆盖编辑态无双加号/流式条与页脚 BBox 0 交叠、托盘配置器默认三段式与 >4 折叠、显隐/排序/恢复默认持久化、禁用 campus 托盘同步移除、全禁用 0 插件核心区完整、PLUGIN_SPEC v1.4 新白名单与 TranslucentTB 可选扩展渲染。
- 截图：`screenshots/` 65 个文件（headless Edge，1440×900 主图；长图 1200/1600×1440）；重拍 01–33 与既有 P1.5/P1.6/P1.7 图，新增 `60-phase18-edit-chrome.png`、`61-phase18-tray-configurator.png`、`62-phase18-tray-more-expanded.png`、`63-phase18-translucenttb-extension.png`。完整清单：`00-contact-sheet.png`、`00-states-contact-sheet.png`、`01-dashboard-light.png`、`02-dashboard-dark.png`、`03-campus-auth.png`、`04-proxy.png`、`05-network-tools.png`、`06-downloader.png`、`07-video.png`、`08-ncm-unlock.png`、`09-cloud-drive.png`、`10-converter.png`、`11-bookmarks.png`、`12-clipboard.png`、`13-memory-cleaner.png`、`14-startup.png`、`15-plugins.png`、`16-plugin-hash.png`、`17-plugin-lan.png`、`18-plugin-qr.png`、`19-components.png`、`20-logs.png`、`21-settings-light.png`、`22-settings-dark.png`、`23-design-system.png`、`24-command-palette.png`、`25-video-parsed.png`、`26-bookmarks-scan.png`、`27-ncm-added.png`、`28-converter-queue.png`、`29-components-downloading.png`、`30-downloader-drawer.png`、`31-plugin-hash-result.png`、`32-log-filter.png`、`33-memory-released.png`、`34-micro-dark-card-boundary.png`、`35-micro-kpi-numerals.png`、`36-micro-sidebar-reachable.png`、`37-micro-greeting-setting.png`、`38-phase15-plugins-management.png`、`39-phase15-extensions-sidebar.png`、`40-phase15-engine-settings-drawer.png`、`41-phase15-zoom-125.png`、`42-phase15-plugin-dev-spec.png`、`43-phase15-curl-preview.png`、`44-phase15-memory-areas.png`、`45-phase16-sidebar-slots.png`、`46-phase16-plugins-center.png`、`47-phase16-plugin-trust-mode.png`、`48-phase16-strict-blocked-local.png`、`49-phase16-dashboard-adaptive.png`、`50-phase16-components-ownership.png`、`51-phase17-bento-light.png`、`52-phase17-bento-dark.png`、`53-phase17-edit-drag-ghost.png`、`54-phase17-resize-badge.png`、`55-phase17-card-style-panel.png`、`56-phase17-canvas-beauty-panel.png`、`57-phase17-card-library.png`、`58-phase17-zero-plugin.png`、`59-phase17-telemetry-preset.png`、`60-phase18-edit-chrome.png`、`61-phase18-tray-configurator.png`、`62-phase18-tray-more-expanded.png`、`63-phase18-translucenttb-extension.png`。
- Phase 1.8 Rust：`cargo fmt --all -- --check` 通过；`cargo check --workspace` 0 error；`cargo test --workspace` **83 passed**（useful-tool 76 + ut-helper 7）。新增覆盖 trayItems 合法加载/超2/非法 kind/缺 actionId 拒绝、托盘>4自动折叠、`system.wallpaper`、`mail:imap-smtp`、`sidecar:translucenttb` 白名单、AppConfig.trayMenu 持久化/旧配置兼容、TranslucentTB 可选扩展 flags。
- Tauri CLI `2.13.1 info`：WebView2 `159.0.4402.78` ✔ · MSVC Visual Studio 生成工具 2022 ✔ · rustc 1.100.1 ✔。
- Phase 2A 构建：`cargo build --manifest-path src-tauri/Cargo.toml --workspace` 成功；`tauri build --debug --no-bundle` 成功，最终 `target/debug/useful-tool.exe` **29,455,360 bytes**，同目录 `ut-helper.exe` **961,024 bytes**。

> 说明：纯浏览器回退（`pnpm dev` / Playwright）中数据仍是内存演示数据，刷新重置、拖拽为模拟（`click to choose`）；在 Tauri 桌面容器内，前端经 `src/lib/bridge.ts` 走真实 `invoke` / `listen`，窗口控制与 `onDragDropEvent` 已接上。业务系统能力仍按 Phase 2 分批接入。
