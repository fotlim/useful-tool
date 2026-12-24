import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/cormorant-garamond/latin-400.css'
import '@fontsource/cormorant-garamond/latin-500.css'
import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-500.css'
import '@fontsource/inter/latin-600.css'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import '@fontsource/noto-serif-sc/chinese-simplified-500.css'
import './index.css'
import App from './App'

// Phase 1.5：浏览器预览在首帧前恢复根缩放，避免从 100% 闪到已保存档位。Tauri 内由 WebView2 原生缩放接管。
try {
  const initialZoom = Number(localStorage.getItem('ut-zoom') ?? 100)
  if (!('__TAURI_INTERNALS__' in window) && [90, 100, 110, 115, 125].includes(initialZoom)) {
    document.documentElement.style.setProperty('zoom', String(initialZoom / 100))
  }
} catch {
  /* localStorage unavailable */
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
