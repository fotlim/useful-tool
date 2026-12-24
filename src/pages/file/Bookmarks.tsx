import { useEffect, useMemo, useState } from 'react'
import {
  Bookmark,
  Check,
  CircleAlert,
  CircleCheck,
  Layers,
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
  PageHeader,
  Progress,
  Tabs,
  cn,
} from '../../components/ui'
import { useApp } from '../../lib/app-context'

type BookmarkStatus = 'ok' | '404' | 'timeout'
type BookmarkSource = 'Chrome' | 'Edge' | 'Firefox'

interface BookmarkItem {
  id: number
  title: string
  url: string
  folder: string
  status: BookmarkStatus
  source: BookmarkSource
  duplicate?: boolean
}

interface BrowserSource {
  id: string
  name: BookmarkSource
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
  if (status === 'ok') {
    return (
      <Badge tone="success" dot>
        正常
      </Badge>
    )
  }
  if (status === '404') {
    return (
      <Badge tone="error" dot>
        404
      </Badge>
    )
  }
  return (
    <Badge tone="warning" dot>
      超时
    </Badge>
  )
}

export function Bookmarks() {
  const { toast } = useApp()
  const [sources, setSources] = useState<BrowserSource[]>(INITIAL_SOURCES)
  const [scanning, setScanning] = useState(false)
  const [scanProgress, setScanProgress] = useState(0)
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [removedIds, setRemovedIds] = useState<Set<number>>(new Set())

  const selectedSources = sources.filter((s) => s.enabled)
  const selectedTotal = selectedSources.reduce((sum, s) => sum + s.count, 0)
  const stats = useMemo(() => {
    const total = selectedTotal
    const dead = Math.round((total * 37) / 2847)
    const dup = Math.round((total * 128) / 2847)
    return { total, dead, dup, ok: total - dead }
  }, [selectedTotal])

  const toggleSource = (id: string) => {
    setSources((prev) => prev.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)))
  }

  useEffect(() => {
    if (!scanning) return
    const timer = window.setInterval(() => {
      setScanProgress((p) => Math.min(100, p + 2))
    }, 30)
    return () => window.clearInterval(timer)
  }, [scanning])

  useEffect(() => {
    if (scanning && scanProgress >= 100) {
      setScanning(false)
      toast(`扫描完成 · 共 ${stats.total} 条书签：可用 ${stats.ok}，失效 ${stats.dead}，重复 ${stats.dup}`, 'success')
    }
  }, [scanning, scanProgress, stats, toast])

  const startScan = () => {
    if (selectedSources.length === 0) {
      toast('请至少选择一个浏览器来源', 'warning')
      return
    }
    setScanProgress(0)
    setScanning(true)
    toast(`开始扫描 ${selectedSources.map((s) => s.name).join(' / ')} · ${selectedTotal} 条书签`, 'info')
  }

  const baseList = useMemo(() => BOOKMARKS.filter((b) => !removedIds.has(b.id)), [removedIds])
  const visibleBookmarks = useMemo(() => {
    let list = baseList
    if (tab === 'dead') list = list.filter((b) => b.status !== 'ok')
    if (tab === 'dupes') list = list.filter((b) => b.duplicate)
    const q = query.trim().toLowerCase()
    if (q) list = list.filter((b) => `${b.title} ${b.url} ${b.folder} ${b.source}`.toLowerCase().includes(q))
    return list
  }, [baseList, tab, query])

  const allVisibleChecked = visibleBookmarks.length > 0 && visibleBookmarks.every((b) => selected.has(b.id))

  const toggleSelected = (id: number) => {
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
    const ids = Array.from(selected)
    setRemovedIds((prev) => new Set([...prev, ...ids]))
    setSelected(new Set())
    toast(`已清理 ${ids.length} 条书签 · 已从浏览器书签中移除`, 'success')
  }

  const tabItems = [
    { id: 'all', label: '全部书签', count: stats.total },
    { id: 'dead', label: '死链', count: stats.dead },
    { id: 'dupes', label: '重复项', count: stats.dup },
    { id: 'categories', label: '分类整理' },
  ]

  return (
    <>
      <PageHeader
        eyebrow="文件与效率 · BOOKMARKS"
        title="书签管理"
        description="统一扫描 Chrome、Edge、Firefox 的本地书签，找出死链与重复项，再按主题重新整理。"
        actions={
          <Badge tone="outline" className="h-10 px-4">
            只读扫描 · 不改浏览器数据
          </Badge>
        }
      />

      <section className="grid grid-cols-12 items-stretch gap-4">
        <div className="col-span-8 grid grid-cols-3 gap-3">
          {sources.map((s) => (
            <Card
              key={s.id}
              onClick={() => toggleSource(s.id)}
              className={cn(
                'flex h-full cursor-pointer flex-col p-4 transition-colors',
                s.enabled ? 'border-primary bg-surface-soft' : 'hover:bg-surface-soft',
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-card text-[15px] font-semibold text-ink">
                    {s.name[0]}
                  </span>
                  <div className="min-w-0">
                    <div className="type-title-sm text-ink">{s.name}</div>
                    <div className="truncate text-[11px] text-muted-soft">{s.meta}</div>
                  </div>
                </div>
                <CheckSquare
                  checked={s.enabled}
                  onToggle={() => toggleSource(s.id)}
                  label={`选择 ${s.name} 书签来源`}
                />
              </div>
              <div className="mt-3 flex items-baseline gap-1.5">
                <span className="ut-tnum type-display-sm text-ink">{s.count}</span>
                <span className="text-[12px] text-muted">条书签</span>
              </div>
              <p className="mt-1 truncate font-mono text-[10.5px] text-muted-soft" title={s.path}>
                {s.path}
              </p>
              <div className="mt-auto flex items-center justify-between pt-2 text-[11px] text-muted-soft">
                <span>上次同步 12 分钟前</span>
                <span className={s.enabled ? 'text-primary' : undefined}>{s.enabled ? '已选择' : '未选择'}</span>
              </div>
            </Card>
          ))}
        </div>

        <Card className="col-span-4 flex flex-col justify-between p-5">
          <div>
            <div className="flex items-center justify-between">
              <span className="type-caption-upper text-muted">LINK CHECK</span>
              <Badge tone={scanning ? 'warning' : 'success'} dot>
                {scanning ? '扫描中' : '就绪'}
              </Badge>
            </div>
            <h2 className="mt-1.5 type-title-md text-ink">书签体检</h2>
            <p className="mt-1 text-[12.5px] text-muted">
              逐个检查 HTTP 状态与重复 URL，并给出分类建议。只读扫描，不会改动浏览器数据。
            </p>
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
                  已检查 {Math.round((selectedTotal * scanProgress) / 100)} / {selectedTotal} 条链接
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between text-[12px] text-muted">
                <span>
                  已选 {selectedSources.length} / {sources.length} 个来源
                </span>
                <span className="ut-tnum">{selectedTotal} 条</span>
              </div>
            )}
            <Button variant="primary" className="mt-3 w-full" onClick={startScan} disabled={scanning}>
              <RefreshCw className={cn('h-4 w-4', scanning && 'animate-spin')} />
              {scanning ? '正在扫描…' : '开始扫描'}
            </Button>
            <p className="mt-2 text-center text-[11px] text-muted-soft">上次扫描：今天 09:42 · 用时 1.6 秒</p>
          </div>
        </Card>
      </section>

      <section className="mt-4 grid grid-cols-4 gap-4" aria-label="扫描结果">
        <Card className="flex items-start gap-4 px-5 py-4">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
            <Bookmark className="h-4 w-4" />
          </span>
          <div>
            <div className="type-caption-upper text-muted">书签总数</div>
            <div className="ut-tnum type-display-sm text-ink">{stats.total}</div>
            <div className="text-[11.5px] text-muted-soft">{selectedSources.length} 个来源已选</div>
          </div>
        </Card>
        <Card className="flex items-start gap-4 px-5 py-4">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-card text-accent-teal">
            <CircleCheck className="h-4 w-4" />
          </span>
          <div>
            <div className="type-caption-upper text-muted">可用</div>
            <div className="ut-tnum type-display-sm text-ink">{stats.ok}</div>
            <div className="text-[11.5px] text-muted-soft">
              {stats.total > 0 ? ((stats.ok / stats.total) * 100).toFixed(1) : '0.0'}% 可正常访问
            </div>
          </div>
        </Card>
        <Card className="flex items-start gap-4 px-5 py-4">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-card text-error">
            <CircleAlert className="h-4 w-4" />
          </span>
          <div>
            <div className="type-caption-upper text-muted">失效</div>
            <div className="ut-tnum type-display-sm text-ink">{stats.dead}</div>
            <div className="text-[11.5px] text-muted-soft">404 · 超时</div>
          </div>
        </Card>
        <Card className="flex items-start gap-4 px-5 py-4">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-card text-ink">
            <Layers className="h-4 w-4" />
          </span>
          <div>
            <div className="type-caption-upper text-muted">重复</div>
            <div className="ut-tnum type-display-sm text-ink">{stats.dup}</div>
            <div className="text-[11.5px] text-muted-soft">可合并去重</div>
          </div>
        </Card>
      </section>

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
                  按域名与标题关键词自动归类 · 8 个分类 · 已归类 1833 条，未分类 1014 条。
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => toast('已按分类建议整理 1014 条未分类书签', 'success')}
              >
                <Sparkles className="h-3.5 w-3.5" />
                一键归类
              </Button>
            </div>
            <div className="mt-5 flex flex-wrap gap-2.5">
              {CATEGORIES.map((c) => (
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
              {CATEGORIES.slice(0, 4).map((c) => (
                <div key={c.name} className="rounded-md border border-hairline-soft bg-surface-soft px-3 py-2.5">
                  <div className="flex items-center justify-between text-[12.5px] text-ink">
                    <span>{c.name}</span>
                    <span className="ut-tnum text-muted">{c.count}</span>
                  </div>
                  <Progress value={Math.round((c.count / 2847) * 100)} className="mt-2" height={4} />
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
                  <th scope="col" className="type-caption-upper w-[300px] px-3 py-2.5 font-medium text-muted">
                    URL
                  </th>
                  <th scope="col" className="type-caption-upper w-[96px] px-3 py-2.5 font-medium text-muted">
                    文件夹
                  </th>
                  <th scope="col" className="type-caption-upper w-[78px] px-3 py-2.5 font-medium text-muted">
                    来源
                  </th>
                  <th scope="col" className="type-caption-upper w-[88px] px-3 py-2.5 font-medium text-muted">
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
                    <td className="px-3 py-2.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-[13px] text-ink">{b.title}</span>
                        {b.duplicate && (
                          <span className="shrink-0 rounded-pill border border-hairline px-2 py-0.5 text-[10px] text-muted">
                            重复
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="block truncate font-mono text-[11.5px] text-muted">{b.url}</span>
                    </td>
                    <td className="px-3 py-2.5 text-[12px] text-muted">{b.folder}</td>
                    <td className="px-3 py-2.5 text-[12px] text-muted">{b.source}</td>
                    <td className="px-3 py-2.5">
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
              <span>
                显示 {visibleBookmarks.length} 条示例 · 共 {stats.total} 条书签
              </span>
              <span className="text-muted-soft">
                {tab === 'dead' ? '404 与超时的链接' : tab === 'dupes' ? 'URL 归一化后重复' : '按最近访问排序'}
              </span>
            </div>
          </>
        )}
      </Card>
    </>
  )
}
