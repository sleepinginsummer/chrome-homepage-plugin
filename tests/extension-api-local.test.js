import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleMessageLocally } from '../extension-api.js'
import { DEFAULT_THEME, STORAGE_KEY } from '../config-store.js'

import { createChromeStub, createLockManager } from './helpers/chrome-stub.js'

describe('extension api local fallback', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { locks: createLockManager() })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns default configuration without inventing legacy engine settings', async () => {
    const chromeApi = createChromeStub()
    // 不写入任何配置，模拟首次安装/空配置
    const res = await handleMessageLocally(chromeApi, { type: 'getConfig' })
    expect(res.ok).toBe(true)
    expect(res.data).not.toHaveProperty('engines')
    expect(res.data.ui.theme).toBe(DEFAULT_THEME)
  })

  it('deep merges legacy ui config with the default theme', async () => {
    const chromeApi = createChromeStub()
    chromeApi.__stores.localStore.set(STORAGE_KEY, { ui: { language: 'en' } })

    const loaded = await handleMessageLocally(chromeApi, { type: 'getConfig' })

    expect(loaded.data.ui).toEqual({ language: 'en', theme: DEFAULT_THEME })
  })

  it('setConfig deep merges and persists language with theme', async () => {
    const chromeApi = createChromeStub()
    const engines = [{ name: '自定义', baseUrl: 'https://example.com/?q=' }]
    chromeApi.__stores.localStore.set(STORAGE_KEY, { engines, selectedEngines: [], rememberSelections: false })
    const saved = await handleMessageLocally(chromeApi, {
      type: 'setConfig',
      data: { ui: { language: 'en', theme: 'neo-brutalism' } }
    })
    expect(saved.ok).toBe(true)
    expect(saved.data.ui.language).toBe('en')
    expect(saved.data.ui.theme).toBe('neo-brutalism')

    // 再读一次，验证确实持久化且 engines 不丢
    const loaded = await handleMessageLocally(chromeApi, { type: 'getConfig' })
    expect(loaded.ok).toBe(true)
    expect(loaded.data.ui.language).toBe('en')
    expect(loaded.data.ui.theme).toBe('neo-brutalism')
    expect(loaded.data).toMatchObject({ engines, selectedEngines: [], rememberSelections: false })

    // 配置应写入 local，sync 仅保留给旧配置迁移。
    expect(chromeApi.__stores.localStore.has(STORAGE_KEY)).toBe(true)
    expect(chromeApi.__stores.syncStore.has(STORAGE_KEY)).toBe(false)
  })

  it.each(['unknown-theme', 'amber-neumorphic'])('normalizes unsupported theme %s to cyber dark', async (theme) => {
    const chromeApi = createChromeStub()

    const saved = await handleMessageLocally(chromeApi, {
      type: 'setConfig',
      data: { ui: { theme } }
    })

    expect(saved.data.ui.theme).toBe(DEFAULT_THEME)
    expect(chromeApi.__stores.localStore.get(STORAGE_KEY).ui.theme).toBe(DEFAULT_THEME)
  })

  it('loads a retired theme as cyber dark without losing existing user data', async () => {
    const chromeApi = createChromeStub()
    const config = {
      ui: { theme: 'amber-neumorphic', language: 'en' },
      searchHistory: ['已有历史'],
      cards: [{ id: 'saved-card', title: '已保存网址', url: 'https://example.com' }]
    }
    chromeApi.__stores.localStore.set(STORAGE_KEY, config)

    const loaded = await handleMessageLocally(chromeApi, { type: 'getConfig' })

    expect(loaded.data.ui).toEqual({ theme: DEFAULT_THEME, language: 'en' })
    expect(loaded.data.searchHistory).toEqual(config.searchHistory)
    expect(loaded.data.cards).toEqual(config.cards)
  })

  it('persists the theme received from a remote pull', async () => {
    const chromeApi = createChromeStub()
    await handleMessageLocally(chromeApi, {
      type: 'setConfig',
      data: {
        sync: {
          gitUrl: 'https://gitee.com/example/codes/theme-config',
          token: 'token'
        }
      }
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        files: {
          'config.json': {
            content: JSON.stringify({ ui: { language: 'zh', theme: 'neo-brutalism' } })
          }
        }
      })
    }))

    const pulled = await handleMessageLocally(chromeApi, { type: 'pullRemote' })

    expect(pulled.ok).toBe(true)
    expect(pulled.data.ui.theme).toBe('neo-brutalism')
    expect(chromeApi.__stores.localStore.get(STORAGE_KEY).ui.theme).toBe('neo-brutalism')
  })

  it('opens a workbench link in a new active tab', async () => {
    const chromeApi = createChromeStub()
    const res = await handleMessageLocally(chromeApi, {
      type: 'openTabsInNewActive',
      urls: ['https://a.com']
    })
    expect(res.ok).toBe(true)
    expect(chromeApi.__calls.tabsUpdate).toHaveLength(0)
    expect(chromeApi.__calls.tabsCreate).toEqual([{ url: 'https://a.com', active: true }])
  })
})
