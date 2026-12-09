/**
 * @fileoverview
 * Playwright 端到端冒烟：用 Playwright 启动 Chromium 加载未打包扩展，验证
 * 「扩展能启动、新标签页渲染与聚焦、favicon 资源、股票行情链路、链接卡片
 * UI 添加与持久化、选项页可打开、无页面异常」等主流程。
 *
 * 用法：
 *   npm install                      # 首次：安装依赖（含 playwright）
 *   npx playwright install chromium  # 首次：下载浏览器内核（约 170MB）
 *   npm run e2e                      # 跑端到端冒烟
 *
 * 说明：
 * - 用临时 profile，不碰本机 Chrome 的数据；结束时清理 profile。
 * - 行情等外部接口在沙箱/离线环境可能不可达：本冒烟只断言「请求已发出」，
 *   不要求接口返回成功；网络类失败按资源 URL 归属分类——白名单外部接口与图标源放行，
 *   扩展自身资源与未列出的外部地址判失败。
 * - 轮询间隔为 120s，短窗口内只能验证「挂载拉取一次且不重复风暴」；
 *   可见性暂停/恢复的完整逻辑由 tests/card-grid.test.js 单测覆盖。
 */

import { chromium } from 'playwright'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const EXT_DIR = realpathSync(rootDir)

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 明确允许失败的外部来源：行情/天气/热搜接口与第三方图标候选源。
 * 这些资源的失败（沙箱离线、目标站点没有图标等）属预期；其余一律判失败。
 */
const ALLOWED_FAILURE_HOSTS = new Set([
  'qt.gtimg.cn',       // 股票行情
  'bot.znzme.com',     // 天气 / 热搜
  'api.gold-api.com',  // 贵金属（通常由 service worker 发起，备列）
  'open.er-api.com',   // 汇率（同上）
  'favicon.im',        // 第三方图标候选源
  'example.com'        // E2E 测试链接卡片的图标候选（apple-touch-icon / favicon.ico）
])

/**
 * 按归属分类失败的资源 URL：
 * - extension：扩展自身资源（脚本/样式/图片），任何失败都是回归；
 * - allowed：白名单内的外部接口与图标源；
 * - unknown：未列出的外部地址，判失败（防止新增依赖写错地址时漏报）。
 */
const classifyFailureUrl = (rawUrl) => {
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    return 'unknown'
  }
  if (url.protocol === 'chrome-extension:') {
    // favicon API 的结果取决于目标站点有没有图标，允许失败；扩展其他资源必须成功。
    return url.pathname.startsWith('/_favicon/') ? 'allowed' : 'extension'
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    const host = url.hostname
    return ALLOWED_FAILURE_HOSTS.has(host) || host.endsWith('.example.com') ? 'allowed' : 'unknown'
  }
  return 'unknown'
}

/** 应用层已处理的错误态文案（外部接口不可达等已知噪音）。 */
const isAppLevelNoise = (text) =>
  /Card:refreshFailed|gold api|usd cny|weather HTTP|hot news HTTP/i.test(text)

const main = async () => {
  const profile = mkdtempSync(join(tmpdir(), 'chrome-e2e-'))
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    // 完整版 Chromium（new headless）才支持命令行加载扩展；headless-shell 不行。
    channel: 'chromium',
    args: [
      `--load-extension=${EXT_DIR}`,
      `--disable-extensions-except=${EXT_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate,OptimizationHints'
    ]
  })

  const pageErrors = []
  const consoleErrors = []
  const extensionFailures = []
  const externalFailures = []
  const track = (page, label) => {
    page.on('pageerror', (err) => pageErrors.push(`[${label}] ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push({ label, text: msg.text(), locationUrl: msg.location()?.url || '' })
    })
    // 资源级失败按 URL 归属判定，避免「一刀切忽略所有 net::ERR」掩盖扩展自身资源缺失。
    page.on('requestfailed', (req) => {
      const errorText = req.failure()?.errorText || ''
      // 导航/重渲染主动取消的请求（ERR_ABORTED）不算失败。
      if (errorText === 'net::ERR_ABORTED') return
      const kind = classifyFailureUrl(req.url())
      if (kind === 'extension') extensionFailures.push(`[${label}] ${req.url()} (${errorText})`)
      else if (kind === 'unknown') externalFailures.push(`[${label}] ${req.url()} (${errorText})`)
    })
    page.on('response', (res) => {
      if (res.status() < 400) return
      const kind = classifyFailureUrl(res.url())
      if (kind === 'extension') extensionFailures.push(`[${label}] ${res.url()} (HTTP ${res.status()})`)
      else if (kind === 'unknown') externalFailures.push(`[${label}] ${res.url()} (HTTP ${res.status()})`)
    })
  }

  try {
    // ---------- 1. service worker ----------
    let sw = context.serviceWorkers()[0]
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 })
    const extensionId = new URL(sw.url()).host
    check('service worker 启动', Boolean(extensionId), extensionId)

    // ---------- 2. 新标签页 ----------
    const page = await context.newPage()
    track(page, 'newtab')

    const faviconHits = []
    const svgFaviconHits = []
    let quoteRequests = 0
    page.on('response', (res) => {
      if (/icons\/icon\d+\.png/.test(res.url())) faviconHits.push(res.status())
    })
    page.on('request', (req) => {
      if (req.url().endsWith('icon.svg')) svgFaviconHits.push(req.url())
      if (req.url().includes('qt.gtimg.cn')) quoteRequests += 1
    })

    // 验证 newtab 覆盖：导航到 chrome://newtab，扩展注册了覆盖时会被重定向到扩展页。
    // （注意：Playwright/CDP 直接新建的 target 不走覆盖链路，所以必须经 chrome://newtab 验证。）
    let overrideHit = false
    try {
      await page.goto('chrome://newtab', { timeout: 8000 })
      await page.waitForLoadState('domcontentloaded')
      overrideHit = page.url().startsWith('chrome-extension://') && page.url().includes('/newtab.html')
    } catch {
      overrideHit = false
    }
    if (!overrideHit) {
      // 环境不支持覆盖链路时，直接导航到扩展页继续验证后续流程。
      await page.goto(`chrome-extension://${extensionId}/newtab.html`)
    }
    check('newtab 覆盖机制生效', overrideHit, overrideHit ? 'chrome://newtab 重定向到扩展页' : '未走覆盖链路，改为直接导航（不影响其余检查）')

    await page.reload()
    await page.waitForSelector('#keywordInput', { timeout: 10000 })
    check('新标签页渲染出搜索框', true)

    const focusedId = await page.evaluate(() => document.activeElement?.id || '')
    check('搜索框自动聚焦', focusedId === 'keywordInput', `activeElement=${focusedId || '(无)'}`)

    // 断言改用确定性口径：页面声明的 icon 必须是小尺寸 PNG，且能取到 200。
    // 只看 response 事件会偶发失败——favicon 命中浏览器缓存时不会再发请求。
    const favicon = await page.evaluate(async () => {
      const href = document.querySelector('link[rel="icon"]')?.getAttribute('href') || ''
      if (!href) return { href, status: 0 }
      try {
        return { href, status: (await fetch(href)).status }
      } catch {
        return { href, status: 0 }
      }
    })
    check(
      'favicon 使用小尺寸 PNG',
      /icons\/icon\d+\.png$/.test(favicon.href) && favicon.status === 200,
      `声明: ${favicon.href || '(无)'}，请求状态: ${favicon.status}`
    )
    check('不再请求已删除的 icon.svg', svgFaviconHits.length === 0, svgFaviconHits.join(', '))

    // ---------- 3. 股票行情链路 ----------
    const stockCard = { id: 'e2e-stock-1', type: 'stock', title: '股票', symbols: ['600000'] }
    // 挂载前重置计数：整个观察窗口严格断言「只拉一次」，防止「先重复请求后安静」漏报。
    quoteRequests = 0
    await sw.evaluate((config) => chrome.storage.local.set({ chromeHomeConfig: config }), { cards: [stockCard] })
    await page.reload()
    await page.waitForSelector('.card-stock', { timeout: 10000 })
    check('股票卡片渲染', true)

    await sleep(3000)
    check('挂载恰好拉取一次行情（前 3 秒）', quoteRequests === 1, `qt.gtimg.cn 请求数=${quoteRequests}`)
    await sleep(4000)
    check('7 秒窗口内无新增行情请求', quoteRequests === 1, `qt.gtimg.cn 请求数=${quoteRequests}`)

    // ---------- 4. 链接卡片：UI 添加 + 持久化 ----------
    await page.click('.card-add')
    await page.waitForSelector('#addChooserOverlay', { state: 'visible', timeout: 5000 })
    await page.click('#addChooserCardBtn')
    await page.waitForSelector('#cardModalOverlay', { state: 'visible', timeout: 5000 })
    await page.fill('#cardModalTitleInput', 'E2E 测试卡')
    await page.fill('#cardModalUrlInput', 'https://example.com/')
    await page.click('#cardModalSaveBtn')

    const addedCard = page.locator('.card-title', { hasText: 'E2E 测试卡' })
    await addedCard.waitFor({ state: 'visible', timeout: 5000 })
    check('UI 添加链接卡片', true)

    await page.reload()
    await addedCard.waitFor({ state: 'visible', timeout: 5000 })
    check('刷新后链接卡片仍在（持久化）', true)

    // ---------- 5. 选项页 ----------
    const optionsPage = await context.newPage()
    track(optionsPage, 'options')
    await optionsPage.goto(`chrome-extension://${extensionId}/options.html`)
    await optionsPage.waitForLoadState('domcontentloaded')
    const optionsTitle = await optionsPage.title()
    check('选项页可打开', optionsTitle === '同步设置', `title=${optionsTitle}`)
    await optionsPage.close()

    // ---------- 6. 异常汇总 ----------
    check('无页面 JS 异常', pageErrors.length === 0, pageErrors.join('; '))
    check('无扩展自身资源加载失败', extensionFailures.length === 0, extensionFailures.join('; '))
    check('无未列白名单的外部资源失败', externalFailures.length === 0, externalFailures.join('; '))

    // 控制台错误：资源类的按 location 里的资源 URL 归属判定（探针确认该字段就是失败资源本身），
    // 无法归属的保守判失败；其余仅命中已知应用层噪音文案才放行。
    const realConsoleErrors = consoleErrors
      .filter(({ text, locationUrl }) => {
        if (isAppLevelNoise(text)) return false
        if (/Failed to load resource|net::ERR/i.test(text)) {
          return locationUrl ? classifyFailureUrl(locationUrl) !== 'allowed' : true
        }
        return true
      })
      .map(({ label, text }) => `[${label}] ${text}`)
    check('无非预期控制台错误', realConsoleErrors.length === 0, realConsoleErrors.join('; '))
  } finally {
    await context.close().catch(() => {})
    rmSync(profile, { recursive: true, force: true })
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n结果：${results.length - failed.length}/${results.length} 通过`)
  if (failed.length) {
    console.log(`失败项：${failed.map((item) => item.name).join('、')}`)
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error('端到端冒烟执行失败：', error?.message || error)
  process.exitCode = 1
})
