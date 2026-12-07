import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link, Navigate } from 'react-router'
import { useAuth } from '../auth/AuthContext.tsx'
import { Alert, Button, TextField } from '../components/ui.tsx'
import { AuthShell } from '../components/AuthShell.tsx'
import { Icon } from '../components/icons.tsx'
import { ApiError, login, setupTwoFactor, verifyTwoFactor } from '../lib/api.ts'
import { ThemeScope } from '../theme/ThemeScope.tsx'

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : 'حدث خطأ غير متوقع، حاول مرة أخرى')

export default function LoginPage() {
  const { ready, session } = useAuth()
  const [challenge, setChallenge] = useState<string | null>(null) // set after the password step (platform admin)
  // a new partner's first login: the QR code to scan, then the recovery codes to save before entering
  const [setup, setSetup] = useState<{ challengeToken: string; secret: string; qrSvg: string } | null>(null)
  const [recovery, setRecovery] = useState<{ codes: string[]; enter: () => void } | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [useRecovery, setUseRecovery] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (ready && session) return <Navigate to="/" replace />

  async function submitPassword(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const result = await login(username, password)
      if (result.kind === 'challenge') {
        setChallenge(result.challengeToken)
        setPassword('')
      }
      if (result.kind === 'setup') {
        setSetup(result)
        setPassword('')
      }
      // kind === 'session': the session is saved and this page redirects by itself
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault()
    if (!challenge) return
    setError(null)
    setBusy(true)
    try {
      await verifyTwoFactor(challenge, code)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  async function submitSetup(e: FormEvent) {
    e.preventDefault()
    if (!setup) return
    setError(null)
    setBusy(true)
    try {
      const done = await setupTwoFactor(setup.challengeToken, code)
      setRecovery({ codes: done.recoveryCodes, enter: done.enter })
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  function backToPassword() {
    setChallenge(null)
    setSetup(null)
    setCode('')
    setUseRecovery(false)
    setError(null)
  }

  return (
    <ThemeScope platform>
      {recovery ? (
        <AuthShell panelTitle="احفظ رموز الاسترداد" panelText="إذا ضاع جوالك أو حذفت التطبيق، تدخل بأحد هذه الرموز بدلاً من رمز التطبيق.">
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold">تم تفعيل التحقق بخطوتين</h1>
              <p className="text-base leading-7 text-muted">
                انسخ هذه الرموز واحفظها في مكان آمن الآن، فلن تظهر مرة أخرى. يعمل كل رمز مرة واحدة فقط.
              </p>
            </div>
            <ul dir="ltr" aria-label="رموز الاسترداد" className="grid grid-cols-2 gap-2 rounded-xl border border-line bg-page p-4 font-mono text-lg">
              {recovery.codes.map((c) => (
                <li key={c} className="text-center">
                  {c}
                </li>
              ))}
            </ul>
            <Button type="button" variant="secondary" onClick={() => void navigator.clipboard?.writeText(recovery.codes.join('\n')).catch(() => undefined)}>
              نسخ الرموز
            </Button>
            <Button type="button" className="h-14" onClick={recovery.enter}>
              حفظتها، متابعة <Icon name="arrow" />
            </Button>
          </div>
        </AuthShell>
      ) : setup ? (
        <AuthShell
          panelTitle="أول دخول لحسابك في لوحة المنصة"
          panelText="حسابك يتحكم بجميع العيادات، لذلك يحتاج رمزاً ثانياً من جوالك عند كل دخول. جهّزه مرة واحدة الآن."
        >
          <form onSubmit={submitSetup} className="flex flex-col gap-6">
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold">فعّل التحقق بخطوتين</h1>
              <ol className="list-decimal ps-5 text-base leading-8 text-muted">
                <li>ثبّت تطبيق مصادقة على جوالك (Google Authenticator أو Microsoft Authenticator).</li>
                <li>امسح الرمز التالي من داخل التطبيق.</li>
                <li>اكتب الرمز المكوّن من 6 أرقام الذي يظهر في التطبيق.</li>
              </ol>
            </div>
            <img src={`data:image/svg+xml;utf8,${encodeURIComponent(setup.qrSvg)}`} alt="رمز QR للتحقق بخطوتين" className="size-52 self-center rounded-xl border border-line bg-white p-2" />
            <p className="text-sm text-muted">
              لا تستطيع المسح؟ أدخل هذا المفتاح يدوياً في التطبيق:
              <bdi dir="ltr" className="mt-1 block font-mono text-base break-all text-ink">
                {setup.secret}
              </bdi>
            </p>
            {error && <Alert tone="error">{error}</Alert>}
            <TextField
              label="رمز التحقق"
              hint="يتغيّر الرمز كل 30 ثانية."
              dir="ltr"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="h-16 text-center text-2xl tracking-[0.4em]"
            />
            <Button type="submit" busy={busy} className="h-14">
              تفعيل
            </Button>
            <button type="button" className="cursor-pointer self-start text-sm text-brand-dark underline" onClick={backToPassword}>
              رجوع لتسجيل الدخول
            </button>
          </form>
        </AuthShell>
      ) : challenge === null ? (
        <AuthShell
          panelTitle="نظام متكامل لإدارة عيادة الأسنان"
          panelText="ملفات المرضى، المواعيد، العلاجات والدفعات، كلها في مكان واحد وبهوية عيادتك."
          features={['مواعيد مرتبة وتأكيد عبر واتساب', 'خطط علاج وجلسات ودفعات واضحة لكل مريض', 'بيانات كل عيادة معزولة ومحمية']}
        >
          <form onSubmit={submitPassword} className="flex flex-col gap-7">
            <div className="flex flex-col gap-2">
              <h1 className="text-3xl font-bold">أهلاً بعودتك</h1>
              <p className="text-base leading-7 text-muted">سجّل الدخول بحسابك للوصول إلى نظام العيادة.</p>
            </div>
            {error && <Alert tone="error">{error}</Alert>}
            <div className="flex flex-col gap-4">
              <TextField
                label="اسم المستخدم"
                icon={<Icon name="user" />}
                dir="ltr"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="text-right"
              />
              <TextField
                label="كلمة المرور"
                icon={<Icon name="lock" />}
                type="password"
                dir="ltr"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <Button type="submit" busy={busy} className="h-14">
              دخول <Icon name="arrow" />
            </Button>
            <p className="border-t border-line pt-5 text-sm leading-7 text-muted">
              نسيت كلمة المرور؟ تواصل مع الدعم الفني ليعيّن لك كلمة مؤقتة جديدة.
              <br />
              <Link to="/terms" className="text-brand-dark underline">
                شروط الاستخدام وسياسة الخصوصية
              </Link>
            </p>
          </form>
        </AuthShell>
      ) : (
        <AuthShell
          panelTitle="حماية إضافية لحساب مدير المنصة"
          panelText="حسابك يتحكم بجميع العيادات، لذلك نطلب منك رمزاً ثانياً من جوالك حتى لا يتمكن أحد من الدخول بكلمة المرور وحدها."
        >
          <form onSubmit={submitCode} className="flex flex-col gap-7">
            <div className="flex flex-col gap-3">
              <div className="flex size-14 items-center justify-center rounded-2xl bg-brand-tint text-brand">
                <Icon name="shield" size={30} />
              </div>
              <h1 className="text-3xl font-bold">التحقق بخطوتين</h1>
              <p className="text-base leading-7 text-muted">
                {useRecovery ? 'أدخل أحد رموز الاسترداد الثمانية. يعمل كل رمز مرة واحدة فقط.' : 'افتح تطبيق المصادقة على جوالك وأدخل الرمز المكوّن من 6 أرقام.'}
              </p>
            </div>
            {error && <Alert tone="error">{error}</Alert>}
            <TextField
              label={useRecovery ? 'رمز الاسترداد' : 'رمز التحقق'}
              hint={useRecovery ? 'الشكل: XXXX-XXXX' : 'يتغيّر الرمز كل 30 ثانية.'}
              dir="ltr"
              inputMode={useRecovery ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              autoCapitalize="characters"
              spellCheck={false}
              required
              autoFocus
              maxLength={useRecovery ? 12 : 6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="h-16 text-center text-2xl tracking-[0.4em]"
            />
            <Button type="submit" busy={busy} className="h-14">
              تأكيد
            </Button>
            <div className="flex flex-col items-start gap-2.5 border-t border-line pt-5 text-sm">
              <button
                type="button"
                className="cursor-pointer text-brand-dark underline"
                onClick={() => {
                  setUseRecovery(!useRecovery)
                  setCode('')
                  setError(null)
                }}
              >
                {useRecovery ? 'استخدم رمز التطبيق بدلاً من رمز الاسترداد' : 'استخدم رمز استرداد بدلاً من الرمز'}
              </button>
              <button type="button" className="cursor-pointer text-brand-dark underline" onClick={backToPassword}>
                رجوع لتسجيل الدخول
              </button>
            </div>
          </form>
        </AuthShell>
      )}
    </ThemeScope>
  )
}
