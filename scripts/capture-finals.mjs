import { chromium } from 'playwright-core'
import path from 'node:path'
import { mkdirSync } from 'node:fs'

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:4173'
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const OUT = path.resolve('..', 'screenshots')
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

await browser.close()
console.log('done')
