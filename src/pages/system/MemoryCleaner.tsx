import { useEffect, useRef, useState, type ComponentType } from 'react'
import {
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  Keyboard,
  Layers,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Square,
  SquareCheck,
  Timer,
  Zap,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import { MEMORY_AREA_IDS, MEMORY_AREA_LABELS, type MemoryAreaId, type MemoryCleanConfig } from '../../lib/app-config'
import {
  bridge,
  isTauri,
  type MemoryAreaResult,
  type MemoryCleanResult,
  type MemoryHistoryEntry,
  type MemoryTelemetry,
} from '../../lib/bridge'
import {
  Badge,
  Button,
  Card,
  Divider,
  Kbd,
  PageHeader,
  Progress,
  SectionHeading,
  Slider,
  Switch,
  Tabs,
  TerminalWindow,
  cn,
} from '../../components/ui'
import { RingGauge } from '../../components/charts'

type Phase = 'idle' | 'releasing' | 'released'

const TOTAL_GB = 31.9
const BASE_USED_GB = 11.8
const RELEASE_STEPS = ['枚举进程工作集…', '调用 EmptyWorkingSet…', '回收待机列表…']

interface BreakdownRow {
  id: MemoryAreaId
  gb: number
  pct: number
  tone: 'teal' | 'primary' | 'warning'
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
}

const BREAKDOWN: BreakdownRow[] = [
  { id: 'working_set', gb: 1.4, pct: 58, tone: 'teal', icon: Layers },
  { id: 'system_file_cache', gb: 0.5, pct: 21, tone: 'primary', icon: Database },
  { id: 'standby_list', gb: 0.2, pct: 8, tone: 'warning', icon: Zap },
  { id: 'low_priority_standby_list', gb: 0.2, pct: 8, tone: 'primary', icon: Layers },
  { id: 'modified_page_list', gb: 0.1, pct: 5, tone: 'teal', icon: Database },
]

const formatGb = (value: number) => `${value.toFixed(1)} GB`

const SCHEDULE_TABS = [
  { id: 'off', label: '关闭' },
  { id: 'daily', label: '每天' },
  { id: 'interval', label: '每 30 分钟' },
]

const SCHEDULE_HINT: Record<string, string> = {
  off: '未开启定时清理',
  daily: '每天 04:00 自动释放一次',
  interval: '每 30 分钟检查并释放一次',
}

type Trigger = '手动释放' | '阈值自动' | '定时清理'

interface HistoryEntry {
  id: string
  time: string
  trigger: Trigger
  freed: string
  before: number
  after: number
  duration: string
}

const INITIAL_HISTORY: HistoryEntry[] = [
  { id: 'h-1', time: '今天 14:32', trigger: '手动释放', freed: '2.4 GB', before: 37, after: 29.5, duration: '1.2 s' },
  { id: 'h-2', time: '今天 09:15', trigger: '阈值自动', freed: '2.1 GB', before: 86, after: 79, duration: '0.9 s' },
  { id: 'h-3', time: '昨天 23:40', trigger: '定时清理', freed: '1.8 GB', before: 71, after: 65, duration: '1.4 s' },
]

const TRIGGER_TONE: Record<Trigger, 'coral' | 'amber' | 'neutral'> = {
  手动释放: 'coral',
  阈值自动: 'amber',
  定时清理: 'neutral',
}

const roundPercent = (value: number) => Math.round(value * 10) / 10

const formatFreedMb = (freedMb: number) => {
  if (!Number.isFinite(freedMb) || freedMb <= 0) return '0 MB'
  return freedMb >= 1024 ? `${(freedMb / 1024).toFixed(1)} GB` : `${Math.round(freedMb)} MB`
}

/**
 * bridge 的 `normalizeMemoryCleanResult` 只保留旧契约字段；后端新增的
 * elevated/cacheAvailable/standbyAvailable 在普通清理路径可能被折叠。这里同时
 * 支持原始 helper 返回（一键提权路径）和 memory.rs 的 `status="degraded"` 语义。
 */
type RichMemoryCleanResult = MemoryCleanResult & {
  elevated?: boolean
  cacheAvailable?: boolean
  standbyAvailable?: boolean
}

interface MemoryCleanAvailability {
  elevated: boolean
  cacheAvailable: boolean
  standbyAvailable: boolean
  degraded: boolean
}

const memoryCleanAvailability = (result: MemoryCleanResult | null): MemoryCleanAvailability => {
  if (!result) {
    return { elevated: true, cacheAvailable: true, standbyAvailable: true, degraded: false }
  }
  const rich = result as RichMemoryCleanResult
  const statusDegraded = result.status === 'degraded'
  const elevated = rich.elevated ?? !statusDegraded
  const cacheAvailable =
    rich.cacheAvailable ?? (!statusDegraded && typeof result.cacheFreedMb === 'number')
  const standbyAvailable =
    rich.standbyAvailable ?? (!statusDegraded && typeof result.standbyFreedMb === 'number')
  return {
    elevated,
    cacheAvailable,
    standbyAvailable,
    degraded: !elevated || !cacheAvailable || !standbyAvailable,
  }
}

const numberOrUndefined = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const telemetryFromHelperSnapshot = (raw: unknown): MemoryTelemetry | null => {
  if (!raw || typeof raw !== 'object') return null
  const snapshot = raw as Record<string, unknown>
  const totalMb = numberOrUndefined(snapshot.totalMb)
  const availableMb = numberOrUndefined(snapshot.availableMb)
  if (totalMb === undefined || availableMb === undefined || totalMb <= 0) return null
  const usedMb = Math.max(0, totalMb - availableMb)
  return {
    totalMb,
    usedMb,
    availableMb,
    usagePercent: Math.round((usedMb / totalMb) * 1000) / 10,
    systemCacheMb: numberOrUndefined(snapshot.cacheMb) ?? 0,
    standbyEstimateMb: numberOrUndefined(snapshot.standbyMb) ?? 0,
    modifiedMb: 0,
    processCount: 0,
    timestampMs: Date.now(),
    source: 'windows',
    cacheMb: numberOrUndefined(snapshot.cacheMb),
    standbyMb: numberOrUndefined(snapshot.standbyMb),
  }
}

const helperAreaResults = (raw: unknown): MemoryAreaResult[] => {
  if (!Array.isArray(raw)) return []
  return raw.map((entry) => {
    if (typeof entry === 'string') return { area: entry, ok: true, message: '已完成' }
    const item = (entry ?? {}) as Record<string, unknown>
    return {
      area: String(item.area ?? ''),
      ok: Boolean(item.ok ?? false),
      message: String(item.message ?? ''),
    }
  })
}

/** 把 ut-helper 的原始 `memory.clean` data 转成页面统一的 MemoryCleanResult。 */
const memoryCleanResultFromHelper = (
  raw: unknown,
  areas: string[],
  elapsedMs: number,
): RichMemoryCleanResult => {
  const data = (raw ?? {}) as Record<string, unknown>
  const before = telemetryFromHelperSnapshot(data.before)
  const after = telemetryFromHelperSnapshot(data.after)
  if (!before || !after) throw new Error('helper 返回的内存快照不完整')
  const cacheFreedMb = numberOrUndefined(data.cacheFreedMb)
  const standbyFreedMb = numberOrUndefined(data.standbyFreedMb)
  const helperAreas = helperAreaResults(data.areas)
  return {
    success: true,
    before,
    after,
    freedMb: Math.max(0, Math.round(numberOrUndefined(data.freedMb) ?? before.usedMb - after.usedMb)),
    cacheFreedMb: cacheFreedMb === undefined ? undefined : Math.max(0, Math.round(cacheFreedMb)),
    standbyFreedMb: standbyFreedMb === undefined ? undefined : Math.max(0, Math.round(standbyFreedMb)),
    areas:
      helperAreas.length > 0
        ? helperAreas
        : areas.map((area) => ({ area, ok: true, message: '已完成' })),
    timestampMs: Date.now(),
    status: typeof data.status === 'string' ? data.status : 'done',
    message: typeof data.message === 'string' ? data.message : '深度内存清理完成',
    elapsedMs,
    areasStatus: data.areasStatus,
    elevated: data.elevated === true,
    cacheAvailable: data.cacheAvailable === true,
    standbyAvailable: data.standbyAvailable === true,
  }
}

const pad2 = (value: number) => String(value).padStart(2, '0')

const formatHistoryTime = (timestampMs: number) => {
  const date = new Date(timestampMs)
  if (Number.isNaN(date.getTime())) return '刚刚'
  const hhmm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return `今天 ${hhmm}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${hhmm}`
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hhmm}`
}

const formatClockTime = (timestampMs: number) => {
  const date = new Date(timestampMs)
  if (Number.isNaN(date.getTime())) return '--:--:--'
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

const historyFromResult = (result: MemoryCleanResult): HistoryEntry => ({
  id: `live-${result.timestampMs}`,
  time: '刚刚',
  trigger: '手动释放',
  freed: formatFreedMb(result.freedMb),
  before: roundPercent(result.before.usagePercent),
  after: roundPercent(result.after.usagePercent),
  duration: result.elapsedMs != null ? `${(result.elapsedMs / 1000).toFixed(1)} s` : '—',
})

const mapMemoryHistory = (rows: MemoryHistoryEntry[], totalMb: number): HistoryEntry[] =>
  [...rows]
    .sort((a, b) => b.timestampMs - a.timestampMs)
    .slice(0, 3)
    .map((row, index) => {
      const after = roundPercent(row.percent)
      const delta = totalMb > 0 ? (row.freedMb / totalMb) * 100 : 0
      return {
        id: `live-${row.timestampMs}-${index}`,
        time: formatHistoryTime(row.timestampMs),
        trigger: '手动释放' as const,
        freed: formatFreedMb(row.freedMb),
        before: roundPercent(Math.min(100, after + delta)),
        after,
        duration: '—',
      }
    })

export function MemoryCleaner() {
  const { toast, config, updateConfig } = useApp()
  const [phase, setPhase] = useState<Phase>('idle')
  const [percent, setPercent] = useState(37)
  const [step, setStep] = useState(0)
  const [history, setHistory] = useState<HistoryEntry[]>(INITIAL_HISTORY)
  const [realTelemetry, setRealTelemetry] = useState<MemoryTelemetry | null>(null)
  const [cleanResult, setCleanResult] = useState<MemoryCleanResult | null>(null)
  const timers = useRef<number[]>([])
  const phaseRef = useRef<Phase>('idle')
  const { autoClean, threshold, schedule } = config.memoryClean
  const selectedAreas = config.memoryClean.areas
  const selectedCount = selectedAreas.length
  const selectedBreakdown = BREAKDOWN.filter((row) => selectedAreas.includes(row.id))
  const reclaimGb = selectedBreakdown.reduce((sum, row) => sum + row.gb, 0)
  const reclaimLabel = formatGb(reclaimGb)
  const afterUsedGb = Math.max(0, BASE_USED_GB - reclaimGb)
  const afterPercent = Math.round((afterUsedGb / TOTAL_GB) * 1000) / 10
  const releaseMid1 = Math.round(37 - (37 - afterPercent) * 0.4)
  const releaseMid2 = Math.round(37 - (37 - afterPercent) * 0.8)
  const live = isTauri() && realTelemetry ? realTelemetry : null
  const liveResult = isTauri() && cleanResult ? cleanResult : null
  const totalGb = live ? live.totalMb / 1024 : TOTAL_GB
  const displayAfterPercent = liveResult ? roundPercent(liveResult.after.usagePercent) : afterPercent
  const displayBeforePercent = liveResult ? roundPercent(liveResult.before.usagePercent) : 37
  const displayFreedLabel = liveResult ? formatFreedMb(liveResult.freedMb) : reclaimLabel
  const liveAvailability = memoryCleanAvailability(liveResult)
  const degradedResult = liveResult ? liveAvailability.degraded : false
  const displayCacheFreedLabel =
    liveResult && liveAvailability.cacheAvailable ? formatFreedMb(liveResult.cacheFreedMb ?? 0) : null
  const displayStandbyFreedLabel =
    liveResult && liveAvailability.standbyAvailable ? formatFreedMb(liveResult.standbyFreedMb ?? 0) : null

  useEffect(() => {
    return () => {
      for (const t of timers.current) window.clearTimeout(t)
    }
  }, [])

  useEffect(() => {
    phaseRef.current = phase
  }, [phase])

  /* Phase 2A：Tauri 桌面端接入真实内存遥测；纯浏览器演示模式保持原样。 */
  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    let unsubscribe: (() => void) | undefined

    const applyTelemetry = (next: MemoryTelemetry) => {
      if (cancelled) return
      setRealTelemetry(next)
      if (phaseRef.current !== 'releasing') setPercent(roundPercent(next.usagePercent))
    }

    void (async () => {
      let totalMb = 0
      try {
        const next = await bridge.memory.getTelemetry()
        if (cancelled) return
        applyTelemetry(next)
        totalMb = next.totalMb
      } catch {
        /* 遥测不可用时保留演示数据 */
      }
      try {
        const rows = await bridge.memory.history()
        if (!cancelled) setHistory(mapMemoryHistory(rows, totalMb))
      } catch {
        /* 历史不可用时保留演示数据 */
      }
    })()

    void bridge.memory
      .onTelemetry((next) => applyTelemetry(next))
      .then((off) => {
        if (cancelled) off()
        else unsubscribe = off
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [])

  const patchMemoryClean = (patch: Partial<MemoryCleanConfig>) => {
    updateConfig((prev) => ({
      ...prev,
      memoryClean: { ...prev.memoryClean, ...patch },
    }))
  }

  const toggleArea = (id: MemoryAreaId) => {
    const checked = selectedAreas.includes(id)
    if (checked && selectedAreas.length === 1) {
      toast('请至少选择一个清理区域', 'warning')
      return
    }
    const next = MEMORY_AREA_IDS.filter((areaId) => (areaId === id ? !checked : selectedAreas.includes(areaId)))
    patchMemoryClean({ areas: next })
  }

  const handleRelease = () => {
    if (selectedCount === 0) {
      toast('请至少选择一个清理区域', 'warning')
      return
    }
    if (phase === 'releasing') return
    if (phase === 'released') {
      toast('内存已处于低位，无需重复清理', 'info')
      return
    }
    setPhase('releasing')
    setStep(0)

    if (isTauri()) {
      timers.current.push(window.setTimeout(() => setStep(1), 320))
      timers.current.push(window.setTimeout(() => setStep(2), 640))
      timers.current.push(
        window.setTimeout(() => {
          void bridge.app
            .setConfig(config)
            .catch(() => undefined)
            .then(() => bridge.memory.cleanNow(selectedAreas))
            .then((result) => {
              if (result.success === false) {
                const message = result.message || '内存清理失败'
                setPhase('idle')
                setStep(0)
                toast(message, message.toUpperCase().includes('UAC') ? 'warning' : 'error')
                return
              }
              setCleanResult(result)
              setRealTelemetry(result.after)
              setPercent(roundPercent(result.after.usagePercent))
              setPhase('released')
              const availability = memoryCleanAvailability(result)
              toast(
                availability.degraded
                  ? `已释放 ${formatFreedMb(result.freedMb)} · 系统缓存/待机：未提权跳过`
                  : `已释放 ${formatFreedMb(result.freedMb)} · 系统缓存 ${formatFreedMb(result.cacheFreedMb ?? 0)} / 待机 ${formatFreedMb(result.standbyFreedMb ?? 0)}`,
                availability.degraded ? 'warning' : 'success',
              )
              setHistory((prev) => [historyFromResult(result), ...prev].slice(0, 3))
              void bridge.memory
                .history()
                .then((rows) => {
                  if (rows.length > 0) setHistory(mapMemoryHistory(rows, result.after.totalMb))
                })
                .catch(() => undefined)
            })
            .catch((error: unknown) => {
              const message = error instanceof Error ? error.message : String(error)
              setPhase('idle')
              setStep(0)
              toast(message || '内存清理失败', message.toUpperCase().includes('UAC') ? 'warning' : 'error')
            })
        }, 1150),
      )
      return
    }

    timers.current.push(window.setTimeout(() => setStep(1), 320))
    timers.current.push(window.setTimeout(() => { setStep(2); setPercent(releaseMid1) }, 640))
    timers.current.push(window.setTimeout(() => setPercent(releaseMid2), 880))
    timers.current.push(
      window.setTimeout(() => {
        setPhase('released')
        setPercent(afterPercent)
        toast(`已释放 ${reclaimLabel}`)
        setHistory((prev) =>
          [
            { id: `now-${Date.now()}`, time: '刚刚', trigger: '手动释放' as const, freed: reclaimLabel, before: 37, after: afterPercent, duration: '1.2 s' },
            ...prev,
          ].slice(0, 3),
        )
      }, 1150),
    )
  }

  /** 一键提权深度清理：直接调用 ut-helper 的 memory.clean（helper_call 会走 UAC）。 */
  const handleElevateDeepClean = () => {
    if (!isTauri()) {
      toast('一键提权深度清理仅在桌面端可用', 'info')
      return
    }
    if (phase === 'releasing') return
    if (selectedCount === 0) {
      toast('请至少选择一个清理区域', 'warning')
      return
    }
    setPhase('releasing')
    setStep(0)
    const started = Date.now()
    timers.current.push(window.setTimeout(() => setStep(1), 320))
    timers.current.push(window.setTimeout(() => setStep(2), 680))
    void bridge.helper
      .call('memory.clean', { areas: selectedAreas })
      .then((raw) => {
        const result = memoryCleanResultFromHelper(raw, selectedAreas, Date.now() - started)
        const availability = memoryCleanAvailability(result)
        setCleanResult(result)
        setRealTelemetry(result.after)
        setPercent(roundPercent(result.after.usagePercent))
        setStep(2)
        setPhase('released')
        toast(
          availability.degraded
            ? `已释放 ${formatFreedMb(result.freedMb)} · 系统缓存/待机：未提权跳过`
            : `已释放 ${formatFreedMb(result.freedMb)} · 系统缓存 ${formatFreedMb(result.cacheFreedMb ?? 0)} / 待机 ${formatFreedMb(result.standbyFreedMb ?? 0)}`,
          availability.degraded ? 'warning' : 'success',
        )
        setHistory((prev) => [historyFromResult(result), ...prev].slice(0, 3))
        void bridge.memory
          .getTelemetry()
          .then((next) => setRealTelemetry(next))
          .catch(() => undefined)
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        const uacDeclined = message.includes('E_UAC_DECLINED') || message.toUpperCase().includes('UAC')
        setPhase('idle')
        setStep(0)
        toast(
          uacDeclined ? `用户取消了管理员授权，深度清理未执行：${message}` : message || '提权深度清理失败',
          uacDeclined ? 'warning' : 'error',
        )
      })
  }

  const handleRefresh = () => {
    if (!isTauri()) {
      toast(`内存状态已刷新：当前占用 ${percent}%`, 'info')
      return
    }
    void bridge.memory
      .getTelemetry()
      .then((next) => {
        setRealTelemetry(next)
        if (phaseRef.current !== 'releasing') setPercent(roundPercent(next.usagePercent))
        toast(`内存状态已刷新：当前占用 ${roundPercent(next.usagePercent)}%`, 'info')
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        toast(`刷新失败：${message}`, 'error')
      })
  }

  const handleAutoToggle = (next: boolean) => {
    patchMemoryClean({ autoClean: next })
    toast(next ? `自动清理已开启：内存超过 ${threshold}% 时自动释放` : '自动清理已关闭', 'info')
  }

  const handleSchedule = (next: string) => {
    patchMemoryClean({ schedule: next })
    if (next !== 'off') toast(`定时清理已设置：${SCHEDULE_HINT[next]}`, 'info')
  }

  const usedGb = live ? live.usedMb / 1024 : phase === 'released' ? afterUsedGb : BASE_USED_GB
  const freeGb = live ? live.availableMb / 1024 : TOTAL_GB - usedGb
  const processLabel = live ? live.processCount.toLocaleString('en-US') : isTauri() ? '—' : '184'
  const handleLabel = live ? (live.handleCount ?? 0).toLocaleString('en-US') : isTauri() ? '—' : '52,118'
  const commitLabel = live
    ? `${((live.commitMb ?? 0) / 1024).toFixed(1)} / ${((live.commitLimitMb ?? 0) / 1024).toFixed(1)} GB`
    : isTauri()
      ? '—'
      : '14.2 / 36.0 GB'
  const snapshotLabel = live ? formatClockTime(live.timestampMs) : isTauri() ? '—' : '14:32:08'

  return (
    <>
      <PageHeader
        eyebrow="系统维护 · MEMORY CLEANER"
        title="内存清理"
        description="看清每一 GB 的去向。选择要清理的 Win32 内存区域，一键回收闲置内存，把被占用的物理内存还给系统。"
        actions={
          <>
            <Button variant="secondary" onClick={handleRefresh}>
              <RefreshCw className="h-4 w-4" />
              刷新状态
            </Button>
            <Button variant="primary" onClick={handleRelease} disabled={phase === 'releasing'}>
              {phase === 'releasing' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {phase === 'releasing' ? '正在释放…' : phase === 'released' ? `已释放 ${displayFreedLabel}` : '一键释放内存'}
            </Button>
          </>
        }
      />

      <section className="grid grid-cols-1 gap-4 [@container_main_(min-width:820px)]:grid-cols-12" aria-label="内存占用与清理规则">
        <Card tone="dark" className="relative col-span-1 min-w-0 overflow-hidden p-5 [@container_main_(min-width:820px)]:col-span-8">
          <div
            aria-hidden
            className="pointer-events-none absolute -right-24 -top-28 h-80 w-80 rounded-full bg-primary/10 blur-3xl"
          />
          <div className="relative flex items-start justify-between gap-4">
            <div>
              <div className="type-caption-upper text-on-dark-soft">物理内存 · PHYSICAL MEMORY</div>
              <h2 className="mt-1 type-title-md text-on-dark">内存占用总览</h2>
            </div>
            <span data-testid="memory-live-source" data-source={isTauri() ? 'tauri' : 'demo'}>
              <Badge tone="teal" dot className="bg-transparent text-accent-teal">
                实时监测
              </Badge>
            </span>
          </div>

          <div className="relative mt-5 flex flex-wrap items-center gap-x-8 gap-y-4">
            <RingGauge
              value={percent}
              size={232}
              stroke={16}
              color="var(--c-accent-teal)"
              trackColor="rgba(250,249,245,0.12)"
              ariaLabel={`内存占用 ${percent}%`}
            >
              <span className="ut-tnum type-display-xl text-on-dark">{percent}%</span>
              <span className="mt-1 text-[12px] text-on-dark-soft">内存占用</span>
            </RingGauge>

            <div className="min-w-[240px] flex-1">
              <div className="type-caption-upper text-on-dark-soft">已用 / 总内存</div>
              <div className="ut-tnum mt-1 type-display-md text-on-dark">
                {usedGb.toFixed(1)} / {totalGb.toFixed(1)} GB
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2.5">
                {[
                  { label: '已用', value: `${usedGb.toFixed(1)} GB` },
                  { label: '可用', value: `${freeGb.toFixed(1)} GB` },
                  { label: '总量', value: `${totalGb.toFixed(1)} GB` },
                ].map((s) => (
                  <div key={s.label} className="rounded-md bg-surface-dark-elevated px-3 py-2">
                    <div className="type-caption-upper text-on-dark-soft">{s.label}</div>
                    <div className="ut-tnum mt-0.5 type-title-sm text-on-dark">{s.value}</div>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex items-center gap-2 text-[12px] text-on-dark-soft">
                <span className="h-1.5 w-1.5 rounded-full bg-accent-teal" aria-hidden />
                {phase === 'released'
                  ? `本轮已回收 ${displayFreedLabel} · 占用已降至 ${displayAfterPercent}%`
                  : isTauri()
                    ? `实时遥测已接入 · 已选 ${selectedCount} 个区域待回收`
                    : `可回收 ${reclaimLabel} · 约当前占用的 ${reclaimGb > 0 ? Math.round((reclaimGb / BASE_USED_GB) * 100) : 0}%`}
              </div>
            </div>
          </div>

          <div className="relative mt-4 rounded-md border border-white/10 bg-surface-dark-elevated px-4 py-3" aria-live="polite">
            {phase === 'releasing' ? (
              <div>
                <div className="flex items-center justify-between gap-3 text-[12.5px]">
                  <span className="text-on-dark">{RELEASE_STEPS[step]}</span>
                  <span className="ut-tnum text-on-dark-soft">{Math.round(((step + 1) / RELEASE_STEPS.length) * 100)}%</span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-pill bg-white/10">
                  <div className="ut-indeterminate h-full w-1/3 rounded-pill bg-accent-teal" />
                </div>
              </div>
            ) : phase === 'released' ? (
              <div className="flex flex-wrap items-center gap-2 text-[13px] text-on-dark">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-accent-teal" />
                <span>
                  已释放 {displayFreedLabel} · 内存占用 {displayBeforePercent}% → {displayAfterPercent}% · 刚刚
                </span>
                {liveResult && degradedResult ? (
                  <>
                    <span className="text-on-dark-soft">· 系统缓存/待机：未提权跳过</span>
                    <Button
                      variant="secondary-on-dark"
                      size="sm"
                      data-testid="memory-elevate-deep-clean"
                      onClick={handleElevateDeepClean}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      一键提权深度清理
                    </Button>
                  </>
                ) : liveResult ? (
                  <span className="text-on-dark-soft">
                    · 系统缓存 {displayCacheFreedLabel} · 待机 {displayStandbyFreedLabel}
                  </span>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-[13px] text-on-dark">
                  <Sparkles className="h-4 w-4 text-accent-teal" />
                  可释放 {reclaimLabel}
                </span>
                <span className="text-[12px] text-on-dark-soft">点击「一键释放内存」按所选区域回收</span>
              </div>
            )}
          </div>

          <div className="relative mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[11.5px] text-on-dark-soft">
            <span className="inline-flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5" />
              进程 {processLabel}
            </span>
            <span>句柄 {handleLabel}</span>
            <span>提交 {commitLabel}</span>
            <span className="ml-auto">快照 {snapshotLabel}</span>
          </div>
        </Card>

        <Card className="col-span-1 min-w-0 flex flex-col p-5 [@container_main_(min-width:820px)]:col-span-4" data-testid="memory-rules-card">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-md bg-surface-card">
              <Timer className="h-4 w-4 text-muted" />
            </span>
            <div className="min-w-0">
              <div className="type-caption-upper text-muted">AUTOMATION</div>
              <h2 className="whitespace-nowrap type-title-md text-ink">清理规则</h2>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="whitespace-nowrap type-title-sm text-ink">自动清理</div>
              <p className="mt-0.5 text-[12px] text-muted">内存占用超过阈值时自动释放</p>
            </div>
            <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
              <span className="text-[12px] text-muted">{autoClean ? '已开启' : '已关闭'}</span>
              <Switch id="memory-auto-clean" checked={autoClean} onChange={handleAutoToggle} label="自动清理" />
            </div>
          </div>

          <div className={cn('mt-4 rounded-md bg-surface-soft p-4 transition-opacity', !autoClean && 'opacity-50')}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="whitespace-nowrap type-caption text-ink">内存阈值自动触发</span>
              <span className="whitespace-nowrap text-[11px] text-muted-soft">达到 {threshold}% 时自动释放</span>
            </div>
            <div data-testid="memory-threshold">
              <Slider
                className="mt-2"
                value={threshold}
                onChange={(value) => patchMemoryClean({ threshold: value })}
                min={60}
                max={95}
                step={1}
                label="内存阈值"
              />
            </div>
            <div data-testid="memory-threshold-scale" className="mt-1 flex items-center justify-between text-[11px] text-muted-soft">
              <span>60%</span>
              <span>95%</span>
            </div>
          </div>

          <div className="mt-5 border-t border-hairline-soft pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="whitespace-nowrap type-title-sm text-ink">定时清理</span>
              <span className="text-[11.5px] text-muted-soft">{SCHEDULE_HINT[schedule]}</span>
            </div>
            <div data-testid="memory-schedule" className="mt-2 flex flex-wrap items-center gap-2">
              <Tabs items={SCHEDULE_TABS} value={schedule} onChange={handleSchedule} size="sm" />
            </div>
          </div>

          <div className="mt-5 border-t border-hairline-soft pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 whitespace-nowrap type-title-sm text-ink">
                <Keyboard className="h-4 w-4 text-muted" />
                全局快捷键
              </span>
              <Badge tone="teal" dot>
                已注册
              </Badge>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5" aria-label="全局快捷键 Ctrl+Shift+M">
                <Kbd>Ctrl</Kbd>
                <span className="text-[11px] text-muted-soft">+</span>
                <Kbd>Shift</Kbd>
                <span className="text-[11px] text-muted-soft">+</span>
                <Kbd>M</Kbd>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0"
                data-testid="memory-shortcut-edit"
                onClick={() => toast('快捷键录制：原型演示，桌面端可重新绑定', 'info')}
              >
                修改
              </Button>
            </div>
            <p className="mt-1 text-[11.5px] text-muted-soft">在任意窗口按下即可呼出「一键释放内存」</p>
          </div>
        </Card>
      </section>

      <Card className="mt-4 p-6" aria-label="可清理区域">
        <SectionHeading
          title="可清理区域（MemReduct 对齐）"
          description="对应 MemReduct 的五类 Win32 可清理区域；点击勾选，选择会随 AppConfig 保存。"
          action={
            <span className="ut-tnum text-[12px] text-muted" data-testid="memory-area-count">
              已选 {selectedCount} / {MEMORY_AREA_IDS.length} 个区域
            </span>
          }
        />
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {MEMORY_AREA_IDS.map((id) => {
            const area = MEMORY_AREA_LABELS[id]
            const checked = selectedAreas.includes(id)
            return (
              <button
                key={id}
                type="button"
                data-testid={`memory-area-${id}`}
                aria-pressed={checked}
                onClick={() => toggleArea(id)}
                className={cn(
                  'flex w-full items-start gap-3 rounded-md border px-4 py-3 text-left transition-colors',
                  checked ? 'border-primary bg-primary/5' : 'border-hairline bg-surface-soft hover:bg-surface-card',
                  id === 'modified_page_list' && 'md:col-span-2',
                )}
              >
                {checked ? (
                  <SquareCheck className="mt-0.5 h-5 w-5 shrink-0 text-primary" strokeWidth={1.8} />
                ) : (
                  <Square className="mt-0.5 h-5 w-5 shrink-0 text-muted-soft" strokeWidth={1.8} />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block type-title-sm text-ink">{area.label}</span>
                  <span className="mt-0.5 block text-[12px] leading-[1.5] text-muted">{area.description}</span>
                </span>
              </button>
            )
          })}
        </div>
        <p className="mt-3 text-[11.5px] text-muted-soft">
          已勾选的区域参与下一次释放；至少保留 1 个区域。可清理区域 id 与 Win32 / MemReduct 区域一一对应。
        </p>
      </Card>

      <section data-testid="memory-lower-section" className="mt-4 grid grid-cols-1 gap-4 [@container_main_(min-width:820px)]:grid-cols-12" aria-label="释放明细与原理">
        <Card data-testid="memory-release-detail-card" className="col-span-1 flex min-w-0 flex-col p-6 [@container_main_(min-width:820px)]:col-span-8">
          <SectionHeading
            title="释放明细"
            description={
              phase === 'released'
                ? `本轮已回收 ${displayFreedLabel} · 按来源拆分为 ${selectedCount} 类`
                : isTauri()
                  ? `已勾选 ${selectedCount} 类区域 · 实际释放量以清理结果为准`
                  : `本次预计可回收 ${reclaimLabel} · 按来源拆分为 ${selectedCount} 类`
            }
            action={
              <span className="ut-tnum shrink-0 whitespace-nowrap type-title-sm text-ink">
                合计 {isTauri() && !liveResult ? '—' : displayFreedLabel}
              </span>
            }
          />
          <div className="mt-2 space-y-5">
            {selectedBreakdown.map((b) => {
              const Icon = b.icon
              const area = MEMORY_AREA_LABELS[b.id]
              return (
                <div key={b.id}>
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-surface-soft text-muted">
                      <Icon className="h-[18px] w-[18px]" strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="type-title-sm text-ink">{area.label}</span>
                        <span data-testid={`memory-breakdown-amount-${b.id}`} className="ut-tnum shrink-0 whitespace-nowrap type-title-sm text-ink">{formatGb(b.gb)}</span>
                      </div>
                      <Progress className="mt-1.5" value={b.pct} tone={b.tone} height={5} />
                    </div>
                  </div>
                  <p className="mt-1 pl-12 text-[11.5px] text-muted-soft">
                    {area.description} · 占可释放 {b.pct}%
                  </p>
                </div>
              )
            })}
          </div>
          <Divider className="mt-5" />
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
            <span>
              回收顺序：
              {MEMORY_AREA_IDS.filter((id) => selectedAreas.includes(id))
                .map((id) => MEMORY_AREA_LABELS[id].label.split(' ')[0])
                .join(' → ')}
            </span>
            <span className="ut-tnum">
              {isTauri()
                ? liveResult
                  ? degradedResult
                    ? `实测释放 ${displayFreedLabel} · 系统缓存/待机：未提权跳过`
                    : `实测释放 ${displayFreedLabel} · 系统缓存 ${displayCacheFreedLabel} · 待机 ${displayStandbyFreedLabel}`
                  : '释放后按实测结果回填'
                : `${reclaimLabel} ≈ 释放前已用 11.8 GB 的 ${reclaimGb > 0 ? ((reclaimGb / BASE_USED_GB) * 100).toFixed(1) : '0.0'}%`}
            </span>
          </div>
        </Card>

        <div data-testid="memory-principle-card" className="col-span-1 flex min-w-0 flex-col [@container_main_(min-width:820px)]:col-span-4">
          <SectionHeading title="原理说明" description="Win32 API / EmptyWorkingSet" />
          <TerminalWindow className="min-w-0 flex-1" title="memory-cleaner · win32">
            <div data-testid="memory-principle-code" className="min-w-0 space-y-2 overflow-x-auto text-[12px] leading-[1.5] [&>div]:whitespace-nowrap">
              <div className="text-on-dark-soft">// 对每个可访问进程执行</div>
              <div>
                <span className="text-accent-teal">OpenProcess</span>
                <span className="text-on-dark-soft">(PROCESS_SET_QUOTA | PROCESS_QUERY_INFORMATION)</span>
              </div>
              <div>
                <span className="text-accent-teal">EmptyWorkingSet</span>
                <span className="text-on-dark-soft">(hProcess)</span>
              </div>
              <div>
                <span className="text-accent-teal">CloseHandle</span>
                <span className="text-on-dark-soft">(hProcess)</span>
              </div>
              <div className="pt-2 text-on-dark-soft">→ 工作集页移入待机列表，</div>
              <div className="text-on-dark-soft">  需要时可重新载入，不结束进程。</div>
            </div>
          </TerminalWindow>
          <p className="mt-3 text-[11.5px] leading-[1.55] text-muted">
            只调用 Windows 标准 Win32 API（EmptyWorkingSet），不注入内核驱动，也不修改系统文件。
          </p>
        </div>
      </section>

      <Card className="mt-4 p-6">
        <SectionHeading
          title="释放历史"
          description="最近 3 次释放记录 · 按时间倒序"
          action={<span className="text-[12px] text-muted-soft">共 {history.length} 条</span>}
        />
        {history.length === 0 && (
          <p className="rounded-lg border border-hairline-soft bg-surface-soft p-4 text-[12px] text-muted">
            暂无释放记录
          </p>
        )}
        <div className="grid grid-cols-3 gap-3">
          {history.map((h) => (
            <div key={h.id} className="rounded-lg border border-hairline-soft bg-surface-soft p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[12px] text-muted">
                  <Clock className="h-3.5 w-3.5" />
                  {h.time}
                </span>
                <Badge tone={TRIGGER_TONE[h.trigger]}>{h.trigger}</Badge>
              </div>
              <div className="ut-tnum mt-3 type-display-sm text-ink">{h.freed}</div>
              <div className="mt-2 flex items-center gap-2 text-[12px] text-muted">
                <span className="ut-tnum">
                  {h.before}% → {h.after}%
                </span>
                <span>·</span>
                <span>用时 {h.duration}</span>
              </div>
            </div>
          ))}
        </div>
      </Card>

      <p className="mt-6 text-center text-[11.5px] text-muted-soft">
        {isTauri()
          ? 'Phase 2A · 内存遥测来自 Windows GlobalMemoryStatusEx / GetPerformanceInfo；清理通过 ut-helper 提权执行。'
          : 'Phase 1.5 · 五类可清理区域与清理规则保存到 AppConfig；内存数值为本地演示数据，不代表已接入系统清理能力。'}
      </p>
    </>
  )
}
