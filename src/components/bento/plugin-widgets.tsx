import { useEffect, useRef, useState } from 'react'
import { useApp } from '../../lib/app-context'
import { bridge, isTauri, type VideoInfo } from '../../lib/bridge'
import { StatusDot, cn } from '../ui'
import { WIDGET_BUTTON_CLASS, WidgetShell, fireWidgetAction } from './widget-shell'
import type { WidgetViewProps } from './widget-definitions'

/* --------------------------------------------------------------------------
   useful.campus-auth:campus-auth — 校园网认证
   -------------------------------------------------------------------------- */

type CampusStatus = 'connected' | 'reconnecting' | 'disconnected'

const CAMPUS_STATUS_LABEL: Record<CampusStatus, string> = {
  connected: '已认证',
  reconnecting: '重连中…',
  disconnected: '已断开',
}

export function CampusAuthWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [status, setStatus] = useState<CampusStatus>('connected')
  const [heartbeat, setHeartbeat] = useState<number | null>(28)
  const timer = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    let stop: (() => void) | undefined
    const apply = (s: { state: string }) => {
      if (!active) return
      setStatus(s.state === 'online' ? 'connected' : s.state === 'connecting' ? 'reconnecting' : 'disconnected')
      setHeartbeat(s.state === 'online' ? 28 : null)
    }
    void bridge.campusAuth.getStatus().then(apply).catch(() => undefined)
    void bridge.campusAuth.onStatus(apply).then((off) => (stop = off)).catch(() => undefined)
    return () => {
      active = false
      stop?.()
    }
  }, [])

  const reconnect = () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    fireWidgetAction(onAction, 'reconnect')
    setStatus('reconnecting')
    setHeartbeat(null)
    toast('正在重连校园网…', 'info')
    if (isTauri()) {
      void bridge.campusAuth
        .login()
        .then((s) => {
          setStatus(s.state === 'online' ? 'connected' : 'disconnected')
          setHeartbeat(s.state === 'online' ? 28 : null)
          toast(s.state === 'online' ? '校园网已重新认证' : `校园网：${s.message}`)
        })
        .catch((err) => toast(`校园网重连失败：${String(err)}`, 'error'))
      return
    }
    timer.current = window.setTimeout(() => {
      timer.current = null
      setStatus('connected')
      setHeartbeat(28)
      toast('校园网已重新认证')
    }, 900)
  }

  const disconnect = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
      timer.current = null
    }
    fireWidgetAction(onAction, 'disconnect')
    setStatus('disconnected')
    setHeartbeat(null)
    toast('已断开校园网认证', 'info')
    if (isTauri()) void bridge.campusAuth.disconnect().catch(() => undefined)
  }

  const dotColor = status === 'connected' ? 'success' : status === 'reconnecting' ? 'warning' : 'error'
  const heartbeatText =
    status === 'connected' ? `心跳 ${heartbeat ?? 0} 秒前` : status === 'reconnecting' ? '正在重连…' : '心跳已停止'
  const reconnectButton = (
    <button
      type="button"
      data-testid="campus-reconnect"
      data-widget-action="reconnect"
      disabled={status === 'reconnecting'}
      onClick={reconnect}
      className={cn(WIDGET_BUTTON_CLASS, 'border-transparent font-medium')}
      style={{ backgroundColor: 'var(--widget-accent)', color: 'var(--c-on-primary)' }}
    >
      重连
    </button>
  )

  if (width >= 2) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <StatusDot color={dotColor} pulse={status === 'reconnecting'} />
              <span data-testid="campus-status" className="text-[15px] font-medium leading-5 text-ink">
                {CAMPUS_STATUS_LABEL[status]}
              </span>
              <span className="text-[11.5px] leading-4 text-muted">{heartbeatText}</span>
            </div>
            <div className="mt-1 truncate text-[11.5px] leading-4 text-muted">
              10.14.23.87 · Dr.COM · 自动重连已开启
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {reconnectButton}
            <button
              type="button"
              data-testid="campus-disconnect"
              data-widget-action="disconnect"
              onClick={disconnect}
              className={WIDGET_BUTTON_CLASS}
            >
              断开
            </button>
          </div>
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <StatusDot color={dotColor} pulse={status === 'reconnecting'} />
            <span data-testid="campus-status" className="text-[15px] font-medium leading-5 text-ink">
              {CAMPUS_STATUS_LABEL[status]}
            </span>
          </div>
          <div className="mt-1 text-[11.5px] leading-4 text-muted">{heartbeatText}</div>
        </div>
        {reconnectButton}
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   useful.network-tools:network-tools — 网络快修与端口
   -------------------------------------------------------------------------- */

export function NetworkToolsWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [dnsCount, setDnsCount] = useState(128)
  const [hostsMode, setHostsMode] = useState<'默认' | '备用'>('默认')

  const flushDns = () => {
    if (dnsCount !== 0) setDnsCount(0)
    fireWidgetAction(onAction, 'flush-dns')
    toast('DNS 缓存已刷新')
    if (isTauri()) {
      void bridge.network
        .runRepair(['dns'])
        .then(() => toast('DNS 缓存已刷新（真实 net.flush_dns）'))
        .catch((err) => toast(`刷新 DNS 失败：${String(err)}`, 'error'))
    }
  }

  const switchHosts = () => {
    const next = hostsMode === '默认' ? '备用' : '默认'
    setHostsMode(next)
    fireWidgetAction(onAction, 'switch-hosts', { profile: next })
    toast(`Hosts 方案已切换：${next}`)
    if (isTauri()) {
      void bridge.network
        .hostsProfilesApply()
        .then((result) => toast(result.success ? result.message || 'Hosts 已应用' : `Hosts：${result.message}`))
        .catch((err) => toast(`Hosts 切换失败：${String(err)}`, 'error'))
    }
  }

  const buttons = (
    <div className="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        data-testid="network-flush-dns"
        data-widget-action="flush-dns"
        onClick={flushDns}
        className={WIDGET_BUTTON_CLASS}
      >
        刷新 DNS
      </button>
      <button
        type="button"
        data-testid="network-switch-hosts"
        data-widget-action="switch-hosts"
        onClick={switchHosts}
        className={WIDGET_BUTTON_CLASS}
      >
        切换 Hosts
      </button>
    </div>
  )

  if (width >= 2) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-4">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] leading-5 text-ink">
              DNS 缓存 <span className="ut-tnum font-medium">{dnsCount}</span> 条
            </div>
            <div className="mt-1 truncate text-[11.5px] leading-4 text-muted">
              Hosts 方案：{hostsMode} · 常用端口 7890 / 9090 / 5244
            </div>
          </div>
          {buttons}
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 flex-col justify-between gap-1">
        <div className="flex items-center justify-between gap-2 text-[11.5px] leading-4 text-muted">
          <span>
            DNS 缓存 <span className="ut-tnum text-ink">{dnsCount}</span> 条
          </span>
          <span>Hosts · {hostsMode}</span>
        </div>
        {buttons}
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   useful.video-downloader:video-downloader — 快捷视频解析
   -------------------------------------------------------------------------- */

const EXAMPLE_VIDEO_URL = 'https://www.bilibili.com/video/BV1xx411c7mD'

function summarizeVideoInfo(info: VideoInfo): string {
  const labels: string[] = []
  for (const format of info.formats) {
    const label =
      format.qualityLabel?.trim() || (format.height ? `${format.height}p` : '') || format.resolution?.trim() || format.formatId
    if (label && !labels.includes(label)) labels.push(label)
    if (labels.length >= 3) break
  }
  return `已解析 · ${labels.length ? labels.join(' / ') : '格式可用'} · 字幕 ${info.subtitles.length} 条`
}

export function VideoDownloaderWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [url, setUrl] = useState(EXAMPLE_VIDEO_URL)
  const [result, setResult] = useState<string | null>(null)
  const [parsing, setParsing] = useState(false)
  const [engineNote, setEngineNote] = useState<string | null>(null)
  const wide = width >= 3

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    void bridge.video
      .engineStatus()
      .then((status) => {
        if (!active) return
        if (!status.pluginEnabled) setEngineNote('视频下载插件已禁用')
        else if (!status.available) setEngineNote('未安装 yt-dlp · 请到组件管理下载')
        else if (!status.ffmpegAvailable) setEngineNote('FFmpeg 未安装 · 部分格式不可用')
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  const parse = () => {
    fireWidgetAction(onAction, 'quick-parse', { url })
    if (isTauri()) {
      if (parsing) return
      setParsing(true)
      setResult('解析中…')
      void bridge.video
        .parseUrl(url)
        .then((info) => {
          setResult(summarizeVideoInfo(info))
          toast(`解析完成：${info.formats.length} 个格式可选`)
        })
        .catch((err) => {
          setResult(`解析失败：${String(err)}`)
          toast(`解析失败：${String(err)}`, 'error')
        })
        .finally(() => setParsing(false))
      return
    }
    setResult('已解析 · 1080p / 720p / 480p · 字幕 2 条')
    toast('解析完成：3 个清晰度可选')
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 flex-col justify-center gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <input
            aria-label="视频链接"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="粘贴视频链接…"
            className="h-7 min-w-0 flex-1 rounded-md border border-hairline bg-canvas px-2 text-[12px] leading-none text-ink placeholder:text-muted-soft focus:border-primary focus:outline-none"
          />
          <button
            type="button"
            data-testid="video-quick-parse"
            data-widget-action="quick-parse"
            disabled={parsing}
            onClick={parse}
            className={cn(WIDGET_BUTTON_CLASS, 'border-transparent font-medium')}
            style={{ backgroundColor: 'var(--widget-accent)', color: 'var(--c-on-primary)' }}
          >
            解析
          </button>
        </div>
        {wide ? (
          <div className="flex min-w-0 items-center justify-between gap-3 text-[11.5px] leading-4">
            <span className="truncate text-muted">示例：{EXAMPLE_VIDEO_URL}</span>
            <span data-testid="video-quick-result" className={result ? 'shrink-0 text-ink' : 'shrink-0 text-muted-soft'}>
              {result ?? engineNote ?? '等待解析'}
            </span>
          </div>
        ) : (
          <div className="truncate text-[11.5px] leading-4 text-muted">
            {result ?? engineNote ?? '粘贴视频链接，快速解析清晰度与字幕'}
          </div>
        )}
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   useful.ncm-unlock:ncm-unlock — NCM 快捷解锁
   -------------------------------------------------------------------------- */

export function NcmUnlockWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [file, setFile] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [engineNote, setEngineNote] = useState<string | null>(null)

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    void bridge.ncm
      .engineStatus()
      .then((status) => {
        if (!active) return
        if (!status.pluginEnabled) setEngineNote('NCM 解锁插件已禁用')
        else if (!status.installed) setEngineNote('未安装 ncmdump · 请到组件管理下载')
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  const pick = () => {
    if (isTauri()) {
      if (picking) return
      setPicking(true)
      void (async () => {
        try {
          const picked = await bridge.app.pickFiles({
            filters: [{ name: 'NCM 文件', extensions: ['ncm'] }],
            multiple: true,
            title: '选择 .ncm 文件',
          })
          if (!picked || picked.length === 0) return
          const expanded = await bridge.ncm.expandPaths(picked)
          if (expanded.length === 0) {
            toast('没有找到 .ncm 文件', 'info')
            return
          }
          const queued = await bridge.ncm.enqueue(expanded)
          const task = queued.find((item) => item.sourcePath === expanded[0]) ?? queued[queued.length - 1]
          const name = task?.fileName || task?.name || expanded[0].split(/[\\/]/).pop() || expanded[0]
          setFile(name)
          fireWidgetAction(onAction, 'pick-ncm', { file: name })
          toast(`已选择 ${name} · 已加入解锁队列`)
        } catch (err) {
          toast(`选择 .ncm 失败：${String(err)}`, 'error')
        } finally {
          setPicking(false)
        }
      })()
      return
    }
    setFile('晴天.ncm')
    fireWidgetAction(onAction, 'pick-ncm', { file: '晴天.ncm' })
    toast('已选择 晴天.ncm · 开始解锁')
  }

  const pickButton = (
    <button
      type="button"
      data-testid="ncm-pick"
      data-widget-action="pick-ncm"
      disabled={picking}
      onClick={pick}
      className={cn(WIDGET_BUTTON_CLASS, 'border-transparent font-medium')}
      style={{ backgroundColor: 'var(--widget-accent)', color: 'var(--c-on-primary)' }}
    >
      选择 .ncm
    </button>
  )

  if (width >= 2) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <StatusDot color={file ? 'success' : 'muted'} />
              <span className="text-[13px] font-medium leading-5 text-ink">{file ? `已选择：${file}` : '已就绪'}</span>
            </div>
            <div className="mt-1 truncate text-[11.5px] leading-4 text-muted">
              {engineNote ?? '输出 FLAC / MP3 · 保留封面与元数据'}
            </div>
          </div>
          {pickButton}
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <StatusDot color={file ? 'success' : 'muted'} />
            <span className="text-[13px] font-medium leading-5 text-ink">{file ? '已选择文件' : '已就绪'}</span>
          </div>
          <div className="truncate text-[11.5px] leading-4 text-muted">{file ?? engineNote ?? '.ncm → FLAC / MP3'}</div>
        </div>
        {pickButton}
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   useful.cloud-drive:cloud-drive — 多网盘与 WebDAV
   -------------------------------------------------------------------------- */

export function CloudDriveWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [webdavEnabled, setWebdavEnabled] = useState(true)
  const [port, setPort] = useState(5244)
  const [mountCount, setMountCount] = useState(3)

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    let stop: (() => void) | undefined
    void bridge.cloud
      .getState()
      .then((state) => {
        if (!active) return
        setWebdavEnabled(state.webdavEnabled)
        setPort(state.port)
      })
      .catch(() => undefined)
    void bridge.cloud
      .listMounts()
      .then((mounts) => {
        if (active) setMountCount(mounts.length)
      })
      .catch(() => undefined)
    void bridge.cloud.onStatus((state) => {
      if (!active) return
      setWebdavEnabled(state.webdavEnabled)
      setPort(state.port)
    }).then((off) => (stop = off)).catch(() => undefined)
    return () => {
      active = false
      stop?.()
    }
  }, [])

  const toggle = () => {
    const next = !webdavEnabled
    fireWidgetAction(onAction, 'toggle-webdav', { enabled: next })
    if (isTauri()) {
      void bridge.cloud
        .setWebdav(next)
        .then((state) => {
          setWebdavEnabled(state.webdavEnabled)
          toast(state.webdavEnabled ? 'WebDAV 已开启' : 'WebDAV 已关闭', 'info')
        })
        .catch((err: unknown) => toast(`WebDAV 切换失败：${String(err)}`, 'error'))
      return
    }
    setWebdavEnabled(next)
    toast(next ? 'WebDAV 已开启' : 'WebDAV 已关闭', 'info')
  }

  const toggleButton = (
    <button
      type="button"
      data-testid="cloud-toggle-webdav"
      data-widget-action="toggle-webdav"
      aria-pressed={webdavEnabled}
      aria-label="切换 WebDAV"
      onClick={toggle}
      className={WIDGET_BUTTON_CLASS}
    >
      {webdavEnabled ? '关闭' : '开启'}
    </button>
  )

  if (width >= 2) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <StatusDot color={webdavEnabled ? 'success' : 'muted'} />
              <span className="text-[13px] font-medium leading-5 text-ink">
                WebDAV {webdavEnabled ? '已开启' : '已关闭'}
              </span>
            </div>
            <div className="mt-1 truncate text-[11.5px] leading-4 text-muted">
              127.0.0.1:{port} · 已挂载 {mountCount} 个存储
            </div>
          </div>
          {toggleButton}
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <StatusDot color={webdavEnabled ? 'success' : 'muted'} />
            <span className="text-[13px] font-medium leading-5 text-ink">
              WebDAV {webdavEnabled ? '已开启' : '已关闭'}
            </span>
          </div>
          <div className="truncate text-[11.5px] leading-4 text-muted">127.0.0.1:{port}</div>
        </div>
        {toggleButton}
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   useful.file-converter:file-converter — 格式快转
   -------------------------------------------------------------------------- */

const CONVERTER_FORMATS = ['MP4', 'MP3', 'PDF']

export function FileConverterWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [message, setMessage] = useState<string | null>(null)

  const pick = () => {
    fireWidgetAction(onAction, 'pick-convert', { formats: CONVERTER_FORMATS })
    if (isTauri()) {
      void bridge.app
        .pickFiles({ multiple: true, title: '选择要转换的文件' })
        .then(async (paths) => {
          if (paths.length === 0) {
            toast('未选择文件', 'info')
            return
          }
          try {
            const infos = await bridge.converter.probePaths(paths)
            setMessage(`已选择 ${infos.length} 个文件 · 待转换`)
            toast(`已加入 ${infos.length} 个文件`, 'success')
          } catch (err) {
            toast(`读取文件失败：${String(err)}`, 'error')
          }
        })
        .catch((err: unknown) => toast(`选择文件失败：${String(err)}`, 'error'))
      return
    }
    setMessage('已选择 1 个文件 · 等待转换')
    toast('已选择文件 · 选择目标格式后开始转换')
  }

  const chips = (
    <span className="flex shrink-0 items-center gap-1">
      {CONVERTER_FORMATS.map((format) => (
        <span
          key={format}
          className="rounded-pill border border-hairline-soft bg-surface-soft px-1.5 py-0.5 text-[11px] leading-4 text-muted"
        >
          {format}
        </span>
      ))}
    </span>
  )
  const button = (
    <button
      type="button"
      data-testid="file-converter-pick-convert"
      data-widget-action="pick-convert"
      onClick={pick}
      className={WIDGET_BUTTON_CLASS}
    >
      选择并转换
    </button>
  )

  if (width >= 2) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">{chips}<span className="truncate text-[11.5px] text-muted">FFmpeg · Pandoc 本地引擎</span></div>
            <div className="mt-1 truncate text-[11.5px] leading-4 text-muted">{message ?? '拖入或选择文件，按目标格式自动匹配引擎'}</div>
          </div>
          {button}
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 flex-col justify-between gap-1">
        <div className="flex items-center justify-between gap-2">
          {chips}
          <span className="truncate text-[11px] leading-4 text-muted">{message ?? '本地转换'}</span>
        </div>
        <div className="flex justify-end">{button}</div>
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   useful.bookmarks:bookmarks — 常用书签 · 快捷启动
   -------------------------------------------------------------------------- */

const BOOKMARKS = [
  { name: 'GitHub', domain: 'github.com', glyph: 'G' },
  { name: '哔哩哔哩', domain: 'bilibili.com', glyph: 'B' },
  { name: '知乎', domain: 'zhihu.com', glyph: '知' },
  { name: '语雀', domain: 'yuque.com', glyph: '语' },
  { name: '百度网盘', domain: 'pan.baidu.com', glyph: '盘' },
  { name: '少数派', domain: 'sspai.com', glyph: '少' },
  { name: 'DeepSeek', domain: 'platform.deepseek.com', glyph: 'D' },
  { name: '微博', domain: 'weibo.com', glyph: '微' },
] as const

export function BookmarksWidget({ definition, width, height, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const grid4 = width >= 4
  const grid2 = width >= 2 && height >= 2
  const compact = width >= 2 && height < 2
  const [pinned, setPinned] = useState<Array<{ id: string; title: string; url: string; domain: string }> | null>(null)

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    let stop: (() => void) | undefined
    const apply = (rows: Array<{ id: string; title: string; url: string; domain: string }>) => {
      if (active) setPinned(rows)
    }
    void bridge.bookmarks
      .getPinned()
      .then(async (rows) => {
        if (!active) return
        if (rows.length > 0) {
          apply(rows)
          return
        }
        // 没有置顶收藏时，用真实书签列表前几条作为「常用书签」。
        try {
          const entries = await bridge.bookmarks.load()
          if (!active) return
          apply(
            entries.slice(0, 6).map((entry) => {
              let domain = entry.url
              try {
                domain = new URL(entry.url).hostname
              } catch {
                /* 保留原串 */
              }
              return { id: entry.id, title: entry.title || entry.url, url: entry.url, domain }
            }),
          )
        } catch {
          /* 保持演示回退 */
        }
      })
      .catch(() => undefined)
    void bridge.bookmarks.onPinned(apply).then((off) => (stop = off)).catch(() => undefined)
    return () => {
      active = false
      stop?.()
    }
  }, [])

  const pinnedItems = pinned?.map((row) => ({
    name: row.title || row.domain,
    domain: row.domain,
    glyph: (row.title || row.domain || '?').slice(0, 1).toUpperCase(),
    url: row.url,
  }))
  const items = pinnedItems && pinnedItems.length > 0 ? pinnedItems : grid4 || grid2 ? BOOKMARKS : BOOKMARKS.slice(0, 3)

  const openBookmark = (name: string, domain: string, url?: string) => {
    fireWidgetAction(onAction, 'open-bookmark', { name, domain })
    if (url && isTauri()) {
      const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? url : `https://${url.replace(/^\/+/, '')}`
      void bridge.bookmarks
        .openUrl(normalized)
        .then(() => toast(`已在默认浏览器打开 ${domain}`))
        .catch((err: unknown) => toast(`打开书签失败：${String(err)}`, 'error'))
      return
    }
    toast(`已在默认浏览器打开 ${domain}`)
  }

  if (compact) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="grid h-full min-h-0 grid-cols-3 gap-1.5">
          {items.map((bookmark, index) => (
            <button
              key={bookmark.name}
              type="button"
              data-testid={`bookmark-item-${index}`}
              data-widget-action="open-bookmark"
              title={bookmark.domain}
              onClick={() => openBookmark(bookmark.name, bookmark.domain, 'url' in bookmark ? bookmark.url : undefined)}
              className="flex min-w-0 items-center gap-1.5 rounded-md border border-hairline-soft bg-surface-soft px-1.5 text-left transition-colors hover:bg-surface-card"
            >
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] bg-surface-card text-[11px] font-semibold text-ink">
                {bookmark.glyph}
              </span>
              <span className="min-w-0 flex-1 truncate text-[11.5px] leading-4 text-ink">{bookmark.name}</span>
            </button>
          ))}
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className={cn('grid h-full min-h-0 gap-1.5', grid4 ? 'grid-cols-4' : 'grid-cols-2')}>
        {items.map((bookmark, index) => (
          <button
            key={bookmark.name}
            type="button"
            data-testid={`bookmark-item-${index}`}
            data-widget-action="open-bookmark"
            title={bookmark.domain}
            onClick={() => openBookmark(bookmark.name, bookmark.domain, 'url' in bookmark ? bookmark.url : undefined)}
            className="flex min-w-0 items-center gap-2 rounded-md border border-hairline-soft bg-surface-soft px-2 text-left transition-colors hover:bg-surface-card"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-surface-card text-[12px] font-semibold text-ink">
              {bookmark.glyph}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] leading-4 text-ink">{bookmark.name}</span>
              <span className="block truncate text-[11px] leading-4 text-muted-soft">{bookmark.domain}</span>
            </span>
          </button>
        ))}
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   useful.startup-manager:startup-manager — 开机项概览
   -------------------------------------------------------------------------- */

export function StartupManagerWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [scans, setScans] = useState(0)
  const [liveSummary, setLiveSummary] = useState<{ total: number; enabled: number; risky: number } | null>(null)
  const summaryText = liveSummary ? `${liveSummary.total} 项 · ${liveSummary.enabled} 启用` : '24 项 · 13 启用'
  const riskText = liveSummary ? `${liveSummary.risky} 项需留意` : '3 项需留意'

  useEffect(() => {
    if (!isTauri()) return
    void bridge.startup
      .summary()
      .then((summary) => setLiveSummary(summary))
      .catch(() => undefined)
  }, [])

  const rescan = () => {
    setScans((count) => count + 1)
    fireWidgetAction(onAction, 'rescan-startup')
    toast('已重新扫描 24 个启动项')
    if (isTauri()) {
      void bridge.startup
        .scan()
        .then((items) => {
          const next = {
            total: items.length,
            enabled: items.filter((item) => item.enabled).length,
            risky: items.filter((item) => item.riskLevel !== 'none').length,
          }
          setLiveSummary(next)
          toast(`已重新扫描 ${next.total} 个启动项`)
        })
        .catch((err) => toast(`扫描启动项失败：${String(err)}`, 'error'))
    }
  }

  const button = (
    <button
      type="button"
      data-testid="startup-rescan"
      data-widget-action="rescan-startup"
      onClick={rescan}
      className={WIDGET_BUTTON_CLASS}
    >
      重新扫描
    </button>
  )

  if (width >= 2) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="ut-tnum type-display-sm leading-none text-ink">{summaryText}</div>
            <div className="mt-1 truncate text-[11.5px] leading-4 text-muted">
              {riskText} · 注册表 Run / 启动文件夹{scans > 0 ? ` · 已扫描 ${scans} 次` : ''}
            </div>
          </div>
          {button}
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 flex-col justify-between gap-1">
        <div>
          <div className="ut-tnum text-[22px] font-medium leading-7 text-ink">{summaryText}</div>
          <div className="text-[11.5px] leading-4 text-muted">{riskText}{scans > 0 ? ` · 已扫描 ${scans} 次` : ''}</div>
        </div>
        <div className="flex justify-end">{button}</div>
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   useful.hash-check:hash-check — 文件哈希快验
   -------------------------------------------------------------------------- */

export function HashCheckWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [file, setFile] = useState<string | null>(null)

  const pick = () => {
    setFile('useful-tool-setup.exe')
    fireWidgetAction(onAction, 'pick-file-hash', { file: 'useful-tool-setup.exe' })
    toast('已选择 useful-tool-setup.exe · 正在计算 SHA-256')
  }

  const button = (
    <button
      type="button"
      data-testid="hash-check-pick-file-hash"
      data-widget-action="pick-file-hash"
      onClick={pick}
      className={WIDGET_BUTTON_CLASS}
    >
      选择文件
    </button>
  )

  if (width >= 2) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium leading-5 text-ink">SHA-256 就绪</div>
            <div className="mt-1 truncate text-[11.5px] leading-4 text-muted">
              {file ? `已选择：${file}` : 'MD5 / SHA1 / SHA256 · 本地计算不上传'}
            </div>
          </div>
          {button}
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 flex-col justify-between gap-1">
        <div>
          <div className="text-[13px] font-medium leading-5 text-ink">SHA-256 就绪</div>
          <div className="truncate text-[11.5px] leading-4 text-muted">{file ?? 'MD5 · SHA1 · SHA256'}</div>
        </div>
        <div className="flex justify-end">{button}</div>
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   useful.lan-share:lan-share — 局域网快传
   -------------------------------------------------------------------------- */

const LAN_ADDRESS = '192.168.1.23'
const LAN_URL = 'http://192.168.1.23:4567'

export function LanShareWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [receiving, setReceiving] = useState(true)

  const toggleReceive = () => {
    const next = !receiving
    setReceiving(next)
    fireWidgetAction(onAction, 'toggle-receive', { enabled: next })
    toast(next ? '局域网快传接收已开启' : '局域网快传接收已关闭', 'info')
  }

  const copyAddress = () => {
    try {
      if (navigator.clipboard) void navigator.clipboard.writeText(LAN_URL).catch(() => undefined)
    } catch {
      /* clipboard unavailable in some webviews */
    }
    fireWidgetAction(onAction, 'copy-addr', { address: LAN_ADDRESS })
    toast(`已复制：${LAN_ADDRESS}`)
  }

  const buttons = (
    <div className="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        data-testid="lan-toggle-receive"
        data-widget-action="toggle-receive"
        aria-pressed={receiving}
        onClick={toggleReceive}
        className={WIDGET_BUTTON_CLASS}
      >
        {receiving ? '接收中' : '已停止'}
      </button>
      <button
        type="button"
        data-testid="lan-copy-addr"
        data-widget-action="copy-addr"
        onClick={copyAddress}
        className={WIDGET_BUTTON_CLASS}
      >
        复制地址
      </button>
    </div>
  )

  if (width >= 2) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="ut-tnum text-[15px] font-medium leading-5 text-ink">{LAN_ADDRESS}</div>
            <div className="mt-0.5 truncate text-[11.5px] leading-4 text-muted">
              {LAN_URL} · 3 台设备在线
            </div>
          </div>
          {buttons}
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 flex-col justify-between gap-1">
        <div className="flex items-center justify-between gap-2">
          <span className="ut-tnum text-[15px] font-medium leading-5 text-ink">{LAN_ADDRESS}</span>
          <span className="text-[11.5px] leading-4 text-muted">3 台设备在线</span>
        </div>
        {buttons}
      </div>
    </WidgetShell>
  )
}

/* --------------------------------------------------------------------------
   useful.qr-kit:qr-kit — 快捷二维码
   -------------------------------------------------------------------------- */

const QR_ROWS = ['1111111', '1001001', '1011001', '1000001', '1011101', '1000001', '1111111']

function QrPreview({ large = false }: { large?: boolean }) {
  const size = large ? 52 : 42
  return (
    <div
      data-testid="qr-kit-preview"
      aria-label="二维码预览"
      className="grid shrink-0 grid-cols-7 gap-[1px] rounded-sm border border-hairline bg-canvas p-1"
      style={{ width: size, height: size }}
    >
      {QR_ROWS.flatMap((row, rowIndex) =>
        row.split('').map((cell, colIndex) => (
          <span
            key={`${rowIndex}-${colIndex}`}
            style={{ backgroundColor: cell === '1' ? 'var(--c-fg)' : 'transparent' }}
          />
        )),
      )}
    </div>
  )
}

export function QrKitWidget({ definition, width, editing, onAction, onNavigate }: WidgetViewProps) {
  const { toast } = useApp()
  const [generated, setGenerated] = useState(false)

  const fromClipboard = () => {
    setGenerated(true)
    fireWidgetAction(onAction, 'from-clipboard', { source: 'clipboard' })
    toast('已从剪贴板生成二维码')
  }

  const button = (
    <button
      type="button"
      data-testid="qr-from-clipboard"
      data-widget-action="from-clipboard"
      onClick={fromClipboard}
      className={WIDGET_BUTTON_CLASS}
    >
      从剪贴板生成
    </button>
  )

  if (width >= 2) {
    return (
      <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
        <div className="flex h-full min-h-0 items-center gap-3">
          <QrPreview large />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[11.5px] leading-4 text-muted">
              {generated ? '已生成 · 来源：剪贴板' : '文本 / 链接一键生成二维码'}
            </div>
            <div className="mt-1">{button}</div>
          </div>
        </div>
      </WidgetShell>
    )
  }

  return (
    <WidgetShell definition={definition} onNavigate={onNavigate} editing={editing}>
      <div className="flex h-full min-h-0 items-center gap-3">
        <QrPreview />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[11.5px] leading-4 text-muted">
            {generated ? '已生成 · 剪贴板' : '剪贴板文本'}
          </div>
          {button}
        </div>
      </div>
    </WidgetShell>
  )
}

export const PLUGIN_WIDGET_COMPONENTS = {
  'useful.campus-auth:campus-auth': CampusAuthWidget,
  'useful.network-tools:network-tools': NetworkToolsWidget,
  'useful.video-downloader:video-downloader': VideoDownloaderWidget,
  'useful.ncm-unlock:ncm-unlock': NcmUnlockWidget,
  'useful.cloud-drive:cloud-drive': CloudDriveWidget,
  'useful.file-converter:file-converter': FileConverterWidget,
  'useful.bookmarks:bookmarks': BookmarksWidget,
  'useful.startup-manager:startup-manager': StartupManagerWidget,
  'useful.hash-check:hash-check': HashCheckWidget,
  'useful.lan-share:lan-share': LanShareWidget,
  'useful.qr-kit:qr-kit': QrKitWidget,
} satisfies Record<string, (props: WidgetViewProps) => unknown>
