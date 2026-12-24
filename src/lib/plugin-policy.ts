import type { PluginTrustMode } from './app-config'

export type PluginOrigin = 'builtin' | 'local'
export type PluginCapabilityScope = 'sandbox' | 'native'

export interface PluginPolicySubject {
  origin: PluginOrigin
  capabilityScope?: PluginCapabilityScope
  nativeBindings?: string[]
}

/**
 * 前端侧与 Rust `PluginPolicy` 保持同义的策略判定（仅用于镜像 UI 状态）。
 * Rust `plugins.rs` 是真实执行边界的权威；这里为浏览器回退和管理台展示提供同一规则：
 *  - permissive：全部通过格式/权限白名单校验的插件一视同仁；
 *  - strict：仅 builtin 可用 native/nativeBindings，local 申请 native 一律拦截。
 */
export function pluginPolicyViolation(subject: PluginPolicySubject, mode: PluginTrustMode): string | null {
  if (mode !== 'strict') return null
  if (subject.origin === 'builtin') return null
  const scope = subject.capabilityScope ?? 'sandbox'
  const bindings = subject.nativeBindings ?? []
  if (scope !== 'native' && bindings.length === 0) return null
  const detail = bindings.length > 0 ? bindings.join(', ') : '未声明 nativeBindings'
  return `严格隔离策略拦截：外部插件申请了原生能力（${scope} · ${detail}）`
}

export function isPluginBlocked(subject: PluginPolicySubject, mode: PluginTrustMode): boolean {
  return pluginPolicyViolation(subject, mode) !== null
}

export const PLUGIN_TRUST_MODE_COPY: Record<PluginTrustMode, { label: string; short: string; description: string }> = {
  permissive: {
    label: '个人宽松模式',
    short: '个人宽松',
    description: '所有通过格式与权限白名单校验的插件一视同仁，本地插件也可声明并启用 native / nativeBindings。适合个人自用、信任本机插件。',
  },
  strict: {
    label: '严格隔离模式',
    short: '严格隔离',
    description: '仅预装 builtin 插件可使用 native 与 nativeBindings；外部 local 插件申请原生能力会被拦截并标记策略错误。适合未来公开分享、安装未知插件。',
  },
}
