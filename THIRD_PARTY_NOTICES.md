# Third-Party Notices — Useful Tool

Useful Tool 本仓库只包含自研源代码与文档，**不随仓库提交任何第三方可执行文件**。
`bin/`（运行期按需下载的组件）与 `data/` 已加入 `.gitignore`。下面的上游项目仅作为
Phase 2 的候选无头引擎，通过独立进程 / HTTP 本地 API 隔离调用。
§2A 的 TranslucentTB 是 Phase 1.8 登记的可选扩展组件（预留），不随包分发，仅在对应插件启用时按需下载。

## 1. 无头引擎与协议边界

| 组件 | 上游 | 许可证（以对应版本上游 LICENSE 为准） | 调用边界 |
|---|---|---|---|
| mihomo (Clash.Meta) | https://github.com/MetaCubeX/mihomo | GPL-3.0 | 独立进程 + 本地 Clash REST 控制 API；不静态链接、不复制源码 |
| aria2 | https://github.com/aria2/aria2 | GPL-2.0-or-later | 独立 `aria2c.exe` + JSON-RPC (127.0.0.1:6800)；不链接 libaria2 |
| **OpenList v4.2.10** | https://github.com/OpenListTeam/OpenList | **AGPL-3.0** | **独立可执行进程只经 localhost HTTP API 通信，见 §2** |
| yt-dlp | https://github.com/yt-dlp/yt-dlp | Unlicense | 独立 CLI 子进程（stdout JSON / 进度） |
| ncmdump | https://github.com/taurusxin/ncmdump | MIT | 独立 CLI 子进程，文件由本地传给其参数 |
| FFmpeg | https://www.ffmpeg.org / https://github.com/BtbN/FFmpeg-Builds | LGPL-2.1-or-later（具体构建可能含 GPL 组件） | 仅重型按需下载的独立 `ffmpeg.exe`，经命令行调用；分发时随附对应构建 LICENSE |
| Pandoc 3.15 | https://github.com/jgm/pandoc | GPL-2.0-or-later | 仅重型按需下载的独立 `pandoc.exe`，命令行调用 |
| TranslucentTB（可选扩展，Phase 1.8 登记） | https://github.com/TranslucentTB/TranslucentTB | GPL-3.0 | **可选扩展预留，见 §2A**：独立 `TranslucentTB.exe`，独立进程隔离，仅对应插件启用时按需下载；不静态/动态链接 |

> 以上许可证名称是对上游项目的概述，不构成法律意见；发布前以每个下载版本自带的
> `LICENSE` / `COPYING` 原文为准，并由下载清单记录对应版本与 SHA-256。

## 2. OpenList — AGPL-3.0 独立进程隔离（重点）

为了不因 AGPL-3.0 的网络服务条款影响宿主，本项目的合规边界固定为：

1. **不静态/动态链接**：`src-tauri` 不依赖 OpenList 的源码 crate、不 `include!` 其源码、不复制其任何源码到本仓库。
2. **独立进程**：OpenList 只以官方发布的独立 `openlist.exe` 运行，启动参数为本地回环监听 `127.0.0.1:5244`；由 `src-tauri/src/sidecar.rs` 的 Job Object 管理生命周期。
3. **仅 HTTP API 互调**：前端/宿主通过本地 HTTP（`http://127.0.0.1:5244`）访问 OpenList 的公开 API；不修改其进程内存、不做函数级调用。
4. **许可证随附**：用户首次下载 `openlist.exe` 时，组件管理器会同时下载并保存其 `LICENSE` 原文到 `<componentRoot>/openlist/LICENSE`（默认即 `bin/openlist/LICENSE`）；`THIRD_PARTY_NOTICES` 保留上游链接与版本。
5. **分发义务**：若将来对 OpenList 做了修改，必须按其 AGPL-3.0 提供对应源码与修改说明；当前 Phase 1 没有做任何修改。
6. 若把 OpenList 源码、头文件或修改版纳入本仓库，视为违规改动，需先经许可评审。

参考：AGPL-3.0 全文 https://www.gnu.org/licenses/agpl-3.0.html；OpenList 源码见上游仓库。

## 2A. TranslucentTB — GPL-3.0 独立进程隔离（可选扩展预留）

TranslucentTB 是 Phase 1.8 在组件管理器中**预留登记**的可选扩展组件，不属于 7 个核心默认引擎。当前仅登记元数据，不随包分发、不默认安装。

1. **不静态/动态链接**：`src-tauri` 不依赖 TranslucentTB 的源码、不 `include!` 其源码、不复制其任何源码到本仓库；与宿主只保持独立可执行文件边界。
2. **独立进程隔离**：只以官方发布的独立 `TranslucentTB.exe` 运行，与宿主进程隔离；由组件管理器按需下载，支持本机路径指定。
3. **普通权限**：不申请管理员权限，不写入系统目录，只读写它自己的 `settings.json`。
4. **不随包分发**：`TranslucentTB.exe` 不在仓库中；仅当对应的 `useful.translucenttb` 插件启用时，才由组件管理器按需下载并生效。
5. **不计入核心健康告警**：不进入 7 个核心默认引擎的计数与健康告警。
6. **许可证**：GPL-3.0，https://github.com/TranslucentTB/TranslucentTB/blob/master/LICENSE —— 若分发其二进制，必须随附 GPL 许可证全文，并提供对应源码（含修改）的获取方式 / 书面要约。

## 3. 应用框架与开发依赖

- Tauri v2：Apache-2.0 OR MIT · https://github.com/tauri-apps/tauri
- React / React DOM：MIT · https://github.com/facebook/react
- Vite：MIT · https://github.com/vitejs/vite
- Tailwind CSS：MIT · https://github.com/tailwindlabs/tailwindcss
- lucide-react：ISC · https://github.com/lucide-icons/lucide
- @fontsource Cormorant Garamond / Inter / JetBrains Mono / Noto Serif SC：SIL OFL-1.1（各字体包自带 OFL.txt）
- `pdf-extract`：MIT（纯 Rust PDF 文字层提取）· https://github.com/jrmuizel/pdf-extract
- `lopdf`：MIT（PDF 结构解析，`pdf-extract` 依赖）· https://github.com/J-F-Liu/lopdf
- `image`：MIT OR Apache-2.0（内置图片转换）· https://github.com/image-rs/image
- `toml`：MIT OR Apache-2.0（TOML 转换）· https://github.com/toml-rs/toml
- `csv`：Unlicense OR MIT（CSV 转换）· https://github.com/BurntSushi/rust-csv
- `rusqlite`（bundled SQLite）：MIT（Firefox places.sqlite 只读解析）· https://github.com/rusqlite/rusqlite
- Rust crates：以 `src-tauri/Cargo.lock` 为准；`cargo deny check` / `cargo about generate` 可在发布前生成完整清单。
- npm 依赖：以 `pnpm-lock.yaml` 为准；发布前运行 `pnpm licenses list` 汇总。

## 4. 处理方式

- 本仓库 `docs/DESIGN.md` 为内部视觉规范归档，不对外再分发原始品牌素材；字体子集通过 @fontsource 本地加载，遵循各自 OFL。
- 若任何上游权利人认为本仓库的引用有误，请通过 GitHub issue 联系，我们会更正 LICENSE 标注或移除相关引用。
