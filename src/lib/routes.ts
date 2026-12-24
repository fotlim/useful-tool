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
  | 'design-system'

export interface NavItem {
  id: RouteId
  label: string
  icon: LucideIcon
  keywords?: string
}

export interface NavGroup {
  id: string
  label: string
  items: NavItem[]
}

export const NAV_GROUPS: NavGroup[] = [
  {
    id: 'home',
    label: '工作台',
    items: [{ id: 'dashboard', label: '工作台', icon: LayoutDashboard, keywords: '概览 首页 总览 dashboard' }],
  },
  {
    id: 'network',
    label: '网络中心',
    items: [
      { id: 'campus-auth', label: '校园网认证', icon: Wifi, keywords: 'drcom 电信 心跳 认证' },
      { id: 'proxy', label: '系统代理', icon: Globe2, keywords: 'mihomo clash 规则 节点 TUN' },
      { id: 'network-tools', label: '网络工具', icon: Wrench, keywords: '端口 hosts 修复 dns winsock' },
    ],
  },
  {
    id: 'media',
    label: '传输与媒体',
    items: [
      { id: 'downloader', label: '下载器', icon: Download, keywords: 'aria2 下载 磁力 BT' },
      { id: 'video', label: '网页视频', icon: Clapperboard, keywords: 'yt-dlp 视频 解析 字幕' },
      { id: 'ncm', label: '音乐解锁', icon: Music2, keywords: 'ncmdump ncm 网易云 音乐' },
    ],
  },
  {
    id: 'file',
    label: '文件与效率',
    items: [
      { id: 'cloud', label: '多网盘', icon: Cloud, keywords: 'openlist webdav 网盘 挂载' },
      { id: 'converter', label: '格式转换', icon: FileOutput, keywords: 'ffmpeg pandoc 图片 音视频 文档' },
      { id: 'bookmarks', label: '书签管理', icon: Bookmark, keywords: '书签 死链 重复 chrome edge firefox' },
      { id: 'clipboard', label: '剪贴板', icon: ClipboardList, keywords: 'clipboard 剪贴板 历史 片段' },
    ],
  },
  {
    id: 'system',
    label: '系统维护',
    items: [
      { id: 'memory', label: '内存清理', icon: MemoryStick, keywords: '内存 工作集 释放 清理' },
      { id: 'startup', label: '开机自启', icon: Rocket, keywords: '启动项 注册表 开机 自启' },
    ],
  },
  {
    id: 'platform',
    label: '底座与设置',
    items: [
      { id: 'plugins', label: '插件中心', icon: Puzzle, keywords: '插件 扩展 manifest' },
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
  'plugin-hash': { label: '文件哈希校验', group: '插件中心', breadcrumb: ['插件中心', '文件哈希校验'] },
  'plugin-lan': { label: '局域网文件互传', group: '插件中心', breadcrumb: ['插件中心', '局域网文件互传'] },
  'plugin-qr': { label: '二维码工具', group: '插件中心', breadcrumb: ['插件中心', '二维码工具'] },
  components: { label: '组件管理', group: '底座与设置' },
  logs: { label: '日志中心', group: '底座与设置' },
  settings: { label: '全局设置', group: '底座与设置' },
  'design-system': { label: '设计规范', group: '底座与设置' },
}

export interface PluginMeta {
  name: string
  id: string
  version: string
  description: string
  icon: LucideIcon
  sidebarLabel: string
  order: number
  defaultPinned: boolean
}

export const PLUGIN_META: Record<'plugin-hash' | 'plugin-lan' | 'plugin-qr', PluginMeta> = {
  'plugin-hash': {
    name: '文件哈希校验',
    id: 'useful.hash-check',
    version: '1.2.0',
    description: '拖入文件，一次算出 MD5 / SHA1 / SHA256。',
    icon: Fingerprint,
    sidebarLabel: '文件哈希校验',
    order: 10,
    defaultPinned: true,
  },
  'plugin-lan': {
    name: '局域网文件互传',
    id: 'useful.lan-share',
    version: '1.0.3',
    description: '同局域网设备之间直接收发文件，不经过云端。',
    icon: Send,
    sidebarLabel: '局域网文件互传',
    order: 20,
    defaultPinned: true,
  },
  'plugin-qr': {
    name: '二维码工具',
    id: 'useful.qr-kit',
    version: '1.1.0',
    description: '文本 / 链接一键生成二维码，也能从图片识别。',
    icon: QrCode,
    sidebarLabel: '二维码工具',
    order: 30,
    defaultPinned: true,
  },
}

export type PluginRouteId = keyof typeof PLUGIN_META
export const PLUGIN_ROUTE_KEYS = Object.keys(PLUGIN_META) as PluginRouteId[]

export const ALL_ROUTES = Object.keys(ROUTE_META) as RouteId[]

export function isRouteId(value: string): value is RouteId {
  return (ALL_ROUTES as string[]).includes(value)
}
