import {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import {
  isLocalPluginRoute,
  isPluginRoute,
  isRouteId,
  PLUGIN_META,
  type AppRoute,
} from './routes'
import {
  DEFAULT_GREETING as CONFIG_DEFAULT_GREETING,
  ZOOM_LEVELS,
  normalizeAppConfig,
  type AppConfig,
  type EngineId,
  type PluginState,
  type ZoomPercent,
} from './app-config'
import { bridge, isTauri, type PluginView } from './bridge'
import { isPluginBlocked, pluginPolicyViolation } from './plugin-policy'

export type ThemeSetting = 'light' | 'dark' | 'system'
export type ToastKind = 'success' | 'info' | 'warning' | 'error'
export type EngineSettingsTab = 'basic' | 'advanced'
export const DEFAULT_GREETING = '你好，欢迎回来。'

const CONFIG_STORAGE_KEY = 'ut-config-v1'
const ZOOM_STORAGE_KEY = 'ut-zoom'

export interface ToastItem {
  id: number
  message: string
  kind: ToastKind
}

export interface PluginToastInput {
  message: string
  level?: ToastKind
  durationMs?: number
}

export interface EngineDrawerState {
  engine: EngineId
  tab: EngineSettingsTab
}

type ConfigUpdater = Partial<AppConfig> | ((prev: AppConfig) => AppConfig)

interface AppContextValue {
  route: AppRoute
  navigate: (route: AppRoute) => void
  /** Phase 2D-1：运行时扫描到的全部插件（含本地外部插件）。 */
  pluginViews: PluginView[]
  refreshPluginViews: () => Promise<PluginView[]>
  refreshConfig: () => Promise<void>
  theme: ThemeSetting
  resolvedTheme: 'light' | 'dark'
  setTheme: (theme: ThemeSetting) => void
  greeting: string
  setGreeting: (greeting: string) => void
  /** Phase 1.5：统一 AppConfig，所有页面共享同一份持久化设置。 */
  config: AppConfig
  updateConfig: (updater: ConfigUpdater) => void
  setPluginState: (pluginId: string, patch: Partial<PluginState>) => void
  setZoomPercent: (zoom: ZoomPercent) => void
  engineDrawer: EngineDrawerState | null
  openEngineSettings: (engine: EngineId, tab?: EngineSettingsTab) => void
  closeEngineSettings: () => void
  setEngineDrawerTab: (tab: EngineSettingsTab) => void
  toast: (message: string, kind?: ToastKind, durationMs?: number) => void
  pluginToast: (pluginId: string, input: string | PluginToastInput) => void
  toasts: ToastItem[]
  dismissToast: (id: number) => void
  commandOpen: boolean
  setCommandOpen: (open: boolean) => void
}

const AppContext = createContext<AppContextValue | null>(null)

/* --------------------------------------------------------------------------
   轻量路由 pending 状态：刻意放在 Context 之外，避免 pending 翻转触发整棵
   context 消费者重渲染；只有 AppShell 通过 useRouting() 订阅（aria-busy /
   data-routing 指示），页面渲染本身不受阻塞。
   -------------------------------------------------------------------------- */
let routingPending = false
const routingListeners = new Set<() => void>()

function publishRoutingPending(next: boolean) {
  if (routingPending === next) return
  routingPending = next
  for (const listener of routingListeners) listener()
}

function subscribeRouting(listener: () => void) {
  routingListeners.add(listener)
  return () => {
    routingListeners.delete(listener)
  }
}

function getRoutingSnapshot() {
  return routingPending
}

export function useRouting(): boolean {
  return useSyncExternalStore(subscribeRouting, getRoutingSnapshot, getRoutingSnapshot)
}

function readCachedConfig(): AppConfig {
  let raw: unknown = null
  try {
    const stored = localStorage.getItem(CONFIG_STORAGE_KEY)
    if (stored) raw = JSON.parse(stored)
  } catch {
    raw = null
  }
  const config = normalizeAppConfig(raw)
  try {
    const theme = localStorage.getItem('ut-theme')
    if (theme === 'light' || theme === 'dark' || theme === 'system') config.theme = theme
    const greeting = localStorage.getItem('ut-greeting')
    config.greeting = greeting ?? CONFIG_DEFAULT_GREETING
    const zoom = Number(localStorage.getItem(ZOOM_STORAGE_KEY))
    if ((ZOOM_LEVELS as readonly number[]).includes(zoom)) config.zoomPercent = zoom as ZoomPercent
  } catch {
    /* localStorage unavailable */
  }
  return config
}

function readRoute(): AppRoute {
  const raw = window.location.hash.replace(/^#\/?/, '')
  if (raw && isRouteId(raw)) return raw
  if (raw && isLocalPluginRoute(raw)) return raw
  return 'dashboard'
}

function getSystemPrefersDark(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [route, setRouteState] = useState<AppRoute>(readRoute)
  const [pluginViews, setPluginViews] = useState<PluginView[]>([])
  const [config, setConfigState] = useState<AppConfig>(readCachedConfig)
  const [hydrated, setHydrated] = useState(() => !isTauri())
  const [systemDark, setSystemDark] = useState(getSystemPrefersDark)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [commandOpen, setCommandOpen] = useState(false)
  const [engineDrawer, setEngineDrawer] = useState<EngineDrawerState | null>(null)
  const pluginToastTimesRef = useRef<Map<string, number>>(new Map())
  const idRef = useRef(0)
  const timersRef = useRef<number[]>([])
  const routeRef = useRef(route)
  const pendingRouteRef = useRef<AppRoute | null>(null)
  const routingTimerRef = useRef<number | undefined>(undefined)

  const clearRoutingPending = useCallback(() => {
    if (routingTimerRef.current !== undefined) {
      window.clearTimeout(routingTimerRef.current)
      routingTimerRef.current = undefined
    }
    publishRoutingPending(false)
  }, [])

  const markRoutingPending = useCallback(() => {
    if (routingTimerRef.current !== undefined) window.clearTimeout(routingTimerRef.current)
    // 兜底：万一 transition 被异常中断，1.2s 后自动收敛，不让壳层一直处于 busy。
    routingTimerRef.current = window.setTimeout(() => {
      routingTimerRef.current = undefined
      publishRoutingPending(false)
    }, 1200)
    publishRoutingPending(true)
  }, [])

  /**
   * 所有路由状态更新统一走 startTransition：快速连点菜单时，上一屏未完成的
   * 页面重渲染会被 React 打断/丢弃，只提交最后一次，侧栏与顶栏保持稳定。
   */
  const applyRoute = useCallback(
    (next: AppRoute) => {
      pendingRouteRef.current = next
      if (next === routeRef.current) clearRoutingPending()
      else markRoutingPending()
      startTransition(() => {
        setRouteState(next)
      })
    },
    [clearRoutingPending, markRoutingPending],
  )

  const theme = config.theme
  const resolvedTheme: 'light' | 'dark' = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const toast = useCallback((message: string, kind: ToastKind = 'success', durationMs = 2800) => {
    const id = ++idRef.current
    setToasts((prev) => [...prev.slice(-3), { id, message, kind }])
    const timer = window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, Math.min(Math.max(durationMs, 800), 12000))
    timersRef.current.push(timer)
  }, [])

  /**
   * Phase 2D-1.2：所有外部插件 ui.toast 与 tray.notify 的统一入口。
   * 同插件、同 level、同文案在 800ms 内只允许一条，避免 "系统通知 + 应用内
   * Toast" 或插件自身重复调用造成叠层。
   */
  const pluginToast = useCallback(
    (pluginId: string, input: string | PluginToastInput) => {
      if (input === null || input === undefined) return
      const normalized = typeof input === 'string' ? { message: input } : input
      const message = String(normalized.message ?? '').trim()
      if (!message) return
      const level: ToastKind = normalized.level && ['info', 'success', 'warning', 'error'].includes(normalized.level)
        ? normalized.level
        : 'info'
      const key = `${pluginId}|${level}|${message}`
      const now = Date.now()
      const last = pluginToastTimesRef.current.get(key) ?? 0
      if (now - last < 800) return
      pluginToastTimesRef.current.set(key, now)
      if (pluginToastTimesRef.current.size > 120) pluginToastTimesRef.current.clear()
      toast(message, level, normalized.durationMs)
    },
    [toast],
  )

  const updateConfig = useCallback((updater: ConfigUpdater) => {
    setConfigState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : { ...prev, ...updater }
      return normalizeAppConfig(next)
    })
  }, [])

  const setTheme = useCallback(
    (next: ThemeSetting) => {
      updateConfig((prev) => ({ ...prev, theme: next }))
      try {
        localStorage.setItem('ut-theme', next)
      } catch {
        /* ignore */
      }
    },
    [updateConfig],
  )

  const setGreeting = useCallback(
    (next: string) => {
      updateConfig((prev) => ({ ...prev, greeting: next }))
      try {
        localStorage.setItem('ut-greeting', next)
      } catch {
        /* ignore */
      }
    },
    [updateConfig],
  )

  const setPluginState = useCallback(
    (pluginId: string, patch: Partial<PluginState>) => {
      updateConfig((prev) => {
        const cur = prev.pluginStates[pluginId] ?? { enabled: true, pinned: false }
        return {
          ...prev,
          pluginStates: { ...prev.pluginStates, [pluginId]: { ...cur, ...patch } },
        }
      })
    },
    [updateConfig],
  )

  const refreshPluginViews = useCallback(async () => {
    const views = await bridge.plugins.list()
    setPluginViews(views)
    return views
  }, [])

  const refreshConfig = useCallback(async () => {
    const snapshot = await bridge.app.getSnapshot()
    setConfigState(normalizeAppConfig(snapshot.config))
  }, [])

  const setZoomPercent = useCallback(
    (next: ZoomPercent) => {
      updateConfig((prev) => ({ ...prev, zoomPercent: next }))
      try {
        localStorage.setItem(ZOOM_STORAGE_KEY, String(next))
      } catch {
        /* ignore */
      }
      toast(`界面缩放：${next}%`, 'info')
    },
    [toast, updateConfig],
  )

  const openEngineSettings = useCallback((engine: EngineId, tab: EngineSettingsTab = 'basic') => {
    setEngineDrawer({ engine, tab })
  }, [])

  const closeEngineSettings = useCallback(() => setEngineDrawer(null), [])
  const setEngineDrawerTab = useCallback((tab: EngineSettingsTab) => {
    setEngineDrawer((prev) => (prev ? { ...prev, tab } : prev))
  }, [])

  /* ---- Tauri desktop: config.json is the source of truth; web: localStorage ---- */
  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    void bridge.app
      .getSnapshot()
      .then((snapshot) => {
        if (cancelled) return
        setConfigState(normalizeAppConfig(snapshot.config))
        setHydrated(true)
      })
      .catch(() => {
        if (!cancelled) setHydrated(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config))
      localStorage.setItem('ut-theme', config.theme)
      localStorage.setItem('ut-greeting', config.greeting)
      localStorage.setItem(ZOOM_STORAGE_KEY, String(config.zoomPercent))
    } catch {
      /* localStorage unavailable */
    }
  }, [config])

  const saveTimer = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!isTauri() || !hydrated) return
    if (saveTimer.current) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      void bridge.app.setConfig(config).catch(() => undefined)
    }, 180)
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current)
    }
  }, [config, hydrated])

  /* ---- Phase 1.8：插件启停 / 信任策略 / trayMenu 配置变化时同步重建系统托盘 ----
   * 用序列化签名做依赖：config 其它字段（如问候语逐字输入）变化时不重复 refreshTray。 */
  const trayRefreshSignature = useMemo(
    () => JSON.stringify([config.pluginStates, config.pluginTrustMode, config.trayMenu]),
    [config.pluginStates, config.pluginTrustMode, config.trayMenu],
  )
  useEffect(() => {
    if (!isTauri() || !hydrated) return
    void bridge.app.refreshTray().catch(() => undefined)
  }, [hydrated, trayRefreshSignature])

  /* ---- Apply zoom: native WebView2 zoom in Tauri, root CSS zoom in browser ---- */
  useEffect(() => {
    if (!hydrated) return
    void bridge.window.setZoom(config.zoomPercent).catch(() => undefined)
  }, [config.zoomPercent, hydrated])

  /* ---- Desktop standard zoom shortcuts: Ctrl + = / Ctrl + - / Ctrl + 0 ---- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const key = e.key.toLowerCase()
      const isPlus = key === '=' || key === '+' || e.code === 'Equal'
      const isMinus = key === '-' || key === '_' || e.code === 'Minus'
      const isReset = key === '0' || e.code === 'Digit0' || e.code === 'Numpad0'
      if (!isPlus && !isMinus && !isReset) return
      e.preventDefault()
      if (isReset) {
        setZoomPercent(100)
        return
      }
      const currentIndex = (ZOOM_LEVELS as readonly number[]).indexOf(config.zoomPercent)
      const nextIndex = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, currentIndex + (isPlus ? 1 : -1)))
      setZoomPercent(ZOOM_LEVELS[nextIndex])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [config.zoomPercent, setZoomPercent])

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme
    document.documentElement.style.colorScheme = resolvedTheme
  }, [resolvedTheme])

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    const onHash = () => {
      applyRoute(readRoute())
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [applyRoute])

  useEffect(() => {
    routeRef.current = route
    if (pendingRouteRef.current === route) {
      pendingRouteRef.current = null
      clearRoutingPending()
    }
  }, [route, clearRoutingPending])

  useEffect(() => {
    return () => {
      for (const t of timersRef.current) window.clearTimeout(t)
      if (routingTimerRef.current !== undefined) window.clearTimeout(routingTimerRef.current)
      publishRoutingPending(false)
    }
  }, [])

  const navigate = useCallback(
    (next: AppRoute) => {
      applyRoute(next)
      if (window.location.hash !== `#/${next}`) {
        window.location.hash = `/${next}`
      }
    },
    [applyRoute],
  )

  useEffect(() => {
    let disposed = false
    const refresh = () => {
      void refreshPluginViews().catch(() => undefined)
    }
    refresh()
    const onLocalChange = () => refresh()
    window.addEventListener('ut-plugins-changed', onLocalChange)
    let stop: (() => void) | undefined
    if (isTauri()) {
      void bridge.plugins
        .onChanged(() => refresh())
        .then((off) => {
          if (disposed) off()
          else stop = off
        })
        .catch(() => undefined)
    }
    return () => {
      disposed = true
      stop?.()
      window.removeEventListener('ut-plugins-changed', onLocalChange)
    }
  }, [refreshPluginViews])

  /* ---- Phase 1.6：被禁用或被严格策略拦截的插件页自动安全返回插件中心 ---- */
  useEffect(() => {
    if (!isPluginRoute(route)) return
    const meta = PLUGIN_META[route]
    const state = config.pluginStates[meta.id] ?? { enabled: true, pinned: true }
    const blocked = isPluginBlocked(
      { origin: 'builtin', capabilityScope: meta.capabilityScope, nativeBindings: meta.nativeBindings },
      config.pluginTrustMode,
    )
    if (!state.enabled) {
      toast(`「${meta.name}」插件已禁用，已返回插件中心`, 'info')
      navigate('plugins')
    } else if (blocked) {
      const reason = pluginPolicyViolation(
        { origin: 'builtin', capabilityScope: meta.capabilityScope, nativeBindings: meta.nativeBindings },
        config.pluginTrustMode,
      )
      toast(reason ?? '插件被策略拦截，已返回插件中心', 'warning')
      navigate('plugins')
    }
  }, [route, config.pluginStates, config.pluginTrustMode, navigate, toast])

  const value = useMemo<AppContextValue>(
    () => ({
      route,
      navigate,
      pluginViews,
      refreshPluginViews,
      refreshConfig,
      theme,
      resolvedTheme,
      setTheme,
      greeting: config.greeting,
      setGreeting,
      config,
      updateConfig,
      setPluginState,
      setZoomPercent,
      engineDrawer,
      openEngineSettings,
      closeEngineSettings,
      setEngineDrawerTab,
      toast,
      pluginToast,
      toasts,
      dismissToast,
      commandOpen,
      setCommandOpen,
    }),
    [
      route,
      navigate,
      pluginViews,
      refreshPluginViews,
      refreshConfig,
      theme,
      resolvedTheme,
      setTheme,
      config,
      setGreeting,
      updateConfig,
      setPluginState,
      setZoomPercent,
      engineDrawer,
      openEngineSettings,
      closeEngineSettings,
      setEngineDrawerTab,
      toast,
      pluginToast,
      toasts,
      dismissToast,
      commandOpen,
    ],
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used inside AppProvider')
  return ctx
}
