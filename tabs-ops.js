/**
 * @fileoverview
 * tabs 操作的本地实现（用于 message 兜底）。
 *
 * 注意：
 * - 为网址卡片等入口打开新标签页。
 * - urls 会做过滤，避免空字符串导致异常。
 */


/**
 * 总是新开标签页打开首个地址并切换，其余在后台打开。
 */
export const openTabsInNewActive = async (chromeApi, urls) => {
  const list = Array.isArray(urls) ? urls.filter(Boolean) : []
  if (!list.length) return

  const [first, ...rest] = list
  await chromeApi.tabs.create({ url: first, active: true })

  for (const url of rest) {
    await chromeApi.tabs.create({ url, active: false })
  }
}

