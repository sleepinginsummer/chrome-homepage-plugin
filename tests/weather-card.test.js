import { describe, expect, it, vi } from 'vitest'
import { getWeatherDriftDuration, getWeatherKind, renderWeatherCardHtml, renderWeatherIcon, updateWeatherCardDom } from '../weather-card.js'

describe('weather card', () => {
  it('识别不同天气视觉类型', () => {
    expect(getWeatherKind('晴')).toBe('clear')
    expect(getWeatherKind('多云')).toBe('cloudy')
    expect(getWeatherKind('雷阵雨')).toBe('storm')
    expect(getWeatherKind('小雨')).toBe('rain')
    expect(getWeatherKind('大雪')).toBe('snow')
    expect(getWeatherKind('雾')).toBe('fog')
  })

  it.each([
    ['未知', 8],
    ['0km/h', 10],
    [0, 10],
    ['8km/h', 8],
    ['15.5km/h', 6.125],
    ['100km/h', 3]
  ])('将风速 %s 换算为背景漂移周期', (windSpeed, duration) => {
    expect(getWeatherDriftDuration(windSpeed)).toBe(duration)
  })

  it('晴天始终使用静态太阳', () => {
    const html = renderWeatherIcon('晴', 'test-icon')
    expect(html).toContain('assets/meteocons/static/clear-day.svg')
    expect(html).not.toContain('assets/meteocons/animated/clear-day.svg')
  })

  it.each([
    ['多云', 'cloudy'],
    ['小雨', 'rain'],
    ['雷阵雨', 'thunderstorms'],
    ['大雪', 'snow'],
    ['雾', 'fog']
  ])('为 %s 渲染本地 Meteocons 动画和静态降级', (condition, iconName) => {
    const html = renderWeatherIcon(condition, 'test-icon')
    expect(html).toContain(`assets/meteocons/animated/${iconName}.svg`)
    expect(html).toContain(`assets/meteocons/static/${iconName}.svg`)
    expect(html).toContain('media="(prefers-reduced-motion: reduce)"')
  })

  it('转义天气卡片标题且不创建手写粒子层', () => {
    const html = renderWeatherCardHtml({ title: '<南京天气>' }, { title: '天气', refresh: '刷新', loading: '加载中' })
    expect(html).toContain('deferred-loading')
    expect(html).toContain('&lt;南京天气&gt;')
    expect(html).not.toContain('<南京天气>')
    expect(html).not.toContain('weather-effect')
    expect(html).not.toContain('<i>')
  })

  it('渲染实时天气和七天预报', () => {
    const content = { innerHTML: '' }
    const updatedAt = { textContent: '' }
    const styles = {}
    const cardEl = {
      dataset: { weatherRenderToken: 'token' },
      style: { setProperty: (name, value) => { styles[name] = value } },
      querySelector: (selector) => selector === '[data-weather-content]' ? content : updatedAt
    }
    const forecasts = Array.from({ length: 7 }, (_, index) => ({
      date: `${index + 1}日(周${index + 1})`, condition: index === 1 ? '小雨' : '晴', temperature: '29/24', wind: '3级'
    }))

    updateWeatherCardDom({
      cardEl,
      renderToken: 'token',
      data: {
        updatedAt: '14:25',
        current: { temperature: '25.9', humidity: '90%', pm25: '29', wind: '东北风2级', windSpeed: '8km/h', condition: '晴' },
        forecasts
      },
      text: { updatedAt: '更新于', humidity: '湿度', empty: '暂无数据', error: '失败' }
    })

    expect(cardEl.dataset.weatherKind).toBe('clear')
    expect(styles['--weather-drift-duration']).toBe('8s')
    expect(updatedAt.textContent).toBe('更新于 14:25')
    expect(content.innerHTML.match(/class="weather-day /g)).toHaveLength(7)
    expect(content.innerHTML.match(/<picture /g)).toHaveLength(8)
    expect(content.innerHTML).not.toContain('weather-day-effect')
    expect(content.innerHTML).toContain('25.9')
  })

  it('刷新失败时保留天气数据，只在时间后面标失败', () => {
    const content = { innerHTML: '' }
    const updatedAt = { textContent: '', classList: { toggle: vi.fn(), remove: vi.fn() } }
    const cardEl = {
      dataset: { weatherRenderToken: 'token' },
      style: { setProperty: () => {} },
      querySelector: (selector) => (selector === '[data-weather-content]' ? content : updatedAt)
    }

    updateWeatherCardDom({
      cardEl,
      renderToken: 'token',
      data: {
        updatedAt: '14:25',
        current: { temperature: '25.9', humidity: '90%', pm25: '29', wind: '东北风2级', windSpeed: '8km/h', condition: '晴' },
        forecasts: []
      },
      text: { updatedAt: '更新于', humidity: '湿度', empty: '暂无数据', error: '失败', refreshFailed: '更新失败' },
      refreshFailed: true
    })

    expect(content.innerHTML).toContain('25.9')
    expect(updatedAt.textContent).toBe('更新于 14:25 · 更新失败')
    expect(updatedAt.classList.toggle).toHaveBeenCalledWith('is-refresh-failed', true)
  })
})
