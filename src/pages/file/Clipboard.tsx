import { useMemo, useState } from 'react'
import {
  ClipboardList,
  Code2,
  Copy,
  HardDrive,
  Image as ImageIcon,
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

type ClipType = 'text' | 'code' | 'image'

interface ClipItem {
  id: number
  type: ClipType
  content: string
  source: string
  time: string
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

const TYPE_LABEL: Record<ClipType, string> = { text: '文本', code: '代码', image: '图片' }

const TAB_ITEMS = [
  { id: 'all', label: '全部', count: 248 },
  { id: 'text', label: '文本', count: 186 },
  { id: 'code', label: '代码', count: 42 },
  { id: 'image', label: '图片', count: 20 },
]

function TypeIcon({ type, className }: { type: ClipType; className?: string }) {
  if (type === 'code') return <Code2 className={className} />
  if (type === 'image') return <ImageIcon className={className} />
  return <Type className={className} />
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
  const { toast } = useApp()
  const [enabled, setEnabled] = useState(true)
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<ClipItem[]>(CLIP_HISTORY)
  const [pinned, setPinned] = useState<PinnedSnippet[]>(PINNED_SNIPPETS)
  const [starred, setStarred] = useState<Set<number>>(new Set())
  const [ignorePm, setIgnorePm] = useState(true)
  const [sensitiveApps, setSensitiveApps] = useState<string[]>(['1Password', 'Bitwarden', '微信', '支付宝'])
  const [adding, setAdding] = useState(false)
  const [newApp, setNewApp] = useState('')

  const visible = useMemo(() => {
    let list = items
    if (tab !== 'all') list = list.filter((i) => i.type === tab)
    const q = query.trim().toLowerCase()
    if (q) list = list.filter((i) => `${i.content} ${i.source}`.toLowerCase().includes(q))
    return list
  }, [items, tab, query])

  const toggleStar = (item: ClipItem) => {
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
    setSensitiveApps((prev) => [...prev, name])
    setNewApp('')
    setAdding(false)
    toast(`已添加敏感应用「${name}」`, 'success')
  }

  const removeSensitiveApp = (name: string) => {
    setSensitiveApps((prev) => prev.filter((n) => n !== name))
    toast(`已从敏感应用列表移除「${name}」`, 'info')
  }

  const clearHistory = () => {
    setItems([])
    toast('已清空剪贴板历史', 'success')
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
            自动记录每一次复制 · 仅保存在本机 · 已记录 <span className="ut-tnum font-medium text-ink">248</span> 条
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-6">
          <div className="text-right">
            <div className="type-caption-upper text-muted">已记录</div>
            <div className="ut-tnum type-title-md text-ink">248 条</div>
          </div>
          <div className="h-8 w-px bg-hairline" aria-hidden />
          <div className="flex items-center gap-2.5">
            <span className="text-[12.5px] text-muted">启用剪贴板监听</span>
            <Switch
              checked={enabled}
              onChange={(v) => {
                setEnabled(v)
                toast(v ? '剪贴板监听已启用' : '剪贴板监听已暂停', v ? 'success' : 'info')
              }}
              label="启用剪贴板监听"
            />
          </div>
        </div>
      </Card>

      <section className="mt-4 grid grid-cols-12 items-start gap-4">
        <div className="col-span-8 space-y-4">
          <div>
            <SectionHeading
              title="常用片段置顶"
              description="反复使用的短句、地址与命令，钉在这里一键复制。"
              action={<Badge>{pinned.length} 条</Badge>}
            />
            {pinned.length === 0 ? (
              <Card className="px-5 py-8 text-center text-[13px] text-muted">暂无置顶片段</Card>
            ) : (
              <div className="grid grid-cols-3 gap-3">
                {pinned.map((p) => (
                  <Card key={p.id} className="flex flex-col p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge tone="outline">{p.kind === 'code' ? '代码' : '文本'}</Badge>
                        <span className="type-caption truncate text-muted">{p.tag}</span>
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
                      <span className="text-[11px] text-muted-soft">已使用 {p.uses} 次</span>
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
                <Badge>{items.length} 条示例</Badge>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative w-60">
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
              <Tabs items={TAB_ITEMS} value={tab} onChange={setTab} size="sm" />
            </div>

            {visible.length === 0 ? (
              <div className="px-5 py-12 text-center text-[13px] text-muted">没有找到匹配的剪贴板记录</div>
            ) : (
              <div>
                {visible.map((item) => {
                  const isStarred = starred.has(item.id)
                  return (
                    <div
                      key={item.id}
                      className="grid grid-cols-[32px_minmax(0,1fr)_112px_88px_64px] items-center gap-3 border-b border-hairline-soft px-5 py-2.5 transition-colors last:border-b-0 hover:bg-surface-soft"
                    >
                      <span className="flex h-8 w-8 items-center justify-center rounded-md bg-surface-card text-muted">
                        <TypeIcon type={item.type} className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <p
                          className={cn(
                            'truncate text-[13px] text-ink',
                            item.type === 'code' && 'font-mono text-[12px]',
                            item.type === 'image' && 'italic',
                          )}
                        >
                          {item.content}
                        </p>
                        <p className="text-[11px] text-muted-soft">{TYPE_LABEL[item.type]}</p>
                      </div>
                      <span className="truncate text-[12px] text-muted">{item.source}</span>
                      <span className="text-right text-[12px] text-muted-soft">{item.time}</span>
                      <div className="flex justify-end gap-0.5">
                        <button
                          type="button"
                          aria-label={`复制 ${item.content}`}
                          title="复制"
                          onClick={() => {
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
                          onClick={() => toggleStar(item)}
                          className={cn(
                            'rounded-md p-1.5 transition-colors hover:bg-surface-cream-strong',
                            isStarred ? 'text-primary' : 'text-muted hover:text-ink',
                          )}
                        >
                          <Star className={cn('h-3.5 w-3.5', isStarred && 'fill-current')} />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            <div className="flex items-center justify-between border-t border-hairline-soft px-5 py-2.5 text-[12px] text-muted">
              <span>
                显示 {visible.length} / {items.length} 条示例 · 已记录 248 条
              </span>
              <span className="text-muted-soft">文本 186 · 代码 42 · 图片 20</span>
            </div>
          </Card>
        </div>

        <div className="col-span-4 space-y-4">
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
                onChange={(v) => {
                  setIgnorePm(v)
                  toast(v ? '已忽略密码管理器的复制内容' : '已允许记录密码管理器内容', v ? 'success' : 'info')
                }}
                label="忽略密码管理器"
              />
            </div>

            <div className="my-4 h-px w-full bg-hairline-soft" />

            <div>
              <div className="flex items-center justify-between">
                <span className="type-caption text-ink">敏感应用列表</span>
                <span className="ut-tnum text-[11px] text-muted-soft">{sensitiveApps.length} 个</span>
              </div>
              <div className="mt-2 space-y-1.5">
                {sensitiveApps.map((app) => (
                  <div
                    key={app}
                    className="flex items-center justify-between rounded-md border border-hairline-soft px-2.5 py-2"
                  >
                    <span className="flex items-center gap-2 text-[13px] text-ink">
                      <span className="flex h-6 w-6 items-center justify-center rounded-[4px] bg-surface-card text-[10px] font-semibold text-muted">
                        {app[0]}
                      </span>
                      {app}
                    </span>
                    <button
                      type="button"
                      aria-label={`移除 ${app}`}
                      title="移除"
                      onClick={() => removeSensitiveApp(app)}
                      className="rounded p-1 text-muted-soft transition-colors hover:bg-surface-soft hover:text-error"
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
                    className="h-9"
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
                <span className="text-muted">数据库</span>
                <span className="truncate font-mono text-[11px] text-ink">%APPDATA%\UsefulTool\clipboard.db</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted">占用空间</span>
                <span className="ut-tnum text-ink">12.4 MB / 500 MB</span>
              </div>
              <Progress value={2.5} height={4} />
              <div className="flex items-center justify-between">
                <span className="text-muted">保留时长</span>
                <span className="text-ink">30 天</span>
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
