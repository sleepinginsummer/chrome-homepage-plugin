import { describe, expect, it, vi } from 'vitest'
import { createCachedRequestClient, createStoragePersistentStore } from '../request-cache.js'

/** 最小 storage 桩：语义与 chrome.storage.local 一致（get/set/remove + 键值对象）。 */
const createStorage = (initial = {}) => {
  const data = { ...initial }
  const calls = { get: [], set: [], remove: [] }
  return {
    data,
    calls,
    get: vi.fn(async (key) => {
      calls.get.push(key)
      return key in data ? { [key]: data[key] } : {}
    }),
    set: vi.fn(async (patch) => {
      calls.set.push(patch)
      Object.assign(data, patch)
    }),
    remove: vi.fn(async (key) => {
      calls.remove.push(key)
      delete data[key]
    })
  }
}

describe('storage persistent store', () => {
  it('namespaces keys with the prefix and round-trips entries', async () => {
    const storage = createStorage()
    const store = createStoragePersistentStore(storage, 'ns:')

    await store.write('a', { ts: 1, data: 'x' })
    expect(storage.data['ns:a']).toEqual({ ts: 1, data: 'x' })
    await expect(store.read('a')).resolves.toEqual({ ts: 1, data: 'x' })
    await store.remove('a')
    expect(storage.data['ns:a']).toBeUndefined()
  })

  it('returns undefined without a storage or prefix so clients degrade to memory only', () => {
    expect(createStoragePersistentStore(null, 'ns:')).toBeUndefined()
    expect(createStoragePersistentStore(createStorage(), '')).toBeUndefined()
  })
})

describe('cached request client peek', () => {
  const createClient = ({ storage, loadOnce, now = () => 1000, cacheTtlMs = 100 } = {}) =>
    createCachedRequestClient({
      loadOnce: loadOnce ?? vi.fn(async () => 'fresh'),
      persistentStore: createStoragePersistentStore(storage, 'ns:'),
      now,
      cacheTtlMs,
      timeoutMs: 1000,
      retryDelaysMs: []
    })

  it('reads the last entry even when it is older than the TTL', async () => {
    const storage = createStorage({ 'ns:a': { ts: 0, data: 'old' } })
    const client = createClient({ storage, now: () => 10_000 })

    await expect(client.peekStale('a')).resolves.toEqual({ ts: 0, data: 'old' })
  })

  it('seeds the memory cache so a follow-up load with a valid entry skips the request', async () => {
    const storage = createStorage({ 'ns:a': { ts: 1000, data: 'cached' } })
    const loadOnce = vi.fn(async () => 'fresh')
    const client = createClient({ storage, loadOnce, now: () => 1050 })

    await client.peekStale('a')
    await expect(client.load('a')).resolves.toBe('cached')
    expect(loadOnce).not.toHaveBeenCalled()
  })

  it('returns null when nothing was ever cached', async () => {
    const client = createClient({ storage: createStorage() })
    await expect(client.peekStale('missing')).resolves.toBeNull()
  })

  it('exposes the in-memory entry through peek without touching storage', async () => {
    const storage = createStorage()
    const client = createClient({ storage, loadOnce: vi.fn(async () => 'fresh') })
    await client.load('a')

    expect(client.peek('a')).toEqual({ ts: 1000, data: 'fresh' })
    expect(storage.calls.get).toHaveLength(1) // 只有 load 那次读持久层
  })
})
