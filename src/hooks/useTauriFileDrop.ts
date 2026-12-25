import { useEffect, useRef, useState } from 'react'
import { bridge, isTauri } from '../lib/bridge'

export interface TauriFileDropState {
  active: boolean
  position: { x: number; y: number } | null
}

/**
 * 统一监听 Tauri v2 原生文件拖拽的 enter/over/leave/drop 全状态，
 * 并把物理像素坐标按 devicePixelRatio 换算成 CSS 坐标。
 */
export function useTauriFileDrop(
  onDrop: (paths: string[]) => void,
  enabled = true,
): TauriFileDropState {
  const [state, setState] = useState<TauriFileDropState>({ active: false, position: null })
  const handlerRef = useRef(onDrop)
  handlerRef.current = onDrop

  useEffect(() => {
    if (!isTauri() || !enabled) return
    let disposed = false
    let unsubscribe: (() => void) | undefined
    const dpr = window.devicePixelRatio || 1
    void bridge
      .onDragDropEvent((payload) => {
        if (disposed) return
        if (payload.type === 'drop') {
          setState({ active: false, position: null })
          handlerRef.current(payload.paths)
          return
        }
        if (payload.type === 'leave') {
          setState({ active: false, position: null })
          return
        }
        const position = payload.position
          ? { x: payload.position.x / dpr, y: payload.position.y / dpr }
          : null
        setState({ active: true, position })
      })
      .then((off) => {
        if (disposed) off()
        else unsubscribe = off
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      unsubscribe?.()
    }
  }, [enabled])

  return state
}
