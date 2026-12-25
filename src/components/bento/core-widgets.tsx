import { useEffect, useState } from 'react'
import { Code2, Image as ImageIcon, Link2, Type } from 'lucide-react'
import { ENGINE_IDS, ENGINE_LABELS } from '../../lib/app-config'
import { useApp } from '../../lib/app-context'
import { bridge, isTauri, type Aria2Task, type ProxyState } from '../../lib/bridge'
import { PLUGIN_META, PLUGIN_ROUTE_KEYS } from '../../lib/routes'
import { pluginPolicyViolation } from '../../lib/plugin-policy'
import { RingGauge } from '../charts'
import { Progress, StatusDot, cn } from '../ui'
import { WIDGET_BUTTON_CLASS, WidgetShell, fireWidgetAction } from './widget-shell'
import type { WidgetViewProps } from './widget-definitions'

/* --------------------------------------------------------------------------
   core.proxy — 系统代理
   -------------------------------------------------------------------------- */

const PROXY_MODE_OPTIONS = [
  { id: 'rule', label: '规则' },
  { id: 'global', label: '全局' },
  { id: 'direct', label: '直连' },
] as const

type ProxyMode = (typeof PROXY_MODE_OPTIONS)[number]['id']

function isProxyMode(value: string): value is ProxyMode {
  return PROXY_MODE_OPTIONS.some((option) => option.id === value)
}

export function ProxyWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [mode, setMode] = useState<ProxyMode>('rule')
  const [nodeName, setNodeName] = useState('香港 01 · IPLC')
  const [latencyMs, setLatencyMs] = useState<number | null>(42)
  const [connected, setConnected] = useState(true)
  const [tunEnabled, setTunEnabled] = useState(true)
  const [systemProxyEnabled, setSystemProxyEnabled] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const wide = width >= 2

  const applyState = (state: ProxyState) => {
    if (isProxyMode(state.mode)) setMode(state.mode)
    setNodeName(state.selectedNode || '香港 01 · IPLC')
    const selected = state.nodes.find((node) => node.name === state.selectedNode)
    const alive = state.nodes.find((node) => node.alive && typeof node.latencyMs === 'number')
    const measured = state.nodes.find((node) => typeof node.latencyMs === 'number')
    const nextLatency = selected?.latencyMs ?? alive?.latencyMs ?? measured?.latencyMs
    setLatencyMs(typeof nextLatency === 'number' ? nextLatency : null)
    setConnected(state.running || state.systemProxyEnabled)
    setTunEnabled(state.tunEnabled)
    setSystemProxyEnabled(state.systemProxyEnabled)
  }

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    let stop: (() => void) | undefined
    const apply = (state: ProxyState) => {
      if (active) applyState(state)
    }
    void bridge.proxy.getState().then(apply).catch(() => undefined)
    void bridge.proxy.onStatus(apply).then((off) => (stop = off)).catch(() => undefined)
    return () => {
      active = false
      stop?.()
    }
  }, [])

  const changeMode = (next: ProxyMode, label: string) => {
    setMode(next)
    fireWidgetAction(onAction, 'set-mode', { mode: next })
    if (isTauri()) {
      void bridge.proxy
        .setMode(next)
        .then((state) => {
          applyState(state)
          toast(`代理模式已切换：${label}`)
        })
        .catch((err) => {
          toast(`代理模式切换失败：${String(err)}`, 'error')
          void bridge.proxy.getState().then(applyState).catch(() => undefined)
        })
      return
    }
    toast(`代理模式已切换：${label}`)
  }

  const refreshLatency = () => {
    fireWidgetAction(onAction, 'refresh-latency')
    if (isTauri()) {
      setRefreshing(true)
      void bridge.proxy
        .delayTest()
        .then((nodes) => {
          const target =
            nodes.find((node) => node.name === nodeName) ??
            nodes.find((node) => node.alive && typeof node.latencyMs === 'number') ??
            nodes.find((node) => typeof node.latencyMs === 'number')
          if (target && typeof target.latencyMs === 'number') {
            setLatencyMs(target.latencyMs)
            toast(`延迟已刷新：${target.latencyMs} ms`, 'info')
          } else {
            toast('延迟测试完成，暂无可用结果', 'info')
          }
        })
        .catch((err) => toast(`延迟刷新失败：${String(err)}`, 'error'))
        .finally(() => setRefreshing(false))
      return
    }
    toast('延迟已刷新：42 ms', 'info')
  }

  const latencyText = latencyMs === null ? '—' : `${latencyMs} ms`
  const connectionText = tunEnabled
    ? 'mihomo · TUN 已接管'
    : `mihomo · 系统代理已${systemProxyEnabled ? '开启' : '关闭'}`

  const modeButtons = (
    <div className={cn('grid grid-cols-3 gap-1', wide && 'w-full')}>
      {PROXY_MODE_OPTIONS.map((option) => {
        const active = mode === option.id
        return (
          <button
            key={option.id}
            type="button"
            data-testid={`proxy-mode-${option.id}`}
            data-widget-action="set-mode"
            data-active={active ? 'true' : 'false'}
            aria-pressed={active}
            onClick={() => changeMode(option.id, option.label)}
            className={cn(
              WIDGET_BUTTON_CLASS,
              'h-6 px-0 text-[12px]',
              active ? 'border-transparent font-medium' : 'text-body',
            )}
            style={active ? { backgroundColor: 'var(--widget-accent)', color: 'var(--c-on-primary)' } : undefined}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )

  if (wide) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-4">
          <div className="min-w-0 flex-1">
            <div className="text-[11.5px] leading-4 text-muted">当前节点</div>
            <div data-testid="proxy-widget-node" className="truncate text-[15px] font-medium leading-5 text-ink">
              {nodeName}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11.5px] leading-4 text-muted">
              <span data-testid="proxy-widget-status" className="inline-flex items-center gap-1">
                <StatusDot color={connected ? 'success' : 'muted'} /> {connected ? '已连接' : '未连接'}
              </span>
              <span>·</span>
              <span>
                延迟{' '}
                <span data-testid="proxy-widget-latency" className="ut-tnum font-medium" style={{ color: 'var(--widget-accent)' }}>
                  {latencyText}
                </span>
              </span>
              <span>·</span>
              <span>规则分流</span>
            </div>
          </div>
          <div className="flex w-[200px] shrink-0 flex-col gap-1.5">
            {modeButtons}
            <div className="flex items-center justify-between gap-1">
              <span data-testid="proxy-widget-connection" className="truncate text-[11px] leading-4 text-muted">
                {connectionText}
              </span>
              <button
                type="button"
                data-testid="proxy-refresh-latency"
                data-widget-action="refresh-latency"
                disabled={refreshing}
                onClick={refreshLatency}
                className={cn(WIDGET_BUTTON_CLASS, 'h-5 px-1.5 text-[11px]')}
              >
                {refreshing ? '测速中…' : '刷新延迟'}
              </button>
            </div>
          </div>
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 flex-col justify-between gap-1">
        {modeButtons}
        <div className="flex items-center justify-between gap-2 text-[11.5px] leading-4 text-muted">
          <span data-testid="proxy-widget-status" className="inline-flex min-w-0 items-center gap-1.5">
            <StatusDot color={connected ? 'success' : 'muted'} /> {connected ? '已连接' : '未连接'}
          </span>
          <span className="shrink-0">
            延迟{' '}
            <span data-testid="proxy-widget-latency" className="ut-tnum font-medium" style={{ color: 'var(--widget-accent)' }}>
              {latencyText}
            </span>
          </span>
        </div>
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   core.memory — 内存清理
   -------------------------------------------------------------------------- */

const MEMORY_TOTAL_GB = 31.9
const MEMORY_INITIAL_PERCENT = 37
const MEMORY_RELEASED_PERCENT = 29.5

function memoryUsedGb(percent: number): string {
  return ((MEMORY_TOTAL_GB * percent) / 100).toFixed(1)
}

export function MemoryWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [percent, setPercent] = useState(MEMORY_INITIAL_PERCENT)
  const [telemetryLabel, setTelemetryLabel] = useState<string | null>(null)
  const [cacheLabel, setCacheLabel] = useState<string | null>(null)
  const [releasedLabel, setReleasedLabel] = useState<string | null>(null)
  const released = releasedLabel !== null || (!isTauri() && percent < MEMORY_INITIAL_PERCENT)
  const wide = width >= 2
  const used = telemetryLabel ?? memoryUsedGb(percent)

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    let stop: (() => void) | undefined
    const apply = (t: { usagePercent: number; usedMb: number; totalMb: number; systemCacheMb?: number }) => {
      if (!active) return
      setPercent(Math.round(t.usagePercent * 10) / 10)
      setTelemetryLabel(`${(t.usedMb / 1024).toFixed(1)} / ${(t.totalMb / 1024).toFixed(1)} GB`)
      if (typeof t.systemCacheMb === 'number') setCacheLabel(`${(t.systemCacheMb / 1024).toFixed(1)} GB`)
    }
    void bridge.memory.getTelemetry().then(apply).catch(() => undefined)
    void bridge.memory.onTelemetry(apply).then((off) => (stop = off)).catch(() => undefined)
    return () => {
      active = false
      stop?.()
    }
  }, [])

  const release = () => {
    fireWidgetAction(onAction, 'release-memory')
    if (isTauri()) {
      void bridge.memory
        .cleanNow()
        .then((result) => {
          setPercent(Math.round(result.after.usagePercent * 10) / 10)
          setTelemetryLabel(`${(result.after.usedMb / 1024).toFixed(1)} / ${(result.after.totalMb / 1024).toFixed(1)} GB`)
          if (typeof result.after.systemCacheMb === 'number') setCacheLabel(`${(result.after.systemCacheMb / 1024).toFixed(1)} GB`)
          const freedGb = (result.freedMb / 1024).toFixed(1)
          const standbyGb = ((result.standbyFreedMb ?? 0) / 1024).toFixed(1)
          setReleasedLabel(`${freedGb} GB`)
          toast(`已释放 ${freedGb} GB · 待机/系统缓存 ${standbyGb} GB · MemReduct 级 Win32 清理`)
        })
        .catch((err) => toast(`内存清理失败：${String(err)}`, 'error'))
      return
    }
    if (!released) {
      setPercent(MEMORY_RELEASED_PERCENT)
      toast('已释放 2.4 GB · 工作集与系统缓存已清理')
    } else {
      toast('内存已是最佳状态，无需重复清理', 'info')
    }
  }

  const releaseButton = (
    <button
      type="button"
      data-testid="core-memory-release"
      data-widget-action="release-memory"
      onClick={release}
      className={cn(WIDGET_BUTTON_CLASS, 'border-transparent font-medium')}
      style={{ backgroundColor: 'var(--widget-accent)', color: 'var(--c-on-primary)' }}
    >
      {released ? '已释放' : '释放'}
    </button>
  )

  if (wide) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-4">
          <RingGauge
            value={percent}
            size={82}
            stroke={7}
            color="var(--widget-accent)"
            trackColor="var(--c-hairline)"
            ariaLabel={`内存占用 ${percent}%`}
          >
            <span className="ut-tnum text-[19px] font-medium leading-none text-ink">{percent}%</span>
          </RingGauge>
          <div className="min-w-0 flex-1">
            <div className="text-[11.5px] leading-4 text-muted">物理内存</div>
            <div className="ut-tnum text-[22px] font-medium leading-6 text-ink">
              {used} / {MEMORY_TOTAL_GB} GB
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-[11.5px] leading-4 text-muted">
              <span>已用 · 系统缓存 {cacheLabel ?? '2.4 GB'}</span>
              {released && (
                <span className="font-medium" style={{ color: 'var(--widget-accent)' }}>
                  已释放 {releasedLabel ?? '2.4 GB'}
                </span>
              )}
            </div>
            <div className="mt-1.5">{releaseButton}</div>
          </div>
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="ut-tnum type-display-sm leading-none text-ink">{percent}%</div>
          <div className="mt-1 truncate text-[11.5px] leading-4 text-muted">
            {used} / {MEMORY_TOTAL_GB} GB
          </div>
        </div>
        {releaseButton}
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   core.downloads — 活跃下载
   -------------------------------------------------------------------------- */

interface DownloadTask {
  name: string
  pct: number
  speed: string
  size: string
  conns: number
  eta: string
  gid?: string
  status?: string
  speedBps?: number
  remainingBytes?: number
}

const DOWNLOAD_TASKS: DownloadTask[] = [
  {
    name: 'ubuntu-24.04.2-desktop-amd64.iso',
    pct: 68,
    speed: '8.4 MB/s',
    size: '5.9 GB',
    conns: 16,
    eta: '3 分 12 秒',
  },
  {
    name: 'mihomo-latest-windows-amd64.zip',
    pct: 42,
    speed: '3.1 MB/s',
    size: '18.2 MB',
    conns: 4,
    eta: '7 秒',
  },
  {
    name: 'Arch Linux 2024.12.01 x86_64.iso',
    pct: 17,
    speed: '1.2 MB/s',
    size: '1.2 GB',
    conns: 8,
    eta: '18 分 40 秒',
  },
]

const DOWNLOAD_TASK_STATUS_ORDER: Record<string, number> = { active: 0, waiting: 1, paused: 2, error: 3, complete: 4, removed: 5 }

function formatDownloadSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s'
  if (bytesPerSecond >= 1024 ** 2) return `${(bytesPerSecond / 1024 ** 2).toFixed(1)} MB/s`
  if (bytesPerSecond >= 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`
  return `${Math.round(bytesPerSecond)} B/s`
}

function formatDownloadBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${Math.round(bytes)} B`
}

function formatDownloadEta(remainingBytes: number, bytesPerSecond: number): string {
  if (remainingBytes <= 0) return '0 秒'
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '—'
  const secs = Math.ceil(remainingBytes / bytesPerSecond)
  if (secs < 60) return `${secs} 秒`
  if (secs < 3600) return `${Math.floor(secs / 60)} 分 ${secs % 60} 秒`
  return `${Math.floor(secs / 3600)} 小时 ${Math.floor((secs % 3600) / 60)} 分`
}

function toDownloadTasks(list: Aria2Task[]): DownloadTask[] {
  const rank = (status: string) => DOWNLOAD_TASK_STATUS_ORDER[status] ?? 9
  return [...list]
    .sort((a, b) => rank(a.status) - rank(b.status))
    .slice(0, 3)
    .map((task) => {
      const total = task.totalLength || 0
      const completed = task.completedLength || 0
      const remaining = Math.max(total - completed, 0)
      const name = task.name?.trim() || task.files?.[0]?.path?.split(/[\\/]/).pop() || task.gid
      return {
        gid: task.gid,
        status: task.status,
        name,
        pct: total > 0 ? Math.min(100, Math.max(0, Math.round((completed / total) * 100))) : 0,
        speed: formatDownloadSpeed(task.downloadSpeed),
        size: formatDownloadBytes(total),
        conns: task.connections,
        eta: formatDownloadEta(remaining, task.downloadSpeed),
        speedBps: task.downloadSpeed,
        remainingBytes: remaining,
      }
    })
}

function downloadSpeedTotal(tasks: DownloadTask[], paused: Record<number, boolean>, liveSpeed: number | null): string {
  if (typeof liveSpeed === 'number' && Number.isFinite(liveSpeed) && liveSpeed > 0) return formatDownloadSpeed(liveSpeed)
  let sum = 0
  tasks.forEach((task, index) => {
    if (paused[index] || task.status === 'paused') return
    sum += task.speedBps !== undefined ? task.speedBps / 1024 ** 2 : Number.parseFloat(task.speed)
  })
  return `${(Math.round(sum * 10) / 10).toFixed(1)} MB/s`
}

export function DownloadsWidget({ definition, width, height, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [tasks, setTasks] = useState<DownloadTask[]>(DOWNLOAD_TASKS)
  const [paused, setPaused] = useState<Record<number, boolean>>({})
  const [liveSpeed, setLiveSpeed] = useState<number | null>(null)
  const [liveTasksLoaded, setLiveTasksLoaded] = useState(false)
  const tall = height >= 2
  const wide = width >= 3
  const showAll = tall || wide
  const visibleTasks = showAll ? tasks : tasks.slice(0, 2)
  const pausedCount = tasks.filter((task, index) => Boolean(paused[index]) || task.status === 'paused').length
  const activeCount = tasks.length - pausedCount
  const remainingBytesTotal = tasks.reduce((sum, task) => sum + (task.remainingBytes ?? 0), 0)
  const remainingText = liveTasksLoaded ? formatDownloadBytes(remainingBytesTotal) : '2.1 GB'

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    let stop: (() => void) | undefined
    const load = () => {
      void bridge.downloader
        .listTasks()
        .then((list) => {
          if (!active) return
          setTasks(toDownloadTasks(list))
          setLiveTasksLoaded(true)
        })
        .catch(() => undefined)
    }
    load()
    void bridge.downloader
      .onStatus((payload) => {
        if (!active) return
        const snapshot = payload as { downloadSpeed?: number } | null
        if (snapshot && typeof snapshot.downloadSpeed === 'number') setLiveSpeed(snapshot.downloadSpeed)
        load()
      })
      .then((off) => (stop = off))
      .catch(() => undefined)
    return () => {
      active = false
      stop?.()
    }
  }, [])

  const toggle = (index: number, task: DownloadTask) => {
    const next = !(Boolean(paused[index]) || task.status === 'paused')
    setPaused((prev) => ({ ...prev, [index]: next }))
    fireWidgetAction(onAction, 'toggle-task', { index })
    toast(next ? `已暂停：${task.name}` : `继续下载：${task.name}`, 'info')
    if (isTauri() && task.gid) {
      void bridge.downloader
        .taskAction(task.gid, next ? 'pause' : 'unpause')
        .then(() => bridge.downloader.listTasks())
        .then((list) => setTasks(toDownloadTasks(list)))
        .catch((err) => toast(`下载任务操作失败：${String(err)}`, 'error'))
    }
  }

  const renderRows = (items: DownloadTask[]) => (
    <div className="flex min-h-0 flex-col justify-center gap-1.5">
      {items.map((task) => {
        const index = tasks.indexOf(task)
        const isPaused = Boolean(paused[index]) || task.status === 'paused'
        return (
          <div key={task.name} className="flex min-w-0 items-center gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] leading-4 text-ink">{task.name}</span>
                <span className="ut-tnum shrink-0 text-[11.5px] leading-4 text-muted">
                  {task.pct}% · {isPaused ? '已暂停' : task.speed}
                </span>
              </div>
              <Progress value={task.pct} tone="primary" height={4} />
              {showAll && (
                <span className="truncate text-[11px] leading-4 text-muted-soft">
                  {task.size} · {task.conns} 连接 · {task.eta}
                </span>
              )}
            </div>
            <button
              type="button"
              data-testid={`download-toggle-${index}`}
              data-widget-action="toggle-task"
              aria-pressed={isPaused}
              aria-label={`${isPaused ? '继续' : '暂停'} ${task.name}`}
              onClick={() => toggle(index, task)}
              className={WIDGET_BUTTON_CLASS}
            >
              {isPaused ? '继续' : '暂停'}
            </button>
          </div>
        )
      })}
    </div>
  )

  if (wide) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="grid h-full min-h-0 grid-cols-[1.55fr_1fr] gap-4">
          <div className="flex min-h-0 flex-col justify-center">{renderRows(tasks)}</div>
          <div className="flex min-h-0 flex-col justify-center gap-1 border-l border-hairline-soft pl-4">
            {[
              ['总速度', downloadSpeedTotal(tasks, paused, liveSpeed)],
              ['活跃任务', `${activeCount} 个`],
              ['已暂停', `${pausedCount} 个`],
              ['剩余', remainingText],
            ].map(([label, value]) => (
              <div key={label} className="flex items-baseline justify-between gap-3 text-[11.5px] leading-4">
                <span className="text-muted">{label}</span>
                <span className="ut-tnum font-medium text-ink">{value}</span>
              </div>
            ))}
          </div>
        </div>
      </WidgetShell>
    )
  }

  if (tall) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 flex-col gap-2">
          <div className="grid grid-cols-4 gap-2">
            {[
              ['总速度', downloadSpeedTotal(tasks, paused, liveSpeed)],
              ['活跃任务', `${activeCount} 个`],
              ['已暂停', `${pausedCount} 个`],
              ['剩余', remainingText],
            ].map(([label, value]) => (
              <div key={label} className="rounded-md border border-hairline-soft bg-surface-soft px-2 py-1">
                <div className="text-[11px] leading-4 text-muted">{label}</div>
                <div className="ut-tnum truncate text-[13px] font-medium leading-5 text-ink">{value}</div>
              </div>
            ))}
          </div>
          <div className="flex min-h-0 flex-1 flex-col justify-center">{renderRows(tasks)}</div>
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 flex-col justify-between gap-1">
        <div className="flex items-center justify-between text-[11.5px] leading-4 text-muted">
          <span>
            aria2 · <span className="text-ink">{activeCount} 个任务</span>
          </span>
          <span>
            总速度 <span className="ut-tnum text-ink">{downloadSpeedTotal(tasks, paused, liveSpeed)}</span>
          </span>
        </div>
        {renderRows(visibleTasks)}
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   core.clipboard — 最近剪贴板
   -------------------------------------------------------------------------- */

type ClipType = 'text' | 'code' | 'link' | 'image'

interface ClipEntry {
  type: ClipType
  preview: string
  meta: string
}

const CLIPBOARD_ITEMS: ClipEntry[] = [
  { type: 'link', preview: 'https://github.com/LinOcean/useful-tool', meta: 'VS Code · 2 分钟前' },
  { type: 'code', preview: 'pnpm create vite@latest useful-tool -- --template react-ts', meta: 'Windows Terminal · 8 分钟前' },
  { type: 'text', preview: '明天 10:00 组会，3F 东会议室', meta: '微信 · 15 分钟前' },
  { type: 'image', preview: '屏幕截图 1440 × 900', meta: '截图工具 · 23 分钟前' },
  { type: 'text', preview: 'orderNo=UT20261224001&status=paid', meta: '浏览器 · 31 分钟前' },
  { type: 'code', preview: 'Get-Process | Sort-Object CPU -Descending | Select-Object -First 10', meta: 'PowerShell · 52 分钟前' },
]

function ClipTypeIcon({ type }: { type: ClipType }) {
  const className = 'h-3.5 w-3.5 shrink-0 text-muted'
  if (type === 'code') return <Code2 className={className} />
  if (type === 'image') return <ImageIcon className={className} />
  if (type === 'link') return <Link2 className={className} />
  return <Type className={className} />
}

export function ClipboardWidget({ definition, width, height, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const wide = width >= 2
  const tall = height >= 2
  const count = wide && tall ? 6 : tall ? 5 : 3
  const [liveItems, setLiveItems] = useState<Array<{ id: string; type: ClipType; preview: string; meta: string }> | null>(null)

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    let stop: (() => void) | undefined
    const apply = (rows: Array<{ id: string; kind: string; preview: string; content: string; source: string; timestampMs: number }>) => {
      if (!active) return
      const kindOf = (kind: string): ClipType => (kind === 'link' ? 'link' : kind === 'code' ? 'code' : kind === 'image' ? 'image' : 'text')
      setLiveItems(
        rows.slice(0, count).map((row) => {
          const minutes = Math.max(0, Math.round((Date.now() - row.timestampMs) / 60000))
          const time = minutes < 1 ? '刚刚' : minutes < 60 ? `${minutes} 分钟前` : `${Math.floor(minutes / 60)} 小时前`
          return {
            id: row.id,
            type: kindOf(row.kind),
            preview: row.preview || row.content,
            meta: `${row.source || 'unknown'} · ${time}`,
          }
        }),
      )
    }
    void bridge.clipboard.list({ limit: count }).then(apply).catch(() => undefined)
    void bridge.clipboard.onUpdated((rows) => apply(rows)).then((off) => (stop = off)).catch(() => undefined)
    return () => {
      active = false
      stop?.()
    }
  }, [count])

  const items = liveItems ?? CLIPBOARD_ITEMS.slice(0, count)

  const paste = (index: number, preview: string, id?: string) => {
    fireWidgetAction(onAction, 'paste-item', { index })
    if (id && isTauri()) {
      void bridge.clipboard
        .paste(id)
        .then(() => toast(`已回贴：${preview}`))
        .catch((err: unknown) => toast(`回贴失败：${String(err)}`, 'error'))
      return
    }
    toast(`已回贴：${preview}`)
  }

  if (wide && !tall) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="grid h-full min-h-0 grid-cols-3 gap-1.5">
          {items.map((item, index) => (
            <button
              key={item.preview}
              type="button"
              data-testid={`clipboard-item-${index}`}
              data-widget-action="paste-item"
              onClick={() => paste(index, item.preview, (item as { id?: string }).id)}
              className="flex min-w-0 flex-col justify-center gap-1 rounded-md border border-hairline-soft bg-surface-soft px-2 py-1.5 text-left transition-colors hover:bg-surface-card"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ClipTypeIcon type={item.type} />
                <span className="min-w-0 flex-1 truncate text-[11.5px] leading-4 text-ink">{item.preview}</span>
              </span>
              <span className="truncate text-[11px] leading-4 text-muted-soft">{item.meta}</span>
            </button>
          ))}
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 flex-col">
        {wide && tall && (
          <div className="pb-1 text-[11.5px] leading-4 text-muted">最近 {items.length} 条 · 点击任意条目回贴</div>
        )}
        <div className="flex min-h-0 flex-1 flex-col divide-y divide-hairline-soft">
          {items.map((item, index) => (
            <button
              key={item.preview}
              type="button"
              data-testid={`clipboard-item-${index}`}
              data-widget-action="paste-item"
              onClick={() => paste(index, item.preview, (item as { id?: string }).id)}
              className="flex min-w-0 flex-1 items-center gap-2.5 py-1.5 text-left first:pt-0 last:pb-0"
            >
              <ClipTypeIcon type={item.type} />
              <span className="min-w-0 flex-1">
                <span className={cn('block truncate text-[12.5px] leading-4 text-ink', item.type === 'code' && 'font-mono text-[11.5px]')}>
                  {item.preview}
                </span>
                <span className="block truncate text-[11px] leading-4 text-muted-soft">{item.meta}</span>
              </span>
              <span className="shrink-0 text-[11px] text-muted-soft">回贴</span>
            </button>
          ))}
        </div>
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   platform.components — 核心组件
   -------------------------------------------------------------------------- */

const RUNNING_ENGINE_IDS = new Set<string>(['mihomo', 'aria2c', 'openlist'])
const RUNNING_ENGINE_COUNT = ENGINE_IDS.filter((id) => RUNNING_ENGINE_IDS.has(id)).length

export function ComponentsWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const wide = width >= 2

  const runHealth = () => {
    fireWidgetAction(onAction, 'run-health')
    setCheckedAt('刚刚')
    toast(`核心健康检查完成：${RUNNING_ENGINE_COUNT} / ${ENGINE_IDS.length} 个引擎运行中`)
  }

  if (wide) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-4">
          <div className="shrink-0">
            <div className="ut-tnum type-display-sm leading-none text-ink">
              {RUNNING_ENGINE_COUNT} / {ENGINE_IDS.length}
            </div>
            <div className="mt-1 text-[11.5px] leading-4 text-muted">{RUNNING_ENGINE_COUNT} 个运行中</div>
          </div>
          <div className="grid min-w-0 flex-1 grid-cols-3 gap-x-3 gap-y-1">
            {ENGINE_IDS.map((id) => (
              <span key={id} className="flex min-w-0 items-center gap-1.5 text-[11.5px] leading-4 text-muted">
                <StatusDot color={RUNNING_ENGINE_IDS.has(id) ? 'success' : 'muted'} />
                <span className="truncate">{ENGINE_LABELS[id]}</span>
              </span>
            ))}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <button
              type="button"
              data-testid="components-run-health"
              data-widget-action="run-health"
              onClick={runHealth}
              className={WIDGET_BUTTON_CLASS}
            >
              核心健康
            </button>
            {checkedAt && <span className="text-[11px] leading-4 text-muted">已体检 · {checkedAt}</span>}
          </div>
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 flex-col justify-between">
        <div className="flex items-baseline gap-2">
          <span className="ut-tnum type-display-sm leading-none text-ink">
            {RUNNING_ENGINE_COUNT} / {ENGINE_IDS.length}
          </span>
          <span className="text-[11.5px] leading-4 text-muted">个运行中</span>
        </div>
        <div className="flex min-w-0 items-center gap-1">
          {ENGINE_IDS.map((id) => (
            <span key={id} title={`${ENGINE_LABELS[id]}: ${RUNNING_ENGINE_IDS.has(id) ? '运行中' : '未运行'}`}>
              <StatusDot color={RUNNING_ENGINE_IDS.has(id) ? 'success' : 'muted'} />
            </span>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] leading-4 text-muted">{checkedAt ? `已体检 · ${checkedAt}` : '7 个核心引擎'}</span>
          <button
            type="button"
            data-testid="components-run-health"
            data-widget-action="run-health"
            onClick={runHealth}
            className={WIDGET_BUTTON_CLASS}
          >
            核心健康
          </button>
        </div>
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   platform.plugins — 插件
   -------------------------------------------------------------------------- */

export function PluginsWidget({ definition, editing, onAction, onNavigate }: WidgetViewProps) {
  const { config } = useApp()
  const total = PLUGIN_ROUTE_KEYS.length
  const enabledKeys = PLUGIN_ROUTE_KEYS.filter((routeKey) => {
    const meta = PLUGIN_META[routeKey]
    if (config.pluginStates[meta.id]?.enabled === false) return false
    return (
      pluginPolicyViolation(
        { origin: 'builtin', capabilityScope: meta.capabilityScope, nativeBindings: meta.nativeBindings },
        config.pluginTrustMode,
      ) === null
    )
  })
  const enabled = enabledKeys.length
  const enabledSet = new Set<string>(enabledKeys)

  const open = () => {
    fireWidgetAction(onAction, 'open-plugins')
    onNavigate()
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <button
        type="button"
        data-testid="plugins-open"
        data-widget-action="open-plugins"
        onClick={open}
        className="flex h-full w-full min-w-0 items-center gap-2 text-left"
      >
        <span className="min-w-0 flex-1">
          <span data-testid="platform-plugins-count" className="ut-tnum type-display-sm block leading-none text-ink">
            {enabled} / {total}
          </span>
          <span className="mt-1 block text-[11.5px] leading-4 text-muted">已启用插件</span>
          <span className="block truncate text-[11px] leading-4 text-muted-soft">点击进入插件中心</span>
        </span>
        <span className="grid shrink-0 grid-cols-6 gap-[3px]" aria-hidden>
          {PLUGIN_ROUTE_KEYS.map((routeKey) => (
            <span
              key={routeKey}
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: enabledSet.has(routeKey) ? 'var(--c-success)' : 'var(--c-muted-soft)' }}
            />
          ))}
        </span>
      </button>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   platform.logs — 实时日志
   -------------------------------------------------------------------------- */

const LOG_LINES = [
  { t: '14:32:08', lv: 'INFO', mod: 'campus', msg: '心跳 204 OK · 28 ms' },
  { t: '14:32:10', lv: 'INFO', mod: 'proxy', msg: '节点「香港 01 · IPLC」延迟 42 ms' },
  { t: '14:32:14', lv: 'INFO', mod: 'download', msg: 'aria2 任务 3 个 · 12.4 MB/s' },
  { t: '14:32:16', lv: 'WARN', mod: 'plugin', msg: '插件「二维码工具」等待权限确认' },
  { t: '14:32:18', lv: 'INFO', mod: 'kernel', msg: 'mihomo 内存 28.4 MB · 运行 3h 24m' },
  { t: '14:32:21', lv: 'INFO', mod: 'memory', msg: '内存清理完成 · 释放 2.4 GB' },
  { t: '14:32:25', lv: 'INFO', mod: 'clipboard', msg: '剪贴板历史已写入 · 6 条' },
  { t: '14:32:31', lv: 'ERROR', mod: 'startup', msg: '启动项扫描失败：拒绝访问 (0x80070005)' },
]

function LogLine({ line }: { line: (typeof LOG_LINES)[number] }) {
  return (
    <div className="grid grid-cols-[50px_36px_58px_1fr] items-baseline gap-1.5 whitespace-nowrap font-mono text-[11.5px] leading-[1.5]">
      <span className="text-muted">{line.t}</span>
      <span className={cn('font-medium', line.lv === 'WARN' ? 'text-accent-amber' : line.lv === 'ERROR' ? 'text-error' : 'text-accent-teal')}>
        {line.lv}
      </span>
      <span className="text-muted">{line.mod}</span>
      <span className="truncate text-ink">{line.msg}</span>
    </div>
  )
}

export function LogsWidget({ definition, width, height, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [paused, setPaused] = useState(false)
  const wide = width >= 3
  const tall = height >= 2
  const visibleCount = tall || wide ? 8 : 4
  const visibleLines = LOG_LINES.slice(0, visibleCount)

  const toggle = () => {
    const next = !paused
    setPaused(next)
    fireWidgetAction(onAction, 'pause-log', { paused: next })
    toast(next ? '实时日志已暂停' : '实时日志继续', 'info')
  }

  const headerExtra = (
    <span className="flex shrink-0 items-center gap-1.5">
      <span className="inline-flex items-center gap-1 text-[11px] leading-4 text-muted">
        <span
          className={cn('inline-block h-1.5 w-1.5 rounded-full', !paused && 'ut-pulse')}
          style={{ backgroundColor: paused ? 'var(--c-muted-soft)' : 'var(--c-accent-teal)' }}
        />
        {paused ? '已暂停' : '实时'}
      </span>
      <button
        type="button"
        data-testid="logs-pause-toggle"
        data-widget-action="pause-log"
        aria-pressed={paused}
        onClick={toggle}
        className={cn(WIDGET_BUTTON_CLASS, 'h-5 px-1.5 text-[11px]')}
      >
        {paused ? '继续' : '暂停'}
      </button>
    </span>
  )

  if (wide) {
    const left = visibleLines.slice(0, 4)
    const right = visibleLines.slice(4, 8)
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing} headerExtra={headerExtra}>
        <div className="grid h-full min-h-0 grid-cols-2 gap-x-5 overflow-hidden">
          <div className="flex min-h-0 flex-col justify-center gap-0.5">
            {left.map((line) => (
              <LogLine key={line.t + line.msg} line={line} />
            ))}
          </div>
          <div className="flex min-h-0 flex-col justify-center gap-0.5 border-l border-hairline-soft pl-4">
            {right.map((line) => (
              <LogLine key={line.t + line.msg} line={line} />
            ))}
          </div>
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing} headerExtra={headerExtra}>
      <div className="flex h-full min-h-0 flex-col justify-center gap-0.5 overflow-hidden">
        {visibleLines.map((line) => (
          <LogLine key={line.t + line.msg} line={line} />
        ))}
      </div>
    </WidgetShell>
  )
}

export const CORE_WIDGET_COMPONENTS = {
  'core.proxy': ProxyWidget,
  'core.memory': MemoryWidget,
  'core.downloads': DownloadsWidget,
  'core.clipboard': ClipboardWidget,
  'platform.components': ComponentsWidget,
  'platform.plugins': PluginsWidget,
  'platform.logs': LogsWidget,
} satisfies Record<string, (props: WidgetViewProps) => unknown>
