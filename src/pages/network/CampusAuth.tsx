import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  FileDown,
  KeyRound,
  LoaderCircle,
  Lock,
  LogOut,
  Router,
  ShieldCheck,
  TimerReset,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import {
  bridge,
  isTauri,
  type CampusAuthNetworkSettings,
  type CampusAuthStatus,
  type CampusAuthTemplate,
  type CampusCredentialInfo,
  type NetworkAdapterInfo,
  type PresetInfo,
  type ProbeUrlPreset,
} from '../../lib/bridge'
import { parseCurlCommand } from '../../lib/curl'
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

/** Phase 2C hotfix：bridge.ts 的 CampusAuthStatus 尚未包含真实网卡字段，本页只读扩展。 */
type CampusAuthStatusWithNetwork = CampusAuthStatus & {
  localIp?: string
  adapterName?: string
  gatewayIp?: string
  dnsServers?: string[]
  macAddress?: string
}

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

const CREDENTIAL_PATH = '%APPDATA%\\UsefulTool\\credentials.dat'

const FALLBACK_PRESETS: PresetInfo[] = [
  { id: 'drcom', name: 'Dr.COM Web Portal', description: '中国电信 Dr.COM Web Portal', defaultGateway: null, template: null },
  { id: 'sangfor', name: '深信服 AC', description: '深信服上网行为管理 AC 门户', defaultGateway: 'http://1.1.1.4', template: null },
  { id: 'custom', name: '自定义模板', description: '保留当前模板', defaultGateway: null, template: null },
]

const FALLBACK_PROBE_URLS: ProbeUrlPreset[] = [
  { id: 'gstatic', name: 'Google generate_204', url: 'http://www.gstatic.com/generate_204' },
  { id: 'msftconnecttest', name: 'Microsoft NCSI redirect', url: 'http://www.msftconnecttest.com/redirect' },
]

function nowTime(): string {
  return new Date().toTimeString().slice(0, 8)
}

function originOf(url: string, fallback: string): string {
  try {
    return new URL(url).origin
  } catch {
    return fallback
  }
}

function maskAccount(value: string): string {
  const compact = value.replace(/\s/g, '')
  if (compact.length <= 4) return '****'
  if (compact.length <= 7) return `${compact.slice(0, 1)}****${compact.slice(-1)}`
  return `${compact.slice(0, 4)}****${compact.slice(-2)}`
}

function backendPhase(state: string): AuthPhase {
  if (state === 'online') return 'online'
  if (state === 'connecting') return 'authenticating'
  return 'offline'
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function clockText(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const d = new Date(ms)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}

function dateTimeText(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function durationText(lastLoginMs: number): string {
  if (!lastLoginMs) return '—'
  const minutes = Math.max(0, Math.floor((Date.now() - lastLoginMs) / 60000))
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function templatePairsFromParams(data: string): Array<{ name: string; value: string }> {
  const pairs: Array<{ name: string; value: string }> = []
  new URLSearchParams(data).forEach((value, name) => {
    const lower = name.toLowerCase()
    if (/pass|pwd|密码/i.test(lower)) pairs.push({ name, value: '{{password}}' })
    else if (/user|account|账号|学号/i.test(lower)) pairs.push({ name, value: '{{account}}' })
    else pairs.push({ name, value })
  })
  return pairs
}

/** 浏览器 Copy as cURL 原文 → CampusAuthTemplate（本地解析，不执行内容，账号密码落成占位符）。 */
function templateFromCurl(raw: string, base: CampusAuthTemplate): CampusAuthTemplate {
  const parsed = parseCurlCommand(raw)
  if (!parsed.ok) throw new Error(parsed.error)
  let url = parsed.url
  let query: Array<{ name: string; value: string }> = []
  try {
    const u = new URL(parsed.url)
    query = templatePairsFromParams(u.search.replace(/^\?/, ''))
    u.search = ''
    url = u.toString()
  } catch {
    /* 保留原文 URL，交给后端校验 */
  }
  const form = parsed.data ? templatePairsFromParams(parsed.data) : []
  const headers = Object.entries(parsed.headers).map(([name, value]) => ({ name, value }))
  return {
    ...base,
    id: base.id || 'custom-curl',
    name: '自定义抓包',
    url,
    method: parsed.method || (parsed.data ? 'POST' : 'GET'),
    headers,
    query,
    form,
  }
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
  const [backendStatus, setBackendStatus] = useState<CampusAuthStatus | null>(null)
  const [credentialInfo, setCredentialInfo] = useState<CampusCredentialInfo | null>(null)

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

  /* ---- Phase 2A-fix：多网关预设 / 探活地址 / 网卡绑定 / 诊断沙箱 ---- */
  const [presets, setPresets] = useState<PresetInfo[]>([])
  const [presetId, setPresetId] = useState('drcom')
  const [gatewayUrl, setGatewayUrl] = useState('http://1.1.1.4')
  const [probeUrls, setProbeUrls] = useState<ProbeUrlPreset[]>([])
  const [netSettings, setNetSettings] = useState<CampusAuthNetworkSettings>({
    probeUrl: 'http://www.gstatic.com/generate_204',
    boundInterface: null,
  })
  const [adapters, setAdapters] = useState<NetworkAdapterInfo[]>([])
  const [presetBusy, setPresetBusy] = useState(false)
  const [netBusy, setNetBusy] = useState(false)
  const [diagBusy, setDiagBusy] = useState<'probe' | 'login' | null>(null)
  const [diagLines, setDiagLines] = useState<string[]>([])
  const [advancedOpen, setAdvancedOpen] = useState(false)

  const pushLog = (level: LogLevel, module: string, message: string) => {
    setLogs((prev) => [...prev.slice(-79), { time: nowTime(), level, module, message }])
  }

  const reflectBackendStatus = (next: CampusAuthStatus) => {
    setBackendStatus(next)
    setPhase(backendPhase(next.state))
    if (next.lastCheckedMs > 0) setHeartbeatAt(clockText(next.lastCheckedMs))
    setHeartbeatNote(next.message || (next.state === 'online' ? '刚刚 · 204 OK' : next.state))
    setCredentialInfo((prev) => ({
      hasCredentials: next.hasCredentials,
      accountMasked: next.accountMasked || (next.hasCredentials ? prev?.accountMasked || '' : ''),
    }))
  }

  useEffect(() => {
    return () => {
      if (authTimer.current !== null) window.clearTimeout(authTimer.current)
    }
  }, [])

  /* Phase 2A：Tauri 桌面端接入真实校园网认证后端；纯浏览器演示模式保持原样。 */
  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    let unsubscribe: (() => void) | undefined

    const apply = (next: CampusAuthStatus) => {
      if (!cancelled) reflectBackendStatus(next)
    }

    void bridge.campusAuth
      .onStatus(apply)
      .then((off) => {
        if (cancelled) off()
        else unsubscribe = off
      })
      .catch((error: unknown) => {
        if (!cancelled) pushLog('WARN', 'campus', `状态订阅失败 · ${errorText(error)}`)
      })

    void (async () => {
      try {
        const status = await bridge.campusAuth.getStatus()
        if (!cancelled) reflectBackendStatus(status)
      } catch (error) {
        if (!cancelled) pushLog('WARN', 'campus', `读取校园网认证状态失败 · ${errorText(error)}`)
      }
      try {
        const info = await bridge.campusAuth.credentialInfo()
        if (!cancelled) setCredentialInfo(info)
      } catch (error) {
        if (!cancelled) pushLog('WARN', 'credential', `读取凭据信息失败 · ${errorText(error)}`)
      }
      try {
        const template = await bridge.campusAuth.getTemplate()
        if (!cancelled) {
          if (template.url) setAuthUrl(template.url)
          if (template.name) setTemplateName(template.name)
          if (template.url) setGatewayUrl(originOf(template.url, 'http://1.1.1.4'))
          if (template.presetId) setPresetId(template.presetId)
          else if (template.id.toLowerCase().includes('sangfor')) setPresetId('sangfor')
          else if (template.id.toLowerCase().includes('drcom')) setPresetId('drcom')
        }
      } catch {
        /* 模板读取失败时保留现有占位 */
      }
    })()

    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [])

  /* 预设清单、探活地址、网卡列表与网络设置：浏览器回退与 Tauri 共用同一桥接契约。 */
  useEffect(() => {
    let cancelled = false
    void bridge.campusAuth
      .listPresets()
      .then((list) => {
        if (!cancelled) setPresets(list)
      })
      .catch(() => undefined)
    void bridge.campusAuth
      .listProbeUrls()
      .then((list) => {
        if (!cancelled) setProbeUrls(list)
      })
      .catch(() => undefined)
    void bridge.campusAuth
      .getNetworkSettings()
      .then((settings) => {
        if (!cancelled) setNetSettings(settings)
      })
      .catch(() => undefined)
    void bridge.campusAuth
      .listNetworkAdapters()
      .then((list) => {
        if (!cancelled) setAdapters(list)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const beginAuth = (origin: 'manual' | 'recover') => {
    if (phase === 'authenticating') return
    if (isTauri()) {
      setPhase('authenticating')
      pushLog('INFO', 'auth', origin === 'recover' ? '检测到网络恢复 · 开始重新认证' : '手动触发立即认证 · 调用本机认证')
      void (async () => {
        try {
          const next = await bridge.campusAuth.login()
          reflectBackendStatus(next)
          if (next.state === 'online') {
            pushLog('INFO', 'auth', `认证成功 · ${next.message || '已在线'}${next.latencyMs ? ` · ${next.latencyMs} ms` : ''}`)
            toast('认证成功 · 已恢复在线', 'success')
          } else {
            pushLog('WARN', 'auth', next.message || `认证未完成 · ${next.state}`)
            toast(next.message || '认证未完成', 'warning')
          }
        } catch (error) {
          setPhase('offline')
          pushLog('ERROR', 'auth', `认证失败 · ${errorText(error)}`)
          toast(`认证失败：${errorText(error)}`, 'error')
        }
      })()
      return
    }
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

  const disconnectAuth = () => {
    if (!isTauri()) return
    void (async () => {
      try {
        const next = await bridge.campusAuth.disconnect()
        reflectBackendStatus(next)
        pushLog('INFO', 'auth', `已手动断开 · ${next.message || '已退出认证'}`)
        toast('已断开校园网认证', 'info')
      } catch (error) {
        pushLog('ERROR', 'auth', `断开认证失败 · ${errorText(error)}`)
        toast(`断开认证失败：${errorText(error)}`, 'error')
      }
    })()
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
    if (isTauri()) {
      void (async () => {
        try {
          const info = await bridge.campusAuth.saveCredentials(nextAccount, draftPassword)
          setCredentialInfo(info)
          setAccount(nextAccount)
          setCredOpen(false)
          setDraftPassword('')
          pushLog('INFO', 'credential', `凭据已更新 · 账号 ${info.accountMasked} · DPAPI 已重新加密`)
          toast('凭据已更新 · Windows DPAPI 已加密保存', 'success')
          const status = await bridge.campusAuth.login()
          reflectBackendStatus(status)
          if (status.state === 'online') pushLog('INFO', 'auth', `认证成功 · ${status.message || '已在线'}`)
        } catch (error) {
          pushLog('ERROR', 'credential', `凭据更新失败 · ${errorText(error)}`)
          toast(`凭据更新失败：${errorText(error)}`, 'error')
        }
      })()
      return
    }
    setAccount(nextAccount)
    setCredOpen(false)
    setDraftPassword('')
    pushLog('INFO', 'credential', `凭据已更新 · 账号 ${maskAccount(nextAccount)} · DPAPI 已重新加密`)
    toast('凭据已更新 · Windows DPAPI 已加密保存', 'success')
  }

  const clearCredential = () => {
    if (!isTauri()) return
    void (async () => {
      try {
        const info = await bridge.campusAuth.clearCredentials()
        setCredentialInfo(info)
        pushLog('INFO', 'credential', '已清除本机 DPAPI 凭据')
        toast('已清除本机 DPAPI 凭据', 'success')
        const next = await bridge.campusAuth.getStatus()
        reflectBackendStatus(next)
      } catch (error) {
        toast(`清除凭据失败：${errorText(error)}`, 'error')
      }
    })()
  }

  const applyTemplate = () => {
    if (isTauri()) {
      const raw = captureRaw.trim()
      if (raw.startsWith('{')) {
        void bridge.campusAuth
          .importTemplate(raw)
          .then((tpl) => {
            setAuthUrl(tpl.url)
            setTemplateName(tpl.name || '自定义模板')
            setTemplateOpen(false)
            setCaptureRaw('')
            toast(`已导入模板「${tpl.name}」· 认证地址已更新`, 'success')
          })
          .catch((error: unknown) => toast(`导入模板失败：${errorText(error)}`, 'error'))
        return
      }
      void (async () => {
        try {
          const base = await bridge.campusAuth.getTemplate()
          if (raw) {
            if (/curl\s/i.test(raw)) {
              const saved = await bridge.campusAuth.saveTemplate(templateFromCurl(raw, base))
              setAuthUrl(saved.url)
              setTemplateName(saved.name)
            } else {
              const rawMatch = raw.match(/https?:\/\/[^\s'"]+/)
              if (!rawMatch) {
                toast('未识别到认证地址 · 请粘贴 curl 或模板 JSON', 'error')
                return
              }
              const saved = await bridge.campusAuth.saveTemplate({ ...base, name: '自定义抓包', url: rawMatch[0] })
              setAuthUrl(saved.url)
              setTemplateName(saved.name)
            }
          } else {
            const picked = CAPTURE_TEMPLATES.find((t) => t.id === templatePick) ?? CAPTURE_TEMPLATES[0]
            const saved = await bridge.campusAuth.saveTemplate({ ...base, name: picked.name, url: picked.url })
            setAuthUrl(saved.url)
            setTemplateName(saved.name)
            toast(`已导入「${saved.name}」模板 · 认证地址已更新`, 'success')
            setTemplateOpen(false)
            setCaptureRaw('')
            return
          }
          setTemplateOpen(false)
          setCaptureRaw('')
          toast('抓包模板已保存 · 认证地址已更新', 'success')
        } catch (error) {
          toast(`导入模板失败：${errorText(error)}`, 'error')
        }
      })()
      return
    }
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

  const exportTemplate = () => {
    if (!isTauri()) return
    void (async () => {
      try {
        const json = await bridge.campusAuth.exportTemplate()
        await navigator.clipboard?.writeText(json).catch(() => undefined)
        toast('模板 JSON 已导出并复制到剪贴板', 'success')
      } catch (error) {
        toast(`导出模板失败：${errorText(error)}`, 'error')
      }
    })()
  }

  const presetList = presets.length > 0 ? presets : FALLBACK_PRESETS
  const probeList = probeUrls.length > 0 ? probeUrls : FALLBACK_PROBE_URLS
  const DEFAULT_GATEWAYS: Record<string, string> = { drcom: 'http://10.0.0.1', sangfor: 'http://1.1.1.4' }
  const boundAdapter = adapters.find((a) => a.friendlyName === (netSettings.boundInterface ?? ''))

  const applyGatewayPreset = (nextPreset: string, gateway: string) => {
    setPresetBusy(true)
    const info = presetList.find((p) => p.id === nextPreset)
    const effectiveGateway = gateway.trim() || info?.defaultGateway || DEFAULT_GATEWAYS[nextPreset] || ''
    void bridge.campusAuth
      .applyPreset(nextPreset, nextPreset === 'custom' ? undefined : effectiveGateway || undefined)
      .then((tpl) => {
        if (tpl.url) setAuthUrl(tpl.url)
        if (tpl.name) setTemplateName(tpl.name)
        if (tpl.url) setGatewayUrl(originOf(tpl.url, effectiveGateway || 'http://1.1.1.4'))
        setPresetId(tpl.presetId || nextPreset)
        pushLog('INFO', 'template', `已应用网关协议预设 · ${tpl.name}`)
        toast(`已切换网关协议预设：${tpl.name}`, 'success')
      })
      .catch((error: unknown) => {
        pushLog('ERROR', 'template', `应用预设失败 · ${errorText(error)}`)
        toast(`应用预设失败：${errorText(error)}`, 'error')
      })
      .finally(() => setPresetBusy(false))
  }

  const handlePresetChange = (nextPreset: string) => {
    setPresetId(nextPreset)
    if (nextPreset === 'custom') {
      toast('已切换为自定义模板 · 可继续编辑认证地址或导入抓包', 'info')
      return
    }
    const info = presetList.find((p) => p.id === nextPreset)
    const gateway = info?.defaultGateway || DEFAULT_GATEWAYS[nextPreset] || gatewayUrl
    if (gateway) setGatewayUrl(gateway)
    applyGatewayPreset(nextPreset, gateway)
  }

  const handleGatewayApply = () => {
    if (presetId === 'custom') {
      toast('自定义模板请直接修改认证地址或使用抓包模板导入', 'info')
      return
    }
    applyGatewayPreset(presetId, gatewayUrl)
  }

  const saveNetSettings = (patch: Partial<CampusAuthNetworkSettings>) => {
    const next: CampusAuthNetworkSettings = {
      probeUrl: patch.probeUrl ?? netSettings.probeUrl,
      boundInterface: patch.boundInterface === undefined ? (netSettings.boundInterface ?? null) : patch.boundInterface,
    }
    setNetSettings(next)
    setNetBusy(true)
    void bridge.campusAuth
      .setNetworkSettings(next)
      .then((saved) => {
        setNetSettings(saved)
        toast('网络绑定设置已保存 · 立即生效', 'success')
        if (isTauri()) {
          void bridge.campusAuth
            .getStatus()
            .then((status) => reflectBackendStatus(status))
            .catch(() => undefined)
        }
      })
      .catch((error: unknown) => toast(`保存网络设置失败：${errorText(error)}`, 'error'))
      .finally(() => setNetBusy(false))
  }

  const runDiagnoseProbe = () => {
    if (diagBusy) return
    setDiagBusy('probe')
    setDiagLines(['[diagnose] 开始诊断探活…'])
    void bridge.campusAuth
      .diagnoseProbe()
      .then((report) => {
        const lines: string[] = []
        lines.push(`[nic] bound=${report.boundInterface ?? '自动/不绑定'} · ipv4=${report.boundInterfaceIpv4 ?? (report.localIpv4 || '—')}`)
        lines.push(`[net] no_proxy=${report.noProxy ? 'true' : 'false'} · probeUrl=${report.probeUrl}`)
        if (report.failReason) lines.push(`[fail] ${report.failReason}`)
        for (const r of report.results) {
          lines.push(
            `[probe] ${r.url} → ${r.outcome} · status=${r.statusCode ?? '—'}${r.location ? ` · location=${r.location}` : ''}${r.error ? ` · error=${r.error}` : ''} · ${r.elapsedMs} ms`,
          )
        }
        setDiagLines(lines)
        pushLog('INFO', 'diagnose', `诊断探活完成 · ${report.results.length} 个探活地址`)
      })
      .catch((error: unknown) => setDiagLines([`[error] 诊断探活失败：${errorText(error)}`]))
      .finally(() => setDiagBusy(null))
  }

  const runDiagnoseLogin = () => {
    if (diagBusy) return
    setDiagBusy('login')
    setDiagLines(['[diagnose] 开始试登诊断…'])
    void bridge.campusAuth
      .diagnoseLogin()
      .then((report) => {
        const lines: string[] = []
        lines.push(`[nic] bound=${report.boundInterface ?? '自动/不绑定'} · ipv4=${report.localIpv4 || '—'} · no_proxy=${report.noProxy ? 'true' : 'false'}`)
        lines.push(`[account] ${report.accountMasked || '未设置'}`)
        lines.push(`[request] ${report.method} ${report.url}`)
        lines.push(`[headers] ${report.headerKeys.join(', ') || '—'}`)
        lines.push(`[form] ${report.formFieldNames.join(', ') || '—'}`)
        for (const field of report.formFields) lines.push(`  ${field.name} = ${field.valueMasked}`)
        if (report.failReason) lines.push(`[fail] ${report.failReason}`)
        if (report.attempted) {
          lines.push(
            `[response] HTTP ${report.httpStatus ?? '—'} · parsedSuccess=${report.parsedSuccess === null || report.parsedSuccess === undefined ? '—' : String(report.parsedSuccess)} · ${report.elapsedMs} ms`,
          )
          lines.push(`[message] ${report.message}`)
          if (report.decodedBody) lines.push(`[body] ${report.decodedBody.slice(0, 4000)}`)
        }
        setDiagLines(lines)
        pushLog('INFO', 'diagnose', `试登诊断完成 · ${report.message}`)
      })
      .catch((error: unknown) => setDiagLines([`[error] 试登诊断失败：${errorText(error)}`]))
      .finally(() => setDiagBusy(null))
  }

  const meta = PHASE_META[phase]
  const realMode = isTauri()
  const netStatus = backendStatus as CampusAuthStatusWithNetwork | null
  const backendState = realMode ? backendStatus?.state : undefined
  const badgeTone = phase === 'online' ? 'teal' : phase === 'authenticating' ? 'warning' : 'error'
  const stateLabel =
    realMode && backendStatus?.businessRejected
      ? '业务拒登'
      : realMode && backendState === 'disabled'
        ? '已禁用'
        : realMode && backendState === 'error'
          ? '认证异常'
          : meta.label
  const stateBadge =
    realMode && backendStatus?.businessRejected
      ? '拒登'
      : realMode && backendState === 'disabled'
        ? '已停用'
        : realMode && backendState === 'error'
          ? '异常'
          : meta.badge
  const statusDescription = realMode && backendStatus?.message ? backendStatus.message : meta.description
  const latencyLabel = realMode
    ? backendStatus && backendStatus.latencyMs > 0
      ? `${backendStatus.latencyMs} ms`
      : '—'
    : phase === 'offline'
      ? '—'
      : '28 ms'
  const localIpLabel = realMode ? netStatus?.localIp || '—' : '10.14.23.87'
  const onlineDurationLabel = realMode ? (backendStatus?.lastLoginMs ? durationText(backendStatus.lastLoginMs) : '—') : '3h 24m'
  const lastUpdatedLabel = realMode ? (backendStatus?.lastLoginMs ? dateTimeText(backendStatus.lastLoginMs) : '—') : '2026-12-21 20:14'
  const credentialBadge = realMode && credentialInfo?.hasCredentials === false ? '未设置' : '已加密'
  const accountMask = realMode
    ? credentialInfo?.accountMasked || (credentialInfo?.hasCredentials === false ? '未设置' : '—')
    : maskAccount(account)
  const currentPreset = presetList.find((p) => p.id === presetId)
  const currentPresetName = currentPreset?.name ?? presetId
  const operatorLabel = currentPreset?.description || currentPresetName
  const heartbeatNoteLabel =
    heartbeatNote.trim().length === 0
      ? '—'
      : heartbeatNote === statusDescription || /认证成功[（(]HTTP\s*\d+[)）]/i.test(heartbeatNote)
        ? '最近一次心跳'
        : heartbeatNote
  const connectionRows: Array<[string, string]> = realMode
    ? [
        ['本机 IP', netStatus?.localIp || '—'],
        ['接入网卡', netStatus?.adapterName || '—'],
        ['默认网关', netStatus?.gatewayIp || '—'],
        ['DNS', netStatus?.dnsServers && netStatus.dnsServers.length > 0 ? netStatus.dnsServers.join(' · ') : '—'],
        ['MAC 地址', netStatus?.macAddress || '—'],
        ['运营商 / 平台', operatorLabel],
        ['认证方式', templateName],
        ['认证网关', gatewayUrl || '—'],
      ]
    : [
        ['本机 IP', '10.14.23.87'],
        ['接入网卡', '以太网 2 · Realtek PCIe GbE'],
        ['默认网关', '10.14.0.1'],
        ['DNS', '10.14.0.2 · 223.5.5.5'],
        ['MAC 地址', 'D8:BB:C1:4A:2E:71'],
        ['运营商 / 平台', operatorLabel],
        ['认证方式', templateName],
        ['认证网关', gatewayUrl || '—'],
      ]

  return (
    <>
      <PageHeader
        eyebrow="网络中心 · CAMPUS AUTH"
        title="校园网认证"
        description="Dr.COM / 深信服 AC 多网关自动认证与心跳守护。凭据只在本机以 DPAPI 加密保存，断线后自动重连。"
        actions={
          phase === 'offline' ? (
            <Button variant="primary" onClick={() => beginAuth('recover')}>
              <Zap className="h-4 w-4" />
              恢复网络
            </Button>
          ) : (
            <>
              {realMode ? (
                phase === 'online' && (
                  <Button variant="secondary" onClick={disconnectAuth}>
                    <LogOut className="h-4 w-4" />
                    断开认证
                  </Button>
                )
              ) : (
                <Button variant="secondary" onClick={simulateOffline} disabled={phase === 'authenticating'}>
                  <WifiOff className="h-4 w-4" />
                  模拟断网
                </Button>
              )}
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
                <span className="type-display-sm text-ink">{stateLabel}</span>
                <Badge tone={badgeTone} dot>
                  {stateBadge}
                </Badge>
                {realMode && (
                  <span
                    data-testid="campus-auth-real-source"
                    data-state={backendState ?? 'loading'}
                    className="rounded-pill border border-hairline px-2 py-0.5 text-[11px] text-muted"
                  >
                    真实后端 · {backendState ?? '读取中'}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[13px] text-body">{statusDescription}</p>
            </div>
            <IconTile tone={phase === 'online' ? 'coral' : 'strong'} className="h-12 w-12">
              {phase === 'offline' ? <WifiOff className="h-5 w-5" /> : <Wifi className="h-5 w-5" />}
            </IconTile>
          </div>

          <div className="mt-6 grid grid-cols-3 divide-x divide-hairline-soft border-t border-hairline-soft pt-4">
            <div className="px-4 first:pl-0">
              <div className="type-caption-upper text-muted">心跳时间</div>
              <div className="ut-tnum mt-1 font-mono text-[20px] leading-[1.3] text-ink">{heartbeatAt}</div>
              <div className="mt-0.5 truncate text-[12px] text-muted">{heartbeatNoteLabel}</div>
            </div>
            <div className="px-4">
              <div className="type-caption-upper text-muted">延迟</div>
              <div className="ut-tnum mt-1 font-mono text-[20px] leading-[1.3] text-ink">{latencyLabel}</div>
              <div className="mt-0.5 text-[12px] text-muted">阈值 500 ms</div>
            </div>
            <div className="px-4">
              <div className="type-caption-upper text-muted">本机 IP</div>
              <div className="ut-tnum mt-1 font-mono text-[20px] leading-[1.3] text-ink">{localIpLabel}</div>
              <div className="mt-0.5 truncate text-[12px] text-muted">{realMode ? netStatus?.adapterName || '—' : '10.14.0.0/20'}</div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-1.5 text-[12px] text-muted-soft">
            <span className="type-caption-upper">状态机</span>
            <span className={cn('rounded-pill border px-2 py-0.5', phase === 'online' ? 'border-success bg-success/10 text-ink' : 'border-hairline')}>在线</span>
            <ArrowRight className="h-3 w-3" />
            <span className={cn('rounded-pill border px-2 py-0.5', phase === 'authenticating' ? 'border-warning bg-warning/10 text-ink' : 'border-hairline')}>认证中</span>
            <ArrowRight className="h-3 w-3" />
            <span className={cn('rounded-pill border px-2 py-0.5', phase === 'online' ? 'border-success bg-success/10 text-ink' : 'border-hairline')}>在线</span>
            <span className="ml-auto inline-flex items-center gap-2">
              <span>
                本次会话 <span className="ut-tnum text-ink">{onlineDurationLabel}</span>
              </span>
              <span className="text-muted-soft">·</span>
              <span>立即认证约 900 ms 完成</span>
            </span>
          </div>

          <div className="mt-4 border-t border-hairline-soft pt-4">
            <div className="flex items-center gap-2">
              <Router className="h-4 w-4 text-muted" strokeWidth={1.8} />
              <h3 className="type-caption text-ink">连接详情</h3>
              <span className="ml-auto text-[11px] text-muted-soft">本机采集 · 只读</span>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-x-8 text-[12.5px]">
              {connectionRows.map(([k, v]) => (
                <div key={k} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-hairline-soft py-1.5">
                  <dt className="shrink-0 text-muted">{k}</dt>
                  <dd className="min-w-0 truncate text-right text-ink" title={v}>
                    {v}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="mt-3 flex items-start gap-2 rounded-md border border-hairline-soft bg-surface-soft p-2.5 text-[11.5px] text-muted">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
              <span>连接只在本机发起；认证凭据不会上传到任何云端，也不写入日志。</span>
            </div>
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
          <div className="mt-4 border-t border-hairline-soft pt-3">
            <div className="type-caption-upper text-muted">守护参数</div>
            <dl className="mt-2 space-y-1.5 text-[12.5px]">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted">心跳间隔</dt>
                <dd className="ut-tnum text-ink">{heartbeat} 秒</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-muted">自动重连</dt>
                <dd className="text-ink">{autoReconnect ? '已开启' : '已关闭'}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="shrink-0 text-muted">认证模板</dt>
                <dd className="truncate text-ink">{templateName}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="shrink-0 text-muted">上次认证</dt>
                <dd className="ut-tnum truncate text-ink">{lastUpdatedLabel}</dd>
              </div>
            </dl>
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
              {credentialBadge}
            </Badge>
          </div>
          <p className="mt-1 text-[12.5px] text-muted">明文只存在于内存，落盘即加密。</p>

          <div className="mt-4 rounded-md border border-hairline-soft bg-surface-soft p-4">
            <div className="flex items-center justify-between gap-3">
              <span className="type-caption-upper text-muted">认证账号</span>
              <span data-testid="campus-auth-account-masked" className="font-mono text-[14px] text-ink">
                {accountMask}
              </span>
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
              <span className="ut-tnum text-ink">{lastUpdatedLabel}</span>
            </div>
          </div>

          <div className="mt-auto flex items-center gap-2 pt-4">
            <Button variant="secondary" size="sm" onClick={openCredentialModal}>
              <KeyRound className="h-3.5 w-3.5" />
              更新凭据
            </Button>
            {realMode && credentialInfo?.hasCredentials && (
              <Button variant="ghost" size="sm" onClick={clearCredential}>
                清除凭据
              </Button>
            )}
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

          <div className="mt-4 rounded-md border border-hairline-soft bg-surface-soft p-4" data-testid="campus-gateway-section">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="type-caption text-ink">网关协议与认证地址</span>
                <p className="mt-0.5 text-[12px] text-muted">
                  深信服 AC / Dr.COM / 自定义模板；选择协议预设与网关根地址，探活与网卡绑定收在高级网络选项里。
                </p>
              </div>
              <Badge tone="outline">{currentPresetName}</Badge>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-4">
              <Field label="网关协议预设" htmlFor="campus-gateway-preset">
                <Select
                  id="campus-gateway-preset"
                  data-testid="campus-gateway-preset"
                  value={presetId}
                  onChange={(e) => handlePresetChange(e.target.value)}
                  disabled={presetBusy}
                >
                  {presetList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="网关根地址" htmlFor="campus-gateway-url" hint="深信服默认 http://1.1.1.4，可按学校修改">
                <div className="flex gap-2">
                  <Input
                    id="campus-gateway-url"
                    data-testid="campus-gateway-url"
                    value={gatewayUrl}
                    onChange={(e) => setGatewayUrl(e.target.value)}
                    spellCheck={false}
                    className="font-mono text-[12.5px]"
                  />
                  <Button
                    variant="secondary"
                    size="md"
                    className="shrink-0 px-3"
                    onClick={handleGatewayApply}
                    disabled={presetBusy || presetId === 'custom'}
                  >
                    {presetBusy ? '应用中…' : '应用'}
                  </Button>
                </div>
              </Field>
            </div>

            <div className="mt-3 border-t border-hairline-soft pt-3">
              <button
                type="button"
                data-testid="campus-advanced-toggle"
                aria-label="高级网络选项"
                aria-expanded={advancedOpen}
                aria-controls="campus-advanced-panel"
                onClick={() => setAdvancedOpen((value) => !value)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-left transition-colors hover:bg-surface-soft"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <ChevronDown
                    className={cn('h-4 w-4 shrink-0 text-muted transition-transform', advancedOpen ? 'rotate-0' : '-rotate-90')}
                  />
                  <span className="type-caption text-ink">高级网络选项</span>
                  <span className="truncate text-[11.5px] text-muted-soft">探活地址 · 绑定校园网网卡 · 诊断沙箱</span>
                </span>
                <span className="shrink-0 text-[11.5px] text-muted">{advancedOpen ? '收起' : '展开'}</span>
              </button>

              {advancedOpen && (
                <div id="campus-advanced-panel" className="mt-3 space-y-3">
                  <div className="grid grid-cols-2 gap-4">
                    <Field label="探活地址" htmlFor="campus-probe-url" hint="204 在线 / 302 门户劫持 / 超时离线">
                      <Select
                        id="campus-probe-url"
                        data-testid="campus-probe-url"
                        value={netSettings.probeUrl}
                        onChange={(e) => saveNetSettings({ probeUrl: e.target.value })}
                        disabled={netBusy}
                      >
                        {probeList.map((p) => (
                          <option key={p.id} value={p.url}>
                            {p.name} · {p.url}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <div>
                      <Field label="绑定校园网网卡" htmlFor="campus-nic-select" hint="推荐选择学校有线/Wi-Fi 物理网卡；网卡断开时直接判离线">
                        <Select
                          id="campus-nic-select"
                          data-testid="campus-nic-select"
                          value={netSettings.boundInterface ?? ''}
                          onChange={(e) => saveNetSettings({ boundInterface: e.target.value || null })}
                          disabled={netBusy}
                        >
                          <option value="">自动选择</option>
                          {adapters.map((a) => (
                            <option key={a.friendlyName} value={a.friendlyName}>
                              {a.friendlyName} · {a.ipv4 || '无 IPv4'} · {a.isUp ? '已连接' : '已断开'}
                              {a.isRndis ? ' · RNDIS 共享' : a.isVirtual ? ' · 虚拟网卡' : a.recommended ? ' · 推荐' : ''}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <p className="mt-1.5 text-[11.5px] text-muted-soft">仅在同时连手机热点或多网卡时需手动指定</p>
                    </div>
                  </div>
                  {netSettings.boundInterface && (!boundAdapter || !boundAdapter.isUp) && (
                    <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] text-warning">
                      {boundAdapter
                        ? `绑定的网卡「${netSettings.boundInterface}」当前未连接，探活与认证将直接判离线（不会串走手机共享网关）。`
                        : `未找到绑定的网卡「${netSettings.boundInterface}」，将安全离线降级。`}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 border-t border-hairline-soft pt-3">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={runDiagnoseProbe}
                      disabled={diagBusy !== null}
                      data-testid="campus-diagnose-probe"
                    >
                      {diagBusy === 'probe' ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
                      诊断探活
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={runDiagnoseLogin}
                      disabled={diagBusy !== null}
                      data-testid="campus-diagnose-login"
                    >
                      {diagBusy === 'login' ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                      试登诊断
                    </Button>
                    <span className="text-[11.5px] text-muted-soft">脱敏摘要 + 原始响应解码，不输出明文密码/账号</span>
                  </div>
                  <div data-testid="campus-diagnostic-terminal">
                    <TerminalWindow
                      title="campus-diagnose.log"
                      status={<span>{diagBusy ? '诊断中…' : `共 ${diagLines.length} 行`}</span>}
                    >
                      {diagLines.length === 0 ? (
                        <div className="text-[12.5px] text-on-dark-soft">
                          点击「诊断探活」或「试登诊断」查看绑定网卡、no_proxy、HTTP 状态与脱敏试登结果。
                        </div>
                      ) : (
                        <div className="space-y-1 text-[12px]">
                          {diagLines.map((line, i) => (
                            <div key={i} className="whitespace-pre-wrap break-all text-on-dark">
                              {line}
                            </div>
                          ))}
                        </div>
                      )}
                    </TerminalWindow>
                  </div>
                </div>
              )}
            </div>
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
              {realMode && (
                <Button variant="ghost" size="sm" className="mt-3 ml-1.5" onClick={exportTemplate}>
                  导出模板 JSON
                </Button>
              )}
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

      <section className="mt-4" aria-label="实时日志">
        <TerminalWindow
          className="w-full"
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
              <div key={`${l.time}-${i}`} className="grid grid-cols-[76px_52px_88px_1fr] gap-2">
                <span className="text-on-dark-soft">{l.time}</span>
                <span className={levelClass(l.level)}>{l.level}</span>
                <span className="text-on-dark-soft">{l.module}</span>
                <span className="text-on-dark">{l.message}</span>
              </div>
            ))}
          </div>
        </TerminalWindow>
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
            placeholder={
              realMode
                ? "curl 'http://10.14.0.1:801/eportal/portal/login?...' 或粘贴模板 JSON"
                : "curl 'http://10.14.0.1:801/eportal/portal/login?...' -H 'Cookie: ...'"
            }
            spellCheck={false}
            className="mt-1.5 min-h-[76px] font-mono text-[12px]"
          />
          <p className="mt-1 text-[11px] text-muted-soft">
            {realMode
              ? 'Tauri：粘贴模板 JSON 走 importTemplate；粘贴 curl 会在本机解析后保存为模板。'
              : '检测到 http(s) 地址时会优先使用原文里的地址，模板记为「自定义抓包」。'}
          </p>
        </div>
      </Modal>
    </>
  )
}
