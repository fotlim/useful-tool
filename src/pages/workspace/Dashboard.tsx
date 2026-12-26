import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { LayoutGrid, Palette, Pencil, Plus, RotateCcw, Sparkles } from 'lucide-react'
import { useApp } from '../../lib/app-context'
import {
  DASHBOARD_BACKDROPS,
  DASHBOARD_GAPS,
  DASHBOARD_RADII,
  DEFAULT_DASHBOARD_LAYOUT,
  type DashboardBackdrop,
  type DashboardCardLayout,
  type DashboardCardStyle,
  type DashboardGap,
  type DashboardLayoutConfig,
  type DashboardPreset,
  type DashboardRadius,
  type DashboardWidgetSize,
} from '../../lib/app-config'
import { installUsefulToolWidgetSdk, WIDGET_SURFACE_META } from '../../lib/widget-sdk'
import { Badge, Button, Card, Drawer, PageHeader, SectionHeading, Switch, cn } from '../../components/ui'
import { BentoCanvas, widgetSlug } from '../../components/bento/BentoCanvas'
import { compactLayout, findFreeSpot, sizeToDims } from '../../components/bento/layout'
import {
  CORE_WIDGET_DEFINITIONS,
  getPluginWidgetDefinitions,
  WIDGET_COMPONENTS,
  WIDGET_CONTRACTS,
  dispatchWidgetAction,
  getWidgetDefinition,
  isWidgetAvailable,
  setLocalPluginWidgetDefinitions,
  type WidgetDefinition,
} from '../../components/bento/widget-registry'
import { LocalWidgetView } from '../../components/LocalPluginHost'

const PRESET_META: Record<Exclude<DashboardPreset, 'custom'>, { label: string; description: string }> = {
  classic: { label: '经典平衡', description: '默认 · 暖米 / 暖炭 / 细描边三材质平衡' },
  focus: { label: '极简专注', description: '全细描边 + 精简核心卡，信息更安静' },
  telemetry: { label: '暗色遥测风', description: '高对比暗卡重心 · teal 遥测点缀' },
}

const SURFACE_OPTIONS: Array<{ id: DashboardCardStyle['surfaceOverride']; label: string; hint: string }> = [
  { id: 'auto', label: '自动', hint: '按语义：control 暖米 / telemetry 暖炭 / content 细描边' },
  { id: 'cream', label: '奶油卡片', hint: 'surface-card 暖米实底' },
  { id: 'dark', label: '暖炭黑', hint: 'surface-dark · 同源 1px 描边' },
  { id: 'outline', label: '极简细描边', hint: 'canvas 底 + 1px hairline' },
  { id: 'coral', label: '珊瑚焦点卡', hint: 'callout-card-coral #cc785c + 白字（建议全页最多 1 张）' },
]

const ACCENT_OPTIONS: Array<{ id: DashboardCardStyle['accent']; label: string; color: string }> = [
  { id: 'primary', label: '陶土珊瑚', color: 'var(--ut-primary)' },
  { id: 'teal', label: '青碧', color: 'var(--ut-accent-teal)' },
  { id: 'amber', label: '暖琥珀', color: 'var(--ut-accent-amber)' },
  { id: 'ink', label: '炭墨极简', color: 'var(--c-fg)' },
]

function defaultStyle(): DashboardCardStyle {
  return { surfaceOverride: 'auto', accent: 'primary', compactHeader: false, hideSubtitle: false }
}

function applyPresetToLayout(name: Exclude<DashboardPreset, 'custom'>): DashboardLayoutConfig {
  const base = structuredClone(DEFAULT_DASHBOARD_LAYOUT)
  if (name === 'classic') return base
  if (name === 'focus') {
    return {
      ...base,
      backdrop: 'plain',
      gap: 'compact',
      radius: 'md',
      preset: 'focus',
      cards: base.cards.map((card) =>
        card.visible
          ? { ...card, style: { ...card.style, surfaceOverride: 'outline', accent: 'ink', compactHeader: true, hideSubtitle: true } }
          : card,
      ),
    }
  }
  return {
    ...base,
    backdrop: 'fine-grid',
    gap: 'normal',
    radius: 'xl',
    preset: 'telemetry',
    cards: base.cards.map((card) =>
      card.visible
        ? { ...card, style: { ...card.style, surfaceOverride: 'dark', accent: 'teal', compactHeader: false, hideSubtitle: false } }
        : card,
    ),
  }
}

function withUsableCards(layout: DashboardLayoutConfig, config: ReturnType<typeof useApp>['config']): DashboardCardLayout[] {
  let removed = false
  const cleaned = layout.cards.map((card) => {
    if (card.visible && !isWidgetAvailable(card.key, config)) {
      removed = true
      return { ...card, visible: false }
    }
    return card
  })
  return removed ? compactLayout(cleaned) : layout.cards
}

/**
 * Measure the app's scrollable <main> container instead of the window so the Bento
 * render layer maps columns to the space it actually gets (sidebar + zoom aware).
 */
function useMainContainerWidth(revision?: number): number {
  const [width, setWidth] = useState(() =>
    typeof document === 'undefined' ? 0 : document.getElementById('ut-main')?.clientWidth ?? window.innerWidth,
  )
  useLayoutEffect(() => {
    const main = document.getElementById('ut-main')
    if (!main) return
    const measure = () => setWidth(main.clientWidth)
    measure()
    const frame = requestAnimationFrame(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(main)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [revision])
  return width
}

/** Phase 1.7 — the single 4-column magnetic Bento workbench. */
export function Dashboard() {
  const { greeting, toast, navigate, config, updateConfig, pluginViews } = useApp()
  const [editing, setEditing] = useState(false)
  const [beautyOpen, setBeautyOpen] = useState(false)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [styleKey, setStyleKey] = useState<string | null>(null)
  const [, setDefinitionsRevision] = useState(0)
  const mainWidth = useMainContainerWidth(config.zoomPercent)

  useEffect(() => installUsefulToolWidgetSdk(), [])
  useEffect(() => {
    setLocalPluginWidgetDefinitions(pluginViews)
    setDefinitionsRevision((value) => value + 1)
    const localDefinitions = getPluginWidgetDefinitions().filter((definition) => definition.kind === 'local')
    updateConfig((prev) => {
      const known = new Set(prev.dashboardLayout.cards.map((card) => card.key))
      const missing = localDefinitions.filter((definition) => !known.has(definition.key))
      if (missing.length === 0) return prev
      return {
        ...prev,
        dashboardLayout: {
          ...prev.dashboardLayout,
          cards: [
            ...prev.dashboardLayout.cards,
            ...missing.map((definition) => {
              const dims = sizeToDims(definition.defaultSize)
              return {
                key: definition.key,
                x: 0,
                y: 0,
                w: dims.w,
                h: dims.h,
                visible: false,
                style: defaultStyle(),
              }
            }),
          ],
        },
      }
    })
  }, [pluginViews, updateConfig])
  useEffect(() => {
    for (const card of config.dashboardLayout.cards) {
      const contract = WIDGET_CONTRACTS[card.key]
      if (!contract) continue
      contract.onResize?.(`${card.w}x${card.h}` as DashboardWidgetSize)
      contract.onVisibilityChange?.(card.visible && isWidgetAvailable(card.key, config))
    }
  }, [config])
  const layout = config.dashboardLayout
  // Render-layer only: map the <main> container width to 4 / 2 / 1 columns.
  // The persisted 4-column x/y/w/h are never touched by this derived display.
  const displayCols = mainWidth >= 960 ? 4 : mainWidth >= 560 ? 2 : 1
  const usableCards = useMemo(() => withUsableCards(layout, config), [layout, config])
  const visibleCards = useMemo(() => usableCards.filter((card) => card.visible), [usableCards])
  const enabledPluginCount = useMemo(
    () => new Set(getPluginWidgetDefinitions().filter((def) => isWidgetAvailable(def.key, config)).map((def) => def.pluginId)).size,
    [config, pluginViews],
  )
  const totalPluginCount = useMemo(() => new Set(getPluginWidgetDefinitions().map((def) => def.pluginId)).size, [pluginViews])

  const setCards = useCallback(
    (next: DashboardCardLayout[], preset: DashboardPreset = 'custom') => {
      updateConfig((prev) => ({ ...prev, dashboardLayout: { ...prev.dashboardLayout, cards: next, preset } }))
    },
    [updateConfig],
  )
  const updateLayout = useCallback(
    (patch: Partial<DashboardLayoutConfig>) => {
      updateConfig((prev) => ({ ...prev, dashboardLayout: { ...prev.dashboardLayout, ...patch } }))
    },
    [updateConfig],
  )
  const handleLayoutChange = useCallback((next: DashboardCardLayout[]) => setCards(next), [setCards])

  const updateCardStyle = useCallback(
    (key: string, patch: Partial<DashboardCardStyle>) => {
      updateConfig((prev) => ({
        ...prev,
        dashboardLayout: {
          ...prev.dashboardLayout,
          preset: 'custom',
          cards: prev.dashboardLayout.cards.map((card) =>
            card.key === key ? { ...card, style: { ...card.style, ...patch } } : card,
          ),
        },
      }))
    },
    [updateConfig],
  )

  const resetCardStyle = (key: string) => {
    const fallback = DEFAULT_DASHBOARD_LAYOUT.cards.find((card) => card.key === key)
    updateCardStyle(key, fallback ? fallback.style : defaultStyle())
    toast('已恢复此卡默认样式', 'success')
  }

  const applyPreset = (name: Exclude<DashboardPreset, 'custom'>) => {
    updateConfig((prev) => ({ ...prev, dashboardLayout: applyPresetToLayout(name) }))
    toast(`已应用版面预设：${PRESET_META[name].label}`, 'success')
  }
  const resetLayout = () => {
    updateConfig((prev) => ({ ...prev, dashboardLayout: structuredClone(DEFAULT_DASHBOARD_LAYOUT) }))
    toast('已恢复默认布局', 'success')
  }

  const handleWidgetAction = useCallback(
    (key: string, actionId: string, payload?: unknown) => {
      try {
        const result = dispatchWidgetAction(key, actionId, payload)
        if (result instanceof Promise) result.catch((error) => toast(String(error), 'error'))
        return result
      } catch (error) {
        toast(`未授权的卡片动作：${String(error)}`, 'error')
        return undefined
      }
    },
    [toast],
  )

  const setWidgetVisible = (key: string, visible: boolean) => {
    const card = layout.cards.find((c) => c.key === key)
    const def = getWidgetDefinition(key)
    if (!card || !def) return
    if (visible) {
      const dims = sizeToDims(def.defaultSize)
      const spot = findFreeSpot(usableCards, dims.w, dims.h)
      setCards(layout.cards.map((c) => (c.key === key ? { ...c, visible: true, x: spot.x, y: spot.y, w: dims.w, h: dims.h } : c)))
      toast(`已添加「${def.title}」到画布`, 'success')
    } else {
      setCards(layout.cards.map((c) => (c.key === key ? { ...c, visible: false } : c)))
      toast(`已移出「${def.title}」，仍可在卡片库重新添加`, 'info')
    }
  }

  const styleCard = styleKey ? layout.cards.find((card) => card.key === styleKey) : undefined
  const styleDef = styleKey ? getWidgetDefinition(styleKey) : undefined

  const getWidgetInfo = (key: string) => {
    const def = getWidgetDefinition(key)
    return def ? { title: def.title, description: def.description, surface: def.surface, supportedSizes: def.supportedSizes } : undefined
  }

  const libraryPluginDefs = getPluginWidgetDefinitions().filter((def) => isWidgetAvailable(def.key, config))

  return (
    <>
      <div data-testid="dashboard-root">
        <PageHeader
          eyebrow="工作台 · BENTO WORKSPACE"
          title={greeting.trim() || '你好，欢迎回来。'}
          description="4 列磁吸 Bento 工作台：拖拽定位、右下角缩放与 DESIGN.md 同源美化，把常用工具排成自己的秩序。"
          actions={
            <Button
              variant={editing ? 'primary' : 'secondary'}
              data-testid="bento-edit-toggle"
              onClick={() => setEditing((value) => !value)}
            >
              {editing ? <Sparkles className="h-4 w-4" /> : <Pencil className="h-4 w-4" />}
              {editing ? '完成编辑' : '编辑工作台'}
            </Button>
          }
        />

        {editing && (
          <div
            data-testid="bento-edit-bar"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-surface-soft px-4 py-3"
          >
            <div className="min-w-0 text-[13px] text-body">
              <span className="font-medium text-ink">编辑态</span>：按住卡片顶栏拖动 · 右下角拖拽改尺寸 · ✎ 卡片外观 · 方向微调按钮支持键盘/自动化
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" data-testid="bento-add-button" onClick={() => setLibraryOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> 添加卡片
              </Button>
              <Button variant="secondary" size="sm" data-testid="bento-beauty-button" onClick={() => setBeautyOpen(true)}>
                <Palette className="h-3.5 w-3.5" /> 画布美化
              </Button>
              <Button
                variant="secondary"
                size="sm"
                data-testid="bento-compact-button"
                onClick={() => {
                  setCards(compactLayout(usableCards))
                  toast('已一键整理紧凑', 'success')
                }}
              >
                <LayoutGrid className="h-3.5 w-3.5" /> 一键整理紧凑
              </Button>
              <Button variant="secondary" size="sm" data-testid="bento-reset-layout" onClick={resetLayout}>
                <RotateCcw className="h-3.5 w-3.5" /> 恢复默认布局
              </Button>
            </div>
          </div>
        )}

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-muted">
          <span data-testid="bento-summary">
            {displayCols} 列磁吸画布 · {visibleCards.length} 张卡片上墙 · 已启用 {enabledPluginCount} / {totalPluginCount} 个插件
          </span>
          <span className="flex items-center gap-2 text-muted-soft">
            <span className="h-1.5 w-1.5 rounded-full bg-accent-teal" />
            单格 168px ·{' '}
            {displayCols === 4 ? '标准 4 列' : displayCols === 2 ? '紧凑 2 列展示（底层 4 列坐标保留）' : '单列展示（底层 4 列坐标保留）'}
          </span>
        </div>

        {enabledPluginCount === 0 && (
          <div data-testid="bento-zero-plugin-note" className="mb-3 rounded-md border border-hairline bg-surface-soft px-3 py-2 text-[12px] text-muted">
            所有 11 个预装插件均已禁用：已自动进入 0 插件极简模式，核心卡片已紧凑重排，无报错、无残缺。
          </div>
        )}

        <BentoCanvas
          cards={usableCards}
          displayCols={displayCols}
          editing={editing}
          backdrop={layout.backdrop}
          gap={layout.gap}
          radius={layout.radius}
          getWidgetInfo={getWidgetInfo}
          onLayoutChange={handleLayoutChange}
          onEditStyle={setStyleKey}
          onRemove={(key) => setWidgetVisible(key, false)}
          renderCard={(card, ctx) => {
            const def = getWidgetDefinition(card.key)
            if (def?.kind === 'local' && def.pluginId && def.widgetId) {
              return (
                <LocalWidgetView
                  pluginId={def.pluginId}
                  widgetId={def.widgetId}
                  size={`${card.w}x${card.h}` as DashboardWidgetSize}
                  visible={card.visible && isWidgetAvailable(card.key, config)}
                  onAction={(actionId) => {
                    if (!def.actions.includes(actionId)) return
                    toast(`壁纸卡片动作：${actionId}`, 'info')
                  }}
                />
              )
            }
            const Comp = WIDGET_COMPONENTS[card.key]
            if (!def || !Comp) {
              return (
                <div className="flex h-full items-center justify-center p-4 text-center text-[12px] text-muted">
                  未注册的卡片：{card.key}
                </div>
              )
            }
            return (
              <Comp
                card={card}
                definition={def}
                width={ctx.displayWidth}
                height={ctx.displayHeight}
                editing={ctx.editing}
                onAction={(actionId, payload) => handleWidgetAction(card.key, actionId, payload)}
                onNavigate={() => navigate(def.route)}
              />
            )
          }}
        />

        {editing && displayCols < 4 && (
          <div className="mt-3 rounded-md border border-hairline bg-surface-soft px-3 py-2 text-[12px] text-muted">
            当前为窄容器下的 {displayCols} 列展示视图，布局编辑已暂停；底层 4 列坐标未丢失，容器宽度恢复后可继续拖拽。
          </div>
        )}
      </div>

      <Drawer
        open={beautyOpen}
        onClose={() => setBeautyOpen(false)}
        title="画布美化"
        subtitle="所有选项均从 DESIGN.md Token 派生 · 仅改变材质 / 间距 / 底纹，不引入新色相"
        width={460}
        testId="bento-beauty-drawer"
        footer={<Button variant="secondary" onClick={() => setBeautyOpen(false)}>完成</Button>}
      >
        <div className="space-y-5">
          <section>
            <SectionHeading title="画布底纹" description="backdrop · 极淡暖灰，纸面手账感" />
            <div className="grid grid-cols-3 gap-2">
              {DASHBOARD_BACKDROPS.map((value) => {
                const labels: Record<DashboardBackdrop, string> = { plain: '纯暖画布', 'dot-grid': '点阵纸', 'fine-grid': '细网格参考' }
                return (
                  <button
                    key={value}
                    type="button"
                    data-testid={`bento-backdrop-${value}`}
                    aria-pressed={layout.backdrop === value}
                    onClick={() => updateLayout({ backdrop: value, preset: 'custom' })}
                    className={cn(
                      'rounded-md border px-3 py-2.5 text-left text-[13px] transition-colors',
                      layout.backdrop === value ? 'border-primary bg-surface-soft text-ink' : 'border-hairline bg-canvas text-body hover:bg-surface-soft',
                    )}
                  >
                    <span className={cn('mb-1 block h-7 rounded-sm border border-hairline-soft', value === 'plain' && 'bg-canvas', value === 'dot-grid' && 'bento-backdrop-dot bg-canvas', value === 'fine-grid' && 'bento-backdrop-grid bg-canvas')} />
                    {labels[value]}
                  </button>
                )
              })}
            </div>
          </section>
          <section>
            <SectionHeading title="卡片间距" description="gap · compact 12px / normal 16px / relaxed 20px" />
            <div className="grid grid-cols-3 gap-2">
              {DASHBOARD_GAPS.map((value) => {
                const labels: Record<DashboardGap, string> = { compact: '紧凑 12px', normal: '标准 16px', relaxed: '宽松 20px' }
                return (
                  <button key={value} type="button" data-testid={`bento-gap-${value}`} aria-pressed={layout.gap === value} onClick={() => updateLayout({ gap: value, preset: 'custom' })} className={cn('rounded-md border px-3 py-2 text-[13px]', layout.gap === value ? 'border-primary bg-surface-soft text-ink' : 'border-hairline bg-canvas text-body hover:bg-surface-soft')}>
                    {labels[value]}
                  </button>
                )
              })}
            </div>
          </section>
          <section>
            <SectionHeading title="卡片圆角" description="radius · md 8px / lg 12px / xl 16px" />
            <div className="grid grid-cols-3 gap-2">
              {DASHBOARD_RADII.map((value) => {
                const labels: Record<DashboardRadius, string> = { md: '利落 8px', lg: '标准 12px', xl: '柔和 16px' }
                return (
                  <button key={value} type="button" data-testid={`bento-radius-${value}`} aria-pressed={layout.radius === value} onClick={() => updateLayout({ radius: value, preset: 'custom' })} className={cn('rounded-md border px-3 py-2 text-[13px]', layout.radius === value ? 'border-primary bg-surface-soft text-ink' : 'border-hairline bg-canvas text-body hover:bg-surface-soft')}>
                    {labels[value]}
                  </button>
                )
              })}
            </div>
          </section>
          <section>
            <SectionHeading title="一键版面预设" description="三套精选模板 · 可随时恢复默认布局" />
            <div className="flex flex-col gap-2">
              {(Object.keys(PRESET_META) as Array<Exclude<DashboardPreset, 'custom'>>).map((name) => (
                <button key={name} type="button" data-testid={`bento-preset-${name}`} aria-pressed={layout.preset === name} onClick={() => applyPreset(name)} className={cn('rounded-md border px-3 py-3 text-left transition-colors', layout.preset === name ? 'border-primary bg-surface-soft' : 'border-hairline bg-canvas hover:bg-surface-soft')}>
                  <span className="flex items-center justify-between text-[14px] font-medium text-ink">
                    {PRESET_META[name].label}
                    {layout.preset === name && <Badge tone="teal">当前</Badge>}
                  </span>
                  <span className="mt-0.5 block text-[12px] text-muted">{PRESET_META[name].description}</span>
                </button>
              ))}
            </div>
          </section>
          <Button variant="secondary" size="sm" data-testid="bento-preset-reset" onClick={resetLayout}>
            <RotateCcw className="h-3.5 w-3.5" /> 恢复默认布局
          </Button>
        </div>
      </Drawer>

      <Drawer
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        title="卡片库"
        subtitle="核心自带与已启用插件 · 点击添加到画布空位或移出"
        width={530}
        testId="bento-library-drawer"
        footer={<Button variant="secondary" onClick={() => setLibraryOpen(false)}>完成</Button>}
      >
        <div className="space-y-6">
          <WidgetLibraryGroup title="核心自带" defs={CORE_WIDGET_DEFINITIONS} cards={layout.cards} onToggle={setWidgetVisible} />
          {libraryPluginDefs.length > 0 ? (
            <WidgetLibraryGroup title="已启用插件" defs={libraryPluginDefs} cards={layout.cards} onToggle={setWidgetVisible} />
          ) : (
            <Card tone="soft" className="px-4 py-5 text-[13px] text-muted">所有 11 个插件均已禁用或被策略拦截；核心卡片仍可独立工作。</Card>
          )}
        </div>
      </Drawer>

      <Drawer
        open={Boolean(styleKey && styleDef && styleCard)}
        onClose={() => setStyleKey(null)}
        title={styleDef ? `${styleDef.title} · 卡片外观` : '卡片外观'}
        subtitle="单卡样式只写入 AppConfig.dashboardLayout，不改插件本身"
        width={440}
        testId="card-style-overlay"
        footer={<Button variant="secondary" onClick={() => setStyleKey(null)}>完成</Button>}
      >
        {styleCard && styleDef && (
          <div data-testid="card-style-panel" className="space-y-5">
            <section>
              <SectionHeading title="卡片材质" description="surfaceOverride · auto 按功能语义自动映射" />
              <div className="flex flex-col gap-1.5">
                {SURFACE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={styleCard.style.surfaceOverride === option.id}
                    data-testid={`card-surface-${option.id}`}
                    onClick={() => updateCardStyle(styleCard.key, { surfaceOverride: option.id })}
                    className={cn(
                      'flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-left transition-colors',
                      styleCard.style.surfaceOverride === option.id ? 'border-primary bg-surface-soft' : 'border-hairline bg-canvas hover:bg-surface-soft',
                    )}
                  >
                    <span>
                      <span className="block text-[13px] font-medium text-ink">{option.label}</span>
                      <span className="block text-[12px] text-muted">{option.hint}</span>
                    </span>
                    {styleCard.style.surfaceOverride === option.id && <Badge tone="teal">已选</Badge>}
                  </button>
                ))}
              </div>
            </section>
            <section>
              <SectionHeading title="点缀色" description="accent · 仅 DESIGN.md 原生四色" />
              <div className="grid grid-cols-4 gap-2">
                {ACCENT_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={styleCard.style.accent === option.id}
                    data-testid={`card-accent-${option.id}`}
                    onClick={() => updateCardStyle(styleCard.key, { accent: option.id })}
                    className={cn('flex flex-col items-center gap-1.5 rounded-md border px-2 py-2.5 text-[12px]', styleCard.style.accent === option.id ? 'border-primary bg-surface-soft text-ink' : 'border-hairline bg-canvas text-muted hover:bg-surface-soft')}
                  >
                    <span className="h-4 w-4 rounded-full" style={{ backgroundColor: option.color }} />
                    {option.label}
                  </button>
                ))}
              </div>
            </section>
            <section className="space-y-3">
              <SectionHeading title="精简信息" description="卡面更安静的可选项" />
              <div className="flex items-center justify-between gap-3">
                <div><div className="text-[13px] text-ink">精简顶栏（compactHeader）</div><div className="text-[12px] text-muted">只保留标题与图标</div></div>
                <span data-testid="card-style-compact-header"><Switch checked={styleCard.style.compactHeader} onChange={(value) => updateCardStyle(styleCard.key, { compactHeader: value })} label="精简顶栏" /></span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <div><div className="text-[13px] text-ink">隐藏副标题（hideSubtitle）</div><div className="text-[12px] text-muted">弱化辅助说明</div></div>
                <span data-testid="card-style-hide-subtitle"><Switch checked={styleCard.style.hideSubtitle} onChange={(value) => updateCardStyle(styleCard.key, { hideSubtitle: value })} label="隐藏副标题" /></span>
              </div>
            </section>
            <div className="rounded-md border border-hairline bg-surface-soft px-3 py-2.5 text-[12px] leading-[1.6] text-muted">
              珊瑚焦点卡是唯一高饱和材质（callout-card-coral #cc785c + #ffffff），建议全页最多设 1 张，保持克制。
            </div>
            <Button variant="secondary" size="sm" data-testid="card-style-reset" onClick={() => resetCardStyle(styleCard.key)}>
              <RotateCcw className="h-3.5 w-3.5" /> 恢复此卡默认样式
            </Button>
          </div>
        )}
      </Drawer>
    </>
  )
}

function WidgetLibraryGroup({
  title,
  defs,
  cards,
  onToggle,
}: {
  title: string
  defs: WidgetDefinition[]
  cards: DashboardCardLayout[]
  onToggle: (key: string, visible: boolean) => void
}) {
  return (
    <section data-testid={`widget-library-group-${title === '核心自带' ? 'core' : 'plugin'}`}>
      <SectionHeading title={title} description={`${defs.length} 张卡片`} />
      <div className="flex flex-col gap-2">
        {defs.map((def) => {
          const card = cards.find((c) => c.key === def.key)
          const isVisible = Boolean(card?.visible)
          const surface = WIDGET_SURFACE_META[def.surface]
          return (
            <div key={def.key} data-testid={`widget-library-item-${widgetSlug(def.key)}`} className="flex items-center gap-3 rounded-md border border-hairline px-3 py-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-surface-card text-ink"><def.icon className="h-4 w-4" strokeWidth={1.7} /></span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[13.5px] font-medium text-ink">{def.title}</span>
                  <Badge tone="outline">{surface.label}材质</Badge>
                  <Badge tone="outline">默认 {def.defaultSize.replace('x', '×')}</Badge>
                  {def.defaultVisible && <Badge tone="teal">默认上墙</Badge>}
                </div>
                <p className="mt-0.5 truncate text-[12px] text-muted">{def.description}</p>
                <p className="mt-0.5 font-mono text-[11px] text-muted-soft">支持 {def.supportedSizes.map((s) => s.replace('x', '×')).join(' / ')}</p>
              </div>
              <Button variant="secondary" size="sm" data-testid={`widget-library-toggle-${widgetSlug(def.key)}`} onClick={() => onToggle(def.key, !isVisible)}>
                {isVisible ? '移出画布' : '添加到画布'}
              </Button>
            </div>
          )
        })}
      </div>
    </section>
  )
}
