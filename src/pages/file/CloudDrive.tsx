import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Cloud,
  CloudUpload,
  Copy,
  ExternalLink,
  File,
  FileArchive,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  KeyRound,
  Link2,
  Loader2,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  Square,
  Trash2,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Drawer,
  Field,
  Input,
  Modal,
  PageHeader,
  Progress,
  Select,
  StatusDot,
  Switch,
  Tabs,
  Textarea,
  cn,
} from '../../components/ui'
import { useApp } from '../../lib/app-context'
import { EngineSettingsButton } from '../../components/EngineSettingsDrawer'
import {
  bridge,
  isTauri,
  type CloudDriveState,
  type CloudFileItem,
  type CloudStorage,
  type OpenListDriverField,
  type OpenListDriverInfo,
} from '../../lib/bridge'

type MountProvider = 'aliyun' | 'baidu' | 'quark' | 'onedrive' | 'webdav' | 'smb' | 's3' | 'local' | 'other'
type MountStatus = 'online' | 'syncing' | 'offline' | 'error'

interface Mount {
  id: string
  name: string
  kind: string
  provider: MountProvider
  status: MountStatus
  usedGB: number
  totalGB: number
  mountPath?: string
  disabled?: boolean
  error?: string | null
  storage?: CloudStorage
}

interface FileNode {
  name: string
  kind: 'folder' | 'file'
  size: string
  date: string
  children?: FileNode[]
  path?: string
}

const INITIAL_MOUNTS: Mount[] = [
  { id: 'ali', name: '阿里云盘', kind: '个人云 · OAuth 授权', provider: 'aliyun', status: 'online', usedGB: 1280, totalGB: 2048 },
  { id: 'baidu', name: '百度网盘', kind: '个人云 · OAuth 授权', provider: 'baidu', status: 'online', usedGB: 224, totalGB: 1024 },
  { id: 'onedrive', name: 'OneDrive', kind: 'Microsoft 365', provider: 'onedrive', status: 'syncing', usedGB: 48, totalGB: 1024 },
  { id: 'local', name: '本地目录', kind: '本机磁盘 · D:\\', provider: 'local', status: 'online', usedGB: 356, totalGB: 512 },
]

const FILE_TREE: FileNode[] = [
  {
    name: '设计素材',
    kind: 'folder',
    size: '',
    date: '2026-12-22 10:24',
    children: [
      { name: 'banner-主视觉.psd', kind: 'file', size: '286 MB', date: '2026-12-22 09:48' },
      { name: '配色方案-v3.png', kind: 'file', size: '3.1 MB', date: '2026-12-21 16:20' },
      { name: '字体合集.zip', kind: 'file', size: '640 MB', date: '2026-12-19 14:05' },
      { name: '设计规范-v2.pdf', kind: 'file', size: '12.4 MB', date: '2026-12-18 11:30' },
      { name: '图标包-icons.zip', kind: 'file', size: '48.2 MB', date: '2026-12-15 17:42' },
      { name: '参考图-01.jpg', kind: 'file', size: '6.8 MB', date: '2026-12-14 10:12' },
      { name: '参考图-02.jpg', kind: 'file', size: '5.4 MB', date: '2026-12-14 10:12' },
      { name: '品牌色板.txt', kind: 'file', size: '2.1 KB', date: '2026-12-12 09:30' },
    ],
  },
  {
    name: '项目资料',
    kind: 'folder',
    size: '',
    date: '2026-12-23 14:20',
    children: [
      { name: '需求评审-1224.docx', kind: 'file', size: '220 KB', date: '2026-12-23 14:20' },
      { name: '接口文档-v4.md', kind: 'file', size: '48 KB', date: '2026-12-22 18:05' },
      { name: '预算表-2027.xlsx', kind: 'file', size: '1.2 MB', date: '2026-12-21 09:42' },
      { name: '上线检查清单.txt', kind: 'file', size: '12 KB', date: '2026-12-20 16:15' },
      { name: '竞品分析.pdf', kind: 'file', size: '24.8 MB', date: '2026-12-19 15:30' },
      { name: '原型导出.zip', kind: 'file', size: '86 MB', date: '2026-12-18 12:05' },
      { name: '会议纪要-1218.docx', kind: 'file', size: '126 KB', date: '2026-12-18 17:20' },
      { name: '里程碑-甘特图.png', kind: 'file', size: '2.1 MB', date: '2026-12-17 10:40' },
    ],
  },
  {
    name: '影视资源',
    kind: 'folder',
    size: '',
    date: '2026-12-20 21:10',
    children: [
      { name: '纪录片-海洋之心-4K.mkv', kind: 'file', size: '4.2 GB', date: '2026-12-20 21:10' },
      { name: '电影-星际穿越-1080p.mp4', kind: 'file', size: '3.8 GB', date: '2026-12-19 22:34' },
      { name: '剧集-三体-S01E01.mp4', kind: 'file', size: '1.6 GB', date: '2026-12-18 20:15' },
      { name: '字幕-三体-S01E01.srt', kind: 'file', size: '68 KB', date: '2026-12-18 20:15' },
    ],
  },
  {
    name: '照片备份',
    kind: 'folder',
    size: '',
    date: '2026-12-15 21:40',
    children: [
      { name: 'IMG_20261224_103211.jpg', kind: 'file', size: '4.3 MB', date: '2026-12-24 10:32' },
      { name: 'IMG_20261223_180422.jpg', kind: 'file', size: '3.9 MB', date: '2026-12-23 18:04' },
      { name: '旅行合影.png', kind: 'file', size: '8.8 MB', date: '2026-12-20 15:20' },
      { name: '证件照-蓝底.jpg', kind: 'file', size: '1.2 MB', date: '2026-12-15 21:40' },
    ],
  },
  { name: '屏幕截图-2026-12-24.png', kind: 'file', size: '2.4 MB', date: '2026-12-24 14:08' },
  { name: '季度汇报-终稿.pdf', kind: 'file', size: '18.6 MB', date: '2026-12-23 16:32' },
  { name: '产品路线图-v3.xlsx', kind: 'file', size: '842 KB', date: '2026-12-22 11:47' },
  { name: '会议录音-1218.m4a', kind: 'file', size: '18.7 MB', date: '2026-12-20 19:05' },
  { name: '会议纪要-1218.docx', kind: 'file', size: '126 KB', date: '2026-12-20 17:20' },
  { name: '字体授权清单.txt', kind: 'file', size: '4.2 KB', date: '2026-12-19 10:03' },
  { name: '品牌素材包.zip', kind: 'file', size: '1.8 GB', date: '2026-12-18 09:56' },
]

interface DriverShortcut {
  key: string
  label: string
  driver: string
  hint: string
  mountPath: string
}

const DRIVER_SHORTCUTS: DriverShortcut[] = [
  { key: 'aliyun', label: '阿里云盘 Open', driver: 'AliyundriveOpen', hint: 'Refresh Token 授权', mountPath: '/阿里云盘' },
  { key: 'baidu', label: '百度网盘', driver: 'BaiduNetdisk', hint: 'Cookie 授权', mountPath: '/百度网盘' },
  { key: 'quark', label: '夸克网盘', driver: 'Quark', hint: 'Cookie 授权', mountPath: '/夸克网盘' },
  { key: 'onedrive', label: 'OneDrive', driver: 'Onedrive', hint: 'Microsoft OAuth', mountPath: '/OneDrive' },
  { key: 'webdav', label: 'WebDAV', driver: 'WebDav', hint: '通用协议', mountPath: '/WebDAV' },
  { key: 'smb', label: 'SMB', driver: 'SMB', hint: '局域网共享', mountPath: '/SMB' },
  { key: 's3', label: 'S3', driver: 'S3', hint: '对象存储', mountPath: '/S3' },
  { key: 'local', label: '本地目录', driver: 'Local', hint: '本机磁盘目录', mountPath: '/本地资料' },
]

const DRIVER_LABELS: Record<string, string> = {
  AliyundriveOpen: '阿里云盘 Open',
  BaiduNetdisk: '百度网盘',
  Quark: '夸克网盘',
  Onedrive: 'OneDrive',
  WebDav: 'WebDAV',
  SMB: 'SMB',
  S3: 'S3',
  Local: '本地目录',
}

const FIELD_LABELS: Record<string, string> = {
  mount_path: '挂载路径',
  order: '排序',
  remark: '显示名称',
  cache_expiration: '缓存时间（分钟）',
  custom_cache_policies: '自定义缓存策略',
  webdav_policy: 'WebDAV 策略',
  web_proxy: 'Web 代理',
  down_proxy_url: '下载代理地址',
  disable_proxy_sign: '禁用代理签名',
  proxy_range: '代理 Range',
  order_by: '排序字段',
  order_direction: '排序方向',
  extract_folder: '解压目录',
  disable_index: '禁用索引',
  enable_sign: '启用签名',
  seed_policy: '种子策略',
  root_folder_path: '本地目录',
  root_folder_id: '根目录 ID',
  refresh_token: 'Refresh Token',
  use_online_api: '使用在线 API',
  cookie: 'Cookie',
  url: '服务地址',
  username: '用户名',
  password: '密码',
  vendor: '服务商',
  host: '主机',
  share_name: '共享名称',
  endpoint: 'Endpoint',
  bucket: 'Bucket',
  access_key_id: 'Access Key ID',
  secret_access_key: 'Secret Access Key',
  is_sharepoint: 'SharePoint 站点',
}

const PROVIDER_DRIVER: Record<MountProvider, string> = {
  aliyun: 'AliyundriveOpen',
  baidu: 'BaiduNetdisk',
  quark: 'Quark',
  onedrive: 'Onedrive',
  webdav: 'WebDav',
  smb: 'SMB',
  s3: 'S3',
  local: 'Local',
  other: 'Local',
}

const WEBDAV_ADDRESS = 'http://127.0.0.1:5244'
const OPENLIST_STORAGE_CONSOLE = 'http://127.0.0.1:5244/@manage/storages'
const OPENLIST_DRIVER_DOCS = 'https://docs.oplist.org/guide/drivers/'

type TutorialKey = 'aliyun' | 'baidu' | 'quark' | 'onedrive' | 'webdav' | 'local' | 'other'

interface TutorialStep {
  title: string
  detail: string
}

interface TutorialAction {
  label: string
  href?: string
  kind?: 'folder'
}

interface DriverTutorial {
  key: TutorialKey
  tabLabel: string
  label: string
  badge: string
  summary: string
  mountPlaceholder: string
  steps: TutorialStep[]
  tips: string[]
  warning?: string
  actions: TutorialAction[]
  docUrl: string
  docLabel: string
}

const DRIVER_TUTORIALS: Record<TutorialKey, DriverTutorial> = {
  aliyun: {
    key: 'aliyun',
    tabLabel: '阿里云盘',
    label: '阿里云盘 Open',
    badge: 'OAuth 扫码',
    summary: '通过阿里云盘开放平台扫码授权，拿到 refresh_token 后即可挂载全盘或指定目录。',
    mountPlaceholder: '/阿里云盘',
    steps: [
      {
        title: '扫码授权',
        detail: '打开阿里云盘开放平台，用阿里云盘 App 扫码登录并确认授权，得到 refresh_token（一长串字符，不要带引号或空格）。',
      },
      {
        title: '填写 refresh_token',
        detail: '把 refresh_token 粘贴到左侧「Refresh Token」输入框；授权过期后需要重新扫码获取。',
      },
      {
        title: '按需指定根目录',
        detail: '浏览器打开阿里云盘网页版并进入目标目录，地址栏 /folder/ 后面那段就是 root_folder_id；不填或保持 root 即挂载整个网盘。',
      },
    ],
    tips: ['root_folder_id 保持默认 root 即挂载全盘。', '挂载路径填 /阿里云盘，保存时会自动补齐前导 /。'],
    warning: 'refresh_token 只保存在本机 OpenList 配置中，请勿粘贴到聊天或截图分享。',
    actions: [{ label: '打开阿里云盘开放平台（扫码授权）', href: 'https://open.aliyundrive.com/' }],
    docUrl: 'https://docs.oplist.org/guide/drivers/aliyundrive_open.html',
    docLabel: '阿里云盘 Open 官方文档',
  },
  baidu: {
    key: 'baidu',
    tabLabel: '百度网盘',
    label: '百度网盘',
    badge: 'OAuth / Cookie',
    summary: '推荐 OAuth 获取 refresh_token；也可以用含 BDUSS 的网页版 Cookie。',
    mountPlaceholder: '/百度网盘',
    steps: [
      {
        title: 'OAuth 获取 refresh_token',
        detail: '在 OpenList 后台「存储 → 添加」选择百度网盘，按提示进入百度 OAuth 授权页，登录后复制 refresh_token。',
      },
      {
        title: 'Cookie 方式（可选）',
        detail: '登录百度网盘网页版 → F12 → Network → 刷新页面 → 复制任一请求头里的完整 Cookie，必须包含 BDUSS。',
      },
      {
        title: '根路径与下载差异',
        detail: '根路径默认 /，保持默认即挂载全盘。百度下载接口受 PCS 限速影响，大文件建议在高级选项配置下载代理地址。',
      },
    ],
    tips: ['百度网盘第三方客户端普遍限速，下载体验取决于账号与代理。', '切换账号后 refresh_token 与 Cookie 会同时失效，需要重新获取。'],
    actions: [{ label: '查看百度网盘官方文档', href: 'https://docs.oplist.org/guide/drivers/baidu_netdisk.html' }],
    docUrl: 'https://docs.oplist.org/guide/drivers/baidu_netdisk.html',
    docLabel: '百度网盘官方文档',
  },
  quark: {
    key: 'quark',
    tabLabel: '夸克 · UC',
    label: '夸克 / UC 网盘',
    badge: 'Cookie 授权',
    summary: '夸克与 UC 共用一套 Cookie 取法，三步就能拿到网页版凭证。',
    mountPlaceholder: '/夸克网盘',
    steps: [
      {
        title: '登录网页版',
        detail: '在浏览器打开夸克网盘（或 UC 网盘）网页版并完成手机号 / 扫码登录。',
      },
      {
        title: '打开开发者工具',
        detail: '按 F12 打开开发者工具，切到 Network（网络）面板，然后刷新页面。',
      },
      {
        title: '复制请求头 Cookie',
        detail: '点开任意一条请求，在 Request Headers 里找到 Cookie，整段复制到左侧「Cookie」输入框。',
      },
    ],
    tips: ['root_folder_id 填 0 表示根目录，保持默认 0 即挂载全盘。', 'Cookie 有时效，失效后重新执行上面三步即可。'],
    warning: '夸克 / UC 的 Cookie 等同登录凭证，不要发给他人。',
    actions: [{ label: '查看夸克网盘官方文档', href: 'https://docs.oplist.org/guide/drivers/quark.html' }],
    docUrl: 'https://docs.oplist.org/guide/drivers/quark.html',
    docLabel: '夸克网盘官方文档',
  },
  onedrive: {
    key: 'onedrive',
    tabLabel: 'OneDrive',
    label: 'OneDrive',
    badge: 'Microsoft OAuth',
    summary: '通过 OpenList OAuth 辅助工具授权，注意区分国际版与世纪互联。',
    mountPlaceholder: '/OneDrive',
    steps: [
      {
        title: '打开 OAuth 辅助工具',
        detail: '在 OpenList 后台「存储 → 添加」选择 OneDrive，点击 OAuth 授权入口，或打开 OpenList OAuth 辅助工具。',
      },
      {
        title: '选择账号类型',
        detail: '国际版直接登录 Microsoft 账号；世纪互联（21Vianet）请在辅助工具里选择「世纪互联」再登录，两者授权端点不同。',
      },
      {
        title: '复制 refresh_token',
        detail: '授权完成后复制 refresh_token；如果要挂载 SharePoint 站点，再打开左侧「SharePoint 站点」开关。',
      },
    ],
    tips: ['国际版与世纪互联的 token 不能混用，选错会提示 invalid refresh_token。', '组织账号可能要求管理员同意权限，个人账号一般可直接授权。'],
    actions: [{ label: '打开 OpenList OAuth 辅助工具', href: 'https://docs.oplist.org/guide/drivers/onedrive.html' }],
    docUrl: 'https://docs.oplist.org/guide/drivers/onedrive.html',
    docLabel: 'OneDrive 官方文档',
  },
  webdav: {
    key: 'webdav',
    tabLabel: 'WebDAV',
    label: 'WebDAV',
    badge: '通用协议',
    summary: '坚果云、群晖等标准 WebDAV 服务都可以直接接入。',
    mountPlaceholder: '/WebDAV',
    steps: [
      {
        title: '坚果云',
        detail: '打开「账户设置 → 安全选项 → 第三方应用管理」，添加应用后得到应用密码；URL 形如 https://dav.jianguoyun.com/dav/。',
      },
      {
        title: '群晖 NAS',
        detail: '在「套件中心 → WebDAV Server」启用服务；URL 形如 http://192.168.1.10:5005/（HTTPS 端口 5006）。',
      },
      {
        title: '填写账号密码',
        detail: '用户名 / 密码填服务方账号；坚果云必须使用应用密码，不能用登录密码。',
      },
    ],
    tips: ['坚果云地址末尾必须带 /dav/，否则会 404。', '群晖若启用了两步验证，需要在账户里单独生成应用密码。'],
    warning: '坚果云必须使用「应用密码」，直接填登录密码会返回 401。',
    actions: [],
    docUrl: 'https://docs.oplist.org/guide/drivers/webdav.html',
    docLabel: 'WebDAV 官方文档',
  },
  local: {
    key: 'local',
    tabLabel: '本地目录',
    label: '本地目录',
    badge: '本机磁盘',
    summary: '把本机文件夹挂载进 OpenList，像浏览网盘一样浏览本地磁盘。',
    mountPlaceholder: '/本地资料',
    steps: [
      {
        title: '选择文件夹',
        detail: '点下方或左侧「选择文件夹」，调用系统目录选择器，选中本机目录（例如 D:\\Media）。',
      },
      {
        title: '确认挂载路径',
        detail: '挂载路径填 /本地资料 这类虚拟路径；OpenList 只代理该目录，不会复制文件。',
      },
      {
        title: '按需只读',
        detail: '如果只想浏览不想修改，请把目录权限设为只读后再挂载。',
      },
    ],
    tips: ['路径支持中文，但建议避免超长目录。', '系统目录选择器返回的绝对路径会直接填入「本地目录」字段。'],
    actions: [{ label: '选择文件夹', kind: 'folder' }],
    docUrl: 'https://docs.oplist.org/guide/drivers/local.html',
    docLabel: '本地存储官方文档',
  },
  other: {
    key: 'other',
    tabLabel: '其他网盘',
    label: '其他 OpenList 驱动',
    badge: '更多驱动',
    summary: '115、123、PikPak 等驱动没有快捷卡，但都能在 OpenList 全量驱动里找到。',
    mountPlaceholder: '/我的网盘',
    steps: [
      {
        title: '115 网盘',
        detail: '在 OpenList 后台「存储 → 添加」搜索 115，按文档填写 Cookie 或开放平台凭证。',
      },
      {
        title: '123 云盘',
        detail: '搜索 123 云盘驱动，使用账号密码或 Token 授权；直链需要在后台开启对应下载接口。',
      },
      {
        title: 'PikPak',
        detail: '搜索 PikPak 驱动，填写账号密码；部分网络环境需要先给 OpenList 配置代理。',
      },
    ],
    tips: ['所有 OpenList 内置驱动都可以在「全量驱动」搜索框里按驱动名找到。', '新驱动接入前建议先在浏览器打开 OpenList 后台确认能正常列出目录。'],
    actions: [],
    docUrl: OPENLIST_DRIVER_DOCS,
    docLabel: 'OpenList 官方驱动文档',
  },
}

const ROOT_FIELD_NAMES = new Set(['root_folder_id', 'root_folder_path', 'root_path', 'root_folder'])

const DRIVER_FIELD_DEFAULTS: Record<string, Record<string, string>> = {
  AliyundriveOpen: { root_folder_id: 'root' },
  Quark: { root_folder_id: '0' },
  UC: { root_folder_id: '0' },
  BaiduNetdisk: { root_folder_path: '/' },
  Onedrive: { root_folder_path: '/' },
}

function tutorialKeyForDriver(driver?: string): TutorialKey {
  const normalized = (driver ?? '').toLowerCase()
  if (normalized.includes('aliyun')) return 'aliyun'
  if (normalized.includes('baidu')) return 'baidu'
  if (normalized.includes('quark') || normalized === 'uc' || normalized.endsWith('uc')) return 'quark'
  if (normalized.includes('onedrive')) return 'onedrive'
  if (normalized.includes('webdav')) return 'webdav'
  if (normalized.includes('local')) return 'local'
  return 'other'
}

function tutorialForDriver(driver?: string): DriverTutorial {
  return DRIVER_TUTORIALS[tutorialKeyForDriver(driver)]
}

function normalizeMountPath(value: string): string {
  const normalized = value.trim().replace(/\\/g, '/')
  if (!normalized) return ''
  const collapsed = normalized.replace(/\/{2,}/g, '/')
  return collapsed.startsWith('/') ? collapsed : `/${collapsed}`
}

function mountPathIssue(value: string, mounts: Mount[], editingId?: string): string | null {
  const normalized = normalizeMountPath(value)
  if (!normalized) return null
  const conflict = mounts.find(
    (mount) => mount.id !== editingId && normalizeMountPath(mount.mountPath ?? '') === normalized,
  )
  return conflict ? `挂载路径冲突：${normalized} 已被「${conflict.name}」占用，请换一个路径。` : null
}

function credentialFieldIssue(field: OpenListDriverField, value: DriverFormValue, driver?: string): string | null {
  if (field.name !== 'refresh_token' && field.name !== 'cookie') return null
  const text = String(value ?? '').trim()
  if (!text) return null
  if (/invalid|expired|过期|失效/i.test(text)) {
    return field.name === 'refresh_token'
      ? 'Refresh Token 无效或已过期，请重新完成 OAuth 授权。'
      : 'Cookie 已失效，请重新登录网页版后复制完整 Cookie。'
  }
  if (
    field.name === 'cookie' &&
    /baidu/i.test(driver ?? '') &&
    /bduss/i.test(text) === false &&
    text.length > 30
  ) {
    return '百度网盘 Cookie 必须包含 BDUSS；请复制完整请求头 Cookie。'
  }
  return null
}

interface LocalizedMountError {
  title: string
  hint: string
  raw: string
}

function localizeMountError(raw: string, context?: { mountPath?: string }): LocalizedMountError {
  const lower = raw.toLowerCase()
  const path = context?.mountPath ? normalizeMountPath(context.mountPath) : ''
  if (/invalid[_ ]?refresh[_ ]?token|invalid_grant|refresh token.*(invalid|expired)/i.test(lower)) {
    return {
      title: 'Refresh Token 无效或已过期',
      hint: '请重新完成 OAuth 授权后复制新的 refresh_token，注意不要带引号、空格或换行。',
      raw,
    }
  }
  if (/cookie/.test(lower) && /(invalid|expired|失效|过期|bduss)/i.test(lower)) {
    return {
      title: 'Cookie 已失效或缺少关键字段',
      hint: '请重新登录网页版，按 F12 → Network → 刷新页面，复制请求头里的完整 Cookie（百度需包含 BDUSS）。',
      raw,
    }
  }
  if (/mount[_ ]?path/.test(lower) && /(conflict|exist|duplicate|already|occupied)/i.test(lower)) {
    return {
      title: '挂载路径冲突',
      hint: path
        ? `路径 ${path} 已被其他挂载占用，请换成 ${path}-2 这类不重复的路径。`
        : '该挂载路径已被其他挂载占用，请换一个不重复的路径。',
      raw,
    }
  }
  if (
    /openlist/.test(lower) &&
    /(not running|not started|unavailable|connection refused|econnrefused|127\.0\.0\.1:5244)/i.test(lower)
  ) {
    return {
      title: 'OpenList 服务未运行或无法连接',
      hint: '请先在页面顶部启动 OpenList，确认 127.0.0.1:5244 可以访问后再保存挂载。',
      raw,
    }
  }
  if (/401|unauthorized/.test(lower)) {
    return {
      title: '授权被拒绝（401）',
      hint: '凭证可能已过期，请重新获取 refresh_token 或 Cookie；如果 OpenList 管理密码刚变更，请重启服务后再试。',
      raw,
    }
  }
  if (/(timeout|timed out|超时)/i.test(lower)) {
    return {
      title: '连接超时',
      hint: '请检查网络、代理设置和网盘地址；确认 OpenList 自身能打开对应网盘后再保存。',
      raw,
    }
  }
  return {
    title: '保存挂载失败',
    hint: '请检查驱动参数是否完整；下方可展开原始错误摘要，或查看 OpenList 日志定位。',
    raw,
  }
}

/**
 * Modal 通过 portal 挂到 body，不在 #ut-main 的容器查询作用域内，
 * 所以这里直接测量主内容容器宽度，确保分屏 / 760px 窗口下和页面其它区域同步折叠。
 */
function useMainContainerNarrow(breakpoint = 760): boolean {
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const read = () => {
      const container = document.getElementById('ut-main')
      const width = container ? container.clientWidth : window.innerWidth
      setNarrow(width < breakpoint)
    }
    read()
    const container = document.getElementById('ut-main')
    if (!container) {
      window.addEventListener('resize', read)
      return () => window.removeEventListener('resize', read)
    }
    const observer = new ResizeObserver(read)
    observer.observe(container)
    return () => observer.disconnect()
  }, [breakpoint])
  return narrow
}

function openExternal(url: string) {
  try {
    window.open(url, '_blank', 'noopener,noreferrer')
  } catch {
    /* 浏览器拦截弹窗时静默失败，页面仍展示可复制的地址 */
  }
}

function fmtCapacity(gb: number): string {
  if (!Number.isFinite(gb)) return '—'
  const value = gb >= 1024 ? gb / 1024 : gb
  const unit = gb >= 1024 ? 'TB' : 'GB'
  return `${Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1)} ${unit}`
}

/** OpenList 的版本字符串可能夹带 `(Commit: …) - Frontend…` 等构建信息，只保留首个 semver。 */
function formatOpenListVersion(raw?: string | null): string {
  if (!raw) return ''
  const match = raw.match(/(\d+\.\d+\.\d+)/)
  return match ? `v${match[1]}` : ''
}

function fmtBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`
}

function inferProvider(driver: string): MountProvider {
  const normalized = driver.toLowerCase()
  if (normalized.includes('aliyun') || normalized.includes('aliyundrive')) return 'aliyun'
  if (normalized.includes('baidu')) return 'baidu'
  if (normalized.includes('quark')) return 'quark'
  if (normalized.includes('onedrive')) return 'onedrive'
  if (normalized.includes('webdav')) return 'webdav'
  if (normalized.includes('smb') || normalized.includes('samba')) return 'smb'
  if (normalized.includes('s3')) return 's3'
  if (normalized.includes('local')) return 'local'
  return 'other'
}

function mapCloudStorage(storage: CloudStorage): Mount {
  const driver = storage.driver || '未知驱动'
  const status: MountStatus = storage.disabled
    ? 'offline'
    : storage.status === 'work' || storage.status === 'online'
      ? 'online'
      : storage.status === 'disabled'
        ? 'offline'
        : storage.status
          ? 'error'
          : 'syncing'
  return {
    id: storage.id,
    name: storage.remark.trim() || storage.mountPath,
    kind: driver,
    provider: inferProvider(driver),
    status,
    usedGB: storage.usedSpace / 1024 ** 3,
    totalGB: storage.totalSpace / 1024 ** 3,
    mountPath: storage.mountPath,
    disabled: storage.disabled,
    error: storage.error ?? (status === 'error' ? storage.status : null),
    storage,
  }
}

type DriverFormValue = string | boolean | number

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function driverFieldKey(field: OpenListDriverField): string {
  return `${field.group}:${field.name}`
}

function driverDisplayName(info: OpenListDriverInfo): string {
  return DRIVER_LABELS[info.driver] ?? info.name ?? info.driver
}

function driverFieldLabel(field: OpenListDriverField): string {
  return FIELD_LABELS[field.name] ?? field.name
}

function driverSelectOptions(field: OpenListDriverField): string[] {
  return field.options
    .split(',')
    .map((option) => option.trim())
    .filter(Boolean)
}

function defaultDriverFieldValue(field: OpenListDriverField): DriverFormValue {
  if (field.type === 'boolean') return field.default === 'true'
  if (field.type === 'number') {
    const parsed = Number(field.default)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return field.default
}

function coerceDriverFieldValue(field: OpenListDriverField, value: unknown): DriverFormValue {
  if (field.type === 'boolean') {
    if (typeof value === 'boolean') return value
    return String(value).toLowerCase() === 'true'
  }
  if (field.type === 'number') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

function storageAddition(storage?: CloudStorage | null): Record<string, unknown> {
  const raw = isRecord(storage?.raw) ? storage.raw : {}
  const addition = raw['addition']
  if (isRecord(addition)) return addition
  if (typeof addition === 'string' && addition.trim()) {
    try {
      const parsed: unknown = JSON.parse(addition)
      return isRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }
  return {}
}

function buildDriverFormValues(
  info: OpenListDriverInfo,
  storage?: CloudStorage | null,
  shortcutLabel?: string,
): Record<string, DriverFormValue> {
  const raw = isRecord(storage?.raw) ? storage.raw : {}
  const addition = storageAddition(storage)
  const values: Record<string, DriverFormValue> = {}
  const tutorial = tutorialForDriver(info.driver)
  const overrides = DRIVER_FIELD_DEFAULTS[info.driver] ?? {}
  for (const field of info.fields) {
    let value = defaultDriverFieldValue(field)
    if (!storage && overrides[field.name] !== undefined && String(field.default).trim() === '') {
      value = overrides[field.name]
    }
    if (storage) {
      const source = field.group === 'additional' ? addition[field.name] : raw[field.name]
      if (source !== undefined && source !== null) {
        value = coerceDriverFieldValue(field, source)
      }
    } else if (field.name === 'mount_path' && !field.default) {
      value = tutorial.mountPlaceholder || `/${shortcutLabel || driverDisplayName(info)}`
    } else if (field.name === 'remark' && !field.default) {
      value = shortcutLabel || driverDisplayName(info)
    }
    values[driverFieldKey(field)] = value
  }
  return values
}

function buildStoragePayload(
  info: OpenListDriverInfo,
  values: Record<string, DriverFormValue>,
  disabled: boolean,
  storage?: CloudStorage | null,
): Record<string, unknown> {
  const raw = isRecord(storage?.raw) ? storage.raw : {}
  const payload: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (['id', 'modified', 'mount_details', 'status'].includes(key)) continue
    payload[key] = value
  }
  const addition: Record<string, unknown> = {}
  for (const field of info.fields) {
    const value = values[driverFieldKey(field)] ?? defaultDriverFieldValue(field)
    if (field.group === 'additional') {
      addition[field.name] = value
    } else {
      payload[field.name] = value
    }
  }
  payload.driver = info.driver
  payload.mount_path = String(payload.mount_path ?? storage?.mountPath ?? '/')
  payload.addition = JSON.stringify(addition)
  payload.disabled = disabled
  payload.status = disabled ? 'disabled' : 'work'
  return payload
}

function mountAsStorage(mount: Mount): CloudStorage {
  return {
    id: mount.id,
    mountPath: mount.mountPath ?? '/',
    driver: mount.storage?.driver ?? PROVIDER_DRIVER[mount.provider],
    status: mount.status,
    order: 0,
    remark: mount.name,
    disabled: Boolean(mount.disabled),
    totalSpace: 0,
    usedSpace: 0,
    error: mount.error ?? null,
    raw: {},
  }
}

function mapCloudFile(item: CloudFileItem): FileNode {
  return {
    name: item.name,
    kind: item.isDir ? 'folder' : 'file',
    size: item.isDir ? '' : fmtBytes(item.size),
    date: item.modified ? item.modified.replace('T', ' ').slice(0, 16) : '—',
    path: item.path,
  }
}

function joinPath(base: string, relative: string): string {
  const head = base.replace(/\/+$/, '')
  const tail = relative.replace(/^\/+/, '')
  return head ? `${head}/${tail}` : `/${tail}`
}

function copyText(text: string) {
  try {
    const clip = navigator.clipboard
    if (clip) void clip.writeText(text).catch(() => undefined)
  } catch {
    /* 无剪贴板权限的环境下静默失败，toast 仍提示原型演示 */
  }
}

function MountGlyph({ provider }: { provider: MountProvider }) {
  if (provider === 'local') return <HardDrive className="h-4 w-4" />
  if (provider === 'onedrive' || provider === 'webdav') return <CloudUpload className="h-4 w-4" />
  return <Cloud className="h-4 w-4" />
}

function FileGlyph({ node }: { node: FileNode }) {
  if (node.kind === 'folder') return <Folder className="h-4 w-4 text-primary" />
  const ext = node.name.split('.').pop()?.toLowerCase() ?? ''
  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) return <FileImage className="h-4 w-4" />
  if (['zip', 'rar', '7z'].includes(ext)) return <FileArchive className="h-4 w-4" />
  if (['xlsx', 'xls', 'csv'].includes(ext)) return <FileSpreadsheet className="h-4 w-4" />
  if (['mp3', 'm4a', 'wav', 'flac'].includes(ext)) return <FileAudio className="h-4 w-4" />
  if (['pdf', 'docx', 'txt', 'md', 'srt'].includes(ext)) return <FileText className="h-4 w-4" />
  return <File className="h-4 w-4" />
}

function CredentialTutorialBody({
  tutorial,
  localPath,
  onPickFolder,
  onOpenConsole,
  showOtherDrives = true,
}: {
  tutorial: DriverTutorial
  localPath?: string
  onPickFolder?: () => void
  onOpenConsole: () => void
  showOtherDrives?: boolean
}) {
  return (
    <div className="space-y-3" data-testid="cloud-tutorial-content" data-tutorial-key={tutorial.key}>
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[13.5px] font-medium text-ink">{tutorial.label}</h3>
          <Badge tone="outline">{tutorial.badge}</Badge>
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-muted">{tutorial.summary}</p>
      </div>

      {tutorial.actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {tutorial.actions.map((action) => (
            <Button
              key={action.label}
              variant="secondary"
              size="sm"
              onClick={() => {
                if (action.kind === 'folder') {
                  onPickFolder?.()
                } else if (action.href) {
                  openExternal(action.href)
                }
              }}
            >
              {action.kind === 'folder' ? <FolderOpen className="h-3.5 w-3.5" /> : <ExternalLink className="h-3.5 w-3.5" />}
              {action.label}
            </Button>
          ))}
        </div>
      )}

      {localPath && (
        <p className="break-all rounded-md bg-surface-soft px-2.5 py-1.5 font-mono text-[11px] text-muted">
          已选择：{localPath}
        </p>
      )}

      <ol className="space-y-3">
        {tutorial.steps.map((step, index) => (
          <li key={step.title} className="flex gap-2.5">
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-cream-strong text-[11px] font-medium text-ink">
              {index + 1}
            </span>
            <div className="min-w-0">
              <p className="text-[12.5px] font-medium text-ink">{step.title}</p>
              <p className="mt-0.5 text-[11.8px] leading-relaxed text-muted">{step.detail}</p>
            </div>
          </li>
        ))}
      </ol>

      {tutorial.warning && (
        <div className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
          <p className="text-[11.5px] leading-relaxed text-ink">{tutorial.warning}</p>
        </div>
      )}

      <div className="rounded-md bg-surface-soft px-3 py-2.5">
        <div className="text-[11.5px] font-medium text-ink">小提示</div>
        <ul className="mt-1 space-y-1">
          {tutorial.tips.map((tip) => (
            <li key={tip} className="flex gap-1.5 text-[11.5px] leading-relaxed text-muted">
              <span className="text-muted-soft">·</span>
              <span className="min-w-0">{tip}</span>
            </li>
          ))}
        </ul>
      </div>

      <button
        type="button"
        onClick={() => openExternal(tutorial.docUrl)}
        className="inline-flex items-center gap-1 text-[11.5px] text-primary hover:underline"
      >
        <ExternalLink className="h-3 w-3" />
        {tutorial.docLabel}
      </button>

      {showOtherDrives && (
        <div className="rounded-md border border-dashed border-hairline px-3 py-2.5" data-testid="cloud-tutorial-others">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-ink">
            <KeyRound className="h-3.5 w-3.5 text-muted" />
            配置其他网盘
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
            115 / 123 / PikPak 等没有快捷入口的驱动，请在 OpenList 后台「存储 → 添加」中按驱动名搜索。
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={onOpenConsole}>
              <ExternalLink className="h-3.5 w-3.5" />
              打开 OpenList 后台存储页
            </Button>
            <button
              type="button"
              onClick={() => openExternal(OPENLIST_DRIVER_DOCS)}
              className="inline-flex items-center gap-1 text-[11.5px] text-primary hover:underline"
            >
              <ExternalLink className="h-3 w-3" />
              官方驱动文档
            </button>
          </div>
          <p className="mt-1.5 break-all font-mono text-[10.5px] text-muted-soft">{OPENLIST_STORAGE_CONSOLE}</p>
        </div>
      )}
    </div>
  )
}

export function CloudDrive() {
  const realMode = isTauri()
  const { toast } = useApp()
  const [demoMounts, setDemoMounts] = useState<Mount[]>(INITIAL_MOUNTS)
  const [realMounts, setRealMounts] = useState<Mount[]>([])
  const [activeId, setActiveId] = useState(realMode ? '' : 'ali')
  const [trail, setTrail] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [webdavOn, setWebdavOn] = useState(true)
  const [addOpen, setAddOpen] = useState(false)
  const [editingMount, setEditingMount] = useState<Mount | null>(null)
  const [drivers, setDrivers] = useState<OpenListDriverInfo[]>([])
  const [driversLoading, setDriversLoading] = useState(false)
  const [driversError, setDriversError] = useState<string | null>(null)
  const [driverQuery, setDriverQuery] = useState('')
  const [selectedDriver, setSelectedDriver] = useState('')
  const [fieldValues, setFieldValues] = useState<Record<string, DriverFormValue>>({})
  const [mountDisabled, setMountDisabled] = useState(false)
  const [formBusy, setFormBusy] = useState(false)
  const [formError, setFormError] = useState<{ title: string; hint?: string; raw?: string } | null>(null)
  const [tutorialOpen, setTutorialOpen] = useState(false)
  const [tutorialTab, setTutorialTab] = useState<string>('aliyun')
  const [showTutorialPanel, setShowTutorialPanel] = useState(true)
  const [busyMountId, setBusyMountId] = useState<string | null>(null)
  const [pendingDeleteMount, setPendingDeleteMount] = useState<Mount | null>(null)
  const [webdavBusy, setWebdavBusy] = useState(false)
  const [cloudState, setCloudState] = useState<CloudDriveState | null>(null)
  const [serverBusy, setServerBusy] = useState(false)
  const [realPath, setRealPath] = useState('')
  const [realNodes, setRealNodes] = useState<FileNode[]>([])
  const [realTotal, setRealTotal] = useState(0)
  const [realProvider, setRealProvider] = useState('')
  const [realReadOnly, setRealReadOnly] = useState(false)
  const [realLoading, setRealLoading] = useState(false)
  const loadSeq = useRef(0)
  const narrowMain = useMainContainerNarrow()

  const mounts = realMode ? realMounts : demoMounts

  const activeMount = mounts.find((m) => m.id === activeId) ?? mounts[0]

  const selectedInfo = useMemo(
    () => drivers.find((driver) => driver.driver === selectedDriver),
    [drivers, selectedDriver],
  )
  const selectedTutorial = useMemo(
    () => (selectedDriver ? tutorialForDriver(selectedDriver) : null),
    [selectedDriver],
  )

  const filteredDrivers = useMemo(() => {
    const keyword = driverQuery.trim().toLowerCase()
    if (!keyword) return drivers
    return drivers.filter((driver) =>
      `${driver.driver} ${driver.name} ${driver.description}`.toLowerCase().includes(keyword),
    )
  }, [drivers, driverQuery])

  const driverCoreFields = useMemo(
    () =>
      selectedInfo?.fields.filter(
        (field) => field.group === 'common' && ['mount_path', 'order', 'remark'].includes(field.name),
      ) ?? [],
    [selectedInfo],
  )
  const driverAdditionalFields = useMemo(
    () => selectedInfo?.fields.filter((field) => field.group === 'additional') ?? [],
    [selectedInfo],
  )
  const driverAdvancedFields = useMemo(
    () =>
      selectedInfo?.fields.filter(
        (field) => field.group === 'common' && !['mount_path', 'order', 'remark'].includes(field.name),
      ) ?? [],
    [selectedInfo],
  )

  const applyMounts = useCallback((list: CloudStorage[]) => {
    const mapped = list.map(mapCloudStorage)
    setRealMounts(mapped)
    setActiveId((prev) => (mapped.some((m) => m.id === prev) ? prev : mapped[0]?.id ?? ''))
  }, [])

  const reloadMounts = useCallback(async () => {
    applyMounts(await bridge.cloud.listMounts())
  }, [applyMounts])

  useEffect(() => {
    if (!realMode) return
    let active = true
    let stop: (() => void) | undefined
    const apply = (state: CloudDriveState) => {
      if (!active) return
      setCloudState(state)
      if (state.running) {
        void reloadMounts().catch(() => undefined)
      } else {
        setRealMounts([])
        setRealNodes([])
        setRealTotal(0)
        setActiveId('')
        setRealPath('')
      }
    }
    void bridge.cloud
      .getState()
      .then(apply)
      .catch((err: unknown) => {
        if (active) toast(`读取 OpenList 状态失败：${String(err)}`, 'error')
      })
    void bridge.cloud
      .onStatus(apply)
      .then((off) => (stop = off))
      .catch(() => undefined)
    return () => {
      active = false
      stop?.()
    }
  }, [realMode, reloadMounts, toast])

  useEffect(() => {
    if (!realMode) return
    if (!activeMount) {
      setRealPath('')
      return
    }
    setRealPath(activeMount.mountPath ?? '')
  }, [realMode, activeId, activeMount?.mountPath])

  // 驱动列表到位后按 schema 回填默认值；编辑时从 storage.raw/addition 回填。
  useEffect(() => {
    if (!addOpen || !selectedDriver) return
    const info = drivers.find((driver) => driver.driver === selectedDriver)
    if (!info) return
    const shortcut = DRIVER_SHORTCUTS.find((item) => item.driver === selectedDriver)
    const storage = editingMount ? editingMount.storage ?? mountAsStorage(editingMount) : undefined
    setFieldValues(buildDriverFormValues(info, storage, shortcut?.label))
  }, [addOpen, drivers, selectedDriver, editingMount])

  const loadRealDir = useCallback(
    async (path: string, refresh = false): Promise<boolean> => {
      if (!realMode || !path) return false
      const keyword = query.trim()
      const seq = ++loadSeq.current
      setRealLoading(true)
      try {
        if (keyword) {
          const result = await bridge.cloud.search({ keyword, path, page: 1, perPage: 100 })
          if (seq !== loadSeq.current) return false
          setRealNodes(result.content.map(mapCloudFile))
          setRealTotal(result.total)
        } else {
          const result = await bridge.cloud.listDir({ path, page: 1, perPage: 100, refresh })
          if (seq !== loadSeq.current) return false
          setRealNodes(result.content.map(mapCloudFile))
          setRealTotal(result.total)
          setRealProvider(result.provider)
          setRealReadOnly(result.readOnly)
        }
        return true
      } catch (err) {
        if (seq === loadSeq.current) {
          toast(`读取目录失败：${String(err)}`, 'error')
          setRealNodes([])
          setRealTotal(0)
        }
        return false
      } finally {
        if (seq === loadSeq.current) setRealLoading(false)
      }
    },
    [realMode, query, toast],
  )

  useEffect(() => {
    if (!realMode || !realPath || !cloudState?.running) return
    const timer = window.setTimeout(() => {
      void loadRealDir(realPath)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [realMode, realPath, cloudState?.running, loadRealDir])

  const currentNodes = useMemo(() => {
    if (realMode) return realNodes
    let nodes = FILE_TREE
    for (const name of trail) {
      const folder = nodes.find((n) => n.name === name && n.kind === 'folder')
      nodes = folder?.children ?? []
    }
    return nodes
  }, [realMode, realNodes, trail])

  const visibleNodes = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q || realMode) return currentNodes
    return currentNodes.filter((n) => n.name.toLowerCase().includes(q))
  }, [currentNodes, query, realMode])

  const realSegments = useMemo(() => {
    if (!realMode || !realPath) return []
    const base = activeMount?.mountPath ?? ''
    const relative = base && realPath.startsWith(base) ? realPath.slice(base.length) : realPath
    return relative.split('/').filter(Boolean)
  }, [realMode, realPath, activeMount?.mountPath])

  const breadcrumbItems = realMode
    ? [
        {
          label: activeMount?.name ?? '根目录',
          active: realSegments.length === 0,
          onClick: () => setRealPath(activeMount?.mountPath ?? ''),
        },
        ...realSegments.map((segment, index) => ({
          label: segment,
          active: index === realSegments.length - 1,
          onClick: () => setRealPath(joinPath(activeMount?.mountPath ?? '', realSegments.slice(0, index + 1).join('/'))),
        })),
      ]
    : [
        { label: activeMount?.name ?? '根目录', active: trail.length === 0, onClick: () => setTrail([]) },
        ...trail.map((name, index) => ({
          label: name,
          active: index === trail.length - 1,
          onClick: () => setTrail(trail.slice(0, index + 1)),
        })),
      ]

  const webdavActive = realMode ? Boolean(cloudState?.running && cloudState?.webdavEnabled) : webdavOn
  const webdavAddress = realMode ? cloudState?.webdavUrl || cloudState?.listenUrl || WEBDAV_ADDRESS : WEBDAV_ADDRESS
  const webdavPort = realMode ? cloudState?.port ?? 5244 : 5244
  const openlistVersion = formatOpenListVersion(cloudState?.version)

  const totalGB = mounts.reduce((sum, m) => sum + m.totalGB, 0)
  const usedGB = mounts.reduce((sum, m) => sum + m.usedGB, 0)
  const usagePct = totalGB > 0 ? Math.round((usedGB / totalGB) * 100) : 0
  const onlineCount = mounts.filter((m) => m.status === 'online').length
  const syncingCount = mounts.filter((m) => m.status === 'syncing').length
  const offlineCount = mounts.filter((m) => m.status === 'offline').length
  const folderCount = currentNodes.filter((n) => n.kind === 'folder').length
  const fileCount = currentNodes.length - folderCount

  const overview = [
    { label: '已挂载', value: String(mounts.length), sub: '个存储源' },
    {
      label: '在线挂载',
      value: `${onlineCount} / ${mounts.length}`,
      sub:
        syncingCount > 0 || offlineCount > 0
          ? [syncingCount > 0 ? `${syncingCount} 个同步中` : '', offlineCount > 0 ? `${offlineCount} 个离线` : '']
              .filter(Boolean)
              .join(' · ')
          : '全部在线',
    },
    { label: '总容量', value: fmtCapacity(totalGB), sub: 'OpenList 聚合' },
    { label: '已用空间', value: `${usagePct}%`, sub: fmtCapacity(usedGB) },
  ]

  const selectMount = (id: string) => {
    setActiveId(id)
    setTrail([])
    setQuery('')
    if (realMode) {
      const mount = mounts.find((m) => m.id === id)
      setRealPath(mount?.mountPath ?? '')
    }
  }

  const enterFolder = (node: FileNode) => {
    if (node.kind !== 'folder') return
    if (realMode) {
      if (node.path) setRealPath(node.path)
      setQuery('')
      return
    }
    setTrail((prev) => [...prev, node.name])
    setQuery('')
  }

  const copyDirectLink = (node: FileNode) => {
    if (realMode) {
      if (!node.path) {
        toast('无法定位该文件的网盘路径', 'warning')
        return
      }
      void bridge.cloud
        .getLink(node.path)
        .then((link) => {
          copyText(link.rawUrl)
          toast(`已复制直链：${node.name}`, 'success')
        })
        .catch((err: unknown) => toast(`获取直链失败：${String(err)}`, 'error'))
      return
    }
    const link = `https://drive.useful-tool.local/${activeMount.id}/${[...trail, node.name].join('/')}`
    copyText(link)
    toast(`已复制直链：${node.name}`, 'success')
  }

  const runServerAction = async (action: 'start' | 'stop' | 'restart') => {
    setServerBusy(true)
    try {
      const state =
        action === 'start'
          ? await bridge.cloud.start()
          : action === 'stop'
            ? await bridge.cloud.stop()
            : await bridge.cloud.restart()
      setCloudState(state)
      if (state.running) {
        await reloadMounts().catch(() => undefined)
        toast(action === 'start' ? 'OpenList 已启动' : 'OpenList 已重启', 'success')
      } else {
        setRealMounts([])
        setRealNodes([])
        setRealTotal(0)
        setActiveId('')
        setRealPath('')
        toast('OpenList 已停止', 'info')
      }
    } catch (err) {
      toast(`OpenList ${action === 'start' ? '启动' : action === 'stop' ? '停止' : '重启'}失败：${String(err)}`, 'error')
    } finally {
      setServerBusy(false)
    }
  }

  const loadDrivers = useCallback(async () => {
    setDriversLoading(true)
    setDriversError(null)
    try {
      setDrivers(await bridge.cloud.driverList())
    } catch (err) {
      setDrivers([])
      setDriversError(String(err))
    } finally {
      setDriversLoading(false)
    }
  }, [])

  const openAddDialog = () => {
    setEditingMount(null)
    setSelectedDriver('')
    setFieldValues({})
    setDriverQuery('')
    setFormError(null)
    setMountDisabled(false)
    setShowTutorialPanel(true)
    setAddOpen(true)
    void loadDrivers()
  }

  const openEditDialog = (mount: Mount) => {
    const driver = mount.storage?.driver ?? PROVIDER_DRIVER[mount.provider]
    setEditingMount(mount)
    setSelectedDriver(driver)
    setFieldValues({})
    setDriverQuery('')
    setFormError(null)
    setMountDisabled(Boolean(mount.disabled))
    setShowTutorialPanel(true)
    setTutorialTab(tutorialKeyForDriver(driver))
    setAddOpen(true)
    void loadDrivers()
  }

  const chooseDriver = (info: OpenListDriverInfo) => {
    setSelectedDriver(info.driver)
    setDriverQuery('')
    setFormError(null)
    setTutorialTab(tutorialKeyForDriver(info.driver))
  }

  const chooseShortcut = (shortcut: DriverShortcut) => {
    setSelectedDriver(shortcut.driver)
    setDriverQuery('')
    setFormError(null)
    setTutorialTab(tutorialKeyForDriver(shortcut.driver))
  }

  const openTutorial = (tab?: TutorialKey) => {
    setTutorialTab(tab ?? (selectedDriver ? tutorialKeyForDriver(selectedDriver) : 'aliyun'))
    setTutorialOpen(true)
  }

  const setDriverFieldValue = (field: OpenListDriverField, value: DriverFormValue) => {
    const key = driverFieldKey(field)
    setFieldValues((previous) => ({ ...previous, [key]: value }))
  }

  const pickDriverFieldPath = (field: OpenListDriverField) => {
    const key = driverFieldKey(field)
    const current = String(fieldValues[key] ?? '')
    const picker =
      field.type === 'folder'
        ? bridge.app.pickDirectory(current || undefined)
        : bridge.app
            .pickFiles({ multiple: false, defaultPath: current || undefined })
            .then((files) => files[0] ?? null)
    void picker
      .then((picked) => {
        if (picked) setDriverFieldValue(field, picked)
      })
      .catch(() => undefined)
  }

  const handleDialogSubmit = async () => {
    if (!selectedInfo) {
      setFormError({ title: '请先选择一个 OpenList 驱动', hint: '在常用网盘或全量驱动列表里选择一个驱动后再保存。' })
      return
    }
    for (const field of selectedInfo.fields) {
      if (!field.required || field.type === 'boolean') continue
      const value = fieldValues[driverFieldKey(field)]
      if (String(value ?? '').trim() === '') {
        setFormError({ title: `请填写「${driverFieldLabel(field)}」`, hint: '该字段是必填项，请先补全再提交。' })
        return
      }
    }
    const mountPathField = selectedInfo.fields.find((field) => field.name === 'mount_path')
    const mountPath = normalizeMountPath(
      mountPathField
        ? String(fieldValues[driverFieldKey(mountPathField)] ?? '').trim()
        : (editingMount?.mountPath ?? '').trim(),
    )
    if (!mountPath) {
      setFormError({ title: '请填写「挂载路径」', hint: '挂载路径必须以 / 开头，例如 /阿里云盘。' })
      return
    }
    const failMount = (raw: string) => {
      const localized = localizeMountError(raw, { mountPath })
      console.error('[cloud-drive] 保存挂载失败：', raw)
      setFormError(localized)
      toast(localized.title, 'error')
    }
    if (realMode && cloudState && !cloudState.running) {
      failMount('openlist not running: connection refused 127.0.0.1:5244')
      return
    }
    const credentialProblem = selectedInfo.fields
      .map((field) => {
        const issue = credentialFieldIssue(field, fieldValues[driverFieldKey(field)], selectedInfo.driver)
        if (!issue) return ''
        return field.name === 'cookie' ? 'cookie expired or invalid' : 'invalid refresh_token'
      })
      .find(Boolean)
    if (credentialProblem) {
      failMount(credentialProblem)
      return
    }
    const pathConflict = mountPathIssue(mountPath, mounts, editingMount?.id)
    if (pathConflict) {
      failMount(`mount_path conflict: ${mountPath} already exists`)
      return
    }
    setFormBusy(true)
    setFormError(null)
    try {
      const payload = buildStoragePayload(
        selectedInfo,
        fieldValues,
        mountDisabled,
        editingMount?.storage,
      )
      payload.mount_path = mountPath
      if (realMode) {
        const created = editingMount
          ? await bridge.cloud.storageUpdate(editingMount.id, payload)
          : await bridge.cloud.storageCreate(payload)
        await reloadMounts()
        if (!editingMount) {
          const createdId =
            created && (typeof created.id === 'string' || typeof created.id === 'number')
              ? String(created.id)
              : ''
          if (createdId) {
            setActiveId(createdId)
            setRealPath(String(payload.mount_path ?? mountPath))
          }
        }
        toast(
          editingMount ? `已更新挂载「${editingMount.name}」` : `已添加挂载「${driverDisplayName(selectedInfo)}」`,
          'success',
        )
      } else {
        const name = String(payload.remark || payload.mount_path || driverDisplayName(selectedInfo))
        if (editingMount) {
          setDemoMounts((previous) =>
            previous.map((mount) =>
              mount.id === editingMount.id
                ? {
                    ...mount,
                    name,
                    kind: driverDisplayName(selectedInfo),
                    provider: inferProvider(selectedInfo.driver),
                    status: mountDisabled ? 'offline' : 'online',
                    mountPath: String(payload.mount_path),
                    disabled: mountDisabled,
                    error: null,
                  }
                : mount,
            ),
          )
          toast(`已更新挂载「${name}」`, 'success')
        } else {
          const id = `custom-${Date.now()}`
          setDemoMounts((previous) => [
            ...previous,
            {
              id,
              name,
              kind: driverDisplayName(selectedInfo),
              provider: inferProvider(selectedInfo.driver),
              status: mountDisabled ? 'offline' : 'online',
              usedGB: 0,
              totalGB: 0,
              mountPath: String(payload.mount_path),
              disabled: mountDisabled,
              error: null,
            },
          ])
          setActiveId(id)
          setTrail([])
          setQuery('')
          toast(`已添加挂载「${name}」`, 'success')
        }
      }
      setAddOpen(false)
    } catch (err) {
      failMount(String(err))
    } finally {
      setFormBusy(false)
    }
  }

  const toggleMountEnabled = async (mount: Mount) => {
    if (busyMountId) return
    const enabled = Boolean(mount.disabled)
    setBusyMountId(mount.id)
    try {
      if (realMode) {
        await bridge.cloud.storageSetEnabled(mount.id, enabled)
        await reloadMounts()
      } else {
        setDemoMounts((previous) =>
          previous.map((item) =>
            item.id === mount.id
              ? { ...item, disabled: !enabled, status: enabled ? 'online' : 'offline', error: null }
              : item,
          ),
        )
      }
      toast(enabled ? `已启用挂载「${mount.name}」` : `已禁用挂载「${mount.name}」`, 'success')
    } catch (err) {
      toast(`切换挂载状态失败：${String(err)}`, 'error')
    } finally {
      setBusyMountId(null)
    }
  }

  const removeMount = (mount: Mount) => {
    if (!busyMountId) setPendingDeleteMount(mount)
  }

  const deleteMount = async () => {
    const mount = pendingDeleteMount
    if (!mount) return
    setPendingDeleteMount(null)
    if (busyMountId) return
    setBusyMountId(mount.id)
    try {
      if (realMode) {
        await bridge.cloud.storageDelete(mount.id)
        await reloadMounts()
      } else {
        setDemoMounts((previous) => previous.filter((item) => item.id !== mount.id))
        setActiveId((previous) => (previous === mount.id ? '' : previous))
      }
      toast(`已删除挂载「${mount.name}」`, 'success')
    } catch (err) {
      toast(`删除挂载失败：${String(err)}`, 'error')
    } finally {
      setBusyMountId(null)
    }
  }

  const openConsole = () => {
    void bridge.cloud
      .openConsole()
      .then(() => toast(`已打开 OpenList 后台存储页：${OPENLIST_STORAGE_CONSOLE}`, 'success'))
      .catch((err: unknown) => toast(`打开 OpenList 控制台失败：${String(err)}`, 'error'))
  }

  const pickLocalFolder = () => {
    const folderField = selectedInfo?.fields.find(
      (field) => field.name === 'root_folder_path' || field.type === 'folder',
    )
    const current = folderField ? String(fieldValues[driverFieldKey(folderField)] ?? '') : ''
    void bridge.app
      .pickDirectory(current || undefined)
      .then((picked) => {
        if (!picked) return
        if (folderField) {
          setDriverFieldValue(folderField, picked)
          toast('已填入本地目录', 'success')
        } else {
          toast(`已选择目录：${picked}，请手动填入驱动参数`, 'info')
        }
      })
      .catch((err: unknown) => toast(`选择文件夹失败：${String(err)}`, 'error'))
  }

  const localFolderValue = (() => {
    const folderField = selectedInfo?.fields.find(
      (field) => field.name === 'root_folder_path' || field.type === 'folder',
    )
    return folderField ? String(fieldValues[driverFieldKey(folderField)] ?? '') : ''
  })()

  const renderDriverField = (field: OpenListDriverField) => {
    const key = driverFieldKey(field)
    const value = fieldValues[key]
    const label = driverFieldLabel(field)
    const tutorial = selectedTutorial ?? tutorialForDriver(selectedDriver)
    const hint =
      field.name === 'mount_path'
        ? `以 / 开头，例如 ${tutorial.mountPlaceholder}；保存时自动补齐前导 /`
        : ROOT_FIELD_NAMES.has(field.name)
          ? `${field.help ? `${field.help} · ` : ''}保持默认即挂载全盘`
          : field.help || undefined
    const credentialIssue = credentialFieldIssue(field, value, selectedInfo?.driver)
    const inputId = `driver-field-${key.replace(/[:.]/g, '-')}`
    if (field.type === 'boolean') {
      return (
        <div
          key={key}
          className="flex items-center justify-between gap-4 rounded-md border border-hairline-soft bg-surface-soft px-3 py-2.5"
        >
          <div className="min-w-0">
            <div className="text-[13px] text-ink">{label}</div>
            {hint && <div className="text-[11.5px] text-muted-soft">{hint}</div>}
          </div>
          <Switch checked={Boolean(value)} onChange={(checked) => setDriverFieldValue(field, checked)} label={label} />
        </div>
      )
    }
    if (field.type === 'select') {
      const options = driverSelectOptions(field)
      const currentValue = String(value ?? '')
      const displayOptions =
        currentValue && !options.includes(currentValue) ? [currentValue, ...options] : options
      return (
        <Field key={key} label={label} hint={hint} htmlFor={inputId}>
          <Select
            id={inputId}
            data-testid={`cloud-field-${field.name}`}
            value={currentValue}
            onChange={(event) => setDriverFieldValue(field, event.target.value)}
          >
            {!field.required && <option value="">不设置</option>}
            {displayOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
        </Field>
      )
    }
    if (field.type === 'textarea') {
      return (
        <Field key={key} label={label} hint={hint} htmlFor={inputId}>
          <Textarea
            id={inputId}
            data-testid={`cloud-field-${field.name}`}
            rows={3}
            value={String(value ?? '')}
            onChange={(event) => setDriverFieldValue(field, event.target.value)}
          />
          {credentialIssue && (
            <p className="text-[11.5px] text-error" data-testid={`cloud-field-issue-${field.name}`}>
              {credentialIssue}
            </p>
          )}
        </Field>
      )
    }
    if (field.type === 'folder' || field.type === 'file') {
      return (
        <Field key={key} label={label} hint={hint} htmlFor={inputId}>
          <div className="flex items-center gap-2">
            <Input
              id={inputId}
              data-testid={`cloud-field-${field.name}`}
              value={String(value ?? '')}
              onChange={(event) => setDriverFieldValue(field, event.target.value)}
              placeholder={field.type === 'folder' ? '例如：D:\\Media' : '选择或填写文件路径'}
              className="font-mono text-[13px]"
            />
            <Button variant="secondary" size="sm" onClick={() => pickDriverFieldPath(field)}>
              {field.type === 'folder' ? '选择文件夹' : '选择文件'}
            </Button>
          </div>
        </Field>
      )
    }
    const inputType =
      field.type === 'number'
        ? 'number'
        : ['password', 'secret_access_key', 'access_key_id'].includes(field.name)
          ? 'password'
          : 'text'
    return (
      <Field key={key} label={label} hint={hint} htmlFor={inputId}>
        <Input
          id={inputId}
          data-testid={`cloud-field-${field.name}`}
          type={inputType}
          value={String(value ?? '')}
          onChange={(event) =>
            setDriverFieldValue(
              field,
              field.type === 'number' && event.target.value !== ''
                ? Number(event.target.value)
                : event.target.value,
            )
          }
          onBlur={
            field.name === 'mount_path'
              ? () => setDriverFieldValue(field, normalizeMountPath(String(value ?? '')))
              : undefined
          }
          placeholder={field.name === 'mount_path' ? tutorial.mountPlaceholder : field.default || undefined}
        />
        {credentialIssue && (
          <p className="text-[11.5px] text-error" data-testid={`cloud-field-issue-${field.name}`}>
            {credentialIssue}
          </p>
        )}
      </Field>
    )
  }

  return (
    <>
      <PageHeader
        eyebrow="文件与效率 · CLOUD DRIVE"
        title="多网盘聚合"
        description="阿里云盘、百度网盘、OneDrive 与本地目录统一挂载、统一浏览，还能开一个本机 WebDAV 服务。"
        status={
          <span
            data-testid="cloud-engine-state"
            className="inline-flex items-center gap-1.5 rounded-pill border border-hairline px-3 py-1.5 text-[12px] text-muted"
          >
            <StatusDot color={cloudState?.running ? 'success' : 'muted'} />
            openlist · {cloudState?.running ? '运行中' : '未运行'}
          </span>
        }
        actions={
          <>
            <Button variant="primary" onClick={openAddDialog}>
              <Plus className="h-4 w-4" />
              添加挂载
            </Button>
            <EngineSettingsButton engine="openlist" />
          </>
        }
      />

      {realMode && (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 px-5 py-3.5" data-testid="cloud-server-status">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary">
            <Server className="h-5 w-5" />
          </span>
          <div data-testid="cloud-openlist-info" className="min-w-[240px] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="whitespace-nowrap type-title-sm text-ink">OpenList 服务</h2>
              <span data-testid="cloud-openlist-state">
                <Badge tone={cloudState?.running ? 'success' : cloudState?.installed === false ? 'outline' : 'outline'} dot={Boolean(cloudState?.running)}>
                  {cloudState?.running ? '运行中' : cloudState?.installed === false ? '未安装' : '未运行'}
                </Badge>
              </span>
              {openlistVersion && (
                <span data-testid="cloud-openlist-version" className="whitespace-nowrap text-[11.5px] text-muted-soft">
                  {openlistVersion}
                </span>
              )}
            </div>
            <p className="mt-0.5 break-words text-[12px] leading-[1.55] text-muted">
              端口 <span className="ut-tnum text-ink">{cloudState?.port ?? '—'}</span>
              {' · '}
              {cloudState?.listenUrl || '—'}
              {' · '}
              {cloudState?.running
                ? cloudState.webdavEnabled
                  ? 'WebDAV 已开启'
                  : 'WebDAV 已关闭'
                : 'WebDAV 待启动'}
              {cloudState?.running && cloudState?.webdavEnabled && cloudState.webdavUrl
                ? ` · ${cloudState.webdavUrl}`
                : ''}
            </p>
            {cloudState?.lastError && <p className="mt-0.5 truncate text-[11.5px] text-error">{cloudState.lastError}</p>}
          </div>
          <div data-testid="cloud-openlist-actions" className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              variant="ghost"
              size="sm"
              disabled={!cloudState?.running}
              onClick={openConsole}
              title="在系统默认浏览器中打开 OpenList 管理界面"
              data-testid="cloud-openlist-console"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              打开本地控制台
            </Button>
            {!cloudState?.running ? (
              <Button variant="primary" size="sm" disabled={serverBusy} onClick={() => void runServerAction('start')}>
                <Play className="h-3.5 w-3.5" />
                启动服务
              </Button>
            ) : (
              <>
                <Button variant="secondary" size="sm" disabled={serverBusy} onClick={() => void runServerAction('restart')}>
                  <RotateCw className="h-3.5 w-3.5" />
                  重启
                </Button>
                <Button variant="ghost" size="sm" disabled={serverBusy} onClick={() => void runServerAction('stop')}>
                  <Square className="h-3.5 w-3.5" />
                  停止
                </Button>
              </>
            )}
          </div>
        </Card>
      )}

      <section className="mb-4 grid grid-cols-4 gap-4 @max-[760px]/main:grid-cols-2" aria-label="网盘概览">
        {overview.map((o) => (
          <Card key={o.label} className="min-w-0 px-5 py-3.5">
            <div className="type-caption-upper text-muted">{o.label}</div>
            <div className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-2">
              <span className="ut-tnum type-display-sm break-words text-ink">{o.value}</span>
              <span className="min-w-0 break-words text-[12px] text-muted-soft">{o.sub}</span>
            </div>
          </Card>
        ))}
      </section>

      <section className="grid grid-cols-12 items-start gap-4 @max-[760px]/main:grid-cols-1">
        <aside className="col-span-3 min-w-0 @max-[760px]/main:col-span-1">
          <Card className="p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="type-caption-upper text-muted">MOUNTS</div>
                <h2 className="type-title-sm text-ink">挂载列表</h2>
              </div>
              <Badge className="shrink-0">{mounts.length} 个</Badge>
            </div>

            <div className="space-y-1.5">
              {mounts.length === 0 && (
                <div
                  data-testid="cloud-mounts-empty"
                  className="rounded-md border border-dashed border-hairline px-3 py-5 text-center"
                >
                  <BookOpen className="mx-auto h-5 w-5 text-muted-soft" />
                  <p className="mt-2 text-[12.5px] font-medium text-ink">还没有挂载任何网盘</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                    先看一份图文教程，再添加第一个挂载；115 / 123 / PikPak 等驱动也能接入。
                  </p>
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                    <Button variant="secondary" size="sm" onClick={() => openTutorial('aliyun')} data-testid="cloud-tutorial-empty">
                      <BookOpen className="h-3.5 w-3.5" />
                      挂载教程
                    </Button>
                    <Button variant="primary" size="sm" onClick={openAddDialog}>
                      <Plus className="h-3.5 w-3.5" />
                      添加挂载
                    </Button>
                  </div>
                </div>
              )}
              {mounts.map((m) => {
                const active = m.id === activeMount?.id
                const pct = m.totalGB > 0 ? Math.min(100, Math.round((m.usedGB / m.totalGB) * 100)) : 0
                return (
                  <div
                    key={m.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={active}
                    onClick={() => selectMount(m.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        selectMount(m.id)
                      }
                    }}
                    className={cn(
                      'w-full cursor-pointer rounded-md border p-3 text-left transition-colors',
                      active ? 'border-primary bg-surface-soft' : 'border-hairline-soft bg-canvas hover:bg-surface-soft',
                    )}
                  >
                    <span className="flex items-center gap-2.5">
                      <span
                        className={cn(
                          'flex h-8 w-8 shrink-0 items-center justify-center rounded-md',
                          active ? 'bg-primary text-on-primary' : 'bg-surface-card text-ink',
                        )}
                      >
                        <MountGlyph provider={m.provider} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-ink">{m.name}</span>
                        <span className="block truncate text-[11px] text-muted-soft">{m.kind}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <StatusDot
                          color={
                            m.status === 'online'
                              ? 'success'
                              : m.status === 'syncing'
                                ? 'warning'
                                : m.status === 'error'
                                  ? 'error'
                                  : 'muted'
                          }
                        />
                        <span className="text-[11px] text-muted">
                          {m.status === 'online'
                            ? '在线'
                            : m.status === 'syncing'
                              ? '同步中'
                              : m.status === 'error'
                                ? '异常'
                                : '离线'}
                        </span>
                      </span>
                    </span>
                    <span className="mt-2.5 block">
                      <span className="flex justify-between text-[11px] text-muted">
                        <span>
                          {fmtCapacity(m.usedGB)} / {fmtCapacity(m.totalGB)}
                        </span>
                        <span className="ut-tnum">{pct}%</span>
                      </span>
                      <Progress value={pct} className="mt-1" height={4} />
                    </span>
                    {m.error && (
                      <span className="mt-1 block truncate text-[10.5px] text-error" title={m.error}>
                        {m.error}
                      </span>
                    )}
                    <span className="mt-2 flex items-center justify-end gap-1">
                      <button
                        type="button"
                        title={m.disabled ? '启用挂载' : '禁用挂载'}
                        aria-label={m.disabled ? '启用挂载' : '禁用挂载'}
                        disabled={busyMountId === m.id}
                        onClick={(event) => {
                          event.stopPropagation()
                          void toggleMountEnabled(m)
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-soft hover:text-ink disabled:pointer-events-none disabled:opacity-40"
                      >
                        {busyMountId === m.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Power className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        title="编辑挂载"
                        aria-label="编辑挂载"
                        onClick={(event) => {
                          event.stopPropagation()
                          openEditDialog(m)
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-soft hover:text-ink"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        title="删除挂载"
                        aria-label="删除挂载"
                        disabled={busyMountId === m.id}
                        onClick={(event) => {
                          event.stopPropagation()
                          void removeMount(m)
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-soft hover:text-error disabled:pointer-events-none disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>

            <Button variant="secondary" size="sm" className="mt-3 w-full border-dashed" onClick={openAddDialog}>
              <Plus className="h-3.5 w-3.5" />
              添加挂载
            </Button>
            <p className="mt-3 text-center text-[11px] text-muted-soft">由 OpenList 内核统一代理 · v4.2.10</p>
          </Card>
        </aside>

        <div className="col-span-9 min-w-0 @max-[760px]/main:col-span-1">
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft px-5 py-3">
              <div className="flex min-w-0 items-center gap-2 whitespace-nowrap">
                <FolderOpen className="h-4 w-4 text-primary" />
                <h2 className="type-title-sm text-ink">文件浏览器</h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-56 max-w-full min-w-0">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-soft" />
                  <Input
                    aria-label="搜索当前目录"
                    placeholder="搜索当前目录…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    className="pl-9"
                  />
                </div>
                <Button
                  variant="secondary"
                  disabled={realMode && (realLoading || !cloudState?.running)}
                  onClick={() => {
                    if (realMode) {
                      void loadRealDir(realPath, true).then((ok) => {
                        if (ok) toast('已刷新目录', 'success')
                      })
                      return
                    }
                    toast('已刷新目录 · 内容已是最新（原型演示）', 'info')
                  }}
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', realLoading && 'animate-spin')} />
                  {realLoading ? '刷新中…' : '刷新'}
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft bg-surface-soft px-5 py-2.5">
              <nav aria-label="面包屑" className="flex min-w-0 items-center gap-1 text-[13px]">
                {breadcrumbItems.map((crumb, index) => (
                  <span key={`${crumb.label}-${index}`} className="flex items-center gap-1">
                    {index > 0 && <ChevronRight className="h-3.5 w-3.5 text-muted-soft" />}
                    <button
                      type="button"
                      onClick={crumb.onClick}
                      className={cn('truncate hover:text-ink', crumb.active ? 'font-medium text-ink' : 'text-muted')}
                    >
                      {crumb.label}
                    </button>
                  </span>
                ))}
                {breadcrumbItems.length <= 1 && <span className="ml-1 text-[11px] text-muted-soft">根目录</span>}
              </nav>
              <span className="min-w-0 max-w-full truncate text-[12px] text-muted-soft">
                {activeMount
                  ? `${activeMount.name} · ${fmtCapacity(activeMount.usedGB)} / ${fmtCapacity(activeMount.totalGB)}`
                  : '未选择挂载'}
              </span>
            </div>

            <table className="w-full table-fixed border-collapse text-left">
              <thead>
                <tr className="border-b border-hairline-soft">
                  <th scope="col" className="type-caption-upper px-5 py-2.5 font-medium text-muted">
                    名称
                  </th>
                  <th scope="col" className="type-caption-upper w-[96px] px-4 py-2.5 text-right font-medium text-muted">
                    大小
                  </th>
                  <th scope="col" className="type-caption-upper w-[168px] px-4 py-2.5 font-medium text-muted @max-[760px]/main:hidden">
                    修改日期
                  </th>
                  <th scope="col" className="type-caption-upper w-[140px] px-5 py-2.5 text-right font-medium text-muted">
                    操作
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleNodes.map((node, nodeIndex) => (
                  <tr
                    key={`${node.path ?? node.name}-${nodeIndex}`}
                    onClick={() => enterFolder(node)}
                    className={cn(
                      'border-b border-hairline-soft transition-colors last:border-b-0 hover:bg-surface-soft',
                      node.kind === 'folder' && 'cursor-pointer',
                    )}
                  >
                    <td className="px-5 py-2.5">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface-card text-muted">
                          <FileGlyph node={node} />
                        </span>
                        <span className="truncate text-[13px] text-ink">{node.name}</span>
                        {node.kind === 'folder' && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-soft" />}
                      </span>
                    </td>
                    <td className="ut-tnum px-4 py-2.5 text-right text-[12.5px] text-muted">
                      {node.kind === 'folder' ? (node.children ? `${node.children.length} 项` : '文件夹') : node.size}
                    </td>
                    <td className="ut-tnum whitespace-nowrap px-4 py-2.5 text-[12.5px] text-muted @max-[760px]/main:hidden">{node.date}</td>
                    <td className="px-5 py-2.5 text-right">
                      {node.kind === 'folder' ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            enterFolder(node)
                          }}
                          className="inline-flex items-center gap-0.5 rounded-md px-2 py-1 text-[12.5px] text-primary hover:bg-surface-soft"
                        >
                          打开
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            copyDirectLink(node)
                          }}
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-[12.5px] text-primary hover:bg-surface-soft"
                        >
                          <Link2 className="h-3.5 w-3.5" />
                          复制直链
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {visibleNodes.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-5 py-12 text-center text-[13px] text-muted">
                      {realMode && !cloudState?.running ? (
                        'OpenList 未运行，请先启动服务后浏览云端目录'
                      ) : query ? (
                        <>
                          没有找到匹配「{query}」的文件
                          <button type="button" onClick={() => setQuery('')} className="ml-2 text-primary hover:underline">
                            清空搜索
                          </button>
                        </>
                      ) : (
                        '当前目录为空'
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft px-5 py-2.5 text-[12px] text-muted">
              <span>
                共 {realMode ? realTotal : currentNodes.length} 项 · {folderCount} 个文件夹 · {fileCount} 个文件
                {realMode && realProvider ? ` · ${realProvider}` : ''}
              </span>
              <span className="text-muted-soft">
                {query ? `筛选出 ${visibleNodes.length} 项` : realMode ? (realReadOnly ? '只读挂载' : '按名称排序') : '按名称排序'}
              </span>
            </div>
          </Card>

          <Card tone="dark" className="mt-4 border border-hairline p-5" style={{ borderColor: 'var(--c-hairline)' }}>
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Server className="h-4 w-4 text-accent-teal" />
                  <span className="type-caption-upper text-on-dark-soft">WEBDAV 服务</span>
                </div>
                <h2 className="mt-1 type-title-md text-on-dark">本地 WebDAV 网关</h2>
                <p className="mt-1 text-[12.5px] text-on-dark-soft">
                  让资源管理器、播放器或笔记软件像访问本地磁盘一样读写网盘。
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <Badge tone={webdavActive ? 'teal' : 'outline'} dot={webdavActive}>
                  {webdavActive ? '运行中' : '已停止'}
                </Badge>
                <Switch
                  checked={webdavActive}
                  disabled={webdavBusy}
                  onChange={(v) => {
                    if (realMode) {
                      setWebdavBusy(true)
                      void bridge.cloud
                        .setWebdav(v)
                        .then((state) => {
                          setCloudState(state)
                          toast(
                            state.webdavEnabled ? `WebDAV 服务已启动 · ${state.webdavUrl ?? state.listenUrl}` : 'WebDAV 服务已停止',
                            state.webdavEnabled ? 'success' : 'info',
                          )
                        })
                        .catch((err: unknown) => toast(`WebDAV 切换失败：${String(err)}`, 'error'))
                        .finally(() => setWebdavBusy(false))
                      return
                    }
                    setWebdavOn(v)
                    toast(v ? `WebDAV 服务已启动 · ${WEBDAV_ADDRESS}` : 'WebDAV 服务已停止', v ? 'success' : 'info')
                  }}
                  label="WebDAV 服务开关"
                />
              </div>
            </div>

            <div className="mt-4 flex items-center gap-2">
              <div
                className={cn(
                  'flex h-10 min-w-0 flex-1 items-center truncate rounded-md border border-hairline bg-surface-dark-soft px-3 font-mono text-[13px]',
                  webdavActive ? 'text-on-dark' : 'text-on-dark-soft line-through',
                )}
              >
                {webdavAddress}
              </div>
              <Button
                variant="dark"
                size="sm"
                disabled={!webdavActive}
                onClick={() => {
                  copyText(webdavAddress)
                  toast(`已复制 WebDAV 地址：${webdavAddress}`, 'success')
                }}
              >
                <Copy className="h-3.5 w-3.5" />
                复制地址
              </Button>
            </div>

            <div
              className={cn(
                'mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[12px] text-on-dark-soft',
                !webdavActive && 'opacity-45',
              )}
            >
              <span>用户名 admin</span>
              <span>密码 ••••••••</span>
              <span>协议 WebDAV · 仅 127.0.0.1 可访问</span>
              <span className="ml-auto font-mono">\\127.0.0.1@{webdavPort}\DavWWWRoot</span>
            </div>
          </Card>
        </div>
      </section>

      <Modal
        open={pendingDeleteMount !== null}
        onClose={() => setPendingDeleteMount(null)}
        title="确认删除挂载"
        description={pendingDeleteMount ? `确定删除挂载「${pendingDeleteMount.name}」？此操作不可恢复。` : ''}
        width={480}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPendingDeleteMount(null)}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void deleteMount()} data-testid="cloud-delete-confirm">
              删除挂载
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-[1.6] text-muted">
          删除后该挂载会从 OpenList 配置中移除，已存在的云端文件不会受影响。
        </p>
      </Modal>

      <Modal
        open={addOpen}
        onClose={() => {
          if (!formBusy) setAddOpen(false)
        }}
        title={editingMount ? '编辑挂载' : '添加挂载'}
        description={
          editingMount
            ? '修改 OpenList 存储配置，保存后立即生效。'
            : '选择常用网盘或搜索 OpenList 全量驱动，按驱动 schema 填写参数。'
        }
        width={1080}
        footer={
          <>
            <div className="mr-auto flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted">
              <span className="shrink-0">配置其他网盘</span>
              <button
                type="button"
                onClick={openConsole}
                className="inline-flex items-center gap-1 text-primary hover:underline"
                data-testid="cloud-open-storage-console"
              >
                <ExternalLink className="h-3 w-3" />
                打开 OpenList 后台存储页
              </button>
              <span className="break-all font-mono text-[10.5px] text-muted-soft">{OPENLIST_STORAGE_CONSOLE}</span>
              <span className="text-muted-soft">·</span>
              <button
                type="button"
                onClick={() => openExternal(OPENLIST_DRIVER_DOCS)}
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                <ExternalLink className="h-3 w-3" />
                官方驱动文档
              </button>
            </div>
            <Button variant="secondary" disabled={formBusy} onClick={() => setAddOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={formBusy || !selectedInfo}
              onClick={() => void handleDialogSubmit()}
              data-testid="cloud-mount-submit"
            >
              {formBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {formBusy ? '保存中…' : editingMount ? '保存修改' : '添加挂载'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {realMode && cloudState && !cloudState.running && (
            <div className="rounded-md border border-hairline bg-surface-soft px-3 py-2 text-[12px] text-muted">
              OpenList 未运行，请先启动服务后再添加或编辑挂载。
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] text-muted">选网盘 → 按右侧教程获取凭证 → 保存即可挂载</p>
            <div className="flex flex-wrap items-center gap-2">
              {!narrowMain && !showTutorialPanel && (
                <Button variant="ghost" size="sm" onClick={() => setShowTutorialPanel(true)}>
                  <BookOpen className="h-3.5 w-3.5" />
                  展开获取凭证教程
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openTutorial()}
                data-testid="cloud-tutorial-button"
              >
                <BookOpen className="h-3.5 w-3.5" />
                挂载教程
              </Button>
            </div>
          </div>

          {narrowMain && (
            <details
              className="rounded-lg border border-hairline-soft bg-surface-soft"
              data-testid="cloud-tutorial-accordion"
              data-tutorial-key={selectedTutorial?.key ?? 'none'}
            >
              <summary className="cursor-pointer list-none px-4 py-3 text-[13px] font-medium text-ink">
                <span className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <BookOpen className="h-4 w-4 text-muted" />
                    获取凭证教程{selectedTutorial ? ` · ${selectedTutorial.label}` : ''}
                  </span>
                  <ChevronDown className="h-4 w-4 shrink-0 text-muted" />
                </span>
              </summary>
              <div className="border-t border-hairline-soft px-4 py-4">
                {selectedTutorial ? (
                  <CredentialTutorialBody
                    tutorial={selectedTutorial}
                    localPath={localFolderValue}
                    onPickFolder={pickLocalFolder}
                    onOpenConsole={openConsole}
                  />
                ) : (
                  <p className="text-[12px] text-muted">先选择一个网盘，这里会显示对应的获取凭证教程。</p>
                )}
              </div>
            </details>
          )}

          <div
            className={cn(
              'grid items-start gap-5',
              narrowMain ? 'grid-cols-1' : showTutorialPanel ? 'grid-cols-[minmax(0,1fr)_330px]' : 'grid-cols-1',
            )}
          >
            <div className="min-w-0 space-y-4">
              {!editingMount && (
                <>
                  <div>
                    <div className="type-caption-upper text-muted">常用网盘</div>
                    <div className="mt-2 grid grid-cols-4 gap-2">
                      {DRIVER_SHORTCUTS.map((shortcut) => (
                        <button
                          key={shortcut.key}
                          type="button"
                          onClick={() => chooseShortcut(shortcut)}
                          data-testid={`cloud-driver-${shortcut.key}`}
                          className={cn(
                            'rounded-md border px-3 py-2 text-left transition-colors',
                            selectedDriver === shortcut.driver
                              ? 'border-primary bg-surface-soft'
                              : 'border-hairline-soft bg-canvas hover:bg-surface-soft',
                          )}
                        >
                          <span className="block truncate text-[12.5px] font-medium text-ink">
                            {shortcut.label}
                          </span>
                          <span className="block truncate text-[10.5px] text-muted-soft">{shortcut.hint}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <Field
                      label="全量驱动"
                      htmlFor="driver-search"
                      hint="搜索 OpenList 内置驱动，选中后按驱动 schema 动态渲染表单。"
                    >
                      <Input
                        id="driver-search"
                        placeholder="搜索驱动名，例如 WebDav / S3 / AliyundriveOpen…"
                        value={driverQuery}
                        onChange={(event) => setDriverQuery(event.target.value)}
                      />
                    </Field>
                    {driversLoading ? (
                      <div className="mt-2 text-[12px] text-muted">正在加载驱动列表…</div>
                    ) : driversError ? (
                      <div className="mt-2 rounded-md border border-hairline bg-surface-soft px-3 py-2 text-[12px] text-error">
                        {driversError}
                        <div className="mt-1 text-muted">请确认 OpenList 服务已启动后重试。</div>
                      </div>
                    ) : (
                      <div className="mt-2 max-h-44 overflow-auto rounded-md border border-hairline-soft">
                        {filteredDrivers.length === 0 ? (
                          <div className="px-3 py-6 text-center text-[12px] text-muted">没有匹配的驱动</div>
                        ) : (
                          filteredDrivers.map((info) => (
                            <button
                              key={info.driver}
                              type="button"
                              onClick={() => chooseDriver(info)}
                              className={cn(
                                'flex w-full items-center gap-3 border-b border-hairline-soft px-3 py-2 text-left last:border-b-0 hover:bg-surface-soft',
                                selectedDriver === info.driver && 'bg-surface-soft',
                              )}
                            >
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[12.5px] text-ink">
                                  {driverDisplayName(info)}{' '}
                                  <span className="font-mono text-[10.5px] text-muted-soft">{info.driver}</span>
                                </span>
                                {info.description && (
                                  <span className="block truncate text-[10.5px] text-muted-soft">
                                    {info.description}
                                  </span>
                                )}
                              </span>
                              {selectedDriver === info.driver && (
                                <span className="shrink-0 text-[11px] text-primary">已选择</span>
                              )}
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              {editingMount && selectedInfo && (
                <div className="flex items-center gap-2 rounded-md border border-hairline-soft bg-surface-soft px-3 py-2 text-[12.5px] text-ink">
                  <span className="text-muted">驱动</span>
                  <span className="font-medium">{driverDisplayName(selectedInfo)}</span>
                  <span className="font-mono text-[10.5px] text-muted-soft">{selectedInfo.driver}</span>
                  <span className="ml-auto text-[11px] text-muted-soft">已有挂载不允许修改驱动类型</span>
                </div>
              )}

              {selectedInfo ? (
                <>
                  {driverCoreFields.length > 0 && (
                    <div className="grid grid-cols-2 gap-3">{driverCoreFields.map(renderDriverField)}</div>
                  )}
                  {driverAdditionalFields.length > 0 && (
                    <div className="space-y-3">
                      <div className="type-caption-upper text-muted">驱动参数</div>
                      {driverAdditionalFields.map(renderDriverField)}
                    </div>
                  )}
                  {driverAdvancedFields.length > 0 && (
                    <details className="rounded-md border border-hairline-soft px-3 py-2">
                      <summary className="cursor-pointer text-[12.5px] text-muted">
                        高级存储选项（{driverAdvancedFields.length}）
                      </summary>
                      <div className="mt-3 space-y-3">{driverAdvancedFields.map(renderDriverField)}</div>
                    </details>
                  )}
                  <div className="flex items-center justify-between rounded-md border border-hairline-soft bg-surface-soft px-3 py-2.5">
                    <div>
                      <div className="text-[13px] text-ink">禁用挂载</div>
                      <div className="text-[11.5px] text-muted-soft">
                        禁用后该挂载不会出现在文件浏览器中，配置保留。
                      </div>
                    </div>
                    <Switch checked={mountDisabled} onChange={setMountDisabled} label="禁用挂载" />
                  </div>
                </>
              ) : (
                !driversLoading && (
                  <div className="rounded-md border border-dashed border-hairline px-3 py-6 text-center text-[12.5px] text-muted">
                    请选择常用网盘快捷方式，或从上方全量驱动列表中选择一个驱动。
                  </div>
                )
              )}

              {formError && (
                <div
                  className="rounded-md border border-error/40 bg-error/10 px-3 py-2.5 text-[12px]"
                  data-testid="cloud-mount-error"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-error" />
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{formError.title}</p>
                      {formError.hint && <p className="mt-0.5 text-muted">{formError.hint}</p>}
                      {formError.raw && (
                        <details className="mt-1.5">
                          <summary className="cursor-pointer text-[11px] text-muted-soft">查看原始错误摘要</summary>
                          <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all rounded bg-surface-soft p-2 font-mono text-[10.5px] text-muted">
                            {formError.raw}
                          </pre>
                        </details>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {!narrowMain && showTutorialPanel && (
              <aside
                className="min-w-0 rounded-lg border border-hairline-soft bg-surface-soft p-4"
                data-testid="cloud-tutorial-panel"
                data-tutorial-key={selectedTutorial?.key ?? 'none'}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <BookOpen className="h-3.5 w-3.5 text-muted" />
                    <h3 className="text-[12.5px] font-medium text-ink">获取凭证教程</h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowTutorialPanel(false)}
                    aria-label="收起获取凭证教程"
                    className="inline-flex items-center gap-1 text-[11.5px] text-muted hover:text-ink"
                  >
                    收起
                    <ChevronDown className="h-3.5 w-3.5 rotate-90" />
                  </button>
                </div>
                {selectedTutorial ? (
                  <CredentialTutorialBody
                    tutorial={selectedTutorial}
                    localPath={localFolderValue}
                    onPickFolder={pickLocalFolder}
                    onOpenConsole={openConsole}
                  />
                ) : (
                  <p className="text-[12px] text-muted">先选择一个网盘，这里会显示对应的获取凭证教程。</p>
                )}
              </aside>
            )}
          </div>
        </div>
      </Modal>

      <Drawer
        open={tutorialOpen}
        onClose={() => setTutorialOpen(false)}
        title="挂载教程"
        subtitle="按网盘选择教程；所有凭证只保存在本机，不会上传。"
        width={720}
        testId="cloud-tutorial-drawer"
        footer={
          <>
            <div className="mr-auto flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-muted">
              <span className="shrink-0">配置其他网盘</span>
              <button
                type="button"
                onClick={openConsole}
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                <ExternalLink className="h-3 w-3" />
                打开 OpenList 后台存储页
              </button>
              <span className="break-all font-mono text-[10.5px] text-muted-soft">{OPENLIST_STORAGE_CONSOLE}</span>
              <span className="text-muted-soft">·</span>
              <button
                type="button"
                onClick={() => openExternal(OPENLIST_DRIVER_DOCS)}
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                <ExternalLink className="h-3 w-3" />
                官方驱动文档
              </button>
            </div>
            <Button variant="secondary" onClick={() => setTutorialOpen(false)}>
              关闭
            </Button>
          </>
        }
      >
        <Tabs
          items={[
            { id: 'all', label: '全部' },
            ...Object.values(DRIVER_TUTORIALS).map((tutorial) => ({ id: tutorial.key, label: tutorial.tabLabel })),
          ]}
          value={tutorialTab}
          onChange={setTutorialTab}
        />
        <div className="mt-4 space-y-4">
          {tutorialTab === 'all' ? (
            Object.values(DRIVER_TUTORIALS).map((tutorial) => (
              <section
                key={tutorial.key}
                className="rounded-lg border border-hairline-soft bg-surface-soft p-4"
                data-testid={`cloud-tutorial-section-${tutorial.key}`}
              >
                <CredentialTutorialBody
                  tutorial={tutorial}
                  localPath={tutorial.key === 'local' ? localFolderValue : ''}
                  onPickFolder={pickLocalFolder}
                  onOpenConsole={openConsole}
                  showOtherDrives={tutorial.key === 'other'}
                />
              </section>
            ))
          ) : (
            <CredentialTutorialBody
              tutorial={DRIVER_TUTORIALS[tutorialTab as TutorialKey] ?? DRIVER_TUTORIALS.other}
              localPath={tutorialTab === 'local' ? localFolderValue : ''}
              onPickFolder={pickLocalFolder}
              onOpenConsole={openConsole}
            />
          )}
        </div>
      </Drawer>
    </>
  )
}
