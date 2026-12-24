import { useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import {
  ArrowUpRight,
  CheckCircle2,
  Copy,
  FileCode2,
  FolderOpen,
  KeyRound,
  PackagePlus,
  Pin,
  PinOff,
  Puzzle,
  RefreshCw,
  Search,
  SearchX,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import type { PluginState } from '../../lib/app-config'
import { bridge } from '../../lib/bridge'
import { PLUGIN_META, PLUGIN_ROUTE_KEYS, type RouteId } from '../../lib/routes'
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
  Tabs,
  TerminalWindow,
  cn,
} from '../../components/ui'

type PluginRoute = keyof typeof PLUGIN_META
type PluginTab = 'installed' | 'dev'
type PluginFilter = 'all' | 'enabled' | 'disabled' | 'pinned'
type PluginSource = 'builtin' | 'local'

interface PluginManifest {
  schemaVersion: number
  id: string
  name: string
  version: string
  description: string
  entry: string
  icon?: string
  sidebar?: { label: string; icon?: string; order?: number; defaultPinned?: boolean }
  permissions: string[]
  hostApi?: string[]
  allowedHosts?: string[]
  executable?: string
}

interface PluginRecord {
  id: string
  short: string
  name: string
  version: string
  description: string
  icon: LucideIcon
  source: PluginSource
  permissions: string[]
  manifest: PluginManifest
  route?: PluginRoute
  path?: string
}

/* -------------------------------------------------------------------------- */
/* Permission dictionary — Chinese label + id for capsules and detail drawer  */
/* -------------------------------------------------------------------------- */

const PERMISSION_META: Record<string, { label: string; description: string }> = {
  'fs.read': { label: '读取文件', description: '读取用户经文件选择器确认的文件，不提供目录遍历能力。' },
  'fs.write': { label: '写入文件', description: '写入用户确认的输出位置，只能写用户确认的目录。' },
  'clipboard.read': { label: '读取剪贴板', description: '用户点击「粘贴」时读取剪贴板文本，不后台轮询。' },
  'clipboard.write': { label: '写入剪贴板', description: '把结果写入系统剪贴板，由用户操作触发。' },
  'network.local': { label: '局域网访问', description: '同局域网 UDP 发现与连接，不出公网。' },
  'tray.notify': { label: '托盘通知', description: '发送系统托盘通知，需用户可见。' },
  'dialog.open': { label: '文件对话框', description: '打开系统文件选择框。' },
  'storage.kv': { label: '私有存储', description: '插件私有键值存储，卸载即清除。' },
  'process.exec': { label: '子进程调用', description: '受控子进程调用，单独声明、参数经宿主白名单校验。' },
  'theme.tokens': { label: '宿主主题', description: '读取宿主注入的 CSS 变量，纯读取。' },
  'overlay.window': { label: '桌面悬浮窗', description: '宿主托管的无边框 overlay 视图，不可聚焦、默认点击穿透、禁止屏幕捕获。' },
  'input.global_shortcut': { label: '全局快捷键', description: '注册全局快捷键，仅插件启用期间生效，停用即注销。' },
  'input.monitor': { label: '输入事件订阅', description: '订阅全局输入事件回调，仅插件启用期间生效，停用自动退订。' },
  'clipboard.guard': { label: '剪贴板守卫', description: '写入敏感文本，到期自动清除并跳过剪贴板历史，必须 sensitive: true。' },
  'vault.fs': { label: '私有保险库', description: '插件私有加密保险库：读 / 写 / 导入 / 导出，仅本插件 vault 目录，导入导出需用户确认。' },
  'http.proxy': { label: '受限 HTTP 代理', description: '经宿主代理发起受限 HTTP 请求，仅 allowedHosts 白名单 host:port，逐跳校验。' },
}

function permissionLabel(id: string): string {
  return PERMISSION_META[id]?.label ?? id
}

function permissionDescription(id: string): string {
  return PERMISSION_META[id]?.description ?? 'manifest.json 声明的权限。'
}

/* -------------------------------------------------------------------------- */
/* Builtin plugin data — mirrors plugins-builtin/<id>/manifest.json           */
/* -------------------------------------------------------------------------- */

const BUILTIN_PERMISSIONS: Record<PluginRoute, string[]> = {
  'plugin-hash': ['fs.read', 'clipboard.write'],
  'plugin-lan': ['network.local', 'fs.write'],
  'plugin-qr': ['clipboard.read', 'fs.write'],
}

const BUILTIN_HOST_API: Record<PluginRoute, string[]> = {
  'plugin-hash': ['theme.tokens'],
  'plugin-lan': ['theme.tokens', 'tray.notify'],
  'plugin-qr': ['theme.tokens'],
}

const BUILTIN_SIDEBAR_ICON: Record<PluginRoute, string> = {
  'plugin-hash': 'fingerprint',
  'plugin-lan': 'send',
  'plugin-qr': 'qrcode',
}

function builtinManifest(key: PluginRoute): PluginManifest {
  const meta = PLUGIN_META[key]
  return {
    schemaVersion: 1,
    id: meta.id,
    name: meta.name,
    version: meta.version,
    description: meta.description,
    entry: 'ui/index.html',
    icon: 'icon.svg',
    sidebar: {
      label: meta.sidebarLabel,
      icon: BUILTIN_SIDEBAR_ICON[key],
      order: meta.order,
      defaultPinned: meta.defaultPinned,
    },
    permissions: BUILTIN_PERMISSIONS[key],
    hostApi: BUILTIN_HOST_API[key],
  }
}

const BUILTIN_PLUGINS: PluginRecord[] = PLUGIN_ROUTE_KEYS.map((key) => {
  const meta = PLUGIN_META[key]
  return {
    id: meta.id,
    short: key.replace('plugin-', ''),
    name: meta.name,
    version: meta.version,
    description: meta.description,
    icon: meta.icon,
    source: 'builtin',
    permissions: BUILTIN_PERMISSIONS[key],
    manifest: builtinManifest(key),
    route: key,
  }
})

const SAMPLE_INSTALL_PATH = 'D:\\UsefulTool\\plugins\\clipboard-plus\\manifest.json'

function buildLocalPlugin(path: string): PluginRecord {
  const parts = path.split(/[\\/]+/).filter(Boolean)
  const folder = parts.length >= 2 ? parts[parts.length - 2] : 'local-plugin'
  const slug = folder.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'plugin'
  const id = `local.${slug}`
  const name = `本地插件 · ${folder}`
  const description = '从本地 manifest.json 安装的扩展，用于演示本地扩展的启用、固定与卸载。'
  const permissions = ['clipboard.read', 'clipboard.write']
  const manifest: PluginManifest = {
    schemaVersion: 1,
    id,
    name,
    version: '0.1.0',
    description,
    entry: 'ui/index.html',
    icon: 'puzzle',
    sidebar: { label: name, icon: 'puzzle', order: 100, defaultPinned: false },
    permissions,
    hostApi: ['theme.tokens'],
  }
  return {
    id,
    short: `local-${slug}`,
    name,
    version: '0.1.0',
    description,
    icon: Puzzle,
    source: 'local',
    permissions,
    manifest,
    path,
  }
}

function validateInstallPath(path: string): string | null {
  if (!path) return '请填写 manifest.json 的路径'
  if (!/manifest\.json$/i.test(path)) return '路径需要指向 manifest.json 文件'
  if (!/[\\/]/.test(path)) return '请填写完整的 manifest.json 路径'
  return null
}

const FILTERS: Array<{ id: PluginFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'enabled', label: '已启用' },
  { id: 'disabled', label: '已禁用' },
  { id: 'pinned', label: '已固定侧栏' },
]

/* -------------------------------------------------------------------------- */
/* Development & spec tab data — PLUGIN_SPEC.md v1.1                          */
/* -------------------------------------------------------------------------- */

const MANIFEST_FIELDS: Array<{ field: string; type: string; required: string; note: string }> = [
  { field: 'schemaVersion', type: 'number', required: '可选', note: '当前为 1。' },
  { field: 'id', type: 'string', required: '必填', note: '全局唯一，小写反向域名式，如 useful.hash-check。' },
  { field: 'name', type: 'string', required: '必填', note: '显示名称（插件卡 / 侧栏入口）。' },
  { field: 'version', type: 'string', required: '必填', note: '语义化版本 x.y.z。' },
  { field: 'description', type: 'string', required: '必填', note: '一句话说明插件做什么。' },
  { field: 'entry', type: 'string', required: '必填', note: '入口 HTML 相对路径，如 ui/index.html，文件必须存在。' },
  { field: 'icon', type: 'string', required: '可选', note: '图标文件相对名，缺省用默认拼图图标。' },
  { field: 'sidebar', type: 'object', required: '可选', note: '侧栏入口：{ label, icon, order, defaultPinned }。' },
  {
    field: 'sidebar.defaultPinned',
    type: 'boolean',
    required: '可选',
    note: 'v1.1 新增：安装后是否默认固定到侧栏，缺省 false；只是初始值，用户可随时取消固定（AppConfig.pluginStates.<id>.pinned）。',
  },
  { field: 'permissions', type: 'string[]', required: '必填', note: '最小权限声明（见 §3 白名单）。' },
  { field: 'hostApi', type: 'string[]', required: '可选', note: '用到的宿主 IPC 能力（见 §4 白名单）。' },
  { field: 'allowedHosts', type: 'string[]', required: '条件必填', note: 'http.proxy 的域名 / 本地主机:端口白名单；仅可随 http.proxy 声明，不能为空。' },
  { field: 'executable', type: 'string', required: '可选', note: '本地可执行入口相对路径；只允许经 Host SDK 受控调用。' },
]

const HOST_SDK_ROWS: Array<{ api: string; signature: string; note: string }> = [
  { api: 'tray.notify', signature: 'tray.notify({ title, body })', note: '发送一条系统托盘通知' },
  { api: 'dialog.open', signature: 'dialog.open({ filters, multiple })', note: '打开系统文件选择对话框' },
  { api: 'storage.kv', signature: 'storage.kv.get(key) / storage.kv.set(key, value)', note: '插件私有键值存储，卸载即清除' },
  { api: 'process.exec', signature: 'process.exec(command, args)', note: '受控子进程，须单独声明 process.exec 权限' },
  { api: 'theme.tokens', signature: 'theme.tokens()', note: '读取宿主注入的 --c-* 变量，浅色 / 深色自动换肤' },
]

const V11_PERMISSIONS: Array<{ id: string; label: string; description: string }> = [
  {
    id: 'overlay.window',
    label: '桌面悬浮窗',
    description: '创建宿主托管的无边框 overlay 视图：不可聚焦（non-focusable）、默认点击穿透（click-through）、不进入任务栏、禁止屏幕捕获；不能模拟输入。',
  },
  {
    id: 'input.global_shortcut',
    label: '全局快捷键',
    description: '注册全局快捷键；仅插件启用期间生效，停用即注销，冲突返回 E_CONFLICT。',
  },
  {
    id: 'input.monitor',
    label: '全局输入事件订阅',
    description: '订阅全局输入事件回调（{ type, key, time } 摘要，不含输入文本）；仅插件启用期间生效，停用自动退订。',
  },
  {
    id: 'clipboard.guard',
    label: '剪贴板守卫',
    description: '写入敏感文本必须 sensitive: true，到期自动清除并跳过剪贴板历史与云同步。',
  },
  {
    id: 'vault.fs',
    label: '私有加密保险库',
    description: '插件私有加密 vault 的读 / 写 / 导入 / 导出；仅本插件 vault 目录，导入导出需用户确认，禁止 .. 与路径穿越。',
  },
  {
    id: 'http.proxy',
    label: '受限 HTTP 代理',
    description: '经宿主代理发起受限 HTTP 请求；URL host + port 必须与 manifest.allowedHosts 精确匹配，每次重定向逐跳重检，强制 timeout 与响应体上限。',
  },
]

const SECURITY_REDLINES: Array<{ title: string; description: string }> = [
  {
    title: '默认拒绝（deny by default）',
    description: '未在 permissions 声明、未在安装时逐项向用户确认的权限一律 E_PERMISSION_DENIED；未知权限直接使 manifest 校验失败。',
  },
  {
    title: 'opt-in · 仅启用时生效',
    description: '权限只在插件 enabled 时激活；停用 / 卸载立即回收：overlay 关闭、快捷键注销、monitor 订阅取消、剪贴板守卫定时器停止。',
  },
  {
    title: '宿主每次调用都校验',
    description: '权限 → 参数 → 审计，任一步失败即拒绝；插件传入的路径、URL、尺寸、回调一律不可信。',
  },
  {
    title: 'http.proxy',
    description: 'URL host + port 与 allowedHosts 精确匹配；每个重定向逐跳重检；强制 timeout 与响应体大小上限。',
  },
  {
    title: 'overlay.window',
    description: '非聚焦（non-focusable）、默认点击穿透（click-through）、不进入任务栏、禁止屏幕捕获；不能模拟输入。',
  },
  {
    title: 'clipboard.guard',
    description: '敏感写入必须 sensitive: true；到期自动清除并标记敏感，跳过剪贴板历史（clipboard history skip）与云同步。',
  },
  {
    title: 'vault.fs',
    description: '每插件独立 vault 目录、加密存储；禁止直接文件路径与 .. 路径穿越；导入导出必须用户确认对话框。',
  },
  {
    title: '全量审计（all audit logged）',
    description: '所有 v1.1 新权限的 IPC 调用写宿主审计日志（插件 id、权限、API、结果、耗时），失败同样记录。',
  },
  {
    title: '没有例外通道',
    description: '不存在 raw shell、任意命令、驱动加载 / 内核接口；process.exec 仍只按既有受控白名单契约执行。',
  },
]

const V11_SAMPLE_MANIFEST: PluginManifest = {
  schemaVersion: 1,
  id: 'com.example.weather',
  name: '天气卡片',
  version: '1.0.0',
  description: '在桌面悬浮窗显示天气。',
  entry: 'ui/index.html',
  icon: 'icon.svg',
  sidebar: { label: '天气卡片', icon: 'cloud-sun', order: 40, defaultPinned: false },
  permissions: ['overlay.window', 'http.proxy'],
  hostApi: ['theme.tokens'],
  allowedHosts: ['api.open-meteo.com'],
}

const V11_SAMPLE_MANIFEST_JSON = JSON.stringify(V11_SAMPLE_MANIFEST, null, 2)

/* -------------------------------------------------------------------------- */
/* Detail drawer                                                               */
/* -------------------------------------------------------------------------- */

function ManifestDrawer({ plugin, onClose }: { plugin: PluginRecord | null; onClose: () => void }) {
  const { toast } = useApp()
  if (!plugin) return null

  const pretty = JSON.stringify(plugin.manifest, null, 2)
  const Icon = plugin.icon
  const sidebar = plugin.manifest.sidebar
  const allowedHosts = plugin.manifest.allowedHosts ?? []

  const copyManifest = () => {
    try {
      void navigator.clipboard?.writeText(pretty).catch(() => undefined)
    } catch {
      /* clipboard unavailable */
    }
    toast('已复制 manifest.json', 'success')
  }

  return (
    <Drawer
      open
      onClose={onClose}
      title={`${plugin.name} · manifest`}
      subtitle={`${plugin.id} · v${plugin.version} · ${plugin.source === 'builtin' ? '官方内置' : '本地扩展'}`}
      width={560}
      testId="plugin-manifest-drawer"
      footer={
        <Button variant="secondary" onClick={onClose}>
          关闭
        </Button>
      }
    >
      <div className="flex items-start gap-3">
        <IconTile tone="strong" className="h-12 w-12 rounded-lg">
          <Icon className="h-[22px] w-[22px]" strokeWidth={1.7} />
        </IconTile>
        <div className="min-w-0">
          <p className="text-[13.5px] leading-[1.6] text-body">{plugin.description}</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Badge tone={plugin.source === 'builtin' ? 'outline' : 'teal'}>{plugin.source === 'builtin' ? '官方内置' : '本地扩展'}</Badge>
            <Badge tone="outline">入口 {plugin.manifest.entry}</Badge>
          </div>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-3 gap-2">
        {[
          ['插件 ID', plugin.id],
          ['版本', `v${plugin.version}`],
          ['来源', plugin.source === 'builtin' ? '官方内置' : '本地扩展'],
        ].map(([label, value]) => (
          <div key={label} className="rounded-md bg-surface-soft px-3 py-2">
            <div className="type-caption-upper text-muted-soft">{label}</div>
            <div className="mt-0.5 truncate font-mono text-[11.5px] text-ink">{value}</div>
          </div>
        ))}
      </div>

      {sidebar && (
        <div className="mt-2 grid grid-cols-3 gap-2">
          <div className="rounded-md bg-surface-soft px-3 py-2">
            <div className="type-caption-upper text-muted-soft">侧栏标签</div>
            <div className="mt-0.5 truncate text-[12px] text-ink">{sidebar.label}</div>
          </div>
          <div className="rounded-md bg-surface-soft px-3 py-2">
            <div className="type-caption-upper text-muted-soft">侧栏排序</div>
            <div className="ut-tnum mt-0.5 font-mono text-[11.5px] text-ink">{sidebar.order ?? '—'}</div>
          </div>
          <div className="rounded-md bg-surface-soft px-3 py-2">
            <div className="type-caption-upper text-muted-soft">默认固定</div>
            <div className="mt-0.5 font-mono text-[11.5px] text-ink">{String(sidebar.defaultPinned ?? false)}</div>
          </div>
        </div>
      )}

      <h3 className="type-title-sm mt-5 text-ink">权限列表</h3>
      <div className="mt-2 divide-y divide-hairline-soft rounded-md border border-hairline">
        {plugin.permissions.length === 0 ? (
          <div className="px-3 py-3 text-[12.5px] text-muted">未声明任何权限</div>
        ) : (
          plugin.permissions.map((pid) => (
            <div key={pid} className="flex items-start gap-3 px-3 py-2.5">
              <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={1.8} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] text-ink">{permissionLabel(pid)}</span>
                  <span className="font-mono text-[11px] text-muted-soft">{pid}</span>
                </div>
                <p className="mt-0.5 text-[12px] leading-[1.5] text-muted">{permissionDescription(pid)}</p>
              </div>
            </div>
          ))
        )}
      </div>

      {allowedHosts.length > 0 && (
        <div className="mt-4 rounded-md border border-hairline bg-surface-soft px-3 py-2.5">
          <div className="type-caption-upper text-muted">allowedHosts</div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {allowedHosts.map((host) => (
              <span key={host} className="rounded-pill border border-hairline bg-canvas px-2 py-[2px] font-mono text-[11.5px] text-ink">
                {host}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="mt-5 flex items-center justify-between">
        <h3 className="type-title-sm text-ink">manifest.json</h3>
        <Button variant="ghost" size="sm" data-testid="plugin-copy-manifest" onClick={copyManifest}>
          <Copy className="h-3.5 w-3.5" />
          复制 JSON
        </Button>
      </div>
      <TerminalWindow title="manifest.json · 只读" className="mt-2">
        <pre data-testid="plugin-manifest-json" className="whitespace-pre-wrap font-mono text-[12px] leading-[1.7] text-on-dark">
          {pretty}
        </pre>
      </TerminalWindow>
    </Drawer>
  )
}

/* -------------------------------------------------------------------------- */
/* Development & spec tab                                                      */
/* -------------------------------------------------------------------------- */

function DevSpecTab() {
  return (
    <div className="space-y-7" data-testid="plugin-dev-panel">
      <Card tone="soft" className="flex flex-wrap items-start justify-between gap-4 p-5">
        <div className="max-w-[760px]">
          <div className="inline-flex items-center gap-1.5 type-caption-upper text-muted">
            <ShieldCheck className="h-3.5 w-3.5" />
            PLUGIN SPEC · v1.1
          </div>
          <h2 className="type-title-lg mt-1 text-ink">插件规范 v1.1</h2>
          <p className="mt-1.5 text-[14px] leading-[1.6] text-body">
            插件不是另一个应用：沿用宿主同一套 DESIGN.md Token、组件与交互，所有能力经 Host IPC SDK 代理。v1.1 新增六项权限、sidebar.defaultPinned 与 allowedHosts 配套规则。
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge tone="outline">Spec v1.1</Badge>
          <Badge tone="outline">16 项权限</Badge>
          <Badge tone="outline">Host IPC SDK</Badge>
        </div>
      </Card>

      <section>
        <SectionHeading title="manifest.json 字段" description="放在插件目录根部的声明文件；未知权限 / hostApi 一律拒绝。" />
        <Card className="overflow-hidden">
          <div className="grid grid-cols-[190px_96px_84px_minmax(0,1fr)] gap-3 bg-surface-soft px-4 py-2 type-caption-upper text-muted">
            <span>字段</span>
            <span>类型</span>
            <span>必填</span>
            <span>说明</span>
          </div>
          {MANIFEST_FIELDS.map((f) => (
            <div
              key={f.field}
              className="grid grid-cols-[190px_96px_84px_minmax(0,1fr)] items-start gap-3 border-t border-hairline-soft px-4 py-[7px] text-[12.5px]"
            >
              <span className="font-mono text-[12px] text-ink">{f.field}</span>
              <span className="font-mono text-[11.5px] text-muted">{f.type}</span>
              <span className={cn('type-caption', f.required === '可选' ? 'text-muted-soft' : 'text-ink')}>{f.required}</span>
              <span className="leading-[1.55] text-body">{f.note}</span>
            </div>
          ))}
        </Card>
      </section>

      <section>
        <SectionHeading title="v1.1 manifest 示例" description="sidebar.defaultPinned 与 http.proxy 的 allowedHosts 配套写法。" />
        <TerminalWindow title="manifest.json · v1.1">
          <pre className="whitespace-pre-wrap font-mono text-[12px] leading-[1.7] text-on-dark">{V11_SAMPLE_MANIFEST_JSON}</pre>
        </TerminalWindow>
      </section>

      <section>
        <SectionHeading
          title="v1.1 六项新权限"
          description="全部 opt-in：安装时逐项向用户确认，仅插件启用期间生效；停用 / 卸载立即回收。"
        />
        <div className="grid grid-cols-2 gap-3">
          {V11_PERMISSIONS.map((p) => (
            <Card key={p.id} tone="soft" className="p-4">
              <div className="flex items-start gap-2.5">
                <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-muted" strokeWidth={1.8} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <h3 className="type-title-sm text-ink">{p.label}</h3>
                    <span className="font-mono text-[12px] text-muted-soft">{p.id}</span>
                  </div>
                  <p className="mt-1 text-[13px] leading-[1.6] text-body">{p.description}</p>
                </div>
              </div>
            </Card>
          ))}
        </div>
      </section>

      <section>
        <SectionHeading title="allowedHosts 与 http.proxy" description="v1.1 的 fail-closed 配套校验：只允许 http.proxy 声明。" />
        <Card tone="strong" className="p-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" strokeWidth={1.8} />
            <div className="min-w-0 flex-1 text-[13px] leading-[1.65] text-body">
              <p>
                <span className="font-medium text-ink">硬性配套：</span>
                <span className="font-mono text-[12px] text-ink">http.proxy</span> 必须同时声明非空{' '}
                <span className="font-mono text-[12px] text-ink">allowedHosts</span>；未声明 http.proxy 时不得出现 allowedHosts。
              </p>
              <ul className="mt-2.5 grid grid-cols-2 gap-x-6 gap-y-1.5 text-[12.5px]">
                <li>
                  声明 http.proxy 但 allowedHosts 为空 →{' '}
                  <span className="font-mono text-[11.5px] text-ink">allowedHosts is required for http.proxy</span>
                </li>
                <li>
                  未声明 http.proxy 却给了 allowedHosts →{' '}
                  <span className="font-mono text-[11.5px] text-ink">allowedHosts must only be declared together with http.proxy</span>
                </li>
                <li>条目只能是 host 或 host:port：域名、最左 *. 通配子域、IPv4、localhost（可带端口）、[::1]:8080；端口 1–65535。</li>
                <li>拒绝：scheme、路径 /、query ?、fragment #、空白 / 控制字符、@ userinfo、裸 *、空条目、非法端口、重复条目。</li>
                <li>匹配：URL host + port 与白名单条目精确匹配（域名大小写不敏感）；*. 只匹配子域，不匹配 apex；未写端口只匹配协议默认端口。</li>
                <li>每次重定向逐跳重新校验，指向非白名单 host 的跳转直接拒绝；强制 timeout 与响应体大小上限。</li>
              </ul>
            </div>
          </div>
        </Card>
      </section>

      <section>
        <SectionHeading
          title="Host IPC SDK"
          description="宿主向 data-plugin-view 容器注入统一 CSS 变量（--c-* / --ut-*）与只读全局对象 window.usefulTool。"
        />
        <Card className="overflow-hidden">
          <div className="grid grid-cols-[136px_minmax(0,1.1fr)_minmax(0,1fr)] gap-3 bg-surface-soft px-4 py-2 type-caption-upper text-muted">
            <span>API</span>
            <span>签名</span>
            <span>说明</span>
          </div>
          {HOST_SDK_ROWS.map((s) => (
            <div
              key={s.api}
              className="grid grid-cols-[136px_minmax(0,1.1fr)_minmax(0,1fr)] items-center gap-3 border-t border-hairline-soft px-4 py-2.5"
            >
              <span className="font-mono text-[12px] text-ink">{s.api}</span>
              <span className="min-w-0 truncate font-mono text-[11.5px] text-muted">{s.signature}</span>
              <span className="text-[12.5px] leading-[1.5] text-body">{s.note}</span>
            </div>
          ))}
        </Card>
        <p className="mt-2 text-[12.5px] leading-[1.6] text-muted">
          v1.1 六项新权限的 Host API 命名空间同样挂在 window.usefulTool 下：overlay.* / shortcut.* / monitor.* / clipboard.guard.* / vault.* / http.request。调用前宿主必须先验证对应 permission 且插件处于 enabled 状态。
        </p>
      </section>

      <section>
        <SectionHeading title="安全红线" description="v1.1 §4.2 · 每条调用都校验，没有例外通道。" />
        <div className="grid grid-cols-2 gap-2.5">
          {SECURITY_REDLINES.map((r, i) => (
            <Card key={r.title} tone="canvas" className="flex gap-2.5 p-3.5">
              <span className="ut-tnum type-code shrink-0 text-muted-soft">{String(i + 1).padStart(2, '0')}</span>
              <div className="min-w-0">
                <h3 className="text-[13.5px] font-medium text-ink">{r.title}</h3>
                <p className="mt-0.5 text-[12.5px] leading-[1.6] text-muted">{r.description}</p>
              </div>
            </Card>
          ))}
        </div>
      </section>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/* Plugin row                                                                  */
/* -------------------------------------------------------------------------- */

function PluginRow({
  plugin,
  state,
  onToggle,
  onPin,
  onDetail,
  onOpen,
  onUninstall,
}: {
  plugin: PluginRecord
  state: PluginState
  onToggle: (value: boolean) => void
  onPin: () => void
  onDetail: () => void
  onOpen: () => void
  onUninstall?: () => void
}) {
  const Icon = plugin.icon
  const enabled = state.enabled
  const pinned = state.pinned

  return (
    <Card
      data-testid={`plugin-row-${plugin.short}`}
      data-plugin-id={plugin.id}
      data-pinned={pinned}
      className={cn('flex items-center gap-4 px-4 py-3.5 transition-colors', !enabled && 'bg-surface-soft')}
    >
      <div className="relative shrink-0">
        <IconTile tone={enabled ? 'strong' : 'card'} className="h-11 w-11 rounded-lg">
          <Icon className="h-5 w-5" strokeWidth={1.7} />
        </IconTile>
        <span
          className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-canvas"
          style={{ backgroundColor: enabled ? 'var(--c-success)' : 'var(--c-muted-soft)' }}
          aria-hidden
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="type-title-sm text-ink">{plugin.name}</h3>
          <span className="rounded-[4px] border border-hairline px-1.5 py-0.5 font-mono text-[11.5px] leading-none text-muted">
            v{plugin.version}
          </span>
          <Badge tone={plugin.source === 'builtin' ? 'outline' : 'teal'} className="px-2 py-[2px] text-[12px]">
            {plugin.source === 'builtin' ? '官方内置' : '本地扩展'}
          </Badge>
          {pinned && (
            <span className="inline-flex items-center gap-1 text-[12px] text-muted">
              <Pin className="h-3 w-3" />
              已固定侧栏
            </span>
          )}
          {!enabled && <Badge tone="neutral" className="px-2 py-[2px] text-[12px]">已禁用</Badge>}
        </div>

        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 font-mono text-[12px] text-muted-soft">
          <span>{plugin.id}</span>
          {plugin.path && <span className="truncate">· {plugin.path}</span>}
        </div>

        <p className="mt-1 text-[13.5px] leading-[1.55] text-body">{plugin.description}</p>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="type-caption-upper mr-0.5 text-muted-soft">权限</span>
          {plugin.permissions.map((pid) => (
            <span
              key={pid}
              className="inline-flex items-center gap-1 rounded-pill border border-hairline bg-canvas px-2 py-[2px] text-[12px] leading-[1.4] text-body"
            >
              <KeyRound className="h-3 w-3 text-muted-soft" />
              {permissionLabel(pid)}
              <span className="font-mono text-[11.5px] text-muted-soft">{pid}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <div className="mr-1 flex items-center gap-2">
          <span className={cn('text-[12px]', enabled ? 'text-ink' : 'text-muted-soft')}>{enabled ? '已启用' : '已禁用'}</span>
          <span data-testid={`plugin-toggle-${plugin.short}`} data-checked={enabled} className="inline-flex">
            <Switch checked={enabled} onChange={onToggle} label={`${plugin.name}启停`} />
          </span>
        </div>

        <Button
          variant="ghost"
          size="icon"
          data-testid={`plugin-pin-${plugin.short}`}
          aria-label={pinned ? '取消固定' : '固定到侧栏'}
          aria-pressed={pinned}
          title={pinned ? '取消固定' : '固定到侧栏'}
          onClick={onPin}
          className={cn(
            'h-8 w-8',
            pinned ? 'bg-surface-cream-strong text-ink' : 'text-muted hover:bg-surface-soft hover:text-ink',
          )}
        >
          {pinned ? <Pin className="h-4 w-4" strokeWidth={1.8} /> : <PinOff className="h-4 w-4" strokeWidth={1.8} />}
        </Button>

        <Button
          variant="secondary"
          size="sm"
          data-testid={`plugin-manifest-${plugin.short}`}
          aria-label={`查看${plugin.name}的 Manifest 详情`}
          onClick={onDetail}
          title="查看 manifest.json"
        >
          <FileCode2 className="h-3.5 w-3.5" />
          Manifest 详情
        </Button>

        {enabled && (
          <Button
            variant="secondary"
            size="icon"
            data-testid={`plugin-open-${plugin.short}`}
            aria-label={`打开${plugin.name}`}
            title="打开"
            onClick={onOpen}
            className="h-8 w-8 rounded-md text-muted hover:text-ink"
          >
            <ArrowUpRight className="h-4 w-4" strokeWidth={1.8} />
          </Button>
        )}

        {plugin.source === 'local' && onUninstall && (
          <Button
            variant="ghost"
            size="sm"
            data-testid={`plugin-uninstall-${plugin.short}`}
            aria-label={`卸载${plugin.name}`}
            title="卸载本地扩展"
            onClick={onUninstall}
            className="h-8 px-2 text-muted hover:text-error"
          >
            <Trash2 className="h-3.5 w-3.5" />
            卸载
          </Button>
        )}
      </div>
    </Card>
  )
}

/* -------------------------------------------------------------------------- */
/* Page                                                                        */
/* -------------------------------------------------------------------------- */

export function Plugins() {
  const { config, setPluginState, updateConfig, navigate, toast } = useApp()

  const [tab, setTab] = useState<PluginTab>('installed')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<PluginFilter>('all')
  const [localPlugins, setLocalPlugins] = useState<PluginRecord[]>([])
  const [detailId, setDetailId] = useState<string | null>(null)

  const [installOpen, setInstallOpen] = useState(false)
  const [installPath, setInstallPath] = useState('')
  const [installError, setInstallError] = useState('')

  const [scanning, setScanning] = useState(false)
  const [lastScan, setLastScan] = useState('')

  const allPlugins: PluginRecord[] = [...BUILTIN_PLUGINS, ...localPlugins]

  const stateOf = (plugin: PluginRecord): PluginState =>
    config.pluginStates[plugin.id] ??
    (plugin.source === 'builtin' ? { enabled: true, pinned: true } : { enabled: true, pinned: false })

  const enabledCount = allPlugins.filter((p) => stateOf(p).enabled).length
  const pinnedCount = allPlugins.filter((p) => stateOf(p).pinned).length
  const normalizedQuery = query.trim().toLowerCase()

  const filteredPlugins = allPlugins.filter((plugin) => {
    const state = stateOf(plugin)
    if (filter === 'enabled' && !state.enabled) return false
    if (filter === 'disabled' && state.enabled) return false
    if (filter === 'pinned' && !state.pinned) return false
    if (!normalizedQuery) return true
    return `${plugin.name} ${plugin.id} ${plugin.description}`.toLowerCase().includes(normalizedQuery)
  })

  const hasActiveFilter = normalizedQuery.length > 0 || filter !== 'all'
  const detailPlugin = detailId ? (allPlugins.find((p) => p.id === detailId) ?? null) : null

  const clearFilters = () => {
    setQuery('')
    setFilter('all')
  }

  const toggleEnabled = (plugin: PluginRecord, value: boolean) => {
    setPluginState(plugin.id, { enabled: value })
    toast(value ? `已启用「${plugin.name}」` : `已停用「${plugin.name}」`, value ? 'success' : 'info')
  }

  const togglePinned = (plugin: PluginRecord) => {
    const next = !stateOf(plugin).pinned
    setPluginState(plugin.id, { pinned: next })
    toast(next ? `已将「${plugin.name}」固定到侧栏` : `已取消固定「${plugin.name}」`, 'info')
  }

  const openPlugin = (plugin: PluginRecord) => {
    if (plugin.source === 'builtin' && plugin.route) {
      navigate(plugin.route as RouteId)
      return
    }
    if (plugin.path) {
      void bridge.app
        .openPath(plugin.path)
        .then(() => toast(`已打开本地扩展「${plugin.name}」的 manifest`, 'success'))
        .catch(() => toast(`无法打开「${plugin.name}」`, 'error'))
    } else {
      toast(`已打开「${plugin.name}」`, 'success')
    }
  }

  const uninstallLocal = (plugin: PluginRecord) => {
    setLocalPlugins((prev) => prev.filter((p) => p.id !== plugin.id))
    updateConfig((prev) => {
      const pluginStates = { ...prev.pluginStates }
      delete pluginStates[plugin.id]
      return { ...prev, pluginStates }
    })
    if (detailId === plugin.id) setDetailId(null)
    toast(`已卸载「${plugin.name}」`, 'info')
  }

  const openPluginDirectory = () => {
    void bridge.app
      .openPath('plugins-builtin')
      .then(() => toast('已打开插件目录：plugins-builtin', 'info'))
      .catch(() => toast('无法打开插件目录', 'error'))
  }

  const rescan = () => {
    if (scanning) return
    setScanning(true)
    void bridge.plugins
      .list()
      .then((views) => {
        const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false })
        setLastScan(stamp)
        toast(`重新扫描完成：发现 ${views.length} 个官方内置插件、${localPlugins.length} 个本地扩展`, 'success')
      })
      .catch(() => toast('重新扫描失败，请检查插件目录', 'error'))
      .finally(() => setScanning(false))
  }

  const closeInstall = () => {
    setInstallOpen(false)
    setInstallError('')
  }

  const confirmInstall = () => {
    const path = installPath.trim()
    const problem = validateInstallPath(path)
    if (problem) {
      setInstallError(problem)
      toast(problem, 'warning')
      return
    }
    if (localPlugins.some((p) => p.path === path)) {
      setInstallError('这个本地插件已经安装过了')
      toast('这个本地插件已经安装过了', 'info')
      return
    }
    const candidate = buildLocalPlugin(path)
    if (localPlugins.some((p) => p.id === candidate.id)) {
      setInstallError('已经存在同 ID 的本地扩展')
      toast('已经存在同 ID 的本地扩展', 'info')
      return
    }
    setLocalPlugins((prev) => [...prev, candidate])
    setPluginState(candidate.id, { enabled: true, pinned: false })
    setInstallOpen(false)
    setInstallPath('')
    setInstallError('')
    setTab('installed')
    setQuery('')
    setFilter('all')
    toast(`已安装本地扩展「${candidate.name}」`, 'success')
  }

  return (
    <>
      <PageHeader
        eyebrow="底座与设置 · 插件中心"
        title="插件中心"
        description="管理已安装的官方内置插件与本地扩展：启用、固定侧栏、查看 manifest 与开发规范。"
        actions={
          <Button variant="primary" data-testid="install-plugin-button" onClick={() => setInstallOpen(true)}>
            <PackagePlus className="h-4 w-4" />
            安装本地插件
          </Button>
        }
      />

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft pb-3">
        <Tabs
          items={[
            { id: 'installed', label: '已安装' },
            { id: 'dev', label: '开发与规范' },
          ]}
          value={tab}
          onChange={(id) => setTab(id as PluginTab)}
        />
        <span className="type-caption font-normal text-muted">
          {tab === 'installed' ? `共 ${allPlugins.length} 个插件 · 已启用 ${enabledCount} · 已固定侧栏 ${pinnedCount}` : 'v1.1 规范 · 权限白名单 · Host IPC SDK'}
        </span>
      </div>

      {tab === 'installed' ? (
        <>
          <div className="mb-4 rounded-lg border border-hairline bg-surface-soft p-3.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative min-w-[260px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <Input
                  data-testid="plugin-search"
                  aria-label="搜索插件"
                  placeholder="搜索插件名称、ID 或描述…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="bg-canvas pl-9 pr-8"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="清除搜索"
                    onClick={() => setQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-muted hover:bg-surface-soft hover:text-ink"
                  >
                    <SearchX className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div
                role="group"
                aria-label="状态筛选"
                className="flex items-center gap-1 rounded-pill border border-hairline bg-canvas p-1"
              >
                {FILTERS.map((f) => {
                  const active = filter === f.id
                  return (
                    <button
                      key={f.id}
                      type="button"
                      data-testid={`plugin-filter-${f.id}`}
                      aria-pressed={active}
                      onClick={() => setFilter(f.id)}
                      className={cn(
                        'inline-flex h-7 items-center rounded-pill border px-3 text-[12.5px] font-medium transition-colors',
                        active
                          ? 'border-ink bg-surface-cream-strong text-ink'
                          : 'border-transparent text-muted hover:bg-surface-soft hover:text-ink',
                      )}
                    >
                      {f.label}
                    </button>
                  )
                })}
              </div>

              <Button variant="secondary" size="sm" data-testid="plugin-open-dir" onClick={openPluginDirectory}>
                <FolderOpen className="h-3.5 w-3.5" />
                打开插件目录
              </Button>
              <Button variant="secondary" size="sm" data-testid="plugin-rescan" onClick={rescan} disabled={scanning}>
                <RefreshCw className={cn('h-3.5 w-3.5', scanning && 'animate-spin')} />
                {scanning ? '扫描中…' : '重新扫描'}
              </Button>
            </div>

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted-soft">
              <span>
                共 {allPlugins.length} 个插件 · 当前显示 {filteredPlugins.length} 个
              </span>
              <span>{lastScan ? `上次扫描 ${lastScan} · 官方内置 ${BUILTIN_PLUGINS.length} 个` : '扫描来源：plugins-builtin · 本地扩展'}</span>
            </div>
          </div>

          {filteredPlugins.length > 0 ? (
            <div className="flex flex-col gap-2.5" data-testid="plugin-list">
              {filteredPlugins.map((plugin) => (
                <PluginRow
                  key={plugin.id}
                  plugin={plugin}
                  state={stateOf(plugin)}
                  onToggle={(value) => toggleEnabled(plugin, value)}
                  onPin={() => togglePinned(plugin)}
                  onDetail={() => setDetailId(plugin.id)}
                  onOpen={() => openPlugin(plugin)}
                  onUninstall={plugin.source === 'local' ? () => uninstallLocal(plugin) : undefined}
                />
              ))}
            </div>
          ) : (
            <Card data-testid="plugin-search-empty" className="flex flex-col items-center justify-center px-6 py-14 text-center">
              <SearchX className="h-6 w-6 text-muted-soft" strokeWidth={1.6} />
              <p className="type-title-sm mt-3 text-ink">没有找到匹配的插件</p>
              <p className="mt-1 text-[13px] text-muted">换个关键词，或清除筛选条件再试一次。</p>
              {hasActiveFilter && (
                <Button variant="secondary" size="sm" className="mt-3" onClick={clearFilters}>
                  清除筛选
                </Button>
              )}
            </Card>
          )}
        </>
      ) : (
        <DevSpecTab />
      )}

      <footer className="mt-9 flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft pt-3 text-[12px] text-muted-soft">
        <span>Plugin API v1.1 · 宿主 0.1.0 · 官方内置插件 3 个 · Phase 1.5</span>
        <span>{localPlugins.length > 0 ? `本地扩展 ${localPlugins.length} 个` : '扩展目录：plugins-builtin / 本地插件目录'}</span>
      </footer>

      <ManifestDrawer plugin={detailPlugin} onClose={() => setDetailId(null)} />

      <Modal
        open={installOpen}
        onClose={closeInstall}
        title="安装本地插件"
        description="从本地 manifest.json 安装外部本地扩展；宿主校验通过后会加入已安装列表。"
        width={600}
        footer={
          <>
            <Button variant="secondary" onClick={closeInstall}>
              取消
            </Button>
            <Button variant="primary" data-testid="confirm-install-plugin" onClick={confirmInstall}>
              <PackagePlus className="h-4 w-4" />
              确认安装
            </Button>
          </>
        }
      >
        <Field label="manifest.json 路径" htmlFor="plugin-install-path" hint="必须指向插件目录下的 manifest.json 文件；只读取本机路径，不会上传。">
          <Input
            id="plugin-install-path"
            data-testid="plugin-install-path"
            value={installPath}
            onChange={(e) => {
              setInstallPath(e.target.value)
              if (installError) setInstallError('')
            }}
            placeholder={SAMPLE_INSTALL_PATH}
            aria-invalid={installError ? true : undefined}
          />
        </Field>
        {installError && (
          <p role="alert" data-testid="plugin-install-error" className="mt-1.5 text-[12.5px] text-error">
            {installError}
          </p>
        )}
        <div className="mt-2 flex items-center justify-between">
          <Button
            variant="ghost"
            size="sm"
            data-testid="plugin-install-sample"
            onClick={() => {
              setInstallPath(SAMPLE_INSTALL_PATH)
              setInstallError('')
            }}
          >
            填入示例路径
          </Button>
          <span className="text-[12px] text-muted-soft">本地路径 · 不会上传</span>
        </div>

        <Card tone="soft" className="mt-4 p-4">
          <div className="type-caption-upper text-muted">安装前宿主会检查</div>
          <ul className="mt-2 space-y-1.5 text-[13px] text-body">
            {[
              'manifest.json 必需字段齐全（id / name / version / entry / permissions）',
              'permissions 与 hostApi 都在 v1.1 白名单内',
              'http.proxy 必须同时声明非空 allowedHosts',
              'entry 入口文件存在于同一插件目录',
            ].map((line) => (
              <li key={line} className="flex items-center gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-accent-teal" />
                {line}
              </li>
            ))}
          </ul>
        </Card>

        <div className="mt-4 flex items-start gap-2 rounded-md border border-hairline-soft px-3 py-2.5 text-[12.5px] leading-[1.6] text-muted">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
          <span>
            本地插件是外部本地扩展，不是官方内置插件，也不受官方签名保护。安装前请确认 manifest.json 来自可信来源，并逐项核对 permissions 与 allowedHosts。
          </span>
        </div>
      </Modal>
    </>
  )
}
