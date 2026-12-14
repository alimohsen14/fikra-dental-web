import { useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { Card, ColorPicker } from '../components/admin-ui.tsx'
import { ClinicBanner } from '../components/clinic-ui.tsx'
import { Alert, Button, TextField } from '../components/ui.tsx'
import { useAuth } from '../auth/AuthContext.tsx'
import { ApiError, assetUrl, changePassword } from '../lib/api.ts'
import { checkNewPassword, MIN_PASSWORD } from '../auth/password.ts'
import { flashState } from '../lib/flash.ts'
import { checkLogoFile, downloadClinicExport, removeClinicLogo, saveClinicSettings, uploadClinicLogo } from '../lib/clinicSettings.ts'

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'حدث خطأ غير متوقع، حاول مرة أخرى')

export default function SettingsPage() {
  const { session } = useAuth()
  const navigate = useNavigate()
  const clinic = session!.clinic!
  const [name, setName] = useState(clinic.name)
  const [color, setColor] = useState<string | null>(clinic.themeColor)
  const [identity, setIdentity] = useState<{ error?: string; ok?: boolean; busy?: boolean }>({})
  const [logo, setLogo] = useState<{ error?: string; ok?: string; busy?: boolean }>({})
  const fileInput = useRef<HTMLInputElement>(null)
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' })
  const [pwState, setPwState] = useState<{ error?: string; ok?: boolean; busy?: boolean }>({})
  const [backup, setBackup] = useState<{ error?: string; ok?: boolean; busy?: boolean }>({})
  const dirty = name.trim() !== clinic.name || color !== clinic.themeColor

  async function saveIdentity(e: FormEvent) {
    e.preventDefault()
    if (name.trim().length < 2) return setIdentity({ error: 'اكتب اسم العيادة' })
    setIdentity({ busy: true })
    try {
      await saveClinicSettings({
        ...(name.trim() !== clinic.name ? { name: name.trim() } : {}),
        ...(color !== clinic.themeColor ? { themeColor: color } : {}),
      })
      navigate('/home', { state: flashState('تم حفظ إعدادات العيادة.') })
    } catch (err) {
      setIdentity({ error: messageOf(err) })
    }
  }

  async function savePassword(e: FormEvent) {
    e.preventDefault()
    const problem = checkNewPassword(pw.current, pw.next, pw.confirm)
    if (problem) return setPwState({ error: problem })
    setPwState({ busy: true })
    try {
      await changePassword(pw.current, pw.next)
      setPw({ current: '', next: '', confirm: '' })
      setPwState({ ok: true })
    } catch (err) {
      setPwState({ error: messageOf(err) })
    }
  }

  async function pickLogo(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = '' // lets the same file be picked again later
    if (!file) return
    const problem = checkLogoFile(file)
    if (problem) return setLogo({ error: problem })
    setLogo({ busy: true })
    try {
      await uploadClinicLogo(file)
      setLogo({ ok: 'تم رفع الشعار.' })
    } catch (err) {
      setLogo({ error: messageOf(err) })
    }
  }

  async function downloadBackup() {
    setBackup({ busy: true })
    try {
      await downloadClinicExport()
      setBackup({ ok: true })
    } catch (err) {
      setBackup({ error: messageOf(err) })
    }
  }

  async function deleteLogo() {
    setLogo({ busy: true })
    try {
      await removeClinicLogo()
      setLogo({ ok: 'تم حذف الشعار.' })
    } catch (err) {
      setLogo({ error: messageOf(err) })
    }
  }

  return (
    <>
      <ClinicBanner title="الإعدادات" subtitle="هوية عيادتك: الاسم واللون والشعار، وتظهر لجميع موظفي العيادة." />
      <div className="flex max-w-3xl flex-col gap-5">
        <Card title="الشعار" hint="PNG أو JPG أو WebP، حتى 512 كيلوبايت. الأفضل صورة مربعة بخلفية شفافة أو بيضاء.">
          <div className="flex flex-wrap items-center gap-5">
            {clinic.logoUrl ? (
              <img src={assetUrl(clinic.logoUrl)} alt={`شعار ${clinic.name}`} className="size-24 rounded-2xl border border-line bg-white object-contain p-1" />
            ) : (
              <span className="inline-flex size-24 items-center justify-center rounded-2xl bg-brand text-4xl font-bold text-on-brand">{clinic.name.charAt(0)}</span>
            )}
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" busy={logo.busy} onClick={() => fileInput.current?.click()}>
                  {clinic.logoUrl ? 'تغيير الشعار' : 'رفع شعار'}
                </Button>
                {clinic.logoUrl && (
                  <Button type="button" size="sm" variant="secondary" disabled={logo.busy} onClick={() => void deleteLogo()}>
                    حذف الشعار
                  </Button>
                )}
              </div>
              <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label="اختيار ملف الشعار" onChange={(e) => void pickLogo(e)} />
            </div>
          </div>
          {logo.error && <Alert tone="error">{logo.error}</Alert>}
          {logo.ok && <Alert tone="success">{logo.ok}</Alert>}
        </Card>

        <Card title="الاسم واللون" hint="يظهر اللون في الشريط الجانبي والأزرار والعناوين لجميع الموظفين.">
          <form onSubmit={saveIdentity} noValidate className="flex flex-col gap-4">
            {identity.error && <Alert tone="error">{identity.error}</Alert>}
            {identity.ok && <Alert tone="success">تم الحفظ.</Alert>}
            <TextField label="اسم العيادة" value={name} onChange={(e) => setName(e.target.value)} />
            <ColorPicker value={color} onChange={setColor} />
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" size="sm" busy={identity.busy} disabled={!dirty}>
                حفظ
              </Button>
              {color && (
                <button type="button" className="cursor-pointer text-sm text-brand-dark underline" onClick={() => setColor(null)}>
                  رجوع للون الافتراضي
                </button>
              )}
            </div>
          </form>
        </Card>
        <Card title="كلمة المرور" hint="غيّر كلمة مرور حسابك. بعد التغيير بيطلع حسابك من الأجهزة الثانية.">
          <form onSubmit={savePassword} noValidate className="flex flex-col gap-4">
            {pwState.error && <Alert tone="error">{pwState.error}</Alert>}
            {pwState.ok && <Alert tone="success">تم تغيير كلمة المرور.</Alert>}
            <TextField label="كلمة المرور الحالية" type="password" dir="ltr" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
            <TextField label="كلمة المرور الجديدة" hint={`${MIN_PASSWORD} خانات على الأقل`} type="password" dir="ltr" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
            <TextField label="تأكيد كلمة المرور الجديدة" type="password" dir="ltr" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
            <div>
              <Button type="submit" size="sm" busy={pwState.busy} disabled={!pw.current || !pw.next || !pw.confirm}>
                تغيير كلمة المرور
              </Button>
            </div>
          </form>
        </Card>
        <Card title="نسخة من بيانات العيادة" hint="ملف مضغوط فيه ملف Excel بكل بيانات عيادتك (المرضى، المواعيد، العلاجات، الدفعات، الشيكات، المصاريف، الرواتب)، ومعه صور الأشعة والشيكات. احفظه في مكان آمن لأنه فيه بيانات المرضى.">
          {backup.error && <Alert tone="error">{backup.error}</Alert>}
          {backup.ok && <Alert tone="success">تم تنزيل النسخة.</Alert>}
          <div>
            <Button type="button" size="sm" busy={backup.busy} onClick={() => void downloadBackup()}>
              تنزيل نسخة من بياناتي
            </Button>
          </div>
        </Card>
        <Card title="الشروط والأحكام" hint="الشروط التي وافقت عليها عند بدء استخدام النظام.">
          <Link to="/terms" className="text-brand-dark underline">
            عرض شروط الاستخدام وسياسة الخصوصية
          </Link>
        </Card>
      </div>
    </>
  )
}
