import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Clock3,
  Copy,
  FileArchive,
  FileCode2,
  FileImage,
  FileText,
  FolderOpen,
  Gauge,
  HardDrive,
  Link2,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { Sparkline } from '../../components/charts'
import { EngineSettingsButton } from '../../components/EngineSettingsDrawer'
import {
  Badge,
  Button,
  Card,
  Drawer,
  Field,
  Input,
  Modal,
  PageHeader,
  Progress,
  Select,
  Slider,
  StatusDot,
  Tabs,
  Textarea,
  cn,
} from '../../components/ui'
import { useApp } from '../../lib/app-context'
import { bridge, isTauri, type Aria2State, type Aria2Task } from '../../lib/bridge'
import { parseCurlCommand, type CurlParseSuccess } from '../../lib/curl'
import { useTauriFileDrop } from '../../hooks/useTauriFileDrop'

/* --------------------------------------------------------------------------
   Data
   -------------------------------------------------------------------------- */

type TaskStatus = 'downloading' | 'paused' | 'completed' | 'error'

interface DownloadTask {
  id: string
  name: string
  size: string
  sizeMB: number
  progress: number
  speed: number
  baseSpeed: number
  status: TaskStatus
  dir: string
  connections: number
  maxConnections: number
  pieces: number
  pieceSize: string
  protocol: string
  url: string
  added: string
  sha256: string
  /** Phase 2B 真实引擎附带的详情字段（演示数据不填）。 */
  errorMessage?: string
  uploadSpeed?: number
  numSeeders?: number
}

interface TorrentImportResult {
  path: string
  name: string
  ok: boolean
  message: string
}

function baseNameFromPath(path: string): string {
  return path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? path
}

const INITIAL_TASKS: DownloadTask[] = [
  {
    id: 'a3f9',
    name: 'ubuntu-24.04.2-desktop-amd64.iso',
    size: '5.9 GB',
    sizeMB: 5900,
    progress: 68,
    speed: 8.4,
    baseSpeed: 8.4,
    status: 'downloading',
    dir: 'D:\\Downloads\\Linux',
    connections: 16,
    maxConnections: 16,
    pieces: 2048,
    pieceSize: '4 MB',
    protocol: 'HTTPS',
    url: 'https://mirrors.tuna.tsinghua.edu.cn/ubuntu-releases/24.04.2/ubuntu-24.04.2-desktop-amd64.iso',
    added: '14:02:11',
    sha256: 'a3f9c2e1b7d44f0e96c2d3b5a18f7e6c1d4b8a92f5e03c7d6b1e4a9c8d2f7b1e',
  },
  {
    id: 'b7c2',
    name: 'mihomo-latest-windows-amd64.zip',
    size: '18.2 MB',
    sizeMB: 18.2,
    progress: 42,
    speed: 3.1,
    baseSpeed: 3.1,
    status: 'downloading',
    dir: 'D:\\Downloads\\Tools',
    connections: 4,
    maxConnections: 16,
    pieces: 114,
    pieceSize: '160 KB',
    protocol: 'HTTPS',
    url: 'https://github.com/MetaCubeX/mihomo/releases/latest/mihomo-latest-windows-amd64.zip',
    added: '14:02:28',
    sha256: '0b7e5d3a1c9f28e4a6b0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f2a4b6c8d0e2f4',
  },
  {
    id: 'c4e1',
    name: 'pytorch-2.5.0-cu121-cp312-win_amd64.whl',
    size: '2.4 GB',
    sizeMB: 2400,
    progress: 33,
    speed: 0.9,
    baseSpeed: 0.9,
    status: 'downloading',
    dir: 'D:\\Downloads\\Python',
    connections: 8,
    maxConnections: 16,
    pieces: 1024,
    pieceSize: '2 MB',
    protocol: 'HTTPS',
    url: 'https://download.pytorch.org/whl/cu121/pytorch-2.5.0-cu121-cp312-win_amd64.whl',
    added: '14:03:05',
    sha256: '7c1e9a3b5d0f2e4c6a8b0d2f4e6c8a0b2d4f6e8c0a2b4d6f8e0c2a4b6d8f0e2c',
  },
  {
    id: 'd2a8',
    name: 'DeepSeek-V3-Technical-Report.pdf',
    size: '24.8 MB',
    sizeMB: 24.8,
    progress: 100,
    speed: 0,
    baseSpeed: 4.2,
    status: 'completed',
    dir: 'D:\\Downloads\\Papers',
    connections: 8,
    maxConnections: 16,
    pieces: 64,
    pieceSize: '400 KB',
    protocol: 'HTTPS',
    url: 'https://arxiv.org/pdf/2412.19437',
    added: '13:48:22',
    sha256: '9f2c4b6e8a0d2f4c6e8a0b2d4f6c8e0a2b4d6f8e0c2a4b6d8f0e2c4a6b8d0f2e',
  },
  {
    id: 'e9b5',
    name: '国家地理_2026_合订本.pdf',
    size: '1.2 GB',
    sizeMB: 1200,
    progress: 100,
    speed: 0,
    baseSpeed: 7.4,
    status: 'completed',
    dir: 'D:\\Downloads\\Books',
    connections: 16,
    maxConnections: 16,
    pieces: 512,
    pieceSize: '2 MB',
    protocol: 'HTTPS',
    url: 'https://example.com/books/natgeo-2026-collection.pdf',
    added: '12:31:07',
    sha256: '2b4d6f8e0c2a4b6d8f0e2c4a6b8d0f2e9f2c4b6e8a0d2f4c6e8a0b2d4f6c8e0a',
  },
  {
    id: 'f1d7',
    name: 'Noto-Sans-SC.zip',
    size: '184 MB',
    sizeMB: 184,
    progress: 100,
    speed: 0,
    baseSpeed: 5.8,
    status: 'completed',
    dir: 'D:\\Downloads\\Fonts',
    connections: 8,
    maxConnections: 16,
    pieces: 46,
    pieceSize: '4 MB',
    protocol: 'HTTPS',
    url: 'https://github.com/notofonts/noto-cjk/releases/download/Sans2.004/NotoSansSC.zip',
    added: '11:15:44',
    sha256: '4d6f8e0c2a4b6d8f0e2c4a6b8d0f2e9f2c4b6e8a0d2f4c6e8a0b2d4f6c8e0a2b',
  },
  {
    id: 'a6c3',
    name: 'SQLite-教程合集.zip',
    size: '96 MB',
    sizeMB: 96,
    progress: 100,
    speed: 0,
    baseSpeed: 3.3,
    status: 'completed',
    dir: 'D:\\Downloads\\Books',
    connections: 4,
    maxConnections: 16,
    pieces: 24,
    pieceSize: '4 MB',
    protocol: 'HTTPS',
    url: 'https://example.com/tutorials/sqlite-handbook.zip',
    added: '10:02:18',
    sha256: '6f8e0c2a4b6d8f0e2c4a6b8d0f2e9f2c4b6e8a0d2f4c6e8a0b2d4f6c8e0a2b4d',
  },
  {
    id: 'b2e4',
    name: 'Blender-4.2-setup.exe',
    size: '322 MB',
    sizeMB: 322,
    progress: 57,
    speed: 0,
    baseSpeed: 5.2,
    status: 'paused',
    dir: 'D:\\Downloads\\Tools',
    connections: 8,
    maxConnections: 16,
    pieces: 806,
    pieceSize: '400 KB',
    protocol: 'HTTPS',
    url: 'https://download.blender.org/release/Blender4.2/blender-4.2.0-windows-x64.exe',
    added: '14:01:39',
    sha256: '8e0c2a4b6d8f0e2c4a6b8d0f2e9f2c4b6e8a0d2f4c6e8a0b2d4f6c8e0a2b4d6f',
  },
  {
    id: 'd8f0',
    name: 'Arch-Linux-2026.12-x86_64.iso',
    size: '4.7 GB',
    sizeMB: 4700,
    progress: 21,
    speed: 0,
    baseSpeed: 6.6,
    status: 'paused',
    dir: 'D:\\Downloads\\Linux',
    connections: 16,
    maxConnections: 16,
    pieces: 1200,
    pieceSize: '4 MB',
    protocol: 'HTTPS',
    url: 'https://mirrors.tuna.tsinghua.edu.cn/archlinux/iso/2026.12/archlinux-2026.12.01-x86_64.iso',
    added: '13:55:02',
    sha256: '0c2a4b6d8f0e2c4a6b8d0f2e9f2c4b6e8a0d2f4c6e8a0b2d4f6c8e0a2b4d6f8e',
  },
]

const SPEED_SERIES = [6.8, 7.4, 8.1, 7.6, 8.8, 9.4, 8.9, 10.2, 9.8, 10.6, 11.4, 10.8, 11.9, 12.4, 11.6, 12.4]

const STATUS_META: Record<TaskStatus, { label: string; tone: 'teal' | 'success' | 'warning' | 'error' }> = {
  downloading: { label: '下载中', tone: 'teal' },
  paused: { label: '已暂停', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
  error: { label: '出错', tone: 'error' },
}

function iconFor(name: string): LucideIcon {
  if (/\.(zip|7z|rar|tar|gz)$/i.test(name)) return FileArchive
  if (/\.(pdf|txt|md)$/i.test(name)) return FileText
  if (/\.(whl|py|js|json)$/i.test(name)) return FileCode2
  if (/\.(png|jpe?g|webp)$/i.test(name)) return FileImage
  return HardDrive
}

function formatEta(task: DownloadTask): string {
  if (task.status !== 'downloading' || task.speed <= 0) return '—'
  const remainMB = task.sizeMB * (1 - task.progress / 100)
  const sec = Math.max(1, Math.round(remainMB / task.speed))
  if (sec >= 3600) {
    return `${Math.floor(sec / 3600)}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
  }
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`
}

function fmtSize(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`
}

function nameFromUrl(raw: string): string {
  const value = raw.trim()
  if (value.startsWith('magnet:')) {
    const match = value.match(/btih:([a-zA-Z0-9]+)/i)
    return match ? `磁力任务-${match[1].slice(0, 8).toLowerCase()}.torrent` : '磁力任务.torrent'
  }
  try {
    const seg = decodeURIComponent(new URL(value).pathname.split('/').filter(Boolean).pop() ?? '')
    return seg || '未命名任务'
  } catch {
    return '未命名任务'
  }
}

function fmtBytesLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—'
  if (bytes >= 1048576) return `${Number((bytes / 1048576).toFixed(1))} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

/**
 * Phase 2B：把 Rust `Aria2Task`（camelCase）归一成页面现有的 DownloadTask UI 模型。
 * 真实 Aria2Task 没有 pieces / pieceLength / addedAtMs（Rust struct 里不存在），
 * 这里只做可选读取，缺省给安全值，绝不伪造。
 */
export function aria2TaskToUi(task: Aria2Task): DownloadTask {
  const totalLength = Number(task.totalLength) || 0
  const completedLength = Number(task.completedLength) || 0
  const speed = (Number(task.downloadSpeed) || 0) / 1048576
  const files = task.files ?? []
  const firstPath = files[0]?.path ?? ''
  const baseName = firstPath.replace(/\\/g, '/').split('/').pop()?.trim() ?? ''
  const name = (task.name ?? '').trim() || baseName || '未命名任务'
  const url = task.url || firstPath || ''
  const rawStatus = (task.status ?? '').toLowerCase()
  const status: TaskStatus =
    rawStatus === 'active' || rawStatus === 'waiting'
      ? 'downloading'
      : rawStatus === 'paused'
        ? 'paused'
        : rawStatus === 'complete'
          ? 'completed'
          : rawStatus === 'error'
            ? 'error'
            : 'paused'
  const extended = task as Aria2Task & { pieces?: number; pieceLength?: number; addedAtMs?: number }
  const pieceLength = Number(extended.pieceLength) || 0
  const pieces = extended.pieces ?? (pieceLength > 0 ? Math.ceil(totalLength / pieceLength) : 0)
  const stamp = extended.addedAtMs ?? task.createdAt ?? 0
  const added = stamp
    ? new Date(stamp < 1e12 ? stamp * 1000 : stamp).toLocaleTimeString('zh-CN', { hour12: false })
    : '刚刚'
  const sizeMB = totalLength / 1048576
  const protocol = task.isBt
    ? 'BitTorrent'
    : url.startsWith('magnet:')
      ? 'BitTorrent'
      : /^https?:/i.test(url)
        ? 'HTTPS'
        : /^ftp:/i.test(url)
          ? 'FTP'
          : 'HTTP'
  return {
    id: task.gid,
    name,
    size: fmtSize(sizeMB),
    sizeMB,
    progress: totalLength > 0 ? Math.min(100, (completedLength / totalLength) * 100) : 0,
    speed,
    baseSpeed: speed,
    status,
    dir: task.dir || '',
    connections: task.connections || 0,
    maxConnections: Math.max(16, task.connections || 0),
    pieces,
    pieceSize: fmtBytesLabel(pieceLength),
    protocol,
    url,
    added,
    sha256: '—',
    errorMessage: task.errorMessage || undefined,
    uploadSpeed: (Number(task.uploadSpeed) || 0) / 1048576,
    numSeeders: task.numSeeders || 0,
  }
}

/* --------------------------------------------------------------------------
   Small local controls
   -------------------------------------------------------------------------- */

function Checkbox({
  checked,
  indeterminate = false,
  onChange,
  label,
  className,
}: {
  checked: boolean
  indeterminate?: boolean
  onChange: () => void
  label: string
  className?: string
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? 'mixed' : checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation()
        onChange()
      }}
      className={cn(
        'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
        checked || indeterminate ? 'border-primary bg-primary text-on-primary' : 'border-hairline bg-canvas hover:border-primary',
        className,
      )}
    >
      {indeterminate ? (
        <span className="h-[2px] w-2 rounded-full bg-on-primary" />
      ) : checked ? (
        <Check className="h-3 w-3" strokeWidth={3} />
      ) : null}
    </button>
  )
}

function IconButton({
  label,
  onClick,
  children,
  danger = false,
  disabled = false,
}: {
  label: string
  onClick: (e: ReactMouseEvent<HTMLButtonElement>) => void
  children: ReactNode
  danger?: boolean
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-cream-strong',
        danger ? 'hover:text-error' : 'hover:text-ink',
        disabled && 'cursor-not-allowed opacity-40',
      )}
    >
      {children}
    </button>
  )
}

function StatCell({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div className="min-w-0">
      <div className="type-caption-upper whitespace-nowrap text-muted">{label}</div>
      <div className="ut-tnum mt-1 type-title-md whitespace-nowrap text-ink">{value}</div>
      {sub && <div className="mt-0.5 whitespace-nowrap text-[12px] text-muted-soft">{sub}</div>}
    </div>
  )
}

/* --------------------------------------------------------------------------
   Page
   -------------------------------------------------------------------------- */

export function Downloader() {
  const { toast, config } = useApp()
  const [tasks, setTasks] = useState<DownloadTask[]>(() => (isTauri() ? [] : INITIAL_TASKS))
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [quick, setQuick] = useState('')
  const [limit, setLimit] = useState(16)
  const [downloadEngineState, setDownloadEngineState] = useState<Aria2State | null>(null)
  const [engineError, setEngineError] = useState('')
  const [engineStarting, setEngineStarting] = useState(false)
  const [speedHistory, setSpeedHistory] = useState<number[]>([])
  const [loading, setLoading] = useState(false)
  const [deletingIds, setDeletingIds] = useState<string[]>([])
  const lastPortShiftRef = useRef<number | null>(null)

  const [createTab, setCreateTab] = useState<'link' | 'torrent'>('link')
  const [torrentResults, setTorrentResults] = useState<TorrentImportResult[]>([])
  const [torrentImporting, setTorrentImporting] = useState(false)
  const [formUrl, setFormUrl] = useState('')
  const [formDir, setFormDir] = useState('D:\\Downloads')
  const [formConns, setFormConns] = useState('16')
  const [formName, setFormName] = useState('')
  const [curlInput, setCurlInput] = useState('')
  const [curlError, setCurlError] = useState('')
  const [curlPreview, setCurlPreview] = useState<CurlParseSuccess | null>(null)
  const aria2Config = config.engineSettings.aria2c

  const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
  const appendSpeedSample = (state: Aria2State) => {
    const sample = Math.max(0, (Number(state.downloadSpeed) || 0) / 1048576)
    setSpeedHistory((prev) => [...prev.slice(-15), Number(sample.toFixed(1))])
  }

  const syncTasksFromBackend = async (): Promise<DownloadTask[]> => {
    const rows = await bridge.downloader.listTasks()
    const mapped = rows.map(aria2TaskToUi)
    setTasks(mapped)
    const ids = new Set(mapped.map((t) => t.id))
    setSelected((prev) => prev.filter((id) => ids.has(id)))
    setActiveId((prev) => (prev && ids.has(prev) ? prev : null))
    return mapped
  }

  const importTorrentPaths = async (paths: string[]) => {
    if (torrentImporting) {
      toast('种子正在导入中，请稍候', 'info')
      return
    }
    const candidates = paths.map((path) => path.trim()).filter((path) => path.length > 0)
    const torrents = candidates.filter((path) => /\.torrent$/i.test(path))
    const skipped = candidates.length - torrents.length
    if (skipped > 0) toast(`已跳过 ${skipped} 个非 .torrent 文件`, 'warning')
    if (torrents.length === 0) return

    if (!createOpen) {
      setFormDir(config.moduleDirs.aria2Download || 'D:\\Downloads')
      setCreateOpen(true)
    }
    setCreateTab('torrent')

    if (!isTauri()) {
      const demoResults: TorrentImportResult[] = torrents.map((path) => ({
        path,
        name: baseNameFromPath(path),
        ok: true,
        message: '浏览器演示：已模拟加入下载队列',
      }))
      setTorrentResults(demoResults)
      toast(`已导入 ${demoResults.length} 个种子（浏览器演示）`, 'success')
      return
    }

    setTorrentImporting(true)
    setTorrentResults([])
    const results: TorrentImportResult[] = []
    const targetDir = createOpen ? formDir.trim() || undefined : undefined
    for (const path of torrents) {
      try {
        const gid = await bridge.downloader.addTorrentFile(path, targetDir)
        results.push({
          path,
          name: baseNameFromPath(path),
          ok: true,
          message: `已加入下载队列 · GID ${gid}`,
        })
      } catch (error) {
        results.push({
          path,
          name: baseNameFromPath(path),
          ok: false,
          message: messageOf(error),
        })
      }
      setTorrentResults([...results])
    }
    setTorrentImporting(false)

    const successCount = results.filter((result) => result.ok).length
    if (successCount > 0) {
      await syncTasksFromBackend().catch(() => undefined)
      setSelected([])
      setActiveId(null)
    }
    if (successCount === results.length) {
      toast(`已导入 ${successCount} 个种子任务`, 'success')
    } else if (successCount > 0) {
      toast(`种子导入完成：成功 ${successCount} 个，失败 ${results.length - successCount} 个`, 'warning')
    } else {
      toast('种子导入失败，请查看导入结果', 'error')
    }
  }

  const tauriDrop = useTauriFileDrop((paths) => {
    void importTorrentPaths(paths)
  })

  const pickTorrentFiles = async () => {
    if (!isTauri()) {
      await importTorrentPaths(['D:\\Downloads\\demo-movie.torrent', 'D:\\Downloads\\demo-linux.torrent'])
      return
    }
    try {
      const paths = await bridge.app.pickFiles({
        multiple: true,
        title: '选择 .torrent 种子文件',
        filters: [{ name: 'BitTorrent 种子', extensions: ['torrent'] }],
      })
      await importTorrentPaths(paths)
    } catch (error) {
      toast(`选择种子文件失败：${messageOf(error)}`, 'error')
    }
  }

  // Simulated aria2 progress: browser demo only — Tauri uses the real engine below.
  useEffect(() => {
    if (isTauri()) return
    const timer = window.setInterval(() => {
      setTasks((prev) =>
        prev.map((t) => {
          if (t.status !== 'downloading') return t
          const next = Math.min(100, t.progress + Math.max(0.4, (t.speed / t.sizeMB) * 100 * 1.5))
          if (next >= 100) return { ...t, progress: 100, status: 'completed', speed: 0 }
          return { ...t, progress: next }
        }),
      )
    }, 1500)
    return () => window.clearInterval(timer)
  }, [])

  // Phase 2B: Tauri desktop — real aria2 state, event stream and 1.5s task polling.
  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    let unsubscribe: (() => void) | undefined

    const bootstrap = async () => {
      setLoading(true)
      try {
        let state = await bridge.downloader.getState()
        if (cancelled) return
        setDownloadEngineState(state)
        appendSpeedSample(state)
        if (!state.processRunning && !state.available) {
          try {
            state = await bridge.downloader.start()
            if (cancelled) return
            setDownloadEngineState(state)
            appendSpeedSample(state)
            setEngineError('')
          } catch (error) {
            if (cancelled) return
            setEngineError(messageOf(error))
            try {
              const latest = await bridge.downloader.getState()
              if (!cancelled) setDownloadEngineState(latest)
            } catch {
              /* 保留 start 的原始错误 */
            }
          }
        } else if (state.lastError) {
          setEngineError(state.lastError)
        }
        if (!cancelled) await syncTasksFromBackend()
      } catch (error) {
        if (!cancelled) setEngineError(messageOf(error))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void bootstrap()

    void bridge.downloader
      .onStatus((payload) => {
        if (cancelled) return
        const next = payload as Aria2State
        setDownloadEngineState(next)
        appendSpeedSample(next)
        if (next.lastError) setEngineError(next.lastError)
        else if (next.available) setEngineError('')
        void syncTasksFromBackend().catch(() => undefined)
      })
      .then((off) => {
        if (cancelled) off()
        else unsubscribe = off
      })
      .catch(() => undefined)

    const timer = window.setInterval(() => {
      void syncTasksFromBackend().catch(() => undefined)
    }, 1500)

    return () => {
      cancelled = true
      window.clearInterval(timer)
      unsubscribe?.()
    }
  }, [])

  // 端口冲突顺延：state 首次出现 portShifted 时提醒一次，横幅常驻直到引擎状态变化。
  useEffect(() => {
    const state = downloadEngineState
    if (!isTauri() || !state?.portShifted) return
    if (lastPortShiftRef.current === state.rpcPort) return
    lastPortShiftRef.current = state.rpcPort
    toast(`端口冲突已顺延 → ${state.rpcPort}`, 'warning')
  }, [downloadEngineState, toast])

  useEffect(() => {
    if (!isTauri()) return
    setLimit(aria2Config.globalDownloadLimitKbps > 0 ? aria2Config.globalDownloadLimitKbps / 1024 : 0)
  }, [aria2Config.globalDownloadLimitKbps])

  const counts = useMemo(
    () => ({
      all: tasks.length,
      downloading: tasks.filter((t) => t.status === 'downloading').length,
      completed: tasks.filter((t) => t.status === 'completed').length,
      paused: tasks.filter((t) => t.status === 'paused').length,
    }),
    [tasks],
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return tasks.filter((t) => (tab === 'all' || t.status === tab) && (!q || t.name.toLowerCase().includes(q)))
  }, [tasks, tab, query])

  const active = activeId ? (tasks.find((t) => t.id === activeId) ?? null) : null
  const totalSpeed = tasks.filter((t) => t.status === 'downloading').reduce((sum, t) => sum + t.speed, 0)

  const effectiveEngineError = isTauri() ? engineError || downloadEngineState?.lastError || '' : ''
  const engineMissing =
    isTauri() && (effectiveEngineError.includes('E_COMPONENT_MISSING') || effectiveEngineError.includes('组件管理'))
  const engineReady =
    !isTauri() || Boolean(downloadEngineState && (downloadEngineState.available || downloadEngineState.processRunning))
  useEffect(() => {
    if (!isTauri()) return
    if (!engineReady) setSpeedHistory([])
  }, [engineReady])
  const hasRealTaskData = isTauri() && Boolean(downloadEngineState?.available) && tasks.length > 0
  const showLiveDownloadStats = !isTauri() || hasRealTaskData
  const displayedDownloadSpeed = showLiveDownloadStats ? totalSpeed : 0
  const displayedUploadKbps = !isTauri()
    ? 316
    : hasRealTaskData
      ? Math.max(0, Math.round((Number(downloadEngineState?.uploadSpeed) || 0) / 1024))
      : 0
  const speedSeries = !isTauri() ? SPEED_SERIES : speedHistory
  const showSparkline = !isTauri() || (hasRealTaskData && speedHistory.length >= 2)
  const peakSpeed = !isTauri() ? 14.8 : speedHistory.length > 0 ? Math.max(...speedHistory) : null
  const engineErrorParts = (() => {
    const match = effectiveEngineError.match(/^(E_[A-Z0-9_]+)\s*:\s*(.*)$/)
    return match ? { code: match[1], detail: match[2] || '（无详细信息）' } : null
  })()
  const showEngineBanner =
    isTauri() && (Boolean(effectiveEngineError) || (downloadEngineState !== null && !engineReady && !loading))
  const engineDotColor = !isTauri() || engineReady ? 'teal' : effectiveEngineError ? 'error' : 'warning'
  const engineStatusText = !isTauri()
    ? `aria2c 1.37.0 · ${aria2Config.mode === 'external' ? `外部 RPC ${aria2Config.rpcPort} 已配置` : `RPC ${aria2Config.rpcPort} 已连接`}`
    : !downloadEngineState
      ? loading
        ? 'aria2 引擎连接中…'
        : 'aria2 引擎未连接'
      : downloadEngineState.available || downloadEngineState.processRunning
        ? `aria2c ${downloadEngineState.version ?? '—'} · ${
            downloadEngineState.mode === 'external'
              ? `外部 RPC ${downloadEngineState.rpcUrl || downloadEngineState.rpcPort}`
              : `本地托管 · RPC ${downloadEngineState.rpcPort}`
          }`
        : `aria2c ${downloadEngineState.version ?? '—'} · 未运行`

  const allVisibleSelected = filtered.length > 0 && filtered.every((t) => selected.includes(t.id))
  const someVisibleSelected = filtered.some((t) => selected.includes(t.id))

  const toggleSelect = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      const visible = new Set(filtered.map((t) => t.id))
      setSelected((prev) => prev.filter((id) => !visible.has(id)))
    } else {
      setSelected((prev) => Array.from(new Set([...prev, ...filtered.map((t) => t.id)])))
    }
  }

  const toggleTask = (id: string) => {
    const target = tasks.find((t) => t.id === id)
    if (!target) return
    if (target.status === 'completed') {
      toast('任务已完成，无需暂停', 'info')
      return
    }
    const pausing = target.status === 'downloading'
    if (isTauri()) {
      void bridge.downloader
        .taskAction(id, pausing ? 'pause' : 'unpause')
        .then(() => syncTasksFromBackend())
        .then(() => toast(pausing ? `已暂停：${target.name}` : `已继续：${target.name}`, 'info'))
        .catch((error: unknown) => toast(`操作失败：${messageOf(error)}`, 'error'))
      return
    }
    setTasks((prev) =>
      prev.map((t) =>
        t.id === id
          ? { ...t, status: pausing ? 'paused' : 'downloading', speed: pausing ? 0 : t.baseSpeed }
          : t,
      ),
    )
    toast(pausing ? `已暂停：${target.name}` : `已继续：${target.name}`, 'info')
  }

  const removeTask = (id: string) => {
    if (deletingIds.includes(id)) return
    const target = tasks.find((t) => t.id === id)
    if (isTauri()) {
      setDeletingIds((prev) => [...prev, id])
      const run = async () => {
        try {
          // Backend force-remove is two-stage + idempotent: it handles both
          // active downloads and stopped results (removed tombstones).
          await bridge.downloader.taskAction(id, 'forceRemove')
          setTasks((prev) => prev.filter((task) => task.id !== id))
          setSelected((prev) => prev.filter((x) => x !== id))
          if (activeId === id) setActiveId(null)
          await syncTasksFromBackend().catch(() => undefined)
          if (target) toast(`已删除任务：${target.name}`, 'info')
        } catch (error) {
          toast(`删除失败：${messageOf(error)}`, 'error')
        } finally {
          setDeletingIds((prev) => prev.filter((value) => value !== id))
        }
      }
      void run()
      return
    }
    setTasks((prev) => prev.filter((t) => t.id !== id))
    setSelected((prev) => prev.filter((x) => x !== id))
    if (activeId === id) setActiveId(null)
    if (target) toast(`已删除任务：${target.name}`, 'info')
  }

  const bulkSet = (status: 'paused' | 'downloading') => {
    if (isTauri()) {
      const applicable = tasks.filter(
        (t) => selected.includes(t.id) && (status === 'paused' ? t.status === 'downloading' : t.status === 'paused'),
      )
      if (applicable.length === 0) {
        toast('没有符合条件的任务', 'info')
        return
      }
      void (async () => {
        const results = await Promise.allSettled(
          applicable.map((t) => bridge.downloader.taskAction(t.id, status === 'paused' ? 'pause' : 'unpause')),
        )
        await syncTasksFromBackend().catch(() => undefined)
        const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
        if (failed) toast(`部分任务操作失败：${messageOf(failed.reason)}`, 'error')
        else
          toast(
            status === 'paused'
              ? `已暂停所选 ${applicable.length} 个任务`
              : `已继续所选 ${applicable.length} 个任务`,
            'info',
          )
      })()
      return
    }
    setTasks((prev) =>
      prev.map((t) =>
        selected.includes(t.id) && t.status !== 'completed' && (t.status === 'downloading') !== (status === 'downloading')
          ? { ...t, status, speed: status === 'downloading' ? t.baseSpeed : 0 }
          : t,
      ),
    )
    toast(status === 'paused' ? `已暂停所选 ${selected.length} 个任务` : `已继续所选 ${selected.length} 个任务`, 'info')
  }

  const bulkRemove = () => {
    if (isTauri()) {
      const items = tasks.filter((t) => selected.includes(t.id))
      if (items.length === 0) return
      const ids = items.map((item) => item.id)
      setDeletingIds((prev) => Array.from(new Set([...prev, ...ids])))
      void (async () => {
        const results = await Promise.allSettled(
          items.map((t) => bridge.downloader.taskAction(t.id, 'forceRemove')),
        )
        const succeeded = new Set(
          results.flatMap((result, index) => (result.status === 'fulfilled' ? [items[index].id] : [])),
        )
        setTasks((prev) => prev.filter((task) => !succeeded.has(task.id)))
        await syncTasksFromBackend().catch(() => undefined)
        setDeletingIds((prev) => prev.filter((id) => !ids.includes(id)))
        const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
        if (failed) toast(`部分任务删除失败：${messageOf(failed.reason)}`, 'error')
        else toast(`已删除所选 ${items.length} 个任务`, 'info')
        setSelected([])
      })()
      return
    }
    setTasks((prev) => prev.filter((t) => !selected.includes(t.id)))
    if (activeId && selected.includes(activeId)) setActiveId(null)
    toast(`已删除所选 ${selected.length} 个任务`, 'info')
    setSelected([])
  }

  const bulkToggleAll = (status: 'paused' | 'downloading') => {
    const applicable = tasks.filter((t) => (status === 'paused' ? t.status === 'downloading' : t.status === 'paused'))
    if (isTauri()) {
      if (applicable.length === 0) {
        toast(status === 'paused' ? '没有可暂停的下载任务' : '没有可继续的暂停任务', 'info')
        return
      }
      void (async () => {
        const results = await Promise.allSettled(
          applicable.map((t) => bridge.downloader.taskAction(t.id, status === 'paused' ? 'pause' : 'unpause')),
        )
        await syncTasksFromBackend().catch(() => undefined)
        const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
        if (failed) toast(`部分任务操作失败：${messageOf(failed.reason)}`, 'error')
        else toast(status === 'paused' ? '已暂停全部下载任务' : '已继续全部暂停的任务', 'info')
      })()
      return
    }
    setTasks((prev) =>
      prev.map((t) =>
        status === 'paused'
          ? t.status === 'downloading'
            ? { ...t, status: 'paused', speed: 0 }
            : t
          : t.status === 'paused'
            ? { ...t, status: 'downloading', speed: t.baseSpeed }
            : t,
      ),
    )
    toast(status === 'paused' ? '已暂停全部下载任务' : '已继续全部暂停的任务', 'info')
  }

  const openCreate = (prefill: string) => {
    setCreateTab('link')
    setTorrentResults([])
    setTorrentImporting(false)
    setFormUrl(prefill.trim())
    setFormDir(config.moduleDirs.aria2Download || 'D:\\Downloads')
    setFormConns('16')
    setFormName('')
    setCurlInput('')
    setCurlError('')
    setCurlPreview(null)
    setCreateOpen(true)
  }

  const handleParseCurl = () => {
    const result = parseCurlCommand(curlInput)
    if (!result.ok) {
      setCurlPreview(null)
      setCurlError(result.error)
      toast(result.error, 'error')
      return
    }
    setCurlError('')
    setCurlPreview(result)
    setFormUrl(result.url)
    if (!formName.trim()) setFormName(nameFromUrl(result.url))
    toast('cURL 解析成功：已回填 URL 与请求头', 'success')
  }

  const addTask = () => {
    const raw = formUrl.trim()
    if (!raw) {
      toast('请先填写下载链接，或粘贴 cURL 后点击「解析 cURL」', 'warning')
      return
    }
    const name = formName.trim() || nameFromUrl(raw)
    if (isTauri()) {
      const preview = curlPreview && curlPreview.url === raw ? curlPreview : null
      const headerLines = preview ? Object.entries(preview.headers).map(([key, value]) => `${key}: ${value}`) : []
      if (
        preview?.authorization &&
        !Object.keys(preview.headers).some((key) => key.toLowerCase() === 'authorization')
      ) {
        headerLines.push(`Authorization: ${preview.authorization}`)
      }
      const targetDir = formDir.trim() || config.moduleDirs.aria2Download || 'D:\\Downloads'
      void bridge.downloader
        .addUri({
          url: raw,
          headers: headerLines.length > 0 ? headerLines : undefined,
          referer: preview?.referer || undefined,
          userAgent: preview?.userAgent || undefined,
          cookie: preview?.cookie || undefined,
          dir: targetDir,
          out: formName.trim() || undefined,
        })
        .then(() => syncTasksFromBackend())
        .then(() => {
          setCreateOpen(false)
          setQuick('')
          setTab('all')
          setQuery('')
          toast(`已加入下载队列：${name}`, 'success')
        })
        .catch((error: unknown) => toast(`加入下载队列失败：${messageOf(error)}`, 'error'))
      return
    }
    const sizeMB = 680 + ((raw.length * 37) % 1200)
    const conns = Number(formConns)
    const newTask: DownloadTask = {
      id: `n${Date.now().toString(36).slice(-4)}`,
      name,
      size: sizeMB >= 1024 ? `${(sizeMB / 1024).toFixed(1)} GB` : `${sizeMB} MB`,
      sizeMB,
      progress: 0,
      speed: 1.6,
      baseSpeed: 1.6,
      status: 'downloading',
      dir: formDir.trim() || 'D:\\Downloads',
      connections: conns,
      maxConnections: conns,
      pieces: Math.max(32, Math.round(sizeMB / 4)),
      pieceSize: '4 MB',
      protocol: raw.startsWith('magnet:') ? 'BitTorrent' : 'HTTPS',
      url: raw,
      added: '刚刚',
      sha256: '下载完成后生成',
    }
    setTasks((prev) => [newTask, ...prev])
    setCreateOpen(false)
    setQuick('')
    setTab('all')
    setQuery('')
    toast(`已加入下载队列：${name}`, 'success')
  }

  const pasteFromClipboard = () => {
    setQuick('https://mirrors.tuna.tsinghua.edu.cn/ubuntu-releases/24.04.2/ubuntu-24.04.2-desktop-amd64.iso')
    toast('已从剪贴板读取链接（原型演示）', 'info')
  }

  const copyText = async (text: string, message: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      /* clipboard unavailable in some webviews */
    }
    toast(message, 'success')
  }

  const refreshTaskListFromUi = (message: (count: number) => string) => {
    setLoading(true)
    void syncTasksFromBackend()
      .then((mapped) => toast(message(mapped.length), 'info'))
      .catch((error: unknown) => toast(`刷新任务列表失败：${messageOf(error)}`, 'error'))
      .finally(() => setLoading(false))
  }

  const handleRefresh = () => {
    if (!isTauri()) {
      toast('已刷新任务列表：9 个任务状态同步', 'info')
      return
    }
    refreshTaskListFromUi((count) => `已刷新任务列表：${count} 个任务状态同步`)
  }

  const handleStartEngine = async () => {
    if (!isTauri()) return
    setEngineStarting(true)
    try {
      const state = await bridge.downloader.start()
      const latest = await bridge.downloader.getState().catch(() => state)
      setDownloadEngineState(latest)
      setEngineError(latest.lastError ?? '')
      setSpeedHistory([])
      appendSpeedSample(latest)
      const mapped = await syncTasksFromBackend().catch(() => [])
      toast(`aria2 引擎已启动：${mapped.length} 个任务`, 'success')
    } catch (error) {
      setEngineError(messageOf(error))
      try {
        setDownloadEngineState(await bridge.downloader.getState())
      } catch {
        /* 保留 start 的原始错误 */
      }
      toast(`启动 aria2 引擎失败：${messageOf(error)}`, 'error')
    } finally {
      setEngineStarting(false)
    }
  }

  const handleRestartEngine = async () => {
    if (!isTauri()) return
    setLoading(true)
    try {
      await bridge.downloader.stop()
      setSpeedHistory([])
      const state = await bridge.downloader.start()
      setDownloadEngineState(state)
      appendSpeedSample(state)
      setEngineError(state.lastError ?? '')
      const mapped = await syncTasksFromBackend()
      toast(`aria2 引擎已重启：${mapped.length} 个任务`, 'success')
    } catch (error) {
      setEngineError(messageOf(error))
      toast(`重启 aria2 引擎失败：${messageOf(error)}`, 'error')
    } finally {
      setLoading(false)
    }
  }

  const openTaskFolder = (task: DownloadTask) => {
    if (isTauri()) {
      void bridge.downloader
        .openTaskFolder(task.id)
        .then((opened) => {
          if (!opened) toast('没有可定位的任务文件', 'warning')
        })
        .catch((error: unknown) => toast(`打开文件夹失败：${messageOf(error)}`, 'error'))
      return
    }
    toast(`已在资源管理器中定位 ${task.name}（原型演示）`, 'info')
  }

  const applyLimit = (value: number) => {
    setLimit(value)
    if (!isTauri()) return
    void bridge.downloader
      .setGlobalLimit(Math.max(0, Math.round(value * 1024)), aria2Config.globalUploadLimitKbps)
      .then(() => toast(value === 0 ? '全局限速已取消' : `全局限速已设为 ${value.toFixed(1)} MB/s`, 'success'))
      .catch((error: unknown) => toast(`设置全局限速失败：${messageOf(error)}`, 'error'))
  }

  const tabItems = [
    { id: 'all', label: '全部', count: counts.all },
    { id: 'downloading', label: '下载中', count: counts.downloading },
    { id: 'completed', label: '已完成', count: counts.completed },
    { id: 'paused', label: '已暂停', count: counts.paused },
  ]

  return (
    <>
      {tauriDrop.active && (
        <div
          data-testid="downloader-drop-overlay"
          className="pointer-events-none fixed inset-3 z-[80] flex items-center justify-center rounded-xl border-2 border-dashed bg-[#FF7A59]/10"
          style={{ borderColor: '#FF7A59' }}
        >
          <div className="rounded-lg bg-canvas/95 px-7 py-5 text-center shadow-lg">
            <Upload className="mx-auto h-8 w-8" style={{ color: '#FF7A59' }} />
            <p className="mt-2 text-[15px] font-semibold" style={{ color: '#FF7A59' }}>
              松开鼠标导入种子
            </p>
            <p className="mt-1 text-[12px] text-muted">仅 .torrent 文件会被导入，其他文件自动跳过</p>
          </div>
        </div>
      )}
      <PageHeader
        eyebrow="传输与媒体 · DOWNLOADER"
        title="下载器"
        description="aria2 内核驱动的下载中心。16 路并发分段、断点续传、限速与 BT / 磁力任务，粘贴链接或 cURL 命令、选好目录就能开始。"
        status={
          <span
            data-testid="downloader-engine-state"
            data-engine-source={isTauri() ? 'tauri' : 'demo'}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-pill border border-hairline px-3 py-1.5 text-[12px] text-muted"
          >
            <StatusDot color={engineDotColor} pulse={engineReady} /> {engineStatusText}
          </span>
        }
        actions={
          <>
            {isTauri() && (
              <Button variant="secondary" onClick={() => void handleRestartEngine()} disabled={loading}>
                <RefreshCw className="h-4 w-4" />
                重启引擎
              </Button>
            )}
            <Button variant="primary" onClick={() => openCreate(quick)}>
              <Plus className="h-4 w-4" />
              新建任务
            </Button>
            <EngineSettingsButton engine="aria2c" />
          </>
        }
      />

      {showEngineBanner && (
        <div
          data-testid="downloader-error"
          role="alert"
          title={effectiveEngineError || 'aria2 引擎未运行'}
          className="mt-3 mb-4 flex flex-wrap items-start justify-between gap-3 rounded-md border border-error/40 bg-error/10 px-3.5 py-2.5 text-[12.5px] text-error"
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium">
                {engineMissing
                  ? '未找到 aria2c 可执行文件'
                  : effectiveEngineError
                    ? 'aria2 引擎错误'
                    : 'aria2 引擎未运行'}
              </span>
              {effectiveEngineError &&
                (engineErrorParts ? (
                  <>
                    <code className="rounded bg-error/10 px-1.5 py-0.5 font-mono text-[11.5px] font-semibold">
                      {engineErrorParts.code}
                    </code>
                    <span className="break-all font-mono text-[11.5px] opacity-90">{engineErrorParts.detail}</span>
                  </>
                ) : (
                  <span className="break-all font-mono text-[11.5px] opacity-90">{effectiveEngineError}</span>
                ))}
            </div>
            <p className="mt-1 text-[11.5px] opacity-80">
              {engineMissing
                ? '请到组件管理下载安装 aria2c，或点击右侧按钮重试启动。'
                : '引擎尚未启动，点击右侧按钮启动 aria2。'}
            </p>
          </div>
          {!engineReady && (
            <Button
              variant="secondary"
              size="sm"
              data-testid="downloader-start-engine"
              onClick={() => void handleStartEngine()}
              disabled={engineStarting}
            >
              <Play className="h-3.5 w-3.5" />
              {engineStarting ? '启动中…' : '立即启动 Aria2'}
            </Button>
          )}
        </div>
      )}
      {isTauri() && downloadEngineState?.portShifted && (
        <div
          data-testid="downloader-port-shift"
          role="status"
          className="mt-3 mb-4 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12.5px] text-ink"
        >
          端口冲突已顺延 → {downloadEngineState.rpcPort}
        </div>
      )}

      {/* Top speed statistics */}
      <section className="mt-4 grid grid-cols-2 gap-4 [@container_main_(min-width:760px)]:grid-cols-4" aria-label="下载概览">
        <div className="min-w-0 overflow-hidden rounded-lg bg-surface-dark p-5 text-on-dark">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 whitespace-nowrap type-caption-upper text-on-dark-soft">
              <ArrowDownToLine className="h-3.5 w-3.5" /> 下载速度
            </span>
            {showLiveDownloadStats ? (
              <span className="flex items-center gap-1.5 whitespace-nowrap text-[12px] text-accent-teal">
                <span className="h-1.5 w-1.5 rounded-full bg-accent-teal ut-pulse" /> 实时
              </span>
            ) : (
              <span className="whitespace-nowrap text-[12px] text-on-dark-soft">已停止</span>
            )}
          </div>
          <div className="mt-1 flex items-end justify-between gap-2">
            <span className="ut-tnum whitespace-nowrap type-display-sm text-on-dark">
              {displayedDownloadSpeed.toFixed(1)}{' '}
              <span className="text-[13px] text-on-dark-soft">MB/s</span>
            </span>
            {showSparkline && (
              <Sparkline data={speedSeries} width={126} height={40} color="var(--c-accent-teal)" className="shrink-0 [@container_main_(max-width:1100px)]:hidden" />
            )}
          </div>
          <div className="mt-1 truncate text-[12px] text-on-dark-soft">
            {!isTauri()
              ? '峰值 14.8 MB/s · 最近 30 秒'
              : hasRealTaskData && peakSpeed !== null
                ? `峰值 ${peakSpeed.toFixed(1)} MB/s · 最近 30 秒`
                : '暂无实时数据 · 等待任务'}
          </div>
        </div>

        <Card className="min-w-0 overflow-hidden p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="type-caption-upper whitespace-nowrap text-muted">上传速度</span>
            <ArrowUpFromLine className="h-4 w-4 text-muted" strokeWidth={1.7} />
          </div>
          <div className="ut-tnum mt-2 whitespace-nowrap type-display-sm text-ink">
            {displayedUploadKbps}{' '}
            <span className="text-[13px] text-muted">KB/s</span>
          </div>
          <div className="mt-1 truncate text-[12px] text-muted">
            {!isTauri() ? '做种 2 个任务 · 已上传 4.2 GB' : '做种 — · 已上传 —'}
          </div>
        </Card>

        <Card className="min-w-0 overflow-hidden p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="type-caption-upper whitespace-nowrap text-muted">活跃任务</span>
            <Zap className="h-4 w-4 text-muted" strokeWidth={1.7} />
          </div>
          <div className="ut-tnum mt-2 whitespace-nowrap type-display-sm text-ink">
            {counts.downloading}{' '}
            <span className="text-[13px] text-muted">/ {counts.all} 个</span>
          </div>
          <div className="mt-1 truncate text-[12px] text-muted">
            下载中 {counts.downloading} · 已暂停 {counts.paused} · 已完成 {counts.completed}
          </div>
        </Card>

        <Card className="min-w-0 overflow-hidden p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="type-caption-upper whitespace-nowrap text-muted">全局限速</span>
            <Gauge className="h-4 w-4 text-muted" strokeWidth={1.7} />
          </div>
          <div className="ut-tnum mt-2 whitespace-nowrap type-display-sm text-ink">
            {limit.toFixed(1)}{' '}
            <span className="text-[13px] text-muted">MB/s</span>
          </div>
          <div className="mt-1 truncate text-[12px] text-muted">未触发限速 · 在下方调整</div>
        </Card>
      </section>

      {/* Quick paste link */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <Input
            value={quick}
            onChange={(e) => setQuick(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') openCreate(quick)
            }}
            placeholder="粘贴下载链接或磁力链接，例如 https://… 或 magnet:?xt=urn:btih:…"
            className="pl-9"
            aria-label="粘贴下载链接"
          />
        </div>
        <Button className="shrink-0" variant="secondary" onClick={pasteFromClipboard}>
          <Copy className="h-4 w-4" />
          从剪贴板粘贴
        </Button>
        <Button className="shrink-0" variant="primary" onClick={() => openCreate(quick)}>
          <Plus className="h-4 w-4" />
          新建任务
        </Button>
      </div>
      <p className="mt-1.5 pl-1 text-[11.5px] text-muted-soft">
        支持 HTTP / HTTPS / FTP / BitTorrent / 磁力链接 · 默认保存到 D:\Downloads
      </p>

      {/* Filter row */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <Tabs items={tabItems} value={tab} onChange={setTab} />
        <div className="flex items-center gap-2">
          <div className="relative w-[220px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索文件名…"
              className="h-9 pl-9 text-[13px]"
              aria-label="搜索任务"
            />
          </div>
          <Button
            variant="ghost"
            size="sm"
            data-testid="downloader-refresh"
            onClick={handleRefresh}
            disabled={loading}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </Button>
        </div>
      </div>

      {selected.length > 0 && (
        <div className="mt-3 flex items-center gap-2 rounded-md bg-surface-card px-4 py-2 text-[13px] text-ink">
          <span className="font-medium">已选 {selected.length} 项</span>
          <span className="text-muted">·</span>
          <Button variant="ghost" size="sm" onClick={() => bulkSet('downloading')}>
            <Play className="h-3.5 w-3.5" /> 开始
          </Button>
          <Button variant="ghost" size="sm" onClick={() => bulkSet('paused')}>
            <Pause className="h-3.5 w-3.5" /> 暂停
          </Button>
          <Button variant="ghost" size="sm" onClick={bulkRemove}>
            <Trash2 className="h-3.5 w-3.5" /> 删除
          </Button>
          <button type="button" onClick={() => setSelected([])} className="ml-auto text-[12px] text-muted hover:text-ink">
            取消选择
          </button>
        </div>
      )}

      {/* Task table */}
      <Card className="mt-3 min-w-0 overflow-hidden" data-testid="downloader-task-list">
        <div className="w-full overflow-x-auto">
        <table className="w-full min-w-[860px] table-fixed border-collapse text-left">
          <thead>
            <tr className="border-b border-hairline-soft">
              <th className="w-10 whitespace-nowrap py-2.5 pl-4 pr-1">
                <Checkbox
                  checked={allVisibleSelected}
                  indeterminate={!allVisibleSelected && someVisibleSelected}
                  onChange={toggleSelectAll}
                  label="全选当前列表"
                />
              </th>
              <th className="whitespace-nowrap py-2.5 pr-3 type-caption-upper text-muted">名称</th>
              <th className="w-[88px] whitespace-nowrap py-2.5 pr-3 type-caption-upper text-muted">大小</th>
              <th className="w-[182px] whitespace-nowrap py-2.5 pr-4 type-caption-upper text-muted">进度</th>
              <th className="w-[92px] whitespace-nowrap py-2.5 pr-3 type-caption-upper text-muted">速度</th>
              <th className="w-[70px] whitespace-nowrap py-2.5 pr-3 type-caption-upper text-muted">ETA</th>
              <th className="w-[90px] whitespace-nowrap py-2.5 pr-3 type-caption-upper text-muted">状态</th>
              <th className="w-[80px] whitespace-nowrap py-2.5 pr-3 text-right type-caption-upper text-muted">操作</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-12 text-center text-[13px] text-muted">
                  没有符合条件的任务
                </td>
              </tr>
            ) : (
              filtered.map((t) => {
                const Icon = iconFor(t.name)
                const meta = STATUS_META[t.status]
                return (
                  <tr
                    key={t.id}
                    onClick={() => setActiveId(t.id)}
                    className="cursor-pointer border-b border-hairline-soft transition-colors last:border-b-0 hover:bg-surface-soft"
                  >
                    <td className="py-3 pl-4 pr-1">
                      <Checkbox checked={selected.includes(t.id)} onChange={() => toggleSelect(t.id)} label={`选择 ${t.name}`} />
                    </td>
                    <td className="py-3 pr-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-soft text-muted">
                          <Icon className="h-4 w-4" strokeWidth={1.7} />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-medium text-ink">{t.name}</span>
                          <span className="mt-0.5 block text-[11.5px] text-muted-soft">
                            {t.connections} 连接 · {t.protocol} · {t.added}
                          </span>
                        </span>
                      </div>
                    </td>
                    <td className="ut-tnum py-3 pr-3 text-[12.5px] text-body">{t.size}</td>
                    <td className="py-3 pr-4">
                      <div className="flex items-center gap-2">
                        <Progress
                          value={t.progress}
                          tone={
                            t.status === 'completed'
                              ? 'success'
                              : t.status === 'paused'
                                ? 'warning'
                                : t.status === 'error'
                                  ? 'error'
                                  : 'primary'
                          }
                          height={5}
                          className="flex-1"
                        />
                        <span className="ut-tnum w-9 shrink-0 text-right text-[12px] text-muted">{Math.round(t.progress)}%</span>
                      </div>
                    </td>
                    <td className="ut-tnum py-3 pr-3 text-[12.5px] text-body">
                      {t.status === 'downloading' ? `${t.speed.toFixed(1)} MB/s` : <span className="text-muted-soft">—</span>}
                    </td>
                    <td className="ut-tnum py-3 pr-3 text-[12px] text-muted">{formatEta(t)}</td>
                    <td className="py-3 pr-3">
                      <Badge tone={meta.tone} dot>
                        {meta.label}
                      </Badge>
                    </td>
                    <td className="py-3 pr-2">
                      <div className="flex items-center justify-end gap-0.5">
                        {t.status === 'completed' ? (
                          <IconButton
                            label="打开所在文件夹"
                            onClick={(e) => {
                              e.stopPropagation()
                              openTaskFolder(t)
                            }}
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                          </IconButton>
                        ) : (
                          <IconButton
                            label={t.status === 'downloading' ? '暂停' : '继续'}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleTask(t.id)
                            }}
                          >
                            {t.status === 'downloading' ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                          </IconButton>
                        )}
                        <IconButton
                          label={deletingIds.includes(t.id) ? '删除中…' : '删除'}
                          danger
                          disabled={deletingIds.includes(t.id)}
                          onClick={(e) => {
                            e.stopPropagation()
                            removeTask(t.id)
                          }}
                        >
                          {deletingIds.includes(t.id) ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-1 border-t border-hairline-soft bg-surface-soft/50 px-4 py-2.5 text-[12px] text-muted">
          <span>
            共 {filtered.length} 条 · 已选 {selected.length} 条 · 每行点击查看详情
          </span>
          <span className="flex items-center gap-1.5">
            <StatusDot color="teal" /> aria2 调度中 · 最大并发 16
          </span>
        </div>
      </Card>

      {/* Bottom: global speed limit + engine */}
      <section className="mt-4 grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-12">
        <Card className="col-span-1 min-w-0 overflow-hidden p-5 [@container_main_(min-width:760px)]:col-span-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="type-title-md whitespace-nowrap text-ink">全局限速</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">实时下发 aria2.changeGlobalOption，不影响已有连接。</p>
            </div>
            <span className="ut-tnum rounded-md bg-surface-card px-2.5 py-1 text-[13px] font-medium text-ink">{limit.toFixed(1)} MB/s</span>
          </div>
          <Slider value={limit} onChange={applyLimit} min={0} max={30} step={0.5} label="全局限速" className="mt-4" />
          <div className="mt-2 flex items-center justify-between">
            <span className="text-[11px] text-muted-soft">0 = 不限速</span>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {[4, 8, 16, 30].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => applyLimit(v)}
                  className={cn(
                    'rounded-md px-2 py-1 text-[12px] transition-colors',
                    limit === v ? 'bg-primary text-on-primary' : 'bg-surface-soft text-muted hover:text-ink',
                  )}
                >
                  {v === 30 ? '不限速' : `${v} MB/s`}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-3 rounded-md bg-surface-soft px-3 py-2 font-mono text-[11px] text-muted">
            aria2.changeGlobalOption {'{'} "max-overall-download-limit": "{limit === 0 ? '0' : `${limit}M`}" {'}'}
          </div>
        </Card>

        <Card className="col-span-1 min-w-0 overflow-hidden p-5 [@container_main_(min-width:760px)]:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="type-title-md whitespace-nowrap text-ink">aria2 引擎</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">
                {isTauri()
                  ? `aria2c ${downloadEngineState?.version ?? '—'} · RPC ${(downloadEngineState?.rpcUrl || aria2Config.rpcUrl).replace(/^https?:\/\//, '')} · ${downloadEngineState?.mode === 'external' ? '外部 RPC' : '本地回环'}`
                  : `aria2c 1.37.0 · RPC ${aria2Config.rpcUrl.replace(/^https?:\/\//, '')} · ${aria2Config.mode === 'external' ? '外部 RPC' : '本地回环'}`}
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[12px] text-accent-teal">
              <StatusDot color={engineDotColor} pulse={engineReady} /> {isTauri() ? (engineReady ? '运行中' : '未运行') : '运行中'}
            </span>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 [@container_main_(min-width:1050px)]:grid-cols-4">
            <StatCell label="最大并发" value={aria2Config.maxConcurrentDownloads} sub="个任务" />
            <StatCell label="单任务连接" value={aria2Config.maxConnections} sub="最大连接数" />
            <StatCell label="分片数" value={aria2Config.split} sub="单任务分片" />
            <StatCell label="DHT" value="开启" sub="BitTorrent 网络" />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-hairline-soft pt-3">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => bulkToggleAll('paused')}
            >
              <Pause className="h-3.5 w-3.5" /> 全部暂停
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => bulkToggleAll('downloading')}
            >
              <Play className="h-3.5 w-3.5" /> 全部继续
            </Button>
            <span className="ml-auto min-w-0 max-w-[380px] truncate font-mono text-[11px] text-muted-soft">
              aria2c --enable-rpc --rpc-port=6800 --max-concurrent-downloads=16
            </span>
          </div>
        </Card>
      </section>

      {/* New task modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建下载任务"
        description="链接 / 磁力与 .torrent 种子导入分两个标签页，也可直接粘贴 cURL 命令自动解析请求头"
        width={640}
        footer={
          createTab === 'torrent' ? (
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              关闭
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={() => setCreateOpen(false)}>
                取消
              </Button>
              <Button variant="primary" onClick={addTask}>
                <Plus className="h-4 w-4" />
                开始下载
              </Button>
            </>
          )
        }
      >
        <div className="space-y-4">
          <Tabs
            items={[
              { id: 'link', label: '链接 / 磁力' },
              { id: 'torrent', label: '导入种子（.torrent）' },
            ]}
            value={createTab}
            onChange={(id) => setCreateTab(id === 'torrent' ? 'torrent' : 'link')}
          />
          {createTab === 'link' ? (
            <>
          <div className="rounded-md border border-dashed border-hairline bg-surface-soft p-3.5">
            <Field
              label="粘贴 cURL 命令"
              htmlFor="downloader-curl-input"
              hint="从浏览器开发者工具「Copy as cURL」复制；支持行尾反斜杠或 PowerShell 反引号续行；只解析文本，不会执行命令。"
            >
              <Textarea
                id="downloader-curl-input"
                data-testid="curl-input"
                value={curlInput}
                onChange={(e) => {
                  setCurlInput(e.target.value)
                  setCurlError('')
                  setCurlPreview(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault()
                    handleParseCurl()
                  }
                }}
                placeholder={"curl 'https://example.com/file.zip' -H 'Referer: https://example.com/' -H 'User-Agent: Mozilla/5.0 ...'"}
                className="min-h-[86px] font-mono text-[12px] leading-[1.55]"
                spellCheck={false}
                aria-label="粘贴 cURL 命令"
              />
            </Field>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" data-testid="curl-parse-button" onClick={handleParseCurl}>
                <FileCode2 className="h-3.5 w-3.5" /> 解析 cURL
              </Button>
              <span className="text-[11.5px] text-muted-soft">自动回填 URL，并预览请求头</span>
            </div>
            {curlError && (
              <p role="alert" data-testid="curl-error" className="mt-2 rounded-md border border-error/40 bg-error/10 px-2.5 py-1.5 text-[12px] text-error">
                解析失败：{curlError}
              </p>
            )}
            {curlPreview && (
              <div data-testid="curl-preview" className="mt-3 rounded-md border border-hairline bg-canvas p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                    <Check className="h-3.5 w-3.5 text-success" /> 解析预览 · 已回填到任务参数
                  </span>
                  <Badge tone="teal" dot>cURL 已解析</Badge>
                </div>
                <dl className="mt-2 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12px] leading-[1.5]">
                  <dt className="text-muted">URL</dt>
                  <dd data-testid="curl-preview-url" className="break-all font-mono text-[11.5px] text-ink">{curlPreview.url}</dd>
                  <dt className="text-muted">Referer</dt>
                  <dd data-testid="curl-preview-referer" className={cn('break-all', curlPreview.referer ? 'text-ink' : 'text-muted-soft')}>{curlPreview.referer || '未提供'}</dd>
                  <dt className="text-muted">User-Agent</dt>
                  <dd data-testid="curl-preview-user-agent" className={cn('break-all', curlPreview.userAgent ? 'text-ink' : 'text-muted-soft')}>{curlPreview.userAgent || '未提供'}</dd>
                  <dt className="text-muted">Authorization</dt>
                  <dd data-testid="curl-preview-authorization" className={cn('break-all font-mono text-[11.5px]', curlPreview.authorization ? 'text-ink' : 'text-muted-soft')}>{curlPreview.authorization || '未提供'}</dd>
                  <dt className="text-muted">Cookie</dt>
                  <dd data-testid="curl-preview-cookie" className={cn('break-all font-mono text-[11.5px]', curlPreview.cookie ? 'text-ink' : 'text-muted-soft')}>{curlPreview.cookie || '未提供'}</dd>
                </dl>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-hairline-soft pt-2 text-[11.5px] text-muted">
                  <span>
                    请求方法：<span data-testid="curl-preview-method" className="font-mono text-ink">{curlPreview.method}</span>
                  </span>
                  {curlPreview.data !== undefined && (
                    <span>
                      请求体：<span data-testid="curl-preview-data" className="font-mono text-ink">{curlPreview.data.length} 字符</span>
                    </span>
                  )}
                </div>
                {Object.keys(curlPreview.headers).length > 0 && (
                  <div data-testid="curl-preview-headers" className="mt-2 border-t border-hairline-soft pt-2">
                    <div className="type-caption-upper text-muted">全部请求头（{Object.keys(curlPreview.headers).length}）</div>
                    <ul className="mt-1 space-y-0.5 font-mono text-[11px] leading-[1.55] text-muted">
                      {Object.entries(curlPreview.headers).map(([headerName, headerValue]) => (
                        <li key={headerName} className="break-all">
                          <span className="text-ink">{headerName}</span>: {headerValue}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
          <Field label="下载链接" hint="支持 HTTP / HTTPS / FTP / BitTorrent 种子与磁力链接" htmlFor="downloader-url-input">
            <Input
              id="downloader-url-input"
              data-testid="download-url-input"
              value={formUrl}
              onChange={(e) => setFormUrl(e.target.value)}
              placeholder="https://example.com/file.zip 或 magnet:?xt=urn:btih:…"
              autoFocus
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="保存目录">
              <Input value={formDir} onChange={(e) => setFormDir(e.target.value)} placeholder="D:\Downloads" />
            </Field>
            <Field label="文件名（可选）">
              <Input value={formName} onChange={(e) => setFormName(e.target.value)} placeholder="留空则从链接自动识别" />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="并发连接数">
              <Select value={formConns} onChange={(e) => setFormConns(e.target.value)}>
                <option value="4">4 并发</option>
                <option value="8">8 并发</option>
                <option value="16">16 并发（推荐）</option>
                <option value="32">32 并发</option>
              </Select>
            </Field>
            <Field label="限速">
              <Select defaultValue="unlimited">
                <option value="unlimited">不限速（跟随全局）</option>
                <option value="5">5 MB/s</option>
                <option value="10">10 MB/s</option>
              </Select>
            </Field>
          </div>
          <div className="rounded-md bg-surface-soft px-3 py-2.5 text-[12px] leading-[1.6] text-muted">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5" /> 下载完成后自动校验 SHA-256 · 分片断点续传开启
            </div>
            <div className="mt-1 flex items-center gap-1.5">
              <Clock3 className="h-3.5 w-3.5" /> 计划任务：空闲带宽时段 23:00 – 07:00 自动开始未完成任务
            </div>
          </div>
            </>
          ) : (
            <>
              <div
                data-testid="torrent-drop-zone"
                className="rounded-md border border-dashed border-hairline bg-surface-soft p-5 text-center"
              >
                <FileArchive className="mx-auto h-9 w-9 text-muted" strokeWidth={1.6} />
                <div className="mt-2 text-[14px] font-medium text-ink">选择或拖入 .torrent 种子文件</div>
                <div className="mt-1 text-[12px] leading-[1.6] text-muted">
                  支持一次多选，单个文件 ≤ 32 MB；也可以直接把种子文件拖到下载器页面任意位置。
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  className="mt-3"
                  data-testid="torrent-pick-button"
                  onClick={() => void pickTorrentFiles()}
                  disabled={torrentImporting}
                >
                  {torrentImporting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  {torrentImporting ? '导入中…' : '选择 .torrent 文件'}
                </Button>
              </div>
              <Field label="保存目录" hint="留空则使用设置里的 aria2 默认下载目录">
                <Input value={formDir} onChange={(e) => setFormDir(e.target.value)} placeholder="D:\Downloads" />
              </Field>
              {torrentResults.length > 0 && (
                <div data-testid="torrent-import-results" className="rounded-md border border-hairline bg-canvas p-3">
                  <div className="flex items-center justify-between">
                    <span className="type-caption-upper text-muted">导入结果（{torrentResults.length}）</span>
                    <Badge tone={torrentResults.every((result) => result.ok) ? 'success' : 'warning'} dot>
                      {torrentResults.filter((result) => result.ok).length} 成功 /{' '}
                      {torrentResults.filter((result) => !result.ok).length} 失败
                    </Badge>
                  </div>
                  <ul className="mt-2 space-y-2">
                    {torrentResults.map((result) => (
                      <li key={result.path} className="flex items-start gap-2 text-[12px]">
                        {result.ok ? (
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                        ) : (
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-error" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-ink">{result.name}</div>
                          <div className={cn('mt-0.5 break-all font-mono text-[11px]', result.ok ? 'text-muted' : 'text-error')}>
                            {result.message}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="rounded-md bg-surface-soft px-3 py-2.5 text-[12px] leading-[1.6] text-muted">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5" /> 种子文件只在本地读取，最多 32 MB，扩展名必须为 .torrent
                </div>
                <div className="mt-1 flex items-center gap-1.5">
                  <Link2 className="h-3.5 w-3.5" /> 拖拽时仅导入 .torrent，其他文件会被提示跳过
                </div>
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* Task detail drawer */}
      {active && (
        <Drawer
          open
          onClose={() => setActiveId(null)}
          title={active.name}
          subtitle={`任务 #${active.id} · 添加于 ${active.added} · ${active.protocol}`}
          width={520}
          footer={
            <>
              <Button
                variant="danger"
                size="sm"
                className="mr-auto"
                disabled={deletingIds.includes(active.id)}
                onClick={() => removeTask(active.id)}
              >
                {deletingIds.includes(active.id) ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                {deletingIds.includes(active.id) ? '删除中…' : '删除任务'}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void copyText(active.url, '已复制下载链接')}>
                <Copy className="h-3.5 w-3.5" />
                复制链接
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  if (active.status === 'completed' || active.status === 'error') openTaskFolder(active)
                  else toggleTask(active.id)
                }}
              >
                {active.status === 'downloading' ? (
                  <>
                    <Pause className="h-3.5 w-3.5" /> 暂停任务
                  </>
                ) : active.status === 'paused' ? (
                  <>
                    <Play className="h-3.5 w-3.5" /> 继续任务
                  </>
                ) : (
                  <>
                    <FolderOpen className="h-3.5 w-3.5" /> 打开文件夹
                  </>
                )}
              </Button>
            </>
          }
        >
          <div className="flex items-end justify-between gap-3">
            <div>
              <div className="type-caption-upper text-muted">传输进度</div>
              <div className="ut-tnum type-display-md text-ink">{Math.round(active.progress)}%</div>
            </div>
            <Badge tone={STATUS_META[active.status].tone} dot>
              {STATUS_META[active.status].label}
            </Badge>
          </div>
          <Progress
            value={active.progress}
            tone={
              active.status === 'completed'
                ? 'success'
                : active.status === 'paused'
                  ? 'warning'
                  : active.status === 'error'
                    ? 'error'
                    : 'primary'
            }
            height={8}
            className="mt-3"
          />
          <div className="mt-2 flex justify-between text-[12px] text-muted">
            <span className="ut-tnum">
              已下载 {fmtSize((active.sizeMB * active.progress) / 100)} / {active.size}
            </span>
            <span className="ut-tnum">剩余 {fmtSize(Math.max(0, active.sizeMB * (1 - active.progress / 100)))}</span>
          </div>
          {active.status === 'error' && active.errorMessage && (
            <div className="mt-3 rounded-md border border-error/40 bg-error/10 px-3 py-2 text-[12px] text-error">
              错误：{active.errorMessage}
            </div>
          )}

          <div className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 rounded-lg border border-hairline-soft bg-surface-soft p-4">
            <div>
              <div className="type-caption-upper text-muted">当前速度</div>
              <div className="ut-tnum mt-0.5 text-[15px] text-ink">
                {active.status === 'downloading' ? `${active.speed.toFixed(1)} MB/s` : '—'}
              </div>
            </div>
            <div>
              <div className="type-caption-upper text-muted">剩余时间</div>
              <div className="ut-tnum mt-0.5 text-[15px] text-ink">{formatEta(active)}</div>
            </div>
            <div>
              <div className="type-caption-upper text-muted">连接数</div>
              <div className="ut-tnum mt-0.5 text-[15px] text-ink">
                {active.connections} / {active.maxConnections}
              </div>
            </div>
            <div>
              <div className="type-caption-upper text-muted">分块</div>
              <div className="ut-tnum mt-0.5 text-[15px] text-ink">
                {active.pieces} 块 · {active.pieceSize}
              </div>
            </div>
          </div>

          <div className="mt-5">
            <div className="mb-2 flex items-end justify-between">
              <h3 className="type-title-sm text-ink">分块进度</h3>
              <span className="ut-tnum text-[12px] text-muted">
                {Math.round((active.progress / 100) * active.pieces)} / {active.pieces} 块已完成
              </span>
            </div>
            <div className="grid grid-cols-[repeat(40,minmax(0,1fr))] gap-[3px]">
              {Array.from({ length: 40 }).map((_, i) => (
                <span
                  key={i}
                  className={cn(
                    'h-2.5 rounded-[2px]',
                    i < Math.round((active.progress / 100) * 40) ? 'bg-primary' : 'bg-surface-cream-strong',
                  )}
                />
              ))}
            </div>
            <div className="mt-1.5 flex justify-between text-[11px] text-muted-soft">
              <span>块 0</span>
              <span>块 {active.pieces - 1}</span>
            </div>
          </div>

          <div className="mt-5">
            <h3 className="type-title-sm text-ink">保存路径</h3>
            <div className="mt-2 flex items-center gap-2 rounded-md border border-hairline-soft bg-canvas px-3 py-2">
              <span className="ut-codepath min-w-0 flex-1 text-ink">
                {active.dir}\{active.name}
              </span>
              <IconButton
                label="复制保存路径"
                onClick={() => void copyText(`${active.dir}\\${active.name}`, '已复制保存路径')}
              >
                <Copy className="h-3.5 w-3.5" />
              </IconButton>
            </div>
          </div>

          <div className="mt-5">
            <div className="flex items-center justify-between">
              <h3 className="type-title-sm text-ink">校验</h3>
              <Badge tone={active.status === 'completed' ? 'success' : 'outline'} dot={active.status === 'completed'}>
                {active.status === 'completed' ? 'SHA-256 一致' : '等待完成'}
              </Badge>
            </div>
            <div className="ut-codepath mt-2 rounded-md bg-surface-soft px-3 py-2 text-muted">{active.sha256}</div>
            <div className="mt-2 flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (active.status === 'completed') toast('校验通过：SHA-256 与源站一致', 'success')
                  else toast('任务尚未完成，将在下载完成后自动校验', 'info')
                }}
              >
                <ShieldCheck className="h-3.5 w-3.5" /> 立即校验
              </Button>
              <span className="text-[12px] text-muted-soft">下载完成后自动比对源站哈希</span>
            </div>
          </div>

          <div className="mt-5 border-t border-hairline-soft pt-4">
            <h3 className="type-title-sm text-ink">任务信息</h3>
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px]">
              <div className="flex justify-between gap-2">
                <dt className="text-muted">任务 ID</dt>
                <dd className="font-mono text-ink">#{active.id}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted">协议</dt>
                <dd className="text-ink">{active.protocol}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted">添加时间</dt>
                <dd className="font-mono text-ink">{active.added}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-muted">保存目录</dt>
                <dd className="truncate font-mono text-ink">{active.dir}</dd>
              </div>
            </dl>
            <p className="mt-2 truncate font-mono text-[11px] text-muted-soft" title={active.url}>
              {active.url}
            </p>
          </div>
        </Drawer>
      )}
    </>
  )
}
