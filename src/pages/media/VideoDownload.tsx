import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Calendar,
  Check,
  ChevronRight,
  Clapperboard,
  Clock3,
  Download,
  ExternalLink,
  Eye,
  Film,
  Info,
  Link2,
  LoaderCircle,
  MessageCircle,
  Pause,
  Play,
  RefreshCw,
  ScanSearch,
  Sparkles,
  Subtitles,
  ThumbsUp,
  Trash2,
  UserRound,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Input,
  PageHeader,
  Progress,
  SectionHeading,
  StatusDot,
  TerminalWindow,
  cn,
} from '../../components/ui'
import { useApp } from '../../lib/app-context'
import { EngineSettingsButton } from '../../components/EngineSettingsDrawer'
import {
  bridge,
  isTauri,
  type VideoDownloadRequest,
  type VideoEngineStatus,
  type VideoFormat,
  type VideoInfo,
  type VideoLogEvent,
  type VideoTask,
} from '../../lib/bridge'

/* --------------------------------------------------------------------------
   Data
   -------------------------------------------------------------------------- */

interface QualityOption {
  id: string
  label: string
  detail: string
  size: string
  sizeMB: number
  tag?: string
  /** yt-dlp 的 height（用于默认档位匹配）。 */
  height?: number
}

const QUALITIES: QualityOption[] = [
  { id: '2160p', label: '2160p', detail: '3840×2160 · H.265 · 60 fps · 最高画质', size: '1.24 GB', sizeMB: 1240, tag: '画质最佳' },
  { id: '1080p', label: '1080p', detail: '1920×1080 · H.264 · 60 fps · 均衡', size: '486 MB', sizeMB: 486, tag: '推荐' },
  { id: '720p', label: '720p', detail: '1280×720 · H.264 · 30 fps · 省流量', size: '218 MB', sizeMB: 218 },
  { id: 'audio', label: '仅音频', detail: 'm4a · AAC 192 kbps · 无画面', size: '48 MB', sizeMB: 48 },
]

const SUBTITLES = [
  { id: 'zh-auto', label: '中文（自动生成）', meta: 'zh-Hans · 1.2 MB' },
  { id: 'zh-manual', label: '中文（人工校对）', meta: 'zh-Hans · 1.1 MB' },
  { id: 'en', label: 'English', meta: 'en · 0.8 MB' },
]

const VIDEO_INFO = {
  id: 'BV1GJ411x7h7',
  title: '【4K】DeepSeek V4 技术报告精读：MLA 注意力、MoE 路由与长上下文',
  uploader: '科技小鲸鱼',
  followers: '32.4 万粉丝',
  duration: '18:42',
  views: '128.4 万',
  likes: '8.6 万',
  comments: '2,341',
  date: '2026-12-18',
  description: '从 MLA 注意力到 MoE 路由，一期视频讲透 DeepSeek V4 技术报告的三大核心设计，附完整推理成本测算。',
  tags: ['科技', '深度解析', '开源模型'],
}

type VideoResult = typeof VIDEO_INFO & {
  thumbnail?: string | null
  webpageUrl?: string | null
  /** Phase 2C-Hotfix2.1：实际 Cookie 策略（后端 `VideoInfo.cookieStrategy`）。 */
  cookieStrategy?: string | null
}

/** 后端 VideoInfo / VideoTask 已序列化 `cookieStrategy`，bridge 类型暂未覆盖时用交叉类型读取。 */
type VideoInfoWithCookieStrategy = VideoInfo & { cookieStrategy?: string | null }
type VideoTaskWithCookieStrategy = VideoTask & { cookieStrategy?: string | null }

const SAMPLE_LINKS = [
  { label: 'bilibili', url: 'https://www.bilibili.com/video/BV1GJ411x7h7' },
  { label: 'YouTube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
]

type QueueStatus = 'queued' | 'downloading' | 'processing' | 'paused' | 'completed' | 'failed' | 'cancelled'

interface QueueItem {
  id: string
  url?: string
  title: string
  quality: string
  format: string
  size: string
  sizeMB: number
  progress: number
  speed: number
  baseSpeed: number
  status: QueueStatus
  error?: string | null
  cookieStrategy?: string | null
}

const INITIAL_QUEUE: QueueItem[] = [
  {
    id: 'q-01',
    title: '【4K】DeepSeek V4 技术报告精读：MLA 注意力与 MoE 路由',
    quality: '1080p',
    format: 'MP4 · 1920×1080 · 60 fps',
    size: '486 MB',
    sizeMB: 486,
    progress: 42,
    speed: 2.8,
    baseSpeed: 2.8,
    status: 'downloading',
  },
  {
    id: 'q-02',
    title: '十分钟学会 Rust 所有权与借用',
    quality: '720p',
    format: 'MP4 · 1280×720 · 30 fps',
    size: '218 MB',
    sizeMB: 218,
    progress: 100,
    speed: 0,
    baseSpeed: 2.2,
    status: 'completed',
  },
  {
    id: 'q-03',
    title: '深夜食堂 · 第 10 季 第 01 集',
    quality: '1080p',
    format: 'MP4 · 1920×1080 · 30 fps',
    size: '312 MB',
    sizeMB: 312,
    progress: 34,
    speed: 0,
    baseSpeed: 2.4,
    status: 'paused',
  },
]

const QUEUE_META: Record<QueueStatus, { label: string; tone: 'teal' | 'success' | 'warning' | 'neutral' | 'error' }> = {
  queued: { label: '排队中', tone: 'neutral' },
  downloading: { label: '下载中', tone: 'teal' },
  processing: { label: '处理中', tone: 'teal' },
  paused: { label: '已暂停', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
  failed: { label: '失败', tone: 'error' },
  cancelled: { label: '已取消', tone: 'neutral' },
}

interface LogLine {
  id: number
  t: string
  level: 'INFO' | 'DEBUG' | 'WARN' | 'OK' | 'ERROR'
  text: string
}

const INITIAL_LOGS: LogLine[] = [
  { id: 1, t: '16:30:04', level: 'INFO', text: 'yt-dlp 2026.11.18 · Python 3.12.8 · ffmpeg n7.1 · Windows 11' },
  { id: 2, t: '16:30:04', level: 'DEBUG', text: '$ yt-dlp --version' },
  { id: 3, t: '16:30:04', level: 'INFO', text: 'yt-dlp 2026.11.18' },
  { id: 4, t: '16:30:05', level: 'INFO', text: '配置文件：D:\\Tools\\useful-tool\\config\\yt-dlp.conf' },
  { id: 5, t: '16:30:05', level: 'INFO', text: '已加载解析器：bilibili, youtube, douyin, weibo, vimeo, xiaohongshu' },
  { id: 6, t: '16:30:05', level: 'WARN', text: '未检测到 aria2c 外部下载器，使用内置 HTTP 下载器' },
  { id: 7, t: '16:30:05', level: 'OK', text: '就绪 · 等待视频链接' },
]

function nowStamp(): string {
  const d = new Date()
  return d.toTimeString().slice(0, 8)
}

/* --------------------------------------------------------------------------
   Phase 2B — bridge 类型 → 页面演示类型的适配（只在 isTauri 分支使用）
   -------------------------------------------------------------------------- */

function errorText(err: unknown): string {
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  try {
    return JSON.stringify(err)
  } catch {
    return String(err)
  }
}

/** 后端 Cookie 数据库锁库错误统一码（见 video.rs E_COOKIE_DB_LOCKED）。 */
function isCookieDbLockedError(message: string | null | undefined): boolean {
  return Boolean(message && message.includes('E_COOKIE_DB_LOCKED'))
}

const COOKIE_DB_LOCKED_HELP =
  '浏览器正在运行时会锁定 Cookie 数据库，yt-dlp 无法复制读取。可以关闭浏览器后重试，或改用 cookies.txt；也可以直接清空 Cookie 配置，用「无 Cookie」模式继续。'

function fmtCountValue(n?: number | null): string {
  if (n === null || n === undefined) return '—'
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1)} 亿`
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)} 万`
  return n.toLocaleString('en-US')
}

function fmtDurationText(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '—'
  const total = Math.round(sec)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

function fmtBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '未知'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

function adaptVideoInfo(v: VideoInfoWithCookieStrategy): VideoResult {
  return {
    id: v.id,
    title: v.title,
    uploader: v.uploader ?? '',
    followers: v.channelFollowerCount != null ? `${fmtCountValue(v.channelFollowerCount)}粉丝` : '',
    duration: v.durationString?.trim() || fmtDurationText(v.durationSec),
    views: fmtCountValue(v.viewCount),
    likes: fmtCountValue(v.likeCount),
    comments: fmtCountValue(v.commentCount),
    date: v.uploadDate ?? '',
    description: v.description ?? '',
    tags: v.tags ?? [],
    thumbnail: v.thumbnail ?? null,
    webpageUrl: v.webpageUrl ?? null,
    cookieStrategy: v.cookieStrategy ?? null,
  }
}

/** 把 yt-dlp 的 VideoFormat[] 压成清晰度单选列表：每个高度只留码率最高的一条，最后补「仅音频」。 */
function buildQualityOptions(info: VideoInfo): QualityOption[] {
  const sorted = info.formats
    .filter((f) => f.hasVideo)
    .slice()
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.tbr ?? 0) - (a.tbr ?? 0))
  const byHeight = new Map<string, VideoFormat>()
  for (const f of sorted) {
    const key = f.height && f.height > 0 ? `h:${f.height}` : `id:${f.formatId}`
    if (!byHeight.has(key)) byHeight.set(key, f)
  }
  const out: QualityOption[] = Array.from(byHeight.values()).map((f) => {
    const bytes = f.filesize ?? f.filesizeApprox ?? 0
    const label = (f.qualityLabel?.trim() || f.resolution?.trim() || (f.height ? `${f.height}p` : f.formatId)).trim()
    const bits = [
      f.resolution?.trim() || (f.width && f.height ? `${f.width}×${f.height}` : ''),
      f.vcodec && f.vcodec !== 'none' ? f.vcodec : '',
      f.fps ? `${Math.round(f.fps)} fps` : '',
      f.ext ? f.ext.toUpperCase() : '',
    ].filter(Boolean)
    return {
      id: f.formatId,
      label: label || f.formatId,
      detail: bits.join(' · ') || f.formatId,
      size: fmtBytes(bytes),
      sizeMB: Math.round((bytes / 1048576) * 10) / 10,
      height: f.height ?? undefined,
    }
  })
  const audio = info.formats
    .filter((f) => f.hasAudio && !f.hasVideo)
    .slice()
    .sort((a, b) => (b.tbr ?? 0) - (a.tbr ?? 0))[0]
  const audioBytes = (audio?.filesize ?? audio?.filesizeApprox ?? 0) || 0
  out.push({
    id: 'audio',
    label: '仅音频',
    detail: audio
      ? `${audio.ext ? audio.ext.toUpperCase() : 'M4A'} · ${audio.acodec && audio.acodec !== 'none' ? audio.acodec : '音频'}${audio.tbr ? ` · ${Math.round(audio.tbr)} kbps` : ''} · 无画面`
      : '仅提取音频 · 无画面',
    size: fmtBytes(audioBytes),
    sizeMB: Math.round((audioBytes / 1048576) * 10) / 10,
    height: 0,
  })
  return out
}

interface SubtitleOption {
  id: string
  label: string
  meta: string
  lang?: string
}

function buildSubtitleOptions(info: VideoInfo): SubtitleOption[] {
  const out: SubtitleOption[] = []
  const seen = new Set<string>()
  for (const s of info.subtitles) {
    const key = `${s.lang}|${s.isAuto ? 'auto' : 'manual'}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      id: key,
      label: s.name || s.lang,
      meta: `${s.lang}${s.ext ? ` · ${s.ext.toUpperCase()}` : ''}${s.isAuto ? ' · 自动' : ''}`,
      lang: s.lang,
    })
  }
  return out
}

function mapVideoTask(task: VideoTaskWithCookieStrategy): QueueItem {
  const totalBytes = task.progress.totalBytes || task.fileSize || 0
  const quality = task.formatSummary?.split(' · ')[0]?.trim() || '—'
  return {
    id: task.id,
    url: task.url,
    title: task.title || task.url,
    quality,
    format: task.formatSummary || '—',
    size: totalBytes > 0 ? fmtBytes(totalBytes) : '—',
    sizeMB: Math.round((totalBytes / 1048576) * 10) / 10,
    progress: Number.isFinite(task.progress.percent) ? task.progress.percent : 0,
    speed: (task.progress.downloadSpeedBps ?? 0) / 1048576,
    baseSpeed: 0,
    status: task.status as QueueStatus,
    error: task.error ?? null,
    cookieStrategy: task.cookieStrategy ?? null,
  }
}

function normalizeLogLevel(level: string): LogLine['level'] {
  const up = (level || '').toUpperCase()
  if (up === 'ERROR' || up === 'WARN' || up === 'WARNING' || up === 'DEBUG' || up === 'OK') {
    return up === 'WARNING' ? 'WARN' : up
  }
  return 'INFO'
}

/** 终端已用独立列显示 [ERROR]，正文若再带 "ERROR:" 前缀会重复，去掉一层。 */
function logBodyText(level: LogLine['level'], text: string): string {
  return level === 'ERROR' ? text.replace(/^\[?ERROR\]?\s*:?\s*/i, '') : text
}

function upsertQueueItem(prev: QueueItem[], task: VideoTask): QueueItem[] {
  const mapped = mapVideoTask(task)
  const index = prev.findIndex((it) => it.id === mapped.id)
  if (index === -1) return [mapped, ...prev]
  const next = prev.slice()
  next[index] = mapped
  return next
}

function pickDefaultQuality(options: QualityOption[]): QualityOption | undefined {
  return (
    options.find((q) => q.height === 1080) ??
    options.find((q) => /1080/i.test(q.label)) ??
    options.find((q) => q.id !== 'audio') ??
    options[0]
  )
}

/* --------------------------------------------------------------------------
   Small local controls
   -------------------------------------------------------------------------- */

function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation()
        onChange()
      }}
      className={cn(
        'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
        checked ? 'border-primary bg-primary text-on-primary' : 'border-hairline bg-canvas text-transparent hover:border-primary',
      )}
    >
      <Check className="h-3 w-3" strokeWidth={3} />
    </button>
  )
}

function IconButton({
  label,
  onClick,
  children,
  danger = false,
}: {
  label: string
  onClick: () => void
  children: ReactNode
  danger?: boolean
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-cream-strong',
        danger ? 'hover:text-error' : 'hover:text-ink',
      )}
    >
      {children}
    </button>
  )
}

function Step({ n, title, desc }: { n: number; title: string; desc: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-card text-[12px] font-medium text-ink">{n}</span>
      <span>
        <span className="block text-[13px] text-ink">{title}</span>
        <span className="block text-[11.5px] text-muted-soft">{desc}</span>
      </span>
    </div>
  )
}

/* --------------------------------------------------------------------------
   Page
   -------------------------------------------------------------------------- */

export function VideoDownload() {
  const { toast, navigate, config, updateConfig } = useApp()
  const tauri = isTauri()
  const [url, setUrl] = useState('')
  const [parsing, setParsing] = useState(false)
  const [result, setResult] = useState<VideoResult | null>(null)
  const [qualityId, setQualityId] = useState('1080p')
  const [qualities, setQualities] = useState<QualityOption[]>(QUALITIES)
  const [subtitleOptions, setSubtitleOptions] = useState<SubtitleOption[]>(SUBTITLES)
  const [subs, setSubs] = useState<string[]>([])
  const [extras, setExtras] = useState({ danmaku: true, cover: false, nfo: true })
  const [queue, setQueue] = useState<QueueItem[]>(() => (isTauri() ? [] : INITIAL_QUEUE))
  const [logs, setLogs] = useState<LogLine[]>(() => (isTauri() ? [] : INITIAL_LOGS))
  const [lastAdded, setLastAdded] = useState<string | null>(null)
  const [rawInfo, setRawInfo] = useState<VideoInfoWithCookieStrategy | null>(null)
  const [parseError, setParseError] = useState<string | null>(null)
  const [engine, setEngine] = useState<VideoEngineStatus | null>(null)
  const [engineError, setEngineError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [cookieRetrying, setCookieRetrying] = useState(false)

  const parseTimer = useRef<number | null>(null)
  const logSeq = useRef(isTauri() ? 0 : INITIAL_LOGS.length)
  const queueSeq = useRef(0)
  const requestByTaskId = useRef(new Map<string, VideoDownloadRequest>())

  useEffect(() => {
    return () => {
      if (parseTimer.current !== null) window.clearTimeout(parseTimer.current)
    }
  }, [])

  // Simulated yt-dlp download progress for queue items.
  useEffect(() => {
    if (isTauri()) return
    const timer = window.setInterval(() => {
      setQueue((prev) =>
        prev.map((it) => {
          if (it.status !== 'downloading') return it
          const next = Math.min(100, it.progress + Math.max(1.2, (it.speed / it.sizeMB) * 100 * 1.8))
          if (next >= 100) return { ...it, progress: 100, status: 'completed', speed: 0 }
          return { ...it, progress: next }
        }),
      )
    }, 1400)
    return () => window.clearInterval(timer)
  }, [])

  // Phase 2B — Tauri 真引擎挂载：状态 + 队列 + 事件订阅（卸载时全部退订）。
  useEffect(() => {
    if (!isTauri()) return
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
      bridge.video.onTask((task) => {
        if (!cancelled) setQueue((prev) => upsertQueueItem(prev, task))
      }),
    )
    register(
      bridge.video.onQueue((tasks) => {
        if (!cancelled) setQueue(tasks.map(mapVideoTask))
      }),
    )
    register(
      bridge.video.onLog((event: VideoLogEvent) => {
        if (cancelled) return
        if (event.line.includes('字幕被限流') && event.line.includes('429')) {
          toast('字幕被限流 (429) 已自动跳过，继续下载视频', 'warning')
        }
        if (event.line.includes('封面保存失败')) {
          toast('封面保存失败，已保留视频本体', 'warning')
        }
        setLogs((prev) => {
          const nextLevel = normalizeLogLevel(event.level)
          const last = prev[prev.length - 1]
          if (last && last.level === nextLevel && last.text === event.line) return prev
          const item: LogLine = {
            id: ++logSeq.current,
            t: new Date(event.timestampMs).toTimeString().slice(0, 8),
            level: nextLevel,
            text: event.line,
          }
          return [...prev.slice(-399), item]
        })
      }),
    )

    void (async () => {
      try {
        const status = await bridge.video.engineStatus()
        if (!cancelled) setEngine(status)
      } catch (err) {
        if (!cancelled) setEngineError(errorText(err))
      }
      try {
        const tasks = await bridge.video.getQueue()
        if (!cancelled) setQueue(tasks.map(mapVideoTask))
      } catch {
        /* 队列暂不可用 */
      }
    })()

    const poll = window.setInterval(() => {
      void bridge.video
        .getQueue()
        .then((tasks) => {
          if (!cancelled) setQueue(tasks.map(mapVideoTask))
        })
        .catch(() => undefined)
    }, 2500)

    return () => {
      cancelled = true
      window.clearInterval(poll)
      for (const off of unsubs) off()
    }
  }, [toast])

  const pushLogs = (items: Array<{ level: LogLine['level']; text: string }>) => {
    const t = nowStamp()
    setLogs((prev) => [...prev, ...items.map((item) => ({ id: ++logSeq.current, t, ...item }))])
  }

  const parseUrlValue = (rawUrl: string) => {
    const trimmed = rawUrl.trim()
    if (!trimmed) {
      toast('先粘贴一个视频链接，再点解析', 'warning')
      return
    }
    if (!/^https?:\/\//i.test(trimmed)) {
      toast('请输入以 http:// 或 https:// 开头的视频链接', 'warning')
      return
    }
    if (tauri) {
      setParsing(true)
      setResult(null)
      setRawInfo(null)
      setLastAdded(null)
      setParseError(null)
      void (async () => {
        try {
          const info = await bridge.video.parseUrl(trimmed)
          const options = buildQualityOptions(info)
          const recommended = pickDefaultQuality(options)
          setQualities(options.map((q) => (q.id === recommended?.id ? { ...q, tag: '推荐' } : q)))
          setQualityId(recommended?.id ?? '')
          setSubtitleOptions(buildSubtitleOptions(info))
          setSubs([])
          setResult(adaptVideoInfo(info))
          setRawInfo(info)
          toast(`解析完成：找到 ${info.formats.length} 个可用格式、${info.subtitles.length} 条字幕`, 'success')
        } catch (err) {
          const message = errorText(err)
          setParseError(message)
          toast(`解析失败：${message}`, 'error')
        } finally {
          setParsing(false)
        }
      })()
      return
    }
    if (parseTimer.current !== null) window.clearTimeout(parseTimer.current)
    setParsing(true)
    setResult(null)
    setLastAdded(null)
    setQualities(QUALITIES)
    setSubtitleOptions(SUBTITLES)
    setSubs([])
    pushLogs([
      { level: 'DEBUG', text: `$ yt-dlp -F --no-warnings "${trimmed}"` },
      { level: 'INFO', text: `[bilibili] Extracting URL: ${trimmed}` },
      { level: 'INFO', text: `[bilibili] ${VIDEO_INFO.id}: Downloading webpage` },
    ])
    parseTimer.current = window.setTimeout(() => {
      setParsing(false)
      setResult(VIDEO_INFO)
      setQualityId('1080p')
      pushLogs([
        { level: 'INFO', text: `[bilibili] ${VIDEO_INFO.id}: Downloading API JSON` },
        { level: 'INFO', text: '[info] Available formats: 6 · 2160p / 1080p / 720p / audio only' },
        { level: 'OK', text: '解析完成 · 0.8 s · 3 条字幕轨道 · 128.4 万播放' },
      ])
      toast('解析完成：找到 6 个可用格式、3 条字幕', 'success')
    }, 800)
  }

  const handleParse = () => parseUrlValue(url)

  const toggleSub = (id: string) => {
    setSubs((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const toggleExtra = (key: keyof typeof extras) => {
    setExtras((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const chosen = qualities.find((q) => q.id === qualityId) ?? qualities[0] ?? QUALITIES[1]

  const addToQueue = () => {
    if (!result) return
    if (tauri) {
      if (!rawInfo || adding) return
      const option = chosen
      const audioOnly = option.id === 'audio'
      const subtitleLangs = subs
        .map((id) => subtitleOptions.find((s) => s.id === id)?.lang)
        .filter((lang): lang is string => Boolean(lang))
      const request: VideoDownloadRequest = {
        url: rawInfo.webpageUrl || url.trim(),
        title: rawInfo.title,
        thumbnail: rawInfo.thumbnail ?? null,
        formatId: audioOnly ? null : option.id,
        quality: audioOnly ? 'audio' : option.height ? `${option.height}p` : option.label,
        audioOnly,
        container: 'mp4',
        embedSubs: subs.length > 0,
        embedThumbnail: extras.cover,
        embedMetadata: extras.nfo,
        subtitleLangs,
        outputDir: config.moduleDirs.ytdlpDownload?.trim() || null,
      }
      setAdding(true)
      void (async () => {
        try {
          const task = await bridge.video.enqueueDownload(request)
          requestByTaskId.current.set(task.id, request)
          setLastAdded(task.id)
          const tasks = await bridge.video.getQueue()
          setQueue(tasks.map(mapVideoTask))
          toast(`已加入下载队列：${option.label} · ${option.size}`, 'success')
        } catch (err) {
          toast(`加入队列失败：${errorText(err)}`, 'error')
        } finally {
          setAdding(false)
        }
      })()
      return
    }
    const newItem: QueueItem = {
      id: `q-${++queueSeq.current}-${Date.now().toString(36).slice(-3)}`,
      title: result.title,
      quality: chosen.label,
      format: chosen.id === 'audio' ? 'M4A · AAC 192 kbps' : `MP4 · ${chosen.detail.split(' · ').slice(0, 3).join(' · ')}`,
      size: chosen.size,
      sizeMB: chosen.sizeMB,
      progress: 0,
      speed: chosen.id === 'audio' ? 0.8 : 2.4,
      baseSpeed: chosen.id === 'audio' ? 0.8 : 2.4,
      status: 'downloading',
    }
    setQueue((prev) => [newItem, ...prev])
    setLastAdded(newItem.id)
    pushLogs([
      {
        level: 'DEBUG',
        text: `$ yt-dlp -f "bv*[height<=1080]+ba/b" --write-subs --sub-langs "${subs.join(',') || 'none'}" "${url.trim()}"`,
      },
      { level: 'INFO', text: `[download] Destination: D:\\Videos\\${result.id} [${chosen.label}].${chosen.id === 'audio' ? 'm4a' : 'mp4'}` },
      { level: 'INFO', text: `[download] 0.0% of ${chosen.size} at ${newItem.speed.toFixed(1)} MB/s ETA 00:03:22` },
      { level: 'OK', text: `已加入下载队列 · ${chosen.label} · ${chosen.size} · ${subs.length} 条字幕` },
    ])
    toast(`已加入下载队列：${chosen.label} · ${chosen.size}`, 'success')
  }

  /** 关闭 Cookie（cookieMode=none 并清空旧字段）并立即持久化，保证重试读到新配置。 */
  const saveCookiesDisabled = async () => {
    const nextConfig = {
      ...config,
      engineSettings: {
        ...config.engineSettings,
        ytdlp: {
          ...config.engineSettings.ytdlp,
          cookieMode: 'none' as const,
          cookiesFromBrowser: 'none' as const,
          cookiesFile: '',
        },
      },
    }
    updateConfig(nextConfig)
    if (tauri) {
      try {
        await bridge.app.setConfig(nextConfig)
      } catch (err) {
        toast(`保存 Cookie 设置失败：${errorText(err)}`, 'warning')
      }
    }
  }

  const retryWithoutCookies = () => {
    if (cookieRetrying) return
    setCookieRetrying(true)
    void (async () => {
      try {
        await saveCookiesDisabled()
        if (parseError && isCookieDbLockedError(parseError)) {
          setParseError(null)
          parseUrlValue(url)
          toast('已清空 Cookie 配置，正在以无 Cookie 模式重新解析', 'info')
          return
        }
        const failed = queue.find(
          (item) => item.status === 'failed' && isCookieDbLockedError(item.error),
        )
        if (!failed) {
          toast('已清空 Cookie 配置，请重新解析链接或加入下载队列', 'info')
          return
        }
        const request = requestByTaskId.current.get(failed.id)
        if (request) {
          const task = await bridge.video.enqueueDownload(request)
          requestByTaskId.current.set(task.id, request)
          setLastAdded(task.id)
          setQueue((await bridge.video.getQueue()).map(mapVideoTask))
          toast('已用无 Cookie 模式重新加入下载队列', 'success')
          return
        }
        if (failed.url) {
          setParseError(null)
          parseUrlValue(failed.url)
          toast('已清空 Cookie 配置，正在重新解析该链接', 'info')
        } else {
          toast('已清空 Cookie 配置，请重新解析链接后加入下载队列', 'info')
        }
      } catch (err) {
        toast(`无 Cookie 重试失败：${errorText(err)}`, 'error')
      } finally {
        setCookieRetrying(false)
      }
    })()
  }

  const toggleQueue = (id: string) => {
    const target = queue.find((it) => it.id === id)
    if (!target) return
    if (tauri) {
      if (target.status !== 'queued' && target.status !== 'downloading' && target.status !== 'processing') return
      void (async () => {
        try {
          const changed = await bridge.video.cancel(id)
          if (changed) toast(`已取消：${target.title}`, 'info')
          setQueue((await bridge.video.getQueue()).map(mapVideoTask))
        } catch (err) {
          toast(`取消失败：${errorText(err)}`, 'error')
        }
      })()
      return
    }
    if (target.status === 'completed' || target.status === 'queued') return
    const pausing = target.status === 'downloading'
    setQueue((prev) =>
      prev.map((it) =>
        it.id === id ? { ...it, status: pausing ? 'paused' : 'downloading', speed: pausing ? 0 : it.baseSpeed } : it,
      ),
    )
    toast(pausing ? `已暂停：${target.title}` : `已继续：${target.title}`, 'info')
  }

  const removeQueue = (id: string) => {
    if (tauri) {
      void (async () => {
        try {
          await bridge.video.removeTask(id)
          requestByTaskId.current.delete(id)
          setQueue((await bridge.video.getQueue()).map(mapVideoTask))
          if (lastAdded === id) setLastAdded(null)
          toast('已从队列移除该任务', 'info')
        } catch (err) {
          toast(`移除失败：${errorText(err)}`, 'error')
        }
      })()
      return
    }
    requestByTaskId.current.delete(id)
    setQueue((prev) => prev.filter((it) => it.id !== id))
    if (lastAdded === id) setLastAdded(null)
    toast('已从队列移除该任务', 'info')
  }

  const clearFinished = () => {
    if (tauri) {
      void (async () => {
        try {
          const count = await bridge.video.clearFinished()
          setQueue((await bridge.video.getQueue()).map(mapVideoTask))
          toast(`已清除 ${count} 个已完成的任务`, 'info')
        } catch (err) {
          toast(`清除失败：${errorText(err)}`, 'error')
        }
      })()
      return
    }
    setQueue((prev) => prev.filter((it) => it.status !== 'completed'))
    toast('已清除已完成的任务', 'info')
  }

  const openOriginal = () => {
    const href = result?.webpageUrl || url.trim()
    if (tauri && href) {
      window.open(href, '_blank', 'noopener,noreferrer')
      toast('已在浏览器打开原视频', 'info')
      return
    }
    toast('已在浏览器打开原视频（原型演示）', 'info')
  }

  const engineLabel = tauri
    ? engine
      ? engine.available
        ? `yt-dlp ${engine.version ?? '未知版本'} · 已就绪`
        : 'yt-dlp · 未就绪'
      : engineError
        ? 'yt-dlp · 状态未知'
        : 'yt-dlp · 检测中…'
    : 'yt-dlp 2026.11.18 · 已就绪'
  const engineDot = tauri && (!engine || !engine.available) ? 'warning' : 'teal'

  const activeQueue = queue.filter((it) => it.status === 'downloading' || it.status === 'processing').length
  const doneQueue = queue.filter((it) => it.status === 'completed').length
  const parseCookieError = isCookieDbLockedError(parseError)
  const cookieFailedTask = queue.find(
    (it) => it.status === 'failed' && isCookieDbLockedError(it.error),
  )

  return (
    <>
      <PageHeader
        eyebrow="传输与媒体 · WEB VIDEO"
        title="网页视频"
        description="粘贴视频链接，yt-dlp 负责解析。支持清晰度选择、音视频分离提取与字幕下载，挑好即可加入批量队列。"
        status={
          <span
            data-testid="video-engine-state"
            data-state={tauri ? (engine?.available ? 'ready' : engine ? 'unavailable' : 'loading') : 'demo'}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-pill border border-hairline px-3 py-1.5 text-[12px] text-muted"
          >
            <StatusDot color={engineDot} pulse={engineDot === 'teal'} /> {engineLabel}
          </span>
        }
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() =>
                toast(
                  tauri
                    ? `已检查更新：yt-dlp ${engine?.version ?? '当前版本'} 已是最新版本`
                    : '已检查更新：yt-dlp 2026.11.18 是最新版本',
                  'info',
                )
              }
            >
              <RefreshCw className="h-4 w-4" />
              检查更新
            </Button>
            <EngineSettingsButton engine="ytdlp" />
          </>
        }
      />

      {/* URL input */}
      <Card className="min-w-0 overflow-hidden p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="video-url" className="type-caption-upper text-muted">
            视频链接
          </label>
          <span className="text-[12px] text-muted-soft">支持 bilibili · YouTube · 抖音 · 微博 · Vimeo · 小红书</span>
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input
              id="video-url"
              data-testid="video-url-input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleParse()
              }}
              placeholder="https://www.bilibili.com/video/BV1GJ411x7h7"
              className="h-11 pl-9 text-[15px]"
              aria-label="视频链接"
            />
          </div>
          <Button className="shrink-0" variant="primary" size="lg" onClick={handleParse} disabled={parsing} data-testid="video-parse-button">
            {parsing ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
            {parsing ? '解析中…' : '解析链接'}
          </Button>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-muted">
          <span>示例链接：</span>
          {SAMPLE_LINKS.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => setUrl(s.url)}
              className="rounded-md bg-surface-soft px-2 py-0.5 text-[12px] text-body transition-colors hover:bg-surface-cream-strong"
            >
              {s.label}
            </button>
          ))}
          <span className="ml-auto flex items-center gap-1 text-muted-soft">
            <Info className="h-3.5 w-3.5" /> 解析只读取公开页面，不会下载视频
          </span>
        </div>
        {tauri && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
            <span
              data-testid="video-parse-status"
              data-state={parsing ? 'parsing' : parseError ? 'error' : result ? 'success' : 'idle'}
              className={parseError ? 'text-error' : result ? 'text-success' : 'text-muted'}
            >
              {parsing ? '正在解析链接…' : parseError ? '解析失败' : result ? '解析成功' : '等待解析'}
            </span>
            {engineError && <span className="text-error">引擎状态读取失败：{engineError}</span>}
          </div>
        )}
      </Card>

      {/* Phase 2B — 真实引擎缺失 / 插件禁用时的提示（浏览器演示态不渲染） */}
      {tauri && engine && !engine.available && (
        <Card className="mt-4 min-w-0 overflow-hidden border-warning/40 bg-warning/10 p-4" data-testid="video-engine-missing">
          <div className="flex flex-wrap items-start gap-3">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-ink">yt-dlp 引擎不可用</div>
              <div className="mt-0.5 text-[12.5px] text-muted">{engine.message || '未检测到可用的 yt-dlp 组件'}</div>
              <div className="mt-1 text-[11.5px] text-muted-soft">
                插件状态：{engine.pluginEnabled ? '已启用' : '已禁用'} · FFmpeg：{engine.ffmpegAvailable ? '已安装' : '未安装'}
              </div>
            </div>
            <Button className="shrink-0" variant="secondary" size="sm" onClick={() => navigate('components')}>
              前往组件管理
            </Button>
          </div>
        </Card>
      )}

      {tauri && !parsing && (parseCookieError || cookieFailedTask) && (
        <Card className="mt-4 min-w-0 overflow-hidden border-error/40 bg-error/10 p-4" data-testid="video-cookie-error">
          <div className="flex flex-wrap items-start gap-3">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-error" />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-error">Cookie 数据库被占用</div>
              <div className="mt-1 text-[12.5px] leading-[1.6] text-muted">{COOKIE_DB_LOCKED_HELP}</div>
              {cookieFailedTask && (
                <div className="mt-1 truncate text-[11.5px] text-muted-soft">失败任务：{cookieFailedTask.title}</div>
              )}
            </div>
            <Button
              className="shrink-0"
              variant="primary"
              size="sm"
              onClick={retryWithoutCookies}
              disabled={cookieRetrying}
              data-testid="video-cookie-retry"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', cookieRetrying && 'animate-spin')} />
              {cookieRetrying ? '重试中…' : '无 Cookie 重试'}
            </Button>
          </div>
        </Card>
      )}

      {tauri && parseError && !parsing && !parseCookieError && (
        <Card className="mt-4 min-w-0 overflow-hidden border-error/40 p-4" data-testid="video-parse-error">
          <div className="text-[13px] font-medium text-error">解析失败</div>
          <div className="mt-1 whitespace-pre-wrap break-all text-[12.5px] text-muted">{parseError}</div>
        </Card>
      )}

      {/* Loading state */}
      {parsing && (
        <Card className="mt-4 flex min-w-0 items-center gap-4 overflow-hidden border-dashed px-5 py-5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-card">
            <LoaderCircle className="h-5 w-5 animate-spin text-primary" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="type-title-sm text-ink">正在解析链接…</div>
            <div className="mt-0.5 text-[12.5px] text-muted">yt-dlp 正在读取视频页面与可用格式（约 0.8 秒）</div>
            <div className="mt-2.5 h-1 overflow-hidden rounded-pill bg-surface-cream-strong">
              <div className="ut-indeterminate h-full w-1/3 rounded-pill bg-primary" />
            </div>
          </div>
          <span className="shrink-0 font-mono text-[11px] text-muted-soft">yt-dlp --dump-json</span>
        </Card>
      )}

      {/* Empty guide before the first parse */}
      {!parsing && !result && (
        <Card className="mt-4 min-w-0 overflow-hidden border-dashed p-6">
          <div className="flex items-start gap-4">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
              <Clapperboard className="h-5 w-5" strokeWidth={1.7} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="type-title-md text-ink">还没有解析结果</h2>
              <p className="mt-1 text-[13px] text-muted">
                把视频链接粘到上面，点「解析链接」；yt-dlp 会列出清晰度、字幕与体积，选好再放进下载队列。
              </p>
              <div className="mt-4 grid grid-cols-1 gap-3 [@container_main_(min-width:680px)]:grid-cols-3">
                <Step n={1} title="粘贴链接" desc="bilibili / YouTube…" />
                <Step n={2} title="解析 0.8 秒" desc="列出清晰度与字幕轨道" />
                <Step n={3} title="加入下载队列" desc="yt-dlp 在后台逐段下载" />
              </div>
            </div>
            <span className="hidden shrink-0 items-center gap-1 text-[12px] text-muted-soft [@container_main_(min-width:1100px)]:flex">
              <Sparkles className="h-3.5 w-3.5" /> 纯本地解析
            </span>
          </div>
        </Card>
      )}

      {/* Parsed video result */}
      {result && (
        <>
          <Card className="mt-4 min-w-0 overflow-hidden p-5">
            <div className="flex flex-col gap-4 [@container_main_(min-width:900px)]:flex-row [@container_main_(min-width:900px)]:gap-5">
              <div
                className="relative h-[176px] w-full max-w-[312px] shrink-0 overflow-hidden rounded-md bg-surface-dark text-on-dark"
                style={{ backgroundImage: 'linear-gradient(135deg, var(--ut-surface-dark) 0%, var(--ut-surface-dark-elevated) 55%, var(--ut-primary) 150%)' }}
                aria-label="视频缩略图占位"
              >
                <div className="absolute left-3 top-3 flex gap-1.5">
                  <span className="rounded bg-on-dark/15 px-1.5 py-0.5 font-mono text-[10px] text-on-dark">4K · HDR</span>
                  <span className="rounded bg-on-dark/15 px-1.5 py-0.5 font-mono text-[10px] text-on-dark">60 fps</span>
                </div>
                <div className="absolute inset-0 flex items-center justify-center">
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-on-dark/20 text-on-dark">
                    <Play className="ml-0.5 h-5 w-5" />
                  </span>
                </div>
                <div className="absolute bottom-3 left-3 font-mono text-[11px] text-on-dark-soft">bilibili · BV1GJ411x7h7</div>
                <span className="absolute bottom-3 right-3 rounded bg-surface-dark/80 px-1.5 py-0.5 font-mono text-[11px] text-on-dark">
                  {result.duration}
                </span>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="teal" dot>
                    解析成功
                  </Badge>
                  <span
                    data-testid="video-cookie-strategy"
                    className="rounded-pill bg-surface-card px-2.5 py-0.5 text-[11.5px] text-muted"
                  >
                    Cookie：{tauri ? (result.cookieStrategy ?? rawInfo?.cookieStrategy ?? '未知') : '自动 · 空 Cookie'}
                  </span>
                  <span className="text-[12px] text-muted-soft">
                    {result.id} · {result.date}
                  </span>
                  <button
                    type="button"
                    onClick={openOriginal}
                    className="ml-auto inline-flex items-center gap-1 text-[12px] text-primary hover:underline"
                  >
                    查看原视频 <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
                <h2 className="mt-2 type-title-lg text-ink">{result.title}</h2>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-body">
                  <span className="flex items-center gap-1.5">
                    <UserRound className="h-4 w-4 text-muted" /> {result.uploader}
                    <span className="text-muted-soft">· {result.followers}</span>
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[12.5px] text-muted">
                  <span className="flex items-center gap-1.5">
                    <Eye className="h-3.5 w-3.5" /> {result.views} 播放
                  </span>
                  <span className="flex items-center gap-1.5">
                    <ThumbsUp className="h-3.5 w-3.5" /> {result.likes} 点赞
                  </span>
                  <span className="flex items-center gap-1.5">
                    <MessageCircle className="h-3.5 w-3.5" /> {result.comments} 评论
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Clock3 className="h-3.5 w-3.5" /> {result.duration}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5" /> {result.date}
                  </span>
                </div>
                <p className="mt-2.5 text-[13px] leading-[1.6] text-body">{result.description}</p>
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {result.tags.map((tag) => (
                    <span key={tag} className="rounded-pill bg-surface-card px-2.5 py-0.5 text-[11.5px] text-muted">
                      #{tag}
                    </span>
                  ))}
                  <span className="ml-1 self-center text-[11.5px] text-muted-soft">
                    · 解析出 {tauri ? (rawInfo?.formats.length ?? 0) : 6} 个格式 / {tauri ? (rawInfo?.subtitles.length ?? 0) : 3} 条字幕
                  </span>
                </div>
              </div>
            </div>
          </Card>

          {/* Format & subtitle pickers */}
          <Card className="mt-4 min-w-0 overflow-hidden">
            <div className="grid grid-cols-1 [@container_main_(min-width:900px)]:grid-cols-12">
              <div className="col-span-1 min-w-0 border-b border-hairline-soft p-5 [@container_main_(min-width:900px)]:col-span-7 [@container_main_(min-width:900px)]:border-b-0 [@container_main_(min-width:900px)]:border-r">
                <SectionHeading title="选择清晰度" description="单选 · 体积为 yt-dlp 预估大小" className="mb-3" />
                <div className="space-y-2">
                  {qualities.map((q) => {
                    const active = qualityId === q.id
                    return (
                      <button
                        key={q.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setQualityId(q.id)}
                        data-testid={`video-quality-${q.id}`}
                        className={cn(
                          'flex w-full items-center gap-3 rounded-md border px-3.5 py-2.5 text-left transition-colors',
                          active ? 'border-primary bg-surface-soft' : 'border-hairline-soft hover:bg-surface-soft',
                        )}
                      >
                        <span
                          className={cn(
                            'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                            active ? 'border-primary' : 'border-hairline',
                          )}
                        >
                          {active && <span className="h-2 w-2 rounded-full bg-primary" />}
                        </span>
                        <span className="w-[64px] shrink-0 text-[14px] font-medium text-ink">{q.label}</span>
                        <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted">{q.detail}</span>
                        {q.tag && <Badge tone={q.tag === '推荐' ? 'coral' : 'neutral'}>{q.tag}</Badge>}
                        <span className="ut-tnum w-[64px] shrink-0 text-right text-[13px] text-body">{q.size}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="col-span-1 min-w-0 p-5 [@container_main_(min-width:900px)]:col-span-5">
                <SectionHeading title="字幕与附加" description="可多选 · 可选字幕会一并下载" className="mb-3" />
                <div className="space-y-1.5">
                  {subtitleOptions.map((s) => (
                    <div
                      key={s.id}
                      onClick={() => toggleSub(s.id)}
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-soft"
                    >
                      <Checkbox checked={subs.includes(s.id)} onChange={() => toggleSub(s.id)} label={`字幕 ${s.label}`} />
                      <span className="text-[13px] text-ink">{s.label}</span>
                      <span className="ml-auto font-mono text-[11px] text-muted-soft">{s.meta}</span>
                    </div>
                  ))}
                </div>
                <div className="mt-3 border-t border-hairline-soft pt-3">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[12px] text-muted">
                    <Subtitles className="h-3.5 w-3.5" /> 附加内容
                  </div>
                  <div className="space-y-1.5">
                    {(tauri
                      ? [
                          ['cover', '保存视频封面（JPG）'],
                          ['nfo', '写入影片信息（NFO）'],
                        ]
                      : [
                          ['danmaku', '同时下载弹幕（XML）'],
                          ['cover', '保存视频封面（JPG）'],
                          ['nfo', '写入影片信息（NFO）'],
                        ]
                    ).map(([key, label]) => (
                      <div
                        key={key}
                        onClick={() => toggleExtra(key as keyof typeof extras)}
                        className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-soft"
                      >
                        <Checkbox
                          checked={extras[key as keyof typeof extras]}
                          onChange={() => toggleExtra(key as keyof typeof extras)}
                          label={label}
                        />
                        <span className="text-[13px] text-ink">{label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft bg-surface-soft px-5 py-3.5">
              <div className="min-w-0 text-[13px] text-body">
                已选 <span className="font-medium text-ink">{chosen.label}</span> · {chosen.size} · 字幕{' '}
                {subs.length > 0 ? `${subs.length} 条` : '不下载'}
                <span className="ml-3 text-[12px] text-muted-soft">
                  保存到 {tauri ? config.moduleDirs.ytdlpDownload || '默认目录' : 'D:\\Videos\\bilibili\\'}
                </span>
              </div>
              <Button className="shrink-0" variant="primary" onClick={addToQueue} disabled={tauri && adding} data-testid="video-add-queue">
                <Download className="h-4 w-4" />
                加入下载队列
              </Button>
            </div>
          </Card>
        </>
      )}

      {/* Download queue */}
      <Card className="mt-4 min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline-soft px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="type-title-md whitespace-nowrap text-ink">下载队列</h2>
            <Badge tone="neutral">{queue.length} 个任务</Badge>
            <span className="text-[12px] text-muted">
              {activeQueue} 个进行中 · {doneQueue} 个已完成
            </span>
          </div>
          <Button
            className="shrink-0"
            variant="ghost"
            size="sm"
            onClick={clearFinished}
          >
            <Trash2 className="h-3.5 w-3.5" />
            清除已完成
          </Button>
        </div>
        <div className="w-full overflow-x-auto">
        <table className="w-full min-w-[760px] table-fixed border-collapse text-left">
          <thead>
            <tr className="border-b border-hairline-soft">
              <th className="whitespace-nowrap py-2 pl-5 pr-3 type-caption-upper text-muted">视频</th>
              <th className="w-[74px] whitespace-nowrap py-2 pr-3 type-caption-upper text-muted">清晰度</th>
              <th className="w-[78px] whitespace-nowrap py-2 pr-3 type-caption-upper text-muted">大小</th>
              <th className="w-[170px] whitespace-nowrap py-2 pr-4 type-caption-upper text-muted">进度</th>
              <th className="w-[86px] whitespace-nowrap py-2 pr-3 type-caption-upper text-muted">速度</th>
              <th className="w-[86px] whitespace-nowrap py-2 pr-3 type-caption-upper text-muted">状态</th>
              <th className="w-[62px] whitespace-nowrap py-2 pr-3 text-right type-caption-upper text-muted">操作</th>
            </tr>
          </thead>
          <tbody>
            {queue.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-5 py-10 text-center text-[13px] text-muted">
                  队列为空 · 解析视频后选择清晰度，加入下载队列
                </td>
              </tr>
            ) : (
              queue.map((it) => {
                const meta = QUEUE_META[it.status]
                return (
                  <tr
                    key={it.id}
                    data-testid={`video-queue-row-${it.id}`}
                    data-status={it.status}
                    className={cn(
                      'border-b border-hairline-soft last:border-b-0',
                      lastAdded === it.id ? 'bg-surface-soft' : 'hover:bg-surface-soft',
                    )}
                  >
                    <td className="py-3 pl-5 pr-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-card text-muted">
                          <Film className="h-4 w-4" strokeWidth={1.7} />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-medium text-ink">{it.title}</span>
                          <span className="block truncate text-[11.5px] text-muted-soft">
                            {it.format}
                            {it.cookieStrategy ? ` · ${it.cookieStrategy}` : ''}
                          </span>
                        </span>
                      </div>
                    </td>
                    <td className="py-3 pr-3">
                      <Badge tone={it.quality === '2160p' ? 'coral' : 'neutral'}>{it.quality}</Badge>
                    </td>
                    <td className="ut-tnum py-3 pr-3 text-[12.5px] text-body">{it.size}</td>
                    <td className="py-3 pr-4">
                      <div className="flex items-center gap-2">
                        <Progress
                          value={it.progress}
                          tone={
                            it.status === 'completed'
                              ? 'success'
                              : it.status === 'paused'
                                ? 'warning'
                                : it.status === 'failed'
                                  ? 'error'
                                  : 'primary'
                          }
                          height={5}
                          className="flex-1"
                        />
                        <span className="ut-tnum w-9 shrink-0 text-right text-[12px] text-muted">{Math.round(it.progress)}%</span>
                      </div>
                    </td>
                    <td className="ut-tnum py-3 pr-3 text-[12.5px] text-body">
                      {it.status === 'downloading' || it.status === 'processing' ? (
                        `${it.speed.toFixed(1)} MB/s`
                      ) : (
                        <span className="text-muted-soft">—</span>
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      <Badge tone={meta.tone} dot={it.status === 'downloading' || it.status === 'processing'}>
                        {meta.label}
                      </Badge>
                      {it.error && !isCookieDbLockedError(it.error) && (
                        <span className="mt-1 block truncate text-[11px] text-error">{it.error}</span>
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      <div className="flex items-center justify-end gap-0.5">
                        {tauri ? (
                          (it.status === 'queued' || it.status === 'downloading' || it.status === 'processing') && (
                            <IconButton label="取消任务" onClick={() => toggleQueue(it.id)}>
                              <Pause className="h-3.5 w-3.5" />
                            </IconButton>
                          )
                        ) : (
                          it.status !== 'completed' && (
                            <IconButton
                              label={it.status === 'downloading' ? '暂停' : '继续'}
                              onClick={() => toggleQueue(it.id)}
                            >
                              {it.status === 'downloading' ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                            </IconButton>
                          )
                        )}
                        <IconButton label="移除" danger onClick={() => removeQueue(it.id)}>
                          <Trash2 className="h-3.5 w-3.5" />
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
      </Card>

      {/* yt-dlp terminal log */}
      <TerminalWindow
        className="mt-4"
        title="yt-dlp — 终端日志"
        status={
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-accent-teal ut-pulse" /> {parsing ? '解析中' : '实时'}
          </span>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => setLogs([])}
              className="text-[12px] text-on-dark-soft underline-offset-2 hover:text-on-dark hover:underline"
            >
              清空
            </button>
            <button
              type="button"
              onClick={() => toast(`已复制 ${logs.length} 行 yt-dlp 日志`, 'success')}
              className="text-[12px] text-on-dark-soft underline-offset-2 hover:text-on-dark hover:underline"
            >
              复制
            </button>
          </>
        }
      >
        <div className="max-h-[230px] space-y-0.5 overflow-y-auto">
          {logs.length === 0 ? (
            <div className="text-[12px] text-on-dark-soft">— 日志已清空 · 解析或下载时会继续输出 —</div>
          ) : (
            logs.map((l) => (
              <div key={l.id} className="flex gap-2 font-mono text-[12px] leading-[1.75]">
                <span className="shrink-0 text-on-dark-soft">{l.t}</span>
                <span
                  className={cn(
                    'w-11 shrink-0',
                    l.level === 'INFO'
                      ? 'text-accent-teal'
                      : l.level === 'WARN'
                        ? 'text-accent-amber'
                        : l.level === 'OK'
                          ? 'text-success'
                          : l.level === 'ERROR'
                            ? 'text-error'
                            : 'text-on-dark-soft',
                  )}
                >
                  [{l.level}]{' '}
                </span>
                <span className="whitespace-pre-wrap break-all text-on-dark">{logBodyText(l.level, l.text)}</span>
              </div>
            ))
          )}
          <div className="flex items-center gap-2 pt-1 font-mono text-[12px] text-accent-teal">
            <ChevronRight className="h-3.5 w-3.5" />
            <span className="text-on-dark">yt-dlp</span>
            <span className="inline-block h-3.5 w-1.5 animate-pulse bg-on-dark/70" aria-hidden />
          </div>
        </div>
      </TerminalWindow>
    </>
  )
}
