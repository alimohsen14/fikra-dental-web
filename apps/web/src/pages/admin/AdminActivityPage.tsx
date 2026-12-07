import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Card, DateText, Loading, Money, PageBanner } from '../../components/admin-ui.tsx'
import { Button, SelectField } from '../../components/ui.tsx'
import { ApiError } from '../../lib/api.ts'
import { describeActivity, listActivity, listPartners } from '../../lib/adminTeam.ts'
import type { AuditRow } from '../../lib/adminTeam.ts'
import { timeLabel12 } from '../../lib/schedule.ts'
import { useLoad } from '../../lib/useLoad.ts'

/** Who did what in the platform panel: every partner's actions, newest first. Never what happens inside a clinic. */
export default function AdminActivityPage() {
  const [params, setParams] = useSearchParams()
  const actorId = params.get('actor') ?? ''
  const partners = useLoad(listPartners, [])
  const [rows, setRows] = useState<AuditRow[] | null>(null)
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function load(before: string | null) {
    setBusy(true)
    setError(null)
    try {
      const page = await listActivity({ actorId: actorId || undefined, before })
      setRows((old) => (before && old ? [...old, ...page.items] : page.items))
      setNext(page.nextBefore)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'حدث خطأ غير متوقع، حاول مرة أخرى')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    setRows(null)
    void load(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actorId])

  return (
    <>
      <PageBanner title="سجل العمليات" subtitle="كل ما قام به الشركاء في لوحة المنصة: من فتح العيادات، ومن سجّل الدفعات، ومن صرف الشكات." />
      <Card>
        <div className="max-w-xs">
          <SelectField label="الشريك" value={actorId} onChange={(e) => setParams(e.target.value ? { actor: e.target.value } : {})}>
            <option value="">كل الشركاء</option>
            {partners.data?.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.fullName}
              </option>
            ))}
          </SelectField>
        </div>
      </Card>
      {!rows ? (
        <Loading error={error} />
      ) : (
        <Card>
          {rows.length === 0 ? (
            <p className="text-muted">لا توجد عمليات بعد.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {rows.map((r) => {
                const d = describeActivity(r)
                return (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid="activity-row">
                    <span className="flex flex-col gap-0.5">
                      <span>
                        <strong>{r.actor?.fullName ?? 'غير معروف'}</strong> {d.action}
                        {d.target &&
                          (r.clinicId ? (
                            <>
                              {' '}
                              ·{' '}
                              <Link to={`/admin/clinics/${r.clinicId}`} className="font-semibold underline">
                                {d.target}
                              </Link>
                            </>
                          ) : (
                            <> · {d.target}</>
                          ))}
                      </span>
                      <span className="text-[13px] text-muted">
                        <DateText value={r.createdAt} /> · <bdi dir="ltr">{timeLabel12(r.createdAt)}</bdi>
                        {typeof r.after?.reason === 'string' ? ` · السبب: ${r.after.reason}` : ''}
                      </span>
                    </span>
                    {d.amount !== null && (
                      <strong>
                        <Money agorot={d.amount} />
                      </strong>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {error && <p className="text-sm text-[#9b1c1c]">{error}</p>}
          {next && (
            <Button type="button" variant="secondary" size="sm" className="self-start" busy={busy} onClick={() => void load(next)}>
              عرض المزيد
            </Button>
          )}
        </Card>
      )}
    </>
  )
}
