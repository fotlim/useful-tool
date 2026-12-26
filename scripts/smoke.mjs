import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { chromium } from 'playwright-core'

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:4173'
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const WALLPAPER_UI_HTML = readFileSync(new URL('../plugins-packages/wallpaper/ui/index.html', import.meta.url), 'utf8')
const WALLPAPER_WIDGET_HTML = readFileSync(
  new URL('../plugins-packages/wallpaper/widgets/daily-wallpaper.html', import.meta.url),
  'utf8',
)

function readHtmlTree(root) {
  const files = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, root)
    if (entry.isDirectory()) files.push(...readHtmlTree(path))
    else if (entry.name.endsWith('.html')) files.push(readFileSync(path, 'utf8'))
  }
  return files
}

const ROUTES = [
  'dashboard', 'campus-auth', 'proxy', 'network-tools', 'downloader', 'video', 'ncm',
  'cloud', 'converter', 'bookmarks', 'clipboard', 'memory', 'startup',
  'plugins', 'plugin-hash', 'plugin-lan', 'plugin-qr', 'components', 'logs', 'settings',
]

let passed = 0
let failed = 0
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ✓ ${name}`)
  } catch (err) {
    failed += 1
    console.error(`  ✗ ${name}\n    ${process.env.SMOKE_DEBUG ? String(err.stack || err) : String(err).split('\n')[0]}`)
  }
}

const browser = await chromium.launch({ executablePath: EDGE, headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
const page = await context.newPage()
await page.route(/https:\/\/(cn\.bing\.com|www\.bing\.com|wallhaven\.cc|w\.wallhaven\.cc|th\.wallhaven\.cc)\/.*/, (route) =>
  route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><rect width="16" height="9" fill="#cc785c"/></svg>',
  }),
)
await page.addInitScript(() => {
  window.__utWidgetActions = []
  window.addEventListener('useful-tool://widget-action', (event) => {
    window.__utWidgetActions.push(event.detail)
  })
})
const consoleErrors = []
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e}`))
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(`console: ${m.text()}`)
})

const go = async (route) => {
  await page.goto(`${BASE}/#/${route}`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(180)
}
const bodyText = () => page.locator('body').innerText()
const has = async (text) => (await bodyText()).includes(text)

console.log('\n[1] 全路由加载')
for (const route of ROUTES) {
  await test(`route #/${route}`, async () => {
    await go(route)
    const h1 = (await page.locator('h1').first().innerText()).trim()
    assert.ok(h1.length > 1, 'missing h1')
    assert.ok(!(await has('此页面将在下一批任务中完成')), 'placeholder still here')
    assert.ok(await has('Useful Tool'), 'brand missing')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    assert.equal(overflow, false, 'horizontal overflow')
  })
}

console.log('\n[2] 主题切换')
await test('顶栏一键切换 light→dark→refresh persists→light', async () => {
  await page.evaluate(() => localStorage.setItem('ut-theme', 'light'))
  await go('dashboard')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light')
  await page.locator('[data-testid="quick-theme-toggle"]').click()
  await page.waitForTimeout(80)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  await page.reload({ waitUntil: 'networkidle' })
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  await page.locator('[data-testid="quick-theme-toggle"]').click()
  await page.waitForTimeout(80)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light')
})
await test('设置页三主题卡可即时换肤', async () => {
  await go('settings')
  await page.locator('[data-testid="theme-dark"]').click()
  await page.waitForTimeout(80)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  await page.locator('[data-testid="theme-light"]').click()
  await page.waitForTimeout(80)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light')
})

console.log('\n[3] Ctrl K 命令面板')
await test('Ctrl+K → 输入 书签 → Enter → 书签管理', async () => {
  await go('dashboard')
  await page.keyboard.press('Control+K')
  await page.locator('[data-testid="command-input"]').waitFor({ state: 'visible', timeout: 2000 })
  await page.locator('[data-testid="command-input"]').fill('书签')
  await page.waitForTimeout(200)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
  assert.ok(page.url().includes('#/bookmarks'))
  assert.ok((await page.locator('h1').first().innerText()).includes('书签管理'))
})
await test('Ctrl+K 三类索引：dl 命中下载器与系统代理、daili 命中系统代理、sq 命中书签管理', async () => {
  await go('dashboard')
  await page.keyboard.press('Control+K')
  const input = page.locator('[data-testid="command-input"]')
  await input.waitFor({ state: 'visible', timeout: 2000 })

  await input.fill('dl')
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-palette-item="downloader"]').count(), 1, 'dl should hit downloader')
  assert.equal(await page.locator('[data-palette-item="proxy"]').count(), 1, 'dl should hit proxy')
  assert.equal(await page.locator('[data-testid="command-group-page"]').count(), 1)

  await input.fill('daili')
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-palette-item="proxy"]').count(), 1, 'daili should hit proxy')

  await input.fill('xiazai')
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-palette-item="downloader"]').count(), 1, 'xiazai should hit downloader')

  await input.fill('sq')
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-palette-item="bookmarks"]').count(), 1, 'sq should hit bookmarks')

  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-testid="command-palette"]').count(), 0, 'Escape should close palette')
})
await test('Ctrl+K ArrowDown + Enter 执行页面跳转，最近使用置顶展示', async () => {
  await go('dashboard')
  await page.keyboard.press('Control+K')
  const input = page.locator('[data-testid="command-input"]')
  await input.waitFor({ state: 'visible', timeout: 2000 })
  await input.fill('wang')
  await page.waitForFunction(() => document.querySelectorAll('[role="option"]').length >= 2, null, { timeout: 2000 })
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(
    () => {
      const active = document.querySelector('[role="option"][aria-selected="true"]')
      const id = active?.getAttribute('data-palette-item') || ''
      return Boolean(id) && !id.startsWith('action-')
    },
    null,
    { timeout: 2000 },
  )
  const selected = page.locator('[role="option"][aria-selected="true"]')
  const selectedId = await selected.getAttribute('data-palette-item')
  assert.ok(selectedId && !selectedId.startsWith('action-'), 'ArrowDown should move highlight to a page item')
  await page.keyboard.press('Enter')
  await page.waitForFunction((id) => window.location.hash === `#/${id}`, selectedId, { timeout: 3000 })
  await page.locator('h1').first().waitFor({ state: 'visible', timeout: 2000 })
  assert.ok(page.url().includes(`#/${selectedId}`), `Enter should navigate to ${selectedId}`)
  assert.ok((await page.locator('h1').first().innerText()).length > 1)

  await page.keyboard.press('Control+K')
  await page.locator('[data-testid="command-input"]').waitFor({ state: 'visible', timeout: 2000 })
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="command-input"]')?.value ?? null) === '',
    null,
    { timeout: 2000 },
  )
  await page.waitForTimeout(120)
  const recent = page.locator('[data-testid="command-group-recent"]')
  assert.equal(await recent.count(), 1, 'recent group should be visible when query is empty')
  assert.equal(await recent.locator(`[data-palette-item="${selectedId}"]`).count(), 1, 'executed item should appear in recent')
  await page.keyboard.press('Escape')
})
await test('Ctrl+K 执行主题切换动作后 html dataset 变化', async () => {
  await page.evaluate(() => localStorage.setItem('ut-theme', 'light'))
  await go('dashboard')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light')
  await page.keyboard.press('Control+K')
  const input = page.locator('[data-testid="command-input"]')
  await input.waitFor({ state: 'visible', timeout: 2000 })
  await input.fill('深色主题')
  await page.waitForTimeout(120)
  const themeAction = page.locator('[data-palette-item="action-theme-toggle"]')
  assert.equal(await themeAction.count(), 1)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(150)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  assert.ok(page.url().includes('#/dashboard'), 'theme action should not switch page')
  await page.locator('[data-testid="quick-theme-toggle"]').click()
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light')
})
await test('Ctrl+K 再次打开后 Esc 关闭', async () => {
  await go('dashboard')
  await page.keyboard.press('Control+K')
  await page.locator('[data-testid="command-palette"]').waitFor({ state: 'visible', timeout: 2000 })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-testid="command-palette"]').count(), 0)
})

console.log('\n[4] 校园网认证状态机')
await test('立即认证 → 认证中 → 已认证 → 模拟断网 → 恢复网络', async () => {
  await go('campus-auth')
  await page.getByRole('button', { name: '立即认证' }).click()
  await page.waitForTimeout(120)
  assert.ok(await has('认证中'))
  await page.waitForTimeout(1100)
  assert.ok(await has('已认证'))
  await page.getByRole('button', { name: '模拟断网' }).click()
  await page.waitForTimeout(150)
  assert.ok(await has('已断网'))
  await page.getByRole('button', { name: '恢复网络' }).click()
  await page.waitForTimeout(1100)
  assert.ok(await has('已认证'))
})
await test('校园网高级网络选项默认折叠 → 展开后探活/网卡控件可见', async () => {
  await go('dashboard')
  await go('campus-auth')
  const toggle = page.locator('[data-testid="campus-advanced-toggle"]')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await page.locator('[data-testid="campus-probe-url"]').count(), 0)
  assert.equal(await page.locator('[data-testid="campus-nic-select"]').count(), 0)
  await toggle.click()
  await page.waitForTimeout(100)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await page.locator('[data-testid="campus-probe-url"]').count(), 1)
  assert.equal(await page.locator('[data-testid="campus-nic-select"]').count(), 1)
  assert.equal((await page.locator('[data-testid="campus-nic-select"] option').first().innerText()).trim(), '自动选择')
})

console.log('\n[5] 网络工具 / 下载器 / 网页视频')
await test('网络工具：端口占用 tab 看到 Sidecar 端口', async () => {
  await go('network-tools')
  await page.getByRole('tab', { name: /端口占用/ }).click()
  await page.waitForTimeout(200)
  assert.ok(await has('7890'))
  assert.ok(await has('Sidecar') || await has('本应用'))
})
await test('下载器：新建任务弹窗可开可关', async () => {
  await go('downloader')
  await page.getByRole('button', { name: '新建任务' }).first().click()
  await page.waitForTimeout(150)
  assert.ok((await page.locator('[role="dialog"]').count()) >= 1)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  assert.equal(await page.locator('[role="dialog"]').count(), 0)
})
await test('网页视频：填链接 → 解析 → 解析成功', async () => {
  await go('video')
  await page.locator('input').first().fill('https://www.bilibili.com/video/BV1GJ411x7h7')
  await page.getByRole('button', { name: '解析链接' }).click()
  await page.waitForTimeout(1300)
  assert.ok(await has('解析成功'))
  assert.ok(await has('选择清晰度'))
})

console.log('\n[6] 书签扫描 / 内存释放 / 组件下载')
await test('书签管理：开始扫描 → 扫描完成 toast', async () => {
  await go('bookmarks')
  await page.getByRole('button', { name: '开始扫描' }).click()
  await page.waitForTimeout(2400)
  assert.ok(await has('扫描完成'))
})
await test('内存清理：一键释放 → 29.5%', async () => {
  await go('memory')
  await page.getByRole('button', { name: '一键释放内存' }).first().click()
  await page.waitForTimeout(1300)
  assert.ok(await has('29.5%'))
})
await test('组件管理：点击 ffmpeg 下载 → 出现下载任务', async () => {
  await go('components')
  await page.locator('[data-testid="component-download-ffmpeg"]').click()
  await page.waitForTimeout(500)
  assert.ok(await has('下载任务'))
  assert.ok((await page.locator('[data-testid="download-task-ffmpeg"]').count()) >= 1)
})

console.log('\n[7] 日志筛选 / 插件 / 哈希')
await test('日志中心：搜索「心跳」后条数变少', async () => {
  await go('logs')
  const before = await page.locator('[data-testid="log-count"]').innerText()
  await page.locator('[data-testid="log-search"]').fill('心跳')
  await page.waitForTimeout(250)
  const after = await page.locator('[data-testid="log-count"]').innerText()
  assert.notEqual(before, after)
  assert.ok(after.includes('显示'))
})
await test('插件中心 → 打开 文件哈希校验 → 点击拖拽区出哈希', async () => {
  await go('plugins')
  await page.locator('[data-testid="plugin-open-hash"]').click()
  await page.waitForTimeout(300)
  assert.ok((await page.locator('h1').first().innerText()).includes('文件哈希校验'))
  await page.locator('[data-testid="hash-dropzone"]').click()
  await page.waitForTimeout(350)
  assert.ok(await has('SHA256'))
  assert.ok(await has('MD5'))
})
await test('二维码：输入 → 生成 → 已生成 25×25 矩阵', async () => {
  await go('plugin-qr')
  await page.locator('[data-testid="qr-textarea"]').fill('https://useful.tool')
  await page.locator('[data-testid="qr-generate"]').click()
  await page.waitForTimeout(200)
  assert.ok(await has('已生成二维码 · 25 × 25 矩阵'))
})

console.log('\n[8] Phase 0 定稿微调专项')

await test('Bento 三语义材质：control 暖米 / telemetry 暖炭（.bg-surface-dark）/ content 细描边，浅深色均成立', async () => {
  await page.evaluate(() => localStorage.setItem('ut-theme', 'light'))
  await go('dashboard')
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(600)
  const readSurfaces = () =>
    page.evaluate(() =>
      ['core.proxy', 'core.memory', 'core.downloads'].map((key) => {
        const el = document.querySelector(`[data-widget-key="${key}"]`)
        const c = getComputedStyle(el)
        return { key, surface: el.getAttribute('data-surface'), bg: c.backgroundColor, color: c.color, border: c.borderTopWidth }
      }),
    )
  let s = await readSurfaces()
  assert.equal(s[0].surface, 'cream')
  assert.equal(s[0].bg, 'rgb(239, 233, 222)')
  assert.equal(s[1].surface, 'dark')
  assert.equal(s[1].bg, 'rgb(31, 30, 27)')
  assert.equal(s[1].color, 'rgb(250, 249, 245)')
  assert.equal(s[2].surface, 'outline')
  assert.equal(s[2].bg, 'rgb(250, 249, 245)')
  assert.equal(s[2].border, '1px')

  await page.evaluate(() => localStorage.setItem('ut-theme', 'dark'))
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(800)
  s = await readSurfaces()
  assert.equal(s[0].bg, 'rgb(37, 35, 32)')
  assert.equal(s[0].color, 'rgb(250, 249, 245)')
  assert.equal(s[1].bg, 'rgb(31, 30, 27)')
  assert.equal(s[1].color, 'rgb(250, 249, 245)')
  assert.equal(s[2].bg, 'rgb(24, 23, 21)')
  assert.equal(s[2].color, 'rgb(250, 249, 245)')
  await page.evaluate(() => localStorage.setItem('ut-theme', 'light'))
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(300)
})

await test('暖炭 .bg-surface-dark 卡片：surface-dark-soft 底 + 1px hairline outline + 白字对比语义', async () => {
  await go('dashboard')
  const dark = await page.evaluate(() => {
    const el = document.querySelector('[data-widget-key="core.memory"]')
    const c = getComputedStyle(el)
    const leaf = [...el.querySelectorAll('span,div')].find((x) => (x.textContent || '').includes('37%') && x.children.length <= 1)
    return { bg: c.backgroundColor, width: c.outlineWidth, style: c.outlineStyle, color: c.outlineColor, text: c.color, leaf: leaf ? getComputedStyle(leaf).color : '' }
  })
  assert.equal(dark.bg, 'rgb(31, 30, 27)')
  assert.equal(dark.width, '1px')
  assert.equal(dark.style, 'solid')
  assert.ok(dark.color.includes('250, 249, 245') && dark.color.includes('0.14'))
  assert.equal(dark.text, 'rgb(250, 249, 245)')
  assert.equal(dark.leaf, 'rgb(250, 249, 245)')
})

await test('KPI 数值：全部 display 字号启用 lining-nums tabular-nums', async () => {
  await go('dashboard')
  const values = await page.evaluate(() =>
    [...document.querySelectorAll('.type-display-xl, .type-display-lg, .type-display-md, .type-display-sm')].map(
      (el) => getComputedStyle(el).fontVariantNumeric,
    ),
  )
  assert.ok(values.length > 0)
  assert.ok(values.every((v) => v.includes('lining-nums') && v.includes('tabular-nums')))
})

await test('1440×900 侧边栏：暖灰细滚动导航可达 + 核心引擎卡固定贴底', async () => {
  await go('dashboard')
  const side = await page.evaluate(() => {
    const nav = document.querySelector('aside nav')
    const card = document.querySelector('[data-testid="core-engine-card"]')
    const ns = getComputedStyle(nav)
    const cr = card.getBoundingClientRect()
    return {
      overflowY: ns.overflowY,
      scrollbarWidth: ns.scrollbarWidth,
      scroll: nav.scrollHeight,
      client: nav.clientHeight,
      cardBottom: cr.bottom,
      viewport: innerHeight,
    }
  })
  assert.equal(side.overflowY, 'auto')
  assert.equal(side.scrollbarWidth, 'thin')
  assert.ok(side.scroll > side.client, 'navigation should scroll internally when pinned plugins exist')
  assert.ok(side.cardBottom <= side.viewport)
  for (const id of ['plugins', 'components', 'logs', 'settings']) {
    const it = await page.evaluate((id) => {
      const nav = document.querySelector('aside nav')
      nav.style.scrollBehavior = 'auto'
      const el = document.querySelector(`[data-nav="${id}"]`)
      el.scrollIntoView({ block: 'center' })
      const nr = nav.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)
      const card = document.querySelector('[data-testid="core-engine-card"]').getBoundingClientRect()
      return { id, inside: r.top >= nr.top && r.bottom <= nr.bottom, hit: el.contains(hit), cardBottom: card.bottom }
    }, id)
    assert.deepEqual(it, { ...it, inside: true, hit: true, cardBottom: side.cardBottom }, `sidebar ${it.id}`)
  }
})

await test('Bento 默认数据自洽：8 张卡上墙、1 个释放入口；37% ↔ 11.8 / 31.9；默认通用问候语', async () => {
  await go('dashboard')
  const state = await page.evaluate(() => {
    const text = document.body.innerText
    return {
      h1: document.querySelector('h1')?.innerText.trim(),
      releaseButtons: [...document.querySelectorAll('main button')].filter((b) => (b.textContent || '').includes('释放')).length,
      n37: (text.match(/37%/g) || []).length,
      nmem: (text.match(/11\.8 \/ 31\.9/g) || []).length,
      nspeed: (text.match(/12\.7 MB\/s/g) || []).length,
      ndl: (text.match(/活跃下载/g) || []).length,
      cards: document.querySelectorAll('[data-widget-key]').length,
    }
  })
  assert.equal(state.h1, '你好，欢迎回来。')
  assert.equal(state.releaseButtons, 1)
  assert.equal(state.n37, 1)
  assert.equal(state.nmem, 1)
  assert.equal(state.nspeed, 1)
  assert.equal(state.ndl, 1)
  assert.equal(state.cards, 8)
})

await test('工作台问候语可在设置里配置并持久化', async () => {
  await go('settings')
  const input = page.locator('[data-testid="dashboard-greeting-input"]')
  await input.waitFor({ state: 'visible', timeout: 2000 })
  assert.equal(await input.inputValue(), '你好，欢迎回来。')
  await input.fill('早上好，测试者。')
  await go('dashboard')
  assert.equal(await page.locator('h1').first().innerText(), '早上好，测试者。')
  await page.evaluate(() => localStorage.removeItem('ut-greeting'))
  await page.reload({ waitUntil: 'networkidle' })
  assert.equal(await page.locator('h1').first().innerText(), '你好，欢迎回来。')
})

console.log('\n[9] Phase 1.5 交互升级专项')

await test('界面缩放：5 档齐全，默认 100%，选 110% 有 Toast 且刷新持久化', async () => {
  await go('settings')
  for (const z of [90, 100, 110, 115, 125]) assert.equal(await page.locator(`[data-testid="zoom-${z}"]`).count(), 1)
  assert.equal(await page.locator('[data-testid="zoom-100"]').getAttribute('aria-checked'), 'true')
  assert.ok((await bodyText()).includes('Ctrl + = / Ctrl + - / Ctrl + 0 复位'))
  await page.locator('[data-testid="zoom-110"]').click()
  await page.waitForTimeout(160)
  assert.equal(await page.evaluate(() => document.documentElement.style.zoom), '1.1')
  assert.equal(await page.evaluate(() => localStorage.getItem('ut-zoom')), '110')
  assert.ok((await bodyText()).includes('界面缩放：110%'))
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(250)
  assert.equal(await page.evaluate(() => document.documentElement.style.zoom), '1.1')
  assert.equal(await page.locator('[data-testid="zoom-110"]').getAttribute('aria-checked'), 'true')
  await page.locator('[data-testid="zoom-100"]').click()
  await page.waitForTimeout(120)
  assert.equal(await page.evaluate(() => document.documentElement.style.zoom), '1')
})

await test('缩放快捷键：Ctrl + = 放大、Ctrl + - 缩小、Ctrl + 0 复位并 Toast', async () => {
  await go('dashboard')
  await page.keyboard.press('Control+=')
  await page.waitForTimeout(120)
  assert.equal(await page.evaluate(() => localStorage.getItem('ut-zoom')), '110')
  assert.ok((await bodyText()).includes('界面缩放：110%'))
  await page.keyboard.press('Control+=')
  await page.waitForTimeout(120)
  assert.equal(await page.evaluate(() => localStorage.getItem('ut-zoom')), '115')
  await page.keyboard.press('Control+0')
  await page.waitForTimeout(120)
  assert.equal(await page.evaluate(() => localStorage.getItem('ut-zoom')), '100')
  await page.keyboard.press('Control+-')
  await page.waitForTimeout(120)
  assert.equal(await page.evaluate(() => localStorage.getItem('ut-zoom')), '90')
  await page.keyboard.press('Control+0')
  await page.waitForTimeout(120)
  assert.equal(await page.evaluate(() => localStorage.getItem('ut-zoom')), '100')
})

  await test('115% / 125% 缩放：全部 20 条路由无横向溢出，核心引擎卡仍可见', async () => {
  for (const z of [115, 125]) {
    await go('settings')
    await page.locator(`[data-testid="zoom-${z}"]`).click()
    await page.waitForTimeout(120)
    for (const route of ROUTES) {
      await go(route)
      const state = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="core-engine-card"]')?.getBoundingClientRect()
        return { scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, cardIn: !card || card.bottom <= innerHeight + 1 }
      })
      assert.ok(state.scrollW <= state.innerW + 1, `${route} overflows at ${z}% (${state.scrollW}/${state.innerW})`)
      assert.ok(state.cardIn, `${route} core engine card not visible at ${z}%`)
    }
  }
  await go('settings')
  await page.locator('[data-testid="zoom-100"]').click()
  await page.waitForTimeout(120)
})

await test('字体舒适度：正文 15px、caption 13.5px，最小文字字号 ≥12px', async () => {
  await go('dashboard')
  const fonts = await page.evaluate(() => {
    const sizes = [...document.querySelectorAll('main *')]
      .filter((el) => el.children.length === 0 && (el.textContent || '').trim())
      .map((el) => parseFloat(getComputedStyle(el).fontSize))
      .filter((n) => !Number.isNaN(n))
    const probe = document.createElement('div')
    probe.className = 'type-caption'
    probe.style.position = 'absolute'
    probe.style.visibility = 'hidden'
    document.body.appendChild(probe)
    const caption = getComputedStyle(probe).fontSize
    probe.remove()
    return { body: getComputedStyle(document.body).fontSize, caption, min: Math.min(...sizes) }
  })
  assert.equal(fonts.body, '15px')
  assert.equal(fonts.caption, '13.5px')
  assert.ok(fonts.min >= 12, `min font ${fonts.min}`)
})

await test('新版插件中心：双 Tab · 唯一珊瑚橙主按钮 · 无营销横幅/三栏/满宽打开按钮', async () => {
  await go('plugins')
  const tabs = await page.locator('[role="tab"]').allInnerTexts()
  assert.deepEqual(tabs, ['已安装', '开发与规范'])
  const primaryTexts = await page.evaluate(() =>
    [...document.querySelectorAll('main button')]
      .filter((b) => b.innerText.trim() && getComputedStyle(b).backgroundColor === 'rgb(204, 120, 92)')
      .map((b) => b.innerText.trim()),
  )
  assert.deepEqual(primaryTexts, ['安装本地插件'])
  const text = await bodyText()
  assert.ok(!text.includes('扩展，不割裂'))
  assert.ok(!text.includes('三步接入'))
  assert.equal(await page.locator('[data-testid^="plugin-row-"]').count(), 11)
  assert.equal(await page.locator('[data-testid="plugin-open-hash"]').count(), 1)
  assert.equal(await page.locator('[data-testid="plugin-uninstall-hash"]').count(), 0)
  assert.equal(await page.locator('[data-testid="plugin-row-campus-auth"]').count(), 1)
  assert.equal(await page.locator('[data-testid="plugin-mount-campus-auth"]').innerText(), '→ 网络中心')
  assert.equal(await page.locator('[data-testid^="plugin-capability-"]').count(), 7)
})

await test('插件中心搜索/筛选：关键词命中 11→1，已固定/已禁用与分组组合筛选真实生效', async () => {
  await go('plugins')
  await page.locator('[data-testid="plugin-search"]').fill('二维码')
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-testid^="plugin-row-"]').count(), 1)
  assert.equal(await page.locator('[data-testid="plugin-row-qr"]').count(), 1)
  for (const [keyword, short] of [['drcom', 'campus-auth'], ['死链', 'bookmarks'], ['ncmdump', 'ncm'], ['qrcode', 'qr']]) {
    await page.locator('[data-testid="plugin-search"]').fill(keyword)
    await page.waitForTimeout(100)
    assert.equal(await page.locator('[data-testid^="plugin-row-"]').count(), 1, keyword)
    assert.equal(await page.locator(`[data-testid="plugin-row-${short}"]`).count(), 1, keyword)
  }
  await page.locator('[data-testid="plugin-search"]').fill('不存在的插件-xyz')
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-testid="plugin-search-empty"]').count(), 1)
  await page.locator('[data-testid="plugin-search"]').fill('')
  await page.waitForTimeout(80)
  for (const [groupId, count] of [['all', 11], ['network', 2], ['media', 2], ['files', 3], ['system', 1], ['extra', 3]]) {
    await page.locator(`[data-testid="plugin-group-${groupId}"]`).click()
    await page.waitForTimeout(70)
    assert.equal(await page.locator('[data-testid^="plugin-row-"]').count(), count, `group ${groupId}`)
  }
  await page.locator('[data-testid="plugin-group-all"]').click()
  await page.locator('[data-testid="plugin-filter-pinned"]').click()
  assert.equal(await page.locator('[data-testid^="plugin-row-"]').count(), 11)
  await page.locator('[data-testid="plugin-filter-disabled"]').click()
  assert.equal(await page.locator('[data-testid="plugin-search-empty"]').count(), 1)
  await page.locator('[data-testid="plugin-filter-all"]').click()
})

await test('插件图钉实时联动：取消固定移除侧栏但 Ctrl K 可直达；禁用自动回插件中心；折叠持久化', async () => {
  await go('plugins')
  assert.equal(await page.locator('[data-plugin-nav]').count(), 11)
  await page.locator('[data-testid="plugin-pin-hash"]').click()
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-plugin-nav]').count(), 10)
  assert.equal(await page.locator('[data-plugin-nav="plugin-hash"]').count(), 0)
  await page.keyboard.press('Control+K')
  await page.locator('[data-testid="command-input"]').fill('文件哈希校验')
  await page.waitForTimeout(150)
  assert.equal(await page.locator('[data-palette-item="plugin-hash"]').count(), 1)
  await page.keyboard.press('Escape')
  await page.locator('[data-testid="plugin-pin-hash"]').click()
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-plugin-nav]').count(), 11)

  await page.locator('[data-testid="plugin-toggle-lan"]').click()
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-plugin-nav="plugin-lan"]').count(), 0)
  await page.locator('[data-testid="plugin-filter-disabled"]').click()
  assert.equal(await page.locator('[data-testid^="plugin-row-"]').count(), 1)
  await page.locator('[data-testid="plugin-filter-all"]').click()
  await page.goto(`${BASE}/#/plugin-lan`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(500)
  assert.equal((await page.locator('h1').first().innerText()).trim(), '插件中心')
  await page.locator('[data-testid="plugin-toggle-lan"]').click()
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-plugin-nav]').count(), 11)

  await page.locator('[data-testid="nav-group-toggle-extra"]').click()
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-testid="nav-group-toggle-extra"]').getAttribute('aria-expanded'), 'false')
  assert.equal(await page.locator('[data-plugin-nav="plugin-hash"]').count(), 0)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(350)
  assert.equal(await page.locator('[data-testid="nav-group-toggle-extra"]').getAttribute('aria-expanded'), 'false')
  await page.locator('[data-testid="nav-group-toggle-extra"]').click()
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-plugin-nav]').count(), 11)
})

await test('插件 Manifest 详情含 defaultPinned；开发与规范 Tab 含六项 v1.1 权限与 allowedHosts', async () => {
  await go('plugins')
  await page.locator('[data-testid="plugin-manifest-hash"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-testid="plugin-manifest-drawer"]').count(), 1)
  assert.ok((await bodyText()).includes('"defaultPinned": true'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  await page.getByRole('tab', { name: '开发与规范' }).click()
  await page.waitForTimeout(150)
  assert.equal(await page.locator('[data-testid="plugin-dev-panel"]').count(), 1)
  const devText = await bodyText()
  for (const p of ['overlay.window', 'input.global_shortcut', 'input.monitor', 'clipboard.guard', 'vault.fs', 'http.proxy', 'allowedHosts', 'Host IPC SDK', 'v1.2', 'sidebar.group', 'capabilityScope', 'nativeBindings', 'keywords', 'PluginPolicy', 'PermissivePersonalPolicy', 'StrictSandboxPolicy', 'pluginTrustMode', 'origin']) {
    assert.ok(devText.includes(p), `dev tab missing ${p}`)
  }
  await page.getByRole('tab', { name: '已安装' }).click()
})

await test('组件管理：全局仓库目录 + 7 行本机 exe 路径覆盖/恢复托管路径', async () => {
  await go('settings')
  const settingsRoot = page.locator('[data-testid="settings-component-root-input"]')
  assert.equal(await settingsRoot.inputValue(), 'bin')
  await settingsRoot.fill('D:\\UsefulTool\\bin')
  await page.waitForTimeout(120)
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ut-config-v1')).componentRoot), 'D:\\UsefulTool\\bin')
  await go('components')
  assert.equal(await page.locator('[data-testid="component-root-input"]').inputValue(), 'D:\\UsefulTool\\bin')
  for (const id of ['mihomo', 'aria2c', 'openlist', 'ytdlp', 'ncmdump', 'ffmpeg', 'pandoc']) {
    assert.equal(await page.locator(`[data-testid="component-path-${id}"]`).count(), 1, id)
  }
  const p = page.locator('[data-testid="component-path-ffmpeg"]')
  await p.fill('C:\\Tools\\ffmpeg.exe')
  await page.waitForTimeout(120)
  const row = page.locator('[data-testid="component-row-ffmpeg"]')
  assert.ok((await row.innerText()).includes('C:\\Tools\\ffmpeg.exe'))
  assert.ok((await row.innerText()).includes('本机路径'))
  await page.locator('[data-testid="component-restore-ffmpeg"]').click()
  await page.waitForTimeout(120)
  assert.equal(await p.inputValue(), '')
  await page.locator('[data-testid="component-root-input"]').fill('bin')
  await page.waitForTimeout(120)
})

await test('统一引擎设置抽屉：组件行打开 → 高级 Tab code-window 编辑持久化 → 恢复默认', async () => {
  await go('components')
  await page.locator('[data-testid="component-config-ffmpeg"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-testid="engine-settings-drawer"]').count(), 1)
  let text = await bodyText()
  assert.ok(text.includes('常用图形化设置'))
  assert.ok(text.includes('高级与原始配置'))
  assert.ok(text.includes('硬件加速偏好'))
  await page.getByRole('tab', { name: '高级与原始配置' }).click()
  await page.waitForTimeout(120)
  assert.ok((await bodyText()).includes('自定义附加启动参数'))
  assert.ok((await page.locator('[data-testid="engine-raw-config"]').inputValue()).includes('FFmpeg'))
  await page.locator('[data-testid="engine-raw-config"]').fill('# custom raw\n-y')
  await page.waitForTimeout(120)
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ut-config-v1')).engineAdvanced.ffmpeg.rawConfig), '# custom raw\n-y')
  await page.locator('[data-testid="engine-restore-default"]').click()
  await page.waitForTimeout(120)
  assert.ok((await page.locator('[data-testid="engine-raw-config"]').inputValue()).includes('FFmpeg'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-testid="engine-settings-drawer"]').count(), 0)
})

await test('引擎设置双入口：六个业务页右上角均有按钮；7 引擎核心选项齐全 + Tracker 同步计数', async () => {
  await go('downloader')
  await page.locator('[data-testid="engine-settings-aria2c"]').click()
  await page.waitForTimeout(200)
  const expected = {
    mihomo: ['混合端口', '外部控制端口', 'DNS 模式', 'TUN 协议栈', 'GeoIP 更新源', 'GeoSite 更新源'],
    aria2c: ['运行模式', 'RPC 地址', '最大同时下载数', '单任务分片数', '全局下载限速', 'BT Tracker 自动订阅', '一键同步 Tracker', '自定义 User-Agent', '端口冲突自动检测与顺延'],
    openlist: ['监听端口', 'WebDAV 开关', 'WebDAV 路径前缀', '管理员密码初始化 / 重置'],
    ytdlp: ['文件命名模板', '代理策略', '浏览器 Cookies 读取', '本地 cookies.txt', '默认封装格式', '自动嵌入字幕'],
    ncmdump: ['输出目录', '同名文件策略', '保留元数据', '保留专辑封面', '并发线程数'],
    ffmpeg: ['硬件加速偏好', '线程上限', '预设质量档位'],
    pandoc: ['硬件加速偏好', '线程上限', '预设质量档位'],
  }
  for (const [engine, labels] of Object.entries(expected)) {
    await page.selectOption('[data-testid="engine-drawer-engine-select"]', engine)
    await page.waitForTimeout(120)
    const drawerText = await page.locator('[data-testid="engine-settings-drawer"]').innerText()
    for (const label of labels) assert.ok(drawerText.includes(label), `${engine} missing ${label}`)
  }
  await page.selectOption('[data-testid="engine-drawer-engine-select"]', 'aria2c')
  await page.waitForTimeout(120)
  const before = await page.locator('[data-testid="aria2-tracker-count"]').innerText()
  await page.locator('[data-testid="aria2-sync-trackers"]').click()
  await page.waitForTimeout(120)
  assert.notEqual(await page.locator('[data-testid="aria2-tracker-count"]').innerText(), before)
  assert.ok((await page.locator('[data-testid="aria2-tracker-count"]').innerText()).includes('186'))
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  for (const [route, id] of [['proxy', 'mihomo'], ['downloader', 'aria2c'], ['video', 'ytdlp'], ['ncm', 'ncmdump'], ['cloud', 'openlist'], ['converter', 'ffmpeg']]) {
    await go(route)
    assert.equal(await page.locator(`[data-testid="engine-settings-${id}"]`).count(), 1, route)
  }
  await go('proxy')
  await page.locator('[data-testid="engine-settings-mihomo"]').click()
  await page.waitForTimeout(200)
  assert.ok((await page.locator('[data-testid="engine-settings-drawer"]').innerText()).includes('混合端口'))
  await page.keyboard.press('Escape')
})

await test('下载器 cURL：解析出 URL / Referer / User-Agent / Authorization / Cookie 并回填预览', async () => {
  await go('downloader')
  await page.getByRole('button', { name: '新建任务' }).first().click()
  await page.waitForTimeout(150)
  const curl = "curl 'https://example.com/files/archive.zip' -H 'Referer: https://example.com/page' -H 'User-Agent: Mozilla/5.0 Test' -H 'Authorization: Bearer abc123' -b 'sid=xyz; theme=dark'"
  await page.locator('[data-testid="curl-input"]').fill(curl)
  await page.locator('[data-testid="curl-parse-button"]').click()
  await page.waitForTimeout(180)
  assert.equal(await page.locator('[data-testid="curl-preview"]').count(), 1)
  assert.equal(await page.locator('[data-testid="curl-preview-url"]').innerText(), 'https://example.com/files/archive.zip')
  assert.ok((await page.locator('[data-testid="curl-preview-referer"]').innerText()).includes('example.com/page'))
  assert.ok((await page.locator('[data-testid="curl-preview-user-agent"]').innerText()).includes('Mozilla/5.0 Test'))
  assert.equal(await page.locator('[data-testid="curl-preview-authorization"]').innerText(), 'Bearer abc123')
  assert.equal(await page.locator('[data-testid="curl-preview-cookie"]').innerText(), 'sid=xyz; theme=dark')
  await page.getByRole('button', { name: '开始下载' }).click()
  await page.waitForTimeout(200)
  assert.ok((await bodyText()).includes('archive.zip'))
})

await test('内存清理五区域：默认全选，取消后持久化，恢复后可一键释放 29.5%', async () => {
  await go('memory')
  const ids = ['working_set', 'system_file_cache', 'standby_list', 'low_priority_standby_list', 'modified_page_list']
  for (const id of ids) assert.equal(await page.locator(`[data-testid="memory-area-${id}"]`).getAttribute('aria-pressed'), 'true')
  assert.ok((await bodyText()).includes('已选 5 / 5 个区域'))
  await page.locator('[data-testid="memory-area-low_priority_standby_list"]').click()
  await page.waitForTimeout(150)
  assert.equal(await page.locator('[data-testid="memory-area-low_priority_standby_list"]').getAttribute('aria-pressed'), 'false')
  assert.ok((await bodyText()).includes('已选 4 / 5 个区域'))
  assert.ok(!JSON.parse(await page.evaluate(() => localStorage.getItem('ut-config-v1'))).memoryClean.areas.includes('low_priority_standby_list'))
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(300)
  assert.equal(await page.locator('[data-testid="memory-area-low_priority_standby_list"]').getAttribute('aria-pressed'), 'false')
  await page.locator('[data-testid="memory-area-low_priority_standby_list"]').click()
  await page.waitForTimeout(120)
  await page.getByRole('button', { name: '一键释放内存' }).first().click()
  await page.waitForTimeout(1300)
  assert.ok((await bodyText()).includes('29.5%'))
  assert.ok((await bodyText()).includes('已释放 2.4 GB'))
})

console.log('\n[10] Phase 1.6 模块边界与插件信任策略专项')

await test('侧栏模块边界：5 核常驻置顶 + 11 预装插件归入五业务槽，无独立扩展插件组', async () => {
  await go('dashboard')
  const groups = await page.evaluate(() =>
    [...document.querySelectorAll('[data-nav-group]')].map((group) => [
      group.getAttribute('data-nav-group'),
      [...group.querySelectorAll('[data-nav]')].map((item) => item.getAttribute('data-nav')),
    ]),
  )
  assert.deepEqual(groups, [
    ['workspace', ['dashboard']],
    ['network', ['proxy', 'campus-auth', 'network-tools']],
    ['media', ['downloader', 'video', 'ncm']],
    ['files', ['clipboard', 'cloud', 'converter', 'bookmarks']],
    ['system', ['memory', 'startup']],
    ['extra', ['plugin-hash', 'plugin-lan', 'plugin-qr']],
    ['platform', ['plugins', 'components', 'logs', 'settings']],
  ])
  assert.equal(await page.locator('[data-core-nav]').count(), 9)
  assert.equal(await page.locator('[data-plugin-nav]').count(), 11)
  assert.equal(await page.locator('[data-testid="extensions-group"]').count(), 0)
  assert.ok(!(await bodyText()).includes('扩展插件'))
  await go('plugins')
  assert.equal(await page.locator('[data-testid^="plugin-mount-"]').count(), 11)
  assert.equal(await page.locator('[data-testid="plugin-mount-campus-auth"]').innerText(), '→ 网络中心')
  assert.equal(await page.locator('[data-testid="plugin-mount-cloud"]').innerText(), '→ 文件与效率')
  assert.equal(await page.locator('[data-testid^="plugin-capability-"]').count(), 7)
  assert.equal(await page.locator('[data-testid="plugin-capability-bookmarks"]').count(), 0)
})

await test('五个业务分组标题均可折叠并持久化，重新加载后保持折叠', async () => {
  await go('dashboard')
  for (const id of ['network', 'media', 'files', 'system', 'extra']) {
    const toggle = page.locator(`[data-testid="nav-group-toggle-${id}"]`)
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    await toggle.click()
    await page.waitForTimeout(80)
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    assert.equal(await page.locator(`[data-nav-group="${id}"] [data-nav]`).count(), 0, id)
  }
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(300)
  for (const id of ['network', 'media', 'files', 'system', 'extra']) {
    assert.equal(await page.locator(`[data-testid="nav-group-toggle-${id}"]`).getAttribute('aria-expanded'), 'false')
  }
  for (const id of ['network', 'media', 'files', 'system', 'extra']) {
    await page.locator(`[data-testid="nav-group-toggle-${id}"]`).click()
    await page.waitForTimeout(50)
  }
  assert.equal(await page.locator('[data-plugin-nav]').count(), 11)
})

await test('keywords → Ctrl K 按 drcom 检索并直达；取消固定仍可搜索结果进入插件页', async () => {
  await go('plugins')
  await page.locator('[data-testid="plugin-pin-campus-auth"]').click()
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-plugin-nav="campus-auth"]').count(), 0)
  await go('dashboard')
  await page.keyboard.press('Control+K')
  await page.locator('[data-testid="command-input"]').fill('drcom')
  await page.waitForTimeout(150)
  assert.equal(await page.locator('[data-palette-item="campus-auth"]').count(), 1)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(350)
  assert.ok(page.url().includes('#/campus-auth'))
  assert.equal((await page.locator('h1').first().innerText()).trim(), '校园网认证')
  await go('plugins')
  await page.locator('[data-testid="plugin-pin-campus-auth"]').click()
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-plugin-nav="campus-auth"]').count(), 1)
})

await test('插件信任模式：设置页开关/双模式卡可切换并持久化，状态胶囊直达设置', async () => {
  await go('settings')
  assert.equal(await page.locator('[data-testid="plugin-trust-permissive"]').getAttribute('aria-checked'), 'true')
  assert.ok((await bodyText()).includes('个人宽松模式'))
  assert.ok((await bodyText()).includes('严格隔离模式'))
  assert.ok((await bodyText()).includes('PermissivePersonalPolicy'))
  assert.ok((await bodyText()).includes('StrictSandboxPolicy'))
  assert.equal(await page.locator('[data-testid="plugin-trust-switch"]').count(), 0)
  await page.locator('[data-testid="plugin-trust-strict"]').click()
  await page.waitForTimeout(180)
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ut-config-v1')).pluginTrustMode), 'strict')
  assert.ok((await bodyText()).includes('已切换为「严格隔离模式」'))
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(300)
  assert.equal(await page.locator('[data-testid="plugin-trust-strict"]').getAttribute('aria-checked'), 'true')
  await go('plugins')
  assert.ok((await page.locator('[data-testid="plugin-trust-status"]').innerText()).includes('严格隔离模式'))
  assert.equal(await page.locator('[data-testid^="plugin-origin-"]').count(), 11)
  assert.equal((await page.locator('[data-testid="plugin-origin-campus-auth"]').innerText()).trim(), '预装')
  assert.ok((await bodyText()).includes('已启用 11'))
  await page.locator('[data-testid="plugin-trust-status"]').click()
  await page.waitForTimeout(350)
  assert.equal((await page.locator('h1').first().innerText()).trim(), '全局设置')
  await page.locator('[data-testid="plugin-trust-permissive"]').click()
  await page.waitForTimeout(150)
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ut-config-v1')).pluginTrustMode), 'permissive')
  await go('plugins')
  assert.ok((await page.locator('[data-testid="plugin-trust-status"]').innerText()).includes('个人宽松模式'))
  assert.equal(await page.locator('[data-testid^="plugin-origin-"]').count(), 0)
})

await test('严格隔离策略：native 外部插件在预检阶段被拦截并高亮原因', async () => {
  await go('settings')
  await page.locator('[data-testid="plugin-trust-strict"]').click()
  await page.waitForTimeout(180)
  await go('plugins')
  await page.locator('[data-testid="install-plugin-button"]').click()
  await page.waitForTimeout(150)
  await page.locator('[data-testid="plugin-install-path"]').fill('D:/UsefulTool/plugins/evil-native/manifest.json')
  await page.locator('[data-testid="plugin-inspect-button"]').click()
  await page.locator('[data-testid="plugin-inspect-result"]').waitFor({ state: 'visible', timeout: 3000 })
  assert.equal(await page.locator('[data-testid="plugin-inspect-policy-error"]').count(), 1)
  assert.ok((await page.locator('[data-testid="plugin-inspect-policy-error"]').innerText()).includes('StrictSandboxPolicy'))
  assert.equal(await page.locator('[data-testid="confirm-install-plugin"]').isDisabled(), true)
  await page.keyboard.press('Escape')
  await go('settings')
  await page.locator('[data-testid="plugin-trust-permissive"]').click()
  await page.waitForTimeout(150)
})

await test('跨页联动：禁用校园网/书签插件 → 侧栏+Bento 校园/书签卡隐藏自动紧凑、托盘预览隐藏', async () => {
  await go('plugins')
  await page.locator('[data-testid="plugin-toggle-campus-auth"]').click()
  await page.locator('[data-testid="plugin-toggle-bookmarks"]').click()
  await page.waitForTimeout(150)
  await go('dashboard')
  assert.equal(await page.locator('[data-plugin-nav="campus-auth"]').count(), 0)
  assert.equal(await page.locator('[data-plugin-nav="bookmarks"]').count(), 0)
  assert.equal(await page.locator('[data-widget-key="useful.campus-auth:campus-auth"]').count(), 0)
  assert.equal(await page.locator('[data-widget-key="useful.bookmarks:bookmarks"]').count(), 0)
  assert.ok((await page.locator('[data-testid="bento-summary"]').innerText()).includes('6 张卡片上墙'))
  assert.ok((await page.locator('[data-testid="bento-summary"]').innerText()).includes('已启用 9 / 11 个插件'))
  await go('settings')
  assert.equal(await page.locator('[data-testid="tray-preview-campus"]').count(), 0)
  await go('plugins')
  await page.locator('[data-testid="plugin-toggle-campus-auth"]').click()
  await page.locator('[data-testid="plugin-toggle-bookmarks"]').click()
  await page.waitForTimeout(150)
  await go('dashboard')
  assert.equal(await page.locator('[data-widget-key="useful.campus-auth:campus-auth"]').count(), 1)
  assert.equal(await page.locator('[data-widget-key="useful.bookmarks:bookmarks"]').count(), 1)
  await go('settings')
  assert.equal(await page.locator('[data-testid="tray-preview-campus"]').count(), 1)
})

await test('组件归属标注：mihomo/aria2c 核心自带，其余 5 个归属预装插件；插件禁用时提示「对应插件未启用」', async () => {
  await go('components')
  const expected = {
    mihomo: '核心自带',
    aria2c: '核心自带',
    openlist: 'useful.cloud-drive',
    ytdlp: 'useful.video-downloader',
    ncmdump: 'useful.ncm-unlock',
    ffmpeg: 'useful.file-converter',
    pandoc: 'useful.file-converter',
  }
  for (const [id, owner] of Object.entries(expected)) {
    const text = await page.locator(`[data-testid="component-owner-${id}"]`).innerText()
    assert.ok(text.includes(owner), `${id} missing ${owner}`)
    if (owner !== '核心自带') assert.ok(text.includes('已启用'), `${id} should show enabled`)
  }
  await go('plugins')
  await page.locator('[data-testid="plugin-toggle-cloud"]').click()
  await page.waitForTimeout(150)
  await go('components')
  assert.ok((await page.locator('[data-testid="component-owner-openlist"]').innerText()).includes('未启用'))
  assert.ok((await page.locator('[data-testid="component-disabled-note-openlist"]').innerText()).includes('对应插件未启用'))
  assert.ok((await page.locator('[data-testid="component-row-openlist"]').getAttribute('class')).includes('opacity-65'))
  await go('plugins')
  await page.locator('[data-testid="plugin-toggle-cloud"]').click()
  await page.waitForTimeout(150)
})

console.log('\n[11] Phase 1.7 Bento 工作台与卡片 Co-Design 专项')

const readBentoLayout = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-widget-key]')].map((el) => ({
      key: el.getAttribute('data-widget-key'),
      x: Number(el.getAttribute('data-x')),
      y: Number(el.getAttribute('data-y')),
      w: Number(el.getAttribute('data-w')),
      h: Number(el.getAttribute('data-h')),
    })),
  )
const assertBentoNoOverlap = (cards) => {
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i]
      const b = cards[j]
      const hit = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
      assert.equal(hit, false, `bento overlap: ${a.key} / ${b.key}`)
    }
  }
  for (const c of cards) assert.ok(c.x >= 0 && c.x + c.w <= 4 && c.y >= 0, `bento out of range: ${c.key}`)
}
const resetDashboardLayout = async () => {
  await go('dashboard')
  if ((await page.locator('[data-testid="bento-edit-toggle"]').innerText()).includes('编辑工作台')) {
    await page.locator('[data-testid="bento-edit-toggle"]').click()
    await page.waitForTimeout(120)
  }
  await page.locator('[data-testid="bento-reset-layout"]').click()
  await page.waitForTimeout(150)
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(120)
}

await test('WidgetContract 基础：18 张卡（7 核心 + 11 插件）、window.usefulTool.widget 五方法、默认 8 张上墙', async () => {
  await go('dashboard')
  const info = await page.evaluate(() => ({
    cards: document.querySelectorAll('[data-widget-key]').length,
    sdk: Object.keys(window.usefulTool?.widget ?? {}).sort(),
    cols: document.querySelector('[data-testid="bento-canvas"]').getAttribute('data-cols'),
    editing: document.querySelector('[data-testid="bento-canvas"]').getAttribute('data-editing'),
  }))
  assert.equal(info.cards, 8)
  assert.equal(info.cols, '4')
  assert.equal(info.editing, 'false')
  assert.deepEqual(info.sdk, ['emitState', 'getSize', 'invokeAction', 'navigateToPlugin', 'onSizeChange'])
  const grid = await page.evaluate(() => {
    const e = document.querySelector('[data-testid="bento-canvas"]')
    const s = getComputedStyle(e)
    return { cols: s.gridTemplateColumns.split(' ').length, row: s.gridAutoRows }
  })
  assert.equal(grid.cols, 4)
  assert.equal(grid.row, '168px')
})

await test('卡片内微交互走 WidgetContract.onAction：代理快切 / 内存释放 / 剪贴板回贴 / 校园网重连', async () => {
  await go('dashboard')
  assert.equal(await page.locator('[data-testid="proxy-mode-rule"]').getAttribute('aria-pressed'), 'true')
  await page.locator('[data-testid="proxy-mode-global"]').click()
  await page.waitForTimeout(120)
  assert.equal(await page.locator('[data-testid="proxy-mode-global"]').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('[data-testid="proxy-mode-rule"]').getAttribute('aria-pressed'), 'false')

  await page.locator('[data-testid="core-memory-release"]').click()
  await page.waitForTimeout(200)
  assert.ok((await page.locator('[data-widget-key="core.memory"]').innerText()).includes('29.5%'))
  assert.ok((await bodyText()).includes('已释放 2.4 GB'))

  await page.locator('[data-testid="clipboard-item-0"]').click()
  await page.waitForTimeout(120)
  assert.ok((await bodyText()).includes('已回贴'))

  await page.locator('[data-testid="campus-reconnect"]').click()
  await page.waitForTimeout(150)
  assert.ok((await page.locator('[data-testid="campus-status"]').innerText()).includes('重连中'))
  await page.waitForTimeout(900)
  assert.equal((await page.locator('[data-testid="campus-status"]').innerText()).trim(), '已认证')

  const actions = await page.evaluate(() => window.__utWidgetActions.map((entry) => entry.actionId))
  for (const actionId of ['set-mode', 'release-memory', 'paste-item', 'reconnect']) {
    assert.ok(actions.includes(actionId), `missing widget action ${actionId}: ${actions}`)
  }
})

await test('真实 Pointer 拖拽：暖珊瑚虚线 Ghost → 松手落位 → 被挤占卡自动下推不重叠 → 方向键/整理紧凑', async () => {
  await resetDashboardLayout()
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(200)
  const before = await readBentoLayout()
  assert.deepEqual(before.find((c) => c.key === 'core.proxy'), { key: 'core.proxy', x: 0, y: 0, w: 1, h: 1 })
  const handle = await page.locator('[data-testid="drag-handle-core-proxy"]').boundingBox()
  await page.mouse.move(handle.x + 12, handle.y + 12)
  await page.mouse.down()
  await page.waitForTimeout(200)
  await page.mouse.move(handle.x + 292, handle.y + 12, { steps: 8 })
  await page.waitForTimeout(200)
  const ghost = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="bento-ghost"]')
    if (!el) return null
    const c = getComputedStyle(el)
    return { cls: el.className, border: c.borderTopStyle }
  })
  assert.ok(ghost, 'drag ghost missing')
  assert.ok(ghost.cls.includes('border-dashed') && ghost.cls.includes('border-primary'))
  assert.equal(ghost.border, 'dashed')
  assert.ok(Number(await page.locator('[data-widget-key="core.memory"]').getAttribute('data-y')) >= 1, 'preview must push memory live')
  await page.mouse.up()
  await page.waitForTimeout(350)
  let after = await readBentoLayout()
  assert.deepEqual(after.find((c) => c.key === 'core.proxy'), { key: 'core.proxy', x: 1, y: 0, w: 1, h: 1 })
  assert.ok(after.find((c) => c.key === 'core.memory').y >= 1, 'memory should be pushed downward')
  assertBentoNoOverlap(after)

  await page.locator('[data-testid="bento-nudge-left-core-proxy"]').click()
  await page.waitForTimeout(200)
  assert.equal(Number(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-x')), 0)
  const beforeCompact = await readBentoLayout()
  const beforeBottom = Math.max(...beforeCompact.map((c) => c.y + c.h))
  await page.locator('[data-testid="bento-compact-button"]').click()
  await page.waitForTimeout(350)
  after = await readBentoLayout()
  assertBentoNoOverlap(after)
  const afterBottom = Math.max(...after.map((c) => c.y + c.h))
  assert.ok(afterBottom < beforeBottom, `compact should reduce bottom ${beforeBottom} → ${afterBottom}`)
  await page.locator('[data-testid="bento-reset-layout"]').click()
  await page.waitForTimeout(200)
  assert.deepEqual((await readBentoLayout()).find((c) => c.key === 'core.proxy'), { key: 'core.proxy', x: 0, y: 0, w: 1, h: 1 })
})

await test('右下角拖拽缩放：2 × 1 徽标 → 磁吸到 supportedSizes；尺寸胶囊快切 bookmarks 2×2→4×1', async () => {
  await resetDashboardLayout()
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(200)
  const handle = await page.locator('[data-testid="resize-handle-core-proxy"]').boundingBox()
  const cx = handle.x + handle.width - 4
  const cy = handle.y + handle.height - 4
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.waitForTimeout(220)
  await page.mouse.move(cx + 280, cy, { steps: 10 })
  await page.waitForTimeout(180)
  assert.equal((await page.locator('[data-testid="bento-resize-badge"]').innerText()).trim(), '2 × 1')
  await page.mouse.up()
  await page.waitForTimeout(300)
  let after = await readBentoLayout()
  assert.deepEqual(after.find((c) => c.key === 'core.proxy'), { key: 'core.proxy', x: 0, y: 0, w: 2, h: 1 })
  assert.ok(after.find((c) => c.key === 'core.memory').y >= 1 || after.find((c) => c.key === 'core.memory').x >= 2)
  assertBentoNoOverlap(after)
  assert.equal(await page.locator('[data-testid="size-pill-core-proxy-4x1"]').count(), 0)

  await page.locator('[data-testid="size-pill-useful-bookmarks-bookmarks-4x1"]').click()
  await page.waitForTimeout(250)
  after = await readBentoLayout()
  const bm = after.find((c) => c.key === 'useful.bookmarks:bookmarks')
  assert.equal(bm.w, 4)
  assert.equal(bm.h, 1)
  assertBentoNoOverlap(after)
  await page.locator('[data-testid="bento-reset-layout"]').click()
  await page.waitForTimeout(180)
})

await test('画布美化：backdrop / gap / radius 可切换且刷新持久化；三套 Presets 一键应用并恢复默认', async () => {
  await resetDashboardLayout()
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(150)
  await page.locator('[data-testid="bento-beauty-button"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-testid="bento-beauty-drawer"]').count(), 1)
  await page.locator('[data-testid="bento-backdrop-dot-grid"]').click()
  await page.locator('[data-testid="bento-gap-compact"]').click()
  await page.locator('[data-testid="bento-radius-xl"]').click()
  await page.waitForTimeout(200)
  let c = await page.evaluate(() => {
    const e = document.querySelector('[data-testid="bento-canvas"]')
    const s = getComputedStyle(e)
    return { attrs: [e.dataset.backdrop, e.dataset.gap, e.dataset.radius], gap: s.gap, bg: s.backgroundImage, cfg: JSON.parse(localStorage.getItem('ut-config-v1')).dashboardLayout }
  })
  assert.deepEqual(c.attrs, ['dot-grid', 'compact', 'xl'])
  assert.equal(c.gap, '12px')
  assert.ok(c.bg.includes('radial-gradient'))
  assert.equal(c.cfg.gap, 'compact')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(300)
  assert.deepEqual(await page.evaluate(() => { const e = document.querySelector('[data-testid="bento-canvas"]'); return [e.dataset.backdrop, e.dataset.gap, e.dataset.radius] }), ['dot-grid', 'compact', 'xl'])

  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(120)
  await page.locator('[data-testid="bento-beauty-button"]').click()
  await page.waitForTimeout(150)
  await page.locator('[data-testid="bento-preset-focus"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-surface'), 'outline')
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-compact-header'), 'true')
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-hide-subtitle'), 'true')
  await page.locator('[data-testid="bento-preset-telemetry"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-surface'), 'dark')
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-accent'), 'teal')
  await page.locator('[data-testid="bento-preset-reset"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-surface'), 'cream')
  assert.equal(await page.locator('[data-testid="bento-canvas"]').getAttribute('data-backdrop'), 'plain')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
})

await test('单卡美化：dark / outline / coral 材质 + accent + compactHeader/hideSubtitle 持久化；coral #cc785c/#fff 对比达设计 token', async () => {
  await resetDashboardLayout()
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(150)
  await page.locator('[data-testid="card-style-button-core-proxy"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-testid="card-style-overlay"]').count(), 1)
  await page.locator('[data-testid="card-surface-dark"]').click()
  await page.waitForTimeout(160)
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-surface'), 'dark')
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').evaluate((e) => getComputedStyle(e).backgroundColor), 'rgb(31, 30, 27)')
  await page.locator('[data-testid="card-accent-teal"]').click()
  await page.locator('[data-testid="card-style-compact-header"] [role="switch"]').click()
  await page.locator('[data-testid="card-style-hide-subtitle"] [role="switch"]').click()
  await page.waitForTimeout(150)
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-accent'), 'teal')
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-compact-header'), 'true')
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-hide-subtitle'), 'true')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(300)
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-surface'), 'dark')
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-accent'), 'teal')
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(150)
  await page.locator('[data-testid="card-style-button-core-proxy"]').click()
  await page.waitForTimeout(150)
  await page.locator('[data-testid="card-surface-coral"]').click()
  await page.waitForTimeout(160)
  const coral = await page.locator('[data-widget-key="core.proxy"]').evaluate((e) => {
    const s = getComputedStyle(e)
    const t = getComputedStyle(e.querySelector('button'))
    return { bg: s.backgroundColor, fg: s.color, title: t.color }
  })
  assert.equal(coral.bg, 'rgb(204, 120, 92)')
  assert.equal(coral.fg, 'rgb(255, 255, 255)')
  assert.equal(coral.title, 'rgb(255, 255, 255)')
  const ratio = await page.evaluate(() => {
    const rgb = (v) => v.map((x) => { const c = x / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) })
    const l = (a) => { const c = rgb(a); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] }
    const source = getComputedStyle(document.querySelector('[data-widget-key="core.proxy"]')).backgroundColor.match(/\d+/g).slice(0,3).map(Number)
    return (1.05) / (l(source) + 0.05)
  })
  assert.ok(ratio >= 3, `coral contrast ${ratio}`)
  await page.locator('[data-testid="card-style-reset"]').click()
  await page.waitForTimeout(150)
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').getAttribute('data-surface'), 'cream')
  await page.keyboard.press('Escape')
})

await test('卡片库：18 张全量、核心/已启用插件分组，一键添加 QR/LAN 到空位并移出；禁用插件自动从库隐藏', async () => {
  await resetDashboardLayout()
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(150)
  await page.locator('[data-testid="bento-add-button"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-testid="bento-library-drawer"]').count(), 1)
  assert.equal(await page.locator('[data-testid^="widget-library-item-"]').count(), 18)
  assert.equal(await page.locator('[data-testid="widget-library-group-core"]').count(), 1)
  assert.equal(await page.locator('[data-testid="widget-library-group-plugin"]').count(), 1)
  assert.ok((await page.locator('[data-testid="widget-library-item-useful-qr-kit-qr-kit"]').innerText()).includes('快捷二维码'))
  assert.ok((await page.locator('[data-testid="widget-library-item-useful-lan-share-lan-share"]').innerText()).includes('局域网快传'))

  await page.locator('[data-testid="widget-library-toggle-useful-qr-kit-qr-kit"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-widget-key="useful.qr-kit:qr-kit"]').count(), 1)
  let after = await readBentoLayout()
  assertBentoNoOverlap(after)
  await page.locator('[data-testid="widget-library-toggle-useful-lan-share-lan-share"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-widget-key="useful.lan-share:lan-share"]').count(), 1)
  after = await readBentoLayout()
  assertBentoNoOverlap(after)
  await page.locator('[data-testid="widget-library-toggle-useful-qr-kit-qr-kit"]').click()
  await page.waitForTimeout(180)
  assert.equal(await page.locator('[data-widget-key="useful.qr-kit:qr-kit"]').count(), 0)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)

  await go('plugins')
  await page.locator('[data-testid="plugin-toggle-qr"]').click()
  await page.waitForTimeout(150)
  await go('dashboard')
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(120)
  await page.locator('[data-testid="bento-add-button"]').click()
  await page.waitForTimeout(180)
  assert.equal(await page.locator('[data-testid="widget-library-item-useful-qr-kit-qr-kit"]').count(), 0)
  await page.keyboard.press('Escape')
  await go('plugins')
  await page.locator('[data-testid="plugin-toggle-qr"]').click()
  await page.waitForTimeout(150)
  await resetDashboardLayout()
})

await test('0 插件极简模式：关闭全部 11 插件 → 仅 6 核心卡紧凑自愈（无重叠/无残缺/零报错），115%/125% 2 列无溢出', async () => {
  await go('plugins')
  const toggles = await page.locator('[data-testid^="plugin-toggle-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))
  assert.equal(toggles.length, 11)
  for (const id of toggles) {
    await page.locator(`[data-testid="${id}"]`).click()
    await page.waitForTimeout(25)
  }
  await page.waitForTimeout(200)
  await go('dashboard')
  const zero = await readBentoLayout()
  assert.equal(zero.length, 6)
  assert.deepEqual(new Set(zero.map((c) => c.key)), new Set(['core.proxy', 'core.memory', 'core.downloads', 'core.clipboard', 'platform.components', 'platform.plugins']))
  assertBentoNoOverlap(zero)
  assert.ok(Math.max(...zero.map((c) => c.y + c.h)) <= 3, 'zero-plugin core should compact up')
  assert.equal(await page.locator('[data-testid="bento-zero-plugin-note"]').count(), 1)
  assert.ok((await page.locator('[data-testid="bento-summary"]').innerText()).includes('已启用 0 / 11 个插件'))
  assert.equal(await page.locator('[data-widget-key^="useful."]').count(), 0)

  await go('settings')
  await page.locator('[data-testid="zoom-125"]').click()
  await page.waitForTimeout(200)
  await go('dashboard')
  const responsive = await page.evaluate(() => {
    const e = document.querySelector('[data-testid="bento-canvas"]')
    return { cols: e.dataset.cols, gridCols: getComputedStyle(e).gridTemplateColumns.split(' ').length, scrollW: document.documentElement.scrollWidth, innerW: innerWidth }
  })
  assert.equal(responsive.cols, '2')
  assert.equal(responsive.gridCols, 2)
  assert.ok(responsive.scrollW <= responsive.innerW + 1)
  await go('settings')
  await page.locator('[data-testid="zoom-100"]').click()
  await page.waitForTimeout(150)
  // restore all 11 plugins enabled for subsequent checks
  await go('plugins')
  for (const id of toggles) {
    await page.locator(`[data-testid="${id}"]`).click()
    await page.waitForTimeout(25)
  }
  await page.waitForTimeout(150)
})

await test('插件中心 v1.3 联动：11 行卡片数与支持尺寸徽章；Manifest 抽屉完整 dashboardWidgets；dev Tab v1.3 术语', async () => {
  await go('plugins')
  assert.equal((await page.locator('[data-testid="plugin-widget-count-campus-auth"]').innerText()).trim(), '卡片 1')
  assert.equal((await page.locator('[data-testid="plugin-widget-sizes-campus-auth"]').innerText()).trim(), '1×1 / 2×1')
  assert.equal((await page.locator('[data-testid="plugin-widget-sizes-bookmarks"]').innerText()).trim(), '2×1 / 2×2 / 4×1')
  assert.equal((await page.locator('[data-testid="plugin-widget-sizes-video"]').innerText()).trim(), '2×1 / 4×1')
  assert.equal(await page.locator('[data-testid^="plugin-widget-count-"]').count(), 11)
  await page.locator('[data-testid="plugin-manifest-campus-auth"]').click()
  await page.waitForTimeout(200)
  const detail = await page.locator('[data-testid="plugin-widgets-detail"]').innerText()
  for (const term of ['dashboardWidgets', 'useful.campus-auth:campus-auth', '1×1', '2×1', 'reconnect', 'disconnect', 'control']) assert.ok(detail.includes(term), `drawer widget detail missing ${term}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  await page.getByRole('tab', { name: '开发与规范' }).click()
  await page.waitForTimeout(200)
  const dev = await bodyText()
  for (const term of ['v1.3', 'Co-Design Mandate', 'dashboardWidgets', 'PluginWidgetContract', 'getSnapshot', 'onAction', 'onResize', 'onVisibilityChange', 'emitState', 'invokeAction', 'navigateToPlugin', 'getSize', 'onSizeChange', 'refreshIntervalMs', 'supportedSizes', 'defaultVisible']) assert.ok(dev.includes(term), `dev tab missing ${term}`)
  await page.getByRole('tab', { name: '已安装' }).click()
})

console.log('\n[12] Phase 1.8 编辑态精修、动态托盘与进阶底座专项')

await test('Phase 1.8 编辑态修复：添加卡片无双加号，流式编辑条与页脚 BBox 0 交叠，编辑态隐藏副标题', async () => {
  await resetDashboardLayout()
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.waitForTimeout(300)
  const addText = (await page.locator('[data-testid="bento-add-button"]').innerText()).replace(/\s+/g, '')
  assert.equal(addText, '添加卡片')
  assert.equal((await page.locator('[data-testid="bento-add-button"]').innerText()).includes('+ +'), false)
  const result = await page.evaluate(() => {
    const out = { cards: 0, bad: [], absolute: 0, missing: 0, subtitleVisible: false }
    for (const card of [...document.querySelectorAll('[data-widget-key]')]) {
      out.cards++
      const slug = card.getAttribute('data-widget-key').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '')
      const bar = card.querySelector(`[data-testid="bento-edit-bar-${slug}"]`)
      const footer = card.querySelector(`[data-testid="bento-edit-footer-${slug}"]`)
      const shell = card.querySelector('[data-widget-shell]')
      const title = card.querySelector(`[data-testid="bento-edit-title-${slug}"]`)
      if (!bar || !footer || !shell || !title) { out.missing++; continue }
      const r = (e) => e.getBoundingClientRect()
      const hit = (a, b) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5
      const controls = [...card.querySelectorAll('[data-testid^="size-pill-"]'), card.querySelector(`[data-testid="card-style-button-${slug}"]`), card.querySelector(`[data-testid="bento-remove-${slug}"]`)]
      for (const c of controls) if (c && hit(r(title), r(c))) out.bad.push(`${slug}:title-vs-control`)
      if (r(bar).bottom > r(shell).top + 1) out.bad.push(`${slug}:bar-over-content`)
      if (r(footer).top < r(shell).bottom - 1) out.bad.push(`${slug}:footer-over-content`)
      for (const leaf of [...shell.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim())) {
        if (hit(r(leaf), r(footer))) out.bad.push(`${slug}:footer-over-text`)
      }
      out.absolute += [...bar.querySelectorAll('*'), ...footer.querySelectorAll('*')].filter((e) => getComputedStyle(e).position === 'absolute').length
      if (card.getAttribute('data-widget-key') === 'core.proxy' && card.innerText.includes('mihomo 规则分流 · 延迟实时可见')) out.subtitleVisible = true
    }
    return out
  })
  assert.equal(result.cards, 8)
  assert.equal(result.missing, 0)
  assert.deepEqual(result.bad, [])
  assert.equal(result.absolute, 0)
  assert.equal(result.subtitleVisible, false)
  assert.equal(await page.locator('[data-testid^="bento-remove-"]').count(), 8)
  await page.locator('[data-testid="bento-remove-core-proxy"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').count(), 0)
  await page.locator('[data-testid="bento-reset-layout"]').click()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('[data-widget-key="core.proxy"]').count(), 1)
  await page.locator('[data-testid="bento-edit-toggle"]').click()
})

await test('托盘菜单配置器默认：三段式核心区4 + 插件动态区5（top4 + 更多插件操作1）+ 系统区2；more 可展开', async () => {
  await go('settings')
  assert.equal(await page.locator('[data-testid="tray-menu-configurator"]').count(), 1)
  assert.equal(await page.locator('[data-testid="tray-menu-preview"]').count(), 1)
  assert.equal(await page.locator('[data-testid="tray-preview-campus"]').count(), 1)
  assert.equal(await page.locator('[data-testid="tray-preview-count"]').getAttribute('data-visible-count'), '5')
  const preview = await page.locator('[data-testid="tray-menu-preview"]').innerText()
  assert.ok(preview.indexOf('核心区') < preview.indexOf('插件动态区') && preview.indexOf('插件动态区') < preview.indexOf('系统区'))
  assert.equal(await page.locator('[data-testid^="tray-preview-core-"]').count(), 4)
  assert.equal(await page.locator('[data-testid^="tray-preview-system-"]').count(), 2)
  assert.equal(await page.locator('[data-testid^="tray-preview-item-"]').count(), 4)
  assert.equal(await page.locator('[data-testid="tray-preview-more-list"]').count(), 0)
  assert.ok((await page.locator('[data-testid="tray-preview-more"]').innerText()).includes('更多插件操作'))
  await page.locator('[data-testid="tray-preview-more"]').click()
  await page.waitForTimeout(150)
  assert.ok((await page.locator('[data-testid="tray-preview-more-list"]').innerText()).includes('快速刷新 DNS'))
  assert.equal(await page.locator('[data-testid="tray-preview-more-list"] [data-testid^="tray-preview-item-"]').count(), 1)
  await page.locator('[data-testid="tray-preview-more"]').click()
  await page.waitForTimeout(100)
  assert.equal(await page.locator('[data-testid="tray-preview-more-list"]').count(), 0)
  assert.equal(await page.locator('[data-testid^="tray-config-item-"]').count(), 5)
  assert.equal(await page.locator('[data-testid^="tray-config-core-"]').count(), 4)
  const keys = await page.locator('[data-testid^="tray-config-item-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-tray-key')))
  assert.deepEqual(keys, ['useful.campus-auth:campus-status', 'useful.campus-auth:campus-reconnect', 'useful.cloud-drive:webdav-toggle', 'useful.lan-share:lan-receive', 'useful.network-tools:flush-dns'])
})

await test('托盘配置器显隐：取消勾选 WebDAV → trayMenu.hidden 持久化、可见 5→4 且 more 消失 → 恢复默认回 5', async () => {
  await go('settings')
  const toggle = page.locator('[data-testid="tray-config-toggle-useful-cloud-drive-webdav-toggle"] [role="switch"]')
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await toggle.click()
  await page.waitForTimeout(180)
  let stored = await page.evaluate(() => JSON.parse(localStorage.getItem('ut-config-v1')).trayMenu)
  assert.deepEqual(stored.hidden, ['useful.cloud-drive:webdav-toggle'])
  assert.equal(await page.locator('[data-testid="tray-preview-count"]').getAttribute('data-visible-count'), '4')
  assert.equal(await page.locator('[data-testid="tray-preview-more"]').count(), 0)
  assert.equal(await page.locator('[data-testid="tray-preview-item-useful-cloud-drive-webdav-toggle"]').count(), 0)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(250)
  assert.equal(await page.locator('[data-testid="tray-preview-count"]').getAttribute('data-visible-count'), '4')
  assert.equal(await page.locator('[data-testid="tray-config-toggle-useful-cloud-drive-webdav-toggle"] [role="switch"]').getAttribute('aria-checked'), 'false')
  await page.locator('[data-testid="tray-config-reset"]').click()
  await page.waitForTimeout(180)
  stored = await page.evaluate(() => JSON.parse(localStorage.getItem('ut-config-v1')).trayMenu)
  assert.deepEqual(stored, { hidden: [], order: [] })
  assert.equal(await page.locator('[data-testid="tray-preview-count"]').getAttribute('data-visible-count'), '5')
})

await test('托盘配置器排序：下移首项 → order 持久化、刷新沿用、上移/恢复默认归位；trayMenu 旧配置兼容', async () => {
  await go('settings')
  await page.locator('[data-testid="tray-config-down-useful-campus-auth-campus-status"]').click()
  await page.waitForTimeout(180)
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('ut-config-v1')).trayMenu.order)
  assert.equal(stored[0], 'useful.campus-auth:campus-reconnect')
  assert.equal(stored[1], 'useful.campus-auth:campus-status')
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(250)
  assert.equal(await page.locator('[data-testid^="tray-config-item-"]').first().getAttribute('data-tray-key'), 'useful.campus-auth:campus-reconnect')
  assert.equal(await page.locator('[data-testid^="tray-preview-item-"]').first().getAttribute('data-tray-key'), 'useful.campus-auth:campus-reconnect')
  await page.locator('[data-testid="tray-config-up-useful-campus-auth-campus-status"]').click()
  await page.waitForTimeout(150)
  assert.equal(await page.locator('[data-testid^="tray-config-item-"]').first().getAttribute('data-tray-key'), 'useful.campus-auth:campus-status')
  await page.locator('[data-testid="tray-config-reset"]').click()
  await page.waitForTimeout(150)
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('ut-config-v1')).trayMenu), { hidden: [], order: [] })
  // v1.8 AppConfig 向后兼容：旧 config 缺 trayMenu → normalize 补 {hidden:[],order:[]}
  await page.evaluate(() => { const c = JSON.parse(localStorage.getItem('ut-config-v1')); delete c.trayMenu; localStorage.setItem('ut-config-v1', JSON.stringify(c)) })
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(250)
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('ut-config-v1')).trayMenu), { hidden: [], order: [] })
})

await test('禁用 useful.campus-auth → 托盘同步移除 2 项（5→3，仅剩核心区完整）；全禁用 0 插件配置器为空仍稳', async () => {
  await go('plugins')
  await page.locator('[data-testid="plugin-toggle-campus-auth"]').click()
  await page.waitForTimeout(150)
  await go('settings')
  assert.equal(await page.locator('[data-testid="tray-preview-campus"]').count(), 0)
  assert.equal(await page.locator('[data-testid="tray-preview-item-useful-campus-auth-campus-status"]').count(), 0)
  assert.equal(await page.locator('[data-testid="tray-config-item-useful-campus-auth-campus-status"]').count(), 0)
  assert.equal(await page.locator('[data-testid="tray-preview-count"]').getAttribute('data-visible-count'), '3')
  assert.equal(await page.locator('[data-testid="tray-preview-more"]').count(), 0)
  await go('plugins')
  await page.locator('[data-testid="plugin-toggle-campus-auth"]').click()
  await page.waitForTimeout(150)
  await go('settings')
  assert.equal(await page.locator('[data-testid="tray-preview-campus"]').count(), 1)
  await go('plugins')
  const ids = await page.locator('[data-testid^="plugin-toggle-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))
  assert.equal(ids.length, 11)
  for (const id of ids) { await page.locator(`[data-testid="${id}"]`).click(); await page.waitForTimeout(20) }
  await page.waitForTimeout(150)
  await go('settings')
  assert.equal(await page.locator('[data-testid^="tray-preview-item-"]').count(), 0)
  assert.equal(await page.locator('[data-testid="tray-config-empty"]').count(), 1)
  for (const id of ['tray-preview-core-show-window', 'tray-preview-core-system-proxy', 'tray-preview-core-release-memory', 'tray-preview-core-open-clipboard', 'tray-preview-system-global-settings', 'tray-preview-system-safe-exit']) assert.equal(await page.locator(`[data-testid="${id}"]`).count(), 1, id)
  await go('plugins')
  for (const id of ids) { await page.locator(`[data-testid="${id}"]`).click(); await page.waitForTimeout(20) }
  await page.waitForTimeout(150)
})

await test('PLUGIN_SPEC v1.4 渲染：dev Tab 新权限/绑定/trayItems；Manifest trayItems 详情；TranslucentTB 可选扩展与 NOTICES', async () => {
  await go('plugins')
  await page.getByRole('tab', { name: '开发与规范' }).click()
  await page.waitForTimeout(200)
  const dev = await bodyText()
  for (const term of ['v1.4', 'trayItems', 'TrayItemSpec', '更多插件操作', 'system.wallpaper', 'mail:imap-smtp', 'sidecar:translucenttb', 'TranslucentTB 透明任务栏', '纯 Rust 多邮箱聚合']) assert.ok(dev.includes(term), `dev tab missing ${term}`)
  await page.getByRole('tab', { name: '已安装' }).click()
  await page.locator('[data-testid="plugin-manifest-campus-auth"]').click()
  await page.waitForTimeout(200)
  const detail = await page.locator('[data-testid="plugin-tray-items-detail"]').innerText()
  for (const term of ['trayItems', 'useful.campus-auth:campus-status', '校园网在线状态', 'useful.campus-auth:campus-reconnect', 'reconnect', 'status', 'action']) assert.ok(detail.includes(term), `tray detail missing ${term}`)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(100)
  await go('components')
  assert.equal(await page.locator('[data-testid^="component-row-"]').count(), 7)
  const ext = await page.locator('[data-testid="component-extension-translucenttb"]').innerText()
  for (const term of ['TranslucentTB 透明任务栏', 'GPL-3.0 独立进程隔离', '按需下载', '支持本机路径指定', '仅在对应插件启用时生效', '不计入 7 个核心默认引擎健康告警']) assert.ok(ext.includes(term), `component extension missing ${term}`)
  assert.equal(await page.locator('[data-testid="component-path-translucenttb"]').count(), 1)
  const notices = readFileSync(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8')
  for (const term of ['TranslucentTB', 'GPL-3.0', '独立进程隔离', '按需下载', 'settings.json']) assert.ok(notices.includes(term), `NOTICES missing ${term}`)
})

console.log('\n[12.5] Hotfix2.1-UI 书签 / 校园网版面')
await test('书签页头三按钮同款、来源行合计等于体检总数、无只读徽标', async () => {
  await go('bookmarks')
  const names = ['备份恢复', '导出 HTML', '导入 HTML']
  const styles = []
  for (const name of names) {
    const button = page.getByRole('button', { name, exact: true }).first()
    assert.equal(await button.count(), 1, `missing header button ${name}`)
    const box = await button.boundingBox()
    const css = await button.evaluate((el) => ({ font: getComputedStyle(el).fontSize, radius: getComputedStyle(el).borderRadius }))
    styles.push(`${Math.round(box.height)}|${css.font}|${css.radius}`)
  }
  assert.equal(new Set(styles).size, 1, `header button styles differ: ${styles.join(' / ')}`)
  const text = await bodyText()
  assert.ok(!text.includes('扫描只读 · 清理会写回'), 'readonly badge still present')
  assert.ok(!text.includes('只读扫描 · 不改浏览器数据'), 'readonly demo badge still present')
  const numbers = await page.evaluate(() => {
    const section = document.querySelector('section[aria-label="书签概览"]')
    const sourceCard = section.children[0]
    const healthCard = section.children[1]
    const rows = [...sourceCard.querySelectorAll('div.border-y .shrink-0.text-right')]
    const sourceSum = rows.reduce((sum, row) => sum + Number((row.textContent || '').replace(/[^\d]/g, '') || 0), 0)
    const total = Number((healthCard.querySelector('.ut-tnum.font-mono')?.textContent || '').replace(/[^\d]/g, ''))
    return { sourceSum, total, rows: rows.length }
  })
  assert.ok(numbers.rows >= 3, 'source rows missing')
  assert.ok(numbers.total > 0, 'health total missing')
  assert.equal(numbers.sourceSum, numbers.total, `source rows ${numbers.sourceSum} != health total ${numbers.total}`)
})

await test('响应式 1440/1024/760：书签双栏→单列、校园网三列指标不裁切、无横向溢出', async () => {
  for (const width of [1440, 1024, 760]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(250)
    await go('bookmarks')
    const bookmarkLayout = await page.evaluate(() => {
      const section = document.querySelector('section[aria-label="书签概览"]')
      const cards = [...section.children]
      const x = cards.map((card) => card.getBoundingClientRect().x)
      return { stacked: Math.abs(x[0] - x[1]) < 2, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 }
    })
    assert.equal(bookmarkLayout.stacked, width <= 760, `bookmarks should use ${width <= 760 ? 'single' : 'double'} column @${width}`)
    assert.equal(bookmarkLayout.overflow, false, `bookmarks horizontal overflow @${width}`)

    await go('campus-auth')
    const campusLayout = await page.evaluate(() => {
      const section = document.querySelector('main section')
      const cards = [...section.children]
      const x = cards.map((card) => card.getBoundingClientRect().x)
      const metrics = [...section.querySelectorAll(':scope > div:first-child > div.mt-6 > div > div:nth-child(2)')]
      return {
        stacked: Math.abs(x[0] - x[1]) < 2,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        metricCount: metrics.length,
        clipped: metrics.some((metric) => metric.scrollWidth > metric.clientWidth + 1),
      }
    })
    assert.equal(campusLayout.stacked, width <= 760, `campus cards should stack @${width}`)
    assert.equal(campusLayout.overflow, false, `campus horizontal overflow @${width}`)
    assert.equal(campusLayout.metricCount, 3, `campus top metrics missing @${width}`)
    assert.equal(campusLayout.clipped, false, `campus metric clipped @${width}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(200)
})

await test('校园网版面减法：移除本次会话 / 守护时长 / 守护参数 / 阈值重复，本机 IP 只出现一次', async () => {
  await go('campus-auth')
  const text = await bodyText()
  for (const term of ['本次会话', '守护时长', '守护参数', '阈值 500 ms']) assert.ok(!text.includes(term), `campus duplicate copy still present: ${term}`)
  assert.equal((text.match(/本机 IP/g) || []).length, 1, '本机 IP should appear once')
  const operatorSpan = await page.evaluate(() => {
    const dt = [...document.querySelectorAll('dt')].find((item) => item.textContent?.trim() === '运营商 / 平台')
    return dt ? getComputedStyle(dt.parentElement).gridColumn : null
  })
  assert.equal(operatorSpan, 'span 2 / span 2')
})

await test('多网盘添加挂载：分驱动教程实时联动，760 窄窗切手风琴', async () => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await go('cloud')
  await page.getByRole('button', { name: '添加挂载' }).first().click()
  await page.waitForTimeout(250)
  const pairs = [
    ['aliyun', 'aliyun'],
    ['baidu', 'baidu'],
    ['quark', 'quark'],
    ['onedrive', 'onedrive'],
    ['webdav', 'webdav'],
    ['local', 'local'],
  ]
  for (const [driver, tutorialKey] of pairs) {
    const button = page.locator(`[data-testid="cloud-driver-${driver}"]`)
    assert.equal(await button.count(), 1, `driver shortcut missing: ${driver}`)
    await button.click()
    await page.waitForTimeout(80)
    const key = await page.locator('[data-testid="cloud-tutorial-content"]').getAttribute('data-tutorial-key')
    assert.equal(key, tutorialKey, `tutorial mismatch for ${driver}`)
  }
  await page.setViewportSize({ width: 760, height: 720 })
  await page.waitForTimeout(250)
  assert.equal(await page.locator('[data-testid="cloud-tutorial-accordion"]').count(), 1, 'narrow tutorial accordion missing')
  assert.equal(await page.locator('[data-testid="cloud-tutorial-panel"]').count(), 0, 'narrow right tutorial panel should hide')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
})

console.log('\n[13] 多视口硬防崩（1440/1024/760）')
const LAYOUT_ROUTES = [
  'dashboard', 'proxy', 'campus-auth', 'downloader', 'video', 'ncm', 'clipboard', 'cloud', 'bookmarks', 'memory', 'components',
  'network-tools', 'converter', 'startup', 'plugin-hash', 'plugin-lan', 'plugin-qr', 'plugins', 'logs', 'settings',
]
for (const [width, height] of [[1440, 900], [1024, 720], [760, 720]]) {
  await test(`多视口硬防崩 @${width}×${height}：全站 20 页无溢出 / 页头不重叠 / 侧栏不遮导航`, async () => {
    assert.equal(LAYOUT_ROUTES.length, 20, 'layout route list should cover all 20 pages')
    await page.setViewportSize({ width, height })
    for (const route of LAYOUT_ROUTES) {
      await go(route)
      const layout = await page.evaluate(() => {
        const doc = document.documentElement
        const main = document.querySelector('#ut-main')
        const header = document.querySelector('header[data-tauri-drag-region]')
        const crumbSpans = header ? [...header.querySelectorAll(':scope > div:first-child span')] : []
        const crumbRects = crumbSpans.map((el) => el.getBoundingClientRect())
        const crumbH = crumbRects.length
          ? Math.max(...crumbRects.map((r) => r.bottom)) - Math.min(...crumbRects.map((r) => r.top))
          : 0
        const title = document.querySelector('[data-testid="page-header-title"]')
        const eyebrow = document.querySelector('[data-testid="page-header-eyebrow"]')
        const actions = document.querySelector('[data-testid="page-header-actions"]')
        const description = document.querySelector('[data-testid="page-header-description"]')
        const content = document.querySelector('#ut-main > div')
        const overlaps = (a, b) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)
        const actionOverlap = actions
          ? [title, eyebrow]
              .filter(Boolean)
              .some((el) => overlaps(actions.getBoundingClientRect(), el.getBoundingClientRect()))
          : false
        const descRatio =
          description && content
            ? description.getBoundingClientRect().width / Math.max(1, content.getBoundingClientRect().width)
            : 1
        const nav = document.querySelector('aside nav')
        if (nav) {
          nav.style.scrollBehavior = 'auto'
          nav.scrollTop = nav.scrollHeight
        }
        const navButtons = [...document.querySelectorAll('aside nav [data-nav]')]
        const lastNav = navButtons[navButtons.length - 1]
        const core = document.querySelector('[data-testid="core-engine-card"]')
        const navRect = nav ? nav.getBoundingClientRect() : null
        const navOverlap =
          lastNav && core ? lastNav.getBoundingClientRect().bottom > core.getBoundingClientRect().top + 1 : false
        const lastNavVisible =
          lastNav && navRect ? lastNav.getBoundingClientRect().bottom <= navRect.bottom + 1 : true
        return {
          docOverflow: doc.scrollWidth <= window.innerWidth + 1,
          mainOverflow: main ? main.scrollWidth <= main.clientWidth + 1 : true,
          crumbH,
          actionOverlap,
          descRatio,
          navOverlap,
          lastNavVisible,
        }
      })
      assert.equal(layout.docOverflow, true, `${route} document horizontal overflow @${width}`)
      assert.equal(layout.mainOverflow, true, `${route} main horizontal overflow @${width}`)
      assert.ok(layout.crumbH <= 32, `${route} breadcrumb wrapped @${width}: ${layout.crumbH}px`)
      assert.equal(layout.actionOverlap, false, `${route} PageHeader actions overlap title/eyebrow @${width}`)
      assert.ok(layout.descRatio >= 0.75, `${route} PageHeader description too narrow @${width}: ${(layout.descRatio * 100).toFixed(1)}%`)
      assert.equal(layout.navOverlap, false, `${route} sidebar footer overlaps nav @${width}`)
      assert.equal(layout.lastNavVisible, true, `${route} last nav item clipped by sidebar @${width}`)

      if (width === 760) {
        if (['downloader', 'video', 'converter'].includes(route)) {
          const engineId = route === 'downloader' ? 'aria2c' : route === 'video' ? 'ytdlp' : 'ffmpeg'
          const alignment = await page.evaluate((testId) => {
            const button = document.querySelector(`[data-testid="${testId}"]`)
            const actions = document.querySelector('[data-testid="page-header-actions"]')
            if (!button || !actions) return { found: false }
            const b = button.getBoundingClientRect()
            const a = actions.getBoundingClientRect()
            return { found: true, topDelta: b.top - a.top, rightDelta: a.right - b.right, height: b.height }
          }, `engine-settings-${engineId}`)
          assert.equal(alignment.found, true, `${route} 缺少引擎设置按钮 @760`)
          assert.ok(alignment.topDelta <= 8, `${route} 引擎设置不在第一操作行 @760（topDelta=${alignment.topDelta}px）`)
          assert.ok(alignment.rightDelta <= 1, `${route} 引擎设置未紧靠右侧 @760（rightDelta=${alignment.rightDelta}px）`)
          assert.ok(alignment.height > 0 && alignment.height <= 44, `${route} 引擎设置按钮高度异常 @760: ${alignment.height}px`)
        }

        if (route === 'memory') {
          const memory = await page.evaluate(() => {
            const card = document.querySelector('[data-testid="memory-rules-card"]')
            const edit = document.querySelector('[data-testid="memory-shortcut-edit"]')
            const scale = document.querySelector('[data-testid="memory-threshold-scale"]')
            const main = document.querySelector('#ut-main')
            if (!card || !edit) return { found: false }
            const c = card.getBoundingClientRect()
            const e = edit.getBoundingClientRect()
            const m = main ? main.getBoundingClientRect() : c
            return {
              found: true,
              inside:
                e.left >= c.left - 1 &&
                e.right <= c.right + 1 &&
                e.top >= c.top - 1 &&
                e.bottom <= c.bottom + 1,
              cardWidth: c.width,
              mainWidth: m.width,
              scaleText: (scale?.textContent ?? '').replace(/\s+/g, ''),
            }
          })
          assert.equal(memory.found, true, 'memory 清理规则卡片或快捷键修改按钮缺失 @760')
          assert.equal(memory.inside, true, `memory 修改按钮超出清理规则卡片 @760`)
          assert.ok(memory.cardWidth >= memory.mainWidth * 0.75, `memory 清理规则卡未按容器宽度降列 @760（${memory.cardWidth}/${memory.mainWidth}）`)
          assert.ok(memory.scaleText.includes('60%') && memory.scaleText.includes('95%'), `memory 阈值刻度缺少 60%/95% @760: ${memory.scaleText}`)
          assert.equal(memory.scaleText.includes('达到'), false, `memory 阈值三段落文案仍挤在滑杆下方 @760: ${memory.scaleText}`)
          const lower = await page.evaluate(() => {
            const section = document.querySelector('[data-testid="memory-lower-section"]')
            const left = document.querySelector('[data-testid="memory-release-detail-card"]')
            const right = document.querySelector('[data-testid="memory-principle-card"]')
            const code = document.querySelector('[data-testid="memory-principle-code"]')
            const amounts = [...document.querySelectorAll('[data-testid^="memory-breakdown-amount-"]')]
            if (!section || !left || !right || !code) return { found: false }
            const l = left.getBoundingClientRect()
            const r = right.getBoundingClientRect()
            const c = code.getBoundingClientRect()
            const card = right.getBoundingClientRect()
            return {
              found: true,
              stacked: r.top >= l.bottom - 1,
              amountBad: amounts.filter((el) => {
                const rect = el.getBoundingClientRect()
                return rect.height > 28 || getComputedStyle(el).whiteSpace !== 'nowrap'
              }).length,
              amountCount: amounts.length,
              codeOverflowX: getComputedStyle(code).overflowX,
              codeFits: c.right <= card.right + 1,
            }
          })
          assert.equal(lower.found, true, 'memory 下半区元素缺失 @760')
          assert.equal(lower.stacked, true, 'memory 下半区未按容器查询降为单列 @760')
          assert.ok(lower.amountCount > 0 && lower.amountBad === 0, `memory 释放明细容量数字存在折行 @760（${lower.amountBad}/${lower.amountCount}）`)
          assert.equal(lower.codeOverflowX, 'auto', 'memory 原理说明代码区缺少 overflow-x-auto @760')
          assert.equal(lower.codeFits, true, 'memory 原理说明代码窗越出卡片右边界 @760')
        }

        if (route === 'components') {
          const components = await page.evaluate(() => {
            const path = document.querySelector('[data-testid="component-managed-path-mihomo"]')
            const header = document.querySelector('[data-testid="component-table-header"]')
            const owner = document.querySelector('[data-testid="component-owner-id-compact-openlist"]')
            const name = document.querySelector('[data-testid="component-name-compact-mihomo"]')
            const version = document.querySelector('[data-testid="component-version-compact-mihomo"]')
            if (!path || !header || !name || !version) return { found: false }
            const p = path.getBoundingClientRect()
            const h = header.getBoundingClientRect()
            const ownerStyle = owner ? getComputedStyle(owner) : null
            const o = owner?.getBoundingClientRect()
            const n = name.getBoundingClientRect()
            const v = version.getBoundingClientRect()
            const overlaps = (a, b) =>
              !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)
            return {
              found: true,
              pathHeight: p.height,
              pathWhiteSpace: getComputedStyle(path).whiteSpace,
              headerHeight: h.height,
              headerDisplay: getComputedStyle(header).display,
              ownerHeight: o?.height ?? 0,
              ownerWhiteSpace: ownerStyle?.whiteSpace ?? '',
              nameVersionOverlap: overlaps(n, v),
            }
          })
          assert.equal(components.found, true, 'components 托管路径或表头缺失 @760')
          assert.ok(components.pathHeight <= 28, `components 托管路径未保持单行 @760: ${components.pathHeight}px`)
          assert.equal(components.pathWhiteSpace, 'nowrap', 'components 托管路径应强制单行截断 @760')
          assert.equal(components.headerDisplay, 'none', 'components 窄容器应隐藏五列表头 @760')
          assert.equal(components.headerHeight, 0, `components 窄容器表头仍占位 @760: ${components.headerHeight}px`)
          assert.ok(components.ownerHeight > 0 && components.ownerHeight <= 24, `components 所属插件 ID 折行 @760: ${components.ownerHeight}px`)
          assert.equal(components.ownerWhiteSpace, 'nowrap', 'components 所属插件 ID 应禁止折字 @760')
          assert.equal(components.nameVersionOverlap, false, 'components 组件名与版本号包围盒相交 @760')
          const ffmpeg = await page.evaluate(() => {
            const row = document.querySelector('[data-testid="component-row-ffmpeg"]')
            const info = document.querySelector('[data-testid="component-info-compact-ffmpeg"]')
            if (!row || !info) return { found: false }
            const style = getComputedStyle(row)
            const contentWidth = row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
            return {
              found: true,
              infoWidth: info.getBoundingClientRect().width,
              contentWidth,
            }
          })
          assert.equal(ffmpeg.found, true, 'components ffmpeg 行或信息区缺失 @760')
          assert.ok(ffmpeg.infoWidth >= ffmpeg.contentWidth * 0.5, `components ffmpeg 左侧描述区被挤碎 @760（${ffmpeg.infoWidth}/${ffmpeg.contentWidth}）`)
        }

        if (route === 'logs') {
          const logs = await page.evaluate(() => {
            const live = document.querySelector('[data-testid="logs-live-status"]')
            const messages = [...document.querySelectorAll('[data-testid="log-message"]')]
            const terminalBody = live?.closest('[data-surface="dark"]')?.querySelector('.type-code')
            if (!live || messages.length === 0) return { found: false }
            const liveRect = live.getBoundingClientRect()
            const badMessages = messages.filter((el) => {
              const style = getComputedStyle(el)
              return el.scrollWidth > el.clientWidth + 2 || style.whiteSpace === 'nowrap' || style.textOverflow === 'ellipsis'
            })
            return {
              found: true,
              liveHeight: liveRect.height,
              liveWhiteSpace: getComputedStyle(live).whiteSpace,
              badMessageCount: badMessages.length,
              messageCount: messages.length,
              bodyOverflow: terminalBody ? terminalBody.scrollWidth > terminalBody.clientWidth + 2 : false,
            }
          })
          assert.equal(logs.found, true, 'logs 实时徽标或日志正文缺失 @760')
          assert.ok(logs.liveHeight <= 28, `logs 实时徽标折行 @760: ${logs.liveHeight}px`)
          assert.equal(logs.liveWhiteSpace, 'nowrap', 'logs 实时徽标应强制单行 @760')
          assert.equal(logs.bodyOverflow, false, 'logs 终端正文容器存在横向溢出 @760')
          assert.equal(logs.badMessageCount, 0, `logs 日志正文存在硬裁切/横向截断 @760（${logs.badMessageCount}/${logs.messageCount}）`)
        }
      }

      if (route === 'proxy') {
        const addButton = page.getByRole('button', { name: '添加订阅' }).first()
        if ((await addButton.count()) > 0) {
          const fits = await addButton.evaluate((el) => {
            let parent = el.parentElement
            while (parent && parent !== document.body) {
              const rect = parent.getBoundingClientRect()
              if (getComputedStyle(parent).borderRadius !== '0px' && rect.width > 300) {
                return el.getBoundingClientRect().right <= rect.right + 1
              }
              parent = parent.parentElement
            }
            return true
          })
          assert.equal(fits, true, `proxy add-subscription button exceeds card @${width}`)
        }
      }
    }
  })
}
await page.setViewportSize({ width: 1440, height: 900 })
await page.waitForTimeout(200)

console.log('\n[13.5] 多网盘 OpenList 服务卡窄窗防撞')
await test('760×720 OpenList 服务卡状态/版本与右侧操作按钮零相交', async () => {
  const cloudPage = await context.newPage()
  await cloudPage.setViewportSize({ width: 760, height: 720 })
  await cloudPage.goto(`${BASE}/#/dashboard`, { waitUntil: 'networkidle' })
  await cloudPage.evaluate(() => {
    const callbacks = new Map()
    let nextId = 1
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    window.__TAURI_INTERNALS__ = {
      transformCallback: (callback, once = false) => {
        const id = nextId++
        callbacks.set(id, { callback, once })
        return id
      },
      unregisterCallback: (id) => callbacks.delete(id),
      convertFileSrc: (value) => value,
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      invoke: async (cmd) => {
        if (cmd === 'cloud_drive_get_state') {
          return {
            pluginEnabled: true,
            installed: true,
            running: true,
            pid: 5244,
            port: 5244,
            listenUrl: 'http://127.0.0.1:5244',
            allowLan: false,
            webdavEnabled: true,
            webdavUrl: 'http://127.0.0.1:5244/dav',
            webdavPath: '/dav',
            adminInitialized: true,
            version: 'v4.2.10',
            dataDir: 'D:\\UsefulTool\\openlist',
            lastError: null,
          }
        }
        if (cmd === 'cloud_drive_list_mounts' || cmd === 'cloud_drive_driver_list') return []
        if (cmd === 'plugin:event|listen') return 1
        if (cmd === 'plugin:event|unlisten') return null
        return null
      },
    }
  })
  await cloudPage.evaluate(() => {
    window.location.hash = '#/cloud'
  })
  await cloudPage.waitForTimeout(800)
  const cloud = await cloudPage.evaluate(() => {
    const card = document.querySelector('[data-testid="cloud-server-status"]')
    const state = document.querySelector('[data-testid="cloud-openlist-state"]')
    const version = document.querySelector('[data-testid="cloud-openlist-version"]')
    const actions = document.querySelector('[data-testid="cloud-openlist-actions"]')
    const buttons = actions ? [...actions.querySelectorAll('button')] : []
    if (!card || !state || !version || !actions || buttons.length === 0) {
      return { found: false, buttons: buttons.length }
    }
    const overlaps = (a, b) =>
      !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)
    const stateRect = state.getBoundingClientRect()
    const versionRect = version.getBoundingClientRect()
    const buttonRects = buttons.map((button) => button.getBoundingClientRect())
    return {
      found: true,
      buttons: buttons.length,
      stateOverlap: buttonRects.some((rect) => overlaps(stateRect, rect)),
      versionOverlap: buttonRects.some((rect) => overlaps(versionRect, rect)),
      stateVisible: stateRect.width > 0 && stateRect.height > 0,
      versionVisible: versionRect.width > 0 && versionRect.height > 0,
      cardWidth: card.getBoundingClientRect().width,
    }
  })
  assert.equal(cloud.found, true, `cloud OpenList 服务卡/状态/版本/操作按钮缺失 @760（buttons=${cloud.buttons}）`)
  assert.equal(cloud.stateVisible, true, 'cloud OpenList 状态胶囊不可见 @760')
  assert.equal(cloud.versionVisible, true, 'cloud OpenList 版本号不可见 @760')
  assert.equal(cloud.stateOverlap, false, 'cloud OpenList 状态胶囊与右侧操作按钮包围盒相交 @760')
  assert.equal(cloud.versionOverlap, false, 'cloud OpenList 版本号与右侧操作按钮包围盒相交 @760')
  assert.ok(cloud.cardWidth > 300, `cloud OpenList 服务卡宽度异常 @760: ${cloud.cardWidth}px`)
  await cloudPage.close()
})

console.log('\n[13.6] 外部本地插件全闭环')
await test('插件中心安装 useful.wallpaper → 权限确认 → 侧栏 → 三视口 → Bento 三尺寸 → 卸载', async () => {
  assert.ok(WALLPAPER_UI_HTML.includes('_UHD.jpg'), 'Bing Provider 应使用 _UHD.jpg 原图')
  assert.equal(WALLPAPER_UI_HTML.includes('_3840x2160.jpg'), false, 'Bing Provider 不应拼接 3840x2160')
  assert.ok(WALLPAPER_UI_HTML.includes('extensionFromMime'), 'Wallhaven 资源扩展名应支持 file_type/mime')
  assert.ok(WALLPAPER_UI_HTML.includes('api.ui.toast'), '今日壁纸应统一调用宿主 ui.toast')
  assert.equal(WALLPAPER_UI_HTML.includes('<select'), false, '今日壁纸源码不应残留原生 <select>')
  assert.equal(WALLPAPER_WIDGET_HTML.includes('<select'), false, '今日壁纸卡片源码不应残留原生 <select>')
  const privateToastPattern = /wp-toast|wallpaper-toasts|window\.alert\s*\(|window\.confirm\s*\(/
  const htmlSources = [WALLPAPER_UI_HTML, WALLPAPER_WIDGET_HTML, ...readHtmlTree(new URL('../plugins-builtin/', import.meta.url))]
  for (const source of htmlSources) {
    assert.equal(privateToastPattern.test(source), false, '插件 HTML 不应包含私有 Toast / alert / confirm')
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await go('plugins')
  await page.evaluate(({ uiHtml, widgetHtml }) => {
    window.__UT_PLUGIN_HTML__ = {
      'ui/index.html': uiHtml,
      'widgets/daily-wallpaper.html': widgetHtml,
    }
  }, { uiHtml: WALLPAPER_UI_HTML, widgetHtml: WALLPAPER_WIDGET_HTML })

  await page.locator('[data-testid="install-plugin-button"]').click()
  await page.locator('[data-testid="plugin-install-path"]').fill('plugins-packages/dist/useful.wallpaper-1.0.0.zip')
  await page.locator('[data-testid="plugin-inspect-button"]').click()
  await page.locator('[data-testid="plugin-inspect-result"]').waitFor({ state: 'visible', timeout: 3000 })

  const inspect = await page.evaluate(() => {
    const sha = document.querySelector('[data-testid="plugin-inspect-sha"]')?.textContent?.trim() ?? ''
    const hosts = document.querySelector('[data-testid="plugin-inspect-hosts"]')?.textContent ?? ''
    const grants = [...document.querySelectorAll('[data-testid^="plugin-grant-"]')]
    const button = document.querySelector('[data-testid="confirm-install-plugin"]')
    return {
      shaLength: sha.length,
      hosts,
      grantCount: grants.length,
      disabledBeforeGrant: button instanceof HTMLButtonElement ? button.disabled : true,
    }
  })
  assert.equal(inspect.shaLength, 64, '插件检查 SHA-256 摘要长度异常')
  assert.ok(inspect.hosts.includes('cn.bing.com'), '权限确认未展示 allowedHosts')
  assert.ok(inspect.hosts.includes('wallhaven.cc'), '权限确认未展示 wallhaven allowedHosts')
  assert.equal(inspect.grantCount, 8, '权限确认未逐项列出 8 项声明权限')
  assert.equal(inspect.disabledBeforeGrant, true, '未勾选权限时安装按钮应禁用')

  await page.locator('[data-testid^="plugin-grant-"]').evaluateAll((els) => {
    for (const el of els) {
      if (el instanceof HTMLInputElement && !el.checked) el.click()
    }
  })
  assert.equal(await page.locator('[data-testid="confirm-install-plugin"]').isEnabled(), true, '权限确认后安装按钮仍禁用')
  await page.locator('[data-testid="confirm-install-plugin"]').click()
  await page.waitForFunction(() => document.querySelectorAll('[data-plugin-local="true"]').length > 0, null, { timeout: 4000 })

  const installed = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="plugin-row-local-wallpaper"]')
    return {
      rowText: row?.textContent ?? '',
      localNav: document.querySelectorAll('[data-plugin-local="true"]').length,
    }
  })
  assert.ok(installed.rowText.includes('外部'), '已安装外部插件未显示「外部」徽标')
  assert.ok(installed.rowText.includes('托盘 2'), '已安装插件托盘项数量未显示为 2')
  assert.equal(installed.localNav, 1, '侧栏未动态挂载「今日壁纸」')

  await page.evaluate(() => {
    window.location.hash = '#/local-plugin/useful.wallpaper'
  })
  await page.locator('[data-testid="local-plugin-view"]').waitFor({ state: 'visible', timeout: 4000 })
  const wallpaperFrame = page.frameLocator('[data-testid="local-plugin-view"]')
  const wallpaperPage = wallpaperFrame.locator('[data-testid="wallpaper-page"]')
  await wallpaperPage.waitFor({ state: 'visible', timeout: 5000 })
  await page.waitForTimeout(1500)
  assert.equal(await wallpaperFrame.locator('select').count(), 0, '今日壁纸主页面不应残留原生 <select>')
  assert.equal(await wallpaperFrame.locator('[data-testid="wallpaper-source-select"]').count(), 0, '今日壁纸不应保留隐藏的原生来源筛选')
  assert.equal(await wallpaperFrame.locator('[data-testid="wallpaper-provider-filters"]').isVisible(), false, 'Bing 每日无分类筛选时应隐藏筛选下拉框')
  for (const [width, height] of [[1440, 900], [1024, 720], [760, 720]]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(250)
    const layout = await wallpaperPage.evaluate(() => ({
      docOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      pageVisible: Boolean(document.querySelector('[data-testid="wallpaper-page"]')),
    }))
    assert.equal(layout.docOverflow, true, `今日壁纸 iframe 横向溢出 @${width}`)
    assert.equal(layout.pageVisible, true, `今日壁纸页面未渲染 @${width}`)
    if (width === 1440) {
      const outer = await page.locator('[data-testid="local-plugin-view"]').evaluate((element) => {
        const style = getComputedStyle(element)
        return { borderWidth: style.borderTopWidth, borderRadius: style.borderRadius }
      })
      assert.equal(outer.borderWidth, '0px', '今日壁纸外层不应有套娃边框')
      assert.equal(outer.borderRadius, '0px', '今日壁纸外层不应有大圆角卡片')
      const hostGeometry = await page.evaluate(() => {
        const iframe = document.querySelector('[data-testid="local-plugin-view"]')
        const main = document.querySelector('#ut-main')
        if (!(iframe instanceof HTMLElement) || !(main instanceof HTMLElement)) return null
        const rect = iframe.getBoundingClientRect()
        return {
          iframeRightGap: window.innerWidth - rect.right,
          mainScrollOverflow: main.scrollHeight - main.clientHeight,
        }
      })
      assert.ok(hostGeometry && Math.abs(hostGeometry.iframeRightGap) <= 2, `外部插件 iframe 未贴紧主内容区右边界：${JSON.stringify(hostGeometry)}`)
      assert.ok(hostGeometry && hostGeometry.mainScrollOverflow <= 2, `外部插件主内容区存在双滚动条：${JSON.stringify(hostGeometry)}`)
      const visual = await wallpaperPage.evaluate(() => {
        const preview = document.querySelector('.wp-preview-col')?.getBoundingClientRect()
        const side = document.querySelector('.wp-side')?.getBoundingClientRect()
        const media = document.querySelector('.wp-frame__media')?.getBoundingClientRect()
        const activeTab = document.querySelector('.wp-tab[aria-selected="true"]')
        const shell = document.querySelector('.wp-shell')
        const filter = document.querySelector('#wallpaper-filter')?.getBoundingClientRect()
        const refresh = document.querySelector('#wallpaper-refresh')?.getBoundingClientRect()
        const locationText = document.querySelector('#preview-location')?.textContent?.trim() ?? ''
        const copyrightText = document.querySelector('#preview-copyright')?.textContent?.trim() ?? ''
        return {
          hasPreview: Boolean(preview),
          hasSide: Boolean(side),
          sideToRight: preview && side ? side.left >= preview.right - 2 : false,
          sideTopAligned: preview && side ? Math.abs(side.top - preview.top) <= 2 : false,
          previewHeight: media?.height ?? 0,
          activeTabBg: activeTab ? getComputedStyle(activeTab).backgroundColor : '',
          shellPadding: shell ? getComputedStyle(shell).paddingLeft : '',
          baseStyle: Boolean(document.querySelector('style[data-ut-plugin-base]')),
          privateToasts: document.querySelectorAll('.wp-toast, .wp-toasts, .wallpaper-toasts').length,
          toolbarSameRow: Boolean(
            filter &&
              refresh &&
              Math.abs(filter.top + filter.height / 2 - (refresh.top + refresh.height / 2)) <= 6,
          ),
          locationText,
          copyrightText,
        }
      })
      assert.equal(visual.hasPreview, true, '今日壁纸首屏缺少预览区')
      assert.equal(visual.hasSide, true, '今日壁纸首屏缺少控制卡')
      assert.equal(visual.sideToRight, true, '今日壁纸宽屏首屏预览与控制卡未同行双栏')
      assert.equal(visual.sideTopAligned, true, '今日壁纸宽屏首屏控制卡未与预览顶对齐')
      assert.ok(visual.previewHeight <= 380, `今日壁纸预览区高度超出舒适范围: ${visual.previewHeight}px`)
      assert.notEqual(visual.activeTabBg, 'rgb(255, 255, 255)', '今日壁纸选中 Tab 不应为纯白实底')
      assert.equal(visual.shellPadding, '32px', `今日壁纸标准页边距异常：${visual.shellPadding}`)
      assert.equal(visual.baseStyle, true, '外部插件未注入 ut-plugin-base.css')
      assert.equal(visual.privateToasts, 0, '今日壁纸不应渲染私有悬浮 Toast')
      assert.equal(visual.toolbarSameRow, true, '今日壁纸筛选输入框与刷新按钮未同行')
      assert.equal(visual.locationText, '晨光 1', `Bing 拍摄地解析异常：${visual.locationText}`)
      assert.equal(visual.copyrightText.includes(visual.locationText), false, `Bing 拍摄地重复渲染：${visual.copyrightText}`)
      const autoSwitch = wallpaperFrame.locator('[data-testid="wallpaper-auto-rotate"]')
      const autoBefore = await autoSwitch.getAttribute('aria-checked')
      await autoSwitch.evaluate((el) => el.click())
      const autoAfterFirstClick = await autoSwitch.getAttribute('aria-checked')
      assert.notEqual(
        autoAfterFirstClick,
        autoBefore,
        `自动轮换开关点击后状态未变化（before=${autoBefore}, after=${autoAfterFirstClick}, html=${await autoSwitch.evaluate((el) => el.outerHTML)}）`,
      )
      if (autoAfterFirstClick !== 'true') await autoSwitch.evaluate((el) => el.click())
      assert.equal(await autoSwitch.getAttribute('aria-checked'), 'true', '自动轮换开关未切换为开启')
      await wallpaperFrame.locator('[data-testid="wallpaper-schedule"] [data-value="6h"]').evaluate((el) => el.click())
      assert.equal(await wallpaperFrame.locator('[data-testid="wallpaper-schedule"] [data-value="6h"]').getAttribute('aria-pressed'), 'true', '轮换周期分段按钮未切换')
      assert.equal(await wallpaperFrame.locator('#wallpaper-auto-options').getAttribute('aria-disabled'), 'false', '自动轮换开启后分段组仍被禁用')
      await autoSwitch.evaluate((el) => el.click())
      assert.equal(await autoSwitch.getAttribute('aria-checked'), 'false', '自动轮换开关未切换回关闭')
      assert.equal(await wallpaperFrame.locator('#wallpaper-auto-options').getAttribute('aria-disabled'), 'true', '自动轮换关闭后分段组未进入禁用态')
      const firstCard = wallpaperFrame.locator('.wallpaper-card').first()
      await firstCard.waitFor({ state: 'visible', timeout: 3000 })
      const bingImage = await firstCard.locator('img').getAttribute('src')
      assert.ok(bingImage && bingImage.includes('_1920x1080.jpg'), `Bing 缩略图应使用 1920x1080：${bingImage}`)
      assert.equal(Boolean(bingImage && bingImage.includes('_3840x2160.jpg')), false, `Bing 不应拼接 3840x2160：${bingImage}`)
      await page.evaluate(() => {
        document.querySelectorAll('[data-testid="global-toast"]').forEach((element) => {
          if (element instanceof HTMLElement) element.click()
        })
      })
      await page.waitForTimeout(120)
      await wallpaperPage.evaluate(() => {
        window.usefulTool.ui.toast({ message: '通知规范验证', level: 'success' })
        window.usefulTool.ui.toast({ message: '通知规范验证', level: 'success' })
      })
      await page.waitForTimeout(160)
      assert.equal(await page.locator('[data-testid="global-toast"]').count(), 1, '同文案连续 ui.toast 未在宿主侧去重')
    }
  }
  await page.setViewportSize({ width: 760, height: 720 })
  await wallpaperFrame.locator('[data-testid="wallpaper-provider-wallhaven"]').click()
  await page.waitForTimeout(250)
  assert.ok((await wallpaperFrame.locator('[data-testid="wallpaper-grid"]').count()) === 1, 'Wallhaven 来源未渲染画册网格')
  assert.equal(await wallpaperFrame.locator('[data-testid="wallpaper-provider-filters"]').isVisible(), true, 'Wallhaven 应显示分类/分辨率筛选')
  const categoryTrigger = wallpaperFrame.locator('[data-testid="wallpaper-filter-category"] .ut-select__trigger')
  await categoryTrigger.evaluate((el) => el.click())
  assert.equal(await wallpaperFrame.locator('[data-testid="wallpaper-filter-category"] .ut-select__panel').isVisible(), true, '自定义分类下拉未打开')
  await wallpaperFrame.locator('[data-testid="wallpaper-filter-category"] [data-value="100"]').evaluate((el) => el.click())
  assert.equal((await categoryTrigger.locator('.ut-select__value').innerText()).trim(), 'General', '自定义分类下拉未更新选中文案')
  await wallpaperFrame.locator('[data-testid="wallpaper-filter-resolution"] [data-value="2560x1440"]').evaluate((el) => el.click())
  assert.equal(await wallpaperFrame.locator('[data-testid="wallpaper-filter-resolution"] [data-value="2560x1440"]').getAttribute('aria-pressed'), 'true', '最低分辨率分段按钮未切换')
  const wallhavenCard = wallpaperFrame.locator('.wallpaper-card').first()
  await wallhavenCard.waitFor({ state: 'visible', timeout: 3000 })
  const wallhavenAsset = await wallhavenCard.getAttribute('data-asset-filename')
  assert.ok(wallhavenAsset && wallhavenAsset.endsWith('.png'), `Wallhaven PNG 资源应保留 .png 扩展名：${wallhavenAsset}`)
  await wallpaperFrame.locator('[data-testid="wallpaper-provider-local"]').click()
  await page.waitForTimeout(250)
  assert.ok((await wallpaperFrame.locator('[data-testid="wallpaper-grid"]').count()) === 1, '本地画册来源未渲染画册网格')

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => {
    window.location.hash = '#/dashboard'
  })
  await page.waitForTimeout(500)
  await page.locator('[data-testid="bento-edit-toggle"]').click()
  await page.locator('[data-testid="bento-add-button"]').click()
  await page.locator('[data-testid="widget-library-item-useful-wallpaper-daily-wallpaper"]').waitFor({ state: 'visible', timeout: 3000 })
  await page.locator('[data-testid="widget-library-toggle-useful-wallpaper-daily-wallpaper"]').click()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  const bentoCard = page.locator('[data-testid="bento-card-useful-wallpaper-daily-wallpaper"]')
  await bentoCard.waitFor({ state: 'visible', timeout: 3000 })
  const widgetFrame = page.frameLocator('[data-testid="bento-card-useful-wallpaper-daily-wallpaper"] iframe')
  for (const size of ['1x1', '2x1', '2x2']) {
    await page.locator(`[data-testid="size-pill-useful-wallpaper-daily-wallpaper-${size}"]`).click()
    await page.waitForTimeout(250)
    const wallpaperWidget = widgetFrame.locator('[data-testid="wallpaper-widget"]')
    await wallpaperWidget.waitFor({ state: 'visible', timeout: 3000 })
    const widgetLayout = await wallpaperWidget.evaluate(() => ({
      docOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
      size: document.querySelector('[data-testid="wallpaper-widget"]')?.getAttribute('data-size') ?? '',
    }))
    assert.equal(widgetLayout.docOverflow, true, `Bento 壁纸卡片横向溢出 @${size}`)
    assert.equal(widgetLayout.size, size, `Bento 壁纸卡片尺寸未切换为 ${size}`)
  }

  await page.evaluate(() => {
    window.location.hash = '#/plugins'
  })
  await page.waitForTimeout(500)
  await page.locator('[data-testid="plugin-uninstall-local-wallpaper"]').click()
  await page.locator('[data-testid="confirm-uninstall-plugin"]').click()
  await page.waitForFunction(() => document.querySelectorAll('[data-plugin-local="true"]').length === 0, null, { timeout: 4000 })
  assert.equal(await page.locator('[data-testid="plugin-row-local-wallpaper"]').count(), 0, '卸载后插件列表仍残留本地插件')
})

console.log('\n[14] 控制台错误汇总')
await test('无 pageerror / console.error（全程）', async () => {
  assert.deepEqual(consoleErrors, [])
})

console.log(`\nResult: ${passed} passed, ${failed} failed`)
await browser.close()
if (failed > 0) process.exit(1)
