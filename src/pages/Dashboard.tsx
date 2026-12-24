import { useEffect, useState, type ComponentType } from 'react'
import {
  ArrowRight,
  Bookmark,
  CheckCircle2,
  Code2,
  Globe2,
  Image as ImageIcon,
  Package,
  Puzzle,
  Sparkles,
  Type,
  Wifi,
} from 'lucide-react'
import { DEFAULT_GREETING, useApp } from '../lib/app-context'
import { PLUGIN_META, PLUGIN_ROUTE_KEYS, type RouteId } from '../lib/routes'
import { isPluginBlocked } from '../lib/plugin-policy'
import { Badge, Button, Card, PageHeader, Progress, StatusDot, TerminalWindow, cn } from '../components/ui'
import { RingGauge } from '../components/charts'

interface StatusDef {
  id: RouteId
  label: string
  value: string
  sub: string
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
  dot: 'success' | 'teal' | 'warning' | 'muted'
  foot: string
}

const STATUSES: StatusDef[] = [
  { id: 'campus-auth', label: '校园网认证', value: '已认证', sub: '心跳 28 秒前 · 10.14.23.87', icon: Wifi, dot: 'success', foot: '心跳正常' },
  { id: 'proxy', label: '系统代理', value: '规则模式', sub: '香港 01 · IPLC · 42 ms', icon: Globe2, dot: 'teal', foot: '已连接' },
  { id: 'components', label: '核心组件', value: '5 / 7', sub: '已安装 · 3 个运行中', icon: Package, dot: 'teal', foot: '组件管理' },
  { id: 'plugins', label: '插件', value: '11 / 11', sub: '已启用 · 随包预装插件', icon: Puzzle, dot: 'success', foot: '插件中心' },
]

const BOOKMARKS = [
  { name: 'GitHub', domain: 'github.com', glyph: 'G' },
  { name: '哔哩哔哩', domain: 'bilibili.com', glyph: 'B' },
  { name: '知乎', domain: 'zhihu.com', glyph: '知' },
  { name: '语雀', domain: 'yuque.com', glyph: '语' },
  { name: '百度网盘', domain: 'pan.baidu.com', glyph: '盘' },
  { name: '少数派', domain: 'sspai.com', glyph: '少' },
  { name: 'DeepSeek', domain: 'platform.deepseek.com', glyph: 'D' },
  { name: '微博', domain: 'weibo.com', glyph: '微' },
]

const CLIPBOARD = [
  { type: 'text', preview: 'https://github.com/LinOcean/useful-tool', meta: 'VS Code · 2 分钟前' },
  { type: 'code', preview: 'pnpm create vite@latest useful-tool -- --template react-ts', meta: 'Windows Terminal · 8 分钟前' },
  { type: 'text', preview: '明天 10:00 组会，3F 东会议室', meta: '微信 · 15 分钟前' },
  { type: 'image', preview: '屏幕截图 1440 × 900', meta: '截图工具 · 23 分钟前' },
]

const LOG_LINES = [
  { t: '14:32:08', lv: 'INFO', mod: 'campus', msg: '心跳 204 OK · 28 ms' },
  { t: '14:32:10', lv: 'INFO', mod: 'proxy', msg: '节点「香港 01 · IPLC」延迟 42 ms' },
  { t: '14:32:14', lv: 'INFO', mod: 'download', msg: 'aria2 任务 3 个 · 12.4 MB/s' },
  { t: '14:32:16', lv: 'WARN', mod: 'plugin', msg: '插件「二维码工具」等待权限确认' },
  { t: '14:32:18', lv: 'INFO', mod: 'kernel', msg: 'mihomo 内存 28.4 MB · 运行 3h 24m' },
]

const TOTAL_GB = 31.9
const BASE_MEM_PERCENT = 37
const AFTER_MEM_PERCENT = 29.5

function StatusCard({ s }: { s: StatusDef }) {
  const { navigate } = useApp()
  const Icon = s.icon
  const dotColor = s.dot === 'teal' ? 'var(--c-accent-teal)' : s.dot === 'warning' ? 'var(--c-warning)' : s.dot === 'success' ? 'var(--c-success)' : 'var(--c-muted-soft)'
  return (
    <button
      type="button"
      data-testid={`dashboard-status-${s.id}`}
      onClick={() => navigate(s.id as 'campus-auth' | 'proxy' | 'memory' | 'downloader')}
      className="group flex flex-col rounded-lg bg-surface-card p-5 text-left transition-colors hover:bg-surface-cream-strong"
    >
      <span className="flex items-center justify-between">
        <span className="type-caption-upper text-muted">{s.label}</span>
        <Icon className="h-[18px] w-[18px] text-muted" strokeWidth={1.7} />
      </span>
      <span className="mt-3 flex items-center gap-2">
        <span className="type-display-sm text-ink">{s.value}</span>
        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: dotColor }} />
      </span>
      <span className="mt-1 text-[12.5px] text-muted">{s.sub}</span>
      <span className="mt-4 flex items-center gap-1.5 border-t border-hairline-soft pt-3 text-[12px] text-muted">
        {s.foot}
        <ArrowRight className="ml-auto h-3.5 w-3.5 opacity-50 transition-transform group-hover:translate-x-0.5" />
      </span>
    </button>
  )
}

export function Dashboard() {
  const { navigate, toast, greeting, config } = useApp()
  const [mem, setMem] = useState(BASE_MEM_PERCENT)
  const [downloads, setDownloads] = useState([
    { name: 'ubuntu-24.04.2-desktop-amd64.iso', meta: '5.9 GB · 16 连接', pct: 68, speed: '8.4 MB/s' },
    { name: 'mihomo-latest-windows-amd64.zip', meta: '18.2 MB · 4 连接', pct: 42, speed: '3.1 MB/s' },
  ])

  useEffect(() => {
    const t = window.setInterval(() => {
      setDownloads((prev) => prev.map((d, i) => ({ ...d, pct: Math.min(99, d.pct + (i === 0 ? 0.35 : 0.9)) })))
    }, 1600)
    return () => window.clearInterval(t)
  }, [])

  const release = () => {
    if (mem >= BASE_MEM_PERCENT) {
      setMem(AFTER_MEM_PERCENT)
      toast('已释放 2.4 GB 内存 · 工作集与系统缓存已清理')
    } else {
      toast('内存已是最佳状态，无需重复清理', 'info')
    }
  }

  const usedGb = ((TOTAL_GB * mem) / 100).toFixed(1)

  const campusEnabled = config.pluginStates['useful.campus-auth']?.enabled ?? true
  const bookmarksEnabled = config.pluginStates['useful.bookmarks']?.enabled ?? true
  const enabledPluginCount = PLUGIN_ROUTE_KEYS.filter((key) => {
    const meta = PLUGIN_META[key]
    const enabled = config.pluginStates[meta.id]?.enabled ?? true
    const blocked = isPluginBlocked(
      { origin: 'builtin', capabilityScope: meta.capabilityScope, nativeBindings: meta.nativeBindings },
      config.pluginTrustMode,
    )
    return enabled && !blocked
  }).length
  const statuses = STATUSES.filter((s) => s.id !== 'campus-auth' || campusEnabled).map((s) =>
    s.id === 'plugins'
      ? { ...s, value: `${enabledPluginCount} / ${PLUGIN_ROUTE_KEYS.length}`, sub: '已启用 · 随包预装插件' }
      : s,
  )

  return (
    <>
      <PageHeader
        eyebrow="工作台 · DASHBOARD"
        title={greeting.trim() || DEFAULT_GREETING}
        description="今天一切就绪。这是 Useful Tool 的系统概览。"
        actions={
          <Button
            variant="secondary"
            onClick={() => toast(`系统体检完成：${statuses.length} 项状态正常，0 项异常`, 'success')}
          >
            <CheckCircle2 className="h-4 w-4" />
            系统体检
          </Button>
        }
      />

      {/* Row 1 — visible global status cards */}
      <section
        className={cn(
          'grid gap-4',
          statuses.length === 4 ? 'grid-cols-4' : statuses.length === 3 ? 'grid-cols-3' : 'grid-cols-2',
        )}
        aria-label="全局状态"
      >
        {statuses.map((s) => (
          <StatusCard key={s.id} s={s} />
        ))}
      </section>

      {/* Row 2 — active downloads + memory gauge on dark surface */}
      <section className="mt-4 grid grid-cols-12 gap-4">
        <div className="col-span-8 rounded-lg bg-surface-card p-6">
          <div className="flex items-end justify-between">
            <div>
              <h2 className="type-title-md text-ink">活跃下载</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">aria2 内核 · 2 个任务正在运行</p>
            </div>
            <button type="button" onClick={() => navigate('downloader')} className="type-caption inline-flex items-center gap-1 text-primary">
              查看全部 <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-4 space-y-4">
            {downloads.map((d) => (
              <div key={d.name}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="truncate font-mono text-[13px] text-ink">{d.name}</span>
                  <span className="ut-tnum shrink-0 text-[12px] text-muted">
                    {Math.round(d.pct)}% · {d.speed}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center gap-3">
                  <Progress value={d.pct} tone="primary" className="flex-1" />
                  <span className="w-28 shrink-0 whitespace-nowrap text-right text-[11px] text-muted-soft">{d.meta}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="col-span-4 flex flex-col justify-between rounded-lg bg-surface-dark p-6 text-on-dark" data-surface="dark">
          <div className="flex items-start justify-between">
            <span className="type-caption-upper text-on-dark-soft">内存占用</span>
            <Badge tone="teal" dot className="bg-transparent text-accent-teal">
              可清理
            </Badge>
          </div>
          <div className="mt-4 flex items-center gap-5">
            <RingGauge value={mem} size={112} stroke={8} color="var(--c-accent-teal)" trackColor="rgba(250,249,245,0.12)" ariaLabel={`内存占用 ${mem}%`}>
              <span className="ut-tnum type-display-sm text-on-dark">{mem}%</span>
            </RingGauge>
            <div>
              <div className="ut-tnum type-title-md text-on-dark">{usedGb} / {TOTAL_GB} GB</div>
              <div className="mt-1 text-[12px] text-on-dark-soft">已用 · 系统缓存 2.4 GB</div>
              <Button variant="secondary-on-dark" size="sm" className="mt-3" onClick={release}>
                <Sparkles className="h-3.5 w-3.5" />
                {mem >= BASE_MEM_PERCENT ? '释放 2.4 GB' : '已释放'}
              </Button>
            </div>
          </div>
        </div>
      </section>

      {/* Row 3 — bookmarks quick launch + recent clipboard */}
      <section className="mt-4 grid grid-cols-12 gap-4">
        {bookmarksEnabled && (
          <div data-testid="dashboard-bookmark-card" className="col-span-7 rounded-lg border border-hairline bg-canvas p-6">
            <div className="flex items-end justify-between">
              <div>
                <h2 className="type-title-md text-ink">常用书签 · 快捷启动</h2>
                <p className="mt-0.5 text-[12.5px] text-muted">来自 Chrome 书签，点击直接打开</p>
              </div>
              <button type="button" onClick={() => navigate('bookmarks')} className="type-caption inline-flex items-center gap-1 text-primary">
                <Bookmark className="h-3.5 w-3.5" /> 书签管理
              </button>
            </div>
            <div className="mt-4 grid grid-cols-4 gap-2">
              {BOOKMARKS.map((b) => (
                <button
                  key={b.name}
                  type="button"
                  onClick={() => toast(`已在默认浏览器打开 ${b.domain}（原型演示）`, 'info')}
                  className="flex items-center gap-2.5 rounded-md border border-hairline-soft p-2.5 text-left transition-colors hover:bg-surface-soft"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-card text-[13px] font-semibold text-ink">{b.glyph}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] text-ink">{b.name}</span>
                    <span className="block truncate text-[11px] text-muted-soft">{b.domain}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div
          data-testid="dashboard-clipboard-card"
          className={cn(
            'rounded-lg border border-hairline bg-canvas p-6',
            bookmarksEnabled ? 'col-span-5' : 'col-span-12',
          )}
        >
          <div className="flex items-end justify-between">
            <div>
              <h2 className="type-title-md text-ink">最近剪贴板</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">完全离线 · 仅保存在本机</p>
            </div>
            <button type="button" onClick={() => navigate('clipboard')} className="type-caption inline-flex items-center gap-1 text-primary">
              查看全部 <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-3 divide-y divide-hairline-soft">
            {CLIPBOARD.map((c) => {
              const Icon = c.type === 'code' ? Code2 : c.type === 'image' ? ImageIcon : Type
              return (
                <div key={c.preview} className="flex items-start gap-2.5 py-2.5 first:pt-2 last:pb-0">
                  <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
                  <div className="min-w-0 flex-1">
                    <p className={cn('truncate text-[13px] text-ink', c.type === 'code' && 'font-mono text-[12px]')}>{c.preview}</p>
                    <p className="mt-0.5 text-[11px] text-muted-soft">{c.meta}</p>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </section>

      {/* Row 4 — live log excerpt + today summary */}
      <section className="mt-4 grid grid-cols-12 gap-4">
        <TerminalWindow
          className="col-span-8"
          title="useful-tool.log"
          status={
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-accent-teal ut-pulse" /> 实时
            </span>
          }
          actions={
            <button type="button" onClick={() => navigate('logs')} className="text-[12px] text-on-dark-soft underline-offset-2 hover:text-on-dark hover:underline">
              打开日志中心
            </button>
          }
        >
          <div className="space-y-1 text-[12.5px]">
            {LOG_LINES.map((l) => (
              <div key={l.t + l.msg} className="grid grid-cols-[60px_44px_70px_1fr] gap-2">
                <span className="text-on-dark-soft">{l.t}</span>
                <span className={l.lv === 'WARN' ? 'text-accent-amber' : 'text-accent-teal'}>{l.lv}</span>
                <span className="text-on-dark-soft">{l.mod}</span>
                <span className="text-on-dark">{l.msg}</span>
              </div>
            ))}
          </div>
        </TerminalWindow>

        <Card className="col-span-4 flex flex-col justify-between p-6">
          <div>
            <h2 className="type-title-md text-ink">今日摘要</h2>
            <p className="mt-0.5 text-[12.5px] text-muted">自 00:00 起</p>
          </div>
          <div className="mt-4 space-y-2.5">
            {[
              ['已释放内存', '2.4 GB'],
              ['已拦截失效书签', '37 个'],
              ['已解锁音频', '12 首'],
              ['减少重复下载', '1.2 GB'],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between text-[13px]">
                <span className="flex items-center gap-2 text-body">
                  <StatusDot color="success" /> {k}
                </span>
                <span className="ut-tnum font-medium text-ink">{v}</span>
              </div>
            ))}
          </div>
        </Card>
      </section>
    </>
  )
}
