/**
 * Useful Tool — Plugin Widget SDK contract (Phase 1.7 / PLUGIN_SPEC v1.3)
 *
 * A plugin that ships a front-end `entry` must also co-design 1–2
 * `dashboardWidgets` in manifest.json and implement `PluginWidgetContract<TState>`
 * for each card. The host validates every action against the widget's declared
 * `actions` allowlist before handing it to `onAction`.
 */

import type { DashboardWidgetSize, DashboardWidgetSurface } from './app-config'

export interface WidgetSnapshotContext {
  key: string
  pluginId: string
  widgetId: string
  size: DashboardWidgetSize
  visible: boolean
}

export interface WidgetActionMeta {
  actionId: string
  payload?: unknown
  at: number
}

/** Contract every plugin dashboard widget implements. */
export interface PluginWidgetContract<TState = unknown> {
  /** Return the latest snapshot; host calls on mount/visibility-change/refresh. */
  getSnapshot(ctx: WidgetSnapshotContext): TState | Promise<TState>
  /** Handle a whitelisted micro-interaction after the host validates actions[]. */
  onAction(actionId: string, payload?: unknown): unknown | Promise<unknown>
  /** Optional responsive hook: called when the card snaps to a supported size. */
  onResize?(size: DashboardWidgetSize): void
  /** Optional low-footprint hook: stop polling / high-frequency animation when false. */
  onVisibilityChange?(active: boolean): void
}

/** Host-injected `window.usefulTool.widget` SDK. */
export interface WidgetHostSdk {
  emitState(state: unknown): void
  invokeAction(actionId: string, payload?: unknown): unknown | Promise<unknown>
  navigateToPlugin(): void
  getSize(): DashboardWidgetSize
  onSizeChange(listener: (size: DashboardWidgetSize) => void): () => void
}

export interface WidgetSurfaceMeta {
  id: DashboardWidgetSurface
  label: string
  description: string
  /** Default surface material: control → cream, telemetry → dark, content → outline. */
  defaultSurface: 'cream' | 'dark' | 'outline'
}

export const WIDGET_SURFACE_META: Record<DashboardWidgetSurface, WidgetSurfaceMeta> = {
  control: { id: 'control', label: '控制', description: '暖米实底的控制型微控制台', defaultSurface: 'cream' },
  telemetry: { id: 'telemetry', label: '遥测', description: '暖炭黑的高对比数据遥测卡', defaultSurface: 'dark' },
  content: { id: 'content', label: '内容', description: '画布底 + 极简细描边的浏览内容卡', defaultSurface: 'outline' },
}

type WidgetController = {
  emitState?: (state: unknown) => void
  invokeAction?: (actionId: string, payload?: unknown) => unknown | Promise<unknown>
  navigateToPlugin?: () => void
  getSize?: () => DashboardWidgetSize
  subscribeSize?: (listener: (size: DashboardWidgetSize) => void) => () => void
}

let activeController: WidgetController | null = null
let activeSize: DashboardWidgetSize = '1x1'
const sizeListeners = new Set<(size: DashboardWidgetSize) => void>()

/** Card frames call this while mounted/focused to connect the global SDK to a widget. */
export function activateWidgetHost(controller: WidgetController): () => void {
  activeController = controller
  if (controller.getSize) activeSize = controller.getSize()
  if (controller.subscribeSize) {
    return controller.subscribeSize((next) => {
      activeSize = next
      sizeListeners.forEach((listener) => listener(next))
    })
  }
  return () => {
    if (activeController === controller) activeController = null
  }
}

/** Host-provided SDK exposed at `window.usefulTool.widget`. */
export const usefulToolWidget: WidgetHostSdk = {
  emitState: (state) => {
    activeController?.emitState?.(state)
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('useful-tool://widget-state', { detail: state }))
  },
  invokeAction: (actionId, payload) => activeController?.invokeAction?.(actionId, payload),
  navigateToPlugin: () => activeController?.navigateToPlugin?.(),
  getSize: () => activeController?.getSize?.() ?? activeSize,
  onSizeChange: (listener) => {
    sizeListeners.add(listener)
    return () => sizeListeners.delete(listener)
  },
}

/** Install the SDK on the real window object. Idempotent; returns a restore callback. */
export function installUsefulToolWidgetSdk(): () => void {
  if (typeof window === 'undefined') return () => undefined
  const previous = window.usefulTool
  window.usefulTool = { ...(previous ?? {}), widget: usefulToolWidget }
  return () => {
    if (previous) window.usefulTool = previous
    else delete window.usefulTool
  }
}

export function isWidgetSize(value: unknown): value is DashboardWidgetSize {
  return value === '1x1' || value === '2x1' || value === '1x2' || value === '2x2' || value === '4x1'
}

/** Convenience helper for typed plugin widget contracts. */
export function defineWidgetContract<TState>(contract: PluginWidgetContract<TState>): PluginWidgetContract<TState> {
  return contract
}

declare global {
  interface Window {
    usefulTool?: Record<string, unknown> & { widget?: WidgetHostSdk }
  }
}
