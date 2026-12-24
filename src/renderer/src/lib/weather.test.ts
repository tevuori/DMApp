import { describe, expect, it } from 'vitest'
import { weatherForDay } from '../../../shared/weather'

describe('weatherForDay', () => {
  it('je deterministické — stejný den a kampaň = stejné počasí', () => {
    expect(weatherForDay('c1', 5)).toEqual(weatherForDay('c1', 5))
  })

  it('různé dny generují odlišná počasí (alespoň někde v rozsahu)', () => {
    const days = Array.from({ length: 20 }, (_, i) => JSON.stringify(weatherForDay('c1', i)))
    expect(new Set(days).size).toBeGreaterThan(5)
  })

  it('různé kampaně mají odlišné počasí', () => {
    const a = Array.from({ length: 10 }, (_, i) => JSON.stringify(weatherForDay('c1', i)))
    const b = Array.from({ length: 10 }, (_, i) => JSON.stringify(weatherForDay('c2', i)))
    expect(a).not.toEqual(b)
  })

  it('záporný seasonBias sráží teplotu dolů', () => {
    const warm = Array.from({ length: 10 }, (_, i) => weatherForDay('c1', i, 0).tempC)
    const cold = Array.from({ length: 10 }, (_, i) => weatherForDay('c1', i, -15).tempC)
    for (let i = 0; i < 10; i++) expect(cold[i]).toBeLessThan(warm[i])
  })
})
