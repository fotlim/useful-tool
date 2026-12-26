import { useCallback, useEffect, useRef, useState } from 'react'
import {
  CheckCircle2,
  Code2,
  Download,
  FileText,
  Info,
  LoaderCircle,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  ShieldOff,
  TriangleAlert,
  Wifi,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import { bridge, isTauri, type HostsApplyResult, type HostsProfile, type NetworkRepairStep, type PortEntry } from '../../lib/bridge'
import {
  Badge,
  Button,
  Card,
  CheckItem,
  Input,
  Modal,
  PageHeader,
  Progress,
  Tabs,
  TerminalWindow,
  Textarea,
  cn,
} from '../../components/ui'

type ToolTabId = 'repair' | 'ports' | 'hosts'

const TOOL_TABS: Array<{ id: ToolTabId; label: string }> = [
  { id: 'repair', label: '一键修复' },
  { id: 'ports', label: '端口占用' },
  { id: 'hosts', label: 'Hosts 切换' },
]

function nowTime(): string {
  return new Date().toTimeString().slice(0, 8)
}

export function NetworkTools() {
  const { toast } = useApp()
  const [tab, setTab] = useState<ToolTabId>('repair')

  return (
    <>
      <PageHeader
        eyebrow="网络中心 · NETWORK TOOLS"
        title="网络工具"
        description="一键修复、端口占用与 Hosts 方案，三件最常用的网络急救工具。所有改动先确认后执行。"
        actions={
          <Button
            variant="secondary"
            onClick={() => {
              toast('诊断报告已导出到桌面 · useful-tool-diagnose.txt', 'success')
            }}
          >
            <Download className="h-4 w-4" />
            导出诊断报告
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Tabs items={TOOL_TABS} value={tab} onChange={(id) => setTab(id as ToolTabId)} />
        <span className="flex items-center gap-1.5 text-[12px] text-muted">
          <ShieldCheck className="h-3.5 w-3.5" />
          所有改动先确认后执行 · 可回滚
        </span>
      </div>

      <div className={tab === 'repair' ? '' : 'hidden'}>
        <RepairPanel />
      </div>
      <div className={tab === 'ports' ? '' : 'hidden'}>
        <PortsPanel />
      </div>
      <div className={tab === 'hosts' ? '' : 'hidden'}>
        <HostsPanel />
      </div>
    </>
  )
}

/* --------------------------------------------------------------------------
   Tab 1 · 一键修复
   -------------------------------------------------------------------------- */

interface RepairItem {
  id: string
  name: string
  desc: string
  cmd: string
  time: string
  restart?: boolean
}

interface RepairLog {
  time: string
  level: 'INFO' | 'OK' | 'WARN' | 'ERROR'
  message: string
}

const REPAIR_ITEMS: RepairItem[] = [
  { id: 'dns', name: '刷新 DNS 缓存', desc: '清除被污染的本地域名解析缓存', cmd: 'ipconfig /flushdns', time: '0.2 秒' },
  { id: 'winsock', name: '重置 Winsock 目录', desc: '重建 Winsock 目录，修复套接字与联网异常', cmd: 'netsh winsock reset', time: '0.6 秒', restart: true },
  { id: 'tcpip', name: '重置 TCP/IP 协议栈', desc: '将 TCP/IP 参数恢复为系统默认值', cmd: 'netsh int ip reset', time: '0.8 秒', restart: true },
  { id: 'arp', name: '清理 ARP 缓存', desc: '清除局域网地址解析缓存与冲突记录', cmd: 'arp -d *', time: '0.1 秒' },
  { id: 'winhttp', name: '清理残留系统代理配置', desc: '还原 WinHTTP 代理与注册表里的 ProxyEnable / AutoConfigURL 残留', cmd: 'netsh winhttp reset proxy', time: '0.2 秒' },
  { id: 'adapter', name: '重置网络适配器', desc: '重新启用本机以太网 / WLAN 适配器，修复网卡状态异常', cmd: 'Restart-NetAdapter -Name "以太网"', time: '1.2 秒', restart: true },
]

const INITIAL_REPAIR_LOGS: RepairLog[] = [
  { time: '14:02:11', level: 'INFO', message: '网络工具已就绪 · 可用修复项 6 个' },
  { time: '14:02:11', level: 'INFO', message: '上次修复 2026-12-21 19:04 · 3 / 3 项成功 · 用时 2.1 秒' },
]

function repairStepSucceeded(status: string): boolean {
  return status === 'ok' || status === 'success'
}

/** 兼容两种进度载荷：Rust 的 { index, total, step } 与 bridge 直接给的 NetworkRepairStep。 */
function readRepairProgress(payload: unknown): { step: NetworkRepairStep; index?: number; total?: number } | null {
  if (!payload || typeof payload !== 'object') return null
  const raw = payload as Record<string, unknown>
  const candidate = raw.step && typeof raw.step === 'object' ? (raw.step as Record<string, unknown>) : raw
  if (typeof candidate.id !== 'string' || typeof candidate.name !== 'string') return null
  return {
    step: {
      id: candidate.id,
      name: candidate.name,
      status: typeof candidate.status === 'string' ? candidate.status : 'ok',
      message: typeof candidate.message === 'string' ? candidate.message : '',
      requiresRestart: Boolean(candidate.requiresRestart),
      output: candidate.output,
    },
    index: typeof raw.index === 'number' ? raw.index : undefined,
    total: typeof raw.total === 'number' ? raw.total : undefined,
  }
}

function RepairPanel() {
  const { toast } = useApp()
  const tauri = isTauri()
  const [checked, setChecked] = useState<string[]>(['dns', 'winsock', 'tcpip'])
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [stage, setStage] = useState<'idle' | 'running' | 'done'>('idle')
  const [queue, setQueue] = useState<string[]>([])
  const [current, setCurrent] = useState(0)
  const [logs, setLogs] = useState<RepairLog[]>(INITIAL_REPAIR_LOGS)
  const [results, setResults] = useState<NetworkRepairStep[]>([])
  const queueLengthRef = useRef(0)

  const selected = REPAIR_ITEMS.filter((item) => checked.includes(item.id))
  const allChecked = checked.length === REPAIR_ITEMS.length
  const activeItem = stage === 'running' ? REPAIR_ITEMS.find((item) => item.id === queue[current]) : undefined
  const pct = stage === 'done' ? 100 : stage === 'running' && queue.length > 0 ? Math.round(((current + 0.5) / queue.length) * 100) : 0
  const resultById = new Map(results.map((step) => [step.id, step]))
  const okCount = tauri ? results.filter((step) => repairStepSucceeded(step.status)).length : queue.length
  const failedCount = stage === 'done' ? Math.max(0, queue.length - okCount) : 0

  useEffect(() => {
    if (stage !== 'running') return
    if (tauri) return
    const item = REPAIR_ITEMS.find((i) => i.id === queue[current])
    if (!item) return
    const timer = window.setTimeout(() => {
      setLogs((prev) => [...prev, { time: nowTime(), level: 'OK', message: `✓ [${current + 1}/${queue.length}] ${item.name} · ${item.cmd} · 完成` }])
      if (current + 1 >= queue.length) {
        setStage('done')
        toast(`修复完成 · ${queue.length} / ${queue.length} 项成功`, 'success')
      } else {
        const next = REPAIR_ITEMS.find((i) => i.id === queue[current + 1])
        if (next) {
          setLogs((prev) => [...prev, { time: nowTime(), level: 'INFO', message: `▶ [${current + 2}/${queue.length}] ${next.name} · ${next.cmd}` }])
        }
        setCurrent((c) => c + 1)
      }
    }, 650)
    return () => window.clearTimeout(timer)
  }, [stage, current, queue, toast, tauri])

  useEffect(() => {
    if (!tauri) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void bridge.network
      .onRepairProgress((payload) => {
        const progress = readRepairProgress(payload)
        if (!progress) return
        const { step, index, total } = progress
        setResults((prev) => [...prev.filter((item) => item.id !== step.id), step])
        if (typeof index === 'number') setCurrent(index)
        const ok = repairStepSucceeded(step.status)
        const level: RepairLog['level'] = ok ? 'OK' : step.status === 'skipped' ? 'WARN' : 'ERROR'
        const item = REPAIR_ITEMS.find((i) => i.id === step.id)
        const prefix = ok ? '✓' : step.status === 'skipped' ? '−' : '✗'
        const ordinal = typeof index === 'number' ? index + 1 : queueLengthRef.current
        setLogs((prev) => [
          ...prev,
          {
            time: nowTime(),
            level,
            message: `${prefix} [${ordinal}/${total ?? queueLengthRef.current}] ${step.name}${item?.cmd ? ` · ${item.cmd}` : ''} · ${step.message}`,
          },
        ])
      })
      .then((fn) => {
        if (disposed) fn()
        else unlisten = fn
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [tauri])

  const toggleChecked = (id: string) => {
    if (stage === 'running') return
    setChecked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const toggleAll = () => {
    if (stage === 'running') return
    setChecked(allChecked ? [] : REPAIR_ITEMS.map((item) => item.id))
  }

  const beginRepair = () => {
    if (selected.length === 0) return
    const q = selected.map((item) => item.id)
    const first = REPAIR_ITEMS.find((item) => item.id === q[0])
    if (!first) return
    setConfirmOpen(false)
    setQueue(q)
    setCurrent(0)
    setResults([])
    queueLengthRef.current = q.length
    setStage('running')
    setLogs((prev) => [
      ...prev,
      { time: nowTime(), level: 'INFO', message: `开始修复 · 共 ${q.length} 项 · 管理员权限已确认` },
      { time: nowTime(), level: 'INFO', message: `▶ [1/${q.length}] ${first.name} · ${first.cmd}` },
    ])
    toast(`开始执行 ${q.length} 项修复 · 请稍候`, 'info')

    if (!tauri) return

    void (async () => {
      try {
        const returned = await bridge.network.runRepair(q)
        setResults(returned)
        const successCount = returned.filter((step) => repairStepSucceeded(step.status)).length
        setStage('done')
        toast(
          successCount === q.length ? `修复完成 · ${successCount} / ${q.length} 项成功` : `修复结束 · ${successCount} / ${q.length} 项成功`,
          successCount === q.length ? 'success' : 'warning',
        )
      } catch (error) {
        setLogs((prev) => [
          ...prev,
          { time: nowTime(), level: 'ERROR', message: `修复执行失败 · ${error instanceof Error ? error.message : String(error)}` },
        ])
        setStage('done')
        toast('修复执行失败 · 请查看日志', 'error')
      }
    })()
  }

  return (
    <>
      <div className="grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-12">
        <Card className="col-span-1 min-w-0 overflow-hidden p-5 [@container_main_(min-width:760px)]:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="whitespace-nowrap type-title-md text-ink">系统修复项</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">勾选要执行的修复项，将按顺序逐项执行；每项都可单独回滚。</p>
            </div>
            <button type="button" onClick={toggleAll} disabled={stage === 'running'} className="type-caption shrink-0 text-primary disabled:opacity-40">
              {allChecked ? '取消全选' : '全选'}
            </button>
          </div>

          <div className="mt-3 space-y-1">
            {REPAIR_ITEMS.map((item) => {
              const on = checked.includes(item.id)
              return (
                <button
                  key={item.id}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  disabled={stage === 'running'}
                  onClick={() => toggleChecked(item.id)}
                  className={cn(
                    'flex w-full items-start gap-3 rounded-md px-2.5 py-2.5 text-left transition-colors disabled:opacity-60',
                    on ? 'bg-surface-soft' : 'hover:bg-surface-soft',
                  )}
                >
                  <span className="mt-0.5 shrink-0">
                    <CheckItem checked={on} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] text-ink">{item.name}</span>
                      {item.restart && <Badge tone="amber">需重启</Badge>}
                    </span>
                    <span className="mt-0.5 block text-[12px] text-muted">{item.desc}</span>
                    <span className="mt-1 block font-mono text-[11.5px] text-muted-soft">{item.cmd}</span>
                  </span>
                  <span className="ut-tnum shrink-0 pt-0.5 text-[11px] text-muted-soft">{item.time}</span>
                </button>
              )
            })}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-hairline-soft pt-4">
            <span className="text-[12.5px] text-muted">
              已选 <span className="ut-tnum text-ink">{selected.length}</span> / {REPAIR_ITEMS.length} 项 · 预计约 {Math.max(1, Math.round(selected.length * 0.65))} 秒
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setChecked([])} disabled={stage === 'running' || selected.length === 0}>
                清空
              </Button>
              <Button variant="primary" size="sm" onClick={() => setConfirmOpen(true)} disabled={selected.length === 0 || stage === 'running'}>
                <Play className="h-3.5 w-3.5" />
                {stage === 'done' ? '再次修复' : '开始修复'}
              </Button>
            </div>
          </div>
        </Card>

        <Card className="col-span-1 flex min-w-0 flex-col overflow-hidden p-5 [@container_main_(min-width:760px)]:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="whitespace-nowrap type-title-md text-ink">执行进度</h2>
            <Badge tone={stage === 'done' ? 'success' : stage === 'running' ? 'teal' : 'neutral'} dot={stage !== 'idle'}>
              {stage === 'idle' ? '待开始' : stage === 'running' ? '执行中' : '已完成'}
            </Badge>
          </div>

          {stage === 'idle' && (
            <>
              <div className="mt-3 flex items-center gap-3 rounded-md border border-hairline-soft bg-surface-soft p-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-cream-strong">
                  <ShieldCheck className="h-4 w-4 text-ink" />
                </span>
                <div>
                  <div className="type-title-sm text-ink">准备就绪</div>
                  <div className="text-[12px] text-muted">勾选左侧修复项后点击「开始修复」</div>
                </div>
              </div>
              <div className="mt-3 space-y-2 text-[12.5px]">
                <div className="flex justify-between">
                  <span className="text-muted">待执行</span>
                  <span className="text-ink">{selected.length} 项</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">预计耗时</span>
                  <span className="ut-tnum text-ink">{(selected.length * 0.65).toFixed(1)} 秒</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">权限</span>
                  <span className="text-ink">管理员 · UAC</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">回滚</span>
                  <span className="text-ink">自动创建系统还原点</span>
                </div>
              </div>
              <p className="mt-auto border-t border-hairline-soft pt-3 text-[12px] text-muted">
                上次修复：2026-12-21 19:04 · 3 项成功 · 用时 2.1 秒
              </p>
            </>
          )}

          {stage === 'running' && (
            <>
              <div className="mt-4 flex items-center gap-2">
                <LoaderCircle className="h-4 w-4 animate-spin text-primary" />
                <span className="text-[13px] text-ink">正在执行 {Math.min(current + 1, queue.length)} / {queue.length}</span>
                <span className="ut-tnum ml-auto text-[12px] text-muted">{pct}%</span>
              </div>
              <Progress value={pct} tone="primary" className="mt-2" />
              <div className="mt-4 rounded-md border border-hairline-soft bg-surface-soft p-3">
                <div className="text-[12px] text-muted">当前步骤</div>
                <div className="mt-0.5 text-[13px] text-ink">{activeItem?.name ?? '…'}</div>
                <div className="mt-1 font-mono text-[11.5px] text-muted-soft">{activeItem?.cmd ?? ''}</div>
              </div>
              <p className="mt-auto pt-4 text-[12px] text-muted">正在逐项执行，请不要关闭窗口…</p>
            </>
          )}

          {stage === 'done' && (
            <>
              <div className="mt-4 flex items-center gap-2">
                {failedCount === 0 ? (
                  <CheckCircle2 className="h-5 w-5 text-accent-teal" strokeWidth={1.8} />
                ) : (
                  <TriangleAlert className="h-5 w-5 text-accent-amber" strokeWidth={1.8} />
                )}
                <span className="type-title-sm text-ink">{failedCount === 0 ? '修复完成' : '修复未完全成功'}</span>
                <span className="ut-tnum ml-auto text-[12px] text-muted">{okCount} / {queue.length} 项成功</span>
              </div>
              <Progress value={100} tone={failedCount === 0 ? 'teal' : 'warning'} className="mt-2" />
              <div className="mt-3 space-y-1.5">
                {queue.map((id) => {
                  const item = REPAIR_ITEMS.find((i) => i.id === id)
                  const result = resultById.get(id)
                  const ok = tauri ? Boolean(result && repairStepSucceeded(result.status)) : true
                  return (
                    <div key={id} className="flex items-start gap-2 text-[12.5px] text-ink">
                      {ok ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-teal" />
                      ) : (
                        <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{item?.name}</span>
                        {result?.message && <span className="block text-[11px] text-muted">{result.message}</span>}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted">{ok ? '成功' : result?.status === 'skipped' ? '跳过' : '失败'}</span>
                    </div>
                  )
                })}
              </div>
              {tauri ? (
                <div className="mt-3 rounded-md border border-hairline-soft bg-surface-soft px-3 py-2 text-[12px] text-muted">
                  由 ut-helper 实时返回 · 成功 {okCount} 项{failedCount > 0 ? ` · 失败 ${failedCount} 项` : ''} · 需重启的项重启后生效
                </div>
              ) : (
                <div className="mt-3 rounded-md border border-hairline-soft bg-surface-soft px-3 py-2 text-[12px] text-muted">
                  已创建还原点 <span className="font-mono text-ink">RP-20261224-1633</span> · 用时 {((queue.length) * 0.65).toFixed(1)} 秒
                  {selected.length > 0 && <span> · 部分重置需重启后生效</span>}
                </div>
              )}
            </>
          )}
        </Card>
      </div>

      <TerminalWindow
        className="mt-4"
        title="useful-tool-repair.log"
        status={
          <span className="flex items-center gap-1.5">
            <span className={cn('h-1.5 w-1.5 rounded-full', stage === 'running' ? 'bg-accent-amber ut-pulse' : 'bg-accent-teal')} />
            {stage === 'running' ? '执行中' : '就绪'}
          </span>
        }
        actions={
          <button type="button" onClick={() => setLogs([])} className="text-[12px] text-on-dark-soft underline-offset-2 hover:text-on-dark hover:underline">
            清空
          </button>
        }
      >
        <div className="space-y-1 text-[12.5px]">
          {logs.length === 0 ? (
            <div className="text-on-dark-soft">等待执行…</div>
          ) : (
            logs.map((l, i) => (
              <div key={`${l.time}-${i}`} className="grid grid-cols-[64px_48px_minmax(0,1fr)] gap-2">
                <span className="whitespace-nowrap text-on-dark-soft">{l.time}</span>
                <span className={l.level === 'OK' ? 'text-accent-teal' : l.level === 'WARN' ? 'text-accent-amber' : l.level === 'ERROR' ? 'text-error' : 'text-on-dark-soft'}>{l.level}</span>
                <span className="min-w-0 break-words text-on-dark">{l.message}</span>
              </div>
            ))
          )}
        </div>
      </TerminalWindow>

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={`确认执行 ${selected.length} 项修复`}
        description="以下命令将以管理员权限运行。执行前会自动创建系统还原点。"
        width={600}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={beginRepair}>
              <Play className="h-3.5 w-3.5" />
              确认并开始
            </Button>
          </>
        }
      >
        <div className="divide-y divide-hairline-soft rounded-md border border-hairline-soft">
          {selected.map((item, i) => (
            <div key={item.id} className="flex items-center gap-3 px-3 py-2.5">
              <span className="ut-tnum text-[11px] text-muted-soft">{String(i + 1).padStart(2, '0')}</span>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] text-ink">{item.name}</div>
                <div className="font-mono text-[11.5px] text-muted">{item.cmd}</div>
              </div>
              <span className="ut-tnum text-[11px] text-muted-soft">{item.time}</span>
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-start gap-2 text-[12px] text-muted">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>重置 Winsock 与 TCP/IP 后需要重启电脑才能生效；执行期间网络会短暂断开。</span>
        </div>
      </Modal>
    </>
  )
}

/* --------------------------------------------------------------------------
   Tab 2 · 端口占用
   -------------------------------------------------------------------------- */

interface PortRow {
  id: string
  port: number
  protocol: 'TCP' | 'UDP'
  process: string
  pid: number
  address: string
  service: string
  sidecar?: boolean
  system?: boolean
  ownApp?: boolean
  processPath?: string
}

const PORT_ROWS: PortRow[] = [
  { id: 'p7890', port: 7890, protocol: 'TCP', process: 'mihomo.exe', pid: 4820, address: '127.0.0.1:7890', service: '代理混合端口' },
  { id: 'p9090', port: 9090, protocol: 'TCP', process: 'mihomo.exe', pid: 4820, address: '127.0.0.1:9090', service: '代理控制 API' },
  { id: 'p6800', port: 6800, protocol: 'TCP', process: 'aria2c.exe', pid: 6632, address: '127.0.0.1:6800', service: '下载内核 RPC' },
  { id: 'p5244', port: 5244, protocol: 'TCP', process: 'openlist.exe', pid: 7588, address: '127.0.0.1:5244', service: '多网盘服务' },
  { id: 'p51000', port: 51000, protocol: 'TCP', process: 'useful-tool-sidecar.exe', pid: 12044, address: '127.0.0.1:51000', service: '本地 IPC', sidecar: true },
  { id: 'p445', port: 445, protocol: 'TCP', process: 'System', pid: 4, address: '0.0.0.0:445', service: 'SMB 文件共享', system: true },
  { id: 'p135', port: 135, protocol: 'TCP', process: 'svchost.exe', pid: 980, address: '0.0.0.0:135', service: 'RPC 端点映射', system: true },
  { id: 'p5353', port: 5353, protocol: 'UDP', process: 'svchost.exe', pid: 1536, address: '0.0.0.0:5353', service: 'mDNS 响应器', system: true },
  { id: 'p49664', port: 49664, protocol: 'TCP', process: 'lsass.exe', pid: 720, address: '0.0.0.0:49664', service: '本地安全机构', system: true },
  { id: 'p3000', port: 3000, protocol: 'TCP', process: 'node.exe', pid: 14920, address: '127.0.0.1:3000', service: '本地开发服务' },
  { id: 'p6379', port: 6379, protocol: 'TCP', process: 'redis-server.exe', pid: 11200, address: '127.0.0.1:6379', service: 'Redis 缓存' },
  { id: 'p8080', port: 8080, protocol: 'TCP', process: 'java.exe', pid: 13480, address: '0.0.0.0:8080', service: '本地 Web 服务' },
]

function portRowFromEntry(entry: PortEntry, index: number): PortRow {
  const protocol: 'TCP' | 'UDP' = entry.protocol.toUpperCase() === 'UDP' ? 'UDP' : 'TCP'
  const host = entry.localAddress.includes(':') && !entry.localAddress.startsWith('[') ? `[${entry.localAddress}]` : entry.localAddress
  return {
    id: `${entry.protocol}-${entry.localAddress}-${entry.localPort}-${entry.pid}-${index}`,
    port: entry.localPort,
    protocol,
    process: entry.processName || '未知进程',
    pid: entry.pid,
    address: `${host}:${entry.localPort}`,
    service: entry.state || '监听',
    sidecar: entry.isSidecar,
    system: entry.isSystemCritical,
    ownApp: entry.isOwnApp,
    processPath: entry.processPath ?? undefined,
  }
}

function PortsPanel() {
  const { toast } = useApp()
  const tauri = isTauri()
  const [ports, setPorts] = useState<PortRow[]>(() => (tauri ? [] : PORT_ROWS))
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState<PortRow | null>(null)
  const [loading, setLoading] = useState(tauri)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [updatedAt, setUpdatedAt] = useState(() => (tauri ? '—' : '14:32:06'))
  const [killing, setKilling] = useState(false)

  const loadPorts = useCallback(
    async (announce = false) => {
      setLoading(true)
      setLoadError(null)
      try {
        const entries = await bridge.network.listPorts()
        setPorts(entries.map(portRowFromEntry))
        setUpdatedAt(nowTime())
        if (announce) toast(`端口扫描完成 · 发现 ${entries.length} 个监听端口`, 'info')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        setLoadError(message)
        if (announce) toast(`端口扫描失败 · ${message}`, 'error')
      } finally {
        setLoading(false)
      }
    },
    [toast],
  )

  useEffect(() => {
    if (tauri) void loadPorts()
  }, [tauri, loadPorts])

  const q = query.trim().toLowerCase()
  const visible = q
    ? ports.filter((p) => `${p.port} ${p.process} ${p.pid} ${p.service} ${p.address}`.toLowerCase().includes(q))
    : ports
  const tcpCount = ports.filter((p) => p.protocol === 'TCP').length
  const udpCount = ports.filter((p) => p.protocol === 'UDP').length
  const systemCount = ports.filter((p) => p.system).length
  const releasableCount = ports.filter((p) => !p.system).length
  const sidecarCount = ports.filter((p) => p.sidecar || p.ownApp).length

  const confirmRelease = async () => {
    if (!pending) return
    const target = pending
    if (tauri) {
      setKilling(true)
      try {
        const killed = await bridge.network.killProcess(target.pid)
        if (!killed) throw new Error('进程可能已退出')
        setPending(null)
        toast(`已释放端口 ${target.port} · ${target.process}（PID ${target.pid}）已终止`, 'success')
        await loadPorts()
      } catch (error) {
        toast(`释放端口失败 · ${error instanceof Error ? error.message : String(error)}`, 'error')
      } finally {
        setKilling(false)
      }
      return
    }
    setPorts((prev) => prev.filter((p) => p.id !== target.id))
    setPending(null)
    toast(`已释放端口 ${target.port} · ${target.process}（PID ${target.pid}）已终止`, 'success')
  }

  return (
    <>
      <Card className="min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft px-5 py-4">
          <div>
            <h2 className="whitespace-nowrap type-title-md text-ink">端口占用</h2>
            <p className="mt-0.5 text-[12.5px] text-muted">查看本机正在监听的端口，找到占用进程后可一键释放。</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-[260px] max-w-full">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索端口、进程或 PID…"
                aria-label="搜索端口占用"
                className="h-9 pl-9 text-[13px]"
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                if (tauri) void loadPorts(true)
                else toast(`端口扫描完成 · 发现 ${ports.length} 个监听端口`, 'info')
              }}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              重新扫描
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 divide-x divide-y divide-hairline-soft border-b border-hairline-soft bg-surface-soft [@container_main_(min-width:760px)]:grid-cols-4 [@container_main_(min-width:760px)]:divide-y-0">
          <div className="min-w-0 px-5 py-3">
            <div className="whitespace-nowrap type-caption-upper text-muted">监听端口</div>
            <div className="ut-tnum mt-0.5 whitespace-nowrap text-[22px] leading-[1.2] text-ink">{ports.length}</div>
            <div className="whitespace-nowrap text-[11px] text-muted-soft">TCP {tcpCount} · UDP {udpCount}</div>
          </div>
          <div className="min-w-0 px-5 py-3">
            <div className="whitespace-nowrap type-caption-upper text-muted">本应用占用</div>
            <div className="ut-tnum mt-0.5 whitespace-nowrap text-[22px] leading-[1.2] text-ink">{sidecarCount}</div>
            <div className="whitespace-nowrap text-[11px] text-muted-soft">useful-tool-sidecar.exe</div>
          </div>
          <div className="min-w-0 px-5 py-3">
            <div className="whitespace-nowrap type-caption-upper text-muted">系统保留</div>
            <div className="ut-tnum mt-0.5 whitespace-nowrap text-[22px] leading-[1.2] text-ink">{systemCount}</div>
            <div className="whitespace-nowrap text-[11px] text-muted-soft">受保护 · 不可释放</div>
          </div>
          <div className="min-w-0 px-5 py-3">
            <div className="whitespace-nowrap type-caption-upper text-muted">可释放</div>
            <div className="ut-tnum mt-0.5 whitespace-nowrap text-[22px] leading-[1.2] text-ink">{releasableCount}</div>
            <div className="whitespace-nowrap text-[11px] text-muted-soft">释放前需二次确认</div>
          </div>
        </div>

        <div className="w-full overflow-x-auto">
          <div className="min-w-[860px]">
            <div className="grid grid-cols-[64px_56px_minmax(0,1fr)_64px_150px_120px_76px] gap-3 border-b border-hairline-soft px-5 py-2 type-caption-upper text-muted">
              <span className="whitespace-nowrap">端口</span>
              <span className="whitespace-nowrap">协议</span>
              <span className="whitespace-nowrap">进程</span>
              <span className="whitespace-nowrap">PID</span>
              <span className="whitespace-nowrap">监听地址</span>
              <span className="whitespace-nowrap">服务</span>
              <span className="whitespace-nowrap text-right">操作</span>
            </div>

            {loading ? (
              <div className="flex items-center justify-center gap-2 px-5 py-12 text-[13px] text-muted">
                <LoaderCircle className="h-4 w-4 animate-spin text-primary" />
                正在读取端口占用…
              </div>
            ) : loadError ? (
              <div className="px-5 py-12 text-center text-[13px] text-muted">端口表读取失败：{loadError}</div>
            ) : visible.length === 0 ? (
              <div className="px-5 py-12 text-center text-[13px] text-muted">
                {q ? `没有找到匹配「${query}」的端口` : '未发现监听端口'}
              </div>
            ) : (
              <div>
                {visible.map((p) => (
                  <div
                    key={p.id}
                    className={cn(
                      'relative grid grid-cols-[64px_56px_minmax(0,1fr)_64px_150px_120px_76px] items-center gap-3 border-b border-hairline-soft px-5 py-2.5 text-[13px] last:border-b-0',
                      p.sidecar || p.ownApp ? 'bg-surface-cream-strong' : 'hover:bg-surface-soft',
                    )}
                  >
                    {(p.sidecar || p.ownApp) && <span className="absolute left-0 top-0 h-full w-[3px] bg-primary" aria-hidden />}
                    <span className="ut-tnum whitespace-nowrap font-mono text-[13px] text-ink">{p.port}</span>
                    <span>
                      <Badge tone="outline" className="px-2 py-0.5">
                        {p.protocol}
                      </Badge>
                    </span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-mono text-[12.5px] text-ink" title={p.processPath}>
                        {p.process}
                      </span>
                      {p.sidecar && <Badge tone="coral">本应用 Sidecar</Badge>}
                      {p.ownApp && !p.sidecar && <Badge tone="coral">本应用</Badge>}
                      {p.system && <Badge tone="neutral">系统</Badge>}
                    </span>
                    <span className="ut-tnum whitespace-nowrap font-mono text-[12px] text-muted">{p.pid}</span>
                    <span className="whitespace-nowrap font-mono text-[12px] text-muted">{p.address}</span>
                    <span className="truncate text-[12px] text-muted">{p.service}</span>
                    <span className="text-right">
                      {p.system ? (
                        <span className="whitespace-nowrap text-[11px] text-muted-soft">系统保护</span>
                      ) : (
                        <Button variant="danger" size="sm" className="h-7 px-2.5" onClick={() => setPending(p)}>
                          释放
                        </Button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft px-5 py-3 text-[12px] text-muted">
          <span>显示 {visible.length} / {ports.length} 条 · 更新于 {loading ? '…' : tauri ? updatedAt : '14:32:06'}</span>
          <span>提示：释放端口 = 终止占用进程，未保存的数据可能丢失</span>
        </div>
      </Card>

      <Modal
        open={pending !== null}
        onClose={() => setPending(null)}
        title={pending ? `确认释放端口 ${pending.port}？` : '确认释放端口'}
        description="释放端口会终止占用它的进程。未保存的数据可能丢失，请确认后再继续。"
        width={560}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPending(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={confirmRelease} disabled={killing}>
              {killing ? '正在释放…' : '确认释放'}
            </Button>
          </>
        }
      >
        {pending && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3 rounded-md border border-hairline-soft bg-surface-soft p-3 text-[12.5px]">
              <div>
                <div className="type-caption-upper text-muted">进程</div>
                <div className="mt-0.5 font-mono text-ink">{pending.process}</div>
              </div>
              <div>
                <div className="type-caption-upper text-muted">PID</div>
                <div className="ut-tnum mt-0.5 font-mono text-ink">{pending.pid}</div>
              </div>
              <div>
                <div className="type-caption-upper text-muted">监听地址</div>
                <div className="mt-0.5 font-mono text-ink">{pending.address}</div>
              </div>
              <div>
                <div className="type-caption-upper text-muted">服务</div>
                <div className="mt-0.5 text-ink">{pending.service}</div>
              </div>
            </div>
            {pending.sidecar && (
              <div className="flex items-start gap-2 rounded-md border border-hairline-soft bg-surface-soft p-3 text-[12px] text-muted">
                <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>这是 Useful Tool 的 Sidecar 进程。释放后本应用的本地 IPC 会暂时断开，重启应用后会自动拉起。</span>
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  )
}

/* --------------------------------------------------------------------------
   Tab 3 · Hosts 切换
   -------------------------------------------------------------------------- */

interface HostEntry {
  id: string
  group: string
  ip: string
  domain: string
  enabled: boolean
  note: string
}

interface HostScheme {
  id: string
  name: string
  desc: string
  entries: HostEntry[]
}

const HOST_SCHEMES: HostScheme[] = [
  {
    id: 'default',
    name: '默认方案',
    desc: 'Windows 原厂 hosts，仅保留 localhost 解析',
    entries: [
      { id: 'd-1', group: '系统默认', ip: '127.0.0.1', domain: 'localhost', enabled: true, note: '本机回环' },
      { id: 'd-2', group: '系统默认', ip: '::1', domain: 'localhost', enabled: true, note: 'IPv6 回环' },
    ],
  },
  {
    id: 'campus',
    name: '校园网',
    desc: '校园网认证门户与内网服务',
    entries: [
      { id: 'c-1', group: '认证门户', ip: '10.14.0.1', domain: 'eportal.campus.edu.cn', enabled: true, note: '认证登录页' },
      { id: 'c-2', group: '认证门户', ip: '10.14.0.2', domain: 'auth.campus.edu.cn', enabled: true, note: '认证接口' },
      { id: 'c-3', group: '内网服务', ip: '10.14.10.8', domain: 'lib.campus.edu.cn', enabled: true, note: '图书预约' },
      { id: 'c-4', group: '内网服务', ip: '10.14.10.9', domain: 'jw.campus.edu.cn', enabled: false, note: '教务系统' },
    ],
  },
  {
    id: 'dev',
    name: '开发环境',
    desc: '本地开发域名统一指向 127.0.0.1',
    entries: [
      { id: 'v-1', group: '本地站点', ip: '127.0.0.1', domain: 'web.local', enabled: true, note: '前端' },
      { id: 'v-2', group: '本地站点', ip: '127.0.0.1', domain: 'api.local', enabled: true, note: '接口' },
      { id: 'v-3', group: '本地站点', ip: '127.0.0.1', domain: 'admin.local', enabled: true, note: '管理台' },
      { id: 'v-4', group: '本地工具', ip: '127.0.0.1', domain: 'minio.local', enabled: false, note: '对象存储' },
      { id: 'v-5', group: '本地工具', ip: '127.0.0.1', domain: 'mail.local', enabled: true, note: '邮件预览' },
    ],
  },
  {
    id: 'ad',
    name: '去广告',
    desc: '广告与追踪域名统一指向 0.0.0.0',
    entries: [
      { id: 'a-1', group: '广告网络', ip: '0.0.0.0', domain: 'ad.doubleclick.net', enabled: true, note: 'DoubleClick' },
      { id: 'a-2', group: '广告网络', ip: '0.0.0.0', domain: 'pagead2.googlesyndication.com', enabled: true, note: 'Google 广告' },
      { id: 'a-3', group: '广告网络', ip: '0.0.0.0', domain: 'pos.baidu.com', enabled: true, note: '百度联盟' },
      { id: 'a-4', group: '统计追踪', ip: '0.0.0.0', domain: 'hm.baidu.com', enabled: true, note: '百度统计' },
      { id: 'a-5', group: '统计追踪', ip: '0.0.0.0', domain: 'analytics.google.com', enabled: true, note: 'Google Analytics' },
      { id: 'a-6', group: '统计追踪', ip: '0.0.0.0', domain: 'telemetry.microsoft.com', enabled: false, note: '遥测' },
    ],
  },
]

const HOSTS_PATH = 'C:\\Windows\\System32\\drivers\\etc\\hosts'

function buildHostsText(entries: HostEntry[]): string {
  const lines: string[] = ['# Useful Tool hosts · 由 Hosts 方案生成']
  const groups = Array.from(new Set(entries.map((e) => e.group)))
  for (const group of groups) {
    lines.push('')
    lines.push(`# ${group}`)
    for (const e of entries.filter((x) => x.group === group)) {
      lines.push(`${e.enabled ? '' : '# '}${e.ip} ${e.domain}`)
    }
  }
  return lines.join('\n')
}

type HostsApplyLike = Partial<HostsApplyResult> & { ok?: boolean; backupPath?: string | null; recordCount?: number }

function parseHostsContent(content: string): HostEntry[] {
  const entries: HostEntry[] = []
  let group = '方案条目'
  content.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim()
    if (!line) return
    if (line.startsWith('#')) {
      const text = line.replace(/^#+\s*/, '').trim()
      const tokens = text.split(/\s+/)
      if (tokens.length >= 2 && /^[0-9a-fA-F:.]+$/.test(tokens[0])) {
        entries.push({ id: `h-${index}`, group, ip: tokens[0], domain: tokens[1], enabled: false, note: '已注释' })
      } else if (text && !text.includes('Useful Tool hosts') && !text.startsWith('===')) {
        group = text.replace(/^=+|=+$/g, '').trim() || group
      }
      return
    }
    const tokens = line.split(/\s+/)
    if (tokens.length >= 2) {
      entries.push({ id: `h-${index}`, group, ip: tokens[0], domain: tokens[1], enabled: true, note: '' })
    }
  })
  return entries
}

function hostProfileToScheme(profile: HostsProfile): HostScheme {
  const known = HOST_SCHEMES.find((scheme) => scheme.id === profile.id)
  const entries = parseHostsContent(profile.content).map((entry) => {
    const knownEntry = known?.entries.find((candidate) => candidate.domain === entry.domain && candidate.ip === entry.ip)
    return knownEntry ? { ...entry, group: knownEntry.group, note: knownEntry.note } : entry
  })
  return {
    id: profile.id,
    name: profile.name || known?.name || profile.id,
    desc: known?.desc ?? `自定义 Hosts 方案 · ${entries.filter((entry) => entry.enabled).length} 条启用`,
    entries,
  }
}

function toHostsProfiles(schemes: HostScheme[], activeId: string, activeText?: string): HostsProfile[] {
  return schemes.map((scheme) => ({
    id: scheme.id,
    name: scheme.name,
    content: scheme.id === activeId && activeText !== undefined ? activeText : buildHostsText(scheme.entries),
    enabled: scheme.id === activeId,
  }))
}

function HostsPanel() {
  const { toast } = useApp()
  const tauri = isTauri()
  const [schemes, setSchemes] = useState<HostScheme[]>(() =>
    HOST_SCHEMES.map((s) => ({ ...s, entries: s.entries.map((e) => ({ ...e })) })),
  )
  const [activeScheme, setActiveScheme] = useState('campus')
  const [appliedScheme, setAppliedScheme] = useState('campus')
  const [draftText, setDraftText] = useState(() =>
    buildHostsText((HOST_SCHEMES.find((s) => s.id === 'campus') ?? HOST_SCHEMES[0]).entries),
  )
  const [applyOpen, setApplyOpen] = useState(false)
  const [appliedNotice, setAppliedNotice] = useState<string | null>(null)
  const [systemHosts, setSystemHosts] = useState('')
  const [systemHostsOpen, setSystemHostsOpen] = useState(false)
  const [applyingHosts, setApplyingHosts] = useState(false)

  useEffect(() => {
    if (!tauri) return
    let cancelled = false
    void (async () => {
      try {
        let list = await bridge.network.hostsProfilesList()
        if (list.length === 0) {
          list = await bridge.network.hostsProfilesSave(
            HOST_SCHEMES.map((scheme) => ({
              id: scheme.id,
              name: scheme.name,
              content: buildHostsText(scheme.entries),
              enabled: scheme.id === 'campus',
            })),
          )
        }
        if (cancelled || list.length === 0) return
        const loadedSchemes = list.map(hostProfileToScheme)
        setSchemes(loadedSchemes)
        const activeId = list.find((profile) => profile.enabled)?.id ?? loadedSchemes[0].id
        setActiveScheme(activeId)
        setAppliedScheme(activeId)
        const activeScheme = loadedSchemes.find((scheme) => scheme.id === activeId) ?? loadedSchemes[0]
        try {
          setDraftText(await bridge.network.hostsProfilesPreview(toHostsProfiles(loadedSchemes, activeId)))
        } catch {
          setDraftText(buildHostsText(activeScheme.entries))
        }
        try {
          const current = await bridge.network.readSystemHosts()
          if (!cancelled) setSystemHosts(current)
        } catch {
          /* 读不到当前 hosts 不影响方案编辑 */
        }
      } catch (error) {
        if (!cancelled) toast(`读取 Hosts 方案失败 · ${error instanceof Error ? error.message : String(error)}`, 'error')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [tauri, toast])

  const active = schemes.find((s) => s.id === activeScheme) ?? schemes[0]
  const groups = Array.from(new Set(active.entries.map((e) => e.group)))
  const enabledCount = active.entries.filter((e) => e.enabled).length
  const draftRecordCount = draftText.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#')).length

  const switchScheme = (id: string) => {
    if (id === activeScheme) return
    const target = schemes.find((s) => s.id === id)
    if (!target) return
    setActiveScheme(id)
    setAppliedNotice(null)
    if (tauri) {
      void bridge.network
        .hostsProfilesPreview(toHostsProfiles(schemes, id))
        .then(setDraftText)
        .catch(() => setDraftText(buildHostsText(target.entries)))
    } else {
      setDraftText(buildHostsText(target.entries))
    }
  }

  const toggleHostEntry = (entryId: string) => {
    const nextEntries = active.entries.map((e) => (e.id === entryId ? { ...e, enabled: !e.enabled } : e))
    const nextSchemes = schemes.map((s) => (s.id === activeScheme ? { ...s, entries: nextEntries } : s))
    setSchemes(nextSchemes)
    setAppliedNotice(null)
    if (tauri) {
      const profiles = toHostsProfiles(nextSchemes, activeScheme)
      void bridge.network.hostsProfilesSave(profiles).catch(() => undefined)
      void bridge.network
        .hostsProfilesPreview(profiles)
        .then(setDraftText)
        .catch(() => setDraftText(buildHostsText(nextEntries)))
    } else {
      setDraftText(buildHostsText(nextEntries))
    }
  }

  const confirmApply = async () => {
    if (!tauri) {
      setAppliedScheme(activeScheme)
      setApplyOpen(false)
      const stamp = nowTime().replace(/:/g, '')
      setAppliedNotice(`原文件已备份为 hosts.bak-${stamp} · ${nowTime()} · ${draftRecordCount} 条记录`)
      toast('Hosts 已应用 · 已备份并生效', 'success')
      return
    }

    setApplyingHosts(true)
    try {
      const result = (await bridge.network.hostsProfilesApply(toHostsProfiles(schemes, activeScheme, draftText))) as HostsApplyLike
      if (result.success === false || result.ok === false) throw new Error(result.message ?? 'Hosts 应用失败')
      setAppliedScheme(activeScheme)
      setApplyOpen(false)
      const backup = result.backup ?? result.backupPath ?? null
      const recordCount = result.recordCount ?? result.bytes ?? draftRecordCount
      setAppliedNotice(`${backup ? `原文件已备份为 ${backup} · ` : ''}${result.message ?? 'Hosts 已应用'} · ${recordCount} 条记录`)
      toast('Hosts 已应用 · 已备份并生效', 'success')
      try {
        setSystemHosts(await bridge.network.readSystemHosts())
      } catch {
        /* 忽略刷新展示失败 */
      }
    } catch (error) {
      toast(`Hosts 应用失败 · ${error instanceof Error ? error.message : String(error)}`, 'error')
    } finally {
      setApplyingHosts(false)
    }
  }

  const restoreHosts = async () => {
    setApplyingHosts(true)
    try {
      const result = (await bridge.network.hostsProfilesRestore()) as HostsApplyLike
      if (result.success === false || result.ok === false) throw new Error(result.message ?? 'Hosts 还原失败')
      setAppliedNotice(`${result.message ?? 'Hosts 已从最近备份还原'}${result.backup ? ` · ${result.backup}` : ''}`)
      toast('Hosts 已从最近备份还原', 'success')
      try {
        setSystemHosts(await bridge.network.readSystemHosts())
      } catch {
        /* 忽略刷新展示失败 */
      }
    } catch (error) {
      toast(`Hosts 还原失败 · ${error instanceof Error ? error.message : String(error)}`, 'error')
    } finally {
      setApplyingHosts(false)
    }
  }

  return (
    <>
      <div className="grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-12">
        <div className="col-span-1 min-w-0 space-y-4 [@container_main_(min-width:760px)]:col-span-4">
          <Card className="min-w-0 overflow-hidden p-2">
            <div className="whitespace-nowrap px-2 py-1.5 type-caption-upper text-muted">Hosts 方案</div>
            <div className="space-y-1">
              {schemes.map((s) => {
                const isActive = s.id === activeScheme
                const isApplied = s.id === appliedScheme
                const Icon = s.id === 'campus' ? Wifi : s.id === 'dev' ? Code2 : s.id === 'ad' ? ShieldOff : RotateCcw
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => switchScheme(s.id)}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-md px-2.5 py-2.5 text-left transition-colors',
                      isActive ? 'bg-surface-cream-strong' : 'hover:bg-surface-soft',
                    )}
                  >
                    <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-md', isActive ? 'bg-primary text-on-primary' : 'bg-surface-card text-ink')}>
                      <Icon className="h-4 w-4" strokeWidth={1.8} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="whitespace-nowrap text-[13px] text-ink">{s.name}</span>
                        {isApplied && <Badge tone="teal">生效中</Badge>}
                      </span>
                      <span className="block truncate text-[11px] text-muted">{s.desc}</span>
                    </span>
                    <span className="ut-tnum shrink-0 text-[11px] text-muted-soft">
                      {s.entries.filter((e) => e.enabled).length} / {s.entries.length}
                    </span>
                  </button>
                )
              })}
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="mt-1 w-full justify-start"
              onClick={() => toast('新建 Hosts 方案 · 桌面端打开方案编辑器', 'info')}
            >
              <Plus className="h-3.5 w-3.5" />
              新建方案
            </Button>
          </Card>

          <Card className="min-w-0 overflow-hidden p-4">
            <div className="flex items-center gap-2">
              <Info className="h-4 w-4 text-muted" strokeWidth={1.8} />
              <span className="whitespace-nowrap type-title-sm text-ink">方案说明</span>
            </div>
            <p className="mt-2 text-[12px] leading-[1.6] text-muted">
              Hosts 优先级高于 DNS。应用方案时会先把原文件备份为 hosts.bak，再写入新内容并刷新 DNS 缓存。
            </p>
            <ul className="mt-2 space-y-1 text-[12px] text-muted">
              <li>· 勾选或取消条目会同步更新右侧文本</li>
              <li>· 以 # 开头的行是注释，不生效</li>
              <li>· 写入系统 hosts 需要管理员权限</li>
            </ul>
            {tauri && (
              <div className="mt-3 border-t border-hairline-soft pt-2">
                <button
                  type="button"
                  className="text-[12px] text-muted underline-offset-2 hover:text-ink hover:underline"
                  onClick={() => setSystemHostsOpen((value) => !value)}
                >
                  {systemHostsOpen ? '收起当前系统 hosts' : `查看当前系统 hosts（${systemHosts ? systemHosts.split('\n').length : 0} 行）`}
                </button>
                {systemHostsOpen && (
                  <pre className="mt-2 max-h-[180px] overflow-auto rounded-md bg-surface-soft p-2 font-mono text-[11px] whitespace-pre-wrap text-muted">
                    {systemHosts || '（空）'}
                  </pre>
                )}
              </div>
            )}
          </Card>
        </div>

        <Card className="col-span-1 min-w-0 overflow-hidden p-5 [@container_main_(min-width:760px)]:col-span-8">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="whitespace-nowrap type-title-md text-ink">{active.name}</h2>
                <Badge tone="outline">Hosts 方案</Badge>
                {activeScheme === appliedScheme ? (
                  <Badge tone="teal" dot>
                    当前生效
                  </Badge>
                ) : (
                  <Badge tone="outline">未应用</Badge>
                )}
              </div>
              <p className="mt-1 text-[12.5px] text-muted">{active.desc}</p>
            </div>
            <div className="flex items-center gap-1.5 text-[12px] text-muted">
              <FileText className="h-3.5 w-3.5" />
              {enabledCount} / {active.entries.length} 条启用
            </div>
          </div>

          {appliedNotice && (
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-success/30 px-3.5 py-2.5" style={{ backgroundColor: 'var(--c-success-soft)' }}>
              <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
              <span className="text-[13px] font-medium text-ink">已备份并生效</span>
              <span className="text-[12px] text-muted">{appliedNotice}</span>
            </div>
          )}

          <div className="mt-4 grid grid-cols-1 gap-3 [@container_main_(min-width:760px)]:grid-cols-2">
            {groups.map((group) => {
              const groupEntries = active.entries.filter((e) => e.group === group)
              return (
                <div key={group} className="overflow-hidden rounded-md border border-hairline-soft">
                  <div className="flex items-center justify-between bg-surface-soft px-3 py-1.5">
                    <span className="whitespace-nowrap type-caption text-ink">{group}</span>
                    <span className="whitespace-nowrap text-[11px] text-muted-soft">
                      {groupEntries.filter((e) => e.enabled).length} / {groupEntries.length} 启用
                    </span>
                  </div>
                  <div className="divide-y divide-hairline-soft">
                    {groupEntries.map((e) => (
                      <button
                        key={e.id}
                        type="button"
                        role="checkbox"
                        aria-checked={e.enabled}
                        onClick={() => toggleHostEntry(e.id)}
                        className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-surface-soft"
                      >
                        <CheckItem checked={e.enabled} />
                        <span className="shrink-0 font-mono text-[12px] text-ink">{e.ip}</span>
                        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink">{e.domain}</span>
                        <span className="shrink-0 text-[11px] text-muted-soft">{e.note}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>

          <div className="mt-4">
            <div className="flex items-center justify-between">
              <label htmlFor="hosts-text" className="type-caption text-ink">
                Hosts 内容 · 可直接编辑
              </label>
              <span className="text-[11px] text-muted-soft">{draftText.split('\n').length} 行 · UTF-8</span>
            </div>
            <Textarea
              id="hosts-text"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              rows={9}
              spellCheck={false}
              className="mt-1.5 min-h-0 font-mono text-[12px] leading-[1.7]"
            />
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-hairline-soft pt-4">
            <div className="flex items-start gap-2 text-[12px] text-muted">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                写入 <span className="font-mono text-ink">{HOSTS_PATH}</span> 需要管理员权限，应用前自动备份。
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {tauri && (
                <Button variant="secondary" onClick={() => void restoreHosts()} disabled={applyingHosts}>
                  还原系统 hosts
                </Button>
              )}
              <Button variant="primary" onClick={() => setApplyOpen(true)} disabled={applyingHosts}>
                应用 Hosts
              </Button>
            </div>
          </div>
        </Card>
      </div>

      <Modal
        open={applyOpen}
        onClose={() => setApplyOpen(false)}
        title={`应用「${active.name}」Hosts 方案？`}
        description="将覆盖系统 hosts 文件，需要管理员权限。原文件会先自动备份。"
        width={640}
        footer={
          <>
            <Button variant="secondary" onClick={() => setApplyOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={confirmApply} disabled={applyingHosts}>
              {applyingHosts ? '正在应用…' : '确认并应用'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2 text-[12.5px]">
            <div className="rounded-md border border-hairline-soft bg-surface-soft p-3">
              <div className="type-caption-upper text-muted">将写入</div>
              <div className="ut-tnum mt-0.5 text-[18px] text-ink">{draftRecordCount} 条</div>
            </div>
            <div className="rounded-md border border-hairline-soft bg-surface-soft p-3">
              <div className="type-caption-upper text-muted">方案</div>
              <div className="mt-0.5 text-[15px] text-ink">{active.name}</div>
            </div>
            <div className="rounded-md border border-hairline-soft bg-surface-soft p-3">
              <div className="type-caption-upper text-muted">备份</div>
              <div className="mt-0.5 font-mono text-[12px] text-ink">hosts.bak</div>
            </div>
          </div>
          <div className="max-h-[220px] overflow-auto rounded-md border border-hairline-soft bg-surface-soft p-3 font-mono text-[11.5px] whitespace-pre-wrap text-muted">
            {draftText}
          </div>
          <div className="flex items-start gap-2 text-[12px] text-muted">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              目标文件：<span className="font-mono text-ink">{HOSTS_PATH}</span> · 应用后会刷新 DNS 缓存，部分程序需重启才读取新规则。
            </span>
          </div>
        </div>
      </Modal>
    </>
  )
}
