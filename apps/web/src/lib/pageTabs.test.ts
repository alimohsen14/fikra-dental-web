import { describe, expect, it } from 'vitest'
import { closeTab, loadTabs, MAX_TABS, openTab, replaceTab, saveTabs, setTitle, tabLabel } from './pageTabs.ts'
import type { PageTab } from './pageTabs.ts'

const tab = (key: string, path = key): PageTab => ({ key, path })
const keys = (tabs: PageTab[]) => tabs.map((t) => t.key)

function memoryStore() {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data }
}

describe('page tabs', () => {
  it('opens a new page as a tab right after the current one', () => {
    const tabs = [tab('/home'), tab('/patients')]
    expect(keys(openTab(tabs, '/appointments', '/appointments', '/home'))).toEqual(['/home', '/appointments', '/patients'])
    expect(keys(openTab(tabs, '/appointments', '/appointments'))).toEqual(['/home', '/patients', '/appointments'])
  })

  it('switches to an open page instead of opening it twice, and remembers its last address', () => {
    const tabs = [tab('/home'), tab('/patients/7')]
    const next = openTab(tabs, '/patients/7', '/patients/7?tab=xrays', '/home')
    expect(next).toEqual([tab('/home'), tab('/patients/7', '/patients/7?tab=xrays')])
    expect(openTab(next, '/patients/7', '/patients/7?tab=xrays')).toBe(next)
  })

  it('drops the oldest tab past the limit, never the page being opened', () => {
    let tabs: PageTab[] = []
    for (let i = 0; i < MAX_TABS; i++) tabs = openTab(tabs, `/patients/${i}`, `/patients/${i}`)
    const next = openTab(tabs, '/home', '/home')
    expect(next).toHaveLength(MAX_TABS)
    expect(keys(next)[0]).toBe('/patients/1')
    expect(keys(next)).toContain('/home')
  })

  it('a redirect replaces the current tab', () => {
    const tabs = [tab('/home'), tab('/patients/new'), tab('/cheques')]
    expect(keys(replaceTab(tabs, '/patients/new', '/patients/9', '/patients/9'))).toEqual(['/home', '/patients/9', '/cheques'])
    expect(keys(replaceTab(tabs, '/cheques', '/home', '/home'))).toEqual(['/home', '/patients/new'])
    expect(replaceTab([tab('/patients/7')], '/patients/7', '/patients/7', '/patients/7?tab=xrays')).toEqual([tab('/patients/7', '/patients/7?tab=xrays')])
  })

  it('closing the current tab goes to the next one, else the one before', () => {
    const tabs = [tab('/home'), tab('/patients'), tab('/appointments')]
    expect(closeTab(tabs, '/patients', '/patients')).toEqual({ tabs: [tab('/home'), tab('/appointments')], goTo: '/appointments' })
    expect(closeTab(tabs, '/appointments', '/appointments').goTo).toBe('/patients')
    expect(closeTab([tab('/home')], '/home', '/home')).toEqual({ tabs: [], goTo: undefined })
  })

  it('closing another tab stays on the current page', () => {
    const tabs = [tab('/home'), tab('/patients')]
    expect(closeTab(tabs, '/home', '/patients')).toEqual({ tabs: [tab('/patients')] })
  })

  it('labels tabs by page, with the name the page gave', () => {
    expect(tabLabel(tab('/appointments'))).toBe('المواعيد')
    expect(tabLabel(tab('/patients/new'))).toBe('مريض جديد')
    expect(tabLabel(tab('/patients/7'))).toBe('مريض')
    expect(tabLabel({ ...tab('/patients/7'), title: 'أحمد علي' })).toBe('أحمد علي')
    expect(tabLabel({ ...tab('/treatments/3'), title: 'أحمد علي' })).toBe('علاج · أحمد علي')
    expect(tabLabel({ ...tab('/treatments/3/edit'), title: 'أحمد علي' })).toBe('تعديل علاج · أحمد علي')
    const named = setTitle([tab('/patients/7')], '/patients/7', 'سارة')
    expect(named[0].title).toBe('سارة')
    expect(setTitle(named, '/patients/7', 'سارة')).toBe(named)
  })

  it('saves only addresses (no patient names) per user, and ignores junk', () => {
    const store = memoryStore()
    saveTabs(store, 'u1', [{ ...tab('/patients/7', '/patients/7?tab=xrays'), title: 'أحمد علي' }])
    expect(store.data.get('fikra.tabs.u1')).not.toContain('أحمد')
    expect(loadTabs(store, 'u1')).toEqual([tab('/patients/7', '/patients/7?tab=xrays')])
    expect(loadTabs(store, 'u2')).toEqual([])
    store.setItem('fikra.tabs.u3', '{bad json')
    expect(loadTabs(store, 'u3')).toEqual([])
    store.setItem('fikra.tabs.u4', JSON.stringify([{ key: '/home', path: '/home' }, { key: 'https://evil', path: 'x' }, { key: '//evil.com', path: '//evil.com' }, 5, null]))
    expect(loadTabs(store, 'u4')).toEqual([tab('/home')])
  })
})
