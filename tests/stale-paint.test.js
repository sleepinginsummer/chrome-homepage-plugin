import { describe, expect, it, vi } from 'vitest'
import { paintStaleOnce } from '../stale-paint.js'

const createCardEl = () => ({ dataset: {} })

describe('paint stale once', () => {
  it('paints the cached value and marks the element', async () => {
    const cardEl = createCardEl()
    const paint = vi.fn()

    const painted = await paintStaleOnce(cardEl, 'stalePainted', async () => [{ price: 1 }], paint)

    expect(painted).toBe(true)
    expect(paint).toHaveBeenCalledWith([{ price: 1 }])
    expect(cardEl.dataset.stalePainted).toBe('1')
  })

  it('does not paint twice on the same element', async () => {
    const cardEl = createCardEl()
    const paint = vi.fn()
    const readStale = vi.fn(async () => [{ price: 1 }])

    await paintStaleOnce(cardEl, 'stalePainted', readStale, paint)
    await paintStaleOnce(cardEl, 'stalePainted', readStale, paint)

    expect(readStale).toHaveBeenCalledOnce()
    expect(paint).toHaveBeenCalledOnce()
  })

  it('treats an empty list as no data', async () => {
    const cardEl = createCardEl()
    const paint = vi.fn()

    const painted = await paintStaleOnce(cardEl, 'stalePainted', async () => [], paint)

    expect(painted).toBe(false)
    expect(paint).not.toHaveBeenCalled()
    // 读过一次就够，避免每次轮询都去翻持久层。
    expect(cardEl.dataset.stalePainted).toBe('1')
  })

  it('swallows read failures so a broken cache never blocks the card', async () => {
    const cardEl = createCardEl()
    const paint = vi.fn()

    const painted = await paintStaleOnce(
      cardEl,
      'stalePainted',
      async () => {
        throw new Error('storage unavailable')
      },
      paint
    )

    expect(painted).toBe(false)
    expect(paint).not.toHaveBeenCalled()
  })

  it('ignores a missing element', async () => {
    const paint = vi.fn()
    await expect(paintStaleOnce(null, 'stalePainted', async () => [1], paint)).resolves.toBe(false)
    expect(paint).not.toHaveBeenCalled()
  })
})
