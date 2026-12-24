import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowRight,
  Check,
  Copy,
  FileDown,
  KeyRound,
  LoaderCircle,
  Lock,
  Router,
  ShieldCheck,
  TimerReset,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import {
  Badge,
  Button,
  Card,
  Field,
  IconTile,
  Input,
  Metric,
  Modal,
  PageHeader,
  Progress,
  Select,
  StatusDot,
  Switch,
  TerminalWindow,
  Textarea,
  cn,
} from '../../components/ui'

type AuthPhase = 'online' | 'authenticating' | 'offline'
type LogLevel = 'INFO' | 'WARN' | 'ERROR'

interface AuthLog {
  time: string
  level: LogLevel
  module: string
  message: string
}

interface CaptureTemplate {
  id: string
  name: string
  detail: string
  url: string
  fields: string
}

const PHASE_META: Record<
  AuthPhase,
  { label: string; badge: string; dot: 'success' | 'warning' | 'error'; description: string }
> = {
  online: {
    label: '已认证',
    badge: '在线',
    dot: 'success',
    description: '认证会话有效，心跳守护运行中。断线后按退避策略自动重连。',
  },
  authenticating: {
    label: '认证中…',
    badge: '进行中',
    dot: 'warning',
    description: '正在向认证地址提交凭据，约 1 秒内完成。',
  },
  offline: {
    label: '已断网',
    badge: '离线',
    dot: 'error',
    description: '心跳超时 2 次，认证会话已断开。点击「恢复网络」重新认证。',
  },
}

const INITIAL_LOGS: AuthLog[] = [
  { time: '14:31:58', level: 'INFO', module: 'daemon', message: '校园网认证守护进程启动 · campus-auth v0.1.0' },
  { time: '14:31:58', level: 'INFO', module: 'credential', message: '读取 DPAPI 凭据成功 · 账号 2023****78' },
  { time: '14:31:59', level: 'INFO', module: 'auth', message: '向 10.14.0.1:801 提交认证 · 模板 Dr.COM eportal' },
  { time: '14:31:59', level: 'INFO', module: 'auth', message: '认证成功 · 会话 4h · 分配 IP 10.14.23.87' },
  { time: '14:32:29', level: 'INFO', module: 'heartbeat', message: '心跳 #1 · 204 OK · 28 ms' },
  { time: '14:32:59', level: 'INFO', module: 'heartbeat', message: '心跳 #2 · 204 OK · 27 ms' },
  { time: '14:33:29', level: 'WARN', module: 'heartbeat', message: '心跳超时 1 次 · 800 ms 内无响应' },
  { time: '14:33:30', level: 'INFO', module: 'heartbeat', message: '重试 #1 成功 · 28 ms' },
  { time: '14:33:59', level: 'INFO', module: 'heartbeat', message: '心跳 #3 · 204 OK · 28 ms' },
  { time: '14:34:29', level: 'INFO', module: 'heartbeat', message: '心跳 #4 · 204 OK · 28 ms' },
]

const CAPTURE_TEMPLATES: CaptureTemplate[] = [
  {
    id: 'drcom',
    name: 'Dr.COM eportal',
    detail: '校园电信常见认证页 · POST 表单 · 4 个字段',
    url: 'http://10.14.0.1:801/eportal/portal/login',
    fields: 'user_account, user_password, wlan_user_ip, wlan_ac_ip',
  },
  {
    id: 'srun',
    name: '深澜 srun',
    detail: 'GET 跳转认证 · 6 个字段',
    url: 'http://10.14.0.1/srun_portal_pc',
    fields: 'action, username, password, ac_id, ip, chksum',
  },
  {
    id: 'ruijie',
    name: '锐捷 ePortal',
    detail: '分流认证页 · POST 表单 · 5 个字段',
    url: 'http://10.14.0.1:8080/eportal/portal/login',
    fields: 'userName, userPass, userIP, service, wlanAcIp',
  },
]

const CONNECTION_ROWS: Array<[string, string]> = [
  ['接入网卡', '以太网 2 · Realtek PCIe GbE'],
  ['网关', '10.14.0.1'],
  ['DNS', '10.14.0.2 · 223.5.5.5'],
  ['会话到期', '18:31:59 · 剩余 3h 58m'],
  ['MAC 地址', 'D8:BB:C1:4A:2E:71'],
]

const CREDENTIAL_PATH = '%APPDATA%\\UsefulTool\\credentials.dat'

function nowTime(): string {
  return new Date().toTimeString().slice(0, 8)
}

function maskAccount(value: string): string {
  const compact = value.replace(/\s/g, '')
  if (compact.length <= 4) return '****'
  if (compact.length <= 7) return `${compact.slice(0, 1)}****${compact.slice(-1)}`
  return `${compact.slice(0, 4)}****${compact.slice(-2)}`
}

function levelClass(level: LogLevel): string {
  if (level === 'INFO') return 'text-accent-teal'
  if (level === 'WARN') return 'text-accent-amber'
  return 'text-error'
}

export function CampusAuth() {
  const { toast } = useApp()
  const [phase, setPhase] = useState<AuthPhase>('online')
  const [heartbeatAt, setHeartbeatAt] = useState('14:32:08')
  const [heartbeatNote, setHeartbeatNote] = useState('28 秒前 · 204 OK')
  const [logs, setLogs] = useState<AuthLog[]>(INITIAL_LOGS)
  const authTimer = useRef<number | null>(null)

  const [account, setAccount] = useState('202310041278')
  const [credOpen, setCredOpen] = useState(false)
  const [draftAccount, setDraftAccount] = useState('')
  const [draftPassword, setDraftPassword] = useState('')

  const [heartbeat, setHeartbeat] = useState('30')
  const [authUrl, setAuthUrl] = useState('http://10.14.0.1:801/eportal/portal/login')
  const [templateName, setTemplateName] = useState('Dr.COM eportal')
  const [autoReconnect, setAutoReconnect] = useState(true)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [templatePick, setTemplatePick] = useState('drcom')
  const [captureRaw, setCaptureRaw] = useState('')

  useEffect(() => {
    return () => {
      if (authTimer.current !== null) window.clearTimeout(authTimer.current)
    }
  }, [])

  const pushLog = (level: LogLevel, module: string, message: string) => {
    setLogs((prev) => [...prev.slice(-79), { time: nowTime(), level, module, message }])
  }

  const beginAuth = (origin: 'manual' | 'recover') => {
    if (phase === 'authenticating') return
    setPhase('authenticating')
    pushLog('INFO', 'auth', origin === 'recover' ? '检测到网络恢复 · 开始重新认证' : '手动触发立即认证 · 读取 DPAPI 凭据')
    if (authTimer.current !== null) window.clearTimeout(authTimer.current)
    authTimer.current = window.setTimeout(() => {
      setPhase('online')
      setHeartbeatAt(nowTime())
      setHeartbeatNote('刚刚 · 204 OK')
      pushLog('INFO', 'auth', '认证成功 · 会话 4h · IP 10.14.23.87')
      pushLog('INFO', 'heartbeat', '心跳 #1 · 204 OK · 28 ms')
      toast('认证成功 · 已恢复在线 · 28 ms', 'success')
    }, 900)
  }

  const simulateOffline = () => {
    if (phase === 'authenticating') return
    setPhase('offline')
    setHeartbeatNote('超时 · 最后 14:32:08')
    pushLog('WARN', 'heartbeat', '模拟断网 · 心跳连续 2 次超时 · 会话已断开')
    pushLog('ERROR', 'campus', '网络不可达 · 等待恢复后重新认证')
    toast('已模拟断网 · 心跳已停止', 'warning')
  }

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined)
    toast(`已复制：${text}`, 'success')
  }

  const openCredentialModal = () => {
    setDraftAccount(account)
    setDraftPassword('')
    setCredOpen(true)
  }

  const saveCredential = () => {
    if (!draftAccount.trim() || !draftPassword) return
    const nextAccount = draftAccount.trim()
    setAccount(nextAccount)
    setCredOpen(false)
    setDraftPassword('')
    pushLog('INFO', 'credential', `凭据已更新 · 账号 ${maskAccount(nextAccount)} · DPAPI 已重新加密`)
    toast('凭据已更新 · Windows DPAPI 已加密保存', 'success')
  }

  const applyTemplate = () => {
    const rawMatch = captureRaw.match(/https?:\/\/[^\s'"]+/)
    if (rawMatch) {
      setAuthUrl(rawMatch[0])
      setTemplateName('自定义抓包')
      setTemplateOpen(false)
      setCaptureRaw('')
      toast('已从抓包原文解析认证地址 · 模板已导入', 'success')
      return
    }
    const picked = CAPTURE_TEMPLATES.find((t) => t.id === templatePick) ?? CAPTURE_TEMPLATES[0]
    setAuthUrl(picked.url)
    setTemplateName(picked.name)
    setTemplateOpen(false)
    setCaptureRaw('')
    toast(`已导入「${picked.name}」模板 · 认证地址已更新`, 'success')
  }

  const meta = PHASE_META[phase]
  const badgeTone = phase === 'online' ? 'teal' : phase === 'authenticating' ? 'warning' : 'error'
  const accountMask = maskAccount(account)

  return (
    <>
      <PageHeader
        eyebrow="网络中心 · CAMPUS AUTH"
        title="校园网认证"
        description="Dr.COM 校园网自动认证与心跳守护。凭据只在本机以 DPAPI 加密保存，断线后自动重连。"
        actions={
          phase === 'offline' ? (
            <Button variant="primary" onClick={() => beginAuth('recover')}>
              <Zap className="h-4 w-4" />
              恢复网络
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={simulateOffline} disabled={phase === 'authenticating'}>
                <WifiOff className="h-4 w-4" />
                模拟断网
              </Button>
              <Button variant="primary" onClick={() => beginAuth('manual')} disabled={phase === 'authenticating'}>
                {phase === 'authenticating' ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
                {phase === 'authenticating' ? '认证中…' : '立即认证'}
              </Button>
            </>
          )
        }
      />

      <section className="grid grid-cols-12 gap-4" aria-label="认证状态">
        <Card tone="card" className="col-span-8 p-6">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="type-caption-upper text-muted">连接状态 · CONNECTION</div>
              <div className="mt-2 flex items-center gap-3">
                <StatusDot color={meta.dot} pulse={phase !== 'offline'} />
                <span className="type-display-sm text-ink">{meta.label}</span>
                <Badge tone={badgeTone} dot>
                  {meta.badge}
                </Badge>
              </div>
              <p className="mt-1 text-[13px] text-body">{meta.description}</p>
            </div>
            <IconTile tone={phase === 'online' ? 'coral' : 'strong'} className="h-12 w-12">
              {phase === 'offline' ? <WifiOff className="h-5 w-5" /> : <Wifi className="h-5 w-5" />}
            </IconTile>
          </div>

          <div className="mt-6 grid grid-cols-4 divide-x divide-hairline-soft border-t border-hairline-soft pt-4">
            <div className="px-4 first:pl-0">
              <div className="type-caption-upper text-muted">心跳时间</div>
              <div className="ut-tnum mt-1 font-mono text-[20px] leading-[1.3] text-ink">{heartbeatAt}</div>
              <div className="mt-0.5 text-[12px] text-muted">{heartbeatNote}</div>
            </div>
            <div className="px-4">
              <div className="type-caption-upper text-muted">延迟</div>
              <div className="ut-tnum mt-1 font-mono text-[20px] leading-[1.3] text-ink">{phase === 'offline' ? '—' : '28 ms'}</div>
              <div className="mt-0.5 text-[12px] text-muted">阈值 500 ms</div>
            </div>
            <div className="px-4">
              <div className="type-caption-upper text-muted">本机 IP</div>
              <div className="ut-tnum mt-1 font-mono text-[20px] leading-[1.3] text-ink">10.14.23.87</div>
              <div className="mt-0.5 text-[12px] text-muted">10.14.0.0/20</div>
            </div>
            <div className="px-4">
              <div className="type-caption-upper text-muted">已在线</div>
              <div className="ut-tnum mt-1 font-mono text-[20px] leading-[1.3] text-ink">3h 24m</div>
              <div className="mt-0.5 text-[12px] text-muted">14:32 起 · 会话 4h</div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-1.5 text-[12px] text-muted-soft">
            <span className="type-caption-upper">状态机</span>
            <span className={cn('rounded-pill border px-2 py-0.5', phase === 'online' ? 'border-success bg-success/10 text-ink' : 'border-hairline')}>在线</span>
            <ArrowRight className="h-3 w-3" />
            <span className={cn('rounded-pill border px-2 py-0.5', phase === 'authenticating' ? 'border-warning bg-warning/10 text-ink' : 'border-hairline')}>认证中</span>
            <ArrowRight className="h-3 w-3" />
            <span className={cn('rounded-pill border px-2 py-0.5', phase === 'online' ? 'border-success bg-success/10 text-ink' : 'border-hairline')}>在线</span>
            <span className="ml-auto">立即认证 · 约 900 ms 完成</span>
          </div>
        </Card>

        <Card className="col-span-4 flex flex-col p-5">
          <div className="flex items-start justify-between">
            <div>
              <h2 className="type-title-md text-ink">今日概览</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">自 00:00 起 · 认证守护</p>
            </div>
            <Activity className="h-4 w-4 text-muted" strokeWidth={1.8} />
          </div>
          <div className="mt-4 grid grid-cols-2 gap-x-5 gap-y-4">
            <Metric value="4 次" label="今日认证" sub="成功 4 · 失败 0" />
            <Metric value="2,847" label="今日心跳" sub="丢包 0.02%" />
            <Metric value="28 ms" label="平均延迟" sub="阈值 500 ms" />
            <Metric value="1 次" label="今日掉线" sub="已自动恢复" />
          </div>
          <div className="mt-4 border-t border-hairline-soft pt-3">
            <div className="flex items-center justify-between type-caption text-ink">
              <span>认证成功率</span>
              <span className="ut-tnum">99.2%</span>
            </div>
            <Progress value={99.2} tone="teal" className="mt-1.5" height={4} />
          </div>
          <div className="mt-auto flex items-center justify-between border-t border-hairline-soft pt-3 text-[12px] text-muted">
            <span>守护时长</span>
            <span className="ut-tnum text-ink">3 小时 24 分</span>
          </div>
        </Card>
      </section>

      <section className="mt-4 grid grid-cols-12 gap-4" aria-label="凭据与认证参数">
        <Card className="col-span-4 flex flex-col p-5">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-primary" strokeWidth={1.8} />
            <h2 className="type-title-sm text-ink">DPAPI 加密凭据</h2>
            <Badge tone="teal" className="ml-auto">
              已加密
            </Badge>
          </div>
          <p className="mt-1 text-[12.5px] text-muted">明文只存在于内存，落盘即加密。</p>

          <div className="mt-4 rounded-md border border-hairline-soft bg-surface-soft p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="type-caption-upper text-muted">认证账号</span>
              <span className="font-mono text-[14px] text-ink">{accountMask}</span>
            </div>
            <div className="mt-2 flex items-center justify-between gap-3">
              <span className="type-caption-upper text-muted">密码</span>
              <span className="font-mono text-[16px] tracking-[0.18em] text-ink">••••••••••</span>
            </div>
          </div>

          <div className="mt-4 space-y-2 text-[12.5px]">
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted">加密方式</span>
              <span className="text-ink">Windows DPAPI · CurrentUser</span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted">凭据文件</span>
              <span className="flex items-center gap-1.5 font-mono text-[11px] text-ink">
                {CREDENTIAL_PATH}
                <button
                  type="button"
                  aria-label="复制凭据路径"
                  onClick={() => copyText(CREDENTIAL_PATH)}
                  className="rounded-sm p-0.5 text-muted hover:bg-surface-soft hover:text-ink"
                >
                  <Copy className="h-3 w-3" />
                </button>
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted">上次更新</span>
              <span className="ut-tnum text-ink">2026-12-21 20:14</span>
            </div>
          </div>

          <div className="mt-auto flex items-center gap-2 pt-4">
            <Button variant="secondary" size="sm" onClick={openCredentialModal}>
              <KeyRound className="h-3.5 w-3.5" />
              更新凭据
            </Button>
            <span className="text-[11px] text-muted-soft">仅当前 Windows 用户可解密</span>
          </div>
        </Card>

        <Card className="col-span-8 p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="type-title-sm text-ink">认证参数</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">心跳、认证地址与自动重连策略；改动即时写入 config.toml。</p>
            </div>
            <Badge tone="outline">模板 · {templateName}</Badge>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4">
            <Field label="心跳间隔" htmlFor="campus-heartbeat" hint="每隔这么久发送一次心跳包，超时 2 次判定掉线">
              <Select
                id="campus-heartbeat"
                value={heartbeat}
                onChange={(e) => {
                  setHeartbeat(e.target.value)
                  toast(`心跳间隔已调整为 ${e.target.value} 秒`, 'info')
                }}
              >
                <option value="15">15 秒</option>
                <option value="30">30 秒</option>
                <option value="60">60 秒</option>
                <option value="120">120 秒</option>
              </Select>
            </Field>
            <Field label="认证地址" htmlFor="campus-url" hint="Dr.COM eportal 登录接口，支持 http / https">
              <Input
                id="campus-url"
                value={authUrl}
                onChange={(e) => setAuthUrl(e.target.value)}
                spellCheck={false}
                className="font-mono text-[12.5px]"
              />
            </Field>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-4">
            <div className="rounded-md border border-hairline-soft bg-surface-soft p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="type-caption text-ink">抓包模板</span>
                <Badge tone="neutral">{templateName}</Badge>
              </div>
              <p className="mt-1 text-[12px] text-muted">从浏览器登录请求里识别认证地址与表单字段，免手填。</p>
              <Button variant="secondary" size="sm" className="mt-3" onClick={() => setTemplateOpen(true)}>
                <FileDown className="h-3.5 w-3.5" />
                抓包模板导入
              </Button>
            </div>

            <div className="rounded-md border border-hairline-soft bg-surface-soft p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="type-caption text-ink">自动重连</span>
                <Switch checked={autoReconnect} onChange={setAutoReconnect} label="自动重连" />
              </div>
              <p className="mt-1 text-[12px] text-muted">
                {autoReconnect ? '检测到掉线后自动重新认证，失败按指数退避重试。' : '已关闭：断线后不会自动重新认证。'}
              </p>
              <div className="mt-3 flex items-center gap-1.5 text-[12px] text-muted">
                <TimerReset className="h-3.5 w-3.5" />
                <span>指数退避 · 1s → 2s → 4s → 8s → 16s → 60s</span>
              </div>
            </div>
          </div>

          <div className="mt-4 rounded-md border border-hairline-soft bg-surface-soft px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <TimerReset className="h-3.5 w-3.5 text-muted" />
              <span className="type-caption text-ink">指数退避说明</span>
              <span className="text-[12px] text-muted">第 n 次失败后等待 2ⁿ 秒（封顶 60 秒）</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[12px] text-ink">
              {['1s', '2s', '4s', '8s', '16s', '32s', '60s'].map((s, i) => (
                <span key={s} className="flex items-center gap-1.5">
                  {i > 0 && <span className="text-muted-soft">→</span>}
                  <span className="rounded-sm border border-hairline bg-canvas px-1.5 py-0.5">{s}</span>
                </span>
              ))}
            </div>
            <p className="mt-2 text-[12px] text-muted">连续 5 次失败后暂停重连 10 分钟，并提示检查认证地址；恢复网络后自动清零重试次数。</p>
          </div>
        </Card>
      </section>

      <section className="mt-4 grid grid-cols-12 gap-4" aria-label="认证日志与连接详情">
        <TerminalWindow
          className="col-span-8"
          title="campus-auth.log"
          status={
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-accent-teal ut-pulse" /> 实时 · 共 {logs.length} 条
            </span>
          }
          actions={
            <button
              type="button"
              onClick={() => copyText(logs.map((l) => `${l.time} ${l.level} ${l.module} ${l.message}`).join('\n'))}
              className="text-[12px] text-on-dark-soft underline-offset-2 hover:text-on-dark hover:underline"
            >
              复制日志
            </button>
          }
        >
          <div className="space-y-1 text-[12.5px]">
            {logs.map((l, i) => (
              <div key={`${l.time}-${i}`} className="grid grid-cols-[64px_48px_78px_1fr] gap-2">
                <span className="text-on-dark-soft">{l.time}</span>
                <span className={levelClass(l.level)}>{l.level}</span>
                <span className="text-on-dark-soft">{l.module}</span>
                <span className="text-on-dark">{l.message}</span>
              </div>
            ))}
          </div>
        </TerminalWindow>

        <Card className="col-span-4 p-5">
          <div className="flex items-center gap-2">
            <Router className="h-4 w-4 text-muted" strokeWidth={1.8} />
            <h2 className="type-title-sm text-ink">连接详情</h2>
          </div>
          <dl className="mt-3 divide-y divide-hairline-soft text-[12.5px]">
            {CONNECTION_ROWS.map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-3 py-2 first:pt-0">
                <dt className="shrink-0 text-muted">{k}</dt>
                <dd className="truncate text-right text-ink">{v}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-3 flex items-start gap-2 rounded-md border border-hairline-soft bg-surface-soft p-3 text-[12px] text-muted">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
            <span>连接只在本机发起；认证凭据不会上传到任何云端，也不写入日志。</span>
          </div>
        </Card>
      </section>

      <Modal
        open={credOpen}
        onClose={() => setCredOpen(false)}
        title="更新凭据"
        description="凭据仅保存在本机，写入前经 Windows DPAPI 加密。"
        width={520}
        footer={
          <>
            <Button variant="secondary" onClick={() => setCredOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={saveCredential} disabled={!draftAccount.trim() || !draftPassword}>
              保存凭据
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="认证账号" htmlFor="cred-account">
            <Input id="cred-account" value={draftAccount} onChange={(e) => setDraftAccount(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="认证密码" htmlFor="cred-password" hint="明文不会落盘；保存后界面只显示圆点。">
            <Input
              id="cred-password"
              type="password"
              value={draftPassword}
              onChange={(e) => setDraftPassword(e.target.value)}
              placeholder="输入新的校园网密码"
              autoComplete="new-password"
            />
          </Field>
          <div className="flex items-start gap-2 rounded-md border border-hairline-soft bg-surface-soft p-3 text-[12px] text-muted">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              保存后写入 <span className="font-mono text-ink">{CREDENTIAL_PATH}</span>，由 Windows DPAPI（CurrentUser）加密，只有当前 Windows 账户能解密。
            </span>
          </div>
        </div>
      </Modal>

      <Modal
        open={templateOpen}
        onClose={() => setTemplateOpen(false)}
        title="抓包模板导入"
        description="选择一份已保存的抓包模板，自动填充认证地址与登录字段。"
        width={620}
        footer={
          <>
            <Button variant="secondary" onClick={() => setTemplateOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={applyTemplate}>
              导入模板
            </Button>
          </>
        }
      >
        <div className="space-y-2" role="radiogroup" aria-label="抓包模板">
          {CAPTURE_TEMPLATES.map((t) => {
            const picked = templatePick === t.id
            return (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={picked}
                onClick={() => setTemplatePick(t.id)}
                className={cn(
                  'flex w-full items-start gap-3 rounded-md border p-3 text-left transition-colors',
                  picked ? 'border-primary bg-surface-cream-strong' : 'border-hairline-soft hover:bg-surface-soft',
                )}
              >
                <span
                  className={cn(
                    'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                    picked ? 'border-primary bg-primary text-on-primary' : 'border-hairline bg-canvas text-transparent',
                  )}
                >
                  <Check className="h-3 w-3" strokeWidth={3} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="text-[13px] text-ink">{t.name}</span>
                    <span className="text-[11px] text-muted-soft">{t.fields}</span>
                  </span>
                  <span className="mt-0.5 block break-all font-mono text-[11px] text-muted">{t.url}</span>
                  <span className="block text-[12px] text-muted-soft">{t.detail}</span>
                </span>
              </button>
            )
          })}
        </div>
        <div className="mt-4">
          <div className="type-caption text-ink">或粘贴抓包原文（curl / HAR，可选）</div>
          <Textarea
            value={captureRaw}
            onChange={(e) => setCaptureRaw(e.target.value)}
            placeholder="curl 'http://10.14.0.1:801/eportal/portal/login?...' -H 'Cookie: ...'"
            spellCheck={false}
            className="mt-1.5 min-h-[76px] font-mono text-[12px]"
          />
          <p className="mt-1 text-[11px] text-muted-soft">检测到 http(s) 地址时会优先使用原文里的地址，模板记为「自定义抓包」。</p>
        </div>
      </Modal>
    </>
  )
}
