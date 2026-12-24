/**
 * Phase 1.7 — PluginWidgetContract implementations for the 7 core cards and
 * all 11 plugin dashboard widgets, plus the whitelist-enforcing dispatcher.
 *
 * The host validates `actionId` against `WidgetDefinition.actions` before
 * calling `onAction`. `dispatchWidgetAction` mirrors that rule for callers
 * outside the React tree and records a small audit trail for verification.
 */

import type { PluginWidgetContract, WidgetSnapshotContext } from '../../lib/widget-sdk'
import { ALL_WIDGET_DEFINITIONS, getWidgetDefinition } from './widget-definitions'

type StateRecord = Record<string, unknown>
type StateHandler<S extends StateRecord> = (state: S, payload?: unknown) => S
const HANDLED_ACTIONS = new WeakMap<PluginWidgetContract<unknown>, Set<string>>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function indexFrom(payload: unknown): number | null {
  if (typeof payload === 'number' && Number.isInteger(payload)) return payload
  if (isRecord(payload) && typeof payload.index === 'number' && Number.isInteger(payload.index)) return payload.index
  return null
}

function stringField(payload: unknown, field: string): string | null {
  if (typeof payload === 'string') return payload
  if (isRecord(payload) && typeof payload[field] === 'string') return payload[field] as string
  return null
}

function makeContract<S extends StateRecord>(
  initial: S,
  handlers: Record<string, StateHandler<S>>,
): PluginWidgetContract<unknown> {
  let state: S = { ...initial }
  const contract: PluginWidgetContract<unknown> = {
    getSnapshot(ctx: WidgetSnapshotContext): unknown {
      return { ...state, size: ctx.size, visible: ctx.visible }
    },
    onAction(actionId: string, payload?: unknown): unknown {
      const handler = handlers[actionId]
      if (!handler) throw new Error(`E_WIDGET_ACTION_UNKNOWN: ${actionId}`)
      state = handler(state, payload)
      return { ok: true, actionId }
    },
    onResize(size) {
      state = { ...state, size } as S
    },
    onVisibilityChange(active) {
      state = { ...state, visible: active } as S
    },
  }
  HANDLED_ACTIONS.set(contract, new Set(Object.keys(handlers)))
  return contract
}

/* --------------------------------------------------------------------------
   Core widget contracts
   -------------------------------------------------------------------------- */

const coreProxyContract = makeContract(
  { schemaVersion: 1, mode: 'rule', latencyMs: 42, node: '香港 01 · IPLC', connected: true },
  {
    'set-mode': (state, payload) => {
      const mode = isRecord(payload) && typeof payload.mode === 'string' ? payload.mode : null
      if (!mode || !['rule', 'global', 'direct'].includes(mode)) return state
      return { ...state, mode }
    },
    'refresh-latency': (state) => ({ ...state, latencyMs: 42, refreshedAt: Date.now() }),
  },
)

const coreMemoryContract = makeContract(
  { schemaVersion: 1, percent: 37, totalGb: 31.9, usedGb: 11.8, released: false, freedGb: 0 },
  {
    'release-memory': (state) =>
      state.released
        ? state
        : { ...state, percent: 29.5, usedGb: 9.4, released: true, freedGb: 2.4, lastReleasedAt: Date.now() },
  },
)

const DOWNLOAD_TASK_NAMES = [
  'ubuntu-24.04.2-desktop-amd64.iso',
  'mihomo-latest-windows-amd64.zip',
  'Arch Linux 2024.12.01 x86_64.iso',
]
const DOWNLOAD_TASK_PROGRESS = [68, 42, 17]

const coreDownloadsContract = makeContract(
  {
    schemaVersion: 1,
    active: 3,
    tasks: DOWNLOAD_TASK_NAMES.map((name, index) => ({
      index,
      name,
      progress: DOWNLOAD_TASK_PROGRESS[index],
      paused: false,
    })),
  },
  {
    'toggle-task': (state, payload) => {
      const index = indexFrom(payload)
      if (index === null || index < 0 || index >= state.tasks.length) return state
      const tasks = state.tasks.map((task) => (task.index === index ? { ...task, paused: !task.paused } : task))
      return { ...state, tasks, active: tasks.filter((task) => !task.paused).length }
    },
  },
)

const coreClipboardContract = makeContract(
  { schemaVersion: 1, count: 6, lastPastedIndex: -1, lastPastedAt: 0 },
  {
    'paste-item': (state, payload) => {
      const index = indexFrom(payload)
      if (index === null) return state
      return { ...state, lastPastedIndex: index, lastPastedAt: Date.now() }
    },
  },
)

const platformComponentsContract = makeContract(
  {
    schemaVersion: 1,
    total: 7,
    running: 3,
    engines: [
      { id: 'mihomo', running: true },
      { id: 'aria2c', running: true },
      { id: 'openlist', running: true },
      { id: 'ytdlp', running: false },
      { id: 'ncmdump', running: false },
      { id: 'ffmpeg', running: false },
      { id: 'pandoc', running: false },
    ],
    lastCheckedAt: null as number | null,
  },
  {
    'run-health': (state) => ({ ...state, running: 3, lastCheckedAt: Date.now() }),
  },
)

const platformPluginsContract = makeContract(
  { schemaVersion: 1, total: 11, enabled: 11, lastOpenedAt: null as number | null },
  {
    'open-plugins': (state) => ({ ...state, lastOpenedAt: Date.now() }),
  },
)

const platformLogsContract = makeContract(
  { schemaVersion: 1, paused: false, lines: 8, lastToggledAt: null as number | null },
  {
    'pause-log': (state, payload) => {
      let next: boolean
      if (typeof payload === 'boolean') next = payload
      else if (isRecord(payload) && typeof payload.paused === 'boolean') next = payload.paused
      else next = !state.paused
      return { ...state, paused: next, lastToggledAt: Date.now() }
    },
  },
)

/* --------------------------------------------------------------------------
   Plugin widget contracts — every key from PLUGIN_META.dashboardWidgets
   -------------------------------------------------------------------------- */

const campusAuthContract = makeContract(
  {
    schemaVersion: 1,
    status: '已认证',
    authenticated: true,
    heartbeatSeconds: 28 as number | null,
    account: '10.14.23.87',
  },
  {
    reconnect: (state) => ({
      ...state,
      status: '已认证',
      authenticated: true,
      heartbeatSeconds: 28,
      lastReconnectAt: Date.now(),
    }),
    disconnect: (state) => ({
      ...state,
      status: '已断开',
      authenticated: false,
      heartbeatSeconds: null,
      lastDisconnectAt: Date.now(),
    }),
  },
)

const networkToolsContract = makeContract(
  { schemaVersion: 1, dnsCacheEntries: 128, hostsProfile: '默认', lastActionAt: 0 },
  {
    'flush-dns': (state) => ({ ...state, dnsCacheEntries: 0, lastActionAt: Date.now() }),
    'switch-hosts': (state, payload) => {
      const requested = isRecord(payload) && typeof payload.profile === 'string' ? payload.profile : null
      const hostsProfile = requested ?? (state.hostsProfile === '默认' ? '备用' : '默认')
      return { ...state, hostsProfile, lastActionAt: Date.now() }
    },
  },
)

const videoDownloaderContract = makeContract(
  {
    schemaVersion: 1,
    lastUrl: '',
    status: 'idle',
    formats: [] as string[],
    subtitleTracks: 0,
    lastParsedAt: 0,
  },
  {
    'quick-parse': (state, payload) => ({
      ...state,
      lastUrl: stringField(payload, 'url') ?? state.lastUrl,
      status: 'parsed',
      formats: ['1080p', '720p', '480p'],
      subtitleTracks: 2,
      lastParsedAt: Date.now(),
    }),
  },
)

const ncmUnlockContract = makeContract(
  { schemaVersion: 1, status: 'ready', lastFile: null as string | null, lastPickedAt: 0 },
  {
    'pick-ncm': (state, payload) => ({
      ...state,
      status: 'picked',
      lastFile: stringField(payload, 'file') ?? '未命名.ncm',
      lastPickedAt: Date.now(),
    }),
  },
)

const cloudDriveContract = makeContract(
  { schemaVersion: 1, webdavEnabled: true, address: '127.0.0.1:5244', mounts: 3, lastToggledAt: 0 },
  {
    'toggle-webdav': (state, payload) => {
      const next =
        isRecord(payload) && typeof payload.enabled === 'boolean' ? payload.enabled : !state.webdavEnabled
      return { ...state, webdavEnabled: next, lastToggledAt: Date.now() }
    },
  },
)

const fileConverterContract = makeContract(
  { schemaVersion: 1, status: 'idle', formats: ['MP4', 'MP3', 'PDF'], lastFile: null as string | null },
  {
    'pick-convert': (state, payload) => ({
      ...state,
      status: 'picked',
      lastFile: stringField(payload, 'file') ?? '待转换文件',
      lastPickedAt: Date.now(),
    }),
  },
)

const bookmarksContract = makeContract(
  {
    schemaVersion: 1,
    count: 8,
    lastOpened: null as { name: string; domain: string } | null,
    lastOpenedAt: 0,
  },
  {
    'open-bookmark': (state, payload) => {
      if (!isRecord(payload)) return state
      const name = typeof payload.name === 'string' ? payload.name : ''
      const domain = typeof payload.domain === 'string' ? payload.domain : ''
      return { ...state, lastOpened: { name, domain }, lastOpenedAt: Date.now() }
    },
  },
)

const startupManagerContract = makeContract(
  { schemaVersion: 1, total: 24, enabled: 13, needsAttention: 3, lastScanAt: null as number | null },
  {
    'rescan-startup': (state) => ({ ...state, total: 24, enabled: 13, lastScanAt: Date.now() }),
  },
)

const hashCheckContract = makeContract(
  {
    schemaVersion: 1,
    algorithm: 'SHA-256',
    status: '就绪',
    lastFile: null as string | null,
    lastPickedAt: 0,
  },
  {
    'pick-file-hash': (state, payload) => ({
      ...state,
      status: '已选择文件',
      lastFile: stringField(payload, 'file') ?? '未命名文件',
      lastPickedAt: Date.now(),
    }),
  },
)

const lanShareContract = makeContract(
  {
    schemaVersion: 1,
    receiving: true,
    address: '192.168.1.23',
    port: 4567,
    lastCopiedAt: 0,
    lastToggledAt: 0,
  },
  {
    'toggle-receive': (state, payload) => {
      const next = isRecord(payload) && typeof payload.enabled === 'boolean' ? payload.enabled : !state.receiving
      return { ...state, receiving: next, lastToggledAt: Date.now() }
    },
    'copy-addr': (state) => ({ ...state, lastCopiedAt: Date.now() }),
  },
)

const qrKitContract = makeContract(
  { schemaVersion: 1, generated: false, source: 'clipboard', lastGeneratedAt: null as number | null },
  {
    'from-clipboard': (state) => ({
      ...state,
      generated: true,
      source: 'clipboard',
      lastGeneratedAt: Date.now(),
    }),
  },
)

/* --------------------------------------------------------------------------
   Registry + whitelist dispatcher
   -------------------------------------------------------------------------- */

export const CORE_WIDGET_CONTRACTS: Record<string, PluginWidgetContract<unknown>> = {
  'core.proxy': coreProxyContract,
  'core.memory': coreMemoryContract,
  'core.downloads': coreDownloadsContract,
  'core.clipboard': coreClipboardContract,
  'platform.components': platformComponentsContract,
  'platform.plugins': platformPluginsContract,
  'platform.logs': platformLogsContract,
}

export const PLUGIN_WIDGET_CONTRACTS: Record<string, PluginWidgetContract<unknown>> = {
  'useful.campus-auth:campus-auth': campusAuthContract,
  'useful.network-tools:network-tools': networkToolsContract,
  'useful.video-downloader:video-downloader': videoDownloaderContract,
  'useful.ncm-unlock:ncm-unlock': ncmUnlockContract,
  'useful.cloud-drive:cloud-drive': cloudDriveContract,
  'useful.file-converter:file-converter': fileConverterContract,
  'useful.bookmarks:bookmarks': bookmarksContract,
  'useful.startup-manager:startup-manager': startupManagerContract,
  'useful.hash-check:hash-check': hashCheckContract,
  'useful.lan-share:lan-share': lanShareContract,
  'useful.qr-kit:qr-kit': qrKitContract,
}

export const WIDGET_CONTRACTS: Record<string, PluginWidgetContract<unknown>> = {
  ...CORE_WIDGET_CONTRACTS,
  ...PLUGIN_WIDGET_CONTRACTS,
}

export interface WidgetActionLogEntry {
  key: string
  actionId: string
  at: number
}

export const WIDGET_ACTION_LOG: WidgetActionLogEntry[] = []

export class WidgetActionPolicyError extends Error {
  readonly code = 'E_WIDGET_ACTION_FORBIDDEN'

  constructor(
    readonly key: string,
    readonly actionId: string,
    reason = 'action is not in the widget action whitelist',
  ) {
    super(`E_WIDGET_ACTION_FORBIDDEN: ${key} · ${actionId} (${reason})`)
    this.name = 'WidgetActionPolicyError'
  }
}

export function getWidgetContract(key: string): PluginWidgetContract<unknown> | undefined {
  return WIDGET_CONTRACTS[key]
}

export function getWidgetAuditLog(): WidgetActionLogEntry[] {
  return [...WIDGET_ACTION_LOG]
}

export function clearWidgetAuditLog(): void {
  WIDGET_ACTION_LOG.length = 0
}

/**
 * Runtime actions whitelist: reject anything the definition did not declare
 * before it reaches the contract, then record the call for smoke assertions.
 */
export async function dispatchWidgetAction(key: string, actionId: string, payload?: unknown): Promise<unknown> {
  const definition = getWidgetDefinition(key)
  if (!definition) throw new WidgetActionPolicyError(key, actionId, 'unknown widget key')
  if (!definition.actions.includes(actionId)) {
    throw new WidgetActionPolicyError(key, actionId, 'action is not in the widget action whitelist')
  }
  const contract = WIDGET_CONTRACTS[key]
  if (!contract) throw new WidgetActionPolicyError(key, actionId, 'widget contract missing')
  WIDGET_ACTION_LOG.push({ key, actionId, at: Date.now() })
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('useful-tool://widget-action', { detail: { key, actionId, payload } }))
  }
  return contract.onAction(actionId, payload)
}

/** Alias kept for callers that prefer the invoke spelling. */
export const invokeWidgetAction = dispatchWidgetAction

/** Guard used by development smoke checks: every definition has a contract and every action a handler. */
export function getWidgetContractCoverage(): { missingContracts: string[]; missingActions: string[] } {
  const missingContracts: string[] = []
  const missingActions: string[] = []
  for (const definition of ALL_WIDGET_DEFINITIONS) {
    const contract = WIDGET_CONTRACTS[definition.key]
    if (!contract) {
      missingContracts.push(definition.key)
      continue
    }
    const handled = HANDLED_ACTIONS.get(contract)
    for (const actionId of definition.actions) {
      if (!handled?.has(actionId)) missingActions.push(`${definition.key}:${actionId}`)
    }
  }
  return { missingContracts, missingActions }
}
