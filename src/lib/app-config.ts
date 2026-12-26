/**
 * Useful Tool — Phase 1.5 全局配置模型（TS 端与 src-tauri/src/app_state.rs 一一对应）。
 *
 * 所有持久化设置都收口到 AppConfig；页面不各自造持久化状态。
 * 新增字段必须同时：1) 升级 normalizeAppConfig 的默认合并；2) 更新 Rust AppConfig；
 * 3) 增加 Rust roundtrip 测试。
 */

export const ZOOM_LEVELS = [90, 100, 110, 115, 125] as const
export type ZoomPercent = (typeof ZOOM_LEVELS)[number]
export const DEFAULT_GREETING = '你好，欢迎回来。'

export const MEMORY_AREA_IDS = [
  'working_set',
  'system_file_cache',
  'standby_list',
  'low_priority_standby_list',
  'modified_page_list',
] as const
export type MemoryAreaId = (typeof MEMORY_AREA_IDS)[number]

export const MEMORY_AREA_LABELS: Record<MemoryAreaId, { label: string; description: string }> = {
  working_set: { label: '工作集 Working Set', description: '回收各进程的闲置工作集页，不结束进程。' },
  system_file_cache: { label: '系统文件缓存 System File Cache', description: '文件缓存与元数据缓冲区，可按需回填。' },
  standby_list: { label: '待机列表 Standby List', description: '优先级最低、随时可回收的缓存页。' },
  low_priority_standby_list: { label: '低优先级待机列表', description: '低优先级 Standby List 的缓存页。' },
  modified_page_list: { label: '修改页列表 Modified Page List', description: '先写回磁盘再回收的修改页。' },
}

export const ENGINE_IDS = ['mihomo', 'aria2c', 'openlist', 'ytdlp', 'ncmdump', 'ffmpeg', 'pandoc'] as const
export type EngineId = (typeof ENGINE_IDS)[number]

export const ENGINE_LABELS: Record<EngineId, string> = {
  mihomo: 'Mihomo',
  aria2c: 'Aria2',
  openlist: 'OpenList',
  ytdlp: 'yt-dlp',
  ncmdump: 'ncmdump',
  ffmpeg: 'FFmpeg',
  pandoc: 'Pandoc',
}

export interface PluginState {
  enabled: boolean
  pinned: boolean
}

/** Phase 2D-1：本地插件安装时持久化的授权记录。 */
export interface PluginGrant {
  grantedPermissions: string[]
  manifestSha256: string
  installedAt: number
}

/** Phase 1.6：插件信任策略（AppConfig 持久化，默认个人宽松）。 */
export type PluginTrustMode = 'permissive' | 'strict'

/* --------------------------------------------------------------------------
   Phase 1.7：Bento 工作台布局 / 卡片样式 / dashboardWidgets 契约类型
   -------------------------------------------------------------------------- */

export const DASHBOARD_WIDGET_SIZES = ['1x1', '2x1', '1x2', '2x2', '4x1'] as const
export type DashboardWidgetSize = (typeof DASHBOARD_WIDGET_SIZES)[number]

export const DASHBOARD_WIDGET_SURFACES = ['control', 'telemetry', 'content'] as const
export type DashboardWidgetSurface = (typeof DASHBOARD_WIDGET_SURFACES)[number]

export const DASHBOARD_WIDGET_REFRESH_MODES = ['push', 'poll', 'manual'] as const
export type DashboardWidgetRefreshMode = (typeof DASHBOARD_WIDGET_REFRESH_MODES)[number]

/** manifest.json `dashboardWidgets[]` v1.3 schema. */
export interface DashboardWidgetSpec {
  id: string
  title: string
  description: string
  entry: string
  surface: DashboardWidgetSurface
  supportedSizes: DashboardWidgetSize[]
  defaultSize: DashboardWidgetSize
  defaultVisible: boolean
  order?: number
  refreshMode: DashboardWidgetRefreshMode
  refreshIntervalMs?: number
  actions: string[]
}

export const DASHBOARD_BACKDROPS = ['plain', 'dot-grid', 'fine-grid'] as const
export type DashboardBackdrop = (typeof DASHBOARD_BACKDROPS)[number]
export const DASHBOARD_GAPS = ['compact', 'normal', 'relaxed'] as const
export type DashboardGap = (typeof DASHBOARD_GAPS)[number]
export const DASHBOARD_RADII = ['md', 'lg', 'xl'] as const
export type DashboardRadius = (typeof DASHBOARD_RADII)[number]
export type DashboardPreset = 'classic' | 'focus' | 'telemetry' | 'custom'

export const DASHBOARD_GAP_PX: Record<DashboardGap, number> = { compact: 12, normal: 16, relaxed: 20 }
export const DASHBOARD_RADIUS_PX: Record<DashboardRadius, number> = { md: 8, lg: 12, xl: 16 }
export const DASHBOARD_ROW_HEIGHT = 168
export const DASHBOARD_COLS = 4

export const WIDGET_SURFACE_OVERRIDES = ['auto', 'cream', 'dark', 'outline', 'coral'] as const
export type WidgetSurfaceOverride = (typeof WIDGET_SURFACE_OVERRIDES)[number]
export const WIDGET_ACCENTS = ['primary', 'teal', 'amber', 'ink'] as const
export type WidgetAccent = (typeof WIDGET_ACCENTS)[number]

export interface DashboardCardStyle {
  surfaceOverride: WidgetSurfaceOverride
  accent: WidgetAccent
  compactHeader: boolean
  hideSubtitle: boolean
}

export interface DashboardCardLayout {
  key: string
  x: number
  y: number
  w: number
  h: number
  visible: boolean
  style: DashboardCardStyle
}

export interface DashboardLayoutConfig {
  backdrop: DashboardBackdrop
  gap: DashboardGap
  radius: DashboardRadius
  preset: DashboardPreset
  cards: DashboardCardLayout[]
}

/* --------------------------------------------------------------------------
   Phase 1.8：声明式动态托盘菜单 trayItems → PLUGIN_SPEC v1.4
   -------------------------------------------------------------------------- */

export const TRAY_ITEM_KINDS = ['status', 'toggle', 'action'] as const
export type TrayItemKind = (typeof TRAY_ITEM_KINDS)[number]

/** manifest.json `trayItems[]` v1.4 schema（单插件 ≤ 2 项）。 */
export interface TrayItemSpec {
  id: string
  label: string
  kind: TrayItemKind
  actionId?: string
  defaultVisible?: boolean
  order?: number
}

/** AppConfig.trayMenu：用户对已启用插件托盘项的显隐与排序覆盖。 */
export interface TrayMenuConfig {
  /** 被用户取消勾选的全局 tray key：<pluginId>:<trayItemId>。 */
  hidden: string[]
  /** 插件托盘项的用户排序（全局 key 数组，未列出的按 manifest order）。 */
  order: string[]
}

export const DEFAULT_TRAY_MENU: TrayMenuConfig = { hidden: [], order: [] }

const defaultCardStyle = (): DashboardCardStyle => ({
  surfaceOverride: 'auto',
  accent: 'primary',
  compactHeader: false,
  hideSubtitle: false,
})

const defaultCard = (
  key: string,
  x: number,
  y: number,
  w: number,
  h: number,
  visible: boolean,
): DashboardCardLayout => ({ key, x, y, w, h, visible, style: defaultCardStyle() })

/**
 * 经典平衡（默认）布局：4 列 x 4 行的核心/预装可见卡刚好铺满、无空洞。
 * 隐藏卡保留默认尺寸；从卡片库添加时由引擎寻找空位。
 */
export const DEFAULT_DASHBOARD_LAYOUT: DashboardLayoutConfig = {
  backdrop: 'plain',
  gap: 'normal',
  radius: 'lg',
  preset: 'classic',
  cards: [
    defaultCard('core.proxy', 0, 0, 1, 1, true),
    defaultCard('core.memory', 1, 0, 2, 1, true),
    defaultCard('platform.components', 3, 0, 1, 1, true),
    defaultCard('core.downloads', 0, 1, 2, 1, true),
    defaultCard('useful.campus-auth:campus-auth', 2, 1, 1, 1, true),
    defaultCard('platform.plugins', 3, 1, 1, 1, true),
    defaultCard('core.clipboard', 0, 2, 2, 2, true),
    defaultCard('useful.bookmarks:bookmarks', 2, 2, 2, 2, true),
    defaultCard('platform.logs', 0, 4, 2, 1, false),
    defaultCard('useful.network-tools:network-tools', 0, 5, 1, 1, false),
    defaultCard('useful.video-downloader:video-downloader', 1, 5, 2, 1, false),
    defaultCard('useful.ncm-unlock:ncm-unlock', 3, 5, 1, 1, false),
    defaultCard('useful.cloud-drive:cloud-drive', 0, 6, 1, 1, false),
    defaultCard('useful.file-converter:file-converter', 1, 6, 1, 1, false),
    defaultCard('useful.startup-manager:startup-manager', 2, 6, 1, 1, false),
    defaultCard('useful.hash-check:hash-check', 3, 6, 1, 1, false),
    defaultCard('useful.lan-share:lan-share', 0, 7, 1, 1, false),
    defaultCard('useful.qr-kit:qr-kit', 1, 7, 1, 1, false),
  ],
}

/** sidebar.group 五槽位；workspace / platform 为受保护分组，不允许插件声明。 */
export const PLUGIN_SIDEBAR_GROUPS = ['network', 'media', 'files', 'system', 'extra'] as const
export type PluginSidebarGroup = (typeof PLUGIN_SIDEBAR_GROUPS)[number]
export const PLUGIN_GROUP_LABELS: Record<PluginSidebarGroup, string> = {
  network: '网络中心',
  media: '传输与媒体',
  files: '文件与效率',
  system: '系统维护',
  extra: '拓展工具',
}

/** 每个业务分组独立折叠状态；旧 Phase 1.5 的 extensions 键会迁移到 extra。 */
export type SidebarCollapsed = Record<string, boolean>

export interface ModuleDirs {
  aria2Download: string
  ytdlpDownload: string
  ncmOutput: string
  ncmSameSource: boolean
  openlistData: string
  converterOutput: string
}

export interface MihomoConfig {
  mixedPort: number
  httpPort: number
  socksPort: number
  externalControllerPort: number
  secret: string
  allowLan: boolean
  ipv6: boolean
  dnsMode: 'fake-ip' | 'redir-host'
  tunStack: 'system' | 'gvisor' | 'mixed'
  geoipUrl: string
  geositeUrl: string
}

export interface Aria2Config {
  mode: 'managed' | 'external'
  rpcUrl: string
  rpcPort: number
  rpcSecret: string
  maxConcurrentDownloads: number
  split: number
  maxConnections: number
  globalDownloadLimitKbps: number
  globalUploadLimitKbps: number
  trackerSubscriptions: string[]
  loadedTrackerCount: number
  userAgent: string
  portConflictPolicy: 'auto-shift' | 'prompt' | 'fail'
}

export interface OpenListConfig {
  listenPort: number
  allowLan: boolean
  webdavEnabled: boolean
  webdavPath: string
  adminPasswordInitialized: boolean
}

export interface YtDlpConfig {
  filenameTemplate: string
  proxyMode: 'mihomo' | 'system' | 'none'
  /** Phase 2C-Hotfix2.1：auto 按站点智能路由；其余为手动覆盖。 */
  cookieMode: 'auto' | 'none' | 'edge' | 'chrome' | 'cookies_file'
  /** 自动模式下 Cookie 强依赖站点默认读取的浏览器。 */
  cookieDefaultBrowser: 'edge' | 'chrome'
  /** 自动模式下需要 Cookie 的域名（支持子域匹配）。 */
  cookieDomains: string[]
  /** 旧版字段：保留以兼容历史 config.json。 */
  cookiesFromBrowser: 'chrome' | 'edge' | 'firefox' | 'none'
  cookiesFile: string
  format: 'mp4' | 'mkv' | 'webm' | 'best'
  embedSubs: boolean
  embedThumbnail: boolean
  embedMetadata: boolean
}

export interface NcmDumpConfig {
  conflictPolicy: 'skip' | 'overwrite' | 'rename'
  keepMetadata: boolean
  keepCover: boolean
  threads: number
}

export interface FormatEngineConfig {
  hardwareAcceleration: 'auto' | 'none' | 'nvenc' | 'qsv' | 'amf'
  threadLimit: number
  qualityPreset: 'high' | 'balanced' | 'fast'
}

export interface EngineSettings {
  mihomo: MihomoConfig
  aria2c: Aria2Config
  openlist: OpenListConfig
  ytdlp: YtDlpConfig
  ncmdump: NcmDumpConfig
  ffmpeg: FormatEngineConfig
  pandoc: FormatEngineConfig
}

export interface EngineAdvanced {
  rawConfig: string
  extraArgs: string
}

export interface MemoryCleanConfig {
  areas: MemoryAreaId[]
  autoClean: boolean
  threshold: number
  schedule: string
}

export interface AppConfig {
  theme: 'light' | 'dark' | 'system'
  /** 启动时显示开屏入场动效；默认开启。 */
  showSplash: boolean
  greeting: string
  closeToTray: boolean
  launchAtLogin: boolean
  silentAutostart: boolean
  trayIcon: boolean
  portableMode: boolean
  windowWidth: number
  windowHeight: number
  /** 全局界面缩放百分比，档位固定为 ZOOM_LEVELS，默认 100。 */
  zoomPercent: ZoomPercent
  /** 全局组件仓库目录（相对程序目录默认 bin/，也允许绝对路径）。 */
  componentRoot: string
  /** 单组件本机 .exe 路径覆盖：命中后优先使用，免重复下载。 */
  componentPaths: Record<string, string>
  /** 业务模块默认数据/输出目录。 */
  moduleDirs: ModuleDirs
  /** 插件启用 / 固定到侧栏状态，key 为插件 id。 */
  pluginStates: Record<string, PluginState>
  /** Phase 2D-1：本地插件安装授权（permission + manifest SHA-256）。 */
  pluginGrants: Record<string, PluginGrant>
  /** Phase 2D-1：每个外部插件经用户授权可读取的目录白名单。 */
  pluginAuthorizedDirs: Record<string, string[]>
  /** Phase 1.6：个人宽松 permissive / 严格隔离 strict。 */
  pluginTrustMode: PluginTrustMode
  /** 侧栏五个业务分组折叠状态（network / media / files / system / extra）。 */
  sidebarCollapsed: SidebarCollapsed
  /** Phase 1.7：Bento 工作台坐标、显隐与同源美化。 */
  dashboardLayout: DashboardLayoutConfig
  /** Phase 1.8：动态托盘菜单的插件项显隐与排序配置。 */
  trayMenu: TrayMenuConfig
  /** 七个引擎的常用图形化设置。 */
  engineSettings: EngineSettings
  /** 七个引擎的高级原生配置片段与 Extra CLI Args。 */
  engineAdvanced: Record<EngineId, EngineAdvanced>
  /** MemReduct 对齐的 Win32 可清理区域与自动清理规则。 */
  memoryClean: MemoryCleanConfig
}

export const DEFAULT_PLUGIN_STATES: Record<string, PluginState> = {
  'useful.campus-auth': { enabled: true, pinned: true },
  'useful.network-tools': { enabled: true, pinned: true },
  'useful.video-downloader': { enabled: true, pinned: true },
  'useful.ncm-unlock': { enabled: true, pinned: true },
  'useful.cloud-drive': { enabled: true, pinned: true },
  'useful.file-converter': { enabled: true, pinned: true },
  'useful.bookmarks': { enabled: true, pinned: true },
  'useful.startup-manager': { enabled: true, pinned: true },
  'useful.hash-check': { enabled: true, pinned: true },
  'useful.lan-share': { enabled: true, pinned: true },
  'useful.qr-kit': { enabled: true, pinned: true },
}

export const DEFAULT_MEMORY_AREAS: MemoryAreaId[] = [...MEMORY_AREA_IDS]

export const DEFAULT_APP_CONFIG: AppConfig = {
  theme: 'light',
  showSplash: true,
  greeting: DEFAULT_GREETING,
  closeToTray: true,
  launchAtLogin: false,
  silentAutostart: true,
  trayIcon: true,
  portableMode: false,
  windowWidth: 1440,
  windowHeight: 900,
  zoomPercent: 100,
  componentRoot: 'bin',
  componentPaths: {},
  moduleDirs: {
    aria2Download: 'D:\\Downloads',
    ytdlpDownload: 'D:\\Videos\\Downloads',
    ncmOutput: 'D:\\Music\\Unlocked',
    ncmSameSource: false,
    openlistData: 'D:\\UsefulTool\\data\\openlist',
    converterOutput: 'D:\\UsefulTool\\output',
  },
  pluginStates: DEFAULT_PLUGIN_STATES,
  pluginGrants: {},
  pluginAuthorizedDirs: {},
  pluginTrustMode: 'permissive',
  sidebarCollapsed: { network: false, media: false, files: false, system: false, extra: false },
  dashboardLayout: DEFAULT_DASHBOARD_LAYOUT,
  trayMenu: DEFAULT_TRAY_MENU,
  engineSettings: {
    mihomo: {
      mixedPort: 7890,
      httpPort: 7891,
      socksPort: 7892,
      externalControllerPort: 9090,
      secret: '',
      allowLan: false,
      ipv6: false,
      dnsMode: 'fake-ip',
      tunStack: 'mixed',
      geoipUrl: 'https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geoip.dat',
      geositeUrl: 'https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geosite.dat',
    },
    aria2c: {
      mode: 'managed',
      rpcUrl: 'http://127.0.0.1:6800/jsonrpc',
      rpcPort: 6800,
      rpcSecret: '',
      maxConcurrentDownloads: 5,
      split: 16,
      maxConnections: 16,
      globalDownloadLimitKbps: 0,
      globalUploadLimitKbps: 0,
      trackerSubscriptions: [
        'https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt',
        'https://raw.githubusercontent.com/XIU2/TrackersListCollection/master/best.txt',
      ],
      loadedTrackerCount: 0,
      userAgent: 'UsefulTool/1.5 (Windows NT 10.0; Win64; x64)',
      portConflictPolicy: 'auto-shift',
    },
    openlist: {
      listenPort: 5244,
      allowLan: false,
      webdavEnabled: true,
      webdavPath: '/dav',
      adminPasswordInitialized: false,
    },
    ytdlp: {
      filenameTemplate: '%(title)s.%(ext)s',
      proxyMode: 'mihomo',
      cookieMode: 'auto',
      cookieDefaultBrowser: 'edge',
      cookieDomains: ['douyin.com', 'xiaohongshu.com', 'weibo.com'],
      cookiesFromBrowser: 'none',
      cookiesFile: '',
      format: 'mp4',
      embedSubs: true,
      embedThumbnail: false,
      embedMetadata: true,
    },
    ncmdump: {
      conflictPolicy: 'rename',
      keepMetadata: true,
      keepCover: true,
      threads: 4,
    },
    ffmpeg: { hardwareAcceleration: 'auto', threadLimit: 0, qualityPreset: 'balanced' },
    pandoc: { hardwareAcceleration: 'auto', threadLimit: 0, qualityPreset: 'balanced' },
  },
  engineAdvanced: {
    mihomo: {
      rawConfig: [
        '# mihomo 覆盖片段（config.yaml）',
        'mixed-port: 7890',
        'allow-lan: false',
        'mode: rule',
        'log-level: info',
        'external-controller: 127.0.0.1:9090',
        'dns:',
        '  enable: true',
        '  enhanced-mode: fake-ip',
      ].join('\n'),
      extraArgs: '',
    },
    aria2c: {
      rawConfig: [
        'enable-rpc=true',
        'rpc-listen-all=false',
        'continue=true',
        'file-allocation=prealloc',
        'bt-save-metadata=true',
        'max-concurrent-downloads=5',
        'split=16',
      ].join('\n'),
      extraArgs: '',
    },
    openlist: {
      rawConfig: [
        '{',
        '  "scheme": { "address": "127.0.0.1", "port": 5244 },',
        '  "tls": { "enable": false },',
        '  "temp_dir": ""',
        '}',
      ].join('\n'),
      extraArgs: '',
    },
    ytdlp: {
      rawConfig: [
        '# yt-dlp 默认行为覆盖片段',
        '--no-playlist',
        '--write-subs',
        '--write-thumbnail',
        '--embed-metadata',
      ].join('\n'),
      extraArgs: '',
    },
    ncmdump: {
      rawConfig: [
        '# ncmdump 行为覆盖片段',
        '--recursive',
        '--keep-metadata',
        '--keep-cover',
      ].join('\n'),
      extraArgs: '',
    },
    ffmpeg: {
      rawConfig: [
        '# FFmpeg 默认参数覆盖片段',
        '-hide_banner',
        '-y',
        '-movflags +faststart',
      ].join('\n'),
      extraArgs: '',
    },
    pandoc: {
      rawConfig: [
        '# Pandoc 默认参数覆盖片段',
        '--standalone',
        '--wrap=preserve',
      ].join('\n'),
      extraArgs: '',
    },
  },
  memoryClean: {
    areas: DEFAULT_MEMORY_AREAS,
    autoClean: true,
    threshold: 85,
    schedule: 'off',
  },
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mergeKnown(base: unknown, incoming: unknown): unknown {
  if (Array.isArray(base)) return Array.isArray(incoming) ? incoming : [...base]
  if (!isPlainObject(base)) return incoming === undefined ? base : incoming
  if (!isPlainObject(incoming)) return base
  const out: Record<string, unknown> = { ...base }
  for (const [key, val] of Object.entries(incoming)) {
    // map-like fields (componentPaths / pluginStates / engineAdvanced) start empty — keep user keys.
    if (!(key in out)) {
      out[key] = val
      continue
    }
    out[key] = mergeKnown(out[key], val)
  }
  return out
}

/** 兼容旧 config.json：只接受已知字段，并自动补全 Phase 1.5 新增默认值。 */
export function normalizeAppConfig(raw: unknown): AppConfig {
  const merged = mergeKnown(structuredClone(DEFAULT_APP_CONFIG), raw) as AppConfig
  if (typeof merged.showSplash !== 'boolean') merged.showSplash = true
  if (!(ZOOM_LEVELS as readonly number[]).includes(merged.zoomPercent)) merged.zoomPercent = 100
  if (!merged.componentRoot.trim()) merged.componentRoot = 'bin'
  merged.pluginStates = { ...DEFAULT_PLUGIN_STATES, ...merged.pluginStates }
  if (merged.pluginTrustMode !== 'permissive' && merged.pluginTrustMode !== 'strict') {
    merged.pluginTrustMode = 'permissive'
  }
  const collapsed = merged.sidebarCollapsed as Record<string, unknown>
  if (typeof collapsed.extensions === 'boolean') {
    if (collapsed.extensions) collapsed.extra = true
    delete collapsed.extensions
  }
  for (const group of PLUGIN_SIDEBAR_GROUPS) collapsed[group] = Boolean(collapsed[group])
  if (
    !merged.dashboardLayout ||
    typeof merged.dashboardLayout !== 'object' ||
    !Array.isArray(merged.dashboardLayout.cards) ||
    merged.dashboardLayout.cards.length === 0
  ) {
    merged.dashboardLayout = structuredClone(DEFAULT_DASHBOARD_LAYOUT)
  } else {
    if (!(DASHBOARD_BACKDROPS as readonly string[]).includes(merged.dashboardLayout.backdrop)) merged.dashboardLayout.backdrop = 'plain'
    if (!(DASHBOARD_GAPS as readonly string[]).includes(merged.dashboardLayout.gap)) merged.dashboardLayout.gap = 'normal'
    if (!(DASHBOARD_RADII as readonly string[]).includes(merged.dashboardLayout.radius)) merged.dashboardLayout.radius = 'lg'
    if (!['classic', 'focus', 'telemetry', 'custom'].includes(merged.dashboardLayout.preset)) merged.dashboardLayout.preset = 'custom'
    const incomingCards = merged.dashboardLayout.cards.filter(
      (card): card is (typeof merged.dashboardLayout.cards)[number] => Boolean(card && typeof card.key === 'string'),
    )
    const byKey = new Map(incomingCards.map((c) => [c.key, c]))
    const defaultKeys = new Set(DEFAULT_DASHBOARD_LAYOUT.cards.map((card) => card.key))
    const defaultStyle = DEFAULT_DASHBOARD_LAYOUT.cards[0]?.style
    const normalizedDefaults = DEFAULT_DASHBOARD_LAYOUT.cards.map((fallback) => {
      const incoming = byKey.get(fallback.key)
      if (!incoming) return structuredClone(fallback)
      return {
        ...fallback,
        ...incoming,
        style: { ...fallback.style, ...(incoming.style ?? {}) },
      }
    })
    // Preserve runtime plugin cards (e.g. useful.wallpaper:daily-wallpaper) that are
    // not part of the built-in default layout. Dropping them here made the card
    // library unable to ever add a newly installed local widget.
    const extraCards = incomingCards
      .filter((card) => !defaultKeys.has(card.key))
      .map((card) => ({
        ...card,
        style: { ...defaultStyle, ...(card.style ?? {}) },
      }))
    merged.dashboardLayout.cards = [...normalizedDefaults, ...extraCards]
  }
  if (!isPlainObject(merged.trayMenu)) {
    merged.trayMenu = structuredClone(DEFAULT_TRAY_MENU)
  } else {
    const tm = merged.trayMenu as unknown as Record<string, unknown>
    const stringList = (value: unknown): string[] =>
      Array.isArray(value) ? Array.from(new Set(value.filter((item): item is string => typeof item === 'string' && item.trim() !== ''))) : []
    merged.trayMenu = { hidden: stringList(tm.hidden), order: stringList(tm.order) }
  }
  for (const id of ENGINE_IDS) {
    const settings = merged.engineSettings as unknown as Record<string, unknown>
    const advanced = merged.engineAdvanced as Record<string, unknown>
    if (!settings[id]) settings[id] = structuredClone(DEFAULT_APP_CONFIG.engineSettings[id])
    if (!advanced[id]) advanced[id] = structuredClone(DEFAULT_APP_CONFIG.engineAdvanced[id])
  }
  const ytdlp = merged.engineSettings.ytdlp
  if (!['auto', 'none', 'edge', 'chrome', 'cookies_file'].includes(ytdlp.cookieMode)) ytdlp.cookieMode = 'auto'
  if (ytdlp.cookieDefaultBrowser !== 'edge' && ytdlp.cookieDefaultBrowser !== 'chrome') ytdlp.cookieDefaultBrowser = 'edge'
  if (!Array.isArray(ytdlp.cookieDomains)) {
    ytdlp.cookieDomains = [...DEFAULT_APP_CONFIG.engineSettings.ytdlp.cookieDomains]
  } else {
    ytdlp.cookieDomains = Array.from(
      new Set(
        ytdlp.cookieDomains
          .filter((domain): domain is string => typeof domain === 'string')
          .map((domain) => domain.trim().replace(/^\*?\./, '').toLowerCase())
          .filter(Boolean),
      ),
    )
  }
  const allowed = new Set<string>(MEMORY_AREA_IDS)
  merged.memoryClean.areas = Array.from(new Set(merged.memoryClean.areas.filter((a): a is MemoryAreaId => allowed.has(a))))
  if (merged.memoryClean.areas.length === 0) merged.memoryClean.areas = [...DEFAULT_MEMORY_AREAS]
  return merged
}
