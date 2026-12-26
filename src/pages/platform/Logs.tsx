import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Copy, Download, Pause, Play, RotateCcw, Search, Trash2, X } from 'lucide-react'
import { Button, Card, Input, PageHeader, Switch, TerminalWindow, cn } from '../../components/ui'
import { useApp } from '../../lib/app-context'
import { bridge, isTauri, type LogEntry as BridgeLogEntry } from '../../lib/bridge'

type LogLevel = 'INFO' | 'WARN' | 'ERROR'
type LevelFilter = LogLevel | 'all'

interface UiLogEntry {
  id: number
  timestamp: number
  time: string
  level: LogLevel
  module: string
  message: string
}

/** 后端真实 module（含历史别名）→ 中文显示名。未知模块直接显示原始 module。 */
const MODULE_LABELS: Record<string, string> = {
  app: '应用',
  window: '窗口',
  tray: '托盘',
  campus: '校园网',
  proxy: '系统代理',
  downloader: '下载器',
  download: '下载',
  ncm: '音乐解锁',
  video: '网页视频',
  converter: '格式转换',
  memory: '内存清理',
  components: '组件管理',
  plugins: '插件中心',
  plugin: '插件',
  bookmarks: '书签管理',
  clipboard: '剪贴板',
  startup: '开机自启',
  'network-tools': '网络工具',
  'cloud-drive': '多网盘',
  cloud_drive: '多网盘',
  sidecar: '内核进程',
  helper: '提权助手',
  kernel: '内核',
}

function moduleLabel(module: string): string {
  return MODULE_LABELS[module] ?? module
}

const LEVEL_FILTERS: LevelFilter[] = ['all', 'INFO', 'WARN', 'ERROR']

const LEVEL_TEXT: Record<LogLevel, string> = {
  INFO: 'text-accent-teal',
  WARN: 'text-accent-amber',
  ERROR: 'text-error',
}

const LEVEL_DOT: Record<LogLevel, string> = {
  INFO: 'bg-accent-teal',
  WARN: 'bg-accent-amber',
  ERROR: 'bg-error',
}

/* -------------------------------------------------------------------------- */
/* Browser-only demo data (never used in the Tauri desktop runtime)            */
/* -------------------------------------------------------------------------- */

type DemoModule = 'campus' | 'proxy' | 'download' | 'plugin' | 'kernel'
type Template = { level: LogLevel; message: string }

const TEMPLATES: Record<DemoModule, Template[]> = {
  campus: [
    { level: 'INFO', message: '心跳 204 OK · 28 ms' },
    { level: 'INFO', message: '心跳 204 OK · 31 ms' },
    { level: 'INFO', message: '认证会话保持中 · 已在线 3h 24m' },
    { level: 'WARN', message: '心跳超时 · 第 1 次重试' },
    { level: 'INFO', message: '重新认证成功 · 会话已恢复' },
    { level: 'INFO', message: '检测到校园网网关 10.14.23.1' },
    { level: 'WARN', message: '网关响应延迟 812 ms · 高于阈值' },
    { level: 'INFO', message: '认证模板「drcom-2026」已加载' },
    { level: 'ERROR', message: '认证会话失效 · 账号在别处登录' },
    { level: 'INFO', message: '心跳间隔 30 秒 · 自动重连已开启' },
    { level: 'ERROR', message: '认证失败 · 密码错误 (E_CREDENTIAL)' },
    { level: 'WARN', message: '网络切换：Wi-Fi 已断开，等待重连' },
  ],
  proxy: [
    { level: 'INFO', message: '节点「香港 01 · IPLC」延迟 42 ms' },
    { level: 'INFO', message: '规则匹配 DOMAIN-SUFFIX → DIRECT' },
    { level: 'INFO', message: 'mihomo 监听 127.0.0.1:7890' },
    { level: 'WARN', message: '节点「日本 02」延迟 186 ms · 已自动切换' },
    { level: 'INFO', message: 'TUN 模式已启用 · 接管 42 个进程' },
    { level: 'ERROR', message: '订阅更新失败 · 502 Bad Gateway' },
    { level: 'INFO', message: '订阅已更新 · 128 条规则' },
    { level: 'INFO', message: '测速完成 · 最优节点「香港 01 · IPLC」' },
    { level: 'WARN', message: 'DNS 查询超时 · 回退至 223.5.5.5' },
    { level: 'INFO', message: '系统代理已开启 · 规则模式' },
    { level: 'ERROR', message: '端口 7890 被占用 · 启动失败' },
    { level: 'INFO', message: '流量：上行 1.2 MB/s · 下行 8.4 MB/s' },
  ],
  download: [
    { level: 'INFO', message: 'aria2 任务 3 个 · 12.4 MB/s' },
    { level: 'INFO', message: '任务「ubuntu-24.04.2-desktop-amd64.iso」进度 68%' },
    { level: 'INFO', message: '新任务已加入队列 · 16 并发' },
    { level: 'WARN', message: '连接数达到上限 64 · 等待空闲槽位' },
    { level: 'ERROR', message: '任务失败：连接超时（错误码 2）' },
    { level: 'INFO', message: '任务完成 · 用时 02:14' },
    { level: 'INFO', message: '任务已暂停 · 可随时继续' },
    { level: 'INFO', message: '下载限速 12.4 MB/s' },
    { level: 'WARN', message: '磁盘剩余 8.2 GB · 低于任务所需 12.0 GB' },
    { level: 'INFO', message: '开始下载：mihomo-latest-windows-amd64.zip · 18.2 MB' },
    { level: 'ERROR', message: '写入失败 · 目标目录无权限' },
    { level: 'INFO', message: '已校验 SHA-256 · 文件完整' },
  ],
  plugin: [
    { level: 'INFO', message: '插件「文件哈希校验」已加载 · v1.2.0' },
    { level: 'INFO', message: '插件「二维码工具」已激活' },
    { level: 'WARN', message: '插件「局域网文件互传」等待权限确认' },
    { level: 'ERROR', message: '插件 manifest 解析失败 · 缺少 id 字段' },
    { level: 'INFO', message: '插件宿主 IPC 已就绪 · 12 个通道' },
    { level: 'INFO', message: '插件「二维码工具」调用 tray.notify' },
    { level: 'WARN', message: '插件「局域网文件互传」请求 process.exec 权限' },
    { level: 'INFO', message: '插件已停用 · useful.lan-share' },
    { level: 'INFO', message: '本地插件包已校验 · SHA256 一致' },
    { level: 'INFO', message: '插件中心已加载 3 个官方插件' },
    { level: 'ERROR', message: '插件加载失败 · 入口文件不存在' },
    { level: 'WARN', message: '插件「文件哈希校验」版本过旧 · 可更新' },
  ],
  kernel: [
    { level: 'INFO', message: 'mihomo 内存 28.4 MB · 运行 3h 24m' },
    { level: 'INFO', message: '内核组件健康检测通过 · 7/7' },
    { level: 'INFO', message: 'aria2c 进程存活 · PID 14288' },
    { level: 'WARN', message: 'OpenList 内存 132 MB · 高于 100 MB 阈值' },
    { level: 'ERROR', message: 'mihomo 进程退出 · 退出码 1，已自动重启' },
    { level: 'INFO', message: 'OpenList WebDAV 服务已就绪 · 127.0.0.1:5244' },
    { level: 'INFO', message: '端口探测：7890 / 9090 / 6800 / 5244 正常' },
    { level: 'INFO', message: '内核配置已热重载 · 耗时 18 ms' },
    { level: 'WARN', message: '事件循环延迟 120 ms · 轻微卡顿' },
    { level: 'INFO', message: '日志缓冲已刷新 · 128 条' },
    { level: 'ERROR', message: '端口 5244 监听失败 · 进程未启动' },
    { level: 'INFO', message: '自动更新检查：2 个组件可更新' },
  ],
}

const DEMO_MODULE_ORDER: DemoModule[] = ['campus', 'proxy', 'download', 'plugin', 'kernel']

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function formatClock(msOfDay: number): string {
  const hours = Math.floor(msOfDay / 3600000)
  const minutes = Math.floor((msOfDay % 3600000) / 60000)
  const seconds = Math.floor((msOfDay % 60000) / 1000)
  const millis = msOfDay % 1000
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}.${String(millis).padStart(3, '0')}`
}

function buildDemoLogs(): UiLogEntry[] {
  let clock = (14 * 60 + 28) * 60 * 1000
  return Array.from({ length: 128 }, (_, i) => {
    const module = DEMO_MODULE_ORDER[i % DEMO_MODULE_ORDER.length]
    const pool = TEMPLATES[module]
    const tpl = pool[Math.floor(i / DEMO_MODULE_ORDER.length) % pool.length]
    clock += 1100 + ((i * 137) % 2400)
    return {
      id: i + 1,
      timestamp: clock,
      time: formatClock(clock),
      level: tpl.level,
      module,
      message: tpl.message,
    }
  })
}

const DEMO_LIVE_POOL: Template[] = [
  { level: 'INFO', message: '心跳 204 OK · 29 ms' },
  { level: 'INFO', message: '规则匹配 DOMAIN-SUFFIX → PROXY · 已命中 18 次' },
  { level: 'INFO', message: 'aria2 任务 3 个 · 12.4 MB/s' },
  { level: 'WARN', message: '节点延迟升高至 96 ms · 继续观察' },
  { level: 'INFO', message: '插件宿主心跳正常 · 12 个通道可用' },
  { level: 'INFO', message: 'mihomo 内存 28.6 MB · 运行 3h 25m' },
  { level: 'ERROR', message: '上游请求超时 · 已切换备用节点' },
  { level: 'INFO', message: '日志缓冲区写入 1 条新记录' },
]

function nextClock(prev: string): string {
  const [h, m, rest] = prev.split(':')
  const [s, ms] = rest.split('.')
  let total = Number(h) * 3600000 + Number(m) * 60000 + Number(s) * 1000 + Number(ms)
  total += 900 + Math.floor(Math.random() * 1200)
  return formatClock(total % 86400000)
}

/* -------------------------------------------------------------------------- */
/* Real-log helpers                                                            */
/* -------------------------------------------------------------------------- */

function normalizeLevel(level: string): LogLevel {
  const upper = level.toUpperCase()
  return upper === 'WARN' || upper === 'ERROR' ? upper : 'INFO'
}

function formatTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--:--.---'
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return '--:--:--.---'
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`
}

function toUiLog(entry: BridgeLogEntry): UiLogEntry {
  const timestamp = Number(entry.timestamp) || 0
  return {
    id: Number(entry.seq) || timestamp,
    timestamp,
    time: formatTimestamp(timestamp),
    level: normalizeLevel(String(entry.level ?? '')),
    module: String(entry.module ?? '').trim() || 'app',
    message: String(entry.message ?? ''),
  }
}

export function Logs() {
  const { toast } = useApp()
  const desktop = isTauri()

  const [logs, setLogs] = useState<UiLogEntry[]>(() => (desktop ? [] : buildDemoLogs()))
  const [backendModules, setBackendModules] = useState<string[]>([])
  const [moduleFilter, setModuleFilter] = useState<string>('all')
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('all')
  const [query, setQuery] = useState('')
  const [autoScroll, setAutoScroll] = useState(true)
  const [paused, setPaused] = useState(false)
  const [loading, setLoading] = useState(desktop)
  const [connected, setConnected] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const pausedRef = useRef(paused)
  const seenSeqRef = useRef<Set<number>>(new Set())
  const liveIndexRef = useRef(0)
  const nextIdRef = useRef(129)

  useEffect(() => {
    pausedRef.current = paused
  }, [paused])

  const replaceFromHistory = useCallback((entries: BridgeLogEntry[]) => {
    const ui = entries.map(toUiLog)
    seenSeqRef.current = new Set(ui.map((entry) => entry.id).filter((id) => id > 0))
    setLogs(ui)
  }, [])

  /* ---- Tauri: load real history + subscribe to real-time `useful-tool://log` ---- */
  useEffect(() => {
    if (!desktop) return
    let cancelled = false
    let unlisten: (() => void) | undefined
    setLoading(true)

    const bootstrap = async () => {
      try {
        const [history, modules] = await Promise.all([
          bridge.logs.query({ limit: 2000 }),
          bridge.logs.modules().catch(() => [] as string[]),
        ])
        if (cancelled) return
        replaceFromHistory(history)
        setBackendModules(modules)
      } catch (error) {
        if (!cancelled) toast(`日志加载失败：${String(error)}`, 'error')
      } finally {
        if (!cancelled) setLoading(false)
      }

      try {
        const stop = await bridge.logs.subscribe((entry) => {
          if (pausedRef.current) return
          const id = Number(entry.seq)
          if (id > 0) {
            if (seenSeqRef.current.has(id)) return
            seenSeqRef.current.add(id)
          }
          setLogs((prev) => {
            const next = [...prev, toUiLog(entry)]
            return next.length > 2000 ? next.slice(next.length - 2000) : next
          })
        })
        if (cancelled) {
          stop()
          return
        }
        unlisten = stop
        setConnected(true)
      } catch (error) {
        if (!cancelled) toast(`实时日志订阅失败：${String(error)}`, 'error')
      }
    }

    void bootstrap()
    return () => {
      cancelled = true
      unlisten?.()
      setConnected(false)
    }
  }, [desktop, replaceFromHistory, toast])

  /* ---- Browser preview only: keep the original demo live feed ---- */
  useEffect(() => {
    if (desktop) return
    if (paused || logs.length === 0) return
    const timer = window.setInterval(() => {
      setLogs((prev) => {
        if (prev.length === 0) return prev
        const tpl = DEMO_LIVE_POOL[liveIndexRef.current % DEMO_LIVE_POOL.length]
        liveIndexRef.current += 1
        const last = prev[prev.length - 1]
        return [
          ...prev,
          {
            id: nextIdRef.current++,
            timestamp: 0,
            time: nextClock(last.time),
            level: tpl.level,
            module: 'kernel',
            message: tpl.message,
          },
        ]
      })
    }, 8000)
    return () => window.clearInterval(timer)
  }, [desktop, paused, logs.length])

  /* ---- auto scroll to the bottom of the terminal list ---- */
  useEffect(() => {
    if (!autoScroll) return
    const el = listRef.current?.parentElement
    if (el) el.scrollTop = el.scrollHeight
  }, [autoScroll, logs])

  const normalizedQuery = query.trim().toLowerCase()
  const filtered = useMemo(
    () =>
      logs.filter((entry) => {
        if (moduleFilter !== 'all' && entry.module !== moduleFilter) return false
        if (levelFilter !== 'all' && entry.level !== levelFilter) return false
        if (!normalizedQuery) return true
        const haystack = `${entry.time} ${entry.level} ${entry.module} ${moduleLabel(entry.module)} ${entry.message}`.toLowerCase()
        return haystack.includes(normalizedQuery)
      }),
    [logs, moduleFilter, levelFilter, normalizedQuery],
  )

  const moduleFilters = useMemo(() => {
    if (!desktop) return DEMO_MODULE_ORDER.map((module) => ({ id: module as string, label: moduleLabel(module) }))
    const modules = new Set<string>(backendModules)
    for (const entry of logs) modules.add(entry.module)
    return Array.from(modules)
      .filter(Boolean)
      .sort((a, b) => moduleLabel(a).localeCompare(moduleLabel(b), 'zh-Hans-CN') || a.localeCompare(b))
      .map((module) => ({ id: module, label: moduleLabel(module) }))
  }, [desktop, backendModules, logs])

  const moduleCounts = useMemo(() => {
    const counts: Record<string, number> = { all: logs.length }
    for (const entry of logs) counts[entry.module] = (counts[entry.module] ?? 0) + 1
    return counts
  }, [logs])

  const levelCounts = useMemo(() => {
    const counts: Record<LevelFilter, number> = { all: logs.length, INFO: 0, WARN: 0, ERROR: 0 }
    for (const entry of logs) counts[entry.level] += 1
    return counts
  }, [logs])

  const hasActiveFilter = normalizedQuery !== '' || moduleFilter !== 'all' || levelFilter !== 'all'
  const hasLogs = logs.length > 0
  const latest = logs.length > 0 ? logs[logs.length - 1].time : null

  const resetFilters = () => {
    setQuery('')
    setModuleFilter('all')
    setLevelFilter('all')
  }

  const togglePause = () => {
    const next = !paused
    setPaused(next)
    if (desktop && !next) {
      void bridge.logs
        .query({ limit: 2000 })
        .then((history) => replaceFromHistory(history))
        .catch((error) => toast(`刷新日志失败：${String(error)}`, 'error'))
    }
    toast(next ? '已暂停实时日志接收' : '已继续实时日志接收', 'info')
  }

  const clearLogs = async () => {
    if (desktop) {
      try {
        await bridge.logs.clear()
        seenSeqRef.current.clear()
        setBackendModules([])
        setLogs([])
        setModuleFilter('all')
        toast('已清空日志缓冲区', 'info')
      } catch (error) {
        toast(`清空失败：${String(error)}`, 'error')
      }
      return
    }
    setLogs([])
    toast('已清空日志缓冲区（可点「恢复演示日志」找回）', 'info')
  }

  const restoreDemoLogs = () => {
    if (desktop) return
    setLogs(buildDemoLogs())
    resetFilters()
    toast('已恢复 128 条演示日志', 'success')
  }

  const copyVisible = () => {
    const text = filtered
      .map((entry) => `${entry.time} ${entry.level} [${entry.module}] ${entry.message}`)
      .join('\n')
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => undefined)
    toast(`已复制 ${filtered.length} 条日志到剪贴板`, 'success')
  }

  const exportLogs = async () => {
    if (desktop) {
      try {
        const path = await bridge.logs.export()
        toast(`日志已导出 → ${path}`, 'success')
      } catch (error) {
        toast(`导出失败：${String(error)}`, 'error')
      }
      return
    }
    toast(`已导出 ${filtered.length} 条日志 → ./logs/useful-tool-demo.log`, 'success')
  }

  return (
    <>
      <PageHeader
        eyebrow="底座与设置 · LOG CENTER"
        title="日志中心"
        description="所有模块的运行日志集中在这里。按模块与级别筛选，快速定位问题。"
        actions={
          <>
            <Button variant="secondary" onClick={copyVisible}>
              <Copy className="h-4 w-4" />
              复制当前
            </Button>
            <Button variant="primary" onClick={() => void exportLogs()}>
              <Download className="h-4 w-4" />
              导出日志
            </Button>
          </>
        }
      />

      {/* ---- level summary ---- */}
      <section className="mb-4 grid grid-cols-2 gap-3 [@container_main_(min-width:760px)]:grid-cols-4" aria-label="日志级别统计">
        <Card className="flex min-w-0 items-center justify-between overflow-hidden px-4 py-3">
          <div>
            <div className="type-caption-upper text-muted">日志总数</div>
            <div className="ut-tnum type-display-sm text-ink">{logs.length}</div>
          </div>
          <span className="font-mono text-[11px] text-muted-soft">条</span>
        </Card>
        {(['INFO', 'WARN', 'ERROR'] as LogLevel[]).map((lv) => (
          <Card key={lv} className="flex min-w-0 items-center justify-between overflow-hidden px-4 py-3">
            <div>
              <div className="type-caption-upper flex items-center gap-1.5 text-muted">
                <span className={cn('h-1.5 w-1.5 rounded-full', LEVEL_DOT[lv])} />
                {lv}
              </div>
              <div className="ut-tnum type-display-sm text-ink">{levelCounts[lv]}</div>
            </div>
            <span className={cn('font-mono text-[11px]', LEVEL_TEXT[lv])}>
              {lv === 'INFO' ? '正常' : lv === 'WARN' ? '警告' : '错误'}
            </span>
          </Card>
        ))}
      </section>

      {/* ---- filter bar ---- */}
      <Card className="mb-4 min-w-0 overflow-hidden p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索消息、模块、时间…"
              className="pl-9 pr-9"
              aria-label="搜索日志"
              data-testid="log-search"
            />
            {query && (
              <button
                type="button"
                aria-label="清除搜索"
                onClick={() => setQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted hover:bg-surface-soft hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {hasActiveFilter && (
            <Button variant="ghost" size="sm" onClick={resetFilters}>
              <RotateCcw className="h-3.5 w-3.5" />
              重置筛选
            </Button>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="type-caption-upper text-muted">模块</span>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                aria-pressed={moduleFilter === 'all'}
                data-testid="module-filter-all"
                onClick={() => setModuleFilter('all')}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-pill border px-3 text-[12.5px] font-medium transition-colors',
                  moduleFilter === 'all'
                    ? 'border-primary bg-primary text-on-primary'
                    : 'border-hairline bg-canvas text-body hover:bg-surface-soft hover:text-ink',
                )}
              >
                全部
                <span className={cn('ut-tnum text-[11px]', moduleFilter === 'all' ? 'text-on-primary/80' : 'text-muted-soft')}>
                  {moduleCounts.all ?? 0}
                </span>
              </button>
              {moduleFilters.map((item) => {
                const active = moduleFilter === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`module-filter-${item.id}`}
                    title={item.id}
                    onClick={() => setModuleFilter(item.id)}
                    className={cn(
                      'inline-flex h-7 items-center gap-1.5 rounded-pill border px-3 text-[12.5px] font-medium transition-colors',
                      active
                        ? 'border-primary bg-primary text-on-primary'
                        : 'border-hairline bg-canvas text-body hover:bg-surface-soft hover:text-ink',
                    )}
                  >
                    <span>{item.label}</span>
                    {item.label !== item.id && (
                      <span className={cn('font-mono text-[10px]', active ? 'text-on-primary/70' : 'text-muted-soft')}>
                        {item.id}
                      </span>
                    )}
                    <span className={cn('ut-tnum text-[11px]', active ? 'text-on-primary/80' : 'text-muted-soft')}>
                      {moduleCounts[item.id] ?? 0}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="type-caption-upper text-muted">级别</span>
            <div className="flex flex-wrap gap-1.5">
              {LEVEL_FILTERS.map((lv) => {
                const active = levelFilter === lv
                return (
                  <button
                    key={lv}
                    type="button"
                    aria-pressed={active}
                    data-testid={`level-filter-${lv}`}
                    onClick={() => setLevelFilter(lv)}
                    className={cn(
                      'inline-flex h-7 items-center gap-1.5 rounded-pill border px-3 font-mono text-[12px] font-medium transition-colors',
                      active
                        ? 'border-primary bg-primary text-on-primary'
                        : 'border-hairline bg-canvas text-body hover:bg-surface-soft hover:text-ink',
                    )}
                  >
                    {lv !== 'all' && <span className={cn('h-1.5 w-1.5 rounded-full', LEVEL_DOT[lv])} />}
                    {lv === 'all' ? '全部' : lv}
                    <span className={cn('ut-tnum text-[11px]', active ? 'text-on-primary/80' : 'text-muted-soft')}>
                      {levelCounts[lv]}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </Card>

      {/* ---- terminal ---- */}
      <TerminalWindow
        title="useful-tool.log"
        status={
          <span data-testid="logs-live-status" className="flex items-center gap-1.5 whitespace-nowrap">
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                paused ? 'bg-warning' : connected || !desktop ? 'bg-accent-teal ut-pulse' : 'bg-on-dark-soft',
              )}
            />
            {paused ? '已暂停' : loading ? '加载中' : connected || !desktop ? '实时' : '等待连接'}
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
            <span className="flex items-center gap-1.5 whitespace-nowrap text-[12px] text-on-dark-soft">
              自动滚动
              <Switch checked={autoScroll} onChange={setAutoScroll} label="自动滚动" />
            </span>
            <span className="h-3.5 w-px bg-white/10" aria-hidden />
            <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
            <button
              type="button"
              onClick={togglePause}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-on-dark-soft transition-colors hover:bg-surface-dark-elevated hover:text-on-dark"
            >
              {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              {paused ? '继续' : '暂停'}
            </button>
            <button
              type="button"
              onClick={() => void clearLogs()}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-on-dark-soft transition-colors hover:bg-surface-dark-elevated hover:text-on-dark"
            >
              <Trash2 className="h-3.5 w-3.5" />
              清空
            </button>
            <button
              type="button"
              onClick={copyVisible}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-on-dark-soft transition-colors hover:bg-surface-dark-elevated hover:text-on-dark"
            >
              <Copy className="h-3.5 w-3.5" />
              复制
            </button>
            <button
              type="button"
              onClick={() => void exportLogs()}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px] text-on-dark-soft transition-colors hover:bg-surface-dark-elevated hover:text-on-dark"
            >
              <Download className="h-3.5 w-3.5" />
              导出
            </button>
            </div>
          </div>
        }
        bodyClassName="max-h-[600px] min-h-[420px]"
      >
        <div ref={listRef} className="min-w-0 text-[12.5px] leading-[1.7]">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-20 text-center">
              <p className="text-on-dark-soft">
                {loading
                  ? '正在加载真实日志…'
                  : hasLogs
                    ? '没有匹配的日志，试试调整筛选条件。'
                    : '暂无日志。模块产生日志后会自动出现在这里。'}
              </p>
              <div className="flex items-center gap-2">
                {hasActiveFilter && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="rounded-md border border-white/10 px-3 py-1 text-[12px] text-on-dark hover:bg-surface-dark-elevated"
                  >
                    重置筛选
                  </button>
                )}
                {!hasLogs && !desktop && (
                  <button
                    type="button"
                    onClick={restoreDemoLogs}
                    className="rounded-md border border-white/10 px-3 py-1 text-[12px] text-on-dark hover:bg-surface-dark-elevated"
                  >
                    恢复演示日志
                  </button>
                )}
              </div>
            </div>
          ) : (
            filtered.map((entry) => (
              <div
                key={entry.id}
                data-log-line
                className="flex min-w-0 flex-col gap-1 rounded px-1 py-1.5 hover:bg-surface-dark-elevated [@container_main_(min-width:760px)]:grid [@container_main_(min-width:760px)]:grid-cols-[152px_52px_150px_1fr] [@container_main_(min-width:760px)]:gap-3 [@container_main_(min-width:760px)]:py-0"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2 [@container_main_(min-width:760px)]:contents">
                  <span className="ut-tnum whitespace-nowrap text-on-dark-soft">{entry.time}</span>
                  <span className={cn('whitespace-nowrap font-semibold', LEVEL_TEXT[entry.level])}>{entry.level}</span>
                  <span className="max-w-full truncate text-on-dark-soft" title={entry.module}>
                    {moduleLabel(entry.module)}
                    {moduleLabel(entry.module) !== entry.module && (
                      <span className="ml-1 font-mono text-[10.5px] text-muted-soft">{entry.module}</span>
                    )}
                  </span>
                </div>
                <span
                  data-testid="log-message"
                  className="block w-full min-w-0 whitespace-normal break-words text-on-dark [overflow-wrap:anywhere] [@container_main_(min-width:760px)]:mt-0"
                >
                  {entry.message}
                </span>
              </div>
            ))
          )}
        </div>
      </TerminalWindow>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 px-1 text-[12px] text-muted">
        <span className="ut-tnum" data-testid="log-count">
          共 {logs.length} 条 · 显示 {filtered.length} 条
        </span>
        <span className="flex items-center gap-3 text-muted-soft">
          <span>模块：{moduleFilter === 'all' ? '全部' : moduleLabel(moduleFilter)}</span>
          <span>级别：{levelFilter === 'all' ? '全部' : levelFilter}</span>
          {normalizedQuery && <span>搜索：「{query.trim()}」</span>}
          {latest && <span>最新：{latest}</span>}
        </span>
      </div>
    </>
  )
}
