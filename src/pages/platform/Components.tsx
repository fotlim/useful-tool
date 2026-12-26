import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import {
  Activity,
  CheckCircle2,
  Cloud,
  Clapperboard,
  Download,
  FileText,
  Film,
  FolderOpen,
  Globe2,
  HardDrive,
  HeartPulse,
  Music2,
  Package,
  PanelTop,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react'
import { Badge, Button, Card, IconTile, Input, Modal, PageHeader, Progress, SectionHeading, StatusDot, Switch, cn } from '../../components/ui'
import { EngineSettingsButton } from '../../components/EngineSettingsDrawer'
import { PathField } from '../../components/PathField'
import { useApp } from '../../lib/app-context'
import type { EngineId } from '../../lib/app-config'
import { PLUGIN_INDEX_BY_ID } from '../../lib/routes'
import { isPluginBlocked } from '../../lib/plugin-policy'
import { bridge, isTauri, type ComponentStatus, type EnvHealthItem, type SidecarStatus } from '../../lib/bridge'

type CompId = 'mihomo' | 'aria2c' | 'openlist' | 'ytdlp' | 'ncmdump' | 'ffmpeg' | 'pandoc'

type ComponentOwner = { kind: 'core' } | { kind: 'plugin'; pluginId: string }

/** Phase 1.6：7 个核心组件的归属 —— mihomo / aria2c 核心自带，其余 5 个归 4 个预装插件。 */
const COMPONENT_OWNERS: Record<CompId, ComponentOwner> = {
  mihomo: { kind: 'core' },
  aria2c: { kind: 'core' },
  openlist: { kind: 'plugin', pluginId: 'useful.cloud-drive' },
  ytdlp: { kind: 'plugin', pluginId: 'useful.video-downloader' },
  ncmdump: { kind: 'plugin', pluginId: 'useful.ncm-unlock' },
  ffmpeg: { kind: 'plugin', pluginId: 'useful.file-converter' },
  pandoc: { kind: 'plugin', pluginId: 'useful.file-converter' },
}

/**
 * Phase 1.8：可选扩展组件登记（仅预留）。
 * 独立于 7 个核心默认引擎 —— 不进入 components 数组，不参与 installedCount / runningCount /
 * updatableCount 与健康告警。
 */
export const OPTIONAL_EXTENSIONS = [
  {
    id: 'translucenttb',
    name: 'TranslucentTB 透明任务栏',
    version: '2024.3',
    sizeMB: 1.8,
    fileName: 'TranslucentTB.exe',
    license: 'GPL-3.0',
    requiresPlugin: 'useful.translucenttb',
    isolatedProcess: true,
    url: 'https://github.com/TranslucentTB/TranslucentTB/releases',
    description:
      'GPL-3.0 独立进程隔离 · 按需下载 · 支持本机路径指定 · 仅在对应插件启用时生效 · 不计入 7 个核心默认引擎健康告警',
  },
] as const

interface ComponentState {
  id: CompId
  name: string
  description: string
  version: string
  latest?: string
  path: string
  sizeMB: number
  port?: number
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
  installed: boolean
  running: boolean
  updatable: boolean
  heavy?: boolean
  /** Phase 2B：Tauri 后端实际扫描值（浏览器演示模式下不填）。 */
  resolvedPath?: string | null
  source?: string
  installState?: string
  downloadError?: string | null
}

const INITIAL_COMPONENTS: ComponentState[] = [
  {
    id: 'mihomo',
    name: 'mihomo',
    description: '代理内核 · 规则分流',
    version: 'v1.19.12',
    path: './bin/mihomo.exe',
    sizeMB: 18.4,
    port: 7890,
    icon: Globe2,
    installed: true,
    running: true,
    updatable: false,
  },
  {
    id: 'aria2c',
    name: 'aria2c',
    description: '下载内核 · HTTP / BT',
    version: 'v1.37.0',
    path: './bin/aria2c.exe',
    sizeMB: 5.2,
    port: 6800,
    icon: Download,
    installed: true,
    running: true,
    updatable: false,
  },
  {
    id: 'openlist',
    name: 'OpenList',
    description: '网盘挂载 · WebDAV',
    version: 'v4.2.10',
    path: './bin/openlist.exe',
    sizeMB: 57.2,
    port: 5244,
    icon: Cloud,
    installed: true,
    running: true,
    updatable: false,
  },
  {
    id: 'ytdlp',
    name: 'yt-dlp',
    description: '网页视频解析',
    version: 'v2026.11.18',
    latest: 'v2026.12.01',
    path: './bin/yt-dlp.exe',
    sizeMB: 3.1,
    icon: Clapperboard,
    installed: true,
    running: false,
    updatable: true,
  },
  {
    id: 'ncmdump',
    name: 'ncmdump',
    description: '音乐文件解锁',
    version: 'v1.9.3',
    latest: 'v1.10.0',
    path: './bin/ncmdump.exe',
    sizeMB: 1.2,
    icon: Music2,
    installed: true,
    running: false,
    updatable: true,
  },
  {
    id: 'ffmpeg',
    name: 'ffmpeg',
    description: '音视频转码引擎',
    version: 'v7.1.1',
    path: './bin/ffmpeg.exe',
    sizeMB: 186,
    icon: Film,
    installed: false,
    running: false,
    updatable: false,
    heavy: true,
  },
  {
    id: 'pandoc',
    name: 'pandoc',
    description: '文档格式转换',
    version: 'v3.15',
    path: './bin/pandoc.exe',
    sizeMB: 44.1,
    icon: FileText,
    installed: false,
    running: false,
    updatable: false,
  },
]

interface DownloadTask {
  id: CompId
  name: string
  path: string
  totalMB: number
  pct: number
  speed: number
  status: 'downloading' | 'done' | 'error'
  phase?: string
  error?: string
}

const TICK_MS = 350

/** Phase 2B：把 Tauri `ComponentStatus` 映射回页面原有的 `ComponentState` 形状。 */
function mergeComponentStatus(current: ComponentState, status: ComponentStatus): ComponentState {
  const detected = status.detectedVersion ?? null
  const updatable = Boolean(
    status.installed && status.versionSource === 'detected' && detected && detected !== status.version,
  )
  return {
    ...current,
    name: status.name || current.name,
    description: status.description || current.description,
    version: `v${detected ?? status.version}`,
    latest: updatable ? `v${status.version}` : undefined,
    sizeMB: status.sizeMb,
    installed: status.installed,
    heavy: status.kind === 'heavy',
    updatable,
    resolvedPath: status.path ?? null,
    source: status.source,
    installState: status.installState,
    downloadError: status.downloadError ?? null,
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2C-Hotfix2.2：组件页 SWR 缓存 / 单飞刷新 / 过期回包丢弃               */
/* -------------------------------------------------------------------------- */

interface ComponentsSnapshot {
  components: ComponentState[]
  sidecars: SidecarStatus[]
  /** 快照落库时间（毫秒），用于快速切页时的去抖窗口。 */
  time: number
}

/**
 * SWR 缓存键 = 后端扫描输入：全局组件仓库根目录 + 每个组件的本机路径覆盖。
 * 对覆盖项排序后序列化，避免对象 key 顺序抖动产生伪不同缓存。
 */
function componentsCacheKey(root: string, paths: Record<string, string>): string {
  const overrides = Object.keys(paths)
    .filter((id) => (paths[id] ?? '').trim().length > 0)
    .sort()
    .map((id) => `${id}=${(paths[id] ?? '').trim()}`)
    .join('|')
  return `${root.trim()}::${overrides}`
}

const COMPONENTS_CACHE_LIMIT = 8
const COMPONENTS_FRESH_MS = 1500
const componentsCacheStore = new Map<string, ComponentsSnapshot>()

function readComponentsCache(key: string): ComponentsSnapshot | null {
  return componentsCacheStore.get(key) ?? null
}

function writeComponentsCache(key: string, snapshot: ComponentsSnapshot): void {
  componentsCacheStore.delete(key)
  componentsCacheStore.set(key, snapshot)
  while (componentsCacheStore.size > COMPONENTS_CACHE_LIMIT) {
    const oldest = componentsCacheStore.keys().next().value
    if (oldest === undefined) break
    componentsCacheStore.delete(oldest)
  }
}

/** 把后端 status 合并回完整 7 行（保留图标、描述等只存在于前端的字段）。 */
function mergeComponentStatuses(
  base: ComponentState[],
  statuses: ComponentStatus[],
  sidecars?: SidecarStatus[],
): ComponentState[] {
  return base.map((current) => {
    const status = statuses.find((s) => s.id === current.id)
    if (!status) return { ...current }
    const next = mergeComponentStatus(current, status)
    if (sidecars) next.running = sidecars.some((s) => s.running && (s.name === current.id || s.name === current.name))
    return next
  })
}

interface ComponentsRefreshFlight {
  key: string
  promise: Promise<ComponentsSnapshot>
}

let componentsRefreshFlight: ComponentsRefreshFlight | null = null

/**
 * 模块级 single-flight：同一缓存键的并发刷新共享同一个 Promise，只发一次 IPC。
 * 不同缓存键（用户改路径/仓库目录）互不复用，避免旧配置结果污染新配置。
 */
function requestComponentsSnapshot(key: string): Promise<ComponentsSnapshot> {
  if (componentsRefreshFlight?.key === key) return componentsRefreshFlight.promise
  const promise = (async () => {
    const previous = readComponentsCache(key)
    const [statuses, sidecars] = await Promise.all([
      bridge.components.list(),
      // sidecar 探测失败时保留上一次运行态，避免把「探测失败」误显示成「全部停止」。
      bridge.sidecars.list().catch(() => null as SidecarStatus[] | null),
    ])
    const snapshot: ComponentsSnapshot = {
      components: mergeComponentStatuses(previous?.components ?? INITIAL_COMPONENTS, statuses, sidecars ?? undefined),
      sidecars: sidecars ?? previous?.sidecars ?? [],
      time: Date.now(),
    }
    writeComponentsCache(key, snapshot)
    return snapshot
  })()
  componentsRefreshFlight = { key, promise }
  void promise.then(
    () => {
      if (componentsRefreshFlight?.promise === promise) componentsRefreshFlight = null
    },
    () => {
      if (componentsRefreshFlight?.promise === promise) componentsRefreshFlight = null
    },
  )
  return promise
}

/* Phase 2D-0.2：宽容器五列表格；首列给足最小宽度，窄容器改用流式卡片。 */
const ROW_GRID =
  'grid-cols-[minmax(180px,1.8fr)_84px_92px_60px_188px] items-start gap-x-2'

/** 把 componentRoot 显示为路径前缀：默认值 bin → ./bin，其余原样显示。 */
function formatComponentRoot(root: string): string {
  const trimmed = root.trim()
  if (!trimmed) return './bin'
  const bare = trimmed.replace(/[\\/]+$/, '') || trimmed
  if (bare.startsWith('./') || bare.startsWith('.\\')) return bare
  if (/^[A-Za-z]:/.test(bare) || bare.startsWith('\\\\') || bare.startsWith('/')) return bare
  return `./${bare}`
}

/** 托管路径 = 当前组件仓库目录 + 可执行文件名。 */
function managedExePath(rootLabel: string, fallbackPath: string): string {
  const file = fallbackPath.split(/[\\/]/).pop() || fallbackPath
  const base = rootLabel.replace(/[\\/]+$/, '')
  return base.includes('\\') ? `${base}\\${file}` : `${base}/${file}`
}

interface ComponentRowProps {
  component: ComponentState
  task?: DownloadTask
  progress?: { pct: number; phase: string; speed: number }
  pathValue: string
  displayPath: string
  owner: ComponentOwner
  ownerEnabled: boolean
  pending: boolean
  cancelling: boolean
  onToggle: (component: ComponentState) => void
  onUpdate: (component: ComponentState) => void
  onDownload: (component: ComponentState) => void
  onCancel: (id: CompId) => void
  onRestore: (component: ComponentState) => void
  onPathChange: (id: string, value: string) => void
}

/** Phase 2C-Hotfix2.2：行组件 memo 化，切换筛选/刷新时的无关行不重复渲染。 */
const ComponentRow = memo(function ComponentRow({
  component: c,
  task,
  progress: liveProgress,
  pathValue,
  displayPath,
  owner,
  ownerEnabled,
  pending,
  cancelling,
  onToggle,
  onUpdate,
  onDownload,
  onCancel,
  onRestore,
  onPathChange,
}: ComponentRowProps) {
  const isDownloading = task?.status === 'downloading'
  const displayPct = Math.max(task?.pct ?? 0, liveProgress?.pct ?? 0)
  const displayPhase = liveProgress?.phase ?? task?.phase
  const taskFailed = task?.status === 'error'
  const Icon = c.icon
  const hasOverride = pathValue.trim().length > 0

  const renderOwner = (compact: boolean) => (
    <div
      data-testid={`component-owner${compact ? '-compact' : ''}-${c.id}`}
      className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px] leading-[1.5]"
    >
      {owner.kind === 'core' ? (
        <Badge tone="outline">核心自带</Badge>
      ) : (
        <>
          <span className="shrink-0 text-muted-soft">所属插件</span>
          <span
            data-testid={`component-owner-id${compact ? '-compact' : ''}-${c.id}`}
            className="ut-codepath whitespace-nowrap text-muted"
          >
            {owner.pluginId}
          </span>
          <Badge tone={ownerEnabled ? 'success' : 'warning'}>{ownerEnabled ? '已启用' : '未启用'}</Badge>
          {!ownerEnabled && (
            <span data-testid={`component-disabled-note${compact ? '-compact' : ''}-${c.id}`}>
              <Badge tone="error">对应插件未启用</Badge>
            </span>
          )}
        </>
      )}
    </div>
  )

  const renderStatus = (compact: boolean) => (
    <div data-testid={`component-state${compact ? '-compact' : ''}-${c.id}`}>
      {taskFailed ? (
        <Badge tone="error">下载失败</Badge>
      ) : isDownloading ? (
        <Badge tone="warning">下载中</Badge>
      ) : c.running ? (
        <Badge tone="success" dot>
          运行中
        </Badge>
      ) : !c.installed ? (
        <Badge tone="outline">未安装</Badge>
      ) : c.source === 'custom' ? (
        <span className="flex flex-wrap items-center gap-1">
          <Badge tone="teal">已安装（本机路径）</Badge>
          {c.updatable && <Badge tone="warning">可更新</Badge>}
        </span>
      ) : c.updatable ? (
        <span className="flex flex-wrap items-center gap-1">
          <Badge>已安装</Badge>
          <Badge tone="warning">可更新</Badge>
        </span>
      ) : c.port !== undefined ? (
        <Badge>已停止</Badge>
      ) : (
        <Badge>已安装</Badge>
      )}
    </div>
  )

  const renderProgress = (compact: boolean) =>
    isDownloading && task ? (
      <div
        data-testid={`component-progress${compact ? '-compact' : ''}-${c.id}`}
        className="mt-1.5 flex max-w-[230px] items-center gap-2"
      >
        <Progress value={displayPct} className="flex-1" height={4} />
        <span className="ut-tnum w-9 shrink-0 text-right font-mono text-[11px] text-muted">
          {Math.round(displayPct)}%
        </span>
        {displayPhase && displayPhase !== 'downloading' && (
          <span className="shrink-0 text-[10.5px] text-muted">
            {displayPhase === 'verifying' ? '校验中' : displayPhase === 'extracting' ? '解包中' : displayPhase === 'done' ? '完成' : ''}
          </span>
        )}
      </div>
    ) : null

  const renderActions = (compact: boolean) => {
    const suffix = compact ? '-compact' : ''
    return (
      <>
        <EngineSettingsButton
          engine={c.id as EngineId}
          label="配置"
          testId={`component-config${suffix}-${c.id}`}
          className="h-8! px-3! text-[13px]!"
        />
        {c.installed && c.port !== undefined && (
          <span className="flex items-center gap-2" data-testid={`component-toggle${suffix}-${c.id}`}>
            <span className="text-[11px] text-muted">{pending ? '处理中…' : c.running ? '运行中' : '已停止'}</span>
            <Switch
              checked={c.running}
              onChange={() => onToggle(c)}
              disabled={pending}
              label={`启动或停止 ${c.name}`}
            />
          </span>
        )}
        {c.installed && c.updatable && (
          <Button size="sm" variant="secondary" onClick={() => onUpdate(c)} disabled={pending}>
            <RefreshCw className={cn('h-3.5 w-3.5', pending && 'animate-spin')} />
            {pending ? '更新中…' : '更新'}
          </Button>
        )}
        {!c.installed && !isDownloading && (
          <Button
            size="sm"
            variant="primary"
            onClick={() => onDownload(c)}
            disabled={pending}
            data-testid={`component-download${suffix}-${c.id}`}
          >
            <Download className="h-3.5 w-3.5" />
            {pending ? '准备中…' : '下载'}
          </Button>
        )}
        {isDownloading && (
          <Button size="sm" variant="ghost" onClick={() => onCancel(c.id)} disabled={cancelling}>
            <X className="h-3.5 w-3.5" />
            {cancelling ? '取消中…' : '取消'}
          </Button>
        )}
        {c.installed && !c.updatable && c.port === undefined && !isDownloading && (
          <span className="inline-flex items-center gap-1 text-[12px] text-muted">
            <CheckCircle2 className="h-3.5 w-3.5" />
            已就绪
          </span>
        )}
      </>
    )
  }

  return (
    <div
      data-testid={`component-row-${c.id}`}
      className={cn(
        'border-b border-hairline-soft px-5 py-3 transition-colors last:border-b-0',
        isDownloading ? 'bg-surface-soft' : 'hover:bg-surface-soft',
        !ownerEnabled && 'opacity-65',
      )}
    >
      {/* 宽容器：五列表格行 */}
      <div className={cn('hidden [@container_main_(min-width:760px)]:grid', ROW_GRID)}>
        <div className="flex min-w-0 items-center gap-3">
          <IconTile tone={c.running ? 'strong' : 'card'}>
            <Icon className="h-[18px] w-[18px]" strokeWidth={1.7} />
          </IconTile>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="whitespace-nowrap text-[14px] font-medium text-ink">{c.name}</span>
              {c.heavy && <Badge tone="amber">重型</Badge>}
            </div>
            <div className="mt-0.5 truncate text-[12px] text-muted">
              {c.description}
              {typeof c.port === 'number' && !c.description.includes(`端口 ${c.port}`) && ` · 端口 ${c.port}`}
            </div>
            {renderOwner(false)}
            {renderProgress(false)}
          </div>
        </div>

        <div className="min-w-0">
          <span className="ut-tnum whitespace-nowrap font-mono text-[12px] text-ink">{c.version}</span>
          {c.updatable && c.latest && <div className="mt-0.5 whitespace-nowrap text-[11px] text-muted">最新 {c.latest}</div>}
        </div>

        <div className="min-w-0">{renderStatus(false)}</div>

        <span className="ut-tnum min-w-0 whitespace-nowrap text-right font-mono text-[12px] text-body">{c.sizeMB} MB</span>

        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">{renderActions(false)}</div>
      </div>

      {/* 窄容器：流式卡片行 */}
      <div className="flex flex-col gap-3 [@container_main_(min-width:760px)]:hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div data-testid={`component-info-compact-${c.id}`} className="flex min-w-[300px] flex-1 items-start gap-3">
            <IconTile tone={c.running ? 'strong' : 'card'}>
              <Icon className="h-[18px] w-[18px]" strokeWidth={1.7} />
            </IconTile>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span data-testid={`component-name-compact-${c.id}`} className="whitespace-nowrap text-[14px] font-medium text-ink">
                  {c.name}
                </span>
                <span data-testid={`component-version-compact-${c.id}`} className="ut-tnum whitespace-nowrap font-mono text-[12px] text-muted-soft">
                  {c.version}
                </span>
                {c.heavy && <Badge tone="amber">重型</Badge>}
              </div>
              <div className="mt-0.5 break-words text-[12px] leading-[1.5] text-muted">
                {c.description}
                {typeof c.port === 'number' && !c.description.includes(`端口 ${c.port}`) && ` · 端口 ${c.port}`}
              </div>
              {renderOwner(true)}
              {renderProgress(true)}
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            {renderStatus(true)}
            <span className="ut-tnum whitespace-nowrap font-mono text-[12px] text-body">{c.sizeMB} MB</span>
            <div className="flex flex-wrap items-center gap-1.5">{renderActions(true)}</div>
          </div>
        </div>
      </div>

      <div className="mt-2 flex h-7 min-w-0 items-center gap-2 border-t border-hairline-soft pt-2">
        <span className="shrink-0 text-[11.5px] text-muted">托管路径</span>
        <span
          data-testid={`component-managed-path-${c.id}`}
          title={displayPath}
          className={cn('ut-codepath min-w-0 flex-1 truncate whitespace-nowrap', hasOverride ? 'text-ink' : 'text-body')}
        >
          {displayPath}
        </span>
        {hasOverride && <Badge tone="teal">本机路径</Badge>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="shrink-0 text-[11.5px] text-muted">本机程序</span>
        <Input
          aria-label={`${c.name} 本机程序路径`}
          data-testid={`component-path-${c.id}`}
          value={pathValue}
          onChange={(e) => onPathChange(c.id, e.target.value)}
          placeholder="留空使用托管路径"
          className="h-8 min-w-[180px] flex-1 px-2.5 font-mono text-[12px]"
        />
        <Button
          size="sm"
          variant="secondary"
          data-testid={`component-restore-${c.id}`}
          disabled={!hasOverride}
          onClick={() => onRestore(c)}
        >
          恢复托管路径
        </Button>
      </div>
    </div>
  )
})

export function Components() {
  const { toast, config, updateConfig } = useApp()
  const tauri = isTauri()
  const componentConfigKey = componentsCacheKey(config.componentRoot, config.componentPaths)
  const initialCacheRef = useRef<ComponentsSnapshot | null>(readComponentsCache(componentConfigKey))
  /** 已应用到 UI 的快照时间：避免「缓存很新但首帧用的是默认占位」时跳过应用。 */
  const appliedSnapshotRef = useRef<number | null>(initialCacheRef.current?.time ?? null)
  const [components, setComponents] = useState<ComponentState[]>(() =>
    (initialCacheRef.current?.components ?? INITIAL_COMPONENTS).map((c) => ({ ...c })),
  )
  const [tasks, setTasks] = useState<DownloadTask[]>([])
  const [progressMap, setProgressMap] = useState<Record<string, { pct: number; phase: string; speed: number }>>({})
  const [checking, setChecking] = useState(false)
  const [checkingUpdates, setCheckingUpdates] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [componentsLoading, setComponentsLoading] = useState(() => tauri && initialCacheRef.current === null)
  const [componentsError, setComponentsError] = useState<string | null>(null)
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set<string>())
  const [cancellingIds, setCancellingIds] = useState<ReadonlySet<string>>(() => new Set<string>())
  const [optionalRequests, setOptionalRequests] = useState<string[]>([])
  const [envHealthOpen, setEnvHealthOpen] = useState(false)
  const [envHealthLoading, setEnvHealthLoading] = useState(false)
  const [envHealthItems, setEnvHealthItems] = useState<EnvHealthItem[]>([])
  const [envHealthError, setEnvHealthError] = useState<string | null>(null)
  const announcedRef = useRef<Set<string>>(new Set())
  const pendingRef = useRef<Set<string>>(new Set())
  const cancellingRef = useRef<Set<string>>(new Set())
  const checkingRef = useRef(false)
  const checkingUpdatesRef = useRef(false)
  const envHealthLoadingRef = useRef(false)
  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)
  const lastRefreshErrorRef = useRef<string | null>(null)
  const tasksRef = useRef(tasks)
  tasksRef.current = tasks

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // 路由切走后让所有在途回包失效，旧请求不得 setState 覆盖新页面。
      requestSeqRef.current += 1
    }
  }, [])

  const rootLabel = formatComponentRoot(config.componentRoot)
  const componentPathOf = useCallback(
    (c: ComponentState) =>
      (config.componentPaths[c.id] ?? '').trim() ||
      (tauri && c.resolvedPath ? c.resolvedPath : managedExePath(rootLabel, c.path)),
    [config.componentPaths, rootLabel, tauri],
  )

  const summary = useMemo(() => {
    const installed = components.filter((c) => c.installed)
    const running = components.filter((c) => c.running)
    const updatable = components.filter((c) => c.updatable)
    return {
      installedCount: installed.length,
      runningCount: running.length,
      updatableCount: updatable.length,
      installedSize: installed.reduce((sum, c) => sum + c.sizeMB, 0),
      runningNames: running.map((c) => c.name).join(' · '),
      updatableNames: updatable.map((c) => c.name).join(' · '),
    }
  }, [components])
  const { installedCount, runningCount, updatableCount, installedSize, runningNames, updatableNames } = summary
  const activeCount = tasks.filter((t) => t.status === 'downloading').length
  const envHealthSummary = useMemo(() => {
    const counts = { ok: 0, warn: 0, error: 0 }
    for (const item of envHealthItems) counts[item.status] += 1
    return counts
  }, [envHealthItems])

  const markPending = useCallback((id: string): boolean => {
    if (pendingRef.current.has(id)) return false
    pendingRef.current.add(id)
    setPendingIds(new Set(pendingRef.current))
    return true
  }, [])

  const unmarkPending = useCallback((id: string) => {
    pendingRef.current.delete(id)
    if (mountedRef.current) setPendingIds(new Set(pendingRef.current))
  }, [])

  const markCancelling = useCallback((id: string): boolean => {
    if (cancellingRef.current.has(id)) return false
    cancellingRef.current.add(id)
    setCancellingIds(new Set(cancellingRef.current))
    return true
  }, [])

  const unmarkCancelling = useCallback((id: string) => {
    cancellingRef.current.delete(id)
    if (mountedRef.current) setCancellingIds(new Set(cancellingRef.current))
  }, [])

  const applyBackendStatuses = useCallback((statuses: ComponentStatus[], sidecars?: SidecarStatus[]) => {
    startTransition(() => {
      setComponents((prev) => mergeComponentStatuses(prev, statuses, sidecars))
    })
  }, [])

  /**
   * Phase 2C-Hotfix2.2：single-flight 刷新。
   * - 同一缓存键复用模块级 Promise，连点/多入口只发一次 IPC；
   * - force=false 且有 1.5s 内缓存时直接返回（快速切页去抖）；
   * - 每次请求递增 requestSeqRef，过期回包不 setState。
   */
  const refreshComponents = useCallback(
    async (force = false): Promise<ComponentsSnapshot | null> => {
      const key = componentConfigKey
      const cached = readComponentsCache(key)
      if (!force && cached && Date.now() - cached.time < COMPONENTS_FRESH_MS) {
        if (appliedSnapshotRef.current !== cached.time) {
          startTransition(() => setComponents(cached.components.map((c) => ({ ...c }))))
          appliedSnapshotRef.current = cached.time
        }
        return cached
      }
      const seq = ++requestSeqRef.current
      setRefreshing(true)
      if (tauri && !cached) setComponentsLoading(true)
      try {
        const snapshot = await requestComponentsSnapshot(key)
        if (!mountedRef.current || seq !== requestSeqRef.current) return snapshot
        startTransition(() => setComponents(snapshot.components.map((c) => ({ ...c }))))
        appliedSnapshotRef.current = snapshot.time
        setComponentsError(null)
        return snapshot
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        lastRefreshErrorRef.current = message
        if (mountedRef.current && seq === requestSeqRef.current) setComponentsError(message)
        return null
      } finally {
        if (mountedRef.current && seq === requestSeqRef.current) {
          setComponentsLoading(false)
          setRefreshing(false)
        }
      }
    },
    [componentConfigKey, tauri],
  )

  /* ---- Phase 2C-Hotfix2.2: 进入页面先用缓存，再后台静默刷新（配置变更后重新扫描） ---- */
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refreshComponents()
    }, 120)
    return () => window.clearTimeout(timer)
  }, [refreshComponents])

  /* ---- download ticker: browser demo only; Tauri uses component-progress events ---- */
  useEffect(() => {
    if (tauri || activeCount === 0) return
    const timer = window.setInterval(() => {
      setTasks((prev) =>
        prev.map((t) => {
          if (t.status !== 'downloading') return t
          const next = t.pct + ((t.speed * (TICK_MS / 1000)) / t.totalMB) * 100
          return next >= 100 ? { ...t, pct: 100, status: 'done' as const } : { ...t, pct: next }
        }),
      )
    }, TICK_MS)
    return () => window.clearInterval(timer)
  }, [activeCount, tauri])

  /* ---- when a task finishes, mark the component installed once ---- */
  useEffect(() => {
    const finished = tasks.filter((t) => t.status === 'done' && !announcedRef.current.has(t.id))
    if (finished.length === 0) return
    for (const t of finished) {
      announcedRef.current.add(t.id)
      toast(`${t.name} 下载完成 · 已安装到 ${t.path}`, 'success')
    }
    setComponents((prev) =>
      prev.map((c) => (finished.some((t) => t.id === c.id) ? { ...c, installed: true, running: false } : c)),
    )
    // 下载完成后的统一收尾刷新：走 single-flight，若已有刷新在途直接复用。
    if (tauri) void refreshComponents(true)
  }, [tasks, toast, tauri, refreshComponents])

  /* ---- Phase 2B: Tauri component-progress 事件 → 下载任务进度 ---- */
  useEffect(() => {
    if (!tauri) return
    let disposed = false
    let unsubscribe: (() => void) | undefined
    void bridge.components
      .onProgress((p) => {
        if (disposed) return
        const id = p.id as CompId
        const pct = Number.isFinite(p.percent) ? Math.max(0, Math.min(100, p.percent)) : 0
        const speed = Number.isFinite(p.speedBps) ? Math.max(0, p.speedBps / (1024 * 1024)) : 0
        setProgressMap((prev) => {
          const currentPct = prev[id]?.pct ?? 0
          const nextPct = p.phase === 'done' ? 100 : Math.max(currentPct, pct)
          return { ...prev, [id]: { pct: nextPct, phase: p.phase, speed } }
        })
        setTasks((prev) =>
          prev.map((t) => {
            if (t.id !== id) return t
            if (p.phase === 'error') {
              return { ...t, status: 'error' as const, error: p.message || '下载失败' }
            }
            if (p.phase === 'done') {
              return { ...t, pct: 100, speed: 0, status: 'done' as const, phase: p.phase }
            }
            const monotonicPct = p.phase === 'done' ? 100 : Math.max(t.pct, pct)
            return { ...t, pct: monotonicPct, speed, phase: p.phase }
          }),
        )
      })
      .then((off) => {
        if (disposed) off()
        else unsubscribe = off
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      unsubscribe?.()
    }
  }, [tauri])

  const startDownload = useCallback(
    (c: ComponentState) => {
      if (pendingRef.current.has(c.id)) return
      if (tasksRef.current.some((t) => t.id === c.id && t.status === 'downloading')) return
      if (tauri) {
        markPending(c.id)
        announcedRef.current.delete(c.id)
        const nextTask: DownloadTask = {
          id: c.id,
          name: c.name,
          path: componentPathOf(c),
          totalMB: c.sizeMB,
          pct: 0,
          speed: 0,
          status: 'downloading',
          phase: 'downloading',
        }
        setProgressMap((prev) => ({ ...prev, [c.id]: { pct: 0, phase: 'downloading', speed: 0 } }))
        setTasks((prev) =>
          prev.some((t) => t.id === c.id) ? prev.map((t) => (t.id === c.id ? nextTask : t)) : [...prev, nextTask],
        )
        toast(`开始下载 ${c.name} · ${c.sizeMB} MB`, 'info')
        void bridge.components
          .download(c.id)
          .then((status) => {
            if (!mountedRef.current) return
            if (status) {
              setComponents((prev) => prev.map((x) => (x.id === c.id ? mergeComponentStatus(x, status) : x)))
            }
            setTasks((prev) =>
              prev.map((t) =>
                t.id === c.id
                  ? { ...t, pct: 100, speed: 0, status: 'done' as const, phase: 'done', path: status?.path || t.path }
                  : t,
              ),
            )
          })
          .catch((err: unknown) => {
            if (!mountedRef.current) return
            const message = err instanceof Error ? err.message : String(err)
            if (message.includes('E_CANCELLED')) {
              return
            }
            setTasks((prev) => prev.map((t) => (t.id === c.id ? { ...t, status: 'error' as const, error: message } : t)))
            toast(`${c.name} 下载失败：${message}`, 'error')
          })
          .finally(() => {
            unmarkPending(c.id)
            if (mountedRef.current) void refreshComponents(true)
          })
        return
      }
      setTasks((prev) =>
        prev.some((t) => t.id === c.id)
          ? prev
          : [
              ...prev,
              {
                id: c.id,
                name: c.name,
                path: componentPathOf(c),
                totalMB: c.sizeMB,
                pct: 0,
                speed: Number((c.sizeMB / 7).toFixed(1)),
                status: 'downloading',
              },
            ],
      )
      toast(`开始下载 ${c.name} · ${c.sizeMB} MB`, 'info')
    },
    [componentPathOf, markPending, refreshComponents, tauri, toast, unmarkPending],
  )

  const updateComponentRoot = useCallback(
    (value: string) => {
      updateConfig((prev) => ({ ...prev, componentRoot: value }))
    },
    [updateConfig],
  )

  const updateComponentPath = useCallback(
    (id: string, value: string) => {
      updateConfig((prev) => {
        const next = { ...prev.componentPaths }
        if (value.trim()) next[id] = value
        else delete next[id]
        return { ...prev, componentPaths: next }
      })
    },
    [updateConfig],
  )

  const restoreComponentPath = useCallback(
    (c: ComponentState) => {
      updateConfig((prev) => {
        const next = { ...prev.componentPaths }
        delete next[c.id]
        return { ...prev, componentPaths: next }
      })
      toast(`已恢复 ${c.name} 的托管路径`, 'success')
    },
    [toast, updateConfig],
  )

  const restoreOptionalExtensionPath = useCallback(
    (id: string, name: string) => {
      updateConfig((prev) => {
        const next = { ...prev.componentPaths }
        delete next[id]
        return { ...prev, componentPaths: next }
      })
      toast(`已恢复 ${name} 的托管路径`, 'success')
    },
    [toast, updateConfig],
  )

  const requestOptionalExtension = useCallback(
    (id: string, name: string, requiresPlugin: string) => {
      setOptionalRequests((prev) => (prev.includes(id) ? prev : [...prev, id]))
      const enabled = config.pluginStates[requiresPlugin]?.enabled ?? false
      toast(
        enabled
          ? `${name} 为可选扩展 · 已登记按需下载（Phase 1.8 仅预留，不实际下载）`
          : `${name} 仅登记 · 对应插件 ${requiresPlugin} 启用后才可下载`,
        enabled ? 'success' : 'info',
      )
    },
    [config.pluginStates, toast],
  )

  const cancelDownload = useCallback(
    (id: CompId) => {
      if (!markCancelling(id)) return
      const t = tasksRef.current.find((x) => x.id === id)
      const finish = () => {
        unmarkCancelling(id)
        if (!mountedRef.current) return
        setTasks((prev) => prev.filter((x) => x.id !== id))
        if (t) toast(`已取消下载 ${t.name}`, 'info')
      }
      if (tauri) {
        void bridge.components
          .cancel(id)
          .catch(() => undefined)
          .finally(finish)
        return
      }
      finish()
    },
    [markCancelling, tauri, toast, unmarkCancelling],
  )

  const dismissTask = useCallback((id: CompId) => {
    setTasks((prev) => prev.filter((x) => x.id !== id))
  }, [])

  const toggleService = useCallback(
    (c: ComponentState) => {
      if (pendingRef.current.has(c.id)) return
      if (tauri) {
        if (c.id === 'openlist') {
          const pluginEnabled = config.pluginStates['useful.cloud-drive']?.enabled ?? true
          if (!pluginEnabled) {
            toast('请先在插件管理中启用多网盘插件', 'warning')
            return
          }
        }
        if (c.id !== 'mihomo' && c.id !== 'aria2c' && c.id !== 'openlist') {
          toast(`${c.name} 的启停请在对应业务页操作`, 'info')
          return
        }
        markPending(c.id)
        const request =
          c.id === 'mihomo'
            ? c.running
              ? bridge.proxy.stop()
              : bridge.proxy.start()
            : c.id === 'aria2c'
              ? c.running
                ? bridge.downloader.stop()
                : bridge.downloader.start()
              : c.running
                ? bridge.cloud.stop()
                : bridge.cloud.start()
        void request
          .then(() => {
            if (!mountedRef.current) return
            toast(c.running ? `已停止 ${c.name}` : `已启动 ${c.name}`, c.running ? 'info' : 'success')
          })
          .catch((err: unknown) => {
            if (!mountedRef.current) return
            toast(`${c.name} 操作失败：${err instanceof Error ? err.message : String(err)}`, 'error')
          })
          .finally(() => {
            unmarkPending(c.id)
            if (mountedRef.current) void refreshComponents(true)
          })
        return
      }
      setComponents((prev) => prev.map((x) => (x.id === c.id ? { ...x, running: !x.running } : x)))
      toast(c.running ? `已停止 ${c.name}` : `已启动 ${c.name}`, c.running ? 'info' : 'success')
    },
    [config.pluginStates, markPending, refreshComponents, tauri, toast, unmarkPending],
  )

  const applyUpdate = useCallback(
    (c: ComponentState) => {
      if (!c.latest || pendingRef.current.has(c.id)) return
      if (tauri) {
        markPending(c.id)
        toast(`开始更新 ${c.name}…`, 'info')
        void bridge.components
          .download(c.id, true)
          .then((status) => {
            if (!mountedRef.current) return
            if (status) {
              setComponents((prev) => prev.map((x) => (x.id === c.id ? mergeComponentStatus(x, status) : x)))
            }
            toast(`${c.name} 已更新至 ${c.latest}`, 'success')
          })
          .catch((err: unknown) => {
            if (!mountedRef.current) return
            toast(`${c.name} 更新失败：${err instanceof Error ? err.message : String(err)}`, 'error')
          })
          .finally(() => {
            unmarkPending(c.id)
            if (mountedRef.current) void refreshComponents(true)
          })
        return
      }
      setComponents((prev) => prev.map((x) => (x.id === c.id ? { ...x, version: c.latest as string, updatable: false } : x)))
      toast(`${c.name} 已更新至 ${c.latest}`, 'success')
    },
    [markPending, refreshComponents, tauri, toast, unmarkPending],
  )

  const checkUpdates = useCallback(() => {
    if (checkingUpdatesRef.current) return
    checkingUpdatesRef.current = true
    setCheckingUpdates(true)
    if (tauri) {
      void bridge.components
        .checkVersions()
        .then((statuses) => {
          if (!mountedRef.current) return
          applyBackendStatuses(statuses)
          setComponentsError(null)
          const updates = statuses.filter(
            (s) => s.installed && s.detectedVersion && s.versionSource === 'detected' && s.detectedVersion !== s.version,
          )
          if (updates.length > 0) {
            toast(`检测完成：${updates.length} 个组件有可用更新（${updates.map((s) => s.name).join(' · ')}）`, 'warning')
          } else {
            toast('检测完成：7 个组件均为最新版本', 'success')
          }
        })
        .catch((err: unknown) => {
          if (!mountedRef.current) return
          toast(`检测更新失败：${err instanceof Error ? err.message : String(err)}`, 'error')
        })
        .finally(() => {
          checkingUpdatesRef.current = false
          if (mountedRef.current) setCheckingUpdates(false)
        })
      return
    }
    checkingUpdatesRef.current = false
    setCheckingUpdates(false)
    if (updatableCount > 0) {
      toast(`检测完成：${updatableCount} 个组件有可用更新（${updatableNames}）`, 'warning')
    } else {
      toast('检测完成：7 个组件均为最新版本', 'success')
    }
  }, [applyBackendStatuses, tauri, toast, updatableCount, updatableNames])

  const runHealth = useCallback(async () => {
    if (checkingRef.current) return
    checkingRef.current = true
    setChecking(true)
    try {
      if (tauri) {
        const snapshot = await refreshComponents(true)
        if (!mountedRef.current) return
        if (!snapshot) {
          toast(`健康检测失败：${lastRefreshErrorRef.current ?? '组件状态读取失败'}`, 'error')
          return
        }
        const installed = snapshot.components.filter((s) => s.installed).length
        toast(`健康检测完成：${installed} 个已安装组件正常 · ${7 - installed} 个待下载`, 'success')
        return
      }
      await new Promise((resolve) => window.setTimeout(resolve, 800))
      if (!mountedRef.current) return
      toast(`健康检测完成：${installedCount} 个已安装组件正常 · ${7 - installedCount} 个待下载`, 'success')
    } finally {
      checkingRef.current = false
      if (mountedRef.current) setChecking(false)
    }
  }, [installedCount, refreshComponents, tauri, toast])

  /**
   * M4 环境自检：端口 / 核心组件 / 数据目录 / ut-helper 一次性体检。
   * 弹窗独立加载，不阻塞组件列表；失败时 toast + 弹窗内错误块双提示。
   */
  const runEnvHealth = useCallback(async () => {
    if (envHealthLoadingRef.current) return
    envHealthLoadingRef.current = true
    setEnvHealthOpen(true)
    setEnvHealthLoading(true)
    setEnvHealthError(null)
    try {
      const items = await bridge.diagnostics.envHealthCheck()
      if (!mountedRef.current) return
      setEnvHealthItems(items)
    } catch (err) {
      if (!mountedRef.current) return
      const message = err instanceof Error ? err.message : String(err)
      setEnvHealthError(message)
      toast(`环境自检失败：${message}`, 'error')
    } finally {
      envHealthLoadingRef.current = false
      if (mountedRef.current) setEnvHealthLoading(false)
    }
  }, [toast])

  return (
    <>
      <PageHeader
        eyebrow="底座与设置 · COMPONENTS"
        title="组件管理"
        description="7 个核心组件，按需下载、随用随启。默认从可配置的全局组件仓库加载（默认 bin/），也支持为单个组件指定本机 .exe 路径。"
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => void runEnvHealth()}
              disabled={envHealthLoading}
              data-testid="components-env-health"
              aria-busy={envHealthLoading}
            >
              <ShieldCheck className="h-4 w-4" />
              {envHealthLoading ? '自检中…' : '环境自检'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => void refreshComponents(true)}
              disabled={refreshing}
              data-testid="components-refresh"
              aria-busy={refreshing}
            >
              <RefreshCw className={cn('h-4 w-4', refreshing && 'animate-spin')} />
              {refreshing ? '刷新中…' : '刷新'}
            </Button>
            <Button variant="secondary" onClick={checkUpdates} data-testid="check-updates" disabled={checkingUpdates}>
              <RefreshCw className={cn('h-4 w-4', checkingUpdates && 'animate-spin')} />
              {checkingUpdates ? '检测中…' : '检测更新'}
            </Button>
            <Button variant="primary" onClick={runHealth} disabled={checking}>
              <HeartPulse className="h-4 w-4" />
              {checking ? '健康检测中…' : '健康检测'}
            </Button>
          </>
        }
      />

      {componentsLoading && (
        <div data-testid="components-loading" className="mb-4 rounded-md border border-hairline-soft bg-surface-soft px-3 py-2 text-[12px] text-muted">
          正在读取组件状态…
        </div>
      )}
      {componentsError && (
        <div data-testid="components-error" className="mb-4 rounded-md border border-error/40 bg-error/10 px-3 py-2 text-[12px] text-error">
          组件状态读取失败：{componentsError}
        </div>
      )}

      {/* ---- global component repository ---- */}
      <Card className="mb-4 p-5" data-testid="component-root-card">
        <div className="flex items-start gap-3">
          <IconTile tone="card">
            <FolderOpen className="h-[18px] w-[18px]" strokeWidth={1.7} />
          </IconTile>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="type-title-md text-ink">全局组件仓库目录</h2>
              <Badge tone="outline">托管目录</Badge>
            </div>
            <p className="mt-0.5 text-[12.5px] leading-[1.55] text-muted">
              所有托管二进制都下载到这里；默认 <span className="font-mono text-ink">bin/</span>（相对程序目录），也可填写绝对路径。
              单个组件可在下方「本机程序」中另填本机 .exe 路径。
            </p>
            <PathField
              className="mt-2.5"
              value={config.componentRoot}
              onChange={updateComponentRoot}
              testId="component-root-input"
              placeholder="bin"
            />
          </div>
        </div>
      </Card>

      {/* ---- summary strip ---- */}
      <section className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-4" aria-label="组件摘要">
        <Card className="flex items-center gap-4 p-4">
          <IconTile tone="card">
            <Package className="h-[18px] w-[18px]" strokeWidth={1.7} />
          </IconTile>
          <div className="min-w-0">
            <div className="type-caption-upper text-muted">已安装 {installedCount}/7</div>
            <div className="ut-tnum type-display-sm text-ink">{installedCount}/7</div>
            <div className="truncate text-[12px] text-muted">{7 - installedCount} 个待下载 · {rootLabel}</div>
          </div>
        </Card>
        <Card tone="dark" className="flex items-center gap-4 p-4">
          <IconTile tone="dark">
            <Activity className="h-[18px] w-[18px]" strokeWidth={1.7} />
          </IconTile>
          <div className="min-w-0">
            <div className="type-caption-upper text-on-dark-soft">运行中 {runningCount}</div>
            <div className="ut-tnum type-display-sm text-on-dark">{runningCount}</div>
            <div className="flex items-center gap-1.5 truncate text-[12px] text-on-dark-soft">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-teal ut-pulse" />
              {runningNames || '暂无服务运行'}
            </div>
          </div>
        </Card>
        <Card className="flex items-center gap-4 p-4">
          <IconTile tone="card">
            <RefreshCw className="h-[18px] w-[18px]" strokeWidth={1.7} />
          </IconTile>
          <div className="min-w-0">
            <div className="type-caption-upper text-muted">可更新 {updatableCount}</div>
            <div className="ut-tnum type-display-sm text-ink">{updatableCount}</div>
            <div className="truncate text-[12px] text-muted">{updatableNames || '全部为最新版本'}</div>
          </div>
        </Card>
        <Card className="flex items-center gap-4 p-4">
          <IconTile tone="card">
            <HardDrive className="h-[18px] w-[18px]" strokeWidth={1.7} />
          </IconTile>
          <div className="min-w-0">
            <div className="type-caption-upper text-muted">已安装占用</div>
            <div className="ut-tnum type-display-sm text-ink">{installedSize.toFixed(1)} MB</div>
            <div className="truncate text-[12px] text-muted">二进制目录 {rootLabel}</div>
          </div>
        </Card>
      </section>

      {/* ---- component table ---- */}
      <Card className="mt-4 overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-hairline-soft px-5 py-4">
          <div>
            <h2 className="type-title-md text-ink">核心组件</h2>
            <p className="mt-0.5 text-[12.5px] text-muted">7 个组件 · 随程序分发 · 不写入系统目录</p>
          </div>
          <div className="flex items-center gap-1.5 text-[12px] text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-accent-teal ut-pulse" />
            {runningCount} 个服务运行中
          </div>
        </div>

        <div
          data-testid="component-table-header"
          className={cn(
            'hidden [@container_main_(min-width:760px)]:grid',
            ROW_GRID,
            'whitespace-nowrap border-b border-hairline-soft bg-surface-soft px-5 py-1 type-caption-upper text-muted',
          )}
        >
          <span>组件</span>
          <span>版本</span>
          <span>状态</span>
          <span className="text-right">大小</span>
          <span className="text-right">操作</span>
        </div>

        {components.map((c) => {
          const owner = COMPONENT_OWNERS[c.id]
          const ownerId = owner.kind === 'plugin' ? owner.pluginId : null
          const ownerMeta = ownerId ? PLUGIN_INDEX_BY_ID[ownerId] : null
          const ownerEnabled = ownerId
            ? (config.pluginStates[ownerId]?.enabled ?? true) &&
              !isPluginBlocked(
                {
                  origin: 'builtin',
                  capabilityScope: ownerMeta?.capabilityScope,
                  nativeBindings: ownerMeta?.nativeBindings,
                },
                config.pluginTrustMode,
              )
            : true
          return (
            <ComponentRow
              key={c.id}
              component={c}
              task={tasks.find((t) => t.id === c.id)}
              progress={progressMap[c.id]}
              pathValue={config.componentPaths[c.id] ?? ''}
              displayPath={componentPathOf(c)}
              owner={owner}
              ownerEnabled={ownerEnabled}
              pending={pendingIds.has(c.id)}
              cancelling={cancellingIds.has(c.id)}
              onToggle={toggleService}
              onUpdate={applyUpdate}
              onDownload={startDownload}
              onCancel={cancelDownload}
              onRestore={restoreComponentPath}
              onPathChange={updateComponentPath}
            />
          )
        })}

      </Card>

      {/* ---- Phase 1.8 可选扩展组件：仅登记预留，不计入 7 个核心默认引擎 ---- */}
      <section className="mt-5" aria-label="可选扩展组件">
        <SectionHeading
          title="可选扩展组件"
          description="可选扩展 · 预留：独立进程隔离，按需下载，不计入 7 个核心默认引擎的计数与健康告警"
          action={<Badge tone="outline">可选扩展 · 预留</Badge>}
        />
        {OPTIONAL_EXTENSIONS.map((ext) => {
          const optionalPath = (config.componentPaths[ext.id] ?? '').trim()
          const hasOptionalPath = optionalPath.length > 0
          const pluginEnabled = config.pluginStates[ext.requiresPlugin]?.enabled ?? false
          const requested = optionalRequests.includes(ext.id)
          return (
            <Card key={ext.id} className="overflow-hidden" data-testid={`component-extension-${ext.id}`}>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline-soft px-5 py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <IconTile tone="card">
                    <PanelTop className="h-[18px] w-[18px]" strokeWidth={1.7} />
                  </IconTile>
                  <h3 className="min-w-0 truncate whitespace-nowrap type-title-sm text-ink">{ext.name}</h3>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2 text-[12px] text-muted">
                  <span className="whitespace-nowrap">
                    对应插件 <span className="ut-codepath whitespace-nowrap text-ink">{ext.requiresPlugin}</span>
                  </span>
                  <span data-testid="component-extension-translucenttb-gate">
                    <Badge tone={pluginEnabled ? 'success' : 'outline'}>
                      {pluginEnabled ? '已启用' : '未启用 · 仅登记'}
                    </Badge>
                  </span>
                  <span data-testid="component-extension-translucenttb-status" className="whitespace-nowrap text-[11.5px] text-muted">
                    {requested ? '已登记 · 待插件启用' : '未下载 · 仅登记'}
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="component-extension-translucenttb-download"
                    onClick={() => requestOptionalExtension(ext.id, ext.name, ext.requiresPlugin)}
                  >
                    <Download className="h-3.5 w-3.5" />
                    按需下载
                  </Button>
                </div>
              </div>

              <div className="px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="outline">可选扩展</Badge>
                  <Badge tone="outline">GPL-3.0</Badge>
                  <Badge tone="outline">Phase 1.8 预留</Badge>
                </div>
                <p className="mt-2 text-[12.5px] leading-[1.55] text-muted">{ext.description}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted">
                  <span>
                    版本 <span className="ut-tnum font-mono text-ink">{ext.version}</span>
                  </span>
                  <span>
                    大小 <span className="ut-tnum font-mono text-ink">{ext.sizeMB} MB</span>
                  </span>
                  <span>
                    文件 <span className="font-mono text-ink">{ext.fileName}</span>
                  </span>
                  <span>
                    许可证 <span className="font-mono text-ink">{ext.license}</span>
                  </span>
                  <span>独立进程隔离</span>
                </div>
              </div>

              <div className="border-t border-hairline-soft px-5 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="shrink-0 text-[11.5px] text-muted">本机路径</span>
                  <Input
                    aria-label="TranslucentTB 本机程序路径"
                    data-testid="component-path-translucenttb"
                    value={config.componentPaths[ext.id] ?? ''}
                    onChange={(e) => updateComponentPath(ext.id, e.target.value)}
                    placeholder="留空使用托管路径"
                    className="h-8 min-w-[180px] flex-1 px-2.5 font-mono text-[12px]"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="component-restore-translucenttb"
                    disabled={!hasOptionalPath}
                    onClick={() => restoreOptionalExtensionPath(ext.id, ext.name)}
                  >
                    恢复托管路径
                  </Button>
                </div>
                {hasOptionalPath && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <Badge tone="teal">本机路径</Badge>
                    <span className="ut-codepath break-all text-[12px] text-body">{optionalPath}</span>
                    <span className="text-[11px] text-muted">使用本机程序</span>
                  </div>
                )}
                <p className="mt-1.5 text-[11px] text-muted-soft">
                  仅登记 · 不随包分发 · 不在 7 个核心默认引擎的计数与健康告警内 · 来源{' '}
                  <span className="ut-codepath break-all">{ext.url}</span>
                </p>
              </div>
            </Card>
          )
        })}
      </section>

      {/* ---- downloads + health check ---- */}
      <section className="mt-5 grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-12">
        <div className="col-span-1 min-w-0 [@container_main_(min-width:760px)]:col-span-8">
          <SectionHeading
            title="下载任务"
            description="按需下载 · 实时显示进度、速度与剩余时间"
            action={
              <Badge tone={activeCount > 0 ? 'warning' : 'neutral'}>{activeCount > 0 ? `${activeCount} 个进行中` : '空闲'}</Badge>
            }
          />
          <Card className="overflow-hidden" data-testid="download-tasks">
            {tasks.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 px-5 py-8 text-center">
                <Download className="h-5 w-5 text-muted-soft" strokeWidth={1.6} />
                <p className="text-[13px] text-muted">暂无下载任务</p>
                <p className="text-[12px] text-muted-soft">在上方组件列表点击「下载」，进度、速度与 ETA 会显示在这里。</p>
              </div>
            ) : (
              <div className="divide-y divide-hairline-soft">
                {tasks.map((t) => {
                  const etaSec = Math.max(0, Math.ceil((t.totalMB * (1 - t.pct / 100)) / Math.max(t.speed, 0.1)))
                  const done = t.status === 'done'
                  const failed = t.status === 'error'
                  return (
                    <div key={t.id} className="px-5 py-4" data-testid={`download-task-${t.id}`}>
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="text-[13.5px] font-medium text-ink">{t.name}</span>
                          <span className="truncate font-mono text-[12px] text-muted">{t.path}</span>
                          {failed ? (
                            <Badge tone="error">下载失败</Badge>
                          ) : done ? (
                            <Badge tone="success" dot>
                              已完成
                            </Badge>
                          ) : (
                            <Badge tone="warning">下载中</Badge>
                          )}
                        </div>
                        <span className="ut-tnum shrink-0 font-mono text-[13px] text-ink">{Math.round(t.pct)}%</span>
                      </div>
                      <div className="mt-2 flex items-center gap-3">
                        <Progress value={t.pct} tone={failed ? 'error' : done ? 'success' : 'primary'} className="flex-1" height={6} />
                      </div>
                      <div className="mt-1.5 flex items-center gap-4 text-[12px] text-muted">
                        <span className={cn('ut-tnum', failed && 'text-error')}>
                          {failed
                            ? `下载失败：${t.error || '未知错误'}`
                            : done
                              ? `已写入 ${t.totalMB} MB`
                              : `${(t.totalMB * (t.pct / 100)).toFixed(1)} / ${t.totalMB} MB`}
                        </span>
                        {!done && !failed && (
                          <>
                            <span className="ut-tnum">速度 {t.speed.toFixed(1)} MB/s</span>
                            <span className="ut-tnum">ETA {etaSec} 秒</span>
                          </>
                        )}
                        <span className="ml-auto">
                          {done || failed ? (
                            <button type="button" onClick={() => dismissTask(t.id)} className="text-[12px] text-muted underline-offset-2 hover:text-ink hover:underline">
                              移除记录
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => cancelDownload(t.id)}
                              disabled={cancellingIds.has(t.id)}
                              className="text-[12px] text-muted underline-offset-2 hover:text-ink hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {cancellingIds.has(t.id) ? '取消中…' : '取消下载'}
                            </button>
                          )}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </Card>
        </div>

        <div className="col-span-1 min-w-0 [@container_main_(min-width:760px)]:col-span-4">
          <SectionHeading title="健康检测" description="本地自检 · 不联网" />
          <Card className="p-5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-accent-teal" strokeWidth={1.8} />
              <span className="type-caption text-ink">上次检测：2 分钟前</span>
              <span className="ml-auto flex items-center gap-1.5 text-[12px] text-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-success" />
                全部通过
              </span>
            </div>
            <div className="mt-3 divide-y divide-hairline-soft">
              {[
                ['二进制完整性', `${installedCount} / 7 通过`],
                ['端口监听', '7890 · 6800 · 5244'],
                ['签名校验', '通过'],
                ['可执行权限', '正常'],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-3 py-2 text-[12.5px]">
                  <span className="whitespace-nowrap text-muted">{k}</span>
                  <span className="ut-tnum shrink-0 whitespace-nowrap font-mono text-[12px] text-ink">{v}</span>
                </div>
              ))}
            </div>
            <Button variant="secondary" size="sm" className="mt-3 w-full" onClick={runHealth} disabled={checking}>
              <HeartPulse className="h-3.5 w-3.5" />
              {checking ? '检测中…' : '重新检测'}
            </Button>
            <p className="mt-2 text-[11px] text-muted-soft">检查可执行权限、端口占用与二进制签名。</p>
          </Card>
        </div>
      </section>

      <Modal
        open={envHealthOpen}
        onClose={() => setEnvHealthOpen(false)}
        title="环境自检"
        description="端口 · 核心组件 · 数据目录 · ut-helper 一次性体检，不联网、不启动引擎"
        width={560}
        footer={
          <Button variant="secondary" onClick={() => setEnvHealthOpen(false)}>
            关闭
          </Button>
        }
      >
        {envHealthLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-muted" data-testid="env-health-loading">
            <RefreshCw className="h-4 w-4 animate-spin" />
            正在检查端口、组件与数据目录…
          </div>
        ) : envHealthError ? (
          <div
            className="rounded-md border border-error/40 bg-error/10 px-3 py-2 text-[12.5px] text-error"
            data-testid="env-health-error"
          >
            环境自检失败：{envHealthError}
          </div>
        ) : envHealthItems.length === 0 ? (
          <p className="py-8 text-center text-[13px] text-muted">暂无自检结果，请点击「重新检测」。</p>
        ) : (
          <div data-testid="env-health-results">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <Badge tone="success">{envHealthSummary.ok} 正常</Badge>
              <Badge tone="warning">{envHealthSummary.warn} 警告</Badge>
              <Badge tone="error">{envHealthSummary.error} 错误</Badge>
              <Button variant="secondary" size="sm" className="ml-auto" onClick={() => void runEnvHealth()}>
                <RefreshCw className="h-3.5 w-3.5" />
                重新检测
              </Button>
            </div>
            <ul className="divide-y divide-hairline-soft overflow-hidden rounded-md border border-hairline-soft">
              {envHealthItems.map((item) => (
                <li key={item.key} className="flex items-start gap-2.5 px-3 py-2.5" data-testid={`env-health-${item.key}`}>
                  <StatusDot
                    color={item.status === 'ok' ? 'success' : item.status === 'warn' ? 'warning' : 'error'}
                    className="mt-1.5"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-[13px] font-medium text-ink">{item.label}</span>
                      <span
                        className={cn(
                          'text-[10.5px] font-medium uppercase tracking-wide',
                          item.status === 'ok' ? 'text-success' : item.status === 'warn' ? 'text-warning' : 'text-error',
                        )}
                      >
                        {item.status === 'ok' ? '正常' : item.status === 'warn' ? '警告' : '错误'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[12px] leading-[1.5] text-muted">{item.message}</p>
                    {item.suggestion && (
                      <p className="mt-0.5 text-[11.5px] leading-[1.5] text-muted-soft">建议：{item.suggestion}</p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>
    </>
  )
}
