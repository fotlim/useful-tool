import { useState, type ComponentType, type ReactNode } from 'react'
import {
  ArrowRight,
  Check,
  ClipboardList,
  Download,
  Eye,
  FolderOpen,
  Globe2,
  Keyboard,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sun,
  Upload,
  Wifi,
} from 'lucide-react'
import { Badge, Button, Card, IconTile, Input, Kbd, PageHeader, SectionHeading, Switch, cn } from '../../components/ui'
import { PathField } from '../../components/PathField'
import { DEFAULT_GREETING, useApp, type ThemeSetting } from '../../lib/app-context'
import { ZOOM_LEVELS, type PluginTrustMode } from '../../lib/app-config'
import { SpikeMark } from '../../components/AppShell'

const DEFAULT_DATA_DIR = 'D:\\UsefulTool\\data'

const THEME_OPTIONS: Array<{
  id: ThemeSetting
  label: string
  description: string
  icon: ComponentType<{ className?: string; strokeWidth?: number }>
}> = [
  { id: 'light', label: '浅色', description: '奶油画布，日间默认', icon: Sun },
  { id: 'dark', label: '深色', description: '深色表面，夜间更护眼', icon: Moon },
  { id: 'system', label: '跟随系统', description: '随 Windows 设置自动切换', icon: Monitor },
]

const PLUGIN_TRUST_OPTIONS: Array<{
  id: PluginTrustMode
  label: string
  summary: string
  description: string
  policy: string
}> = [
  {
    id: 'permissive',
    label: '个人宽松模式',
    summary: '个人自用',
    description:
      '所有通过格式与权限白名单校验的插件一视同仁，本地插件也可以使用 capabilityScope native / nativeBindings。适合个人自用、信任本机插件。',
    policy: 'PermissivePersonalPolicy',
  },
  {
    id: 'strict',
    label: '严格隔离模式',
    summary: '公开分享',
    description:
      '仅 builtin / 预装插件可使用 capabilityScope native / nativeBindings；外部 local 插件申请 native / nativeBindings 会被拦截并标记为策略错误。适合公开分享、安装未知插件。',
    policy: 'StrictSandboxPolicy',
  },
]

const SHORTCUTS = [
  { id: 'main-window', action: '呼出 / 隐藏主窗口', hint: '任意窗口下可用', keys: ['Ctrl', 'Alt', 'P'] },
  { id: 'free-memory', action: '一键释放内存', hint: '快速清理工作集', keys: ['Ctrl', 'Shift', 'M'] },
  { id: 'clipboard', action: '打开剪贴板历史', hint: '打开历史面板', keys: ['Ctrl', 'Alt', 'V'] },
  { id: 'toggle-proxy', action: '切换系统代理', hint: '规则 / 直连 快速切换', keys: ['Ctrl', 'Alt', 'X'] },
]

const TRAY_ITEM_CLASS =
  'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left text-[13px] text-on-dark transition-colors hover:bg-surface-dark-elevated'

function ThemePreview({ id }: { id: ThemeSetting }) {
  if (id === 'system') {
    return (
      <div
        className="relative h-[76px] overflow-hidden rounded-md border border-hairline"
        style={{ background: 'linear-gradient(90deg, var(--ut-canvas) 0 50%, var(--ut-surface-dark) 50% 100%)' }}
        aria-hidden
      >
        <div className="absolute inset-x-4 top-3 flex items-center gap-2">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--ut-primary)' }} />
          <span className="h-1.5 w-16 rounded-full" style={{ backgroundColor: 'var(--ut-muted-soft)', opacity: 0.45 }} />
        </div>
        <div className="absolute inset-x-4 bottom-3 top-7 flex gap-1.5">
          <span className="w-16 rounded-sm" style={{ backgroundColor: 'var(--ut-surface-card)' }} />
          <span className="flex-1 rounded-sm" style={{ backgroundColor: 'var(--ut-surface-dark-elevated)' }} />
        </div>
      </div>
    )
  }
  const dark = id === 'dark'
  return (
    <div
      className="relative h-[76px] overflow-hidden rounded-md border border-hairline"
      style={{ backgroundColor: dark ? 'var(--ut-surface-dark)' : 'var(--ut-canvas)' }}
      aria-hidden
    >
      <div className="absolute inset-x-4 top-3 flex items-center gap-2">
        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: 'var(--ut-primary)' }} />
        <span className="h-1.5 w-16 rounded-full" style={{ backgroundColor: dark ? 'var(--ut-on-dark-soft)' : 'var(--ut-muted-soft)' }} />
        <span className="ml-auto h-1.5 w-8 rounded-full" style={{ backgroundColor: dark ? 'var(--ut-surface-dark-elevated)' : 'var(--ut-surface-card)' }} />
      </div>
      <div className="absolute inset-x-4 bottom-3 top-7 flex gap-1.5">
        <span className="w-16 rounded-sm" style={{ backgroundColor: dark ? 'var(--ut-surface-dark-elevated)' : 'var(--ut-surface-card)' }} />
        <span
          className="flex-1 rounded-sm"
          style={{ backgroundColor: dark ? 'var(--ut-surface-dark-elevated)' : 'var(--ut-surface-card)' }}
        />
      </div>
    </div>
  )
}

function Panel({
  title,
  description,
  action,
  className,
  bodyClassName,
  children,
}: {
  title: string
  description?: string
  action?: ReactNode
  className?: string
  bodyClassName?: string
  children: ReactNode
}) {
  return (
    <section className={className}>
      <SectionHeading title={title} description={description} action={action} />
      <Card className={bodyClassName ?? 'p-5'}>{children}</Card>
    </section>
  )
}

function ToggleRow({
  title,
  description,
  checked,
  onChange,
  badge,
}: {
  title: string
  description: string
  checked: boolean
  onChange: (value: boolean) => void
  badge?: ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3.5 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
          {title}
          {badge}
        </div>
        <p className="mt-0.5 text-[12px] leading-[1.5] text-muted">{description}</p>
      </div>
      <Switch checked={checked} onChange={onChange} label={title} />
    </div>
  )
}

export function Settings() {
  const { theme, resolvedTheme, setTheme, greeting, setGreeting, toast, navigate, config, updateConfig, setZoomPercent } = useApp()
  const [trayOpen, setTrayOpen] = useState(true)
  const [trayProxy, setTrayProxy] = useState(true)
  const [dataDir, setDataDir] = useState(DEFAULT_DATA_DIR)

  const pickTheme = (next: ThemeSetting) => {
    if (next === theme) return
    setTheme(next)
    const label = THEME_OPTIONS.find((o) => o.id === next)?.label ?? next
    toast(`已切换为「${label}」主题`, 'success')
  }

  const setPluginTrustMode = (mode: PluginTrustMode) => {
    if (config.pluginTrustMode === mode) return
    updateConfig((prev) => ({ ...prev, pluginTrustMode: mode }))
    toast(`已切换为「${mode === 'strict' ? '严格隔离模式' : '个人宽松模式'}」`, 'success')
  }

  const toggleStrictIsolation = (strict: boolean) => {
    setPluginTrustMode(strict ? 'strict' : 'permissive')
  }

  const resetDefaults = () => {
    setTheme('light')
    setGreeting(DEFAULT_GREETING)
    updateConfig((prev) => ({
      ...prev,
      zoomPercent: 100,
      componentRoot: 'bin',
      componentPaths: {},
      silentAutostart: true,
      closeToTray: true,
      trayIcon: true,
      portableMode: false,
      pluginTrustMode: 'permissive',
    }))
    setTrayOpen(true)
    setTrayProxy(true)
    setDataDir(DEFAULT_DATA_DIR)
    toast('已恢复默认设置（主题：浅色）', 'success')
  }

  const toggleTrayProxy = (value: boolean) => {
    setTrayProxy(value)
    toast(value ? '系统代理：已开启' : '系统代理：已关闭', 'info')
  }

  return (
    <>
      <PageHeader
        eyebrow="底座与设置 · SETTINGS"
        title="全局设置"
        description="外观、托盘、快捷键与数据存放位置。所有设置只保存在本机，修改立即生效。"
        actions={
          <Button variant="secondary" onClick={resetDefaults} data-testid="settings-reset">
            <RotateCcw className="h-4 w-4" />
            恢复默认设置
          </Button>
        }
      />

      <Card className="mb-5 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-4 w-4 shrink-0 text-accent-teal" strokeWidth={1.8} />
          <p className="text-[13px] text-body">
            所有设置保存在本机 <span className="font-mono text-[12px] text-ink">config.json</span>，修改立即生效，无需手动保存。
          </p>
        </div>
        <Badge tone="success" dot>
          已自动保存
        </Badge>
      </Card>

      <div className="grid grid-cols-12 gap-x-4 gap-y-5">
        {/* ---- appearance / theme ---- */}
        <Panel
          className="col-span-12"
          title="外观主题"
          description="选择界面配色，点击立即切换整个应用的主题。"
          action={<Palette className="h-4 w-4 text-muted" strokeWidth={1.7} />}
        >
          <div className="grid grid-cols-3 gap-3">
            {THEME_OPTIONS.map((option) => {
              const active = theme === option.id
              const Icon = option.icon
              const description =
                option.id === 'system' && theme === 'system'
                  ? `跟随系统 · 当前为${resolvedTheme === 'dark' ? '深色' : '浅色'}`
                  : option.description
              return (
                <button
                  key={option.id}
                  type="button"
                  data-testid={`theme-${option.id}`}
                  aria-pressed={active}
                  onClick={() => pickTheme(option.id)}
                  className={cn(
                    'rounded-lg border-2 p-3 text-left transition-colors',
                    active ? 'border-primary bg-surface-soft' : 'border-hairline bg-canvas hover:border-muted-soft',
                  )}
                >
                  <ThemePreview id={option.id} />
                  <div className="mt-2.5 flex items-center gap-2">
                    <Icon className="h-4 w-4 text-muted" strokeWidth={1.8} />
                    <span className="type-title-sm text-ink">{option.label}</span>
                    {active && (
                      <span className="ml-auto inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary text-on-primary">
                        <Check className="h-3 w-3" strokeWidth={3} />
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[12px] text-muted">{description}</p>
                </button>
              )
            })}
          </div>
          <div className="mt-4 border-t border-hairline-soft pt-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="type-caption text-ink">界面缩放</div>
                <p className="mt-0.5 text-[12px] text-muted">
                  调整整个界面的显示比例；快捷键：<span className="font-mono">Ctrl + = / Ctrl + - / Ctrl + 0 复位</span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="界面缩放">
                {ZOOM_LEVELS.map((level) => {
                  const active = config.zoomPercent === level
                  return (
                    <button
                      key={level}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      aria-pressed={active}
                      data-testid={`zoom-${level}`}
                      onClick={() => setZoomPercent(level)}
                      className={cn(
                        'ut-tnum h-9 min-w-[58px] rounded-md border px-2 text-[13px] font-medium transition-colors',
                        active
                          ? 'border-primary bg-primary text-on-primary'
                          : 'border-hairline bg-canvas text-body hover:bg-surface-soft',
                      )}
                    >
                      {level}%
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-end justify-between gap-4 border-t border-hairline-soft pt-4">
            <div className="min-w-0">
              <label htmlFor="dashboard-greeting" className="type-caption text-ink">
                工作台问候语
              </label>
              <p className="mt-0.5 text-[12px] text-muted">显示在工作台标题；留空恢复默认「{DEFAULT_GREETING}」。</p>
            </div>
            <div className="flex w-full max-w-[360px] items-center gap-2">
              <Input
                id="dashboard-greeting"
                data-testid="dashboard-greeting-input"
                value={greeting}
                onChange={(e) => setGreeting(e.target.value)}
                placeholder={DEFAULT_GREETING}
              />
              <Button variant="secondary" size="sm" onClick={() => { setGreeting(DEFAULT_GREETING); toast('已恢复默认问候语', 'success') }}>
                恢复默认
              </Button>
            </div>
          </div>
        </Panel>

        {/* ---- global component repository ---- */}
        <Panel
          className="col-span-12"
          title="全局组件仓库目录"
          description="所有托管组件的二进制都下载到这里，默认 bin/（相对程序目录），也可以填写绝对路径。"
          action={<FolderOpen className="h-4 w-4 text-muted" strokeWidth={1.7} />}
        >
          <PathField
            value={config.componentRoot}
            onChange={(value) => updateConfig((prev) => ({ ...prev, componentRoot: value }))}
            testId="settings-component-root-input"
            placeholder="bin"
          />
          <p className="mt-2 text-[12px] leading-[1.55] text-muted-soft">
            默认 <span className="font-mono text-ink">bin/</span>（相对程序目录），所有托管二进制都放在这个目录；单个组件的本机 .exe 路径可在「组件管理」中设置。
          </p>
        </Panel>

        {/* ---- plugin trust policy ---- */}
        <Panel
          className="col-span-12"
          title="插件与安全"
          description="插件信任策略决定本地插件能否使用原生能力，也是分享插件包时的安全边界。"
          action={<ShieldCheck className="h-4 w-4 text-muted" strokeWidth={1.7} />}
        >
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-hairline-soft bg-surface-soft px-4 py-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="type-title-sm text-ink" data-testid="plugin-trust-current">
                  当前：{config.pluginTrustMode === 'strict' ? '严格隔离模式' : '个人宽松模式'}
                </span>
                <Badge tone={config.pluginTrustMode === 'strict' ? 'warning' : 'success'} dot>
                  {config.pluginTrustMode === 'strict' ? '严格隔离' : '个人宽松'}
                </Badge>
              </div>
              <p className="mt-0.5 text-[12px] leading-[1.55] text-muted">
                当前策略保存在 AppConfig.pluginTrustMode（config.json），修改立即生效并随配置持久化。
              </p>
            </div>
            <span data-testid="plugin-trust-switch" className="flex shrink-0 items-center gap-2.5">
              <span className="text-[12.5px] font-medium text-ink">启用严格隔离模式</span>
              <Switch checked={config.pluginTrustMode === 'strict'} onChange={toggleStrictIsolation} label="启用严格隔离模式" />
            </span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3" role="radiogroup" aria-label="插件信任模式">
            {PLUGIN_TRUST_OPTIONS.map((option) => {
              const active = config.pluginTrustMode === option.id
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`plugin-trust-${option.id}`}
                  onClick={() => setPluginTrustMode(option.id)}
                  className={cn(
                    'rounded-lg border-2 p-4 text-left transition-colors',
                    active ? 'border-primary bg-surface-soft' : 'border-hairline bg-canvas hover:border-muted-soft',
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="type-title-sm text-ink">{option.label}</span>
                    <Badge tone={option.id === 'strict' ? 'warning' : 'success'}>{option.summary}</Badge>
                    {active && (
                      <span className="ml-auto inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary text-on-primary">
                        <Check className="h-3 w-3" strokeWidth={3} />
                      </span>
                    )}
                  </div>
                  <p className="mt-1.5 text-[12.5px] leading-[1.55] text-muted">{option.description}</p>
                  <p className="mt-2 font-mono text-[11px] text-muted-soft">PluginPolicy · {option.policy}</p>
                </button>
              )
            })}
          </div>
          <p className="mt-3 text-[11.5px] leading-[1.6] text-muted-soft">
            对应 Rust PluginPolicy：PermissivePersonalPolicy / StrictSandboxPolicy。个人宽松模式适合个人自用；严格隔离模式仅允许 builtin 预装插件使用 native / nativeBindings，适合分享给他人。
          </p>
        </Panel>

        {/* ---- startup & tray switches ---- */}
        <Panel
          className="col-span-7"
          title="启动与托盘"
          description="控制程序在后台的启动方式与托盘行为。"
        >
          <div className="divide-y divide-hairline-soft">
            <ToggleRow
              title="开机静默自启"
              description="登录 Windows 后在后台启动，不弹窗、不抢焦点。"
              checked={config.silentAutostart}
              onChange={(value) => updateConfig((prev) => ({ ...prev, silentAutostart: value }))}
            />
            <ToggleRow
              title="关闭主窗口时最小化到托盘"
              description="关闭后程序继续在托盘运行，点托盘图标可随时呼出。"
              checked={config.closeToTray}
              onChange={(value) => updateConfig((prev) => ({ ...prev, closeToTray: value }))}
            />
            <ToggleRow
              title="托盘图标"
              description="在通知区域显示 Useful Tool 图标。"
              checked={config.trayIcon}
              onChange={(value) => updateConfig((prev) => ({ ...prev, trayIcon: value }))}
            />
          </div>
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-hairline-soft pt-3.5">
            <div>
              <p className="text-[13px] font-medium text-ink">托盘菜单</p>
              <p className="text-[12px] text-muted">在托盘图标上右键时出现的快捷菜单。</p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              data-testid="tray-preview-toggle"
              aria-expanded={trayOpen}
              onClick={() => setTrayOpen((v) => !v)}
            >
              <Eye className="h-3.5 w-3.5" />
              预览托盘菜单
            </Button>
          </div>
        </Panel>

        {/* ---- tray menu preview ---- */}
        <Panel
          className="col-span-5"
          title="托盘菜单预览"
          description="深色小菜单 · 右键托盘图标时弹出。"
          action={<Badge tone="outline">预览</Badge>}
        >
          {trayOpen ? (
            <div className="flex justify-center py-1">
              <div
                className="w-full max-w-[330px] rounded-lg border border-white/10 bg-surface-dark p-3 text-on-dark shadow-xl"
                data-testid="tray-menu-preview"
              >
                <div className="flex items-center gap-2 px-2 pb-2">
                  <SpikeMark className="h-4 w-4 text-on-dark" />
                  <span className="text-[13px] font-medium text-on-dark">Useful Tool</span>
                  <span className="ml-auto text-[11px] text-on-dark-soft">v0.1.0</span>
                </div>
                <div className="h-px bg-white/10" />
                <div className="mt-1 flex flex-col gap-0.5">
                  <div className="flex items-center gap-2.5 rounded-md px-2 py-2 text-[13px] text-on-dark transition-colors hover:bg-surface-dark-elevated">
                    <Globe2 className="h-4 w-4 text-on-dark-soft" strokeWidth={1.8} />
                    <span className="flex-1">系统代理</span>
                    <span className={cn('text-[12px]', trayProxy ? 'text-accent-teal' : 'text-on-dark-soft')}>
                      {trayProxy ? '已开启' : '已关闭'}
                    </span>
                    <Switch checked={trayProxy} onChange={toggleTrayProxy} label="预览：系统代理" />
                  </div>
                  <button
                    type="button"
                    className={TRAY_ITEM_CLASS}
                    onClick={() => toast('已释放 2.4 GB 内存（托盘菜单预览）', 'success')}
                  >
                    <Sparkles className="h-4 w-4 text-on-dark-soft" strokeWidth={1.8} />
                    <span className="flex-1">一键释放内存</span>
                    <span className="text-[12px] text-on-dark-soft">2.4 GB</span>
                  </button>
                  {(config.pluginStates['useful.campus-auth']?.enabled ?? true) && (
                    <button
                      type="button"
                      data-testid="tray-preview-campus"
                      className={TRAY_ITEM_CLASS}
                      onClick={() => toast('校园网：已认证 · 心跳正常', 'info')}
                    >
                      <Wifi className="h-4 w-4 text-on-dark-soft" strokeWidth={1.8} />
                      <span className="flex-1">校园网</span>
                      <span className="text-[12px] text-accent-teal">已认证</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className={TRAY_ITEM_CLASS}
                    onClick={() => toast('已打开剪贴板历史（预览）', 'info')}
                  >
                    <ClipboardList className="h-4 w-4 text-on-dark-soft" strokeWidth={1.8} />
                    <span className="flex-1">打开剪贴板</span>
                  </button>
                  <div className="my-1 h-px bg-white/10" />
                  <button
                    type="button"
                    className={cn(TRAY_ITEM_CLASS, 'text-error hover:text-error')}
                    onClick={() => toast('退出 Useful Tool（原型演示，不会真的退出）', 'info')}
                  >
                    <LogOut className="h-4 w-4" strokeWidth={1.8} />
                    <span className="flex-1">退出</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex min-h-[300px] flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-hairline bg-surface-soft px-4 text-center">
              <Eye className="h-5 w-5 text-muted-soft" strokeWidth={1.6} />
              <p className="text-[13px] text-muted">托盘菜单预览已隐藏</p>
              <p className="text-[12px] text-muted-soft">点击「预览托盘菜单」重新显示。</p>
            </div>
          )}
        </Panel>

        {/* ---- portable mode ---- */}
        <Panel className="col-span-5" title="便携模式" description="把数据留在程序目录，不写注册表。">
          <div>
            <ToggleRow
              title="便携模式"
              description="所有数据保存在程序目录，拷贝整个文件夹即可迁移。"
              checked={config.portableMode}
              onChange={(value) => updateConfig((prev) => ({ ...prev, portableMode: value }))}
            />
          </div>
          <div className="mt-3 border-t border-hairline-soft pt-3.5">
            <label htmlFor="data-dir" className="type-caption text-ink">
              数据目录
            </label>
            <div className="mt-1.5 flex gap-2">
              <Input
                id="data-dir"
                value={dataDir}
                onChange={(e) => setDataDir(e.target.value)}
                className="font-mono text-[12.5px]"
                data-testid="data-dir-input"
              />
              <Button
                variant="secondary"
                size="md"
                onClick={() => toast(`已打开数据目录：${dataDir}（原型演示）`, 'info')}
              >
                <FolderOpen className="h-4 w-4" />
                打开目录
              </Button>
            </div>
            <p className="mt-1.5 text-[11px] text-muted-soft">
              存放 config、logs 与 cache。修改目录后下次启动生效。
            </p>
          </div>
        </Panel>

        {/* ---- shortcuts ---- */}
        <Panel
          className="col-span-7"
          title="全局快捷键"
          description="在任意窗口中都可以触发，点击「重新录制」可改键。"
          action={<Keyboard className="h-4 w-4 text-muted" strokeWidth={1.7} />}
          bodyClassName="overflow-hidden p-0"
        >
          <div className="grid grid-cols-[1fr_210px_104px] gap-3 border-b border-hairline-soft bg-surface-soft px-5 py-2 type-caption-upper text-muted">
            <span>功能</span>
            <span>快捷键</span>
            <span className="text-right">操作</span>
          </div>
          {SHORTCUTS.map((s) => (
            <div
              key={s.id}
              className="grid grid-cols-[1fr_210px_104px] items-center gap-3 border-b border-hairline-soft px-5 py-2.5 last:border-b-0 hover:bg-surface-soft"
            >
              <div>
                <div className="text-[13.5px] font-medium text-ink">{s.action}</div>
                <div className="text-[11px] text-muted-soft">{s.hint}</div>
              </div>
              <div className="flex items-center gap-1" aria-label={s.keys.join('+')}>
                <span className="sr-only">{s.keys.join('+')}</span>
                {s.keys.map((key, i) => (
                  <span key={key} className="flex items-center gap-1">
                    {i > 0 && <span className="text-[11px] text-muted-soft">+</span>}
                    <Kbd>{key}</Kbd>
                  </span>
                ))}
              </div>
              <div className="flex justify-end">
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid={`shortcut-record-${s.id}`}
                  onClick={() => toast(`「${s.action}」快捷键录制已开始 —— 请按下新的组合键（原型演示）`, 'info')}
                >
                  重新录制
                </Button>
              </div>
            </div>
          ))}
          <div className="flex items-center gap-1.5 border-t border-hairline-soft px-5 py-2.5 text-[11px] text-muted-soft">
            <Keyboard className="h-3.5 w-3.5" />
            快捷键为全局生效；与系统或其他应用冲突时会提示重新分配。
          </div>
        </Panel>

        {/* ---- config management ---- */}
        <Panel
          className="col-span-7"
          title="配置管理"
          description="导出、导入全部设置，换机迁移不用重来。"
        >
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-hairline-soft p-4">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-md bg-surface-card text-ink">
                  <Download className="h-4 w-4" strokeWidth={1.8} />
                </span>
                <span className="type-title-sm text-ink">导出配置</span>
              </div>
              <p className="mt-2 text-[12px] text-muted">把外观、托盘、快捷键等设置导出为 useful-tool-config.json。</p>
              <Button
                variant="secondary"
                size="sm"
                className="mt-3"
                onClick={() => toast('已导出配置 → useful-tool-config.json（不含 DPAPI 凭据）', 'success')}
              >
                <Download className="h-3.5 w-3.5" />
                导出配置
              </Button>
            </div>
            <div className="rounded-lg border border-hairline-soft p-4">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-md bg-surface-card text-ink">
                  <Upload className="h-4 w-4" strokeWidth={1.8} />
                </span>
                <span className="type-title-sm text-ink">导入配置</span>
              </div>
              <p className="mt-2 text-[12px] text-muted">选择之前导出的 JSON 文件，恢复设置并合并到当前配置。</p>
              <Button
                variant="secondary"
                size="sm"
                className="mt-3"
                onClick={() => toast('已选择 useful-tool-config.json · 将导入 18 项设置（原型演示）', 'info')}
              >
                <Upload className="h-3.5 w-3.5" />
                导入配置
              </Button>
            </div>
          </div>
          <div className="mt-3 flex items-start gap-2.5 rounded-md bg-surface-soft px-3.5 py-3">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" strokeWidth={1.8} />
            <p className="text-[12px] leading-[1.6] text-body">
              <span className="font-medium text-ink">DPAPI 加密凭据不写入导出文件</span>
              <span className="text-muted"> · 校园网密码、代理订阅凭据只留在本机。</span>
            </p>
          </div>
        </Panel>

        {/* ---- about ---- */}
        <Panel className="col-span-5" title="关于" description="版本与构建信息。">
          <div className="flex items-start gap-3">
            <IconTile tone="coral">
              <SpikeMark className="h-5 w-5" />
            </IconTile>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="type-title-md text-ink">Useful Tool</span>
                <Badge tone="coral">Phase 1.7</Badge>
              </div>
              <p className="mt-0.5 text-[12px] text-muted">v0.1.0 · Phase 1.7</p>
            </div>
          </div>
          <p className="mt-3 text-[13px] text-body">把复杂留给底层，把简单留给桌面。</p>
          <div className="mt-3 divide-y divide-hairline-soft text-[12.5px]">
            {[
              ['版本', 'v0.1.0'],
              ['构建', '2026-12-24 · Windows x64'],
              ['运行环境', 'Tauri 2 · WebView2'],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between py-2">
                <span className="text-muted">{k}</span>
                <span className="font-mono text-[12px] text-ink">{v}</span>
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => toast('当前已是最新版本 v0.1.0（Phase 1.7）', 'success')}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              检查更新
            </Button>
            <Button variant="link" size="sm" onClick={() => navigate('design-system')}>
              设计规范 <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </Panel>
      </div>
    </>
  )
}
