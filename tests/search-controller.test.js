import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSearchController } from '../search-controller.js'

const createFakeElement = (tag = 'div') => {
  const listeners = new Map()
  const children = []
  const el = {
    tagName: tag,
    className: '',
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    hidden: false,
    dataset: {},
    style: {},
    clientHeight: 200,
    scrollTop: 0,
    children,
    append: (...nodes) => children.push(...nodes),
    appendChild: (node) => {
      children.push(node)
      return node
    },
    addEventListener: (type, listener) => listeners.set(type, listener),
    scrollTo: vi.fn(),
    querySelector: (selector) => (selector === '.history-text' ? { textContent: '' } : null),
    classList: {
      toggle: vi.fn()
    },
    fire: (type, event = {}) => listeners.get(type)?.({ preventDefault: vi.fn(), target: el, ...event })
  }
  return el
}

/**
 * 构造搜索面板 DOM 桩：只实现控制器用到的那几个选择器。
 */
const createDom = () => {
  const elements = new Map([
    ['#historyItems', createFakeElement()],
    ['#historySidebar', createFakeElement()],
    ['#historyFooter', createFakeElement()],
    ['#historyList', createFakeElement('ul')],
    ['#clearHistoryBtn', createFakeElement('button')],
    ['#searchForm', createFakeElement('form')],
    ['#keywordInput', createFakeElement('input')]
  ])
  let rendered = []

  return {
    elements,
    get rendered() {
      return rendered
    },
    setRendered: (items) => {
      rendered = items
    },
    root: {
      querySelector: (selector) => elements.get(selector) || null,
      querySelectorAll: (selector) => (selector === '.history-item' ? rendered : []),
      createElement: createFakeElement
    }
  }
}

const createHarness = ({ config = {}, saveError = null } = {}) => {
  const dom = createDom()
  const errors = []
  const persisted = []
  let current = { searchHistory: [], ...config }
  const query = vi.fn(async () => {})

  const send = vi.fn(async (message) => {
    if (message.type === 'addSearchHistory') {
      current = { ...current, searchHistory: [message.keyword, ...current.searchHistory] }
      return { ok: true, data: current }
    }
    throw new Error(`Unexpected message ${message.type}`)
  })

  const controller = createSearchController({
    getConfig: () => current,
    applyConfig: (next) => {
      current = next
    },
    saveConfig: vi.fn(async (patch) => {
      if (saveError) throw saveError
      persisted.push(patch)
      current = { ...current, ...patch }
    }),
    send,
    chromeApi: { search: { query } },
    setError: (message) => errors.push(message),
    root: dom.root
  })

  return { controller, dom, send, query, errors, persisted }
}


describe('search controller history', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders history items and toggles the sidebar state', () => {
    const { controller, dom } = createHarness({ config: { searchHistory: ['一', '二'] } })

    controller.renderHistory()

    const items = dom.elements.get('#historyItems').children
    expect(items).toHaveLength(2)
    expect(items[0].className).toBe('history-item')
    expect(items[0].dataset.index).toBe('0')
    expect(dom.elements.get('#historySidebar').classList.toggle).toHaveBeenCalledWith('has-items', true)
    expect(dom.elements.get('#historyFooter').hidden).toBe(false)
  })

  it('hides the footer when history is empty', () => {
    const { controller, dom } = createHarness()

    controller.renderHistory()

    expect(dom.elements.get('#historyFooter').hidden).toBe(true)
  })

  it('searches from a history item without adding it again', async () => {
    const { controller, dom, send, query } = createHarness({ config: { searchHistory: ['天气'] } })
    controller.renderHistory()

    const [item] = dom.elements.get('#historyItems').children
    await item.fire('click')

    expect(dom.elements.get('#keywordInput').value).toBe('天气')
    expect(send).not.toHaveBeenCalled()
    expect(query.mock.calls).toEqual([[{ text: '天气', disposition: 'CURRENT_TAB' }]])
  })

  it('clears history from the footer button', async () => {
    const { controller, dom, persisted } = createHarness({ config: { searchHistory: ['一'] } })
    controller.bindHistoryUi()

    await dom.elements.get('#clearHistoryBtn').fire('click')

    expect(persisted).toEqual([{ searchHistory: [] }])
    expect(dom.elements.get('#historyItems').children).toHaveLength(0)
  })

  it('reports a clear failure through the page error slot', async () => {
    const { controller, dom, errors, persisted } = createHarness({ saveError: new Error('存储不可用') })
    controller.bindHistoryUi()

    await dom.elements.get('#clearHistoryBtn').fire('click')

    expect(errors.at(-1)).toBe('存储不可用')
    expect(persisted).toEqual([])
  })

  it('updates item transforms on scroll', () => {
    const { controller, dom } = createHarness({ config: { searchHistory: ['一', '二'] } })
    controller.renderHistory()
    dom.setRendered(dom.elements.get('#historyItems').children.map((child) => ({ ...child, style: {} })))

    controller.bindHistoryUi()
    dom.elements.get('#historyList').fire('scroll')

    expect(dom.rendered[0].style.transform).toContain('scale(')
  })
})

describe('search controller form', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('submits one Chrome default search even when the backup contains custom engines', async () => {
    const { controller, dom, send, query } = createHarness({
      config: {
        engines: [{ name: 'CUSTOM', baseUrl: 'https://example.com/?q=' }],
        selectedEngines: []
      }
    })
    controller.bindSearchForm()
    dom.elements.get('#keywordInput').value = '关键词'

    await dom.elements.get('#searchForm').fire('submit')

    expect(send.mock.calls).toEqual([[{ type: 'addSearchHistory', keyword: '关键词' }]])
    expect(query.mock.calls).toEqual([[{ text: '关键词', disposition: 'CURRENT_TAB' }]])
  })
  it('clears the input on Escape', () => {
    const { controller, dom, errors } = createHarness()
    controller.bindSearchForm()
    const input = dom.elements.get('#keywordInput')
    input.value = '待清空'

    input.fire('keydown', { key: 'Escape' })

    expect(input.value).toBe('')
    expect(errors.at(-1)).toBe('')
  })
})
