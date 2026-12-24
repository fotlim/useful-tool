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

const SAMPLE_LINKS = [
  { label: 'bilibili', url: 'https://www.bilibili.com/video/BV1GJ411x7h7' },
  { label: 'YouTube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  { label: '抖音', url: 'https://www.douyin.com/video/7461234567890' },
]

type QueueStatus = 'queued' | 'downloading' | 'paused' | 'completed'

interface QueueItem {
  id: string
  title: string
  quality: string
  format: string
  size: string
  sizeMB: number
  progress: number
  speed: number
  baseSpeed: number
  status: QueueStatus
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

const QUEUE_META: Record<QueueStatus, { label: string; tone: 'teal' | 'success' | 'warning' | 'neutral' }> = {
  queued: { label: '排队中', tone: 'neutral' },
  downloading: { label: '下载中', tone: 'teal' },
  paused: { label: '已暂停', tone: 'warning' },
  completed: { label: '已完成', tone: 'success' },
}

interface LogLine {
  id: number
  t: string
  level: 'INFO' | 'DEBUG' | 'WARN' | 'OK'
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
  const { toast } = useApp()
  const [url, setUrl] = useState('')
  const [parsing, setParsing] = useState(false)
  const [result, setResult] = useState<typeof VIDEO_INFO | null>(null)
  const [qualityId, setQualityId] = useState('1080p')
  const [subs, setSubs] = useState<string[]>(['zh-auto'])
  const [extras, setExtras] = useState({ danmaku: true, cover: false, nfo: true })
  const [queue, setQueue] = useState<QueueItem[]>(INITIAL_QUEUE)
  const [logs, setLogs] = useState<LogLine[]>(INITIAL_LOGS)
  const [lastAdded, setLastAdded] = useState<string | null>(null)

  const parseTimer = useRef<number | null>(null)
  const logSeq = useRef(INITIAL_LOGS.length)
  const queueSeq = useRef(0)

  useEffect(() => {
    return () => {
      if (parseTimer.current !== null) window.clearTimeout(parseTimer.current)
    }
  }, [])

  // Simulated yt-dlp download progress for queue items.
  useEffect(() => {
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

  const pushLogs = (items: Array<{ level: LogLine['level']; text: string }>) => {
    const t = nowStamp()
    setLogs((prev) => [...prev, ...items.map((item) => ({ id: ++logSeq.current, t, ...item }))])
  }

  const handleParse = () => {
    const trimmed = url.trim()
    if (!trimmed) {
      toast('先粘贴一个视频链接，再点解析', 'warning')
      return
    }
    if (!/^https?:\/\//i.test(trimmed)) {
      toast('请输入以 http:// 或 https:// 开头的视频链接', 'warning')
      return
    }
    if (parseTimer.current !== null) window.clearTimeout(parseTimer.current)
    setParsing(true)
    setResult(null)
    setLastAdded(null)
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

  const toggleSub = (id: string) => {
    setSubs((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const toggleExtra = (key: keyof typeof extras) => {
    setExtras((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const chosen = QUALITIES.find((q) => q.id === qualityId) ?? QUALITIES[1]

  const addToQueue = () => {
    if (!result) return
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

  const toggleQueue = (id: string) => {
    const target = queue.find((it) => it.id === id)
    if (!target || target.status === 'completed' || target.status === 'queued') return
    const pausing = target.status === 'downloading'
    setQueue((prev) =>
      prev.map((it) =>
        it.id === id ? { ...it, status: pausing ? 'paused' : 'downloading', speed: pausing ? 0 : it.baseSpeed } : it,
      ),
    )
    toast(pausing ? `已暂停：${target.title}` : `已继续：${target.title}`, 'info')
  }

  const removeQueue = (id: string) => {
    setQueue((prev) => prev.filter((it) => it.id !== id))
    if (lastAdded === id) setLastAdded(null)
    toast('已从队列移除该任务', 'info')
  }

  const activeQueue = queue.filter((it) => it.status === 'downloading').length
  const doneQueue = queue.filter((it) => it.status === 'completed').length

  return (
    <>
      <PageHeader
        eyebrow="传输与媒体 · WEB VIDEO"
        title="网页视频"
        description="粘贴视频链接，yt-dlp 负责解析。支持清晰度选择、音视频分离提取与字幕下载，挑好即可加入批量队列。"
        actions={
          <>
            <EngineSettingsButton engine="ytdlp" />
            <span className="inline-flex items-center gap-1.5 rounded-pill border border-hairline px-3 py-1.5 text-[12px] text-muted">
              <StatusDot color="teal" pulse /> yt-dlp 2026.11.18 · 已就绪
            </span>
            <Button variant="secondary" onClick={() => toast('已检查更新：yt-dlp 2026.11.18 是最新版本', 'info')}>
              <RefreshCw className="h-4 w-4" />
              检查更新
            </Button>
          </>
        }
      />

      {/* URL input */}
      <Card className="p-5">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="video-url" className="type-caption-upper text-muted">
            视频链接
          </label>
          <span className="text-[12px] text-muted-soft">支持 bilibili · YouTube · 抖音 · 微博 · Vimeo · 小红书</span>
        </div>
        <div className="mt-2 flex gap-2">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input
              id="video-url"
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
          <Button variant="primary" size="lg" onClick={handleParse} disabled={parsing}>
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
      </Card>

      {/* Loading state */}
      {parsing && (
        <Card className="mt-4 flex items-center gap-4 border-dashed px-5 py-5">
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
        <Card className="mt-4 border-dashed p-6">
          <div className="flex items-start gap-4">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
              <Clapperboard className="h-5 w-5" strokeWidth={1.7} />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="type-title-md text-ink">还没有解析结果</h2>
              <p className="mt-1 text-[13px] text-muted">
                把视频链接粘到上面，点「解析链接」；yt-dlp 会列出清晰度、字幕与体积，选好再放进下载队列。
              </p>
              <div className="mt-4 grid grid-cols-3 gap-4">
                <Step n={1} title="粘贴链接" desc="bilibili / YouTube / 抖音…" />
                <Step n={2} title="解析 0.8 秒" desc="列出清晰度与字幕轨道" />
                <Step n={3} title="加入下载队列" desc="yt-dlp 在后台逐段下载" />
              </div>
            </div>
            <span className="hidden shrink-0 items-center gap-1 text-[12px] text-muted-soft xl:flex">
              <Sparkles className="h-3.5 w-3.5" /> 纯本地解析
            </span>
          </div>
        </Card>
      )}

      {/* Parsed video result */}
      {result && (
        <>
          <Card className="mt-4 p-5">
            <div className="flex gap-5">
              <div
                className="relative h-[176px] w-[312px] shrink-0 overflow-hidden rounded-md bg-surface-dark text-on-dark"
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
                <div className="flex items-center gap-2">
                  <Badge tone="teal" dot>
                    解析成功
                  </Badge>
                  <span className="text-[12px] text-muted-soft">
                    {result.id} · {result.date}
                  </span>
                  <button
                    type="button"
                    onClick={() => toast('已在浏览器打开原视频（原型演示）', 'info')}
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
                  <span className="ml-1 self-center text-[11.5px] text-muted-soft">· 解析出 6 个格式 / 3 条字幕</span>
                </div>
              </div>
            </div>
          </Card>

          {/* Format & subtitle pickers */}
          <Card className="mt-4 overflow-hidden">
            <div className="grid grid-cols-12">
              <div className="col-span-7 border-r border-hairline-soft p-5">
                <SectionHeading title="选择清晰度" description="单选 · 体积为 yt-dlp 预估大小" className="mb-3" />
                <div className="space-y-2">
                  {QUALITIES.map((q) => {
                    const active = qualityId === q.id
                    return (
                      <button
                        key={q.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setQualityId(q.id)}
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
                        {q.tag && <Badge tone={q.id === '1080p' ? 'coral' : 'neutral'}>{q.tag}</Badge>}
                        <span className="ut-tnum w-[64px] shrink-0 text-right text-[13px] text-body">{q.size}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="col-span-5 p-5">
                <SectionHeading title="字幕与附加" description="可多选 · 可选字幕会一并下载" className="mb-3" />
                <div className="space-y-1.5">
                  {SUBTITLES.map((s) => (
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
                    {[
                      ['danmaku', '同时下载弹幕（XML）'],
                      ['cover', '保存视频封面（JPG）'],
                      ['nfo', '写入影片信息（NFO）'],
                    ].map(([key, label]) => (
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
            <div className="flex items-center justify-between gap-3 border-t border-hairline-soft bg-surface-soft px-5 py-3.5">
              <div className="text-[13px] text-body">
                已选 <span className="font-medium text-ink">{chosen.label}</span> · {chosen.size} · 字幕{' '}
                {subs.length > 0 ? `${subs.length} 条` : '不下载'}
                <span className="ml-3 text-[12px] text-muted-soft">保存到 D:\Videos\bilibili\</span>
              </div>
              <Button variant="primary" onClick={addToQueue}>
                <Download className="h-4 w-4" />
                加入下载队列
              </Button>
            </div>
          </Card>
        </>
      )}

      {/* Download queue */}
      <Card className="mt-4 overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-hairline-soft px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <h2 className="type-title-md text-ink">下载队列</h2>
            <Badge tone="neutral">{queue.length} 个任务</Badge>
            <span className="text-[12px] text-muted">
              {activeQueue} 个进行中 · {doneQueue} 个已完成
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setQueue((prev) => prev.filter((it) => it.status !== 'completed'))
              toast('已清除已完成的任务', 'info')
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            清除已完成
          </Button>
        </div>
        <table className="w-full table-fixed border-collapse text-left">
          <thead>
            <tr className="border-b border-hairline-soft">
              <th className="py-2 pl-5 pr-3 type-caption-upper text-muted">视频</th>
              <th className="w-[74px] py-2 pr-3 type-caption-upper text-muted">清晰度</th>
              <th className="w-[78px] py-2 pr-3 type-caption-upper text-muted">大小</th>
              <th className="w-[170px] py-2 pr-4 type-caption-upper text-muted">进度</th>
              <th className="w-[86px] py-2 pr-3 type-caption-upper text-muted">速度</th>
              <th className="w-[86px] py-2 pr-3 type-caption-upper text-muted">状态</th>
              <th className="w-[62px] py-2 pr-3 text-right type-caption-upper text-muted">操作</th>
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
                          <span className="block truncate text-[11.5px] text-muted-soft">{it.format}</span>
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
                          tone={it.status === 'completed' ? 'success' : it.status === 'paused' ? 'warning' : 'primary'}
                          height={5}
                          className="flex-1"
                        />
                        <span className="ut-tnum w-9 shrink-0 text-right text-[12px] text-muted">{Math.round(it.progress)}%</span>
                      </div>
                    </td>
                    <td className="ut-tnum py-3 pr-3 text-[12.5px] text-body">
                      {it.status === 'downloading' ? `${it.speed.toFixed(1)} MB/s` : <span className="text-muted-soft">—</span>}
                    </td>
                    <td className="py-3 pr-3">
                      <Badge tone={meta.tone} dot={it.status === 'downloading'}>
                        {meta.label}
                      </Badge>
                    </td>
                    <td className="py-3 pr-3">
                      <div className="flex items-center justify-end gap-0.5">
                        {it.status !== 'completed' && (
                          <IconButton
                            label={it.status === 'downloading' ? '暂停' : '继续'}
                            onClick={() => toggleQueue(it.id)}
                          >
                            {it.status === 'downloading' ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                          </IconButton>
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
                          : 'text-on-dark-soft',
                  )}
                >
                  [{l.level}]
                </span>
                <span className="whitespace-pre-wrap break-all text-on-dark">{l.text}</span>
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
