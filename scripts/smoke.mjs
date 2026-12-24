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
    console.error(`  ✗ ${name}\n    ${process.env.SMOKE_DEBUG ? String(err.stack || err) : String(err).split('\n')[0]}`)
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

await test('115% / 125% 缩放：全部 21 条路由无横向溢出，核心引擎卡仍可见', async () => {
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
    return { body: getComputedStyle(document.body).fontSize, caption: getComputedStyle(document.querySelector('.type-caption')).fontSize, min: Math.min(...sizes) }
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
    ytdlp: ['文件命名模板', '代理策略', '浏览器 Cookies 读取', '默认封装格式', '自动嵌入字幕'],
    ncmdump: ['同源目录开关', '同名文件策略', '保留元数据', '保留专辑封面', '并发线程数'],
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
  assert.equal(await page.locator('[data-testid="plugin-trust-switch"] [role="switch"]').count(), 1)
  await page.locator('[data-testid="plugin-trust-switch"] [role="switch"]').click()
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

await test('严格隔离拦截外部 native 插件并显示原因；切回宽松后放行；本地插件跨导航持久化', async () => {
  await go('settings')
  await page.locator('[data-testid="plugin-trust-strict"]').click()
  await page.waitForTimeout(180)
  await go('plugins')
  await page.locator('[data-testid="install-plugin-button"]').click()
  await page.waitForTimeout(150)
  await page.locator('[data-testid="plugin-install-path"]').fill('D:/UsefulTool/plugins/evil-native/manifest.json')
  await page.selectOption('[data-testid="plugin-install-scope"]', 'native')
  await page.locator('[data-testid="confirm-install-plugin"]').click()
  await page.waitForTimeout(250)
  assert.equal(await page.locator('[data-testid="plugin-row-local-evil-native"]').count(), 1)
  assert.equal(await page.locator('[data-testid="plugin-policy-blocked-local-evil-native"]').count(), 1)
  assert.ok((await page.locator('[data-testid="plugin-policy-blocked-local-evil-native"]').innerText()).includes('严格隔离'))
  assert.equal((await page.locator('[data-testid="plugin-origin-local-evil-native"]').innerText()).trim(), '外部')
  assert.ok((await bodyText()).includes('策略拦截 1'))
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(350)
  assert.equal(await page.locator('[data-testid="plugin-row-local-evil-native"]').count(), 1)
  assert.equal(await page.locator('[data-testid="plugin-policy-blocked-local-evil-native"]').count(), 1)
  await go('settings')
  await page.locator('[data-testid="plugin-trust-permissive"]').click()
  await page.waitForTimeout(150)
  await go('plugins')
  assert.equal(await page.locator('[data-testid="plugin-policy-blocked-local-evil-native"]').count(), 0)
  assert.equal(await page.locator('[data-testid^="plugin-origin-"]').count(), 0)
  assert.ok((await page.locator('[data-testid="plugin-row-local-evil-native"]').innerText()).includes('原生绑定'))
  await page.locator('[data-testid="plugin-uninstall-local-evil-native"]').click()
  await page.waitForTimeout(150)
  assert.equal(await page.locator('[data-testid="plugin-row-local-evil-native"]').count(), 0)
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(250)
  assert.equal(await page.locator('[data-testid="plugin-row-local-evil-native"]').count(), 0)
})

await test('跨页联动：禁用校园网/书签插件 → 侧栏+工作台状态卡/书签卡隐藏、组件归属降权、托盘预览隐藏', async () => {
  await go('plugins')
  await page.locator('[data-testid="plugin-toggle-campus-auth"]').click()
  await page.locator('[data-testid="plugin-toggle-bookmarks"]').click()
  await page.waitForTimeout(150)
  await go('dashboard')
  assert.equal(await page.locator('[data-plugin-nav="campus-auth"]').count(), 0)
  assert.equal(await page.locator('[data-plugin-nav="bookmarks"]').count(), 0)
  assert.equal(await page.locator('[data-testid="dashboard-status-campus-auth"]').count(), 0)
  assert.equal(await page.locator('[data-testid="dashboard-bookmark-card"]').count(), 0)
  assert.ok((await page.locator('[data-testid="dashboard-status-plugins"]').innerText()).includes('9 / 11'))
  const cols = await page.evaluate(() => getComputedStyle(document.querySelector('[aria-label="全局状态"]')).gridTemplateColumns.split(' ').length)
  assert.equal(cols, 3)
  assert.ok((await page.locator('[data-testid="dashboard-clipboard-card"]').getAttribute('class')).includes('col-span-12'))
  await go('settings')
  assert.equal(await page.locator('[data-testid="tray-preview-campus"]').count(), 0)
  await go('plugins')
  await page.locator('[data-testid="plugin-toggle-campus-auth"]').click()
  await page.locator('[data-testid="plugin-toggle-bookmarks"]').click()
  await page.waitForTimeout(150)
  await go('dashboard')
  assert.equal(await page.locator('[data-testid="dashboard-status-campus-auth"]').count(), 1)
  assert.equal(await page.locator('[data-testid="dashboard-bookmark-card"]').count(), 1)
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

console.log('\n[11] 控制台错误汇总')
await test('无 pageerror / console.error（全程）', async () => {
  assert.deepEqual(consoleErrors, [])
})

console.log(`\nResult: ${passed} passed, ${failed} failed`)
await browser.close()
if (failed > 0) process.exit(1)
