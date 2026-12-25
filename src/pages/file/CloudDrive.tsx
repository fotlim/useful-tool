import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronRight,
  Cloud,
  CloudUpload,
  Copy,
  File,
  FileArchive,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Link2,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  Square,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Field,
  Input,
  Modal,
  PageHeader,
  Progress,
  Select,
  StatusDot,
  Switch,
  cn,
} from '../../components/ui'
import { useApp } from '../../lib/app-context'
import { EngineSettingsButton } from '../../components/EngineSettingsDrawer'
import { bridge, isTauri, type CloudDriveState, type CloudFileItem, type CloudStorage } from '../../lib/bridge'

type MountProvider = 'aliyun' | 'baidu' | 'onedrive' | 'local' | 'webdav' | 'other'
type MountStatus = 'online' | 'syncing' | 'offline'

interface Mount {
  id: string
  name: string
  kind: string
  provider: MountProvider
  status: MountStatus
  usedGB: number
  totalGB: number
  mountPath?: string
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

const MOUNT_TYPE_OPTIONS = ['阿里云盘', '百度网盘', 'OneDrive', 'WebDAV', '本地目录'] as const

const PROVIDER_BY_TYPE: Record<string, MountProvider> = {
  阿里云盘: 'aliyun',
  百度网盘: 'baidu',
  OneDrive: 'onedrive',
  WebDAV: 'webdav',
  本地目录: 'local',
}

const CAPACITY_BY_TYPE: Record<string, number> = {
  阿里云盘: 2048,
  百度网盘: 1024,
  OneDrive: 1024,
  WebDAV: 1024,
  本地目录: 512,
}

const WEBDAV_ADDRESS = 'http://127.0.0.1:5244'

function fmtCapacity(gb: number): string {
  if (!Number.isFinite(gb)) return '—'
  const value = gb >= 1024 ? gb / 1024 : gb
  const unit = gb >= 1024 ? 'TB' : 'GB'
  return `${Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1)} ${unit}`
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
  if (normalized.includes('onedrive')) return 'onedrive'
  if (normalized.includes('webdav')) return 'webdav'
  if (normalized.includes('local')) return 'local'
  return 'other'
}

function mapCloudStorage(storage: CloudStorage): Mount {
  const driver = storage.driver || '未知驱动'
  const status: MountStatus = storage.disabled
    ? 'offline'
    : storage.status === 'work' || storage.status === 'online'
      ? 'online'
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
  const [newType, setNewType] = useState<string>(() => (realMode ? '本地目录' : '阿里云盘'))
  const [newName, setNewName] = useState(() => (realMode ? '我的本地目录' : '我的阿里云盘'))
  const [newPath, setNewPath] = useState(() => (realMode ? '/本地目录' : '/'))
  const [newLocalPath, setNewLocalPath] = useState('')
  const [readOnly, setReadOnly] = useState(true)
  const [cloudState, setCloudState] = useState<CloudDriveState | null>(null)
  const [serverBusy, setServerBusy] = useState(false)
  const [realPath, setRealPath] = useState('')
  const [realNodes, setRealNodes] = useState<FileNode[]>([])
  const [realTotal, setRealTotal] = useState(0)
  const [realProvider, setRealProvider] = useState('')
  const [realReadOnly, setRealReadOnly] = useState(false)
  const [realLoading, setRealLoading] = useState(false)
  const loadSeq = useRef(0)

  const mounts = realMode ? realMounts : demoMounts

  const activeMount = mounts.find((m) => m.id === activeId) ?? mounts[0]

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

  const webdavActive = realMode ? Boolean(cloudState?.webdavEnabled) : webdavOn
  const webdavAddress = realMode ? cloudState?.webdavUrl || cloudState?.listenUrl || WEBDAV_ADDRESS : WEBDAV_ADDRESS
  const webdavPort = realMode ? cloudState?.port ?? 5244 : 5244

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

  const pickLocalPath = () => {
    void bridge.app
      .pickDirectory(newLocalPath || undefined)
      .then((picked) => {
        if (picked) setNewLocalPath(picked)
      })
      .catch(() => undefined)
  }

  const handleAddMount = () => {
    const name = newName.trim()
    if (!name) {
      toast('请先填写挂载名称', 'warning')
      return
    }
    if (realMode) {
      if (!newLocalPath.trim()) {
        toast('请先选择本地目录', 'warning')
        return
      }
      if (!newPath.trim()) {
        toast('请填写挂载路径', 'warning')
        return
      }
      void bridge.cloud
        .addLocalMount({
          name,
          mountPath: newPath.trim(),
          localPath: newLocalPath.trim(),
          readOnly,
        })
        .then((storage) => {
          toast(`已添加本地挂载「${name}」`, 'success')
          setAddOpen(false)
          setNewName('')
          setNewPath(realMode ? '/本地目录' : '/')
          setNewLocalPath('')
          void reloadMounts()
            .then(() => {
              setActiveId(storage.id)
              setRealPath(storage.mountPath)
            })
            .catch(() => undefined)
        })
        .catch((err: unknown) => toast(`添加挂载失败：${String(err)}`, 'error'))
      return
    }
    if (mounts.some((m) => m.name === name)) {
      toast(`已存在同名挂载「${name}」，请换一个名称`, 'warning')
      return
    }
    const id = `custom-${Date.now()}`
    const provider = PROVIDER_BY_TYPE[newType] ?? 'local'
    setDemoMounts((prev) => [
      ...prev,
      {
        id,
        name,
        kind: `${newType} · 手动添加${readOnly ? ' · 只读' : ''}`,
        provider,
        status: 'online',
        usedGB: 0,
        totalGB: CAPACITY_BY_TYPE[newType] ?? 1024,
      },
    ])
    setActiveId(id)
    setTrail([])
    setQuery('')
    setAddOpen(false)
    setNewName('')
    setNewPath('/')
    toast(`已添加挂载「${name}」 · 正在后台建立索引`, 'success')
  }

  return (
    <>
      <PageHeader
        eyebrow="文件与效率 · CLOUD DRIVE"
        title="多网盘聚合"
        description="阿里云盘、百度网盘、OneDrive 与本地目录统一挂载、统一浏览，还能开一个本机 WebDAV 服务。"
        actions={
          <>
            <EngineSettingsButton engine="openlist" />
            <Button variant="primary" onClick={() => setAddOpen(true)}>
              <Plus className="h-4 w-4" />
              添加挂载
            </Button>
          </>
        }
      />

      {realMode && (
        <Card className="mb-4 flex flex-wrap items-center gap-4 px-5 py-3.5" data-testid="cloud-server-status">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary">
            <Server className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h2 className="type-title-sm text-ink">OpenList 服务</h2>
              <Badge tone={cloudState?.running ? 'success' : cloudState?.installed === false ? 'outline' : 'outline'} dot={Boolean(cloudState?.running)}>
                {cloudState?.running ? '运行中' : cloudState?.installed === false ? '未安装' : '未运行'}
              </Badge>
              {cloudState?.version && <span className="text-[11.5px] text-muted-soft">v{cloudState.version}</span>}
            </div>
            <p className="mt-0.5 truncate text-[12px] text-muted">
              端口 <span className="ut-tnum text-ink">{cloudState?.port ?? '—'}</span>
              {' · '}
              {cloudState?.listenUrl || '—'}
              {' · '}WebDAV {cloudState?.webdavEnabled ? '已开启' : '已关闭'}
              {cloudState?.webdavUrl ? ` · ${cloudState.webdavUrl}` : ''}
            </p>
            {cloudState?.lastError && <p className="mt-0.5 truncate text-[11.5px] text-error">{cloudState.lastError}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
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

      <section className="mb-4 grid grid-cols-4 gap-4" aria-label="网盘概览">
        {overview.map((o) => (
          <Card key={o.label} className="px-5 py-3.5">
            <div className="type-caption-upper text-muted">{o.label}</div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="ut-tnum type-display-sm text-ink">{o.value}</span>
              <span className="text-[12px] text-muted-soft">{o.sub}</span>
            </div>
          </Card>
        ))}
      </section>

      <section className="grid grid-cols-12 items-start gap-4">
        <aside className="col-span-3">
          <Card className="p-4">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <div className="type-caption-upper text-muted">MOUNTS</div>
                <h2 className="type-title-sm text-ink">挂载列表</h2>
              </div>
              <Badge>{mounts.length} 个</Badge>
            </div>

            <div className="space-y-1.5">
              {mounts.map((m) => {
                const active = m.id === activeMount?.id
                const pct = m.totalGB > 0 ? Math.min(100, Math.round((m.usedGB / m.totalGB) * 100)) : 0
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectMount(m.id)}
                    className={cn(
                      'w-full rounded-md border p-3 text-left transition-colors',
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
                        <StatusDot color={m.status === 'online' ? 'success' : m.status === 'syncing' ? 'warning' : 'muted'} />
                        <span className="text-[11px] text-muted">
                          {m.status === 'online' ? '在线' : m.status === 'syncing' ? '同步中' : '离线'}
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
                  </button>
                )
              })}
            </div>

            <Button variant="secondary" size="sm" className="mt-3 w-full border-dashed" onClick={() => setAddOpen(true)}>
              <Plus className="h-3.5 w-3.5" />
              添加挂载
            </Button>
            <p className="mt-3 text-center text-[11px] text-muted-soft">由 OpenList 内核统一代理 · v4.2.10</p>
          </Card>
        </aside>

        <div className="col-span-9">
          <Card className="overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-hairline-soft px-5 py-3">
              <div className="flex items-center gap-2">
                <FolderOpen className="h-4 w-4 text-primary" />
                <h2 className="type-title-sm text-ink">文件浏览器</h2>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative w-56">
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

            <div className="flex items-center justify-between gap-3 border-b border-hairline-soft bg-surface-soft px-5 py-2.5">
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
              <span className="shrink-0 text-[12px] text-muted-soft">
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
                  <th scope="col" className="type-caption-upper w-[168px] px-4 py-2.5 font-medium text-muted">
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
                    <td className="ut-tnum whitespace-nowrap px-4 py-2.5 text-[12.5px] text-muted">{node.date}</td>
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

            <div className="flex items-center justify-between border-t border-hairline-soft px-5 py-2.5 text-[12px] text-muted">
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
            <div className="flex items-start justify-between gap-6">
              <div>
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
                  onChange={(v) => {
                    if (realMode) {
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
                  'flex h-10 flex-1 items-center rounded-md border border-hairline bg-surface-dark-soft px-3 font-mono text-[13px]',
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
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title={realMode ? '添加本地挂载' : '添加挂载'}
        description={
          realMode
            ? '把本机目录接入 OpenList，统一出现在文件浏览器与 WebDAV 网关中。'
            : '接入一个新的存储源，统一挂载到文件浏览器与 WebDAV 网关。'
        }
        width={520}
        footer={
          <>
            <Button variant="secondary" onClick={() => setAddOpen(false)}>
              取消
            </Button>
            <Button variant="primary" onClick={handleAddMount}>
              <Plus className="h-4 w-4" />
              添加挂载
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {realMode ? (
            <Field label="挂载类型" htmlFor="mount-type">
              <div id="mount-type" className="flex h-10 items-center rounded-md border border-hairline-soft bg-surface-soft px-3 text-[13px] text-ink">
                本地目录 · OpenList Local 驱动
              </div>
            </Field>
          ) : (
            <Field label="挂载类型" htmlFor="mount-type">
              <Select
                id="mount-type"
                value={newType}
                onChange={(e) => setNewType(e.target.value)}
              >
                {MOUNT_TYPE_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="显示名称" htmlFor="mount-name">
            <Input
              id="mount-name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={realMode ? '例如：我的本地目录' : '例如：我的阿里云盘'}
            />
          </Field>
          <Field label="挂载路径" htmlFor="mount-path" hint="挂载后出现在根目录的位置，默认 /。">
            <Input
              id="mount-path"
              value={newPath}
              onChange={(e) => setNewPath(e.target.value)}
              className="font-mono text-[13px]"
            />
          </Field>
          {realMode && (
            <Field label="本地目录" htmlFor="mount-local-path" hint="该目录会以只读或读写方式挂载到 OpenList。">
              <div className="flex items-center gap-2">
                <Input
                  id="mount-local-path"
                  value={newLocalPath}
                  onChange={(e) => setNewLocalPath(e.target.value)}
                  placeholder="例如：D:\Media"
                  className="font-mono text-[13px]"
                />
                <Button variant="secondary" size="sm" onClick={pickLocalPath}>
                  选择目录
                </Button>
              </div>
            </Field>
          )}
          <div className="flex items-center justify-between rounded-md border border-hairline-soft bg-surface-soft px-3 py-2.5">
            <div>
              <div className="text-[13px] text-ink">只读挂载</div>
              <div className="text-[11.5px] text-muted-soft">开启后禁止写入、重命名与删除。</div>
            </div>
            <Switch checked={readOnly} onChange={setReadOnly} label="只读挂载" />
          </div>
        </div>
      </Modal>
    </>
  )
}
