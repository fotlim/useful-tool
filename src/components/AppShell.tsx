import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clapperboard,
  Download,
  Globe2,
  Image as ImageIcon,
  Info,
  MemoryStick,
  Minus,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Puzzle,
  RefreshCw,
  Search,
  Square,
  Sun,
  TriangleAlert,
  Wifi,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useApp, useRouting } from '../lib/app-context'
import { bridge, isTauri, listen } from '../lib/bridge'
import {
  ALL_ROUTES,
  isLocalPluginRoute,
  localPluginIdFromRoute,
  localPluginRoute,
  NAV_GROUPS,
  PLUGIN_META,
  PLUGIN_ROUTE_KEYS,
  ROUTE_META,
  isRouteId,
  type AppRoute,
  type RouteId,
} from '../lib/routes'
import { isPluginBlocked } from '../lib/plugin-policy'
import type { PluginView } from '../lib/bridge'
import { EngineSettingsDrawer } from './EngineSettingsDrawer'
import { ErrorBoundary } from './ErrorBoundary'
import { Kbd, cn } from './ui'

/* --------------------------------------------------------------------------
   Brand mark — the radial spike glyph from DESIGN.md (as inline SVG)
   -------------------------------------------------------------------------- */
export function SpikeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <g stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
        <path d="M12 2.5v19" />
        <path d="M2.5 12h19" />
        <path d="M5.3 5.3l13.4 13.4" />
        <path d="M18.7 5.3L5.3 18.7" />
      </g>
    </svg>
  )
}

export function BrandWordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <SpikeMark className="h-[22px] w-[22px] text-ink" />
      <span className={cn('type-title-lg whitespace-nowrap text-ink', compact && 'text-[17px]')}>Useful Tool</span>
    </span>
  )
}

/* --------------------------------------------------------------------------
   无边框窗口拖动：data-tauri-drag-region 只认事件目标自身带属性的元素，
   容器内文字/图标子节点由 onMouseDown 兜底调用 startDragging；
   双击空白处切换最大化 / 还原，交互控件一律跳过。
   -------------------------------------------------------------------------- */
const DRAG_IGNORE_SELECTOR = 'button, input, a, select, textarea, [data-no-drag]'

function isInteractiveTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || typeof el.closest !== 'function') return true
  return Boolean(el.closest(DRAG_IGNORE_SELECTOR))
}

function handleChromeMouseDown(e: ReactMouseEvent<HTMLElement>) {
  if (!isTauri() || e.button !== 0 || e.detail > 1) return
  if (isInteractiveTarget(e.target)) return
  const el = e.target as HTMLElement
  // 目标自身带 data-tauri-drag-region 时由 Tauri 原生处理，避免重复调用。
  if (el.hasAttribute('data-tauri-drag-region')) return
  void bridge.window.startDragging()
}

function handleChromeDoubleClick(e: ReactMouseEvent<HTMLElement>) {
  if (!isTauri() || isInteractiveTarget(e.target)) return
  void bridge.window.toggleMaximize()
}

/* --------------------------------------------------------------------------
   Sidebar
   -------------------------------------------------------------------------- */
type AppApi = ReturnType<typeof useApp>

function localPluginIcon(name?: string | null): LucideIcon {
  switch ((name ?? '').toLowerCase()) {
    case 'image':
    case 'photo':
    case 'wallpaper':
      return ImageIcon
    default:
      return Puzzle
  }
}

interface SidebarProps {
  compact: boolean
  route: AppRoute
  pluginViews: PluginView[]
  pluginStates: AppApi['config']['pluginStates']
  pluginTrustMode: AppApi['config']['pluginTrustMode']
  sidebarCollapsed: AppApi['config']['sidebarCollapsed']
  navigate: AppApi['navigate']
  updateConfig: AppApi['updateConfig']
}

/**
 * memo + 显式 props：Sidebar 不再直接订阅 AppContext，AppShell 因 Toast/配置
 * 等无关 context 变化重渲染时，只要导航相关 props 未变就直接跳过。
 */
const Sidebar = memo(function Sidebar({
  compact,
  route,
  pluginViews,
  pluginStates,
  pluginTrustMode,
  sidebarCollapsed,
  navigate,
  updateConfig,
}: SidebarProps) {
  const pluginEntries = useMemo(
    () => {
      const builtin = PLUGIN_ROUTE_KEYS.map((key) => {
        const meta = PLUGIN_META[key]
        const state = pluginStates[meta.id] ?? { enabled: true, pinned: true }
        const blocked = isPluginBlocked(
          { origin: 'builtin', capabilityScope: meta.capabilityScope, nativeBindings: meta.nativeBindings },
          pluginTrustMode,
        )
        return { key: key as AppRoute, meta, state, usable: state.enabled && !blocked, local: false }
      })
      const local = pluginViews
        .filter((view) => view.origin === 'local')
        .map((view) => {
          const state = pluginStates[view.id] ?? {
            enabled: true,
            pinned: view.sidebar?.defaultPinned ?? false,
          }
          const blocked = isPluginBlocked(
            {
              origin: 'local',
              capabilityScope: view.capabilityScope,
              nativeBindings: view.nativeBindings,
            },
            pluginTrustMode,
          )
          return {
            key: localPluginRoute(view.id) as AppRoute,
            meta: {
              id: view.id,
              sidebarLabel: view.sidebar?.label ?? view.name,
              icon: localPluginIcon(view.sidebar?.icon),
              group: (view.sidebar?.group ?? 'extra') as string,
              order: view.sidebar?.order ?? 1000,
            },
            state,
            usable:
              view.valid &&
              !view.policyBlocked &&
              !view.reauthRequired &&
              state.enabled &&
              !blocked,
            local: true,
          }
        })
      return [...builtin, ...local]
        .filter((entry) => entry.usable && entry.state.pinned)
        .sort((a, b) => a.meta.order - b.meta.order || (a.meta.id < b.meta.id ? -1 : a.meta.id > b.meta.id ? 1 : 0))
    },
    [pluginStates, pluginTrustMode, pluginViews],
  )
  const toggleGroup = (groupId: string) =>
    updateConfig((prev) => ({
      ...prev,
      sidebarCollapsed: { ...prev.sidebarCollapsed, [groupId]: !prev.sidebarCollapsed[groupId] },
    }))
  return (
    <aside
      id="ut-sidebar"
      data-testid="app-sidebar"
      data-compact={compact ? 'true' : 'false'}
      className={cn(
        'flex shrink-0 flex-col border-r border-hairline bg-canvas',
        compact ? 'w-16' : 'w-[240px]',
      )}
    >
      <div
        data-tauri-drag-region
        onMouseDown={handleChromeMouseDown}
        onDoubleClick={handleChromeDoubleClick}
        className={cn(
          'flex h-16 shrink-0 items-center border-b border-hairline',
          compact ? 'justify-center px-2' : 'justify-between px-5',
        )}
      >
        {compact ? <SpikeMark className="h-6 w-6 text-ink" /> : <BrandWordmark />}
        {!compact && (
          <span className="rounded-pill bg-primary px-2 py-[3px] text-[9px] font-semibold uppercase tracking-[1.2px] text-on-primary">Web</span>
        )}
      </div>

      <nav
        className={cn('ut-sidebar-scroll min-h-0 flex-1 overflow-y-auto pb-3 pt-1', compact ? 'px-2' : 'px-3')}
        aria-label="主导航"
      >
        {NAV_GROUPS.map((group) => {
          const pluginItems = pluginEntries.filter((entry) => entry.meta.group === group.id)
          if (group.id === 'extra' && pluginItems.length === 0) return null
          const collapsible = Boolean(group.collapsible)
          const collapsed = sidebarCollapsed[group.id] === true
          const total = group.items.length + pluginItems.length
          return (
            <div key={group.id} data-nav-group={group.id}>
              {collapsible ? (
                <button
                  type="button"
                  data-testid={`nav-group-toggle-${group.id}`}
                  aria-expanded={!collapsed}
                  aria-controls={`nav-group-items-${group.id}`}
                  title={compact ? `${group.label} · ${total}` : undefined}
                  onClick={() => toggleGroup(group.id)}
                  className={cn(
                    'flex w-full items-center text-left type-caption-upper leading-[1.2] text-muted-soft transition-colors hover:text-ink',
                    compact ? 'justify-center px-0 py-1.5' : 'justify-between px-3 pb-0.5 pt-1',
                  )}
                >
                  {compact ? (
                    <>
                      <span className="sr-only">
                        {group.label} · {total}
                      </span>
                      <ChevronDown className={cn('h-3 w-3 shrink-0 transition-transform', collapsed && '-rotate-90')} strokeWidth={1.8} />
                    </>
                  ) : (
                    <>
                      <span>
                        {group.label} <span className="ut-tnum normal-case tracking-normal">· {total}</span>
                      </span>
                      <ChevronDown className={cn('h-3 w-3 shrink-0 transition-transform', collapsed && '-rotate-90')} strokeWidth={1.8} />
                    </>
                  )}
                </button>
              ) : (
                compact ? (
                  <div className="mx-2 my-1 h-px bg-hairline-soft" aria-hidden />
                ) : (
                  <div className="px-3 pb-0.5 pt-1 type-caption-upper leading-[1.2] text-muted-soft">{group.label}</div>
                )
              )}
              {(!collapsible || !collapsed) && (
                <div id={`nav-group-items-${group.id}`} className="flex flex-col">
                  {group.items.map((item) => {
                    const active = route === item.id
                    const Icon = item.icon
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-nav={item.id}
                        data-core-nav="true"
                        aria-current={active ? 'page' : undefined}
                        aria-label={compact ? item.label : undefined}
                        title={compact ? item.label : undefined}
                        onClick={() => navigate(item.id)}
                        className={cn(
                          'relative flex w-full items-center rounded-md text-left type-nav transition-colors',
                          compact ? 'h-9 justify-center px-0' : 'h-8 gap-2.5 px-3',
                          active ? 'bg-surface-card text-ink' : 'text-muted hover:bg-surface-soft hover:text-ink',
                        )}
                      >
                        {active && <span className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full bg-primary" aria-hidden />}
                        <Icon className={cn('h-[17px] w-[17px] shrink-0', active ? 'text-ink' : 'text-muted')} strokeWidth={1.8} />
                        <span className={cn('truncate', compact && 'sr-only')}>{item.label}</span>
                      </button>
                    )
                  })}
                  {pluginItems.map(({ key, meta, local }) => {
                    const active = route === key
                    const Icon = meta.icon
                    return (
                      <button
                        key={key}
                        type="button"
                        data-nav={key}
                        data-plugin-nav={key}
                        data-plugin-group={group.id}
                        data-plugin-local={local ? 'true' : 'false'}
                        aria-current={active ? 'page' : undefined}
                        aria-label={compact ? meta.sidebarLabel : undefined}
                        title={compact ? meta.sidebarLabel : undefined}
                        onClick={() => navigate(key)}
                        className={cn(
                          'relative flex w-full items-center rounded-md text-left type-nav transition-colors',
                          compact ? 'h-9 justify-center px-0' : 'h-8 gap-2.5 px-3',
                          active ? 'bg-surface-card text-ink' : 'text-muted hover:bg-surface-soft hover:text-ink',
                        )}
                      >
                        {active && <span className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full bg-primary" aria-hidden />}
                        <Icon className={cn('h-[17px] w-[17px] shrink-0', active ? 'text-ink' : 'text-muted')} strokeWidth={1.8} />
                        <span className={cn('truncate', compact && 'sr-only')}>{meta.sidebarLabel}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </nav>

      {compact ? (
        <div className="ut-sidebar-footer flex shrink-0 flex-col items-center gap-2 border-t border-hairline bg-canvas px-2 py-3">
          <div
            className="flex h-10 w-10 flex-col items-center justify-center rounded-lg bg-surface-dark text-on-dark"
            data-surface="dark"
            data-testid="core-engine-card"
            title="核心引擎 mihomo · aria2：2 / 2 运行中"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-accent-teal ut-pulse" />
            <span className="mt-0.5 font-mono text-[11px] leading-none text-on-dark-soft">2/2</span>
          </div>
          <span className="text-[11px] leading-none text-muted-soft" title="v0.1.0 · Phase 2C-Hotfix2">v0.1</span>
        </div>
      ) : (
        <div className="ut-sidebar-footer shrink-0 border-t border-hairline bg-canvas p-4">
          <div className="rounded-lg bg-surface-dark p-4 text-on-dark" data-surface="dark" data-testid="core-engine-card">
            <div className="flex items-center justify-between">
              <span className="type-caption-upper text-on-dark-soft">核心引擎</span>
              <span className="flex items-center gap-1.5 text-[12px] text-accent-teal">
                <span className="h-1.5 w-1.5 rounded-full bg-accent-teal ut-pulse" />
                2 / 2 运行中
              </span>
            </div>
            <p className="mt-2 font-mono text-[12px] leading-[1.5] text-on-dark-soft">mihomo · aria2</p>
          </div>
          <div className="mt-3 flex items-center justify-between px-1">
            <span className="text-[11px] text-muted-soft">v0.1.0 · Phase 2C-Hotfix2</span>
          </div>
        </div>
      )}
    </aside>
  )
})

/* --------------------------------------------------------------------------
   Top bar
   -------------------------------------------------------------------------- */
interface TopBarProps {
  compact: boolean
  onToggleSidebar: () => void
  route: AppRoute
  pluginViews: PluginView[]
  resolvedTheme: AppApi['resolvedTheme']
  setTheme: AppApi['setTheme']
  setCommandOpen: AppApi['setCommandOpen']
  toast: AppApi['toast']
}

const TopBar = memo(function TopBar({
  compact,
  onToggleSidebar,
  route,
  pluginViews,
  resolvedTheme,
  setTheme,
  setCommandOpen,
  toast,
}: TopBarProps) {
  const localPlugin = isLocalPluginRoute(route)
    ? pluginViews.find((view) => view.id === localPluginIdFromRoute(route))
    : undefined
  const meta = isRouteId(route)
    ? ROUTE_META[route]
    : { label: localPlugin?.name ?? '本地插件', group: '拓展工具' }
  const crumbs = meta.breadcrumb ?? (meta.group === meta.label ? [meta.label] : [meta.group, meta.label])

  const fail = (label: string) => toast(`${label}：原型演示，桌面端由 Tauri 窗口接管`, 'info')

  return (
    <header
      data-tauri-drag-region
      onMouseDown={handleChromeMouseDown}
      onDoubleClick={handleChromeDoubleClick}
      className="flex h-14 shrink-0 items-center gap-3 border-b border-hairline bg-canvas px-4 sm:px-6"
    >
      <button
        type="button"
        data-testid="sidebar-toggle"
        aria-label={compact ? '展开侧栏' : '收起侧栏'}
        aria-controls="ut-sidebar"
        aria-expanded={!compact}
        title={compact ? '展开侧栏' : '收起侧栏'}
        onClick={onToggleSidebar}
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-hairline text-ink transition-colors hover:bg-surface-soft"
      >
        {compact ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
      </button>

      <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden self-stretch text-[13px]">
        {crumbs.map((c, i) => {
          const current = i === crumbs.length - 1
          return (
            <div key={`${i}-${c}`} className={cn('flex min-w-0 items-center gap-1.5', current ? 'shrink-0' : 'shrink')}>
              {i > 0 && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-soft" />}
              <span className={cn('whitespace-nowrap truncate', current ? 'text-ink' : 'text-muted')} title={c}>
                {c}
              </span>
            </div>
          )
        })}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          data-testid="open-command"
          onClick={() => setCommandOpen(true)}
          className="flex h-9 w-44 min-w-[130px] shrink items-center gap-2 rounded-md border border-hairline bg-canvas px-3 text-left text-[13px] text-muted transition-colors hover:bg-surface-soft sm:w-56 md:w-64"
        >
          <Search className="h-4 w-4 shrink-0" strokeWidth={1.8} />
          <span className="min-w-0 flex-1 truncate whitespace-nowrap">搜索工具与设置…</span>
          <span className="hidden shrink-0 md:inline-flex">
            <Kbd>Ctrl K</Kbd>
          </span>
        </button>

        <button
          type="button"
          data-testid="quick-theme-toggle"
          aria-label={resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          title={resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-hairline text-ink transition-colors hover:bg-surface-soft"
        >
          {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <div className="mx-1 h-5 w-px bg-hairline" aria-hidden />

        <div className="flex shrink-0 items-center" aria-label="窗口控制">
          <button type="button" aria-label="最小化" onClick={() => (isTauri() ? void bridge.window.minimize() : fail('最小化'))} className="flex h-8 w-8 items-center justify-center text-muted hover:text-ink">
            <Minus className="h-4 w-4" />
          </button>
          <button type="button" aria-label="最大化" onClick={() => (isTauri() ? void bridge.window.toggleMaximize() : fail('最大化'))} className="flex h-8 w-8 items-center justify-center text-muted hover:text-ink">
            <Square className="h-3.5 w-3.5" />
          </button>
          <button type="button" aria-label="关闭" onClick={() => (isTauri() ? void bridge.window.close() : fail('关闭窗口'))} className="flex h-8 w-8 items-center justify-center text-muted hover:text-error">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </header>
  )
})

/* --------------------------------------------------------------------------
   Command palette — Ctrl K / Cmd K
   三类统一索引：全部 20 条 RouteId 页面、可执行快捷动作、最近使用。
   -------------------------------------------------------------------------- */
type PaletteGroupId = 'recent' | 'page' | 'action'

interface PaletteItem {
  id: string
  label: string
  hint: string
  icon: LucideIcon
  keywords?: string
  group: Exclude<PaletteGroupId, 'recent'>
  run: () => void | Promise<void>
}

interface PaletteGroup {
  id: PaletteGroupId
  title: string
  items: PaletteItem[]
}

const RECENT_COMMANDS_KEY = 'ut-command-recent-v1'
const RECENT_COMMANDS_LIMIT = 5

/**
 * 页面搜索词：英文名 / 常用别名 / 拼音全拼 / 拼音首字母。
 * 静态维护，不引入拼音或分词依赖；新增 RouteId 时在这里补一行即可。
 */
const PAGE_SEARCH_TERMS: Record<RouteId, string> = {
  dashboard: 'dashboard home overview workspace 概览 首页 总览 工作台 gongzuotai gzt',
  'campus-auth': 'campus campus-auth auth drcom 校园网 认证 登录 校园网认证 xiaoyuanwangrenzheng xywrz',
  proxy: 'proxy system-proxy system proxy mihomo clash daili dl 代理 系统代理 节点 分流 tun vpn xitongdaili xtdl',
  'network-tools': 'network network-tools ports port hosts dns 网络工具 端口 网络修复 断网 repair wangluogongju wlgj',
  downloader: 'downloader download aria2 bt torrent magnet 下载器 下载 磁力 种子 新建下载 xiazai xiazaiqi xzq dl xz',
  video: 'video yt-dlp youtube bilibili 网页视频 视频 解析 视频下载 网页视频解析 wangyeshipin wysp',
  ncm: 'ncm ncmdump music 音乐解锁 音乐 网易云 解锁 yinlejiesuo yljs',
  cloud: 'cloud cloud-drive openlist webdav netdisk 多网盘 网盘 云盘 挂载 阿里云盘 百度网盘 duowangpan dwp',
  converter: 'converter convert ffmpeg pandoc 格式转换 转换 转码 格式 音视频 geshizhuanhuan gszh',
  bookmarks: 'bookmarks bookmark 书签管理 书签 死链 重复 收藏 shuqian sq',
  clipboard: 'clipboard 剪贴板 剪贴 复制 历史 片段 jiantieban jtb',
  memory: 'memory ram 内存清理 内存 清理 释放 加速 neicunqingli ncql',
  startup: 'startup autostart boot 开机自启 开机 自启 启动项 注册表 kaijiziqi kjzq',
  plugins: 'plugins plugin 插件中心 插件 扩展 manifest chajianzhongxin cjzx',
  'plugin-hash': 'hash hash-check checksum md5 sha1 sha256 文件哈希校验 哈希 校验 指纹 wenjianhaxijiaoyan wjhxjy',
  'plugin-lan': 'lan lan-share local-network 局域网文件互传 局域网 互传 传输 快传 juyuwangwenjianhuchuan jywwjhc',
  'plugin-qr': 'qr qrcode 二维码工具 二维码 扫码 生成 erweima ewm',
  components: 'components component binaries 组件管理 组件 内核 更新 zujian zj',
  logs: 'logs log logging 日志中心 日志 排错 rizhi rz',
  settings: 'settings setting preferences config 全局设置 设置 主题 外观 快捷键 托盘 shezhi sz',
}

/** 页面图标：核心页来自 NAV_GROUPS，插件页来自 PLUGIN_META。 */
const ROUTE_ICONS: Record<RouteId, LucideIcon> = (() => {
  const icons = {} as Record<RouteId, LucideIcon>
  for (const group of NAV_GROUPS) for (const item of group.items) icons[item.id] = item.icon
  for (const key of PLUGIN_ROUTE_KEYS) icons[key] = PLUGIN_META[key].icon
  return icons
})()

function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim()
}

/** 拼音首字母模糊匹配兜底：允许 q 作为 token 的有序子序列出现。 */
function isOrderedSubsequence(query: string, text: string): boolean {
  if (!query) return true
  let cursor = 0
  for (const char of text) {
    if (char === query[cursor]) cursor += 1
    if (cursor >= query.length) return true
  }
  return false
}

function scorePaletteItem(item: PaletteItem, query: string): number {
  const normalized = normalizeSearchText(query)
  if (!normalized) return 1
  const compact = normalized.replace(/\s+/g, '')
  const label = item.label.toLowerCase()
  const id = item.id.toLowerCase()
  const terms = [label, id, item.hint.toLowerCase(), ...(item.keywords ? item.keywords.toLowerCase().split(/\s+/) : [])]
    .filter(Boolean)
  if (label === normalized) return 1200
  if (label.startsWith(normalized)) return 1000
  if (label.includes(normalized)) return 850
  if (id === normalized) return 800
  if (terms.some((term) => term === normalized)) return 760
  if (terms.some((term) => term.startsWith(normalized))) return 680
  if (terms.some((term) => term.includes(normalized))) return 560
  if (compact.length >= 2 && terms.some((term) => isOrderedSubsequence(compact, term))) return 360
  return -1
}

function readRecentCommandIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_COMMANDS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((value): value is string => typeof value === 'string').slice(0, RECENT_COMMANDS_LIMIT)
  } catch {
    return []
  }
}

function persistRecentCommandIds(ids: string[]) {
  try {
    localStorage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(ids))
  } catch {
    /* localStorage unavailable */
  }
}

function formatFreedMb(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 MB'
  return value >= 1024 ? `${(value / 1024).toFixed(1)} GB` : `${Math.round(value)} MB`
}

function commandErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim()) return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

function CommandPalette() {
  const { commandOpen, setCommandOpen, navigate, setTheme, resolvedTheme, toast } = useApp()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [recentIds, setRecentIds] = useState<string[]>(readRecentCommandIds)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCommandOpen(true)
        return
      }
      // 输入框聚焦时只接管 Esc；其余单键留给输入框本身，避免误触全局快捷键。
      if (commandOpen && e.key === 'Escape') {
        e.preventDefault()
        setCommandOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [commandOpen, setCommandOpen])

  useEffect(() => {
    if (commandOpen) {
      const active = document.activeElement
      restoreFocusRef.current = active instanceof HTMLElement ? active : null
      setQuery('')
      setIndex(0)
      const timer = window.setTimeout(() => inputRef.current?.focus(), 20)
      return () => window.clearTimeout(timer)
    }
    restoreFocusRef.current?.focus()
    restoreFocusRef.current = null
    return undefined
  }, [commandOpen])

  const items = useMemo<PaletteItem[]>(() => {
    const pageItems: PaletteItem[] = ALL_ROUTES.map((route) => {
      const meta = ROUTE_META[route]
      return {
        id: route,
        label: meta.label,
        hint: meta.group,
        icon: ROUTE_ICONS[route] ?? Search,
        keywords: `${route} ${meta.group} ${meta.keywords ?? ''} ${PAGE_SEARCH_TERMS[route] ?? ''}`,
        group: 'page',
        run: () => navigate(route),
      }
    })

    const actionItems: PaletteItem[] = [
      {
        id: 'action-theme-toggle',
        label: resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题',
        hint: '快捷操作',
        icon: resolvedTheme === 'dark' ? Sun : Moon,
        keywords: 'theme dark light 主题 深色 浅色 外观 切换',
        group: 'action',
        run: () => {
          const next = resolvedTheme === 'dark' ? 'light' : 'dark'
          setTheme(next)
          toast(`已切换为${next === 'dark' ? '深色' : '浅色'}主题`, 'info')
        },
      },
      {
        id: 'action-sidebar-toggle',
        label: '折叠 / 展开侧边栏',
        hint: '快捷操作',
        icon: PanelLeftClose,
        keywords: 'sidebar 侧栏 侧边栏 折叠 展开 收起 导航',
        group: 'action',
        run: () => {
          window.dispatchEvent(new CustomEvent('ut-toggle-sidebar'))
          toast('侧边栏已切换', 'info')
        },
      },
      {
        id: 'action-memory-clean',
        label: '立即清理内存（用户态）',
        hint: '快捷操作',
        icon: MemoryStick,
        keywords: 'memory clean 内存 清理 释放 ram 加速',
        group: 'action',
        run: async () => {
          try {
            toast('正在清理内存（用户态）…', 'info')
            const result = await bridge.memory.cleanNow()
            toast(`内存清理完成 · 已释放 ${formatFreedMb(result.freedMb)}`, 'success')
          } catch (error) {
            toast(`内存清理失败：${commandErrorMessage(error)}`, 'error')
          }
        },
      },
      {
        id: 'action-proxy-toggle',
        label: '切换系统代理开关',
        hint: '快捷操作',
        icon: Globe2,
        keywords: 'proxy system-proxy 系统代理 代理 开关 daili 网络',
        group: 'action',
        run: async () => {
          try {
            const state = await bridge.proxy.getState()
            const next = !state.systemProxyEnabled
            await bridge.proxy.setSystemProxy(next)
            toast(next ? '系统代理已开启' : '系统代理已关闭 · 已恢复直连', next ? 'success' : 'info')
          } catch (error) {
            toast(`系统代理切换失败：${commandErrorMessage(error)}`, 'error')
          }
        },
      },
      {
        id: 'action-campus-login',
        label: '校园网立即认证',
        hint: '快捷操作',
        icon: Wifi,
        keywords: 'campus auth 校园网 认证 登录 drcom 网络',
        group: 'action',
        run: async () => {
          try {
            toast('正在发起校园网认证…', 'info')
            const status = await bridge.campusAuth.login()
            toast(
              status.state === 'online' ? '校园网认证成功 · 已在线' : `校园网认证：${status.message || status.state}`,
              status.state === 'online' ? 'success' : 'warning',
            )
          } catch (error) {
            toast(`校园网认证失败：${commandErrorMessage(error)}`, 'error')
          }
        },
      },
      {
        id: 'action-restart-downloader',
        label: '重启下载引擎（Aria2）',
        hint: '快捷操作',
        icon: RefreshCw,
        keywords: 'restart aria2 downloader 重启 下载 引擎 内核',
        group: 'action',
        run: async () => {
          try {
            toast('正在重启 Aria2 引擎…', 'info')
            const state = await bridge.downloader.restart()
            toast(`Aria2 引擎已重启 · RPC 端口 ${state.rpcPort}`, 'success')
          } catch (error) {
            toast(`Aria2 重启失败：${commandErrorMessage(error)}`, 'error')
          }
        },
      },
      {
        id: 'action-restart-proxy',
        label: '重启代理引擎（Mihomo）',
        hint: '快捷操作',
        icon: RefreshCw,
        keywords: 'restart mihomo proxy 重启 代理 引擎 内核',
        group: 'action',
        run: async () => {
          try {
            toast('正在重启 Mihomo 引擎…', 'info')
            const state = await bridge.proxy.restart()
            toast(`Mihomo 引擎已重启 · 混合端口 ${state.mixedPort}`, 'success')
          } catch (error) {
            toast(`Mihomo 重启失败：${commandErrorMessage(error)}`, 'error')
          }
        },
      },
      {
        id: 'action-restart-cloud',
        label: '重启云盘引擎（OpenList）',
        hint: '快捷操作',
        icon: RefreshCw,
        keywords: 'restart openlist cloud 重启 网盘 云盘 引擎 内核',
        group: 'action',
        run: async () => {
          try {
            toast('正在重启 OpenList 引擎…', 'info')
            const state = await bridge.cloud.restart()
            toast(`OpenList 引擎已重启 · ${state.listenUrl}`, 'success')
          } catch (error) {
            toast(`OpenList 重启失败：${commandErrorMessage(error)}`, 'error')
          }
        },
      },
      {
        id: 'action-new-download',
        label: '新建下载任务',
        hint: '跳转到下载器',
        icon: Download,
        keywords: 'new download task 新建 下载 任务 aria2 dl',
        group: 'action',
        run: () => {
          navigate('downloader')
          toast('已打开下载器 · 点击「新建任务」添加链接', 'info')
        },
      },
      {
        id: 'action-new-video',
        label: '新建网页视频解析',
        hint: '跳转到网页视频',
        icon: Clapperboard,
        keywords: 'new video parse 网页视频 解析 新建 yt-dlp',
        group: 'action',
        run: () => {
          navigate('video')
          toast('已打开网页视频 · 粘贴链接即可解析', 'info')
        },
      },
    ]

    return [...pageItems, ...actionItems]
  }, [navigate, resolvedTheme, setTheme, toast])

  const groups = useMemo<PaletteGroup[]>(() => {
    const normalized = normalizeSearchText(query)
    if (!normalized) {
      const result: PaletteGroup[] = []
      const recentItems = recentIds
        .map((id) => items.find((item) => item.id === id))
        .filter((item): item is PaletteItem => Boolean(item))
        .slice(0, RECENT_COMMANDS_LIMIT)
      if (recentItems.length > 0) result.push({ id: 'recent', title: '最近使用', items: recentItems })
      result.push({ id: 'page', title: '页面跳转', items: items.filter((item) => item.group === 'page') })
      result.push({ id: 'action', title: '快捷操作', items: items.filter((item) => item.group === 'action') })
      return result
    }

    const ranked = items
      .map((item, order) => ({ item, order, score: scorePaletteItem(item, normalized) }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score || a.order - b.order)
    const pages = ranked.filter((entry) => entry.item.group === 'page').map((entry) => entry.item)
    const actions = ranked.filter((entry) => entry.item.group === 'action').map((entry) => entry.item)
    const result: PaletteGroup[] = []
    if (pages.length > 0) result.push({ id: 'page', title: '页面跳转', items: pages })
    if (actions.length > 0) result.push({ id: 'action', title: '快捷操作', items: actions })
    return result
  }, [items, query, recentIds])

  const flatItems = useMemo(() => groups.flatMap((group) => group.items), [groups])

  useEffect(() => {
    setIndex(0)
  }, [query])

  useEffect(() => {
    setIndex((current) => Math.min(current, Math.max(0, flatItems.length - 1)))
  }, [flatItems.length])

  useEffect(() => {
    if (!commandOpen) return
    const active = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${index}"]`)
    active?.scrollIntoView({ block: 'nearest' })
  }, [commandOpen, index])

  if (!commandOpen) return null

  const remember = (id: string) => {
    setRecentIds((prev) => {
      const next = [id, ...prev.filter((value) => value !== id)].slice(0, RECENT_COMMANDS_LIMIT)
      persistRecentCommandIds(next)
      return next
    })
  }

  const run = (item: PaletteItem | undefined) => {
    if (!item) return
    remember(item.id)
    setCommandOpen(false)
    void Promise.resolve(item.run()).catch((error) => {
      toast(`命令执行失败：${commandErrorMessage(error)}`, 'error')
    })
  }

  const activeItem = flatItems[index]
  let flatCursor = 0

  return createPortal(
    <div
      data-testid="command-palette"
      className="fixed inset-0 z-50 flex justify-center p-6 pt-[12vh]"
      style={{ backgroundColor: 'var(--c-overlay)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setCommandOpen(false)
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        className="ut-fade-up h-fit w-full max-w-[620px] overflow-hidden rounded-lg border border-hairline bg-canvas shadow-xl"
      >
        <div className="flex items-center gap-3 border-b border-hairline-soft px-4 py-3">
          <Search className="h-4 w-4 text-muted" />
          <input
            ref={inputRef}
            data-testid="command-input"
            role="combobox"
            aria-expanded="true"
            aria-controls="ut-command-list"
            aria-autocomplete="list"
            aria-label="搜索页面、操作或设置"
            aria-activedescendant={activeItem ? `ut-command-option-${activeItem.id}` : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setIndex((current) => Math.min(current + 1, flatItems.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setIndex((current) => Math.max(current - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                run(flatItems[index])
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setCommandOpen(false)
              }
            }}
            placeholder="搜索页面、操作或设置…"
            className="flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-muted-soft"
          />
          <Kbd>ESC</Kbd>
        </div>
        <div id="ut-command-list" ref={listRef} role="listbox" aria-label="命令结果" className="max-h-[420px] overflow-y-auto p-2">
          {flatItems.length === 0 ? (
            <div role="status" data-testid="command-empty" className="px-4 py-10 text-center text-[13px] text-muted">
              没有找到匹配内容
            </div>
          ) : (
            groups.map((group) => {
              const start = flatCursor
              flatCursor += group.items.length
              return (
                <div
                  key={group.id}
                  role="group"
                  aria-labelledby={`ut-command-group-${group.id}`}
                  data-testid={`command-group-${group.id}`}
                  data-palette-group={group.id}
                >
                  <div
                    id={`ut-command-group-${group.id}`}
                    className="px-3 pb-1 pt-2.5 type-caption-upper leading-[1.2] text-muted-soft"
                  >
                    {group.title} <span className="ut-tnum normal-case tracking-normal">· {group.items.length}</span>
                  </div>
                  {group.items.map((item, itemIndex) => {
                    const flatIndex = start + itemIndex
                    const Icon = item.icon
                    return (
                      <button
                        key={item.id}
                        id={`ut-command-option-${item.id}`}
                        type="button"
                        role="option"
                        aria-selected={flatIndex === index}
                        data-palette-item={item.id}
                        data-palette-index={flatIndex}
                        data-palette-group={group.id}
                        onMouseEnter={() => setIndex(flatIndex)}
                        onClick={() => run(item)}
                        className={cn(
                          'flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left',
                          flatIndex === index ? 'bg-surface-card text-ink' : 'text-body',
                        )}
                      >
                        <Icon className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} />
                        <span className="min-w-0 flex-1 truncate text-[14px]">{item.label}</span>
                        <span className="shrink-0 text-[12px] text-muted-soft">{item.hint}</span>
                        {flatIndex === index && <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted" />}
                      </button>
                    )
                  })}
                </div>
              )
            })
          )}
        </div>
        <div className="flex items-center gap-4 border-t border-hairline-soft px-4 py-2.5 text-[11px] text-muted-soft">
          <span className="flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd> 选择</span>
          <span className="flex items-center gap-1.5"><Kbd>↵</Kbd> 执行</span>
          <span className="ml-auto" data-testid="command-result-count">{flatItems.length} 个结果</span>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/* --------------------------------------------------------------------------
   Toast host
   -------------------------------------------------------------------------- */
function ToastHost() {
  const { toasts, dismissToast } = useApp()
  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-[70] flex flex-col items-end gap-2" aria-live="polite">
      {toasts.map((t) => {
        const Icon = t.kind === 'success' ? CheckCircle2 : t.kind === 'warning' ? TriangleAlert : t.kind === 'error' ? CircleAlert : Info
        const color = t.kind === 'success' ? 'text-accent-teal' : t.kind === 'warning' ? 'text-accent-amber' : t.kind === 'error' ? 'text-error' : 'text-on-dark-soft'
        return (
          <button
            key={t.id}
            type="button"
            data-testid="global-toast"
            onClick={() => dismissToast(t.id)}
            className="ut-fade-up pointer-events-auto flex w-full max-w-[420px] items-start gap-2.5 overflow-hidden rounded-lg border border-white/10 bg-surface-dark px-4 py-3 text-left text-[13px] text-on-dark shadow-lg"
          >
            <Icon className={cn('h-4 w-4 shrink-0', color)} strokeWidth={1.8} />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere] break-words line-clamp-5">{t.message}</span>
          </button>
        )
      })}
    </div>
  )
}

/* --------------------------------------------------------------------------
   响应式侧栏：< 1080px 自动折叠为 64px 图标栏；手动按钮可覆盖当前状态，
   跨过断点时清除手动覆盖，恢复自动行为。
   -------------------------------------------------------------------------- */
const SIDEBAR_AUTO_COLLAPSE_WIDTH = 1080

function useSidebarCompact() {
  const [narrow, setNarrow] = useState(() =>
    typeof window === 'undefined' ? false : window.innerWidth < SIDEBAR_AUTO_COLLAPSE_WIDTH,
  )
  const [manualCompact, setManualCompact] = useState<boolean | null>(null)
  const narrowRef = useRef(narrow)

  useEffect(() => {
    const measure = () => {
      const next = window.innerWidth < SIDEBAR_AUTO_COLLAPSE_WIDTH
      if (next === narrowRef.current) return
      narrowRef.current = next
      setNarrow(next)
      setManualCompact(null)
    }
    measure()
    window.addEventListener('resize', measure)
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    observer?.observe(document.documentElement)
    return () => {
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  }, [])

  const compact = manualCompact ?? narrow
  const toggle = useCallback(() => setManualCompact((prev) => !(prev ?? narrow)), [narrow])
  return { compact, toggle }
}

/**
 * 壳层主体：只有这里订阅 AppContext；AppShell 根节点本身不订阅，
 * 因此 Toast/引擎抽屉等 context 变化不会带动整个外壳树重渲染。
 */
function ShellBody({ children }: { children: ReactNode }) {
  const { route, config, navigate, updateConfig, toast, pluginToast, resolvedTheme, setTheme, setCommandOpen, pluginViews } = useApp()
  const routing = useRouting()
  // 路由内容兜底：transition 被更高优先级更新打断时，deferredRoute 保留上一帧，
  // 避免主内容与侧栏/顶栏出现半渲染状态（页面渲染本身不阻塞）。
  const deferredRoute = useDeferredValue(route)
  const localPluginRouteActive = isLocalPluginRoute(route)
  const { compact: sidebarCompact, toggle: toggleSidebar } = useSidebarCompact()
  // 命令面板与顶栏按钮共用同一个 toggle，保证快捷动作与手动切换行为一致。
  useEffect(() => {
    const onToggleSidebar = () => toggleSidebar()
    window.addEventListener('ut-toggle-sidebar', onToggleSidebar)
    return () => window.removeEventListener('ut-toggle-sidebar', onToggleSidebar)
  }, [toggleSidebar])
  useEffect(() => {
    document.getElementById('ut-main')?.scrollTo({ top: 0 })
  }, [route])

  // Tauri v2 onDragDropEvent (works only because the main process stays a normal user).
  useEffect(() => {
    let dispose: (() => void) | undefined
    let cancelled = false
    void bridge.onDragDrop(({ paths }) => {
      if (!cancelled) toast(`已收到 ${paths.length} 个拖入文件（Tauri onDragDropEvent）`, 'info')
    }).then((unlisten) => {
      dispose = unlisten
    })
    return () => {
      cancelled = true
      dispose?.()
    }
  }, [toast])

  // 托盘核心菜单动作：打开剪贴板 / 全局设置；一键释放内存在后端已完成，仅提示。
  useEffect(() => {
    if (!isTauri()) return
    let dispose: (() => void) | undefined
    void listen<string>('useful-tool://tray', (action) => {
      if (action === 'open-clipboard') navigate('clipboard')
      else if (action === 'open-settings') navigate('settings')
      else if (action === 'release-memory') toast('内存清理已在后台执行', 'info')
    })
      .then((off) => (dispose = off))
      .catch(() => undefined)
    return () => dispose?.()
  }, [navigate, toast])

  useEffect(() => {
    if (!isTauri()) return
    let dispose: (() => void) | undefined
    void listen<{ pluginId?: string; title: string; body: string }>('useful-tool://plugin-notify', (payload) => {
      pluginToast(payload.pluginId || 'external', { message: `${payload.title}：${payload.body}`, level: 'info' })
    })
      .then((off) => (dispose = off))
      .catch(() => undefined)
    return () => dispose?.()
  }, [pluginToast])

  return (
    <>
      <Sidebar
        compact={sidebarCompact}
        route={route}
        pluginViews={pluginViews}
        pluginStates={config.pluginStates}
        pluginTrustMode={config.pluginTrustMode}
        sidebarCollapsed={config.sidebarCollapsed}
        navigate={navigate}
        updateConfig={updateConfig}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          compact={sidebarCompact}
          onToggleSidebar={toggleSidebar}
          route={route}
          pluginViews={pluginViews}
          resolvedTheme={resolvedTheme}
          setTheme={setTheme}
          setCommandOpen={setCommandOpen}
          toast={toast}
        />
        <main
          id="ut-main"
          className={cn(
            'ut-main-scroll min-h-0 min-w-0 flex-1',
            localPluginRouteActive ? 'overflow-hidden' : 'overflow-y-auto overflow-x-hidden',
          )}
          aria-busy={routing || deferredRoute !== route}
          data-routing={routing ? 'true' : 'false'}
          data-route-pending={deferredRoute !== route ? 'true' : 'false'}
        >
          <div
            key={route}
            className={cn(
              'ut-fade-up w-full min-w-0',
              localPluginRouteActive ? 'h-full p-0' : 'mx-auto max-w-[1280px] px-8 pb-16 pt-7',
            )}
          >
            <ErrorBoundary resetKey={route}>{children}</ErrorBoundary>
          </div>
        </main>
      </div>
    </>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full w-full overflow-hidden bg-canvas font-sans text-ink antialiased">
      <ShellBody>{children}</ShellBody>
      <CommandPalette />
      <ToastHost />
      <EngineSettingsDrawer />
    </div>
  )
}

export function routeFromHash(): AppRoute {
  const raw = window.location.hash.replace(/^#\/?/, '')
  if (isRouteId(raw)) return raw
  if (isLocalPluginRoute(raw)) return raw
  return 'dashboard'
}
