/**
 * Useful Tool — 双模桥接层（Phase 1）
 *
 * 所有前端 → 后端的调用都必须经过本文件：
 *   - 在 Tauri 桌面容器内：@tauri-apps/api 的 invoke / listen（真实后端命令、事件）
 *   - 在纯浏览器（pnpm dev / Playwright smoke）：优雅回退到同形状的内存演示数据
 *
 * 页面组件不得直接 import @tauri-apps/api —— 只有本模块可以做这件事。
 */

import { DEFAULT_APP_CONFIG, normalizeAppConfig, type AppConfig, type DashboardWidgetSpec, type TrayItemSpec } from './app-config'
import { PLUGIN_META, PLUGIN_ROUTE_KEYS } from './routes'

export type { AppConfig } from './app-config'

export interface AppSnapshot {
  version: string
  config: AppConfig
  dataDir: string
  portable: boolean
}

export interface LogEntry {
  seq: number
  timestamp: number
  level: string
  module: string
  message: string
}

export interface ComponentStatus {
  id: string
  name: string
  version: string
  description: string
  kind: 'core' | 'heavy' | string
  fileName: string
  sizeMb: number
  url: string
  installed: boolean
  path?: string | null
  sizeBytes?: number | null
  sha256?: string | null
  optional?: boolean
  license?: string | null
  requiresPlugin?: string | null
  isolatedProcess?: boolean
}

export interface PluginView {
  id: string
  name: string
  version: string
  description: string
  entry: string
  permissions: string[]
  hostApi: string[]
  enabled: boolean
  valid: boolean
  errors: string[]
  dir: string
  sidebar?: {
    label: string
    icon?: string | null
    order?: number | null
    defaultPinned?: boolean
    group?: string | null
  } | null
  allowedHosts?: string[]
  origin: 'builtin' | 'local'
  capabilityScope: 'sandbox' | 'native'
  nativeBindings: string[]
  keywords: string[]
  policyBlocked: boolean
  policyErrors: string[]
  dashboardWidgets: DashboardWidgetSpec[]
  trayItems: TrayItemSpec[]
}

export interface SidecarStatus {
  name: string
  pid?: number | null
  running: boolean
  port?: number | null
  startedAt: number
}

export interface DragDropPayload {
  paths: string[]
}

/** Tauri v2 injects __TAURI_INTERNALS__ into the WebView; a plain browser has none. */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/* -------------------------------------------------------------------------- */
/* Browser fallback: in-memory demo data (the original 41 UI smoke relies on)  */
/* -------------------------------------------------------------------------- */

let memoryConfig: AppConfig = normalizeAppConfig(DEFAULT_APP_CONFIG)
let memoryLogs: LogEntry[] = [
  { seq: 1, timestamp: Date.now(), level: 'INFO', module: 'app', message: 'Useful Tool 已就绪（浏览器演示模式）' },
]
let memorySidecars: SidecarStatus[] = [
  { name: 'mihomo', pid: 4820, running: true, port: 7890, startedAt: 1 },
  { name: 'aria2c', pid: 6632, running: true, port: 6800, startedAt: 1 },
  { name: 'openlist', pid: 7588, running: true, port: 5244, startedAt: 1 },
]

const memoryComponents = [
  ['mihomo', 'mihomo', '1.19.12', 'core', 'mihomo.exe', 18.4],
  ['aria2c', 'aria2c', '1.37.0', 'core', 'aria2c.exe', 5.2],
  ['openlist', 'OpenList', '4.1.0', 'core', 'openlist.exe', 42.6],
  ['ytdlp', 'yt-dlp', '2026.11.18', 'core', 'yt-dlp.exe', 3.1],
  ['ncmdump', 'ncmdump', '1.9.3', 'core', 'ncmdump.exe', 1.2],
  ['ffmpeg', 'ffmpeg', '7.1.1', 'heavy', 'ffmpeg.exe', 186],
  ['pandoc', 'pandoc', '3.6.4', 'heavy', 'pandoc.exe', 32],
].map(([id, name, version, kind, fileName, sizeMb]) => ({
  id: String(id),
  name: String(name),
  version: String(version),
  description: '',
  kind: String(kind),
  fileName: String(fileName),
  sizeMb: Number(sizeMb),
  url: '',
  installed: !['ffmpeg', 'pandoc'].includes(String(id)),
  path: null,
  sizeBytes: null,
  sha256: null,
}))

const memoryPlugins: PluginView[] = PLUGIN_ROUTE_KEYS.map((key) => {
  const meta = PLUGIN_META[key]
  return {
    id: meta.id,
    name: meta.name,
    version: meta.version,
    description: meta.description,
    entry: 'ui/index.html',
    permissions: meta.permissions,
    hostApi: meta.hostApi,
    enabled: true,
    valid: true,
    errors: [],
    dir: `plugins-builtin/${meta.id.split('.')[1] ?? key}`,
    sidebar: {
      label: meta.sidebarLabel,
      icon: meta.sidebarIcon,
      order: meta.order,
      defaultPinned: meta.defaultPinned,
      group: meta.group,
    },
    allowedHosts: meta.allowedHosts ?? [],
    origin: 'builtin',
    capabilityScope: meta.capabilityScope,
    nativeBindings: meta.nativeBindings ?? [],
    keywords: meta.keywords,
    policyBlocked: false,
    policyErrors: [],
    dashboardWidgets: meta.dashboardWidgets ?? [],
    trayItems: meta.trayItems ?? [],
  }
})

const mockListeners = new Map<string, Set<(payload: unknown) => void>>()

export function emitMockEvent(event: string, payload: unknown): void {
  mockListeners.get(event)?.forEach((fn) => fn(payload))
}

function mockInvoke(cmd: string, args?: Record<string, unknown>): unknown {
  switch (cmd) {
    case 'app_get_snapshot':
      return { version: '0.1.0', config: memoryConfig, dataDir: 'D:\\UsefulTool\\data', portable: false } satisfies AppSnapshot
    case 'app_set_config':
      if (args?.config) memoryConfig = normalizeAppConfig(args.config)
      return { version: '0.1.0', config: memoryConfig, dataDir: 'D:\\UsefulTool\\data', portable: false } satisfies AppSnapshot
    case 'app_reset_config':
      memoryConfig = normalizeAppConfig(DEFAULT_APP_CONFIG)
      return { version: '0.1.0', config: memoryConfig, dataDir: 'D:\\UsefulTool\\data', portable: false } satisfies AppSnapshot
    case 'app_pick_directory':
      return String(args?.defaultPath || 'D:\\UsefulTool\\components')
    case 'app_open_path':
      return true
    case 'tray_refresh':
      return null
    case 'logs_query':
      return memoryLogs
    case 'logs_clear':
      memoryLogs = []
      return null
    case 'sidecar_list':
      return memorySidecars
    case 'sidecar_stop': {
      const name = String(args?.name ?? '')
      memorySidecars = memorySidecars.map((s) => (s.name === name ? { ...s, running: false, pid: null } : s))
      return null
    }
    case 'components_list':
      return memoryComponents
    case 'components_download':
      return memoryComponents.find((c) => c.id === args?.id) ?? null
    case 'plugins_list':
      return memoryPlugins
    case 'plugin_validate_json':
      return JSON.parse(String(args?.raw ?? '{}'))
    case 'helper_actions':
      return ['memory.trim_working_set', 'memory.clean', 'net.flush_dns', 'net.reset_winsock', 'net.reset_tcpip', 'net.reset_network_adapter', 'net.reset_proxy', 'hosts.apply', 'hosts.restore', 'autostart.set_hklm', 'proxy.tun_enable', 'proxy.tun_disable']
    case 'helper_available':
      return false
    case 'helper_call':
      return { ok: true, status: 'browser-demo' }
    default:
      throw new Error(`[bridge] unknown command in browser fallback: ${cmd}`)
  }
}

/* -------------------------------------------------------------------------- */
/* Unified API                                                                */
/* -------------------------------------------------------------------------- */

export async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) return mockInvoke(cmd, args) as T
  const { invoke: tauriInvoke } = await import('@tauri-apps/api/core')
  return tauriInvoke<T>(cmd, args)
}

export async function listen<T>(eventName: string, handler: (payload: T) => void): Promise<() => void> {
  if (!isTauri()) {
    const set = mockListeners.get(eventName) ?? new Set<(payload: unknown) => void>()
    const wrapped = (payload: unknown) => handler(payload as T)
    set.add(wrapped)
    mockListeners.set(eventName, set)
    return () => set.delete(wrapped)
  }
  const { listen: tauriListen } = await import('@tauri-apps/api/event')
  return tauriListen<T>(eventName, (event) => handler(event.payload))
}

export const bridge = {
  isTauri,
  app: {
    getSnapshot: () => invoke<AppSnapshot>('app_get_snapshot'),
    setConfig: (config: AppConfig) => invoke<AppSnapshot>('app_set_config', { config }),
    resetConfig: () => invoke<AppSnapshot>('app_reset_config'),
    pickDirectory: async (defaultPath?: string): Promise<string | null> => {
      if (!isTauri()) return defaultPath || 'D:\\UsefulTool\\components'
      const picked = await invoke<string | string[] | null>('plugin:dialog|open', {
        options: {
          directory: true,
          multiple: false,
          title: '选择目录',
          ...(defaultPath ? { defaultPath } : {}),
        },
      })
      return Array.isArray(picked) ? (picked[0] ?? null) : picked
    },
    openPath: (path: string) => invoke<boolean>('app_open_path', { path }),
    refreshTray: () => invoke<void>('tray_refresh'),
  },
  logs: {
    query: (opts?: { limit?: number; module?: string; level?: string }) =>
      invoke<LogEntry[]>('logs_query', { limit: opts?.limit, module: opts?.module, level: opts?.level }),
    clear: () => invoke<void>('logs_clear'),
    subscribe: (handler: (entry: LogEntry) => void) => listen<LogEntry>('useful-tool://log', handler),
  },
  sidecars: {
    list: () => invoke<SidecarStatus[]>('sidecar_list'),
    stop: (name: string) => invoke<void>('sidecar_stop', { name }),
  },
  components: {
    list: () => invoke<ComponentStatus[]>('components_list'),
    download: (id: string) => invoke<ComponentStatus | null>('components_download', { id }),
    onProgress: (handler: (payload: unknown) => void) => listen('useful-tool://component-progress', handler),
  },
  plugins: {
    list: (root?: string) => invoke<PluginView[]>('plugins_list', { root }),
    validate: (raw: string) => invoke<unknown>('plugin_validate_json', { raw }),
  },
  helper: {
    actions: () => invoke<string[]>('helper_actions'),
    available: () => invoke<boolean>('helper_available'),
    call: (action: string, params?: unknown) => invoke<unknown>('helper_call', { action, params }),
  },
  window: {
    setZoom: async (zoomPercent: number) => {
      if (isTauri()) {
        await invoke<void>('window_set_zoom', { zoomPercent })
      } else {
        document.documentElement.style.setProperty('zoom', String(zoomPercent / 100))
      }
    },
    minimize: async () => {
      if (!isTauri()) return
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      await getCurrentWindow().minimize()
    },
    toggleMaximize: async () => {
      if (!isTauri()) return
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      await getCurrentWindow().toggleMaximize()
    },
    close: async () => {
      if (!isTauri()) return
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      await getCurrentWindow().close()
    },
    startDragging: async () => {
      if (!isTauri()) return
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      await getCurrentWindow().startDragging()
    },
  },
  /** Tauri v2 `onDragDropEvent` — works because the main process is a normal user (no UIPI). */
  onDragDrop: async (handler: (payload: DragDropPayload) => void): Promise<() => void> => {
    if (!isTauri()) return () => undefined
    const { getCurrentWebview } = await import('@tauri-apps/api/webview')
    return getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === 'drop') handler({ paths: event.payload.paths })
    })
  },
}

export default bridge
