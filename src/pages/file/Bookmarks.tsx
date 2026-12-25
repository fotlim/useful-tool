import { useEffect, useMemo, useState } from 'react'
import {
  ArchiveRestore,
  Bookmark,
  Check,
  ExternalLink,
  FileDown,
  FileUp,
  Layers,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  PageHeader,
  Progress,
  Tabs,
  cn,
} from '../../components/ui'
import { useApp } from '../../lib/app-context'
import {
  bridge,
  isTauri,
  type BookmarkBackupInfo,
  type BookmarkEntry,
  type BookmarkScanProgress,
  type BookmarkScanSummary,
  type BookmarkSource,
  type PinnedBookmark,
} from '../../lib/bridge'

type BookmarkStatus = 'ok' | '404' | 'timeout' | 'redirect' | 'dead' | 'restricted' | 'unknown'

interface BookmarkItem {
  id: number | string
  title: string
  url: string
  folder: string
  status: BookmarkStatus
  source: string
  duplicate?: boolean
  sourceId?: string
  pinned?: boolean
  httpStatus?: number | null
}

interface BrowserSource {
  id: string
  name: string
  count: number
  meta: string
  path: string
  enabled: boolean
}

const INITIAL_SOURCES: BrowserSource[] = [
  {
    id: 'chrome',
    name: 'Chrome',
    count: 1842,
    meta: '默认配置文件',
    path: 'C:\\Users\\LinOcean\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Bookmarks',
    enabled: true,
  },
  {
    id: 'edge',
    name: 'Edge',
    count: 623,
    meta: '默认配置文件',
    path: 'C:\\Users\\LinOcean\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Bookmarks',
    enabled: true,
  },
  {
    id: 'firefox',
    name: 'Firefox',
    count: 382,
    meta: 'default-release',
    path: 'C:\\Users\\LinOcean\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\default-release\\places.sqlite',
    enabled: true,
  },
]

const BOOKMARKS: BookmarkItem[] = [
  { id: 1, title: 'GitHub · LinOcean/useful-tool', url: 'https://github.com/LinOcean/useful-tool', folder: '开发工具', status: 'ok', source: 'Chrome' },
  { id: 2, title: 'DeepSeek 开放平台', url: 'https://platform.deepseek.com', folder: '开发工具', status: 'ok', source: 'Chrome' },
  { id: 3, title: 'MDN Web Docs', url: 'https://developer.mozilla.org/zh-CN/', folder: '开发工具', status: 'ok', source: 'Chrome' },
  { id: 4, title: 'Vite 中文文档', url: 'https://cn.vitejs.dev', folder: '开发工具', status: 'ok', source: 'Edge' },
  { id: 5, title: '哔哩哔哩', url: 'https://www.bilibili.com', folder: '影音娱乐', status: 'ok', source: 'Chrome' },
  { id: 6, title: '知乎', url: 'https://www.zhihu.com', folder: '阅读学习', status: 'ok', source: 'Edge' },
  { id: 7, title: '少数派', url: 'https://sspai.com', folder: '阅读学习', status: 'ok', source: 'Chrome' },
  { id: 8, title: '语雀知识库', url: 'https://www.yuque.com', folder: '云盘文档', status: 'ok', source: 'Firefox' },
  { id: 9, title: '百度网盘', url: 'https://pan.baidu.com', folder: '云盘文档', status: 'ok', source: 'Chrome' },
  { id: 10, title: '掘金', url: 'https://juejin.cn', folder: '阅读学习', status: 'ok', source: 'Edge' },
  { id: 11, title: '豆瓣电影', url: 'https://movie.douban.com', folder: '影音娱乐', status: 'ok', source: 'Firefox' },
  { id: 12, title: '淘宝', url: 'https://www.taobao.com', folder: '购物生活', status: 'ok', source: 'Edge' },
  { id: 13, title: '旧版博客 · 2023', url: 'https://blog.linocean.dev/2023/05', folder: '博客', status: '404', source: 'Chrome' },
  { id: 14, title: '暑期活动页', url: 'https://example.com/event/2024', folder: '购物生活', status: 'timeout', source: 'Edge' },
  { id: 15, title: '内部 Wiki（旧）', url: 'https://wiki.linocean.dev/v1/old', folder: '工作', status: '404', source: 'Chrome' },
  { id: 16, title: '过期文档链接', url: 'https://docs.example.com/v1/old', folder: '云盘文档', status: 'timeout', source: 'Firefox' },
  { id: 17, title: '在线工具箱', url: 'https://tools.example.com', folder: '工具', status: '404', source: 'Chrome' },
  { id: 18, title: '图床外链', url: 'https://img.example.com/u/4421.png', folder: '设计素材', status: 'timeout', source: 'Firefox' },
  { id: 19, title: '课程回放页面', url: 'https://class.example.com/replay/36', folder: '阅读学习', status: '404', source: 'Edge' },
  { id: 20, title: '旧版 API 文档', url: 'https://api.example.com/v1/docs', folder: '开发工具', status: 'timeout', source: 'Chrome' },
  { id: 21, title: 'GitHub（重复收藏）', url: 'https://github.com/LinOcean/useful-tool/', folder: '未分类', status: 'ok', source: 'Firefox', duplicate: true },
  { id: 22, title: '知乎 - 首页', url: 'https://www.zhihu.com/', folder: '未分类', status: 'ok', source: 'Chrome', duplicate: true },
  { id: 23, title: '少数派（重复收藏）', url: 'https://sspai.com/', folder: '未分类', status: 'ok', source: 'Edge', duplicate: true },
  { id: 24, title: 'Vite 中文文档（重复）', url: 'https://cn.vitejs.dev/', folder: '未分类', status: 'ok', source: 'Chrome', duplicate: true },
  { id: 25, title: '掘金（重复）', url: 'https://juejin.cn/', folder: '未分类', status: 'ok', source: 'Edge', duplicate: true },
  { id: 26, title: '哔哩哔哩（重复）', url: 'https://www.bilibili.com/', folder: '未分类', status: 'ok', source: 'Chrome', duplicate: true },
  { id: 27, title: '网易云音乐（重复）', url: 'https://music.163.com/', folder: '未分类', status: 'ok', source: 'Firefox', duplicate: true },
  { id: 28, title: '百度网盘（重复）', url: 'https://pan.baidu.com/', folder: '未分类', status: 'ok', source: 'Edge', duplicate: true },
]

const CATEGORIES = [
  { name: '开发工具', count: 486 },
  { name: '阅读学习', count: 352 },
  { name: '影音娱乐', count: 298 },
  { name: '购物生活', count: 214 },
  { name: '设计素材', count: 176 },
  { name: '云盘文档', count: 165 },
  { name: '社交资讯', count: 142 },
  { name: '未分类', count: 1014 },
]

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message)
  }
  return String(error ?? '未知错误')
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function mapSource(source: BookmarkSource): BrowserSource {
  return {
    id: source.id,
    name: source.browser || source.name,
    count: source.count,
    meta: source.profile || source.kind,
    path: source.path,
    enabled: source.exists,
  }
}

function mapEntry(entry: BookmarkEntry): BookmarkItem {
  const status: BookmarkStatus =
    entry.status === 'ok' ||
    entry.status === 'redirect' ||
    entry.status === 'dead' ||
    entry.status === 'restricted'
      ? entry.status
      : 'unknown'
  return {
    id: entry.id,
    title: entry.title || entry.url,
    url: entry.url,
    folder: entry.folder || '未分类',
    status,
    source: entry.source,
    duplicate: entry.duplicate,
    sourceId: entry.sourceId,
    pinned: entry.pinned,
    httpStatus: entry.httpStatus ?? null,
  }
}

function CheckSquare({
  checked,
  onToggle,
  label,
}: {
  checked: boolean
  onToggle: () => void
  label: string
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      className={cn(
        'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
        checked ? 'border-primary bg-primary text-on-primary' : 'border-hairline bg-canvas text-transparent hover:border-primary',
      )}
    >
      <Check className="h-3 w-3" strokeWidth={3} />
    </button>
  )
}

function StatusBadge({ status }: { status: BookmarkStatus }) {
  const pillClass = 'inline-flex min-w-[76px] items-center justify-center gap-1.5 whitespace-nowrap'
  if (status === 'ok') {
    return (
      <Badge tone="success" dot className={pillClass}>
        正常
      </Badge>
    )
  }
  if (status === 'redirect') {
    return (
      <Badge tone="teal" dot className={pillClass}>
        重定向
      </Badge>
    )
  }
  if (status === 'restricted') {
    return (
      <Badge tone="warning" dot className={pillClass}>
        受限
      </Badge>
    )
  }
  if (status === 'dead') {
    return (
      <Badge tone="error" dot className={pillClass}>
        失效
      </Badge>
    )
  }
  if (status === '404') {
    return (
      <Badge tone="error" dot className={pillClass}>
        404
      </Badge>
    )
  }
  if (status === 'unknown') {
    return (
      <Badge tone="outline" className={pillClass}>
        <span className="h-1.5 w-1.5 shrink-0 rounded-full border border-muted-soft" aria-hidden />
        未检测
      </Badge>
    )
  }
  return (
    <Badge tone="warning" dot className={pillClass}>
      超时
    </Badge>
  )
}

export function Bookmarks() {
  const { toast } = useApp()
  const tauri = isTauri()
  const [sources, setSources] = useState<BrowserSource[]>(() => (isTauri() ? [] : INITIAL_SOURCES))
  const [items, setItems] = useState<BookmarkItem[]>(() => (isTauri() ? [] : BOOKMARKS))
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState(0)
  const [scanDetail, setScanDetail] = useState<{ scanned: number; total: number; currentUrl?: string } | null>(null)
  const [summary, setSummary] = useState<BookmarkScanSummary | null>(null)
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<number | string>>(new Set())
  const [removedIds, setRemovedIds] = useState<Set<number | string>>(new Set())
  const [pinned, setPinned] = useState<PinnedBookmark[]>([])
  const [backups, setBackups] = useState<BookmarkBackupInfo[]>([])
  const [backupOpen, setBackupOpen] = useState(false)
  const [backupLoading, setBackupLoading] = useState(false)
  const [exporting, setExporting] = useState(false)

  const selectedSources = sources.filter((s) => s.enabled)
  const selectedTotal = selectedSources.reduce((sum, s) => sum + s.count, 0)
  const stats = useMemo(() => {
    if (tauri) {
      const total = summary?.total ?? items.length
      const ok = summary
        ? summary.ok + summary.redirect
        : items.filter((item) => item.status === 'ok' || item.status === 'redirect').length
      const dead = summary
        ? summary.dead + summary.restricted
        : items.filter(
            (item) =>
              item.status === 'dead' ||
              item.status === 'restricted' ||
              item.status === '404' ||
              item.status === 'timeout',
          ).length
      const dup = summary?.duplicates ?? items.filter((item) => item.duplicate).length
      return { total, dead, dup, ok }
    }
    const total = selectedTotal
    const dead = Math.round((total * 37) / 2847)
    const dup = Math.round((total * 128) / 2847)
    return { total, dead, dup, ok: total - dead }
  }, [selectedTotal, tauri, summary, items])

  const refreshItems = async () => {
    const entries = await bridge.bookmarks.getItems()
    setItems(entries.map(mapEntry))
    return entries
  }

  const reloadAll = async () => {
    const [found, entries] = await Promise.all([bridge.bookmarks.discoverSources(), bridge.bookmarks.load()])
    setSources(found.map(mapSource))
    setItems(entries.map(mapEntry))
    setSummary(null)
  }

  useEffect(() => {
    if (!tauri) return
    let cancelled = false
    const unsubs: Array<() => void> = []
    const register = (pending: Promise<() => void>) => {
      void pending
        .then((off) => {
          if (cancelled) off()
          else unsubs.push(off)
        })
        .catch(() => undefined)
    }

    register(
      bridge.bookmarks.onScanProgress((progress: BookmarkScanProgress) => {
        if (cancelled) return
        setScanProgress(progress.total > 0 ? Math.round((progress.scanned / progress.total) * 100) : 0)
        setScanDetail({ scanned: progress.scanned, total: progress.total, currentUrl: progress.currentUrl ?? undefined })
        if (!progress.done) setScanning(true)
      }),
    )
    register(
      bridge.bookmarks.onPinned((pins) => {
        if (!cancelled) setPinned(pins)
      }),
    )

    void (async () => {
      try {
        const found = await bridge.bookmarks.discoverSources()
        if (!cancelled) setSources(found.map(mapSource))
      } catch (err) {
        if (!cancelled) toast(`读取书签来源失败：${errorText(err)}`, 'error')
      }
      try {
        let entries = await bridge.bookmarks.getItems()
        if (entries.length === 0) entries = await bridge.bookmarks.load()
        if (!cancelled) setItems(entries.map(mapEntry))
      } catch {
        /* 尚未加载书签 */
      }
      try {
        const lastSummary = await bridge.bookmarks.getScanSummary()
        if (!cancelled && lastSummary) setSummary(lastSummary)
      } catch {
        /* 尚未扫描 */
      }
      try {
        const pins = await bridge.bookmarks.getPinned()
        if (!cancelled) setPinned(pins)
      } catch {
        /* 置顶不可用 */
      }
    })()

    return () => {
      cancelled = true
      for (const off of unsubs) off()
    }
  }, [tauri, toast])

  useEffect(() => {
    if (tauri) return
    void bridge.bookmarks
      .getPinned()
      .then((pins) => setPinned(pins))
      .catch(() => undefined)
  }, [tauri])

  const toggleSource = (id: string) => {
    setSources((prev) => prev.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)))
  }

  useEffect(() => {
    if (!scanning || tauri) return
    const timer = window.setInterval(() => {
      setScanProgress((p) => Math.min(100, p + 2))
    }, 30)
    return () => window.clearInterval(timer)
  }, [scanning, tauri])

  useEffect(() => {
    if (!tauri && scanning && scanProgress >= 100) {
      setScanning(false)
      toast(`扫描完成 · 共 ${stats.total} 条书签：可用 ${stats.ok}，失效 ${stats.dead}，重复 ${stats.dup}`, 'success')
    }
  }, [scanning, scanProgress, stats, toast, tauri])

  const startScan = () => {
    if (selectedSources.length === 0) {
      toast('请至少选择一个浏览器来源', 'warning')
      return
    }
    if (tauri) {
      setScanProgress(0)
      setScanDetail({ scanned: 0, total: selectedTotal })
      setScanning(true)
      toast(`开始扫描 ${selectedSources.map((s) => s.name).join(' / ')} · ${selectedTotal} 条书签`, 'info')
      void (async () => {
        try {
          const result = await bridge.bookmarks.startScan({ sourceIds: selectedSources.map((s) => s.id) })
          setSummary(result)
          setScanProgress(100)
          setScanning(false)
          await refreshItems()
          toast(
            `扫描完成 · 共 ${result.total} 条书签：可用 ${result.ok + result.redirect}，失效 ${result.dead + result.restricted}，重复 ${result.duplicates}`,
            'success',
          )
        } catch (err) {
          setScanning(false)
          toast(`扫描失败：${errorText(err)}`, 'error')
        }
      })()
      return
    }
    setScanProgress(0)
    setScanning(true)
    toast(`开始扫描 ${selectedSources.map((s) => s.name).join(' / ')} · ${selectedTotal} 条书签`, 'info')
  }

  const baseList = useMemo(() => items.filter((b) => !removedIds.has(b.id)), [items, removedIds])
  const visibleBookmarks = useMemo(() => {
    let list = baseList
    if (tab === 'dead') list = list.filter((b) => b.status !== 'ok' && b.status !== 'redirect' && b.status !== 'unknown')
    if (tab === 'dupes') list = list.filter((b) => b.duplicate)
    const q = query.trim().toLowerCase()
    if (q) list = list.filter((b) => `${b.title} ${b.url} ${b.folder} ${b.source}`.toLowerCase().includes(q))
    return list
  }, [baseList, tab, query])

  const allVisibleChecked = visibleBookmarks.length > 0 && visibleBookmarks.every((b) => selected.has(b.id))

  const toggleSelected = (id: number | string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allVisibleChecked) visibleBookmarks.forEach((b) => next.delete(b.id))
      else visibleBookmarks.forEach((b) => next.add(b.id))
      return next
    })
  }

  const cleanSelected = () => {
    if (selected.size === 0) {
      toast('请先勾选要清理的书签', 'warning')
      return
    }
    if (tauri) {
      const grouped = new Map<string, { sourceName: string; ids: string[] }>()
      for (const id of Array.from(selected)) {
        const item = items.find((entry) => String(entry.id) === String(id))
        if (!item?.sourceId) continue
        const bucket = grouped.get(item.sourceId) ?? { sourceName: item.source, ids: [] }
        bucket.ids.push(String(item.id))
        grouped.set(item.sourceId, bucket)
      }
      if (grouped.size === 0) {
        toast('选中的书签缺少来源信息，请刷新后重试', 'warning')
        return
      }
      void (async () => {
        let removed = 0
        let blocked = 0
        for (const [sourceId, bucket] of Array.from(grouped.entries())) {
          try {
            const result = await bridge.bookmarks.cleanSelected({ sourceId, bookmarkIds: bucket.ids })
            removed += result.removed
          } catch (err) {
            const message = errorText(err)
            if (message.includes('E_BROWSER_RUNNING')) {
              blocked += 1
              toast(`「${bucket.sourceName}」正在运行，无法清理：请先关闭浏览器后重试`, 'warning')
            } else {
              toast(`清理「${bucket.sourceName}」失败：${message}`, 'error')
            }
          }
        }
        try {
          await refreshItems()
        } catch {
          /* 忽略刷新失败 */
        }
        if (removed > 0) {
          setSelected(new Set<number | string>())
          setSummary(null)
          toast(`已清理 ${removed} 条书签 · 已自动备份`, 'success')
        } else if (blocked > 0) {
          toast('未清理任何书签：请先关闭浏览器再重试', 'warning')
        }
      })()
      return
    }
    const ids = Array.from(selected)
    setRemovedIds((prev) => new Set([...prev, ...ids]))
    setSelected(new Set<number | string>())
    toast(`已清理 ${ids.length} 条书签 · 已从浏览器书签中移除`, 'success')
  }

  const openBookmark = (item: BookmarkItem) => {
    if (!tauri) {
      toast('已在浏览器打开书签（原型演示）', 'info')
      return
    }
    void bridge.bookmarks
      .openUrl(item.url)
      .then(() => toast('已在默认浏览器打开书签', 'info'))
      .catch((err) => toast(`打开书签失败：${errorText(err)}`, 'error'))
  }

  const isPinnedItem = (item: BookmarkItem) =>
    pinned.some((pin) => pin.id === String(item.id)) || Boolean(item.pinned)

  const togglePin = (item: BookmarkItem) => {
    if (!tauri) {
      toast('置顶书签仅在桌面版可用', 'info')
      return
    }
    const bookmark: PinnedBookmark = {
      id: String(item.id),
      title: item.title,
      url: item.url,
      domain: domainOf(item.url),
      addedAtMs: Date.now(),
    }
    void bridge.bookmarks
      .togglePinned(bookmark)
      .then((pins) => {
        setPinned(pins)
        toast(isPinnedItem(item) ? '已取消置顶' : '已置顶书签', 'success')
      })
      .catch((err) => toast(`更新置顶失败：${errorText(err)}`, 'error'))
  }

  const removePinned = (pin: PinnedBookmark) => {
    void bridge.bookmarks
      .togglePinned(pin)
      .then((pins) => {
        setPinned(pins)
        toast('已取消置顶', 'info')
      })
      .catch((err) => toast(`更新置顶失败：${errorText(err)}`, 'error'))
  }

  const openPinned = (pin: PinnedBookmark) => {
    void bridge.bookmarks
      .openUrl(pin.url)
      .then(() => toast('已在默认浏览器打开书签', 'info'))
      .catch((err) => toast(`打开书签失败：${errorText(err)}`, 'error'))
  }

  const openBackupDialog = () => {
    setBackupOpen(true)
    setBackupLoading(true)
    void bridge.bookmarks
      .listBackups()
      .then(setBackups)
      .catch((err) => toast(`读取备份失败：${errorText(err)}`, 'error'))
      .finally(() => setBackupLoading(false))
  }

  const restoreBackup = (backup: BookmarkBackupInfo) => {
    void bridge.bookmarks
      .restoreBackup(backup.path)
      .then(async () => {
        toast(`已恢复备份：${backup.fileName}`, 'success')
        await reloadAll()
        setBackupOpen(false)
      })
      .catch((err) => toast(`恢复备份失败：${errorText(err)}`, 'error'))
  }

  const exportHtml = () => {
    if (!tauri) {
      toast('导出 HTML 仅在桌面版可用', 'info')
      return
    }
    setExporting(true)
    void bridge.bookmarks
      .exportHtml({})
      .then((path) => toast(`已导出书签 HTML：${path}`, 'success'))
      .catch((err) => toast(`导出失败：${errorText(err)}`, 'error'))
      .finally(() => setExporting(false))
  }

  const rescanSources = () => {
    if (!tauri) {
      setSources(INITIAL_SOURCES)
      setItems(BOOKMARKS)
      setSummary(null)
      toast('已重新扫描浏览器书签来源（演示数据）', 'success')
      return
    }
    void (async () => {
      try {
        await reloadAll()
        toast('已重新扫描浏览器书签来源', 'success')
      } catch (err) {
        toast(`重新扫描来源失败：${errorText(err)}`, 'error')
      }
    })()
  }

  const importBookmarksHtml = () => {
    if (!tauri) {
      toast('导入 HTML 仅在桌面版可用', 'info')
      return
    }
    void (async () => {
      try {
        const [path] = await bridge.app.pickFiles({
          filters: [{ name: '书签 HTML', extensions: ['html', 'htm'] }],
          multiple: false,
          title: '导入 HTML 书签',
        })
        if (!path) return
        const entries = await bridge.bookmarks.importHtml({ path })
        setItems(entries.map(mapEntry))
        setSummary(null)
        toast(`已导入 ${entries.length} 条 HTML 书签`, 'success')
      } catch (err) {
        toast(`导入书签失败：${errorText(err)}`, 'error')
      }
    })()
  }

  const categoryList = useMemo(() => {
    if (!tauri) return CATEGORIES
    const counts = new Map<string, number>()
    for (const item of items) {
      const name = item.folder.trim() || '未分类'
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
  }, [tauri, items])

  const tabItems = [
    { id: 'all', label: '全部书签', count: stats.total },
    { id: 'dead', label: '死链', count: stats.dead },
    { id: 'dupes', label: '重复项', count: stats.dup },
    { id: 'categories', label: '分类整理' },
  ]

  const hasScanResult = tauri ? summary !== null : true
  const okMetric = hasScanResult ? stats.ok : '—'
  const deadMetric = hasScanResult ? stats.dead : '—'
  const dupMetric = hasScanResult ? stats.dup : '—'
  const healthPct = hasScanResult && stats.total > 0 ? Math.round((stats.ok / stats.total) * 100) : 0

  return (
    <>
      <PageHeader
        eyebrow="文件与效率 · BOOKMARKS"
        title="书签管理"
        description="统一扫描 Chrome、Edge、Firefox 的本地书签，找出死链与重复项，再按主题重新整理。"
        actions={
          <>
            {tauri && (
              <>
                <Button variant="secondary" onClick={openBackupDialog}>
                  <ArchiveRestore className="h-4 w-4" />
                  备份恢复
                </Button>
                <Button variant="secondary" onClick={exportHtml} disabled={exporting}>
                  <FileDown className="h-4 w-4" />
                  {exporting ? '导出中…' : '导出 HTML'}
                </Button>
              </>
            )}
            <Badge tone="outline" className="h-10 px-4">
              {tauri ? '扫描只读 · 清理会写回' : '只读扫描 · 不改浏览器数据'}
            </Badge>
          </>
        }
      />

      <section className="grid grid-cols-12 items-stretch gap-4" aria-label="书签概览">
        <Card className="col-span-7 flex min-h-[300px] flex-col p-5">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Bookmark className="h-4 w-4 text-primary" strokeWidth={1.8} />
                <h2 className="type-title-md text-ink">书签来源与分布</h2>
              </div>
              <p className="mt-1 text-[12.5px] text-muted">
                已选 <span className="ut-tnum text-ink">{selectedSources.length}</span> / {sources.length} 个来源 · 本地只读扫描
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button variant="ghost" size="sm" onClick={rescanSources}>
                <RefreshCw className="h-3.5 w-3.5" />
                重新扫描来源
              </Button>
              <Button variant="ghost" size="sm" onClick={importBookmarksHtml}>
                <FileUp className="h-3.5 w-3.5" />
                导入 HTML
              </Button>
            </div>
          </div>

          <div className="mt-3 border-y border-hairline-soft">
            {sources.length === 0 ? (
              <p className="px-3 py-7 text-center text-[12.5px] text-muted">
                未发现可用的浏览器书签文件。请确认 Chrome / Edge / Firefox 至少使用过一次。
              </p>
            ) : (
              sources.map((s) => (
                <div
                  key={s.id}
                  onClick={() => toggleSource(s.id)}
                  className={cn(
                    'flex cursor-pointer items-center gap-3 px-2 py-2.5 transition-colors first:pt-3 last:pb-3 hover:bg-surface-soft',
                    !s.enabled && 'opacity-60',
                  )}
                >
                  <CheckSquare
                    checked={s.enabled}
                    onToggle={() => toggleSource(s.id)}
                    label={`选择 ${s.name} 书签来源`}
                  />
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-card text-[13px] font-semibold text-ink">
                    {(s.name || '?')[0]}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[13.5px] font-[500] text-ink">{s.name}</span>
                      <span className="shrink-0 rounded-pill border border-hairline px-1.5 py-0.5 text-[10px] text-muted-soft">
                        {s.meta}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted-soft" title={s.path}>
                      {s.path}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="ut-tnum text-[16px] leading-none text-ink">
                      {s.count}
                      <span className="ml-1 text-[11px] font-normal text-muted">条</span>
                    </div>
                    <div className={cn('mt-1 text-[10.5px]', s.enabled ? 'text-primary' : 'text-muted-soft')}>
                      {s.enabled ? '已选择' : '未选择'}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="mt-auto pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="h-3.5 w-3.5 text-muted" />
                <span className="type-caption-upper text-muted">文件夹分布</span>
              </div>
              <span className="inline-flex items-center gap-1.5 text-[11.5px] text-muted">
                <Pin className="h-3 w-3 text-muted-soft" />
                已置顶到工作台 <span className="ut-tnum text-ink">{pinned.length}</span> 个
              </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {categoryList.length > 0 ? (
                <>
                  {categoryList.slice(0, 8).map((c) => (
                    <span
                      key={c.name}
                      className="inline-flex items-center gap-1.5 rounded-pill border border-hairline bg-surface-soft px-2.5 py-1 text-[11.5px] text-ink"
                    >
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-hidden />
                      {c.name}
                      <span className="ut-tnum text-muted-soft">· {c.count}</span>
                    </span>
                  ))}
                  {categoryList.length > 8 && (
                    <span className="inline-flex items-center rounded-pill border border-hairline px-2.5 py-1 text-[11.5px] text-muted">
                      +{categoryList.length - 8} 个分类
                    </span>
                  )}
                </>
              ) : (
                <span className="text-[11.5px] text-muted-soft">暂无文件夹数据，扫描后自动统计。</span>
              )}
            </div>
          </div>
        </Card>

        <Card className="col-span-5 flex flex-col p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="type-caption-upper text-muted">LINK CHECK</div>
              <h2 className="mt-1 type-title-md text-ink">书签体检</h2>
              <p className="mt-1 text-[12.5px] leading-[1.5] text-muted">
                逐个检查 HTTP 状态与重复 URL；只读扫描，不会改动浏览器数据。
              </p>
            </div>
            <Badge tone={scanning ? 'warning' : 'success'} dot className="mt-0.5 shrink-0">
              {scanning ? '扫描中' : '就绪'}
            </Badge>
          </div>

          <div className="mt-4 grid grid-cols-4 divide-x divide-hairline-soft rounded-md border border-hairline-soft bg-surface-soft py-2.5">
            <div className="px-3 pl-4">
              <div className="type-caption-upper text-muted">总数</div>
              <div className="ut-tnum mt-0.5 font-mono text-[20px] leading-tight text-ink">{stats.total}</div>
            </div>
            <div className="px-3">
              <div className="type-caption-upper text-muted">可用</div>
              <div className="ut-tnum mt-0.5 font-mono text-[20px] leading-tight text-accent-teal">{okMetric}</div>
            </div>
            <div className="px-3">
              <div className="type-caption-upper text-muted">失效</div>
              <div className="ut-tnum mt-0.5 font-mono text-[20px] leading-tight text-error">{deadMetric}</div>
            </div>
            <div className="px-3 pr-4">
              <div className="type-caption-upper text-muted">重复</div>
              <div className="ut-tnum mt-0.5 font-mono text-[20px] leading-tight text-ink">{dupMetric}</div>
            </div>
          </div>

          <div className="mt-3">
            <div className="flex items-center justify-between text-[11.5px]">
              <span className="text-muted">健康度</span>
              <span className="ut-tnum text-ink">{hasScanResult ? `${healthPct}%` : '待扫描'}</span>
            </div>
            <Progress
              value={healthPct}
              tone={healthPct >= 90 ? 'teal' : healthPct >= 70 ? 'primary' : 'warning'}
              className="mt-1.5"
              height={4}
            />
          </div>

          <div className="mt-3">
            {scanning ? (
              <div className="rounded-md border border-hairline-soft bg-surface-soft px-3 py-2.5">
                <div className="flex justify-between text-[12px] text-muted">
                  <span>正在扫描 {selectedSources.length} 个来源…</span>
                  <span className="ut-tnum">{scanProgress}%</span>
                </div>
                <Progress value={scanProgress} className="mt-2" />
                <div className="ut-tnum mt-1 text-[11px] text-muted-soft">
                  已检查 {scanDetail ? scanDetail.scanned : Math.round((selectedTotal * scanProgress) / 100)} /{' '}
                  {scanDetail ? scanDetail.total : selectedTotal} 条链接
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between text-[12px] text-muted">
                <span>
                  已选 {selectedSources.length} / {sources.length} 个来源
                </span>
                <span>只读扫描 · 不改浏览器数据</span>
              </div>
            )}
          </div>

          <Button variant="primary" className="mt-3 w-full" onClick={startScan} disabled={scanning}>
            <RefreshCw className={cn('h-4 w-4', scanning && 'animate-spin')} />
            {scanning ? '正在扫描…' : '开始扫描'}
          </Button>
          <p className="mt-2 text-center text-[11px] text-muted-soft">
            {tauri
              ? summary
                ? `上次扫描：${summary.total} 条 · 用时 ${(summary.elapsedMs / 1000).toFixed(1)} 秒`
                : '尚未扫描'
              : '上次扫描：今天 09:42 · 用时 1.6 秒'}
          </p>
        </Card>
      </section>

      {tauri && pinned.length > 0 && (
        <section className="mt-4" aria-label="置顶书签">
          <Card className="p-4">
            <div className="flex items-center gap-2">
              <Pin className="h-4 w-4 text-muted" />
              <h2 className="type-title-sm text-ink">置顶书签</h2>
              <Badge>{pinned.length}</Badge>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {pinned.map((pin) => (
                <div
                  key={pin.id}
                  className="flex items-center gap-1 rounded-pill border border-hairline bg-canvas py-1 pl-3 pr-1.5"
                >
                  <button
                    type="button"
                    onClick={() => openPinned(pin)}
                    className="flex min-w-0 items-center gap-2 text-[12.5px] text-ink hover:text-primary"
                    title={pin.url}
                  >
                    <span className="max-w-[220px] truncate">{pin.title}</span>
                    <span className="text-[11px] text-muted-soft">{pin.domain}</span>
                    <ExternalLink className="h-3 w-3 shrink-0 text-muted-soft" />
                  </button>
                  <button
                    type="button"
                    aria-label={`取消置顶 ${pin.title}`}
                    onClick={() => removePinned(pin)}
                    className="rounded-full p-1 text-muted-soft hover:bg-surface-soft hover:text-error"
                  >
                    <PinOff className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </Card>
        </section>
      )}

      <Card className="mt-4 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft px-5 py-3">
          <Tabs items={tabItems} value={tab} onChange={setTab} size="sm" />
          {tab !== 'categories' && (
            <div className="flex items-center gap-2">
              <div className="relative w-56">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-soft" />
                <Input
                  aria-label="搜索书签"
                  placeholder="搜索标题、URL 或文件夹…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="pl-9"
                />
              </div>
              <Button variant="danger" size="sm" onClick={cleanSelected}>
                <Trash2 className="h-3.5 w-3.5" />
                清理已选{selected.size > 0 ? `（${selected.size}）` : ''}
              </Button>
            </div>
          )}
        </div>

        {tab === 'categories' ? (
          <div className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="type-title-md text-ink">分类整理</h3>
                <p className="mt-1 text-[12.5px] text-muted">
                  {tauri
                    ? `按浏览器书签文件夹归类 · ${categoryList.length} 个分类 · 共 ${items.length} 条书签。`
                    : '按域名与标题关键词自动归类 · 8 个分类 · 已归类 1833 条，未分类 1014 条。'}
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  toast(
                    tauri ? '分类整理为只读预览，不会写回浏览器书签' : '已按分类建议整理 1014 条未分类书签',
                    tauri ? 'info' : 'success',
                  )
                }
              >
                <Sparkles className="h-3.5 w-3.5" />
                一键归类
              </Button>
            </div>
            <div className="mt-5 flex flex-wrap gap-2.5">
              {categoryList.map((c) => (
                <button
                  key={c.name}
                  type="button"
                  onClick={() => toast(`已筛选「${c.name}」分类 · ${c.count} 条`, 'info')}
                  className="flex items-center gap-2 rounded-pill border border-hairline bg-canvas px-4 py-2 text-[13px] text-ink transition-colors hover:border-primary hover:bg-surface-soft"
                >
                  <span className="h-2 w-2 rounded-full bg-primary" aria-hidden />
                  {c.name}
                  <span className="ut-tnum type-caption text-muted">{c.count}</span>
                </button>
              ))}
            </div>
            <div className="mt-5 grid grid-cols-4 gap-3">
              {categoryList.slice(0, 4).map((c) => (
                <div key={c.name} className="rounded-md border border-hairline-soft bg-surface-soft px-3 py-2.5">
                  <div className="flex items-center justify-between text-[12.5px] text-ink">
                    <span>{c.name}</span>
                    <span className="ut-tnum text-muted">{c.count}</span>
                  </div>
                  <Progress value={Math.round((c.count / (tauri ? stats.total || 1 : 2847)) * 100)} className="mt-2" height={4} />
                </div>
              ))}
            </div>
            <p className="mt-4 text-[11.5px] text-muted-soft">分类为本地规则匹配结果，可随时修改；原始文件夹结构保持不变。</p>
          </div>
        ) : (
          <>
            <table className="w-full table-fixed border-collapse text-left">
              <thead>
                <tr className="border-b border-hairline-soft">
                  <th scope="col" className="w-10 px-4 py-2.5">
                    <CheckSquare checked={allVisibleChecked} onToggle={toggleAllVisible} label="全选当前列表" />
                  </th>
                  <th scope="col" className="type-caption-upper px-3 py-2.5 font-medium text-muted">
                    标题
                  </th>
                  <th scope="col" className="type-caption-upper w-[280px] px-3 py-2.5 font-medium text-muted">
                    URL
                  </th>
                  <th scope="col" className="type-caption-upper w-[92px] px-3 py-2.5 font-medium text-muted">
                    文件夹
                  </th>
                  <th scope="col" className="type-caption-upper w-[132px] whitespace-nowrap px-3 py-2.5 font-medium text-muted">
                    来源
                  </th>
                  <th scope="col" className="type-caption-upper w-[116px] px-3 py-2.5 pr-6 font-medium text-muted">
                    状态
                  </th>
                </tr>
              </thead>
              <tbody>
                {visibleBookmarks.map((b) => (
                  <tr
                    key={b.id}
                    className={cn(
                      'border-b border-hairline-soft transition-colors last:border-b-0 hover:bg-surface-soft',
                      selected.has(b.id) && 'bg-surface-soft',
                    )}
                  >
                    <td className="px-4 py-2.5">
                      <CheckSquare
                        checked={selected.has(b.id)}
                        onToggle={() => toggleSelected(b.id)}
                        label={`选择书签 ${b.title}`}
                      />
                    </td>
                    <td className="min-w-0 px-3 py-2.5">
                      <div className="flex min-w-0 items-center gap-2">
                        {tauri ? (
                          <button
                            type="button"
                            onClick={() => openBookmark(b)}
                            className="min-w-0 flex-1 truncate text-left text-[13px] text-ink hover:text-primary"
                            title={b.url}
                          >
                            {b.title}
                          </button>
                        ) : (
                          <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{b.title}</span>
                        )}
                        {b.duplicate && (
                          <span className="shrink-0 rounded-pill border border-hairline px-2 py-0.5 text-[10px] text-muted">
                            重复
                          </span>
                        )}
                        {tauri && (
                          <button
                            type="button"
                            aria-label={`${isPinnedItem(b) ? '取消置顶' : '置顶'} ${b.title}`}
                            onClick={() => togglePin(b)}
                            className="shrink-0 rounded p-0.5 text-muted-soft hover:bg-surface-soft hover:text-primary"
                          >
                            {isPinnedItem(b) ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="min-w-0 px-3 py-2.5">
                      <span className="block min-w-0 max-w-full truncate font-mono text-[11.5px] text-muted">{b.url}</span>
                    </td>
                    <td className="px-3 py-2.5 text-[12px] text-muted">{b.folder}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-[12px] text-muted">{b.source}</td>
                    <td className="px-3 py-2.5 pr-6">
                      <StatusBadge status={b.status} />
                    </td>
                  </tr>
                ))}
                {visibleBookmarks.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-5 py-12 text-center text-[13px] text-muted">
                      没有找到匹配的书签
                      <button type="button" onClick={() => setQuery('')} className="ml-2 text-primary hover:underline">
                        清空搜索
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            <div className="flex items-center justify-between border-t border-hairline-soft px-5 py-2.5 text-[12px] text-muted">
              <span>显示 {visibleBookmarks.length} 条{tauri ? '' : '示例'}</span>
              <span className="text-muted-soft">
                {tab === 'dead'
                  ? tauri
                    ? '死链 · 受限'
                    : '404 与超时的链接'
                  : tab === 'dupes'
                    ? 'URL 归一化后重复'
                    : tauri
                      ? '按浏览器书签顺序'
                      : '按最近访问排序'}
              </span>
            </div>
          </>
        )}
      </Card>

      {tauri && (
        <Modal
          open={backupOpen}
          onClose={() => setBackupOpen(false)}
          title="书签备份"
          description="清理书签前会自动备份原始文件；可在这里恢复到任意备份点。"
          width={680}
          footer={
            <Button variant="secondary" onClick={() => setBackupOpen(false)}>
              关闭
            </Button>
          }
        >
          {backupLoading ? (
            <p className="text-[13px] text-muted">正在读取备份…</p>
          ) : backups.length === 0 ? (
            <p className="text-[13px] text-muted">暂无备份。执行一次清理后会自动生成备份。</p>
          ) : (
            <div className="space-y-2">
              {backups.map((backup) => (
                <div
                  key={backup.path}
                  className="flex items-center justify-between gap-3 rounded-md border border-hairline-soft bg-surface-soft px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="truncate text-[13px] text-ink">{backup.fileName}</div>
                    <div className="truncate text-[11.5px] text-muted-soft">
                      {backup.browser} · {backup.profile} · {new Date(backup.timestampMs).toLocaleString()} ·{' '}
                      {formatSize(backup.sizeBytes)}
                    </div>
                  </div>
                  <Button variant="secondary" size="sm" onClick={() => restoreBackup(backup)}>
                    <ArchiveRestore className="h-3.5 w-3.5" />
                    恢复
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}
    </>
  )
}
