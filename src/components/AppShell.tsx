import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Info,
  Minus,
  Moon,
  Search,
  Square,
  Sun,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useApp } from '../lib/app-context'
import { bridge, isTauri, listen } from '../lib/bridge'
import { NAV_GROUPS, PLUGIN_META, PLUGIN_ROUTE_KEYS, ROUTE_META, isRouteId, type RouteId } from '../lib/routes'
import { isPluginBlocked } from '../lib/plugin-policy'
import { EngineSettingsDrawer } from './EngineSettingsDrawer'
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
function Sidebar() {
  const { route, navigate, config, updateConfig } = useApp()
  const pluginEntries = useMemo(
    () =>
      PLUGIN_ROUTE_KEYS.map((key) => {
        const meta = PLUGIN_META[key]
        const state = config.pluginStates[meta.id] ?? { enabled: true, pinned: true }
        const blocked = isPluginBlocked(
          { origin: 'builtin', capabilityScope: meta.capabilityScope, nativeBindings: meta.nativeBindings },
          config.pluginTrustMode,
        )
        return { key, meta, state, usable: state.enabled && !blocked }
      })
        .filter((entry) => entry.usable && entry.state.pinned)
        .sort((a, b) => a.meta.order - b.meta.order || (a.meta.id < b.meta.id ? -1 : a.meta.id > b.meta.id ? 1 : 0)),
    [config.pluginStates, config.pluginTrustMode],
  )
  const toggleGroup = (groupId: string) =>
    updateConfig((prev) => ({
      ...prev,
      sidebarCollapsed: { ...prev.sidebarCollapsed, [groupId]: !prev.sidebarCollapsed[groupId] },
    }))
  return (
    <aside className="flex w-[248px] shrink-0 flex-col border-r border-hairline bg-canvas">
      <div
        data-tauri-drag-region
        onMouseDown={handleChromeMouseDown}
        onDoubleClick={handleChromeDoubleClick}
        className="flex h-16 shrink-0 items-center justify-between border-b border-hairline px-5"
      >
        <BrandWordmark />
        <span className="rounded-pill bg-primary px-2 py-[3px] text-[9px] font-semibold uppercase tracking-[1.2px] text-on-primary">Web</span>
      </div>

      <nav className="ut-sidebar-scroll min-h-0 flex-1 overflow-y-auto px-3 py-1" aria-label="主导航">
        {NAV_GROUPS.map((group) => {
          const pluginItems = pluginEntries.filter((entry) => entry.meta.group === group.id)
          if (group.id === 'extra' && pluginItems.length === 0) return null
          const collapsible = Boolean(group.collapsible)
          const collapsed = config.sidebarCollapsed[group.id] === true
          const total = group.items.length + pluginItems.length
          return (
            <div key={group.id} data-nav-group={group.id}>
              {collapsible ? (
                <button
                  type="button"
                  data-testid={`nav-group-toggle-${group.id}`}
                  aria-expanded={!collapsed}
                  aria-controls={`nav-group-items-${group.id}`}
                  onClick={() => toggleGroup(group.id)}
                  className="flex w-full items-center justify-between px-3 pb-0.5 pt-1 text-left type-caption-upper leading-[1.2] text-muted-soft transition-colors hover:text-ink"
                >
                  <span>
                    {group.label} <span className="ut-tnum normal-case tracking-normal">· {total}</span>
                  </span>
                  <ChevronDown className={cn('h-3 w-3 shrink-0 transition-transform', collapsed && '-rotate-90')} strokeWidth={1.8} />
                </button>
              ) : (
                <div className="px-3 pb-0.5 pt-1 type-caption-upper leading-[1.2] text-muted-soft">{group.label}</div>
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
                        onClick={() => navigate(item.id)}
                        className={cn(
                          'relative flex h-8 w-full items-center gap-2.5 rounded-md px-3 text-left type-nav transition-colors',
                          active ? 'bg-surface-card text-ink' : 'text-muted hover:bg-surface-soft hover:text-ink',
                        )}
                      >
                        {active && <span className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full bg-primary" aria-hidden />}
                        <Icon className={cn('h-[17px] w-[17px] shrink-0', active ? 'text-ink' : 'text-muted')} strokeWidth={1.8} />
                        <span className="truncate">{item.label}</span>
                      </button>
                    )
                  })}
                  {pluginItems.map(({ key, meta }) => {
                    const active = route === key
                    const Icon = meta.icon
                    return (
                      <button
                        key={key}
                        type="button"
                        data-nav={key}
                        data-plugin-nav={key}
                        data-plugin-group={group.id}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => navigate(key)}
                        className={cn(
                          'relative flex h-8 w-full items-center gap-2.5 rounded-md px-3 text-left type-nav transition-colors',
                          active ? 'bg-surface-card text-ink' : 'text-muted hover:bg-surface-soft hover:text-ink',
                        )}
                      >
                        {active && <span className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full bg-primary" aria-hidden />}
                        <Icon className={cn('h-[17px] w-[17px] shrink-0', active ? 'text-ink' : 'text-muted')} strokeWidth={1.8} />
                        <span className="truncate">{meta.sidebarLabel}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </nav>

      <div className="ut-sidebar-footer relative z-10 shrink-0 border-t border-hairline bg-canvas p-4">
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
          <span className="text-[11px] text-muted-soft">v0.1.0 · Phase 1.8</span>
          <button type="button" onClick={() => navigate('design-system')} className="text-[11px] text-muted underline-offset-2 hover:text-ink hover:underline">
            设计规范
          </button>
        </div>
      </div>
    </aside>
  )
}

/* --------------------------------------------------------------------------
   Top bar
   -------------------------------------------------------------------------- */
function TopBar() {
  const { route, resolvedTheme, setTheme, setCommandOpen, toast } = useApp()
  const meta = ROUTE_META[route]
  const crumbs = meta.breadcrumb ?? (meta.group === meta.label ? [meta.label] : [meta.group, meta.label])

  const fail = (label: string) => toast(`${label}：原型演示，桌面端由 Tauri 窗口接管`, 'info')

  return (
    <header
      data-tauri-drag-region
      onMouseDown={handleChromeMouseDown}
      onDoubleClick={handleChromeDoubleClick}
      className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-hairline bg-canvas px-6"
    >
      <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch text-[13px]">
        {crumbs.map((c, i) => (
          <span key={c} className="flex items-center gap-1.5">
            {i > 0 && <ChevronRight className="h-3.5 w-3.5 text-muted-soft" />}
            <span className={i === crumbs.length - 1 ? 'text-ink' : 'text-muted'}>{c}</span>
          </span>
        ))}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="open-command"
          onClick={() => setCommandOpen(true)}
          className="flex h-9 w-[260px] items-center gap-2 rounded-md border border-hairline bg-canvas px-3 text-left text-[13px] text-muted transition-colors hover:bg-surface-soft"
        >
          <Search className="h-4 w-4 shrink-0" strokeWidth={1.8} />
          <span className="flex-1">搜索工具与设置…</span>
          <Kbd>Ctrl K</Kbd>
        </button>

        <button
          type="button"
          data-testid="quick-theme-toggle"
          aria-label={resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          title={resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
          onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
          className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-hairline text-ink transition-colors hover:bg-surface-soft"
        >
          {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <div className="mx-1 h-5 w-px bg-hairline" aria-hidden />

        <div className="flex items-center" aria-label="窗口控制">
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
}

/* --------------------------------------------------------------------------
   Command palette — Ctrl K
   -------------------------------------------------------------------------- */
interface PaletteItem {
  id: string
  label: string
  hint: string
  icon: LucideIcon
  keywords?: string
  run: () => void
}

function CommandPalette() {
  const { commandOpen, setCommandOpen, navigate, setTheme, resolvedTheme, config } = useApp()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCommandOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setCommandOpen])

  useEffect(() => {
    if (commandOpen) {
      setQuery('')
      setIndex(0)
      window.setTimeout(() => inputRef.current?.focus(), 20)
    }
  }, [commandOpen])

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = []
    for (const g of NAV_GROUPS) {
      for (const it of g.items) {
        list.push({ id: it.id, label: it.label, hint: g.label, icon: it.icon, keywords: it.keywords, run: () => navigate(it.id) })
      }
    }
    for (const key of PLUGIN_ROUTE_KEYS) {
      const meta = PLUGIN_META[key]
      const state = config.pluginStates[meta.id] ?? { enabled: true, pinned: true }
      const blocked = isPluginBlocked(
        { origin: 'builtin', capabilityScope: meta.capabilityScope, nativeBindings: meta.nativeBindings },
        config.pluginTrustMode,
      )
      if (state.enabled && !blocked) {
        const groupLabel = NAV_GROUPS.find((g) => g.id === meta.group)?.label ?? '插件'
        list.push({
          id: key,
          label: meta.sidebarLabel,
          hint: groupLabel,
          icon: meta.icon,
          keywords: [meta.name, meta.id, meta.sidebarLabel, ...meta.keywords].join(' '),
          run: () => navigate(key),
        })
      }
    }
    list.push({ id: 'design-system', label: '设计规范', hint: '底座与设置', icon: Search, run: () => navigate('design-system') })
    list.push({
      id: 'toggle-theme',
      label: resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题',
      hint: '快捷操作',
      icon: resolvedTheme === 'dark' ? Sun : Moon,
      run: () => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'),
    })
    return list
  }, [navigate, resolvedTheme, setTheme, config.pluginStates, config.pluginTrustMode])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter((it) => `${it.label} ${it.hint} ${it.id} ${it.keywords ?? ''}`.toLowerCase().includes(q))
  }, [items, query])

  useEffect(() => {
    setIndex(0)
  }, [query])

  if (!commandOpen) return null

  const run = (item: PaletteItem | undefined) => {
    if (!item) return
    item.run()
    setCommandOpen(false)
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex justify-center p-6 pt-[12vh]"
      style={{ backgroundColor: 'var(--c-overlay)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setCommandOpen(false)
      }}
    >
      <div className="ut-fade-up h-fit w-full max-w-[620px] overflow-hidden rounded-lg border border-hairline bg-canvas shadow-xl">
        <div className="flex items-center gap-3 border-b border-hairline-soft px-4 py-3">
          <Search className="h-4 w-4 text-muted" />
          <input
            ref={inputRef}
            data-testid="command-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setIndex((i) => Math.min(i + 1, filtered.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setIndex((i) => Math.max(i - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                run(filtered[index])
              } else if (e.key === 'Escape') {
                setCommandOpen(false)
              }
            }}
            placeholder="搜索页面、工具或设置…"
            className="flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-muted-soft"
          />
          <Kbd>ESC</Kbd>
        </div>
        <div className="max-h-[420px] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="px-4 py-10 text-center text-[13px] text-muted">没有找到匹配内容</div>
          ) : (
            filtered.map((it, i) => {
              const Icon = it.icon
              return (
                <button
                  key={it.id}
                  type="button"
                  data-palette-item={it.id}
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => run(it)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left',
                    i === index ? 'bg-surface-card text-ink' : 'text-body',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} />
                  <span className="flex-1 text-[14px]">{it.label}</span>
                  <span className="text-[12px] text-muted-soft">{it.hint}</span>
                  {i === index && <ArrowUpRight className="h-3.5 w-3.5 text-muted" />}
                </button>
              )
            })
          )}
        </div>
        <div className="flex items-center gap-4 border-t border-hairline-soft px-4 py-2.5 text-[11px] text-muted-soft">
          <span className="flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd> 选择</span>
          <span className="flex items-center gap-1.5"><Kbd>↵</Kbd> 打开</span>
          <span className="ml-auto">{filtered.length} 个结果</span>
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
            onClick={() => dismissToast(t.id)}
            className="ut-fade-up pointer-events-auto flex max-w-[420px] items-center gap-2.5 rounded-lg border border-white/10 bg-surface-dark px-4 py-3 text-left text-[13px] text-on-dark shadow-lg"
          >
            <Icon className={cn('h-4 w-4 shrink-0', color)} strokeWidth={1.8} />
            <span>{t.message}</span>
          </button>
        )
      })}
    </div>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  const { route, toast, navigate } = useApp()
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

  return (
    <div className="flex h-full w-full overflow-hidden bg-canvas font-sans text-ink antialiased">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main id="ut-main" className="min-h-0 flex-1 overflow-y-auto">
          <div key={route} className="ut-fade-up mx-auto w-full max-w-[1280px] px-8 pb-16 pt-7">
            {children}
          </div>
        </main>
      </div>
      <CommandPalette />
      <ToastHost />
      <EngineSettingsDrawer />
    </div>
  )
}

export function routeFromHash(): RouteId {
  const raw = window.location.hash.replace(/^#\/?/, '')
  return isRouteId(raw) ? raw : 'dashboard'
}
