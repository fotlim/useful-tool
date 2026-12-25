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
  /** Phase 2B: where the executable was found (`custom` | `managed` | `missing`). */
  source?: string
  /** Phase 2B: true when `componentPaths[id]` supplied the path. */
  localOverride?: boolean
  /** Phase 2B: version actually reported by the binary itself. */
  detectedVersion?: string | null
  /** Phase 2B: `detected` | `manifest` | `none`. */
  versionSource?: string
  /** Phase 2B: `installed-local` | `installed` | `missing`. */
  installState?: string
  /** Phase 2B: last download/extraction error for this component. */
  downloadError?: string | null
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
  /** 最近一次登录被网关明确「业务拒登」（success:false）时置 true。 */
  businessRejected?: boolean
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
  /** 网关协议预设：`drcom` | `sangfor` | `custom`。 */
  presetId?: string
  /** 注销请求 URL；留空 = 复用登录 url。 */
  logoutUrl?: string
  /** 注销请求表单参数；留空 = 默认 opr=logout。 */
  logoutForm?: CampusTemplatePair[]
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

/* -------------------------------------------------------------------------- */
/* Phase 2B — 系统代理 / Aria2 / 视频下载 / 音乐解锁 / 组件升级 / 校园网诊断     */
/* -------------------------------------------------------------------------- */

export interface TrafficSample {
  up: number
  down: number
}

export interface ProxyNodeInfo {
  name: string
  protocol: string
  latencyMs?: number | null
  alive: boolean
  group?: string | null
}

export interface ProxyGroupInfo {
  name: string
  kind: string
  now: string
  all: string[]
}

export interface ClashProxySnapshot {
  nodes: ProxyNodeInfo[]
  groups: ProxyGroupInfo[]
}

export interface SubscriptionProfile {
  id: string
  name: string
  url: string
  /** `url`（远程订阅）或 `local`（本地 YAML 导入）。 */
  kind: string
  updatedAtMs: number
  nodeCount?: number | null
  sourcePath?: string | null
}

export type SubscriptionProfileInput = Partial<SubscriptionProfile> & {
  name?: string
  url?: string
  yaml?: string
}

export interface ProxyState {
  running: boolean
  systemProxyEnabled: boolean
  tunEnabled: boolean
  mode: string
  selectedNode: string
  selectedGroup: string
  profileId: string
  profileName: string
  mixedPort: number
  httpPort: number
  socksPort: number
  externalControllerPort: number
  externalController: string
  nodes: ProxyNodeInfo[]
  groups: ProxyGroupInfo[]
  traffic: TrafficSample
  lastError?: string | null
  staleBackup: boolean
  helperAvailable: boolean
  pid?: number | null
  startedAtMs?: number | null
  updatedAtMs: number
}

export interface WinInetProxySnapshot {
  proxyEnable?: number | null
  proxyServer?: string | null
  proxyOverride?: string | null
  autoConfigUrl?: string | null
  autoDetect?: number | null
  capturedAtMs: number
  target?: string | null
}

export interface Aria2File {
  index: number
  path: string
  length: number
  completedLength: number
  selected: boolean
}

export interface Aria2Task {
  gid: string
  status: string
  name: string
  totalLength: number
  completedLength: number
  downloadSpeed: number
  uploadSpeed: number
  connections: number
  numSeeders: number
  dir: string
  errorMessage: string
  files: Aria2File[]
  url?: string | null
  isBt?: boolean | null
  createdAt?: number | null
}

export interface Aria2GlobalStat {
  downloadSpeed: number
  uploadSpeed: number
  numActive: number
  numWaiting: number
  numStopped: number
  numStoppedTotal: number
}

export interface Aria2State {
  mode: string
  rpcUrl: string
  rpcPort: number
  preferredPort: number
  portShifted: boolean
  processRunning: boolean
  available: boolean
  lastError?: string | null
  version?: string | null
  loadedTrackerCount: number
  pid?: number | null
  downloadSpeed: number
  uploadSpeed: number
  numActive: number
  numWaiting: number
  numStopped: number
  taskCount: number
}

export interface AddUriRequest {
  url: string
  headers?: string[] | null
  referer?: string | null
  userAgent?: string | null
  cookie?: string | null
  dir?: string | null
  out?: string | null
  filename?: string | null
}

export interface TrackerSyncResult {
  count: number
  trackers: string[]
  urls: string[]
  persistedPath: string
  applied: boolean
  errors: string[]
  joined: string
}

export type Aria2TaskAction = 'pause' | 'unpause' | 'remove' | 'forceRemove'

export interface VideoFormat {
  formatId: string
  ext: string
  resolution: string
  width?: number | null
  height?: number | null
  fps?: number | null
  vcodec?: string | null
  acodec?: string | null
  filesize?: number | null
  filesizeApprox?: number | null
  tbr?: number | null
  protocol?: string | null
  note?: string | null
  qualityLabel?: string | null
  hasVideo: boolean
  hasAudio: boolean
}

export interface SubtitleTrack {
  lang: string
  name: string
  ext: string
  isAuto: boolean
}

export interface VideoInfo {
  id: string
  title: string
  description: string
  uploader: string
  uploaderUrl?: string | null
  durationSec: number
  thumbnail?: string | null
  viewCount?: number | null
  likeCount?: number | null
  isLive: boolean
  formats: VideoFormat[]
  subtitles: SubtitleTrack[]
  webpageUrl?: string | null
  uploadDate?: string | null
  durationString?: string | null
  commentCount?: number | null
  channelFollowerCount?: number | null
  tags: string[]
}

export interface VideoProgress {
  percent: number
  downloadSpeedBps: number
  etaSec?: number | null
  downloadedBytes: number
  totalBytes: number
}

export interface VideoTask {
  id: string
  url: string
  title: string
  thumbnail?: string | null
  status: string
  progress: VideoProgress
  filePath?: string | null
  fileSize?: number | null
  formatSummary: string
  subtitleLangs: string[]
  error?: string | null
  createdAtMs: number
  startedAtMs?: number | null
  finishedAtMs?: number | null
  /** Rust `#[serde(skip)]`：不随队列事件序列化，仅供本地快照用。 */
  log?: string[]
}

export interface VideoEngineStatus {
  available: boolean
  version?: string | null
  path?: string | null
  ffmpegAvailable: boolean
  ffmpegPath?: string | null
  message: string
  pluginEnabled: boolean
}

export interface VideoDownloadRequest {
  url: string
  title?: string | null
  thumbnail?: string | null
  formatId?: string | null
  quality?: string | null
  audioOnly: boolean
  container: string
  embedSubs?: boolean | null
  embedThumbnail?: boolean | null
  embedMetadata?: boolean | null
  subtitleLangs: string[]
  outputDir?: string | null
}

export interface VideoLogEvent {
  taskId: string
  line: string
  level: string
  stream: string
  timestampMs: number
}

export interface NcmTask {
  id: string
  sourcePath: string
  outputPath?: string | null
  status: string
  fileName: string
  /** UI 别名：与 fileName 相同。 */
  name: string
  /** UI 别名：`32.4 MB` 这样的显示文本。 */
  size: string
  /** UI 别名：MB 数值（保留 1 位小数）。 */
  sizeMB: number
  /** UI 别名：同 outputPath（没有则空串）。 */
  output: string
  durationMs?: number | null
  message?: string | null
  error?: string | null
  /** 0..=100 的粗粒度进度。 */
  progress: number
  addedAtMs: number
  startedAtMs?: number | null
  finishedAtMs?: number | null
  keepMetadata: boolean
  keepCover: boolean
}

export interface NcmEngineStatus {
  pluginEnabled: boolean
  installed: boolean
  componentPath?: string | null
  componentSource: string
  version?: string | null
  running: boolean
  threads: number
  queueTotal: number
  queueWaiting: number
  queueDecrypting: number
  queueDone: number
  queueFailed: number
  conflictPolicy: string
  keepMetadata: boolean
  keepCover: boolean
  notes: string[]
}

export interface ComponentProgress {
  id: string
  phase: string
  downloaded: number
  total: number
  percent: number
  speedBps: number
  etaSec: number
  message?: string
}

export interface ResolvedComponent {
  id: string
  path: string | null
  installed: boolean
  source: string
  version: string | null
  versionSource: string
}

export interface PresetInfo {
  id: string
  name: string
  description: string
  template?: CampusAuthTemplate | null
  defaultGateway?: string | null
}

export interface ProbeUrlPreset {
  id: string
  name: string
  url: string
}

export interface CampusAuthNetworkSettings {
  probeUrl: string
  boundInterface?: string | null
}

export interface NetworkAdapterInfo {
  friendlyName: string
  description: string
  ipv4: string
  isUp: boolean
  isVirtual: boolean
  isRndis: boolean
  recommended: boolean
  ifIndex: number
}

export interface ProbeUrlResult {
  url: string
  /** "online" | "captive_portal" | "offline" */
  outcome: string
  statusCode?: number | null
  location?: string | null
  error?: string | null
  elapsedMs: number
}

export interface DiagnoseFormField {
  name: string
  valueMasked: string
}

export interface DiagnoseProbeReport {
  boundInterface?: string | null
  boundInterfaceIpv4?: string | null
  localIpv4: string
  noProxy: boolean
  probeUrl: string
  results: ProbeUrlResult[]
  failReason?: string | null
  adapters: NetworkAdapterInfo[]
}

export interface DiagnoseLoginReport {
  attempted: boolean
  failReason?: string | null
  boundInterface?: string | null
  localIpv4: string
  noProxy: boolean
  accountMasked: string
  url: string
  method: string
  headerKeys: string[]
  formFieldNames: string[]
  formFields: DiagnoseFormField[]
  httpStatus?: number | null
  decodedBody: string
  parsedSuccess?: boolean | null
  message: string
  elapsedMs: number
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
  source: ['ffmpeg', 'pandoc'].includes(String(id)) ? 'missing' : 'managed',
  localOverride: false,
  detectedVersion: ['ffmpeg', 'pandoc'].includes(String(id)) ? null : String(version),
  versionSource: ['ffmpeg', 'pandoc'].includes(String(id)) ? 'none' : 'manifest',
  installState: ['ffmpeg', 'pandoc'].includes(String(id)) ? 'missing' : 'installed',
  downloadError: null,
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

/* -------------------------------------------------------------------------- */
/* Phase 2B browser-demo fixtures (proxy / aria2 / video / ncm / diagnostics)  */
/* -------------------------------------------------------------------------- */

const PROXY_DEMO_NODE_TABLE: Array<{ name: string; protocol: string; latencyMs: number }> = [
  { name: '香港 01', protocol: 'hysteria2', latencyMs: 42 },
  { name: '日本 东京', protocol: 'vless', latencyMs: 68 },
  { name: '新加坡 01', protocol: 'trojan', latencyMs: 89 },
  { name: '美国 洛杉矶', protocol: 'hysteria2', latencyMs: 156 },
  { name: '台湾 台北', protocol: 'shadowsocks', latencyMs: 52 },
  { name: '韩国 首尔', protocol: 'vless', latencyMs: 74 },
  { name: '德国 法兰克福', protocol: 'trojan', latencyMs: 212 },
  { name: '香港 02', protocol: 'shadowsocks', latencyMs: 55 },
  { name: '英国 伦敦', protocol: 'vless', latencyMs: 198 },
  { name: '日本 大阪', protocol: 'hysteria2', latencyMs: 61 },
]

function createMockProxyState(): ProxyState {
  const nodes: ProxyNodeInfo[] = PROXY_DEMO_NODE_TABLE.map((node) => ({ ...node, alive: true, group: 'Proxy' }))
  const names = nodes.map((node) => node.name)
  return {
    running: true,
    systemProxyEnabled: true,
    tunEnabled: false,
    mode: 'rule',
    selectedNode: '香港 01',
    selectedGroup: 'Proxy',
    profileId: 'demo',
    profileName: '演示订阅',
    mixedPort: 7890,
    httpPort: 7891,
    socksPort: 7892,
    externalControllerPort: 9090,
    externalController: '127.0.0.1:9090',
    nodes,
    groups: [
      { name: 'Proxy', kind: 'Selector', now: '香港 01', all: [...names, 'DIRECT'] },
      { name: 'Auto', kind: 'URLTest', now: '香港 01', all: [...names] },
      { name: 'GLOBAL', kind: 'Selector', now: 'Proxy', all: ['Proxy', 'Auto', 'DIRECT'] },
    ],
    traffic: { up: 1200000, down: 8400000 },
    lastError: null,
    staleBackup: false,
    helperAvailable: false,
    pid: 4820,
    startedAtMs: Date.now() - 3600000,
    updatedAtMs: Date.now(),
  }
}

let mockProxyState: ProxyState = createMockProxyState()
let mockProxySubscriptions: SubscriptionProfile[] = []

function cloneMockProxyState(): ProxyState {
  return {
    ...mockProxyState,
    nodes: mockProxyState.nodes.map((node) => ({ ...node })),
    groups: mockProxyState.groups.map((group) => ({ ...group, all: [...group.all] })),
    traffic: { ...mockProxyState.traffic },
  }
}

function updateMockProxyState(patch: Partial<ProxyState>): ProxyState {
  mockProxyState = { ...mockProxyState, ...patch, updatedAtMs: Date.now() }
  return cloneMockProxyState()
}

function countMockYamlNodes(text: string): number {
  return text.match(/^\s*-?\s*name\s*:/gm)?.length ?? 0
}

let mockAria2State: Aria2State = {
  mode: 'managed',
  rpcUrl: 'http://127.0.0.1:6800/jsonrpc',
  rpcPort: 6800,
  preferredPort: 6800,
  portShifted: false,
  processRunning: true,
  available: true,
  lastError: null,
  version: '1.37.0',
  loadedTrackerCount: 3,
  pid: 6632,
  downloadSpeed: 12400000,
  uploadSpeed: 320000,
  numActive: 1,
  numWaiting: 1,
  numStopped: 1,
  taskCount: 3,
}

let mockAria2Tasks: Aria2Task[] = [
  {
    gid: 'a1b2c3d4e5f6',
    status: 'active',
    name: 'ubuntu-24.04.3-desktop-amd64.iso',
    totalLength: 6_000_000_000,
    completedLength: 3_600_000_000,
    downloadSpeed: 12400000,
    uploadSpeed: 320000,
    connections: 16,
    numSeeders: 0,
    dir: 'D:\\Downloads',
    errorMessage: '',
    files: [{ index: 1, path: 'D:\\Downloads\\ubuntu-24.04.3-desktop-amd64.iso', length: 6_000_000_000, completedLength: 3_600_000_000, selected: true }],
    url: 'https://releases.ubuntu.com/24.04/ubuntu-24.04.3-desktop-amd64.iso',
    isBt: false,
    createdAt: Date.now() - 180000,
  },
  {
    gid: 'b2c3d4e5f6a1',
    status: 'waiting',
    name: 'debian-13.1.0-amd64-netinst.iso',
    totalLength: 700_000_000,
    completedLength: 0,
    downloadSpeed: 0,
    uploadSpeed: 0,
    connections: 0,
    numSeeders: 0,
    dir: 'D:\\Downloads',
    errorMessage: '',
    files: [{ index: 1, path: 'D:\\Downloads\\debian-13.1.0-amd64-netinst.iso', length: 700_000_000, completedLength: 0, selected: true }],
    url: 'https://cdimage.debian.org/debian-cd/current/amd64/iso-cd/debian-13.1.0-amd64-netinst.iso',
    isBt: false,
    createdAt: Date.now() - 90000,
  },
  {
    gid: 'c3d4e5f6a1b2',
    status: 'complete',
    name: 'useful-tool-demo.zip',
    totalLength: 48_000_000,
    completedLength: 48_000_000,
    downloadSpeed: 0,
    uploadSpeed: 0,
    connections: 0,
    numSeeders: 0,
    dir: 'D:\\Downloads',
    errorMessage: '',
    files: [{ index: 1, path: 'D:\\Downloads\\useful-tool-demo.zip', length: 48_000_000, completedLength: 48_000_000, selected: true }],
    url: 'https://example.com/useful-tool-demo.zip',
    isBt: false,
    createdAt: Date.now() - 3600000,
  },
]

let mockAria2Seq = 0

const MOCK_TRACKER_URLS: string[] = [
  'https://tracker.opentrackr.org:1337/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'https://tracker.torrent.eu.org/announce',
]

function cloneMockAria2Task(task: Aria2Task): Aria2Task {
  return { ...task, files: task.files.map((file) => ({ ...file })) }
}

function syncMockAria2Counts(): void {
  mockAria2State = {
    ...mockAria2State,
    taskCount: mockAria2Tasks.length,
    numActive: mockAria2Tasks.filter((task) => task.status === 'active').length,
    numWaiting: mockAria2Tasks.filter((task) => task.status === 'waiting' || task.status === 'paused').length,
    numStopped: mockAria2Tasks.filter((task) => task.status === 'complete' || task.status === 'error' || task.status === 'removed').length,
  }
}

function applyMockAria2Action(gid: string, action: string): void {
  const normalized = action.trim().toLowerCase().replace(/_/g, '-')
  if (normalized === 'remove' || normalized === 'force-remove' || normalized === 'forceremove') {
    mockAria2Tasks = mockAria2Tasks.filter((task) => task.gid !== gid)
  } else if (normalized === 'pause') {
    mockAria2Tasks = mockAria2Tasks.map((task) => (task.gid === gid ? { ...task, status: 'paused', downloadSpeed: 0 } : task))
  } else if (normalized === 'unpause' || normalized === 'resume' || normalized === 'start' || normalized === 'continue') {
    mockAria2Tasks = mockAria2Tasks.map((task) => (task.gid === gid ? { ...task, status: 'active' } : task))
  }
  syncMockAria2Counts()
}

let mockVideoEngineStatus: VideoEngineStatus = {
  available: true,
  version: '2026.12.12',
  path: 'D:\\UsefulTool\\bin\\ytdlp\\yt-dlp.exe',
  ffmpegAvailable: true,
  ffmpegPath: 'D:\\UsefulTool\\bin\\ffmpeg\\ffmpeg.exe',
  message: 'yt-dlp 2026.12.12 已就绪；FFmpeg 已就绪',
  pluginEnabled: true,
}

let mockVideoQueue: VideoTask[] = []
let mockVideoSeq = 0

function cloneMockVideoTask(task: VideoTask): VideoTask {
  return { ...task, progress: { ...task.progress }, subtitleLangs: [...task.subtitleLangs] }
}

function buildMockVideoInfo(url: string): VideoInfo {
  return {
    id: 'demo-video-001',
    title: 'Useful Tool 演示视频：一次把下载流程讲清楚',
    description: '浏览器演示模式的 VideoInfo 样例数据',
    uploader: 'Useful Tool 演示频道',
    uploaderUrl: null,
    durationSec: 254,
    thumbnail: null,
    viewCount: 128000,
    likeCount: 9600,
    isLive: false,
    formats: [
      { formatId: '313', ext: 'webm', resolution: '2160p', width: 3840, height: 2160, fps: 60, vcodec: 'vp9', acodec: null, filesize: 248000000, filesizeApprox: null, tbr: 4400, protocol: 'https', note: null, qualityLabel: '2160p', hasVideo: true, hasAudio: false },
      { formatId: '137', ext: 'mp4', resolution: '1080p', width: 1920, height: 1080, fps: 30, vcodec: 'avc1.640028', acodec: null, filesize: 84800000, filesizeApprox: null, tbr: 2500, protocol: 'https', note: null, qualityLabel: '1080p', hasVideo: true, hasAudio: false },
      { formatId: '22', ext: 'mp4', resolution: '720p', width: 1280, height: 720, fps: 30, vcodec: 'avc1', acodec: 'mp4a', filesize: 42100000, filesizeApprox: null, tbr: 1300, protocol: 'https', note: null, qualityLabel: '720p', hasVideo: true, hasAudio: true },
      { formatId: '140', ext: 'm4a', resolution: 'audio', width: null, height: null, fps: null, vcodec: null, acodec: 'mp4a.40.2', filesize: 6200000, filesizeApprox: null, tbr: 129, protocol: 'https', note: null, qualityLabel: '仅音频', hasVideo: false, hasAudio: true },
    ],
    subtitles: [
      { lang: 'zh-CN', name: '中文（自动生成）', ext: 'vtt', isAuto: true },
      { lang: 'en', name: 'English (auto-generated)', ext: 'vtt', isAuto: true },
    ],
    webpageUrl: url,
    uploadDate: '20261225',
    durationString: '04:14',
    commentCount: 320,
    channelFollowerCount: 52000,
    tags: ['演示', '视频下载'],
  }
}

let mockNcmQueue: NcmTask[] = []
let mockNcmSeq = 0

function cloneMockNcmTask(task: NcmTask): NcmTask {
  return { ...task }
}

function buildMockNcmTask(sourcePath: string): NcmTask {
  mockNcmSeq += 1
  const fileName = sourcePath.split(/[\\/]/).pop() || `未命名-${mockNcmSeq}.ncm`
  const sizeMB = Math.round((18.2 + mockNcmSeq * 7.1) * 10) / 10
  return {
    id: `ncm-demo-${mockNcmSeq}`,
    sourcePath,
    outputPath: null,
    status: 'waiting',
    fileName,
    name: fileName,
    size: `${sizeMB.toFixed(1)} MB`,
    sizeMB,
    output: '',
    durationMs: null,
    message: null,
    error: null,
    progress: 0,
    addedAtMs: Date.now(),
    startedAtMs: null,
    finishedAtMs: null,
    keepMetadata: true,
    keepCover: true,
  }
}

function buildMockNcmEngineStatus(): NcmEngineStatus {
  const count = (status: string): number => mockNcmQueue.filter((task) => task.status === status).length
  return {
    pluginEnabled: true,
    installed: true,
    componentPath: 'D:\\UsefulTool\\bin\\ncmdump\\ncmdump.exe',
    componentSource: 'managed',
    version: '2.0.1',
    running: mockNcmQueue.some((task) => task.status === 'decrypting'),
    threads: 4,
    queueTotal: mockNcmQueue.length,
    queueWaiting: count('waiting'),
    queueDecrypting: count('decrypting'),
    queueDone: count('done'),
    queueFailed: count('failed'),
    conflictPolicy: 'rename',
    keepMetadata: true,
    keepCover: true,
    notes: [
      'ncmdump v2.0.1 固定写入 metadata/cover',
      '线程并发由本程序 worker 池实现（threads 1–32）',
      '冲突策略 skip / overwrite / rename 由本程序落盘前处理',
    ],
  }
}

let mockCampusAuthNetworkSettings: CampusAuthNetworkSettings = {
  probeUrl: 'http://www.gstatic.com/generate_204',
  boundInterface: null,
}

const MOCK_NETWORK_ADAPTERS: NetworkAdapterInfo[] = [
  { friendlyName: '以太网', description: 'Intel(R) Ethernet Connection', ipv4: '192.168.1.23', isUp: true, isVirtual: false, isRndis: false, recommended: true, ifIndex: 12 },
  { friendlyName: 'WLAN', description: 'Intel(R) Wi-Fi 6 AX201', ipv4: '192.168.1.88', isUp: true, isVirtual: false, isRndis: false, recommended: true, ifIndex: 16 },
]

function buildMockCampusPresets(): PresetInfo[] {
  const drcom = cloneCampusAuthTemplate(makeDefaultCampusAuthTemplate())
  drcom.presetId = 'drcom'
  const sangfor = cloneCampusAuthTemplate(makeDefaultCampusAuthTemplate())
  sangfor.id = 'sangfor-default'
  sangfor.name = '深信服 AC 默认模板'
  sangfor.url = 'http://1.1.1.4/ac_portal/login.php'
  sangfor.presetId = 'sangfor'
  return [
    {
      id: 'drcom',
      name: 'Dr.COM Web Portal',
      description: '中国电信 Dr.COM Web Portal 默认模板（字段可按学校 cURL 抓包覆盖）',
      template: drcom,
      defaultGateway: null,
    },
    {
      id: 'sangfor',
      name: '深信服 AC',
      description: '深信服上网行为管理 AC 门户（ac_portal/login.php，密码 RC4 加密）',
      template: sangfor,
      defaultGateway: 'http://1.1.1.4',
    },
    {
      id: 'custom',
      name: '自定义模板',
      description: '保留当前模板，自行编辑或 cURL 抓包导入',
      template: null,
      defaultGateway: null,
    },
  ]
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
    case 'components_cancel_download':
      return true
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
    /* ------------------------------ Phase 2B proxy ------------------------------ */
    case 'proxy_get_state':
      return cloneMockProxyState()
    case 'proxy_start':
      return updateMockProxyState({
        running: true,
        pid: mockProxyState.pid ?? 4820,
        startedAtMs: mockProxyState.startedAtMs ?? Date.now() - 3600000,
        lastError: null,
      })
    case 'proxy_stop':
      return updateMockProxyState({ running: false, pid: null, startedAtMs: null, systemProxyEnabled: false })
    case 'proxy_restart':
      return updateMockProxyState({ running: true, pid: 4820, startedAtMs: Date.now(), lastError: null })
    case 'proxy_set_mode': {
      const mode = String(args?.mode ?? 'rule').trim().toLowerCase() || 'rule'
      return updateMockProxyState({ mode })
    }
    case 'proxy_select_node': {
      const group = String(args?.group ?? '')
      const name = String(args?.name ?? '')
      mockProxyState = {
        ...mockProxyState,
        selectedGroup: group || mockProxyState.selectedGroup,
        selectedNode: name || mockProxyState.selectedNode,
        groups: mockProxyState.groups.map((item) => (item.name === group ? { ...item, now: name } : item)),
        updatedAtMs: Date.now(),
      }
      return cloneMockProxyState()
    }
    case 'proxy_delay_test': {
      const group = typeof args?.group === 'string' && args.group ? args.group : null
      const groupNames = group ? (mockProxyState.groups.find((item) => item.name === group)?.all ?? []) : null
      mockProxyState = {
        ...mockProxyState,
        nodes: mockProxyState.nodes.map((node) =>
          groupNames && !groupNames.includes(node.name)
            ? node
            : { ...node, latencyMs: Math.round(20 + Math.random() * 180), alive: true },
        ),
        updatedAtMs: Date.now(),
      }
      return mockProxyState.nodes
        .filter((node) => !groupNames || groupNames.includes(node.name))
        .map((node) => ({ ...node }))
    }
    case 'proxy_refresh_state':
      return updateMockProxyState({})
    case 'proxy_set_system_proxy':
      return updateMockProxyState({ systemProxyEnabled: Boolean(args?.enabled), staleBackup: false, lastError: null })
    case 'proxy_set_tun':
      return updateMockProxyState({ tunEnabled: Boolean(args?.enabled), lastError: null })
    case 'proxy_cleanup_stale':
      return updateMockProxyState({ staleBackup: false, systemProxyEnabled: false, lastError: null })
    case 'proxy_subscriptions_list':
      return mockProxySubscriptions.map((profile) => ({ ...profile }))
    case 'proxy_subscription_save': {
      const profileInput = (args?.profile ?? {}) as Partial<SubscriptionProfile> & { yaml?: string }
      const id = (typeof args?.id === 'string' ? args.id : undefined) || profileInput.id || `sub-demo-${mockProxySubscriptions.length + 1}`
      const yaml = typeof args?.yaml === 'string' ? args.yaml : profileInput.yaml
      const name = (typeof args?.name === 'string' ? args.name : undefined) ?? profileInput.name ?? '未命名订阅'
      const url = (typeof args?.url === 'string' ? args.url : undefined) ?? profileInput.url ?? ''
      const next: SubscriptionProfile = {
        id,
        name,
        url,
        kind: yaml ? 'local' : profileInput.kind || (url ? 'url' : 'local'),
        updatedAtMs: Date.now(),
        nodeCount: yaml ? countMockYamlNodes(yaml) : profileInput.nodeCount ?? null,
        sourcePath: profileInput.sourcePath ?? null,
      }
      const index = mockProxySubscriptions.findIndex((item) => item.id === id)
      if (index >= 0) mockProxySubscriptions[index] = next
      else mockProxySubscriptions.push(next)
      return { ...next }
    }
    case 'proxy_subscription_delete': {
      const id = String(args?.id ?? '')
      mockProxySubscriptions = mockProxySubscriptions.filter((item) => item.id !== id)
      if (mockProxyState.profileId === id) {
        mockProxyState = { ...mockProxyState, profileId: '', profileName: '' }
      }
      return mockProxySubscriptions.map((profile) => ({ ...profile }))
    }
    case 'proxy_subscription_select': {
      const id = String(args?.id ?? '')
      const found = mockProxySubscriptions.find((item) => item.id === id)
      if (!found) throw new Error(`E_SUBSCRIPTION_NOT_FOUND: 找不到订阅 ${id}`)
      mockProxyState = { ...mockProxyState, profileId: found.id, profileName: found.name, updatedAtMs: Date.now() }
      return { ...found }
    }
    case 'proxy_subscription_update': {
      const id = String(args?.id ?? '')
      const index = mockProxySubscriptions.findIndex((item) => item.id === id)
      if (index < 0) throw new Error(`E_SUBSCRIPTION_NOT_FOUND: 找不到订阅 ${id}`)
      const next = { ...mockProxySubscriptions[index], updatedAtMs: Date.now() }
      mockProxySubscriptions[index] = next
      return { ...next }
    }
    case 'proxy_import_yaml': {
      const name = String(args?.name ?? '本地 YAML')
      const content = String(args?.content ?? '')
      const next: SubscriptionProfile = {
        id: `sub-demo-${mockProxySubscriptions.length + 1}`,
        name,
        url: '',
        kind: 'local',
        updatedAtMs: Date.now(),
        nodeCount: countMockYamlNodes(content),
        sourcePath: null,
      }
      mockProxySubscriptions.push(next)
      return { ...next }
    }
    /* ---------------------------- Phase 2B downloader --------------------------- */
    case 'aria2_get_state':
      return { ...mockAria2State }
    case 'aria2_start':
      mockAria2State = { ...mockAria2State, mode: 'managed', processRunning: true, available: true, pid: 6632, lastError: null }
      syncMockAria2Counts()
      return { ...mockAria2State }
    case 'aria2_stop':
      mockAria2State = {
        ...mockAria2State,
        mode: 'stopped',
        processRunning: false,
        available: false,
        pid: null,
        downloadSpeed: 0,
        uploadSpeed: 0,
        numActive: 0,
        numWaiting: 0,
        numStopped: 0,
        taskCount: 0,
      }
      return { ...mockAria2State }
    case 'aria2_restart':
      mockAria2State = { ...mockAria2State, mode: 'managed', processRunning: true, available: true, pid: 6632, lastError: null }
      syncMockAria2Counts()
      return { ...mockAria2State }
    case 'aria2_list_tasks':
      return mockAria2Tasks.map((task) => cloneMockAria2Task(task))
    case 'aria2_get_task': {
      const gid = String(args?.gid ?? '')
      const found = mockAria2Tasks.find((task) => task.gid === gid)
      if (!found) throw new Error(`E_TASK_NOT_FOUND: 找不到任务 ${gid}`)
      return cloneMockAria2Task(found)
    }
    case 'aria2_add_uri': {
      const request = (args?.request ?? {}) as AddUriRequest
      const url = String(request.url ?? '').trim()
      if (!url) throw new Error('E_INVALID_REQUEST: url 不能为空')
      mockAria2Seq += 1
      const gid = `mock-aria2-${mockAria2Seq.toString(36)}`
      const outName = String(request.out ?? request.filename ?? '').trim()
      const name = outName || url.split(/[?#]/)[0].split('/').filter(Boolean).pop() || `下载任务 ${mockAria2Seq}`
      const dir = String(request.dir ?? '').trim() || 'D:\\Downloads'
      const task: Aria2Task = {
        gid,
        status: 'active',
        name,
        totalLength: 100_000_000,
        completedLength: 0,
        downloadSpeed: 0,
        uploadSpeed: 0,
        connections: 8,
        numSeeders: 0,
        dir,
        errorMessage: '',
        files: [{ index: 1, path: `${dir}\\${name}`, length: 100_000_000, completedLength: 0, selected: true }],
        url,
        isBt: false,
        createdAt: Date.now(),
      }
      mockAria2Tasks = [task, ...mockAria2Tasks]
      syncMockAria2Counts()
      return gid
    }
    case 'aria2_add_torrent': {
      const torrentBase64 = String(args?.torrentBase64 ?? '')
      if (!torrentBase64) throw new Error('E_INVALID_TORRENT: torrent_base64 为空')
      mockAria2Seq += 1
      const gid = `mock-aria2-${mockAria2Seq.toString(36)}`
      const dir = String(args?.dir ?? '').trim() || 'D:\\Downloads'
      const name = `种子任务-${mockAria2Seq}.torrent`
      const task: Aria2Task = {
        gid,
        status: 'active',
        name,
        totalLength: 1_000_000,
        completedLength: 0,
        downloadSpeed: 0,
        uploadSpeed: 0,
        connections: 0,
        numSeeders: 0,
        dir,
        errorMessage: '',
        files: [{ index: 1, path: `${dir}\\${name}`, length: 1_000_000, completedLength: 0, selected: true }],
        isBt: true,
        createdAt: Date.now(),
      }
      mockAria2Tasks = [task, ...mockAria2Tasks]
      syncMockAria2Counts()
      return gid
    }
    case 'aria2_task_action':
      applyMockAria2Action(String(args?.gid ?? ''), String(args?.action ?? ''))
      return undefined
    case 'aria2_pause':
      applyMockAria2Action(String(args?.gid ?? ''), 'pause')
      return undefined
    case 'aria2_unpause':
      applyMockAria2Action(String(args?.gid ?? ''), 'unpause')
      return undefined
    case 'aria2_remove':
      applyMockAria2Action(String(args?.gid ?? ''), 'remove')
      return undefined
    case 'aria2_force_remove':
      applyMockAria2Action(String(args?.gid ?? ''), 'forceRemove')
      return undefined
    case 'aria2_get_global_stat':
      return {
        downloadSpeed: mockAria2State.downloadSpeed,
        uploadSpeed: mockAria2State.uploadSpeed,
        numActive: mockAria2State.numActive,
        numWaiting: mockAria2State.numWaiting,
        numStopped: mockAria2State.numStopped,
        numStoppedTotal: mockAria2State.numStopped,
      } satisfies Aria2GlobalStat
    case 'aria2_set_global_limit': {
      const downloadKbps = Number(args?.downloadKbps ?? 0)
      const uploadKbps = Number(args?.uploadKbps ?? 0)
      if (downloadKbps > 0) {
        mockAria2State = { ...mockAria2State, downloadSpeed: Math.min(mockAria2State.downloadSpeed, downloadKbps * 1024) }
      }
      if (uploadKbps > 0) {
        mockAria2State = { ...mockAria2State, uploadSpeed: Math.min(mockAria2State.uploadSpeed, uploadKbps * 1024) }
      }
      return undefined
    }
    case 'aria2_change_global_option': {
      if (typeof args?.downloadKbps === 'number') {
        mockAria2State = { ...mockAria2State, downloadSpeed: Math.min(mockAria2State.downloadSpeed, Number(args.downloadKbps) * 1024) }
      }
      if (typeof args?.uploadKbps === 'number') {
        mockAria2State = { ...mockAria2State, uploadSpeed: Math.min(mockAria2State.uploadSpeed, Number(args.uploadKbps) * 1024) }
      }
      return undefined
    }
    case 'aria2_sync_trackers':
      return {
        count: MOCK_TRACKER_URLS.length,
        trackers: [...MOCK_TRACKER_URLS],
        urls: ['https://trackerlist.example/all.txt'],
        persistedPath: 'D:\\UsefulTool\\data\\aria2\\trackers.txt',
        applied: true,
        errors: [],
        joined: MOCK_TRACKER_URLS.join(','),
      } satisfies TrackerSyncResult
    case 'aria2_get_trackers':
      return [...MOCK_TRACKER_URLS]
    case 'aria2_open_task_folder':
      return true
    /* ------------------------------ Phase 2B video ------------------------------ */
    case 'video_get_engine_status':
      return { ...mockVideoEngineStatus }
    case 'video_parse_url':
      return buildMockVideoInfo(String(args?.url ?? 'https://www.bilibili.com/video/BV1demo'))
    case 'video_enqueue_download': {
      const request = (args?.request ?? {}) as VideoDownloadRequest
      const url = String(request.url ?? '').trim()
      if (!url) throw new Error('E_INVALID_URL: 视频链接不能为空')
      mockVideoSeq += 1
      const qualityLabel = request.quality?.trim() || (request.audioOnly ? '仅音频' : '最佳画质')
      const container = request.container?.trim() || (request.audioOnly ? 'm4a' : 'mp4')
      const task: VideoTask = {
        id: `video-demo-${mockVideoSeq}`,
        url,
        title: request.title?.trim() || '视频下载任务',
        thumbnail: request.thumbnail ?? null,
        status: 'queued',
        progress: { percent: 0, downloadSpeedBps: 0, etaSec: null, downloadedBytes: 0, totalBytes: 0 },
        filePath: null,
        fileSize: null,
        formatSummary: `${qualityLabel} · ${container}`,
        subtitleLangs: Array.isArray(request.subtitleLangs) ? request.subtitleLangs : [],
        error: null,
        createdAtMs: Date.now(),
        startedAtMs: null,
        finishedAtMs: null,
      }
      mockVideoQueue = [task, ...mockVideoQueue]
      return cloneMockVideoTask(task)
    }
    case 'video_cancel': {
      const taskId = String(args?.taskId ?? '')
      const target = mockVideoQueue.find((task) => task.id === taskId)
      if (!target || ['completed', 'failed', 'cancelled'].includes(target.status)) return false
      mockVideoQueue = mockVideoQueue.map((task) =>
        task.id === taskId ? { ...task, status: 'cancelled', finishedAtMs: Date.now() } : task,
      )
      return true
    }
    case 'video_get_queue':
      return mockVideoQueue.map((task) => cloneMockVideoTask(task))
    case 'video_clear_finished': {
      const before = mockVideoQueue.length
      mockVideoQueue = mockVideoQueue.filter((task) => !['completed', 'failed', 'cancelled'].includes(task.status))
      return before - mockVideoQueue.length
    }
    case 'video_remove_task': {
      const taskId = String(args?.taskId ?? '')
      const before = mockVideoQueue.length
      mockVideoQueue = mockVideoQueue.filter((task) => task.id !== taskId)
      return mockVideoQueue.length !== before
    }
    case 'video_open_output':
      return true
    /* ------------------------------ Phase 2B ncm ------------------------------ */
    case 'ncm_expand_paths': {
      const input = Array.isArray(args?.paths) ? (args.paths as unknown[]).map(String) : []
      const out: string[] = []
      for (const path of input) {
        if (/\.ncm$/i.test(path)) out.push(path)
        else if (path.trim()) {
          const dir = path.replace(/[\\/]+$/, '')
          out.push(`${dir}\\晴天.ncm`, `${dir}\\稻香.ncm`)
        }
      }
      return out
    }
    case 'ncm_enqueue': {
      const paths = Array.isArray(args?.paths) ? (args.paths as unknown[]).map(String) : []
      for (const path of paths) mockNcmQueue.push(buildMockNcmTask(path))
      return mockNcmQueue.map((task) => cloneMockNcmTask(task))
    }
    case 'ncm_start':
      mockNcmQueue = mockNcmQueue.map((task) =>
        task.status === 'waiting'
          ? { ...task, status: 'decrypting', progress: 50, startedAtMs: Date.now() }
          : task,
      )
      return mockNcmQueue.map((task) => cloneMockNcmTask(task))
    case 'ncm_get_queue':
      return mockNcmQueue.map((task) => cloneMockNcmTask(task))
    case 'ncm_cancel_all':
      mockNcmQueue = mockNcmQueue.map((task) =>
        task.status === 'waiting' || task.status === 'decrypting'
          ? { ...task, status: 'cancelled', finishedAtMs: Date.now() }
          : task,
      )
      return mockNcmQueue.map((task) => cloneMockNcmTask(task))
    case 'ncm_clear_finished':
      mockNcmQueue = mockNcmQueue.filter((task) => task.status === 'waiting' || task.status === 'decrypting')
      return mockNcmQueue.map((task) => cloneMockNcmTask(task))
    case 'ncm_remove_task': {
      const taskId = String(args?.taskId ?? '')
      mockNcmQueue = mockNcmQueue.filter((task) => task.id !== taskId)
      return mockNcmQueue.map((task) => cloneMockNcmTask(task))
    }
    case 'ncm_open_output':
      return true
    case 'ncm_get_engine_status':
      return buildMockNcmEngineStatus()
    /* ---------------------------- Phase 2B components ---------------------------- */
    case 'components_resolve': {
      const id = String(args?.id ?? '')
      const found = memoryComponents.find((component) => component.id === id)
      return {
        id,
        path: found?.installed ? `D:\\UsefulTool\\bin\\${id}\\${found.fileName}` : null,
        installed: Boolean(found?.installed),
        source: found?.installed ? 'managed' : 'missing',
        version: found?.installed ? found.version : null,
        versionSource: found?.installed ? 'manifest' : 'none',
      } satisfies ResolvedComponent
    }
    case 'components_check_versions':
      return memoryComponents.map((component) => ({ ...component }))
    /* --------------------------- Phase 2A-fix campus auth --------------------------- */
    case 'campus_auth_list_presets':
      return buildMockCampusPresets()
    case 'campus_auth_apply_preset': {
      const presetId = String(args?.presetId ?? '')
      const gatewayUrl = typeof args?.gatewayUrl === 'string' ? args.gatewayUrl.trim() : ''
      if (presetId === 'custom') return cloneCampusAuthTemplate(campusAuthTemplate)
      const preset = buildMockCampusPresets().find((item) => item.id === presetId)
      if (!preset?.template) throw new Error(`E_PRESET_UNKNOWN: 未知的网关协议预设 ${presetId}`)
      const next = cloneCampusAuthTemplate(preset.template)
      if (gatewayUrl) {
        const root = gatewayUrl.replace(/\/+$/, '')
        if (presetId === 'sangfor') {
          next.url = `${root}/ac_portal/login.php`
          next.headers = [
            { name: 'Content-Type', value: 'application/x-www-form-urlencoded; charset=UTF-8' },
            { name: 'X-Requested-With', value: 'XMLHttpRequest' },
            { name: 'Origin', value: root },
            { name: 'Referer', value: `${root}/ac_portal/` },
          ]
          next.form = [
            { name: 'opr', value: 'pwdLogin' },
            { name: 'userName', value: '{{account}}' },
            { name: 'pwd', value: '{{password|rc4_hex:timestamp_ms}}' },
            { name: 'auth_tag', value: '{{timestamp_ms}}' },
            { name: 'rememberPwd', value: '1' },
          ]
          next.presetId = 'sangfor'
        } else if (presetId === 'drcom') {
          next.url = `${root}/login.cgi`
          next.headers = next.headers.map((h) =>
            h.name.toLowerCase() === 'referer' ? { ...h, value: `${root}/a79.htm` } : h,
          )
          next.presetId = 'drcom'
        } else {
          next.url = gatewayUrl
        }
      }
      campusAuthTemplate = next
      campusAuthStatus = { ...campusAuthStatus, businessRejected: false }
      return cloneCampusAuthTemplate(next)
    }
    case 'campus_auth_list_probe_urls':
      return [
        { id: 'gstatic', name: 'Google generate_204', url: 'http://www.gstatic.com/generate_204' },
        { id: 'msftconnecttest', name: 'Microsoft NCSI redirect', url: 'http://www.msftconnecttest.com/redirect' },
      ] satisfies ProbeUrlPreset[]
    case 'campus_auth_get_network_settings':
      return { ...mockCampusAuthNetworkSettings }
    case 'campus_auth_set_network_settings': {
      const settings = (args?.settings ?? args) as Partial<CampusAuthNetworkSettings>
      mockCampusAuthNetworkSettings = {
        probeUrl:
          String(settings.probeUrl ?? mockCampusAuthNetworkSettings.probeUrl).trim() ||
          mockCampusAuthNetworkSettings.probeUrl,
        boundInterface: settings.boundInterface ? String(settings.boundInterface) : null,
      }
      return { ...mockCampusAuthNetworkSettings }
    }
    case 'campus_auth_list_network_adapters':
      return MOCK_NETWORK_ADAPTERS.map((adapter) => ({ ...adapter }))
    case 'campus_auth_diagnose_probe':
      return {
        boundInterface: mockCampusAuthNetworkSettings.boundInterface ?? null,
        boundInterfaceIpv4: null,
        localIpv4: '192.168.1.23',
        noProxy: true,
        probeUrl: mockCampusAuthNetworkSettings.probeUrl,
        results: [
          { url: mockCampusAuthNetworkSettings.probeUrl, outcome: 'online', statusCode: 204, location: null, error: null, elapsedMs: 28 },
          { url: 'http://www.msftconnecttest.com/redirect', outcome: 'online', statusCode: 200, location: null, error: null, elapsedMs: 35 },
        ],
        failReason: null,
        adapters: MOCK_NETWORK_ADAPTERS.map((adapter) => ({ ...adapter })),
      } satisfies DiagnoseProbeReport
    case 'campus_auth_diagnose_login':
      return {
        attempted: true,
        failReason: null,
        boundInterface: mockCampusAuthNetworkSettings.boundInterface ?? null,
        localIpv4: '192.168.1.23',
        noProxy: true,
        accountMasked: campusCredentialInfo.accountMasked || CAMPUS_DEFAULT_ACCOUNT_MASKED,
        url: campusAuthTemplate.url,
        method: campusAuthTemplate.method,
        headerKeys: campusAuthTemplate.headers.map((pair) => pair.name),
        formFieldNames: campusAuthTemplate.form.map((pair) => pair.name),
        formFields: campusAuthTemplate.form.map((pair) => ({ name: pair.name, valueMasked: '***' })),
        httpStatus: 200,
        decodedBody: '{"success":true,"msg":"认证成功"}',
        parsedSuccess: true,
        message: '认证成功',
        elapsedMs: 42,
      } satisfies DiagnoseLoginReport
    case 'plugin:dialog|open': {
      const options = (args?.options ?? {}) as Record<string, unknown>
      if (options.directory) return ['D:\\Music']
      if (options.multiple) return ['D:\\Music\\晴天.ncm', 'D:\\Music\\稻香.ncm']
      return ['D:\\Music\\晴天.ncm']
    }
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
    pickFiles: async (opts?: {
      filters?: { name: string; extensions: string[] }[]
      multiple?: boolean
      directory?: boolean
      title?: string
      defaultPath?: string
    }): Promise<string[]> => {
      if (!isTauri()) {
        if (opts?.directory) return ['D:\\Music']
        if (opts?.multiple) return ['D:\\Music\\晴天.ncm', 'D:\\Music\\稻香.ncm']
        return ['D:\\Music\\晴天.ncm']
      }
      const picked = await invoke<string | string[] | null>('plugin:dialog|open', {
        options: {
          directory: Boolean(opts?.directory),
          multiple: Boolean(opts?.multiple),
          title: opts?.title ?? (opts?.directory ? '选择目录' : '选择文件'),
          ...(opts?.filters ? { filters: opts.filters } : {}),
          ...(opts?.defaultPath ? { defaultPath: opts.defaultPath } : {}),
        },
      })
      if (Array.isArray(picked)) return picked
      return picked ? [picked] : []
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
    download: (id: string, force = false) => invoke<ComponentStatus | null>('components_download', { id, force }),
    cancel: (id: string) => invoke<boolean>('components_cancel_download', { id }),
    resolve: (id: string) => invoke<ResolvedComponent>('components_resolve', { id }),
    checkVersions: () => invoke<ComponentStatus[]>('components_check_versions'),
    onProgress: (handler: (payload: ComponentProgress) => void) =>
      listen<ComponentProgress>('useful-tool://component-progress', handler),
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
    listPresets: () => invoke<PresetInfo[]>('campus_auth_list_presets'),
    applyPreset: (presetId: string, gatewayUrl?: string) =>
      invoke<CampusAuthTemplate>('campus_auth_apply_preset', { presetId, gatewayUrl }),
    listProbeUrls: () => invoke<ProbeUrlPreset[]>('campus_auth_list_probe_urls'),
    getNetworkSettings: () => invoke<CampusAuthNetworkSettings>('campus_auth_get_network_settings'),
    setNetworkSettings: (settings: CampusAuthNetworkSettings) =>
      invoke<CampusAuthNetworkSettings>('campus_auth_set_network_settings', { settings }),
    listNetworkAdapters: () => invoke<NetworkAdapterInfo[]>('campus_auth_list_network_adapters'),
    diagnoseProbe: () => invoke<DiagnoseProbeReport>('campus_auth_diagnose_probe'),
    diagnoseLogin: () => invoke<DiagnoseLoginReport>('campus_auth_diagnose_login'),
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
  proxy: {
    getState: () => invoke<ProxyState>('proxy_get_state'),
    start: () => invoke<ProxyState>('proxy_start'),
    stop: () => invoke<ProxyState>('proxy_stop'),
    restart: () => invoke<ProxyState>('proxy_restart'),
    setMode: (mode: 'rule' | 'global' | 'direct' | string) => invoke<ProxyState>('proxy_set_mode', { mode }),
    selectNode: (group: string, name: string) => invoke<ProxyState>('proxy_select_node', { group, name }),
    delayTest: (group?: string) => invoke<ProxyNodeInfo[]>('proxy_delay_test', { group }),
    refreshState: () => invoke<ProxyState>('proxy_refresh_state'),
    setSystemProxy: (enabled: boolean) => invoke<ProxyState>('proxy_set_system_proxy', { enabled }),
    setTun: (enabled: boolean) => invoke<ProxyState>('proxy_set_tun', { enabled }),
    cleanupStale: () => invoke<ProxyState>('proxy_cleanup_stale'),
    subscriptionsList: () => invoke<SubscriptionProfile[]>('proxy_subscriptions_list'),
    subscriptionSave: (input: SubscriptionProfileInput) =>
      invoke<SubscriptionProfile>('proxy_subscription_save', {
        profile: input,
        id: input.id,
        name: input.name,
        url: input.url,
        yaml: input.yaml,
      }),
    subscriptionDelete: (id: string) => invoke<SubscriptionProfile[]>('proxy_subscription_delete', { id }),
    subscriptionSelect: (id: string) => invoke<SubscriptionProfile>('proxy_subscription_select', { id }),
    subscriptionUpdate: (id: string) => invoke<SubscriptionProfile>('proxy_subscription_update', { id }),
    importYaml: (name: string, content: string) => invoke<SubscriptionProfile>('proxy_import_yaml', { name, content }),
    onStatus: (handler: (state: ProxyState) => void) => listen<ProxyState>('useful-tool://proxy-status', handler),
    onTraffic: (handler: (sample: TrafficSample) => void) => listen<TrafficSample>('useful-tool://proxy-traffic', handler),
  },
  downloader: {
    getState: () => invoke<Aria2State>('aria2_get_state'),
    start: () => invoke<Aria2State>('aria2_start'),
    stop: () => invoke<Aria2State>('aria2_stop'),
    restart: () => invoke<Aria2State>('aria2_restart'),
    listTasks: () => invoke<Aria2Task[]>('aria2_list_tasks'),
    getTask: (gid: string) => invoke<Aria2Task>('aria2_get_task', { gid }),
    addUri: (request: AddUriRequest) => invoke<string>('aria2_add_uri', { request }),
    addTorrent: (torrentBase64: string, dir?: string) => invoke<string>('aria2_add_torrent', { torrentBase64, dir }),
    taskAction: (gid: string, action: Aria2TaskAction) => invoke<void>('aria2_task_action', { gid, action }),
    pause: (gid: string) => invoke<void>('aria2_pause', { gid }),
    unpause: (gid: string) => invoke<void>('aria2_unpause', { gid }),
    remove: (gid: string) => invoke<void>('aria2_remove', { gid }),
    forceRemove: (gid: string) => invoke<void>('aria2_force_remove', { gid }),
    getGlobalStat: () => invoke<Aria2GlobalStat>('aria2_get_global_stat'),
    setGlobalLimit: (downloadKbps: number, uploadKbps: number) =>
      invoke<void>('aria2_set_global_limit', { downloadKbps, uploadKbps }),
    changeGlobalOption: (downloadKbps?: number, uploadKbps?: number, options?: Record<string, unknown>) =>
      invoke<void>('aria2_change_global_option', { downloadKbps, uploadKbps, options }),
    syncTrackers: () => invoke<TrackerSyncResult>('aria2_sync_trackers'),
    getTrackers: () => invoke<string[]>('aria2_get_trackers'),
    openTaskFolder: (gid: string) => invoke<boolean>('aria2_open_task_folder', { gid }),
    onStatus: (handler: (state: unknown) => void) => listen('useful-tool://aria2-status', handler),
  },
  video: {
    engineStatus: () => invoke<VideoEngineStatus>('video_get_engine_status'),
    parseUrl: (url: string) => invoke<VideoInfo>('video_parse_url', { url }),
    enqueueDownload: (request: VideoDownloadRequest) => invoke<VideoTask>('video_enqueue_download', { request }),
    cancel: (taskId: string) => invoke<boolean>('video_cancel', { taskId }),
    getQueue: () => invoke<VideoTask[]>('video_get_queue'),
    clearFinished: () => invoke<number>('video_clear_finished'),
    removeTask: (taskId: string) => invoke<boolean>('video_remove_task', { taskId }),
    openOutput: (taskId?: string) => invoke<boolean>('video_open_output', { taskId }),
    onTask: (handler: (task: VideoTask) => void) => listen<VideoTask>('useful-tool://video-task', handler),
    onLog: (handler: (event: VideoLogEvent) => void) => listen<VideoLogEvent>('useful-tool://video-log', handler),
    onQueue: (handler: (queue: VideoTask[]) => void) => listen<VideoTask[]>('useful-tool://video-queue', handler),
  },
  ncm: {
    expandPaths: (paths: string[]) => invoke<string[]>('ncm_expand_paths', { paths }),
    enqueue: (paths: string[]) => invoke<NcmTask[]>('ncm_enqueue', { paths }),
    start: () => invoke<NcmTask[]>('ncm_start'),
    getQueue: () => invoke<NcmTask[]>('ncm_get_queue'),
    cancelAll: () => invoke<NcmTask[]>('ncm_cancel_all'),
    clearFinished: () => invoke<NcmTask[]>('ncm_clear_finished'),
    removeTask: (taskId: string) => invoke<NcmTask[]>('ncm_remove_task', { taskId }),
    openOutput: (taskId?: string) => invoke<boolean>('ncm_open_output', { taskId }),
    engineStatus: () => invoke<NcmEngineStatus>('ncm_get_engine_status'),
    onTask: (handler: (task: NcmTask) => void) => listen<NcmTask>('useful-tool://ncm-task', handler),
    onQueue: (handler: (queue: NcmTask[]) => void) => listen<NcmTask[]>('useful-tool://ncm-queue', handler),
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
