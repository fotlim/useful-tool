import type { DashboardCardLayout, DashboardWidgetSize } from '../../lib/app-config'
import { DASHBOARD_COLS } from '../../lib/app-config'

/** Pure grid geometry/snap helpers for the 4-column magnetic Bento canvas. */

export interface GridRect {
  x: number
  y: number
  w: number
  h: number
}

export function intersects(a: GridRect, b: GridRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

export function sizeToDims(size: DashboardWidgetSize): { w: number; h: number } {
  const [w, h] = size.split('x').map(Number)
  return { w, h }
}

export function dimsToSize(w: number, h: number): DashboardWidgetSize {
  return `${w}x${h}` as DashboardWidgetSize
}

function cloneCards(cards: DashboardCardLayout[]): DashboardCardLayout[] {
  return cards.map((card) => ({ ...card, style: { ...card.style } }))
}

/**
 * Move a card to target coordinates. Every visible card that now overlaps is pushed
 * downward (never horizontally) until it finds a free row. No two cards can overlap.
 */
export function moveCard(
  cards: DashboardCardLayout[],
  key: string,
  targetX: number,
  targetY: number,
  cols = DASHBOARD_COLS,
  nextSize?: { w: number; h: number },
): DashboardCardLayout[] {
  const target = cards.find((c) => c.key === key)
  if (!target) return cloneCards(cards)
  const w = nextSize?.w ?? target.w
  const h = nextSize?.h ?? target.h
  const x = Math.max(0, Math.min(Math.max(0, cols - w), Math.round(targetX)))
  const y = Math.max(0, Math.round(targetY))
  const moving: DashboardCardLayout = { ...target, x, y, w, h }
  const placed: DashboardCardLayout[] = [moving]
  const others = cards
    .filter((c) => c.visible && c.key !== key)
    .sort((a, b) => a.y - b.y || a.x - b.x || a.key.localeCompare(b.key))
  for (const other of others) {
    const candidate = { ...other }
    while (placed.some((p) => intersects(candidate, p))) candidate.y += 1
    placed.push(candidate)
  }
  return cloneCards(cards).map((card) => placed.find((p) => p.key === card.key) ?? card)
}

/** Nudge a card one grid cell; overflow simply stays at the clamped edge. */
export function nudgeCard(cards: DashboardCardLayout[], key: string, dx: number, dy: number): DashboardCardLayout[] {
  const card = cards.find((c) => c.key === key)
  if (!card) return cloneCards(cards)
  return moveCard(cards, key, card.x + dx, card.y + dy)
}

/**
 * Choose the closest legal size from supportedSizes.
 * Horizontal intent wins: dragging a 2x2 bookmarks card wider snaps to 4x1 (the
 * only supported 4-wide variant); dragging vertically picks the closest height.
 */
export function snapResizeSize(
  supported: DashboardWidgetSize[],
  start: { w: number; h: number },
  attempted: { w: number; h: number },
): DashboardWidgetSize {
  if (supported.length === 0) return dimsToSize(start.w, start.h)
  const widthsChanged = attempted.w !== start.w
  const heightsChanged = attempted.h !== start.h
  const candidates = supported.map((size) => ({ size, ...sizeToDims(size) }))
  if (widthsChanged) {
    const allowed = candidates.filter((c) => c.w <= Math.max(1, attempted.w))
    const pool = allowed.length > 0 ? allowed : candidates
    const widest = Math.max(...pool.map((c) => c.w))
    const widthPool = pool.filter((c) => c.w === widest)
    if (!heightsChanged) return widthPool[0].size
    widthPool.sort((a, b) => Math.abs(a.h - attempted.h) - Math.abs(b.h - attempted.h))
    return widthPool[0].size
  }
  if (heightsChanged) {
    const pool = candidates.filter((c) => c.w === start.w)
    const usable = pool.length > 0 ? pool : candidates
    usable.sort(
      (a, b) =>
        Math.abs(a.h - attempted.h) + Math.abs(a.w - attempted.w) -
        (Math.abs(b.h - attempted.h) + Math.abs(b.w - attempted.w)),
    )
    return usable[0].size
  }
  return dimsToSize(start.w, start.h)
}

export function resizeCard(cards: DashboardCardLayout[], key: string, size: DashboardWidgetSize): DashboardCardLayout[] {
  const card = cards.find((c) => c.key === key)
  if (!card) return cloneCards(cards)
  return moveCard(cards, key, card.x, card.y, DASHBOARD_COLS, sizeToDims(size))
}

function firstFitPack(visible: DashboardCardLayout[], cols: number): DashboardCardLayout[] {
  const placed: DashboardCardLayout[] = []
  for (const card of visible) {
    const candidate: DashboardCardLayout = { ...card, x: 0, y: 0 }
    let found = false
    for (let y = 0; y < 1000 && !found; y++) {
      for (let x = 0; x <= cols - card.w; x++) {
        candidate.x = x
        candidate.y = y
        if (!placed.some((p) => intersects(candidate, p))) {
          found = true
          break
        }
      }
    }
    placed.push(candidate)
  }
  return placed
}

function packedHeight(placed: DashboardCardLayout[]): number {
  return Math.max(0, ...placed.map((c) => c.y + c.h))
}

/**
 * One-click compaction: try both reading-order first-fit and area-first skyline
 * packing, keep the shorter result (zero overlap, vertical gaps removed).
 */
export function compactLayout(cards: DashboardCardLayout[], cols = DASHBOARD_COLS): DashboardCardLayout[] {
  const visible = cards.filter((c) => c.visible)
  const readingOrder = [...visible].sort((a, b) => a.y - b.y || a.x - b.x || a.key.localeCompare(b.key))
  const areaOrder = [...visible].sort((a, b) => b.w * b.h - a.w * a.h || a.y - b.y || a.x - b.x || a.key.localeCompare(b.key))
  const a = firstFitPack(readingOrder, cols)
  const b = firstFitPack(areaOrder, cols)
  const placed = packedHeight(b) < packedHeight(a) ? b : a
  return cloneCards(cards).map((card) => placed.find((p) => p.key === card.key) ?? card)
}

export function overlapsAny(candidate: GridRect, cards: DashboardCardLayout[]): boolean {
  return cards.some((c) => c.visible && intersects(candidate, c))
}

/** Find the first free spot (row-major) for a newly added widget. */
export function findFreeSpot(
  cards: DashboardCardLayout[],
  w: number,
  h: number,
  cols = DASHBOARD_COLS,
): { x: number; y: number } {
  const maxY = Math.max(0, ...cards.filter((c) => c.visible).map((c) => c.y + c.h))
  for (let y = 0; y <= maxY + 2; y++) {
    for (let x = 0; x <= cols - w; x++) {
      if (!overlapsAny({ x, y, w, h }, cards)) return { x, y }
    }
  }
  return { x: 0, y: maxY + 1 }
}

/**
 * Responsive display fallback for narrow viewports / 125% zoom: derive a 2-column
 * rendering order from the persisted 4-column cards without mutating them.
 */
export function responsiveDisplayCards(cards: DashboardCardLayout[], cols: number): DashboardCardLayout[] {
  const visible = cards
    .filter((c) => c.visible)
    .sort((a, b) => a.y - b.y || a.x - b.x || a.key.localeCompare(b.key))
  if (cols >= DASHBOARD_COLS) return visible
  const placed: DashboardCardLayout[] = []
  for (const card of visible) {
    const w = Math.min(card.w, cols)
    const candidate: DashboardCardLayout = { ...card, x: 0, y: 0, w }
    while (placed.some((p) => intersects(candidate, p))) candidate.y += 1
    placed.push(candidate)
  }
  return placed
}

export function layoutHeight(cards: DashboardCardLayout[], rowHeight: number, gap: number): number {
  if (cards.length === 0) return rowHeight
  return Math.max(...cards.map((c) => c.y + c.h)) * rowHeight + Math.max(0, Math.max(...cards.map((c) => c.y + c.h)) - 1) * gap
}
