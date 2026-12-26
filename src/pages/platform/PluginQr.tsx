import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Copy,
  Download,
  ImageUp,
  Loader2,
  QrCode,
  RefreshCw,
  ScanLine,
  Sparkles,
} from 'lucide-react'
import { useApp } from '../../lib/app-context'
import { Badge, Button, Card, Field, PageHeader, Select, Tabs, Textarea } from '../../components/ui'

const QR_SIZE = 25

/** 确定性伪随机：同一个 seed 每次得到同一张 25 × 25 矩阵。 */
function buildQrPath(seed: string): string {
  const n = QR_SIZE
  const matrix: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false))
  const taken: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false))

  const mark = (r: number, c: number) => {
    if (r >= 0 && r < n && c >= 0 && c < n) taken[r][c] = true
  }

  const placeFinder = (r0: number, c0: number) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        matrix[r0 + r][c0 + c] = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)
      }
    }
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) mark(r0 + r, c0 + c)
  }

  placeFinder(0, 0)
  placeFinder(0, n - 7)
  placeFinder(n - 7, 0)

  // 定时图案
  for (let i = 8; i < n - 8; i++) {
    matrix[6][i] = i % 2 === 0
    matrix[i][6] = i % 2 === 0
    mark(6, i)
    mark(i, 6)
  }

  // 对齐图案（版本 2 的 5 × 5 校正块）
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      const rr = 18 + r
      const cc = 18 + c
      matrix[rr][cc] = Math.max(Math.abs(r), Math.abs(c)) !== 1
      mark(rr, cc)
    }
  }

  // FNV-1a seed → 剩余数据模块
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  let state = h >>> 0
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!taken[r][c]) matrix[r][c] = rand() > 0.48
    }
  }

  let d = ''
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) d += `M${c} ${r}h1v1h-1z`
    }
  }
  return d
}

function QrMatrix({ seed, size }: { seed: string; size: number }) {
  const path = useMemo(() => buildQrPath(seed), [seed])
  return (
    <svg
      viewBox={`0 0 ${QR_SIZE} ${QR_SIZE}`}
      width={size}
      height={size}
      role="img"
      aria-label="二维码图案"
      shapeRendering="crispEdges"
      className="block h-auto max-w-full text-ink"
    >
      <rect width={QR_SIZE} height={QR_SIZE} className="fill-canvas" />
      <path d={path} fill="currentColor" />
    </svg>
  )
}

type QrTab = 'generate' | 'scan'
type ScanPhase = 'idle' | 'scanning' | 'done'

const DEFAULT_TEXT = 'https://github.com/LinOcean/useful-tool'
const SCAN_FILE = 'qrcode-sample.png'

export function PluginQr() {
  const { navigate, toast } = useApp()
  const [tab, setTab] = useState<QrTab>('generate')
  const [text, setText] = useState(DEFAULT_TEXT)
  const [generated, setGenerated] = useState(DEFAULT_TEXT)
  const [size, setSize] = useState('256')
  const [ecc, setEcc] = useState('M')
  const [scanPhase, setScanPhase] = useState<ScanPhase>('idle')
  const scanTimer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (scanTimer.current !== null) window.clearTimeout(scanTimer.current)
    }
  }, [])

  const generatedPathSeed = `${generated}|${ecc}`

  const generate = () => {
    const value = text.trim()
    if (!value) {
      toast('请先输入要生成二维码的文本', 'warning')
      return
    }
    setGenerated(value)
    toast('已生成二维码 · 25 × 25 矩阵', 'success')
  }

  const startScan = () => {
    if (scanPhase === 'scanning') return
    if (scanTimer.current !== null) window.clearTimeout(scanTimer.current)
    setScanPhase('scanning')
    scanTimer.current = window.setTimeout(() => {
      scanTimer.current = null
      setScanPhase('done')
    }, 800)
  }

  const resetScan = () => {
    if (scanTimer.current !== null) window.clearTimeout(scanTimer.current)
    setScanPhase('idle')
  }

  const copyRecognized = () => {
    void navigator.clipboard?.writeText(generated).catch(() => undefined)
    toast('已复制识别文本', 'success')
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
          官方示范插件 · v1.1.0 · 宿主 Token 注入
        </Badge>
      </div>

      <PageHeader
        eyebrow="插件中心 · 官方示范插件"
        title="二维码工具"
        description="文本 / 链接一键生成二维码，也能从图片识别二维码内容。"
      />

      <Card className="min-w-0 overflow-hidden p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs
            items={[
              { id: 'generate', label: '生成二维码' },
              { id: 'scan', label: '识别二维码' },
            ]}
            value={tab}
            onChange={(id) => setTab(id as QrTab)}
          />
          <span className="type-caption-upper whitespace-nowrap text-muted-soft">QR KIT · 官方示范插件</span>
        </div>

        {tab === 'generate' && (
          <div className="mt-1 grid grid-cols-1 gap-5 border-t border-hairline-soft pt-5 [@container_main_(min-width:760px)]:grid-cols-12">
            <div className="col-span-1 min-w-0 [@container_main_(min-width:760px)]:col-span-7">
              <Field label="文本或链接" htmlFor="qr-text">
                <Textarea
                  id="qr-text"
                  data-testid="qr-textarea"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="输入要生成二维码的文本或链接…"
                  className="min-h-[164px] font-mono text-[13px]"
                />
              </Field>
              <div className="mt-1.5 flex items-center justify-between text-[12px] text-muted-soft">
                <span>{text.length} 字符 · 支持任意文本，链接会自动识别</span>
                <button type="button" className="text-primary hover:underline" onClick={() => setText('')}>
                  清空
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 [@container_main_(min-width:480px)]:grid-cols-2">
                <Field label="大小">
                  <Select data-testid="qr-size" value={size} onChange={(e) => setSize(e.target.value)}>
                    <option value="256">256 × 256 px（默认）</option>
                    <option value="384">384 × 384 px</option>
                    <option value="512">512 × 512 px</option>
                  </Select>
                </Field>
                <Field label="纠错等级">
                  <Select data-testid="qr-ecc" value={ecc} onChange={(e) => setEcc(e.target.value)}>
                    <option value="L">L · 7%</option>
                    <option value="M">M · 15%（默认）</option>
                    <option value="Q">Q · 25%</option>
                    <option value="H">H · 30%</option>
                  </Select>
                </Field>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Button variant="primary" data-testid="qr-generate" onClick={generate}>
                  <Sparkles className="h-4 w-4" />
                  生成二维码
                </Button>
                {text.trim() !== generated && (
                  <span className="text-[12px] text-muted-soft">内容已修改，点击生成更新右侧图案</span>
                )}
              </div>
            </div>

            <div className="col-span-1 min-w-0 [@container_main_(min-width:760px)]:col-span-5">
              <div className="flex min-w-0 flex-col items-center rounded-lg border border-hairline bg-surface-soft p-4">
                <div className="max-w-full rounded-md border border-hairline bg-canvas p-3">
                  <QrMatrix seed={generatedPathSeed} size={Number(size)} />
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                  <Badge tone="teal" dot>
                    已生成
                  </Badge>
                  <Badge tone="outline">25 × 25 矩阵</Badge>
                  <Badge tone="outline">纠错 {ecc}</Badge>
                </div>
                <div className="mt-2 max-w-full truncate text-center font-mono text-[11.5px] text-muted-soft">
                  {generated}
                </div>
              </div>
              <Button
                variant="secondary"
                className="mt-3 w-full"
                data-testid="qr-download"
                onClick={() => toast(`已下载 qr-code-${size}.png（原型演示）`, 'success')}
              >
                <Download className="h-4 w-4" />
                下载 PNG
              </Button>
              <p className="mt-2 text-center text-[11.5px] text-muted-soft">
                确定性示意矩阵 · 同一内容、同一设置，永远得到同一张图
              </p>
            </div>
          </div>
        )}

        {tab === 'scan' && (
          <div className="mt-1 grid grid-cols-1 gap-5 border-t border-hairline-soft pt-5 [@container_main_(min-width:760px)]:grid-cols-12">
            <div className="col-span-1 min-w-0 [@container_main_(min-width:760px)]:col-span-7">
              {scanPhase === 'idle' && (
                <button
                  type="button"
                  data-testid="qr-scan-upload"
                  onClick={startScan}
                  className="flex min-h-[252px] w-full flex-col items-center justify-center gap-2 rounded-lg border-[1.5px] border-dashed border-hairline bg-canvas px-6 py-12 text-center transition-colors hover:border-primary/60 hover:bg-surface-soft"
                >
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-card text-primary">
                    <ImageUp className="h-6 w-6" strokeWidth={1.7} />
                  </span>
                  <span className="type-title-sm mt-1 text-ink">把二维码图片拖到这里，或点击选择图片</span>
                  <span className="text-[12.5px] text-muted">支持 PNG / JPG / WebP · 最大 10 MB · 只在本地识别</span>
                  <span className="mt-1 text-[11.5px] text-muted-soft">原型演示：点击选择示例图片 {SCAN_FILE}</span>
                </button>
              )}

              {scanPhase === 'scanning' && (
                <div className="flex min-h-[252px] flex-col items-center justify-center rounded-lg border border-hairline bg-surface-soft">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                  <p className="mt-2 text-[13px] text-ink">正在识别 {SCAN_FILE} …</p>
                  <p className="mt-1 text-[12px] text-muted">2 ms</p>
                </div>
              )}

              {scanPhase === 'done' && (
                <>
                  <div className="flex flex-wrap items-center gap-3 rounded-md border border-hairline bg-surface-soft px-4 py-3">
                    <ImageUp className="h-4 w-4 shrink-0 text-primary" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] text-ink">{SCAN_FILE}</div>
                      <div className="text-[11.5px] text-muted-soft">PNG · 512 KB · 识别耗时 42 ms</div>
                    </div>
                    <Badge tone="success" dot>
                      识别成功
                    </Badge>
                    <Button size="sm" variant="secondary" onClick={resetScan}>
                      <RefreshCw className="h-3.5 w-3.5" />
                      识别另一张
                    </Button>
                  </div>

                  <div className="mt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="type-title-md whitespace-nowrap text-ink">识别文本结果</h2>
                      <Button size="sm" variant="secondary" data-testid="qr-scan-copy" onClick={copyRecognized}>
                        <Copy className="h-3.5 w-3.5" />
                        复制
                      </Button>
                    </div>
                    <div className="mt-2 break-all rounded-md border border-hairline bg-surface-soft px-4 py-3 font-mono text-[14px] leading-[1.6] text-ink">
                      {generated}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5 text-[11.5px] text-muted-soft">
                      <Badge tone="outline">纠错 M</Badge>
                      <Badge tone="outline">25 × 25</Badge>
                      <Badge tone="outline">UTF-8</Badge>
                      <span className="ml-1 self-center">共 1 条结果</span>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="col-span-1 min-w-0 [@container_main_(min-width:760px)]:col-span-5">
              <div className="rounded-lg border border-hairline-soft bg-surface-soft p-4">
                <div className="flex items-center gap-2">
                  <ScanLine className="h-4 w-4 text-primary" />
                  <h3 className="type-title-sm text-ink">识别说明</h3>
                </div>
                <ul className="mt-2.5 space-y-2 text-[12.5px] leading-[1.6] text-body">
                  <li>· 支持 PNG、JPG、WebP 图片，单张最大 10 MB。</li>
                  <li>· 识别结果会显示在左侧，可直接复制为文本。</li>
                  <li>· 图片只在本机处理，不会上传到任何服务器。</li>
                </ul>
              </div>
              <div className="mt-3 flex items-start gap-2 rounded-md border border-hairline-soft px-3 py-2.5 text-[12px] text-muted">
                <QrCode className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                <span>识别失败常见原因：图片模糊、反光或二维码被遮挡。换一张清晰图片再试即可。</span>
              </div>
            </div>
          </div>
        )}
      </Card>

      <div className="mt-4 grid grid-cols-1 gap-4 [@container_main_(min-width:760px)]:grid-cols-3">
        {[
          ['链接分享', '把网址变成二维码，扫一扫直达页面。'],
          ['Wi-Fi 分享', '把网络名称与密码写成一段文本，分享给朋友。'],
          ['名片信息', '把联系方式、地址等信息一次生成。'],
        ].map(([title, desc]) => (
          <Card key={title} className="min-w-0 overflow-hidden p-4">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-md bg-surface-card text-primary">
                <QrCode className="h-3.5 w-3.5" />
              </span>
              <h3 className="type-title-sm text-ink">{title}</h3>
            </div>
            <p className="mt-1.5 text-[12.5px] leading-[1.6] text-muted">{desc}</p>
          </Card>
        ))}
      </div>

      <p className="mt-4 text-[12px] text-muted-soft">官方示范插件 · 宿主 Token 注入 · Phase 0 原型（确定性示意矩阵）</p>
    </div>
  )
}
