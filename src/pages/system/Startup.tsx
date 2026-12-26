import { Fragment, useEffect, useRef, useState, type ComponentType } from 'react'
import {
  ChevronDown,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Power,
  PowerOff,
  RefreshCw,
  Rocket,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import { bridge, isTauri, type StartupItem as BridgeStartupItem } from '../../lib/bridge'
import { Badge, Button, Card, Input, Modal, PageHeader, Switch, Tabs, cn } from '../../components/ui'

type StartupSource = 'HKCU\\Run' | 'HKLM\\Run' | '启动文件夹'
type RiskLevel = 'safe' | 'caution' | 'high'
type StartupTab = 'all' | 'enabled' | 'disabled' | 'attention'

interface StartupItem {
  id: string
  name: string
  source: StartupSource
  publisher: string
  path: string
  enabled: boolean
  risk: RiskLevel
  riskNote?: string
  /** Tauri 真实扫描（startup_scan）补充的展示字段；浏览器演示项不填。 */
  sourceLabel?: string
  sourceScope?: string
  location?: string
  filePath?: string | null
  fileExists?: boolean
  riskReasons?: string[]
}

const INITIAL_ITEMS: StartupItem[] = [
  {
    id: 'onedrive',
    name: 'OneDrive',
    source: 'HKCU\\Run',
    publisher: 'Microsoft Corporation',
    path: 'C:\\Users\\LinOcean\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe /background',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'wechat',
    name: '微信',
    source: 'HKCU\\Run',
    publisher: '深圳市腾讯计算机系统有限公司',
    path: 'C:\\Program Files\\Tencent\\WeChat\\WeChat.exe --autorun',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'steam',
    name: 'Steam',
    source: 'HKCU\\Run',
    publisher: 'Valve Corporation',
    path: 'D:\\Steam\\steam.exe -silent',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    source: 'HKLM\\Run',
    publisher: 'Microsoft Corporation',
    path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe --no-startup-window',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'windows-security',
    name: 'Windows Security',
    source: 'HKLM\\Run',
    publisher: 'Microsoft Corporation',
    path: 'C:\\Program Files\\Windows Defender\\MSASCuiL.exe',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'realtek-audio',
    name: 'Realtek Audio Console',
    source: 'HKLM\\Run',
    publisher: 'Realtek Semiconductor Corp.',
    path: 'C:\\Program Files\\Realtek\\Audio\\HDA\\RtkNGUI64.exe -s',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'nvidia-app',
    name: 'NVIDIA App',
    source: 'HKLM\\Run',
    publisher: 'NVIDIA Corporation',
    path: 'C:\\Program Files\\NVIDIA Corporation\\NVIDIA App\\CEF\\NVIDIA app.exe -silent',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'powertoys',
    name: 'PowerToys',
    source: 'HKCU\\Run',
    publisher: 'Microsoft Corporation',
    path: 'C:\\Users\\LinOcean\\AppData\\Local\\PowerToys\\PowerToys.exe --startup',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'translucenttb',
    name: 'TranslucentTB',
    source: 'HKCU\\Run',
    publisher: 'Charles Slang',
    path: 'C:\\Program Files\\TranslucentTB\\TranslucentTB.exe --startup',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'sogou-input',
    name: '搜狗输入法',
    source: 'HKCU\\Run',
    publisher: '北京搜狗科技发展有限公司',
    path: 'C:\\Program Files (x86)\\SogouInput\\SogouCloud.exe',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'wallpaper-engine',
    name: 'Wallpaper Engine',
    source: 'HKCU\\Run',
    publisher: 'Wallpaper Engine Team',
    path: 'D:\\Steam\\steamapps\\common\\wallpaper_engine\\wallpaper64.exe -silent',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'everything',
    name: 'Everything',
    source: 'HKLM\\Run',
    publisher: 'voidtools',
    path: 'C:\\Program Files\\Everything\\Everything.exe -startup',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'pcmanager',
    name: '微软电脑管家',
    source: 'HKLM\\Run',
    publisher: 'Microsoft Corporation',
    path: 'C:\\Program Files\\Microsoft PC Manager\\PCManager.exe --startup',
    enabled: false,
    risk: 'caution',
    riskNote: '常驻托盘并注册后台更新服务，未提供数字签名说明；确认来源可信后可开启。',
  },
  {
    id: 'nutstore',
    name: '坚果云同步',
    source: '启动文件夹',
    publisher: '上海亦存网络科技有限公司',
    path: 'C:\\Users\\LinOcean\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Nutstore.lnk',
    enabled: true,
    risk: 'safe',
  },
  {
    id: 'snipaste',
    name: 'Snipaste',
    source: '启动文件夹',
    publisher: 'Snipaste',
    path: 'C:\\Users\\LinOcean\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Snipaste.lnk',
    enabled: false,
    risk: 'safe',
  },
  {
    id: 'qqmusic',
    name: 'QQ音乐',
    source: '启动文件夹',
    publisher: '腾讯音乐娱乐集团',
    path: 'C:\\Users\\LinOcean\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\QQMusic.lnk',
    enabled: false,
    risk: 'safe',
  },
  {
    id: 'ditto',
    name: 'Ditto',
    source: 'HKCU\\Run',
    publisher: 'Scott Brogden',
    path: 'C:\\Program Files\\Ditto\\Ditto.exe -startup',
    enabled: false,
    risk: 'safe',
  },
  {
    id: 'adobe-cc',
    name: 'Adobe Creative Cloud',
    source: 'HKLM\\Run',
    publisher: 'Adobe Inc.',
    path: 'C:\\Program Files\\Adobe\\Adobe Creative Cloud\\ACC\\Creative Cloud.exe --autostart',
    enabled: false,
    risk: 'safe',
  },
  {
    id: 'lghub',
    name: 'Logitech G HUB',
    source: 'HKLM\\Run',
    publisher: 'Logitech',
    path: 'C:\\Program Files\\LGHUB\\lghub.exe --background',
    enabled: false,
    risk: 'safe',
  },
  {
    id: 'xbox-gamebar',
    name: 'Xbox Game Bar',
    source: 'HKCU\\Run',
    publisher: 'Microsoft Corporation',
    path: 'C:\\Program Files\\WindowsApps\\Microsoft.XboxGamingOverlay_5.722.1211.0_x64__8wekyb3d8bbwe\\GameBar.exe -startup',
    enabled: false,
    risk: 'safe',
  },
  {
    id: 'spotify',
    name: 'Spotify',
    source: 'HKCU\\Run',
    publisher: 'Spotify AB',
    path: 'C:\\Users\\LinOcean\\AppData\\Roaming\\Spotify\\Spotify.exe --autostart',
    enabled: false,
    risk: 'safe',
  },
  {
    id: 'thunder',
    name: '迅雷',
    source: 'HKCU\\Run',
    publisher: '深圳市迅雷网络技术有限公司',
    path: 'C:\\Program Files (x86)\\Thunder Network\\Thunder\\Thunder.exe -autorun',
    enabled: false,
    risk: 'caution',
    riskNote: '安装时捆绑后台下载服务，开机后常驻托盘并占用网络带宽。',
  },
  {
    id: '360safe',
    name: '360安全卫士',
    source: 'HKLM\\Run',
    publisher: '北京奇虎科技有限公司',
    path: 'C:\\Program Files (x86)\\360\\360Safe\\safemon\\360Tray.exe /start',
    enabled: false,
    risk: 'high',
    riskNote: '会修改系统安全设置并常驻多个后台进程，来源与行为均需警惕。',
  },
  {
    id: 'baidunetdisk',
    name: '百度网盘',
    source: '启动文件夹',
    publisher: '北京百度网讯科技有限公司',
    path: 'C:\\Users\\LinOcean\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\BaiduNetdisk.lnk',
    enabled: false,
    risk: 'safe',
  },
]

const SOURCE_ORDER: StartupSource[] = ['HKCU\\Run', 'HKLM\\Run', '启动文件夹']

const SOURCE_META: Record<StartupSource, { desc: string; helper: boolean }> = {
  'HKCU\\Run': { desc: '当前用户 · 注册表 Run 键，可直接修改', helper: false },
  'HKLM\\Run': { desc: '所有用户 · 写入经提权 Helper 执行', helper: true },
  启动文件夹: { desc: '当前用户 · Startup 文件夹，写入经提权 Helper 执行', helper: true },
}

const SOURCE_LOCATION: Record<StartupSource, string> = {
  'HKCU\\Run': 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKLM\\Run': 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  启动文件夹: 'C:\\Users\\LinOcean\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
}

const RISK_LABEL: Record<RiskLevel, string> = { safe: '安全', caution: '需留意', high: '高风险' }
const RISK_TONE: Record<RiskLevel, 'success' | 'warning' | 'error'> = { safe: 'success', caution: 'warning', high: 'error' }
const SAFE_NOTE = '数字签名有效，启动行为与发布者描述一致。'

/** bridge.startup.scan() 的真实源标识 → 本页三分类桶（只用于汇总卡/位置分布的分组）。 */
const BRIDGE_SOURCE_BUCKET: Record<string, StartupSource> = {
  hkcu_run: 'HKCU\\Run',
  hklm_run: 'HKLM\\Run',
  wow6432_run: 'HKLM\\Run',
  startup_user: '启动文件夹',
  startup_common: '启动文件夹',
}

const BRIDGE_SOURCE_LABEL: Record<string, string> = {
  hkcu_run: 'HKCU\\Run',
  hklm_run: 'HKLM\\Run',
  wow6432_run: 'HKLM\\Wow6432Node\\Run',
  startup_user: '启动文件夹',
  startup_common: '公共启动文件夹',
}

const BRIDGE_SOURCE_SCOPE: Record<string, string> = {
  hkcu_run: '当前用户',
  hklm_run: '所有用户',
  wow6432_run: '所有用户 · 32 位',
  startup_user: '启动目录',
  startup_common: '公共启动目录',
}

function bridgeRiskLevel(level: string, reasons: string[]): RiskLevel {
  if (level === 'danger' || level === 'high') return 'high'
  if (level === 'warning' || level === 'caution') return 'caution'
  if (level === 'none' || level === 'safe') return 'safe'
  if (reasons.length >= 2) return 'high'
  if (reasons.length > 0) return 'caution'
  return 'safe'
}

function fromBridgeStartupItem(item: BridgeStartupItem): StartupItem {
  const reasons = (item.riskReasons ?? []).filter(Boolean)
  return {
    id: item.id,
    name: item.name,
    source: BRIDGE_SOURCE_BUCKET[item.source] ?? '启动文件夹',
    sourceLabel: BRIDGE_SOURCE_LABEL[item.source] ?? item.source,
    sourceScope: BRIDGE_SOURCE_SCOPE[item.source] ?? '系统启动项',
    publisher: item.publisher?.trim() || '未知发布者',
    path: item.command,
    enabled: item.enabled,
    risk: bridgeRiskLevel(item.riskLevel, reasons),
    riskNote: reasons.length > 0 ? reasons.join('；') : '未发现风险特征。',
    location: item.location,
    filePath: item.filePath ?? null,
    fileExists: item.fileExists,
    riskReasons: reasons,
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : String(error)
}

function SummaryCard({
  label,
  value,
  hint,
  icon: Icon,
  dark = false,
}: {
  label: string
  value: number
  hint: string
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
  dark?: boolean
}) {
  return (
    <div
      className={cn(
        'min-w-0 overflow-hidden rounded-lg border p-5',
        dark ? 'border-transparent bg-surface-dark text-on-dark' : 'border-hairline bg-surface-card',
      )}
    >
      <div className="flex items-center justify-between">
        <span className={cn('whitespace-nowrap type-caption-upper', dark ? 'text-on-dark-soft' : 'text-muted')}>{label}</span>
        <Icon className={cn('h-[18px] w-[18px] shrink-0', dark ? 'text-on-dark-soft' : 'text-muted')} strokeWidth={1.7} />
      </div>
      <div className={cn('ut-tnum mt-2 whitespace-nowrap type-display-md', dark ? 'text-on-dark' : 'text-ink')}>{value} 项</div>
      <div className={cn('mt-1 text-[12px]', dark ? 'text-on-dark-soft' : 'text-muted')}>{hint}</div>
    </div>
  )
}

export function Startup() {
  const { toast } = useApp()
  const tauri = isTauri()
  const [items, setItems] = useState<StartupItem[]>(() => (isTauri() ? [] : INITIAL_ITEMS))
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<StartupTab>('all')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<StartupItem | null>(null)
  const [scanning, setScanning] = useState(() => isTauri())
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [ownAutostart, setOwnAutostart] = useState(false)
  const [ownAutostartBusy, setOwnAutostartBusy] = useState(false)
  const [lastScanAt, setLastScanAt] = useState<number | null>(null)
  const scanTimer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (scanTimer.current !== null) window.clearTimeout(scanTimer.current)
    }
  }, [])

  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    void (async () => {
      try {
        const list = await bridge.startup.scan()
        if (cancelled) return
        setItems(list.map(fromBridgeStartupItem))
        setLastScanAt(Date.now())
      } catch (err) {
        if (!cancelled) toast(`读取启动项失败：${errorMessage(err)}`, 'error')
      } finally {
        if (!cancelled) setScanning(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [toast])

  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    void bridge.startup
      .getOwnAutostart()
      .then((enabled) => {
        if (!cancelled) setOwnAutostart(Boolean(enabled))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const enabledCount = items.filter((i) => i.enabled).length
  const disabledCount = items.length - enabledCount
  const attentionCount = items.filter((i) => i.risk !== 'safe').length
  const cautionCount = items.filter((i) => i.risk === 'caution').length
  const highCount = items.filter((i) => i.risk === 'high').length
  const sourceCount = new Set(items.map((i) => i.sourceLabel ?? i.source)).size

  const normalized = query.trim().toLowerCase()
  const visible = items.filter((it) => {
    if (tab === 'enabled' && !it.enabled) return false
    if (tab === 'disabled' && it.enabled) return false
    if (tab === 'attention' && it.risk === 'safe') return false
    if (!normalized) return true
    return `${it.name} ${it.publisher} ${it.path} ${it.source} ${it.sourceLabel ?? ''}`.toLowerCase().includes(normalized)
  })

  const tabItems = [
    { id: 'all', label: '全部', count: items.length },
    { id: 'enabled', label: '已启用', count: enabledCount },
    { id: 'disabled', label: '已禁用', count: disabledCount },
    { id: 'attention', label: '需留意', count: attentionCount },
  ]

  const handleToggle = (id: string, next: boolean) => {
    const item = items.find((i) => i.id === id)
    if (!item) return
    if (!tauri) {
      setItems((prev) => prev.map((i) => (i.id === id ? { ...i, enabled: next } : i)))
      toast(`${next ? '已启用' : '已禁用'}：${item.name}`, next ? 'success' : 'info')
      return
    }
    if (togglingId !== null) return
    setTogglingId(id)
    void (async () => {
      try {
        const updated = await bridge.startup.setEnabled(id, next)
        setItems(updated.map(fromBridgeStartupItem))
        toast(`${next ? '已启用' : '已禁用'}：${item.name}`, next ? 'success' : 'info')
        try {
          const list = await bridge.startup.scan()
          setItems(list.map(fromBridgeStartupItem))
          setLastScanAt(Date.now())
        } catch {
          /* setEnabled 已返回最新列表，重扫失败不覆盖 */
        }
      } catch (err) {
        toast(`操作失败：${errorMessage(err)}`, 'error')
      } finally {
        setTogglingId(null)
      }
    })()
  }

  const handleRescan = () => {
    if (scanning) return
    setScanning(true)
    if (tauri) {
      void (async () => {
        try {
          const list = await bridge.startup.scan()
          const mapped = list.map(fromBridgeStartupItem)
          setItems(mapped)
          setLastScanAt(Date.now())
          toast(`扫描完成：共 ${mapped.length} 项启动项，${mapped.filter((i) => i.risk !== 'safe').length} 项需留意`, 'success')
        } catch (err) {
          toast(`扫描失败：${errorMessage(err)}`, 'error')
        } finally {
          setScanning(false)
        }
      })()
      return
    }
    scanTimer.current = window.setTimeout(() => {
      setScanning(false)
      toast(`扫描完成：共 ${items.length} 项启动项，${attentionCount} 项需留意`, 'success')
    }, 900)
  }

  const handleExport = () => {
    toast(`已导出启动项清单：startup-list.csv（${items.length} 项）`, 'success')
  }

  const handleCopyPath = (path: string) => {
    try {
      void navigator.clipboard?.writeText(path).catch(() => undefined)
    } catch {
      /* clipboard unavailable */
    }
    toast('路径已复制到剪贴板', 'success')
  }

  const handleLocate = (item: StartupItem) => {
    if (!tauri) {
      toast(`已在资源管理器中定位文件：${item.name}`, 'info')
      return
    }
    void (async () => {
      try {
        const ok = await bridge.startup.openLocation(item.id)
        if (ok === false) throw new Error('未找到可定位的文件')
        toast(`已在资源管理器中定位文件：${item.name}`, 'info')
      } catch (err) {
        toast(`定位失败：${errorMessage(err)}`, 'error')
      }
    })()
  }

  const requestDelete = (item: StartupItem) => {
    if (tauri) {
      toast('真实模式暂不支持删除启动项，请用开关禁用。', 'warning')
      return
    }
    setPendingDelete(item)
  }

  const confirmDelete = () => {
    if (!pendingDelete) return
    if (tauri) {
      setPendingDelete(null)
      toast('真实模式暂不支持删除启动项，请用开关禁用。', 'warning')
      return
    }
    const target = pendingDelete
    setItems((prev) => prev.filter((i) => i.id !== target.id))
    if (expanded === target.id) setExpanded(null)
    setPendingDelete(null)
    toast(`已删除启动项：${target.name}`, 'success')
  }

  const handleOwnAutostart = (next: boolean) => {
    if (!tauri || ownAutostartBusy) return
    setOwnAutostartBusy(true)
    void (async () => {
      try {
        const result = (await bridge.startup.setOwnAutostart(next)) as unknown as boolean | { enabled: boolean }
        const value = typeof result === 'boolean' ? result : result.enabled
        setOwnAutostart(Boolean(value))
        toast(value ? '已开启本应用开机静默自启' : '已关闭本应用开机静默自启', value ? 'success' : 'info')
        try {
          const list = await bridge.startup.scan()
          setItems(list.map(fromBridgeStartupItem))
          setLastScanAt(Date.now())
        } catch {
          /* 扫描失败保留当前列表 */
        }
      } catch (err) {
        toast(`设置开机自启失败：${errorMessage(err)}`, 'error')
      } finally {
        setOwnAutostartBusy(false)
      }
    })()
  }

  return (
    <>
      <PageHeader
        eyebrow="系统维护 · STARTUP MANAGER"
        title="开机自启"
        description={`管理随 Windows 登录自动启动的程序。来自 HKCU\\Run、HKLM\\Run 与启动文件夹，共 ${items.length} 项，其中 ${enabledCount} 项已启用，${attentionCount} 项需留意。`}
        actions={
          <>
            <Button variant="secondary" onClick={handleRescan} disabled={scanning} data-testid="startup-rescan">
              <RefreshCw className={cn('h-4 w-4', scanning && 'animate-spin')} />
              {scanning ? '扫描中…' : '重新扫描'}
            </Button>
            <Button variant="secondary" onClick={handleExport} data-testid="startup-export">
              <Download className="h-4 w-4" />
              导出清单
            </Button>
          </>
        }
      />

      <section className="grid grid-cols-2 gap-4 [@container_main_(min-width:760px)]:grid-cols-4" aria-label="启动项统计">
        <SummaryCard label="全部启动项" value={items.length} hint={`来自 ${sourceCount} 个启动位置`} icon={Rocket} dark />
        <SummaryCard label="已启用" value={enabledCount} hint="登录时自动运行" icon={Power} />
        <SummaryCard label="已禁用" value={disabledCount} hint="不会随系统启动" icon={PowerOff} />
        <SummaryCard label="需留意" value={attentionCount} hint={`${cautionCount} 项需留意 · ${highCount} 项高风险`} icon={ShieldAlert} />
      </section>

      {tauri && (
        <Card className="mt-4 flex min-w-0 flex-wrap items-center justify-between gap-3 overflow-hidden px-4 py-3">
          <div className="flex items-start gap-3">
            <Rocket className="mt-0.5 h-4 w-4 shrink-0 text-accent-amber" />
            <div>
              <p className="text-[13px] font-medium text-ink">本应用开机静默自启</p>
              <p className="mt-0.5 text-[12px] text-muted">
                登录 Windows 后在后台静默启动 Useful Tool（HKCU\Run · UsefulTool → --silent）。
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-[12px] text-muted">{ownAutostart ? '已开启' : '已关闭'}</span>
            <span data-testid="startup-own-autostart">
              <Switch
                checked={ownAutostart}
                onChange={handleOwnAutostart}
                disabled={ownAutostartBusy}
                label="本应用开机静默自启"
              />
            </span>
          </div>
        </Card>
      )}

      <Card tone="soft" className="mt-4 flex min-w-0 items-start gap-3 overflow-hidden px-4 py-3">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-accent-amber" />
        <p className="min-w-0 text-[13px] leading-[1.55] text-body">
          {tauri ? (
            <>
              <span className="font-medium text-ink">HKLM 与公共启动文件夹写入需提权 Helper</span>
              ：所有用户（HKLM\Run、WOW6432Node）与公共启动文件夹的写入交给桌面端 Helper 进程，经 UAC 确认后执行；当前用户的
              HKCU\Run 与启动文件夹可直接修改。
            </>
          ) : (
            <>
              <span className="font-medium text-ink">HKLM 与启动文件夹写入需提权 Helper</span>
              ：这两处的写入会交给桌面端 Helper 进程，经 UAC 确认后执行；HKCU\Run 可直接修改。
            </>
          )}
        </p>
        <Badge tone="warning" className="ml-auto shrink-0">
          提权 Helper
        </Badge>
      </Card>

      <Card className="mt-4 min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft px-5 py-4">
          <div>
            <h2 className="whitespace-nowrap type-title-md text-ink">启动项列表</h2>
            <p className="mt-0.5 text-[12.5px] text-muted">
              共 {items.length} 项 · 显示 {visible.length} 项 · 点击路径展开查看
            </p>
          </div>
          <div className="relative w-[280px] max-w-full">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft" />
            <Input
              className="h-9 w-full min-w-0 pl-9 text-[13px]"
              placeholder="搜索名称、发布者或路径…"
              aria-label="搜索启动项"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft px-5 py-2.5">
          <Tabs
            items={tabItems}
            value={tab}
            onChange={(id) => setTab(id as StartupTab)}
            size="sm"
          />
          <span className="text-[11.5px] text-muted-soft">
            {tauri ? '开关写入 StartupApproved，不修改原始 Run 值' : '开关即时生效 · 变更写入前会先备份'}
          </span>
        </div>

        <div className="w-full overflow-x-auto">
          <table className="w-full min-w-[860px] table-fixed border-collapse text-left" aria-label="启动项列表">
            <colgroup>
              <col style={{ width: '27%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '16%' }} />
              <col style={{ width: '13%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '24%' }} />
            </colgroup>
            <thead>
              <tr className="border-b border-hairline-soft">
                <th className="whitespace-nowrap py-2.5 pl-5 pr-2 type-caption-upper text-muted">名称</th>
                <th className="whitespace-nowrap px-2 py-2.5 type-caption-upper text-muted">来源</th>
                <th className="whitespace-nowrap px-2 py-2.5 type-caption-upper text-muted">发布者</th>
                <th className="whitespace-nowrap px-2 py-2.5 type-caption-upper text-muted">状态</th>
                <th className="whitespace-nowrap px-2 py-2.5 type-caption-upper text-muted">风险</th>
                <th className="whitespace-nowrap py-2.5 pl-2 pr-5 type-caption-upper text-muted">操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center text-[13px] text-muted">
                    {scanning && items.length === 0 ? '正在读取 Windows 启动项…' : '没有找到匹配的启动项，换个关键词试试。'}
                  </td>
                </tr>
              ) : (
                visible.map((it) => {
                  const isExpanded = expanded === it.id
                  return (
                    <Fragment key={it.id}>
                      <tr className="border-b border-hairline-soft transition-colors hover:bg-surface-soft">
                        <td className="py-3 pl-5 pr-2 align-top">
                          <div className="flex items-start gap-2">
                            <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-surface-card text-[11px] font-semibold text-ink">
                              {it.name.slice(0, 1).toUpperCase()}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-[13.5px] font-medium text-ink">{it.name}</div>
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                onClick={() => setExpanded(isExpanded ? null : it.id)}
                                title={it.path}
                                className="mt-0.5 flex w-full max-w-[300px] items-center gap-1 text-left font-mono text-[11px] text-muted-soft hover:text-ink"
                              >
                                <FileCode2 className="h-3 w-3 shrink-0" />
                                <span className="min-w-0 flex-1 truncate">{it.path}</span>
                                <ChevronDown
                                  className={cn('h-3.5 w-3.5 shrink-0 transition-transform', isExpanded && 'rotate-180')}
                                />
                              </button>
                            </div>
                          </div>
                        </td>
                        <td className="px-2 py-3 align-top">
                          <span className="font-mono text-[12px] text-body">{it.sourceLabel ?? it.source}</span>
                          <span className="mt-0.5 block text-[11px] text-muted-soft">
                            {it.sourceScope ??
                              (it.source === 'HKCU\\Run' ? '当前用户' : it.source === 'HKLM\\Run' ? '所有用户' : '启动目录')}
                          </span>
                        </td>
                        <td className="px-2 py-3 align-top">
                          <span className="block truncate text-[13px] text-body" title={it.publisher}>
                            {it.publisher}
                          </span>
                        </td>
                        <td className="px-2 py-3 align-top">
                          <div className="flex items-center gap-2">
                            <span data-testid={`startup-toggle-${it.id}`} className="inline-flex">
                              <Switch
                                checked={it.enabled}
                                onChange={(next) => handleToggle(it.id, next)}
                                label={`${it.name} 开机自启`}
                                disabled={tauri && togglingId !== null}
                              />
                            </span>
                            <span className="text-[12px] text-muted">{it.enabled ? '已启用' : '已禁用'}</span>
                          </div>
                        </td>
                        <td className="px-2 py-3 align-top">
                          <Badge tone={RISK_TONE[it.risk]} dot>
                            {RISK_LABEL[it.risk]}
                          </Badge>
                        </td>
                        <td className="py-3 pl-2 pr-5 align-top">
                          <div className="flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleLocate(it)}
                              data-testid={`startup-locate-${it.id}`}
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                              定位文件
                            </Button>
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => requestDelete(it)}
                              data-testid={`startup-delete-${it.id}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              删除
                            </Button>
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="border-b border-hairline-soft bg-surface-soft">
                          <td colSpan={6} className="px-5 py-4">
                            <div className="rounded-md border border-hairline bg-canvas p-4">
                              <div className="grid grid-cols-12 gap-4">
                                <div className="col-span-8">
                                  <div className="type-caption-upper text-muted">启动命令行</div>
                                  <p className="ut-codepath mt-1 text-ink">{it.path}</p>
                                  <div className="mt-3 type-caption-upper text-muted">写入位置</div>
                                  <p className="ut-codepath mt-1 text-body">{it.location ?? SOURCE_LOCATION[it.source]}</p>
                                  {it.fileExists !== undefined && (
                                    <>
                                      <div className="mt-3 type-caption-upper text-muted">源文件</div>
                                      <p className="ut-codepath mt-1 text-body">
                                        {it.filePath || '未解析到可执行文件'} · {it.fileExists ? '文件存在' : '文件不存在'}
                                      </p>
                                    </>
                                  )}
                                </div>
                                <div className="col-span-4">
                                  <div className="type-caption-upper text-muted">风险说明</div>
                                  <p className="mt-1 text-[12.5px] leading-[1.55] text-body">
                                    {it.riskNote ?? SAFE_NOTE}
                                  </p>
                                  <div className="mt-2 text-[11px] text-muted-soft">
                                    发布者：{it.publisher}
                                  </div>
                                </div>
                              </div>
                              <div className="mt-3 flex items-center gap-2">
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => handleLocate(it)}
                                  data-testid={`startup-locate-detail-${it.id}`}
                                >
                                  <FolderOpen className="h-3.5 w-3.5" />
                                  定位文件
                                </Button>
                                <Button variant="secondary" size="sm" onClick={() => handleCopyPath(it.path)}>
                                  <Copy className="h-3.5 w-3.5" />
                                  复制路径
                                </Button>
                                <span className="ml-auto text-[11px] text-muted-soft">
                                  来源：{it.sourceLabel ?? it.source} · 发布者：{it.publisher}
                                </span>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft px-5 py-2.5 text-[11.5px] text-muted-soft">
          <span>
            {tauri
              ? `最近扫描：${lastScanAt ? new Date(lastScanAt).toLocaleTimeString('zh-CN', { hour12: false }) : '—'} · Windows 启动项实时读取`
              : '最近扫描：今天 16:30 · 规则库 Windows 启动项 2026.12'}
          </span>
          <span>共 {visible.length} 条 / 共 {items.length} 条</span>
        </div>
      </Card>

      <section className="mt-4 grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-3" aria-label="启动位置分布">
        {SOURCE_ORDER.map((source) => {
          const list = items.filter((i) => i.source === source)
          const enabled = list.filter((i) => i.enabled).length
          const meta = SOURCE_META[source]
          return (
            <Card key={source} className="min-w-0 overflow-hidden p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="whitespace-nowrap font-mono text-[13px] text-ink">{source}</span>
                <Badge tone={meta.helper ? 'warning' : 'success'} dot>
                  {meta.helper ? '需提权 Helper' : '直接写入'}
                </Badge>
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="ut-tnum type-display-sm text-ink">{list.length}</span>
                <span className="text-[12px] text-muted">项 · {enabled} 项启用</span>
              </div>
              <p className="mt-1 text-[11.5px] text-muted">{meta.desc}</p>
            </Card>
          )
        })}
      </section>

      <p className="mt-6 text-center text-[11.5px] text-muted-soft">
        {tauri
          ? '真实模式 · 数据来自 Windows 启动项扫描；开关写入 StartupApproved，不修改原始 Run 值。'
          : 'Phase 0 原型 · 启动项数据为本地演示，不会修改注册表或启动文件夹。'}
      </p>

      <Modal
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title={pendingDelete ? `删除启动项「${pendingDelete.name}」？` : '删除启动项？'}
        description="删除后，该程序不会随 Windows 登录自动启动。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPendingDelete(null)}>
              取消
            </Button>
            <Button variant="danger" onClick={confirmDelete}>
              <Trash2 className="h-4 w-4" />
              确认删除
            </Button>
          </>
        }
      >
        {pendingDelete && (
          <div className="space-y-3">
            <div className="rounded-md border border-hairline bg-surface-soft p-4 text-[13px]">
              <div className="grid grid-cols-[72px_1fr] gap-y-1.5">
                <span className="text-muted">名称</span>
                <span className="text-ink">{pendingDelete.name}</span>
                <span className="text-muted">来源</span>
                <span className="font-mono text-[12px] text-body">{pendingDelete.source}</span>
                <span className="text-muted">路径</span>
                <span className="ut-codepath text-body">{pendingDelete.path}</span>
              </div>
            </div>
            <p className="text-[12.5px] leading-[1.55] text-muted">
              只会移除这条开机自启记录，不会卸载程序文件。{pendingDelete.source === 'HKCU\\Run'
                ? '当前用户注册表可直接修改。'
                : '该位置写入需提权 Helper，确认后由 Helper 进程执行。'}
            </p>
          </div>
        )}
      </Modal>
    </>
  )
}
