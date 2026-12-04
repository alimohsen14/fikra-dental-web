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
 */
export function Sidebar({ className, header, items, footer }: { className: string; header: ReactNode; items: NavItem[]; footer?: ReactNode }) {
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(false), [pathname])
  const folded = open ? 'flex' : 'hidden md:flex'
  return (
    <aside className={`flex flex-1 basis-[248px] flex-col gap-4 px-4 py-4 text-on-brand md:sticky md:top-0 md:h-screen md:max-w-[280px] md:gap-6 md:self-start md:overflow-y-auto md:py-6 ${className}`}>
      <div className="flex items-center justify-between gap-2 px-2">
        {header}
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-label={open ? 'إغلاق القائمة' : 'فتح القائمة'}
          className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-[10px] border border-(--on-brand-line) bg-(--brand-active) md:hidden"
        >
          <Icon name={open ? 'close' : 'menu'} size={22} />
        </button>
      </div>
      <nav aria-label="القائمة الرئيسية" className={`${folded} flex-col gap-1`}>
        {items.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) => `flex items-center gap-2.5 rounded-[10px] p-3 text-[15px] ${(item.activeOn ? pathname === item.to || item.activeOn.some((p) => pathname === p || pathname.startsWith(`${p}/`)) : isActive) ? 'bg-(--brand-active) font-semibold' : 'hover:bg-(--brand-active)/60'}`}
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
          className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-(--on-brand-line) bg-(--brand-active) p-3 text-[15px] font-semibold hover:opacity-90"
        >
          <Icon name="logout" />
          تسجيل الخروج
        </button>
        <div className="px-3">{footer}</div>
      </div>
    </aside>
  )
}
