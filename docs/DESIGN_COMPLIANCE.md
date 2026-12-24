# Useful Tool Phase 0 · 设计合规与信息架构

> 唯一设计依据：`docs/DESIGN.md`（`C:\Users\LinOcean\Downloads\DESIGN.md` 的逐字归档副本，v: alpha，589 行；SHA-256 一致）。
> 本文只记录「从规范到桌面原型」的映射规则，不新增品牌色，不引入第二套视觉语言。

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
- ✅ 纯 Phase 0 原型：无后端系统调用，全部为可点击内存演示数据；没有假称已接入系统能力。
- ✅ 不实现 Filee 的全局快捷键拖拽呼出悬浮环；所有操作在应用内。
