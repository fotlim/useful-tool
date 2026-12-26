/**
 * Phase 2D-1 — 外部本地插件 iframe 宿主。
 *
 * 安全边界：
 * - 插件 HTML 只在 `sandbox="allow-scripts allow-forms"` 的 iframe 中运行，
 *   刻意不授予同源权限，因此插件拿不到宿主 window / Tauri internals。
 * - 插件侧的 `window.usefulTool` SDK 完全由注入的 bootstrap 脚本通过 postMessage
 *   实现，宿主对象绝不会直接挂到 iframe 的 window 上。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { useApp, type PluginToastInput } from '../lib/app-context'
import {
  bridge,
  isTauri,
  type PluginDialogOptions,
  type PluginHttpRequest,
  type PluginView,
} from '../lib/bridge'
import { localPluginRoute, type AppRoute } from '../lib/routes'
import { Card } from './ui'
import pluginBaseCss from '../styles/ut-plugin-base.css?raw'

type WidgetSize = '1x1' | '2x1' | '1x2' | '2x2' | '4x1'
type ToastFn = (message: string, kind?: 'success' | 'info' | 'warning' | 'error') => void

/* --------------------------------------------------------------------------
   主题 token：固定读取清单（读不到的名字再用项目真实变量做别名回退）
   -------------------------------------------------------------------------- */

const THEME_TOKEN_NAMES = [
  // 任务要求的语义 token（部分名字是历史别名，需要通过 fallback 映射）
  '--c-bg',
  '--c-canvas',
  '--c-surface-card',
  '--c-surface-soft',
  '--c-surface-cream-strong',
  '--c-surface-dark',
  '--c-surface-dark-elevated',
  '--c-fg',
  '--c-ink',
  '--c-body',
  '--c-muted',
  '--c-muted-soft',
  '--c-primary',
  '--c-on-primary',
  '--c-accent-teal',
  '--c-accent-amber',
  '--c-success',
  '--c-warning',
  '--c-error',
  '--c-hairline',
  '--c-hairline-soft',
  '--ut-font-sans',
  '--ut-font-serif',
  '--ut-font-mono',
  // 项目实际主题变量（插件可直接使用）
  '--c-bg-soft',
  '--c-bg-card',
  '--c-bg-strong',
  '--c-fg-body',
  '--c-fg-strong',
  '--c-on-dark',
  '--c-on-dark-soft',
  '--c-primary-active',
  '--c-primary-disabled',
  '--c-surface-dark-soft',
  '--ut-canvas',
  '--ut-surface-soft',
  '--ut-surface-card',
  '--ut-surface-cream-strong',
  '--ut-surface-dark',
  '--ut-surface-dark-elevated',
  '--ut-surface-dark-soft',
  '--ut-ink',
  '--ut-body',
  '--ut-body-strong',
  '--ut-muted',
  '--ut-muted-soft',
  '--ut-primary',
  '--ut-primary-active',
  '--ut-primary-disabled',
  '--ut-on-primary',
  '--ut-on-dark',
  '--ut-on-dark-soft',
  '--ut-accent-teal',
  '--ut-accent-amber',
  '--ut-success',
  '--ut-warning',
  '--ut-error',
  '--ut-hairline',
  '--ut-hairline-soft',
  '--ut-font-display',
  '--ut-radius-xs',
  '--ut-radius-sm',
  '--ut-radius-md',
  '--ut-radius-lg',
  '--ut-radius-xl',
  '--ut-radius-pill',
  '--ut-shadow-soft',
] as const

const THEME_TOKEN_FALLBACKS: Record<string, string[]> = {
  '--c-canvas': ['--c-bg', '--ut-canvas'],
  '--c-surface-card': ['--c-bg-card', '--ut-surface-card'],
  '--c-surface-soft': ['--c-bg-soft', '--ut-surface-soft'],
  '--c-surface-cream-strong': ['--c-bg-strong', '--ut-surface-cream-strong'],
  '--c-surface-dark-elevated': ['--ut-surface-dark-elevated', '--c-bg-card'],
  '--c-surface-dark-soft': ['--ut-surface-dark-soft', '--c-bg-soft'],
  '--c-ink': ['--c-fg', '--ut-ink'],
  '--c-body': ['--c-fg-body', '--ut-body'],
  '--ut-font-serif': ['--ut-font-display'],
}

function collectThemeTokens(): Record<string, string> {
  if (typeof document === 'undefined') return {}
  const tokens: Record<string, string> = {}
  const computed = window.getComputedStyle(document.documentElement)
  for (const name of THEME_TOKEN_NAMES) {
    const direct = computed.getPropertyValue(name).trim()
    if (direct) {
      tokens[name] = direct
      continue
    }
    for (const fallbackName of THEME_TOKEN_FALLBACKS[name] ?? []) {
      const value = computed.getPropertyValue(fallbackName).trim()
      if (value) {
        tokens[name] = value
        break
      }
    }
  }
  return tokens
}

/* --------------------------------------------------------------------------
   Toast 去重：readUi 可能在 StrictMode / 插件变更时重复失败，避免刷屏
   -------------------------------------------------------------------------- */

const recentBridgeErrors = new Map<string, number>()

function showBridgeError(toast: ToastFn, error: unknown): void {
  const message = String(error)
  const now = Date.now()
  const last = recentBridgeErrors.get(message) ?? 0
  if (now - last < 3000) return
  recentBridgeErrors.set(message, now)
  if (recentBridgeErrors.size > 30) {
    for (const [key, timestamp] of recentBridgeErrors) {
      if (now - timestamp > 30_000) recentBridgeErrors.delete(key)
    }
  }
  toast(message, 'error')
}

/* --------------------------------------------------------------------------
   iframe bootstrap：实现 window.usefulTool SDK（全部走 postMessage 协议）
   -------------------------------------------------------------------------- */

function buildPluginBootstrap(initialSize: WidgetSize | null): string {
  const initialSizeLiteral = initialSize === null ? 'null' : JSON.stringify(initialSize)
  return `(function () {
  'use strict';

  var INITIAL_SIZE = ${initialSizeLiteral};
  var pending = new Map();
  var sequence = 0;
  var themeTokens = {};
  var appliedThemeKeys = new Set();
  var widgetSize = INITIAL_SIZE;
  var visible = true;
  var sizeListeners = new Set();
  var visibilityListeners = new Set();

  function isObject(value) {
    return value !== null && typeof value === 'object';
  }

  function request(method, params) {
    return new Promise(function (resolve, reject) {
      var id = 'ut-' + Date.now().toString(36) + '-' + (++sequence).toString(36);
      pending.set(id, { resolve: resolve, reject: reject });
      try {
        parent.postMessage({ __ut: 'req', id: id, method: method, params: params === undefined ? null : params }, '*');
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  function subscribe(set, callback) {
    if (typeof callback !== 'function') return function () {};
    set.add(callback);
    return function () { set.delete(callback); };
  }

  function notifyAll(set, value) {
    set.forEach(function (callback) {
      try {
        callback(value);
      } catch (error) {
        /* 插件回调异常不应打断宿主消息循环 */
      }
    });
  }

  function applyTheme(tokens) {
    if (!isObject(tokens)) return;
    themeTokens = tokens;
    var nextKeys = new Set();
    var root = document.documentElement;
    Object.keys(tokens).forEach(function (key) {
      var value = tokens[key];
      if ((key.indexOf('--c-') === 0 || key.indexOf('--ut-') === 0) && typeof value === 'string' && value) {
        root.style.setProperty(key, value);
        nextKeys.add(key);
      }
    });
    appliedThemeKeys.forEach(function (key) {
      if (!nextKeys.has(key)) root.style.removeProperty(key);
    });
    appliedThemeKeys = nextKeys;
  }

  window.addEventListener('message', function (event) {
    if (event.source !== parent) return;
    var data = event.data;
    if (!isObject(data)) return;

    if (data.__ut === 'res' && typeof data.id === 'string') {
      var entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(new Error(typeof data.error === 'string' ? data.error : '插件宿主调用失败'));
      return;
    }

    if (data.__ut === 'theme') {
      applyTheme(data.tokens);
      return;
    }

    if (data.__ut === 'visibility') {
      visible = Boolean(data.active);
      notifyAll(visibilityListeners, visible);
      return;
    }

    if (data.__ut === 'widget-size') {
      widgetSize = data.size;
      notifyAll(sizeListeners, widgetSize);
    }
  });

  window.usefulTool = {
    http: {
      request: function (options) { return request('http.request', options); },
      downloadToCache: function (options) { return request('http.downloadToCache', options); }
    },
    wallpaper: {
      setDesktop: function (options) { return request('wallpaper.setDesktop', options); },
      setLockscreen: function (options) { return request('wallpaper.setLockscreen', options); },
      getCurrent: function () { return request('wallpaper.getCurrent'); }
    },
    storage: {
      kv: {
        get: function (key) { return request('storage.kv.get', { key: key }); },
        set: function (key, value) { return request('storage.kv.set', { key: key, value: value }); },
        delete: function (key) { return request('storage.kv.delete', { key: key }); },
        list: function () { return request('storage.kv.list'); }
      }
    },
    dialog: {
      open: function (options) { return request('dialog.open', options); },
      save: function (options) { return request('dialog.save', options); }
    },
    fs: {
      listAuthorizedImages: function (dir) { return request('fs.listAuthorizedImages', { dir: dir }); },
      readAuthorizedImage: function (dir, fileName) {
        return request('fs.readAuthorizedImage', { dir: dir, fileName: fileName });
      },
      saveImageTo: function (sourcePath, defaultName) {
        return request('fs.saveImageTo', { sourcePath: sourcePath, defaultName: defaultName });
      }
    },
    tray: {
      notify: function (payload) { return request('tray.notify', payload); }
    },
    ui: {
      toast: function (input) { return request('ui.toast', { input: input }); }
    },
    theme: {
      tokens: function () { return themeTokens; }
    },
    widget: {
      getSize: function () { return widgetSize; },
      onSizeChange: function (callback) { return subscribe(sizeListeners, callback); },
      emitState: function (state) { return request('widget.emitState', { state: state }); },
      invokeAction: function (actionId, payload) {
        return request('widget.invokeAction', { actionId: actionId, payload: payload });
      },
      navigateToPlugin: function () { return request('widget.navigateToPlugin'); }
    },
    onVisibilityChange: function (callback) { return subscribe(visibilityListeners, callback); }
  };

  function announceReady() {
    parent.postMessage({ __ut: 'ready' }, '*');
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') announceReady();
  else document.addEventListener('DOMContentLoaded', announceReady, { once: true });
})();`
}

/** 把 bootstrap 脚本注入插件 HTML 的 head 最前面（没有 head 时补一个）。 */
function injectPluginBootstrap(html: string, initialSize: WidgetSize | null): string {
  const script = `<script>${buildPluginBootstrap(initialSize)}</script>`
  const baseStyle = `<style data-ut-plugin-base>${pluginBaseCss}</style>`
  const headMatch = /<head[^>]*>/i.exec(html)
  if (headMatch) {
    const index = (headMatch.index ?? 0) + headMatch[0].length
    let injected = `${html.slice(0, index)}\n${script}${html.slice(index)}`
    // Inject after the plugin's own <style> blocks so host base rules win on
    // shared component properties even for older plugin packages.
    injected = injected.replace(/<\/head>/i, `${baseStyle}\n</head>`)
    return injected
  }
  const htmlMatch = /<html[^>]*>/i.exec(html)
  if (htmlMatch) {
    const index = (htmlMatch.index ?? 0) + htmlMatch[0].length
    return `${html.slice(0, index)}\n<head>${script}${baseStyle}</head>${html.slice(index)}`
  }
  return `${script}\n${html}`
}

/* --------------------------------------------------------------------------
   宿主桥：iframe → bridge.pluginHost 的方法白名单
   -------------------------------------------------------------------------- */

interface PluginHostHandlers {
  onState?: (state: unknown) => void
  onAction?: (actionId: string, payload?: unknown) => void
}

async function invokePluginHostMethod(
  pluginId: string,
  method: string,
  rawParams: unknown,
  handlers: PluginHostHandlers,
  navigate: (route: AppRoute) => void,
): Promise<unknown> {
  const params = (rawParams !== null && typeof rawParams === 'object' ? rawParams : {}) as Record<string, unknown>

  switch (method) {
    case 'http.request':
      return bridge.pluginHost.httpRequest(pluginId, params as unknown as PluginHttpRequest)
    case 'http.downloadToCache':
      return bridge.pluginHost.httpDownloadToCache(pluginId, params as unknown as PluginHttpRequest)
    case 'wallpaper.setDesktop':
      return bridge.pluginHost.wallpaperSetDesktop(
        pluginId,
        String(params.path ?? ''),
        typeof params.mode === 'string' ? params.mode : undefined,
      )
    case 'wallpaper.setLockscreen':
      return bridge.pluginHost.wallpaperSetLockscreen(pluginId, String(params.path ?? ''))
    case 'wallpaper.getCurrent':
      return bridge.pluginHost.wallpaperGetCurrent(pluginId)
    case 'storage.kv.get':
      return bridge.pluginHost.storageGet(pluginId, String(params.key ?? ''))
    case 'storage.kv.set':
      return bridge.pluginHost.storageSet(pluginId, String(params.key ?? ''), params.value)
    case 'storage.kv.delete':
      return bridge.pluginHost.storageDelete(pluginId, String(params.key ?? ''))
    case 'storage.kv.list':
      return bridge.pluginHost.storageList(pluginId)
    case 'dialog.open':
      return bridge.pluginHost.dialogOpen(pluginId, params as unknown as PluginDialogOptions)
    case 'dialog.save':
      return bridge.pluginHost.dialogSave(pluginId, params as unknown as PluginDialogOptions)
    case 'fs.listAuthorizedImages':
      return bridge.pluginHost.fsListImages(pluginId, String(params.dir ?? ''))
    case 'fs.readAuthorizedImage':
      return bridge.pluginHost.fsReadImage(
        pluginId,
        String(params.dir ?? ''),
        String(params.fileName ?? ''),
      )
    case 'fs.saveImageTo':
      return bridge.pluginHost.fsSaveImage(
        pluginId,
        String(params.sourcePath ?? ''),
        typeof params.defaultName === 'string' ? params.defaultName : undefined,
      )
    case 'tray.notify':
      return bridge.pluginHost.notify(pluginId, String(params.title ?? ''), String(params.body ?? ''))
    case 'widget.emitState':
      handlers.onState?.(params.state)
      return { ok: true }
    case 'widget.invokeAction':
      handlers.onAction?.(String(params.actionId ?? ''), params.payload)
      return { ok: true }
    case 'widget.navigateToPlugin':
      navigate(localPluginRoute(pluginId))
      return { ok: true }
    default:
      throw new Error(`[plugin-host] 未支持的宿主方法：${method}`)
  }
}

/* --------------------------------------------------------------------------
   共享 iframe 桥 Hook
   -------------------------------------------------------------------------- */

interface UsePluginHostBridgeOptions {
  pluginId: string
  iframeRef: RefObject<HTMLIFrameElement | null>
  theme: string
  widgetSize?: WidgetSize | null
  visible?: boolean
  onState?: (state: unknown) => void
  onAction?: (actionId: string, payload?: unknown) => void
}

function usePluginHostBridge({
  pluginId,
  iframeRef,
  theme,
  widgetSize = null,
  visible = true,
  onState,
  onAction,
}: UsePluginHostBridgeOptions) {
  const { toast, navigate, pluginToast } = useApp()
  const visibleRef = useRef(visible)
  const sizeRef = useRef<WidgetSize | null>(widgetSize)
  const handlersRef = useRef<PluginHostHandlers>({ onState, onAction })

  visibleRef.current = visible
  sizeRef.current = widgetSize
  handlersRef.current = { onState, onAction }

  const postToFrame = useCallback(
    (payload: Record<string, unknown>) => {
      const target = iframeRef.current?.contentWindow
      if (!target) return
      try {
        target.postMessage(payload, '*')
      } catch {
        /* iframe 尚未就绪或已卸载 */
      }
    },
    [iframeRef],
  )

  const sendTheme = useCallback(() => {
    postToFrame({ __ut: 'theme', tokens: collectThemeTokens() })
  }, [postToFrame])

  const sendVisibility = useCallback(
    (active: boolean) => {
      postToFrame({ __ut: 'visibility', active })
    },
    [postToFrame],
  )

  const syncFrame = useCallback(() => {
    sendTheme()
    if (sizeRef.current !== null) {
      postToFrame({ __ut: 'widget-size', size: sizeRef.current })
    }
    sendVisibility(visibleRef.current)
  }, [postToFrame, sendTheme, sendVisibility])

  /* resolvedTheme 变化时重发主题；rAF 确保 AppProvider 已把 data-theme 写到根节点。 */
  useEffect(() => {
    const frame = window.requestAnimationFrame(sendTheme)
    return () => window.cancelAnimationFrame(frame)
  }, [theme, sendTheme])

  /* 尺寸变化实时通知卡片 */
  useEffect(() => {
    if (widgetSize !== null) postToFrame({ __ut: 'widget-size', size: widgetSize })
  }, [postToFrame, widgetSize])

  /* 可见 / 挂载切换：卸载时发送 suspend */
  useEffect(() => {
    sendVisibility(visible)
    return () => sendVisibility(false)
  }, [sendVisibility, visible])

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const frame = iframeRef.current
      if (!frame || event.source !== frame.contentWindow) return

      const data = event.data as {
        __ut?: unknown
        id?: unknown
        method?: unknown
        params?: unknown
      } | null
      if (!data || typeof data !== 'object') return

      if (data.__ut === 'ready') {
        syncFrame()
        return
      }

      if (data.__ut !== 'req' || typeof data.id !== 'string' || typeof data.method !== 'string') return

      const id = data.id
      const reply = (payload: Record<string, unknown>) => {
        const current = iframeRef.current
        if (!current || current.contentWindow !== event.source) return
        postToFrame(payload)
      }

      if (data.method === 'widget.getSize') {
        reply({ __ut: 'res', id, ok: true, result: sizeRef.current })
        return
      }

      if (data.method === 'ui.toast') {
        const input = (data.params as { input?: string | PluginToastInput } | undefined)?.input ?? ''
        pluginToast(pluginId, input)
        reply({ __ut: 'res', id, ok: true, result: { ok: true } })
        return
      }

      void invokePluginHostMethod(pluginId, data.method, data.params, handlersRef.current, navigate)
        .then((result) => {
          reply({ __ut: 'res', id, ok: true, result: result ?? null })
        })
        .catch((error: unknown) => {
          showBridgeError(toast, error)
          reply({ __ut: 'res', id, ok: false, error: String(error) })
        })
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [iframeRef, navigate, pluginId, postToFrame, syncFrame, toast])

  return { handleFrameLoad: syncFrame, sendVisibility }
}

/* --------------------------------------------------------------------------
   插件 HTML 加载：读取 entry + 订阅插件变更
   -------------------------------------------------------------------------- */

interface PluginHtmlState {
  html: string | null
  error: string | null
  loading: boolean
}

function usePluginHtml(pluginId: string, relativePath: string | undefined, toast: ToastFn): PluginHtmlState {
  const [state, setState] = useState<PluginHtmlState>({ html: null, error: null, loading: false })
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!relativePath) {
      setState({ html: null, error: null, loading: false })
      return
    }

    let cancelled = false
    setState({ html: null, error: null, loading: true })

    void bridge.plugins
      .readUi(pluginId, relativePath)
      .then((html) => {
        if (cancelled) return
        if (!html.trim()) {
          setState({ html: null, error: '插件入口页面为空', loading: false })
          return
        }
        setState({ html, error: null, loading: false })
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setState({ html: null, error: String(error), loading: false })
        showBridgeError(toast, error)
      })

    return () => {
      cancelled = true
    }
  }, [pluginId, relativePath, revision, toast])

  useEffect(() => {
    let disposed = false
    let stop: (() => void) | undefined
    void bridge.plugins
      .onChanged((changedId) => {
        if (changedId === pluginId) setRevision((value) => value + 1)
      })
      .then((off) => {
        if (disposed) off()
        else stop = off
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      stop?.()
    }
  }, [pluginId])

  return state
}

/* --------------------------------------------------------------------------
   轻量占位 UI
   -------------------------------------------------------------------------- */

function PluginSkeleton({ compact = false }: { compact?: boolean }) {
  if (compact) {
    return <div className="h-full w-full animate-pulse rounded-md bg-surface-soft" aria-busy="true" />
  }
  return (
    <Card
      className="w-full min-h-[calc(100vh-180px)] overflow-hidden"
      aria-busy="true"
      data-testid="local-plugin-loading"
    >
      <div className="animate-pulse space-y-3 p-6">
        <div className="h-5 w-1/3 rounded bg-surface-cream-strong" />
        <div className="h-3 w-2/3 rounded bg-surface-soft" />
        <div className="h-3 w-1/2 rounded bg-surface-soft" />
        <div className="mt-6 h-40 w-full rounded-md bg-surface-soft" />
      </div>
    </Card>
  )
}

function PluginErrorCard({ title, detail }: { title: string; detail?: string }) {
  return (
    <Card
      tone="soft"
      className="flex w-full min-h-[calc(100vh-180px)] items-center justify-center overflow-hidden p-6"
      data-testid="local-plugin-error"
    >
      <div className="max-w-xl text-center">
        <p className="text-[15px] font-medium text-ink">{title}</p>
        {detail ? <p className="mt-1.5 break-all text-[12px] leading-5 text-muted">{detail}</p> : null}
      </div>
    </Card>
  )
}

function WidgetFallback({ detail }: { detail: string }) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-1 overflow-hidden rounded-md border border-dashed border-hairline-soft bg-surface-soft px-2 text-center">
      <span className="text-[11.5px] font-medium leading-4 text-ink">插件组件不可用</span>
      <span className="max-w-full truncate text-[10.5px] leading-4 text-muted-soft" title={detail}>
        {detail}
      </span>
    </div>
  )
}

/* --------------------------------------------------------------------------
   页面级插件视图
   -------------------------------------------------------------------------- */

export function LocalPluginView({ pluginId }: { pluginId: string }) {
  const { pluginViews, resolvedTheme, toast } = useApp()
  const view: PluginView | undefined = pluginViews.find((entry) => entry.id === pluginId)
  const { html, error, loading } = usePluginHtml(pluginId, view?.entry, toast)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const { handleFrameLoad, sendVisibility } = usePluginHostBridge({
    pluginId,
    iframeRef,
    theme: resolvedTheme,
  })

  useEffect(() => {
    if (!isTauri()) return
    let stop: (() => void) | undefined
    void bridge.plugins
      .onSuspend((id) => {
        if (id === pluginId) sendVisibility(false)
      })
      .then((off) => (stop = off))
      .catch(() => undefined)
    return () => stop?.()
  }, [pluginId, sendVisibility])

  /* 主窗口前进/后台时同步页面可见性（iframe 内无法可靠感知宿主窗口状态）。 */
  useEffect(() => {
    const handleVisibility = () => sendVisibility(!document.hidden)
    handleVisibility()
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [sendVisibility])

  const srcDoc = useMemo(() => (html ? injectPluginBootstrap(html, null) : ''), [html])

  if (!view) {
    if (pluginViews.length === 0) return <PluginSkeleton />
    return <PluginErrorCard title="未找到本地插件" detail={`插件 ID：${pluginId}`} />
  }

  if (!view.entry) {
    return <PluginErrorCard title="插件未声明入口页面" detail={`插件 ID：${pluginId}`} />
  }

  if (loading || (!html && !error)) {
    return <PluginSkeleton />
  }

  if (error || !html) {
    return <PluginErrorCard title="本地插件界面加载失败" detail={error ?? '插件入口页面为空'} />
  }

  return (
    <iframe
      ref={iframeRef}
      title={view.name}
      data-testid="local-plugin-view"
      sandbox="allow-scripts allow-forms"
      srcDoc={srcDoc}
      onLoad={handleFrameLoad}
      className="block h-full w-full min-h-0 min-w-0 overflow-hidden"
      style={{ border: 0, background: 'transparent' }}
    />
  )
}

/* --------------------------------------------------------------------------
   工作台卡片级插件视图
   -------------------------------------------------------------------------- */

export function LocalWidgetView({
  pluginId,
  widgetId,
  size,
  visible,
  onState,
  onAction,
}: {
  pluginId: string
  widgetId: string
  size: WidgetSize
  visible: boolean
  onState?: (state: unknown) => void
  onAction?: (actionId: string, payload?: unknown) => void
}) {
  const { pluginViews, resolvedTheme, toast } = useApp()
  const view: PluginView | undefined = pluginViews.find((entry) => entry.id === pluginId)
  const widget = view?.dashboardWidgets.find((entry) => entry.id === widgetId)
  const { html, error, loading } = usePluginHtml(pluginId, widget?.entry, toast)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const { handleFrameLoad, sendVisibility } = usePluginHostBridge({
    pluginId,
    iframeRef,
    theme: resolvedTheme,
    widgetSize: size,
    visible,
    onState,
    onAction,
  })

  useEffect(() => {
    if (!isTauri()) return
    let stop: (() => void) | undefined
    void bridge.plugins
      .onSuspend((id) => {
        if (id === pluginId) sendVisibility(false)
      })
      .then((off) => (stop = off))
      .catch(() => undefined)
    return () => stop?.()
  }, [pluginId, sendVisibility])

  const srcDoc = useMemo(() => (html ? injectPluginBootstrap(html, size) : ''), [html, size])

  let content: ReactNode
  if (!view) {
    content = pluginViews.length === 0
      ? <PluginSkeleton compact />
      : <WidgetFallback detail={`未找到插件：${pluginId}`} />
  } else if (!widget) {
    content = <WidgetFallback detail={`未找到卡片：${widgetId}`} />
  } else if (!widget.entry) {
    content = <WidgetFallback detail="卡片缺少入口文件" />
  } else if (loading || (!html && !error)) {
    content = <PluginSkeleton compact />
  } else if (error || !html) {
    content = <WidgetFallback detail={error ?? '卡片入口为空'} />
  } else {
    content = (
      <iframe
        ref={iframeRef}
        title={`${view.name} · ${widget.title}`}
        sandbox="allow-scripts allow-forms"
        srcDoc={srcDoc}
        onLoad={handleFrameLoad}
        className="h-full w-full"
        style={{ border: 0, background: 'transparent' }}
      />
    )
  }

  return (
    <div
      data-testid="local-widget-view"
      data-widget-size={size}
      className="h-full w-full"
      aria-hidden={!visible}
      style={visible ? undefined : { display: 'none' }}
    >
      {content}
    </div>
  )
}
