import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Copy, FileText, Loader2, RefreshCw, ShieldCheck, UploadCloud } from 'lucide-react'
import { useApp } from '../../lib/app-context'
import { Badge, Button, Card, Input, PageHeader, SectionHeading, cn } from '../../components/ui'

const FILE_NAME = 'UsefulTool-Setup-0.1.0.exe'
const FILE_SIZE = '2.4 MB'

/** 固定演示值：MD5 32 位 / SHA1 40 位 / SHA256 64 位，同一文件三行一致。 */
const HASHES = {
  MD5: '1d48189e768b254ac8038e3102f6e4e2',
  SHA1: '42e9091f32440643b093ac606956ace9e778736d',
  SHA256: '2c5e5f683f7556805c6a8f24694c358e02033c1b17a96d0720ae6e3cde775ee0',
} as const

type Algo = keyof typeof HASHES
type Phase = 'idle' | 'hashing' | 'done'

const ALGO_ORDER: Algo[] = ['MD5', 'SHA1', 'SHA256']

const ALGO_META: Record<Algo, { bits: number; hint: string }> = {
  MD5: { bits: 128, hint: '128 位 · 快速校验' },
  SHA1: { bits: 160, hint: '160 位 · 兼容旧校验' },
  SHA256: { bits: 256, hint: '256 位 · 推荐' },
}

const RECENT_RECORDS = [
  { name: 'ubuntu-24.04.2-desktop-amd64.iso', size: '5.9 GB', algo: 'SHA256', time: '今天 14:26' },
  { name: '合同扫描件-2026.pdf', size: '860 KB', algo: 'MD5', time: '昨天 18:02' },
  { name: 'mihomo-latest-windows-amd64.zip', size: '18.2 MB', algo: 'SHA1', time: '昨天 09:41' },
]

export function PluginHash() {
  const { navigate, toast } = useApp()
  const [phase, setPhase] = useState<Phase>('idle')
  const [algos, setAlgos] = useState<Record<Algo, boolean>>({ MD5: true, SHA1: true, SHA256: true })
  const [compare, setCompare] = useState('')
  const [copied, setCopied] = useState<Algo | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const activeAlgos = ALGO_ORDER.filter((a) => algos[a])
  const hasCompare = compare.trim().length > 0
  const matched = hasCompare && ALGO_ORDER.some((a) => HASHES[a].toLowerCase() === compare.trim().toLowerCase())

  const startHash = () => {
    if (phase === 'hashing') return
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    setCompare('')
    setCopied(null)
    setPhase('hashing')
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setPhase('done')
    }, 900)
  }

  const resetFile = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    setPhase('idle')
    setCompare('')
    setCopied(null)
  }

  const toggleAlgo = (algo: Algo) => {
    setAlgos((prev) => ({ ...prev, [algo]: !prev[algo] }))
  }

  const copyHash = (algo: Algo) => {
    const value = HASHES[algo]
    try {
      void navigator.clipboard?.writeText(value).catch(() => undefined)
    } catch {
      /* clipboard unavailable in prototype */
    }
    setCopied(algo)
    toast(`已复制 ${algo} 哈希`, 'success')
    window.setTimeout(() => setCopied((c) => (c === algo ? null : c)), 1600)
  }

  return (
    <div data-plugin-view>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => navigate('plugins')}
          className="type-caption inline-flex items-center gap-1 text-muted transition-colors hover:text-ink"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          插件中心
        </button>
        <span className="text-muted-soft">/</span>
        <Badge tone="teal" dot>
          官方示范插件 · v1.2.0 · 宿主 Token 注入
        </Badge>
      </div>

      <PageHeader
        eyebrow="插件中心 · 官方示范插件"
        title="文件哈希校验"
        description="拖入文件，一次算出 MD5 / SHA1 / SHA256。全部在本机完成，文件不会上传。"
      />

      <div className="grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-12">
        <div className="col-span-1 min-w-0 space-y-4 [@container_main_(min-width:760px)]:col-span-8">
          {phase === 'idle' && (
            <button
              type="button"
              data-testid="hash-dropzone"
              onClick={startHash}
              onDragEnter={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragOver={(e) => e.preventDefault()}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragOver(false)
                startHash()
              }}
              className={cn(
                'flex min-h-[252px] w-full min-w-0 flex-col items-center justify-center gap-2 overflow-hidden rounded-lg border-[1.5px] border-dashed px-6 py-12 text-center transition-colors',
                dragOver ? 'border-primary bg-primary/5' : 'border-hairline bg-canvas hover:border-primary/60 hover:bg-surface-soft',
              )}
            >
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-card text-primary">
                <UploadCloud className="h-6 w-6" strokeWidth={1.7} />
              </span>
              <span className="type-title-sm mt-1 text-ink">把文件拖到这里，或点击选择文件</span>
              <span className="text-[12.5px] text-muted">支持任意格式 · 文件不会上传，全部在本机计算</span>
              <span className="mt-2 flex flex-wrap justify-center gap-1.5">
                <Badge tone="outline">MD5</Badge>
                <Badge tone="outline">SHA1</Badge>
                <Badge tone="outline">SHA256</Badge>
              </span>
              <span className="mt-1 text-[11.5px] text-muted-soft">原型演示：点击选择示例文件 {FILE_NAME}（{FILE_SIZE}）</span>
            </button>
          )}

          {phase === 'hashing' && (
            <Card className="min-w-0 overflow-hidden p-6">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-surface-card text-primary">
                  <Loader2 className="h-5 w-5 animate-spin" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] text-ink">{FILE_NAME}</div>
                  <div className="text-[12px] text-muted">{FILE_SIZE} · 正在读取文件</div>
                </div>
                <Badge tone="teal" dot>
                  计算中
                </Badge>
              </div>
              <div className="relative mt-4 h-1.5 w-full overflow-hidden rounded-pill bg-surface-cream-strong">
                <div className="ut-indeterminate h-full w-1/3 rounded-pill bg-primary" />
              </div>
              <p className="mt-2 type-caption font-normal text-muted">正在计算 MD5 / SHA1 / SHA256 …</p>
            </Card>
          )}

          {phase === 'done' && (
            <Card className="min-w-0 overflow-hidden">
              <div className="flex flex-wrap items-center gap-3 border-b border-hairline-soft bg-surface-soft px-5 py-3.5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-hairline bg-canvas text-primary">
                  <FileText className="h-[18px] w-[18px]" strokeWidth={1.8} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium text-ink">{FILE_NAME}</div>
                  <div className="text-[12px] text-muted">{FILE_SIZE} · 已读取 · 本机内存计算</div>
                </div>
                <Badge tone="success" dot>
                  校验完成
                </Badge>
                <Button size="sm" variant="secondary" data-testid="hash-reset" onClick={resetFile}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  再选一个文件
                </Button>
              </div>

              <div className="p-5">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h2 className="whitespace-nowrap type-title-md text-ink">校验结果</h2>
                    <p className="mt-0.5 text-[12px] text-muted">已选 {activeAlgos.length} 个算法 · 耗时 0.42 秒</p>
                  </div>
                  <span className="type-caption-upper text-muted-soft">DIGEST</span>
                </div>

                <div className="mt-3 space-y-2">
                  {activeAlgos.map((algo) => (
                    <div
                      key={algo}
                      className="flex min-w-0 items-center gap-3 rounded-md border border-hairline bg-canvas px-3.5 py-3"
                    >
                      <span className="w-[64px] shrink-0">
                        <span className="block type-caption text-ink">{algo}</span>
                        <span className="block text-[11px] text-muted-soft">{ALGO_META[algo].bits} 位</span>
                      </span>
                      <span className="min-w-0 flex-1 break-all font-mono text-[12.5px] leading-[1.5] text-ink">
                        {HASHES[algo]}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        data-testid={`hash-copy-${algo.toLowerCase()}`}
                        onClick={() => copyHash(algo)}
                      >
                        {copied === algo ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {copied === algo ? '已复制' : '复制'}
                      </Button>
                    </div>
                  ))}
                  {activeAlgos.length === 0 && (
                    <p className="rounded-md border border-dashed border-hairline px-4 py-5 text-center text-[13px] text-muted">
                      还没有勾选算法，请在右侧「算法」里至少选一种。
                    </p>
                  )}
                </div>

                <p className="mt-3 text-[11.5px] text-muted-soft">
                  提示：可先勾选／取消算法查看对应结果；修改算法不会重新读取文件。
                </p>
              </div>
            </Card>
          )}

          <Card className="min-w-0 overflow-hidden p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="whitespace-nowrap type-title-sm text-ink">对比哈希</h2>
                <p className="mt-0.5 text-[12px] text-muted">把对方提供的校验值粘贴进来，自动与计算结果比对。</p>
              </div>
              {!hasCompare && <span className="type-caption font-normal text-muted-soft">未比对</span>}
              {hasCompare && matched && (
                <Badge tone="success" dot>
                  匹配 · 哈希一致
                </Badge>
              )}
              {hasCompare && !matched && (
                <Badge tone="warning" dot>
                  不匹配 · 请检查
                </Badge>
              )}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Input
                data-testid="hash-compare-input"
                value={compare}
                onChange={(e) => setCompare(e.target.value)}
                placeholder="粘贴要对比的哈希值…"
                className="min-w-0 flex-1 font-mono text-[12px]"
                aria-label="对比哈希输入"
              />
              <Button variant="secondary" className="shrink-0" onClick={() => setCompare(HASHES.SHA256)}>
                填入 SHA256 示例
              </Button>
            </div>
            <p className="mt-2 text-[12px] text-muted-soft">
              大小写不敏感 · 粘贴任意一种已算出的哈希即可验证。{hasCompare && !matched ? '当前值与结果不一致。' : ''}
            </p>
          </Card>
        </div>

        <aside className="col-span-1 min-w-0 space-y-4 [@container_main_(min-width:760px)]:col-span-4">
          <Card className="min-w-0 overflow-hidden p-5">
            <h2 className="whitespace-nowrap type-title-sm text-ink">算法</h2>
            <p className="mt-0.5 text-[12px] text-muted">选择要计算的哈希算法</p>
            <div className="mt-3 space-y-2">
              {ALGO_ORDER.map((algo) => (
                <label
                  key={algo}
                  className="flex cursor-pointer items-start gap-2.5 rounded-md border border-hairline-soft px-3 py-2.5 transition-colors hover:bg-surface-soft"
                >
                  <input
                    type="checkbox"
                    checked={algos[algo]}
                    onChange={() => toggleAlgo(algo)}
                    aria-label={`${algo} 算法`}
                    className="mt-0.5 h-4 w-4"
                    style={{ accentColor: 'var(--c-primary)' }}
                  />
                  <span className="min-w-0">
                    <span className="block text-[13px] text-ink">{algo}</span>
                    <span className="block text-[11.5px] text-muted-soft">{ALGO_META[algo].hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-3 text-[11.5px] leading-[1.5] text-muted-soft">
              MD5 / SHA1 适合完整性校验，不建议用于安全签名。
            </p>
          </Card>

          <Card tone="dark" className="min-w-0 overflow-hidden p-5">
            <div className="flex items-center gap-2 text-on-dark">
              <ShieldCheck className="h-4 w-4 text-accent-teal" />
              <h2 className="whitespace-nowrap type-title-sm">只在你的电脑上计算</h2>
            </div>
            <p className="mt-2 text-[12.5px] leading-[1.6] text-on-dark-soft">
              文件不会离开本机，也不会传到任何服务器。插件只读取你选中的这一个文件。
            </p>
            <div className="mt-3 flex items-center gap-2 border-t border-white/10 pt-3 text-[12px] text-on-dark-soft">
              <span className="h-1.5 w-1.5 rounded-full bg-accent-teal" aria-hidden />
              本地内存计算 · 0 次网络请求
            </div>
          </Card>

          <Card className="min-w-0 overflow-hidden p-5">
            <div className="type-caption-upper text-muted">小知识</div>
            <p className="mt-1.5 text-[12.5px] leading-[1.6] text-body">
              同一个文件用同一种算法，得到的哈希永远相同——这也是下载站用哈希来校验安装包的原因。
            </p>
          </Card>
        </aside>
      </div>

      <SectionHeading className="mt-8" title="最近校验" description="最近 3 条记录 · 仅保存在本机" />
      <Card className="min-w-0 overflow-hidden">
        <div className="w-full overflow-x-auto">
          <div className="min-w-[560px]">
            <div className="grid grid-cols-[1fr_100px_90px_110px] gap-3 border-b border-hairline-soft bg-surface-soft px-5 py-2 type-caption-upper text-muted">
              <span className="whitespace-nowrap">文件名</span>
              <span className="whitespace-nowrap">大小</span>
              <span className="whitespace-nowrap">算法</span>
              <span className="whitespace-nowrap text-right">时间</span>
            </div>
            {RECENT_RECORDS.map((r) => (
              <div
                key={r.name}
                className="grid grid-cols-[1fr_100px_90px_110px] items-center gap-3 border-b border-hairline-soft px-5 py-2.5 text-[13px] last:border-b-0"
              >
                <span className="flex min-w-0 items-center gap-2 text-ink">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />
                  <span className="truncate">{r.name}</span>
                </span>
                <span className="ut-tnum whitespace-nowrap text-[12px] text-muted">{r.size}</span>
                <span className="whitespace-nowrap font-mono text-[12px] text-muted">{r.algo}</span>
                <span className="whitespace-nowrap text-right text-[12px] text-muted-soft">{r.time}</span>
              </div>
            ))}
          </div>
        </div>
      </Card>

      <p className="mt-4 text-[12px] text-muted-soft">官方示范插件 · 宿主 Token 注入 · Phase 0 原型（所有数据为本地演示）</p>
    </div>
  )
}
