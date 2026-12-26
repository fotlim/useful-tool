import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Gauge,
  Globe2,
  LoaderCircle,
  Power,
  RefreshCw,
  Router,
  Shield,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import { bridge, isTauri, type ProxyNodeInfo, type ProxyState, type SubscriptionProfile, type TrafficSample } from '../../lib/bridge'
import { Badge, Button, Card, Field, IconTile, Input, Modal, PageHeader, Progress, StatusDot, Switch, Textarea, cn } from '../../components/ui'
import { Sparkline } from '../../components/charts'
import { EngineSettingsButton } from '../../components/EngineSettingsDrawer'

type ProxyMode = 'rule' | 'global' | 'direct'

interface ProxyNode {
  id: string
  name: string
  tier: string
  protocol: string
  latency: number
  load: number
  endpoint: string
  alive?: boolean
}

const MODES: Array<{ id: ProxyMode; label: string; desc: string }> = [
  { id: 'rule', label: '规则', desc: '按规则分流：国内直连，国外走代理' },
  { id: 'global', label: '全局', desc: '所有流量都经当前节点转发' },
  { id: 'direct', label: '直连', desc: '不走代理，全部流量直接连接' },
]

const INITIAL_NODES: ProxyNode[] = [
  { id: 'hk-01', name: '香港 01', tier: 'IPLC 专线', protocol: 'Hysteria2', latency: 42, load: 18, endpoint: 'hk01.usefultool.net:443' },
  { id: 'jp-tokyo', name: '日本 东京', tier: 'BGP 中转', protocol: 'VLESS', latency: 68, load: 34, endpoint: 'tokyo.usefultool.net:443' },
  { id: 'sg-01', name: '新加坡 01', tier: 'BGP 中转', protocol: 'Trojan', latency: 89, load: 41, endpoint: 'sg01.usefultool.net:443' },
  { id: 'us-la', name: '美国 洛杉矶', tier: 'CN2 GIA', protocol: 'Hysteria2', latency: 156, load: 22, endpoint: 'usla.usefultool.net:443' },
  { id: 'tw-tpe', name: '台湾 台北', tier: 'IPLC 专线', protocol: 'Shadowsocks', latency: 52, load: 63, endpoint: 'taipei.usefultool.net:443' },
  { id: 'kr-icn', name: '韩国 首尔', tier: 'BGP 中转', protocol: 'VLESS', latency: 74, load: 36, endpoint: 'seoul.usefultool.net:443' },
  { id: 'de-fra', name: '德国 法兰克福', tier: 'BGP 中转', protocol: 'Trojan', latency: 212, load: 12, endpoint: 'fra.usefultool.net:443' },
  { id: 'hk-02', name: '香港 02', tier: '家宽住宅', protocol: 'Shadowsocks', latency: 55, load: 71, endpoint: 'hk02.usefultool.net:443' },
  { id: 'uk-lon', name: '英国 伦敦', tier: 'BGP 中转', protocol: 'VLESS', latency: 198, load: 25, endpoint: 'london.usefultool.net:443' },
  { id: 'jp-osa', name: '日本 大阪', tier: 'IPLC 专线', protocol: 'Hysteria2', latency: 61, load: 45, endpoint: 'osaka.usefultool.net:443' },
]

const DOWNLOAD_SERIES = [4.2, 4.8, 5.6, 5.1, 6.8, 7.4, 6.9, 8.1, 7.7, 8.9, 8.4, 8.6]
const UPLOAD_SERIES = [0.6, 0.8, 0.7, 0.9, 1.1, 1.0, 0.8, 1.2, 1.1, 1.3, 1.2, 1.2]

const PORT_ROWS: Array<{ port: string; label: string; address: string }> = [
  { port: '7890', label: '混合代理 · HTTP / SOCKS5', address: '127.0.0.1:7890' },
  { port: '9090', label: '控制接口 · RESTful API', address: '127.0.0.1:9090' },
]

const RULE_SAMPLES: string[] = [
  'DOMAIN-SUFFIX,cn                 → DIRECT',
  'GEOIP,CN                        → DIRECT',
  'DOMAIN-SUFFIX,google.com        → PROXY',
  'DOMAIN-SUFFIX,github.com        → PROXY',
  'MATCH                           → 香港 01 · IPLC',
]

function loadTone(load: number): 'teal' | 'warning' | 'error' {
  if (load >= 70) return 'error'
  if (load >= 50) return 'warning'
  return 'teal'
}

const EMPTY_PROXY_NODE: ProxyNode = {
  id: '',
  name: '未选择节点',
  tier: '—',
  protocol: '—',
  latency: 0,
  load: 0,
  endpoint: '',
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Rust ProxyNodeInfo（camelCase）→ 页面既有 ProxyNode 视觉结构。真实数据没有负载/端点，不编造。 */
function toProxyNode(info: ProxyNodeInfo): ProxyNode {
  return {
    id: info.name,
    name: info.name,
    tier: info.group ?? '代理节点',
    protocol: info.protocol,
    latency: info.latencyMs ?? 0,
    load: 0,
    endpoint: '',
    alive: info.alive,
  }
}

/** 把一次延迟测速结果按节点名回填到现有列表，保留其余节点与订阅顺序。 */
function mergeDelayResults(nodes: ProxyNode[], results: ProxyNodeInfo[]): ProxyNode[] {
  const delays = new Map(results.map((item) => [item.name, item.latencyMs ?? null]))
  return nodes.map((node) =>
    delays.has(node.id) ? { ...node, latency: delays.get(node.id) ?? 0 } : node,
  )
}

function normalizeProxyMode(value: string): ProxyMode {
  if (value === 'global' || value === 'direct') return value
  return 'rule'
}

function safeTestId(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'node'
}

function guessSubscriptionName(url: string): string {
  try {
    return new URL(url).hostname || '新订阅'
  } catch {
    return '新订阅'
  }
}

function relativeTimeText(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  const delta = Math.max(0, Date.now() - ms)
  if (delta < 60_000) return '刚刚'
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`
  return `${Math.floor(delta / 86_400_000)} 天前`
}

function formatUptime(startedAtMs: number | null | undefined): string {
  if (!startedAtMs || !Number.isFinite(startedAtMs)) return '—'
  const totalMinutes = Math.max(0, Math.floor((Date.now() - startedAtMs) / 60_000))
  if (totalMinutes < 60) return `${totalMinutes}m`
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`
}

export function ProxyPage() {
  const { toast } = useApp()
  const realMode = isTauri()
  const [proxyOn, setProxyOn] = useState(true)
  const [mode, setMode] = useState<ProxyMode>('rule')
  const [tunOn, setTunOn] = useState(false)
  const [tunConfirmOpen, setTunConfirmOpen] = useState(false)

  const [nodes, setNodes] = useState<ProxyNode[]>(INITIAL_NODES)
  const [selectedId, setSelectedId] = useState('hk-01')
  const [testing, setTesting] = useState(false)
  const testTimer = useRef<number | null>(null)

  const [subUpdating, setSubUpdating] = useState(false)
  const [subUpdated, setSubUpdated] = useState('12 分钟前')
  const subTimer = useRef<number | null>(null)

  /* ---- Phase 2B：真实后端状态（仅 Tauri 分支使用） ---- */
  const [proxyState, setProxyState] = useState<ProxyState | null>(null)
  const [subscriptions, setSubscriptions] = useState<SubscriptionProfile[]>([])
  const [subUrl, setSubUrl] = useState('')
  const [subName, setSubName] = useState('')
  const [subBusy, setSubBusy] = useState(false)
  const [subError, setSubError] = useState('')
  const [yamlOpen, setYamlOpen] = useState(false)
  const [yamlName, setYamlName] = useState('')
  const [yamlContent, setYamlContent] = useState('')
  const [traffic, setTraffic] = useState<TrafficSample | null>(null)
  const [liveDown, setLiveDown] = useState<number[]>([])
  const [liveUp, setLiveUp] = useState<number[]>([])
  const [pending, setPending] = useState(false)
  const [testingGroup, setTestingGroup] = useState('')

  const applyState = (next: ProxyState) => {
    setProxyState(next)
    setProxyOn(next.systemProxyEnabled)
    setMode(normalizeProxyMode(next.mode))
    setTunOn(next.tunEnabled)
    const mapped = next.nodes.map(toProxyNode)
    setNodes(mapped)
    setSelectedId((prev) => {
      if (next.selectedNode) return next.selectedNode
      if (mapped.some((n) => n.id === prev)) return prev
      return mapped[0]?.id ?? ''
    })
  }

  const refreshSubscriptions = () => {
    void bridge.proxy
      .subscriptionsList()
      .then(setSubscriptions)
      .catch(() => undefined)
  }

  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    let offStatus: (() => void) | undefined
    let offTraffic: (() => void) | undefined
    const apply = (next: ProxyState) => {
      if (!cancelled) applyState(next)
    }
    void bridge.proxy
      .getState()
      .then(apply)
      .catch((err: unknown) => toast(`读取代理状态失败：${errorText(err)}`, 'error'))
    void bridge.proxy
      .subscriptionsList()
      .then((list) => {
        if (!cancelled) setSubscriptions(list)
      })
      .catch(() => undefined)
    void bridge.proxy
      .onStatus(apply)
      .then((off) => {
        if (cancelled) off()
        else offStatus = off
      })
      .catch(() => undefined)
    void bridge.proxy
      .onTraffic((sample) => {
        if (cancelled) return
        setTraffic(sample)
        setLiveDown((prev) => [...prev, sample.down / (1024 * 1024)].slice(-12))
        setLiveUp((prev) => [...prev, sample.up / (1024 * 1024)].slice(-12))
      })
      .then((off) => {
        if (cancelled) off()
        else offTraffic = off
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      offStatus?.()
      offTraffic?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    return () => {
      if (testTimer.current !== null) window.clearTimeout(testTimer.current)
      if (subTimer.current !== null) window.clearTimeout(subTimer.current)
    }
  }, [])

  const selected = nodes.find((n) => n.id === selectedId) ?? nodes[0] ?? EMPTY_PROXY_NODE
  const connected = realMode ? Boolean(proxyState?.running) : true
  const mixedPort = realMode && proxyState ? proxyState.mixedPort : 7890
  const portRows: Array<{ port: string; label: string; address: string }> =
    realMode && proxyState
      ? [
          { port: String(proxyState.mixedPort), label: '混合代理 · HTTP / SOCKS5', address: `127.0.0.1:${proxyState.mixedPort}` },
          {
            port: String(proxyState.externalControllerPort),
            label: '控制接口 · RESTful API',
            address: proxyState.externalController || `127.0.0.1:${proxyState.externalControllerPort}`,
          },
        ]
      : PORT_ROWS
  const downNow = realMode ? (traffic ? traffic.down / (1024 * 1024) : 0) : 8.6
  const upNow = realMode ? (traffic ? traffic.up / (1024 * 1024) : 0) : 1.2
  const downSpark = realMode ? (liveDown.length > 0 ? liveDown : [0, 0, 0, 0, 0, 0]) : DOWNLOAD_SERIES
  const upSpark = realMode ? (liveUp.length > 0 ? liveUp : [0, 0, 0, 0, 0, 0]) : UPLOAD_SERIES
  const activeSub = subscriptions.find((s) => s.id === proxyState?.profileId)

  const handleProxyToggle = (next: boolean) => {
    if (isTauri()) {
      setPending(true)
      void bridge.proxy
        .setSystemProxy(next)
        .then((state) => {
          applyState(state)
          toast(next ? `系统代理已开启 · 127.0.0.1:${state.mixedPort}` : '系统代理已关闭 · 已恢复直连', next ? 'success' : 'info')
        })
        .catch((err: unknown) => toast(`系统代理切换失败：${errorText(err)}`, 'error'))
        .finally(() => setPending(false))
      return
    }
    setProxyOn(next)
    toast(next ? '系统代理已开启 · 127.0.0.1:7890' : '系统代理已关闭 · 已恢复直连', next ? 'success' : 'info')
  }

  const handleModeChange = (next: ProxyMode) => {
    if (!proxyOn) return
    const label = MODES.find((m) => m.id === next)?.label ?? next
    if (isTauri()) {
      setPending(true)
      void bridge.proxy
        .setMode(next)
        .then((state) => {
          applyState(state)
          toast(`已切换为${label}模式`, 'success')
        })
        .catch((err: unknown) => toast(`切换代理模式失败：${errorText(err)}`, 'error'))
        .finally(() => setPending(false))
      return
    }
    setMode(next)
    toast(`已切换为${label}模式`, 'success')
  }

  const handleTunToggle = (next: boolean) => {
    if (next) {
      setTunConfirmOpen(true)
      return
    }
    if (isTauri()) {
      setPending(true)
      void bridge.proxy
        .setTun(false)
        .then((state) => {
          applyState(state)
          toast('TUN 模式已关闭 · wintun 虚拟网卡已移除', 'info')
        })
        .catch((err: unknown) => toast(`关闭 TUN 失败：${errorText(err)}`, 'error'))
        .finally(() => setPending(false))
      return
    }
    setTunOn(false)
    toast('TUN 模式已关闭 · wintun 虚拟网卡已移除', 'info')
  }

  const confirmTun = () => {
    setTunConfirmOpen(false)
    if (isTauri()) {
      setPending(true)
      void bridge.proxy
        .setTun(true)
        .then((state) => {
          applyState(state)
          toast('TUN 模式已开启 · wintun 虚拟网卡已创建', 'success')
        })
        .catch((err: unknown) => toast(`开启 TUN 失败：${errorText(err)}`, 'error'))
        .finally(() => setPending(false))
      return
    }
    setTunOn(true)
    toast('TUN 模式已开启 · wintun 虚拟网卡已创建', 'success')
  }

  const selectNode = (id: string) => {
    const target = nodes.find((n) => n.id === id)
    if (isTauri()) {
      if (!target) return
      const group = proxyState?.groups.find((g) => g.all.includes(id))?.name ?? proxyState?.selectedGroup ?? ''
      if (!group) {
        toast('未找到该节点所属的代理组', 'warning')
        return
      }
      setPending(true)
      void bridge.proxy
        .selectNode(group, id)
        .then((state) => {
          applyState(state)
          toast(`已切换到「${target.name}」`, 'success')
        })
        .catch((err: unknown) => toast(`切换节点失败：${errorText(err)}`, 'error'))
        .finally(() => setPending(false))
      return
    }
    setSelectedId(id)
    if (target) toast(`已切换到「${target.name} · ${target.tier}」· ${target.latency} ms`, 'success')
  }

  const selectGroupNode = (group: string, name: string) => {
    if (!isTauri()) return
    setPending(true)
    void bridge.proxy
      .selectNode(group, name)
      .then((state) => {
        applyState(state)
        toast(`「${group}」已切换到「${name}」`, 'success')
      })
      .catch((err: unknown) => toast(`切换策略组节点失败：${errorText(err)}`, 'error'))
      .finally(() => setPending(false))
  }

  const runGroupSpeedTest = (group: string) => {
    if (!isTauri() || testingGroup) return
    setTestingGroup(group)
    void bridge.proxy
      .delayTest(group)
      .then((list) => {
        setNodes((prev) => mergeDelayResults(prev, list))
        const alive = list.filter((n) => typeof n.latencyMs === 'number' && (n.latencyMs ?? 0) > 0)
        if (alive.length > 0) {
          const best = alive.reduce((a, b) => ((a.latencyMs ?? 0) <= (b.latencyMs ?? 0) ? a : b))
          toast(`「${group}」测速完成 · 最快「${best.name}」${best.latencyMs} ms`, 'success')
        } else {
          toast(`「${group}」测速完成 · 暂无可用延迟数据`, 'info')
        }
      })
      .catch((err: unknown) => toast(`策略组测速失败：${errorText(err)}`, 'error'))
      .finally(() => setTestingGroup(''))
  }

  const runSpeedTest = () => {
    if (testing) return
    if (isTauri()) {
      setTesting(true)
      void bridge.proxy
        .delayTest()
        .then((list) => {
          setNodes((prev) => mergeDelayResults(prev, list))
          const alive = list.filter((n) => typeof n.latencyMs === 'number' && (n.latencyMs ?? 0) > 0)
          if (alive.length > 0) {
            const best = alive.reduce((a, b) => ((a.latencyMs ?? 0) <= (b.latencyMs ?? 0) ? a : b))
            toast(`测速完成 · 最快「${best.name}」${best.latencyMs} ms`, 'success')
          } else {
            toast('测速完成 · 暂无可用延迟数据', 'info')
          }
        })
        .catch((err: unknown) => toast(`测速失败：${errorText(err)}`, 'error'))
        .finally(() => setTesting(false))
      return
    }
    setTesting(true)
    if (testTimer.current !== null) window.clearTimeout(testTimer.current)
    testTimer.current = window.setTimeout(() => {
      const measured = nodes.map((n) => ({ ...n, latency: Math.floor(18 + Math.random() * 180) }))
      setNodes(measured)
      setTesting(false)
      const best = measured.reduce((a, b) => (a.latency <= b.latency ? a : b))
      toast(`测速完成 · 最快「${best.name}」${best.latency} ms`, 'success')
    }, 1000)
  }

  const updateSubscription = () => {
    if (subUpdating) return
    if (isTauri()) {
      const targetId = proxyState?.profileId || activeSub?.id || subscriptions[0]?.id || ''
      if (!targetId) {
        toast('请先添加订阅', 'warning')
        return
      }
      setSubUpdating(true)
      void bridge.proxy
        .subscriptionUpdate(targetId)
        .then(() => bridge.proxy.getState())
        .then((state) => {
          applyState(state)
          refreshSubscriptions()
          setSubUpdated('刚刚')
          setSubError('')
          toast('订阅已更新', 'success')
        })
        .catch((err: unknown) => {
          const message = errorText(err)
          setSubError(message)
          toast(`订阅更新失败：${message}`, 'error')
        })
        .finally(() => setSubUpdating(false))
      return
    }
    setSubUpdating(true)
    if (subTimer.current !== null) window.clearTimeout(subTimer.current)
    subTimer.current = window.setTimeout(() => {
      setSubUpdating(false)
      setSubUpdated('刚刚')
      toast('订阅已更新 · 42 个节点 · 12,843 条规则', 'success')
    }, 800)
  }

  const restartKernel = () => {
    if (isTauri()) {
      setPending(true)
      void bridge.proxy
        .restart()
        .then((state) => {
          applyState(state)
          toast('mihomo 内核已重启', 'success')
        })
        .catch((err: unknown) => toast(`重启内核失败：${errorText(err)}`, 'error'))
        .finally(() => setPending(false))
      return
    }
    toast('mihomo 内核已重启 · 用时 1.2 秒', 'success')
  }

  const cleanupStale = () => {
    if (!isTauri()) return
    setPending(true)
    void bridge.proxy
      .cleanupStale()
      .then((state) => {
        applyState(state)
        toast('已恢复原始系统代理并清理残留备份', 'success')
      })
      .catch((err: unknown) => toast(`清理残留失败：${errorText(err)}`, 'error'))
      .finally(() => setPending(false))
  }

  const addSubscription = () => {
    const url = subUrl.trim()
    if (!url) {
      toast('请填写订阅 URL', 'warning')
      return
    }
    setSubBusy(true)
    void bridge.proxy
      .subscriptionSave({ name: subName.trim() || guessSubscriptionName(url), url })
      .then((saved) => {
        setSubUrl('')
        setSubName('')
        setSubError('')
        refreshSubscriptions()
        toast(`订阅「${saved.name}」已保存`, 'success')
      })
      .catch((err: unknown) => {
        const message = errorText(err)
        setSubError(message)
        toast(`保存订阅失败：${message}`, 'error')
      })
      .finally(() => setSubBusy(false))
  }

  const selectSubscription = (id: string) => {
    setSubBusy(true)
    void bridge.proxy
      .subscriptionSelect(id)
      .then(() => bridge.proxy.getState())
      .then((state) => {
        applyState(state)
        refreshSubscriptions()
        toast('已切换当前订阅', 'success')
      })
      .catch((err: unknown) => toast(`选择订阅失败：${errorText(err)}`, 'error'))
      .finally(() => setSubBusy(false))
  }

  const deleteSubscription = (id: string) => {
    setSubBusy(true)
    void bridge.proxy
      .subscriptionDelete(id)
      .then((list) => {
        setSubscriptions(list)
        toast('订阅已删除', 'info')
      })
      .catch((err: unknown) => toast(`删除订阅失败：${errorText(err)}`, 'error'))
      .finally(() => setSubBusy(false))
  }

  const importYaml = () => {
    if (!yamlContent.trim()) {
      toast('请粘贴本地 YAML 配置内容', 'warning')
      return
    }
    setSubBusy(true)
    void bridge.proxy
      .importYaml(yamlName.trim() || '本地 YAML', yamlContent)
      .then((saved) => {
        setYamlOpen(false)
        setYamlName('')
        setYamlContent('')
        setSubError('')
        refreshSubscriptions()
        toast(`本地 YAML「${saved.name}」已导入`, 'success')
      })
      .catch((err: unknown) => {
        const message = errorText(err)
        setSubError(message)
        toast(`导入 YAML 失败：${message}`, 'error')
      })
      .finally(() => setSubBusy(false))
  }

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined)
    toast(`已复制 ${text}`, 'success')
  }

  return (
    <>
      <PageHeader
        eyebrow="网络中心 · SYSTEM PROXY"
        title="系统代理"
        description="基于 mihomo 内核的本地代理：系统代理开关、规则模式与节点选择都在这一页。"
        status={
          <span
            data-testid="proxy-engine-state"
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-pill border border-hairline px-3 py-1.5 text-[12px] text-muted"
          >
            <StatusDot color={proxyState?.running ? 'success' : 'muted'} pulse={Boolean(proxyState?.running)} />
            mihomo · {proxyState?.running ? '运行中' : '未运行'}
          </span>
        }
        actions={
          <>
            <Button variant="secondary" onClick={restartKernel} disabled={pending}>
              <Power className="h-4 w-4" />
              重启引擎
            </Button>
            <EngineSettingsButton engine="mihomo" />
          </>
        }
      />

      {realMode && proxyState?.staleBackup && (
        <Card className="mb-4 flex min-w-0 flex-wrap items-center justify-between gap-4 overflow-hidden p-4" data-testid="proxy-stale-banner">
          <div className="flex min-w-0 items-start gap-2.5">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <div>
              <div className="type-title-sm text-ink">检测到上次异常退出残留的系统代理备份</div>
              <p className="mt-0.5 text-[12px] text-muted">上次开启系统代理后应用未正常还原；可一键恢复原始代理设置并清理备份文件。</p>
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={cleanupStale} disabled={pending}>
            一键恢复并清理
          </Button>
        </Card>
      )}

      {realMode && proxyState?.lastError && (
        <div
          data-testid="proxy-last-error"
          className="mb-4 rounded-md border border-error/40 bg-error/10 px-3.5 py-2 font-mono text-[12px] text-error"
        >
          {proxyState.lastError}
        </div>
      )}

      <section className="grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-12" aria-label="代理控制">
        <Card className="col-span-1 min-w-0 overflow-hidden p-5 [@container_main_(min-width:760px)]:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-start gap-3">
              <IconTile tone={proxyOn ? 'coral' : 'card'}>
                <Globe2 className="h-5 w-5" />
              </IconTile>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="type-title-md whitespace-nowrap text-ink">系统代理</h2>
                  <span data-testid="proxy-status" className="whitespace-nowrap">
                    <Badge tone={proxyOn ? 'teal' : 'neutral'} dot>
                      {proxyOn ? '已开启' : '已关闭'}
                    </Badge>
                  </span>
                  {realMode && (
                    <span
                      data-testid="proxy-engine-state"
                      data-running={connected ? 'true' : 'false'}
                      className="whitespace-nowrap rounded-pill border border-hairline px-2 py-0.5 text-[11px] text-muted"
                    >
                      {connected ? `mihomo 运行中${proxyState?.pid ? ` · pid ${proxyState.pid}` : ''}` : 'mihomo 未运行'}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[12.5px] text-muted">
                  将 Windows 的 WinINET / WinHTTP 代理指向 <span className="font-mono text-ink">127.0.0.1:{mixedPort}</span>
                </p>
              </div>
            </div>
            <span className="shrink-0">
              <Switch checked={proxyOn} onChange={handleProxyToggle} label="系统代理开关" />
            </span>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 rounded-md bg-surface-soft px-3.5 py-2 font-mono text-[12px] text-muted">
            <span>ProxyEnable = {proxyOn ? '1' : '0'}</span>
            <span>ProxyServer = 127.0.0.1:{mixedPort}</span>
            <span>Bypass = localhost;127.*;10.*;&lt;local&gt;</span>
          </div>

          <div className="mt-4 border-t border-hairline-soft pt-4">
            <div className="flex items-center justify-between">
              <span className="type-caption text-ink">代理模式</span>
              <span className="text-[12px] text-muted-soft">三选一</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="代理模式">
              {MODES.map((m) => {
                const active = mode === m.id
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={!proxyOn}
                    onClick={() => handleModeChange(m.id)}
                    className={cn(
                      'min-w-[140px] flex-1 basis-[30%] rounded-md border px-3.5 py-3 text-left transition-colors disabled:opacity-50',
                      active ? 'border-primary bg-surface-cream-strong' : 'border-hairline-soft bg-canvas hover:bg-surface-soft',
                    )}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-ink">{m.label}</span>
                      <span
                        className={cn(
                          'flex h-4 w-4 items-center justify-center rounded-full border',
                          active ? 'border-primary bg-primary text-on-primary' : 'border-hairline bg-canvas text-transparent',
                        )}
                      >
                        <Check className="h-3 w-3" strokeWidth={3} />
                      </span>
                    </span>
                    <span className="mt-1 block text-[12px] leading-[1.45] text-muted">{m.desc}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft pt-4">
            <div className="flex min-w-0 items-start gap-2.5">
              <Shield className="mt-0.5 h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="type-caption whitespace-nowrap text-ink">TUN 模式</span>
                  <span className="whitespace-nowrap"><Badge tone="amber">需管理员权限</Badge></span>
                  {tunOn && <span className="whitespace-nowrap"><Badge tone="teal">已开启</Badge></span>}
                </div>
                <p className="mt-0.5 text-[12px] text-muted">创建 wintun 虚拟网卡，接管 UDP 与不遵循系统代理的程序。</p>
              </div>
            </div>
            <span className="shrink-0">
              <Switch checked={tunOn} onChange={handleTunToggle} label="TUN 模式开关" />
            </span>
          </div>
          {tunOn && (
            <p className="mt-2 text-[11px] text-muted-soft">wintun 适配器「Useful-Tool-TUN」 · 路由 0.0.0.0/0 已接管 · 需重启后完全生效的规则除外</p>
          )}
        </Card>

        <Card tone="dark" className="col-span-1 flex min-w-0 flex-col overflow-hidden p-5 [@container_main_(min-width:760px)]:col-span-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="type-caption-upper whitespace-nowrap text-on-dark-soft">当前节点 · ACTIVE</span>
            <span className="flex items-center gap-1.5 whitespace-nowrap text-[12px] text-accent-teal">
              <span className={cn('h-1.5 w-1.5 rounded-full bg-accent-teal', connected && 'ut-pulse')} />
              {connected ? '已连接' : '未运行'}
            </span>
          </div>
          <div className="mt-3">
            <div className="type-title-lg break-words text-on-dark [overflow-wrap:anywhere]">{selected.name}</div>
            <div className="mt-0.5 text-[12.5px] text-on-dark-soft">{selected.tier} · {selected.protocol}</div>
            <div className="mt-1 break-all font-mono text-[11px] text-on-dark-soft">{selected.endpoint}</div>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2 border-t border-white/10 pt-3">
            <div>
              <div className="text-[11px] text-on-dark-soft">延迟</div>
              <div className="ut-tnum type-title-sm text-on-dark">{testing ? '测…' : `${selected.latency} ms`}</div>
            </div>
            <div>
              <div className="text-[11px] text-on-dark-soft">负载</div>
              <div className="ut-tnum type-title-sm text-on-dark">{selected.load}%</div>
            </div>
            <div>
              <div className="text-[11px] text-on-dark-soft">已连接</div>
              <div className="ut-tnum type-title-sm text-on-dark">
                {realMode ? formatUptime(proxyState?.startedAtMs) : '3h 24m'}
              </div>
            </div>
          </div>
          <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3 text-[12px] text-on-dark-soft">
            <span>{realMode ? `mihomo · ${connected ? '运行中' : '未运行'}` : 'mihomo v1.19.12'}</span>
            <span className="ut-tnum whitespace-nowrap">
              {realMode ? `↑ ${upNow.toFixed(1)} · ↓ ${downNow.toFixed(1)} MB/s` : '↑ 1.2 · ↓ 8.6 MB/s'}
            </span>
          </div>
        </Card>
      </section>

      <section className="mt-4 grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-12" aria-label="节点与流量">
        <Card className="col-span-1 min-w-0 overflow-hidden [@container_main_(min-width:760px)]:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline-soft px-5 py-4">
            <div className="min-w-0">
              <h2 className="type-title-md whitespace-nowrap text-ink">节点列表</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">
                {realMode
                  ? `共 ${nodes.length} 个节点${activeSub ? ` · 来自 ${activeSub.name}` : ''}`
                  : '共 42 个节点 · 显示 10 个 · 来自 Campus-Plus 订阅'}
              </p>
            </div>
            <Button className="shrink-0" variant="secondary" size="sm" onClick={runSpeedTest} disabled={testing} data-testid="proxy-speedtest">
              {testing ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Gauge className="h-3.5 w-3.5" />}
              {testing ? '测速中…' : '全部测速'}
            </Button>
          </div>

          <div className="overflow-x-auto">
          <div className="grid min-w-[560px] grid-cols-[28px_minmax(0,1fr)_100px_80px_118px] gap-3 border-b border-hairline-soft px-5 py-2 type-caption-upper text-muted">
            <span aria-hidden />
            <span>节点</span>
            <span>协议</span>
            <span className="text-right">延迟</span>
            <span>负载</span>
          </div>

          <div role="radiogroup" aria-label="代理节点" data-testid="proxy-node-list">
            {realMode && nodes.length === 0 && (
              <div className="px-5 py-8 text-center text-[12.5px] text-muted">
                暂无节点 · 启动内核并选择订阅后，这里会实时显示 Clash 代理组与节点
              </div>
            )}
            {nodes.map((n) => {
              const active = n.id === selectedId
              return (
                <button
                  key={n.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => selectNode(n.id)}
                  data-testid={`proxy-node-${safeTestId(n.id)}`}
                  className={cn(
                    'grid w-full min-w-[560px] grid-cols-[28px_minmax(0,1fr)_100px_80px_118px] items-center gap-3 px-5 py-2.5 text-left transition-colors',
                    active ? 'bg-surface-cream-strong' : 'hover:bg-surface-soft',
                  )}
                >
                  <span
                    className={cn(
                      'flex h-4 w-4 items-center justify-center rounded-full border',
                      active ? 'border-primary' : 'border-hairline',
                    )}
                  >
                    {active && <span className="h-2 w-2 rounded-full bg-primary" />}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] text-ink">
                      {n.name}
                      {n.alive === false && <span className="ml-1.5 text-[11px] text-error">已失效</span>}
                    </span>
                    <span className="block truncate text-[11px] text-muted-soft">{n.tier}</span>
                  </span>
                  <span className="font-mono text-[12px] text-muted">{n.protocol}</span>
                  <span className={cn('ut-tnum text-right font-mono text-[12.5px]', active ? 'text-ink' : 'text-body')}>
                    {testing ? '测速中…' : n.latency > 0 ? `${n.latency} ms` : '—'}
                  </span>
                  <span className="flex items-center gap-2">
                    <Progress value={n.load} tone={loadTone(n.load)} height={4} className="w-14" />
                    <span className="ut-tnum w-8 text-right text-[12px] text-muted">{n.load}%</span>
                  </span>
                </button>
              )
            })}
          </div>
          </div>
        </Card>

        <div className="col-span-1 flex min-w-0 flex-col gap-4 [@container_main_(min-width:760px)]:col-span-4">
          <Card className="min-w-0 overflow-hidden p-5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="type-title-sm whitespace-nowrap text-ink">实时流量</h2>
                <p className="mt-0.5 text-[12px] text-muted">最近 60 秒 · 1 秒采样</p>
              </div>
              <Activity className="h-4 w-4 text-muted" strokeWidth={1.8} />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <div className="flex items-center gap-1.5 text-[12px] text-muted">
                  <ArrowDown className="h-3.5 w-3.5 text-accent-teal" /> 下载
                </div>
                <div className="ut-tnum type-display-sm text-ink">
                  {downNow.toFixed(1)} <span className="text-[13px] text-muted">MB/s</span>
                </div>
              </div>
              <div>
                <div className="flex items-center gap-1.5 text-[12px] text-muted">
                  <ArrowUp className="h-3.5 w-3.5 text-accent-amber" /> 上传
                </div>
                <div className="ut-tnum type-display-sm text-ink">
                  {upNow.toFixed(1)} <span className="text-[13px] text-muted">MB/s</span>
                </div>
              </div>
            </div>
            <Sparkline data={downSpark} width={360} height={52} className="mt-2 w-full" />
            <Sparkline data={upSpark} width={360} height={24} color="var(--c-accent-amber)" className="w-full" />
            <div className="mt-2 flex items-center justify-between text-[11px] text-muted-soft">
              <span>{realMode ? `峰值 ${Math.max(0, ...liveDown).toFixed(1)} MB/s` : '峰值 12.4 MB/s'}</span>
              <span>{realMode ? `采样 ${liveDown.length} 点` : '今日累计 68.4 GB'}</span>
            </div>
          </Card>

          <Card className="min-w-0 overflow-hidden p-5">
            <div className="flex items-center gap-2">
              <Router className="h-4 w-4 text-muted" strokeWidth={1.8} />
              <h2 className="type-title-sm whitespace-nowrap text-ink">本地端口</h2>
            </div>
            <div className="mt-3 space-y-2">
              {portRows.map((p) => (
                <div key={p.port} className="flex items-center justify-between gap-2 rounded-md border border-hairline-soft bg-surface-soft px-3 py-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="ut-tnum font-mono text-[14px] text-ink">{p.port}</span>
                      <span className="text-[12px] text-muted">{p.label}</span>
                    </div>
                    <span className="block font-mono text-[11px] text-muted-soft">{p.address}</span>
                  </div>
                  <button
                    type="button"
                    aria-label={`复制端口 ${p.port}`}
                    onClick={() => copyText(p.address)}
                    className="rounded-md p-1.5 text-muted hover:bg-surface-cream-strong hover:text-ink"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-muted-soft">
              浏览器、终端等应用走 {mixedPort} 混合端口；控制 API 仅供本机访问。
            </p>
          </Card>
        </div>
      </section>

      {realMode && (
        <section className="mt-4" aria-label="策略组">
          <Card className="min-w-0 overflow-hidden p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="type-title-sm whitespace-nowrap text-ink">策略组</h2>
                <p className="mt-0.5 text-[12.5px] text-muted">
                  mihomo 实时策略组 · 共 {proxyState?.groups.length ?? 0} 个 · 点击成员切换当前节点
                </p>
              </div>
            </div>
            {(proxyState?.groups.length ?? 0) === 0 ? (
              <div
                data-testid="proxy-group-empty"
                className="mt-3 rounded-md border border-hairline-soft bg-surface-soft px-3 py-6 text-center text-[12px] text-muted"
              >
                暂无策略组 · 启动内核并选择订阅后，这里会显示真实的 Selector / URLTest 策略组
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-3 [@container_main_(min-width:900px)]:grid-cols-2" data-testid="proxy-group-list">
                {(proxyState?.groups ?? []).map((group, index) => {
                  const current = group.now || ''
                  const busy = testingGroup === group.name
                  return (
                    <div
                      key={`${group.name}-${index}`}
                      data-testid={`proxy-group-${safeTestId(group.name)}`}
                      className="rounded-md border border-hairline-soft bg-surface-soft px-3 py-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-[13px] font-medium text-ink">{group.name}</span>
                            <Badge tone="neutral">{group.kind || 'Selector'}</Badge>
                          </div>
                          <p className="mt-0.5 truncate text-[11.5px] text-muted">
                            当前：<span className="font-mono text-ink">{current || '—'}</span> · {group.all.length} 个成员
                          </p>
                        </div>
                        <Button
                          className="shrink-0"
                          variant="ghost"
                          size="sm"
                          onClick={() => runGroupSpeedTest(group.name)}
                          disabled={Boolean(testingGroup)}
                          data-testid={`proxy-group-speedtest-${safeTestId(group.name)}`}
                        >
                          {busy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Gauge className="h-3.5 w-3.5" />}
                          {busy ? '测速中…' : '测速'}
                        </Button>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {group.all.length === 0 && (
                          <span className="text-[11.5px] text-muted-soft">该组暂无可选成员</span>
                        )}
                        {group.all.map((name) => {
                          const active = current === name
                          return (
                            <button
                              key={name}
                              type="button"
                              aria-pressed={active}
                              onClick={() => selectGroupNode(group.name, name)}
                              disabled={pending}
                              className={cn(
                                'rounded-pill border px-2.5 py-1 font-mono text-[11.5px] transition-colors disabled:opacity-60',
                                active
                                  ? 'border-primary bg-surface-cream-strong text-ink'
                                  : 'border-hairline-soft bg-canvas text-muted hover:bg-surface-cream-strong hover:text-ink',
                              )}
                            >
                              {active && <Check className="mr-1 inline h-3 w-3" strokeWidth={3} />}
                              {name}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </Card>
        </section>
      )}

      <section className="mt-4 grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-12" aria-label="订阅与规则摘要">
        <Card className="col-span-1 min-w-0 overflow-hidden p-5 [@container_main_(min-width:760px)]:col-span-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="type-title-sm whitespace-nowrap text-ink">订阅</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">
                {realMode
                  ? proxyState?.profileName
                    ? `${proxyState.profileName} · 当前订阅`
                    : '尚未选择订阅 · 添加订阅 URL 或导入本地 YAML'
                  : 'Campus-Plus · 远程订阅'}
              </p>
            </div>
            <Button className="shrink-0" variant="secondary" size="sm" onClick={updateSubscription} disabled={subUpdating}>
              <RefreshCw className={cn('h-3.5 w-3.5', subUpdating && 'animate-spin')} />
              {subUpdating ? '更新中…' : '更新订阅'}
            </Button>
          </div>
          {realMode ? (
            <>
              {subError && (
                <div
                  data-testid="proxy-sub-error"
                  className="mt-3 break-all rounded-md border border-error/40 bg-error/10 px-3 py-2 font-mono text-[11.5px] leading-[1.6] text-error"
                >
                  {subError}
                </div>
              )}
              <div className="mt-3 space-y-2" data-testid="proxy-subscription-list">
                {subscriptions.length === 0 && (
                  <div className="rounded-md border border-hairline-soft bg-surface-soft px-3 py-2 text-[12px] text-muted">
                    还没有订阅 · 在下方粘贴订阅 URL 或导入本地 YAML
                  </div>
                )}
                {subscriptions.map((sub) => {
                  const active = sub.id === proxyState?.profileId
                  return (
                    <div
                      key={sub.id}
                      className={cn(
                        'flex items-center justify-between gap-2 rounded-md border px-3 py-2',
                        active ? 'border-primary bg-surface-cream-strong' : 'border-hairline-soft bg-surface-soft',
                      )}
                    >
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => selectSubscription(sub.id)} disabled={subBusy}>
                        <span className="block truncate text-[13px] text-ink">{sub.name || sub.id}</span>
                        <span className="block truncate font-mono text-[11px] text-muted-soft">
                          {sub.kind === 'local' ? '本地 YAML' : sub.url || '—'}
                          {typeof sub.nodeCount === 'number' ? ` · ${sub.nodeCount} 个节点` : ''}
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {active && (
                          <Badge tone="teal" dot>
                            当前
                          </Badge>
                        )}
                        <button
                          type="button"
                          aria-label={`删除订阅 ${sub.name}`}
                          onClick={() => deleteSubscription(sub.id)}
                          disabled={subBusy}
                          className="rounded-md p-1.5 text-muted hover:bg-canvas hover:text-error"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Input
                  aria-label="订阅 URL"
                  value={subUrl}
                  onChange={(e) => setSubUrl(e.target.value)}
                  placeholder="https://example.com/sub.yaml"
                  className="min-w-0 flex-1 font-mono text-[12px]"
                />
                <Input
                  aria-label="订阅名称"
                  value={subName}
                  onChange={(e) => setSubName(e.target.value)}
                  placeholder="名称（可选）"
                  className="w-[120px] shrink-0 text-[12px]"
                />
                <Button className="shrink-0" variant="primary" size="sm" onClick={addSubscription} disabled={subBusy || !subUrl.trim()}>
                  添加订阅
                </Button>
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <Button variant="ghost" size="sm" onClick={() => setYamlOpen(true)}>
                  导入本地 YAML
                </Button>
                <span className="truncate text-[11px] text-muted-soft">订阅保存在 dataDir/mihomo/profiles/</span>
              </div>
              <div className="mt-3 flex justify-between border-t border-hairline-soft pt-2.5 text-[12px] text-muted">
                <span>最近更新：{subUpdated}</span>
                <span>
                  {activeSub?.updatedAtMs ? relativeTimeText(activeSub.updatedAtMs) : connected ? 'mihomo 运行中' : 'mihomo 未运行'}
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="mt-3 flex items-center justify-between gap-2 rounded-md border border-hairline-soft bg-surface-soft px-3 py-2 font-mono text-[12px] text-muted">
                <span className="truncate">https://sub.campus-plus.net/link/••••••••••</span>
                <span className="shrink-0 text-[11px] text-muted-soft">已掩码</span>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-3">
                <div>
                  <div className="type-caption-upper text-muted">节点</div>
                  <div className="ut-tnum type-title-md mt-0.5 text-ink">42</div>
                </div>
                <div>
                  <div className="type-caption-upper text-muted">已用流量</div>
                  <div className="ut-tnum type-title-md mt-0.5 text-ink">68.4 GB</div>
                </div>
                <div>
                  <div className="type-caption-upper text-muted">到期</div>
                  <div className="ut-tnum type-title-md mt-0.5 text-ink">2027-01-18</div>
                </div>
              </div>
              <div className="mt-3">
                <div className="flex justify-between text-[12px] text-muted">
                  <span>流量已用 68.4 / 200 GB</span>
                  <span className="ut-tnum">34.2%</span>
                </div>
                <Progress value={34.2} tone="primary" height={4} className="mt-1.5" />
              </div>
              <div className="mt-3 flex justify-between border-t border-hairline-soft pt-2.5 text-[12px] text-muted">
                <span>最近更新：{subUpdated}</span>
                <span>剩余 131.6 GB</span>
              </div>
            </>
          )}
        </Card>

        <Card className="col-span-1 min-w-0 overflow-hidden p-5 [@container_main_(min-width:760px)]:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="type-title-sm whitespace-nowrap text-ink">规则摘要</h2>
              <p className="mt-0.5 text-[12.5px] text-muted">
                {realMode
                  ? `mihomo 规则集 · 代理组 ${proxyState?.groups.length ?? 0} 个 · 节点 ${nodes.length} 个`
                  : 'mihomo 规则集 · 12,843 条 · 今日命中 4,218 次'}
              </p>
            </div>
            <span className="whitespace-nowrap">
              <Badge tone={mode === 'rule' ? 'teal' : 'outline'} dot={mode === 'rule'}>
                {mode === 'rule' ? '规则模式生效中' : mode === 'global' ? '全局模式生效中' : '直连模式生效中'}
              </Badge>
            </span>
          </div>
          <div className="mt-4 flex h-2 overflow-hidden rounded-pill bg-surface-cream-strong">
            <span className="h-full bg-accent-teal" style={{ width: '61%' }} />
            <span className="h-full bg-primary" style={{ width: '36%' }} />
            <span className="h-full bg-accent-amber" style={{ width: '3%' }} />
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-accent-teal" /> DIRECT 61% · 2,573 次</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary" /> PROXY 36% · 1,518 次</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-accent-amber" /> REJECT 3% · 127 次</span>
          </div>
          <div className="mt-4 overflow-x-auto rounded-md border border-hairline-soft bg-surface-soft px-3 py-2 font-mono text-[12px] leading-[1.8] text-muted">
            {RULE_SAMPLES.map((r) => (
              <div key={r} className="whitespace-pre">{r}</div>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-muted-soft">规则自上而下匹配，命中即停；未命中时走 MATCH 指向的当前节点。</p>
        </Card>
      </section>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-soft">
        <span>
          {realMode
            ? `mihomo · ${connected ? `运行中 pid ${proxyState?.pid ?? '—'}` : '未运行'} · 控制接口 ${proxyState?.externalController ?? '127.0.0.1:9090'}`
            : 'mihomo v1.19.12 · 运行 3h 24m · 内存 28.4 MB'}
        </span>
        <span>配置目录 %APPDATA%\UsefulTool\mihomo</span>
      </div>

      <Modal
        open={tunConfirmOpen}
        onClose={() => setTunConfirmOpen(false)}
        title="启用 TUN 模式需要管理员权限"
        description="TUN 模式会创建 wintun 虚拟网卡并接管系统路由表，需要 Windows 管理员权限确认（UAC）。"
        width={540}
        footer={
          <>
            <Button variant="secondary" onClick={() => setTunConfirmOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={confirmTun} disabled={pending}>
              以管理员身份启用
            </Button>
          </>
        }
      >
        <div className="space-y-2 text-[13px] text-body">
          <p>启用后，mihomo 将通过虚拟网卡接管全部流量（含 UDP 与不遵循系统代理的程序）。</p>
          <div className="rounded-md border border-hairline-soft bg-surface-soft px-3 py-2 font-mono text-[12px] text-muted">
            <div>adapter: Useful-Tool-TUN</div>
            <div>stack: system · auto-route: true · auto-detect-interface: true</div>
          </div>
          <p className="text-[12px] text-muted">关闭 TUN 不会影响系统代理；系统代理开关与 TUN 可同时开启。</p>
        </div>
      </Modal>

      <Modal
        open={yamlOpen}
        onClose={() => setYamlOpen(false)}
        title="导入本地 YAML 配置"
        description="粘贴 mihomo / Clash 订阅 YAML 原文，保存在受管 profiles 目录中。"
        width={620}
        footer={
          <>
            <Button variant="secondary" onClick={() => setYamlOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={importYaml} disabled={subBusy || !yamlContent.trim()}>
              导入
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="配置名称" htmlFor="proxy-yaml-name">
            <Input
              id="proxy-yaml-name"
              value={yamlName}
              onChange={(e) => setYamlName(e.target.value)}
              placeholder="例如：本地订阅"
            />
          </Field>
          <Field label="YAML 内容" htmlFor="proxy-yaml-content">
            <Textarea
              id="proxy-yaml-content"
              value={yamlContent}
              onChange={(e) => setYamlContent(e.target.value)}
              placeholder={'proxies:\n  - name: demo\n    type: ss\n    ...'}
              spellCheck={false}
              className="min-h-[200px] font-mono text-[12px]"
            />
          </Field>
        </div>
      </Modal>
    </>
  )
}
