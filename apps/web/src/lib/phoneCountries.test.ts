import { describe, expect, it } from 'vitest'
import { joinPhone, splitPhone } from './phoneCountries.ts'

describe('phone country codes', () => {
  it('joins the code with the local number and drops the leading zero', () => {
    expect(joinPhone('970', '0599123456')).toBe('+970599123456')
    expect(joinPhone('20', '01012345678')).toBe('+201012345678')
    expect(joinPhone('966', '')).toBe('')
  })
  it('splits a stored number back into code and local part', () => {
    expect(splitPhone('+970599123456')).toEqual({ code: '970', local: '599123456' })
    expect(splitPhone('+972597787058')).toEqual({ code: '972', local: '597787058' })
    expect(splitPhone('+201012345678')).toEqual({ code: '20', local: '1012345678' })
    expect(splitPhone('+966501234567')).toEqual({ code: '966', local: '501234567' })
  })
  it('reads an old number without a plus as Palestinian', () => {
    expect(splitPhone('0599123456')).toEqual({ code: '970', local: '599123456' })
  })
})
