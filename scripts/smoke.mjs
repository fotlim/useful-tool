import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:4173'
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'

const ROUTES = [
  'dashboard', 'campus-auth', 'proxy', 'network-tools', 'downloader', 'video', 'ncm',
  'cloud', 'converter', 'bookmarks', 'clipboard', 'memory', 'startup',
  'plugins', 'plugin-hash', 'plugin-lan', 'plugin-qr', 'components', 'logs', 'settings', 'design-system',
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
    console.error(`  ✗ ${name}\n    ${String(err).split('\n')[0]}`)
  }
}

const browser = await chromium.launch({ executablePath: EDGE, headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
const page = await context.newPage()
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
  await page.locator('[data-testid="open-plugin-hash"]').click()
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

await test('暗色态 surface-dark 卡片：surface-dark-soft 底 + 1px hairline outline', async () => {
  await page.evaluate(() => localStorage.setItem('ut-theme', 'dark'))
  await go('dashboard')
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(250)
  const cards = await page.evaluate(() =>
    [...document.querySelectorAll('.bg-surface-dark')].map((el) => {
      const c = getComputedStyle(el)
      return { bg: c.backgroundColor, width: c.outlineWidth, style: c.outlineStyle, color: c.outlineColor }
    }),
  )
  assert.ok(cards.length >= 3, 'expected dashboard dark cards to exist')
  for (const card of cards) {
    assert.equal(card.bg, 'rgb(31, 30, 27)') // surface-dark-soft #1f1e1b
    assert.equal(card.width, '1px')
    assert.equal(card.style, 'solid')
    assert.ok(card.color.includes('250, 249, 245') && card.color.includes('0.14'))
  }
  await page.evaluate(() => localStorage.setItem('ut-theme', 'light'))
  await page.reload({ waitUntil: 'networkidle' })
  const lightBg = await page.evaluate(() => getComputedStyle(document.querySelector('.bg-surface-dark')).backgroundColor)
  assert.equal(lightBg, 'rgb(31, 30, 27)') // light 的局部暗卡也走 dark surface scope → surface-dark-soft
})

await test('浅色 .bg-surface-dark 内 Badge 与次级文本的计算文字色为浅色', async () => {
  await page.evaluate(() => localStorage.setItem('ut-theme', 'light'))
  await go('dashboard')
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(250)
  const s = await page.evaluate(() => {
    const root = [...document.querySelectorAll('.bg-surface-dark')].find((el) => (el.textContent || '').includes('可清理'))
    const badge = [...root.querySelectorAll('span')].find((el) => (el.textContent || '').trim() === '可清理')
    const secondary = [...root.querySelectorAll('div, span, p')].find(
      (el) => el.children.length === 0 && (el.textContent || '').trim() === '已用 · 系统缓存 2.4 GB',
    )
    const button = [...root.querySelectorAll('button')].find((el) => (el.textContent || '').includes('释放 2.4 GB'))
    const bc = getComputedStyle(badge)
    const sc = getComputedStyle(secondary)
    const btc = getComputedStyle(button)
    return {
      badgeColor: bc.color,
      badgeBg: bc.backgroundColor,
      secondaryColor: sc.color,
      buttonBg: btc.backgroundColor,
      buttonColor: btc.color,
      buttonBorder: btc.borderTopColor,
      buttonBorderWidth: btc.borderTopWidth,
    }
  })
  assert.equal(s.badgeColor, 'rgb(250, 249, 245)')
  assert.equal(s.badgeBg, 'rgba(93, 184, 166, 0.16)')
  assert.equal(s.secondaryColor, 'rgb(160, 157, 150)')
  assert.equal(s.buttonBg, 'rgb(37, 35, 32)')
  assert.equal(s.buttonColor, 'rgb(250, 249, 245)')
  assert.ok(s.buttonBorder.includes('250, 249, 245') && s.buttonBorder.includes('0.14'))
  assert.equal(s.buttonBorderWidth, '1px')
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

await test('1440×900 侧边栏无滚动：插件中心 / 组件管理 / 日志中心 / 全局设置 可点', async () => {
  await go('dashboard')
  const side = await page.evaluate(() => {
    const nav = document.querySelector('aside nav')
    const nr = nav.getBoundingClientRect()
    return {
      scroll: nav.scrollHeight,
      client: nav.clientHeight,
      items: ['plugins', 'components', 'logs', 'settings'].map((id) => {
        const el = document.querySelector(`[data-nav="${id}"]`)
        const r = el.getBoundingClientRect()
        const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)
        return { id, inside: r.top >= nr.top && r.bottom <= nr.bottom, hit: el.contains(hit) }
      }),
    }
  })
  assert.equal(side.scroll, side.client)
  for (const it of side.items) assert.deepEqual(it, { ...it, inside: true, hit: true }, `sidebar ${it.id}`)
})

await test('工作台去重与数据自洽：1 个释放入口；37% 对应 11.8·31.9；默认通用问候语', async () => {
  await go('dashboard')
  const state = await page.evaluate(() => {
    const text = document.body.innerText
    return {
      h1: document.querySelector('h1')?.innerText.trim(),
      releaseButtons: [...document.querySelectorAll('main button')].filter((b) => (b.textContent || '').includes('释放')).length,
      n37: (text.match(/37%/g) || []).length,
      nmem: (text.match(/11\.8 \/ 31\.9/g) || []).length,
      nspeed: (text.match(/12\.4 MB\/s/g) || []).length,
      ndl: (text.match(/活跃下载/g) || []).length,
    }
  })
  assert.equal(state.h1, '你好，欢迎回来。')
  assert.equal(state.releaseButtons, 1)
  assert.equal(state.n37, 1)
  assert.equal(state.nmem, 1)
  assert.equal(state.nspeed, 1)
  assert.equal(state.ndl, 1)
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

console.log('\n[9] 控制台错误汇总')
await test('无 pageerror / console.error（全程）', async () => {
  assert.deepEqual(consoleErrors, [])
})

console.log(`\nResult: ${passed} passed, ${failed} failed`)
await browser.close()
if (failed > 0) process.exit(1)
