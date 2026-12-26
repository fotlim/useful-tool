import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ClipboardList,
  Code2,
  Copy,
  HardDrive,
  Image as ImageIcon,
  Link2,
  Lock,
  Pin,
  Plus,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  Type,
  X,
} from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Input,
  PageHeader,
  Progress,
  SectionHeading,
  Switch,
  Tabs,
  cn,
} from '../../components/ui'
import { useApp } from '../../lib/app-context'
import { bridge, isTauri, type ClipEntry, type ClipboardState } from '../../lib/bridge'

type ClipType = 'text' | 'link' | 'code' | 'image' | 'files'

interface ClipItem {
  id: number | string
  type: ClipType
  content: string
  source: string
  time: string
  pinned?: boolean
}

interface PinnedSnippet {
  id: string
  tag: string
  content: string
  kind: 'text' | 'code'
  uses: number
}

const CLIP_HISTORY: ClipItem[] = [
  { id: 1, type: 'text', content: 'https://github.com/LinOcean/useful-tool', source: 'Chrome', time: '刚刚' },
  { id: 2, type: 'code', content: 'pnpm create vite@latest useful-tool -- --template react-ts', source: 'Windows Terminal', time: '2 分钟前' },
  { id: 3, type: 'text', content: '明天 10:00 组会，3F 东会议室', source: '微信', time: '15 分钟前' },
  { id: 4, type: 'image', content: '屏幕截图 · 1440 × 900', source: '截图工具', time: '23 分钟前' },
  { id: 5, type: 'text', content: '发票抬头：深圳市鲸鱼科技有限公司', source: '微信', time: '34 分钟前' },
  { id: 6, type: 'code', content: 'const [theme, setTheme] = useState<ThemeSetting>("light")', source: 'VS Code', time: '52 分钟前' },
  { id: 7, type: 'text', content: '顺丰速运 SF14287730912', source: '短信', time: '1 小时前' },
  { id: 8, type: 'image', content: '设计稿片段 · 1680 × 1050', source: 'Figma', time: '1 小时前' },
  { id: 9, type: 'code', content: "SELECT id, title FROM bookmarks WHERE status = '404' ORDER BY id DESC;", source: 'DataGrip', time: '2 小时前' },
  { id: 10, type: 'text', content: '会议链接：https://meeting.example.com/j/8823-4410', source: '钉钉', time: '3 小时前' },
  { id: 11, type: 'code', content: 'curl -X POST http://127.0.0.1:5244/api/fs/list -H "Authorization: Bearer ***"', source: 'Windows Terminal', time: '昨天 17:20' },
  { id: 12, type: 'image', content: '二维码截图 · 520 × 520', source: '微信', time: '昨天 15:03' },
  { id: 13, type: 'text', content: 'D:\\UsefulTool\\output', source: '文件资源管理器', time: '昨天 14:30' },
  { id: 14, type: 'code', content: 'git commit -m "feat: add clipboard history search"', source: 'Windows Terminal', time: '昨天 11:08' },
]

const PINNED_SNIPPETS: PinnedSnippet[] = [
  { id: 'p1', tag: '常用回复', content: '收到，我马上看，稍后回复您。', kind: 'text', uses: 42 },
  { id: 'p2', tag: '发票抬头', content: '深圳市鲸鱼科技有限公司 · 纳税人识别号 91440300MA5F000000', kind: 'text', uses: 16 },
  { id: 'p3', tag: '类型检查', content: 'pnpm exec tsc --noEmit', kind: 'code', uses: 31 },
]

const TYPE_LABEL: Record<ClipType, string> = { text: '文本', link: '链接', code: '代码', image: '图片', files: '文件' }

const TAB_ITEMS = [
  { id: 'all', label: '全部', count: 248 },
  { id: 'text', label: '文本', count: 186 },
  { id: 'code', label: '代码', count: 42 },
  { id: 'image', label: '图片', count: 20 },
]

function TypeIcon({ type, className }: { type: ClipType; className?: string }) {
  if (type === 'code') return <Code2 className={className} />
  if (type === 'image') return <ImageIcon className={className} />
  if (type === 'link') return <Link2 className={className} />
  if (type === 'files') return <HardDrive className={className} />
  return <Type className={className} />
}

function normalizeKind(kind: string): ClipType {
  if (kind === 'link' || kind === 'code' || kind === 'image' || kind === 'files') return kind
  return 'text'
}

function timeAgo(timestampMs: number): string {
  if (!timestampMs) return '—'
  const minutes = Math.floor(Math.max(0, Date.now() - timestampMs) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days === 1) return '昨天'
  if (days < 7) return `${days} 天前`
  return new Date(timestampMs).toLocaleDateString('zh-CN')
}

function mapClipEntry(entry: ClipEntry): ClipItem {
  return {
    id: entry.id,
    type: normalizeKind(entry.kind),
    content: entry.preview || entry.content,
    source: entry.source,
    time: timeAgo(entry.timestampMs),
    pinned: entry.pinned,
  }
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

function copyText(text: string) {
  try {
    const clip = navigator.clipboard
    if (clip) void clip.writeText(text).catch(() => undefined)
  } catch {
    /* 无剪贴板权限的环境下静默失败，toast 仍提示原型演示 */
  }
}

export function ClipboardPage() {
  const realMode = isTauri()
  const { toast } = useApp()
  const [enabled, setEnabled] = useState(true)
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<ClipItem[]>(() => (realMode ? [] : CLIP_HISTORY))
  const [pinned, setPinned] = useState<PinnedSnippet[]>(PINNED_SNIPPETS)
  const [starred, setStarred] = useState<Set<number | string>>(new Set())
  const [ignorePm, setIgnorePm] = useState(true)
  const [sensitiveApps, setSensitiveApps] = useState<string[]>(['1Password', 'Bitwarden', '微信', '支付宝'])
  const [adding, setAdding] = useState(false)
  const [newApp, setNewApp] = useState('')
  const [realState, setRealState] = useState<ClipboardState | null>(null)

  const reloadReal = useCallback(async () => {
    const rows = await bridge.clipboard.list({ limit: 500 })
    setItems(rows.map(mapClipEntry))
  }, [])

  useEffect(() => {
    if (!realMode) return
    let active = true
    let stop: (() => void) | undefined
    const applyState = (state: ClipboardState) => {
      if (!active) return
      setRealState(state)
      setEnabled(state.enabled)
      setIgnorePm(state.ignorePasswordManagers)
      setSensitiveApps(state.sensitiveApps)
    }
    void (async () => {
      try {
        applyState(await bridge.clipboard.getState())
        const rows = await bridge.clipboard.list({ limit: 500 })
        if (active) setItems(rows.map(mapClipEntry))
      } catch (err) {
        if (active) toast(`读取剪贴板数据失败：${String(err)}`, 'error')
      }
    })()
    void bridge.clipboard
      .onUpdated((rows) => {
        if (!active) return
        setItems(rows.map(mapClipEntry))
        void bridge.clipboard
          .getState()
          .then((state) => {
            if (active) applyState(state)
          })
          .catch(() => undefined)
      })
      .then((off) => (stop = off))
      .catch(() => undefined)
    return () => {
      active = false
      stop?.()
    }
  }, [realMode, toast])

  const visible = useMemo(() => {
    let list = items
    if (tab !== 'all') list = list.filter((i) => i.type === tab)
    const q = query.trim().toLowerCase()
    if (q) list = list.filter((i) => `${i.content} ${i.source}`.toLowerCase().includes(q))
    return list
  }, [items, tab, query])

  const pinnedView = useMemo<PinnedSnippet[]>(
    () =>
      realMode
        ? items
            .filter((item) => item.pinned)
            .map((item) => ({
              id: String(item.id),
              tag: item.source || TYPE_LABEL[item.type],
              content: item.content,
              kind: item.type === 'code' ? 'code' : 'text',
              uses: 0,
            }))
        : pinned,
    [items, pinned, realMode],
  )

  const tabItems = useMemo(() => {
    if (!realMode) return TAB_ITEMS
    const countOf = (kind: ClipType) => items.filter((item) => item.type === kind).length
    return [
      { id: 'all', label: '全部', count: items.length },
      { id: 'text', label: '文本', count: countOf('text') },
      { id: 'link', label: '链接', count: countOf('link') },
      { id: 'code', label: '代码', count: countOf('code') },
      { id: 'image', label: '图片', count: countOf('image') },
      { id: 'files', label: '文件', count: countOf('files') },
    ]
  }, [items, realMode])

  const recordedCount = realMode ? realState?.itemCount ?? items.length : 248
  const storagePath = realMode ? realState?.dbPath ?? '—' : '%APPDATA%\\UsefulTool\\clipboard.db'
  const storageUsage = realMode
    ? `${fmtBytes(realState?.totalBytes ?? 0)} / ${fmtBytes(realState?.maxImageCacheBytes ?? 0)}`
    : '12.4 MB / 500 MB'
  const storagePct = realMode
    ? Math.min(100, Math.round(((realState?.totalBytes ?? 0) / Math.max(1, realState?.maxImageCacheBytes ?? 1)) * 100))
    : 2.5
  const storageLimit = realMode ? `最多 ${realState?.maxItems ?? 500} 条` : '30 天'

  const toggleEnabled = (next: boolean) => {
    if (realMode) {
      void bridge.clipboard
        .setEnabled(next)
        .then((state) => {
          setRealState(state)
          setEnabled(state.enabled)
          toast(state.enabled ? '剪贴板监听已启用' : '剪贴板监听已暂停', state.enabled ? 'success' : 'info')
        })
        .catch((err: unknown) => toast(`切换监听失败：${String(err)}`, 'error'))
      return
    }
    setEnabled(next)
    toast(next ? '剪贴板监听已启用' : '剪贴板监听已暂停', next ? 'success' : 'info')
  }

  const handlePaste = (item: ClipItem) => {
    if (!realMode) return
    const label = item.content.length > 42 ? `${item.content.slice(0, 42)}…` : item.content
    void bridge.clipboard
      .paste(String(item.id))
      .then(() => toast(`已回贴：${label}`, 'success'))
      .catch((err: unknown) => toast(`回贴失败：${String(err)}`, 'error'))
  }

  const toggleStar = (item: ClipItem) => {
    if (realMode) {
      void bridge.clipboard
        .togglePin(String(item.id))
        .then((entry) => {
          toast(entry.pinned ? '已置顶此条剪贴板记录' : '已取消置顶', entry.pinned ? 'success' : 'info')
          void reloadReal().catch(() => undefined)
        })
        .catch((err: unknown) => toast(`置顶失败：${String(err)}`, 'error'))
      return
    }
    const has = starred.has(item.id)
    setStarred((prev) => {
      const next = new Set(prev)
      if (next.has(item.id)) next.delete(item.id)
      else next.add(item.id)
      return next
    })
    toast(has ? '已取消置顶' : '已置顶此条剪贴板记录', has ? 'info' : 'success')
  }

  const unpin = (snippet: PinnedSnippet) => {
    if (realMode) {
      void bridge.clipboard
        .togglePin(snippet.id)
        .then((entry) => {
          toast(entry.pinned ? '已置顶此条记录' : '已取消置顶', 'info')
          void reloadReal().catch(() => undefined)
        })
        .catch((err: unknown) => toast(`取消置顶失败：${String(err)}`, 'error'))
      return
    }
    setPinned((prev) => prev.filter((p) => p.id !== snippet.id))
    toast(`已取消置顶「${snippet.tag}」`, 'info')
  }

  const addSensitiveApp = () => {
    const name = newApp.trim()
    if (!name) {
      toast('请输入应用名称', 'warning')
      return
    }
    if (sensitiveApps.includes(name)) {
      toast('该应用已在敏感应用列表中', 'warning')
      return
    }
    if (realMode) {
      const next = [...sensitiveApps, name]
      void bridge.clipboard
        .setSensitiveApps(next, ignorePm)
        .then((state) => {
          setRealState(state)
          setSensitiveApps(state.sensitiveApps)
          setNewApp('')
          setAdding(false)
          toast(`已添加敏感应用「${name}」`, 'success')
        })
        .catch((err: unknown) => toast(`添加失败：${String(err)}`, 'error'))
      return
    }
    setSensitiveApps((prev) => [...prev, name])
    setNewApp('')
    setAdding(false)
    toast(`已添加敏感应用「${name}」`, 'success')
  }

  const removeSensitiveApp = (name: string) => {
    if (realMode) {
      const next = sensitiveApps.filter((item) => item !== name)
      void bridge.clipboard
        .setSensitiveApps(next, ignorePm)
        .then((state) => {
          setRealState(state)
          setSensitiveApps(state.sensitiveApps)
          toast(`已从敏感应用列表移除「${name}」`, 'info')
        })
        .catch((err: unknown) => toast(`移除失败：${String(err)}`, 'error'))
      return
    }
    setSensitiveApps((prev) => prev.filter((n) => n !== name))
    toast(`已从敏感应用列表移除「${name}」`, 'info')
  }

  const toggleIgnorePm = (next: boolean) => {
    if (realMode) {
      void bridge.clipboard
        .setSensitiveApps(sensitiveApps, next)
        .then((state) => {
          setRealState(state)
          setIgnorePm(state.ignorePasswordManagers)
          setSensitiveApps(state.sensitiveApps)
          toast(next ? '已忽略密码管理器的复制内容' : '已允许记录密码管理器内容', next ? 'success' : 'info')
        })
        .catch((err: unknown) => toast(`设置失败：${String(err)}`, 'error'))
      return
    }
    setIgnorePm(next)
    toast(next ? '已忽略密码管理器的复制内容' : '已允许记录密码管理器内容', next ? 'success' : 'info')
  }

  const clearHistory = () => {
    if (realMode) {
      void bridge.clipboard
        .clearHistory(false)
        .then((rows) => {
          setItems(rows.map(mapClipEntry))
          setRealState((prev) => (prev ? { ...prev, itemCount: rows.length, pinnedCount: rows.filter((row) => row.pinned).length } : prev))
          toast('已清空剪贴板历史', 'success')
        })
        .catch((err: unknown) => toast(`清空失败：${String(err)}`, 'error'))
      return
    }
    setItems([])
    toast('已清空剪贴板历史', 'success')
  }

  const deleteItem = (item: ClipItem) => {
    if (!realMode) return
    void bridge.clipboard
      .deleteItem(String(item.id))
      .then((rows) => {
        setItems(rows.map(mapClipEntry))
        setRealState((prev) => (prev ? { ...prev, itemCount: rows.length, pinnedCount: rows.filter((row) => row.pinned).length } : prev))
        toast('已删除此条剪贴板记录', 'success')
      })
      .catch((err: unknown) => toast(`删除失败：${String(err)}`, 'error'))
  }

  return (
    <>
      <PageHeader
        eyebrow="文件与效率 · CLIPBOARD"
        title="剪贴板"
        description="自动记住每一次复制：文本、代码与图片，全部只保存在本机。常用片段钉在顶部，敏感内容自动过滤。"
        actions={
          <Badge tone="teal" dot className="h-10 px-4">
            <ShieldCheck className="h-3.5 w-3.5" />
            本地隐私模式
          </Badge>
        }
      />

      <Card className="flex flex-wrap items-center gap-4 px-5 py-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary text-on-primary">
          <ClipboardList className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="type-title-sm text-ink">剪贴板监听</h2>
            <Badge tone={enabled ? 'success' : 'outline'} dot={enabled}>
              {enabled ? '已启用' : '已暂停'}
            </Badge>
          </div>
          <p className="mt-0.5 text-[12.5px] text-muted">
            自动记录每一次复制 · 仅保存在本机 · 已记录 <span className="ut-tnum font-medium text-ink">{recordedCount}</span> 条
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-6">
          <div className="text-right">
            <div className="type-caption-upper text-muted">已记录</div>
            <div className="ut-tnum type-title-md text-ink">{recordedCount} 条</div>
          </div>
          <div className="h-8 w-px bg-hairline" aria-hidden />
          <div className="flex items-center gap-2.5">
            <span className="text-[12.5px] text-muted">启用剪贴板监听</span>
            <Switch
              checked={enabled}
              onChange={toggleEnabled}
              label="启用剪贴板监听"
            />
          </div>
        </div>
      </Card>

      <section className="mt-4 grid grid-cols-12 items-start gap-4 @max-[760px]/main:grid-cols-1">
        <div className="col-span-8 min-w-0 space-y-4 @max-[760px]/main:col-span-1">
          <div>
            <SectionHeading
              title="常用片段置顶"
              description="反复使用的短句、地址与命令，钉在这里一键复制。"
              action={<Badge>{pinnedView.length} 条</Badge>}
            />
            {pinnedView.length === 0 ? (
              <Card className="px-5 py-8 text-center text-[13px] text-muted">暂无置顶片段</Card>
            ) : (
              <div className="grid grid-cols-3 gap-3 @max-[760px]/main:grid-cols-1">
                {pinnedView.map((p) => (
                  <Card key={p.id} className="flex flex-col p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Badge tone="outline">{p.kind === 'code' ? '代码' : '文本'}</Badge>
                        <span className="type-caption min-w-0 truncate text-muted">{p.tag}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => unpin(p)}
                        className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted hover:text-ink"
                      >
                        <Pin className="h-3 w-3" />
                        取消置顶
                      </button>
                    </div>
                    <p
                      className={cn(
                        'mt-2 flex-1 text-[13px] leading-[1.55] text-ink',
                        p.kind === 'code' && 'font-mono text-[12px]',
                      )}
                    >
                      {p.content}
                    </p>
                    <div className="mt-3 flex items-center justify-between border-t border-hairline-soft pt-2.5">
                      <span className="text-[11px] text-muted-soft">
                        {p.uses > 0 ? `已使用 ${p.uses} 次` : '来自剪贴板历史置顶'}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          copyText(p.content)
                          toast('已复制置顶片段到剪贴板', 'success')
                        }}
                        className="type-caption inline-flex items-center gap-1 text-primary hover:underline"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        复制
                      </button>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </div>

          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft px-5 py-3">
              <div className="flex items-center gap-2">
                <h2 className="type-title-md text-ink">历史记录</h2>
                <Badge>{items.length} 条{realMode ? '记录' : '示例'}</Badge>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative w-60 max-w-full min-w-0">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-soft" />
                  <Input
                    aria-label="搜索剪贴板历史"
                    placeholder="搜索内容或来源…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    className="pl-9"
                  />
                </div>
                <Button variant="ghost" size="sm" onClick={clearHistory}>
                  <Trash2 className="h-3.5 w-3.5" />
                  清空历史
                </Button>
              </div>
            </div>
            <div className="border-b border-hairline-soft px-5 py-2">
              <Tabs items={tabItems} value={tab} onChange={setTab} size="sm" />
            </div>

            {visible.length === 0 ? (
              <div className="px-5 py-12 text-center text-[13px] text-muted">没有找到匹配的剪贴板记录</div>
            ) : (
              <div>
                {visible.map((item) => {
                  const isStarred = realMode ? Boolean(item.pinned) : starred.has(item.id)
                  return (
                    <div
                      key={item.id}
                      onClick={() => handlePaste(item)}
                      className={cn(
                        'grid items-center gap-3 border-b border-hairline-soft px-5 py-2.5 transition-colors last:border-b-0 hover:bg-surface-soft',
                        realMode
                          ? 'grid-cols-[32px_minmax(0,1fr)_112px_88px_92px] cursor-pointer @max-[760px]/main:grid-cols-[32px_minmax(0,1fr)_auto]'
                          : 'grid-cols-[32px_minmax(0,1fr)_112px_88px_64px] @max-[760px]/main:grid-cols-[32px_minmax(0,1fr)_auto]',
                      )}
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-surface-card text-muted">
                        <TypeIcon type={item.type} className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="hidden shrink-0 whitespace-nowrap rounded-pill bg-surface-card px-2 py-[2px] text-[11px] text-muted @max-[760px]/main:inline-flex">
                            {TYPE_LABEL[item.type]}
                          </span>
                          <p
                            className={cn(
                              'min-w-0 flex-1 truncate text-[13px] text-ink',
                              item.type === 'code' && 'font-mono text-[12px]',
                              item.type === 'image' && 'italic',
                            )}
                          >
                            {item.content}
                          </p>
                        </div>
                        <p className="hidden truncate text-[11px] text-muted-soft @max-[760px]/main:block">
                          {item.source} · {item.time}
                        </p>
                        <p className="shrink-0 whitespace-nowrap text-[11px] text-muted-soft @max-[760px]/main:hidden">{TYPE_LABEL[item.type]}</p>
                      </div>
                      <span className="truncate text-[12px] text-muted @max-[760px]/main:hidden">{item.source}</span>
                      <span className="text-right text-[12px] text-muted-soft @max-[760px]/main:hidden">{item.time}</span>
                      <div className="flex shrink-0 justify-end gap-0.5">
                        <button
                          type="button"
                          aria-label={realMode ? `回贴 ${item.content}` : `复制 ${item.content}`}
                          title={realMode ? '回贴' : '复制'}
                          onClick={(e) => {
                            e.stopPropagation()
                            if (realMode) {
                              handlePaste(item)
                              return
                            }
                            copyText(item.content)
                            toast('已复制到剪贴板', 'success')
                          }}
                          className="rounded-md p-1.5 text-muted transition-colors hover:bg-surface-cream-strong hover:text-ink"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={isStarred ? '取消置顶' : '置顶此条'}
                          aria-pressed={isStarred}
                          title={isStarred ? '取消置顶' : '置顶'}
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleStar(item)
                          }}
                          className={cn(
                            'rounded-md p-1.5 transition-colors hover:bg-surface-cream-strong',
                            isStarred ? 'text-primary' : 'text-muted hover:text-ink',
                          )}
                        >
                          <Star className={cn('h-3.5 w-3.5', isStarred && 'fill-current')} />
                        </button>
                        {realMode && (
                          <button
                            type="button"
                            aria-label={`删除 ${item.content}`}
                            title="删除"
                            onClick={(e) => {
                              e.stopPropagation()
                              deleteItem(item)
                            }}
                            className="rounded-md p-1.5 text-muted transition-colors hover:bg-surface-cream-strong hover:text-error"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-soft px-5 py-2.5 text-[12px] text-muted">
              <span>
                显示 {visible.length} / {items.length} 条{realMode ? '记录' : '示例'} · 已记录 {recordedCount} 条
              </span>
              <span className="text-muted-soft">
                {realMode
                  ? `文本 ${items.filter((i) => i.type === 'text').length} · 链接 ${items.filter((i) => i.type === 'link').length} · 代码 ${items.filter((i) => i.type === 'code').length} · 图片 ${items.filter((i) => i.type === 'image').length} · 文件 ${items.filter((i) => i.type === 'files').length}`
                  : '文本 186 · 代码 42 · 图片 20'}
              </span>
            </div>
          </Card>
        </div>

        <div className="col-span-4 min-w-0 space-y-4 @max-[760px]/main:col-span-1">
          <Card className="p-5">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-card text-accent-teal">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <div>
                <h2 className="type-title-md text-ink">隐私过滤</h2>
                <p className="text-[11.5px] text-muted-soft">敏感内容自动跳过，不写入历史</p>
              </div>
            </div>

            <div className="mt-4 flex items-center gap-2 rounded-md bg-surface-soft px-3 py-2.5">
              <ShieldCheck className="h-4 w-4 shrink-0 text-accent-teal" />
              <span className="text-[12px] text-ink">命中规则不写入历史</span>
            </div>

            <div className="mt-4 flex items-center justify-between gap-3">
              <div>
                <div className="text-[13px] text-ink">忽略密码管理器</div>
                <div className="text-[11.5px] text-muted-soft">来自密码管理器的复制不记录</div>
              </div>
              <Switch
                checked={ignorePm}
                onChange={toggleIgnorePm}
                label="忽略密码管理器"
              />
            </div>

            <div className="my-4 h-px w-full bg-hairline-soft" />

            <div>
              <div className="flex items-center justify-between">
                <span className="type-caption text-ink">敏感应用列表</span>
                <span className="ut-tnum text-[11px] text-muted-soft">{sensitiveApps.length} 个</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {sensitiveApps.map((app) => (
                  <div
                    key={app}
                    className="flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-hairline-soft px-2.5 py-1.5"
                  >
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] bg-surface-card text-[10px] font-semibold text-muted">
                      {app[0]}
                    </span>
                    <span className="min-w-0 truncate text-[12.5px] text-ink">{app}</span>
                    <button
                      type="button"
                      aria-label={`移除 ${app}`}
                      title="移除"
                      onClick={() => removeSensitiveApp(app)}
                      className="shrink-0 rounded p-0.5 text-muted-soft transition-colors hover:bg-surface-soft hover:text-error"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              {adding ? (
                <div className="mt-2 flex items-center gap-1.5">
                  <Input
                    autoFocus
                    aria-label="敏感应用名称"
                    placeholder="应用名称，例如 KeePass"
                    value={newApp}
                    onChange={(e) => setNewApp(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') addSensitiveApp()
                    }}
                    className="h-9 min-w-0 flex-1"
                  />
                  <Button variant="primary" size="sm" onClick={addSensitiveApp}>
                    添加
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setAdding(false)
                      setNewApp('')
                    }}
                  >
                    取消
                  </Button>
                </div>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-2 w-full justify-start"
                  onClick={() => setAdding(true)}
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加应用
                </Button>
              )}
            </div>

            <p className="mt-4 text-[11.5px] leading-[1.6] text-muted-soft">
              来自以上应用窗口的文本、链接与图片都不会进入历史；规则在本机匹配，不会上传任何内容。
            </p>
          </Card>

          <Card className="p-5">
            <div className="flex items-center gap-2">
              <HardDrive className="h-4 w-4 text-muted" />
              <h2 className="type-title-sm text-ink">本地存储</h2>
            </div>
            <div className="mt-3 space-y-2 text-[12px]">
              <div className="flex items-center justify-between gap-3">
                <span className="shrink-0 text-muted">数据库</span>
                <span className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-ink">{storagePath}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted">占用空间</span>
                <span className="ut-tnum text-ink">{storageUsage}</span>
              </div>
              <Progress value={storagePct} height={4} />
              <div className="flex items-center justify-between">
                <span className="text-muted">保留时长</span>
                <span className="text-ink">{storageLimit}</span>
              </div>
            </div>
            <div className="mt-3 flex items-center gap-1.5 text-[11.5px] text-muted-soft">
              <Lock className="h-3.5 w-3.5" />
              仅存储在本机 · 不上传云端
            </div>
          </Card>
        </div>
      </section>
    </>
  )
}
