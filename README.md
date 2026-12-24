# Useful Tool

> 面向 Windows 10/11 (x64) 的多功能桌面聚合工具箱 —— **Tauri v2 + React 19 + TypeScript + Tailwind CSS v4**。
> 唯一视觉依据：[docs/DESIGN.md](./docs/DESIGN.md)（`C:\Users\LinOcean\Downloads\DESIGN.md` 的逐字归档副本）。
> GitHub：https://github.com/fotlim/useful-tool

**当前阶段：Phase 1 — 仓库初始化与 Tauri v2 底座。** Phase 0 的 Web 交互原型已定稿封版，并原样平移为仓库根前端 `src/`（界面零重写，41 项 UI 冒烟零回归）。
Phase 1 只交付工程骨架与系统底座；Dr.COM、Mihomo、aria2、yt-dlp、OpenList、ncmdump 等具体业务模块留待 Phase 2 分批接入。

![工作台 · 浅色](./screenshots/01-dashboard-light.png)

## Phase 1 底座一览

| 交付 | 位置 | 说明 |
|---|---|---|
| Tauri v2 工程 | `src-tauri/` | 无边框主窗口 1440×900 · 单实例 · 普通用户权限 · capability 白名单 |
| 配置与便携模式 | `src-tauri/src/app_state.rs` | `AppConfig` + `config.json` 持久化 + `portable.flag` / `USEFUL_TOOL_PORTABLE` → `data/` |
| 系统托盘 | `src-tauri/src/tray.rs` | 显示主窗口 / 系统代理切换 / 一键释放内存 / 校园网状态 / 剪贴板 / 退出 |
| Sidecar 管家 | `src-tauri/src/sidecar.rs` | 子进程生命周期 + Win32 Job Object `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`（退出即回收） |
| 统一日志总线 | `src-tauri/src/logger.rs` | 2048 条环形缓冲 + `useful-tool://log` 实时事件 |
| 核心组件管理 | `src-tauri/src/components.rs` | 7 个组件清单 · 扫描 `bin/` · 流式下载 · SHA-256 校验 |
| 插件系统底座 | `src-tauri/src/plugins.rs` + `plugins-builtin/` | manifest 扫描 / 校验 / 权限白名单；3 个官方示范插件真实 manifest |
| 提权 Helper 协议 | `src-tauri/src/helper_client.rs` + `crates/ut-helper/` | 独立 elevated helper · `useful-tool-helper/v1` · 安全白名单 |
| 双模桥接 | `src/lib/bridge.ts` | Tauri 内 `invoke`/`listen`；纯浏览器回退内存演示数据（原 41 项 smoke 仍过） |
| CI / 发布骨架 | `.github/workflows/ci.yml` | 前端 typecheck/build + Rust fmt/check/test + Windows Release（NSIS/MSI） |

详细协议：[PLUGIN_SPEC.md](./docs/PLUGIN_SPEC.md) · [HELPER_PROTOCOL.md](./docs/HELPER_PROTOCOL.md) · [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

### 铁律（Phase 1）

- **UI 零重写**：`src/` 与 `src/styles/tokens.css` 直接平移 Phase 0 定稿（含 `.bg-surface-dark` 作用域修复）。
- **主进程绝不整体提权**：主窗口普通用户运行，确保 Tauri v2 `onDragDropEvent` 文件拖拽不被 UIPI 拦截；提权只走 `crates/ut-helper` 的固定白名单。
- **严格控界**：只搭底座，不抢跑 Phase 2 业务。
- **双模桥接**：所有后端调用收口 `src/lib/bridge.ts`，浏览器下缓存内存演示数据，41 项 UI smoke 持续通过。

## 快速开始

环境：Node.js ≥ 20，pnpm 11。Tauri 桌面开发另需 Rust stable + MSVC Build Tools + WebView2。

```powershell
cd useful-tool
pnpm install
pnpm dev          # http://127.0.0.1:4173（另开一个终端跑下面的 smoke / shots）
pnpm build        # tsc --noEmit + vite build → dist/
pnpm preview      # 预览构建产物（默认 4173，先停 dev）
pnpm smoke        # Playwright 冒烟（需要本机 Edge，dev 或 preview 都测过一次 41/41）
pnpm shots        # 重拍 33 张最终截图（需要 dev 在 4173）
pnpm tauri:dev    # Tauri v2 桌面开发（beforeDevCommand = pnpm dev, devUrl = 127.0.0.1:4173）
pnpm tauri:build  # 打 Windows 安装包（NSIS/MSI 骨架）
cargo test --manifest-path src-tauri/Cargo.toml --workspace   # Rust 单元测试
```

`pnpm smoke` 默认打 `http://127.0.0.1:4173`，可设 `SMOKE_BASE=http://127.0.0.1:4174` 测 preview。
`pnpm install` 完成后 `node_modules` 约 250MB；交付里的 `dist/` 可直接用 `pnpm preview` 看。

`vite.config.ts` 设置了 `base: './'`，`dist/` 是纯静态产物：用 `pnpm preview` 或任意静态服务器以 http 访问（浏览器对 `file://` 的 ES module 有 CORS 限制，不要直接双击打开）。
入口路由是 hash 形式：`http://127.0.0.1:4173/#/dashboard`、`#/proxy`、`#/plugins`……
顶栏的搜索框或 `Ctrl K` 可打开全局命令面板，跳到任意页面并支持快捷切换主题。

## 信息架构 · 6 大分组 17 页

| 分组 | 路由 | 页面 | 关键交互状态 |
|---|---|---|---|
| 工作台 | `#/dashboard` | 工作台 | 4 状态卡（校园网 / 代理 / 核心组件 / 插件）、活跃下载、内存环、书签快捷启动、最近剪贴板、实时日志摘录 |
| 网络中心 | `#/campus-auth` | 校园网认证 | 在线→认证中→已认证状态机、模拟断网、DPAPI 凭据、心跳日志、模板导入 |
| 网络中心 | `#/proxy` | 系统代理 | 系统代理开关、规则/全局/直连、TUN 开关、节点选择、测速中、流量图 |
| 网络中心 | `#/network-tools` | 网络工具 | 一键修复（确认→执行→结果）、端口占用搜索/释放、Hosts 方案编辑 |
| 传输与媒体 | `#/downloader` | 下载器 | 任务表筛选、新建任务弹窗、任务详情抽屉、进度推进、全局限速 |
| 传输与媒体 | `#/video` | 网页视频 | 链接解析中→结果卡→清晰度/字幕选择→加入队列→yt-dlp 终端 |
| 传输与媒体 | `#/ncm` | 音乐解锁 | 拖拽区→文件队列→解密中→完成、输出目录与元数据选项 |
| 文件与效率 | `#/cloud` | 多网盘 | 挂载列表、文件浏览、搜索、直链复制、WebDAV 启停 |
| 文件与效率 | `#/converter` | 格式转换 | 拖拽区、目标格式选择、FFmpeg/Pandoc 按需下载、转换队列 |
| 文件与效率 | `#/bookmarks` | 书签管理 | 浏览器来源、扫描模拟（进度→死链/重复）、分类整理、清理所选 |
| 文件与效率 | `#/clipboard` | 剪贴板 | 搜索、类型筛选、置顶片段、敏感应用隐私过滤 |
| 系统维护 | `#/memory` | 内存清理 | RingGauge、一键释放动画、阈值滑杆、定时清理、快捷键 |
| 系统维护 | `#/startup` | 开机自启 | 注册表/启动文件夹表格、启停 Toggle、风险 badge、定位/删除 |
| 底座与设置 | `#/plugins` | 插件中心 | 3 个官方示范插件、启停、manifest 详情抽屉、安装本地插件包 |
| 底座与设置 | `#/plugin-hash` / `#/plugin-lan` / `#/plugin-qr` | 官方示范插件视图 | 文件哈希校验 / 局域网文件互传 / 二维码生成识别（宿主 Token 注入） |
| 底座与设置 | `#/components` | 组件管理 | 7 个核心组件、健康检测、按需下载进度、更新/停止 |
| 底座与设置 | `#/logs` | 日志中心 | 模块/级别筛选、搜索、终端、自动滚动、复制、导出 |
| 底座与设置 | `#/settings` | 全局设置 | 浅色/深色/跟随系统、开机静默自启、托盘菜单预览、便携模式、快捷键、配置导入导出 |
| — | `#/design-system` | 设计规范 | DESIGN.md Token 一览与组件样例（设置页/侧栏底部入口） |

## 必看的 6 个关键交互状态

1. **浅 / 深色切换**：顶栏右上角太阳/月亮一键换肤；`#/settings` → 外观 三选一（浅色 / 深色 / 跟随系统），`localStorage` 持久化。暗色应用态完全由 DESIGN.md 的 surface-dark 系列 Token 同源映射。
2. **拖拽区**：`#/ncm` 的大拖拽区可点击选择文件 → 文件表 → 开始解锁顺序流转；`#/converter` 的拖拽区点选后加入 3 个示例文件并选目标格式；`#/plugin-hash` 有同样的拖拽体验。
3. **终端日志**：`#/logs` 的完整日志中心（模块 / 级别 / 搜索真实筛选、自动滚动、复制、导出）；`#/campus-auth`、`#/network-tools`、`#/video` 也各有暗色 code-window-card。
4. **组件下载管理**：`#/components` → ffmpeg 行点「下载」看进度条增长、速度/ETA、完成后变已安装；`#/converter` 顶部还有 FFmpeg 按需下载条。
5. **书签扫描模拟**：`#/bookmarks` → 点「开始扫描」看进度 → 结果统计（2,847 总 / 37 失效 / 128 重复）→ 死链 tab / 重复项 tab。
6. **插件中心**：`#/plugins` → 三个官方示范插件卡（可启停、看 manifest 详情、打开插件视图）；「安装本地插件包」弹窗。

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
│  ├─ PLUGIN_SPEC.md                ← 插件规范 v1 + Host IPC SDK
│  └─ HELPER_PROTOCOL.md            ← 提权 Helper 协议 + 安全白名单
├─ screenshots/                     ← 关键页面截图（1440×900）
│    ├─ 00-contact-sheet.png         ← 23 张主页面总览
│    ├─ 01–23                        ← 逐页截图（01/02 为同一页浅/深色）
│    ├─ 24–33                        ← 关键交互状态截图（命令面板/解析/扫描/下载/抽屉…）
│    └─ 34–37                        ← 4 处定稿微调的放大确认（暗卡边界 / KPI 数字 / 侧栏 / 问候语）
├─ src/                             ← Phase 0 前端原样平移（零重写）
│  ├─ main.tsx / App.tsx / index.css / styles/tokens.css
│  ├─ lib/app-context.tsx / routes.ts / bridge.ts   ← bridge.ts 是唯一后端调用入口
│  ├─ components/                    ← AppShell + UI Kit + charts
│  └─ pages/                         ← 21 个页面文件（6 大分组 + 设计规范）
├─ Cargo.toml / Cargo.lock           ← Cargo workspace（src-tauri + crates/ut-helper）
├─ src-tauri/
│  ├─ Cargo.toml / build.rs / tauri.conf.json
│  ├─ capabilities/default.json
│  ├─ icons/
│  └─ src/{main.rs,lib.rs,app_state.rs,tray.rs,sidecar.rs,logger.rs,components.rs,plugins.rs,helper_client.rs}
├─ crates/ut-helper/                 ← 独立提权辅助可执行骨架（UAC on demand）
├─ plugins-builtin/{hash-check,lan-share,qr-kit}/manifest.json
├─ scripts/{shot.mjs,capture-finals.mjs,smoke.mjs}
├─ THIRD_PARTY_NOTICES.md            ← 三方许可 + OpenList AGPL-3.0 独立进程隔离
├─ package.json / pnpm-lock.yaml / vite.config.ts / tsconfig.json / index.html
└─ dist/                              ← 已构建的静态产物
```

## 验证

- `pnpm typecheck`（tsc --noEmit）通过，0 error
- `pnpm build` 通过，产出 `dist/`（2276 modules）
- `pnpm smoke`：41 项断言全部通过 —— 21 条路由加载（含无 pageerror / 无横向溢出）、主题切换与持久化、Ctrl K 命令面板、校园网认证状态机、网络工具端口 Tab、下载器弹窗、网页视频解析、书签扫描、内存释放、组件下载、日志筛选、插件打开、哈希、二维码，以及 6 项定稿微调专项（暗色卡片 / 浅色局部暗卡的 Badge 与次级文本计算色 / KPI 数值 / 侧栏可达 / 去重 / 问候语配置）
- 截图：`screenshots/` 下的页面实拍（headless Edge，1440×900）；`00-contact-sheet.png` 可一眼看全 23 张主页面；`34–37` 为 4 处微调确认特写
- Phase 1 Rust：`cargo fmt --check` 通过；`cargo check --manifest-path src-tauri/Cargo.toml --workspace` 0 error；`cargo test --workspace` **17 passed**（useful-tool 14 + ut-helper 3）。
- Tauri CLI `2.13.1 info`：WebView2 `159.0.4402.78` ✔ · MSVC Visual Studio 生成工具 2022 ✔ · rustc 1.100.1 ✔。
- Tauri CLI `tauri build --debug --no-bundle` 成功：产出 `target/debug/useful-tool.exe`（26,206,720 bytes）。

> 说明：纯浏览器回退（`pnpm dev` / Playwright）中数据仍是内存演示数据，刷新重置、拖拽为模拟（`click to choose`）；在 Tauri 桌面容器内，前端经 `src/lib/bridge.ts` 走真实 `invoke` / `listen`，窗口控制与 `onDragDropEvent` 已接上。业务系统能力仍按 Phase 2 分批接入。
