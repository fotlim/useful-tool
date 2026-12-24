import { useEffect, useRef, useState, type ComponentType } from 'react'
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
import { Badge, Button, Card, IconTile, Input, PageHeader, Progress, SectionHeading, Switch, cn } from '../../components/ui'
import { EngineSettingsButton } from '../../components/EngineSettingsDrawer'
import { PathField } from '../../components/PathField'
import { useApp } from '../../lib/app-context'
import type { EngineId } from '../../lib/app-config'
import { PLUGIN_INDEX_BY_ID } from '../../lib/routes'
import { isPluginBlocked } from '../../lib/plugin-policy'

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
    version: 'v4.1.0',
    path: './bin/openlist.exe',
    sizeMB: 42.6,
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
    version: 'v3.6.4',
    path: './bin/pandoc.exe',
    sizeMB: 32,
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
  status: 'downloading' | 'done'
}

const TICK_MS = 350

/* Phase 1.5：组件表列宽 —— 1440 与 125% 缩放下都能完整落在内容区内。 */
const ROW_GRID =
  'grid grid-cols-[minmax(0,1.5fr)_84px_92px_minmax(0,1.15fr)_60px_188px] items-center gap-x-2'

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

export function Components() {
  const { toast, config, updateConfig } = useApp()
  const [components, setComponents] = useState<ComponentState[]>(() => INITIAL_COMPONENTS.map((c) => ({ ...c })))
  const [tasks, setTasks] = useState<DownloadTask[]>([])
  const [checking, setChecking] = useState(false)
  const [optionalRequests, setOptionalRequests] = useState<string[]>([])
  const announcedRef = useRef<Set<string>>(new Set())

  const rootLabel = formatComponentRoot(config.componentRoot)
  const componentPathOf = (c: ComponentState) =>
    (config.componentPaths[c.id] ?? '').trim() || managedExePath(rootLabel, c.path)

  const installedCount = components.filter((c) => c.installed).length
  const runningCount = components.filter((c) => c.running).length
  const updatableCount = components.filter((c) => c.updatable).length
  const installedSize = components.filter((c) => c.installed).reduce((sum, c) => sum + c.sizeMB, 0)
  const activeCount = tasks.filter((t) => t.status === 'downloading').length
  const runningNames = components.filter((c) => c.running).map((c) => c.name).join(' · ')
  const updatableNames = components.filter((c) => c.updatable).map((c) => c.name).join(' · ')

  /* ---- download ticker: advances every active task every 350 ms ---- */
  useEffect(() => {
    if (activeCount === 0) return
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
  }, [activeCount])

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
  }, [tasks, toast])

  const startDownload = (c: ComponentState) => {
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
  }

  const updateComponentRoot = (value: string) => {
    updateConfig((prev) => ({ ...prev, componentRoot: value }))
  }

  const updateComponentPath = (id: string, value: string) => {
    updateConfig((prev) => {
      const next = { ...prev.componentPaths }
      if (value.trim()) next[id] = value
      else delete next[id]
      return { ...prev, componentPaths: next }
    })
  }

  const restoreComponentPath = (c: ComponentState) => {
    updateConfig((prev) => {
      const next = { ...prev.componentPaths }
      delete next[c.id]
      return { ...prev, componentPaths: next }
    })
    toast(`已恢复 ${c.name} 的托管路径`, 'success')
  }

  const restoreOptionalExtensionPath = (id: string, name: string) => {
    updateConfig((prev) => {
      const next = { ...prev.componentPaths }
      delete next[id]
      return { ...prev, componentPaths: next }
    })
    toast(`已恢复 ${name} 的托管路径`, 'success')
  }

  const requestOptionalExtension = (id: string, name: string, requiresPlugin: string) => {
    setOptionalRequests((prev) => (prev.includes(id) ? prev : [...prev, id]))
    const enabled = config.pluginStates[requiresPlugin]?.enabled ?? false
    toast(
      enabled
        ? `${name} 为可选扩展 · 已登记按需下载（Phase 1.8 仅预留，不实际下载）`
        : `${name} 仅登记 · 对应插件 ${requiresPlugin} 启用后才可下载`,
      enabled ? 'success' : 'info',
    )
  }

  const cancelDownload = (id: CompId) => {
    const t = tasks.find((x) => x.id === id)
    setTasks((prev) => prev.filter((x) => x.id !== id))
    if (t) toast(`已取消下载 ${t.name}`, 'info')
  }

  const dismissTask = (id: CompId) => {
    setTasks((prev) => prev.filter((x) => x.id !== id))
  }

  const toggleService = (c: ComponentState) => {
    setComponents((prev) => prev.map((x) => (x.id === c.id ? { ...x, running: !x.running } : x)))
    toast(c.running ? `已停止 ${c.name}` : `已启动 ${c.name}`, c.running ? 'info' : 'success')
  }

  const applyUpdate = (c: ComponentState) => {
    if (!c.latest) return
    setComponents((prev) => prev.map((x) => (x.id === c.id ? { ...x, version: c.latest as string, updatable: false } : x)))
    toast(`${c.name} 已更新至 ${c.latest}`, 'success')
  }

  const checkUpdates = () => {
    if (updatableCount > 0) {
      toast(`检测完成：${updatableCount} 个组件有可用更新（${updatableNames}）`, 'warning')
    } else {
      toast('检测完成：7 个组件均为最新版本', 'success')
    }
  }

  const runHealth = () => {
    if (checking) return
    setChecking(true)
    window.setTimeout(() => {
      setChecking(false)
      toast(`健康检测完成：${installedCount} 个已安装组件正常 · ${7 - installedCount} 个待下载`, 'success')
    }, 800)
  }

  return (
    <>
      <PageHeader
        eyebrow="底座与设置 · COMPONENTS"
        title="组件管理"
        description="7 个核心组件，按需下载、随用随启。默认从可配置的全局组件仓库加载（默认 bin/），也支持为单个组件指定本机 .exe 路径。"
        actions={
          <>
            <Button variant="secondary" onClick={checkUpdates} data-testid="check-updates">
              <RefreshCw className="h-4 w-4" />
              检测更新
            </Button>
            <Button variant="primary" onClick={runHealth} disabled={checking}>
              <HeartPulse className="h-4 w-4" />
              {checking ? '健康检测中…' : '健康检测'}
            </Button>
          </>
        }
      />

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

        <div className={cn(ROW_GRID, 'border-b border-hairline-soft bg-surface-soft px-5 py-2 type-caption-upper text-muted')}>
          <span>组件</span>
          <span>版本</span>
          <span>状态</span>
          <span>路径</span>
          <span className="text-right">大小</span>
          <span className="text-right">操作</span>
        </div>

        {components.map((c) => {
          const task = tasks.find((t) => t.id === c.id)
          const isDownloading = task?.status === 'downloading'
          const Icon = c.icon
          const overridePath = (config.componentPaths[c.id] ?? '').trim()
          const hasOverride = overridePath.length > 0
          const displayPath = hasOverride ? overridePath : managedExePath(rootLabel, c.path)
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
            <div
              key={c.id}
              data-testid={`component-row-${c.id}`}
              className={cn(
                'border-b border-hairline-soft px-5 py-3 transition-colors last:border-b-0',
                isDownloading ? 'bg-surface-soft' : 'hover:bg-surface-soft',
                !ownerEnabled && 'opacity-65',
              )}
            >
              <div className={ROW_GRID}>
                <div className="flex min-w-0 items-center gap-3">
                  <IconTile tone={c.running ? 'strong' : 'card'}>
                    <Icon className="h-[18px] w-[18px]" strokeWidth={1.7} />
                  </IconTile>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-medium text-ink">{c.name}</span>
                      {c.heavy && <Badge tone="amber">重型</Badge>}
                    </div>
                    <div className="mt-0.5 truncate text-[12px] text-muted">
                      {c.description}
                      {typeof c.port === 'number' && ` · 端口 ${c.port}`}
                    </div>
                    <div
                      data-testid={`component-owner-${c.id}`}
                      className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] leading-[1.5]"
                    >
                      {owner.kind === 'core' ? (
                        <Badge tone="outline">核心自带</Badge>
                      ) : (
                        <>
                          <span className="shrink-0 text-muted-soft">所属插件</span>
                          <span className="ut-codepath break-all text-muted">{owner.pluginId}</span>
                          <Badge tone={ownerEnabled ? 'success' : 'warning'}>{ownerEnabled ? '已启用' : '未启用'}</Badge>
                          {!ownerEnabled && (
                            <span data-testid={`component-disabled-note-${c.id}`}>
                              <Badge tone="error">对应插件未启用</Badge>
                            </span>
                          )}
                        </>
                      )}
                    </div>
                    {isDownloading && task && (
                      <div className="mt-1.5 flex max-w-[230px] items-center gap-2">
                        <Progress value={task.pct} className="flex-1" height={4} />
                        <span className="ut-tnum w-9 shrink-0 text-right font-mono text-[11px] text-muted">
                          {Math.round(task.pct)}%
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <span className="ut-tnum font-mono text-[12px] text-ink">{c.version}</span>
                  {c.updatable && c.latest && <div className="mt-0.5 text-[11px] text-muted">最新 {c.latest}</div>}
                </div>

                <div>
                  {isDownloading ? (
                    <Badge tone="warning">下载中</Badge>
                  ) : c.running ? (
                    <Badge tone="success" dot>
                      运行中
                    </Badge>
                  ) : !c.installed ? (
                    <Badge tone="outline">未安装</Badge>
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

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={cn('ut-codepath break-all', hasOverride ? 'text-ink' : 'text-body')}>{displayPath}</span>
                    {hasOverride && <Badge tone="teal">本机路径</Badge>}
                  </div>
                  {hasOverride && <div className="mt-0.5 text-[11px] text-muted">使用本机程序</div>}
                </div>

                <span className="ut-tnum whitespace-nowrap text-right font-mono text-[12px] text-body">{c.sizeMB} MB</span>

                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  <EngineSettingsButton
                    engine={c.id as EngineId}
                    label="配置"
                    testId={`component-config-${c.id}`}
                    className="h-8! px-3! text-[13px]!"
                  />
                  {c.installed && c.port !== undefined && (
                    <span className="flex items-center gap-2" data-testid={`component-toggle-${c.id}`}>
                      <span className="text-[11px] text-muted">{c.running ? '运行中' : '已停止'}</span>
                      <Switch checked={c.running} onChange={() => toggleService(c)} label={`启动或停止 ${c.name}`} />
                    </span>
                  )}
                  {c.installed && c.updatable && (
                    <Button size="sm" variant="secondary" onClick={() => applyUpdate(c)}>
                      <RefreshCw className="h-3.5 w-3.5" />
                      更新
                    </Button>
                  )}
                  {!c.installed && !isDownloading && (
                    <Button size="sm" variant="primary" onClick={() => startDownload(c)} data-testid={`component-download-${c.id}`}>
                      <Download className="h-3.5 w-3.5" />
                      下载
                    </Button>
                  )}
                  {isDownloading && (
                    <Button size="sm" variant="ghost" onClick={() => cancelDownload(c.id)}>
                      <X className="h-3.5 w-3.5" />
                      取消
                    </Button>
                  )}
                  {c.installed && !c.updatable && c.port === undefined && !isDownloading && (
                    <span className="inline-flex items-center gap-1 text-[12px] text-muted">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      已就绪
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-hairline-soft pt-2">
                <span className="shrink-0 text-[11.5px] text-muted">本机程序</span>
                <Input
                  aria-label={`${c.name} 本机程序路径`}
                  data-testid={`component-path-${c.id}`}
                  value={config.componentPaths[c.id] ?? ''}
                  onChange={(e) => updateComponentPath(c.id, e.target.value)}
                  placeholder="留空使用托管路径"
                  className="h-8 min-w-[180px] flex-1 px-2.5 font-mono text-[12px]"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid={`component-restore-${c.id}`}
                  disabled={!hasOverride}
                  onClick={() => restoreComponentPath(c)}
                >
                  恢复托管路径
                </Button>
              </div>
            </div>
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
              <div className="flex flex-wrap items-start gap-4 px-5 py-4">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <IconTile tone="card">
                    <PanelTop className="h-[18px] w-[18px]" strokeWidth={1.7} />
                  </IconTile>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="type-title-sm text-ink">{ext.name}</h3>
                      <Badge tone="outline">可选扩展</Badge>
                      <Badge tone="outline">GPL-3.0</Badge>
                      <Badge tone="outline">Phase 1.8 预留</Badge>
                    </div>
                    <p className="mt-1 text-[12.5px] leading-[1.55] text-muted">{ext.description}</p>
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
                </div>

                <div className="flex shrink-0 flex-col items-end gap-2">
                  <div className="flex flex-wrap items-center justify-end gap-2 text-[12px] text-muted">
                    <span>
                      对应插件 <span className="ut-codepath text-ink">{ext.requiresPlugin}</span>
                    </span>
                    <span data-testid="component-extension-translucenttb-gate">
                      <Badge tone={pluginEnabled ? 'success' : 'outline'}>
                        {pluginEnabled ? '已启用' : '未启用 · 仅登记'}
                      </Badge>
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    <span data-testid="component-extension-translucenttb-status" className="text-[11.5px] text-muted">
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
      <section className="mt-5 grid grid-cols-12 gap-4">
        <div className="col-span-8">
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
                  return (
                    <div key={t.id} className="px-5 py-4" data-testid={`download-task-${t.id}`}>
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="text-[13.5px] font-medium text-ink">{t.name}</span>
                          <span className="truncate font-mono text-[12px] text-muted">{t.path}</span>
                          {done ? (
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
                        <Progress value={t.pct} tone={done ? 'success' : 'primary'} className="flex-1" height={6} />
                      </div>
                      <div className="mt-1.5 flex items-center gap-4 text-[12px] text-muted">
                        <span className="ut-tnum">
                          {done ? `已写入 ${t.totalMB} MB` : `${(t.totalMB * (t.pct / 100)).toFixed(1)} / ${t.totalMB} MB`}
                        </span>
                        {!done && (
                          <>
                            <span className="ut-tnum">速度 {t.speed.toFixed(1)} MB/s</span>
                            <span className="ut-tnum">ETA {etaSec} 秒</span>
                          </>
                        )}
                        <span className="ml-auto">
                          {done ? (
                            <button type="button" onClick={() => dismissTask(t.id)} className="text-[12px] text-muted underline-offset-2 hover:text-ink hover:underline">
                              移除记录
                            </button>
                          ) : (
                            <button type="button" onClick={() => cancelDownload(t.id)} className="text-[12px] text-muted underline-offset-2 hover:text-ink hover:underline">
                              取消下载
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

        <div className="col-span-4">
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
                <div key={k} className="flex items-center justify-between py-2 text-[12.5px]">
                  <span className="text-muted">{k}</span>
                  <span className="ut-tnum font-mono text-[12px] text-ink">{v}</span>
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
    </>
  )
}
