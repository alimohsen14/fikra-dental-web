import { useId, useState } from 'react'
import { toLatinDigits } from '../lib/format.ts'
import { joinPhone, PHONE_COUNTRIES, splitPhone } from '../lib/phoneCountries.ts'

/** A phone number with a country-code list, so nobody has to type "+970". The value is the full number ("+970599123456"). */
export function PhoneField({ label, value, onChange, required }: { label: string; value: string; onChange: (full: string) => void; required?: boolean }) {
  const id = useId()
  const start = splitPhone(value)
  const [code, setCode] = useState(start.code)
  const local = value ? splitPhone(value).local : ''
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
        {required && <span> *</span>}
      </label>
      <div className="flex gap-2" dir="ltr">
        <select
          aria-label="مقدمة الدولة"
          value={code}
          onChange={(e) => {
            setCode(e.target.value)
            onChange(joinPhone(e.target.value, local))
          }}
          className="h-13 w-[11.5rem] shrink-0 rounded-xl border-[1.5px] border-[#b4c4d8] bg-white px-2 text-base text-ink outline-none focus:border-brand focus:ring-2 focus:ring-brand/25"
        >
          {PHONE_COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.flag} +{c.code} {c.name}
            </option>
          ))}
        </select>
        <input
          id={id}
          inputMode="tel"
          dir="ltr"
          placeholder="599123456"
          value={local}
          onChange={(e) => onChange(joinPhone(code, toLatinDigits(e.target.value)))}
          className="h-13 w-full rounded-xl border-[1.5px] border-[#b4c4d8] bg-white px-4 text-base text-ink outline-none focus:border-brand focus:ring-2 focus:ring-brand/25"
        />
      </div>
    </div>
  )
}
