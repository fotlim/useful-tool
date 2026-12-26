import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type {
  DashboardBackdrop,
  DashboardCardLayout,
  DashboardGap,
  DashboardRadius,
  DashboardWidgetSize,
  DashboardWidgetSurface,
} from '../../lib/app-config'
import {
  DASHBOARD_GAP_PX,
  DASHBOARD_RADIUS_PX,
  DASHBOARD_ROW_HEIGHT,
} from '../../lib/app-config'
import { cn } from '../ui'
import { moveCard, responsiveDisplayCards, sizeToDims, snapResizeSize } from './layout'

export interface BentoWidgetInfo {
  title: string
  description: string
  surface: DashboardWidgetSurface
  supportedSizes: DashboardWidgetSize[]
}

export interface BentoRenderContext {
  /** Actual card width (already constrained to the current display column count). */
  displayWidth: number
  /** Actual card height. */
  displayHeight: number
  editing: boolean
}

type DragKind = 'move' | 'resize'

interface DragState {
  key: string
  kind: DragKind
  startX: number
  startY: number
  startCard: DashboardCardLayout
  snapshot: DashboardCardLayout[]
  supportedSizes: DashboardWidgetSize[]
}

interface PreviewState {
  x: number
  y: number
  w: number
  h: number
}

function widgetSlug(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '')
}

function surfaceClass(surface: WidgetSurface): string {
  switch (surface) {
    case 'cream':
      return 'bento-surface-cream bg-surface-card border border-hairline text-ink'
    case 'dark':
      return 'bento-surface-dark bg-surface-dark text-on-dark'
    case 'outline':
      return 'bento-surface-outline bg-canvas border border-hairline text-ink'
    case 'coral':
      return 'bento-surface-coral bg-primary text-on-primary border border-transparent'
    default:
      return 'bento-surface-outline bg-canvas border border-hairline text-ink'
  }
}

type WidgetSurface = 'cream' | 'dark' | 'outline' | 'coral'

function resolveSurface(card: DashboardCardLayout, info: BentoWidgetInfo): WidgetSurface {
  if (card.style.surfaceOverride !== 'auto') return card.style.surfaceOverride
  if (info.surface === 'control') return 'cream'
  if (info.surface === 'telemetry') return 'dark'
  return 'outline'
}

const ACCENT_VAR: Record<string, string> = {
  primary: 'var(--ut-primary)',
  teal: 'var(--ut-accent-teal)',
  amber: 'var(--ut-accent-amber)',
  ink: 'var(--c-fg)',
}

export interface BentoCanvasProps {
  cards: DashboardCardLayout[]
  displayCols: number
  editing: boolean
  backdrop: DashboardBackdrop
  gap: DashboardGap
  radius: DashboardRadius
  getWidgetInfo: (key: string) => BentoWidgetInfo | undefined
  renderCard: (card: DashboardCardLayout, ctx: BentoRenderContext) => ReactNode
  onLayoutChange: (next: DashboardCardLayout[]) => void
  onEditStyle: (key: string) => void
  onRemove: (key: string) => void
}

/**
 * 4-column magnetic Bento canvas.
 * - Full desktop: literal 4-col grid (row height 168px) with stored x/y/w/h.
 * - Narrow / high zoom: a derived 2-col or 1-col display (never mutates persisted coordinates).
 * - Edit mode: pointer drag move with dashed coral ghost + downward push avoidance;
 *   bottom-right pointer resize snapped to supportedSizes; size pills + nudge buttons.
 */
export function BentoCanvas({
  cards,
  displayCols,
  editing,
  backdrop,
  gap,
  radius,
  getWidgetInfo,
  renderCard,
  onLayoutChange,
  onEditStyle,
  onRemove,
}: BentoCanvasProps) {
  const canvasRef = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const previewRef = useRef<PreviewState | null>(null)
  const gapPx = DASHBOARD_GAP_PX[gap]
  const radiusPx = DASHBOARD_RADIUS_PX[radius]
  const canEdit = editing && displayCols === 4

  const commitPreview = (next: PreviewState | null) => {
    previewRef.current = next
    setPreview(next)
  }

  useEffect(() => {
    if (!drag) return
    const onMove = (e: PointerEvent) => {
      const el = canvasRef.current
      if (!el) return
      const width = el.clientWidth
      const colWidth = (width - gapPx * (displayCols - 1)) / displayCols
      const colUnit = colWidth + gapPx
      const rowUnit = DASHBOARD_ROW_HEIGHT + gapPx
      const dx = e.clientX - drag.startX
      const dy = e.clientY - drag.startY
      if (drag.kind === 'move') {
        const x = Math.max(0, Math.min(displayCols - drag.startCard.w, drag.startCard.x + Math.round(dx / colUnit)))
        const y = Math.max(0, drag.startCard.y + Math.round(dy / rowUnit))
        commitPreview({ x, y, w: drag.startCard.w, h: drag.startCard.h })
      } else {
        const rawW = Math.max(1, Math.round(drag.startCard.w + dx / colUnit))
        const rawH = Math.max(1, Math.round(drag.startCard.h + dy / rowUnit))
        const snapped = snapResizeSize(drag.supportedSizes, { w: drag.startCard.w, h: drag.startCard.h }, { w: rawW, h: rawH })
        const dims = sizeToDims(snapped)
        commitPreview({ x: drag.startCard.x, y: drag.startCard.y, w: dims.w, h: dims.h })
      }
    }
    const finish = (cancelled = false) => {
      const p = previewRef.current
      if (!cancelled && p) {
        if (drag.kind === 'move') {
          if (p.x !== drag.startCard.x || p.y !== drag.startCard.y) {
            onLayoutChange(moveCard(drag.snapshot, drag.key, p.x, p.y, displayCols))
          }
        } else if (p.w !== drag.startCard.w || p.h !== drag.startCard.h) {
          onLayoutChange(moveCard(drag.snapshot, drag.key, p.x, p.y, displayCols, { w: p.w, h: p.h }))
        }
      }
      setDrag(null)
      commitPreview(null)
    }
    const onUp = () => finish(false)
    const onCancel = () => finish(true)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    document.body.style.userSelect = 'none'
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      document.body.style.userSelect = ''
    }
  }, [drag, gapPx, displayCols, onLayoutChange])

  useEffect(
    () => () => {
      document.body.style.userSelect = ''
    },
    [],
  )

  const displayCards = useMemo(() => {
    const base = preview && drag ? moveCard(drag.snapshot, drag.key, preview.x, preview.y, displayCols, { w: preview.w, h: preview.h }) : cards
    if (displayCols < 4) return responsiveDisplayCards(cards, displayCols)
    return base.filter((c) => c.visible).sort((a, b) => a.y - b.y || a.x - b.x || a.key.localeCompare(b.key))
  }, [cards, displayCols, preview, drag])

  const startMove = (e: React.PointerEvent, card: DashboardCardLayout) => {
    if (!canEdit || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    setDrag({
      key: card.key,
      kind: 'move',
      startX: e.clientX,
      startY: e.clientY,
      startCard: { ...card, style: { ...card.style } },
      snapshot: cards.map((c) => ({ ...c, style: { ...c.style } })),
      supportedSizes: getWidgetInfo(card.key)?.supportedSizes ?? [sizeOf(card)],
    })
  }

  const startResize = (e: React.PointerEvent, card: DashboardCardLayout) => {
    if (!canEdit || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    setDrag({
      key: card.key,
      kind: 'resize',
      startX: e.clientX,
      startY: e.clientY,
      startCard: { ...card, style: { ...card.style } },
      snapshot: cards.map((c) => ({ ...c, style: { ...c.style } })),
      supportedSizes: getWidgetInfo(card.key)?.supportedSizes ?? [sizeOf(card)],
    })
  }

  return (
    <div
      ref={canvasRef}
      data-testid="bento-canvas"
      data-cols={displayCols}
      data-editing={canEdit ? 'true' : 'false'}
      data-backdrop={backdrop}
      data-gap={gap}
      data-radius={radius}
      className={cn(
        'relative w-full rounded-xl border border-hairline-soft p-3 transition-colors duration-200',
        backdrop === 'plain' && 'bg-canvas',
        backdrop === 'dot-grid' && 'bento-backdrop-dot bg-canvas',
        backdrop === 'fine-grid' && 'bento-backdrop-grid bg-canvas',
        editing && 'ring-1 ring-primary/30',
      )}
      style={
        {
          display: 'grid',
          gridTemplateColumns: `repeat(${displayCols}, minmax(0, 1fr))`,
          gridAutoRows: `${DASHBOARD_ROW_HEIGHT}px`,
          gap: `${gapPx}px`,
          '--bento-gap': `${gapPx}px`,
          '--bento-radius': `${radiusPx}px`,
          '--bento-row-height': `${DASHBOARD_ROW_HEIGHT}px`,
        } as CSSProperties
      }
    >
      {displayCards.map((card) => {
        const info = getWidgetInfo(card.key)
        if (!info) return null
        const slug = widgetSlug(card.key)
        const surface = resolveSurface(card, info)
        const isDragging = drag?.key === card.key
        return (
          <div
            key={card.key}
            data-testid={`bento-card-${slug}`}
            data-widget-key={card.key}
            data-x={card.x}
            data-y={card.y}
            data-w={card.w}
            data-h={card.h}
            data-surface={surface}
            data-accent={card.style.accent}
            data-compact-header={card.style.compactHeader ? 'true' : 'false'}
            data-hide-subtitle={card.style.hideSubtitle ? 'true' : 'false'}
            className={cn(
              'group relative min-h-0 min-w-0 overflow-hidden shadow-[var(--ut-shadow-soft)] transition-[background-color,border-color,box-shadow] duration-150',
              surfaceClass(surface),
              isDragging && 'z-20 opacity-80',
            )}
            style={
              {
                gridColumn: `${card.x + 1} / span ${card.w}`,
                gridRow: `${card.y + 1} / span ${card.h}`,
                borderRadius: 'var(--bento-radius)',
                '--widget-accent': ACCENT_VAR[card.style.accent] ?? ACCENT_VAR.primary,
              } as CSSProperties
            }
          >
            {canEdit ? (
              <div className="flex h-full min-h-0 min-w-0 flex-col" data-testid={`bento-edit-chrome-${slug}`}>
                {/* Phase 1.8: flow-only edit chrome. It owns its own rows and never
                    absolutely overlays the widget content (fixes 1×1 title occlusion). */}
                <div
                  data-testid={`bento-edit-bar-${slug}`}
                  className="flex h-8 shrink-0 items-center gap-1.5 border-b border-hairline-soft px-2"
                >
                  <span
                    data-testid={`drag-handle-${slug}`}
                    role="button"
                    aria-label={`拖拽移动 ${info.title}`}
                    onPointerDown={(e) => startMove(e, card)}
                    className="flex h-6 w-5 shrink-0 cursor-grab items-center justify-center rounded-sm text-[11px] tracking-[-1px] text-muted-soft hover:bg-surface-soft hover:text-ink active:cursor-grabbing"
                    title="按住拖动卡片"
                  >
                    ⠿
                  </span>
                  <span
                    data-testid={`bento-edit-title-${slug}`}
                    title={info.title}
                    className="min-w-0 flex-1 truncate text-[12.5px] font-medium leading-4 text-ink"
                  >
                    {info.title}
                  </span>
                  <span data-testid={`bento-edit-sizes-${slug}`} className="flex shrink-0 items-center gap-0.5">
                    {info.supportedSizes.map((size) => (
                      <button
                        key={size}
                        type="button"
                        data-testid={`size-pill-${slug}-${size}`}
                        aria-label={`调整为 ${size.replace('x', ' × ')} · ${info.title}`}
                        aria-pressed={sizeOf(card) === size}
                        onClick={() => onLayoutChange(moveCard(cards, card.key, card.x, card.y, 4, sizeToDims(size)))}
                        className={cn(
                          'ut-tnum h-5 rounded-pill border px-1.5 text-[10px] leading-none transition-colors',
                          sizeOf(card) === size
                            ? 'border-primary bg-primary text-on-primary'
                            : 'border-hairline bg-canvas text-muted hover:bg-surface-soft',
                        )}
                      >
                        {size.replace('x', '×')}
                      </button>
                    ))}
                  </span>
                  <button
                    type="button"
                    data-testid={`card-style-button-${slug}`}
                    aria-label={`外观 ${info.title}`}
                    title="卡片外观"
                    onClick={() => onEditStyle(card.key)}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[12px] text-muted hover:bg-surface-soft hover:text-ink"
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    data-testid={`bento-remove-${slug}`}
                    aria-label={`移出 ${info.title}`}
                    title="从画布移出（可在卡片库重新添加）"
                    onClick={() => onRemove(card.key)}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[13px] leading-none text-muted-soft hover:bg-surface-soft hover:text-error"
                  >
                    ×
                  </button>
                </div>

                <div className="min-h-0 min-w-0 flex-1">
                  {renderCard(card, { displayWidth: card.w, displayHeight: card.h, editing: true })}
                </div>

                <div
                  data-testid={`bento-edit-footer-${slug}`}
                  className="flex h-6 shrink-0 items-center gap-0.5 border-t border-hairline-soft px-1.5"
                >
                  <span className="mr-0.5 text-[10px] leading-none text-muted-soft">微调</span>
                  {[
                    ['left', '←', '向左移动', -1, 0],
                    ['up', '↑', '向上移动', 0, -1],
                    ['down', '↓', '向下移动', 0, 1],
                    ['right', '→', '向右移动', 1, 0],
                  ].map(([id, glyph, label, dx, dy]) => (
                    <button
                      key={id}
                      type="button"
                      data-testid={`bento-nudge-${id}-${slug}`}
                      aria-label={`${label} ${info.title}`}
                      onClick={() => onLayoutChange(moveCard(cards, card.key, card.x + Number(dx), card.y + Number(dy), 4))}
                      className="flex h-5 w-5 items-center justify-center rounded-full text-[11px] text-muted hover:bg-surface-soft hover:text-ink"
                    >
                      {glyph}
                    </button>
                  ))}
                  <span className="flex-1" />
                  {info.supportedSizes.length > 1 && (
                    <span
                      role="button"
                      tabIndex={0}
                      data-testid={`resize-handle-${slug}`}
                      aria-label={`拖拽缩放 ${info.title}`}
                      title="拖拽改尺寸"
                      onPointerDown={(e) => startResize(e, card)}
                      className="flex h-5 w-5 cursor-se-resize items-end justify-end rounded-sm text-muted-soft hover:bg-surface-soft hover:text-ink"
                    >
                      <svg viewBox="0 0 12 12" aria-hidden className="h-3 w-3">
                        <path d="M11 1L1 11M11 6L6 11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" fill="none" />
                      </svg>
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="h-full min-h-0 min-w-0">
                {renderCard(card, { displayWidth: card.w, displayHeight: card.h, editing: false })}
              </div>
            )}
          </div>
        )
      })}

      {preview && drag && (
        <div
          data-testid={drag.kind === 'move' ? 'bento-ghost' : 'bento-resize-ghost'}
          aria-hidden
          className="pointer-events-none z-10 flex items-start justify-end rounded-[var(--bento-radius)] border-2 border-dashed border-primary bg-primary/10 p-2"
          style={{
            gridColumn: `${preview.x + 1} / span ${preview.w}`,
            gridRow: `${preview.y + 1} / span ${preview.h}`,
            borderRadius: 'var(--bento-radius)',
          }}
        >
          {drag.kind === 'resize' && (
            <span data-testid="bento-resize-badge" className="ut-tnum rounded-pill bg-primary px-2 py-0.5 text-[11px] font-medium text-on-primary">
              {preview.w} × {preview.h}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function sizeOf(card: DashboardCardLayout): DashboardWidgetSize {
  return `${card.w}x${card.h}` as DashboardWidgetSize
}

export { widgetSlug }
