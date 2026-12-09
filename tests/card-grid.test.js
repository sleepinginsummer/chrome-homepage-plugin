import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCardGrid } from '../card-grid.js'

const createElement = (tag = 'div') => {
  const listeners = new Map()
  const children = []
  const el = {
    tagName: tag,
    className: '',
    innerHTML: '',
    textContent: '',
    hidden: false,
    dataset: {},
    children,
    appendChild: (node) => {
      children.push(node)
      return node
    },
    addEventListener: (type, listener) => listeners.set(type, listener),
    fire: (type, event = {}) => listeners.get(type)?.({ preventDefault: vi.fn(), target: el, ...event })
  }
  // 最小 classList 替身：只为断言占位层的淡出类是否被加上。
  el.classList = {
    add: (cls) => {
      if (!el.classList.contains(cls)) el.className = `${el.className} ${cls}`.trim()
    },
    contains: (cls) => el.className.split(/\s+/).includes(cls)
  }
  return el
}

const createHarness = ({ seedCards = [], registry, ...overrides } = {}) => {
  const container = createElement()
  const store = [...seedCards]
  let dragOptions = null

  const cards = {
    list: vi.fn(() => store),
    getById: vi.fn((id) => store.find((card) => card.id === id) || null),
    persist: vi.fn(async (next) => {
      store.length = 0
      store.push(...next)
    }),
    apply: vi.fn(),
    schedulePush: vi.fn(),
    ...overrides.cards
  }

  const grid = createCardGrid({
    cards,
    registry,
    openUrl: overrides.openUrl ?? vi.fn(async () => {}),
    onContextMenu: overrides.onContextMenu ?? vi.fn(),
    onAddCard: overrides.onAddCard ?? vi.fn(),
    onDragError: overrides.onDragError ?? vi.fn(),
    getLang: overrides.getLang,
    root: {
      querySelector: (selector) => {
        if (selector === '#cardsGrid') return container
        if (selector === '#cardsPlaceholder') return overrides.placeholder ?? null
        return null
      },
      createElement
    },
    createDragController: (options) => {
      dragOptions = options
      return { cancel: vi.fn() }
    }
  })

  return { grid, cards, container, store, dragOptions: () => dragOptions }
}

const LINK_CARD = { id: 'c1', title: 'A', url: 'https://example.com' }
const WEATHER_CARD = { id: 'c2', type: 'weather', city: '南京' }

describe('card grid rendering', () => {
  it('renders every card through its registry entry plus the add button', () => {
    const renderCard = vi.fn((card, div) => {
      div.innerHTML = `title:${card.title}`
    })
    const { grid, container } = createHarness({
      seedCards: [LINK_CARD],
      registry: { link: { className: 'card', render: renderCard } }
    })

    grid.render()

    expect(renderCard).toHaveBeenCalledWith(LINK_CARD, expect.anything())
    const [cardEl, addBtn] = container.children
    expect(cardEl.className).toBe('card')
    expect(cardEl.innerHTML).toBe('title:A')
    expect(cardEl.dataset.cardId).toBe('c1')
    expect(cardEl.draggable).toBe(true)
    expect(addBtn.className).toBe('card card-add')
  })

  it('uses the type className and falls back to link for unknown types', () => {
    const { grid, container } = createHarness({
      seedCards: [WEATHER_CARD, { id: 'c3', type: 'unknown' }],
      registry: {
        weather: { className: 'card card-weather', render: () => {} },
        link: { className: 'card', render: () => {} }
      }
    })

    grid.render()

    expect(container.children[0].className).toBe('card card-weather')
    expect(container.children[1].className).toBe('card')
  })

  it('opens the add chooser from the add button', () => {
    const onAddCard = vi.fn()
    const { grid, container } = createHarness({ registry: { link: { render: () => {} } }, onAddCard })

    grid.render()
    container.children[0].fire('click')

    expect(onAddCard).toHaveBeenCalledOnce()
  })

  it('reports right clicks with the card id', () => {
    const onContextMenu = vi.fn()
    const { grid, container } = createHarness({
      seedCards: [LINK_CARD],
      registry: { link: { render: () => {} } },
      onContextMenu
    })

    grid.render()
    container.children[0].fire('contextmenu', { clientX: 12, clientY: 34 })

    expect(onContextMenu).toHaveBeenCalledWith({ x: 12, y: 34, cardId: 'c1' })
  })

  it('calls the previous render cleanup when the card data actually changes', () => {
    const cleanup = vi.fn()
    const { grid, store } = createHarness({
      seedCards: [LINK_CARD],
      registry: { link: { render: () => cleanup } }
    })

    grid.render()
    // 同一份数据再渲染一次：属于无效重建，不应调用清理函数。
    grid.render()
    expect(cleanup).not.toHaveBeenCalled()

    store[0].title = 'A2'
    grid.render()

    expect(cleanup).toHaveBeenCalledOnce()
  })

  it('rebuilds when the language changes even though the card data did not', () => {
    let lang = 'zh'
    const render = vi.fn(() => {})
    const { grid } = createHarness({
      seedCards: [LINK_CARD],
      registry: { link: { render } },
      getLang: () => lang
    })

    grid.render()
    grid.render()
    expect(render).toHaveBeenCalledTimes(1)

    lang = 'en'
    grid.render()
    expect(render).toHaveBeenCalledTimes(2)
  })
})

describe('card grid interaction', () => {
  it('routes clicks to the registry handler, or opens the url for link cards', async () => {
    const openUrl = vi.fn(async () => {})
    const handleClick = vi.fn(async () => {})
    const { grid, container } = createHarness({
      seedCards: [LINK_CARD, WEATHER_CARD],
      registry: {
        link: { render: () => {} },
        weather: { render: () => {}, handleClick }
      },
      openUrl
    })

    grid.render()
    await container.children[0].fire('click')
    await container.children[1].fire('click')

    expect(openUrl).toHaveBeenCalledWith('https://example.com')
    expect(handleClick).toHaveBeenCalledOnce()
    expect(openUrl).toHaveBeenCalledTimes(1)
  })

  it('ignores clicks while dragging', async () => {
    const openUrl = vi.fn()
    const { grid, container, dragOptions } = createHarness({
      seedCards: [LINK_CARD],
      registry: { link: { render: () => {} } },
      openUrl
    })
    grid.initDrag()
    dragOptions().onDragStateChange(true)
    grid.render()

    await container.children[0].fire('click')

    expect(grid.isDragging()).toBe(true)
    expect(openUrl).not.toHaveBeenCalled()
  })

  it('persists the new order on drag commit without re-rendering', async () => {
    const second = { id: 'c2', title: 'B', url: 'https://b.test' }
    const { grid, cards, dragOptions } = createHarness({
      seedCards: [LINK_CARD, second],
      registry: { link: { render: () => {} } }
    })
    grid.initDrag()

    await dragOptions().onCommit(['c2', 'c1'])

    expect(cards.persist.mock.calls[0][0].map((card) => card.id)).toEqual(['c2', 'c1'])
    expect(cards.schedulePush).toHaveBeenCalledOnce()
    expect(cards.apply).not.toHaveBeenCalled()
  })

  it('skips persisting when the order did not change', async () => {
    const { grid, cards, dragOptions } = createHarness({
      seedCards: [LINK_CARD],
      registry: { link: { render: () => {} } }
    })
    grid.initDrag()

    await dragOptions().onCommit(['c1'])

    expect(cards.persist).not.toHaveBeenCalled()
  })

  it('deletes a card and cleans up its resources', async () => {
    const cleanup = vi.fn(async () => {})
    const { grid, cards } = createHarness({
      seedCards: [LINK_CARD, WEATHER_CARD],
      registry: {
        link: { render: () => {} },
        weather: { render: () => {}, cleanup }
      }
    })

    await grid.deleteCard('c2')

    expect(cards.persist.mock.calls[0][0].map((card) => card.id)).toEqual(['c1'])
    expect(cleanup).toHaveBeenCalledWith(WEATHER_CARD, expect.any(Array))
    expect(cards.schedulePush).toHaveBeenCalledOnce()
  })
})

describe('card grid polling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('loads immediately, then on every interval until the next render', async () => {
    const loadData = vi.fn(async () => {})
    const { grid, container, store } = createHarness({
      seedCards: [WEATHER_CARD],
      registry: { weather: { render: () => {}, poll: { tokenDatasetKey: 'weatherRenderToken', loadData, intervalMs: 1000 } } }
    })

    grid.render()
    const cardEl = container.children[0]
    expect(loadData).toHaveBeenCalledTimes(1)
    // 挂载时不强制刷新：全新页面缓存为空本来就会拉取，页面内重渲染则优先命中缓存。
    expect(loadData.mock.calls[0][1]).toMatchObject({ cardEl, forceRefresh: false })
    expect(cardEl.dataset.weatherRenderToken).toBeTruthy()

    await vi.advanceTimersByTimeAsync(1000)
    expect(loadData).toHaveBeenCalledTimes(2)
    // 周期 tick 不再强制刷新，走客户端的 TTL 缓存。
    expect(loadData.mock.calls[1][1]).toMatchObject({ forceRefresh: false })

    // 卡片数据变了才重建：清掉旧定时器并立刻拉一次
    store[0].title = '南京2'
    grid.render()
    expect(loadData).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(500)
    expect(loadData).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(500)
    expect(loadData).toHaveBeenCalledTimes(4)
  })

  it('stops polling once the card disappears', async () => {
    const loadData = vi.fn(async () => {})
    const { grid, cards } = createHarness({
      seedCards: [WEATHER_CARD],
      registry: { weather: { render: () => {}, poll: { tokenDatasetKey: 'weatherRenderToken', loadData, intervalMs: 1000 } } }
    })
    grid.render()
    expect(loadData).toHaveBeenCalledTimes(1)

    cards.getById.mockReturnValue(null)
    await vi.advanceTimersByTimeAsync(1000)

    expect(loadData).toHaveBeenCalledTimes(1)
  })
})


describe('card grid polling visibility', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    delete globalThis.document
  })

  /** 最小 document 替身：只提供轮询可见性门控用到的 hidden 与 addEventListener。 */
  const createFakeDocument = (hidden = false) => {
    const listeners = {}
    return {
      hidden,
      addEventListener: (type, listener) => {
        if (!listeners[type]) listeners[type] = []
        listeners[type].push(listener)
      },
      fire: (type) => {
        for (const listener of listeners[type] || []) listener()
      }
    }
  }

  const pollRegistry = (loadData) => ({
    weather: { render: () => {}, poll: { tokenDatasetKey: 'weatherRenderToken', loadData, intervalMs: 1000 } }
  })

  it('pauses polling while the page is hidden and catches up when visible again', async () => {
    const doc = createFakeDocument(false)
    globalThis.document = doc
    const loadData = vi.fn(async () => {})
    const { grid } = createHarness({ seedCards: [WEATHER_CARD], registry: pollRegistry(loadData) })

    grid.render()
    expect(loadData).toHaveBeenCalledTimes(1)

    doc.hidden = true
    doc.fire('visibilitychange')
    await vi.advanceTimersByTimeAsync(5000)
    expect(loadData).toHaveBeenCalledTimes(1) // 隐藏期间不再轮询

    doc.hidden = false
    doc.fire('visibilitychange')
    expect(loadData).toHaveBeenCalledTimes(2) // 回到前台补拉一次
    await vi.advanceTimersByTimeAsync(1000)
    expect(loadData).toHaveBeenCalledTimes(3) // 定时器恢复，周期轮询继续
  })

  it('does not arm timers when rendered while hidden', async () => {
    const doc = createFakeDocument(true)
    globalThis.document = doc
    const loadData = vi.fn(async () => {})
    const { grid } = createHarness({ seedCards: [WEATHER_CARD], registry: pollRegistry(loadData) })

    grid.render()
    expect(loadData).toHaveBeenCalledTimes(1) // 挂载拉取照常
    await vi.advanceTimersByTimeAsync(5000)
    expect(loadData).toHaveBeenCalledTimes(1) // 隐藏状态不启动定时器

    doc.hidden = false
    doc.fire('visibilitychange')
    expect(loadData).toHaveBeenCalledTimes(2) // 回到前台后补拉并恢复轮询
    await vi.advanceTimersByTimeAsync(1000)
    expect(loadData).toHaveBeenCalledTimes(3)
  })
})

describe('card grid entrance animation', () => {
  it('marks first render with cards-enter and removes the class after the TTL', () => {
    vi.useFakeTimers()
    try {
      const { grid, container } = createHarness({ seedCards: [LINK_CARD] })
      grid.render()
      expect(container.className).toContain('cards-enter')
      vi.advanceTimersByTime(900)
      expect(container.className).not.toContain('cards-enter')
      // 后续重渲染不应再整体重放入场动画。
      grid.render()
      expect(container.className).not.toContain('cards-enter')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not mark entrance when there are no cards', () => {
    const { grid, container } = createHarness({ seedCards: [] })
    grid.render()
    expect(container.className).not.toContain('cards-enter')
  })
})


describe('card grid placeholder crossfade', () => {
  it('fades the placeholder out on render and removes it after the transition', () => {
    vi.useFakeTimers()
    try {
      const placeholder = createElement()
      placeholder.remove = vi.fn()
      const { grid } = createHarness({ seedCards: [LINK_CARD], placeholder })

      grid.render()
      // 淡出类必须立刻加上：占位层还在原地覆盖网格，真实卡片同时在淡入。
      expect(placeholder.classList.contains('is-hidden')).toBe(true)
      expect(placeholder.remove).not.toHaveBeenCalled()

      vi.advanceTimersByTime(300)
      expect(placeholder.remove).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('hides the placeholder even when no cards are configured', () => {
    const placeholder = createElement()
    placeholder.remove = vi.fn()
    const { grid } = createHarness({ seedCards: [], placeholder })

    grid.render()
    expect(placeholder.classList.contains('is-hidden')).toBe(true)
  })

  it('does nothing when the page has no placeholder element', () => {
    const { grid, container } = createHarness({ seedCards: [LINK_CARD] })
    expect(() => grid.render()).not.toThrow()
    // 卡片 + 末尾的「添加」按钮
    expect(container.children).toHaveLength(2)
  })
})


describe('card grid poll scheduler', () => {
  const pollRegistry = (loadData, intervalMs = 1000) => ({
    weather: { render: () => {}, poll: { tokenDatasetKey: 'weatherRenderToken', loadData, intervalMs } }
  })

  it('keeps exactly one timer for several polling cards', () => {
    vi.useFakeTimers()
    try {
      const loadData = vi.fn(async () => {})
      const { grid } = createHarness({
        seedCards: [
          { id: 'w1', type: 'weather', city: '南京' },
          { id: 'w2', type: 'weather', city: '上海' },
          { id: 'w3', type: 'weather', city: '北京' }
        ],
        registry: pollRegistry(loadData)
      })

      grid.render()
      expect(loadData).toHaveBeenCalledTimes(3)
      // 先跨过入场动画类的 TTL 定时器，剩下的才只有轮询调度器。
      vi.advanceTimersByTime(800)
      // 每张卡各一个 setInterval 时这里会是 3；合并调度后同一时刻只应存在一个定时器。
      expect(vi.getTimerCount()).toBe(1)

      vi.advanceTimersByTime(300)
      expect(loadData).toHaveBeenCalledTimes(3 + 3)
      expect(vi.getTimerCount()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('honours per-card intervals with a single scheduler', () => {
    vi.useFakeTimers()
    try {
      const fast = vi.fn(async () => {})
      const slow = vi.fn(async () => {})
      const { grid } = createHarness({
        seedCards: [
          { id: 'f1', type: 'fast' },
          { id: 's1', type: 'slow' }
        ],
        registry: {
          fast: { render: () => {}, poll: { tokenDatasetKey: 'fastToken', loadData: fast, intervalMs: 1000 } },
          slow: { render: () => {}, poll: { tokenDatasetKey: 'slowToken', loadData: slow, intervalMs: 3000 } }
        }
      })

      grid.render()
      vi.advanceTimersByTime(3000)

      // 3 秒窗口：快的应轮询 3 次 + 挂载 1 次，慢的 1 次 + 挂载 1 次。
      expect(fast).toHaveBeenCalledTimes(4)
      expect(slow).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
