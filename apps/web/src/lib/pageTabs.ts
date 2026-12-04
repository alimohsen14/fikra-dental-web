// Page tabs: every clinic page the user opens gets a tab in a strip above the page, like browser tabs.
// A tab is one page (its pathname); it remembers the last full address (with ?query) so going back to it
// lands on the same sub-tab or search. This file holds the pure logic; the strip is layouts/PageTabs.tsx.

export interface PageTab {
  /** The page's pathname, e.g. /patients/12. One tab per pathname. */
  key: string
  /** Where clicking the tab goes: pathname + search, e.g. /patients/12?tab=xrays. */
  path: string
  /** A name the page gave itself (e.g. the patient's name). Kept in memory only, never saved. */
  title?: string
}

/** At most this many tabs; opening one more drops the oldest that is not the current page. */
export const MAX_TABS = 12

const FIXED: Record<string, string> = {
  '/home': 'الرئيسية',
  '/appointments': 'المواعيد',
  '/patients': 'المرضى',
  '/patients/new': 'مريض جديد',
  '/treatments': 'العلاجات',
  '/treatments/new': 'علاج جديد',
  '/balances': 'المتبقي عند المرضى',
  '/cheques': 'الشكات',
  '/my-income': 'دخلي',
  '/treatment-types': 'أنواع العلاج',
  '/expenses': 'المصاريف',
  '/salaries': 'الرواتب',
  '/analysis': 'تحليل',
  '/team': 'الفريق',
  '/hours': 'أوقات الدوام',
  '/settings': 'الإعدادات',
}

/** The page's own name, from its address alone. */
export function baseLabel(key: string): string {
  if (FIXED[key]) return FIXED[key]
  if (/^\/patients\/[^/]+$/.test(key)) return 'مريض'
  if (/^\/treatments\/[^/]+\/edit$/.test(key)) return 'تعديل علاج'
  if (/^\/treatments\/[^/]+$/.test(key)) return 'علاج'
  return 'صفحة'
}

/** What the tab shows: "مريض · أحمد" once the page told us the name, otherwise just the page name. */
export function tabLabel(tab: PageTab): string {
  const base = baseLabel(tab.key)
  if (!tab.title) return base
  if (/^\/patients\/[^/]+$/.test(tab.key)) return tab.title
  return `${base} · ${tab.title}`
}

/** The user is now on `key` (full address `path`): switch to its tab, or add one after the current tab. */
export function openTab(tabs: PageTab[], key: string, path: string, from?: string): PageTab[] {
  const i = tabs.findIndex((t) => t.key === key)
  if (i >= 0) return tabs[i].path === path ? tabs : tabs.map((t, j) => (j === i ? { ...t, path } : t))
  const at = from ? tabs.findIndex((t) => t.key === from) : -1
  const next = [...tabs]
  next.splice(at >= 0 ? at + 1 : next.length, 0, { key, path })
  while (next.length > MAX_TABS) next.splice(next.findIndex((t) => t.key !== key), 1)
  return next
}

/** The page replaced itself (e.g. a redirect): the current tab becomes the new page instead of adding one. */
export function replaceTab(tabs: PageTab[], fromKey: string, key: string, path: string): PageTab[] {
  if (fromKey === key || !tabs.some((t) => t.key === fromKey)) return openTab(tabs, key, path)
  if (tabs.some((t) => t.key === key)) return openTab(closeTab(tabs, fromKey, key).tabs, key, path)
  return tabs.map((t) => (t.key === fromKey ? { key, path } : t))
}

/**
 * Close a tab. If it was the current page, `goTo` is where to go next: the tab after it, else the one before it,
 * else (no tabs left) undefined, and the caller goes home.
 */
export function closeTab(tabs: PageTab[], key: string, current: string): { tabs: PageTab[]; goTo?: string } {
  const i = tabs.findIndex((t) => t.key === key)
  if (i < 0) return { tabs }
  const next = tabs.filter((t) => t.key !== key)
  if (key !== current) return { tabs: next }
  return { tabs: next, goTo: (next[i] ?? next[i - 1])?.path }
}

export function setTitle(tabs: PageTab[], key: string, title: string | undefined): PageTab[] {
  return tabs.some((t) => t.key === key && t.title !== title) ? tabs.map((t) => (t.key === key ? { ...t, title } : t)) : tabs
}

// Saved in sessionStorage (this browser tab only, gone when it closes), per user, so a reload keeps the tabs.
// Only addresses are saved: titles can be patient names, and patient data never goes to browser storage.
const storageKey = (userId: string) => `fikra.tabs.${userId}`

export function saveTabs(store: Pick<Storage, 'setItem'>, userId: string, tabs: PageTab[]) {
  try {
    store.setItem(storageKey(userId), JSON.stringify(tabs.map(({ key, path }) => ({ key, path }))))
  } catch {
    // storage full or blocked: tabs just won't survive a reload
  }
}

export function loadTabs(store: Pick<Storage, 'getItem'>, userId: string): PageTab[] {
  try {
    const raw: unknown = JSON.parse(store.getItem(storageKey(userId)) ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw
      .filter((t): t is PageTab => typeof t?.key === 'string' && typeof t?.path === 'string' && /^\/[a-z]/.test(t.key) && t.path.startsWith(t.key))
      .slice(0, MAX_TABS)
  } catch {
    return []
  }
}
