import { chromium } from 'playwright-core'
import path from 'node:path'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:4173'
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'screenshots')
mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch({ executablePath: EDGE, headless: true })
const light = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
await light.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
await dark.addInitScript(() => localStorage.setItem('ut-theme', 'dark'))

let pendingShot = null

async function open(ctx, route) {
  const page = await ctx.newPage()
  await page.goto(`${BASE}/#/${route}`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(500)
  return page
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, name) })
  console.log('saved', name)
  await page.close()
}

const ROUTES = [
  ['01-dashboard-light', 'dashboard', light],
  ['02-dashboard-dark', 'dashboard', dark],
  ['03-campus-auth', 'campus-auth', light],
  ['04-proxy', 'proxy', light],
  ['05-network-tools', 'network-tools', light],
  ['06-downloader', 'downloader', light],
  ['07-video', 'video', light],
  ['08-ncm-unlock', 'ncm', light],
  ['09-cloud-drive', 'cloud', light],
  ['10-converter', 'converter', light],
  ['11-bookmarks', 'bookmarks', light],
  ['12-clipboard', 'clipboard', light],
  ['13-memory-cleaner', 'memory', light],
  ['14-startup', 'startup', light],
  ['15-plugins', 'plugins', light],
  ['16-plugin-hash', 'plugin-hash', light],
  ['17-plugin-lan', 'plugin-lan', light],
  ['18-plugin-qr', 'plugin-qr', light],
  ['19-components', 'components', light],
  ['20-logs', 'logs', light],
  ['21-settings-light', 'settings', light],
  ['22-settings-dark', 'settings', dark],
  ['23-design-system', 'design-system', light],
]

for (const [name, route, ctx] of ROUTES) {
  const page = await open(ctx, route)
  await shot(page, `${name}.png`)
}

// Interaction-state shots (light context)
{
  const page = await open(light, 'dashboard')
  await page.keyboard.press('Control+K')
  await page.locator('[data-testid="command-input"]').fill('代理')
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(OUT, '24-command-palette.png') })
  console.log('saved', '24-command-palette.png')
  await page.close()
}
{
  const page = await open(light, 'video')
  await page.locator('input').first().fill('https://www.bilibili.com/video/BV1GJ411x7h7')
  await page.getByRole('button', { name: '解析链接' }).click()
  await page.waitForTimeout(1300)
  await shot(page, '25-video-parsed.png')
}
{
  const page = await open(light, 'bookmarks')
  await page.getByRole('button', { name: '开始扫描' }).click()
  await page.waitForTimeout(2400)
  await shot(page, '26-bookmarks-scan.png')
}
{
  const page = await open(light, 'ncm')
  await page.locator('text=把 .ncm 文件拖到这里').first().click()
  await page.waitForTimeout(300)
  await shot(page, '27-ncm-added.png')
}
{
  const page = await open(light, 'converter')
  await page.getByRole('button', { name: '选择文件', exact: true }).click()
  await page.waitForTimeout(300)
  await shot(page, '28-converter-queue.png')
}
{
  const page = await open(light, 'components')
  await page.locator('[data-testid="component-download-ffmpeg"]').click()
  await page.waitForTimeout(500)
  await shot(page, '29-components-downloading.png')
}
{
  const page = await open(light, 'downloader')
  await page.getByText('ubuntu-24.04.2-desktop-amd64.iso').first().click()
  await page.waitForTimeout(300)
  await shot(page, '30-downloader-drawer.png')
}
{
  const page = await open(light, 'plugin-hash')
  await page.locator('[data-testid="hash-dropzone"]').click()
  await page.waitForTimeout(400)
  await shot(page, '31-plugin-hash-result.png')
}
{
  const page = await open(light, 'logs')
  await page.locator('[data-testid="log-search"]').fill('心跳')
  await page.waitForTimeout(300)
  await shot(page, '32-log-filter.png')
}
{
  const page = await open(light, 'memory')
  await page.getByRole('button', { name: '一键释放内存' }).first().click()
  await page.waitForTimeout(1400)
  await shot(page, '33-memory-released.png')
}

// Phase 1.5 key-upgrade shots
{
  const page = await open(light, 'plugins')
  await page.screenshot({ path: path.join(OUT, '38-phase15-plugins-management.png') })
  console.log('saved', '38-phase15-plugins-management.png')
  await page.getByRole('tab', { name: '开发与规范' }).click()
  await page.waitForTimeout(250)
  await shot(page, '42-phase15-plugin-dev-spec.png')
}
{
  const page = await open(light, 'dashboard')
  await page.evaluate(() => {
    const nav = document.querySelector('aside nav')
    nav.style.scrollBehavior = 'auto'
    document.querySelector('[data-testid="extensions-group-toggle"]')?.scrollIntoView({ block: 'center' })
  })
  await page.waitForTimeout(200)
  await shot(page, '39-phase15-extensions-sidebar.png')
}
{
  const page = await open(light, 'components')
  await page.locator('[data-testid="component-config-aria2c"]').click()
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(OUT, '40-phase15-engine-settings-drawer.png') })
  console.log('saved', '40-phase15-engine-settings-drawer.png')
  await page.close()
}
{
  const page = await open(light, 'settings')
  await page.locator('[data-testid="zoom-125"]').click()
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(OUT, '41-phase15-zoom-125.png') })
  console.log('saved', '41-phase15-zoom-125.png')
  await page.locator('[data-testid="zoom-100"]').click()
  await page.waitForTimeout(150)
  await page.close()
}
{
  const page = await open(light, 'downloader')
  await page.getByRole('button', { name: '新建任务' }).first().click()
  await page.waitForTimeout(200)
  await page.locator('[data-testid="curl-input"]').fill(
    "curl 'https://example.com/files/archive.zip' -H 'Referer: https://example.com/page' -H 'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64)' -H 'Authorization: Bearer demo-token' -b 'sid=abc123; theme=light'",
  )
  await page.locator('[data-testid="curl-parse-button"]').click()
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(OUT, '43-phase15-curl-preview.png') })
  console.log('saved', '43-phase15-curl-preview.png')
  await page.close()
}
{
  const page = await open(light, 'memory')
  await page.screenshot({ path: path.join(OUT, '44-phase15-memory-areas.png') })
  console.log('saved', '44-phase15-memory-areas.png')
  await page.close()
}

// Phase 1.6 key-upgrade shots
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'dashboard')
  await page.screenshot({ path: path.join(OUT, '45-phase16-sidebar-slots.png') })
  console.log('saved', '45-phase16-sidebar-slots.png')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1600 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'plugins')
  await page.screenshot({ path: path.join(OUT, '46-phase16-plugins-center.png') })
  console.log('saved', '46-phase16-plugins-center.png')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'settings')
  await page.locator('[data-testid="plugin-trust-current"]').scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  await page.screenshot({ path: path.join(OUT, '47-phase16-plugin-trust-mode.png') })
  console.log('saved', '47-phase16-plugin-trust-mode.png')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'settings')
  await page.locator('[data-testid="plugin-trust-strict"]').click()
  await page.waitForTimeout(200)
  await page.goto(`${BASE}/#/plugins`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(400)
  await page.locator('[data-testid="install-plugin-button"]').click()
  await page.waitForTimeout(150)
  await page.locator('[data-testid="plugin-install-path"]').fill('D:/UsefulTool/plugins/evil-native/manifest.json')
  await page.selectOption('[data-testid="plugin-install-scope"]', 'native')
  await page.locator('[data-testid="confirm-install-plugin"]').click()
  await page.waitForTimeout(300)
  await page.locator('[data-testid="plugin-policy-blocked-local-evil-native"]').scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  await page.screenshot({ path: path.join(OUT, '48-phase16-strict-blocked-local.png') })
  console.log('saved', '48-phase16-strict-blocked-local.png')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'plugins')
  await page.locator('[data-testid="plugin-toggle-campus-auth"]').click()
  await page.locator('[data-testid="plugin-toggle-bookmarks"]').click()
  await page.waitForTimeout(200)
  await page.goto(`${BASE}/#/dashboard`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(350)
  await page.screenshot({ path: path.join(OUT, '49-phase16-dashboard-adaptive.png') })
  console.log('saved', '49-phase16-dashboard-adaptive.png')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'components')
  await page.screenshot({ path: path.join(OUT, '50-phase16-components-ownership.png') })
  console.log('saved', '50-phase16-components-ownership.png')
  await page.close()
  await ctx.close()
}

// Phase 1.7 Bento workbench key shots
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'dashboard')
  await page.screenshot({ path: path.join(OUT, '51-phase17-bento-light.png') })
  console.log('saved', '51-phase17-bento-light.png')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'dark'))
  const page = await open(ctx, 'dashboard')
  await page.screenshot({ path: path.join(OUT, '52-phase17-bento-dark.png') })
  console.log('saved', '52-phase17-bento-dark.png')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'dashboard')
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(250)
  const handle = await page.locator('[data-testid="drag-handle-core-proxy"]').boundingBox()
  await page.mouse.move(handle.x + 12, handle.y + 12)
  await page.mouse.down()
  await page.waitForTimeout(250)
  await page.mouse.move(handle.x + 292, handle.y + 12, { steps: 8 })
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(OUT, '53-phase17-edit-drag-ghost.png') })
  console.log('saved', '53-phase17-edit-drag-ghost.png')
  await page.mouse.up()
  await page.waitForTimeout(150)
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'dashboard')
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(250)
  const handle = await page.locator('[data-testid="resize-handle-core-proxy"]').boundingBox()
  const cx = handle.x + handle.width - 4
  const cy = handle.y + handle.height - 4
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.waitForTimeout(250)
  await page.mouse.move(cx + 280, cy, { steps: 10 })
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(OUT, '54-phase17-resize-badge.png') })
  console.log('saved', '54-phase17-resize-badge.png')
  await page.mouse.up()
  await page.waitForTimeout(150)
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'dashboard')
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(200)
  await page.locator('[data-testid="card-style-button-core-proxy"]').click()
  await page.waitForTimeout(200)
  await page.locator('[data-testid="card-surface-coral"]').click()
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(OUT, '55-phase17-card-style-panel.png') })
  console.log('saved', '55-phase17-card-style-panel.png')
  await page.keyboard.press('Escape')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'dashboard')
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(200)
  await page.locator('[data-testid="bento-beauty-button"]').click()
  await page.waitForTimeout(200)
  await page.locator('[data-testid="bento-backdrop-dot-grid"]').click()
  await page.waitForTimeout(200)
  await page.screenshot({ path: path.join(OUT, '56-phase17-canvas-beauty-panel.png') })
  console.log('saved', '56-phase17-canvas-beauty-panel.png')
  await page.keyboard.press('Escape')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1600 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'dashboard')
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(200)
  await page.locator('[data-testid="bento-add-button"]').click()
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(OUT, '57-phase17-card-library.png') })
  console.log('saved', '57-phase17-card-library.png')
  await page.keyboard.press('Escape')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'plugins')
  const toggles = await page.locator('[data-testid^="plugin-toggle-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))
  for (const id of toggles) {
    await page.locator(`[data-testid="${id}"]`).click()
    await page.waitForTimeout(25)
  }
  await page.waitForTimeout(3000)
  await page.goto(`${BASE}/#/dashboard`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(500)
  await page.screenshot({ path: path.join(OUT, '58-phase17-zero-plugin.png') })
  console.log('saved', '58-phase17-zero-plugin.png')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'dashboard')
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(200)
  await page.locator('[data-testid="bento-beauty-button"]').click()
  await page.waitForTimeout(200)
  await page.locator('[data-testid="bento-preset-telemetry"]').click()
  await page.waitForTimeout(250)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(200)
  await page.screenshot({ path: path.join(OUT, '59-phase17-telemetry-preset.png') })
  console.log('saved', '59-phase17-telemetry-preset.png')
  await page.close()
  await ctx.close()
}

// Phase 1.8 edit chrome fix + dynamic tray configurator + optional extension
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'dashboard')
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(OUT, '60-phase18-edit-chrome.png') })
  console.log('saved', '60-phase18-edit-chrome.png')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'settings')
  await page.locator('[data-testid="tray-menu-configurator"]').scrollIntoViewIfNeeded()
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(OUT, '61-phase18-tray-configurator.png') })
  console.log('saved', '61-phase18-tray-configurator.png')
  await page.locator('[data-testid="tray-preview-more"]').click()
  await page.waitForTimeout(200)
  await page.screenshot({ path: path.join(OUT, '62-phase18-tray-more-expanded.png') })
  console.log('saved', '62-phase18-tray-more-expanded.png')
  await page.close()
  await ctx.close()
}
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1 })
  await ctx.addInitScript(() => localStorage.setItem('ut-theme', 'light'))
  const page = await open(ctx, 'components')
  await page.locator('[data-testid="component-extension-translucenttb"]').scrollIntoViewIfNeeded()
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(OUT, '63-phase18-translucenttb-extension.png') })
  console.log('saved', '63-phase18-translucenttb-extension.png')
  await page.close()
  await ctx.close()
}

await browser.close()
console.log('done')
