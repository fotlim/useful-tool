import type { ComponentType } from 'react'
import { AppProvider, useApp } from './lib/app-context'
import { AppShell } from './components/AppShell'
import type { RouteId } from './lib/routes'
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
import { DesignSystem } from './pages/DesignSystem'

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
  'design-system': DesignSystem,
}

function PageRoute() {
  const { route } = useApp()
  const Page = PAGES[route] ?? Dashboard
  return <Page />
}

export default function App() {
  return (
    <AppProvider>
      <AppShell>
        <PageRoute />
      </AppShell>
    </AppProvider>
  )
}
