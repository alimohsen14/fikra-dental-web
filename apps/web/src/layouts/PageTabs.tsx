import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router'
import { Icon } from '../components/icons.tsx'
import { closeTab, loadTabs, openTab, replaceTab, saveTabs, setTitle, tabLabel } from '../lib/pageTabs.ts'
import type { PageTab } from '../lib/pageTabs.ts'
import { TabTitleContext } from './tabTitle.ts'

/**
 * The strip of open pages above the clinic screens. Every page the user opens (from the menu or a link) gets a tab;
 * clicking a tab goes back to it, × closes it. Tabs survive a reload of the browser tab (addresses only).
 */
export function PageTabs({ userId, children }: { userId: string; children: ReactNode }) {
  const { pathname, search } = useLocation()
  const navType = useNavigationType()
  const navigate = useNavigate()
  const [tabs, setTabs] = useState<PageTab[]>(() => loadTabs(sessionStorage, userId))
  const previous = useRef<string | null>(null)

  useEffect(() => {
    const path = pathname + search
    const from = previous.current
    setTabs((t) => (navType === 'REPLACE' && from ? replaceTab(t, from, pathname, path) : openTab(t, pathname, path, from ?? undefined)))
    previous.current = pathname
  }, [pathname, search, navType])

  useEffect(() => saveTabs(sessionStorage, userId, tabs), [userId, tabs])

  const nameTab = useCallback((title: string | undefined) => setTabs((t) => setTitle(t, pathname, title)), [pathname])

  function close(key: string) {
    const result = closeTab(tabs, key, pathname)
    setTabs(result.tabs)
    if (key === pathname) navigate(result.goTo ?? '/home')
  }

  return (
    <TabTitleContext value={nameTab}>
      <nav aria-label="الصفحات المفتوحة" className="z-20 flex md:sticky md:top-0 items-center gap-1.5 overflow-x-auto px-3 py-2 backdrop-blur-md md:px-6 md:pt-3">
        {tabs.map((tab) => {
          const active = tab.key === pathname
          const label = tabLabel(tab)
          return (
            <div
              key={tab.key}
              onAuxClick={(e) => {
                if (e.button === 1 && tabs.length > 1) {
                  e.preventDefault()
                  close(tab.key)
                }
              }}
              className={`group relative flex h-10 shrink-0 items-center gap-1 rounded-xl ps-4 pe-2 text-[15px] transition-colors ${
                active ? 'bg-white font-semibold text-ink shadow-[0_1px_2px_rgba(15,40,60,0.06),0_4px_12px_rgba(15,40,60,0.08)]' : 'text-muted hover:bg-white/70 hover:text-ink'
              }`}
            >
              <Link to={tab.path} aria-current={active ? 'page' : undefined} title={label} className="flex min-w-0 items-center gap-2.5 py-2 outline-none focus-visible:underline">
                <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${active ? 'bg-brand' : 'bg-[#8798ae]'}`} />
                <span className="max-w-[190px] truncate">{label}</span>
              </Link>
              {tabs.length > 1 && (
                <button
                  type="button"
                  onClick={() => close(tab.key)}
                  aria-label={`إغلاق ${label}`}
                  title="إغلاق"
                  className={`ms-1 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted hover:bg-[#e3e8ee] hover:text-ink ${active ? '' : 'opacity-70 group-hover:opacity-100'}`}
                >
                  <Icon name="close" size={14} strokeWidth={2.2} />
                </button>
              )}
            </div>
          )
        })}
      </nav>
      {children}
    </TabTitleContext>
  )
}
