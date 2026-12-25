import { useEffect, useState, type ReactNode } from 'react'
import { FolderOpen, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { Badge, Button, Drawer, Field, Input, Select, Switch, Tabs, TerminalWindow, Textarea, cn } from './ui'
import { useApp } from '../lib/app-context'
import { DEFAULT_APP_CONFIG, ENGINE_IDS, ENGINE_LABELS, type EngineId } from '../lib/app-config'
import { bridge, isTauri } from '../lib/bridge'

/* --------------------------------------------------------------------------
   Shared controls
   -------------------------------------------------------------------------- */

function SettingCard({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-hairline-soft bg-canvas p-4">
      <div className="mb-3">
        <h3 className="type-title-sm text-ink">{title}</h3>
        {description && <p className="mt-0.5 text-[12px] leading-[1.55] text-muted">{description}</p>}
      </div>
      {children}
    </section>
  )
}

function SwitchSetting({
  label,
  description,
  checked,
  onChange,
  testId,
}: {
  label: string
  description?: string
  checked: boolean
  onChange: (v: boolean) => void
  testId?: string
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <div className="text-[14px] font-medium text-ink">{label}</div>
        {description && <p className="mt-0.5 text-[12px] text-muted">{description}</p>}
      </div>
      <span data-testid={testId}>
        <Switch checked={checked} onChange={onChange} label={label} />
      </span>
    </div>
  )
}

const RAW_FILES: Record<EngineId, string> = {
  mihomo: 'mihomo · 覆盖片段 config.yaml',
  aria2c: 'aria2.conf',
  openlist: 'openlist · config.json',
  ytdlp: 'yt-dlp.conf',
  ncmdump: 'ncmdump.conf',
  ffmpeg: 'ffmpeg.args',
  pandoc: 'pandoc.args',
}

/** Cookie 域名列表：支持每行 / 中英文逗号 / 分号分隔。 */
function parseCookieDomainList(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\n,，;；]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  )
}

/* --------------------------------------------------------------------------
   Trigger button — 组件管理每一行与业务页右上角共用同一个打开入口
   -------------------------------------------------------------------------- */

export function EngineSettingsButton({
  engine,
  label = '引擎设置',
  testId,
  className,
}: {
  engine: EngineId
  label?: string
  testId?: string
  className?: string
}) {
  const { openEngineSettings } = useApp()
  return (
    <Button
      variant="secondary"
      className={className}
      data-testid={testId ?? `engine-settings-${engine}`}
      onClick={() => openEngineSettings(engine)}
    >
      <SlidersHorizontal className="h-4 w-4" />
      {label}
    </Button>
  )
}

/* --------------------------------------------------------------------------
   Unified engine settings drawer (single instance mounted in AppShell)
   -------------------------------------------------------------------------- */

export function EngineSettingsDrawer() {
  const { engineDrawer, closeEngineSettings, setEngineDrawerTab, openEngineSettings, config, updateConfig, toast } = useApp()
  const [adminPassword, setAdminPassword] = useState('')
  const [trackerSyncing, setTrackerSyncing] = useState(false)
  const [cookieDomainsDraft, setCookieDomainsDraft] = useState<string | null>(null)
  const activeEngine = engineDrawer?.engine

  useEffect(() => {
    setCookieDomainsDraft(null)
  }, [activeEngine])

  if (!engineDrawer) return null
  const { engine, tab } = engineDrawer
  const label = ENGINE_LABELS[engine]
  const adv = config.engineAdvanced[engine]

  const patchEngine = (changes: Record<string, unknown>) => {
    updateConfig((prev) => ({
      ...prev,
      engineSettings: {
        ...prev.engineSettings,
        [engine]: { ...prev.engineSettings[engine], ...changes },
      } as typeof prev.engineSettings,
    }))
  }
  const patchDirs = (changes: Record<string, unknown>) => {
    updateConfig((prev) => ({ ...prev, moduleDirs: { ...prev.moduleDirs, ...changes } }))
  }
  const patchAdv = (changes: Partial<{ rawConfig: string; extraArgs: string }>) => {
    updateConfig((prev) => ({
      ...prev,
      engineAdvanced: { ...prev.engineAdvanced, [engine]: { ...prev.engineAdvanced[engine], ...changes } },
    }))
  }
  const restoreDefaults = () => {
    updateConfig((prev) => ({
      ...prev,
      engineSettings: { ...prev.engineSettings, [engine]: structuredClone(DEFAULT_APP_CONFIG.engineSettings[engine]) },
      engineAdvanced: { ...prev.engineAdvanced, [engine]: structuredClone(DEFAULT_APP_CONFIG.engineAdvanced[engine]) },
    }))
    toast(`${label} 引擎配置已恢复默认`, 'success')
  }
  const openConfigDir = () => {
    const dir = `${config.componentRoot.replace(/[\\/]+$/, '')}/config/${engine}`
    void bridge.app
      .openPath(dir)
      .then(() => toast(`已打开配置目录：${dir}`, 'info'))
      .catch(() => toast(`无法打开配置目录：${dir}`, 'error'))
  }
  const syncTrackers = () => {
    if (isTauri()) {
      if (trackerSyncing) return
      setTrackerSyncing(true)
      void bridge.downloader
        .syncTrackers()
        .then((result) => {
          patchEngine({ loadedTrackerCount: result.count })
          if (result.count > 0) {
            const failed = result.errors.length > 0 ? `（${result.errors.length} 个订阅源失败）` : ''
            toast(`Tracker 同步完成：已加载 ${result.count} 个 Tracker${failed}`, 'success')
          } else if (result.errors.length > 0) {
            toast(`Tracker 同步失败：${result.errors[0]}`, 'error')
          } else {
            toast('请先填写至少一个 Tracker 订阅 URL', 'warning')
          }
        })
        .catch((err: unknown) => toast(`Tracker 同步失败：${err instanceof Error ? err.message : String(err)}`, 'error'))
        .finally(() => setTrackerSyncing(false))
      return
    }
    const subscriptions = config.engineSettings.aria2c.trackerSubscriptions.filter((s) => s.trim().length > 0)
    const count = subscriptions.length === 0 ? 0 : Math.max(12, subscriptions.length * 93)
    patchEngine({ loadedTrackerCount: count })
    toast(count > 0 ? `Tracker 同步完成：已加载 ${count} 个 Tracker` : '请先填写至少一个 Tracker 订阅 URL', count > 0 ? 'success' : 'warning')
  }
  const resetAdminPassword = () => {
    if (!adminPassword.trim()) {
      toast('请先输入新的管理员密码', 'warning')
      return
    }
    patchEngine({ adminPasswordInitialized: true })
    setAdminPassword('')
    toast('OpenList 管理员密码已重置（仅本次配置状态，不保存明文）', 'success')
  }

  const mihomo = config.engineSettings.mihomo
  const aria2 = config.engineSettings.aria2c
  const openlist = config.engineSettings.openlist
  const ytdlp = config.engineSettings.ytdlp
  const ncm = config.engineSettings.ncmdump
  const formatCfg = config.engineSettings[engine === 'pandoc' ? 'pandoc' : 'ffmpeg']

  return (
    <Drawer
      open
      onClose={closeEngineSettings}
      title={`${label} · 引擎设置`}
      subtitle="组件管理与业务页共用同一套配置 · 修改即时写入 AppConfig（config.json / Web 回退 localStorage）"
      width={760}
      testId="engine-settings-drawer"
      footer={
        <>
          <span className="mr-auto self-center text-[12px] text-muted-soft">已自动保存到 AppConfig</span>
          <Button variant="secondary" onClick={closeEngineSettings}>
            完成
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-md bg-surface-card text-ink">
            <SlidersHorizontal className="h-4 w-4" strokeWidth={1.8} />
          </span>
          <div>
            <div className="type-title-sm text-ink">统一引擎设置</div>
            <div className="text-[12px] text-muted">切换组件不会丢失草稿，所有字段实时持久化</div>
          </div>
        </div>
        <label className="flex items-center gap-2 text-[12px] text-muted">
          当前组件
          <Select
            value={engine}
            data-testid="engine-drawer-engine-select"
            className="h-9 w-[150px] text-[13px]"
            onChange={(e) => openEngineSettings(e.target.value as EngineId, tab)}
          >
            {ENGINE_IDS.map((id) => (
              <option key={id} value={id}>
                {ENGINE_LABELS[id]}
              </option>
            ))}
          </Select>
        </label>
      </div>

      <div className="mt-4 border-b border-hairline-soft pb-2">
        <Tabs
          items={[
            { id: 'basic', label: '常用图形化设置' },
            { id: 'advanced', label: '高级与原始配置' },
          ]}
          value={tab}
          onChange={(id) => setEngineDrawerTab(id as 'basic' | 'advanced')}
        />
      </div>

      {tab === 'basic' && (
        <div className="mt-4 space-y-4" data-testid="engine-basic-panel">
          {engine === 'mihomo' && (
            <>
              <SettingCard title="端口与外部控制" description="mihomo 监听端口与 RESTful 控制接口；端口冲突时按设置自动顺延。">
                <div className="grid grid-cols-2 gap-4">
                  <Field label="混合端口 (mixed-port)" htmlFor="mihomo-mixedPort">
                    <Input id="mihomo-mixedPort" data-testid="mihomo-mixedPort" type="number" value={mihomo.mixedPort} onChange={(e) => patchEngine({ mixedPort: Number(e.target.value) || 0 })} />
                  </Field>
                  <Field label="HTTP 端口" htmlFor="mihomo-httpPort">
                    <Input id="mihomo-httpPort" data-testid="mihomo-httpPort" type="number" value={mihomo.httpPort} onChange={(e) => patchEngine({ httpPort: Number(e.target.value) || 0 })} />
                  </Field>
                  <Field label="SOCKS 端口" htmlFor="mihomo-socksPort">
                    <Input id="mihomo-socksPort" data-testid="mihomo-socksPort" type="number" value={mihomo.socksPort} onChange={(e) => patchEngine({ socksPort: Number(e.target.value) || 0 })} />
                  </Field>
                  <Field label="外部控制端口" htmlFor="mihomo-externalControllerPort">
                    <Input id="mihomo-externalControllerPort" data-testid="mihomo-externalControllerPort" type="number" value={mihomo.externalControllerPort} onChange={(e) => patchEngine({ externalControllerPort: Number(e.target.value) || 0 })} />
                  </Field>
                  <Field label="外部控制 Secret" htmlFor="mihomo-secret" className="col-span-2">
                    <Input id="mihomo-secret" data-testid="mihomo-secret" type="password" value={mihomo.secret} onChange={(e) => patchEngine({ secret: e.target.value })} placeholder="留空则不启用外部控制鉴权" />
                  </Field>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 border-t border-hairline-soft pt-3">
                  <SwitchSetting label="允许局域网连接" description="allow-lan：允许同网段设备接入代理端口" checked={mihomo.allowLan} onChange={(v) => patchEngine({ allowLan: v })} testId="mihomo-allowLan" />
                  <SwitchSetting label="IPv6" description="为域名解析返回 AAAA 记录" checked={mihomo.ipv6} onChange={(v) => patchEngine({ ipv6: v })} testId="mihomo-ipv6" />
                </div>
              </SettingCard>
              <SettingCard title="DNS 与 TUN" description="DNS 模式与 TUN 协议栈（system / gvisor / mixed）。">
                <div className="grid grid-cols-2 gap-4">
                  <Field label="DNS 模式" htmlFor="mihomo-dnsMode">
                    <Select id="mihomo-dnsMode" data-testid="mihomo-dnsMode" value={mihomo.dnsMode} onChange={(e) => patchEngine({ dnsMode: e.target.value })}>
                      <option value="fake-ip">fake-ip（推荐）</option>
                      <option value="redir-host">redir-host（兼容）</option>
                    </Select>
                  </Field>
                  <Field label="TUN 协议栈" htmlFor="mihomo-tunStack">
                    <Select id="mihomo-tunStack" data-testid="mihomo-tunStack" value={mihomo.tunStack} onChange={(e) => patchEngine({ tunStack: e.target.value })}>
                      <option value="system">system</option>
                      <option value="gvisor">gvisor</option>
                      <option value="mixed">mixed</option>
                    </Select>
                  </Field>
                  <Field label="GeoIP 更新源" htmlFor="mihomo-geoipUrl" className="col-span-2">
                    <Input id="mihomo-geoipUrl" data-testid="mihomo-geoipUrl" value={mihomo.geoipUrl} onChange={(e) => patchEngine({ geoipUrl: e.target.value })} />
                  </Field>
                  <Field label="GeoSite 更新源" htmlFor="mihomo-geositeUrl" className="col-span-2">
                    <Input id="mihomo-geositeUrl" data-testid="mihomo-geositeUrl" value={mihomo.geositeUrl} onChange={(e) => patchEngine({ geositeUrl: e.target.value })} />
                  </Field>
                </div>
              </SettingCard>
            </>
          )}

          {engine === 'aria2c' && (
            <>
              <SettingCard title="运行模式 · 内置托管 / 外部 RPC" description="可直接复用本机已有的 Aria2 或 Motrix 后台，无需重复启动内核。">
                <div className="grid grid-cols-2 gap-4">
                  <Field label="运行模式" htmlFor="aria2-mode">
                    <Select id="aria2-mode" data-testid="aria2-mode" value={aria2.mode} onChange={(e) => patchEngine({ mode: e.target.value })}>
                      <option value="managed">内置托管 Aria2</option>
                      <option value="external">连接本机外部 Aria2 / Motrix RPC</option>
                    </Select>
                  </Field>
                  <Field label="端口冲突自动检测与顺延" htmlFor="aria2-portConflictPolicy">
                    <Select id="aria2-portConflictPolicy" data-testid="aria2-portConflictPolicy" value={aria2.portConflictPolicy} onChange={(e) => patchEngine({ portConflictPolicy: e.target.value })}>
                      <option value="auto-shift">自动检测并顺延到下一可用端口</option>
                      <option value="prompt">检测到后提示我处理</option>
                      <option value="fail">直接报错停止</option>
                    </Select>
                  </Field>
                  <Field label="RPC 地址" htmlFor="aria2-rpcUrl">
                    <Input id="aria2-rpcUrl" data-testid="aria2-rpcUrl" value={aria2.rpcUrl} onChange={(e) => patchEngine({ rpcUrl: e.target.value })} />
                  </Field>
                  <Field label="RPC 端口" htmlFor="aria2-rpcPort">
                    <Input id="aria2-rpcPort" data-testid="aria2-rpcPort" type="number" value={aria2.rpcPort} onChange={(e) => patchEngine({ rpcPort: Number(e.target.value) || 0 })} />
                  </Field>
                  <Field label="RPC 密钥" htmlFor="aria2-rpcSecret" className="col-span-2">
                    <Input id="aria2-rpcSecret" data-testid="aria2-rpcSecret" type="password" value={aria2.rpcSecret} onChange={(e) => patchEngine({ rpcSecret: e.target.value })} placeholder="外部 Motrix RPC secret（可留空）" />
                  </Field>
                </div>
              </SettingCard>

              <SettingCard title="下载与限速" description="对应 Motrix 核心选项：并发、分片、全局上下行限速与 UA。">
                <div className="grid grid-cols-2 gap-4">
                  <Field label="默认下载目录" htmlFor="aria2-downloadDir" className="col-span-2">
                    <div className="flex gap-2">
                      <Input id="aria2-downloadDir" data-testid="aria2-downloadDir" value={config.moduleDirs.aria2Download} onChange={(e) => patchDirs({ aria2Download: e.target.value })} />
                      <Button variant="secondary" size="md" className="shrink-0 px-3" onClick={() => toast('已打开默认下载目录（演示）', 'info')}>
                        <FolderOpen className="h-4 w-4" /> 打开
                      </Button>
                    </div>
                  </Field>
                  <Field label="最大同时下载数" htmlFor="aria2-maxConcurrentDownloads">
                    <Input id="aria2-maxConcurrentDownloads" data-testid="aria2-maxConcurrentDownloads" type="number" min={1} max={64} value={aria2.maxConcurrentDownloads} onChange={(e) => patchEngine({ maxConcurrentDownloads: Number(e.target.value) || 0 })} />
                  </Field>
                  <Field label="单任务分片数" htmlFor="aria2-split">
                    <Input id="aria2-split" data-testid="aria2-split" type="number" min={1} max={64} value={aria2.split} onChange={(e) => patchEngine({ split: Number(e.target.value) || 0 })} />
                  </Field>
                  <Field label="单任务最大连接数" htmlFor="aria2-maxConnections">
                    <Input id="aria2-maxConnections" data-testid="aria2-maxConnections" type="number" min={1} max={128} value={aria2.maxConnections} onChange={(e) => patchEngine({ maxConnections: Number(e.target.value) || 0 })} />
                  </Field>
                  <Field label="全局下载限速（KB/s，0 为不限）" htmlFor="aria2-globalDownloadLimitKbps">
                    <Input id="aria2-globalDownloadLimitKbps" data-testid="aria2-globalDownloadLimitKbps" type="number" min={0} value={aria2.globalDownloadLimitKbps} onChange={(e) => patchEngine({ globalDownloadLimitKbps: Number(e.target.value) || 0 })} />
                  </Field>
                  <Field label="全局上传限速（KB/s，0 为不限）" htmlFor="aria2-globalUploadLimitKbps">
                    <Input id="aria2-globalUploadLimitKbps" data-testid="aria2-globalUploadLimitKbps" type="number" min={0} value={aria2.globalUploadLimitKbps} onChange={(e) => patchEngine({ globalUploadLimitKbps: Number(e.target.value) || 0 })} />
                  </Field>
                  <Field label="自定义 User-Agent" htmlFor="aria2-userAgent" className="col-span-2">
                    <Input id="aria2-userAgent" data-testid="aria2-userAgent" value={aria2.userAgent} onChange={(e) => patchEngine({ userAgent: e.target.value })} />
                  </Field>
                </div>
              </SettingCard>

              <SettingCard title="BT Tracker 自动订阅" description="支持多个公开 Tracker 订阅 URL，一行一个；同步后展示当前已加载数量。">
                <Textarea
                  aria-label="BT Tracker 自动订阅源"
                  data-testid="aria2-trackerSubscriptions"
                  value={aria2.trackerSubscriptions.join('\n')}
                  onChange={(e) => patchEngine({ trackerSubscriptions: e.target.value.split(/\r?\n/), loadedTrackerCount: 0 })}
                  className="min-h-[82px] font-mono text-[12px]"
                  placeholder="https://raw.githubusercontent.com/.../trackers_best.txt"
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] text-muted" data-testid="aria2-tracker-count">
                    当前已加载 <span className="ut-tnum font-medium text-ink">{aria2.loadedTrackerCount}</span> 个 Tracker
                  </span>
                  <Button variant="secondary" size="sm" data-testid="aria2-sync-trackers" onClick={syncTrackers} disabled={trackerSyncing}>
                    {trackerSyncing ? '同步中…' : '一键同步 Tracker'}
                  </Button>
                </div>
              </SettingCard>
            </>
          )}

          {engine === 'openlist' && (
            <SettingCard title="OpenList 服务" description="网盘挂载与 WebDAV 入口。">
              <div className="grid grid-cols-2 gap-4">
                <Field label="监听端口" htmlFor="openlist-listenPort">
                  <Input id="openlist-listenPort" data-testid="openlist-listenPort" type="number" value={openlist.listenPort} onChange={(e) => patchEngine({ listenPort: Number(e.target.value) || 0 })} />
                </Field>
                <Field label="WebDAV 路径前缀" htmlFor="openlist-webdavPath">
                  <Input id="openlist-webdavPath" data-testid="openlist-webdavPath" value={openlist.webdavPath} onChange={(e) => patchEngine({ webdavPath: e.target.value })} placeholder="/dav" />
                </Field>
                <Field label="数据目录" htmlFor="openlist-dataDir" className="col-span-2">
                  <div className="flex gap-2">
                    <Input id="openlist-dataDir" data-testid="openlist-dataDir" value={config.moduleDirs.openlistData} onChange={(e) => patchDirs({ openlistData: e.target.value })} />
                    <Button variant="secondary" size="md" className="shrink-0 px-3" onClick={() => toast('已打开 OpenList 数据目录（演示）', 'info')}>
                      <FolderOpen className="h-4 w-4" /> 打开
                    </Button>
                  </div>
                </Field>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 border-t border-hairline-soft pt-3">
                <SwitchSetting label="允许局域网访问" description="绑定 0.0.0.0，允许同网段访问" checked={openlist.allowLan} onChange={(v) => patchEngine({ allowLan: v })} testId="openlist-allowLan" />
                <SwitchSetting label="WebDAV 开关" description="开启 WebDAV 服务" checked={openlist.webdavEnabled} onChange={(v) => patchEngine({ webdavEnabled: v })} testId="openlist-webdavEnabled" />
              </div>
              <div className="mt-3 border-t border-hairline-soft pt-3">
                <Field label="管理员密码初始化 / 重置" htmlFor="openlist-adminPassword" hint="密码不回显、不写入 AppConfig；仅记录已初始化状态。">
                  <div className="flex items-center gap-2">
                    <Input id="openlist-adminPassword" data-testid="openlist-adminPassword" type="password" value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} placeholder="输入新的管理员密码" />
                    <Button variant="secondary" size="md" className="shrink-0" data-testid="openlist-reset-password" onClick={resetAdminPassword}>
                      初始化 / 重置
                    </Button>
                    {openlist.adminPasswordInitialized && <Badge tone="success" dot>已初始化</Badge>}
                  </div>
                </Field>
              </div>
            </SettingCard>
          )}

          {engine === 'ytdlp' && (
            <>
              <SettingCard title="保存与命名" description="下载文件落盘位置与命名规则。">
                <div className="grid grid-cols-2 gap-4">
                  <Field label="保存目录" htmlFor="ytdlp-outputDir" className="col-span-2">
                    <div className="flex gap-2">
                      <Input id="ytdlp-outputDir" data-testid="ytdlp-outputDir" value={config.moduleDirs.ytdlpDownload} onChange={(e) => patchDirs({ ytdlpDownload: e.target.value })} />
                      <Button variant="secondary" size="md" className="shrink-0 px-3" onClick={() => toast('已打开视频保存目录（演示）', 'info')}>
                        <FolderOpen className="h-4 w-4" /> 打开
                      </Button>
                    </div>
                  </Field>
                  <Field label="文件命名模板" htmlFor="ytdlp-filenameTemplate" className="col-span-2" hint="支持 yt-dlp 模板变量，例如 %(title)s.%(ext)s">
                    <Input id="ytdlp-filenameTemplate" data-testid="ytdlp-filenameTemplate" value={ytdlp.filenameTemplate} onChange={(e) => patchEngine({ filenameTemplate: e.target.value })} />
                  </Field>
                  <Field label="代理策略" htmlFor="ytdlp-proxyMode">
                    <Select id="ytdlp-proxyMode" data-testid="ytdlp-proxyMode" value={ytdlp.proxyMode} onChange={(e) => patchEngine({ proxyMode: e.target.value })}>
                      <option value="mihomo">跟随 Mihomo</option>
                      <option value="system">系统代理</option>
                      <option value="none">直连</option>
                    </Select>
                  </Field>
                  <Field label="Cookie 模式" htmlFor="ytdlp-cookieMode" hint="自动：公开站点空 Cookie，抖音/小红书/微博等按域名自动使用 Cookie。">
                    <Select id="ytdlp-cookieMode" data-testid="ytdlp-cookieMode" value={ytdlp.cookieMode} onChange={(e) => patchEngine({ cookieMode: e.target.value })}>
                      <option value="auto">自动（按站点智能选择）</option>
                      <option value="none">不使用 Cookie</option>
                      <option value="edge">Edge Cookie</option>
                      <option value="chrome">Chrome Cookie</option>
                      <option value="cookies_file">cookies.txt 文件</option>
                    </Select>
                  </Field>
                  <Field label="默认浏览器（自动模式）" htmlFor="ytdlp-cookieDefaultBrowser" hint="仅自动模式下命中需要 Cookie 的域名时使用。">
                    <Select id="ytdlp-cookieDefaultBrowser" data-testid="ytdlp-cookieDefaultBrowser" value={ytdlp.cookieDefaultBrowser} onChange={(e) => patchEngine({ cookieDefaultBrowser: e.target.value })}>
                      <option value="edge">Edge</option>
                      <option value="chrome">Chrome</option>
                    </Select>
                  </Field>
                  <Field label="旧版浏览器 Cookies 读取（兼容）" htmlFor="ytdlp-cookiesFromBrowser" hint="历史字段：新配置请优先使用上方的 Cookie 模式。">
                    <Select id="ytdlp-cookiesFromBrowser" data-testid="ytdlp-cookiesFromBrowser" value={ytdlp.cookiesFromBrowser} onChange={(e) => patchEngine({ cookiesFromBrowser: e.target.value })}>
                      <option value="chrome">Chrome</option>
                      <option value="edge">Edge</option>
                      <option value="firefox">Firefox</option>
                      <option value="none">不使用</option>
                    </Select>
                  </Field>
                  <Field label="本地 cookies.txt（推荐）" htmlFor="ytdlp-cookiesFile" className="col-span-2" hint="Chromium 系浏览器运行时会锁 cookie 数据库；导出 cookies.txt 后在这里导入最稳。">
                    <div className="flex gap-2">
                      <Input id="ytdlp-cookiesFile" data-testid="ytdlp-cookiesFile" value={ytdlp.cookiesFile ?? ''} onChange={(e) => patchEngine({ cookiesFile: e.target.value })} placeholder="D:\\cookies\\youtube.txt" />
                      <Button
                        variant="secondary"
                        size="md"
                        className="shrink-0 px-3"
                        onClick={() => {
                          void bridge.app
                            .pickFiles({ multiple: false, title: '选择 cookies.txt', filters: [{ name: 'Cookies', extensions: ['txt'] }] })
                            .then((paths) => {
                              if (paths[0]) patchEngine({ cookiesFile: paths[0] })
                            })
                            .catch((err: unknown) => toast(`选择 cookies.txt 失败：${String(err)}`, 'error'))
                        }}
                      >
                        <FolderOpen className="h-4 w-4" /> 选择
                      </Button>
                    </div>
                  </Field>
                  <Field label="需要 Cookie 的域名" htmlFor="ytdlp-cookieDomains" className="col-span-2" hint="每行或逗号分隔；支持子域匹配。默认 douyin.com / xiaohongshu.com / weibo.com。">
                    <Textarea
                      id="ytdlp-cookieDomains"
                      data-testid="ytdlp-cookieDomains"
                      rows={3}
                      value={cookieDomainsDraft ?? ytdlp.cookieDomains.join('\n')}
                      onChange={(e) => {
                        const text = e.target.value
                        setCookieDomainsDraft(text)
                        patchEngine({ cookieDomains: parseCookieDomainList(text) })
                      }}
                      onBlur={() => setCookieDomainsDraft(null)}
                      placeholder={'douyin.com\nxiaohongshu.com\nweibo.com'}
                    />
                  </Field>
                  <Field label="默认封装格式" htmlFor="ytdlp-format">
                    <Select id="ytdlp-format" data-testid="ytdlp-format" value={ytdlp.format} onChange={(e) => patchEngine({ format: e.target.value })}>
                      <option value="mp4">MP4</option>
                      <option value="mkv">MKV</option>
                      <option value="webm">WebM</option>
                      <option value="best">最佳原始封装</option>
                    </Select>
                  </Field>
                </div>
              </SettingCard>
              <SettingCard title="自动嵌入" description="下载完成时自动后处理。">
                <div className="grid grid-cols-3 gap-3">
                  <SwitchSetting label="自动嵌入字幕" checked={ytdlp.embedSubs} onChange={(v) => patchEngine({ embedSubs: v })} testId="ytdlp-embedSubs" />
                  <SwitchSetting label="自动嵌入封面" checked={ytdlp.embedThumbnail} onChange={(v) => patchEngine({ embedThumbnail: v })} testId="ytdlp-embedThumbnail" />
                  <SwitchSetting label="自动嵌入元数据" checked={ytdlp.embedMetadata} onChange={(v) => patchEngine({ embedMetadata: v })} testId="ytdlp-embedMetadata" />
                </div>
              </SettingCard>
            </>
          )}

          {engine === 'ncmdump' && (
            <SettingCard title="ncmdump 输出策略" description="把加密的 .ncm 音乐还原为通用音频格式。">
              <div className="space-y-3">
                <Field label="输出目录" htmlFor="ncmdump-outputDir" hint="解锁后的 FLAC / MP3 一律写入此目录，不存在会自动创建。">
                  <div className="flex gap-2">
                    <Input id="ncmdump-outputDir" data-testid="ncmdump-outputDir" value={config.moduleDirs.ncmOutput} onChange={(e) => patchDirs({ ncmOutput: e.target.value })} />
                    <Button
                      variant="secondary"
                      size="md"
                      className="shrink-0 px-3"
                      onClick={() => {
                        void bridge.app.pickDirectory(config.moduleDirs.ncmOutput).then((dir) => {
                          if (dir) patchDirs({ ncmOutput: dir })
                        })
                      }}
                    >
                      <FolderOpen className="h-4 w-4" /> 选择
                    </Button>
                  </div>
                </Field>
                <div className="grid grid-cols-2 gap-4 border-t border-hairline-soft pt-3">
                  <Field label="同名文件策略" htmlFor="ncmdump-conflictPolicy">
                    <Select id="ncmdump-conflictPolicy" data-testid="ncmdump-conflictPolicy" value={ncm.conflictPolicy} onChange={(e) => patchEngine({ conflictPolicy: e.target.value })}>
                      <option value="skip">跳过</option>
                      <option value="overwrite">覆盖</option>
                      <option value="rename">重命名</option>
                    </Select>
                  </Field>
                  <Field label="并发线程数" htmlFor="ncmdump-threads">
                    <Input id="ncmdump-threads" data-testid="ncmdump-threads" type="number" min={1} max={32} value={ncm.threads} onChange={(e) => patchEngine({ threads: Number(e.target.value) || 1 })} />
                  </Field>
                </div>
                <div className="grid grid-cols-2 gap-3 border-t border-hairline-soft pt-3">
                  <SwitchSetting label="保留元数据" checked={ncm.keepMetadata} onChange={(v) => patchEngine({ keepMetadata: v })} testId="ncmdump-keepMetadata" />
                  <SwitchSetting label="保留专辑封面" checked={ncm.keepCover} onChange={(v) => patchEngine({ keepCover: v })} testId="ncmdump-keepCover" />
                </div>
              </div>
            </SettingCard>
          )}

          {(engine === 'ffmpeg' || engine === 'pandoc') && (
            <SettingCard title={`${label} 转换偏好`} description="硬件加速偏好 / 线程上限 / 预设质量档位（FFmpeg 与 Pandoc 共用同构配置）。">
              <div className="grid grid-cols-3 gap-4">
                <Field label="硬件加速偏好" htmlFor={`${engine}-hardwareAcceleration`}>
                  <Select id={`${engine}-hardwareAcceleration`} data-testid={`${engine}-hardwareAcceleration`} value={formatCfg.hardwareAcceleration} onChange={(e) => patchEngine({ hardwareAcceleration: e.target.value })}>
                    <option value="auto">自动</option>
                    <option value="none">无</option>
                    <option value="nvenc">NVENC</option>
                    <option value="qsv">QSV</option>
                    <option value="amf">AMF</option>
                  </Select>
                </Field>
                <Field label="线程上限（0 = 自动）" htmlFor={`${engine}-threadLimit`}>
                  <Input id={`${engine}-threadLimit`} data-testid={`${engine}-threadLimit`} type="number" min={0} value={formatCfg.threadLimit} onChange={(e) => patchEngine({ threadLimit: Number(e.target.value) || 0 })} />
                </Field>
                <Field label="预设质量档位" htmlFor={`${engine}-qualityPreset`}>
                  <Select id={`${engine}-qualityPreset`} data-testid={`${engine}-qualityPreset`} value={formatCfg.qualityPreset} onChange={(e) => patchEngine({ qualityPreset: e.target.value })}>
                    <option value="high">高质量</option>
                    <option value="balanced">均衡</option>
                    <option value="fast">快速</option>
                  </Select>
                </Field>
              </div>
              {engine === 'ffmpeg' && (
                <Field label="格式转换输出目录" htmlFor="converter-outputDir" className="mt-4 border-t border-hairline-soft pt-3">
                  <div className="flex gap-2">
                    <Input id="converter-outputDir" data-testid="converter-outputDir" value={config.moduleDirs.converterOutput} onChange={(e) => patchDirs({ converterOutput: e.target.value })} />
                    <Button variant="secondary" size="md" className="shrink-0 px-3" onClick={() => toast('已打开格式转换输出目录（演示）', 'info')}>
                      <FolderOpen className="h-4 w-4" /> 打开
                    </Button>
                  </div>
                </Field>
              )}
            </SettingCard>
          )}
        </div>
      )}

      {tab === 'advanced' && (
        <div className="mt-4 space-y-4" data-testid="engine-advanced-panel">
          <div className="flex items-start gap-2 rounded-md border border-hairline-soft bg-surface-soft px-3 py-2.5 text-[12px] leading-[1.6] text-muted">
            <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent-amber" aria-hidden />
            <span>
              <span className="font-medium text-ink">高级与原始配置</span>：直接编辑底层原生配置片段和自定义附加启动参数。格式不合法时 Phase 2 的启动前校验会拒绝启动，不影响其他引擎。
            </span>
          </div>
          <TerminalWindow
            title={`${RAW_FILES[engine]} · 原生配置片段`}
            status={<Badge tone="outline" className="text-[11px]">code-window-card</Badge>}
          >
            <textarea
              aria-label="原生配置片段"
              data-testid="engine-raw-config"
              value={adv.rawConfig}
              onChange={(e) => patchAdv({ rawConfig: e.target.value })}
              spellCheck={false}
              className="min-h-[220px] w-full resize-y border-0 bg-transparent font-mono text-[13px] leading-[1.65] text-on-dark outline-none placeholder:text-on-dark-soft"
            />
          </TerminalWindow>
          <Field label="自定义附加启动参数（Extra CLI Args）" htmlFor="engine-extra-args" hint="按命令行词法拆分为参数数组，不经过 shell；禁止管道、重定向与 & 拼接。">
            <Input
              id="engine-extra-args"
              data-testid="engine-extra-args"
              value={adv.extraArgs}
              onChange={(e) => patchAdv({ extraArgs: e.target.value })}
              placeholder="例如 --disable-ipv6 --log-level=warning"
              className="font-mono text-[13px]"
            />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline-soft pt-4">
            <div className="text-[12px] text-muted-soft">
              配置目录：<span className="font-mono text-ink">{config.componentRoot.replace(/[\\/]+$/, '')}/config/{engine}</span>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" data-testid="engine-open-config-dir" onClick={openConfigDir}>
                <FolderOpen className="h-3.5 w-3.5" /> 打开配置目录
              </Button>
              <Button variant="secondary" size="sm" data-testid="engine-restore-default" onClick={restoreDefaults}>
                <RotateCcw className="h-3.5 w-3.5" /> 恢复默认
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className={cn('mt-4 text-[12px] text-muted-soft')}>
        提示：图形化字段与原始配置都会进入 AppConfig；敏感字段（Secret / RPC 密钥）仅存本机 config.json，不写入日志。
      </div>
    </Drawer>
  )
}
