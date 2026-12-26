import { useEffect, useState, type ReactNode } from 'react'
import {
  CheckCircle2,
  CircleAlert,
  Download,
  FileAudio,
  FileImage,
  FileText,
  Film,
  FolderOpen,
  Inbox,
  Loader2,
  Play,
  Plus,
  Settings2,
  ShieldCheck,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  Progress,
  SectionHeading,
  Select,
  Switch,
  cn,
} from '../../components/ui'
import { useApp } from '../../lib/app-context'
import { EngineSettingsButton } from '../../components/EngineSettingsDrawer'
import { useTauriFileDrop } from '../../hooks/useTauriFileDrop'
import {
  bridge,
  isTauri,
  type ConvertRequest,
  type ConvertTask,
  type ConverterEngineStatus,
  type ConverterFileInfo,
} from '../../lib/bridge'
import { formatLabel, targetsForExtension, type ConverterTarget } from '../../lib/converter-formats'

type FileKind = 'image' | 'audio' | 'video' | 'doc' | 'data'
type QueueStatus = 'pending' | 'converting' | 'done' | 'failed' | 'cancelled' | 'skipped'

interface QueueItem {
  id: string
  name: string
  size: string
  kind: FileKind
  from: string
  target: string
  status: QueueStatus
  progress: number
  path?: string
  outputPath?: string | null
  suggestedTargets?: string[]
  speedText?: string
  etaSec?: number | null
  error?: string | null
  message?: string | null
  sizeBytes?: number
}

interface EngineDownloadState {
  status: 'idle' | 'downloading' | 'done' | 'error'
  percent: number
  message?: string
}

type EngineId = 'ffmpeg' | 'pandoc'

const SAMPLE_FILES: Array<{ name: string; size: string; kind: FileKind; from: string; target: string }> = [
  { name: '屏幕截图-2026-12-24.png', size: '2.4 MB', kind: 'image', from: 'PNG', target: 'JPG' },
  { name: '会议录音-1218.m4a', size: '18.7 MB', kind: 'audio', from: 'M4A', target: 'MP3' },
  { name: '项目周报-第51周.docx', size: '126 KB', kind: 'doc', from: 'DOCX', target: 'HTML' },
  { name: '产品说明-2026.pdf', size: '1.8 MB', kind: 'doc', from: 'PDF', target: 'TXT' },
]

const KIND_LABEL: Record<FileKind, string> = {
  image: '图片',
  audio: '音频',
  video: '视频',
  doc: '文档',
  data: '数据',
}

const ENGINE_META: Record<EngineId, { name: string; sizeLabel: string; description: string }> = {
  ffmpeg: { name: 'FFmpeg', sizeLabel: '186 MB', description: '图片 / 音频 / 视频格式转换' },
  pandoc: { name: 'Pandoc', sizeLabel: '44.1 MB', description: '文档格式转换' },
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message)
  }
  return String(error ?? '未知错误')
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  const text = index === 0 || value >= 100 ? Math.round(value).toString() : value.toFixed(1)
  return `${text} ${units[index]}`
}

function kindOf(raw: string): FileKind {
  const value = raw.trim().toLowerCase()
  if (value === 'image' || value === 'audio' || value === 'video' || value === 'doc' || value === 'data') {
    return value
  }
  return 'doc'
}

function statusOf(raw: string): QueueStatus {
  const value = raw.trim().toLowerCase()
  if (
    value === 'pending' ||
    value === 'converting' ||
    value === 'done' ||
    value === 'failed' ||
    value === 'cancelled' ||
    value === 'skipped'
  ) {
    return value
  }
  return 'pending'
}

function mapConvertTask(task: ConvertTask): QueueItem {
  return {
    id: task.id,
    name: task.fileName,
    size: formatBytes(task.sizeBytes),
    kind: kindOf(task.kind),
    from: formatLabel(task.fromFormat || ''),
    target: formatLabel(task.targetFormat || ''),
    status: statusOf(task.status),
    progress: Math.max(0, Math.min(100, Math.round(task.progress || 0))),
    path: task.sourcePath,
    outputPath: task.outputPath ?? null,
    speedText: task.speedText || '',
    etaSec: task.etaSec ?? null,
    error: task.error ?? null,
    message: task.message ?? null,
    sizeBytes: task.sizeBytes,
  }
}

function mapProbe(info: ConverterFileInfo): QueueItem {
  const kind = kindOf(info.kind)
  const options = targetsForExtension(info.ext)
  const from = formatLabel(info.ext || '')
  const target = options[0]?.label ?? '—'
  return {
    id: `probe-${info.path}`,
    name: info.name,
    size: formatBytes(info.sizeBytes),
    kind,
    from,
    target,
    status: 'pending',
    progress: 0,
    path: info.path,
    suggestedTargets: options.map((option) => option.label),
    sizeBytes: info.sizeBytes,
  }
}

function supportsTarget(item: QueueItem, targetValue: string): boolean {
  return targetsForExtension(item.from).some((target) => target.value === targetValue)
}

function collectTargets(items: QueueItem[]): ConverterTarget[] {
  const seen = new Map<string, ConverterTarget>()
  for (const item of items) {
    for (const target of targetsForExtension(item.from)) {
      if (!seen.has(target.value)) seen.set(target.value, target)
    }
  }
  return [...seen.values()]
}

function upsertTask(prev: QueueItem[], task: ConvertTask): QueueItem[] {
  const mapped = mapConvertTask(task)
  const index = prev.findIndex((item) => item.id === mapped.id)
  if (index === -1) return [...prev, mapped]
  const next = [...prev]
  next[index] = mapped
  return next
}

function EngineCard({
  engineId,
  icon,
  available,
  version,
  path,
  download,
  onDownload,
}: {
  engineId: EngineId
  icon: ReactNode
  available: boolean
  version?: string | null
  path?: string | null
  download: EngineDownloadState
  onDownload: () => void
}) {
  const meta = ENGINE_META[engineId]
  const downloading = download.status === 'downloading'
  return (
    <Card
      className={cn(
        'min-w-0 overflow-hidden p-4 transition-colors',
        !available && !downloading && 'cursor-pointer hover:bg-surface-soft',
      )}
      onClick={!available && !downloading ? onDownload : undefined}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="whitespace-nowrap type-title-sm text-ink">{meta.name}</span>
            {downloading ? (
              <Badge tone="warning" dot>
                下载中
              </Badge>
            ) : available ? (
              <Badge tone="success" dot>
                已安装
              </Badge>
            ) : (
              <Badge tone="warning" dot>
                未安装
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-[12.5px] text-muted">
            {available ? `${version || '已就绪'} · ${meta.sizeLabel}` : `${meta.description} · 按需下载 ${meta.sizeLabel}`}
          </p>
          {available && path && <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted-soft">{path}</p>}
          {!available && download.status === 'error' && (
            <p className="mt-1 text-[11.5px] text-error">{download.message || '下载失败'}</p>
          )}
        </div>
      </div>
      {downloading && (
        <>
          <Progress value={download.percent} className="mt-3" />
          <div className="mt-1.5 flex justify-between text-[11.5px] text-muted">
            <span className="ut-tnum">{Math.round((parseFloat(meta.sizeLabel) * download.percent) / 100)} / {meta.sizeLabel}</span>
            <span className="ut-tnum">{Math.round(download.percent)}%</span>
          </div>
        </>
      )}
      {!available && !downloading && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[12px] text-muted">点击卡片下载引擎</span>
          <Button
            variant="secondary"
            size="sm"
            onClick={(event) => {
              event.stopPropagation()
              onDownload()
            }}
          >
            <Download className="h-3.5 w-3.5" />
            下载 {meta.sizeLabel}
          </Button>
        </div>
      )}
    </Card>
  )
}

export function Converter() {
  const { toast, config } = useApp()
  const tauri = isTauri()
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [running, setRunning] = useState(false)
  const [starting, setStarting] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [ffmpeg, setFfmpeg] = useState<'missing' | 'downloading' | 'ready'>('missing')
  const [ffmpegProgress, setFfmpegProgress] = useState(0)
  const [outDir, setOutDir] = useState(() => (isTauri() ? config.moduleDirs.converterOutput : 'D:\\UsefulTool\\output'))
  const [keepStructure, setKeepStructure] = useState(true)
  const [openAfter, setOpenAfter] = useState(false)
  const [engine, setEngine] = useState<ConverterEngineStatus | null>(null)
  const [engineError, setEngineError] = useState<string | null>(null)
  const [engineDownloads, setEngineDownloads] = useState<Record<EngineId, EngineDownloadState>>({
    ffmpeg: { status: 'idle', percent: 0 },
    pandoc: { status: 'idle', percent: 0 },
  })

  const busy = tauri ? starting || queue.some((item) => item.status === 'converting') : running

  const refreshEngineStatus = async () => {
    try {
      const status = await bridge.converter.engineStatus()
      setEngine(status)
      setEngineError(null)
    } catch (err) {
      setEngineError(errorText(err))
    }
  }

  const addPaths = async (paths: string[]) => {
    if (paths.length === 0) return
    try {
      const infos = await bridge.converter.probePaths(paths)
      if (infos.length === 0) {
        toast('没有识别到可转换的文件', 'warning')
        return
      }
      const mapped = infos.map(mapProbe)
      setQueue((prev) => {
        const existing = new Set(prev.map((item) => item.path).filter((path): path is string => Boolean(path)))
        return [...prev, ...mapped.filter((item) => !item.path || !existing.has(item.path))]
      })
      toast(`已加入 ${mapped.length} 个文件`, 'success')
    } catch (err) {
      toast(`读取文件失败：${errorText(err)}`, 'error')
    }
  }

  const tauriDrop = useTauriFileDrop((paths) => {
    void addPaths(paths)
  })
  const dragActive = dragOver || tauriDrop.active

  const pickRealFiles = async () => {
    try {
      const paths = await bridge.app.pickFiles({ multiple: true, title: '选择要转换的文件' })
      await addPaths(paths)
    } catch (err) {
      toast(`选择文件失败：${errorText(err)}`, 'error')
    }
  }

  const startEngineDownload = (id: EngineId) => {
    if (engineDownloads[id].status === 'downloading') return
    setEngineDownloads((prev) => ({ ...prev, [id]: { status: 'downloading', percent: 0 } }))
    toast(`开始下载 ${ENGINE_META[id].name} · ${ENGINE_META[id].sizeLabel}`, 'info')
    void bridge.components
      .download(id)
      .then(async () => {
        setEngineDownloads((prev) => ({ ...prev, [id]: { status: 'done', percent: 100 } }))
        await refreshEngineStatus()
        toast(`${ENGINE_META[id].name} 已安装 · 转换引擎已就绪`, 'success')
      })
      .catch((err) => {
        setEngineDownloads((prev) => ({ ...prev, [id]: { status: 'error', percent: 0, message: errorText(err) } }))
        toast(`${ENGINE_META[id].name} 下载失败：${errorText(err)}`, 'error')
      })
  }

  const addSamples = () => {
    if (tauri) {
      void pickRealFiles()
      return
    }
    const existing = new Set(queue.map((q) => q.name))
    const fresh = SAMPLE_FILES.filter((s) => !existing.has(s.name))
    if (fresh.length === 0) {
      toast('示例文件已经在转换队列里了', 'info')
      return
    }
    const stamp = Date.now()
    setQueue((prev) => [
      ...prev,
      ...fresh.map((s, i) => ({
        ...s,
        id: `sample-${stamp}-${i}`,
        status: 'pending' as const,
        progress: 0,
      })),
    ])
    toast(`已加入 ${fresh.length} 个示例文件：PNG / M4A / DOCX / PDF`, 'success')
  }

  const updateTarget = (id: string, target: string) => {
    setQueue((prev) => prev.map((q) => (q.id === id ? { ...q, target } : q)))
  }

  const applyTargetToKind = (kind: FileKind, target: ConverterTarget) => {
    setQueue((prev) =>
      prev.map((item) => {
        if (item.kind !== kind || item.status !== 'pending' || !supportsTarget(item, target.value)) {
          return item
        }
        return { ...item, target: target.label }
      }),
    )
  }

  const removeItem = (id: string) => {
    if (tauri) {
      const target = queue.find((item) => item.id === id)
      if (!target) return
      void (async () => {
        try {
          if (target.status === 'pending' || target.status === 'converting') {
            await bridge.converter.cancel(id)
            toast('已取消该转换任务', 'info')
          } else {
            await bridge.converter.removeTask(id)
            toast('已从转换队列移除', 'info')
          }
          setQueue((await bridge.converter.getQueue()).map(mapConvertTask))
        } catch (err) {
          toast(`移除任务失败：${errorText(err)}`, 'error')
        }
      })()
      return
    }
    setQueue((prev) => prev.filter((q) => q.id !== id))
    toast('已从转换队列移除', 'info')
  }

  const clearQueue = () => {
    if (tauri) {
      void (async () => {
        try {
          const active = queue.filter((item) => item.status === 'pending' || item.status === 'converting').length
          if (active > 0) await bridge.converter.cancel()
          const snapshot = await bridge.converter.clearFinished()
          setQueue(snapshot.map(mapConvertTask))
          setRunning(false)
          toast(active > 0 ? `已取消 ${active} 个任务并清空队列` : '已清空已完成的转换任务', 'info')
        } catch (err) {
          toast(`清空队列失败：${errorText(err)}`, 'error')
        }
      })()
      return
    }
    setQueue([])
    setRunning(false)
    toast('已清空转换队列', 'info')
  }

  const cancelAll = () => {
    void bridge.converter
      .cancel()
      .then((snapshot) => {
        setQueue(snapshot.map(mapConvertTask))
        toast('已取消全部转换任务', 'info')
      })
      .catch((err) => toast(`取消失败：${errorText(err)}`, 'error'))
  }

  const startAll = () => {
    if (queue.length === 0) {
      toast('请先添加要转换的文件', 'warning')
      return
    }
    if (queue.every((q) => q.status === 'done')) {
      toast('队列中的文件已全部转换完成', 'info')
      return
    }
    if (tauri) {
      const pendingItems = queue.filter((item) => item.status !== 'done' && item.status !== 'converting')
      const requests: ConvertRequest[] = pendingItems
        .filter((item) => Boolean(item.path))
        .map((item) => ({
          inputPath: item.path as string,
          targetFormat: item.target.toLowerCase(),
          outputDir: outDir.trim() || undefined,
          conflictPolicy: 'rename',
          sameSource: false,
        }))
      if (requests.length === 0) {
        toast('队列中的文件缺少源路径，请重新选择文件', 'warning')
        return
      }
      setStarting(true)
      toast(`开始转换 ${requests.length} 个文件…`, 'info')
      void (async () => {
        try {
          const enqueued = await bridge.converter.enqueue(requests)
          setQueue(enqueued.map(mapConvertTask))
          const snapshot = await bridge.converter.start()
          setQueue(snapshot.map(mapConvertTask))
        } catch (err) {
          toast(`开始转换失败：${errorText(err)}`, 'error')
        } finally {
          setStarting(false)
        }
      })()
      return
    }
    setQueue((prev) => prev.map((q) => (q.status === 'done' ? q : { ...q, status: 'pending' as const, progress: 0 })))
    setRunning(true)
    toast(`开始转换 ${queue.filter((q) => q.status !== 'done').length} 个文件…`, 'info')
  }

  useEffect(() => {
    if (!running || tauri) return
    const timer = window.setInterval(() => {
      setQueue((prev) => {
        if (prev.length === 0) return prev
        const next = prev.map((q) => ({ ...q }))
        let idx = next.findIndex((q) => q.status === 'converting')
        if (idx === -1) {
          idx = next.findIndex((q) => q.status === 'pending')
          if (idx === -1) return prev
          next[idx] = { ...next[idx], status: 'converting' }
          return next
        }
        const item = next[idx]
        const progress = Math.min(100, item.progress + 10)
        next[idx] = progress >= 100 ? { ...item, progress: 100, status: 'done' } : { ...item, progress }
        return next
      })
    }, 120)
    return () => window.clearInterval(timer)
  }, [running, tauri])

  useEffect(() => {
    if (!running || tauri) return
    if (queue.length === 0) {
      setRunning(false)
      return
    }
    if (queue.every((q) => q.status === 'done')) {
      setRunning(false)
      toast(`转换完成 · ${queue.length} 个文件已输出到 ${outDir}`, 'success')
    }
  }, [running, queue, outDir, toast, tauri])

  useEffect(() => {
    if (tauri || ffmpeg !== 'downloading') return
    const timer = window.setInterval(() => {
      setFfmpegProgress((p) => Math.min(100, p + 4))
    }, 120)
    return () => window.clearInterval(timer)
  }, [ffmpeg, tauri])

  useEffect(() => {
    if (!tauri && ffmpeg === 'downloading' && ffmpegProgress >= 100) {
      setFfmpeg('ready')
      toast('FFmpeg 已安装 · 186 MB · 音视频转换已就绪', 'success')
    }
  }, [ffmpeg, ffmpegProgress, toast, tauri])

  useEffect(() => {
    if (!tauri) return
    let cancelled = false
    const unsubs: Array<() => void> = []
    const register = (pending: Promise<() => void>) => {
      void pending
        .then((off) => {
          if (cancelled) off()
          else unsubs.push(off)
        })
        .catch(() => undefined)
    }

    register(
      bridge.converter.onTask((task) => {
        if (!cancelled) setQueue((prev) => upsertTask(prev, task))
      }),
    )
    register(
      bridge.converter.onQueue((tasks) => {
        if (!cancelled) setQueue(tasks.map(mapConvertTask))
      }),
    )
    register(
      bridge.components.onProgress((progress) => {
        if (cancelled) return
        if (progress.id !== 'ffmpeg' && progress.id !== 'pandoc') return
        const id = progress.id
        setEngineDownloads((prev) => ({
          ...prev,
          [id]: {
            status: progress.phase === 'error' ? 'error' : progress.phase === 'done' ? 'done' : 'downloading',
            percent: Math.max(0, Math.min(100, Number(progress.percent) || 0)),
            message: progress.message,
          },
        }))
      }),
    )
    void refreshEngineStatus()
    void bridge.converter
      .getQueue()
      .then((tasks) => {
        if (!cancelled) setQueue(tasks.map(mapConvertTask))
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
      for (const off of unsubs) off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tauri])

  const startFfmpegDownload = () => {
    if (ffmpeg !== 'missing') return
    setFfmpegProgress(0)
    setFfmpeg('downloading')
    toast('开始下载 FFmpeg · 186 MB', 'info')
  }

  const openOutput = (taskId?: string) => {
    if (!tauri) {
      toast('已在文件管理器打开输出目录（原型演示）', 'info')
      return
    }
    void bridge.converter
      .openOutput(taskId)
      .then(() => toast('已打开输出目录', 'info'))
      .catch((err) => toast(`打开输出目录失败：${errorText(err)}`, 'error'))
  }

  const presentKinds = (['image', 'audio', 'video', 'doc', 'data'] as FileKind[]).filter((k) =>
    queue.some((q) => q.kind === k),
  )
  const allDone = queue.length > 0 && queue.every((q) => q.status === 'done')
  const missingEngines: EngineId[] = []
  if (tauri && engine) {
    if (!engine.ffmpegAvailable) missingEngines.push('ffmpeg')
    if (!engine.pandocAvailable) missingEngines.push('pandoc')
  }

  return (
    <>
      <PageHeader
        eyebrow="文件与效率 · FORMAT CONVERTER"
        title="格式转换"
        description="图片、音频、视频、文档拖进来就能转。本地引擎优先，缺失的引擎按需下载，文件不离开这台电脑。"
        status={
          <span
            data-testid="converter-engine-state"
            className="inline-flex items-center gap-1.5 rounded-pill border border-hairline px-3 py-1.5 text-[12px] text-muted"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-success" />
            本地离线 · ffmpeg {engine?.ffmpegAvailable ? '就绪' : '缺失'} · pandoc {engine?.pandocAvailable ? '就绪' : '缺失'}
          </span>
        }
        actions={
          <>
            <Button variant="primary" onClick={addSamples}>
              <Plus className="h-4 w-4" />
              选择文件
            </Button>
            <EngineSettingsButton engine="ffmpeg" />
          </>
        }
      />

      {tauri && engine && missingEngines.length > 0 && (
        <Card className="mb-4 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 overflow-hidden px-4 py-3">
          <div className="flex shrink-0 items-center gap-2">
            <Download className="h-4 w-4 text-error" />
            <span className="whitespace-nowrap type-title-sm text-ink">缺少转换引擎</span>
          </div>
          <p className="min-w-0 flex-1 text-[12.5px] text-muted">
            未安装：{missingEngines.map((id) => ENGINE_META[id].name).join(' / ')}。下载安装后会自动刷新可用状态。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {missingEngines.map((id) => (
              <Button
                key={id}
                variant="secondary"
                size="sm"
                onClick={() => startEngineDownload(id)}
                disabled={engineDownloads[id].status === 'downloading'}
              >
                <Download className="h-3.5 w-3.5" />
                {engineDownloads[id].status === 'downloading'
                  ? `${ENGINE_META[id].name} ${Math.round(engineDownloads[id].percent)}%`
                  : `下载 ${ENGINE_META[id].name}`}
              </Button>
            ))}
          </div>
        </Card>
      )}
      {tauri && engineError && (
        <Card className="mb-4 flex min-w-0 items-center gap-2 overflow-hidden px-4 py-3 text-[12.5px] text-error">
          <CircleAlert className="h-4 w-4 shrink-0" />
          引擎状态读取失败：{engineError}
        </Card>
      )}

      <section className="grid grid-cols-1 items-start gap-4 [@container_main_(min-width:760px)]:grid-cols-12">
        <div className="col-span-1 min-w-0 space-y-4 [@container_main_(min-width:760px)]:col-span-8">
          <div
            role="button"
            tabIndex={0}
            aria-label={tauri ? '选择要转换的文件' : '拖拽或点击添加示例文件'}
            onClick={addSamples}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                addSamples()
              }
            }}
            onDragOver={(e) => {
              e.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragOver(false)
              addSamples()
            }}
            style={dragActive ? { backgroundColor: 'var(--c-glow)' } : undefined}
            className={cn(
              'flex min-h-[236px] w-full min-w-0 cursor-pointer flex-col items-center justify-center overflow-hidden rounded-lg border-[1.5px] border-dashed bg-canvas px-6 py-8 text-center transition-colors',
              dragActive ? 'border-primary' : 'border-hairline hover:bg-surface-soft',
            )}
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-card text-primary">
              <UploadCloud className="h-6 w-6" strokeWidth={1.6} />
            </span>
            <div className="mt-3 type-title-md text-ink">
              {dragActive ? '松开鼠标导入文件' : '把文件拖到这里，或点击选择'}
            </div>
            <p className="mt-1 text-[13px] text-muted">
              支持图片、音频、视频与文档 · PDF 只提取 TXT / Markdown（本地文字层，无 OCR） · 原文件不会被修改
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-1.5 text-[11px] text-muted-soft">
              {['PNG', 'JPG', 'WebP', 'M4A', 'MP3', 'WAV', 'DOCX', 'PDF', 'Markdown'].map((f) => (
                <span key={f} className="rounded-pill border border-hairline px-2.5 py-1">
                  {f}
                </span>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-muted-soft">
              {tauri ? '点击选择本地文件，支持一次选择多个' : '点击会加入 4 个示例文件：PNG / M4A / DOCX / PDF'}
            </p>
          </div>

          <Card className="min-w-0 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft px-5 py-3.5">
              <div className="flex shrink-0 items-center gap-2">
                <h2 className="whitespace-nowrap type-title-md text-ink">转换队列</h2>
                <Badge>{queue.length} 个文件</Badge>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {tauri && queue.some((item) => item.status === 'pending' || item.status === 'converting') && (
                  <Button variant="ghost" size="sm" onClick={cancelAll} disabled={!busy && !queue.some((item) => item.status === 'pending')}>
                    <X className="h-3.5 w-3.5" />
                    取消全部
                  </Button>
                )}
                {queue.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={clearQueue} disabled={busy}>
                    <Trash2 className="h-3.5 w-3.5" />
                    清空
                  </Button>
                )}
                <Button variant="primary" size="sm" onClick={startAll} disabled={queue.length === 0 || busy}>
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  {busy ? '转换中…' : '开始全部转换'}
                </Button>
              </div>
            </div>

            {queue.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-5 py-12 text-center">
                <Inbox className="h-6 w-6 text-muted-soft" strokeWidth={1.6} />
                <p className="text-[13px] text-muted">队列为空，先把文件拖进上面的区域</p>
                <p className="text-[11.5px] text-muted-soft">① 添加文件 → ② 选择目标格式 → ③ 开始全部转换</p>
              </div>
            ) : (
              <>
                <div className="border-b border-hairline-soft bg-surface-soft px-5 py-2.5">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <span className="type-caption text-muted">目标格式</span>
                    {presentKinds.map((kind) => {
                      const kindItems = queue.filter((item) => item.kind === kind)
                      const options = collectTargets(kindItems)
                      const pendingTargets = new Set(
                        kindItems.filter((item) => item.status === 'pending').map((item) => item.target),
                      )
                      return (
                        <div key={kind} className="flex items-center gap-1.5">
                          <span className="text-[11px] text-muted-soft">{KIND_LABEL[kind]}</span>
                          {options.map((option) => {
                            const pendingItems = kindItems.filter((item) => item.status === 'pending')
                            const active =
                              pendingItems.length > 0 &&
                              pendingItems.every(
                                (item) => supportsTarget(item, option.value) && item.target === option.label,
                              )
                            return (
                              <button
                                key={option.value}
                                type="button"
                                aria-pressed={active}
                                title={option.note}
                                onClick={() => applyTargetToKind(kind, option)}
                                className={cn(
                                  'rounded-pill border px-2.5 py-0.5 text-[12px] transition-colors',
                                  active
                                    ? 'border-primary bg-primary text-on-primary'
                                    : 'border-hairline bg-canvas text-body hover:bg-surface-soft',
                                )}
                              >
                                {option.label}
                              </button>
                            )
                          })}
                          {pendingTargets.size > 1 && <span className="text-[10px] text-muted-soft">混合</span>}
                        </div>
                      )
                    })}
                    <span className="ml-auto text-[11px] text-muted-soft">
                      {queue.some((item) => item.from.toLowerCase() === 'pdf')
                        ? 'PDF：纯本地文字提取，不含 OCR'
                        : '只批量套用支持该目标的待转文件'}
                    </span>
                  </div>
                </div>

                <div className="w-full overflow-x-auto [contain:paint]">
                  <table className="w-full min-w-[720px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-hairline-soft">
                      <th scope="col" className="whitespace-nowrap type-caption-upper px-5 py-2.5 font-medium text-muted">
                        文件
                      </th>
                      <th scope="col" className="whitespace-nowrap type-caption-upper w-[230px] px-4 py-2.5 font-medium text-muted">
                        原格式 → 目标格式
                      </th>
                      <th scope="col" className="whitespace-nowrap type-caption-upper w-[92px] px-4 py-2.5 font-medium text-muted">
                        状态
                      </th>
                      <th scope="col" className="whitespace-nowrap type-caption-upper w-[150px] px-4 py-2.5 font-medium text-muted">
                        进度
                      </th>
                      <th scope="col" className="w-[52px] px-5 py-2.5">
                        <span className="sr-only">移除</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {queue.map((item) => {
                      const KindIcon =
                        item.kind === 'image'
                          ? FileImage
                          : item.kind === 'audio'
                            ? FileAudio
                            : item.kind === 'video'
                              ? Film
                              : FileText
                      const statusTone =
                        item.status === 'done'
                          ? 'success'
                          : item.status === 'failed'
                            ? 'error'
                            : item.status === 'converting'
                              ? 'warning'
                              : 'neutral'
                      const statusText =
                        item.status === 'done'
                          ? '已完成'
                          : item.status === 'converting'
                            ? '转换中'
                            : item.status === 'failed'
                              ? '失败'
                              : item.status === 'cancelled'
                                ? '已取消'
                                : item.status === 'skipped'
                                  ? '已跳过'
                                  : '等待'
                      const targetOptions = targetsForExtension(item.from)
                      const targetLabels = targetOptions.length
                        ? targetOptions.map((option) => option.label)
                        : [item.target]
                      const selectLabels = targetLabels.includes(item.target)
                        ? targetLabels
                        : [item.target, ...targetLabels]
                      return (
                        <tr key={item.id} className="border-b border-hairline-soft last:border-b-0 hover:bg-surface-soft">
                          <td className="px-5 py-2.5">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-card text-muted">
                                <KindIcon className="h-4 w-4" />
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-[13px] text-ink">{item.name}</div>
                                <div className="ut-tnum text-[11px] text-muted-soft">
                                  {item.size}
                                  {item.speedText && item.status === 'converting' ? ` · ${item.speedText}` : ''}
                                  {item.error ? ` · ${item.error}` : ''}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-1.5">
                              <span className="rounded-[4px] bg-surface-card px-1.5 py-0.5 font-mono text-[11px] text-ink">
                                {item.from}
                              </span>
                              <span className="text-muted-soft">→</span>
                              <div className="w-[108px]">
                                <Select
                                  aria-label={`${item.name} 的目标格式`}
                                  className="h-8 px-2 pr-7 text-[12px]"
                                  value={item.target}
                                  disabled={item.status === 'converting'}
                                  style={{ colorScheme: 'dark' }}
                                  onChange={(e) => updateTarget(item.id, e.target.value)}
                                >
                                  {selectLabels.map((label) => (
                                    <option
                                      key={label}
                                      value={label}
                                      title={targetOptions.find((option) => option.label === label)?.note}
                                    >
                                      {label}
                                    </option>
                                  ))}
                                </Select>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            <Badge tone={statusTone} dot={item.status !== 'pending'}>
                              {statusText}
                            </Badge>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2">
                              <Progress
                                value={item.progress}
                                tone={item.status === 'done' ? 'success' : item.status === 'failed' ? 'error' : 'primary'}
                                className="flex-1"
                              />
                              <span className="ut-tnum w-9 shrink-0 text-right text-[12px] text-muted">
                                {item.progress}%
                              </span>
                            </div>
                          </td>
                          <td className="px-5 py-2.5 text-right">
                            <button
                              type="button"
                              aria-label={`移除 ${item.name}`}
                              onClick={() => removeItem(item.id)}
                              className="rounded-md p-1.5 text-muted transition-colors hover:bg-surface-soft hover:text-error"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                  </table>
                </div>

                {allDone && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-hairline-soft bg-surface-soft px-5 py-2.5 text-[12.5px] text-body">
                    <CheckCircle2 className="h-4 w-4 text-accent-teal" />
                    全部 {queue.length} 个文件转换完成 · 已输出到 <span className="min-w-0 break-all font-mono text-[12px] text-ink">{outDir}</span>
                    <Button variant="ghost" size="sm" className="ml-auto" onClick={() => openOutput()}>
                      <FolderOpen className="h-3.5 w-3.5" />
                      打开输出目录
                    </Button>
                  </div>
                )}
              </>
            )}
          </Card>
        </div>

        <div className="col-span-1 min-w-0 space-y-4 [@container_main_(min-width:760px)]:col-span-4">
          <section>
            <SectionHeading title="转换引擎" description="本地运行；缺少的引擎按需下载。" />
            <div className="space-y-3">
              {tauri ? (
                <>
                  <EngineCard
                    engineId="ffmpeg"
                    icon={<Film className="h-5 w-5" strokeWidth={1.7} />}
                    available={Boolean(engine?.ffmpegAvailable)}
                    version={engine?.ffmpegVersion}
                    path={engine?.ffmpegPath}
                    download={engineDownloads.ffmpeg}
                    onDownload={() => startEngineDownload('ffmpeg')}
                  />
                  <EngineCard
                    engineId="pandoc"
                    icon={<FileText className="h-5 w-5" strokeWidth={1.7} />}
                    available={Boolean(engine?.pandocAvailable)}
                    version={engine?.pandocVersion}
                    path={engine?.pandocPath}
                    download={engineDownloads.pandoc}
                    onDownload={() => startEngineDownload('pandoc')}
                  />
                  {!engine && !engineError && <p className="text-[12px] text-muted">正在检测转换引擎…</p>}
                </>
              ) : (
                <>
              {ffmpeg === 'missing' && (
                <Card
                  className="min-w-0 cursor-pointer overflow-hidden p-4 transition-colors hover:bg-surface-soft"
                  onClick={startFfmpegDownload}
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
                      <Film className="h-5 w-5" strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="whitespace-nowrap type-title-sm text-ink">FFmpeg</span>
                        <Badge tone="warning" dot>
                          未安装
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-[12.5px] text-muted">
                        重型引擎 · 按需下载 <span className="font-medium text-ink">186 MB</span>
                      </p>
                      <p className="text-[11.5px] text-muted-soft">图片 / 音频 / 视频格式转换</p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] text-muted">点击卡片下载引擎</span>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation()
                        startFfmpegDownload()
                      }}
                    >
                      <Download className="h-3.5 w-3.5" />
                      下载 186 MB
                    </Button>
                  </div>
                </Card>
              )}

              {ffmpeg === 'downloading' && (
                <Card className="min-w-0 overflow-hidden p-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
                      <Film className="h-5 w-5" strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="whitespace-nowrap type-title-sm text-ink">FFmpeg</span>
                        <Badge tone="warning" dot>
                          下载中
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-[12.5px] text-muted">重型引擎 · 按需下载 186 MB</p>
                    </div>
                  </div>
                  <Progress value={ffmpegProgress} className="mt-3" />
                  <div className="mt-1.5 flex justify-between text-[11.5px] text-muted">
                    <span className="ut-tnum">{Math.round((186 * ffmpegProgress) / 100)} / 186 MB</span>
                    <span className="ut-tnum">
                      8.4 MB/s · 剩余 {Math.max(0, Math.ceil(((100 - ffmpegProgress) / 100) * 22))} 秒
                    </span>
                  </div>
                </Card>
              )}

              {ffmpeg === 'ready' && (
                <Card className="min-w-0 overflow-hidden p-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
                      <Film className="h-5 w-5" strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="whitespace-nowrap type-title-sm text-ink">FFmpeg</span>
                        <Badge tone="success" dot>
                          已安装
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-[12.5px] text-muted">FFmpeg 7.1.2 · 186 MB · 已就绪</p>
                      <p className="text-[11.5px] text-muted-soft">图片 / 音频 / 视频格式转换</p>
                    </div>
                  </div>
                </Card>
              )}

              <Card className="min-w-0 overflow-hidden p-4">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
                    <FileText className="h-5 w-5" strokeWidth={1.7} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="whitespace-nowrap type-title-sm text-ink">Pandoc</span>
                      <Badge tone="success" dot>
                        已安装
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[12.5px] text-muted">文档转换引擎 · 44.1 MB</p>
                    <p className="text-[11.5px] text-muted-soft">Pandoc 3.15 · 已就绪</p>
                  </div>
                </div>
              </Card>
                </>
              )}
            </div>
          </section>

          <Card className="min-w-0 overflow-hidden p-4">
            <div className="flex items-center gap-2">
              <Settings2 className="h-4 w-4 text-muted" />
              <h2 className="whitespace-nowrap type-title-sm text-ink">输出设置</h2>
            </div>
            <Field className="mt-3" label="全局输出目录" htmlFor="convert-outdir" hint="所有转换结果都保存到这里，原文件保持不变。">
              <div className="flex flex-wrap gap-2">
                <Input
                  id="convert-outdir"
                  value={outDir}
                  onChange={(e) => setOutDir(e.target.value)}
                  className="min-w-0 flex-1 font-mono text-[12px]"
                />
                <Button
                  variant="secondary"
                  size="icon"
                  className="h-10 w-10 rounded-md"
                  aria-label="选择输出目录"
                  onClick={() => {
                    if (!tauri) {
                      toast('已选择输出目录（原型演示）', 'info')
                      return
                    }
                    void bridge.app
                      .pickDirectory(outDir)
                      .then((picked) => {
                        if (picked) {
                          setOutDir(picked)
                          toast(`输出目录已设为 ${picked}`, 'success')
                        }
                      })
                      .catch((err) => toast(`选择输出目录失败：${errorText(err)}`, 'error'))
                  }}
                >
                  <FolderOpen className="h-4 w-4" />
                </Button>
              </div>
            </Field>
            {tauri && (
              <div className="mt-2 flex justify-end">
                <Button variant="ghost" size="sm" onClick={() => openOutput()}>
                  <FolderOpen className="h-3.5 w-3.5" />
                  打开输出目录
                </Button>
              </div>
            )}
            <div className="mt-4 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[12.5px] text-ink">保持原目录结构</span>
                <Switch checked={keepStructure} onChange={setKeepStructure} label="保持原目录结构" />
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[12.5px] text-ink">转换完成后打开输出目录</span>
                <Switch checked={openAfter} onChange={setOpenAfter} label="转换完成后打开输出目录" />
              </div>
            </div>
          </Card>

          <div className="flex min-w-0 items-start gap-2 overflow-hidden rounded-lg border border-hairline-soft bg-surface-soft px-4 py-3 text-[12px] text-muted">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-accent-teal" />
            <p className="min-w-0">全部转换在本机完成，0 上传、0 登录。引擎文件保存在 ./bin，可随时在组件管理中卸载。</p>
          </div>
        </div>
      </section>
    </>
  )
}
