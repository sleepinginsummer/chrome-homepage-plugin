/**
 * @fileoverview
 * 搜索与历史控制器：使用 Chrome 默认搜索，展示和清空本机历史。
 *
 * 设计目标：
 * - 配置读写走页面注入的 applyConfig/saveConfig，控制器不直接持有页面 state。
 * - 历史仍然存在配置里（config-store 负责追加去重），这里只负责展示与触发。
 *
 * 注意：
 * - 搜索前先落盘历史，当前标签页导航后页面会卸载。
 * - 重复提交用内部 isSearching 拦截，避免连点开出多批标签页。
 */

const HISTORY_ITEM_HEIGHT = 50
const HISTORY_PADDING = 150
const HISTORY_MAX_DISTANCE = 200

/**
 * 默认根节点。node 测试环境没有 document，这里必须用 typeof 探测而不是直接引用 document。
 */
const getDocument = () => (typeof document === 'undefined' ? null : document)


/**
 * 创建搜索与历史控制器。
 *
 * @param {object} options
 * @param {function(): object} options.getConfig 读取当前配置。
 * @param {function(object): void} options.applyConfig 写入控制器从后台拿到的最新配置。
 * @param {function(object): Promise<void>} options.saveConfig 持久化历史修改。
 * @param {function(object): Promise<object>} options.send 扩展内部消息发送。
 * @param {object} options.chromeApi Chrome 扩展 API。
 * @param {function(string=): void} [options.setError] 页面级错误提示位。
 * @param {object} [options.root=document] DOM 根节点。
 * @returns {{ renderHistory: function(): void,
 *   triggerSearch: function({shouldAddToHistory: boolean}): Promise<void>,
 *   bindSearchForm: function(): void, bindHistoryUi: function(): void,
 *   isSearching: function(): boolean }}
 */
export const createSearchController = ({
  getConfig,
  applyConfig,
  saveConfig,
  send,
  chromeApi,
  setError,
  root = getDocument()
}) => {
  // 重要逻辑：搜索进行中标记，避免连点重复导航。
  let searching = false
  let scrollProgress = 0

  const $ = (selector) => root?.querySelector?.(selector) || null

  const getHistory = () => {
    const history = getConfig()?.searchHistory
    return Array.isArray(history) ? history : []
  }


  /**
   * 追加历史：在存储层基于最新历史追加，避免多个新标签页拿旧数组互相覆盖。
   */
  const addToHistory = async (term) => {
    const res = await send({ type: 'addSearchHistory', keyword: term })
    if (!res?.ok) throw new Error(res?.error || '历史记录保存失败')
    applyConfig(res.data)
    renderHistory()
  }

  const scrollHistoryToCenter = (index) => {
    const list = $('#historyList')
    if (!list) return
    const itemCenter = HISTORY_PADDING + index * HISTORY_ITEM_HEIGHT + HISTORY_ITEM_HEIGHT / 2
    list.scrollTo({ top: itemCenter - list.clientHeight / 2, behavior: 'smooth' })
  }

  const updateHistoryTransforms = () => {
    const list = $('#historyList')
    if (!list) return
    const items = Array.from(root?.querySelectorAll?.('.history-item') || [])
    const centerOffset = list.clientHeight / 2
    scrollProgress = list.scrollTop + centerOffset

    for (const div of items) {
      const index = Number(div.dataset.index || 0)
      const itemCenter = index * HISTORY_ITEM_HEIGHT + HISTORY_ITEM_HEIGHT / 2 + HISTORY_PADDING
      const normalized = Math.min(Math.abs(scrollProgress - itemCenter), HISTORY_MAX_DISTANCE) / HISTORY_MAX_DISTANCE
      div.style.transform = `scale(${1 - normalized * 0.3})`
      div.style.opacity = String(1 - normalized * 0.7)
      div.style.filter = `blur(${normalized * 2}px)`
    }
  }

  const renderHistory = () => {
    const sidebar = $('#historySidebar')
    const footer = $('#historyFooter')
    const itemsRoot = $('#historyItems')
    if (!itemsRoot) return
    itemsRoot.innerHTML = ''

    const history = getHistory()
    sidebar?.classList.toggle('has-items', history.length > 0)
    if (footer) footer.hidden = history.length === 0

    history.forEach((term, index) => {
      const div = root?.createElement?.('div')
      div.className = 'history-item'
      div.dataset.index = String(index)
      div.innerHTML = '<span class="history-text"></span>'
      div.querySelector('.history-text').textContent = term
      div.addEventListener('click', async () => {
        const input = $('#keywordInput')
        if (input) input.value = term
        await triggerSearch({ shouldAddToHistory: false })
        scrollHistoryToCenter(index)
      })
      itemsRoot.appendChild(div)
    })

    requestAnimationFrame(updateHistoryTransforms)
  }

  const triggerSearch = async ({ shouldAddToHistory }) => {
    if (searching) return
    const keyword = $('#keywordInput')?.value.trim()
    if (!keyword) {
      setError?.('请输入关键词')
      return
    }
    setError?.('')

    searching = true
    try {
      // 结果会替换当前页面，先持久化关键词。
      if (shouldAddToHistory) await addToHistory(keyword)
      await chromeApi.search.query({ text: keyword, disposition: 'CURRENT_TAB' })
    } catch (err) {
      setError?.(err?.message || '搜索失败，请重试')
    } finally {
      searching = false
    }
  }

  /**
   * 绑定搜索表单与清空历史的交互。
   */
  const bindSearchForm = () => {
    $('#searchForm')?.addEventListener('submit', async (evt) => {
      evt.preventDefault()
      await triggerSearch({ shouldAddToHistory: true })
    })
    $('#keywordInput')?.addEventListener('keydown', (evt) => {
      if (evt.key !== 'Escape') return
      const input = $('#keywordInput')
      if (input) input.value = ''
      setError?.('')
    })
  }

  const bindHistoryUi = () => {
    $('#clearHistoryBtn')?.addEventListener('click', async () => {
      try {
        await saveConfig({ searchHistory: [] })
        renderHistory()
        setError?.('')
      } catch (err) {
        setError?.(err?.message || '清空历史失败')
      }
    })
    $('#historyList')?.addEventListener('scroll', () => updateHistoryTransforms())
  }

  return { renderHistory, triggerSearch, bindSearchForm, bindHistoryUi, isSearching: () => searching }
}
