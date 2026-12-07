import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { NavLink, useLocation } from 'react-router'
import { logout } from '../lib/api.ts'
import { Icon } from '../components/icons.tsx'
import type { IconName } from '../components/icons.tsx'

export interface NavItem {
  to: string
  label: string
  icon: IconName
  /** Highlight only on these paths (and below them); by default a link is active for everything under its `to`. */
  activeOn?: string[]
}

/**
 * Colored sidebar. The color comes from the active theme (Fikra blue for admin, clinic color for clinics).
 * On a phone it folds into a bar with a menu button, so the page itself is on the first screen; it closes again after choosing a page.
 * It floats: a small gap from the screen edges, rounded corners and a soft shadow (on a phone too).
 * It stays in place while the page scrolls; on a phone the bar sticks to the top and the open menu scrolls inside itself.
 */
export function Sidebar({ className, header, items, footer }: { className: string; header: ReactNode; items: NavItem[]; footer?: ReactNode }) {
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(false), [pathname])
  const folded = open ? 'flex' : 'hidden md:flex'
  return (
    <aside
      className={`sticky top-2 z-30 m-2 flex max-h-[calc(100dvh-16px)] flex-1 basis-[248px] flex-col gap-4 overflow-y-auto rounded-[20px] px-3 py-3 text-on-brand shadow-[0_18px_40px_-20px_var(--brand-dark)] md:top-3 md:z-auto md:max-h-none md:m-3 md:h-[calc(100vh-24px)] md:max-w-[280px] md:gap-4 md:self-start md:overflow-y-auto md:rounded-3xl md:px-4 md:py-5 ${className}`}
    >
      <div className="flex items-center justify-between gap-2 px-2">
        {header}
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-label={open ? 'إغلاق القائمة' : 'فتح القائمة'}
          className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-(--on-brand-line) bg-(--brand-active) md:hidden"
        >
          <Icon name={open ? 'close' : 'menu'} size={22} />
        </button>
      </div>
      <nav aria-label="القائمة الرئيسية" className={`${folded} flex-col gap-1`}>
        {items.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) => `flex items-center gap-2.5 rounded-[14px] px-3 py-2.5 text-[15px] transition-colors ${(item.activeOn ? pathname === item.to || item.activeOn.some((p) => pathname === p || pathname.startsWith(`${p}/`)) : isActive) ? 'bg-on-brand font-semibold text-brand shadow-[0_6px_16px_rgba(0,0,0,0.18)]' : 'hover:bg-(--brand-active)'}`}
          >
            <Icon name={item.icon} />
            {item.label}
          </NavLink>
        ))}
      </nav>
      <div className={`${folded} mt-auto flex-col gap-3 border-t border-(--on-brand-line) pt-4`}>
        <button
          type="button"
          onClick={() => void logout()}
          className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-[14px] border border-(--on-brand-line) bg-(--brand-active) p-3 text-[15px] font-semibold hover:opacity-90"
        >
          <Icon name="logout" />
          تسجيل الخروج
        </button>
        <div className="px-3">{footer}</div>
      </div>
    </aside>
  )
}
