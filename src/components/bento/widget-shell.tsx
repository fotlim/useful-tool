import type { ReactNode } from 'react'
import { cn } from '../ui'
import type { WidgetDefinition, WidgetViewProps } from './widget-definitions'

/** Compact token-driven button used across all widget cards (height 24px fits a 1x1). */
export const WIDGET_BUTTON_CLASS =
  'inline-flex h-6 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-hairline bg-canvas px-2 text-[11.5px] font-medium leading-none text-ink transition-colors hover:bg-surface-soft disabled:pointer-events-none disabled:opacity-45'

/** Calls a host action without letting a rejected Promise bubble into the UI. */
export function fireWidgetAction(
  onAction: WidgetViewProps['onAction'],
  actionId: string,
  payload?: unknown,
): void {
  try {
    void Promise.resolve(onAction(actionId, payload)).catch(() => undefined)
  } catch {
    /* Host action dispatch is best-effort in the UI prototype. */
  }
}

export interface WidgetShellProps {
  definition: WidgetDefinition
  onNavigate: () => void
  editing?: boolean
  children: ReactNode
  /** Right side of the top bar, e.g. the log pause button. */
  headerExtra?: ReactNode
  /** Override the description line (defaults to definition.description). */
  subtitle?: ReactNode
  className?: string
  contentClassName?: string
}

/**
 * Shared top bar for every Bento card: title is a button → onNavigate, then a
 * one-line subtitle. BentoCanvas sets data-compact-header / data-hide-subtitle
 * on the outer `.group` card; these group-data variants respect the card style.
 */
export function WidgetShell({
  definition,
  onNavigate,
  editing = false,
  children,
  headerExtra,
  subtitle,
  className,
  contentClassName,
}: WidgetShellProps) {
  return (
    <div
      className={cn('flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden', className)}
      data-widget-shell={definition.key}
      data-widget-editing={editing ? 'true' : 'false'}
    >
      {/* Phase 1.8: edit mode gets its own flow-only top control bar in BentoCanvas.
          The normal title/subtitle row is hidden in edit mode so nothing can be covered. */}
      {!editing && (
        <div className="flex min-w-0 shrink-0 items-center gap-1.5 px-3 pb-0.5 pt-1.5 group-data-[compact-header=true]:pb-0 group-data-[compact-header=true]:pt-1">
          <button
            type="button"
            onClick={onNavigate}
            title={`打开 ${definition.title}`}
            className="min-w-0 shrink truncate text-left text-[12.5px] font-medium leading-4 text-ink hover:underline underline-offset-2"
          >
            {definition.title}
          </button>
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-[11.5px] leading-4 text-muted',
              'group-data-[hide-subtitle=true]:hidden',
            )}
          >
            {subtitle ?? definition.description}
          </span>
          {headerExtra}
        </div>
      )}
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden px-3 pb-2.5', contentClassName)}>
        {children}
      </div>
    </div>
  )
}

/** Small inline status dot + text pairing used by several cards. */
export function WidgetCaption({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('text-[11.5px] leading-4 text-muted', className)}>{children}</span>
}
