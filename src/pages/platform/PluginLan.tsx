import { useEffect, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  CheckCircle2,
  Computer,
  FileText,
  Folder,
  FolderOpen,
  Laptop,
  Monitor,
  Printer,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Tv,
  UploadCloud,
  Wifi,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import {
  Badge,
  Button,
  Card,
  Field,
  IconTile,
  Input,
  Modal,
  PageHeader,
  Progress,
  StatusDot,
  cn,
} from '../../components/ui'

type DeviceStatus = 'online' | 'busy' | 'offline'

interface Device {
  id: string
  name: string
  ip: string
  status: DeviceStatus
  note: string
  icon: LucideIcon
}

const DEVICES: Device[] = [
  { id: 'phone', name: 'LinOcean-Phone', ip: '192.168.1.34', status: 'online', note: 'Android · 可接收', icon: Smartphone },
  { id: 'study', name: 'Study-Room-PC', ip: '192.168.1.56', status: 'online', note: 'Windows 11 · 可接收', icon: Monitor },
  { id: 'tv', name: 'Living-Room-TV', ip: '192.168.1.72', status: 'online', note: 'Android TV · 仅接收', icon: Tv },
  { id: 'laptop', name: 'XiaoLin-Laptop', ip: '192.168.1.18', status: 'busy', note: 'Windows 11 · 忙碌中', icon: Laptop },
  { id: 'printer', name: 'Study-Printer', ip: '192.168.1.88', status: 'offline', note: '离线', icon: Printer },
]

const STATUS_META: Record<DeviceStatus, { label: string; dot: 'success' | 'warning' | 'muted' }> = {
  online: { label: '在线', dot: 'success' },
  busy: { label: '忙碌', dot: 'warning' },
  offline: { label: '离线', dot: 'muted' },
}

type SendStatus = 'queued' | 'sending' | 'waiting' | 'sent'

interface QueueItem {
  id: string
  name: string
  size: string
  progress: number
  status: SendStatus
}

const SAMPLE_FILES: Array<{ id: string; name: string; size: string }> = [
  { id: 'weekly-report', name: '项目周报-2026-12-24.pdf', size: '4.6 MB' },
  { id: 'meeting-notes', name: '会议纪要-2026-12-24.docx', size: '128 KB' },
  { id: 'screenshots', name: '产品截图-合集.zip', size: '18.6 MB' },
]

const TRANSFER_RECORDS = [
  { direction: 'send', name: '7-Zip-安装包.msi', peer: 'LinOcean-Phone', size: '6.1 MB', time: '今天 14:12' },
  { direction: 'recv', name: '课程资料-第8章.pdf', peer: 'Study-Room-PC', size: '2.4 MB', time: '昨天 21:40' },
  { direction: 'send', name: '旅行照片.zip', peer: 'Living-Room-TV', size: '48.2 MB', time: '昨天 18:06' },
] as const

const RULES = [
  {
    icon: Wifi,
    title: '同网段发现',
    text: '只在同一网段 192.168.1.0/24 内通过 UDP 广播发现设备，不依赖外网。',
  },
  {
    icon: ShieldCheck,
    title: '不经过云端',
    text: '文件点对点直传，不经过任何服务器，也不需要注册账号。',
  },
  {
    icon: CheckCircle2,
    title: '确认后才算完成',
    text: '对方点击「接收」确认后，状态才会从「等待对方确认」变为「已发送」。',
  },
]

export function PluginLan() {
  const { navigate, toast } = useApp()
  const [selectedId, setSelectedId] = useState('phone')
  const [queue, setQueue] = useState<QueueItem[]>([])
  const [receiveDir, setReceiveDir] = useState('D:\\UsefulTool\\LanShare\\接收文件')
  const [dirOpen, setDirOpen] = useState(false)
  const [dirDraft, setDirDraft] = useState('')

  const selected = DEVICES.find((d) => d.id === selectedId) ?? DEVICES[0]
  const onlineCount = DEVICES.filter((d) => d.status === 'online').length
  const availableCount = DEVICES.filter((d) => d.status !== 'offline').length
  const hasQueued = queue.some((it) => it.status === 'queued')
  const hasSending = queue.some((it) => it.status === 'sending')
  const waitingCount = queue.filter((it) => it.status === 'waiting').length

  useEffect(() => {
    if (!hasSending) return
    const timer = window.setInterval(() => {
      setQueue((prev) =>
        prev.map((it) => {
          if (it.status !== 'sending') return it
          const next = Math.min(100, it.progress + 10)
          return next >= 100 ? { ...it, progress: 100, status: 'waiting' } : { ...it, progress: next }
        }),
      )
    }, 180)
    return () => window.clearInterval(timer)
  }, [hasSending])

  useEffect(() => {
    if (waitingCount === 0) return
    const timer = window.setTimeout(() => {
      setQueue((prev) => prev.map((it) => (it.status === 'waiting' ? { ...it, status: 'sent' } : it)))
    }, 1300)
    return () => window.clearTimeout(timer)
  }, [waitingCount])

  const chooseDevice = (device: Device) => {
    if (device.status === 'offline') return
    setSelectedId(device.id)
    toast(`接收设备已设为 ${device.name}（${device.ip}）`, 'success')
  }

  const addFiles = () => {
    const missing = SAMPLE_FILES.filter((f) => !queue.some((it) => it.id === f.id))
    if (missing.length === 0) {
      toast('示例文件已经在待发送队列里了', 'info')
      return
    }
    setQueue((prev) => [
      ...prev,
      ...missing.map((f) => ({ ...f, progress: 0, status: 'queued' as SendStatus })),
    ])
    toast(`已加入 ${missing.length} 个示例文件到待发送队列`, 'success')
  }

  const startSend = () => {
    const pending = queue.filter((it) => it.status === 'queued')
    if (pending.length === 0) {
      toast(queue.length === 0 ? '请先选择文件加入待发送队列' : '队列里没有待发送的文件', 'info')
      return
    }
    setQueue((prev) => prev.map((it) => (it.status === 'queued' ? { ...it, status: 'sending' as SendStatus, progress: 0 } : it)))
    toast(`开始发送 ${pending.length} 个文件 → ${selected.name}`, 'success')
  }

  const clearQueue = () => {
    setQueue([])
    toast('已清空待发送队列', 'info')
  }

  const openDirModal = () => {
    setDirDraft(receiveDir)
    setDirOpen(true)
  }

  const saveDir = () => {
    const next = dirDraft.trim()
    if (!next) {
      toast('接收目录不能为空', 'warning')
      return
    }
    setReceiveDir(next)
    setDirOpen(false)
    toast('接收目录已更新', 'success')
  }

  return (
    <div data-plugin-view>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => navigate('plugins')}
          className="type-caption inline-flex items-center gap-1 text-muted transition-colors hover:text-ink"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          插件中心
        </button>
        <span className="text-muted-soft">/</span>
        <Badge tone="teal" dot>
          官方示范插件 · v1.0.3 · 宿主 Token 注入
        </Badge>
      </div>

      <PageHeader
        eyebrow="插件中心 · 官方示范插件"
        title="局域网文件互传"
        description="同一 Wi-Fi 下的设备之间直接收发文件。同网段发现，点对点直传，不经过云端。"
      />

      <div className="grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-12">
        <div className="col-span-1 min-w-0 space-y-4 [@container_main_(min-width:760px)]:col-span-4">
          <Card tone="dark" className="relative min-w-0 overflow-hidden p-5">
            <div aria-hidden className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full border border-white/10" />
            <div className="relative">
              <div className="flex items-center justify-between">
                <span className="type-caption-upper whitespace-nowrap text-on-dark-soft">本机设备</span>
                <span className="flex items-center gap-1.5 whitespace-nowrap text-[12px] text-accent-teal">
                  <span className="h-1.5 w-1.5 rounded-full bg-accent-teal ut-pulse" />
                  在线 · 可被发现
                </span>
              </div>
              <div className="mt-4 flex items-center gap-3">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-surface-dark-elevated text-on-dark">
                  <Computer className="h-6 w-6" strokeWidth={1.6} />
                </span>
                <div className="min-w-0">
                  <div className="type-title-lg text-on-dark">LinOcean-PC</div>
                  <div className="mt-0.5 font-mono text-[13px] text-on-dark-soft">192.168.1.23</div>
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/10 pt-3 text-[12px] text-on-dark-soft">
                <span>Windows 11 · UDP 52130</span>
                <button
                  type="button"
                  className="text-on-dark-soft underline-offset-2 hover:text-on-dark hover:underline"
                  onClick={() => {
                    void navigator.clipboard?.writeText('192.168.1.23').catch(() => undefined)
                    toast('已复制本机 IP：192.168.1.23', 'success')
                  }}
                >
                  复制本机地址
                </button>
              </div>
            </div>
          </Card>

          <Card className="min-w-0 overflow-hidden p-5">
            <div className="flex items-center gap-2">
              <FolderOpen className="h-4 w-4 text-primary" strokeWidth={1.8} />
              <h2 className="type-title-sm text-ink">接收目录</h2>
            </div>
            <div className="mt-3 flex items-center gap-2 rounded-md border border-hairline-soft bg-surface-soft px-3 py-2.5">
              <Folder className="h-4 w-4 shrink-0 text-muted" />
              <span className="truncate font-mono text-[12px] text-ink">{receiveDir}</span>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => toast('已在资源管理器中打开接收目录（原型演示）', 'info')}>
                打开目录
              </Button>
              <Button size="sm" variant="ghost" onClick={openDirModal}>
                更改
              </Button>
              <span className="ml-auto text-[11.5px] whitespace-nowrap text-muted-soft">仅保存你确认接收的文件</span>
            </div>
          </Card>
        </div>

        <div className="col-span-1 min-w-0 space-y-4 [@container_main_(min-width:760px)]:col-span-8">
          <Card className="min-w-0 overflow-hidden p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="type-title-md whitespace-nowrap text-ink">附近设备</h2>
                <p className="mt-0.5 text-[12px] text-muted">
                  同一局域网 · 已发现 {DEVICES.length} 台 · 在线 {onlineCount} 台 · 可发送 {availableCount} 台 · 当前发送到{' '}
                  {selected.name}
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => toast(`已刷新附近设备：发现 ${DEVICES.length} 台，在线 ${onlineCount} 台，可发送 ${availableCount} 台`, 'success')}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                刷新
              </Button>
            </div>

            <div className="mt-3 space-y-1.5">
              {DEVICES.map((device) => {
                const DeviceIcon = device.icon
                const isCurrent = device.id === selectedId
                return (
                  <div
                    key={device.id}
                    data-testid={`lan-device-${device.id}`}
                    className={cn(
                      'flex flex-wrap items-center gap-3 rounded-md border px-3.5 py-2.5 transition-colors',
                      isCurrent ? 'border-primary bg-primary/5' : 'border-hairline-soft hover:bg-surface-soft',
                      device.status === 'offline' && 'opacity-55',
                    )}
                  >
                    <IconTile tone="card" className="h-9 w-9">
                      <DeviceIcon className="h-4 w-4" strokeWidth={1.8} />
                    </IconTile>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] text-ink">{device.name}</span>
                        {isCurrent && (
                          <Badge tone="coral" className="px-2 py-[1px] text-[11px]">
                            当前目标
                          </Badge>
                        )}
                      </div>
                      <div className="font-mono text-[11.5px] text-muted-soft">
                        {device.ip} · {device.note}
                      </div>
                    </div>
                    <span className="flex w-[58px] shrink-0 items-center gap-1.5 text-[12px] text-muted">
                      <StatusDot color={STATUS_META[device.status].dot} />
                      {STATUS_META[device.status].label}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`lan-send-${device.id}`}
                      disabled={device.status === 'offline'}
                      onClick={() => chooseDevice(device)}
                    >
                      发送
                    </Button>
                  </div>
                )
              })}
            </div>
          </Card>

          <Card className="min-w-0 overflow-hidden p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="type-title-md whitespace-nowrap text-ink">发送文件</h2>
                <p className="mt-0.5 text-[12px] text-muted">
                  发送到 <span className="font-medium text-ink">{selected.name}</span>
                  <span className="ml-1.5 font-mono text-[11.5px] text-muted-soft">{selected.ip}</span>
                </p>
              </div>
              <Button size="sm" variant="secondary" data-testid="lan-choose-file" onClick={addFiles}>
                <UploadCloud className="h-3.5 w-3.5" />
                选择文件
              </Button>
            </div>

            {queue.length === 0 ? (
              <button
                type="button"
                onClick={addFiles}
                className="mt-3 flex min-h-[128px] w-full flex-col items-center justify-center gap-1.5 rounded-lg border-[1.5px] border-dashed border-hairline bg-canvas px-6 py-6 text-center transition-colors hover:border-primary/60 hover:bg-surface-soft"
              >
                <UploadCloud className="h-6 w-6 text-primary" strokeWidth={1.6} />
                <span className="type-title-sm text-ink">点击「选择文件」把文件加入待发送队列</span>
                <span className="text-[12px] text-muted">也可以把文件拖到这里 · 示例：项目周报、会议纪要、截图合集</span>
              </button>
            ) : (
              <>
                <div className="mt-3 space-y-2">
                  {queue.map((it) => (
                    <div key={it.id} className="rounded-md border border-hairline bg-canvas px-3.5 py-3">
                      <div className="flex items-center gap-3">
                        <FileText className="h-4 w-4 shrink-0 text-muted" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] text-ink">{it.name}</div>
                          <div className="text-[11.5px] text-muted-soft">
                            {it.size} · 发送到 {selected.name}
                          </div>
                        </div>
                        {it.status === 'queued' && <Badge tone="outline">待发送</Badge>}
                        {it.status === 'sending' && (
                          <Badge tone="teal" dot>
                            发送中 {it.progress}%
                          </Badge>
                        )}
                        {it.status === 'waiting' && (
                          <Badge tone="warning" dot>
                            等待对方确认
                          </Badge>
                        )}
                        {it.status === 'sent' && (
                          <Badge tone="success" dot>
                            已发送
                          </Badge>
                        )}
                        {it.status === 'queued' && (
                          <button
                            type="button"
                            aria-label={`移除 ${it.name}`}
                            className="rounded-full p-1 text-muted hover:bg-surface-soft hover:text-ink"
                            onClick={() => setQueue((prev) => prev.filter((q) => q.id !== it.id))}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      {it.status !== 'queued' && (
                        <div className="mt-2 flex items-center gap-3">
                          <Progress
                            value={it.progress}
                            tone={it.status === 'sent' ? 'success' : 'primary'}
                            className="flex-1"
                          />
                          <span className="ut-tnum w-10 shrink-0 text-right text-[11px] text-muted-soft">{it.progress}%</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <span className="text-[12px] text-muted-soft">
                    {queue.filter((it) => it.status === 'sent').length} / {queue.length} 个已发送 · 队列仅保存在本机
                  </span>
                  <div className="flex items-center gap-2">
                    <Button variant="ghost" size="sm" onClick={clearQueue}>
                      清空
                    </Button>
                    <Button variant="primary" size="sm" data-testid="lan-start-send" disabled={!hasQueued} onClick={startSend}>
                      <Send className="h-3.5 w-3.5" />
                      发送
                    </Button>
                  </div>
                </div>
              </>
            )}
          </Card>
        </div>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-12">
        <Card className="col-span-1 min-w-0 overflow-hidden [@container_main_(min-width:760px)]:col-span-7">
          <div className="flex items-center justify-between px-5 pb-2 pt-4">
            <h2 className="type-title-md whitespace-nowrap text-ink">互传记录</h2>
            <span className="text-[12px] whitespace-nowrap text-muted">最近 3 条 · 仅本机</span>
          </div>
          <div className="divide-y divide-hairline-soft border-t border-hairline-soft">
            {TRANSFER_RECORDS.map((r) => (
              <div key={r.name} className="flex items-center gap-3 px-5 py-3">
                {r.direction === 'send' ? (
                  <ArrowUpRight className="h-4 w-4 shrink-0 text-primary" />
                ) : (
                  <ArrowDownLeft className="h-4 w-4 shrink-0 text-accent-teal" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] text-ink">{r.name}</div>
                  <div className="text-[11.5px] text-muted-soft">
                    {r.direction === 'send' ? '发送到' : '接收自'} {r.peer}
                  </div>
                </div>
                <span className="ut-tnum w-16 text-right text-[12px] text-muted">{r.size}</span>
                <span className="w-24 text-right text-[12px] text-muted-soft">{r.time}</span>
                <Badge tone="success" dot>
                  已完成
                </Badge>
              </div>
            ))}
          </div>
        </Card>

        <Card className="col-span-1 min-w-0 overflow-hidden p-5 [@container_main_(min-width:760px)]:col-span-5">
          <h2 className="type-title-md whitespace-nowrap text-ink">规则说明</h2>
          <p className="mt-0.5 text-[12px] text-muted">这个插件怎么找到设备、怎么传文件</p>
          <div className="mt-3 space-y-3">
            {RULES.map((rule) => {
              const RuleIcon = rule.icon
              return (
                <div key={rule.title} className="flex items-start gap-2.5">
                  <RuleIcon className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={1.8} />
                  <div>
                    <div className="text-[13px] text-ink">{rule.title}</div>
                    <p className="mt-0.5 text-[12px] leading-[1.55] text-muted">{rule.text}</p>
                  </div>
                </div>
              )
            })}
          </div>
          <div className="mt-4 border-t border-hairline-soft pt-3 font-mono text-[11.5px] text-muted-soft">
            UDP 52130 发现 · TCP 52131 传输 · 无云端账号
          </div>
        </Card>
      </div>

      <p className="mt-4 text-[12px] text-muted-soft">官方示范插件 · 宿主 Token 注入 · Phase 0 原型（不发起真实网络请求）</p>

      <Modal
        open={dirOpen}
        onClose={() => setDirOpen(false)}
        title="更改接收目录"
        description="对方确认接收的文件会保存到这个目录。"
        width={520}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDirOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={saveDir}>
              保存
            </Button>
          </>
        }
      >
        <Field label="接收目录" htmlFor="lan-dir-input" hint="本机可写目录 · 建议单独建一个文件夹">
          <Input id="lan-dir-input" value={dirDraft} onChange={(e) => setDirDraft(e.target.value)} placeholder="D:\UsefulTool\LanShare\接收文件" />
        </Field>
      </Modal>
    </div>
  )
}
