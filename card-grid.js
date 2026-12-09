/**
 * @fileoverview
 * 卡片网格：按卡片类型注册表渲染卡片、初始化数据、分发点击与资源回收，并负责拖拽排序。
 *
 * 设计目标：
 * - 这里只认注册表，不认识具体卡片域；每个域提供
 *   `{ className, render(card, div), initialize?, poll?, handleClick?, cleanup? }`。
 * - 轮询定时器、图标加载取消函数、拖拽状态都由网格统一持有与清理，
 *   避免页面 state 里散落多份计时器集合。
 *
 * 注意：
 * - `render(card, div)` 可以返回一个清理函数（例如图标加载的取消器），网格会在重渲染时调用。
 * - 拖拽排序提交后不重渲染（DOM 已是新顺序），只持久化并触发自动推送。
 */

import { createCardDragController } from './card-drag.js'

const DEFAULT_TYPE = 'link'
// 轮询间隔：由 60s 提到 120s，周期请求数与定时器唤醒次数减半；行情时效性以该值为准，手动刷新不受影响。
const DEFAULT_POLL_INTERVAL_MS = 2 * 60 * 1000
// 调度器最小唤醒间隔：避免 nextDueAt 已过期时排出一个 0ms 的忙循环。
const POLL_MIN_DELAY_MS = 250

/**
 * 默认根节点。node 测试环境没有 document，这里必须用 typeof 探测而不是直接引用 document。
 */
const getDocument = () => (typeof document === 'undefined' ? null : document)

const ADD_CARD_ICON = `
    <svg class="card-add-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <line x1="12" y1="6" x2="12" y2="18"></line>
      <line x1="6" y1="12" x2="18" y2="12"></line>
    </svg>
  `

/**
 * 创建卡片网格。
 *
 * @param {object} options
 * @param {object} options.cards 卡片仓储门面：list/persist/apply/schedulePush。
 * @param {object} options.registry 卡片类型注册表。
 * @param {function(string): Promise<void>} [options.openUrl] 链接卡片的默认点击行为。
 * @param {function(object): void} [options.onContextMenu] 右键卡片菜单。
 * @param {function(): void} [options.onAddCard] 点击新增卡片。
 * @param {function(Error): void} [options.onDragError] 拖拽排序失败回调。
 * @param {function(): string} [options.getLang] 当前语言，参与渲染签名（切语言后卡片文本要跟着变）。
 * @param {function(object): object} [options.createDragController] 拖拽控制器工厂，测试可注入。
 * @param {object} [options.root=document] DOM 根节点。
 * @returns {{ render: function(): void, deleteCard: function(string): Promise<void>,
 *   isDragging: function(): boolean, initDrag: function(): void }}
 */
export const createCardGrid = ({
  cards,
  registry,
  openUrl,
  onContextMenu,
  onAddCard,
  onDragError,
  getLang,
  root = getDocument(),
  createDragController = createCardDragController
}) => {
  let dragging = false
  let dragController = null
  // cardId -> 轮询条目 { cardId, div, tokenDatasetKey, loadData, intervalMs, nextDueAt }
  const pollTimers = new Map()
  // 整个网格共用一个自调度定时器，见 scheduleNextPoll。
  let pollTimer = null
  let visibilityBound = false
  // 上一次渲染的签名，用于跳过无效重建，见 computeRenderKey。
  let lastRenderKey = null
  const resourceCleanups = new Set()

  const now = () => Date.now()
  const $ = (selector) => root?.querySelector?.(selector) || null
  const entryFor = (card) => registry?.[card?.type || DEFAULT_TYPE] || registry?.[DEFAULT_TYPE]

  const clearPolling = () => {
    if (pollTimer) clearTimeout(pollTimer)
    pollTimer = null
    pollTimers.clear()
  }

  /**
   * 单个调度器：按「最早到期」安排下一次唤醒。
   *
   * 原实现是每张数据卡各自一个 setInterval，四张卡就是四个定时器、四次后台唤醒；
   * 合并成一个自调度定时器后，同一时刻只存在一个 timer，且仍保持各卡自己的间隔。
   */
  const scheduleNextPoll = () => {
    if (pollTimer) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
    const doc = getDocument()
    // 页面隐藏时不排程；回到前台由 visibilitychange 统一恢复并补拉。
    if (doc?.hidden) return
    let earliest = null
    for (const entry of pollTimers.values()) {
      if (earliest === null || entry.nextDueAt < earliest) earliest = entry.nextDueAt
    }
    if (earliest === null) return
    pollTimer = setTimeout(runDuePolls, Math.max(POLL_MIN_DELAY_MS, earliest - now()))
  }

  /**
   * 执行所有已到期的轮询：不强制刷新，走各域客户端的 TTL 缓存；卡片已删除时 runPollTick 内部跳过。
   */
  function runDuePolls() {
    pollTimer = null
    const current = now()
    for (const entry of pollTimers.values()) {
      if (entry.nextDueAt > current) continue
      entry.nextDueAt = current + entry.intervalMs
      runPollTick(entry)
    }
    scheduleNextPoll()
  }

  const clearResources = () => {
    for (const cancel of resourceCleanups) cancel?.()
    resourceCleanups.clear()
  }

  /**
   * 执行一次轮询 tick：不强制刷新，走各域客户端的 TTL 缓存；卡片已删除时直接跳过。
   */
  const runPollTick = (entry) => {
    const latest = cards.getById(entry.cardId)
    if (!latest) return
    void entry.loadData(latest, {
      cardEl: entry.div,
      renderToken: entry.div.dataset[entry.tokenDatasetKey],
      forceRefresh: false
    })
  }


  /**
   * 重要逻辑：标签页隐藏（切走或最小化）时停掉全部轮询定时器，避免后台空耗网络/CPU；
   * 回到前台恢复定时器并按卡片补拉一次（同样走缓存，未过期就不发请求）。
   * 每个网格实例只绑定一次；node 测试环境没有 document，直接跳过。
   */
  const bindVisibilityPause = () => {
    const doc = getDocument()
    if (!doc || typeof doc.addEventListener !== 'function' || visibilityBound) return
    visibilityBound = true
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) {
        // 只停一个调度器即可；条目的 nextDueAt 保留，回前台时统一重置。
        if (pollTimer) clearTimeout(pollTimer)
        pollTimer = null
        return
      }
      for (const entry of pollTimers.values()) {
        entry.nextDueAt = now() + entry.intervalMs
        runPollTick(entry)
      }
      scheduleNextPoll()
    })
  }

  /**
   * 定时轮询：立刻拉一次，之后按间隔刷新，直到重渲染时统一清理。
   * 页面当前处于隐藏状态时先不启动定时器，等回到前台再启动并补拉。
   */
  const startPolling = (card, div, poll) => {
    const { tokenDatasetKey, loadData, intervalMs = DEFAULT_POLL_INTERVAL_MS } = poll
    const renderToken = crypto.randomUUID()
    div.dataset[tokenDatasetKey] = renderToken
    // 挂载时不强制刷新：全新页面缓存为空、本来就会拉取；页面内重渲染则优先命中缓存，
    // 避免每次配置变更都全量重拉行情。
    void loadData(card, { cardEl: div, renderToken, forceRefresh: false })

    const entry = { cardId: card.id, div, tokenDatasetKey, loadData, intervalMs, nextDueAt: now() + intervalMs }
    pollTimers.set(card.id, entry)
    bindVisibilityPause()
    const doc = getDocument()
    if (!(doc && doc.hidden)) scheduleNextPoll()
  }

  const initializeCard = (card, div) => {
    const entry = entryFor(card)
    if (entry?.initialize) {
      entry.initialize(card, div)
      return
    }
    if (entry?.poll) startPolling(card, div, entry.poll)
  }

  const handleCardClick = async (card, evt) => {
    if (dragging) return
    const entry = entryFor(card)
    if (entry?.handleClick) {
      await entry.handleClick(card, evt)
      return
    }
    if (card?.url) await openUrl?.(card.url)
  }

  const cleanupCard = async (card, remainingCards) => {
    const cleanup = entryFor(card)?.cleanup
    if (cleanup) await cleanup(card, remainingCards)
  }

  const createCardElement = (card) => {
    const div = root.createElement('div')
    const entry = entryFor(card)
    div.className = entry?.className || 'card'
    const cancel = entry?.render?.(card, div)
    if (typeof cancel === 'function') resourceCleanups.add(cancel)

    div.draggable = true
    div.dataset.cardId = card.id
    div.addEventListener('click', (evt) => void handleCardClick(card, evt))
    div.addEventListener('contextmenu', (evt) => {
      evt.preventDefault()
      onContextMenu?.({ x: evt.clientX, y: evt.clientY, cardId: card.id })
    })
    return div
  }

  /**
   * 全量重渲染：先清理拖拽、图标加载与轮询，再按当前卡片顺序重建。
   */
  /** 入场动画类的保留时长：足够覆盖交错浮现，又不会长期压住 hover 过渡。 */
  const ENTER_CLASS_TTL_MS = 800

  /**
   * 占位骨架交叉淡出。
   * 占位层是绝对定位的独立图层，淡出期间真实卡片同时淡入，因此网格区不会出现空白帧（避免整页闪一下）。
   */
  const hidePlaceholder = () => {
    const placeholder = root.querySelector?.('#cardsPlaceholder')
    if (!placeholder || placeholder.dataset.hiding) return
    placeholder.dataset.hiding = '1'
    placeholder.classList?.add('is-hidden')
    setTimeout(() => placeholder.remove?.(), 220)
  }

  /**
   * 渲染签名：卡片内容 + 语言。
   *
   * 用途是跳过无效重建——主题切换、同步状态变化、设置里改了与卡片无关的项时，
   * main() 也会再调一次 render()，但此时卡片清单没变，重建 DOM 只会白扔一次
   * innerHTML 清空、事件绑定与轮询重新初始化。语言必须入签名，否则切语言后
   * 卡片的默认标题不会跟着变。
   */
  const computeRenderKey = () => {
    const list = cards.list()
    return `${typeof getLang === 'function' ? getLang() : ''}|${list.map((card) => JSON.stringify(card)).join('|')}`
  }

  const render = (options = {}) => {
    const container = $('#cardsGrid')
    if (!container) return

    const nextKey = computeRenderKey()
    if (!options.force && nextKey === lastRenderKey) return

    dragController?.cancel({ restore: false })
    clearResources()
    clearPolling()
    hidePlaceholder()
    container.innerHTML = ''
    lastRenderKey = nextKey

    for (const card of cards.list()) {
      const div = createCardElement(card)
      container.appendChild(div)
      initializeCard(card, div)
    }

    const addCard = root.createElement('button')
    addCard.type = 'button'
    addCard.className = 'card card-add'
    addCard.innerHTML = ADD_CARD_ICON
    addCard.addEventListener('click', () => onAddCard?.())
    container.appendChild(addCard)

    // 入场动画只在首次有卡片渲染时播一次：dataset 打标防重放，TTL 到期移除类，
    // 之后增删改/同步触发的重渲染不会再整体闪一遍。
    if (!container.dataset.cardsEntered && cards.list().length > 0) {
      container.dataset.cardsEntered = '1'
      container.className = `${container.className} cards-enter`.trim()
      setTimeout(() => {
        container.className = container.className.replace(/\bcards-enter\b/, '').trim()
      }, ENTER_CLASS_TTL_MS)
    }
  }

  /**
   * 拖拽排序提交：按新顺序重排卡片并持久化，不重渲染（DOM 已是新顺序）。
   */
  const persistOrder = async (orderedIds) => {
    const list = cards.list()
    const byId = new Map(list.map((card) => [card.id, card]))
    const orderedIdSet = new Set(orderedIds)
    const next = [...orderedIds.map((id) => byId.get(id)).filter(Boolean), ...list.filter((card) => !orderedIdSet.has(card.id))]
    if (next.every((card, index) => card.id === list[index]?.id)) return

    await cards.persist(next)
    cards.schedulePush?.()
  }

  /**
   * 初始化拖拽排序（只做一次）。
   */
  const initDrag = () => {
    if (dragController) return
    dragController = createDragController({
      root: $('#cardsGrid'),
      onCommit: persistOrder,
      onDragStateChange: (next) => {
        dragging = Boolean(next)
      },
      onError: (error) => {
        onDragError?.(error)
        // 拖拽失败时 DOM 可能停在中间状态，必须强制重建。
        render({ force: true })
      }
    })
  }

  /**
   * 删除卡片：先持久化，再回收该卡片的外部资源，最后重渲染。
   */
  const deleteCard = async (id) => {
    const list = cards.list()
    const removedCard = list.find((card) => card.id === id)
    const next = list.filter((card) => card.id !== id)

    await cards.persist(next)
    if (removedCard) await cleanupCard(removedCard, next)
    render()
    cards.schedulePush?.()
  }

  return { render, deleteCard, isDragging: () => dragging, initDrag }
}
