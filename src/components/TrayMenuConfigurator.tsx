/**
 * Phase 1.8 — 托盘菜单配置器。
 *
 * 左侧是暖炭色托盘菜单实时预览（核心区 / 插件动态区 / 系统区 三段式），
 * 右侧是已启用插件的 trayItems 显隐与排序配置，写入 AppConfig.trayMenu。
 * 显隐只改 trayMenu.hidden；排序写完整 key 数组（含隐藏项），保证增删插件后仍稳定。
 */
import { useState } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  ClipboardList,
  Eye,
  EyeOff,
  Globe2,
  GripVertical,
  LogOut,
  Monitor,
  RotateCcw,
  Settings as SettingsIcon,
  Sparkles,
  ToggleRight,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { SpikeMark } from './AppShell'
import { Badge, Button, Card, SectionHeading, Switch, cn } from './ui'
import { useApp } from '../lib/app-context'
import {
  CORE_TRAY_ITEMS,
  SYSTEM_TRAY_ITEMS,
  TRAY_MORE_LABEL,
  TRAY_PLUGIN_ITEM_LIMIT,
  getEnabledPluginTrayItems,
  getVisiblePluginTrayItems,
  splitTrayOverflow,
  trayKeySlug,
  type TrayMenuItemView,
} from '../lib/tray-menu'

const CAMPUS_STATUS_KEY = 'useful.campus-auth:campus-status'

const TRAY_ROW_CLASS =
  'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left text-[13px] text-on-dark transition-colors hover:bg-surface-dark-elevated'

const KIND_LABEL: Record<TrayMenuItemView['kind'], string> = {
  status: '状态',
  toggle: '开关',
  action: '动作',
}

const KIND_ICON: Record<TrayMenuItemView['kind'], LucideIcon> = {
  status: Activity,
  toggle: ToggleRight,
  action: Zap,
}

const KIND_TONE: Record<TrayMenuItemView['kind'], 'teal' | 'amber' | 'outline'> = {
  status: 'teal',
  toggle: 'amber',
  action: 'outline',
}

const CORE_ICON: Record<(typeof CORE_TRAY_ITEMS)[number]['id'], LucideIcon> = {
  'show-window': Monitor,
  'system-proxy': Globe2,
  'release-memory': Sparkles,
  'open-clipboard': ClipboardList,
}

const SYSTEM_ICON: Record<(typeof SYSTEM_TRAY_ITEMS)[number]['id'], LucideIcon> = {
  'global-settings': SettingsIcon,
  'safe-exit': LogOut,
}

function PreviewGroupLabel({ children }: { children: string }) {
  return (
    <div className="px-2 pb-0.5 pt-2 text-[10.5px] font-medium tracking-[0.12em] text-on-dark-soft">{children}</div>
  )
}

function PluginPreviewRow({ item, onActivate }: { item: TrayMenuItemView; onActivate: (item: TrayMenuItemView) => void }) {
  const KindIcon = KIND_ICON[item.kind]
  const slug = trayKeySlug(item.key)
  const isCampusStatus = item.key === CAMPUS_STATUS_KEY

  return (
    <div data-testid={`tray-preview-item-${slug}`} data-tray-key={item.key} data-tray-kind={item.kind}>
      <button
        type="button"
        data-testid={isCampusStatus ? 'tray-preview-campus' : undefined}
        className={TRAY_ROW_CLASS}
        onClick={() => onActivate(item)}
      >
        <KindIcon className="h-4 w-4 shrink-0 text-on-dark-soft" strokeWidth={1.8} />
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.kind === 'toggle' && (
          <span
            aria-hidden
            className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border border-on-dark-soft text-[9px] leading-none text-accent-teal"
          >
            ✓
          </span>
        )}
        <span className="shrink-0 text-[11px] text-on-dark-soft">{KIND_LABEL[item.kind]}</span>
      </button>
    </div>
  )
}

export function TrayMenuConfigurator({ className }: { className?: string }) {
  const { config, updateConfig, toast } = useApp()
  const [previewOpen, setPreviewOpen] = useState(true)
  const [moreOpen, setMoreOpen] = useState(false)

  const enabledItems = getEnabledPluginTrayItems(config)
  const visibleItems = getVisiblePluginTrayItems(config)
  const { top, more } = splitTrayOverflow(visibleItems)
  const visibleCount = visibleItems.length
  const moreExpanded = moreOpen && more.length > 0

  const onPreviewItem = (item: TrayMenuItemView) => {
    if (item.kind === 'status') toast(`「${item.label}」：已认证 · 心跳正常（托盘预览）`, 'info')
    else if (item.kind === 'toggle') toast(`「${item.label}」：已切换（托盘预览）`, 'info')
    else toast(`已执行「${item.label}」（托盘预览）`, 'info')
  }

  const setItemVisible = (item: TrayMenuItemView, nextVisible: boolean) => {
    updateConfig((prev) => ({
      ...prev,
      trayMenu: {
        ...prev.trayMenu,
        hidden: nextVisible
          ? prev.trayMenu.hidden.filter((key) => key !== item.key)
          : prev.trayMenu.hidden.includes(item.key)
            ? prev.trayMenu.hidden
            : [...prev.trayMenu.hidden, item.key],
      },
    }))
    toast(nextVisible ? `已显示「${item.label}」` : `已隐藏「${item.label}」`, 'success')
  }

  const moveItem = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= enabledItems.length) return
    const nextOrder = enabledItems.map((item) => item.key)
    const moving = nextOrder[index]
    nextOrder[index] = nextOrder[target]
    nextOrder[target] = moving
    updateConfig((prev) => ({ ...prev, trayMenu: { ...prev.trayMenu, order: nextOrder } }))
    toast(`已${direction < 0 ? '上移' : '下移'}「${enabledItems[index].label}」`, 'success')
  }

  const resetTrayMenu = () => {
    updateConfig((prev) => ({ ...prev, trayMenu: { hidden: [], order: [] } }))
    setMoreOpen(false)
    setPreviewOpen(true)
    toast('托盘菜单已恢复默认配置', 'success')
  }

  return (
    <section className={cn('col-span-12', className)} data-testid="tray-menu-configurator">
      <SectionHeading
        title="托盘菜单配置器"
        description="三段式：顶部核心区 / 中部插件动态区（>4 自动折叠）/ 底部系统区。核心项固定，插件项可显隐、可排序。"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="coral">v1.4 · trayItems</Badge>
            <Button
              variant="secondary"
              size="sm"
              data-testid="tray-preview-toggle"
              aria-expanded={previewOpen}
              aria-controls="tray-menu-preview"
              onClick={() => setPreviewOpen((value) => !value)}
            >
              {previewOpen ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {previewOpen ? '收起托盘预览' : '预览托盘菜单'}
            </Button>
          </div>
        }
      />

      <Card className="p-0">
        <div className="grid grid-cols-1 gap-5 p-5 lg:grid-cols-[390px_minmax(0,1fr)]">
          {/* ---- left: warm-charcoal tray preview ---- */}
          <div className="min-w-0">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="type-caption-upper text-muted">实时预览</span>
              <span className="text-[11.5px] text-muted-soft">右键托盘图标时弹出</span>
            </div>

            {previewOpen ? (
              <div
                id="tray-menu-preview"
                data-testid="tray-menu-preview"
                className="w-full rounded-xl border border-white/10 bg-surface-dark p-3 text-on-dark shadow-xl"
              >
                <div className="flex items-center gap-2 px-2 pb-2">
                  <SpikeMark className="h-4 w-4 text-on-dark" />
                  <span className="text-[13px] font-medium text-on-dark">Useful Tool</span>
                  <span className="ml-auto text-[11px] text-on-dark-soft">v0.1.0</span>
                </div>
                <div className="h-px bg-white/10" />

                <PreviewGroupLabel>核心区 · CORE</PreviewGroupLabel>
                <div className="flex flex-col gap-0.5">
                  {CORE_TRAY_ITEMS.map((item) => {
                    const Icon = CORE_ICON[item.id]
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`tray-preview-core-${item.id}`}
                        className={TRAY_ROW_CLASS}
                        onClick={() => toast(`「${item.label}」（托盘预览）`, 'info')}
                      >
                        <Icon className="h-4 w-4 shrink-0 text-on-dark-soft" strokeWidth={1.8} />
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        {item.id === 'system-proxy' && <span className="text-[12px] text-accent-teal">已开启</span>}
                        {item.id === 'release-memory' && <span className="text-[12px] text-on-dark-soft">2.4 GB</span>}
                      </button>
                    )
                  })}
                </div>

                <div className="my-1 h-px bg-white/10" />
                <PreviewGroupLabel>插件动态区 · PLUGINS</PreviewGroupLabel>
                <div className="flex flex-col gap-0.5">
                  {top.length === 0 ? (
                    <p data-testid="tray-preview-empty" className="px-2 py-1.5 text-[12px] text-on-dark-soft">
                      暂无已启用的插件托盘项
                    </p>
                  ) : (
                    top.map((item) => <PluginPreviewRow key={item.key} item={item} onActivate={onPreviewItem} />)
                  )}
                  {more.length > 0 && (
                    <button
                      type="button"
                      data-testid="tray-preview-more"
                      aria-expanded={moreExpanded}
                      aria-controls="tray-preview-more-list"
                      className={cn(TRAY_ROW_CLASS, 'text-on-dark-soft')}
                      onClick={() => setMoreOpen((value) => !value)}
                    >
                      <GripVertical className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                      <span className="min-w-0 flex-1 truncate">{TRAY_MORE_LABEL}</span>
                      <span aria-hidden className="text-[12px]">
                        ▸
                      </span>
                      <span className="text-[11px] text-on-dark-soft">{more.length}</span>
                      <ChevronRight
                        className={cn('h-4 w-4 transition-transform', moreExpanded && 'rotate-90')}
                        strokeWidth={1.8}
                      />
                    </button>
                  )}
                  {moreExpanded && (
                    <div
                      id="tray-preview-more-list"
                      data-testid="tray-preview-more-list"
                      className="flex flex-col gap-0.5 rounded-md bg-surface-dark-soft py-0.5"
                    >
                      {more.map((item) => (
                        <PluginPreviewRow key={item.key} item={item} onActivate={onPreviewItem} />
                      ))}
                    </div>
                  )}
                </div>

                <div className="my-1 h-px bg-white/10" />
                <PreviewGroupLabel>系统区 · SYSTEM</PreviewGroupLabel>
                <div className="flex flex-col gap-0.5">
                  {SYSTEM_TRAY_ITEMS.map((item) => {
                    const Icon = SYSTEM_ICON[item.id]
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`tray-preview-system-${item.id}`}
                        className={cn(TRAY_ROW_CLASS, item.id === 'safe-exit' && 'text-error hover:text-error')}
                        onClick={() => toast(`「${item.label}」（托盘预览）`, 'info')}
                      >
                        <Icon className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div className="flex min-h-[300px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-hairline bg-surface-soft px-4 text-center">
                <EyeOff className="h-5 w-5 text-muted-soft" strokeWidth={1.6} />
                <p className="text-[13px] text-muted">托盘菜单预览已隐藏</p>
                <p className="text-[12px] text-muted-soft">点击右上角「预览托盘菜单」重新显示。</p>
              </div>
            )}

            <div className="mt-2.5 flex items-center justify-between gap-2 text-[11.5px] text-muted-soft">
              <span data-testid="tray-preview-count" data-visible-count={visibleCount}>
                可见插件项 {visibleCount} / {enabledItems.length}
              </span>
              <span>
                前 {TRAY_PLUGIN_ITEM_LIMIT} 条置顶 · 更多 {more.length}
              </span>
            </div>
          </div>

          {/* ---- right: core fixed + plugin trayItems configurator ---- */}
          <div className="min-w-0">
            <div className="rounded-lg border border-hairline-soft bg-surface-soft p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="type-title-sm text-ink">核心常驻项</h3>
                <Badge tone="neutral">只读</Badge>
                <span className="ml-auto text-[11.5px] text-muted-soft">不占插件名额</span>
              </div>
              <p className="mt-0.5 text-[12px] leading-[1.55] text-muted">始终保留 · 不占插件名额 · 0 插件也完整</p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                {CORE_TRAY_ITEMS.map((item) => {
                  const Icon = CORE_ICON[item.id]
                  return (
                    <div
                      key={item.id}
                      data-testid={`tray-config-core-${item.id}`}
                      className="flex items-center gap-2 rounded-md border border-hairline-soft bg-canvas px-3 py-2 text-[12.5px] text-body"
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0 text-muted" strokeWidth={1.8} />
                      <span className="min-w-0 truncate text-ink">{item.label}</span>
                      <span className="ml-auto shrink-0 text-[11px] text-muted-soft">固定</span>
                    </div>
                  )
                })}
              </div>
              <p className="mt-2 text-[11.5px] text-muted-soft">
                底部系统区固定 {SYSTEM_TRAY_ITEMS.length} 项：{SYSTEM_TRAY_ITEMS.map((item) => item.label).join(' / ')}
              </p>
            </div>

            <div className="mt-4">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="type-title-sm text-ink">已启用插件托盘项</h3>
                  <p className="mt-0.5 text-[12px] leading-[1.55] text-muted">
                    来自已启用插件的 trayItems；取消勾选只隐藏，不删除声明。
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span data-testid="tray-config-count" className="text-[12px] text-muted">
                    已显示 {visibleCount} / {enabledItems.length}
                  </span>
                  <Button variant="secondary" size="sm" data-testid="tray-config-reset" onClick={resetTrayMenu}>
                    <RotateCcw className="h-3.5 w-3.5" />
                    恢复默认
                  </Button>
                </div>
              </div>

              {enabledItems.length === 0 ? (
                <div
                  data-testid="tray-config-empty"
                  className="mt-3 rounded-lg border border-dashed border-hairline bg-surface-soft px-4 py-6 text-center"
                >
                  <p className="text-[13px] text-muted">暂无已启用的插件托盘项</p>
                  <p className="mt-1 text-[12px] text-muted-soft">
                    在「插件中心」启用声明了 trayItems 的插件后，可在这里配置显隐与排序。
                  </p>
                </div>
              ) : (
                <div className="mt-3 flex flex-col gap-1.5" data-testid="tray-config-list">
                  {enabledItems.map((item, index) => {
                    const slug = trayKeySlug(item.key)
                    return (
                      <div
                        key={item.key}
                        data-testid={`tray-config-item-${slug}`}
                        data-tray-key={item.key}
                        className={cn(
                          'flex items-center gap-2.5 rounded-lg border border-hairline-soft px-2.5 py-2 transition-colors',
                          item.visible ? 'bg-canvas' : 'bg-surface-soft opacity-70',
                        )}
                      >
                        <GripVertical className="h-4 w-4 shrink-0 text-muted-soft" strokeWidth={1.8} aria-hidden />
                        <span data-testid={`tray-config-toggle-${slug}`} className="inline-flex shrink-0">
                          <Switch
                            checked={item.visible}
                            onChange={(nextVisible) => setItemVisible(item, nextVisible)}
                            label={`显示「${item.label}」`}
                          />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13px] font-medium text-ink">{item.label}</span>
                            <Badge tone={KIND_TONE[item.kind]}>{KIND_LABEL[item.kind]}</Badge>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-soft">
                            <span>{item.pluginName}</span>
                            <span aria-hidden>·</span>
                            <span className="font-mono">{item.key}</span>
                            {item.actionId && (
                              <>
                                <span aria-hidden>·</span>
                                <span className="font-mono">actionId: {item.actionId}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            data-testid={`tray-config-up-${slug}`}
                            aria-label={`上移「${item.label}」`}
                            title="上移"
                            disabled={index === 0}
                            onClick={() => moveItem(index, -1)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-hairline-soft bg-canvas text-muted transition-colors hover:bg-surface-soft hover:text-ink disabled:pointer-events-none disabled:opacity-30"
                          >
                            <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.8} />
                          </button>
                          <button
                            type="button"
                            data-testid={`tray-config-down-${slug}`}
                            aria-label={`下移「${item.label}」`}
                            title="下移"
                            disabled={index === enabledItems.length - 1}
                            onClick={() => moveItem(index, 1)}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-hairline-soft bg-canvas text-muted transition-colors hover:bg-surface-soft hover:text-ink disabled:pointer-events-none disabled:opacity-30"
                          >
                            <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.8} />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        <div
          data-testid="tray-config-note"
          className="border-t border-hairline-soft px-5 py-3 text-[12px] leading-[1.6] text-muted"
        >
          <span className="font-medium text-ink">超过 4 条时</span>前 4 条置顶、其余自动收进「更多插件操作」；配置持久化{' '}
          <span className="font-mono text-ink">AppConfig.trayMenu</span> 并每次改动同步重建托盘。
        </div>
      </Card>
    </section>
  )
}
