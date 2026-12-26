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

export interface LogsExportOptions {
  /** 目标文件或目录；缺省写入 `<dataDir>/logs/export-<timestamp>.log`。 */
  path?: string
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
    manifestSha256?: string | null
    reauthRequired: boolean
  }

  /** Phase 2D-1：本地插件检查/安装预检结果（PluginView 附带 manifest SHA-256）。 */
  export interface PluginInspection extends PluginView {
    manifestSha256: string
  }

  export interface PluginHttpRequest {
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
  }

  export interface PluginHttpResponse {
    status: number
    headers: Record<string, string>
    body: string
  }

  export interface PluginCacheDownload {
    path: string
    bytes: number
    contentType: string
  }

  export interface PluginDialogOptions {
    directory?: boolean
    multiple?: boolean
    title?: string
    defaultName?: string
  }

  export interface PluginDialogResult {
    paths: string[]
  }

  export interface PluginAuthorizedImage {
    name: string
    path: string
    size: number
    modified: number
  }

  export interface PluginAuthorizedImageData {
    dataUrl: string
    width: number
    height: number
  }

export interface SidecarStatus {
  name: string
  pid?: number | null
  running: boolean
  port?: number | null
  startedAt: number
}

/** M4 环境自检单项状态。 */
export type EnvHealthStatus = 'ok' | 'warn' | 'error'

export interface EnvHealthItem {
  key: string
  label: string
  status: EnvHealthStatus
  message: string
  suggestion: string
}

export interface DragDropPayload {
  paths: string[]
}

export interface DragDropEventPayload {
  type: 'enter' | 'over' | 'leave' | 'drop'
  position: { x: number; y: number } | null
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
  /** 待机/系统缓存释放量（MB）；旧后端可能不返回。 */
  cacheFreedMb?: number
  /** 待机列表估算释放量（MB）；旧后端可能不返回。 */
  standbyFreedMb?: number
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

/* -------------------------------------------------------------------------- */
/* Phase 2C — 剪贴板历史 / 云盘 / 格式转换 / 书签管理                          */
/* -------------------------------------------------------------------------- */

export interface ClipEntry {
  id: string
  kind: string
  content: string
  preview: string
  source: string
  timestampMs: number
  pinned: boolean
  sizeBytes: number
  imagePath?: string | null
  thumbPath?: string | null
  files: string[]
}

export interface ClipboardSettings {
  enabled: boolean
  maxItems: number
  ignorePasswordManagers: boolean
  sensitiveApps: string[]
  maxImageBytes: number
  maxImageCacheBytes: number
}

export interface ClipboardState {
  enabled: boolean
  itemCount: number
  pinnedCount: number
  maxItems: number
  ignorePasswordManagers: boolean
  sensitiveApps: string[]
  dbPath: string
  imageDir: string
  totalBytes: number
  maxImageBytes: number
  maxImageCacheBytes: number
  listenerActive: boolean
}

export interface CloudDriveState {
  pluginEnabled: boolean
  installed: boolean
  running: boolean
  pid?: number | null
  port: number
  listenUrl: string
  allowLan: boolean
  webdavEnabled: boolean
  webdavUrl?: string | null
  webdavPath: string
  adminInitialized: boolean
  version?: string | null
  dataDir: string
  lastError?: string | null
}

export interface CloudStorage {
  id: string
  mountPath: string
  driver: string
  status: string
  order: number
  remark: string
  disabled: boolean
  totalSpace: number
  usedSpace: number
  error?: string | null
  raw?: Record<string, unknown> | null
}

export type OpenListDriverFieldType =
  | 'text'
  | 'textarea'
  | 'boolean'
  | 'number'
  | 'select'
  | 'file'
  | 'folder'

export interface OpenListDriverField {
  name: string
  type: OpenListDriverFieldType
  default: string
  options: string
  required: boolean
  help: string
  group: 'common' | 'additional'
}

export interface OpenListDriverInfo {
  name: string
  driver: string
  description: string
  config?: Record<string, unknown> | null
  fields: OpenListDriverField[]
}

export interface CloudFileItem {
  name: string
  size: number
  isDir: boolean
  modified: string
  created: string
  sign: string
  thumb: string
  type: string
  hash: string
  parent: string
  path: string
}

export interface CloudListResult {
  content: CloudFileItem[]
  total: number
  page: number
  perPage: number
  readOnly: boolean
  write: boolean
  provider: string
}

export interface CloudSearchResult {
  content: CloudFileItem[]
  total: number
  page: number
  perPage: number
}

export interface CloudLinkResult {
  name: string
  rawUrl: string
  size: number
  isDir: boolean
  sign?: string | null
}

export interface WebDavStatus {
  enabled: boolean
  running: boolean
  url?: string | null
  path: string
  port: number
}

export interface ConverterEngineStatus {
  pluginEnabled: boolean
  ffmpegAvailable: boolean
  ffmpegPath?: string | null
  ffmpegVersion?: string | null
  pandocAvailable: boolean
  pandocPath?: string | null
  pandocVersion?: string | null
  message: string
}

export interface ConverterFileInfo {
  path: string
  name: string
  ext: string
  kind: string
  sizeBytes: number
  suggestedTargets: string[]
}

export interface ConvertRequest {
  inputPath: string
  targetFormat: string
  outputDir?: string | null
  conflictPolicy?: string | null
  sameSource?: boolean | null
  quality?: number | null
  maxWidth?: number | null
  maxHeight?: number | null
  audioBitrateKbps?: number | null
  videoBitrateKbps?: number | null
}

export interface ConvertTask {
  id: string
  sourcePath: string
  outputPath?: string | null
  fileName: string
  kind: string
  fromFormat: string
  targetFormat: string
  status: string
  progress: number
  speed: number
  speedText: string
  etaSec?: number | null
  error?: string | null
  message?: string | null
  createdAtMs: number
  startedAtMs?: number | null
  finishedAtMs?: number | null
  sizeBytes: number
  outputSizeBytes?: number | null
  engine: string
}

export interface BookmarkSource {
  id: string
  browser: string
  profile: string
  name: string
  kind: string
  path: string
  count: number
  exists: boolean
}

export interface BookmarkEntry {
  id: string
  sourceId: string
  title: string
  url: string
  folder: string
  source: string
  addedAtMs?: number | null
  status: string
  httpStatus?: number | null
  finalUrl?: string | null
  error?: string | null
  duplicate: boolean
  duplicateOf?: string | null
  pinned: boolean
}

export interface BookmarkScanSummary {
  total: number
  ok: number
  redirect: number
  dead: number
  restricted: number
  duplicates: number
  elapsedMs: number
}

export interface BookmarkScanProgress {
  scanned: number
  total: number
  ok: number
  redirect: number
  dead: number
  restricted: number
  duplicates: number
  done: boolean
  currentUrl?: string | null
}

export interface BookmarkCleanResult {
  removed: number
  remaining: number
  backupPath: string
  browserRunning: boolean
}

export interface BookmarkBackupInfo {
  fileName: string
  path: string
  browser: string
  profile: string
  timestampMs: number
  sizeBytes: number
}

export interface PinnedBookmark {
  id: string
  title: string
  url: string
  domain: string
  addedAtMs: number
}

export interface BrowserRunningInfo {
  browser: string
  running: boolean
  processes: string[]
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
  ['mihomo', 'mihomo', '1.19.36', 'core', 'mihomo.exe', 18.4],
  ['aria2c', 'aria2c', '1.37.0', 'core', 'aria2c.exe', 5.2],
  ['openlist', 'OpenList', '4.2.10', 'core', 'openlist.exe', 57.2],
  ['ytdlp', 'yt-dlp', '2026.12.12', 'core', 'yt-dlp.exe', 3.1],
  ['ncmdump', 'ncmdump', '2.0.1', 'core', 'ncmdump.exe', 1.2],
  ['ffmpeg', 'ffmpeg', '7.1.1', 'heavy', 'ffmpeg.exe', 186],
  ['pandoc', 'pandoc', '3.15', 'heavy', 'pandoc.exe', 44.1],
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

/** M4 环境自检演示数据：与组件列表/端口演示保持一致。 */
function buildMockEnvHealthItems(): EnvHealthItem[] {
  const ports: EnvHealthItem[] = [
    { key: 'port-7890', label: 'mihomo 代理端口 7890', status: 'ok', message: '端口 7890 由本应用（mihomo）占用，运行正常', suggestion: '' },
    { key: 'port-6800', label: 'aria2 下载端口 6800', status: 'ok', message: '端口 6800 由本应用（aria2c）占用，运行正常', suggestion: '' },
    { key: 'port-5244', label: 'OpenList 网盘端口 5244', status: 'ok', message: '端口 5244 由本应用（OpenList）占用，运行正常', suggestion: '' },
  ]
  const components: EnvHealthItem[] = memoryComponents.map((component) => ({
    key: `component-${component.id}`,
    label: component.name,
    status: component.installed ? 'ok' : 'warn',
    message: component.installed ? `已安装 · v${component.version}` : '未安装（需要时可在组件管理下载）',
    suggestion: component.installed ? '' : `前往「组件管理」下载 ${component.fileName}`,
  }))
  return [
    ...ports,
    ...components,
    {
      key: 'data-dir',
      label: '数据目录读写权限',
      status: 'ok',
      message: '数据目录可读写：D:\\UsefulTool\\data',
      suggestion: '',
    },
    {
      key: 'ut-helper',
      label: 'ut-helper 提权助手',
      status: 'warn',
      message: '未找到 ut-helper.exe，TUN 模式与部分系统维护功能不可用',
      suggestion: '请确认安装包完整解压；开发环境请先构建 crates/ut-helper 并把产物放到应用目录',
    },
  ]
}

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
    manifestSha256: null,
    reauthRequired: false,
  }
})

const MOCK_WALLPAPER_VIEW: PluginView = {
  id: 'useful.wallpaper',
  name: '今日壁纸',
  version: '1.0.0',
  description: 'Bing 每日一图、Wallhaven 精选与本地画册，一键设置桌面与锁屏壁纸。',
  entry: 'ui/index.html',
  permissions: ['system.wallpaper', 'http.proxy', 'storage.kv', 'fs.read', 'fs.write', 'dialog.open', 'tray.notify', 'theme.tokens'],
  hostApi: ['theme.tokens', 'tray.notify', 'dialog.open', 'storage.kv', 'system.wallpaper', 'http.proxy'],
  sidebar: { label: '今日壁纸', icon: 'image', order: 40, defaultPinned: true, group: 'extra' },
  allowedHosts: ['cn.bing.com', 'www.bing.com', 'th.bing.com', '*.bing.net', 'wallhaven.cc', 'w.wallhaven.cc', 'th.wallhaven.cc'],
  enabled: true,
  valid: true,
  errors: [],
  dir: 'D:\\UsefulTool\\data\\plugins\\useful.wallpaper',
  origin: 'local',
  capabilityScope: 'sandbox',
  nativeBindings: [],
  keywords: ['壁纸', '今日壁纸', 'wallpaper', 'bing', 'wallhaven', '桌面', '锁屏', '每日'],
  policyBlocked: false,
  policyErrors: [],
  dashboardWidgets: [
    {
      id: 'daily-wallpaper',
      title: '今日壁纸',
      description: '桌面与锁屏精选画框，一键换图。',
      entry: 'widgets/daily-wallpaper.html',
      surface: 'telemetry',
      supportedSizes: ['1x1', '2x1', '2x2'],
      defaultSize: '2x1',
      defaultVisible: false,
      order: 120,
      refreshMode: 'manual',
      actions: ['next-wallpaper', 'apply-desktop', 'toggle-favorite'],
    },
  ],
  trayItems: [
    { id: 'next-wallpaper', label: '换一张壁纸', kind: 'action', actionId: 'next-wallpaper', defaultVisible: true, order: 60 },
    { id: 'auto-rotate', label: '每日自动换壁纸', kind: 'toggle', actionId: 'toggle-auto-rotate', defaultVisible: false, order: 70 },
  ],
  manifestSha256: 'a2d208174142711263833cd256de2554d87753adee2f14406d41a6e5014a2a22',
  reauthRequired: false,
}

let mockLocalPluginViews: PluginView[] = []
const mockPluginKv: Record<string, Record<string, unknown>> = {}
const MOCK_WALLPAPER_IMAGE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl9sAAAAASUVORK5CYII='

const MOCK_NATIVE_PLUGIN_VIEW: PluginView = {
  ...MOCK_WALLPAPER_VIEW,
  id: 'local.evil-native',
  name: '本地原生演示插件',
  version: '0.1.0',
  description: '用于测试 StrictSandboxPolicy 拦截本地 native 插件的演示包。',
  entry: 'ui/index.html',
  permissions: [],
  hostApi: ['theme.tokens'],
  sidebar: { label: '本地原生演示', icon: 'puzzle', order: 900, defaultPinned: false, group: 'extra' },
  allowedHosts: [],
  dashboardWidgets: [],
  trayItems: [],
  capabilityScope: 'native',
  nativeBindings: ['helper:network'],
  policyBlocked: false,
  policyErrors: [],
}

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
    cacheFreedMb: typeof value.cacheFreedMb === 'number' ? value.cacheFreedMb : undefined,
    standbyFreedMb: typeof value.standbyFreedMb === 'number' ? value.standbyFreedMb : undefined,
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

/* -------------------------------------------------------------------------- */
/* Phase 2C browser-demo fixtures (clipboard / cloud / converter / bookmarks)  */
/* -------------------------------------------------------------------------- */

function cloneClipEntry(entry: ClipEntry): ClipEntry {
  return { ...entry, files: [...entry.files] }
}

let mockClipboardSeq = 0

let mockClipboardEntries: ClipEntry[] = [
  {
    id: 'clip-demo-1',
    kind: 'link',
    content: 'https://github.com/LinOcean/useful-tool',
    preview: 'https://github.com/LinOcean/useful-tool',
    source: 'Chrome',
    timestampMs: Date.now() - 60_000,
    pinned: true,
    sizeBytes: 38,
    imagePath: null,
    thumbPath: null,
    files: [],
  },
  {
    id: 'clip-demo-2',
    kind: 'code',
    content: 'pnpm exec tsc --noEmit',
    preview: 'pnpm exec tsc --noEmit',
    source: 'Windows Terminal',
    timestampMs: Date.now() - 5 * 60_000,
    pinned: false,
    sizeBytes: 21,
    imagePath: null,
    thumbPath: null,
    files: [],
  },
  {
    id: 'clip-demo-3',
    kind: 'text',
    content: '明天 10:00 组会，3F 东会议室',
    preview: '明天 10:00 组会，3F 东会议室',
    source: '微信',
    timestampMs: Date.now() - 15 * 60_000,
    pinned: false,
    sizeBytes: 44,
    imagePath: null,
    thumbPath: null,
    files: [],
  },
  {
    id: 'clip-demo-4',
    kind: 'image',
    content: '屏幕截图 · 1440 × 900',
    preview: '屏幕截图 · 1440 × 900',
    source: '截图工具',
    timestampMs: Date.now() - 23 * 60_000,
    pinned: false,
    sizeBytes: 1_258_291,
    imagePath: 'D:\\UsefulTool\\data\\clipboard\\images\\demo-4.png',
    thumbPath: 'D:\\UsefulTool\\data\\clipboard\\images\\demo-4-thumb.png',
    files: [],
  },
  {
    id: 'clip-demo-5',
    kind: 'files',
    content: 'D:\\Downloads\\useful-tool-demo.zip',
    preview: 'useful-tool-demo.zip 等 2 个文件',
    source: '文件资源管理器',
    timestampMs: Date.now() - 40 * 60_000,
    pinned: true,
    sizeBytes: 48_000_000,
    imagePath: null,
    thumbPath: null,
    files: ['D:\\Downloads\\useful-tool-demo.zip', 'D:\\Downloads\\notes.md'],
  },
]

let mockClipboardState: ClipboardState = {
  enabled: true,
  itemCount: mockClipboardEntries.length,
  pinnedCount: mockClipboardEntries.filter((entry) => entry.pinned).length,
  maxItems: 500,
  ignorePasswordManagers: true,
  sensitiveApps: ['1Password', 'Bitwarden', 'KeePass', 'KeePassXC', 'LastPass', '微信', '支付宝'],
  dbPath: 'D:\\UsefulTool\\data\\clipboard\\history.db',
  imageDir: 'D:\\UsefulTool\\data\\clipboard\\images',
  totalBytes: 0,
  maxImageBytes: 8_388_608,
  maxImageCacheBytes: 268_435_456,
  listenerActive: true,
}

function buildMockClipboardState(): ClipboardState {
  return {
    ...mockClipboardState,
    itemCount: mockClipboardEntries.length,
    pinnedCount: mockClipboardEntries.filter((entry) => entry.pinned).length,
    totalBytes: mockClipboardEntries.reduce((sum, entry) => sum + entry.sizeBytes, 0),
  }
}

function listMockClipboardEntries(query?: string, kind?: string, limit?: number): ClipEntry[] {
  const keyword = (query ?? '').trim().toLowerCase()
  const filterKind = (kind ?? '').trim().toLowerCase()
  let rows = mockClipboardEntries.filter((entry) => {
    if (filterKind && filterKind !== 'all' && entry.kind !== filterKind) return false
    if (!keyword) return true
    const haystack = `${entry.content}\n${entry.preview}\n${entry.source}\n${entry.files.join('\n')}`
    return haystack.toLowerCase().includes(keyword)
  })
  rows = [...rows].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.timestampMs - a.timestampMs)
  if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
    rows = rows.slice(0, Math.floor(limit))
  }
  return rows.map(cloneClipEntry)
}

function buildMockClipEntry(text: string, source?: string, kind?: string): ClipEntry {
  mockClipboardSeq += 1
  const content = text || `浏览器演示剪贴板内容 ${mockClipboardSeq}`
  const inferredKind = /^https?:\/\/\S+$/i.test(content.trim()) ? 'link' : 'text'
  return {
    id: `clip-demo-${mockClipboardSeq + 100}`,
    kind: (kind ?? '').trim() || inferredKind,
    content,
    preview: content.length > 120 ? `${content.slice(0, 117)}...` : content,
    source: (source ?? '').trim() || '浏览器演示',
    timestampMs: Date.now(),
    pinned: false,
    sizeBytes: new TextEncoder().encode(content).length,
    imagePath: null,
    thumbPath: null,
    files: [],
  }
}

let mockCloudState: CloudDriveState = {
  pluginEnabled: true,
  installed: true,
  running: true,
  pid: 7588,
  port: 5244,
  listenUrl: 'http://127.0.0.1:5244',
  allowLan: false,
  webdavEnabled: true,
  webdavUrl: 'http://127.0.0.1:5244/dav',
  webdavPath: '/dav',
  adminInitialized: true,
  version: '4.2.10',
  dataDir: 'D:\\UsefulTool\\data\\openlist',
  lastError: null,
}

function cloneMockCloudState(): CloudDriveState {
  return { ...mockCloudState }
}

function updateMockCloudState(patch: Partial<CloudDriveState>): CloudDriveState {
  mockCloudState = { ...mockCloudState, ...patch }
  return cloneMockCloudState()
}

let mockCloudMounts: CloudStorage[] = [
  {
    id: 'mount-demo-1',
    mountPath: '/阿里云盘',
    driver: 'AliyundriveOpen',
    status: 'work',
    order: 0,
    remark: '演示挂载点',
    disabled: false,
    totalSpace: 2_147_483_648_000,
    usedSpace: 386_547_000_000,
  },
  {
    id: 'mount-demo-2',
    mountPath: '/本地资料',
    driver: 'Local',
    status: 'work',
    order: 1,
    remark: 'D:\\UsefulTool\\data',
    disabled: false,
    totalSpace: 512_000_000_000,
    usedSpace: 96_000_000_000,
  },
  {
    id: 'mount-demo-3',
    mountPath: '/OneDrive',
    driver: 'Onedrive',
    status: 'disabled',
    order: 2,
    remark: '未启用',
    disabled: true,
    totalSpace: 1_099_511_627_776,
    usedSpace: 0,
  },
]

function cloneMockCloudMounts(): CloudStorage[] {
  return mockCloudMounts.map((mount) => ({ ...mount }))
}

const MOCK_DRIVER_LIST: OpenListDriverInfo[] = [
  {
    name: 'Local',
    driver: 'Local',
    description: '本机磁盘目录（本地存储）',
    config: { name: 'Local', local_sort: true, only_proxy: false },
    fields: [
      { name: 'mount_path', type: 'text', default: '', options: '', required: true, help: '挂载到 OpenList 的虚拟路径，例如 /本地资料', group: 'common' },
      { name: 'order', type: 'number', default: '0', options: '', required: false, help: '挂载排序，数字越小越靠前', group: 'common' },
      { name: 'remark', type: 'text', default: '', options: '', required: false, help: '给这个挂载起一个显示名称', group: 'common' },
      { name: 'root_folder_path', type: 'folder', default: '', options: '', required: true, help: '要挂载的本地目录绝对路径', group: 'additional' },
    ],
  },
  {
    name: 'AliyundriveOpen',
    driver: 'AliyundriveOpen',
    description: '阿里云盘 Open 授权（refresh token）',
    config: { name: 'AliyundriveOpen', only_proxy: true },
    fields: [
      { name: 'mount_path', type: 'text', default: '', options: '', required: true, help: '挂载到 OpenList 的虚拟路径', group: 'common' },
      { name: 'order', type: 'number', default: '0', options: '', required: false, help: '', group: 'common' },
      { name: 'remark', type: 'text', default: '', options: '', required: false, help: '', group: 'common' },
      { name: 'refresh_token', type: 'textarea', default: '', options: '', required: true, help: '阿里云盘 Open 的 refresh token', group: 'additional' },
      { name: 'root_folder_id', type: 'text', default: '', options: '', required: false, help: '根目录 ID，留空默认 root', group: 'additional' },
      { name: 'use_online_api', type: 'boolean', default: 'true', options: '', required: false, help: '使用 Open API 而不是网页 API', group: 'additional' },
    ],
  },
  {
    name: 'BaiduNetdisk',
    driver: 'BaiduNetdisk',
    description: '百度网盘（Cookie 授权）',
    config: { name: 'BaiduNetdisk', only_proxy: true },
    fields: [
      { name: 'mount_path', type: 'text', default: '', options: '', required: true, help: '', group: 'common' },
      { name: 'remark', type: 'text', default: '', options: '', required: false, help: '', group: 'common' },
      { name: 'cookie', type: 'textarea', default: '', options: '', required: true, help: '网页版 Cookie，注意包含 BDUSS', group: 'additional' },
      { name: 'root_folder_path', type: 'text', default: '/', options: '', required: false, help: '根目录路径', group: 'additional' },
    ],
  },
  {
    name: 'Quark',
    driver: 'Quark',
    description: '夸克网盘（Cookie 授权）',
    config: { name: 'Quark', only_proxy: true },
    fields: [
      { name: 'mount_path', type: 'text', default: '', options: '', required: true, help: '', group: 'common' },
      { name: 'remark', type: 'text', default: '', options: '', required: false, help: '', group: 'common' },
      { name: 'cookie', type: 'textarea', default: '', options: '', required: true, help: '夸克网页版 Cookie', group: 'additional' },
    ],
  },
  {
    name: 'Onedrive',
    driver: 'Onedrive',
    description: 'Microsoft OneDrive / SharePoint（OAuth）',
    config: { name: 'Onedrive', only_proxy: true },
    fields: [
      { name: 'mount_path', type: 'text', default: '', options: '', required: true, help: '', group: 'common' },
      { name: 'remark', type: 'text', default: '', options: '', required: false, help: '', group: 'common' },
      { name: 'refresh_token', type: 'textarea', default: '', options: '', required: true, help: 'OAuth refresh token', group: 'additional' },
      { name: 'is_sharepoint', type: 'boolean', default: 'false', options: '', required: false, help: '是否挂载 SharePoint 站点', group: 'additional' },
    ],
  },
  {
    name: 'WebDav',
    driver: 'WebDav',
    description: '通用 WebDAV 协议',
    config: { name: 'WebDav' },
    fields: [
      { name: 'mount_path', type: 'text', default: '', options: '', required: true, help: '', group: 'common' },
      { name: 'remark', type: 'text', default: '', options: '', required: false, help: '', group: 'common' },
      { name: 'url', type: 'text', default: '', options: '', required: true, help: 'WebDAV 服务地址，例如 https://dav.example.com', group: 'additional' },
      { name: 'username', type: 'text', default: '', options: '', required: true, help: '', group: 'additional' },
      { name: 'password', type: 'text', default: '', options: '', required: true, help: '', group: 'additional' },
      { name: 'vendor', type: 'select', default: 'other', options: 'other,sharepoint', required: false, help: '服务商预设', group: 'additional' },
    ],
  },
  {
    name: 'SMB',
    driver: 'SMB',
    description: '局域网 SMB / Samba 共享',
    config: { name: 'SMB' },
    fields: [
      { name: 'mount_path', type: 'text', default: '', options: '', required: true, help: '', group: 'common' },
      { name: 'remark', type: 'text', default: '', options: '', required: false, help: '', group: 'common' },
      { name: 'host', type: 'text', default: '', options: '', required: true, help: '主机名或 IP', group: 'additional' },
      { name: 'username', type: 'text', default: '', options: '', required: false, help: '', group: 'additional' },
      { name: 'password', type: 'text', default: '', options: '', required: false, help: '', group: 'additional' },
      { name: 'share_name', type: 'text', default: '', options: '', required: true, help: '共享文件夹名称', group: 'additional' },
    ],
  },
  {
    name: 'S3',
    driver: 'S3',
    description: 'S3 兼容对象存储',
    config: { name: 'S3' },
    fields: [
      { name: 'mount_path', type: 'text', default: '', options: '', required: true, help: '', group: 'common' },
      { name: 'remark', type: 'text', default: '', options: '', required: false, help: '', group: 'common' },
      { name: 'endpoint', type: 'text', default: '', options: '', required: true, help: 'S3 Endpoint', group: 'additional' },
      { name: 'bucket', type: 'text', default: '', options: '', required: true, help: 'Bucket 名称', group: 'additional' },
      { name: 'access_key_id', type: 'text', default: '', options: '', required: true, help: '', group: 'additional' },
      { name: 'secret_access_key', type: 'text', default: '', options: '', required: true, help: '', group: 'additional' },
    ],
  },
]

const MOCK_CLOUD_FILE_TABLE: CloudFileItem[] = [
  { name: '文档', size: 0, isDir: true, modified: '2026-12-20T10:24:00+08:00', created: '2026-12-01T09:00:00+08:00', sign: '', thumb: '', type: 'folder', hash: '', parent: '', path: '' },
  { name: '图片', size: 0, isDir: true, modified: '2026-12-18T16:40:00+08:00', created: '2026-11-12T14:20:00+08:00', sign: '', thumb: '', type: 'folder', hash: '', parent: '', path: '' },
  { name: '年度报告-2026.pdf', size: 2_412_544, isDir: false, modified: '2026-12-22T09:12:00+08:00', created: '2026-12-22T09:12:00+08:00', sign: 'demo-sign-report', thumb: '', type: 'file', hash: 'a1b2c3d4', parent: '', path: '' },
  { name: 'useful-tool-demo.zip', size: 48_000_000, isDir: false, modified: '2026-12-21T20:05:00+08:00', created: '2026-12-21T20:05:00+08:00', sign: 'demo-sign-zip', thumb: '', type: 'file', hash: 'e5f6a7b8', parent: '', path: '' },
  { name: 'README.md', size: 4_096, isDir: false, modified: '2026-12-19T11:30:00+08:00', created: '2026-12-19T11:30:00+08:00', sign: 'demo-sign-readme', thumb: '', type: 'file', hash: 'c9d0e1f2', parent: '', path: '' },
  { name: '演示视频.mp4', size: 126_877_696, isDir: false, modified: '2026-12-17T18:22:00+08:00', created: '2026-12-17T18:22:00+08:00', sign: 'demo-sign-video', thumb: '', type: 'file', hash: '3a4b5c6d', parent: '', path: '' },
]

function buildMockCloudFileItems(path: string): CloudFileItem[] {
  const normalized = path === '/' ? '/' : path.replace(/\/+$/, '')
  return MOCK_CLOUD_FILE_TABLE.map((file) => ({
    ...file,
    parent: normalized,
    path: normalized === '/' ? `/${file.name}` : `${normalized}/${file.name}`,
  }))
}

function buildMockCloudListResult(path: string, page: number, perPage: number): CloudListResult {
  const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1
  const safePerPage = Number.isFinite(perPage) && perPage > 0 ? Math.floor(perPage) : 100
  const content = buildMockCloudFileItems(path)
  return {
    content: content.slice((safePage - 1) * safePerPage, safePage * safePerPage),
    total: content.length,
    page: safePage,
    perPage: safePerPage,
    readOnly: false,
    write: true,
    provider: 'OpenList v4.2.10',
  }
}

function buildMockCloudSearchResult(keyword: string, path: string, page: number, perPage: number): CloudSearchResult {
  const needle = keyword.trim().toLowerCase()
  const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1
  const safePerPage = Number.isFinite(perPage) && perPage > 0 ? Math.floor(perPage) : 50
  const matched = buildMockCloudFileItems(path).filter((item) => item.name.toLowerCase().includes(needle))
  return {
    content: matched.slice((safePage - 1) * safePerPage, safePage * safePerPage),
    total: matched.length,
    page: safePage,
    perPage: safePerPage,
  }
}

function buildMockCloudLink(path: string): CloudLinkResult {
  const name = path.split('/').filter(Boolean).pop() || '根目录'
  const file = MOCK_CLOUD_FILE_TABLE.find((item) => item.name === name)
  return {
    name,
    rawUrl: `http://127.0.0.1:5244/d${path.startsWith('/') ? path : `/${path}`}`,
    size: file?.size ?? 0,
    isDir: file?.isDir ?? false,
    sign: 'demo-sign',
  }
}

const MOCK_CONVERTER_TARGETS: Record<string, string[]> = {
  image: ['PNG', 'JPG', 'WebP', 'BMP', 'ICO', 'GIF', 'TIFF'],
  audio: ['MP3', 'WAV', 'FLAC', 'AAC', 'OGG'],
  video: ['MP4', 'MKV', 'WebM', 'GIF'],
  doc: ['HTML', 'TXT', 'DOCX', 'EPUB', 'Markdown'],
  data: ['JSON', 'YAML', 'TOML', 'CSV'],
}

function mockConvertKind(ext: string): string {
  const lower = ext.trim().replace(/^\./, '').toLowerCase()
  if (['png', 'jpg', 'jpeg', 'webp', 'bmp', 'ico', 'gif', 'tif', 'tiff'].includes(lower)) return 'image'
  if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'opus', 'wma', 'aif', 'aiff', 'alac'].includes(lower)) return 'audio'
  if (['mp4', 'mkv', 'webm', 'mov', 'avi', 'wmv', 'flv', 'm4v', 'ts', 'mpeg', 'mpg', '3gp', 'ogv'].includes(lower)) return 'video'
  if (['md', 'markdown', 'html', 'htm', 'txt', 'docx', 'doc', 'odt', 'rtf', 'epub', 'tex', 'latex', 'rst', 'org', 'pdf'].includes(lower)) return 'doc'
  return 'data'
}

function buildMockConverterFileInfo(path: string): ConverterFileInfo {
  const name = path.split(/[\\/]/).pop() || path
  const ext = name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : ''
  const kind = mockConvertKind(ext)
  return {
    path,
    name,
    ext,
    kind,
    sizeBytes: 12_582_912,
    suggestedTargets: [...(MOCK_CONVERTER_TARGETS[kind] ?? MOCK_CONVERTER_TARGETS.data)],
  }
}

const mockConverterEngineStatus: ConverterEngineStatus = {
  pluginEnabled: true,
  ffmpegAvailable: true,
  ffmpegPath: 'D:\\UsefulTool\\bin\\ffmpeg\\ffmpeg.exe',
  ffmpegVersion: '7.1.1',
  pandocAvailable: true,
  pandocPath: 'D:\\UsefulTool\\bin\\pandoc\\pandoc.exe',
  pandocVersion: '3.15',
  message: 'FFmpeg 7.1.1 与 Pandoc 3.15 已就绪',
}

let mockConvertQueue: ConvertTask[] = []
let mockConvertSeq = 0

function cloneMockConvertTask(task: ConvertTask): ConvertTask {
  return { ...task }
}

function cloneMockConvertQueue(): ConvertTask[] {
  return mockConvertQueue.map(cloneMockConvertTask)
}

function buildMockConvertTask(request: ConvertRequest): ConvertTask {
  mockConvertSeq += 1
  const inputPath = String(request.inputPath ?? '')
  const fileName = inputPath.split(/[\\/]/).pop() || `转换任务-${mockConvertSeq}`
  const fromFormat = fileName.includes('.') ? (fileName.split('.').pop() ?? '').toLowerCase() : ''
  const kind = mockConvertKind(fromFormat)
  return {
    id: `convert-demo-${mockConvertSeq}`,
    sourcePath: inputPath,
    outputPath: null,
    fileName,
    kind,
    fromFormat: fromFormat || 'unknown',
    targetFormat: String(request.targetFormat ?? 'MP4'),
    status: 'pending',
    progress: 0,
    speed: 0,
    speedText: '',
    etaSec: null,
    error: null,
    message: '等待转换',
    createdAtMs: Date.now(),
    startedAtMs: null,
    finishedAtMs: null,
    sizeBytes: 8_388_608 + mockConvertSeq * 1_048_576,
    outputSizeBytes: null,
    engine: kind === 'doc' || kind === 'data' ? 'pandoc' : 'ffmpeg',
  }
}

const mockBookmarkSources: BookmarkSource[] = [
  {
    id: 'chromium:chrome:Default',
    browser: 'Chrome',
    profile: 'Default',
    name: 'Chrome · Default',
    kind: 'chromium',
    path: 'C:\\Users\\LinOcean\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Bookmarks',
    count: 4,
    exists: true,
  },
  {
    id: 'chromium:edge:Default',
    browser: 'Edge',
    profile: 'Default',
    name: 'Edge · Default',
    kind: 'chromium',
    path: 'C:\\Users\\LinOcean\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Bookmarks',
    count: 2,
    exists: true,
  },
  {
    id: 'firefox:default-release',
    browser: 'Firefox',
    profile: 'default-release',
    name: 'Firefox · default-release',
    kind: 'firefox',
    path: 'C:\\Users\\LinOcean\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\demo.default-release\\places.sqlite',
    count: 0,
    exists: false,
  },
]

let mockBookmarkItems: BookmarkEntry[] = [
  {
    id: 'bm-demo-1',
    sourceId: 'chromium:chrome:Default',
    title: 'GitHub · LinOcean',
    url: 'https://github.com/LinOcean',
    folder: '开发',
    source: 'Chrome · Default',
    addedAtMs: Date.now() - 30 * 86_400_000,
    status: 'ok',
    httpStatus: 200,
    finalUrl: null,
    error: null,
    duplicate: false,
    duplicateOf: null,
    pinned: true,
  },
  {
    id: 'bm-demo-2',
    sourceId: 'chromium:chrome:Default',
    title: 'MDN Web Docs',
    url: 'https://developer.mozilla.org/',
    folder: '参考',
    source: 'Chrome · Default',
    addedAtMs: Date.now() - 25 * 86_400_000,
    status: 'redirect',
    httpStatus: 301,
    finalUrl: 'https://developer.mozilla.org/en-US/',
    error: null,
    duplicate: false,
    duplicateOf: null,
    pinned: false,
  },
  {
    id: 'bm-demo-3',
    sourceId: 'chromium:chrome:Default',
    title: '旧版文档入口',
    url: 'https://old.example.com/legacy',
    folder: '归档',
    source: 'Chrome · Default',
    addedAtMs: Date.now() - 180 * 86_400_000,
    status: 'dead',
    httpStatus: 404,
    finalUrl: null,
    error: 'HTTP 404',
    duplicate: false,
    duplicateOf: null,
    pinned: false,
  },
  {
    id: 'bm-demo-4',
    sourceId: 'chromium:chrome:Default',
    title: '内网管理后台',
    url: 'https://intranet.example.com/',
    folder: '工作',
    source: 'Chrome · Default',
    addedAtMs: Date.now() - 12 * 86_400_000,
    status: 'restricted',
    httpStatus: 403,
    finalUrl: null,
    error: '需要内网环境',
    duplicate: false,
    duplicateOf: null,
    pinned: false,
  },
  {
    id: 'bm-demo-5',
    sourceId: 'chromium:edge:Default',
    title: 'GitHub · LinOcean（重复）',
    url: 'https://github.com/LinOcean',
    folder: '收藏夹栏',
    source: 'Edge · Default',
    addedAtMs: Date.now() - 10 * 86_400_000,
    status: 'ok',
    httpStatus: 200,
    finalUrl: null,
    error: null,
    duplicate: true,
    duplicateOf: 'bm-demo-1',
    pinned: false,
  },
  {
    id: 'bm-demo-6',
    sourceId: 'chromium:edge:Default',
    title: 'Useful Tool 文档',
    url: 'https://example.com/useful-tool/docs',
    folder: '收藏夹栏',
    source: 'Edge · Default',
    addedAtMs: Date.now() - 5 * 86_400_000,
    status: 'ok',
    httpStatus: 200,
    finalUrl: null,
    error: null,
    duplicate: false,
    duplicateOf: null,
    pinned: false,
  },
]

let mockBookmarkSummary: BookmarkScanSummary | null = null

let mockPinnedBookmarks: PinnedBookmark[] = [
  {
    id: 'pin-demo-1',
    title: 'Useful Tool · GitHub',
    url: 'https://github.com/LinOcean/useful-tool',
    domain: 'github.com',
    addedAtMs: Date.now() - 86_400_000,
  },
  {
    id: 'pin-demo-2',
    title: 'MDN Web Docs',
    url: 'https://developer.mozilla.org/',
    domain: 'developer.mozilla.org',
    addedAtMs: Date.now() - 172_800_000,
  },
]

function cloneMockBookmarkEntry(entry: BookmarkEntry): BookmarkEntry {
  return { ...entry }
}

function cloneMockBookmarkEntries(entries: BookmarkEntry[] = mockBookmarkItems): BookmarkEntry[] {
  return entries.map(cloneMockBookmarkEntry)
}

function buildMockBookmarkSummary(): BookmarkScanSummary {
  const count = (status: string): number => mockBookmarkItems.filter((entry) => entry.status === status).length
  return {
    total: mockBookmarkItems.length,
    ok: count('ok'),
    redirect: count('redirect'),
    dead: count('dead'),
    restricted: count('restricted'),
    duplicates: mockBookmarkItems.filter((entry) => entry.duplicate).length,
    elapsedMs: 1_840,
  }
}

function buildMockBookmarkBackups(): BookmarkBackupInfo[] {
  return [
    {
      fileName: 'Bookmarks-demo-20261225.json',
      path: 'D:\\UsefulTool\\data\\bookmarks\\backups\\Bookmarks-demo-20261225.json',
      browser: 'Chrome',
      profile: 'Default',
      timestampMs: Date.now() - 3_600_000,
      sizeBytes: 184_320,
    },
    {
      fileName: 'places-demo-20261224.sqlite',
      path: 'D:\\UsefulTool\\data\\bookmarks\\backups\\places-demo-20261224.sqlite',
      browser: 'Firefox',
      profile: 'default-release',
      timestampMs: Date.now() - 86_400_000,
      sizeBytes: 2_457_600,
    },
  ]
}

function buildMockImportedBookmarks(sourceName: string): BookmarkEntry[] {
  return [
    {
      id: 'bm-import-1',
      sourceId: 'html:import',
      title: 'Useful Tool · 项目主页',
      url: 'https://github.com/LinOcean/useful-tool',
      folder: '导入书签',
      source: sourceName,
      addedAtMs: Date.now(),
      status: 'unknown',
      httpStatus: null,
      finalUrl: null,
      error: null,
      duplicate: false,
      duplicateOf: null,
      pinned: false,
    },
    {
      id: 'bm-import-2',
      sourceId: 'html:import',
      title: 'MDN Web Docs',
      url: 'https://developer.mozilla.org/',
      folder: '导入书签/参考',
      source: sourceName,
      addedAtMs: Date.now(),
      status: 'unknown',
      httpStatus: null,
      finalUrl: null,
      error: null,
      duplicate: false,
      duplicateOf: null,
      pinned: false,
    },
  ]
}

function bookmarkDomain(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0] || url
}

function buildMockScanProgress(done: boolean): BookmarkScanProgress {
  const summary = buildMockBookmarkSummary()
  return {
    scanned: done ? summary.total : Math.floor(summary.total / 2),
    total: summary.total,
    ok: summary.ok,
    redirect: summary.redirect,
    dead: summary.dead,
    restricted: summary.restricted,
    duplicates: summary.duplicates,
    done,
    currentUrl: done ? null : mockBookmarkItems[0]?.url ?? null,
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
    case 'logs_modules':
      return Array.from(new Set(memoryLogs.map((entry) => entry.module))).sort()
    case 'logs_export': {
      const requested = typeof args?.path === 'string' ? args.path.trim() : ''
      return requested || 'D:\\UsefulTool\\data\\logs\\export-demo.log'
    }
    case 'sidecar_list':
      return memorySidecars
    case 'sidecar_stop': {
      const name = String(args?.name ?? '')
      memorySidecars = memorySidecars.map((s) => (s.name === name ? { ...s, running: false, pid: null } : s))
      return null
    }
    case 'env_health_check':
      return buildMockEnvHealthItems()
    case 'components_list':
      return memoryComponents
    case 'components_download':
      return memoryComponents.find((c) => c.id === args?.id) ?? null
    case 'components_cancel_download':
      return true
    case 'plugins_list':
      return [...memoryPlugins, ...mockLocalPluginViews]
    case 'plugin_validate_json':
      return JSON.parse(String(args?.raw ?? '{}'))
    case 'plugin_inspect_local': {
      const source = String(args?.sourcePath ?? '')
      if (!source.trim()) throw new Error('请填写本地插件目录或 .zip 包路径')
      if (source.includes('evil-native')) {
        let mode = 'permissive'
        try {
          mode = JSON.parse(localStorage.getItem('ut-config-v1') ?? '{}').pluginTrustMode ?? 'permissive'
        } catch {
          /* ignore */
        }
        const blocked = mode === 'strict'
        return {
          ...MOCK_NATIVE_PLUGIN_VIEW,
          policyBlocked: blocked,
          policyErrors: blocked
            ? ['StrictSandboxPolicy: local plugin local.evil-native cannot use native capabilities (capabilityScope=native, nativeBindings=["helper:network"])']
            : [],
        }
      }
      return MOCK_WALLPAPER_VIEW
    }
    case 'plugin_install_local': {
      const granted = Array.isArray(args?.grantedPermissions)
        ? (args.grantedPermissions as string[])
        : []
      if (MOCK_WALLPAPER_VIEW.permissions.some((permission) => !granted.includes(permission))) {
        throw new Error('E_PERMISSION_DENIED: 缺少显式授权的权限')
      }
      if (!mockLocalPluginViews.some((view) => view.id === MOCK_WALLPAPER_VIEW.id)) {
        mockLocalPluginViews = [...mockLocalPluginViews, { ...MOCK_WALLPAPER_VIEW }]
      }
      return MOCK_WALLPAPER_VIEW
    }
    case 'plugin_uninstall_local': {
      const id = String(args?.id ?? '')
      mockLocalPluginViews = mockLocalPluginViews.filter((view) => view.id !== id)
      delete mockPluginKv[id]
      return true
    }
    case 'plugin_read_ui': {
      const relativePath = String(args?.relativePath ?? '')
      const overrides = (globalThis as unknown as { __UT_PLUGIN_HTML__?: Record<string, string> }).__UT_PLUGIN_HTML__
      if (overrides?.[relativePath]) return overrides[relativePath]
      return `<!doctype html><html><body data-testid="mock-local-plugin">${relativePath}</body></html>`
    }
    case 'plugin_host_http_request': {
      const request = (args?.request ?? {}) as { url?: string }
      const url = String(request.url ?? '')
      if (url.includes('bing.com')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            images: Array.from({ length: 4 }, (_, index) => ({
              startdate: '20261226',
              fullstartdate: '202612260000',
              enddate: '20261227',
              url: `/th?id=OHR.Wallpaper${index + 1}_ZH-CN123456789_1920x1080.jpg&rf=LaDigue`,
              urlbase: `/th?id=OHR.Wallpaper${index + 1}_ZH-CN123456789`,
              copyright: `晨光 ${index + 1} © Mock Photographer`,
              title: `今日精选 ${index + 1}`,
            })),
          }),
        }
      }
      if (url.includes('wallhaven.cc')) {
        return {
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            data: [
              {
                id: 'mockwh1',
                url: 'https://wallhaven.cc/w/mockwh1',
                path: 'https://w.wallhaven.cc/full/mockwh1.png',
                file_type: 'image/png',
                resolution: '3840x2160',
                category: 'general',
                colors: ['#223344', '#cc785c'],
                thumbs: { large: 'https://th.wallhaven.cc/lg/mockwh1.png' },
              },
            ],
          }),
        }
      }
      return { status: 200, headers: {}, body: '{}' }
    }
    case 'plugin_host_http_download':
      return {
        path: 'D:\\UsefulTool\\data\\plugin-cache\\useful.wallpaper\\mock-wallpaper.jpg',
        bytes: 1024,
        contentType: 'image/jpeg',
      }
    case 'plugin_wallpaper_set_desktop':
      return { ok: true, appliedPath: String(args?.path ?? ''), converted: false, mode: String(args?.mode ?? 'fill') }
    case 'plugin_wallpaper_set_lockscreen':
      return { ok: true, appliedPath: String(args?.path ?? ''), converted: false, mode: 'lockscreen' }
    case 'plugin_wallpaper_get_current':
      return { desktopPath: 'C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg', lockscreenPath: null }
    case 'plugin_storage_get': {
      const pluginId = String(args?.pluginId ?? '')
      const key = String(args?.key ?? '')
      return mockPluginKv[pluginId]?.[key] ?? null
    }
    case 'plugin_storage_set': {
      const pluginId = String(args?.pluginId ?? '')
      const key = String(args?.key ?? '')
      mockPluginKv[pluginId] = { ...(mockPluginKv[pluginId] ?? {}), [key]: args?.value }
      return true
    }
    case 'plugin_storage_delete': {
      const pluginId = String(args?.pluginId ?? '')
      const key = String(args?.key ?? '')
      if (mockPluginKv[pluginId]) delete mockPluginKv[pluginId][key]
      return true
    }
    case 'plugin_storage_list':
      return mockPluginKv[String(args?.pluginId ?? '')] ?? {}
    case 'plugin_host_dialog_open':
    case 'plugin_host_dialog_save': {
      const options = (args?.options ?? {}) as Record<string, unknown>
      return {
        paths: options.directory
          ? ['D:\\Pictures\\Wallpapers']
          : ['D:\\Pictures\\Wallpapers\\saved-wallpaper.jpg'],
      }
    }
    case 'plugin_host_fs_list_images':
      return {
        files: [
          { name: 'local-01.jpg', path: 'D:\\Pictures\\Wallpapers\\local-01.jpg', size: 1024, modified: 1 },
          { name: 'local-02.png', path: 'D:\\Pictures\\Wallpapers\\local-02.png', size: 2048, modified: 2 },
        ],
      }
    case 'plugin_host_fs_read_image':
      return { dataUrl: MOCK_WALLPAPER_IMAGE, width: 1, height: 1 }
    case 'plugin_host_fs_save_image':
      return { paths: ['D:\\Pictures\\Wallpapers\\saved-wallpaper.jpg'] }
    case 'plugin_host_notify':
      return true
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
        cacheFreedMb: Math.max(0, (before.systemCacheMb ?? 0) - (after.systemCacheMb ?? 0)),
        standbyFreedMb: Math.max(0, (before.standbyEstimateMb ?? 0) - (after.standbyEstimateMb ?? 0)),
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
    case 'aria2_add_torrent_file': {
      const path = String(args?.path ?? '').trim()
      if (!/\.torrent$/i.test(path)) throw new Error('E_INVALID_TORRENT: 仅支持 .torrent 文件')
      mockAria2Seq += 1
      const gid = `mock-aria2-${mockAria2Seq.toString(36)}`
      const dir = String(args?.dir ?? '').trim() || 'D:\\Downloads'
      const name = path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? `种子任务-${mockAria2Seq}.torrent`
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
    /* ---------------------------- Phase 2C clipboard ---------------------------- */
    case 'clipboard_get_state':
      return buildMockClipboardState()
    case 'clipboard_list':
      return listMockClipboardEntries(
        typeof args?.query === 'string' ? args.query : undefined,
        typeof args?.kind === 'string' ? args.kind : undefined,
        typeof args?.limit === 'number' ? args.limit : undefined,
      )
    case 'clipboard_set_enabled': {
      const enabled = Boolean(args?.enabled)
      mockClipboardState = { ...mockClipboardState, enabled, listenerActive: enabled }
      return buildMockClipboardState()
    }
    case 'clipboard_set_sensitive_apps': {
      const apps = Array.isArray(args?.apps) ? (args.apps as unknown[]).map(String) : []
      mockClipboardState = {
        ...mockClipboardState,
        sensitiveApps: apps,
        ignorePasswordManagers: Boolean(args?.ignorePm),
      }
      return buildMockClipboardState()
    }
    case 'clipboard_delete': {
      const id = String(args?.id ?? '')
      mockClipboardEntries = mockClipboardEntries.filter((entry) => entry.id !== id)
      emitMockEvent('useful-tool://clipboard-updated', listMockClipboardEntries())
      return listMockClipboardEntries()
    }
    case 'clipboard_clear_history': {
      const keepPinned = Boolean(args?.keepPinned)
      mockClipboardEntries = keepPinned
        ? mockClipboardEntries.filter((entry) => entry.pinned)
        : []
      emitMockEvent('useful-tool://clipboard-updated', listMockClipboardEntries())
      return listMockClipboardEntries()
    }
    case 'clipboard_toggle_pin': {
      const id = String(args?.id ?? '')
      const existing = mockClipboardEntries.find((entry) => entry.id === id)
      const updated: ClipEntry = existing
        ? { ...existing, pinned: !existing.pinned }
        : buildMockClipEntry('浏览器演示：未找到对应剪贴板条目', '浏览器演示')
      mockClipboardEntries = [updated, ...mockClipboardEntries.filter((entry) => entry.id !== id)]
      emitMockEvent('useful-tool://clipboard-updated', listMockClipboardEntries())
      return cloneClipEntry(updated)
    }
    case 'clipboard_paste':
      return true
    case 'clipboard_capture_text': {
      const entry = buildMockClipEntry(
        String(args?.text ?? ''),
        typeof args?.source === 'string' ? args.source : undefined,
        typeof args?.kind === 'string' ? args.kind : undefined,
      )
      mockClipboardEntries = [entry, ...mockClipboardEntries]
      emitMockEvent('useful-tool://clipboard-updated', listMockClipboardEntries())
      return cloneClipEntry(entry)
    }
    case 'clipboard_guard_write_command':
      return true
    /* ------------------------------ Phase 2C cloud ------------------------------ */
    case 'cloud_drive_get_state':
      return cloneMockCloudState()
    case 'cloud_drive_start':
      return updateMockCloudState({ installed: true, running: true, pid: 7588, lastError: null })
    case 'cloud_drive_stop':
      return updateMockCloudState({ running: false, pid: null, lastError: null })
    case 'cloud_drive_restart':
      return updateMockCloudState({ installed: true, running: true, pid: 7588, lastError: null })
    case 'cloud_drive_set_webdav': {
      const enabled = Boolean(args?.enabled)
      return updateMockCloudState({
        webdavEnabled: enabled,
        webdavUrl: enabled ? `http://127.0.0.1:${mockCloudState.port}${mockCloudState.webdavPath}` : null,
      })
    }
    case 'cloud_drive_list_mounts':
      return cloneMockCloudMounts()
    case 'cloud_drive_list_dir': {
      const path = String(args?.path ?? '/')
      const page = Number(args?.page ?? 1)
      const perPage = Number(args?.perPage ?? 100)
      return buildMockCloudListResult(path, page, perPage)
    }
    case 'cloud_drive_search': {
      const keyword = String(args?.keyword ?? '')
      const path = typeof args?.path === 'string' ? args.path : '/'
      const page = Number(args?.page ?? 1)
      const perPage = Number(args?.perPage ?? 50)
      return buildMockCloudSearchResult(keyword, path, page, perPage)
    }
    case 'cloud_drive_get_link':
      return buildMockCloudLink(String(args?.path ?? '/'))
    case 'cloud_drive_add_local_mount': {
      const name = String(args?.name ?? '').trim() || `本地挂载 ${mockCloudMounts.length + 1}`
      const mountPath = String(args?.mountPath ?? '').trim() || `/本地挂载${mockCloudMounts.length + 1}`
      const localPath = String(args?.localPath ?? '').trim() || 'D:\\UsefulTool\\data'
      const mount: CloudStorage = {
        id: `mount-demo-${mockCloudMounts.length + 1}`,
        mountPath,
        driver: 'Local',
        status: 'work',
        order: mockCloudMounts.length,
        remark: `${name} · ${localPath}`,
        disabled: false,
        totalSpace: 512_000_000_000,
        usedSpace: 0,
      }
      mockCloudMounts = [...mockCloudMounts, mount]
      return { ...mount }
    }
    case 'cloud_drive_webdav_status':
      return {
        enabled: mockCloudState.webdavEnabled,
        running: mockCloudState.running && mockCloudState.webdavEnabled,
        url: mockCloudState.webdavEnabled ? mockCloudState.webdavUrl ?? null : null,
        path: mockCloudState.webdavPath,
        port: mockCloudState.port,
      } satisfies WebDavStatus
    case 'cloud_drive_driver_list':
      return MOCK_DRIVER_LIST.map((driver) => ({
        ...driver,
        config: driver.config ? { ...driver.config } : null,
        fields: driver.fields.map((field) => ({ ...field })),
      }))
    case 'cloud_drive_storage_create': {
      const payload = (typeof args?.payload === 'object' && args.payload ? args.payload : {}) as Record<string, unknown>
      const mount: CloudStorage = {
        id: `mount-demo-${mockCloudMounts.length + 1}`,
        mountPath: String(payload.mount_path ?? ''),
        driver: String(payload.driver ?? 'Local'),
        status: 'work',
        order: typeof payload.order === 'number' ? payload.order : mockCloudMounts.length,
        remark: String(payload.remark ?? ''),
        disabled: Boolean(payload.disabled),
        totalSpace: 0,
        usedSpace: 0,
        error: null,
        raw: { ...payload },
      }
      mockCloudMounts = [...mockCloudMounts, mount]
      return { id: mount.id }
    }
    case 'cloud_drive_storage_update': {
      const id = String(args?.id ?? '')
      const payload = (typeof args?.payload === 'object' && args.payload ? args.payload : {}) as Record<string, unknown>
      mockCloudMounts = mockCloudMounts.map((mount) =>
        mount.id === id
          ? {
              ...mount,
              mountPath: String(payload.mount_path ?? mount.mountPath),
              driver: String(payload.driver ?? mount.driver),
              remark: String(payload.remark ?? mount.remark),
              order: typeof payload.order === 'number' ? payload.order : mount.order,
              disabled: typeof payload.disabled === 'boolean' ? payload.disabled : mount.disabled,
              status: 'work',
              error: null,
              raw: { ...payload },
            }
          : mount,
      )
      return null
    }
    case 'cloud_drive_storage_set_enabled': {
      const id = String(args?.id ?? '')
      const enabled = Boolean(args?.enabled)
      mockCloudMounts = mockCloudMounts.map((mount) =>
        mount.id === id
          ? { ...mount, disabled: !enabled, status: enabled ? 'work' : 'disabled', error: null }
          : mount,
      )
      return true
    }
    case 'cloud_drive_storage_delete': {
      const id = String(args?.id ?? '')
      mockCloudMounts = mockCloudMounts.filter((mount) => mount.id !== id)
      return true
    }
    case 'cloud_drive_open_console':
      return true
    /* ---------------------------- Phase 2C converter ---------------------------- */
    case 'converter_get_engine_status':
      return { ...mockConverterEngineStatus }
    case 'converter_probe_paths': {
      const paths = Array.isArray(args?.paths) ? (args.paths as unknown[]).map(String) : []
      return paths.map(buildMockConverterFileInfo)
    }
    case 'converter_enqueue': {
      const requests = Array.isArray(args?.requests) ? (args.requests as ConvertRequest[]) : []
      mockConvertQueue = [...mockConvertQueue, ...requests.map(buildMockConvertTask)]
      emitMockEvent('useful-tool://converter-queue', cloneMockConvertQueue())
      return cloneMockConvertQueue()
    }
    case 'converter_start': {
      mockConvertQueue = mockConvertQueue.map((task) =>
        task.status === 'pending'
          ? {
              ...task,
              status: 'converting',
              progress: 42,
              speed: 1.4,
              speedText: '1.4x',
              etaSec: 18,
              message: '正在转换…',
              startedAtMs: task.startedAtMs ?? Date.now(),
            }
          : task,
      )
      emitMockEvent('useful-tool://converter-queue', cloneMockConvertQueue())
      return cloneMockConvertQueue()
    }
    case 'converter_cancel': {
      const taskId = typeof args?.taskId === 'string' ? args.taskId : ''
      mockConvertQueue = mockConvertQueue.map((task) => {
        const shouldCancel = taskId
          ? task.id === taskId
          : task.status === 'pending' || task.status === 'converting'
        if (!shouldCancel || !['pending', 'converting'].includes(task.status)) return task
        return {
          ...task,
          status: 'cancelled',
          speed: 0,
          speedText: '',
          etaSec: null,
          message: '已取消',
          finishedAtMs: Date.now(),
        }
      })
      emitMockEvent('useful-tool://converter-queue', cloneMockConvertQueue())
      return cloneMockConvertQueue()
    }
    case 'converter_get_queue':
      return cloneMockConvertQueue()
    case 'converter_clear_finished':
      mockConvertQueue = mockConvertQueue.filter(
        (task) => !['done', 'failed', 'cancelled', 'skipped'].includes(task.status),
      )
      return cloneMockConvertQueue()
    case 'converter_remove_task': {
      const taskId = String(args?.taskId ?? '')
      mockConvertQueue = mockConvertQueue.filter((task) => task.id !== taskId)
      emitMockEvent('useful-tool://converter-queue', cloneMockConvertQueue())
      return cloneMockConvertQueue()
    }
    case 'converter_open_output':
      return true
    /* ---------------------------- Phase 2C bookmarks ---------------------------- */
    case 'bookmarks_discover_sources':
      return mockBookmarkSources.map((source) => ({ ...source }))
    case 'bookmarks_load': {
      const sourceIds = Array.isArray(args?.sourceIds) ? (args.sourceIds as unknown[]).map(String) : []
      const rows = sourceIds.length
        ? mockBookmarkItems.filter((entry) => sourceIds.includes(entry.sourceId))
        : mockBookmarkItems
      mockBookmarkSummary = null
      return cloneMockBookmarkEntries(rows)
    }
    case 'bookmarks_import_html': {
      const sourceName = String(args?.sourceName ?? '').trim() || '导入的 HTML 书签'
      mockBookmarkItems = buildMockImportedBookmarks(sourceName)
      mockBookmarkSummary = null
      return cloneMockBookmarkEntries()
    }
    case 'bookmarks_load_file': {
      const sourceName = String(args?.sourceName ?? '').trim() || '手动书签文件'
      const imported = buildMockImportedBookmarks(sourceName)
      mockBookmarkItems = [...mockBookmarkItems, ...imported]
      mockBookmarkSummary = null
      return cloneMockBookmarkEntries(imported)
    }
    case 'bookmarks_start_scan': {
      mockBookmarkSummary = buildMockBookmarkSummary()
      emitMockEvent('useful-tool://bookmarks-scan-progress', buildMockScanProgress(true))
      return { ...mockBookmarkSummary }
    }
    case 'bookmarks_cancel_scan':
      return false
    case 'bookmarks_get_items':
      return cloneMockBookmarkEntries()
    case 'bookmarks_get_scan_summary':
      return mockBookmarkSummary ? { ...mockBookmarkSummary } : null
    case 'bookmarks_check_browser_running': {
      const sourceId = String(args?.sourceId ?? '')
      const source = mockBookmarkSources.find((item) => item.id === sourceId)
      const browser = source?.browser ?? 'Chrome'
      return {
        browser,
        running: browser === 'Chrome' || browser === 'Edge',
        processes: browser === 'Chrome' ? ['chrome.exe'] : browser === 'Edge' ? ['msedge.exe'] : [],
      } satisfies BrowserRunningInfo
    }
    case 'bookmarks_clean_selected': {
      const sourceId = String(args?.sourceId ?? '')
      const bookmarkIds = Array.isArray(args?.bookmarkIds)
        ? (args.bookmarkIds as unknown[]).map(String)
        : []
      const before = mockBookmarkItems.length
      mockBookmarkItems = mockBookmarkItems.filter(
        (entry) => !(entry.sourceId === sourceId && bookmarkIds.includes(entry.id)),
      )
      return {
        removed: before - mockBookmarkItems.length,
        remaining: mockBookmarkItems.length,
        backupPath: 'D:\\UsefulTool\\data\\bookmarks\\backups\\bookmarks-demo.json',
        browserRunning: false,
      } satisfies BookmarkCleanResult
    }
    case 'bookmarks_list_backups':
      return buildMockBookmarkBackups()
    case 'bookmarks_restore_backup':
      return true
    case 'bookmarks_export_html': {
      const outputPath =
        typeof args?.outputPath === 'string' && args.outputPath.trim()
          ? args.outputPath
          : 'D:\\UsefulTool\\data\\bookmarks\\export-demo.html'
      return outputPath
    }
    case 'bookmarks_get_pinned':
      return mockPinnedBookmarks.map((pin) => ({ ...pin }))
    case 'bookmarks_toggle_pinned': {
      const raw = (args?.bookmark ?? {}) as Partial<PinnedBookmark>
      const url = String(raw.url ?? '')
      const id = String(raw.id ?? `pin-demo-${mockPinnedBookmarks.length + 1}`)
      const exists = mockPinnedBookmarks.some((pin) => pin.id === id)
      if (exists) {
        mockPinnedBookmarks = mockPinnedBookmarks.filter((pin) => pin.id !== id)
      } else {
        mockPinnedBookmarks = [
          {
            id,
            title: String(raw.title ?? url),
            url,
            domain: String(raw.domain ?? bookmarkDomain(url)),
            addedAtMs: Number(raw.addedAtMs ?? Date.now()),
          },
          ...mockPinnedBookmarks,
        ]
      }
      emitMockEvent('useful-tool://bookmarks-pinned-updated', mockPinnedBookmarks.map((pin) => ({ ...pin })))
      return mockPinnedBookmarks.map((pin) => ({ ...pin }))
    }
    case 'bookmarks_open_url':
      return true
    case 'config_export_safe': {
      const requested = typeof args?.path === 'string' ? args.path.trim() : ''
      if (requested) return requested
      const now = new Date()
      const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
      return `D:\\UsefulTool\\data\\useful-tool-config-${stamp}.json`
    }
    case 'config_import_safe': {
      const path = typeof args?.path === 'string' ? args.path : ''
      return `配置导入完成（模拟）：${path} · 本机敏感字段已保留`
    }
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
  /** 安全配置快照：导出文件不含密码与密钥，导入时保留本机敏感字段。 */
  config: {
    exportSafe: (path?: string) => invoke<string>('config_export_safe', path ? { path } : undefined),
    importSafe: (path: string) => invoke<string>('config_import_safe', { path }),
  },
  logs: {
    query: (opts?: { limit?: number; module?: string; level?: string }) =>
      invoke<LogEntry[]>('logs_query', { limit: opts?.limit, module: opts?.module, level: opts?.level }),
    clear: () => invoke<void>('logs_clear'),
    modules: () => invoke<string[]>('logs_modules'),
    export: (options?: LogsExportOptions) => invoke<string>('logs_export', { path: options?.path }),
    subscribe: (handler: (entry: LogEntry) => void) => listen<LogEntry>('useful-tool://log', handler),
  },
  sidecars: {
    list: () => invoke<SidecarStatus[]>('sidecar_list'),
    stop: (name: string) => invoke<void>('sidecar_stop', { name }),
  },
  diagnostics: {
    /** M4：端口 / 核心组件 / 数据目录 / ut-helper 一键自检。 */
    envHealthCheck: () => invoke<EnvHealthItem[]>('env_health_check'),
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
    inspectLocal: (sourcePath: string) => invoke<PluginInspection>('plugin_inspect_local', { sourcePath }),
    installLocal: (sourcePath: string, grantedPermissions: string[]) =>
      invoke<PluginView>('plugin_install_local', { sourcePath, grantedPermissions }),
    uninstallLocal: (id: string) => invoke<boolean>('plugin_uninstall_local', { id }),
    readUi: (pluginId: string, relativePath: string) =>
      invoke<string>('plugin_read_ui', { pluginId, relativePath }),
    onChanged: (handler: (pluginId: string) => void) =>
      listen<string>('useful-tool://plugins-changed', handler),
    onSuspend: (handler: (pluginId: string) => void) =>
      listen<string>('useful-tool://plugin-suspend', handler),
  },
  pluginHost: {
    httpRequest: (pluginId: string, request: PluginHttpRequest) =>
      invoke<PluginHttpResponse>('plugin_host_http_request', { pluginId, request }),
    httpDownloadToCache: (pluginId: string, request: PluginHttpRequest) =>
      invoke<PluginCacheDownload>('plugin_host_http_download', { pluginId, request }),
    wallpaperSetDesktop: (pluginId: string, path: string, mode?: string) =>
      invoke<{ ok: boolean; appliedPath: string; converted: boolean; mode: string }>(
        'plugin_wallpaper_set_desktop',
        { pluginId, path, mode },
      ),
    wallpaperSetLockscreen: (pluginId: string, path: string) =>
      invoke<{ ok: boolean; appliedPath: string; converted: boolean; mode: string }>(
        'plugin_wallpaper_set_lockscreen',
        { pluginId, path },
      ),
    wallpaperGetCurrent: (pluginId: string) =>
      invoke<{ desktopPath: string; lockscreenPath?: string | null }>('plugin_wallpaper_get_current', {
        pluginId,
      }),
    storageGet: (pluginId: string, key: string) =>
      invoke<unknown>('plugin_storage_get', { pluginId, key }),
    storageSet: (pluginId: string, key: string, value: unknown) =>
      invoke<boolean>('plugin_storage_set', { pluginId, key, value }),
    storageDelete: (pluginId: string, key: string) =>
      invoke<boolean>('plugin_storage_delete', { pluginId, key }),
    storageList: (pluginId: string) => invoke<Record<string, unknown>>('plugin_storage_list', { pluginId }),
    dialogOpen: (pluginId: string, options: PluginDialogOptions) =>
      invoke<PluginDialogResult>('plugin_host_dialog_open', { pluginId, options }),
    dialogSave: (pluginId: string, options: PluginDialogOptions) =>
      invoke<PluginDialogResult>('plugin_host_dialog_save', { pluginId, options }),
    fsListImages: (pluginId: string, dirPath: string) =>
      invoke<{ files: PluginAuthorizedImage[] }>('plugin_host_fs_list_images', { pluginId, dirPath }),
    fsReadImage: (pluginId: string, dirPath: string, fileName: string) =>
      invoke<PluginAuthorizedImageData>('plugin_host_fs_read_image', { pluginId, dirPath, fileName }),
    fsSaveImage: (pluginId: string, sourcePath: string, defaultName?: string) =>
      invoke<PluginDialogResult>('plugin_host_fs_save_image', { pluginId, sourcePath, defaultName }),
    notify: (pluginId: string, title: string, body: string) =>
      invoke<boolean>('plugin_host_notify', { pluginId, title, body }),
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
    addTorrentFile: (path: string, dir?: string, downloadLimitKbps?: number, uploadLimitKbps?: number) =>
      invoke<string>('aria2_add_torrent_file', { path, dir, downloadLimitKbps, uploadLimitKbps }),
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
  clipboard: {
    getState: () => invoke<ClipboardState>('clipboard_get_state'),
    list: (opts?: { query?: string; kind?: string; limit?: number }) =>
      invoke<ClipEntry[]>('clipboard_list', { query: opts?.query, kind: opts?.kind, limit: opts?.limit }),
    setEnabled: (enabled: boolean) => invoke<ClipboardState>('clipboard_set_enabled', { enabled }),
    setSensitiveApps: (apps: string[], ignorePm: boolean) =>
      invoke<ClipboardState>('clipboard_set_sensitive_apps', { apps, ignorePm }),
    deleteItem: (id: string) => invoke<ClipEntry[]>('clipboard_delete', { id }),
    clearHistory: (keepPinned = false) => invoke<ClipEntry[]>('clipboard_clear_history', { keepPinned }),
    togglePin: (id: string) => invoke<ClipEntry>('clipboard_toggle_pin', { id }),
    paste: (id: string) => invoke<boolean>('clipboard_paste', { id }),
    captureText: (text: string, source?: string, kind?: string) =>
      invoke<ClipEntry>('clipboard_capture_text', { text, source, kind }),
    guardWrite: (text: string, ttlMs: number) =>
      invoke<boolean>('clipboard_guard_write_command', { text, ttlMs }),
    onUpdated: (handler: (entries: ClipEntry[]) => void) =>
      listen<ClipEntry[]>('useful-tool://clipboard-updated', handler),
  },
  cloud: {
    getState: () => invoke<CloudDriveState>('cloud_drive_get_state'),
    start: () => invoke<CloudDriveState>('cloud_drive_start'),
    stop: () => invoke<CloudDriveState>('cloud_drive_stop'),
    restart: () => invoke<CloudDriveState>('cloud_drive_restart'),
    setWebdav: (enabled: boolean) => invoke<CloudDriveState>('cloud_drive_set_webdav', { enabled }),
    listMounts: () => invoke<CloudStorage[]>('cloud_drive_list_mounts'),
    listDir: (opts: { path: string; page?: number; perPage?: number; refresh?: boolean }) =>
      invoke<CloudListResult>('cloud_drive_list_dir', {
        path: opts.path,
        page: opts.page,
        perPage: opts.perPage,
        refresh: opts.refresh,
      }),
    search: (opts: { keyword: string; path?: string; page?: number; perPage?: number }) =>
      invoke<CloudSearchResult>('cloud_drive_search', {
        keyword: opts.keyword,
        path: opts.path,
        page: opts.page,
        perPage: opts.perPage,
      }),
    getLink: (path: string) => invoke<CloudLinkResult>('cloud_drive_get_link', { path }),
    addLocalMount: (input: { name: string; mountPath: string; localPath: string; readOnly?: boolean }) =>
      invoke<CloudStorage>('cloud_drive_add_local_mount', {
        name: input.name,
        mountPath: input.mountPath,
        localPath: input.localPath,
        readOnly: input.readOnly,
      }),
    webdavStatus: () => invoke<WebDavStatus>('cloud_drive_webdav_status'),
    driverList: () => invoke<OpenListDriverInfo[]>('cloud_drive_driver_list'),
    storageCreate: (payload: Record<string, unknown>) =>
      invoke<Record<string, unknown> | null>('cloud_drive_storage_create', { payload }),
    storageUpdate: (id: string, payload: Record<string, unknown>) =>
      invoke<Record<string, unknown> | null>('cloud_drive_storage_update', { id, payload }),
    storageSetEnabled: (id: string, enabled: boolean) =>
      invoke<boolean>('cloud_drive_storage_set_enabled', { id, enabled }),
    storageDelete: (id: string) => invoke<boolean>('cloud_drive_storage_delete', { id }),
    openConsole: () => invoke<boolean>('cloud_drive_open_console'),
    onStatus: (handler: (state: CloudDriveState) => void) =>
      listen<CloudDriveState>('useful-tool://cloud-drive-status', handler),
  },
  converter: {
    engineStatus: () => invoke<ConverterEngineStatus>('converter_get_engine_status'),
    probePaths: (paths: string[]) => invoke<ConverterFileInfo[]>('converter_probe_paths', { paths }),
    enqueue: (requests: ConvertRequest[]) => invoke<ConvertTask[]>('converter_enqueue', { requests }),
    start: () => invoke<ConvertTask[]>('converter_start'),
    cancel: (taskId?: string) => invoke<ConvertTask[]>('converter_cancel', { taskId }),
    getQueue: () => invoke<ConvertTask[]>('converter_get_queue'),
    clearFinished: () => invoke<ConvertTask[]>('converter_clear_finished'),
    removeTask: (taskId: string) => invoke<ConvertTask[]>('converter_remove_task', { taskId }),
    openOutput: (taskId?: string) => invoke<boolean>('converter_open_output', { taskId }),
    onTask: (handler: (task: ConvertTask) => void) =>
      listen<ConvertTask>('useful-tool://converter-task', handler),
    onQueue: (handler: (queue: ConvertTask[]) => void) =>
      listen<ConvertTask[]>('useful-tool://converter-queue', handler),
  },
  bookmarks: {
    discoverSources: () => invoke<BookmarkSource[]>('bookmarks_discover_sources'),
    load: (sourceIds?: string[]) => invoke<BookmarkEntry[]>('bookmarks_load', { sourceIds }),
    importHtml: (input: { path?: string; content?: string; sourceName?: string }) =>
      invoke<BookmarkEntry[]>('bookmarks_import_html', {
        path: input.path,
        content: input.content,
        sourceName: input.sourceName,
      }),
    loadFile: (input: { path: string; sourceName?: string }) =>
      invoke<BookmarkEntry[]>('bookmarks_load_file', { path: input.path, sourceName: input.sourceName }),
    startScan: (opts?: { sourceIds?: string[]; concurrency?: number; useSystemProxy?: boolean }) =>
      invoke<BookmarkScanSummary>('bookmarks_start_scan', {
        sourceIds: opts?.sourceIds,
        concurrency: opts?.concurrency,
        useSystemProxy: opts?.useSystemProxy,
      }),
    cancelScan: () => invoke<boolean>('bookmarks_cancel_scan'),
    getItems: () => invoke<BookmarkEntry[]>('bookmarks_get_items'),
    getScanSummary: () => invoke<BookmarkScanSummary | null>('bookmarks_get_scan_summary'),
    checkBrowserRunning: (sourceId: string) =>
      invoke<BrowserRunningInfo>('bookmarks_check_browser_running', { sourceId }),
    cleanSelected: (input: { sourceId: string; bookmarkIds: string[]; force?: boolean }) =>
      invoke<BookmarkCleanResult>('bookmarks_clean_selected', {
        sourceId: input.sourceId,
        bookmarkIds: input.bookmarkIds,
        force: input.force,
      }),
    listBackups: () => invoke<BookmarkBackupInfo[]>('bookmarks_list_backups'),
    restoreBackup: (backupPath: string) =>
      invoke<boolean>('bookmarks_restore_backup', { backupPath }),
    exportHtml: (opts?: { entries?: BookmarkEntry[]; outputPath?: string }) =>
      invoke<string>('bookmarks_export_html', { entries: opts?.entries, outputPath: opts?.outputPath }),
    getPinned: () => invoke<PinnedBookmark[]>('bookmarks_get_pinned'),
    togglePinned: (bookmark: PinnedBookmark) =>
      invoke<PinnedBookmark[]>('bookmarks_toggle_pinned', { bookmark }),
    openUrl: (url: string) => invoke<boolean>('bookmarks_open_url', { url }),
    onScanProgress: (handler: (progress: BookmarkScanProgress) => void) =>
      listen<BookmarkScanProgress>('useful-tool://bookmarks-scan-progress', handler),
    onPinned: (handler: (pins: PinnedBookmark[]) => void) =>
      listen<PinnedBookmark[]>('useful-tool://bookmarks-pinned-updated', handler),
  },
  window: {
    /** M3：冷启动主窗口以 visible=false 创建，前端首帧渲染完成后显窗，消除白闪。 */
    show: async () => {
      if (!isTauri()) return
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      await getCurrentWindow().show()
    },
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
  /** 全量拖拽状态（enter/over/leave/drop），坐标保持 Tauri 物理像素，由调用方按 DPR 换算。 */
  onDragDropEvent: async (handler: (payload: DragDropEventPayload) => void): Promise<() => void> => {
    if (!isTauri()) return () => undefined
    const { getCurrentWebview } = await import('@tauri-apps/api/webview')
    return getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload
      if (payload.type === 'drop') {
        handler({ type: 'drop', position: payload.position, paths: payload.paths })
      } else if (payload.type === 'enter') {
        handler({ type: 'enter', position: payload.position, paths: payload.paths })
      } else if (payload.type === 'over') {
        handler({ type: 'over', position: payload.position, paths: [] })
      } else {
        handler({ type: 'leave', position: null, paths: [] })
      }
    })
  },
}

export default bridge
