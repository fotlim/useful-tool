# Useful Tool Phase 2D-0 无人值守验收报告

生成时间：2026-12-26（Asia/Shanghai）
工作区：`F:\useful-tool`

## 里程碑提交

| 里程碑 | Commit | 内容 |
|---|---|---|
| Hotfix2.2 前置收口 | `690cfdf` | 组件管理异步缓存、高频探测异步化、React startTransition/SWR、多网盘内嵌教程 |
| M1 | `bda1aba` | ErrorBoundary + 剩余 9 页响应式 + 全站 19 页三视口 smoke |
| M2 | `667c554` | Ctrl+K 全站快捷指令启动器 |
| M3 | `5bfaf3c` | 冷启动去白闪 + 500ms Editorial 开屏 + 设置开关 |
| M4 | 本提交（见 `git log -1 --oneline`） | 配置安全快照、端口环境自检、README 与本报告 |

## 变更文件清单

- M1：`src/components/ErrorBoundary.tsx`、`src/components/AppShell.tsx`、`NetworkTools.tsx`、`Converter.tsx`、`Startup.tsx`、`PluginHash.tsx`、`PluginLan.tsx`、`PluginQr.tsx`、`Plugins.tsx`、`Logs.tsx`、`Settings.tsx`、`scripts/smoke.mjs`
- M2：`src/components/AppShell.tsx`、`scripts/smoke.mjs`
- M3：`src-tauri/tauri.conf.json`、`src-tauri/src/lib.rs`、`src-tauri/src/app_state.rs`、`index.html`、`src/App.tsx`、`src/components/SplashOverlay.tsx`、`src/lib/app-config.ts`、`src/lib/bridge.ts`、`src/pages/platform/Settings.tsx`
- M4：`src-tauri/src/config.rs`、`src-tauri/src/diagnostics.rs`、`src-tauri/src/lib.rs`、`src/pages/platform/Settings.tsx`、`src/pages/platform/Components.tsx`、`src/lib/bridge.ts`、`README.md`、`docs/UNATTENDED_REPORT_2D0.md`

## 验收数据

- Rust：`cargo fmt --all -- --check` 通过；`cargo check --workspace --all-targets` 0 error；`cargo test --workspace` **500 lib + 41 ut-helper = 541 passed / 0 failed**。
- 前端：`pnpm typecheck` 0 error；`pnpm build` 成功；`pnpm smoke` **87 passed / 0 failed**。
- 多视口 Smoke：`1440×900` / `1024×720` / `760×720` 遍历 **19 页**；无横向溢出、面包屑单行 ≤32px、PageHeader 按钮不撞标题/眉标、简介宽度 ≥内容区 75%、侧栏末项完整可见、关键按钮/徽标不越父卡。
- 新增单测覆盖：组件版本缓存命中/文件变更失效/并发单飞、内存/sidecar TTL 与并发去重、配置导出脱敏/导入保留密钥/损坏 JSON 拒绝、环境自检端口三态/目录权限/ut-helper、OpenList 版本号清洗。
- Release：`cargo build --release --workspace` 与 `tauri build --no-bundle` 通过；`target/release/useful-tool.exe` **40,514,560 bytes**，`target/release/ut-helper.exe` **650,752 bytes**。

## 跳过与待人工确认

1. 真实 Tauri 包内的冷启动 `visible:false → show`、1500ms 兜底、`--silent` 行为需在 Windows 桌面实机复验；本轮以配置审查 + 浏览器/仿真验证。
2. 配置导出/导入未在真实 Tauri 包中执行文件选择与跨机导入；Rust 单测覆盖脱敏、保留密钥、损坏 JSON 与备份，UI 以浏览器 mock 验证。
3. 环境自检的“本应用占用 / 外部进程”判定依赖 SidecarManager 与代理运行态；真实端口冲突场景需人工在装有 mihomo/aria2/openlist 的机器复验。
4. 多网盘教程外链为静态官方地址，本机网络曾出现 `ECONNRESET`，未实网抓取校验；真实网盘 OAuth/Cookie 未做人工登录。
5. 本轮未开发 Phase 2D-1 新插件页面，未触发任何 UAC 提权或真实外网登录。
