import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router'
import { Badge, Card, DateText, Loading, PageBanner, SecretBox } from '../../components/admin-ui.tsx'
import { Modal } from '../../components/Modal.tsx'
import { Alert, Button, TextField } from '../../components/ui.tsx'
import { useAuth } from '../../auth/AuthContext.tsx'
import { ApiError } from '../../lib/api.ts'
import { createPartner, listPartners, partnerStatus, resetPartnerLogin, setPartnerActive } from '../../lib/adminTeam.ts'
import type { Partner, PartnerCredentials } from '../../lib/adminTeam.ts'
import { useLoad } from '../../lib/useLoad.ts'

const TONE = {
  ok: { bg: '#e3f5ea', fg: '#0b6b3a' },
  wait: { bg: '#fff1d6', fg: '#7a4a00' },
  off: { bg: '#e8ecf1', fg: '#3d4b60' },
}
const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'حدث خطأ غير متوقع، حاول مرة أخرى')

/** The partners: one platform admin account each, so every clinic, payment and cheque shows who did it. */
export default function AdminTeamPage() {
  const { session } = useAuth()
  const { data, error, reload } = useLoad(listPartners, [])
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ fullName: '', username: '' })
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [secret, setSecret] = useState<{ title: string; creds: PartnerCredentials } | null>(null)
  const [confirm, setConfirm] = useState<{ partner: Partner; kind: 'deactivate' | 'reset' } | null>(null)

  async function add(e: FormEvent) {
    e.preventDefault()
    setFormError(null)
    setBusy('add')
    try {
      const creds = await createPartner({ fullName: form.fullName.trim(), username: form.username.trim().toLowerCase() })
      setSecret({ title: `بيانات دخول ${creds.admin.fullName}`, creds })
      setAdding(false)
      setForm({ fullName: '', username: '' })
      reload()
    } catch (err) {
      setFormError(messageOf(err))
    } finally {
      setBusy(null)
    }
  }

  async function run(id: string, fn: () => Promise<unknown>) {
    setActionError(null)
    setBusy(id)
    try {
      await fn()
      reload()
    } catch (err) {
      setActionError(messageOf(err))
    } finally {
      setBusy(null)
      setConfirm(null)
    }
  }

  return (
    <>
      <PageBanner
        title="الشركاء"
        subtitle="لكل شريك حساب خاص في لوحة المنصة، فيظهر بجانب كل عيادة ودفعة وشك من قام بها."
        action={
          <button type="button" onClick={() => setAdding(true)} className="inline-flex h-12 cursor-pointer items-center gap-2 rounded-xl bg-white px-5 font-bold text-[#033f8c]">
            + شريك جديد
          </button>
        }
      />
      {secret && (
        <div className="flex max-w-xl flex-col gap-3">
          <SecretBox title={secret.title} username={secret.creds.admin.username} password={secret.creds.temporaryPassword} expiresAt={secret.creds.temporaryPasswordExpiresAt} who="للشريك" />
          <p className="text-sm leading-7 text-muted">
            عند أول دخول يمسح الشريك رمز QR بتطبيق مصادقة على جواله (التحقق بخطوتين)، ثم يغيّر كلمة المرور المؤقتة.
          </p>
          <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => setSecret(null)}>
            تم، إخفاء
          </Button>
        </div>
      )}
      {actionError && <Alert tone="error">{actionError}</Alert>}
      {!data ? (
        <Loading error={error} />
      ) : (
        <Card>
          <ul className="flex flex-col divide-y divide-line">
            {data.items.map((p) => {
              const st = partnerStatus(p)
              const me = p.id === session?.user.id
              return (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5" data-testid="partner-row">
                  <div className="flex min-w-56 flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2 text-base font-semibold">
                      {p.fullName}
                      {me && <span className="text-[13px] font-normal text-muted">(أنت)</span>}
                      <Badge label={st.label} {...TONE[st.tone]} />
                    </span>
                    <span className="text-[13px] text-muted">
                      <bdi dir="ltr">{p.username}</bdi> · أُضيف <DateText value={p.createdAt} />
                      {p.createdBy ? ` بواسطة ${p.createdBy.fullName}` : ''}
                      {p.lastLoginAt ? <> · آخر دخول <DateText value={p.lastLoginAt} /></> : ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Link to={`/admin/activity?actor=${p.id}`} className="inline-flex h-10 items-center rounded-xl border border-line bg-white px-4 text-sm font-semibold">
                      ماذا فعل
                    </Link>
                    {!me && p.isActive && (
                      <>
                        <Button type="button" variant="secondary" size="sm" onClick={() => setConfirm({ partner: p, kind: 'reset' })}>
                          إعادة تعيين الدخول
                        </Button>
                        <Button type="button" variant="danger" size="sm" onClick={() => setConfirm({ partner: p, kind: 'deactivate' })}>
                          إيقاف الحساب
                        </Button>
                      </>
                    )}
                    {!me && !p.isActive && (
                      <Button type="button" size="sm" busy={busy === p.id} onClick={() => void run(p.id, () => setPartnerActive(p.id, true))}>
                        إعادة التفعيل
                      </Button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </Card>
      )}

      {adding && (
        <Modal title="شريك جديد" onClose={() => setAdding(false)}>
          <form onSubmit={add} className="flex flex-col gap-4" noValidate>
            {formError && <Alert tone="error">{formError}</Alert>}
            <TextField label="الاسم" required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
            <TextField
              label="اسم المستخدم"
              hint="أحرف إنجليزية صغيرة وأرقام فقط، من 3 إلى 32 حرفاً."
              dir="ltr"
              required
              autoCapitalize="none"
              spellCheck={false}
              className="text-right"
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
            />
            <p className="text-sm leading-7 text-muted">الشريك يرى كل ما تراه أنت في لوحة المنصة ويستطيع القيام بنفس العمليات، وكل ما يفعله يُسجَّل باسمه.</p>
            <Button type="submit" busy={busy === 'add'}>
              إنشاء الحساب
            </Button>
          </form>
        </Modal>
      )}

      {confirm && (
        <Modal title={confirm.kind === 'reset' ? `إعادة تعيين دخول ${confirm.partner.fullName}` : `إيقاف حساب ${confirm.partner.fullName}`} onClose={() => setConfirm(null)}>
          <p className="text-base leading-8">
            {confirm.kind === 'reset'
              ? 'تتوقف كلمة المرور الحالية والتحقق بخطوتين ورموز الاسترداد، ويحصل على كلمة مرور مؤقتة جديدة ويمسح رمز QR من جديد عند الدخول. استخدمها إذا نسي كلمة المرور أو ضاع جواله.'
              : 'لن يستطيع الدخول، ويخرج فوراً إن كان داخلاً. يبقى اسمه على كل ما قام به، ويمكنك إعادة تفعيله لاحقاً.'}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              variant="danger"
              busy={busy === confirm.partner.id}
              onClick={() =>
                void run(confirm.partner.id, async () => {
                  if (confirm.kind === 'deactivate') return setPartnerActive(confirm.partner.id, false)
                  const creds = await resetPartnerLogin(confirm.partner.id)
                  setSecret({ title: `بيانات الدخول الجديدة لـ ${creds.admin.fullName}`, creds })
                })
              }
            >
              {confirm.kind === 'reset' ? 'إعادة التعيين' : 'إيقاف الحساب'}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setConfirm(null)}>
              إلغاء
            </Button>
          </div>
        </Modal>
      )}
    </>
  )
}
