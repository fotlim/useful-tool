import { chromium } from 'playwright-core'
import path from 'node:path'

const route = process.argv[2] || 'dashboard'
const out = process.argv[3] || path.resolve('..', 'screenshots', `dashboard.png`)
const theme = process.argv[4] || 'light'
const width = Number(process.argv[5] || 1440)
const height = Number(process.argv[6] || 900)
const fullPage = process.argv[7] === 'full'

const browser = await chromium.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
})
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
await page.addInitScript((t) => localStorage.setItem('ut-theme', t), theme)
await page.goto(`http://127.0.0.1:4173/#/${route}`, { waitUntil: 'networkidle' })
await page.waitForTimeout(600)
await page.screenshot({ path: out, fullPage })
console.log('saved', out)
await browser.close()
