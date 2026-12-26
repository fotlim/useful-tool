import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Check, CircleAlert, Copy, LayoutDashboard, RotateCcw } from 'lucide-react'
import { Button } from './ui'

export interface ErrorBoundaryProps {
  children: ReactNode
  /** 路由变化时自动清空错误状态，避免切页后仍停留在错误卡。 */
  resetKey?: string
}

interface ErrorBoundaryState {
  error: Error | null
  copied: boolean
}

const MAX_ERROR_SUMMARY_LENGTH = 4000

function normalizeError(error: unknown): Error {
  if (error instanceof Error) return error
  if (typeof error === 'string') return new Error(error)
  try {
    return new Error(typeof error === 'object' && error !== null ? JSON.stringify(error) : String(error))
  } catch {
    return new Error(String(error))
  }
}

function buildErrorSummary(error: Error): string {
  const raw = error.stack?.trim() || `${error.name}: ${error.message || '未知错误'}`
  if (raw.length <= MAX_ERROR_SUMMARY_LENGTH) return raw
  return `${raw.slice(0, MAX_ERROR_SUMMARY_LENGTH)}\n…（内容过长，已截断）`
}

/**
 * 页面级错误边界：只包裹 AppShell 主内容区，侧边栏 / 顶栏不受子页面异常影响。
 * resetKey（当前路由）变化时自动清空错误状态，保证切页后可以恢复。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, copied: false }

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return { error: normalizeError(error), copied: false }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('[ErrorBoundary] 页面渲染异常:', error.stack || error, errorInfo.componentStack)
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null, copied: false })
    }
  }

  private handleRetry = (): void => {
    this.setState({ error: null, copied: false })
  }

  private handleBackToDashboard = (): void => {
    this.setState({ error: null, copied: false })
    window.location.hash = '#/dashboard'
  }

  private handleCopy = (): void => {
    const { error } = this.state
    if (!error) return
    const text = buildErrorSummary(error)
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
    if (!clipboard?.writeText) {
      console.error('[ErrorBoundary] 复制报错信息失败：navigator.clipboard 不可用')
      return
    }
    void clipboard
      .writeText(text)
      .then(() => this.setState({ copied: true }))
      .catch((copyError: unknown) => {
        console.error('[ErrorBoundary] 复制报错信息失败:', copyError)
      })
  }

  render(): ReactNode {
    const { error, copied } = this.state
    if (!error) return this.props.children

    return (
      <section
        role="alert"
        aria-label="页面加载失败"
        data-testid="page-error-boundary"
        className="rounded-lg border border-error/40 bg-canvas p-6 sm:p-8"
      >
        <div className="flex items-start gap-3">
          <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-error/10 text-error">
            <CircleAlert className="h-5 w-5" strokeWidth={1.8} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="type-title-md text-ink">页面加载失败</h2>
            <p className="mt-1 type-caption font-normal text-muted">
              当前页面渲染时出现异常，侧栏与顶栏仍可正常使用。可以重试渲染，或返回工作台继续操作。
            </p>
          </div>
        </div>

        <div className="mt-5">
          <div className="type-caption-upper text-muted-soft">错误摘要</div>
          <pre
            data-testid="page-error-summary"
            className="mt-2 max-h-[280px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-hairline-soft bg-surface-soft px-3.5 py-3 font-mono text-[12px] leading-[1.6] text-body"
          >
            {buildErrorSummary(error)}
          </pre>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" data-testid="page-error-retry" onClick={this.handleRetry}>
            <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
            重试渲染
          </Button>
          <Button variant="secondary" size="sm" data-testid="page-error-dashboard" onClick={this.handleBackToDashboard}>
            <LayoutDashboard className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />
            返回工作台
          </Button>
          <Button variant="ghost" size="sm" data-testid="page-error-copy" onClick={this.handleCopy} aria-live="polite">
            {copied ? <Check className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden />}
            {copied ? '已复制' : '复制报错信息'}
          </Button>
        </div>
      </section>
    )
  }
}
