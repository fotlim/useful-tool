import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  FileMusic,
  FolderOpen,
  FolderOutput,
  Info,
  LoaderCircle,
  Music2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UploadCloud,
} from 'lucide-react'
import { RingGauge } from '../../components/charts'
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  SectionHeading,
  Select,
  Switch,
  cn,
} from '../../components/ui'
import { useApp } from '../../lib/app-context'
import { EngineSettingsButton } from '../../components/EngineSettingsDrawer'
import { bridge, isTauri, type NcmEngineStatus, type NcmTask } from '../../lib/bridge'
import { useTauriFileDrop } from '../../hooks/useTauriFileDrop'

/* --------------------------------------------------------------------------
   Data
   -------------------------------------------------------------------------- */

type NcmStatus = 'waiting' | 'decrypting' | 'done' | 'failed' | 'skipped' | 'cancelled'

interface NcmFile {
  id: string
  name: string
  size: string
  sizeMB: number
  status: NcmStatus
  output: string
  progress?: number
  durationMs?: number | null
  error?: string | null
  message?: string | null
}

const SAMPLE_NCM: NcmFile[] = [
  { id: 'ncm-01', name: '晴天 - 周杰伦.ncm', size: '32.4 MB', sizeMB: 32.4, status: 'waiting', output: '晴天 - 周杰伦.flac' },
  { id: 'ncm-02', name: '夜曲 - 周杰伦.ncm', size: '28.1 MB', sizeMB: 28.1, status: 'waiting', output: '夜曲 - 周杰伦.flac' },
  { id: 'ncm-03', name: '稻香 - 周杰伦.ncm', size: '37.9 MB', sizeMB: 37.9, status: 'waiting', output: '稻香 - 周杰伦.flac' },
]

const NCM_STATUS: Record<NcmStatus, { label: string; tone: 'neutral' | 'teal' | 'success' | 'warning' | 'error' }> = {
  waiting: { label: '等待', tone: 'neutral' },
  decrypting: { label: '解密中', tone: 'teal' },
  done: { label: '已完成', tone: 'success' },
  failed: { label: '失败', tone: 'error' },
  skipped: { label: '已跳过', tone: 'warning' },
  cancelled: { label: '已取消', tone: 'neutral' },
}

function errorText(err: unknown): string {
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  try {
    return JSON.stringify(err)
  } catch {
    return String(err)
  }
}

function toNcmStatus(status: string): NcmStatus {
  if (
    status === 'waiting' ||
    status === 'decrypting' ||
    status === 'done' ||
    status === 'failed' ||
    status === 'skipped' ||
    status === 'cancelled'
  ) {
    return status
  }
  return 'waiting'
}

function mapNcmTask(task: NcmTask): NcmFile {
  return {
    id: task.id,
    name: task.name || task.fileName || task.sourcePath,
    size: task.size || '—',
    sizeMB: task.sizeMB ?? 0,
    status: toNcmStatus(task.status),
    output: task.output || task.outputPath || '—',
    progress: task.progress ?? 0,
    durationMs: task.durationMs ?? null,
    error: task.error ?? null,
    message: task.message ?? null,
  }
}

/* --------------------------------------------------------------------------
   Small local controls
   -------------------------------------------------------------------------- */

function IconButton({
  label,
  onClick,
  children,
  disabled = false,
}: {
  label: string
  onClick: () => void
  children: ReactNode
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-cream-strong hover:text-error disabled:pointer-events-none disabled:opacity-35"
    >
      {children}
    </button>
  )
}

function OptionSwitch({
  title,
  desc,
  checked,
  onChange,
}: {
  title: string
  desc: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[13px] text-ink">{title}</div>
        <div className="mt-0.5 text-[12px] leading-[1.5] text-muted">{desc}</div>
      </div>
      <Switch checked={checked} onChange={onChange} label={title} />
    </div>
  )
}

function Bullet({ children }: { children: ReactNode }) {
  return (
    <li className="flex items-start gap-1.5 text-[12.5px] leading-[1.55] text-body">
      <Check className="mt-[3px] h-3.5 w-3.5 shrink-0 text-success" strokeWidth={2.2} />
      {children}
    </li>
  )
}

/* --------------------------------------------------------------------------
   Page
   -------------------------------------------------------------------------- */

export function NcmUnlock() {
  const { toast, config, updateConfig } = useApp()
  const realMode = isTauri()
  const [files, setFiles] = useState<NcmFile[]>([])
  const [running, setRunning] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [outDir, setOutDir] = useState('D:\\Music\\Unlocked')
  const [keepMeta, setKeepMeta] = useState(true)
  const [recursive, setRecursive] = useState(false)
  const [conflict, setConflict] = useState('rename')
  const [engine, setEngine] = useState<NcmEngineStatus | null>(null)
  const [engineError, setEngineError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const completedRef = useRef(0)

  const timers = useRef<number[]>([])
  useEffect(() => {
    return () => {
      for (const id of timers.current) window.clearTimeout(id)
    }
  }, [])

  const applyQueue = (tasks: NcmTask[]) => {
    setFiles(tasks.map(mapNcmTask))
  }

  const enqueueRealPaths = async (paths: string[]) => {
    if (paths.length === 0) return
    setPending(true)
    setEngineError(null)
    try {
      const queue = await bridge.ncm.enqueue(paths)
      applyQueue(queue)
      toast(`已添加 ${paths.length} 个文件`, 'success')
    } catch (err: unknown) {
      const message = errorText(err)
      setEngineError(message)
      toast(`添加文件失败：${message}`, 'error')
    } finally {
      setPending(false)
    }
  }

  const tauriDrop = useTauriFileDrop((paths) => {
    if (realMode) void enqueueRealPaths(paths)
  })

  /* ---- Phase 2B：Tauri 桌面端接入 ncmdump 真实队列；浏览器保持原演示流程 ---- */
  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    let offTask: (() => void) | undefined
    let offQueue: (() => void) | undefined
    const fail = (error: unknown) => {
      if (cancelled) return
      const message = errorText(error)
      setEngineError(message)
      toast(`音乐解锁引擎错误：${message}`, 'error')
    }
    void bridge.ncm
      .engineStatus()
      .then((status) => {
        if (!cancelled) setEngine(status)
      })
      .catch(fail)
    void bridge.ncm
      .getQueue()
      .then((queue) => {
        if (!cancelled) applyQueue(queue)
      })
      .catch(fail)
    void bridge.ncm
      .onTask((task) => {
        if (cancelled) return
        setEngineError(null)
        setFiles((prev) => {
          const mapped = mapNcmTask(task)
          const index = prev.findIndex((f) => f.id === mapped.id)
          if (index < 0) return [...prev, mapped]
          const next = [...prev]
          next[index] = mapped
          return next
        })
      })
      .then((off) => {
        if (cancelled) off()
        else offTask = off
      })
      .catch(fail)
    void bridge.ncm
      .onQueue((queue) => {
        if (!cancelled) applyQueue(queue)
      })
      .then((off) => {
        if (cancelled) off()
        else offQueue = off
      })
      .catch(fail)
    return () => {
      cancelled = true
      offTask?.()
      offQueue?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const activeRunning = realMode ? files.some((f) => f.status === 'decrypting') : running
  const doneCount = files.filter((f) => f.status === 'done').length
  const waitingCount = files.filter((f) => f.status === 'waiting').length
  const failedCount = files.filter((f) => f.status === 'failed').length
  const allDone = files.length > 0 && files.every((f) => f.status === 'done' || f.status === 'skipped')
  const overallPct =
    files.length === 0
      ? 0
      : Math.round(
          files.reduce(
            (sum, f) =>
              sum + (typeof f.progress === 'number' ? f.progress : f.status === 'done' ? 100 : f.status === 'decrypting' ? 50 : 0),
            0,
          ) / files.length,
        )
  const totalSize = files.reduce((sum, f) => sum + f.sizeMB, 0)
  const elapsedSeconds = realMode
    ? Math.max(0, files.reduce((sum, f) => sum + (f.durationMs ?? 0), 0) / 1000)
    : 4.2
  const effectiveConflict = realMode ? config.engineSettings.ncmdump.conflictPolicy : conflict
  const realOutDir = config.moduleDirs.ncmOutput
  const realKeepMeta = config.engineSettings.ncmdump.keepMetadata
  const realThreads = config.engineSettings.ncmdump.threads

  useEffect(() => {
    if (!realMode) return
    if (files.length === 0) {
      completedRef.current = 0
      return
    }
    const terminal = files.every((f) => f.status !== 'waiting' && f.status !== 'decrypting')
    if (terminal && files.length > completedRef.current) {
      completedRef.current = files.length
      const failed = files.filter((f) => f.status === 'failed').length
      if (failed > 0) toast(`解锁结束：${doneCount} 个成功 · ${failed} 个失败`, 'warning')
      else toast(`解锁完成：${doneCount} 个文件 · ${totalSize.toFixed(1)} MB · ${elapsedSeconds.toFixed(1)} 秒`, 'success')
    }
  }, [files, realMode, doneCount, totalSize, elapsedSeconds, toast])

  const addSamples = () => {
    if (realMode) {
      setPending(true)
      setEngineError(null)
      void bridge.app
        .pickFiles({ multiple: true, title: '选择 .ncm 文件', filters: [{ name: 'NCM 音频', extensions: ['ncm'] }] })
        .then((paths) => (paths.length > 0 ? bridge.ncm.enqueue(paths) : null))
        .then((queue) => {
          if (queue) applyQueue(queue)
        })
        .catch((err: unknown) => {
          const message = errorText(err)
          setEngineError(message)
          toast(`添加文件失败：${message}`, 'error')
        })
        .finally(() => setPending(false))
      return
    }
    if (running) {
      toast('解锁进行中，请稍候…', 'info')
      return
    }
    const existing = new Set(files.map((f) => f.name))
    const adding = SAMPLE_NCM.filter((f) => !existing.has(f.name)).map((f) => ({ ...f }))
    if (adding.length === 0) {
      toast('3 个示例文件已经在队列里了', 'info')
      return
    }
    setFiles((prev) => [...prev, ...adding])
    toast(`已添加 ${adding.length} 个 .ncm 示例文件 · ${adding.reduce((s, f) => s + f.sizeMB, 0).toFixed(1)} MB`, 'success')
  }

  const clearFiles = () => {
    if (realMode) {
      setPending(true)
      void bridge.ncm
        .clearFinished()
        .then(applyQueue)
        .catch((err: unknown) => toast(`清空列表失败：${errorText(err)}`, 'error'))
        .finally(() => setPending(false))
      return
    }
    if (running) {
      toast('解锁进行中，暂时不能清空列表', 'info')
      return
    }
    if (files.length === 0) return
    setFiles([])
    toast('已清空文件队列', 'info')
  }

  const removeFile = (id: string) => {
    if (realMode) {
      void bridge.ncm
        .removeTask(id)
        .then(applyQueue)
        .catch((err: unknown) => toast(`移除失败：${errorText(err)}`, 'error'))
      return
    }
    if (running) {
      toast('解锁进行中，暂时不能移除文件', 'info')
      return
    }
    setFiles((prev) => prev.filter((f) => f.id !== id))
  }

  const startUnlock = () => {
    if (realMode) {
      if (activeRunning || pending) return
      if (files.length === 0) {
        toast('请先拖入 .ncm 文件，或点击拖拽区选择文件', 'warning')
        return
      }
      if (!files.some((f) => f.status === 'waiting')) {
        toast(allDone ? '所有文件都已解锁' : '没有等待解锁的文件', 'info')
        return
      }
      setPending(true)
      setEngineError(null)
      void bridge.ncm
        .start()
        .then(applyQueue)
        .catch((err: unknown) => {
          const message = errorText(err)
          setEngineError(message)
          toast(`开始解锁失败：${message}`, 'error')
        })
        .finally(() => setPending(false))
      return
    }
    if (running) return
    if (files.length === 0) {
      toast('请先拖入 .ncm 文件，或点击拖拽区载入示例文件', 'warning')
      return
    }
    const pendingIds = files.filter((f) => f.status === 'waiting').map((f) => f.id)
    if (pendingIds.length === 0) {
      toast(allDone ? '所有文件都已解锁' : '没有等待解锁的文件', 'info')
      return
    }

    setRunning(true)
    let i = 0
    const step = () => {
      if (i >= pendingIds.length) {
        setRunning(false)
        toast('解锁完成：3 个文件 · 98.4 MB · 4.2 秒', 'success')
        return
      }
      const id = pendingIds[i]
      setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, status: 'decrypting' } : f)))
      const t1 = window.setTimeout(() => {
        setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, status: 'done' } : f)))
        i += 1
        const t2 = window.setTimeout(step, 300)
        timers.current.push(t2)
      }, 1100)
      timers.current.push(t1)
    }
    step()
  }

  const openOutput = () => {
    if (realMode) {
      void bridge.ncm
        .openOutput()
        .then((opened) => {
          if (!opened) toast('输出目录尚不存在', 'info')
        })
        .catch((err: unknown) => toast(`打开输出目录失败：${errorText(err)}`, 'error'))
      return
    }
    toast(`输出目录：${outDir}`, 'info')
  }

  const pickOutputDir = () => {
    if (!realMode) {
      toast('已选择输出目录（原型演示）', 'info')
      return
    }
    void bridge.app
      .pickDirectory(config.moduleDirs.ncmOutput || undefined)
      .then((picked) => {
        if (picked) {
          updateConfig((prev) => ({ ...prev, moduleDirs: { ...prev.moduleDirs, ncmOutput: picked } }))
          toast(`输出目录已设为 ${picked}`, 'success')
        }
      })
      .catch((err: unknown) => toast(`选择输出目录失败：${errorText(err)}`, 'error'))
  }

  return (
    <>
      <PageHeader
        eyebrow="传输与媒体 · NCM UNLOCK"
        title="音乐解锁"
        description="网易云音乐 .ncm 加密文件一键还原为 FLAC / MP3。ncmdump 在本机离线运行，文件不会离开这台电脑。"
        status={
          <span
            data-testid="ncm-engine-state"
            data-source={realMode ? 'tauri' : 'demo'}
            data-installed={realMode ? String(Boolean(engine?.installed)) : 'true'}
            className="inline-flex items-center gap-1.5 rounded-pill border border-hairline px-3 py-1.5 text-[12px] text-muted"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-success" />
            {realMode
              ? engine
                ? `ncmdump ${engine.version ?? '—'} · ${engine.installed ? '已就绪' : '未安装'}${engine.pluginEnabled ? '' : ' · 插件已禁用'}`
                : 'ncmdump · 读取引擎状态…'
              : 'ncmdump 1.9.3 · 本地引擎'}
          </span>
        }
        actions={
          <>
            {realMode && (
              <Button variant="secondary" onClick={openOutput} data-testid="ncm-open-output">
                <FolderOpen className="h-4 w-4" />
                打开输出目录
              </Button>
            )}
            <EngineSettingsButton engine="ncmdump" />
          </>
        }
      />

      {realMode && engineError && (
        <div
          data-testid="ncm-error"
          className="mb-4 rounded-md border border-error/40 bg-error/10 px-3.5 py-2 font-mono text-[12px] text-error"
        >
          {engineError}
        </div>
      )}

      {/* Drop zone + completion stats */}
      <section className="grid grid-cols-12 gap-4 @max-[760px]/main:grid-cols-1">
        <div
          role="button"
          tabIndex={0}
          aria-label="选择或拖入 .ncm 文件"
          data-testid="ncm-dropzone"
          onClick={addSamples}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              addSamples()
            }
          }}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            addSamples()
          }}
          className={cn(
            'ut-dash col-span-8 flex min-h-[248px] min-w-0 cursor-pointer flex-col items-center justify-center overflow-hidden rounded-lg border-[1.5px] px-6 py-8 text-center transition-colors @max-[760px]/main:col-span-1',
            dragging || tauriDrop.active ? 'border-primary' : 'border-hairline bg-canvas hover:bg-surface-soft',
          )}
          style={dragging || tauriDrop.active ? { backgroundColor: 'var(--c-glow)' } : undefined}
        >
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-card text-ink">
            <UploadCloud className="h-6 w-6" strokeWidth={1.6} />
          </span>
          <h2 className="mt-3 break-words type-title-md text-ink">
            {dragging || tauriDrop.active ? '松开鼠标，添加这些 .ncm 文件' : '把 .ncm 文件拖到这里'}
          </h2>
          <p className="mt-1 break-words text-[13px] text-muted">或点击此区域选择文件 · 支持批量添加 · 单文件最大 500 MB</p>
          <div className="mt-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[12px] text-muted-soft">
            <FileMusic className="h-3.5 w-3.5" /> 仅支持 .ncm 格式 · 输出 .flac / .mp3
            <span>·</span>
            <span>{realMode ? 'Tauri 桌面端：点击选择或直接拖入文件/文件夹' : '点击载入 3 个示例文件（98.4 MB）'}</span>
          </div>
        </div>

        <div className="col-span-4 flex min-w-0 flex-col overflow-hidden rounded-lg bg-surface-dark p-5 text-on-dark @max-[760px]/main:col-span-1">
          <div className="flex items-center justify-between gap-2">
            <span className="type-caption-upper text-on-dark-soft">完成统计</span>
            <span className="shrink-0 text-[12px] text-on-dark-soft">
              {allDone ? '本次完成' : activeRunning ? '解锁中…' : '等待开始'}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-5 @max-[760px]/main:flex-col @max-[760px]/main:items-start @max-[760px]/main:gap-3">
            <RingGauge
              value={overallPct}
              size={96}
              stroke={8}
              color="var(--c-accent-teal)"
              trackColor="rgba(250,249,245,0.12)"
              ariaLabel={`总体进度 ${overallPct}%`}
            >
              <span className="ut-tnum type-title-md text-on-dark">{overallPct}%</span>
            </RingGauge>
            <div className="min-w-0 flex-1 @max-[760px]/main:w-full">
              <div className="ut-tnum type-display-sm break-words text-on-dark">
                {doneCount}
                <span className="ml-1 text-[13px] text-on-dark-soft">/ {realMode ? files.length : 3} 个文件</span>
              </div>
              <div className="mt-1 break-words text-[12px] text-on-dark-soft">
                等待 → 解密中 → 已完成{realMode && failedCount > 0 ? ` · 失败 ${failedCount}` : ''}
              </div>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 border-t border-white/10 pt-3">
            <div className="min-w-0">
              <div className="type-caption-upper text-on-dark-soft">文件</div>
              <div className="ut-tnum type-title-sm break-words text-on-dark">{realMode ? files.length : 3} 个</div>
            </div>
            <div className="min-w-0">
              <div className="type-caption-upper text-on-dark-soft">总大小</div>
              <div className="ut-tnum type-title-sm break-words text-on-dark">
                {realMode ? `${totalSize.toFixed(1)} MB` : '98.4 MB'}
              </div>
            </div>
            <div className="min-w-0">
              <div className="type-caption-upper text-on-dark-soft">用时</div>
              <div className="ut-tnum type-title-sm break-words text-on-dark">
                {realMode ? `${elapsedSeconds.toFixed(1)} 秒` : '4.2 秒'}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* File table */}
      <Card className="mt-4 min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft px-5 py-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h2 className="type-title-md text-ink">文件队列</h2>
            <Badge tone="neutral">{files.length} 个文件</Badge>
            {files.length > 0 && (
              <span className="ut-tnum text-[12px] text-muted">合计 {totalSize.toFixed(1)} MB</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={clearFiles} disabled={pending}>
              清空列表
            </Button>
            <Button variant="primary" onClick={startUnlock} disabled={activeRunning || pending} data-testid="ncm-start-unlock">
              {activeRunning || pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              {activeRunning ? `解锁中… ${doneCount}/${files.length}` : pending ? '处理中…' : '开始解锁'}
            </Button>
          </div>
        </div>

        {files.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 px-5 py-12 text-center">
            <FileMusic className="h-6 w-6 text-muted-soft" />
            <p className="text-[13px] text-muted">队列是空的</p>
            <p className="text-[12px] text-muted-soft">
              {realMode ? '点击上方拖拽区选择 .ncm 文件或文件夹，或直接拖入窗口' : '点击上方拖拽区，自动添加 3 个 .ncm 示例文件'}
            </p>
          </div>
        ) : (
          <table className="w-full table-fixed border-collapse text-left">
            <thead>
              <tr className="border-b border-hairline-soft">
                <th className="py-2.5 pl-5 pr-3 type-caption-upper text-muted">文件名称</th>
                <th className="w-[88px] py-2.5 pr-3 type-caption-upper text-muted">大小</th>
                <th className="w-[110px] py-2.5 pr-3 type-caption-upper text-muted">状态</th>
                <th className="w-[230px] py-2.5 pr-3 type-caption-upper text-muted @max-[760px]/main:hidden">输出</th>
                <th className="w-[56px] py-2.5 pr-3 text-right type-caption-upper text-muted">操作</th>
              </tr>
            </thead>
            <tbody>
              {files.map((f) => {
                const meta = NCM_STATUS[f.status]
                return (
                  <tr key={f.id} className="border-b border-hairline-soft last:border-b-0 hover:bg-surface-soft">
                    <td className="py-3 pl-5 pr-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-card text-muted">
                          <Music2 className="h-4 w-4" strokeWidth={1.7} />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-medium text-ink">{f.name}</span>
                          <span className="block truncate text-[11.5px] text-muted-soft">网易云音乐加密音频 · ncm</span>
                        </span>
                      </div>
                    </td>
                    <td className="ut-tnum py-3 pr-3 text-[12.5px] text-body">{f.size}</td>
                    <td className="py-3 pr-3">
                      {f.status === 'decrypting' ? (
                        <span
                          className="inline-flex items-center gap-1.5 rounded-pill px-3 py-[4px] type-caption text-ink"
                          style={{ backgroundColor: 'var(--c-teal-soft)' }}
                        >
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin text-accent-teal" />
                          解密中
                        </span>
                      ) : (
                        <span data-testid={`ncm-status-${f.id}`} title={f.error ?? f.message ?? undefined}>
                          <Badge tone={meta.tone} dot={f.status === 'done'}>
                            {meta.label}
                          </Badge>
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-3 @max-[760px]/main:hidden">
                      {f.status === 'done' ? (
                        <span className="flex min-w-0 items-center gap-1.5">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
                          <span className="truncate font-mono text-[12px] text-ink">{f.output}</span>
                        </span>
                      ) : f.status === 'decrypting' ? (
                        <span className="text-[12px] text-muted">正在写入 → {f.output}</span>
                      ) : f.status === 'failed' ? (
                        <span className="block truncate font-mono text-[12px] text-error" title={f.error ?? f.message ?? undefined}>
                          {f.error || f.message || '解密失败'}
                        </span>
                      ) : f.status === 'skipped' ? (
                        <span className="block truncate font-mono text-[12px] text-muted" title={f.message ?? undefined}>
                          {f.message || '同名文件已存在，已跳过'}
                        </span>
                      ) : (
                        <span
                          className="block truncate font-mono text-[12px] text-muted-soft"
                          title={realMode ? realOutDir || '未配置输出目录' : undefined}
                        >
                          {realMode ? `待生成 → ${realOutDir || '未配置输出目录'}` : f.output}
                        </span>
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      <div className="flex justify-end">
                        <IconButton label={`移除 ${f.name}`} onClick={() => removeFile(f.id)} disabled={activeRunning}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft bg-surface-soft px-5 py-2.5 text-[12px] text-muted">
          <span>
            {files.length === 0
              ? realMode
                ? '等待添加文件 · 拖放或点击选择 .ncm'
                : '等待添加文件 · 支持拖放 或 点击选择'
              : `${doneCount} / ${files.length} 已完成 · ${waitingCount} 个等待中${realMode && failedCount > 0 ? ` · ${failedCount} 个失败` : ''}`}
          </span>
          <span className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-success" /> 全程本地处理 · 不上传任何文件
          </span>
        </div>
      </Card>

      {/* Options + legal notice */}
      <section className="mt-4 grid grid-cols-12 gap-4 @max-[760px]/main:grid-cols-1">
        <Card className="col-span-7 min-w-0 overflow-hidden p-5 @max-[760px]/main:col-span-1">
          <SectionHeading title="解锁选项" description="修改后对下一次解锁生效" />
          <div className="grid grid-cols-2 gap-4 @max-[760px]/main:grid-cols-1">
            <Field label="输出目录" htmlFor="ncm-out-dir" hint="解锁后的 FLAC / MP3 统一保存在这里">
              <div className="flex gap-2">
                <Input
                  id="ncm-out-dir"
                  value={realMode ? config.moduleDirs.ncmOutput : outDir}
                  onChange={(e) => {
                    if (realMode) {
                      const value = e.target.value
                      updateConfig((prev) => ({ ...prev, moduleDirs: { ...prev.moduleDirs, ncmOutput: value } }))
                    } else {
                      setOutDir(e.target.value)
                    }
                  }}
                  className="font-mono text-[13px]"
                />
                <Button
                  variant="secondary"
                  size="icon"
                  className="h-10 w-10 shrink-0 rounded-md"
                  aria-label="选择输出目录"
                  data-testid="ncm-pick-output"
                  onClick={pickOutputDir}
                >
                  <FolderOpen className="h-4 w-4" />
                </Button>
              </div>
            </Field>
            <Field label="同名文件处理" htmlFor="ncm-conflict" hint="目标目录存在同名文件时">
              <Select
                id="ncm-conflict"
                value={realMode ? effectiveConflict : conflict}
                onChange={(e) => {
                  if (realMode) {
                    const value = e.target.value
                    updateConfig((prev) => ({
                      ...prev,
                      engineSettings: {
                        ...prev.engineSettings,
                        ncmdump: {
                          ...prev.engineSettings.ncmdump,
                          conflictPolicy: value as typeof prev.engineSettings.ncmdump.conflictPolicy,
                        },
                      },
                    }))
                  } else {
                    setConflict(e.target.value)
                  }
                }}
              >
                <option value="rename">自动重命名（追加序号）</option>
                <option value="overwrite">直接覆盖</option>
                <option value="skip">跳过</option>
              </Select>
            </Field>
          </div>
          <div className="mt-4 space-y-3 border-t border-hairline-soft pt-4">
            <OptionSwitch
              title="保留元数据"
              desc="保留歌名、歌手、专辑、年度与内嵌封面（ID3v2 / FLAC Vorbis Comment）"
              checked={realMode ? realKeepMeta : keepMeta}
              onChange={(value) => {
                if (realMode) {
                  updateConfig((prev) => ({
                    ...prev,
                    engineSettings: {
                      ...prev.engineSettings,
                      ncmdump: { ...prev.engineSettings.ncmdump, keepMetadata: value },
                    },
                  }))
                } else {
                  setKeepMeta(value)
                }
              }}
            />
            <OptionSwitch
              title="递归子文件夹"
              desc="自动扫描所选目录下的所有子文件夹，批量找出其中的 .ncm 文件"
              checked={recursive}
              onChange={setRecursive}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2 rounded-md bg-surface-soft px-3 py-2 font-mono text-[11.5px] text-muted">
            <FolderOutput className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {realMode
                ? `ncmdump · 并发 ${realThreads} · 输出 ${realOutDir || '未配置输出目录'}`
                : `ncmdump ${keepMeta ? '--preserve-meta ' : ''}${recursive ? '--recursive ' : ''}-o "${outDir}"`}
            </span>
            <span className="ml-auto shrink-0 text-muted-soft">
              {realMode
                ? `同名策略 ${effectiveConflict === 'rename' ? '重命名' : effectiveConflict === 'overwrite' ? '覆盖' : '跳过'}`
                : conflict === 'rename'
                  ? '--rename'
                  : conflict === 'overwrite'
                    ? '--force'
                    : '--skip-existing'}
            </span>
          </div>
        </Card>

        <Card className="col-span-5 flex min-w-0 flex-col justify-between overflow-hidden bg-surface-cream-strong p-5 @max-[760px]/main:col-span-1">
          <div>
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-[18px] w-[18px] text-warning" strokeWidth={1.8} />
              <h2 className="type-title-md text-ink">合法使用提醒</h2>
            </div>
            <p className="mt-2 text-[13px] leading-[1.65] text-body">
              请只解锁您本人合法拥有，或已获得授权使用的音乐文件。本工具只做本地格式转换，不提供内容下载与传播；请勿将解锁后的文件用于商业分发或侵犯版权。
            </p>
            <ul className="mt-3 space-y-1.5">
              <Bullet>只读取本机选择的 .ncm 文件，不联网、不上传</Bullet>
              <Bullet>不内置任何音乐资源，不提供搜索或下载</Bullet>
              <Bullet>解锁结果请仅用于个人学习与备份</Bullet>
            </ul>
          </div>
          <div className="mt-4 flex items-center gap-2 border-t border-hairline pt-3 text-[12px] text-muted">
            <Info className="h-3.5 w-3.5" />
            了解 ncmdump 的开源许可与处理流程
            <ArrowRight className="ml-auto h-3.5 w-3.5" />
            <ChevronRight className="-ml-2 h-3.5 w-3.5" />
          </div>
        </Card>
      </section>
    </>
  )
}
