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

/* -------------------------------------------------------------------------- */
/* Phase 2A — 系统维护与网络底座                                               */
/* -------------------------------------------------------------------------- */

export interface MemoryTelemetry {
  totalMb: number
  usedMb: number
  availableMb: number
  usagePercent: number
  systemCacheMb: number
  standbyEstimateMb: number
  modifiedMb: number
  processCount: number
  timestampMs: number
  source: string
  /** Rust 端同值别名与扩展遥测（可选，不参与主契约）。 */
  cacheMb?: number
  standbyMb?: number
  commitMb?: number
  commitLimitMb?: number
  handleCount?: number
  threadCount?: number
  pageSizeBytes?: number
}

export interface MemoryAreaResult {
  area: string
  ok: boolean
  message: string
}

export interface MemoryCleanResult {
  success: boolean
  freedMb: number
  before: MemoryTelemetry
  after: MemoryTelemetry
  areas: MemoryAreaResult[]
  timestampMs: number
  message?: string
  status?: string
  elapsedMs?: number
  areasStatus?: unknown
}

export interface MemoryHistoryEntry {
  timestampMs: number
  percent: number
  freedMb: number
  areas: string[]
  status: string
}

export interface CampusCredentialInfo {
  hasCredentials: boolean
  accountMasked: string
}

export interface CampusAuthStatus {
  state: string
  accountMasked: string
  hasCredentials: boolean
  lastCheckedMs: number
  lastLoginMs: number
  latencyMs: number
  retryCount: number
  nextRetryMs: number
  message: string
}

export interface CampusTemplatePair {
  name: string
  value: string
}

export interface CampusSuccessRule {
  kind: string
  value: string
  jsonPath?: string
}

export interface CampusAuthTemplate {
  id: string
  name: string
  url: string
  method: string
  encoding: string
  headers: CampusTemplatePair[]
  query: CampusTemplatePair[]
  form: CampusTemplatePair[]
  successRules: CampusSuccessRule[]
}

export interface StartupItem {
  id: string
  name: string
  command: string
  source: string
  enabled: boolean
  location: string
  filePath?: string | null
  fileExists: boolean
  riskLevel: string
  riskReasons: string[]
  publisher?: string | null
}

export interface StartupSummary {
  total: number
  enabled: number
  risky: number
}

export interface PortEntry {
  protocol: string
  localAddress: string
  localPort: number
  remoteAddress?: string | null
  state: string
  pid: number
  processName: string
  processPath?: string | null
  isOwnApp: boolean
  isSidecar: boolean
  isSystemCritical: boolean
}

export interface NetworkRepairStep {
  id: string
  name: string
  status: string
  message: string
  requiresRestart: boolean
  output?: unknown
}

export interface HostsProfile {
  id: string
  name: string
  content: string
  enabled: boolean
}

export interface HostsApplyResult {
  success: boolean
  backup?: string | null
  path?: string
  bytes?: number
  message?: string
  /** Rust `hosts_profiles_*` 命令的原生字段（可选，bridge 已归一为主契约字段）。 */
  ok?: boolean
  backupPath?: string | null
  recordCount?: number
  output?: unknown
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

/* -------------------------------------------------------------------------- */
/* Phase 2A browser-demo fixtures (memory / campus auth / startup / network)  */
/* -------------------------------------------------------------------------- */

const BROWSER_DEMO_SOURCE = 'browser-demo'

function makeMemoryTelemetry(overrides: Partial<MemoryTelemetry> = {}): MemoryTelemetry {
  return {
    totalMb: 31900,
    usedMb: 11800,
    availableMb: 20100,
    usagePercent: 37,
    systemCacheMb: 2400,
    standbyEstimateMb: 1800,
    modifiedMb: 400,
    processCount: 142,
    timestampMs: Date.now(),
    source: BROWSER_DEMO_SOURCE,
    ...overrides,
  }
}

const MEMORY_AREA_MESSAGES: Record<string, string> = {
  working_set: '已回收进程闲置工作集 1.4 GB',
  system_file_cache: '已清理系统文件缓存 0.7 GB',
  standby_list: '已清空待机列表 0.3 GB',
  low_priority_standby_list: '已清理低优先级待机列表',
  modified_page_list: '已处理修改页列表',
}

const memoryHistory: MemoryHistoryEntry[] = []

const CAMPUS_DEFAULT_ACCOUNT_MASKED = '138******89'

function maskCampusAccount(account: string): string {
  const chars = Array.from(account.trim())
  if (chars.length <= 4) return '*'.repeat(chars.length)
  return `${chars.slice(0, 3).join('')}${'*'.repeat(chars.length - 5)}${chars.slice(-2).join('')}`
}

let campusCredentialInfo: CampusCredentialInfo = {
  hasCredentials: true,
  accountMasked: CAMPUS_DEFAULT_ACCOUNT_MASKED,
}

let campusAuthStatus: CampusAuthStatus = {
  state: 'online',
  accountMasked: CAMPUS_DEFAULT_ACCOUNT_MASKED,
  hasCredentials: true,
  lastCheckedMs: Date.now(),
  lastLoginMs: Date.now() - 60_000,
  latencyMs: 28,
  retryCount: 0,
  nextRetryMs: 0,
  message: '已认证 · 在线',
}

function makeDefaultCampusAuthTemplate(): CampusAuthTemplate {
  return {
    id: 'default',
    name: '默认 Dr.COM 模板',
    url: 'http://10.0.0.1/drcom/login',
    method: 'POST',
    encoding: 'utf-8',
    headers: [],
    query: [],
    form: [],
    successRules: [{ kind: 'keyword', value: 'success' }],
  }
}

let campusAuthTemplate: CampusAuthTemplate = makeDefaultCampusAuthTemplate()

function cloneCampusAuthTemplate(template: CampusAuthTemplate): CampusAuthTemplate {
  return JSON.parse(JSON.stringify(template)) as CampusAuthTemplate
}

let startupItems: StartupItem[] = [
  {
    id: 'chrome',
    name: 'Chrome',
    command: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --restore-last-session',
    source: 'hkcu_run',
    enabled: true,
    location: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    filePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    fileExists: true,
    riskLevel: 'none',
    riskReasons: [],
    publisher: 'Google LLC',
  },
  {
    id: 'edge',
    name: 'Edge',
    command: '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --no-startup-window',
    source: 'hklm_run',
    enabled: true,
    location: 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    filePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    fileExists: true,
    riskLevel: 'none',
    riskReasons: [],
    publisher: 'Microsoft Corporation',
  },
  {
    id: 'wechat',
    name: 'WeChat',
    command: '"C:\\Program Files\\Tencent\\WeChat\\WeChat.exe" --startup',
    source: 'hkcu_run',
    enabled: true,
    location: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    filePath: 'C:\\Program Files\\Tencent\\WeChat\\WeChat.exe',
    fileExists: true,
    riskLevel: 'none',
    riskReasons: [],
    publisher: 'Tencent',
  },
  {
    id: 'qq',
    name: 'QQ',
    command: '"C:\\Users\\LinOcean\\Downloads\\QQ.exe" --startup',
    source: 'startup_user',
    enabled: true,
    location: 'C:\\Users\\LinOcean\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
    filePath: 'C:\\Users\\LinOcean\\Downloads\\QQ.exe',
    fileExists: true,
    riskLevel: 'warning',
    riskReasons: ['路径位于下载目录'],
    publisher: 'Tencent',
  },
  {
    id: 'steam',
    name: 'Steam',
    command: '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent',
    source: 'hklm_run',
    enabled: false,
    location: 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    filePath: 'C:\\Program Files (x86)\\Steam\\steam.exe',
    fileExists: false,
    riskLevel: 'danger',
    riskReasons: ['文件不存在'],
    publisher: 'Valve Corporation',
  },
  {
    id: 'onedrive',
    name: 'OneDrive',
    command: '"C:\\Users\\LinOcean\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe" /background',
    source: 'hkcu_run',
    enabled: true,
    location: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    filePath: 'C:\\Users\\LinOcean\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe',
    fileExists: true,
    riskLevel: 'none',
    riskReasons: [],
    publisher: 'Microsoft Corporation',
  },
  {
    id: 'securityhealth',
    name: 'SecurityHealth',
    command: 'C:\\Windows\\System32\\SecurityHealthSystray.exe',
    source: 'hklm_run',
    enabled: true,
    location: 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    filePath: 'C:\\Windows\\System32\\SecurityHealthSystray.exe',
    fileExists: true,
    riskLevel: 'none',
    riskReasons: [],
    publisher: 'Microsoft Corporation',
  },
  {
    id: 'usefultool',
    name: 'UsefulTool',
    command: '"C:\\Users\\LinOcean\\AppData\\Local\\Programs\\UsefulTool\\useful-tool.exe" --silent',
    source: 'hkcu_run',
    enabled: false,
    location: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    filePath: 'C:\\Users\\LinOcean\\AppData\\Local\\Programs\\UsefulTool\\useful-tool.exe',
    fileExists: true,
    riskLevel: 'none',
    riskReasons: [],
    publisher: 'Useful Tool',
  },
]

let startupOwnAutostart = false

function cloneStartupItems(): StartupItem[] {
  return startupItems.map((item) => ({ ...item, riskReasons: [...item.riskReasons] }))
}

let networkPorts: PortEntry[] = [
  { protocol: 'tcp', localAddress: '127.0.0.1', localPort: 7890, remoteAddress: null, state: 'LISTEN', pid: 4820, processName: 'mihomo', processPath: 'C:\\UsefulTool\\bin\\mihomo.exe', isOwnApp: false, isSidecar: true, isSystemCritical: false },
  { protocol: 'tcp', localAddress: '127.0.0.1', localPort: 9090, remoteAddress: null, state: 'LISTEN', pid: 4820, processName: 'mihomo', processPath: 'C:\\UsefulTool\\bin\\mihomo.exe', isOwnApp: false, isSidecar: true, isSystemCritical: false },
  { protocol: 'tcp', localAddress: '127.0.0.1', localPort: 6800, remoteAddress: null, state: 'LISTEN', pid: 6632, processName: 'aria2c', processPath: 'C:\\UsefulTool\\bin\\aria2c.exe', isOwnApp: false, isSidecar: true, isSystemCritical: false },
  { protocol: 'tcp', localAddress: '127.0.0.1', localPort: 5244, remoteAddress: null, state: 'LISTEN', pid: 7588, processName: 'openlist', processPath: 'C:\\UsefulTool\\bin\\openlist.exe', isOwnApp: false, isSidecar: true, isSystemCritical: false },
  { protocol: 'tcp', localAddress: '0.0.0.0', localPort: 8080, remoteAddress: null, state: 'LISTEN', pid: 12036, processName: 'chrome.exe', processPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', isOwnApp: false, isSidecar: false, isSystemCritical: false },
  { protocol: 'tcp', localAddress: '0.0.0.0', localPort: 445, remoteAddress: null, state: 'LISTEN', pid: 4, processName: 'System', processPath: null, isOwnApp: false, isSidecar: false, isSystemCritical: true },
  { protocol: 'tcp', localAddress: '::', localPort: 135, remoteAddress: null, state: 'LISTEN', pid: 880, processName: 'svchost.exe', processPath: 'C:\\Windows\\System32\\svchost.exe', isOwnApp: false, isSidecar: false, isSystemCritical: true },
  { protocol: 'udp', localAddress: '0.0.0.0', localPort: 5353, remoteAddress: null, state: 'LISTEN', pid: 1680, processName: 'svchost.exe', processPath: 'C:\\Windows\\System32\\svchost.exe', isOwnApp: false, isSidecar: false, isSystemCritical: false },
  { protocol: 'udp', localAddress: '0.0.0.0', localPort: 5355, remoteAddress: null, state: 'LISTEN', pid: 1680, processName: 'svchost.exe', processPath: 'C:\\Windows\\System32\\svchost.exe', isOwnApp: false, isSidecar: false, isSystemCritical: false },
  { protocol: 'tcp', localAddress: '127.0.0.1', localPort: 17890, remoteAddress: null, state: 'LISTEN', pid: 1236, processName: 'useful-tool.exe', processPath: 'C:\\Users\\LinOcean\\AppData\\Local\\Programs\\UsefulTool\\useful-tool.exe', isOwnApp: true, isSidecar: false, isSystemCritical: false },
  { protocol: 'tcp', localAddress: '127.0.0.1', localPort: 5173, remoteAddress: null, state: 'LISTEN', pid: 22140, processName: 'node.exe', processPath: 'C:\\Program Files\\nodejs\\node.exe', isOwnApp: false, isSidecar: false, isSystemCritical: false },
  { protocol: 'tcp', localAddress: '127.0.0.1', localPort: 52734, remoteAddress: '142.250.72.14', state: 'ESTABLISHED', pid: 12036, processName: 'chrome.exe', processPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', isOwnApp: false, isSidecar: false, isSystemCritical: false },
]

const NETWORK_REPAIR_META: Record<string, { name: string; requiresRestart: boolean; command: string }> = {
  dns: { name: '刷新 DNS 缓存', requiresRestart: false, command: 'ipconfig /flushdns' },
  winsock: { name: '重置 Winsock 目录', requiresRestart: true, command: 'netsh winsock reset' },
  tcpip: { name: '重置 TCP/IP 协议栈', requiresRestart: true, command: 'netsh int ip reset' },
  arp: { name: '清理 ARP 缓存', requiresRestart: false, command: 'arp -d *' },
  winhttp: { name: '清理残留系统代理配置', requiresRestart: false, command: 'netsh winhttp reset proxy' },
  adapter: { name: '重置网络适配器', requiresRestart: true, command: 'Restart-NetAdapter -Name "以太网"' },
}

let hostsProfiles: HostsProfile[] = [
  {
    id: 'default',
    name: '默认方案',
    content: '# Useful Tool hosts · 默认方案\n127.0.0.1 localhost\n::1 localhost',
    enabled: true,
  },
  {
    id: 'campus',
    name: '校园网',
    content: '# 校园网\n10.0.0.1 portal.campus.edu\n172.16.0.1 library.campus.edu',
    enabled: false,
  },
]

const networkSystemHosts = [
  '# Copyright (c) 1993-2009 Microsoft Corp.',
  '#',
  '# This is a sample HOSTS file used by Microsoft TCP/IP for Windows.',
  '#',
  '127.0.0.1 localhost',
  '::1 localhost',
].join('\r\n')

/** Rust `memory_clean_now` returns `status` + `areas: string[]`; normalize to the TS contract. */
function normalizeMemoryCleanResult(raw: unknown): MemoryCleanResult {
  const value = (raw ?? {}) as Record<string, unknown>
  const rawAreas = Array.isArray(value.areas) ? value.areas : []
  const areas: MemoryAreaResult[] = rawAreas.map((entry) => {
    if (typeof entry === 'string') {
      return { area: entry, ok: true, message: MEMORY_AREA_MESSAGES[entry] ?? `已处理 ${entry}` }
    }
    const item = entry as Record<string, unknown>
    return { area: String(item.area ?? item.id ?? ''), ok: Boolean(item.ok ?? true), message: String(item.message ?? '') }
  })
  const success = typeof value.success === 'boolean' ? value.success : value.status === 'success' || value.status === undefined
  return {
    success,
    freedMb: Number(value.freedMb ?? 0),
    before: value.before as MemoryTelemetry,
    after: value.after as MemoryTelemetry,
    areas,
    timestampMs: Number(value.timestampMs ?? Date.now()),
    message: typeof value.message === 'string' ? value.message : undefined,
    status: typeof value.status === 'string' ? value.status : undefined,
    elapsedMs: typeof value.elapsedMs === 'number' ? value.elapsedMs : undefined,
    areasStatus: value.areasStatus,
  }
}

/** Rust `hosts_profiles_apply|restore` returns `{ok,message,backupPath,recordCount,output}`. */
function normalizeHostsApplyResult(raw: unknown): HostsApplyResult {
  const value = (raw ?? {}) as Record<string, unknown>
  if (typeof value.success === 'boolean') return value as unknown as HostsApplyResult
  const backupPath = typeof value.backupPath === 'string' ? value.backupPath : null
  return {
    success: Boolean(value.ok),
    backup: backupPath,
    message: typeof value.message === 'string' ? value.message : undefined,
    recordCount: typeof value.recordCount === 'number' ? value.recordCount : undefined,
    output: value.output,
    ok: Boolean(value.ok),
    backupPath,
  }
}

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
    return ['memory.trim_working_set', 'memory.clean', 'net.flush_dns', 'net.reset_winsock', 'net.reset_tcpip', 'net.clear_arp', 'net.reset_network_adapter', 'net.reset_proxy', 'hosts.apply', 'hosts.restore', 'autostart.set_hklm', 'proxy.tun_enable', 'proxy.tun_disable']
    case 'helper_available':
      return false
    case 'helper_call':
      return { ok: true, status: 'browser-demo' }
    case 'memory_get_telemetry':
      return makeMemoryTelemetry()
    case 'memory_clean_now': {
      const before = makeMemoryTelemetry()
      const areas = Array.isArray(args?.areas)
        ? (args.areas as unknown[]).map(String)
        : [...memoryConfig.memoryClean.areas]
      const after = makeMemoryTelemetry({
        usedMb: 9400,
        availableMb: 22500,
        usagePercent: 29.5,
        systemCacheMb: 1700,
        standbyEstimateMb: 1500,
        modifiedMb: 100,
      })
      const areaResults: MemoryAreaResult[] = areas.map((area) => ({
        area,
        ok: true,
        message: MEMORY_AREA_MESSAGES[area] ?? `已处理 ${area}`,
      }))
      return {
        success: true,
        freedMb: before.usedMb - after.usedMb,
        before,
        after,
        areas: areaResults,
        timestampMs: Date.now(),
        message: '内存清理完成',
        status: 'success',
        elapsedMs: 1200,
        areasStatus: areaResults,
      } satisfies MemoryCleanResult
    }
    case 'memory_history':
    case 'memory_history_command':
      return memoryHistory
    case 'campus_auth_credential_info':
      return { ...campusCredentialInfo } satisfies CampusCredentialInfo
    case 'campus_auth_save_credentials': {
      const account = String(args?.account ?? '').trim()
      const password = String(args?.password ?? '')
      if (!account) throw new Error('E_ACCOUNT_EMPTY: 账号不能为空')
      if (!password) throw new Error('E_PASSWORD_EMPTY: 密码不能为空')
      campusCredentialInfo = { hasCredentials: true, accountMasked: maskCampusAccount(account) }
      campusAuthStatus = { ...campusAuthStatus, hasCredentials: true, accountMasked: campusCredentialInfo.accountMasked }
      return { ...campusCredentialInfo } satisfies CampusCredentialInfo
    }
    case 'campus_auth_clear_credentials':
      campusCredentialInfo = { hasCredentials: false, accountMasked: '' }
      campusAuthStatus = { ...campusAuthStatus, hasCredentials: false, accountMasked: '', state: 'disabled', message: '凭据已清除' }
      return { ...campusCredentialInfo } satisfies CampusCredentialInfo
    case 'campus_auth_get_status':
      return { ...campusAuthStatus } satisfies CampusAuthStatus
    case 'campus_auth_login': {
      const now = Date.now()
      campusAuthStatus = {
        ...campusAuthStatus,
        state: 'online',
        hasCredentials: campusCredentialInfo.hasCredentials,
        accountMasked: campusCredentialInfo.accountMasked,
        lastCheckedMs: now,
        lastLoginMs: now,
        latencyMs: 28,
        retryCount: 0,
        nextRetryMs: 0,
        message: '认证成功 · 已在线',
      }
      return { ...campusAuthStatus } satisfies CampusAuthStatus
    }
    case 'campus_auth_disconnect':
      campusAuthStatus = { ...campusAuthStatus, state: 'offline', lastCheckedMs: Date.now(), retryCount: 0, nextRetryMs: 0, message: '已手动断开' }
      return { ...campusAuthStatus } satisfies CampusAuthStatus
    case 'campus_auth_get_template':
      return cloneCampusAuthTemplate(campusAuthTemplate)
    case 'campus_auth_save_template': {
      const template = (args?.template ?? args) as CampusAuthTemplate
      if (!template || typeof template !== 'object') throw new Error('E_TEMPLATE_INVALID: 模板不能为空')
      campusAuthTemplate = cloneCampusAuthTemplate(template)
      return cloneCampusAuthTemplate(campusAuthTemplate)
    }
    case 'campus_auth_export_template':
    case 'campus_auth_template_export':
      return JSON.stringify(campusAuthTemplate)
    case 'campus_auth_import_template':
    case 'campus_auth_template_import': {
      const raw = args?.json
      if (typeof raw !== 'string') throw new Error('E_TEMPLATE_JSON: 缺少模板 JSON')
      const parsed = JSON.parse(raw) as CampusAuthTemplate
      campusAuthTemplate = cloneCampusAuthTemplate(parsed)
      return cloneCampusAuthTemplate(parsed)
    }
    case 'startup_scan':
    case 'startup_scan_items':
      return cloneStartupItems()
    case 'startup_summary':
      return {
        total: startupItems.length,
        enabled: startupItems.filter((item) => item.enabled).length,
        risky: startupItems.filter((item) => item.riskLevel !== 'none').length,
      } satisfies StartupSummary
    case 'startup_set_enabled': {
      const id = String(args?.id ?? '')
      const enabled = Boolean(args?.enabled)
      startupItems = startupItems.map((item) => (item.id === id ? { ...item, enabled } : item))
      return cloneStartupItems()
    }
    case 'startup_open_location':
      return true
    case 'startup_get_own_autostart':
      return startupOwnAutostart
    case 'startup_set_own_autostart': {
      const enabled = Boolean(args?.enabled)
      startupOwnAutostart = enabled
      startupItems = startupItems.map((item) => (item.id === 'usefultool' ? { ...item, enabled } : item))
      return { enabled }
    }
    case 'network_ports':
    case 'network_list_ports':
      return networkPorts.map((port) => ({ ...port }))
    case 'network_kill_process': {
      const pid = Number(args?.pid)
      networkPorts = networkPorts.filter((port) => port.pid !== pid)
      return true
    }
    case 'network_run_repair': {
      const rawItems = Array.isArray(args?.items) ? (args.items as unknown[]) : []
      return rawItems.map((entry) => {
        const record = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : null
        const id = typeof entry === 'string' ? entry : String(record?.id ?? record?.key ?? '')
        const meta = NETWORK_REPAIR_META[id]
        const name = String(record?.name ?? meta?.name ?? id)
        const requiresRestart =
          record?.requiresRestart !== undefined ? Boolean(record.requiresRestart) : Boolean(meta?.requiresRestart)
        return {
          id,
          name,
          status: 'success',
          message: `${name} 已完成`,
          requiresRestart,
          output: { command: meta?.command ?? '', exitCode: 0 },
        } satisfies NetworkRepairStep
      })
    }
    case 'hosts_profiles_list':
    case 'network_hosts_profiles_list':
      return hostsProfiles.map((profile) => ({ ...profile }))
    case 'hosts_profiles_save':
    case 'network_hosts_profiles_save': {
      if (Array.isArray(args?.profiles)) {
        hostsProfiles = (args.profiles as HostsProfile[]).map((profile) => ({ ...profile }))
      }
      return hostsProfiles.map((profile) => ({ ...profile }))
    }
    case 'hosts_profiles_preview':
    case 'network_hosts_profiles_preview': {
      const profiles = Array.isArray(args?.profiles) ? (args.profiles as HostsProfile[]) : hostsProfiles
      return profiles.map((profile) => `# ${profile.name}\n${profile.content}`).join('\n\n')
    }
    case 'hosts_profiles_apply':
    case 'network_hosts_profiles_apply': {
      if (Array.isArray(args?.profiles)) {
        hostsProfiles = (args.profiles as HostsProfile[]).map((profile) => ({ ...profile }))
      }
      return {
        success: true,
        backup: 'hosts.bak-demo',
        path: 'C:\\Windows\\System32\\drivers\\etc\\hosts',
        bytes: 123,
        message: '已备份并生效',
      } satisfies HostsApplyResult
    }
    case 'hosts_profiles_restore':
    case 'network_hosts_profiles_restore':
      return {
        success: true,
        backup: 'hosts.bak-demo',
        path: 'C:\\Windows\\System32\\drivers\\etc\\hosts',
        bytes: 123,
        message: '已恢复',
      } satisfies HostsApplyResult
    case 'hosts_read_current':
    case 'network_read_system_hosts':
      return networkSystemHosts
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
  memory: {
    getTelemetry: () => invoke<MemoryTelemetry>('memory_get_telemetry'),
    cleanNow: async (areas?: string[]): Promise<MemoryCleanResult> => {
      if (isTauri()) {
        return normalizeMemoryCleanResult(await invoke<unknown>('memory_clean_now', areas && areas.length ? { areas } : undefined))
      }
      return invoke<MemoryCleanResult>('memory_clean_now', areas ? { areas } : undefined)
    },
    history: () => invoke<MemoryHistoryEntry[]>(isTauri() ? 'memory_history_command' : 'memory_history'),
    onTelemetry: (handler: (payload: MemoryTelemetry) => void) => listen<MemoryTelemetry>('useful-tool://memory-telemetry', handler),
    onHistory: (handler: (payload: MemoryHistoryEntry[]) => void) =>
      listen<MemoryHistoryEntry[]>('useful-tool://memory-history', handler),
  },
  campusAuth: {
    credentialInfo: () => invoke<CampusCredentialInfo>('campus_auth_credential_info'),
    saveCredentials: (account: string, password: string) =>
      invoke<CampusCredentialInfo>('campus_auth_save_credentials', { account, password }),
    clearCredentials: () => invoke<CampusCredentialInfo>('campus_auth_clear_credentials'),
    getStatus: () => invoke<CampusAuthStatus>('campus_auth_get_status'),
    login: () => invoke<CampusAuthStatus>('campus_auth_login'),
    disconnect: () => invoke<CampusAuthStatus>('campus_auth_disconnect'),
    getTemplate: () => invoke<CampusAuthTemplate>('campus_auth_get_template'),
    saveTemplate: (template: CampusAuthTemplate) => invoke<CampusAuthTemplate>('campus_auth_save_template', { template }),
    importTemplate: (json: string) => invoke<CampusAuthTemplate>('campus_auth_template_import', { json }),
    exportTemplate: () => invoke<string>('campus_auth_template_export'),
    onStatus: (handler: (status: CampusAuthStatus) => void) => listen<CampusAuthStatus>('useful-tool://campus-auth-status', handler),
    onNotification: (handler: (payload: unknown) => void) => listen('useful-tool://campus-auth-notification', handler),
  },
  startup: {
    scan: () => invoke<StartupItem[]>('startup_scan'),
    summary: () => invoke<StartupSummary>('startup_summary'),
    setEnabled: (id: string, enabled: boolean) => invoke<StartupItem[]>('startup_set_enabled', { id, enabled }),
    openLocation: async (id: string): Promise<boolean> => {
      const result = await invoke<boolean | null | undefined>('startup_open_location', { id })
      return result !== false
    },
    getOwnAutostart: () => invoke<boolean>('startup_get_own_autostart'),
    setOwnAutostart: async (enabled: boolean): Promise<{ enabled: boolean }> => {
      const result = await invoke<boolean | { enabled: boolean }>('startup_set_own_autostart', { enabled })
      return typeof result === 'boolean' ? { enabled: result } : result
    },
  },
  network: {
    listPorts: () => invoke<PortEntry[]>('network_ports'),
    killProcess: (pid: number) => invoke<boolean>('network_kill_process', { pid }),
    runRepair: (items: Array<string | { id: string; name?: string; requiresRestart?: boolean }>) =>
      invoke<NetworkRepairStep[]>('network_run_repair', {
        items: items.map((item) => (typeof item === 'string' ? item : item.id)),
      }),
    onRepairProgress: (handler: (payload: NetworkRepairStep) => void) =>
      listen<NetworkRepairStep>('useful-tool://network-repair-progress', handler),
    hostsProfilesList: () => invoke<HostsProfile[]>('hosts_profiles_list'),
    hostsProfilesSave: (profiles: HostsProfile[]) => invoke<HostsProfile[]>('hosts_profiles_save', { profiles }),
    hostsProfilesPreview: (profiles: HostsProfile[]) => invoke<string>('hosts_profiles_preview', { profiles }),
    hostsProfilesApply: async (profiles?: HostsProfile[]): Promise<HostsApplyResult> =>
      normalizeHostsApplyResult(await invoke<unknown>('hosts_profiles_apply', { profiles })),
    hostsProfilesRestore: async (): Promise<HostsApplyResult> =>
      normalizeHostsApplyResult(await invoke<unknown>('hosts_profiles_restore')),
    readSystemHosts: () => invoke<string>('hosts_read_current'),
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
