import { createContext, useContext, useEffect } from 'react'

/** Set by PageTabs: names the current page's tab. Outside the clinic layout it does nothing. */
export const TabTitleContext = createContext<(title: string | undefined) => void>(() => {})

/** A page names its own tab (e.g. with the patient's name). Pass undefined while it is still loading. */
export function useTabTitle(title: string | undefined) {
  const set = useContext(TabTitleContext)
  useEffect(() => set(title), [set, title])
}
