import type { CSSProperties, ReactNode } from 'react'

export function RingGauge({
  value,
  size = 96,
  stroke = 8,
  color = 'var(--c-primary)',
  trackColor = 'var(--c-hairline)',
  children,
  ariaLabel,
}: {
  value: number
  size?: number
  stroke?: number
  color?: string
  trackColor?: string
  children?: ReactNode
  ariaLabel?: string
}) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(100, value))
  const offset = c - (clamped / 100) * c
  return (
    <div
      className="relative inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      role="img"
      aria-label={ariaLabel ?? `${value}%`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={trackColor} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          style={{ transition: 'stroke-dashoffset 700ms cubic-bezier(.2,.8,.2,1)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  )
}

export function Sparkline({
  data,
  width = 120,
  height = 36,
  color = 'var(--c-accent-teal)',
  fillOpacity = 0.16,
  className,
}: {
  data: number[]
  width?: number
  height?: number
  color?: string
  fillOpacity?: number
  className?: string
}) {
  if (data.length < 2) return null
  const max = Math.max(...data)
  const min = Math.min(...data)
  const span = max - min || 1
  const pts = data.map((v, i) => {
    const x = (i / (data.length - 1)) * width
    const y = height - 3 - ((v - min) / span) * (height - 8)
    return [x, y] as const
  })
  const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const area = `${line} L${width},${height} L0,${height} Z`
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className={className} aria-hidden>
      <path d={area} fill={color} opacity={fillOpacity} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function BarChart({
  data,
  width = 260,
  height = 80,
  color = 'var(--c-primary)',
  highlightIndex,
}: {
  data: number[]
  width?: number
  height?: number
  color?: string
  highlightIndex?: number
}) {
  const max = Math.max(...data, 1)
  const gap = 4
  const bw = (width - gap * (data.length - 1)) / data.length
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="w-full" preserveAspectRatio="none" aria-hidden>
      {data.map((v, i) => {
        const h = Math.max(2, (v / max) * (height - 4))
        return (
          <rect
            key={i}
            x={i * (bw + gap)}
            y={height - h}
            width={bw}
            height={h}
            rx={2}
            fill={i === highlightIndex ? 'var(--c-primary)' : color}
            opacity={i === highlightIndex ? 1 : 0.35}
          />
        )
      })}
    </svg>
  )
}

export function MiniBars({ values, className }: { values: number[]; className?: string }) {
  const max = Math.max(...values, 1)
  return (
    <div className={className} style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 20 }}>
      {values.map((v, i) => (
        <span
          key={i}
          style={{ width: 3, height: Math.max(2, (v / max) * 20), borderRadius: 1, background: 'var(--c-accent-teal)', opacity: 0.75 } as CSSProperties}
        />
      ))}
    </div>
  )
}
