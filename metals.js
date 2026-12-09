/**
 * @fileoverview
 * 黄金白银数据层：向扩展后台取报价并标准化为卡片可直接展示的结构。
 *
 * 数据来源（抓取与汇率换算都在 background/service worker 中完成，规避前台跨域限制）：
 * - 金价：`https://api.gold-api.com/price/XAU`
 * - 银价：`https://api.gold-api.com/price/XAG`
 * - 汇率：`https://open.er-api.com/v6/latest/USD`
 * - 换算规则：美元/盎司 -> 人民币/克
 *
 * 注意：这里不碰 DOM，也不读页面 i18n；标题映射需要的文案由调用方传入。
 */

import { createStoragePersistentStore } from './request-cache.js'

const DEFAULT_CACHE_TTL_MS = 60 * 1000
const STORAGE_KEY_PREFIX = 'chromeHomeMetalsCache:'

// 重要逻辑：所有贵金属卡展示的是同一份报价（XAU/XAG + USD/CNY），
// 缓存键固定为常量，多张卡片共享一次抓取；cardId 参数保留只为兼容调用方。
const SHARED_CACHE_KEY = '__metals__'

/**
 * 把后台返回的原始报价标准化。
 *
 * 注意：只保留稳定的 key（gold/silver）与数值，不带本地化文案，
 * 否则缓存会被语言污染、切语言后仍显示旧标题。
 *
 * @param {any} data 后台 `fetchMetalsQuote` 的 payload。
 * @returns {Array<object>} 标准化后的条目。
 */
export const normalizeMetalsItems = (data) => {
  const items = Array.isArray(data?.items) ? data.items : []
  return items.map((item) => ({
    key: item?.key === 'silver' ? 'silver' : 'gold',
    usdPrice: Number.isFinite(Number(item?.usdPrice)) ? Number(item.usdPrice) : null,
    cnyPrice: Number.isFinite(Number(item?.cnyPrice)) ? Number(item.cnyPrice) : null,
    timeText: String(item?.timeText || ''),
    changeUsd: null,
    changeCny: null
  }))
}

/**
 * 创建黄金白银客户端：所有卡片共享一份缓存结果（见 SHARED_CACHE_KEY），降低轮询带来的后台请求压力。
 *
 * @param {object} options
 * @param {function(object): Promise<object>} options.send 扩展内部消息发送。
 * @param {function(): number} [options.now] 当前时间戳。
 * @param {number} [options.cacheTtlMs] 缓存有效期。
 */
export const createMetalsClient = ({
  send,
  storage,
  now = Date.now,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS
} = {}) => {
  const cache = new Map()
  // 持久缓存：报价只活在页面实例里时，新开标签页必须重新等后台抓取，
  // 有了它就能先把上次报价画出来再静默刷新。
  const persistent = createStoragePersistentStore(storage, STORAGE_KEY_PREFIX)

  const readPersisted = async () => {
    if (!persistent) return null
    try {
      return await persistent.read(SHARED_CACHE_KEY)
    } catch {
      return null
    }
  }

  const writePersisted = async (entry) => {
    if (!persistent) return
    try {
      await persistent.write(SHARED_CACHE_KEY, entry, { keepKeys: [SHARED_CACHE_KEY] })
    } catch {
      // 写失败不影响本次展示。
    }
  }

  /**
   * 读取报价；命中未过期缓存时直接返回（缓存与语言无关）。
   *
   * @param {string} [cardId] 卡片 id，仅为签名兼容保留；缓存实际全局共享。
   * @param {{forceRefresh?: boolean}} [options] 是否强制刷新。
   */
  const load = async (cardId, { forceRefresh = false } = {}) => {
    const cached = cache.get(SHARED_CACHE_KEY)
    if (!forceRefresh && cached && now() - cached.ts < cacheTtlMs && Array.isArray(cached.items)) {
      return cached.items
    }

    // 内存未命中先看持久缓存，未过期就不必再打扰后台。
    if (!forceRefresh && !cached) {
      const persisted = await readPersisted()
      if (Array.isArray(persisted?.items) && now() - persisted.ts < cacheTtlMs) {
        cache.set(SHARED_CACHE_KEY, persisted)
        return persisted.items
      }
    }

    const res = await send({ type: 'fetchMetalsQuote' })
    if (!res?.ok) throw new Error(res?.error || '黄金白银抓取失败')
    const items = normalizeMetalsItems(res.data)
    if (!items.length) throw new Error('metals data missing')

    const entry = { ts: now(), items }
    cache.set(SHARED_CACHE_KEY, entry)
    void writePersisted(entry)
    return items
  }

  /**
   * 忽略 TTL 读取上次报价（内存优先，其次持久层），用于新标签页首帧直接绘制。
   */
  const peekStale = async () => {
    const cached = cache.get(SHARED_CACHE_KEY)
    if (Array.isArray(cached?.items)) return cached.items
    const persisted = await readPersisted()
    if (Array.isArray(persisted?.items)) {
      cache.set(SHARED_CACHE_KEY, persisted)
      return persisted.items
    }
    return null
  }

  const invalidate = (_cardId) => {
    cache.delete(SHARED_CACHE_KEY)
    void persistent?.remove?.(SHARED_CACHE_KEY)
  }

  return { load, peekStale, invalidate }
}
