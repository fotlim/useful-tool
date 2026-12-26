/**
 * Phase 1.7 Bento widget registry — the single import surface for the
 * Dashboard, BentoCanvas renderer and smoke checks.
 */

import type { ComponentType } from 'react'
import { CORE_WIDGET_COMPONENTS } from './core-widgets'
import { PLUGIN_WIDGET_COMPONENTS } from './plugin-widgets'
import type { WidgetViewProps } from './widget-definitions'

export type { WidgetDefinition, WidgetViewProps } from './widget-definitions'
export {
  CORE_WIDGET_DEFINITIONS,
  PLUGIN_WIDGET_DEFINITIONS,
  ALL_WIDGET_DEFINITIONS,
  getPluginWidgetDefinitions,
  getAllWidgetDefinitions,
  setLocalPluginWidgetDefinitions,
  getWidgetDefinition,
  isWidgetAvailable,
  toBentoWidgetInfo,
} from './widget-definitions'
export {
  CORE_WIDGET_CONTRACTS,
  PLUGIN_WIDGET_CONTRACTS,
  WIDGET_CONTRACTS,
  WIDGET_ACTION_LOG,
  WidgetActionPolicyError,
  getWidgetContract,
  getWidgetContractCoverage,
  getWidgetAuditLog,
  clearWidgetAuditLog,
  dispatchWidgetAction,
  invokeWidgetAction,
} from './widget-contracts'
export { CORE_WIDGET_COMPONENTS } from './core-widgets'
export { PLUGIN_WIDGET_COMPONENTS } from './plugin-widgets'

export const WIDGET_COMPONENTS: Record<string, ComponentType<WidgetViewProps>> = {
  ...CORE_WIDGET_COMPONENTS,
  ...PLUGIN_WIDGET_COMPONENTS,
}

export function getWidgetComponent(key: string): ComponentType<WidgetViewProps> | undefined {
  return WIDGET_COMPONENTS[key]
}
