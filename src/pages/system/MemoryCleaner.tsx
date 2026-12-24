import { useEffect, useRef, useState, type ComponentType } from 'react'
import {
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  Keyboard,
  Layers,
  RefreshCw,
  Sparkles,
  Timer,
  Zap,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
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
const AFTER_USED_GB = 9.4
const RELEASE_STEPS = ['枚举进程工作集…', '调用 EmptyWorkingSet…', '回收待机列表…']

interface BreakdownRow {
  name: string
  value: string
  pct: number
  desc: string
  tone: 'teal' | 'primary' | 'warning'
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
}

const BREAKDOWN: BreakdownRow[] = [
  { name: '进程工作集', value: '1.4 GB', pct: 58, desc: '184 个进程的闲置工作集页', tone: 'teal', icon: Layers },
  { name: '系统缓存', value: '0.7 GB', pct: 29, desc: '文件缓存与元数据缓冲区', tone: 'primary', icon: Database },
  { name: '待机列表', value: '0.3 GB', pct: 13, desc: '优先级最低、随时可回收的缓存页', tone: 'warning', icon: Zap },
]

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

export function MemoryCleaner() {
  const { toast } = useApp()
  const [phase, setPhase] = useState<Phase>('idle')
  const [percent, setPercent] = useState(37)
  const [step, setStep] = useState(0)
  const [autoClean, setAutoClean] = useState(true)
  const [threshold, setThreshold] = useState(85)
  const [schedule, setSchedule] = useState('off')
  const [history, setHistory] = useState<HistoryEntry[]>(INITIAL_HISTORY)
  const timers = useRef<number[]>([])

  useEffect(() => {
    return () => {
      for (const t of timers.current) window.clearTimeout(t)
    }
  }, [])

  const handleRelease = () => {
    if (phase === 'releasing') return
    if (phase === 'released') {
      toast('内存已处于低位，无需重复清理', 'info')
      return
    }
    setPhase('releasing')
    setStep(0)
    timers.current.push(window.setTimeout(() => setStep(1), 320))
    timers.current.push(window.setTimeout(() => { setStep(2); setPercent(34) }, 640))
    timers.current.push(window.setTimeout(() => setPercent(31), 880))
    timers.current.push(
      window.setTimeout(() => {
        setPhase('released')
        setPercent(29.5)
        toast('已释放 2.4 GB')
        setHistory((prev) =>
          [
            { id: `now-${Date.now()}`, time: '刚刚', trigger: '手动释放' as const, freed: '2.4 GB', before: 37, after: 29.5, duration: '1.2 s' },
            ...prev,
          ].slice(0, 3),
        )
      }, 1150),
    )
  }

  const handleAutoToggle = (next: boolean) => {
    setAutoClean(next)
    toast(next ? `自动清理已开启：内存超过 ${threshold}% 时自动释放` : '自动清理已关闭', 'info')
  }

  const handleSchedule = (next: string) => {
    setSchedule(next)
    if (next !== 'off') toast(`定时清理已设置：${SCHEDULE_HINT[next]}`, 'info')
  }

  const usedGb = phase === 'released' ? AFTER_USED_GB : BASE_USED_GB
  const freeGb = TOTAL_GB - usedGb

  return (
    <>
      <PageHeader
        eyebrow="系统维护 · MEMORY CLEANER"
        title="内存清理"
        description="看清每一 GB 的去向。一键回收闲置的进程工作集，把被占用的物理内存还给系统。"
        actions={
          <>
            <Button variant="secondary" onClick={() => toast(`内存状态已刷新：当前占用 ${percent}%`, 'info')}>
              <RefreshCw className="h-4 w-4" />
              刷新状态
            </Button>
            <Button variant="primary" onClick={handleRelease} disabled={phase === 'releasing'}>
              {phase === 'releasing' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              {phase === 'releasing' ? '正在释放…' : phase === 'released' ? '已释放 2.4 GB' : '一键释放内存'}
            </Button>
          </>
        }
      />

      <section className="grid grid-cols-12 gap-4" aria-label="内存占用与清理规则">
        <Card tone="dark" className="relative col-span-8 overflow-hidden p-6">
          <div
            aria-hidden
            className="pointer-events-none absolute -right-24 -top-28 h-80 w-80 rounded-full bg-primary/10 blur-3xl"
          />
          <div className="relative flex items-start justify-between gap-4">
            <div>
              <div className="type-caption-upper text-on-dark-soft">物理内存 · PHYSICAL MEMORY</div>
              <h2 className="mt-1 type-title-md text-on-dark">内存占用总览</h2>
            </div>
            <Badge tone="teal" dot className="bg-transparent text-accent-teal">
              实时监测
            </Badge>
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
                {usedGb.toFixed(1)} / {TOTAL_GB} GB
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2.5">
                {[
                  { label: '已用', value: `${usedGb.toFixed(1)} GB` },
                  { label: '可用', value: `${freeGb.toFixed(1)} GB` },
                  { label: '总量', value: `${TOTAL_GB} GB` },
                ].map((s) => (
                  <div key={s.label} className="rounded-md bg-surface-dark-elevated px-3 py-2">
                    <div className="type-caption-upper text-on-dark-soft">{s.label}</div>
                    <div className="ut-tnum mt-0.5 type-title-sm text-on-dark">{s.value}</div>
                  </div>
                ))}
              </div>
              <div className="mt-3 flex items-center gap-2 text-[12px] text-on-dark-soft">
                <span className="h-1.5 w-1.5 rounded-full bg-accent-teal" aria-hidden />
                {phase === 'released' ? '本轮已回收 2.4 GB · 占用已降至 29.5%' : '可回收 2.4 GB · 约当前占用的 20%'}
              </div>
            </div>
          </div>

          <div className="relative mt-5 rounded-md border border-white/10 bg-surface-dark-elevated px-4 py-3" aria-live="polite">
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
              <div className="flex items-center gap-2 text-[13px] text-on-dark">
                <CheckCircle2 className="h-4 w-4 text-accent-teal" />
                已释放 2.4 GB · 内存占用 37% → 29.5% · 刚刚
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-[13px] text-on-dark">
                  <Sparkles className="h-4 w-4 text-accent-teal" />
                  可释放 2.4 GB
                </span>
                <span className="text-[12px] text-on-dark-soft">点击「一键释放内存」回收闲置工作集</span>
              </div>
            )}
          </div>

          <div className="relative mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-[11.5px] text-on-dark-soft">
            <span className="inline-flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5" />
              进程 184
            </span>
            <span>句柄 52,118</span>
            <span>提交 14.2 / 36.0 GB</span>
            <span className="ml-auto">快照 14:32:08</span>
          </div>
        </Card>

        <Card className="col-span-4 flex flex-col p-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-md bg-surface-card">
              <Timer className="h-4 w-4 text-muted" />
            </span>
            <div>
              <div className="type-caption-upper text-muted">AUTOMATION</div>
              <h2 className="type-title-md text-ink">清理规则</h2>
            </div>
          </div>

          <div className="mt-5 flex items-center justify-between gap-3">
            <div>
              <div className="type-title-sm text-ink">自动清理</div>
              <p className="mt-0.5 text-[12px] text-muted">内存占用超过阈值时自动释放</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-[12px] text-muted">{autoClean ? '已开启' : '已关闭'}</span>
              <Switch checked={autoClean} onChange={handleAutoToggle} label="自动清理" />
            </div>
          </div>

          <div className={cn('mt-4 rounded-md bg-surface-soft p-4 transition-opacity', !autoClean && 'opacity-50')}>
            <div className="flex items-baseline justify-between">
              <span className="type-caption text-ink">内存阈值自动触发</span>
              <span className="ut-tnum type-title-sm text-ink">{threshold}%</span>
            </div>
            <Slider className="mt-2" value={threshold} onChange={setThreshold} min={60} max={95} step={1} label="内存阈值" />
            <div className="mt-1 flex justify-between text-[11px] text-muted-soft">
              <span>60%</span>
              <span>达到 {threshold}% 时自动释放</span>
              <span>95%</span>
            </div>
          </div>

          <div className="mt-5 border-t border-hairline-soft pt-4">
            <div className="flex items-center justify-between gap-2">
              <span className="type-title-sm text-ink">定时清理</span>
              <span className="text-[11.5px] text-muted-soft">{SCHEDULE_HINT[schedule]}</span>
            </div>
            <Tabs items={SCHEDULE_TABS} value={schedule} onChange={handleSchedule} size="sm" className="mt-2" />
          </div>

          <div className="mt-5 border-t border-hairline-soft pt-4">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 type-title-sm text-ink">
                <Keyboard className="h-4 w-4 text-muted" />
                全局快捷键
              </span>
              <Badge tone="teal" dot>
                已注册
              </Badge>
            </div>
            <div className="mt-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5" aria-label="全局快捷键 Ctrl+Shift+M">
                <Kbd>Ctrl</Kbd>
                <span className="text-[11px] text-muted-soft">+</span>
                <Kbd>Shift</Kbd>
                <span className="text-[11px] text-muted-soft">+</span>
                <Kbd>M</Kbd>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => toast('快捷键录制：原型演示，桌面端可重新绑定', 'info')}
              >
                修改
              </Button>
            </div>
            <p className="mt-1 text-[11.5px] text-muted-soft">在任意窗口按下即可呼出「一键释放内存」</p>
          </div>
        </Card>
      </section>

      <section className="mt-4 grid grid-cols-12 gap-4" aria-label="释放明细与原理">
        <Card className="col-span-8 flex flex-col p-6">
          <SectionHeading
            title="释放明细"
            description={
              phase === 'released' ? '本轮已回收 2.4 GB · 按来源拆分为 3 类' : '本次预计可回收 2.4 GB · 按来源拆分为 3 类'
            }
            action={<span className="ut-tnum type-title-sm text-ink">合计 2.4 GB</span>}
          />
          <div className="mt-2 space-y-5">
            {BREAKDOWN.map((b) => {
              const Icon = b.icon
              return (
                <div key={b.name}>
                  <div className="flex items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-surface-soft text-muted">
                      <Icon className="h-[18px] w-[18px]" strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="type-title-sm text-ink">{b.name}</span>
                        <span className="ut-tnum type-title-sm text-ink">{b.value}</span>
                      </div>
                      <Progress className="mt-1.5" value={b.pct} tone={b.tone} height={5} />
                    </div>
                  </div>
                  <p className="mt-1 pl-12 text-[11.5px] text-muted-soft">
                    {b.desc} · 占可释放 {b.pct}%
                  </p>
                </div>
              )
            })}
          </div>
          <Divider className="mt-5" />
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
            <span>回收顺序：进程工作集 → 系统缓存 → 待机列表</span>
            <span className="ut-tnum">2.4 GB ≈ 释放前已用 11.8 GB 的 20.3%</span>
          </div>
        </Card>

        <div className="col-span-4 flex flex-col">
          <SectionHeading title="原理说明" description="Win32 API / EmptyWorkingSet" />
          <TerminalWindow className="flex-1" title="memory-cleaner · win32">
            <div className="space-y-2 text-[12px] leading-[1.5]">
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
        Phase 0 原型 · 页面数据为本地演示，不代表已接入系统能力。
      </p>
    </>
  )
}
