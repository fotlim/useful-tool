import { useMemo, useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import {
  ArrowUpRight,
  CheckCircle2,
  Copy,
  FileCode2,
  FolderOpen,
  KeyRound,
  PackagePlus,
  Pin,
  PinOff,
  Puzzle,
  RefreshCw,
  Search,
  SearchX,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import {
  PLUGIN_GROUP_LABELS,
  type DashboardWidgetSpec,
  type PluginSidebarGroup,
  type PluginState,
  type TrayItemSpec,
} from '../../lib/app-config'
import { bridge, type PluginView } from '../../lib/bridge'
import { PLUGIN_TRUST_MODE_COPY, pluginPolicyViolation, type PluginCapabilityScope, type PluginOrigin } from '../../lib/plugin-policy'
import { localPluginRoute, PLUGIN_META, PLUGIN_ROUTE_KEYS, type RouteId } from '../../lib/routes'
import {
  Badge,
  Button,
  Card,
  Drawer,
  Field,
  IconTile,
  Input,
  Modal,
  PageHeader,
  SectionHeading,
  Switch,
  Tabs,
  TerminalWindow,
  cn,
} from '../../components/ui'

type PluginRoute = keyof typeof PLUGIN_META
type PluginTab = 'installed' | 'dev'
type PluginFilter = 'all' | 'enabled' | 'disabled' | 'pinned'
type PluginGroupFilter = 'all' | PluginSidebarGroup

interface PluginManifest {
  schemaVersion: number
  id: string
  name: string
  version: string
  description: string
  entry: string
  icon?: string
  sidebar?: { label: string; icon?: string; order?: number; defaultPinned?: boolean; group?: string }
  capabilityScope?: string
  nativeBindings?: string[]
  keywords?: string[]
  permissions: string[]
  hostApi?: string[]
  allowedHosts?: string[]
  executable?: string
  dashboardWidgets?: DashboardWidgetSpec[]
  trayItems?: TrayItemSpec[]
}

interface PluginRecord {
  id: string
  short: string
  name: string
  version: string
  description: string
  icon: LucideIcon
  origin: PluginOrigin
  source: PluginOrigin
  group: PluginSidebarGroup
  capabilityScope: PluginCapabilityScope
  nativeBindings: string[]
  keywords: string[]
  permissions: string[]
  manifest: PluginManifest
  route?: PluginRoute
  path?: string
  manifestSha256?: string | null
  reauthRequired?: boolean
}

/* -------------------------------------------------------------------------- */
/* Permission dictionary — Chinese label + id for capsules and detail drawer  */
/* -------------------------------------------------------------------------- */

const PERMISSION_META: Record<string, { label: string; description: string }> = {
  'fs.read': { label: '读取文件', description: '读取用户经文件选择器确认的文件，不提供目录遍历能力。' },
  'fs.write': { label: '写入文件', description: '写入用户确认的输出位置，只能写用户确认的目录。' },
  'clipboard.read': { label: '读取剪贴板', description: '用户点击「粘贴」时读取剪贴板文本，不后台轮询。' },
  'clipboard.write': { label: '写入剪贴板', description: '把结果写入系统剪贴板，由用户操作触发。' },
  'network.local': { label: '局域网访问', description: '同局域网 UDP 发现与连接，不出公网。' },
  'tray.notify': { label: '托盘通知', description: '发送系统托盘通知，需用户可见。' },
  'dialog.open': { label: '文件对话框', description: '打开系统文件选择框。' },
  'storage.kv': { label: '私有存储', description: '插件私有键值存储，卸载即清除。' },
  'process.exec': { label: '子进程调用', description: '受控子进程调用，单独声明、参数经宿主白名单校验。' },
  'theme.tokens': { label: '宿主主题', description: '读取宿主注入的 CSS 变量，纯读取。' },
  'overlay.window': { label: '桌面悬浮窗', description: '宿主托管的无边框 overlay 视图，不可聚焦、默认点击穿透、禁止屏幕捕获。' },
  'input.global_shortcut': { label: '全局快捷键', description: '注册全局快捷键，仅插件启用期间生效，停用即注销。' },
  'input.monitor': { label: '输入事件订阅', description: '订阅全局输入事件回调，仅插件启用期间生效，停用自动退订。' },
  'clipboard.guard': { label: '剪贴板守卫', description: '写入敏感文本，到期自动清除并跳过剪贴板历史，必须 sensitive: true。' },
  'vault.fs': { label: '私有保险库', description: '插件私有加密保险库：读 / 写 / 导入 / 导出，仅本插件 vault 目录，导入导出需用户确认。' },
  'http.proxy': { label: '受限 HTTP 代理', description: '经宿主代理发起受限 HTTP 请求，仅 allowedHosts 白名单 host:port，逐跳校验。' },
  'system.wallpaper': { label: '壁纸修改', description: '修改当前用户桌面与锁屏背景（普通用户权限，opt-in + 审计）。' },
}

function permissionLabel(id: string): string {
  return PERMISSION_META[id]?.label ?? id
}

function permissionDescription(id: string): string {
  return PERMISSION_META[id]?.description ?? 'manifest.json 声明的权限。'
}

/** `1x1` (schema) → `1×1` (display). */
function widgetSizeLabel(size: string): string {
  return size.replace('x', '×')
}

/* -------------------------------------------------------------------------- */
/* Builtin plugin data — mirrors plugins-builtin/<id>/manifest.json           */
/* -------------------------------------------------------------------------- */

function builtinManifest(key: PluginRoute): PluginManifest {
  const meta = PLUGIN_META[key]
  return {
    schemaVersion: 1,
    id: meta.id,
    name: meta.name,
    version: meta.version,
    description: meta.description,
    entry: 'ui/index.html',
    icon: 'icon.svg',
    sidebar: {
      label: meta.sidebarLabel,
      icon: meta.sidebarIcon,
      order: meta.order,
      defaultPinned: meta.defaultPinned,
      group: meta.group,
    },
    capabilityScope: meta.capabilityScope,
    ...(meta.capabilityScope === 'native' ? { nativeBindings: meta.nativeBindings ?? [] } : {}),
    permissions: meta.permissions,
    hostApi: meta.hostApi,
    keywords: meta.keywords,
    ...(meta.allowedHosts ? { allowedHosts: meta.allowedHosts } : {}),
    dashboardWidgets: meta.dashboardWidgets ?? [],
    trayItems: meta.trayItems ?? [],
  }
}

const BUILTIN_PLUGINS: PluginRecord[] = PLUGIN_ROUTE_KEYS.map((key) => {
  const meta = PLUGIN_META[key]
  return {
    id: meta.id,
    short: key.startsWith('plugin-') ? key.replace('plugin-', '') : key,
    name: meta.name,
    version: meta.version,
    description: meta.description,
    icon: meta.icon,
    origin: 'builtin',
    source: 'builtin',
    group: meta.group,
    capabilityScope: meta.capabilityScope,
    nativeBindings: meta.nativeBindings ?? [],
    keywords: meta.keywords,
    permissions: meta.permissions,
    manifest: builtinManifest(key),
    route: key,
  }
})

const SAMPLE_INSTALL_PATH = 'plugins-packages/dist/useful.wallpaper-1.0.0.zip'

function pluginRecordFromView(view: PluginView): PluginRecord {
  const group = (view.sidebar?.group ?? 'extra') as PluginSidebarGroup
  const manifest: PluginManifest = {
    schemaVersion: 1,
    id: view.id,
    name: view.name,
    version: view.version,
    description: view.description,
    entry: view.entry,
    icon: view.sidebar?.icon ?? 'puzzle',
    sidebar: view.sidebar
      ? {
          label: view.sidebar.label,
          icon: view.sidebar.icon ?? undefined,
          order: view.sidebar.order ?? undefined,
          defaultPinned: view.sidebar.defaultPinned ?? undefined,
          group: view.sidebar.group ?? undefined,
        }
      : undefined,
    capabilityScope: view.capabilityScope,
    nativeBindings: view.nativeBindings,
    keywords: view.keywords,
    permissions: view.permissions,
    hostApi: view.hostApi,
    allowedHosts: view.allowedHosts ?? [],
    dashboardWidgets: view.dashboardWidgets,
    trayItems: view.trayItems,
  }
  return {
    id: view.id,
    short: `local-${view.id.split('.').pop() ?? 'plugin'}`,
    name: view.name,
    version: view.version,
    description: view.description,
    icon: Puzzle,
    origin: 'local',
    source: 'local',
    group,
    capabilityScope: view.capabilityScope,
    nativeBindings: view.nativeBindings,
    keywords: view.keywords,
    permissions: view.permissions,
    manifest,
    path: view.dir,
    manifestSha256: view.manifestSha256,
    reauthRequired: view.reauthRequired,
  }
}

const FILTERS: Array<{ id: PluginFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'enabled', label: '已启用' },
  { id: 'disabled', label: '已禁用' },
  { id: 'pinned', label: '已固定侧栏' },
]

const GROUP_FILTERS: Array<{ id: PluginGroupFilter; label: string }> = [
  { id: 'all', label: '全部分组' },
  { id: 'network', label: PLUGIN_GROUP_LABELS.network },
  { id: 'media', label: PLUGIN_GROUP_LABELS.media },
  { id: 'files', label: PLUGIN_GROUP_LABELS.files },
  { id: 'system', label: PLUGIN_GROUP_LABELS.system },
  { id: 'extra', label: PLUGIN_GROUP_LABELS.extra },
]

/* -------------------------------------------------------------------------- */
/* Development & spec tab data — PLUGIN_SPEC.md v1.4                          */
/* -------------------------------------------------------------------------- */

const MANIFEST_FIELDS: Array<{ field: string; type: string; required: string; note: string }> = [
  { field: 'schemaVersion', type: 'number', required: '可选', note: '当前为 1。' },
  { field: 'id', type: 'string', required: '必填', note: '全局唯一，小写反向域名式，如 useful.hash-check。' },
  { field: 'name', type: 'string', required: '必填', note: '显示名称（插件卡 / 侧栏入口）。' },
  { field: 'version', type: 'string', required: '必填', note: '语义化版本 x.y.z。' },
  { field: 'description', type: 'string', required: '必填', note: '一句话说明插件做什么。' },
  { field: 'entry', type: 'string', required: '必填', note: '入口 HTML 相对路径，如 ui/index.html，文件必须存在。' },
  { field: 'icon', type: 'string', required: '可选', note: '图标文件相对名，缺省用默认拼图图标。' },
  { field: 'sidebar', type: 'object', required: '可选', note: '侧栏入口：{ label, icon, order, defaultPinned, group }。' },
  {
    field: 'sidebar.defaultPinned',
    type: 'boolean',
    required: '可选',
    note: '安装后是否默认固定到侧栏，缺省 false；只是初始值，用户可随时取消固定（AppConfig.pluginStates.<id>.pinned）。',
  },
  {
    field: 'sidebar.group',
    type: 'string',
    required: '可选',
    note: 'v1.2 起：挂载槽位 network / media / files / system / extra，缺省 extra；workspace / platform 是受保护分组，声明即拒绝。',
  },
  { field: 'permissions', type: 'string[]', required: '必填', note: '最小权限声明（见 §3 白名单）。' },
  { field: 'hostApi', type: 'string[]', required: '可选', note: '用到的宿主 IPC 能力（见 §4 白名单）。' },
  { field: 'capabilityScope', type: 'string', required: '可选', note: 'v1.2 起：能力层级，sandbox（默认）| native。' },
  { field: 'nativeBindings', type: 'string[]', required: '条件必填', note: 'v1.2 起：native 必填且非空；sandbox 禁止声明；条目必须在宿主 nativeBindings 白名单内。' },
  { field: 'keywords', type: 'string[]', required: '可选', note: 'v1.2 起：检索关键词（string[]），参与插件中心搜索 name + id + description + keywords。' },
  {
    field: 'dashboardWidgets',
    type: 'DashboardWidgetSpec[]',
    required: '条件必填',
    note: 'v1.3 新增：工作台卡片声明（1–2 张）。具备 entry 的插件必须同步交付；每项字段语义见下方「dashboardWidgets 工作台卡片契约」。',
  },
  {
    field: 'trayItems',
    type: 'TrayItemSpec[]',
    required: '可选',
    note: 'v1.4 新增：动态托盘菜单声明，可选，单插件最多 2 项；同插件 id 唯一 a-z0-9- / label ≤32 / kind status|toggle|action / toggle|action 必填 actionId / defaultVisible 缺省 true / order。',
  },
  { field: 'allowedHosts', type: 'string[]', required: '条件必填', note: 'http.proxy 的域名 / 本地主机:端口白名单；仅可随 http.proxy 声明，不能为空。' },
  { field: 'executable', type: 'string', required: '可选', note: '本地可执行入口相对路径；只允许经 Host SDK 受控调用。' },
]

const HOST_SDK_ROWS: Array<{ api: string; signature: string; note: string }> = [
  { api: 'ui.toast', signature: 'ui.toast(string | { message, level?, durationMs? })', note: '标准应用内轻提示；宿主基础能力，所有有效启用插件默认可用，无需申请权限' },
  { api: 'tray.notify', signature: 'tray.notify({ title, body })', note: '发送一条系统托盘通知' },
  { api: 'dialog.open', signature: 'dialog.open({ filters, multiple })', note: '打开系统文件选择对话框' },
  { api: 'storage.kv', signature: 'storage.kv.get(key) / storage.kv.set(key, value)', note: '插件私有键值存储，卸载即清除' },
  { api: 'process.exec', signature: 'process.exec(command, args)', note: '受控子进程，须单独声明 process.exec 权限' },
  { api: 'theme.tokens', signature: 'theme.tokens()', note: '读取宿主注入的 --c-* 变量，浅色 / 深色自动换肤' },
]

/* Phase 1.7 · dashboardWidgets[] v1.3 schema fields and widget contract. */

const WIDGET_SPEC_FIELDS: Array<{ field: string; type: string; required: string; note: string }> = [
  { field: 'id', type: 'string', required: '必填', note: '插件内唯一的卡片 id（小写短横线）；全局 key 为 pluginId:widgetId，如 useful.campus-auth:campus-auth。' },
  { field: 'title', type: 'string', required: '必填', note: '卡片标题，显示在工作台卡片头部。' },
  { field: 'description', type: 'string', required: '必填', note: '一句话说明卡片展示什么、能做什么。' },
  { field: 'entry', type: 'string', required: '必填', note: '卡片 HTML 入口相对路径，如 widgets/campus-auth.html；文件必须存在。' },
  { field: 'surface', type: 'control | telemetry | content', required: '必填', note: '表面类型：control 控制台 / telemetry 遥测 / content 内容。' },
  { field: 'supportedSizes', type: 'DashboardWidgetSize[]', required: '必填', note: '全部支持尺寸：1x1 / 2x1 / 1x2 / 2x2 / 4x1；卡片必须在每个 supportedSizes 下响应式适配。' },
  { field: 'defaultSize', type: 'DashboardWidgetSize', required: '必填', note: '默认尺寸，必须命中 supportedSizes。' },
  { field: 'defaultVisible', type: 'boolean', required: '必填', note: '是否默认出现在工作台（true / false）。' },
  { field: 'order', type: 'number', required: '可选', note: '同插件多张卡片的排序号（升序）。' },
  { field: 'refreshMode', type: 'push | poll | manual', required: '必填', note: '刷新方式：push 主动推送 / poll 轮询 / manual 手动。' },
  { field: 'refreshIntervalMs', type: 'number', required: 'poll 必填', note: '轮询间隔毫秒；refresh poll >=2000（refreshIntervalMs >= 2000），低于 2000 校验失败。' },
  { field: 'actions', type: 'string[]', required: '必填', note: '微交互 action 白名单，只允许小写 a-z0-9-（^[a-z0-9-]+$）；宿主校验后才交给 onAction。' },
]

const WIDGET_SPEC_RULES: string[] = [
  'Co-Design Mandate：具备 entry 的插件必须同步交付 dashboardWidgets（1–2 张）+ 全 supportedSizes 响应式卡片 + PluginWidgetContract 数据与动作接口。',
  'supportedSizes 只能取 1x1 / 2x1 / 1x2 / 2x2 / 4x1；defaultSize 必须命中 supportedSizes；卡片要在每个 supportedSizes 重新排版，不允许横向溢出。',
  'refreshMode=poll 必须声明 refreshIntervalMs 且 >= 2000ms；push 由插件主动 emitState；manual 只在用户操作时刷新。',
  'actions 只能使用小写 a-z0-9- 且不得重复；宿主只把 actions 白名单内的 actionId 交给 onAction。',
  '低占用挂起（low-occupancy suspend）：onVisibilityChange(false) 时停止轮询与高频动画，恢复可见后再继续；onResize 收到尺寸变化时做响应式重排。',
]

const WIDGET_CONTRACT_ROWS: Array<{ api: string; signature: string; note: string }> = [
  { api: 'getSnapshot', signature: 'getSnapshot(ctx: WidgetSnapshotContext): TState | Promise<TState>', note: '返回最新快照；宿主在挂载、可见性变化与刷新时调用。' },
  { api: 'onAction', signature: 'onAction(actionId, payload?): unknown', note: '处理 actions[] 白名单内的微交互（宿主先校验 actionId）。' },
  { api: 'onResize?', signature: 'onResize(size: DashboardWidgetSize): void', note: '可选：卡片吸附到受支持的尺寸时做响应式重排。' },
  { api: 'onVisibilityChange?', signature: 'onVisibilityChange(active: boolean): void', note: '可选：低占用挂起（low-occupancy suspend），active=false 时停止轮询与高频动画。' },
]

const WIDGET_HOST_SDK_ROWS: Array<{ api: string; signature: string; note: string }> = [
  { api: 'emitState', signature: 'window.usefulTool.widget.emitState(state)', note: '向宿主卡片框架提交最新状态快照。' },
  { api: 'invokeAction', signature: 'window.usefulTool.widget.invokeAction(actionId, payload?)', note: '在 actions 白名单内触发一次微交互。' },
  { api: 'navigateToPlugin', signature: 'window.usefulTool.widget.navigateToPlugin()', note: '跳转到该插件自己的完整页面。' },
  { api: 'getSize', signature: 'window.usefulTool.widget.getSize()', note: '读取当前卡片尺寸（DashboardWidgetSize）。' },
  { api: 'onSizeChange', signature: 'window.usefulTool.widget.onSizeChange(listener)', note: '订阅尺寸变化，返回取消订阅函数。' },
]

/* Phase 1.8 · trayItems[] v1.4 dynamic tray contract and v1.4 whitelist. */

const TRAY_SPEC_FIELDS: Array<{ field: string; type: string; required: string; note: string }> = [
  { field: 'id', type: 'string', required: '必填', note: '同插件内唯一，只允许小写 a-z0-9-；全局 key 为 pluginId:trayItemId，如 useful.campus-auth:campus-status。' },
  { field: 'label', type: 'string', required: '必填', note: '托盘菜单项显示文字，≤32 字符。' },
  { field: 'kind', type: 'status | toggle | action', required: '必填', note: 'status 只读状态 / toggle 开关 / action 动作。' },
  { field: 'actionId', type: 'string', required: 'toggle|action 必填', note: 'toggle|action 必填，只允许小写 a-z0-9-；status 可省略。宿主校验后交给插件 onAction。' },
  { field: 'defaultVisible', type: 'boolean', required: '可选', note: '默认是否显示；缺省 true。' },
  { field: 'order', type: 'number', required: '可选', note: '同插件内排序号（升序）。' },
]

const TRAY_SPEC_RULES: string[] = [
  'trayItems 可选：单插件最多 2 项（0–2 项）；同插件 id 唯一（a-z0-9-），label ≤32 字符，kind 只能取 status / toggle / action。',
  'toggle 与 action 必填 actionId（小写 a-z0-9-）；defaultVisible 缺省 true；order 为同插件内排序号（升序）。',
  '内置默认共 5 项（4 个预装插件）：useful.campus-auth 2 项 — 校园网在线状态（status）+ 立即重连（action）；useful.cloud-drive 1 项 — WebDAV 服务开关（toggle）；useful.lan-share 1 项 — 局域网接收开关（toggle）；useful.network-tools 1 项 — 快速刷新 DNS（action）。',
  '三段式托盘：顶部核心区（固定 4 条）/ 中部插件动态区（插件 trayItems，可显隐、可排序）/ 底部系统区（固定 2 条）。',
  '中部插件动态区直接显示前 4 条（top4）；超过 4 条时其余自动折叠进「更多插件操作」子菜单。',
]

const TRAY_BUILTIN_DEFAULTS: Array<{ pluginId: string; count: number; detail: string }> = [
  { pluginId: 'useful.campus-auth', count: 2, detail: '校园网在线状态（status）+ 立即重连（action · reconnect）' },
  { pluginId: 'useful.cloud-drive', count: 1, detail: 'WebDAV 服务开关（toggle · toggle-webdav）' },
  { pluginId: 'useful.lan-share', count: 1, detail: '局域网接收开关（toggle · toggle-receive）' },
  { pluginId: 'useful.network-tools', count: 1, detail: '快速刷新 DNS（action · flush-dns）' },
]

const V14_ADVANCED_PLUGINS: Array<{ name: string; note: string }> = [
  { name: '本地 .kdbx 密码库', note: '本地密码库（预留）' },
  { name: '离线+划词翻译', note: '离线词典 + 划词翻译（预留）' },
  { name: '多源天气', note: '多数据源天气（预留）' },
  { name: '2D/3D 桌宠', note: '桌面宠物（预留）' },
  { name: '拾光风每日壁纸', note: '每日壁纸 · system.wallpaper（预留）' },
  { name: 'TranslucentTB 透明任务栏', note: '透明任务栏 · sidecar:translucenttb（预留）' },
  { name: '纯 Rust 多邮箱聚合', note: '多邮箱聚合 · mail:imap-smtp（预留）' },
]

const V12_EXTRA_PERMISSIONS: Array<{ id: string; label: string; description: string }> = [
  {
    id: 'overlay.window',
    label: '桌面悬浮窗',
    description: '创建宿主托管的无边框 overlay 视图：不可聚焦（non-focusable）、默认点击穿透（click-through）、不进入任务栏、禁止屏幕捕获；不能模拟输入。',
  },
  {
    id: 'input.global_shortcut',
    label: '全局快捷键',
    description: '注册全局快捷键；仅插件启用期间生效，停用即注销，冲突返回 E_CONFLICT。',
  },
  {
    id: 'input.monitor',
    label: '全局输入事件订阅',
    description: '订阅全局输入事件回调（{ type, key, time } 摘要，不含输入文本）；仅插件启用期间生效，停用自动退订。',
  },
  {
    id: 'clipboard.guard',
    label: '剪贴板守卫',
    description: '写入敏感文本必须 sensitive: true，到期自动清除并跳过剪贴板历史与云同步。',
  },
  {
    id: 'vault.fs',
    label: '私有加密保险库',
    description: '插件私有加密 vault 的读 / 写 / 导入 / 导出；仅本插件 vault 目录，导入导出需用户确认，禁止 .. 与路径穿越。',
  },
  {
    id: 'http.proxy',
    label: '受限 HTTP 代理',
    description: '经宿主代理发起受限 HTTP 请求；URL host + port 必须与 manifest.allowedHosts 精确匹配，每次重定向逐跳重检，强制 timeout 与响应体上限。',
  },
]

const SECURITY_REDLINES: Array<{ title: string; description: string }> = [
  {
    title: '默认拒绝（deny by default）',
    description: '未在 permissions 声明、未在安装时逐项向用户确认的权限一律 E_PERMISSION_DENIED；未知权限直接使 manifest 校验失败。',
  },
  {
    title: 'opt-in · 仅启用时生效',
    description: '权限只在插件 enabled 时激活；停用 / 卸载立即回收：overlay 关闭、快捷键注销、monitor 订阅取消、剪贴板守卫定时器停止。',
  },
  {
    title: '宿主每次调用都校验',
    description: '权限 → 参数 → 审计，任一步失败即拒绝；插件传入的路径、URL、尺寸、回调一律不可信。',
  },
  {
    title: 'http.proxy',
    description: 'URL host + port 与 allowedHosts 精确匹配；每个重定向逐跳重检；强制 timeout 与响应体大小上限。',
  },
  {
    title: 'overlay.window',
    description: '非聚焦（non-focusable）、默认点击穿透（click-through）、不进入任务栏、禁止屏幕捕获；不能模拟输入。',
  },
  {
    title: 'clipboard.guard',
    description: '敏感写入必须 sensitive: true；到期自动清除并标记敏感，跳过剪贴板历史（clipboard history skip）与云同步。',
  },
  {
    title: 'vault.fs',
    description: '每插件独立 vault 目录、加密存储；禁止直接文件路径与 .. 路径穿越；导入导出必须用户确认对话框。',
  },
  {
    title: '全量审计（all audit logged）',
    description: '所有新增权限的 IPC 调用写宿主审计日志（插件 id、权限、API、结果、耗时），失败同样记录。',
  },
  {
    title: '没有例外通道',
    description: '不存在 raw shell、任意命令、驱动加载 / 内核接口；process.exec 仍只按既有受控白名单契约执行。',
  },
]

const V12_SAMPLE_MANIFEST: PluginManifest = {
  schemaVersion: 1,
  id: 'com.example.weather',
  name: '天气卡片',
  version: '1.0.0',
  description: '在桌面悬浮窗显示天气。',
  entry: 'ui/index.html',
  icon: 'icon.svg',
  sidebar: { label: '天气卡片', icon: 'cloud-sun', order: 40, defaultPinned: false, group: 'extra' },
  capabilityScope: 'sandbox',
  keywords: ['天气', '悬浮窗', 'weather'],
  permissions: ['overlay.window', 'http.proxy'],
  hostApi: ['theme.tokens'],
  allowedHosts: ['api.open-meteo.com'],
}

const V12_SAMPLE_MANIFEST_JSON = JSON.stringify(V12_SAMPLE_MANIFEST, null, 2)

const V12_POLICY_CARDS: Array<{ title: string; description: string; extra?: string }> = [
  {
    title: 'sidebar.group · 五槽位挂载',
    description:
      'sidebar.group 可选 network（网络中心）/ media（传输与媒体）/ files（文件与效率）/ system（系统维护）/ extra（拓展工具），缺省 extra；workspace 与 platform 是受保护分组，插件声明即拒绝。',
    extra:
      '侧栏排序：核心入口置顶 → enabled && pinned 的插件按 order 升序 → id 字典序。被策略拦截的插件不计入可用已启用。',
  },
  {
    title: 'capabilityScope · nativeBindings',
    description:
      'capabilityScope 可选 sandbox（默认）| native。native 必须声明非空 nativeBindings 且命中宿主白名单；sandbox 禁止声明 nativeBindings。',
    extra: '插件行上的「原生绑定」标签只在 capabilityScope === native 时显示。',
  },
  {
    title: 'keywords · 检索关键词',
    description:
      'keywords 可选 string[]；参与插件中心搜索：name + id + description + keywords.join(\' \')，大小写不敏感。',
    extra: '例如 drcom 命中校园网认证，死链命中书签管理，ncmdump 命中音乐解锁。',
  },
  {
    title: 'PluginPolicy · 信任策略',
    description:
      'Rust 的 PluginPolicy trait 有两种策略实现：默认 PermissivePersonalPolicy（个人宽松）对所有通过格式 / 权限白名单校验的插件一视同仁，本地插件也可使用 native / nativeBindings；StrictSandboxPolicy（严格隔离）仅允许 builtin 使用 native / nativeBindings，local 申请即被拦截。',
    extra: 'pluginTrustMode 取 permissive | strict，存于 AppConfig.pluginTrustMode，默认 permissive。',
  },
  {
    title: 'origin · 物理来源',
    description:
      'origin 是宿主判定的物理来源：builtin | local，manifest 不可声明。strict 模式下插件行显示「预装 / 外部」来源徽标，permissive 模式不显示来源徽标。',
    extra: '被严格隔离策略拦截的本地插件在行内显示「策略拦截」与拦截原因，且不计入可用已启用。',
  },
]

/* -------------------------------------------------------------------------- */
/* Detail drawer                                                               */
/* -------------------------------------------------------------------------- */

function ManifestDrawer({ plugin, onClose }: { plugin: PluginRecord | null; onClose: () => void }) {
  const { toast, config } = useApp()
  if (!plugin) return null

  const pretty = JSON.stringify(plugin.manifest, null, 2)
  const Icon = plugin.icon
  const sidebar = plugin.manifest.sidebar
  const allowedHosts = plugin.manifest.allowedHosts ?? []
  const dashboardWidgets = plugin.manifest.dashboardWidgets ?? []
  const trayItems = plugin.manifest.trayItems ?? []
  const originLabel = plugin.origin === 'builtin' ? '预装' : '外部'
  const blockedReason = pluginPolicyViolation(
    { origin: plugin.origin, capabilityScope: plugin.capabilityScope, nativeBindings: plugin.nativeBindings },
    config.pluginTrustMode,
  )

  const copyManifest = () => {
    try {
      void navigator.clipboard?.writeText(pretty).catch(() => undefined)
    } catch {
      /* clipboard unavailable */
    }
    toast('已复制 manifest.json', 'success')
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title={`${plugin.name} · manifest`}
      subtitle={`${plugin.id} · v${plugin.version} · ${originLabel}`}
      width={560}
      testId="plugin-manifest-drawer"
      footer={
        <Button variant="secondary" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="flex items-start gap-3">
        <IconTile tone="strong" className="h-12 w-12 rounded-lg">
          <Icon className="h-[22px] w-[22px]" strokeWidth={1.7} />
        </IconTile>
        <div className="min-w-0">
          <p className="text-[13.5px] leading-[1.6] text-body">{plugin.description}</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Badge tone={plugin.origin === 'builtin' ? 'outline' : 'teal'}>{originLabel}</Badge>
            {plugin.capabilityScope === 'native' && <Badge tone="amber">原生绑定</Badge>}
            <Badge tone="outline">入口 {plugin.manifest.entry}</Badge>
            <Badge tone="outline">托盘 {trayItems.length}</Badge>
          </div>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-3 gap-2">
        {[
          ['插件 ID', plugin.id],
          ['版本', `v${plugin.version}`],
          ['来源', originLabel],
        ].map(([label, value]) => (
          <div key={label} className="rounded-md bg-surface-soft px-3 py-2">
            <div className="type-caption-upper text-muted-soft">{label}</div>
            <div className="mt-0.5 truncate font-mono text-[11.5px] text-ink">{value}</div>
          </div>
        ))}
      </div>

      {sidebar && (
        <div className="mt-2 grid grid-cols-4 gap-2">
          <div className="rounded-md bg-surface-soft px-3 py-2">
            <div className="type-caption-upper text-muted-soft">侧栏标签</div>
            <div className="mt-0.5 truncate text-[12px] text-ink">{sidebar.label}</div>
          </div>
          <div className="rounded-md bg-surface-soft px-3 py-2">
            <div className="type-caption-upper text-muted-soft">侧栏排序</div>
            <div className="ut-tnum mt-0.5 font-mono text-[11.5px] text-ink">{sidebar.order ?? '—'}</div>
          </div>
          <div className="rounded-md bg-surface-soft px-3 py-2">
            <div className="type-caption-upper text-muted-soft">默认固定</div>
            <div className="mt-0.5 font-mono text-[11.5px] text-ink">{String(sidebar.defaultPinned ?? false)}</div>
          </div>
          <div className="rounded-md bg-surface-soft px-3 py-2">
            <div className="type-caption-upper text-muted-soft">挂载分组</div>
            <div className="mt-0.5 truncate text-[12px] text-ink">{PLUGIN_GROUP_LABELS[plugin.group]}</div>
          </div>
        </div>
      )}

      <div className="mt-2 grid grid-cols-3 gap-2">
        <div className="rounded-md bg-surface-soft px-3 py-2">
          <div className="type-caption-upper text-muted-soft">能力层级</div>
          <div className="mt-0.5 truncate text-[12px] text-ink">
            {plugin.capabilityScope === 'native' ? '原生绑定 native' : '沙箱 sandbox'}
          </div>
        </div>
        <div className="rounded-md bg-surface-soft px-3 py-2">
          <div className="type-caption-upper text-muted-soft">nativeBindings</div>
          <div className="mt-0.5 break-all font-mono text-[11.5px] text-ink">
            {plugin.nativeBindings.length > 0 ? plugin.nativeBindings.join(' · ') : '—'}
          </div>
        </div>
        <div className="rounded-md bg-surface-soft px-3 py-2">
          <div className="type-caption-upper text-muted-soft">keywords</div>
          <div className="mt-0.5 truncate text-[12px] text-ink">{plugin.keywords.join(' / ')}</div>
        </div>
      </div>

      {blockedReason && (
        <div
          data-testid="plugin-drawer-policy-blocked"
          className="mt-3 flex items-start gap-2 rounded-md border border-error/40 px-3 py-2.5 text-[12.5px] leading-[1.55] text-error"
          style={{ backgroundColor: 'var(--c-error-soft)' }}
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.8} />
          <span>{blockedReason}</span>
        </div>
      )}

      {plugin.origin === 'local' && (
        <div data-testid="plugin-grant-detail" className="mt-5 rounded-md border border-hairline bg-surface-soft px-3 py-2.5">
          <div className="type-caption-upper text-muted">本地插件授权记录</div>
          <div className="mt-1 break-all font-mono text-[11.5px] text-body">
            SHA-256：{plugin.manifestSha256 || config.pluginGrants[plugin.id]?.manifestSha256 || '—'}
          </div>
          <div className="mt-1 text-[12px] leading-[1.5] text-muted">
            已授权：{config.pluginGrants[plugin.id]?.grantedPermissions.join(' / ') || '—'} · 安装时间：
            {config.pluginGrants[plugin.id]?.installedAt ? new Date(config.pluginGrants[plugin.id].installedAt).toLocaleString('zh-CN') : '—'}
          </div>
        </div>
      )}

      <h3 className="type-title-sm mt-5 text-ink">权限列表</h3>
      <div className="mt-2 divide-y divide-hairline-soft rounded-md border border-hairline">
        {plugin.permissions.length === 0 ? (
          <div className="px-3 py-3 text-[12.5px] text-muted">未声明任何权限</div>
        ) : (
          plugin.permissions.map((pid) => (
            <div key={pid} className="flex items-start gap-3 px-3 py-2.5">
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={1.8} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] text-ink">{permissionLabel(pid)}</span>
                  <span className="font-mono text-[11px] text-muted-soft">{pid}</span>
                </div>
                <p className="mt-0.5 text-[12px] leading-[1.5] text-muted">{permissionDescription(pid)}</p>
              </div>
            </div>
          ))
        )}
      </div>

      {allowedHosts.length > 0 && (
        <div className="mt-4 rounded-md border border-hairline bg-surface-soft px-3 py-2.5">
          <div className="type-caption-upper text-muted">allowedHosts</div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {allowedHosts.map((host) => (
              <span key={host} className="rounded-pill border border-hairline bg-canvas px-2 py-[2px] font-mono text-[11.5px] text-ink">
                {host}
              </span>
            ))}
          </div>
        </div>
      )}

      <section data-testid="plugin-widgets-detail" className="mt-5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="type-title-sm text-ink">工作台卡片（dashboardWidgets）</h3>
          <span className="type-caption text-muted-soft">
            {dashboardWidgets.length > 0 ? `${dashboardWidgets.length} 张 · 全局 key = pluginId:widgetId` : 'dashboardWidgets: []'}
          </span>
        </div>
        {dashboardWidgets.length === 0 ? (
          <div className="mt-2 rounded-md border border-dashed border-hairline bg-surface-soft px-3 py-2.5 text-[12.5px] text-muted">
            未声明工作台卡片
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            {dashboardWidgets.map((widget) => (
              <div key={widget.id} className="rounded-md border border-hairline bg-surface-soft p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-mono text-[12px] font-medium text-ink">
                    {plugin.id}:{widget.id}
                  </span>
                  <Badge tone="outline">{widget.surface}</Badge>
                  <Badge tone="outline">{widgetSizeLabel(widget.defaultSize)} · 默认</Badge>
                  <Badge tone={widget.defaultVisible ? 'teal' : 'outline'}>
                    {widget.defaultVisible ? '默认可见' : '默认隐藏'}
                  </Badge>
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] leading-[1.55]">
                  {([
                    ['id', `${plugin.id}:${widget.id}`],
                    ['title', widget.title],
                    ['description', widget.description],
                    ['entry', widget.entry],
                    ['surface', widget.surface],
                    ['supportedSizes', widget.supportedSizes.map(widgetSizeLabel).join(' / ')],
                    ['defaultSize', widgetSizeLabel(widget.defaultSize)],
                    ['defaultVisible', String(widget.defaultVisible)],
                    ['order', widget.order !== undefined ? String(widget.order) : '—'],
                    ['refreshMode', widget.refreshMode],
                    ...(widget.refreshIntervalMs !== undefined
                      ? [['refreshIntervalMs', String(widget.refreshIntervalMs)] as [string, string]]
                      : []),
                    ['actions', JSON.stringify(widget.actions)],
                  ] as Array<[string, string]>).map(([label, value]) => (
                    <div key={label} className="flex min-w-0 gap-1.5">
                      <dt className="shrink-0 text-muted-soft">{label}</dt>
                      <dd className="min-w-0 break-all font-mono text-[11.5px] text-ink">{value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        )}
      </section>

      <section data-testid="plugin-tray-items-detail" className="mt-5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="type-title-sm text-ink">托盘菜单项（trayItems）</h3>
          <span className="type-caption text-muted-soft">
            {trayItems.length > 0 ? `${trayItems.length} 项 · 全局 key = pluginId:trayItemId` : 'trayItems: []'}
          </span>
        </div>
        {trayItems.length === 0 ? (
          <div className="mt-2 rounded-md border border-dashed border-hairline bg-surface-soft px-3 py-2.5 text-[12.5px] text-muted">
            未声明托盘菜单项
          </div>
        ) : (
          <div className="mt-2 space-y-2">
            {trayItems.map((item) => (
              <div key={item.id} className="rounded-md border border-hairline bg-surface-soft p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-mono text-[12px] font-medium text-ink">
                    {plugin.id}:{item.id}
                  </span>
                  <Badge tone="outline">{item.kind}</Badge>
                  {item.actionId !== undefined && <Badge tone="outline">actionId: {item.actionId}</Badge>}
                  <Badge tone={item.defaultVisible === false ? 'outline' : 'teal'}>
                    {item.defaultVisible === undefined ? '默认 true' : item.defaultVisible ? '默认可见' : '默认隐藏'}
                  </Badge>
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] leading-[1.55]">
                  {([
                    ['id', `${plugin.id}:${item.id}`],
                    ['label', item.label],
                    ['kind', item.kind],
                    ['actionId', item.actionId ?? '—'],
                    ['defaultVisible', item.defaultVisible === undefined ? '默认 true' : String(item.defaultVisible)],
                    ['order', item.order !== undefined ? String(item.order) : '—'],
                  ] as Array<[string, string]>).map(([label, value]) => (
                    <div key={label} className="flex min-w-0 gap-1.5">
                      <dt className="shrink-0 text-muted-soft">{label}</dt>
                      <dd className="min-w-0 break-all font-mono text-[11.5px] text-ink">{value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="mt-5 flex items-center justify-between">
        <h3 className="type-title-sm text-ink">manifest.json</h3>
        <Button variant="ghost" size="sm" data-testid="plugin-copy-manifest" onClick={copyManifest}>
          <Copy className="h-3.5 w-3.5" />
          复制 JSON
        </Button>
      </div>
      <TerminalWindow title="manifest.json · 只读" className="mt-2">
        <pre data-testid="plugin-manifest-json" className="whitespace-pre-wrap font-mono text-[12px] leading-[1.7] text-on-dark">
          {pretty}
        </pre>
      </TerminalWindow>
    </Drawer>
  )
}

/* -------------------------------------------------------------------------- */
/* Development & spec tab                                                      */
/* -------------------------------------------------------------------------- */

function DevSpecTab() {
  return (
    <div className="space-y-7" data-testid="plugin-dev-panel">
      <Card tone="soft" className="flex min-w-0 flex-wrap items-start justify-between gap-4 overflow-hidden p-5">
        <div className="min-w-0 max-w-[760px]">
          <div data-testid="plugin-dev-spec-version" className="inline-flex items-center gap-1.5 type-caption-upper text-muted">
            <ShieldCheck className="h-3.5 w-3.5" />
            PLUGIN SPEC · v1.4
          </div>
          <h2 className="type-title-lg mt-1 text-ink">插件规范 v1.4</h2>
          <p className="mt-1.5 text-[14px] leading-[1.6] text-body">
            插件不是另一个应用：沿用宿主同一套 DESIGN.md Token、组件与交互，所有能力经 Host IPC SDK 代理。
          </p>
          <p className="mt-1.5 text-[14px] leading-[1.6] text-body">
            <span className="font-medium text-ink">Co-Design Mandate：</span>具备 entry 的插件必须同步交付 dashboardWidgets(1–2) + 全 supportedSizes 响应式卡片 + PluginWidgetContract 数据与动作接口。
          </p>
          <p className="mt-1.5 text-[13px] leading-[1.6] text-muted">
            v1.4 在 v1.3 的 dashboardWidgets 工作台卡片与 PluginWidgetContract 数据与动作契约之上，新增 trayItems 动态托盘菜单声明与 v1.4 白名单（system.wallpaper 权限、mail:imap-smtp / sidecar:translucenttb 原生绑定）；同时保留 v1.3 延续自 v1.2 的 sidebar.group 五槽位挂载、capabilityScope 能力层级、nativeBindings 白名单、keywords 检索与 PluginPolicy 信任策略。
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge tone="outline">Spec v1.4</Badge>
          <Badge tone="outline">17 项权限</Badge>
          <Badge tone="outline">Host IPC SDK</Badge>
          <Badge tone="outline">11 个预装插件</Badge>
          <Badge tone="outline">dashboardWidgets</Badge>
          <Badge tone="outline">trayItems</Badge>
          <Badge tone="outline">v1.4 白名单</Badge>
        </div>
      </Card>

      <section>
        <SectionHeading title="manifest.json 字段" description="放在插件目录根部的声明文件；未知权限 / hostApi 一律拒绝。" />
        <Card className="w-full min-w-0 overflow-x-auto">
          <div className="min-w-[700px]">
            <div className="grid grid-cols-[190px_96px_84px_minmax(0,1fr)] gap-3 bg-surface-soft px-4 py-2 type-caption-upper text-muted">
              <span className="whitespace-nowrap">字段</span>
              <span className="whitespace-nowrap">类型</span>
              <span className="whitespace-nowrap">必填</span>
              <span className="whitespace-nowrap">说明</span>
            </div>
            {MANIFEST_FIELDS.map((f) => (
              <div
                key={f.field}
                className="grid grid-cols-[190px_96px_84px_minmax(0,1fr)] items-start gap-3 border-t border-hairline-soft px-4 py-[7px] text-[12.5px]"
              >
                <span className="whitespace-nowrap font-mono text-[12px] text-ink">{f.field}</span>
                <span className="whitespace-nowrap font-mono text-[11.5px] text-muted">{f.type}</span>
                <span className={cn('type-caption', f.required === '可选' ? 'text-muted-soft' : 'text-ink')}>{f.required}</span>
                <span className="leading-[1.55] text-body">{f.note}</span>
              </div>
            ))}
          </div>
        </Card>
      </section>

      <section data-testid="plugin-dev-widget-schema">
        <SectionHeading
          title="dashboardWidgets 工作台卡片契约"
          description="v1.3 · dashboardWidgets[] 每项字段：id / title / description / entry / surface / supportedSizes / defaultSize / defaultVisible / order / refreshMode / refreshIntervalMs / actions。"
        />
        <Card className="w-full min-w-0 overflow-x-auto">
          <div className="min-w-[720px]">
            <div className="grid grid-cols-[146px_220px_84px_minmax(0,1fr)] gap-3 bg-surface-soft px-4 py-2 type-caption-upper text-muted">
              <span className="whitespace-nowrap">字段</span>
              <span className="whitespace-nowrap">类型</span>
              <span className="whitespace-nowrap">必填</span>
              <span className="whitespace-nowrap">说明</span>
            </div>
            {WIDGET_SPEC_FIELDS.map((f) => (
              <div
                key={f.field}
                className="grid grid-cols-[146px_220px_84px_minmax(0,1fr)] items-start gap-3 border-t border-hairline-soft px-4 py-[7px] text-[12.5px]"
              >
                <span className="whitespace-nowrap font-mono text-[12px] text-ink">{f.field}</span>
                <span className="break-words font-mono text-[11.5px] text-muted">{f.type}</span>
                <span className={cn('type-caption whitespace-nowrap', f.required === '可选' ? 'text-muted-soft' : 'text-ink')}>{f.required}</span>
                <span className="leading-[1.55] text-body">{f.note}</span>
              </div>
            ))}
          </div>
        </Card>
        <ul className="mt-2.5 space-y-1.5 text-[12.5px] leading-[1.6] text-body">
          {WIDGET_SPEC_RULES.map((rule) => (
            <li key={rule} className="flex items-start gap-2">
              <span className="text-accent-teal">▸</span>
              <span>{rule}</span>
            </li>
          ))}
        </ul>
      </section>

      <section data-testid="plugin-dev-widget-contract">
        <SectionHeading
          title="PluginWidgetContract · 数据与动作接口"
          description="每张工作台卡片实现 PluginWidgetContract：getSnapshot / onAction / onResize / onVisibilityChange；低占用挂起（low-occupancy suspend）时暂停轮询。"
        />
        <Card className="w-full min-w-0 overflow-x-auto">
          <div className="min-w-[640px]">
            <div className="grid grid-cols-[150px_minmax(0,1.1fr)_minmax(0,1fr)] gap-3 bg-surface-soft px-4 py-2 type-caption-upper text-muted">
              <span className="whitespace-nowrap">方法</span>
              <span className="whitespace-nowrap">签名</span>
              <span className="whitespace-nowrap">说明</span>
            </div>
            {WIDGET_CONTRACT_ROWS.map((r) => (
              <div
                key={r.api}
                className="grid grid-cols-[150px_minmax(0,1.1fr)_minmax(0,1fr)] items-start gap-3 border-t border-hairline-soft px-4 py-2.5"
              >
                <span className="whitespace-nowrap font-mono text-[12px] text-ink">{r.api}</span>
                <span className="break-all font-mono text-[11.5px] text-muted">{r.signature}</span>
                <span className="text-[12.5px] leading-[1.5] text-body">{r.note}</span>
              </div>
            ))}
          </div>
        </Card>

        <h3 className="type-title-sm mt-4 text-ink">window.usefulTool.widget · 宿主注入 SDK</h3>
        <p className="mt-1 text-[12.5px] leading-[1.6] text-muted">
          宿主向卡片注入 window.usefulTool.widget，提供 emitState / invokeAction / navigateToPlugin / getSize / onSizeChange 五个方法；卡片通过 emitState 上报快照，通过 invokeAction 回传白名单内的 actionId。
        </p>
        <Card className="mt-2 w-full min-w-0 overflow-x-auto">
          <div className="min-w-[640px]">
            <div className="grid grid-cols-[150px_minmax(0,1.1fr)_minmax(0,1fr)] gap-3 bg-surface-soft px-4 py-2 type-caption-upper text-muted">
              <span className="whitespace-nowrap">方法</span>
              <span className="whitespace-nowrap">签名</span>
              <span className="whitespace-nowrap">说明</span>
            </div>
            {WIDGET_HOST_SDK_ROWS.map((r) => (
              <div
                key={r.api}
                className="grid grid-cols-[150px_minmax(0,1.1fr)_minmax(0,1fr)] items-start gap-3 border-t border-hairline-soft px-4 py-2.5"
              >
                <span className="whitespace-nowrap font-mono text-[12px] text-ink">{r.api}</span>
                <span className="break-all font-mono text-[11.5px] text-muted">{r.signature}</span>
                <span className="text-[12.5px] leading-[1.5] text-body">{r.note}</span>
              </div>
            ))}
          </div>
        </Card>
      </section>

      <section data-testid="plugin-dev-tray-schema">
        <SectionHeading
          title="trayItems · 动态托盘菜单契约（v1.4）"
          description="v1.4 新增 trayItems[] 动态托盘菜单声明：可选，单插件最多 2 项；字段与约束见下表。"
        />
        <Card className="w-full min-w-0 overflow-x-auto">
          <div className="min-w-[760px]">
            <div className="grid grid-cols-[146px_220px_120px_minmax(0,1fr)] gap-3 bg-surface-soft px-4 py-2 type-caption-upper text-muted">
              <span className="whitespace-nowrap">字段</span>
              <span className="whitespace-nowrap">类型</span>
              <span className="whitespace-nowrap">必填</span>
              <span className="whitespace-nowrap">说明</span>
            </div>
            {TRAY_SPEC_FIELDS.map((f) => (
              <div
                key={f.field}
                className="grid grid-cols-[146px_220px_120px_minmax(0,1fr)] items-start gap-3 border-t border-hairline-soft px-4 py-[7px] text-[12.5px]"
              >
                <span className="whitespace-nowrap font-mono text-[12px] text-ink">{f.field}</span>
                <span className="break-words font-mono text-[11.5px] text-muted">{f.type}</span>
                <span className={cn('type-caption', f.required === '可选' ? 'text-muted-soft' : 'text-ink')}>{f.required}</span>
                <span className="leading-[1.55] text-body">{f.note}</span>
              </div>
            ))}
          </div>
        </Card>
        <ul className="mt-2.5 space-y-1.5 text-[12.5px] leading-[1.6] text-body">
          {TRAY_SPEC_RULES.map((rule) => (
            <li key={rule} className="flex items-start gap-2">
              <span className="text-accent-teal">▸</span>
              <span>{rule}</span>
            </li>
          ))}
        </ul>
        <div className="mt-3 grid grid-cols-1 gap-3 [@container_main_(min-width:760px)]:grid-cols-2">
          <Card tone="soft" className="min-w-0 overflow-hidden p-4">
            <h3 className="type-title-sm text-ink">4 个预装插件 · 5 项默认 trayItems</h3>
            <ul className="mt-2 space-y-1.5 text-[12.5px] leading-[1.6] text-body">
              {TRAY_BUILTIN_DEFAULTS.map((entry) => (
                <li key={entry.pluginId} className="flex items-start gap-2">
                  <span className="text-accent-teal">▸</span>
                  <span>
                    <span className="font-mono text-[11.5px] text-ink">{entry.pluginId}</span> · {entry.count} 项：{entry.detail}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
          <Card tone="soft" className="min-w-0 overflow-hidden p-4">
            <h3 className="type-title-sm text-ink">三段式托盘菜单</h3>
            <ul className="mt-2 space-y-1.5 text-[12.5px] leading-[1.6] text-body">
              <li>顶部核心区：固定 4 条核心操作，不占插件名额。</li>
              <li>中部插件动态区：按已启用插件的 trayItems 动态生成，可显隐、可排序；前 4 条直接显示（top4），超过 4 条自动折叠进「更多插件操作」。</li>
              <li>底部系统区：固定 2 条。</li>
            </ul>
          </Card>
        </div>
      </section>

      <section data-testid="plugin-dev-v14-whitelist">
        <SectionHeading
          title="v1.4 新增白名单 · 进阶二线预留"
          description="v1.4 新增 1 项权限 system.wallpaper 与 2 项 nativeBindings mail:imap-smtp、sidecar:translucenttb；7 个进阶二线插件仅白名单预留，无业务实现。"
        />
        <div className="grid grid-cols-1 gap-3 [@container_main_(min-width:560px)]:grid-cols-2 [@container_main_(min-width:900px)]:grid-cols-3">
          <Card tone="soft" className="min-w-0 overflow-hidden p-4">
            <div className="flex items-start gap-2.5">
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} />
              <div className="min-w-0">
                <h3 className="type-title-sm text-ink">system.wallpaper · 壁纸修改</h3>
                <p className="mt-1 text-[13px] leading-[1.6] text-body">
                  修改当前用户桌面与锁屏背景（普通用户权限，opt-in + 审计）。
                </p>
                <p className="mt-1.5 text-[12.5px] leading-[1.6] text-muted">
                  普通用户权限：无需管理员权限、无 UAC；安装时 opt-in 逐项确认，每次调用写宿主审计日志。
                </p>
              </div>
            </div>
          </Card>
          <Card tone="soft" className="min-w-0 overflow-hidden p-4">
            <h3 className="type-title-sm text-ink">mail:imap-smtp · 原生绑定</h3>
            <p className="mt-1 text-[13px] leading-[1.6] text-body">
              受控 IMAP/SMTP：仅 allowedHosts 白名单内的邮件服务器；本地 SQLite 同步，配套 vault.fs / tray.notify / clipboard.guard。
            </p>
            <p className="mt-1.5 text-[12.5px] leading-[1.6] text-muted">仅白名单预留，无业务实现。</p>
          </Card>
          <Card tone="soft" className="min-w-0 overflow-hidden p-4">
            <h3 className="type-title-sm text-ink">sidecar:translucenttb · 原生绑定</h3>
            <p className="mt-1 text-[13px] leading-[1.6] text-body">
              GPL-3.0 独立进程隔离，普通权限；settings.json 热重载；禁用其自带托盘图标，交给 Useful Tool 托盘菜单统一托管。
            </p>
            <p className="mt-1.5 text-[12.5px] leading-[1.6] text-muted">仅白名单预留，无业务实现。</p>
          </Card>
        </div>
        <Card className="mt-3 min-w-0 overflow-hidden p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="type-title-sm text-ink">进阶二线 · 7 个预留插件</h3>
            <span className="type-caption text-muted-soft">仅白名单预留，尚无业务实现</span>
          </div>
          <div className="mt-2 grid grid-cols-1 gap-2 [@container_main_(min-width:760px)]:grid-cols-2">
            {V14_ADVANCED_PLUGINS.map((p) => (
              <div key={p.name} className="rounded-md border border-hairline bg-surface-soft px-3 py-2">
                <div className="text-[13px] text-ink">{p.name}</div>
                <div className="mt-0.5 text-[12px] text-muted">{p.note}</div>
              </div>
            ))}
          </div>
        </Card>
      </section>

      <section>
        <SectionHeading title="v1.2 manifest 示例" description="sidebar.group、capabilityScope、keywords 与 http.proxy 的 allowedHosts 配套写法。" />
        <TerminalWindow title="manifest.json · v1.2">
          <pre className="whitespace-pre-wrap font-mono text-[12px] leading-[1.7] text-on-dark">{V12_SAMPLE_MANIFEST_JSON}</pre>
        </TerminalWindow>
      </section>

      <section data-testid="plugin-dev-policy">
        <SectionHeading
          title="v1.2 关键字与信任策略"
          description="sidebar.group 五槽位挂载、capabilityScope 能力层级、keywords 检索与 PluginPolicy 双策略模型。"
        />
        <div className="grid grid-cols-1 gap-3 [@container_main_(min-width:760px)]:grid-cols-2">
          {V12_POLICY_CARDS.map((card) => (
            <Card key={card.title} tone="soft" className="min-w-0 overflow-hidden p-4">
              <h3 className="type-title-sm text-ink">{card.title}</h3>
              <p className="mt-1 text-[13px] leading-[1.6] text-body">{card.description}</p>
              {card.extra && <p className="mt-1.5 text-[12.5px] leading-[1.6] text-muted">{card.extra}</p>}
            </Card>
          ))}
        </div>
      </section>

      <section>
        <SectionHeading
          title="v1.2 六项权限"
          description="全部 opt-in：安装时逐项向用户确认，仅插件启用期间生效；停用 / 卸载立即回收。"
        />
        <div className="grid grid-cols-1 gap-3 [@container_main_(min-width:760px)]:grid-cols-2">
          {V12_EXTRA_PERMISSIONS.map((p) => (
            <Card key={p.id} tone="soft" className="min-w-0 overflow-hidden p-4">
              <div className="flex items-start gap-2.5">
                <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <h3 className="type-title-sm text-ink">{p.label}</h3>
                    <span className="font-mono text-[12px] text-muted-soft">{p.id}</span>
                  </div>
                  <p className="mt-1 text-[13px] leading-[1.6] text-body">{p.description}</p>
                </div>
              </div>
            </Card>
          ))}
        </div>
      </section>

      <section>
        <SectionHeading title="allowedHosts 与 http.proxy" description="fail-closed 配套校验：只允许 http.proxy 声明。" />
        <Card tone="strong" className="min-w-0 overflow-hidden p-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" strokeWidth={1.8} />
            <div className="min-w-0 flex-1 text-[13px] leading-[1.65] text-body">
              <p>
                <span className="font-medium text-ink">硬性配套：</span>
                <span className="font-mono text-[12px] text-ink">http.proxy</span> 必须同时声明非空{' '}
                <span className="font-mono text-[12px] text-ink">allowedHosts</span>；未声明 http.proxy 时不得出现 allowedHosts。
              </p>
              <ul className="mt-2.5 grid grid-cols-1 gap-x-6 gap-y-1.5 text-[12.5px] [@container_main_(min-width:760px)]:grid-cols-2">
                <li>
                  声明 http.proxy 但 allowedHosts 为空 →{' '}
                  <span className="font-mono text-[11.5px] text-ink">allowedHosts is required for http.proxy</span>
                </li>
                <li>
                  未声明 http.proxy 却给了 allowedHosts →{' '}
                  <span className="font-mono text-[11.5px] text-ink">allowedHosts must only be declared together with http.proxy</span>
                </li>
                <li>条目只能是 host 或 host:port：域名、最左 *. 通配子域、IPv4、localhost（可带端口）、[::1]:8080；端口 1–65535。</li>
                <li>拒绝：scheme、路径 /、query ?、fragment #、空白 / 控制字符、@ userinfo、裸 *、空条目、非法端口、重复条目。</li>
                <li>匹配：URL host + port 与白名单条目精确匹配（域名大小写不敏感）；*. 只匹配子域，不匹配 apex；未写端口只匹配协议默认端口。</li>
                <li>每次重定向逐跳重新校验，指向非白名单 host 的跳转直接拒绝；强制 timeout 与响应体大小上限。</li>
              </ul>
            </div>
          </div>
        </Card>
      </section>

      <section>
        <SectionHeading
          title="Host IPC SDK"
          description="宿主向 data-plugin-view 容器注入统一 CSS 变量（--c-* / --ut-*）与只读全局对象 window.usefulTool。"
        />
        <Card className="w-full min-w-0 overflow-x-auto">
          <div className="min-w-[620px]">
            <div className="grid grid-cols-[136px_minmax(0,1.1fr)_minmax(0,1fr)] gap-3 bg-surface-soft px-4 py-2 type-caption-upper text-muted">
              <span className="whitespace-nowrap">API</span>
              <span className="whitespace-nowrap">签名</span>
              <span className="whitespace-nowrap">说明</span>
            </div>
            {HOST_SDK_ROWS.map((s) => (
              <div
                key={s.api}
                className="grid grid-cols-[136px_minmax(0,1.1fr)_minmax(0,1fr)] items-center gap-3 border-t border-hairline-soft px-4 py-2.5"
              >
                <span className="whitespace-nowrap font-mono text-[12px] text-ink">{s.api}</span>
                <span className="min-w-0 truncate font-mono text-[11.5px] text-muted">{s.signature}</span>
                <span className="text-[12.5px] leading-[1.5] text-body">{s.note}</span>
              </div>
            ))}
          </div>
        </Card>
        <p className="mt-2 text-[12.5px] leading-[1.6] text-muted">
          六项新增权限的 Host API 命名空间同样挂在 window.usefulTool 下：overlay.* / shortcut.* / monitor.* / clipboard.guard.* / vault.* / http.request。调用前宿主必须先验证对应 permission 且插件处于 enabled 状态。
        </p>
      </section>

      <section>
        <SectionHeading title="安全红线" description="v1.4 · 每条调用都校验，没有例外通道。" />
        <div className="grid grid-cols-1 gap-2.5 [@container_main_(min-width:760px)]:grid-cols-2">
          {SECURITY_REDLINES.map((r, i) => (
            <Card key={r.title} tone="canvas" className="flex min-w-0 gap-2.5 overflow-hidden p-3.5">
              <span className="ut-tnum type-code shrink-0 text-muted-soft">{String(i + 1).padStart(2, '0')}</span>
              <div className="min-w-0">
                <h3 className="text-[13.5px] font-medium text-ink">{r.title}</h3>
                <p className="mt-0.5 text-[12.5px] leading-[1.6] text-muted">{r.description}</p>
              </div>
            </Card>
          ))}
        </div>
      </section>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* Plugin row                                                                  */
/* -------------------------------------------------------------------------- */

function PluginRow({
  plugin,
  state,
  onToggle,
  onPin,
  onDetail,
  onOpen,
  onUninstall,
  blockedReason,
  strict,
}: {
  plugin: PluginRecord
  state: PluginState
  onToggle: (value: boolean) => void
  onPin: () => void
  onDetail: () => void
  onOpen: () => void
  onUninstall?: () => void
  blockedReason: string | null
  strict: boolean
}) {
  const Icon = plugin.icon
  const enabled = state.enabled
  const pinned = state.pinned
  const blocked = blockedReason !== null
  const usable = enabled && !blocked
  const groupLabel = PLUGIN_GROUP_LABELS[plugin.group]
  const widgets = plugin.manifest.dashboardWidgets ?? []
  const widgetSizes = Array.from(new Set(widgets.flatMap((widget) => widget.supportedSizes))).map(widgetSizeLabel)
  const trayItems = plugin.manifest.trayItems ?? []

  return (
    <Card
      data-testid={`plugin-row-${plugin.short}`}
      data-plugin-id={plugin.id}
      data-pinned={pinned}
      data-blocked={blocked ? 'true' : 'false'}
      className={cn(
        'flex min-w-0 flex-col gap-3 overflow-hidden px-4 py-3.5 transition-colors [@container_main_(min-width:760px)]:flex-row [@container_main_(min-width:760px)]:items-center [@container_main_(min-width:760px)]:gap-4',
        !enabled && 'bg-surface-soft',
        blocked && 'border-error/50',
      )}
      style={blocked ? { backgroundColor: 'var(--c-error-soft)' } : undefined}
    >
      <div className="relative shrink-0 self-start [@container_main_(min-width:760px)]:self-center">
        <IconTile tone={usable ? 'strong' : 'card'} className="h-11 w-11 rounded-lg">
          <Icon className="h-5 w-5" strokeWidth={1.7} />
        </IconTile>
        <span
          className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-canvas"
          style={{ backgroundColor: usable ? 'var(--c-success)' : 'var(--c-muted-soft)' }}
          aria-hidden
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="type-title-sm whitespace-nowrap text-ink">{plugin.name}</h3>
          <span className="whitespace-nowrap rounded-[4px] border border-hairline px-1.5 py-0.5 font-mono text-[11.5px] leading-none text-muted">
            v{plugin.version}
          </span>
          {(strict || plugin.origin === 'local') && (
            <span data-testid={`plugin-origin-${plugin.short}`}>
              <Badge tone={plugin.origin === 'builtin' ? 'outline' : 'amber'} className="px-2 py-[2px] text-[12px]">
                {plugin.origin === 'builtin' ? '预装' : '外部'}
              </Badge>
            </span>
          )}
          <span
            data-testid={`plugin-mount-${plugin.short}`}
            title={`挂载位置：${groupLabel}`}
            aria-label={`挂载位置：${groupLabel}`}
            className="inline-flex items-center whitespace-nowrap rounded-pill border border-hairline bg-surface-soft px-2 py-[2px] text-[12px] leading-[1.4] text-muted"
          >
            → {groupLabel}
          </span>
          {plugin.capabilityScope === 'native' && (
            <span data-testid={`plugin-capability-${plugin.short}`} title={`nativeBindings：${plugin.nativeBindings.join(', ')}`}>
              <Badge tone="amber" className="px-2 py-[2px] text-[12px]">
                原生绑定
              </Badge>
            </span>
          )}
          <span
            data-testid={`plugin-widget-count-${plugin.short}`}
            title={`工作台卡片：${widgets.length} 张`}
            className="inline-flex items-center whitespace-nowrap rounded-pill border border-hairline bg-surface-soft px-2 py-[2px] text-[12px] leading-[1.4] text-muted"
          >
            卡片 {widgets.length}
          </span>
          {widgetSizes.length > 0 ? (
            <span
              data-testid={`plugin-widget-sizes-${plugin.short}`}
              title={`工作台卡片支持尺寸：${widgetSizes.join(' / ')}`}
              className="inline-flex items-center whitespace-nowrap rounded-pill border border-hairline bg-canvas px-2 py-[2px] font-mono text-[11.5px] leading-[1.4] text-muted"
            >
              {widgetSizes.join(' / ')}
            </span>
          ) : (
            <span
              data-testid={`plugin-widget-sizes-${plugin.short}`}
              className="inline-flex items-center whitespace-nowrap rounded-pill border border-hairline bg-canvas px-2 py-[2px] text-[12px] leading-[1.4] text-muted-soft"
            >
              无工作台卡片
            </span>
          )}
          <span
            data-testid={`plugin-tray-count-${plugin.short}`}
            title={`托盘菜单项：${trayItems.length} 项`}
            className="inline-flex items-center whitespace-nowrap rounded-pill border border-hairline bg-surface-soft px-2 py-[2px] text-[12px] leading-[1.4] text-muted"
          >
            托盘 {trayItems.length}
          </span>
          {pinned && (
            <span className="inline-flex items-center gap-1 whitespace-nowrap text-[12px] text-muted">
              <Pin className="h-3 w-3" />
              已固定侧栏
            </span>
          )}
          {!enabled && <Badge tone="neutral" className="px-2 py-[2px] text-[12px]">已禁用</Badge>}
          {plugin.reauthRequired && (
            <span data-testid={`plugin-reauth-${plugin.short}`}>
              <Badge tone="error" className="px-2 py-[2px] text-[12px]">需重新授权</Badge>
            </span>
          )}
          {blocked && (
            <span data-testid={`plugin-policy-badge-${plugin.short}`}>
              <Badge tone="error" className="px-2 py-[2px] text-[12px]">
                策略拦截
              </Badge>
            </span>
          )}
        </div>

        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 font-mono text-[12px] text-muted-soft">
          <span>{plugin.id}</span>
          {plugin.path && <span className="truncate">· {plugin.path}</span>}
        </div>

        <p className="mt-1 text-[13.5px] leading-[1.55] text-body">{plugin.description}</p>

        {blockedReason && (
          <div
            role="alert"
            data-testid={`plugin-policy-blocked-${plugin.short}`}
            className="mt-2 flex items-start gap-2 rounded-md border border-error/40 px-3 py-2 text-[12.5px] leading-[1.55] text-error"
            style={{ backgroundColor: 'var(--c-error-soft)' }}
          >
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
            <span>{blockedReason}</span>
          </div>
        )}

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="type-caption-upper mr-0.5 text-muted-soft">权限</span>
          {plugin.permissions.map((pid) => (
            <span
              key={pid}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-pill border border-hairline bg-canvas px-2 py-[2px] text-[12px] leading-[1.4] text-body"
            >
              <KeyRound className="h-3 w-3 text-muted-soft" />
              {permissionLabel(pid)}
              <span className="font-mono text-[11.5px] text-muted-soft">{pid}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="flex w-full flex-wrap items-center gap-1.5 [@container_main_(min-width:760px)]:w-auto">
        <div className="mr-1 flex items-center gap-2">
          <span className={cn('text-[12px]', enabled ? 'text-ink' : 'text-muted-soft')}>{enabled ? '已启用' : '已禁用'}</span>
          <span data-testid={`plugin-toggle-${plugin.short}`} data-checked={enabled} className="inline-flex">
            <Switch checked={enabled} onChange={onToggle} label={`${plugin.name}启停`} />
          </span>
        </div>

        <Button
          variant="ghost"
          size="icon"
          data-testid={`plugin-pin-${plugin.short}`}
          aria-label={pinned ? '取消固定' : '固定到侧栏'}
          aria-pressed={pinned}
          title={pinned ? '取消固定' : '固定到侧栏'}
          onClick={onPin}
          className={cn(
            'h-8 w-8',
            pinned ? 'bg-surface-cream-strong text-ink' : 'text-muted hover:bg-surface-soft hover:text-ink',
          )}
        >
          {pinned ? <Pin className="h-4 w-4" strokeWidth={1.8} /> : <PinOff className="h-4 w-4" strokeWidth={1.8} />}
        </Button>

        <Button
          variant="secondary"
          size="sm"
          data-testid={`plugin-manifest-${plugin.short}`}
          aria-label={`查看${plugin.name}的 Manifest 详情`}
          onClick={onDetail}
          title="查看 manifest.json"
        >
          <FileCode2 className="h-3.5 w-3.5" />
          Manifest 详情
        </Button>

        {usable && (
          <Button
            variant="secondary"
            size="icon"
            data-testid={`plugin-open-${plugin.short}`}
            aria-label={`打开${plugin.name}`}
            title="打开"
            onClick={onOpen}
            className="h-8 w-8 rounded-md text-muted hover:text-ink"
          >
            <ArrowUpRight className="h-4 w-4" strokeWidth={1.8} />
          </Button>
        )}

        {plugin.origin === 'local' && onUninstall && (
          <Button
            variant="ghost"
            size="sm"
            data-testid={`plugin-uninstall-${plugin.short}`}
            aria-label={`卸载${plugin.name}`}
            title="卸载本地插件"
            onClick={onUninstall}
            className="h-8 px-2 text-muted hover:text-error"
          >
            <Trash2 className="h-3.5 w-3.5" />
            卸载
          </Button>
        )}
      </div>
    </Card>
  )
}

/* -------------------------------------------------------------------------- */
/* Page                                                                        */
/* -------------------------------------------------------------------------- */

export function Plugins() {
  const { config, setPluginState, navigate, toast, pluginViews, refreshPluginViews, refreshConfig } = useApp()

  const [tab, setTab] = useState<PluginTab>('installed')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<PluginFilter>('all')
  const [groupFilter, setGroupFilter] = useState<PluginGroupFilter>('all')
  const [detailId, setDetailId] = useState<string | null>(null)

  const [installOpen, setInstallOpen] = useState(false)
  const [installPath, setInstallPath] = useState('')
  const [installError, setInstallError] = useState('')
  const [inspection, setInspection] = useState<PluginView | null>(null)
  const [grantedPermissions, setGrantedPermissions] = useState<Set<string>>(() => new Set())
  const [installing, setInstalling] = useState(false)
  const [uninstallTarget, setUninstallTarget] = useState<PluginRecord | null>(null)
  const [uninstalling, setUninstalling] = useState(false)

  const [scanning, setScanning] = useState(false)
  const [lastScan, setLastScan] = useState('')

  const localPlugins = useMemo(
    () => pluginViews.filter((view) => view.origin === 'local').map(pluginRecordFromView),
    [pluginViews],
  )

  const allPlugins: PluginRecord[] = [...BUILTIN_PLUGINS, ...localPlugins]

  const stateOf = (plugin: PluginRecord): PluginState =>
    config.pluginStates[plugin.id] ??
    (plugin.origin === 'builtin'
      ? { enabled: true, pinned: true }
      : { enabled: true, pinned: plugin.manifest.sidebar?.defaultPinned ?? false })

  const blockedReasonOf = (plugin: PluginRecord): string | null =>
    pluginPolicyViolation(
      { origin: plugin.origin, capabilityScope: plugin.capabilityScope, nativeBindings: plugin.nativeBindings },
      config.pluginTrustMode,
    )

  const enabledCount = allPlugins.filter((p) => stateOf(p).enabled && blockedReasonOf(p) === null).length
  const blockedCount = allPlugins.filter((p) => blockedReasonOf(p) !== null).length
  const pinnedCount = allPlugins.filter((p) => stateOf(p).pinned).length
  const normalizedQuery = query.trim().toLowerCase()

  const filteredPlugins = allPlugins.filter((plugin) => {
    const state = stateOf(plugin)
    const usable = state.enabled && blockedReasonOf(plugin) === null
    if (filter === 'enabled' && !usable) return false
    if (filter === 'disabled' && state.enabled) return false
    if (filter === 'pinned' && !state.pinned) return false
    if (groupFilter !== 'all' && plugin.group !== groupFilter) return false
    if (!normalizedQuery) return true
    return `${plugin.name} ${plugin.id} ${plugin.description} ${plugin.keywords.join(' ')}`.toLowerCase().includes(normalizedQuery)
  })

  const hasActiveFilter = normalizedQuery.length > 0 || filter !== 'all' || groupFilter !== 'all'
  const detailPlugin = detailId ? (allPlugins.find((p) => p.id === detailId) ?? null) : null

  const clearFilters = () => {
    setQuery('')
    setFilter('all')
    setGroupFilter('all')
  }

  const toggleEnabled = (plugin: PluginRecord, value: boolean) => {
    setPluginState(plugin.id, { enabled: value })
    toast(value ? `已启用「${plugin.name}」` : `已停用「${plugin.name}」`, value ? 'success' : 'info')
  }

  const togglePinned = (plugin: PluginRecord) => {
    const next = !stateOf(plugin).pinned
    setPluginState(plugin.id, { pinned: next })
    toast(next ? `已将「${plugin.name}」固定到侧栏` : `已取消固定「${plugin.name}」`, 'info')
  }

  const openPlugin = (plugin: PluginRecord) => {
    if (plugin.origin === 'builtin' && plugin.route) {
      navigate(plugin.route as RouteId)
      return
    }
    navigate(localPluginRoute(plugin.id))
  }

  const uninstallLocal = (plugin: PluginRecord) => {
    setUninstallTarget(plugin)
  }

  const openPluginDirectory = () => {
    void bridge.app
      .openPath('plugins-builtin')
      .then(() => toast('已打开插件目录：plugins-builtin', 'info'))
      .catch(() => toast('无法打开插件目录', 'error'))
  }

  const rescan = () => {
    if (scanning) return
    setScanning(true)
    void refreshPluginViews()
      .then((views) => {
        const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false })
        setLastScan(stamp)
        const locals = views.filter((view) => view.origin === 'local').length
        toast(`重新扫描完成：发现 ${views.length - locals} 个预装插件、${locals} 个本地插件`, 'success')
      })
      .catch(() => toast('重新扫描失败，请检查插件目录', 'error'))
      .finally(() => setScanning(false))
  }

  const closeInstall = () => {
    setInstallOpen(false)
    setInstallError('')
    setInspection(null)
    setGrantedPermissions(new Set())
    setInstalling(false)
  }

  const inspectSource = async (source = installPath.trim()) => {
    if (!source) {
      setInstallError('请填写本地插件目录或 .zip 包路径')
      return
    }
    setInstallError('')
    setInspection(null)
    setGrantedPermissions(new Set())
    try {
      const view = await bridge.plugins.inspectLocal(source)
      setInspection(view)
    } catch (error) {
      setInstallError(String(error))
    }
  }

  const pickPluginDirectory = async () => {
    try {
      const paths = await bridge.app.pickFiles({
        directory: true,
        title: '选择本地插件目录（含 manifest.json）',
      })
      if (paths[0]) {
        setInstallPath(paths[0])
        await inspectSource(paths[0])
      }
    } catch (error) {
      setInstallError(String(error))
    }
  }

  const pickPluginZip = async () => {
    try {
      const paths = await bridge.app.pickFiles({
        title: '选择本地插件 .zip 包',
        filters: [{ name: '插件包', extensions: ['zip'] }],
      })
      if (paths[0]) {
        setInstallPath(paths[0])
        await inspectSource(paths[0])
      }
    } catch (error) {
      setInstallError(String(error))
    }
  }

  const toggleGrant = (permission: string) => {
    setGrantedPermissions((prev) => {
      const next = new Set(prev)
      if (next.has(permission)) next.delete(permission)
      else next.add(permission)
      return next
    })
  }

  const confirmInstall = async () => {
    if (!inspection) return
    if (!inspection.valid || inspection.policyBlocked) return
    if (grantedPermissions.size < inspection.permissions.length) {
      setInstallError('请逐项勾选并确认全部声明权限')
      return
    }
    setInstalling(true)
    setInstallError('')
    try {
      await bridge.plugins.installLocal(installPath.trim(), inspection.permissions)
      await refreshPluginViews()
      await refreshConfig()
      toast(`已安装本地插件「${inspection.name}」`, 'success')
      setTab('installed')
      setQuery('')
      setFilter('all')
      setGroupFilter('all')
      closeInstall()
    } catch (error) {
      setInstallError(String(error))
    } finally {
      setInstalling(false)
    }
  }

  const confirmUninstall = async () => {
    if (!uninstallTarget) return
    setUninstalling(true)
    try {
      await bridge.plugins.uninstallLocal(uninstallTarget.id)
      await refreshPluginViews()
      await refreshConfig()
      if (detailId === uninstallTarget.id) setDetailId(null)
      toast(`已卸载「${uninstallTarget.name}」`, 'info')
      setUninstallTarget(null)
    } catch (error) {
      toast(`卸载失败：${String(error)}`, 'error')
    } finally {
      setUninstalling(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="底座与设置 · 插件中心"
        title="插件中心"
        description="管理 11 个随包预装插件与本地插件：启用、固定侧栏、查看 manifest 与开发规范。"
        actions={
          <Button variant="primary" data-testid="install-plugin-button" onClick={() => setInstallOpen(true)}>
            <PackagePlus className="h-4 w-4" />
            安装本地插件
          </Button>
        }
      />

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft pb-3">
        <Tabs
          items={[
            { id: 'installed', label: '已安装' },
            { id: 'dev', label: '开发与规范' },
          ]}
          value={tab}
          onChange={(id) => setTab(id as PluginTab)}
        />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="type-caption font-normal text-muted">
            {tab === 'installed'
              ? `共 ${allPlugins.length} 个插件 · 已启用 ${enabledCount} · 已固定侧栏 ${pinnedCount}${blockedCount > 0 ? ` · 策略拦截 ${blockedCount}` : ''}`
              : 'v1.4 规范 · trayItems · v1.4 白名单 · dashboardWidgets · PluginWidgetContract'}
          </span>
          <Button
            variant="secondary"
            size="sm"
            data-testid="plugin-trust-status"
            title={`${PLUGIN_TRUST_MODE_COPY[config.pluginTrustMode].description} 点击前往全局设置切换。`}
            onClick={() => {
              toast('已前往全局设置查看插件信任策略', 'info')
              navigate('settings')
            }}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {`信任策略：${PLUGIN_TRUST_MODE_COPY[config.pluginTrustMode].label}`}
          </Button>
        </div>
      </div>

      {tab === 'installed' ? (
        <>
          <div className="mb-4 min-w-0 overflow-hidden rounded-lg border border-hairline bg-surface-soft p-3.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <Input
                  data-testid="plugin-search"
                  aria-label="搜索插件"
                  placeholder="搜索插件名称、ID、描述或关键词…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="bg-canvas pl-9 pr-8"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="清除搜索"
                    onClick={() => setQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted hover:bg-surface-soft hover:text-ink"
                  >
                    <SearchX className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div
                role="group"
                aria-label="状态筛选"
                className="flex items-center gap-1 rounded-pill border border-hairline bg-canvas p-1"
              >
                {FILTERS.map((f) => {
                  const active = filter === f.id
                  return (
                    <button
                      key={f.id}
                      type="button"
                      data-testid={`plugin-filter-${f.id}`}
                      aria-pressed={active}
                      onClick={() => setFilter(f.id)}
                      className={cn(
                        'inline-flex h-7 items-center rounded-pill border px-3 text-[12.5px] font-medium transition-colors',
                        active
                          ? 'border-ink bg-surface-cream-strong text-ink'
                          : 'border-transparent text-muted hover:bg-surface-soft hover:text-ink',
                      )}
                    >
                      {f.label}
                    </button>
                  )
                })}
              </div>

              <Button variant="secondary" size="sm" data-testid="plugin-open-dir" onClick={openPluginDirectory}>
                <FolderOpen className="h-3.5 w-3.5" />
                打开插件目录
              </Button>
              <Button variant="secondary" size="sm" data-testid="plugin-rescan" onClick={rescan} disabled={scanning}>
                <RefreshCw className={cn('h-3.5 w-3.5', scanning && 'animate-spin')} />
                {scanning ? '扫描中…' : '重新扫描'}
              </Button>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-2" data-testid="plugin-group-filter-row">
              <span className="type-caption-upper text-muted-soft">挂载分组</span>
              <div role="group" aria-label="挂载分组筛选" className="flex flex-wrap items-center gap-1">
                {GROUP_FILTERS.map((g) => {
                  const active = groupFilter === g.id
                  return (
                    <button
                      key={g.id}
                      type="button"
                      data-testid={`plugin-group-${g.id}`}
                      aria-pressed={active}
                      onClick={() => setGroupFilter(g.id)}
                      className={cn(
                        'inline-flex h-7 items-center rounded-pill border px-3 text-[12.5px] font-medium transition-colors',
                        active
                          ? 'border-ink bg-surface-cream-strong text-ink'
                          : 'border-transparent text-muted hover:bg-surface-soft hover:text-ink',
                      )}
                    >
                      {g.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-soft">
              <span>
                共 {allPlugins.length} 个插件 · 当前显示 {filteredPlugins.length} 个
              </span>
              <span>{lastScan ? `上次扫描 ${lastScan} · 预装 ${BUILTIN_PLUGINS.length} 个` : '扫描来源：plugins-builtin · 本地插件'}</span>
            </div>
          </div>

          {filteredPlugins.length > 0 ? (
            <div className="flex flex-col gap-2.5" data-testid="plugin-list">
              {filteredPlugins.map((plugin) => (
                <PluginRow
                  key={plugin.id}
                  plugin={plugin}
                  state={stateOf(plugin)}
                  onToggle={(value) => toggleEnabled(plugin, value)}
                  onPin={() => togglePinned(plugin)}
                  onDetail={() => setDetailId(plugin.id)}
                  onOpen={() => openPlugin(plugin)}
                  onUninstall={plugin.origin === 'local' ? () => uninstallLocal(plugin) : undefined}
                  blockedReason={blockedReasonOf(plugin)}
                  strict={config.pluginTrustMode === 'strict'}
                />
              ))}
            </div>
          ) : (
            <Card data-testid="plugin-search-empty" className="flex min-w-0 flex-col items-center justify-center overflow-hidden px-6 py-14 text-center">
              <SearchX className="h-6 w-6 text-muted-soft" strokeWidth={1.6} />
              <p className="type-title-sm mt-3 text-ink">没有找到匹配的插件</p>
              <p className="mt-1 text-[13px] text-muted">换个关键词，或清除筛选条件再试一次。</p>
              {hasActiveFilter && (
                <Button variant="secondary" size="sm" className="mt-3" onClick={clearFilters}>
                  清除筛选
                </Button>
              )}
            </Card>
          )}
        </>
      ) : (
        <DevSpecTab />
      )}

      <footer className="mt-9 flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft pt-3 text-[12px] text-muted-soft">
        <span>Plugin API v1.4 · 宿主 0.1.0 · 预装插件 11 个 · Phase 1.8</span>
        <span>{localPlugins.length > 0 ? `本地插件 ${localPlugins.length} 个` : '插件目录：plugins-builtin / 本地插件目录'}</span>
      </footer>

      <ManifestDrawer plugin={detailPlugin} onClose={() => setDetailId(null)} />

      <Modal
        open={installOpen}
        onClose={closeInstall}
        title="安装本地插件"
        description="步骤 1 选择本地插件目录或 .zip 包；步骤 2 逐项确认权限后安装到数据目录 plugins/。"
        width={680}
        footer={
          <>
            <Button variant="secondary" onClick={closeInstall}>
              取消
            </Button>
            {inspection ? (
              <Button
                variant="primary"
                data-testid="confirm-install-plugin"
                onClick={() => void confirmInstall()}
                disabled={
                  installing ||
                  !inspection.valid ||
                  inspection.policyBlocked ||
                  grantedPermissions.size < inspection.permissions.length
                }
              >
                <PackagePlus className="h-4 w-4" />
                {installing ? '安装中…' : '确认授权并安装'}
              </Button>
            ) : (
              <Button
                variant="primary"
                data-testid="plugin-inspect-button"
                onClick={() => void inspectSource()}
              >
                <ShieldCheck className="h-4 w-4" />
                检查插件
              </Button>
            )}
          </>
        }
      >
        <div className="mb-3 flex items-center gap-2">
          <span className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-[12px] font-semibold ${inspection ? 'bg-success/15 text-success' : 'bg-primary text-on-primary'}`}>1</span>
          <span className="text-[13px] font-medium text-ink">选择插件目录或 .zip 包</span>
          {inspection && <CheckCircle2 className="h-4 w-4 text-success" />}
          <span className="ml-auto text-[12px] text-muted-soft">步骤 1 / 2</span>
        </div>
        <Field label="本地插件路径" htmlFor="plugin-install-path" hint="支持插件目录、单个 manifest.json 所在目录或 .zip 包；只读取本机路径，不会上传。">
          <Input
            id="plugin-install-path"
            data-testid="plugin-install-path"
            value={installPath}
            onChange={(e) => {
              setInstallPath(e.target.value)
              setInspection(null)
              setGrantedPermissions(new Set())
              if (installError) setInstallError('')
            }}
            placeholder={SAMPLE_INSTALL_PATH}
            aria-invalid={installError ? true : undefined}
          />
        </Field>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" data-testid="plugin-pick-directory" onClick={() => void pickPluginDirectory()}>
            <FolderOpen className="h-3.5 w-3.5" />
            选择插件目录
          </Button>
          <Button variant="secondary" size="sm" data-testid="plugin-pick-zip" onClick={() => void pickPluginZip()}>
            <FileCode2 className="h-3.5 w-3.5" />
            选择 .zip 包
          </Button>
          <Button
            variant="ghost"
            size="sm"
            data-testid="plugin-install-sample"
            onClick={() => {
              setInstallPath(SAMPLE_INSTALL_PATH)
              setInspection(null)
              setGrantedPermissions(new Set())
              setInstallError('')
            }}
          >
            填入示例路径
          </Button>
          <span className="text-[12px] text-muted-soft">实机体验包：plugins-packages/dist/</span>
        </div>
        {installError && (
          <p role="alert" data-testid="plugin-install-error" className="mt-1.5 text-[12.5px] text-error">
            {installError}
          </p>
        )}
        {inspection && (
          <div data-testid="plugin-inspect-result" className="mt-4 rounded-lg border border-hairline bg-surface-soft p-4">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-success/15 text-[12px] font-semibold text-success">2</span>
              <span className="text-[13px] font-medium text-ink">权限明示与确认</span>
              <span className="ml-auto text-[12px] text-muted-soft">步骤 2 / 2</span>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <h3 className="type-title-sm text-ink">{inspection.name}</h3>
              <Badge tone="amber">外部本地</Badge>
              <Badge tone="outline">{inspection.capabilityScope}</Badge>
              <span className="font-mono text-[12px] text-muted">{inspection.id} · v{inspection.version}</span>
              <Badge tone={inspection.valid ? 'success' : 'error'}>{inspection.valid ? '校验通过' : '校验失败'}</Badge>
              {inspection.policyBlocked && <Badge tone="error">策略拦截</Badge>}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
              <span className="text-muted-soft">manifest.json SHA-256</span>
              <code data-testid="plugin-inspect-sha" className="break-all rounded bg-canvas px-2 py-0.5 font-mono text-[11.5px] text-ink">
                {inspection.manifestSha256 || '—'}
              </code>
            </div>
            {(!inspection.valid || inspection.policyBlocked) && (
              <div data-testid="plugin-inspect-policy-error" role="alert" className="mt-2 rounded-md border border-error/40 bg-error/10 px-3 py-2 text-[12.5px] text-error">
                {[...inspection.errors, ...(inspection.policyErrors ?? [])].join('；') || '插件不满足安装条件'}
              </div>
            )}
            <div className="mt-3">
              <div className="type-caption-upper text-muted">声明权限 · 逐项确认</div>
              <div className="mt-1.5 space-y-1.5">
                {inspection.permissions.map((permission) => (
                  <label
                    key={permission}
                    className="flex cursor-pointer items-start gap-2 rounded-md border border-hairline bg-canvas px-3 py-2"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 accent-[var(--c-primary)]"
                      checked={grantedPermissions.has(permission)}
                      onChange={() => toggleGrant(permission)}
                      data-testid={`plugin-grant-${permission}`}
                    />
                    <span className="min-w-0">
                      <span className="text-[13px] font-medium text-ink">{permissionLabel(permission)}</span>
                      <span className="ml-1.5 font-mono text-[11.5px] text-muted-soft">{permission}</span>
                      <span className="mt-0.5 block text-[12px] leading-[1.5] text-muted">{permissionDescription(permission)}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              <div>
                <div className="type-caption-upper text-muted">allowedHosts</div>
                <div data-testid="plugin-inspect-hosts" className="mt-1 flex flex-wrap gap-1">
                  {inspection.allowedHosts && inspection.allowedHosts.length > 0 ? inspection.allowedHosts.map((host) => (
                    <span key={host} className="rounded-pill border border-hairline bg-canvas px-2 py-0.5 font-mono text-[11.5px] text-body">{host}</span>
                  )) : <span className="text-[12px] text-muted-soft">未声明域名白名单</span>}
                </div>
              </div>
              <div>
                <div className="type-caption-upper text-muted">将注册的工作台卡片 / 托盘项</div>
                <div className="mt-1 text-[12px] leading-[1.5] text-body">
                  {inspection.dashboardWidgets.length > 0
                    ? inspection.dashboardWidgets.map((widget) => `${widget.title}（${widget.supportedSizes.map(widgetSizeLabel).join(' / ')}）`).join('；')
                    : '无工作台卡片'}
                  <br />
                  {inspection.trayItems.length > 0
                    ? inspection.trayItems.map((item) => item.label).join(' / ')
                    : '无托盘项'}
                </div>
              </div>
            </div>
            <p className="mt-3 text-[12px] text-muted-soft">
              已确认 {grantedPermissions.size} / {inspection.permissions.length} 项权限。全部勾选后「确认授权并安装」才会启用。
            </p>
          </div>
        )}
        <div className="mt-4 flex items-start gap-2 rounded-md border border-hairline-soft px-3 py-2.5 text-[12.5px] leading-[1.6] text-muted">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
          <span>
            外部本地插件不受预装签名保护；安装会写入数据目录 plugins/&lt;id&gt;/，不会上传 manifest 或插件文件。请只安装可信来源的插件。
          </span>
        </div>
      </Modal>

      <Modal
        open={Boolean(uninstallTarget)}
        onClose={() => setUninstallTarget(null)}
        title="卸载本地插件"
        description="卸载会删除插件目录、私有存储、授权记录与侧栏/托盘注册状态；内置插件不可卸载。"
        width={500}
        footer={
          <>
            <Button variant="secondary" onClick={() => setUninstallTarget(null)}>
              取消
            </Button>
            <Button
              variant="secondary"
              data-testid="confirm-uninstall-plugin"
              onClick={() => void confirmUninstall()}
              disabled={uninstalling}
              className="text-error"
            >
              <Trash2 className="h-4 w-4" />
              {uninstalling ? '卸载中…' : '确认卸载'}
            </Button>
          </>
        }
      >
        {uninstallTarget && (
          <p className="text-[13px] leading-[1.6] text-body">
            确定卸载「<span className="font-medium text-ink">{uninstallTarget.name}</span>」吗？插件 id：
            <code className="ml-1 rounded bg-surface-soft px-1.5 py-0.5 font-mono text-[12px]">{uninstallTarget.id}</code>
            。此操作不可恢复。
          </p>
        )}
      </Modal>
    </>
  )
}
