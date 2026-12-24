/**
 * Phase 1.8 — 动态托盘菜单的纯函数视图模型。
 *
 * 数据源：routes.ts 的 PLUGIN_META[*].trayItems（v1.4 PLUGIN_SPEC），
 * 用户覆盖：AppConfig.trayMenu.hidden / order。
 * 这里不触碰 DOM、不导入 React，方便单测与渲染层共享同一套排序。
 */
import type { AppConfig, TrayItemSpec } from './app-config'
import { pluginPolicyViolation } from './plugin-policy'
import { PLUGIN_META } from './routes'

export interface TrayMenuItemView extends TrayItemSpec {
  key: string
  pluginId: string
  pluginName: string
  visible: boolean
  baselineOrder: number
}

/** 中部插件动态区只展示前 4 条，其余折叠进「更多插件操作」。 */
export const TRAY_PLUGIN_ITEM_LIMIT = 4
export const TRAY_MORE_LABEL = '更多插件操作'

/** 顶部核心区：固定 4 条，不占插件名额，也不可被隐藏。 */
export const CORE_TRAY_ITEMS = [
  { id: 'show-window', label: '显示/隐藏主窗口' },
  { id: 'system-proxy', label: '系统代理开关' },
  { id: 'release-memory', label: '一键释放内存' },
  { id: 'open-clipboard', label: '打开剪贴板' },
] as const

/** 底部系统区：固定 2 条。 */
export const SYSTEM_TRAY_ITEMS = [
  { id: 'global-settings', label: '全局设置' },
  { id: 'safe-exit', label: '安全退出' },
] as const

/** tray key（<pluginId>:<itemId>）→ 可用于 data-testid 的 slug：非字母数字全部换 '-'。 */
export function trayKeySlug(key: string): string {
  return key.replace(/[^a-zA-Z0-9]/g, '-')
}

/**
 * 已启用且未被策略拦截的插件的全部 trayItems（含被用户隐藏的项）。
 * - 缺省 pluginStates[pluginId] 视为已启用；
 * - visible 只由 defaultVisible ?? true 与 trayMenu.hidden 决定，不影响候选集；
 * - 排序：trayMenu.order 里显式列出的 key 先按数组顺序排，其余按
 *   (item.order ?? 1000) → 插件 order → item.id 兜底。
 */
export function getEnabledPluginTrayItems(config: AppConfig): TrayMenuItemView[] {
  const orderIndex = new Map<string, number>()
  config.trayMenu.order.forEach((key, index) => {
    if (!orderIndex.has(key)) orderIndex.set(key, index)
  })
  const hidden = new Set(config.trayMenu.hidden)
  const ranked: Array<{ view: TrayMenuItemView; pluginOrder: number }> = []

  for (const meta of Object.values(PLUGIN_META)) {
    if (config.pluginStates[meta.id]?.enabled === false) continue
    const blocked = pluginPolicyViolation(
      { origin: 'builtin', capabilityScope: meta.capabilityScope, nativeBindings: meta.nativeBindings },
      config.pluginTrustMode,
    )
    if (blocked !== null) continue

    for (const item of meta.trayItems ?? []) {
      const key = `${meta.id}:${item.id}`
      ranked.push({
        view: {
          ...item,
          key,
          pluginId: meta.id,
          pluginName: meta.name,
          visible: (item.defaultVisible ?? true) && !hidden.has(key),
          baselineOrder: item.order ?? 1000,
        },
        pluginOrder: meta.order,
      })
    }
  }

  ranked.sort((a, b) => {
    const ai = orderIndex.get(a.view.key)
    const bi = orderIndex.get(b.view.key)
    if (ai !== undefined || bi !== undefined) {
      if (ai === undefined) return 1
      if (bi === undefined) return -1
      return ai - bi
    }
    return (
      a.view.baselineOrder - b.view.baselineOrder ||
      a.pluginOrder - b.pluginOrder ||
      a.view.id.localeCompare(b.view.id) ||
      a.view.key.localeCompare(b.view.key)
    )
  })

  return ranked.map((entry) => entry.view)
}

/** 只保留 visible 的插件托盘项，顺序与 getEnabledPluginTrayItems 一致。 */
export function getVisiblePluginTrayItems(config: AppConfig): TrayMenuItemView[] {
  return getEnabledPluginTrayItems(config).filter((item) => item.visible)
}

/** 可见插件项前 4 条为 top，其余为 more（≤4 时 more 为空）。 */
export function splitTrayOverflow(items: TrayMenuItemView[]): { top: TrayMenuItemView[]; more: TrayMenuItemView[] } {
  return {
    top: items.slice(0, TRAY_PLUGIN_ITEM_LIMIT),
    more: items.slice(TRAY_PLUGIN_ITEM_LIMIT),
  }
}
