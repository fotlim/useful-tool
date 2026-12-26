import {
  useEffect,
  useId,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, X } from 'lucide-react'

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

/* --------------------------------------------------------------------------
   Button — button-primary / button-secondary / button-secondary-on-dark
   -------------------------------------------------------------------------- */
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'dark' | 'secondary-on-dark' | 'danger' | 'link'
type ButtonSize = 'sm' | 'md' | 'lg' | 'icon'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
}

const buttonVariants: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-on-primary border border-transparent hover:bg-primary-active active:bg-primary-active',
  secondary: 'bg-canvas text-ink border border-hairline hover:bg-surface-soft',
  ghost: 'bg-transparent text-body border border-transparent hover:bg-surface-soft',
  dark: 'bg-surface-dark-elevated text-on-dark border border-hairline hover:bg-surface-dark-soft',
  // DESIGN.md `button-secondary-on-dark`: #252320 bg · #faf9f5 text · 暗色细边（--c-hairline 在 dark scope 内为 14% on-dark）
  'secondary-on-dark': 'bg-surface-dark-elevated text-on-dark border border-hairline hover:bg-surface-dark-soft',
  danger: 'bg-transparent text-error border border-error/40 hover:bg-error/10',
  link: 'bg-transparent text-primary border-0 hover:underline underline-offset-4 px-0 h-auto',
}

const buttonSizes: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-[14px] rounded-md gap-1.5',
  md: 'h-10 px-5 rounded-md gap-2',
  lg: 'h-11 px-5 rounded-md gap-2 text-[15px]',
  icon: 'h-9 w-9 rounded-full px-0 justify-center',
}

export function Button({ variant = 'secondary', size = 'md', className, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        'inline-flex shrink-0 items-center justify-center whitespace-nowrap font-[500] leading-none transition-colors disabled:pointer-events-none disabled:opacity-45',
        buttonVariants[variant],
        buttonSizes[size],
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  )
}

/* --------------------------------------------------------------------------
   Badge — badge-pill / badge-coral 同源扩展
   -------------------------------------------------------------------------- */
type BadgeTone = 'neutral' | 'coral' | 'success' | 'warning' | 'error' | 'teal' | 'amber' | 'outline'

const badgeTones: Record<BadgeTone, string> = {
  neutral: 'bg-surface-card text-ink',
  coral: 'bg-primary text-on-primary',
  success: 'text-ink',
  warning: 'text-ink',
  error: 'text-ink',
  teal: 'text-ink',
  amber: 'text-ink',
  outline: 'border border-hairline text-muted bg-transparent',
}

const badgeBg: Partial<Record<BadgeTone, string>> = {
  success: 'var(--c-success-soft)',
  warning: 'var(--c-warning-soft)',
  error: 'var(--c-error-soft)',
  teal: 'var(--c-teal-soft)',
  amber: 'var(--c-amber-soft)',
}

export function Badge({
  tone = 'neutral',
  dot = false,
  uppercase = false,
  className,
  children,
}: {
  tone?: BadgeTone
  dot?: boolean
  uppercase?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-pill px-3 py-[4px] leading-[1.4]',
        uppercase ? 'type-caption-upper' : 'type-caption',
        badgeTones[tone],
        className,
      )}
      style={badgeBg[tone] ? { backgroundColor: badgeBg[tone] } : undefined}
    >
      {dot && <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: `var(--c-${tone === 'teal' ? 'accent-teal' : tone})` }} />}
      {children}
    </span>
  )
}

export function StatusDot({ color = 'success', pulse = false, className }: { color?: 'success' | 'warning' | 'error' | 'teal' | 'muted'; pulse?: boolean; className?: string }) {
  const map = { success: 'var(--c-success)', warning: 'var(--c-warning)', error: 'var(--c-error)', teal: 'var(--c-accent-teal)', muted: 'var(--c-muted-soft)' }
  return <span className={cn('inline-block h-2 w-2 rounded-full', pulse && 'ut-pulse', className)} style={{ backgroundColor: map[color] }} aria-hidden />
}

/* --------------------------------------------------------------------------
   Switch / Slider / Inputs
   -------------------------------------------------------------------------- */
export function Switch({
  checked,
  onChange,
  disabled = false,
  label,
  id,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
  label?: string
  id?: string
}) {
  const autoId = useId()
  const sid = id ?? autoId
  return (
    <button
      id={sid}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-pill border border-transparent transition-colors duration-150 disabled:opacity-40',
        checked ? 'bg-primary' : 'bg-surface-cream-strong',
      )}
    >
      <span
        className={cn(
          'pointer-events-none block h-4 w-4 rounded-full shadow-[0_1px_2px_rgba(20,20,19,0.2)] transition-transform duration-150',
          checked ? 'translate-x-[18px] bg-on-primary' : 'translate-x-[2px] bg-canvas',
        )}
      />
    </button>
  )
}

export function Field({
  label,
  hint,
  htmlFor,
  children,
  className,
}: {
  label: string
  hint?: string
  htmlFor?: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="type-caption text-ink">
        {label}
      </label>
      {children}
      {hint && <p className="type-caption text-muted-soft font-normal">{hint}</p>}
    </div>
  )
}

const inputBase =
  'w-full rounded-md border border-hairline bg-canvas px-3.5 text-[15px] text-ink placeholder:text-muted-soft transition-colors focus:border-primary focus:outline-none focus:shadow-[0_0_0_3px_rgba(204,120,92,0.16)] disabled:opacity-50'

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(inputBase, 'h-10', className)} {...rest} />
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(inputBase, 'min-h-24 py-2.5 leading-[1.6]', className)} {...rest} />
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="relative">
      <select className={cn(inputBase, 'h-10 appearance-none pr-9', className)} {...rest}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
    </div>
  )
}

export function Slider({
  value,
  onChange,
  min = 0,
  max = 100,
  step = 1,
  label,
  showValue,
  className,
}: {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  label?: string
  showValue?: boolean
  className?: string
}) {
  const pct = Math.round(((value - min) / (max - min)) * 100)
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <input
        type="range"
        aria-label={label}
        className="ut-range h-5 w-full cursor-pointer appearance-none bg-transparent"
        style={{ ['--ut-range-fill' as string]: `${pct}%`, accentColor: 'var(--c-primary)' } as CSSProperties}
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {showValue && <span className="ut-tnum w-14 shrink-0 text-right type-code text-muted">{value}</span>}
    </div>
  )
}

/* --------------------------------------------------------------------------
   Page header / section heading / cards
   -------------------------------------------------------------------------- */
export function PageHeader({
  eyebrow,
  title,
  description,
  status,
  statusBelow = false,
  actions,
  className,
}: {
  eyebrow: string
  title: string
  description?: ReactNode
  /** 只读引擎状态胶囊：与标题同行展示，不混入右侧按钮栏。 */
  status?: ReactNode
  /** 状态胶囊独立放到标题下方的整行，避免长状态把右侧操作挤到下一行。 */
  statusBelow?: boolean
  actions?: ReactNode
  className?: string
}) {
  return (
    <header className={cn('mb-7', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-[240px] flex-1">
          <div data-testid="page-header-eyebrow" className="flex items-center gap-2 type-caption-upper text-muted">
            <span className="inline-block h-[2px] w-5 shrink-0 rounded-full bg-primary" aria-hidden />
            <span className="whitespace-nowrap">{eyebrow}</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2.5">
            <h1 data-testid="page-header-title" className="type-display-md whitespace-nowrap text-ink">{title}</h1>
            {status && !statusBelow && <div className="whitespace-nowrap">{status}</div>}
          </div>
        </div>
        {actions && <div data-testid="page-header-actions" className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
      </div>
      {status && statusBelow && (
        <div data-testid="page-header-status" className="mt-2 whitespace-nowrap">
          {status}
        </div>
      )}
      {description && (
        <p data-testid="page-header-description" className="mt-2 w-full max-w-[960px] text-[15px] leading-[1.55] text-body">
          {description}
        </p>
      )}
    </header>
  )
}

export function SectionHeading({
  title,
  description,
  action,
  className,
  level = 2,
}: {
  title: string
  description?: string
  action?: ReactNode
  className?: string
  level?: 2 | 3
}) {
  return (
    <div className={cn('mb-3 flex items-end justify-between gap-3', className)}>
      <div>
        {level === 2 ? <h2 className="type-title-md text-ink">{title}</h2> : <h3 className="type-title-sm text-ink">{title}</h3>}
        {description && <p className="mt-0.5 type-caption font-normal text-muted">{description}</p>}
      </div>
      {action}
    </div>
  )
}

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  tone?: 'canvas' | 'card' | 'soft' | 'dark' | 'strong'
}

export function Card({ tone = 'canvas', className, children, ...rest }: CardProps) {
  const tones = {
    canvas: 'bg-canvas border-hairline',
    card: 'bg-surface-card border-hairline',
    soft: 'bg-surface-soft border-hairline-soft',
    dark: 'bg-surface-dark border-transparent text-on-dark',
    strong: 'bg-surface-cream-strong border-hairline',
  }
  return (
    <div className={cn('rounded-lg border', tones[tone], className)} data-surface={tone === 'dark' ? 'dark' : undefined} {...rest}>
      {children}
    </div>
  )
}

/* --------------------------------------------------------------------------
   Tabs — category-tab / category-tab-active
   -------------------------------------------------------------------------- */
export interface TabItem {
  id: string
  label: ReactNode
  count?: number
}

export function Tabs({
  items,
  value,
  onChange,
  className,
  size = 'md',
}: {
  items: TabItem[]
  value: string
  onChange: (id: string) => void
  className?: string
  size?: 'sm' | 'md'
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-1', className)} role="tablist">
      {items.map((it) => {
        const active = it.id === value
        return (
          <button
            key={it.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-tab={it.id}
            onClick={() => onChange(it.id)}
            className={cn(
              'flex items-center gap-1.5 rounded-md type-nav transition-colors',
              size === 'sm' ? 'px-2.5 py-1.5 text-[13px]' : 'px-3.5 py-2',
              active ? 'bg-surface-card text-ink' : 'text-muted hover:text-ink',
            )}
          >
            {it.label}
            {typeof it.count === 'number' && (
              <span className={cn('ut-tnum rounded-pill px-1.5 py-0.5 text-[11px] leading-none', active ? 'bg-surface-cream-strong text-ink' : 'bg-transparent text-muted-soft')}>{it.count}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}

/* --------------------------------------------------------------------------
   Progress
   -------------------------------------------------------------------------- */
export function Progress({
  value,
  tone = 'primary',
  className,
  height = 6,
}: {
  value: number
  tone?: 'primary' | 'success' | 'teal' | 'warning' | 'error'
  className?: string
  height?: number
}) {
  const colors = { primary: 'var(--c-primary)', success: 'var(--c-success)', teal: 'var(--c-accent-teal)', warning: 'var(--c-warning)', error: 'var(--c-error)' }
  const v = Math.max(0, Math.min(100, value))
  return (
    <div className={cn('w-full overflow-hidden rounded-pill bg-surface-cream-strong', className)} style={{ height }}>
      <div className="h-full rounded-pill transition-[width] duration-500 ease-out" style={{ width: `${v}%`, backgroundColor: colors[tone] }} />
    </div>
  )
}

/* --------------------------------------------------------------------------
   Modal / Drawer
   -------------------------------------------------------------------------- */
function useEscape(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = 560,
}: {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children?: ReactNode
  footer?: ReactNode
  width?: number
}) {
  useEscape(open, onClose)
  if (!open) return null
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{ backgroundColor: 'var(--c-overlay)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="ut-fade-up flex max-h-[86vh] w-full flex-col overflow-hidden rounded-lg border border-hairline bg-canvas shadow-xl"
        style={{ maxWidth: width }}
      >
        <div className="flex items-start justify-between gap-4 border-b border-hairline-soft px-6 py-5">
          <div>
            <h2 className="type-title-md text-ink">{title}</h2>
            {description && <p className="mt-1 type-caption font-normal text-muted">{description}</p>}
          </div>
          <button type="button" aria-label="关闭" onClick={onClose} className="rounded-full p-1 text-muted hover:bg-surface-soft hover:text-ink">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="overflow-y-auto px-6 py-5">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-hairline-soft px-6 py-4">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width = 480,
  testId,
}: {
  open: boolean
  onClose: () => void
  title: string
  subtitle?: string
  children: ReactNode
  footer?: ReactNode
  width?: number
  testId?: string
}) {
  useEscape(open, onClose)
  if (!open) return null
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex justify-end"
      style={{ backgroundColor: 'var(--c-overlay)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside
        data-testid={testId}
        className="ut-fade-up flex h-full flex-col border-l border-hairline bg-canvas"
        style={{ width, maxWidth: '92vw' }}
      >
        <div className="flex items-start justify-between gap-4 border-b border-hairline-soft px-7 py-5">
          <div>
            <h2 className="type-title-md text-ink">{title}</h2>
            {subtitle && <p className="mt-1 type-caption font-normal text-muted">{subtitle}</p>}
          </div>
          <button type="button" aria-label="关闭" onClick={onClose} className="rounded-full p-1 text-muted hover:bg-surface-soft hover:text-ink">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-7 py-5">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-hairline-soft px-7 py-4">{footer}</div>}
      </aside>
    </div>,
    document.body,
  )
}

/* --------------------------------------------------------------------------
   Terminal window — code-window-card (surface-dark, JetBrains Mono)
   -------------------------------------------------------------------------- */
export function TerminalWindow({
  title = 'useful-tool.log',
  status,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title?: string
  status?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  bodyClassName?: string
}) {
  return (
    <div className={cn('overflow-hidden rounded-lg bg-surface-dark text-on-dark', className)} data-surface="dark">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-white/10 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex gap-1.5" aria-hidden>
            <span className="h-2.5 w-2.5 rounded-full bg-error/80" />
            <span className="h-2.5 w-2.5 rounded-full bg-warning/80" />
            <span className="h-2.5 w-2.5 rounded-full bg-success/80" />
          </span>
          <span className="whitespace-nowrap font-mono text-[12px] text-on-dark-soft">{title}</span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[12px] text-on-dark-soft">
          {status && <div className="shrink-0 whitespace-nowrap">{status}</div>}
          {actions}
        </div>
      </div>
      <div className={cn('type-code overflow-auto p-4', bodyClassName)}>{children}</div>
    </div>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 items-center rounded-[4px] border border-hairline bg-canvas px-1.5 font-mono text-[11px] text-muted">{children}</kbd>
  )
}

/* --------------------------------------------------------------------------
   Misc
   -------------------------------------------------------------------------- */
export function IconTile({ children, tone = 'card', className }: { children: ReactNode; tone?: 'card' | 'strong' | 'coral' | 'dark'; className?: string }) {
  const tones = {
    card: 'bg-surface-card text-ink',
    strong: 'bg-surface-cream-strong text-ink',
    coral: 'bg-primary text-on-primary',
    dark: 'bg-surface-dark-elevated text-on-dark',
  }
  return <span className={cn('inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg', tones[tone], className)}>{children}</span>
}

export function CheckItem({ checked, children }: { checked: boolean; children?: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className={cn('inline-flex h-4 w-4 items-center justify-center rounded-[4px] border', checked ? 'border-primary bg-primary text-on-primary' : 'border-hairline bg-canvas text-transparent')}>
        <Check className="h-3 w-3" strokeWidth={3} />
      </span>
      {children}
    </span>
  )
}

export function Divider({ className }: { className?: string }) {
  return <div className={cn('h-px w-full bg-hairline-soft', className)} />
}

export function Metric({ value, label, sub }: { value: ReactNode; label: string; sub?: string }) {
  return (
    <div>
      <div className="type-caption-upper text-muted">{label}</div>
      <div className="ut-tnum mt-1 type-display-sm text-ink">{value}</div>
      {sub && <div className="type-caption font-normal text-muted">{sub}</div>}
    </div>
  )
}
