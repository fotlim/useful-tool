import { useCallback, useEffect, useState, type ComponentType } from 'react'
import { AppProvider, useApp } from './lib/app-context'
import { AppShell } from './components/AppShell'
import { SplashOverlay, shouldSkipSplash } from './components/SplashOverlay'
import { bridge, invoke, isTauri } from './lib/bridge'
import { isLocalPluginRoute, localPluginIdFromRoute, type RouteId } from './lib/routes'
import { Dashboard } from './pages/workspace/Dashboard'
import { CampusAuth } from './pages/network/CampusAuth'
import { ProxyPage } from './pages/network/Proxy'
import { NetworkTools } from './pages/network/NetworkTools'
import { Downloader } from './pages/media/Downloader'
import { VideoDownload } from './pages/media/VideoDownload'
import { NcmUnlock } from './pages/media/NcmUnlock'
import { CloudDrive } from './pages/file/CloudDrive'
import { Converter } from './pages/file/Converter'
import { Bookmarks } from './pages/file/Bookmarks'
import { ClipboardPage } from './pages/file/Clipboard'
import { MemoryCleaner } from './pages/system/MemoryCleaner'
import { Startup } from './pages/system/Startup'
import { Plugins } from './pages/platform/Plugins'
import { PluginHash } from './pages/platform/PluginHash'
import { PluginLan } from './pages/platform/PluginLan'
import { PluginQr } from './pages/platform/PluginQr'
import { Components } from './pages/platform/Components'
import { Logs } from './pages/platform/Logs'
import { Settings } from './pages/platform/Settings'
import { LocalPluginView } from './components/LocalPluginHost'

const PAGES: Record<RouteId, ComponentType> = {
  dashboard: Dashboard,
  'campus-auth': CampusAuth,
  proxy: ProxyPage,
  'network-tools': NetworkTools,
  downloader: Downloader,
  video: VideoDownload,
  ncm: NcmUnlock,
  cloud: CloudDrive,
  converter: Converter,
  bookmarks: Bookmarks,
  clipboard: ClipboardPage,
  memory: MemoryCleaner,
  startup: Startup,
  plugins: Plugins,
  'plugin-hash': PluginHash,
  'plugin-lan': PluginLan,
  'plugin-qr': PluginQr,
  components: Components,
  logs: Logs,
  settings: Settings,
}

function PageRoute() {
  const { route } = useApp()
  if (isLocalPluginRoute(route)) {
    return <LocalPluginView pluginId={localPluginIdFromRoute(route)} />
  }
  const Page = PAGES[route as RouteId] ?? Dashboard
  return <Page />
}

function AppFrame() {
  const { config } = useApp()
  const [splashDone, setSplashDone] = useState(false)
  const [skipSplash] = useState(shouldSkipSplash)
  const finishSplash = useCallback(() => setSplashDone(true), [])

  /* M3：主窗口以 visible=false 创建；首帧绘制完成后显窗，避免白闪。
   * 静默自启（--silent）保持隐藏，由托盘唤出。 */
  useEffect(() => {
    if (!isTauri()) return
    let cancelled = false
    let raf = 0
    raf = window.requestAnimationFrame(() => {
      raf = window.requestAnimationFrame(() => {
        if (cancelled) return
        void invoke<boolean>('app_launched_silent')
          .catch(() => false)
          .then((silent) => {
            if (!cancelled && !silent) void bridge.window.show().catch(() => undefined)
          })
      })
    })
    return () => {
      cancelled = true
      window.cancelAnimationFrame(raf)
    }
  }, [])

  return (
    <>
      {config.showSplash && !skipSplash && !splashDone ? <SplashOverlay onDone={finishSplash} /> : null}
      <AppShell>
        <PageRoute />
      </AppShell>
    </>
  )
}

export default function App() {
  return (
    <AppProvider>
      <AppFrame />
    </AppProvider>
  )
}
