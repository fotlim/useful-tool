import { useEffect, useState } from 'react'
import {
  CheckCircle2,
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

type FileKind = 'image' | 'audio' | 'doc'
type QueueStatus = 'pending' | 'converting' | 'done'

interface QueueItem {
  id: string
  name: string
  size: string
  kind: FileKind
  from: string
  target: string
  status: QueueStatus
  progress: number
}

const SAMPLE_FILES: Array<{ name: string; size: string; kind: FileKind; from: string; target: string }> = [
  { name: '屏幕截图-2026-12-24.png', size: '2.4 MB', kind: 'image', from: 'PNG', target: 'JPG' },
  { name: '会议录音-1218.m4a', size: '18.7 MB', kind: 'audio', from: 'M4A', target: 'MP3' },
  { name: '项目周报-第51周.docx', size: '126 KB', kind: 'doc', from: 'DOCX', target: 'PDF' },
]

const FORMAT_OPTIONS: Record<FileKind, string[]> = {
  image: ['JPG', 'WebP', 'AVIF', 'BMP'],
  audio: ['MP3', 'WAV', 'FLAC', 'AAC', 'OGG'],
  doc: ['PDF', 'HTML', 'TXT', 'Markdown'],
}

const KIND_LABEL: Record<FileKind, string> = { image: '图片', audio: '音频', doc: '文档' }

export function Converter() {
  const { toast } = useApp()
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [running, setRunning] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [ffmpeg, setFfmpeg] = useState<'missing' | 'downloading' | 'ready'>('missing')
  const [ffmpegProgress, setFfmpegProgress] = useState(0)
  const [outDir, setOutDir] = useState('D:\\UsefulTool\\output')
  const [keepStructure, setKeepStructure] = useState(true)
  const [openAfter, setOpenAfter] = useState(false)

  const addSamples = () => {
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
    toast(`已加入 ${fresh.length} 个示例文件：PNG / M4A / DOCX`, 'success')
  }

  const updateTarget = (id: string, target: string) => {
    setQueue((prev) => prev.map((q) => (q.id === id ? { ...q, target } : q)))
  }

  const removeItem = (id: string) => {
    setQueue((prev) => prev.filter((q) => q.id !== id))
    toast('已从转换队列移除', 'info')
  }

  const clearQueue = () => {
    setQueue([])
    setRunning(false)
    toast('已清空转换队列', 'info')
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
    setQueue((prev) => prev.map((q) => (q.status === 'done' ? q : { ...q, status: 'pending' as const, progress: 0 })))
    setRunning(true)
    toast(`开始转换 ${queue.filter((q) => q.status !== 'done').length} 个文件…`, 'info')
  }

  useEffect(() => {
    if (!running) return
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
  }, [running])

  useEffect(() => {
    if (!running) return
    if (queue.length === 0) {
      setRunning(false)
      return
    }
    if (queue.every((q) => q.status === 'done')) {
      setRunning(false)
      toast(`转换完成 · ${queue.length} 个文件已输出到 ${outDir}`, 'success')
    }
  }, [running, queue, outDir, toast])

  useEffect(() => {
    if (ffmpeg !== 'downloading') return
    const timer = window.setInterval(() => {
      setFfmpegProgress((p) => Math.min(100, p + 4))
    }, 120)
    return () => window.clearInterval(timer)
  }, [ffmpeg])

  useEffect(() => {
    if (ffmpeg === 'downloading' && ffmpegProgress >= 100) {
      setFfmpeg('ready')
      toast('FFmpeg 已安装 · 186 MB · 音视频转换已就绪', 'success')
    }
  }, [ffmpeg, ffmpegProgress, toast])

  const startFfmpegDownload = () => {
    if (ffmpeg !== 'missing') return
    setFfmpegProgress(0)
    setFfmpeg('downloading')
    toast('开始下载 FFmpeg · 186 MB', 'info')
  }

  const presentKinds = (['image', 'audio', 'doc'] as FileKind[]).filter((k) => queue.some((q) => q.kind === k))
  const allDone = queue.length > 0 && queue.every((q) => q.status === 'done')

  return (
    <>
      <PageHeader
        eyebrow="文件与效率 · FORMAT CONVERTER"
        title="格式转换"
        description="图片、音频、视频、文档拖进来就能转。本地引擎优先，缺失的引擎按需下载，文件不离开这台电脑。"
        actions={
          <>
            <EngineSettingsButton engine="ffmpeg" />
            <Badge tone="teal" dot className="h-10 px-4">
              <ShieldCheck className="h-3.5 w-3.5" />
              本地离线
            </Badge>
            <Button variant="primary" onClick={addSamples}>
              <Plus className="h-4 w-4" />
              选择文件
            </Button>
          </>
        }
      />

      <section className="grid grid-cols-12 items-start gap-4">
        <div className="col-span-8 space-y-4">
          <div
            role="button"
            tabIndex={0}
            aria-label="拖拽或点击添加示例文件"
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
            style={dragOver ? { backgroundColor: 'var(--c-glow)' } : undefined}
            className={cn(
              'flex min-h-[236px] cursor-pointer flex-col items-center justify-center rounded-lg border-[1.5px] border-dashed bg-canvas px-6 py-8 text-center transition-colors',
              dragOver ? 'border-primary' : 'border-hairline hover:bg-surface-soft',
            )}
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-card text-primary">
              <UploadCloud className="h-6 w-6" strokeWidth={1.6} />
            </span>
            <div className="mt-3 type-title-md text-ink">把文件拖到这里，或点击选择</div>
            <p className="mt-1 text-[13px] text-muted">支持图片、音频、视频与文档 · 单文件最大 2 GB · 原文件不会被修改</p>
            <div className="mt-4 flex flex-wrap justify-center gap-1.5 text-[11px] text-muted-soft">
              {['PNG', 'JPG', 'WebP', 'M4A', 'MP3', 'WAV', 'DOCX', 'PDF', 'Markdown'].map((f) => (
                <span key={f} className="rounded-pill border border-hairline px-2.5 py-1">
                  {f}
                </span>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-muted-soft">点击会加入 3 个示例文件：PNG / M4A / DOCX</p>
          </div>

          <Card className="overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-hairline-soft px-5 py-3.5">
              <div className="flex items-center gap-2">
                <h2 className="type-title-md text-ink">转换队列</h2>
                <Badge>{queue.length} 个文件</Badge>
              </div>
              <div className="flex items-center gap-2">
                {queue.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={clearQueue} disabled={running}>
                    <Trash2 className="h-3.5 w-3.5" />
                    清空
                  </Button>
                )}
                <Button variant="primary" size="sm" onClick={startAll} disabled={queue.length === 0 || running}>
                  {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  {running ? '转换中…' : '开始全部转换'}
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
                    {presentKinds.map((kind) => (
                      <div key={kind} className="flex items-center gap-1.5">
                        <span className="text-[11px] text-muted-soft">{KIND_LABEL[kind]}</span>
                        {FORMAT_OPTIONS[kind].map((opt) => {
                          const active = queue.filter((q) => q.kind === kind).every((q) => q.target === opt)
                          return (
                            <button
                              key={opt}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                setQueue((prev) => prev.map((q) => (q.kind === kind ? { ...q, target: opt } : q)))
                              }
                              className={cn(
                                'rounded-pill border px-2.5 py-0.5 text-[12px] transition-colors',
                                active
                                  ? 'border-primary bg-primary text-on-primary'
                                  : 'border-hairline bg-canvas text-body hover:bg-surface-soft',
                              )}
                            >
                              {opt}
                            </button>
                          )
                        })}
                      </div>
                    ))}
                    <span className="ml-auto text-[11px] text-muted-soft">由文件类型决定可选项</span>
                  </div>
                </div>

                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-hairline-soft">
                      <th scope="col" className="type-caption-upper px-5 py-2.5 font-medium text-muted">
                        文件
                      </th>
                      <th scope="col" className="type-caption-upper w-[230px] px-4 py-2.5 font-medium text-muted">
                        原格式 → 目标格式
                      </th>
                      <th scope="col" className="type-caption-upper w-[92px] px-4 py-2.5 font-medium text-muted">
                        状态
                      </th>
                      <th scope="col" className="type-caption-upper w-[150px] px-4 py-2.5 font-medium text-muted">
                        进度
                      </th>
                      <th scope="col" className="w-[52px] px-5 py-2.5">
                        <span className="sr-only">移除</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {queue.map((item) => {
                      const KindIcon = item.kind === 'image' ? FileImage : item.kind === 'audio' ? FileAudio : FileText
                      const statusTone = item.status === 'done' ? 'success' : item.status === 'converting' ? 'warning' : 'neutral'
                      const statusText = item.status === 'done' ? '已完成' : item.status === 'converting' ? '转换中' : '等待'
                      return (
                        <tr key={item.id} className="border-b border-hairline-soft last:border-b-0 hover:bg-surface-soft">
                          <td className="px-5 py-2.5">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-card text-muted">
                                <KindIcon className="h-4 w-4" />
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-[13px] text-ink">{item.name}</div>
                                <div className="ut-tnum text-[11px] text-muted-soft">{item.size}</div>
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
                                  onChange={(e) => updateTarget(item.id, e.target.value)}
                                >
                                  {FORMAT_OPTIONS[item.kind].map((opt) => (
                                    <option key={opt} value={opt}>
                                      {opt}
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
                                tone={item.status === 'done' ? 'success' : 'primary'}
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

                {allDone && (
                  <div className="flex items-center gap-2 border-t border-hairline-soft bg-surface-soft px-5 py-2.5 text-[12.5px] text-body">
                    <CheckCircle2 className="h-4 w-4 text-accent-teal" />
                    全部 {queue.length} 个文件转换完成 · 已输出到 <span className="font-mono text-[12px] text-ink">{outDir}</span>
                  </div>
                )}
              </>
            )}
          </Card>
        </div>

        <div className="col-span-4 space-y-4">
          <section>
            <SectionHeading title="转换引擎" description="本地运行；缺少的引擎按需下载。" />
            <div className="space-y-3">
              {ffmpeg === 'missing' && (
                <Card
                  className="cursor-pointer p-4 transition-colors hover:bg-surface-soft"
                  onClick={startFfmpegDownload}
                >
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
                      <Film className="h-5 w-5" strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="type-title-sm text-ink">FFmpeg</span>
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
                  <div className="mt-3 flex items-center justify-between">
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
                <Card className="p-4">
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
                      <Film className="h-5 w-5" strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="type-title-sm text-ink">FFmpeg</span>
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
                <Card className="p-4">
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
                      <Film className="h-5 w-5" strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="type-title-sm text-ink">FFmpeg</span>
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

              <Card className="p-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
                    <FileText className="h-5 w-5" strokeWidth={1.7} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="type-title-sm text-ink">Pandoc</span>
                      <Badge tone="success" dot>
                        已安装
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[12.5px] text-muted">文档转换引擎 · 32 MB</p>
                    <p className="text-[11.5px] text-muted-soft">Pandoc 3.6.4 · 已就绪</p>
                  </div>
                </div>
              </Card>
            </div>
          </section>

          <Card className="p-4">
            <div className="flex items-center gap-2">
              <Settings2 className="h-4 w-4 text-muted" />
              <h2 className="type-title-sm text-ink">输出设置</h2>
            </div>
            <Field className="mt-3" label="全局输出目录" htmlFor="convert-outdir" hint="所有转换结果都保存到这里，原文件保持不变。">
              <div className="flex gap-2">
                <Input
                  id="convert-outdir"
                  value={outDir}
                  onChange={(e) => setOutDir(e.target.value)}
                  className="font-mono text-[12px]"
                />
                <Button
                  variant="secondary"
                  size="icon"
                  className="h-10 w-10 rounded-md"
                  aria-label="选择输出目录"
                  onClick={() => toast('已选择输出目录（原型演示）', 'info')}
                >
                  <FolderOpen className="h-4 w-4" />
                </Button>
              </div>
            </Field>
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

          <div className="flex items-start gap-2 rounded-lg border border-hairline-soft bg-surface-soft px-4 py-3 text-[12px] text-muted">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-accent-teal" />
            <p>全部转换在本机完成，0 上传、0 登录。引擎文件保存在 ./bin，可随时在组件管理中卸载。</p>
          </div>
        </div>
      </section>
    </>
  )
}
