import { useCallback, useEffect, useRef, useState } from 'react'
import { useApp } from '../lib/app-context'
import { isTauri } from '../lib/bridge'

/** 开屏总时长（入场 + 停留 + 淡出），落在 450–600ms 区间。 */
const SPLASH_TOTAL_MS = 500
/** 末尾淡出时长；与总时长共同决定卸载时刻。 */
const SPLASH_FADE_MS = 140

/**
 * Web 预览 / Playwright（navigator.webdriver） / 非 Tauri 环境直接跳过开屏，
 * 不阻塞 smoke；系统开启减少动态效果时同样跳过。
 */
export function shouldSkipSplash(): boolean {
  if (typeof window === 'undefined') return true
  if (!isTauri()) return true
  if (navigator.webdriver) return true
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return true
  return false
}

/**
 * Editorial 极简开屏：暖炭/浅米底色 + 品牌星标 + Useful Tool 字标 +
 * 极细珊瑚橙进度描边。点击任意处或 Esc 立即跳过，500ms 后平滑淡出卸载。
 */
export function SplashOverlay({ onDone }: { onDone: () => void }) {
  const { resolvedTheme } = useApp()
  const [leaving, setLeaving] = useState(false)
  const finishedRef = useRef(false)
  const dark = resolvedTheme === 'dark'

  const finish = useCallback(() => {
    if (finishedRef.current) return
    finishedRef.current = true
    onDone()
  }, [onDone])

  useEffect(() => {
    const fadeTimer = window.setTimeout(() => setLeaving(true), SPLASH_TOTAL_MS - SPLASH_FADE_MS)
    const doneTimer = window.setTimeout(finish, SPLASH_TOTAL_MS)
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      finish()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(fadeTimer)
      window.clearTimeout(doneTimer)
      window.removeEventListener('keydown', onKey)
    }
  }, [finish])

  const background = dark ? '#181715' : '#faf9f5'
  const ink = dark ? '#faf9f5' : '#141413'
  const track = dark ? 'rgba(250, 249, 245, 0.16)' : 'rgba(20, 20, 19, 0.12)'

  return (
    <div
      className={`ut-splash fixed inset-0 z-[100] flex select-none flex-col items-center justify-center${leaving ? ' ut-splash-leave' : ''}`}
      style={{ backgroundColor: background, color: ink }}
      onPointerDown={finish}
      onClick={finish}
      data-testid="splash-overlay"
      role="status"
      aria-live="polite"
    >
      <style>{`
        .ut-splash {
          opacity: 1;
          transition: opacity ${SPLASH_FADE_MS}ms ease-out;
          will-change: opacity;
        }
        .ut-splash-leave {
          opacity: 0;
          pointer-events: none;
        }
        .ut-splash-mark {
          animation: ut-splash-mark-in 260ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
        }
        .ut-splash-word {
          animation: ut-splash-word-in 280ms 70ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
        }
        .ut-splash-bar {
          transform-origin: left center;
          animation: ut-splash-fill ${SPLASH_TOTAL_MS}ms cubic-bezier(0.35, 0.1, 0.25, 1) both;
        }
        @keyframes ut-splash-mark-in {
          from {
            opacity: 0;
            transform: scale(0.92);
          }
          to {
            opacity: 1;
            transform: scale(1);
          }
        }
        @keyframes ut-splash-word-in {
          from {
            opacity: 0;
            transform: translateY(6px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
        @keyframes ut-splash-fill {
          from {
            transform: scaleX(0);
          }
          to {
            transform: scaleX(1);
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .ut-splash {
            transition: none;
          }
          .ut-splash-mark,
          .ut-splash-word,
          .ut-splash-bar {
            animation: none;
          }
        }
      `}</style>
      <div className="ut-splash-mark h-[52px] w-[52px]" aria-hidden>
        <svg viewBox="0 0 24 24" fill="none" className="h-full w-full">
          <g stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M12 2.5v19" />
            <path d="M2.5 12h19" />
            <path d="M5.3 5.3l13.4 13.4" />
            <path d="M18.7 5.3L5.3 18.7" />
          </g>
        </svg>
      </div>
      <div
        className="ut-splash-word mt-5 text-[26px] font-[500] tracking-[-0.02em]"
        style={{ fontFamily: 'var(--ut-font-display)' }}
      >
        Useful Tool
      </div>
      <div className="mt-7 h-px w-[132px] overflow-hidden rounded-pill" style={{ backgroundColor: track }}>
        <span className="ut-splash-bar block h-full w-full rounded-pill" style={{ backgroundColor: 'var(--ut-primary)' }} />
      </div>
      <span className="sr-only">正在启动 Useful Tool</span>
    </div>
  )
}
