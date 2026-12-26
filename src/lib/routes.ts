import type { LucideIcon } from 'lucide-react'
import {
  Bookmark,
  Clapperboard,
  ClipboardList,
  Cloud,
  Download,
  FileOutput,
  Fingerprint,
  Globe2,
  LayoutDashboard,
  MemoryStick,
  Music2,
  Package,
  Puzzle,
  QrCode,
  Rocket,
  ScrollText,
  Send,
  Settings,
  Wifi,
  Wrench,
} from 'lucide-react'
import type { DashboardWidgetSpec, PluginSidebarGroup, TrayItemSpec } from './app-config'
import type { PluginCapabilityScope } from './plugin-policy'

export type RouteId =
  | 'dashboard'
  | 'campus-auth'
  | 'proxy'
  | 'network-tools'
  | 'downloader'
  | 'video'
  | 'ncm'
  | 'cloud'
  | 'converter'
  | 'bookmarks'
  | 'clipboard'
  | 'memory'
  | 'startup'
  | 'plugins'
  | 'plugin-hash'
  | 'plugin-lan'
  | 'plugin-qr'
  | 'components'
  | 'logs'
  | 'settings'

/** Phase 2D-1：外部本地插件动态路由 `#/local-plugin/<pluginId>`。 */
export type LocalPluginRoute = `local-plugin/${string}`
export type AppRoute = RouteId | LocalPluginRoute

export function localPluginRoute(pluginId: string): LocalPluginRoute {
  return `local-plugin/${pluginId}`
}

export function isLocalPluginRoute(value: string): value is LocalPluginRoute {
  const rest = value.startsWith('local-plugin/') ? value.slice('local-plugin/'.length) : ''
  return rest.length > 0 && !rest.includes('/')
}

export function localPluginIdFromRoute(route: LocalPluginRoute): string {
  return route.slice('local-plugin/'.length)
}

export interface NavItem {
  id: RouteId
  label: string
  icon: LucideIcon
  keywords?: string
}

export type NavGroupId = 'workspace' | 'network' | 'media' | 'files' | 'system' | 'extra' | 'platform'

export interface NavGroup {
  id: NavGroupId
  label: string
  items: NavItem[]
  /** Phase 1.6：仅五个业务分组可折叠；workspace / platform 常驻置顶。 */
  collapsible?: boolean
}

/**
 * Phase 1.6 模块边界：只保留「5 个业务核心 + 4 个平台底座」为常驻自带核心。
 * 其余 8 个原业务页面与 3 个示例插件全部由 plugins-builtin/<name>/manifest.json 的 sidebar.group 动态挂载：
 * 网络中心 / 传输与媒体 / 文件与效率 / 系统维护 / 拓展工具。
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    id: 'workspace',
    label: '工作台',
    items: [{ id: 'dashboard', label: '工作台', icon: LayoutDashboard, keywords: '概览 首页 总览 dashboard' }],
  },
  {
    id: 'network',
    label: '网络中心',
    collapsible: true,
    items: [{ id: 'proxy', label: '系统代理', icon: Globe2, keywords: 'mihomo clash 规则 节点 TUN' }],
  },
  {
    id: 'media',
    label: '传输与媒体',
    collapsible: true,
    items: [{ id: 'downloader', label: '下载器', icon: Download, keywords: 'aria2 下载 磁力 BT cURL' }],
  },
  {
    id: 'files',
    label: '文件与效率',
    collapsible: true,
    items: [{ id: 'clipboard', label: '剪贴板', icon: ClipboardList, keywords: 'clipboard 剪贴板 历史 片段' }],
  },
  {
    id: 'system',
    label: '系统维护',
    collapsible: true,
    items: [{ id: 'memory', label: '内存清理', icon: MemoryStick, keywords: '内存 工作集 释放 清理' }],
  },
  { id: 'extra', label: '拓展工具', collapsible: true, items: [] },
  {
    id: 'platform',
    label: '底座与设置',
    items: [
      { id: 'plugins', label: '插件中心', icon: Puzzle, keywords: '插件 扩展 manifest 信任策略' },
      { id: 'components', label: '组件管理', icon: Package, keywords: '组件 内核 bin 下载 更新 ffmpeg' },
      { id: 'logs', label: '日志中心', icon: ScrollText, keywords: '日志 log 实时' },
      { id: 'settings', label: '全局设置', icon: Settings, keywords: '设置 主题 外观 快捷键 托盘' },
    ],
  },
]

export interface RouteMeta {
  label: string
  group: string
  keywords?: string
  breadcrumb?: string[]
}

export const ROUTE_META: Record<RouteId, RouteMeta> = {
  dashboard: { label: '工作台', group: '工作台' },
  'campus-auth': { label: '校园网认证', group: '网络中心' },
  proxy: { label: '系统代理', group: '网络中心' },
  'network-tools': { label: '网络工具', group: '网络中心' },
  downloader: { label: '下载器', group: '传输与媒体' },
  video: { label: '网页视频', group: '传输与媒体' },
  ncm: { label: '音乐解锁', group: '传输与媒体' },
  cloud: { label: '多网盘', group: '文件与效率' },
  converter: { label: '格式转换', group: '文件与效率' },
  bookmarks: { label: '书签管理', group: '文件与效率' },
  clipboard: { label: '剪贴板', group: '文件与效率' },
  memory: { label: '内存清理', group: '系统维护' },
  startup: { label: '开机自启', group: '系统维护' },
  plugins: { label: '插件中心', group: '底座与设置' },
  'plugin-hash': { label: '文件哈希校验', group: '拓展工具' },
  'plugin-lan': { label: '局域网文件互传', group: '拓展工具' },
  'plugin-qr': { label: '二维码工具', group: '拓展工具' },
  components: { label: '组件管理', group: '底座与设置' },
  logs: { label: '日志中心', group: '底座与设置' },
  settings: { label: '全局设置', group: '底座与设置' },
}

export interface PluginMeta {
  name: string
  id: string
  version: string
  description: string
  icon: LucideIcon
  sidebarLabel: string
  sidebarIcon: string
  group: PluginSidebarGroup
  order: number
  defaultPinned: boolean
  capabilityScope: PluginCapabilityScope
  nativeBindings?: string[]
  keywords: string[]
  permissions: string[]
  hostApi: string[]
  allowedHosts?: string[]
  dashboardWidgets?: DashboardWidgetSpec[]
  trayItems?: TrayItemSpec[]
}

export type PluginRouteId =
  | 'campus-auth'
  | 'network-tools'
  | 'video'
  | 'ncm'
  | 'cloud'
  | 'converter'
  | 'bookmarks'
  | 'startup'
  | 'plugin-hash'
  | 'plugin-lan'
  | 'plugin-qr'

/**
 * Phase 1.6 随包预装 11 个插件的静态镜像（与 plugins-builtin/<name>/manifest.json 一一对应）。
 * 左侧栏、Ctrl K 与管理台都由本目录的 sidebar.group / keywords / capabilityScope 驱动。
 */
export const PLUGIN_META: Record<PluginRouteId, PluginMeta> = {
  'campus-auth': {
    name: '校园网认证',
    id: 'useful.campus-auth',
    version: '1.0.0',
    description: 'Dr.COM 校园网自动登录、心跳保持与断线重连。',
    icon: Wifi,
    sidebarLabel: '校园网认证',
    sidebarIcon: 'wifi',
    group: 'network',
    order: 10,
    defaultPinned: true,
    capabilityScope: 'native',
    nativeBindings: ['dpapi:campus-auth', 'helper:network'],
    keywords: ['drcom', '校园网', '自动登录', '心跳', '认证', 'campus'],
    permissions: ['network.local', 'storage.kv'],
    hostApi: ['theme.tokens', 'tray.notify'],
  },
  'network-tools': {
    name: '网络工具',
    id: 'useful.network-tools',
    version: '1.0.0',
    description: '端口占用查看、Hosts 方案与网络修复工具集。',
    icon: Wrench,
    sidebarLabel: '网络工具',
    sidebarIcon: 'wrench',
    group: 'network',
    order: 20,
    defaultPinned: true,
    capabilityScope: 'native',
    nativeBindings: ['helper:network', 'helper:hosts'],
    keywords: ['端口', 'hosts', 'dns', 'winsock', '网络修复', '网络工具', 'network'],
    permissions: ['network.local', 'storage.kv'],
    hostApi: ['theme.tokens'],
  },
  video: {
    name: '网页视频',
    id: 'useful.video-downloader',
    version: '1.0.0',
    description: 'yt-dlp 驱动的网页视频解析、清晰度选择与批量下载。',
    icon: Clapperboard,
    sidebarLabel: '网页视频',
    sidebarIcon: 'clapperboard',
    group: 'media',
    order: 10,
    defaultPinned: true,
    capabilityScope: 'native',
    nativeBindings: ['sidecar:yt-dlp'],
    keywords: ['yt-dlp', '视频下载', '网页视频', 'bilibili', '字幕', 'video'],
    permissions: ['fs.write', 'process.exec'],
    hostApi: ['theme.tokens'],
  },
  ncm: {
    name: '音乐解锁',
    id: 'useful.ncm-unlock',
    version: '1.0.0',
    description: '网易云音乐 .ncm 加密文件一键还原为 FLAC / MP3。',
    icon: Music2,
    sidebarLabel: '音乐解锁',
    sidebarIcon: 'music',
    group: 'media',
    order: 20,
    defaultPinned: true,
    capabilityScope: 'native',
    nativeBindings: ['sidecar:ncmdump'],
    keywords: ['ncmdump', 'ncm', '网易云', '音乐解锁', '音乐', 'ncm-unlock'],
    permissions: ['fs.read', 'fs.write', 'process.exec'],
    hostApi: ['theme.tokens'],
  },
  cloud: {
    name: '多网盘',
    id: 'useful.cloud-drive',
    version: '1.0.0',
    description: '阿里云盘、百度网盘、OneDrive 与本地目录的统一聚合挂载。',
    icon: Cloud,
    sidebarLabel: '多网盘',
    sidebarIcon: 'cloud',
    group: 'files',
    order: 10,
    defaultPinned: true,
    capabilityScope: 'native',
    nativeBindings: ['sidecar:openlist'],
    keywords: ['openlist', 'webdav', '网盘', '云盘', '挂载', 'cloud'],
    permissions: ['fs.read', 'fs.write', 'network.local'],
    hostApi: ['theme.tokens'],
  },
  converter: {
    name: '格式转换',
    id: 'useful.file-converter',
    version: '1.0.0',
    description: '图片、音频、视频与文档的本地格式转换。',
    icon: FileOutput,
    sidebarLabel: '格式转换',
    sidebarIcon: 'file-output',
    group: 'files',
    order: 20,
    defaultPinned: true,
    capabilityScope: 'native',
    nativeBindings: ['sidecar:ffmpeg', 'sidecar:pandoc'],
    keywords: ['ffmpeg', 'pandoc', '格式转换', '转码', '音视频', 'converter'],
    permissions: ['fs.read', 'fs.write', 'process.exec'],
    hostApi: ['theme.tokens'],
  },
  bookmarks: {
    name: '书签管理',
    id: 'useful.bookmarks',
    version: '1.0.0',
    description: '读取浏览器书签，扫描失效链接与重复项并分类整理。',
    icon: Bookmark,
    sidebarLabel: '书签管理',
    sidebarIcon: 'bookmark',
    group: 'files',
    order: 30,
    defaultPinned: true,
    capabilityScope: 'sandbox',
    keywords: ['书签', '死链', '重复', 'chrome', 'edge', 'firefox', 'bookmark'],
    permissions: ['fs.read', 'storage.kv'],
    hostApi: ['theme.tokens'],
  },
  startup: {
    name: '开机自启',
    id: 'useful.startup-manager',
    version: '1.0.0',
    description: '查看与管理 Windows 启动项、注册表 Run 项与启动文件夹。',
    icon: Rocket,
    sidebarLabel: '开机自启',
    sidebarIcon: 'rocket',
    group: 'system',
    order: 10,
    defaultPinned: true,
    capabilityScope: 'native',
    nativeBindings: ['registry:startup', 'helper:autostart'],
    keywords: ['启动项', '注册表', '开机', '自启', 'startup'],
    permissions: ['storage.kv'],
    hostApi: ['theme.tokens'],
  },
  'plugin-hash': {
    name: '文件哈希校验',
    id: 'useful.hash-check',
    version: '1.2.0',
    description: '拖入文件，一次算出 MD5 / SHA1 / SHA256。',
    icon: Fingerprint,
    sidebarLabel: '文件哈希校验',
    sidebarIcon: 'fingerprint',
    group: 'extra',
    order: 10,
    defaultPinned: true,
    capabilityScope: 'sandbox',
    keywords: ['哈希', 'md5', 'sha1', 'sha256', '校验', 'hash'],
    permissions: ['fs.read', 'clipboard.write'],
    hostApi: ['theme.tokens'],
  },
  'plugin-lan': {
    name: '局域网文件互传',
    id: 'useful.lan-share',
    version: '1.0.3',
    description: '同局域网设备之间直接收发文件，不经过云端。',
    icon: Send,
    sidebarLabel: '局域网文件互传',
    sidebarIcon: 'send',
    group: 'extra',
    order: 20,
    defaultPinned: true,
    capabilityScope: 'sandbox',
    keywords: ['局域网', '文件互传', '局域网传输', 'lan', 'send'],
    permissions: ['network.local', 'fs.write'],
    hostApi: ['theme.tokens', 'tray.notify'],
  },
  'plugin-qr': {
    name: '二维码工具',
    id: 'useful.qr-kit',
    version: '1.1.0',
    description: '文本 / 链接一键生成二维码，也能从图片识别。',
    icon: QrCode,
    sidebarLabel: '二维码工具',
    sidebarIcon: 'qrcode',
    group: 'extra',
    order: 30,
    defaultPinned: true,
    capabilityScope: 'sandbox',
    keywords: ['二维码', 'qrcode', 'qr', '扫码', '生成'],
    permissions: ['clipboard.read', 'fs.write'],
    hostApi: ['theme.tokens'],
  },
}

export const PLUGIN_ROUTE_KEYS = Object.keys(PLUGIN_META) as PluginRouteId[]

const PLUGIN_WIDGET_SPECS: Record<PluginRouteId, DashboardWidgetSpec[]> = {
  'campus-auth': [
    {
      id: 'campus-auth',
      title: '校园网认证',
      description: '当前认证状态与心跳，一键重连或断开。',
      entry: 'widgets/campus-auth.html',
      surface: 'control',
      supportedSizes: ['1x1', '2x1'],
      defaultSize: '1x1',
      defaultVisible: true,
      order: 10,
      refreshMode: 'poll',
      refreshIntervalMs: 5000,
      actions: ['reconnect', 'disconnect'],
    },
  ],
  'network-tools': [
    {
      id: 'network-tools',
      title: '网络快修与端口',
      description: '一键刷新 DNS、切换 Hosts 与端口占用概览。',
      entry: 'widgets/network-tools.html',
      surface: 'control',
      supportedSizes: ['1x1', '2x1'],
      defaultSize: '1x1',
      defaultVisible: false,
      order: 30,
      refreshMode: 'manual',
      actions: ['flush-dns', 'switch-hosts'],
    },
  ],
  video: [
    {
      id: 'video-downloader',
      title: '快捷视频解析',
      description: '粘贴视频链接，快捷解析清晰度与字幕。',
      entry: 'widgets/video-downloader.html',
      surface: 'content',
      supportedSizes: ['2x1', '4x1'],
      defaultSize: '2x1',
      defaultVisible: false,
      order: 40,
      refreshMode: 'manual',
      actions: ['quick-parse'],
    },
  ],
  ncm: [
    {
      id: 'ncm-unlock',
      title: 'NCM 快捷解锁',
      description: '选择 .ncm 文件，快速解锁为通用音频。',
      entry: 'widgets/ncm-unlock.html',
      surface: 'content',
      supportedSizes: ['1x1', '2x1'],
      defaultSize: '1x1',
      defaultVisible: false,
      order: 50,
      refreshMode: 'manual',
      actions: ['pick-ncm'],
    },
  ],
  cloud: [
    {
      id: 'cloud-drive',
      title: '多网盘与 WebDAV',
      description: '网盘挂载状态与 WebDAV 服务快捷开关。',
      entry: 'widgets/cloud-drive.html',
      surface: 'control',
      supportedSizes: ['1x1', '2x1'],
      defaultSize: '1x1',
      defaultVisible: false,
      order: 60,
      refreshMode: 'manual',
      actions: ['toggle-webdav'],
    },
  ],
  converter: [
    {
      id: 'file-converter',
      title: '格式快转',
      description: '选择格式，调用 FFmpeg / Pandoc 快速转换。',
      entry: 'widgets/file-converter.html',
      surface: 'content',
      supportedSizes: ['1x1', '2x1'],
      defaultSize: '1x1',
      defaultVisible: false,
      order: 70,
      refreshMode: 'manual',
      actions: ['pick-convert'],
    },
  ],
  bookmarks: [
    {
      id: 'bookmarks',
      title: '常用书签 · 快捷启动',
      description: '最近书签快捷入口，点击直接打开。',
      entry: 'widgets/bookmarks.html',
      surface: 'content',
      supportedSizes: ['2x1', '2x2', '4x1'],
      defaultSize: '2x2',
      defaultVisible: true,
      order: 20,
      refreshMode: 'manual',
      actions: ['open-bookmark'],
    },
  ],
  startup: [
    {
      id: 'startup-manager',
      title: '开机项概览',
      description: '开机启动项数量与风险概览，一键重新扫描。',
      entry: 'widgets/startup-manager.html',
      surface: 'control',
      supportedSizes: ['1x1', '2x1'],
      defaultSize: '1x1',
      defaultVisible: false,
      order: 80,
      refreshMode: 'manual',
      actions: ['rescan-startup'],
    },
  ],
  'plugin-hash': [
    {
      id: 'hash-check',
      title: '文件哈希快验',
      description: '选择文件，快速计算 MD5 / SHA1 / SHA256。',
      entry: 'widgets/hash-check.html',
      surface: 'content',
      supportedSizes: ['1x1', '2x1'],
      defaultSize: '1x1',
      defaultVisible: false,
      order: 90,
      refreshMode: 'manual',
      actions: ['pick-file-hash'],
    },
  ],
  'plugin-lan': [
    {
      id: 'lan-share',
      title: '局域网快传',
      description: '局域网快传状态、接收开关与地址复制。',
      entry: 'widgets/lan-share.html',
      surface: 'control',
      supportedSizes: ['1x1', '2x1'],
      defaultSize: '1x1',
      defaultVisible: false,
      order: 100,
      refreshMode: 'manual',
      actions: ['toggle-receive', 'copy-addr'],
    },
  ],
  'plugin-qr': [
    {
      id: 'qr-kit',
      title: '快捷二维码',
      description: '从剪贴板生成二维码，或快速识别图片二维码。',
      entry: 'widgets/qr-kit.html',
      surface: 'content',
      supportedSizes: ['1x1', '2x1'],
      defaultSize: '1x1',
      defaultVisible: false,
      order: 110,
      refreshMode: 'manual',
      actions: ['from-clipboard'],
    },
  ],
}

for (const key of PLUGIN_ROUTE_KEYS) PLUGIN_META[key].dashboardWidgets = PLUGIN_WIDGET_SPECS[key]

/** Phase 1.8 v1.4：动态托盘菜单的四项代表声明（与 plugins-builtin manifest 的 trayItems 一一对应）。 */
export const PLUGIN_TRAY_SPECS: Partial<Record<PluginRouteId, TrayItemSpec[]>> = {
  'campus-auth': [
    { id: 'campus-status', label: '校园网在线状态', kind: 'status', defaultVisible: true, order: 10 },
    { id: 'campus-reconnect', label: '立即重连', kind: 'action', actionId: 'reconnect', defaultVisible: true, order: 20 },
  ],
  cloud: [
    { id: 'webdav-toggle', label: 'WebDAV 服务开关', kind: 'toggle', actionId: 'toggle-webdav', defaultVisible: true, order: 30 },
  ],
  'plugin-lan': [
    { id: 'lan-receive', label: '局域网接收开关', kind: 'toggle', actionId: 'toggle-receive', defaultVisible: true, order: 40 },
  ],
  'network-tools': [
    { id: 'flush-dns', label: '快速刷新 DNS', kind: 'action', actionId: 'flush-dns', defaultVisible: true, order: 50 },
  ],
}

for (const key of PLUGIN_ROUTE_KEYS) PLUGIN_META[key].trayItems = PLUGIN_TRAY_SPECS[key] ?? []

export const PLUGIN_INDEX_BY_ID: Record<string, PluginMeta> = Object.fromEntries(
  PLUGIN_ROUTE_KEYS.map((key) => [PLUGIN_META[key].id, PLUGIN_META[key]]),
)
export const PLUGIN_ROUTE_BY_ID: Record<string, PluginRouteId> = Object.fromEntries(
  PLUGIN_ROUTE_KEYS.map((key) => [PLUGIN_META[key].id, key]),
) as Record<string, PluginRouteId>

export function isPluginRoute(route: string): route is PluginRouteId {
  return Object.prototype.hasOwnProperty.call(PLUGIN_META, route)
}

export const ALL_ROUTES = Object.keys(ROUTE_META) as RouteId[]

export function isRouteId(value: string): value is RouteId {
  return (ALL_ROUTES as string[]).includes(value)
}
