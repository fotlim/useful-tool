import { useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  FileCode2,
  KeyRound,
  Layers,
  PackagePlus,
  Puzzle,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import { PLUGIN_META, type RouteId } from '../../lib/routes'
import {
  Badge,
  Button,
  Card,
  Drawer,
  Field,
  IconTile,
  Input,
  Modal,
  PageHeader,
  SectionHeading,
  Switch,
  TerminalWindow,
  cn,
} from '../../components/ui'

type PluginRoute = 'plugin-hash' | 'plugin-lan' | 'plugin-qr'

const PLUGIN_ORDER: PluginRoute[] = ['plugin-hash', 'plugin-lan', 'plugin-qr']

interface PermissionDef {
  id: string
  label: string
  description: string
}

interface PluginExtra {
  entry: string
  hostApi: string[]
  permissions: PermissionDef[]
}

const PLUGIN_EXTRA: Record<PluginRoute, PluginExtra> = {
  'plugin-hash': {
    entry: 'index.html',
    hostApi: ['theme.tokens'],
    permissions: [
      { id: 'fs.read', label: '读取文件', description: '读取你在文件选择器里确认的文件内容，用于计算哈希；不访问其它路径。' },
      { id: 'clipboard.write', label: '写入剪贴板', description: '把校验结果与哈希值复制到系统剪贴板。' },
    ],
  },
  'plugin-lan': {
    entry: 'index.html',
    hostApi: ['theme.tokens', 'tray.notify'],
    permissions: [
      { id: 'network.local', label: '局域网访问', description: '通过 UDP 广播发现同网段设备，并与对方建立文件传输连接。' },
      { id: 'fs.write', label: '写入接收目录', description: '只能写入「接收目录」中由你确认接收的文件。' },
    ],
  },
  'plugin-qr': {
    entry: 'index.html',
    hostApi: ['theme.tokens'],
    permissions: [
      { id: 'clipboard.read', label: '读取剪贴板', description: '仅在你点击「粘贴」时读取剪贴板文本作为二维码内容。' },
      { id: 'fs.write', label: '保存 PNG', description: '把生成的二维码 PNG 保存到你选择的位置。' },
    ],
  },
}

const MANIFEST_FIELDS: Array<{ field: string; type: string; required: boolean; note: string }> = [
  { field: 'id', type: 'string', required: true, note: '全局唯一标识，反向域名式命名，如 useful.hash-check' },
  { field: 'name', type: 'string', required: true, note: '插件显示名称，出现在插件卡与标题栏' },
  { field: 'version', type: 'string', required: true, note: '语义化版本，如 1.2.0' },
  { field: 'description', type: 'string', required: true, note: '一句话说明插件做什么' },
  { field: 'entry', type: 'string', required: true, note: '入口页面相对路径，如 index.html' },
  { field: 'permissions', type: 'string[]', required: true, note: '最小权限声明，安装时逐项向用户展示' },
  { field: 'hostApi', type: 'string[]', required: false, note: '用到的 Host IPC 能力，如 theme.tokens' },
  { field: 'icon', type: 'string', required: false, note: '图标文件名，缺省使用默认拼图图标' },
]

const HOST_SDK: Array<{ api: string; signature: string; note: string }> = [
  { api: 'tray.notify', signature: 'tray.notify({ title, body })', note: '发送一条系统托盘通知' },
  { api: 'dialog.open', signature: 'dialog.open({ filters, multiple })', note: '打开系统文件选择对话框' },
  { api: 'storage.kv', signature: 'storage.kv.get(key) / set(key, value)', note: '插件私有键值存储，卸载即清除' },
  { api: 'process.exec', signature: 'process.exec(command, args)', note: '执行子进程，需单独声明 process.exec 权限' },
  { api: 'theme.tokens', signature: 'theme.tokens()', note: '读取宿主注入的 --c-* 变量，浅色 / 深色自动换肤' },
]

const SPEC_STEPS = [
  {
    icon: FileCode2,
    title: '写 manifest.json',
    description: '声明 id、name、version、entry、permissions 等字段，放在插件目录根部。',
  },
  {
    icon: Layers,
    title: '用宿主 Token 渲染',
    description: '页面放进 data-plugin-view 容器，只用 --c-* 变量与 ui.tsx 同款组件。',
  },
  {
    icon: ShieldCheck,
    title: '按最小权限申请',
    description: '只声明必要权限；安装时逐项向用户确认，运行时受宿主沙箱约束。',
  },
]

interface LocalPlugin {
  path: string
  name: string
  id: string
  version: string
}

function manifestFor(key: PluginRoute): string {
  const meta = PLUGIN_META[key]
  const extra = PLUGIN_EXTRA[key]
  return JSON.stringify(
    {
      id: meta.id,
      name: meta.name,
      version: meta.version,
      description: meta.description,
      entry: extra.entry,
      icon: 'icon.svg',
      permissions: extra.permissions.map((p) => p.id),
      hostApi: extra.hostApi,
    },
    null,
    2,
  )
}

function PluginDetailDrawer({ pluginKey, onClose }: { pluginKey: PluginRoute | null; onClose: () => void }) {
  const { navigate, toast } = useApp()
  if (!pluginKey) return null
  const meta = PLUGIN_META[pluginKey]
  const extra = PLUGIN_EXTRA[pluginKey]
  const Icon = meta.icon
  const manifest = manifestFor(pluginKey)

  return (
    <Drawer
      open
      onClose={onClose}
      title={meta.name}
      subtitle={`${meta.id} · v${meta.version} · 官方示范插件`}
      width={560}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            关闭
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onClose()
              navigate(pluginKey as RouteId)
            }}
          >
            打开插件 <ArrowRight className="h-4 w-4" />
          </Button>
        </>
      }
    >
      <div className="flex items-start gap-3">
        <IconTile tone="strong" className="h-12 w-12 rounded-lg">
          <Icon className="h-[22px] w-[22px]" strokeWidth={1.7} />
        </IconTile>
        <div className="min-w-0">
          <p className="text-[13.5px] leading-[1.6] text-body">{meta.description}</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Badge tone="teal" dot>
              宿主 Token 注入
            </Badge>
            <Badge tone="outline">入口 {extra.entry}</Badge>
          </div>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-3 gap-2">
        {[
          ['插件 ID', meta.id],
          ['版本', `v${meta.version}`],
          ['Host API', extra.hostApi.join(' · ')],
        ].map(([label, value]) => (
          <div key={label} className="rounded-md bg-surface-soft px-3 py-2">
            <div className="type-caption-upper text-muted-soft">{label}</div>
            <div className="mt-0.5 truncate font-mono text-[11.5px] text-ink">{value}</div>
          </div>
        ))}
      </div>

      <h3 className="type-title-sm mt-5 text-ink">权限列表</h3>
      <div className="mt-2 divide-y divide-hairline-soft rounded-md border border-hairline">
        {extra.permissions.map((p) => (
          <div key={p.id} className="flex items-start gap-3 px-3 py-2.5">
            <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={1.8} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[13px] text-ink">{p.label}</span>
                <span className="font-mono text-[11px] text-muted-soft">{p.id}</span>
              </div>
              <p className="mt-0.5 text-[12px] leading-[1.5] text-muted">{p.description}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="mt-5 flex items-center justify-between">
        <h3 className="type-title-sm text-ink">manifest.json</h3>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(manifest).catch(() => undefined)
            toast('已复制 manifest.json', 'success')
          }}
          className="type-caption text-primary hover:underline"
        >
          复制 JSON
        </button>
      </div>
      <TerminalWindow title="manifest.json · 只读" className="mt-2">
        <pre className="whitespace-pre-wrap font-mono text-[12px] leading-[1.7] text-on-dark">{manifest}</pre>
      </TerminalWindow>
    </Drawer>
  )
}

function PluginSpecModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="插件规范"
      description="manifest.json 规范字段与 Host IPC SDK —— 一把尺子量所有插件。"
      width={840}
      footer={
        <Button variant="secondary" onClick={onClose}>
          知道了
        </Button>
      }
    >
      <div className="rounded-md border border-hairline bg-surface-soft px-4 py-3 text-[13px] leading-[1.6] text-body">
        <span className="font-medium text-ink">核心约定：</span>
        插件页面运行在宿主的 <span className="font-mono text-[12px] text-ink">data-plugin-view</span> 容器里，只使用宿主注入的{' '}
        <span className="font-mono text-[12px] text-ink">--c-*</span> CSS 变量；不另起颜色、不另起字体、不嵌入第三方 WebUI。
      </div>

      <h3 className="type-title-sm mt-5 text-ink">manifest 规范字段</h3>
      <div className="mt-2 overflow-hidden rounded-md border border-hairline">
        <div className="grid grid-cols-[110px_86px_56px_1fr] gap-3 bg-surface-soft px-3 py-2 type-caption-upper text-muted">
          <span>字段</span>
          <span>类型</span>
          <span>必填</span>
          <span>说明</span>
        </div>
        {MANIFEST_FIELDS.map((f) => (
          <div
            key={f.field}
            className="grid grid-cols-[110px_86px_56px_1fr] items-center gap-3 border-t border-hairline-soft px-3 py-[7px] text-[12.5px]"
          >
            <span className="font-mono text-[12px] text-ink">{f.field}</span>
            <span className="font-mono text-[11.5px] text-muted">{f.type}</span>
            <span className={cn('type-caption', f.required ? 'text-primary' : 'text-muted-soft')}>
              {f.required ? '必填' : '可选'}
            </span>
            <span className="text-body">{f.note}</span>
          </div>
        ))}
      </div>

      <h3 className="type-title-sm mt-5 text-ink">Host IPC SDK</h3>
      <p className="mt-0.5 type-caption font-normal text-muted">宿主向插件开放的五组 IPC 能力，按需在 hostApi 里声明，运行时按权限放行。</p>
      <div className="mt-2 divide-y divide-hairline-soft rounded-md border border-hairline">
        {HOST_SDK.map((s) => (
          <div key={s.api} className="flex items-center gap-3 px-3 py-2.5">
            <span className="w-[104px] shrink-0 font-mono text-[12px] text-ink">{s.api}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted">{s.signature}</span>
            <span className="w-[230px] shrink-0 text-right text-[12px] text-body">{s.note}</span>
          </div>
        ))}
      </div>

      <h3 className="type-title-sm mt-5 text-ink">最小 manifest 示例</h3>
      <TerminalWindow title="manifest.json · useful.hash-check" className="mt-2">
        <pre className="whitespace-pre-wrap font-mono text-[12px] leading-[1.7] text-on-dark">{manifestFor('plugin-hash')}</pre>
      </TerminalWindow>
    </Modal>
  )
}

export function Plugins() {
  const { navigate, toast } = useApp()
  const [enabled, setEnabled] = useState<Record<PluginRoute, boolean>>({
    'plugin-hash': true,
    'plugin-lan': true,
    'plugin-qr': true,
  })
  const [detailKey, setDetailKey] = useState<PluginRoute | null>(null)
  const [specOpen, setSpecOpen] = useState(false)
  const [installOpen, setInstallOpen] = useState(false)
  const [installPath, setInstallPath] = useState('')
  const [localPlugins, setLocalPlugins] = useState<LocalPlugin[]>([])

  const enabledCount = PLUGIN_ORDER.filter((key) => enabled[key]).length

  const togglePlugin = (key: PluginRoute, value: boolean) => {
    setEnabled((prev) => ({ ...prev, [key]: value }))
    toast(value ? `已启用「${PLUGIN_META[key].name}」` : `已停用「${PLUGIN_META[key].name}」`, value ? 'success' : 'info')
  }

  const installLocalPlugin = () => {
    const path = installPath.trim()
    if (!path) {
      toast('请先填写 manifest.json 的路径', 'warning')
      return
    }
    if (!/manifest\.json$/i.test(path)) {
      toast('路径需要指向 manifest.json 文件', 'error')
      return
    }
    if (localPlugins.some((p) => p.path === path)) {
      toast('这个本地插件已经安装过了', 'info')
      return
    }
    const parts = path.split(/[\\/]+/).filter(Boolean)
    const folder = parts.length >= 2 ? parts[parts.length - 2] : 'my-plugin'
    const id = `local.${folder.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'plugin'}`
    const name = `本地插件 · ${folder}`
    setLocalPlugins((prev) => [...prev, { path, name, id, version: '0.1.0' }])
    setInstallOpen(false)
    setInstallPath('')
    toast(`已安装「${name}」· 已加入已安装列表`, 'success')
  }

  return (
    <>
      <PageHeader
        eyebrow="底座与设置 · PLUGIN CENTER"
        title="插件中心"
        description="三个官方示范插件，展示 Useful Tool 的插件模型：同一个宿主、同一套 Token、同一个交互。"
        actions={
          <Button variant="primary" data-testid="install-plugin-button" onClick={() => setInstallOpen(true)}>
            <PackagePlus className="h-4 w-4" />
            安装本地插件包
          </Button>
        }
      />

      <section className="relative overflow-hidden rounded-lg bg-primary p-6 text-on-primary">
        <div
          aria-hidden
          className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full border border-on-primary/20"
        />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 right-24 h-56 w-56 rounded-full bg-on-primary/10" />
        <div className="relative flex flex-wrap items-center justify-between gap-6">
          <div className="min-w-0 max-w-[760px]">
            <div className="type-caption-upper text-on-primary/75">PLUGIN SPEC · 插件规范</div>
            <h2 className="type-display-sm mt-1.5">扩展，不割裂</h2>
            <p className="mt-1.5 text-[14px] leading-[1.6] text-on-primary/85">
              插件不是另一个应用。它沿用宿主的 Token、组件与交互，只把新的能力放进同一个页面里。
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-on-primary/80">
              <span className="rounded-pill border border-on-primary/30 px-2.5 py-0.5">统一 Token</span>
              <span className="rounded-pill border border-on-primary/30 px-2.5 py-0.5">最小权限</span>
              <span className="rounded-pill border border-on-primary/30 px-2.5 py-0.5">Host IPC SDK</span>
            </div>
          </div>
          <Button
            variant="secondary"
            data-testid="open-plugin-spec"
            className="border-transparent bg-canvas text-ink hover:bg-surface-soft"
            onClick={() => setSpecOpen(true)}
          >
            <BookOpen className="h-4 w-4" />
            查看插件规范
          </Button>
        </div>
      </section>

      <SectionHeading
        className="mt-8"
        title="已安装插件"
        description={`已启用 ${enabledCount} / 3 · 官方示范插件随宿主内置，可随时停用`}
        action={
          <div className="flex items-center gap-2">
            <Badge tone="teal" dot>
              宿主 Token 注入
            </Badge>
            <Badge tone="outline">Plugin API v1</Badge>
          </div>
        }
      />

      <div className="grid grid-cols-3 gap-4">
        {PLUGIN_ORDER.map((key) => {
          const meta = PLUGIN_META[key]
          const extra = PLUGIN_EXTRA[key]
          const Icon = meta.icon
          const short = key.replace('plugin-', '')
          const on = enabled[key]
          return (
            <Card
              key={key}
              data-testid={`plugin-card-${short}`}
              className={cn('flex flex-col overflow-hidden transition-colors', !on && 'border-hairline-soft bg-surface-soft')}
            >
              <div className="flex items-start justify-between px-5 pt-5">
                <div className="relative">
                  <IconTile tone={on ? 'strong' : 'card'} className="h-12 w-12 rounded-lg">
                    <Icon className="h-[22px] w-[22px]" strokeWidth={1.7} />
                  </IconTile>
                  <span
                    className="absolute -bottom-1 -right-1 h-3 w-3 rounded-full border-2 border-canvas"
                    style={{ backgroundColor: on ? 'var(--c-success)' : 'var(--c-muted-soft)' }}
                    aria-hidden
                  />
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <span className={cn('type-caption', on ? 'text-ink' : 'text-muted-soft')}>{on ? '已启用' : '已停用'}</span>
                  <Switch checked={on} onChange={(v) => togglePlugin(key, v)} label={`${meta.name}启停`} />
                </div>
              </div>

              <div className="flex flex-1 flex-col px-5 pb-4 pt-3">
                <div className="flex items-center gap-2">
                  <h3 className="type-title-md text-ink">{meta.name}</h3>
                  <span className="rounded-[4px] border border-hairline px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted">
                    v{meta.version}
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-[12px] text-muted-soft">{meta.id}</p>
                <p className="mt-2.5 text-[13.5px] leading-[1.6] text-body">{meta.description}</p>
                <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-4">
                  <span className="type-caption-upper mr-0.5 text-muted-soft">权限</span>
                  {extra.permissions.map((p) => (
                    <Badge key={p.id} tone="outline" className="gap-1 px-2 py-[2px] text-[11.5px]">
                      <KeyRound className="h-3 w-3" />
                      {p.label}
                    </Badge>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2 border-t border-hairline-soft bg-surface-soft px-5 py-3">
                <Button
                  variant="primary"
                  size="sm"
                  className="h-9 flex-1"
                  data-testid={`open-plugin-${short}`}
                  onClick={() => navigate(key as RouteId)}
                >
                  打开
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-9"
                  data-testid={`plugin-detail-${short}`}
                  onClick={() => setDetailKey(key)}
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  详情
                </Button>
              </div>
            </Card>
          )
        })}
      </div>

      {localPlugins.length > 0 && (
        <div className="mt-4 space-y-2">
          {localPlugins.map((p) => (
            <Card key={p.path} className="flex items-center gap-3 px-4 py-3">
              <IconTile tone="card" className="h-9 w-9">
                <Puzzle className="h-4 w-4" />
              </IconTile>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="type-title-sm text-ink">{p.name}</span>
                  <Badge tone="success" dot>
                    已安装
                  </Badge>
                  <Badge tone="outline">本地插件</Badge>
                </div>
                <p className="truncate font-mono text-[11.5px] text-muted-soft">
                  {p.id} · v{p.version} · {p.path}
                </p>
              </div>
              <Button variant="secondary" size="sm" onClick={() => toast(`已启用「${p.name}」（原型演示）`, 'success')}>
                启用
              </Button>
            </Card>
          ))}
        </div>
      )}

      <SectionHeading
        className="mt-9"
        title="插件规范 · 三步接入"
        description="不用改宿主代码，照着三步就能写一个原生体验的插件。"
        action={
          <Button variant="link" size="sm" onClick={() => setSpecOpen(true)}>
            查看完整规范 <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        }
      />
      <div className="grid grid-cols-3 gap-4">
        {SPEC_STEPS.map((step, i) => {
          const Icon = step.icon
          return (
            <Card key={step.title} className="relative overflow-hidden p-5">
              <div className="flex items-center justify-between">
                <span className="type-display-sm text-primary">0{i + 1}</span>
                <Icon className="h-4 w-4 text-muted" strokeWidth={1.7} />
              </div>
              <h3 className="type-title-sm mt-2 text-ink">{step.title}</h3>
              <p className="mt-1 text-[13px] leading-[1.6] text-muted">{step.description}</p>
              {i < SPEC_STEPS.length - 1 && (
                <ChevronRight className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-soft" aria-hidden />
              )}
            </Card>
          )
        })}
      </div>

      <p className="mt-4 text-[12px] text-muted-soft">Plugin API v1 · 宿主 0.1.0 · 官方示范插件 3 个 · Phase 0 原型</p>

      <PluginDetailDrawer pluginKey={detailKey} onClose={() => setDetailKey(null)} />
      <PluginSpecModal open={specOpen} onClose={() => setSpecOpen(false)} />

      <Modal
        open={installOpen}
        onClose={() => setInstallOpen(false)}
        title="安装本地插件包"
        description="从本地选择一个 manifest.json，宿主校验通过后会加入已安装列表。"
        width={600}
        footer={
          <>
            <Button variant="secondary" onClick={() => setInstallOpen(false)}>
              取消
            </Button>
            <Button variant="primary" data-testid="confirm-install-plugin" onClick={installLocalPlugin}>
              <PackagePlus className="h-4 w-4" />
              安装
            </Button>
          </>
        }
      >
        <Field label="manifest.json 路径" htmlFor="plugin-install-path" hint="必须指向插件目录下的 manifest.json 文件">
          <Input
            id="plugin-install-path"
            data-testid="plugin-install-path"
            value={installPath}
            onChange={(e) => setInstallPath(e.target.value)}
            placeholder="D:\UsefulTool\plugins\clipboard-plus\manifest.json"
          />
        </Field>
        <div className="mt-2 flex items-center justify-between">
          <button
            type="button"
            className="type-caption text-primary hover:underline"
            onClick={() => setInstallPath('D:\\UsefulTool\\plugins\\clipboard-plus\\manifest.json')}
          >
            填入示例路径
          </button>
          <span className="text-[12px] text-muted-soft">本地路径 · 不会上传</span>
        </div>

        <Card tone="soft" className="mt-4 p-4">
          <div className="type-caption-upper text-muted">安装前宿主会检查</div>
          <ul className="mt-2 space-y-1.5 text-[13px] text-body">
            {['manifest.json 的必需字段齐全', 'permissions 与 hostApi 都是已声明的能力', 'entry 入口文件存在于同一目录'].map((line) => (
              <li key={line} className="flex items-center gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-accent-teal" />
                {line}
              </li>
            ))}
          </ul>
        </Card>

        <div className="mt-4 flex items-start gap-2 rounded-md border border-hairline-soft px-3 py-2.5 text-[12px] text-muted">
          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
          <span>安装后会出现在「已安装插件」列表，并显示「已安装」标记；本页为 Phase 0 内存演示。</span>
        </div>
      </Modal>
    </>
  )
}
