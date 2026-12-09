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
      if (key === null) return { ...data }
      return key in data ? { [key]: data[key] } : {}
    }),
    set: vi.fn(async (patch) => {
      calls.set.push(patch)
      Object.assign(data, patch)
    }),
    remove: vi.fn(async (key) => {
      calls.remove.push(key)
      for (const single of Array.isArray(key) ? key : [key]) delete data[single]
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

  it('keeps only the newest entries under its prefix', async () => {
    const storage = createStorage({ 'other:keep': { ts: 1, data: 'x' } })
    const store = createStoragePersistentStore(storage, 'ns:', { maxEntries: 2 })

    await store.write('a', { ts: 1, data: 'a' })
    await store.write('b', { ts: 2, data: 'b' })
    await store.write('c', { ts: 3, data: 'c' })

    // 只保留最近两份，最旧的 a 被裁掉；别的数据域不受影响。
    expect(Object.keys(storage.data).sort()).toEqual(['ns:b', 'ns:c', 'other:keep'])
  })

  it('defaults to two entries per prefix', async () => {
    const storage = createStorage()
    const store = createStoragePersistentStore(storage, 'ns:')

    await store.write('a', { ts: 1, data: 'a' })
    await store.write('b', { ts: 2, data: 'b' })
    await store.write('c', { ts: 3, data: 'c' })

    expect(Object.keys(storage.data).sort()).toEqual(['ns:b', 'ns:c'])
  })

  it('never evicts keys that are still in use', async () => {
    const storage = createStorage()
    const store = createStoragePersistentStore(storage, 'ns:', { maxEntries: 2 })

    // 同域三张卡各写一份：在用的键必须全部保留，否则会互相挤掉、下次打开只能显示「加载中」。
    for (const key of ['a', 'b', 'c']) {
      await store.write(key, { ts: Date.now(), data: key }, { keepKeys: ['a', 'b', 'c'] })
    }

    expect(Object.keys(storage.data).sort()).toEqual(['ns:a', 'ns:b', 'ns:c'])
  })

  it('drops orphan keys once they fall out of the budget', async () => {
    const storage = createStorage()
    const store = createStoragePersistentStore(storage, 'ns:', { maxEntries: 2 })

    // a/b/c 是换过的旧值（孤儿），d 是当前在用的键
    await store.write('a', { ts: 1, data: 'a' })
    await store.write('b', { ts: 2, data: 'b' })
    await store.write('c', { ts: 3, data: 'c' })
    await store.write('d', { ts: 4, data: 'd' }, { keepKeys: ['d'] })

    // d 一定保留，预算 2 再留最新的一个孤儿 c
    expect(Object.keys(storage.data).sort()).toEqual(['ns:c', 'ns:d'])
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
    // 一次是 load 读持久层，一次是写入后裁剪时取全量键。
    expect(storage.calls.get).toHaveLength(2)
  })
})
