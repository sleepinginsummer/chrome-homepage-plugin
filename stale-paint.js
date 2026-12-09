/**
 * @fileoverview
 * 首帧「先画旧值」的公共逻辑（stale-while-revalidate）。
 *
 * 为什么需要：各数据客户端的内存缓存只活在单个页面实例里，新开标签页时一定是空的，
 * 于是每张卡都要先显示「加载中」再等一轮网络。把上次的数据持久化后，挂载时先把旧值画出来，
 * 网络结果回来再覆盖，用户第一眼就有内容。
 *
 * 注意：
 * - 每张卡只执行一次（用 dataset 打标），周期刷新不会再走这条路，避免重复读存储。
 * - 空数组视为「没有数据」，避免把空列表画成「暂无数据」。
 */

const hasData = (value) => (Array.isArray(value) ? value.length > 0 : Boolean(value))

/**
 * 首次加载时读取旧值并绘制。
 *
 * @param {HTMLElement|null|undefined} cardEl 卡片根元素。
 * @param {string} flagKey 打标用的 dataset 键，例如 `stockStalePainted`。
 * @param {function(): Promise<*>} readStale 读取旧值，返回 null/undefined/空数组表示没有。
 * @param {function(*): void} paint 用旧值写入 DOM。
 * @returns {Promise<boolean>} 是否真的画了旧值。
 */
export const paintStaleOnce = async (cardEl, flagKey, readStale, paint) => {
  if (!cardEl?.dataset || cardEl.dataset[flagKey] === '1') return false
  // 先打标再 await：并发调用（轮询 + 手动刷新）不会重复读存储。
  cardEl.dataset[flagKey] = '1'
  let stale = null
  try {
    stale = await readStale?.()
  } catch {
    return false
  }
  if (!hasData(stale)) return false
  paint?.(stale)
  return true
}
