/**
 * Phase 1.7 — Bento 工作台卡片目录。
 *
 * 7 张核心卡是静态定义；11 张插件卡全部从 PLUGIN_META[*].dashboardWidgets
 * 展平派生（key = `${pluginId}:${widgetId}`），不再手抄第二份。
 */

import type { LucideIcon } from 'lucide-react'
import { ClipboardList, Download, Globe2, MemoryStick, Package, Puzzle, ScrollText } from 'lucide-react'
import type {
  AppConfig,
  DashboardCardLayout,
  DashboardWidgetRefreshMode,
  DashboardWidgetSize,
  DashboardWidgetSurface,
} from '../../lib/app-config'
import { PLUGIN_INDEX_BY_ID, PLUGIN_META, PLUGIN_ROUTE_KEYS, type RouteId } from '../../lib/routes'
import { pluginPolicyViolation } from '../../lib/plugin-policy'

export interface WidgetDefinition {
  key: string
  kind: 'core' | 'plugin'
  pluginId?: string
  widgetId?: string
  title: string
  description: string
  icon: LucideIcon
  surface: DashboardWidgetSurface
  supportedSizes: DashboardWidgetSize[]
  defaultSize: DashboardWidgetSize
  defaultVisible: boolean
  order: number
  refreshMode: DashboardWidgetRefreshMode
  refreshIntervalMs?: number
  actions: string[]
  route: RouteId
}

export interface WidgetViewProps {
  card: DashboardCardLayout
  definition: WidgetDefinition
  width: number
  height: number
  editing: boolean
  onAction: (actionId: string, payload?: unknown) => unknown
  onNavigate: () => void
}

export const CORE_WIDGET_DEFINITIONS: WidgetDefinition[] = [
  {
    key: 'core.proxy',
    kind: 'core',
    title: '系统代理',
    description: 'mihomo 规则分流 · 延迟实时可见',
    icon: Globe2,
    surface: 'control',
    supportedSizes: ['1x1', '2x1'],
    defaultSize: '1x1',
    defaultVisible: true,
    order: 10,
    refreshMode: 'push',
    actions: ['set-mode', 'refresh-latency'],
    route: 'proxy',
  },
  {
    key: 'core.memory',
    kind: 'core',
    title: '内存清理',
    description: '物理内存占用 · 一键释放',
    icon: MemoryStick,
    surface: 'telemetry',
    supportedSizes: ['1x1', '2x1'],
    defaultSize: '2x1',
    defaultVisible: true,
    order: 20,
    refreshMode: 'push',
    actions: ['release-memory'],
    route: 'memory',
  },
  {
    key: 'core.downloads',
    kind: 'core',
    title: '活跃下载',
    description: 'aria2 活跃任务与进度',
    icon: Download,
    surface: 'content',
    supportedSizes: ['2x1', '2x2', '4x1'],
    defaultSize: '2x1',
    defaultVisible: true,
    order: 30,
    refreshMode: 'push',
    actions: ['toggle-task'],
    route: 'downloader',
  },
  {
    key: 'core.clipboard',
    kind: 'core',
    title: '最近剪贴板',
    description: '最近条目 · 点击回贴',
    icon: ClipboardList,
    surface: 'content',
    supportedSizes: ['2x1', '1x2', '2x2'],
    defaultSize: '2x2',
    defaultVisible: true,
    order: 40,
    refreshMode: 'push',
    actions: ['paste-item'],
    route: 'clipboard',
  },
  {
    key: 'platform.components',
    kind: 'core',
    title: '核心组件',
    description: '7 个核心引擎运行状态',
    icon: Package,
    surface: 'control',
    supportedSizes: ['1x1', '2x1'],
    defaultSize: '1x1',
    defaultVisible: true,
    order: 50,
    refreshMode: 'push',
    actions: ['run-health'],
    route: 'components',
  },
  {
    key: 'platform.plugins',
    kind: 'core',
    title: '插件',
    description: '已启用插件概览',
    icon: Puzzle,
    surface: 'control',
    supportedSizes: ['1x1'],
    defaultSize: '1x1',
    defaultVisible: true,
    order: 60,
    refreshMode: 'push',
    actions: ['open-plugins'],
    route: 'plugins',
  },
  {
    key: 'platform.logs',
    kind: 'core',
    title: '实时日志',
    description: 'useful-tool.log 实时摘录',
    icon: ScrollText,
    surface: 'telemetry',
    supportedSizes: ['2x1', '2x2', '4x1'],
    defaultSize: '2x1',
    defaultVisible: false,
    order: 70,
    refreshMode: 'push',
    actions: ['pause-log'],
    route: 'logs',
  },
]

function buildPluginWidgetDefinitions(): WidgetDefinition[] {
  const definitions: WidgetDefinition[] = []
  for (const routeKey of PLUGIN_ROUTE_KEYS) {
    const meta = PLUGIN_META[routeKey]
    for (const widget of meta.dashboardWidgets ?? []) {
      definitions.push({
        key: `${meta.id}:${widget.id}`,
        kind: 'plugin',
        pluginId: meta.id,
        widgetId: widget.id,
        title: widget.title,
        description: widget.description,
        icon: meta.icon,
        surface: widget.surface,
        supportedSizes: [...widget.supportedSizes],
        defaultSize: widget.defaultSize,
        defaultVisible: widget.defaultVisible,
        order: widget.order ?? 1000,
        refreshMode: widget.refreshMode,
        ...(widget.refreshIntervalMs !== undefined ? { refreshIntervalMs: widget.refreshIntervalMs } : {}),
        actions: [...widget.actions],
        route: routeKey,
      })
    }
  }
  return definitions
}

export const PLUGIN_WIDGET_DEFINITIONS: WidgetDefinition[] = buildPluginWidgetDefinitions()

export const ALL_WIDGET_DEFINITIONS: WidgetDefinition[] = [
  ...CORE_WIDGET_DEFINITIONS,
  ...PLUGIN_WIDGET_DEFINITIONS,
]

const WIDGET_DEFINITION_BY_KEY = new Map(ALL_WIDGET_DEFINITIONS.map((definition) => [definition.key, definition]))

export function getWidgetDefinition(key: string): WidgetDefinition | undefined {
  return WIDGET_DEFINITION_BY_KEY.get(key)
}

/**
 * 卡片是否可用：核心卡永远可用；插件卡要求插件未禁用，并且没有触发严格隔离策略。
 * 内置插件 origin 固定为 builtin（与 Rust PluginPolicy 同义）。
 */
export function isWidgetAvailable(key: string, config: AppConfig): boolean {
  const definition = getWidgetDefinition(key)
  if (!definition) return false
  if (definition.kind === 'core') return true
  if (!definition.pluginId) return false
  if (config.pluginStates[definition.pluginId]?.enabled === false) return false
  const meta = PLUGIN_INDEX_BY_ID[definition.pluginId]
  if (!meta) return false
  const violation = pluginPolicyViolation(
    { origin: 'builtin', capabilityScope: meta.capabilityScope, nativeBindings: meta.nativeBindings },
    config.pluginTrustMode,
  )
  return violation === null
}

/** BentoCanvas.getWidgetInfo 的现成适配（只取它需要的四个字段）。 */
export function toBentoWidgetInfo(key: string): Pick<WidgetDefinition, 'title' | 'description' | 'surface' | 'supportedSizes'> | undefined {
  const definition = getWidgetDefinition(key)
  if (!definition) return undefined
  return {
    title: definition.title,
    description: definition.description,
    surface: definition.surface,
    supportedSizes: definition.supportedSizes,
  }
}
