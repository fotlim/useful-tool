import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isRouteId, type RouteId } from './routes'

export type ThemeSetting = 'light' | 'dark' | 'system'
export type ToastKind = 'success' | 'info' | 'warning' | 'error'
export const DEFAULT_GREETING = '你好，欢迎回来。'

export interface ToastItem {
  id: number
  message: string
  kind: ToastKind
}

interface AppContextValue {
  route: RouteId
  navigate: (route: RouteId) => void
  theme: ThemeSetting
  resolvedTheme: 'light' | 'dark'
  setTheme: (theme: ThemeSetting) => void
  greeting: string
  setGreeting: (greeting: string) => void
  toast: (message: string, kind?: ToastKind) => void
  toasts: ToastItem[]
  dismissToast: (id: number) => void
  commandOpen: boolean
  setCommandOpen: (open: boolean) => void
}

const AppContext = createContext<AppContextValue | null>(null)

function readTheme(): ThemeSetting {
  try {
    const raw = localStorage.getItem('ut-theme')
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch {
    /* localStorage unavailable */
  }
  return 'light'
}

function readRoute(): RouteId {
  const raw = window.location.hash.replace(/^#\/?/, '')
  if (raw && isRouteId(raw)) return raw
  return 'dashboard'
}

function readGreeting(): string {
  try {
    return localStorage.getItem('ut-greeting') ?? DEFAULT_GREETING
  } catch {
    return DEFAULT_GREETING
  }
}

function getSystemPrefersDark(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [route, setRouteState] = useState<RouteId>(readRoute)
  const [theme, setThemeState] = useState<ThemeSetting>(readTheme)
  const [greeting, setGreetingState] = useState<string>(readGreeting)
  const [systemDark, setSystemDark] = useState(getSystemPrefersDark)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [commandOpen, setCommandOpen] = useState(false)
  const idRef = useRef(0)
  const timersRef = useRef<number[]>([])

  const resolvedTheme: 'light' | 'dark' = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme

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
    const onHash = () => setRouteState(readRoute())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    return () => {
      for (const t of timersRef.current) window.clearTimeout(t)
    }
  }, [])

  const navigate = useCallback((next: RouteId) => {
    setRouteState(next)
    if (window.location.hash !== `#/${next}`) {
      window.location.hash = `/${next}`
    }
  }, [])

  const setTheme = useCallback((next: ThemeSetting) => {
    setThemeState(next)
    try {
      localStorage.setItem('ut-theme', next)
    } catch {
      /* ignore */
    }
  }, [])

  const setGreeting = useCallback((next: string) => {
    setGreetingState(next)
    try {
      localStorage.setItem('ut-greeting', next)
    } catch {
      /* ignore */
    }
  }, [])

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const toast = useCallback((message: string, kind: ToastKind = 'success') => {
    const id = ++idRef.current
    setToasts((prev) => [...prev.slice(-3), { id, message, kind }])
    const timer = window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 2800)
    timersRef.current.push(timer)
  }, [])

  const value = useMemo<AppContextValue>(
    () => ({
      route,
      navigate,
      theme,
      resolvedTheme,
      setTheme,
      greeting,
      setGreeting,
      toast,
      toasts,
      dismissToast,
      commandOpen,
      setCommandOpen,
    }),
    [route, navigate, theme, resolvedTheme, setTheme, greeting, setGreeting, toast, toasts, dismissToast, commandOpen],
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used inside AppProvider')
  return ctx
}
