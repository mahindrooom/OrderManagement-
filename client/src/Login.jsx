import { useEffect, useRef, useState } from 'react';
import { Mail, KeyRound, ArrowLeft, ExternalLink } from 'lucide-react';
import { api, session } from './api.js';
import { Button, Field, inputCls } from './ui.jsx';

// Google blocks sign-in inside Android/iOS in-app webviews (WhatsApp, Instagram, Facebook...).
const IN_APP_BROWSER = /\bwv\b|WhatsApp|FBAN|FBAV|Instagram|Line\//i.test(navigator.userAgent);

/** FR-03 (D-004): Google Identity Services button; the ID token is verified by our server. */
function GoogleButton({ clientId, onLogin, onError }) {
  const box = useRef(null);
  useEffect(() => {
    const render = () => {
      window.google.accounts.id.initialize({
        client_id: clientId,
        use_fedcm_for_button: true,
        callback: async ({ credential }) => {
          try {
            const r = await api('/auth/google', { method: 'POST', body: { credential } });
            session.set(r);
            onLogin(r);
          } catch (e) {
            onError(e.message);
          }
        },
      });
      window.google.accounts.id.renderButton(box.current, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', width: 300 });
    };
    if (window.google?.accounts?.id) return render();
    let script = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
    if (!script) {
      script = Object.assign(document.createElement('script'), { src: 'https://accounts.google.com/gsi/client', async: true });
      document.head.appendChild(script);
    }
    script.addEventListener('load', render);
    script.addEventListener('error', () => onError('Could not load Google sign-in. Check your connection and reload.'));
    return () => script.removeEventListener('load', render);
  }, [clientId, onLogin, onError]);
  return <div ref={box} className="flex min-h-11 justify-center" />;
}

const ROLE_LABEL = { ADMIN: 'Admin', SOURCING: 'Sourcing', VENDOR: 'Supplier' };

/** FR-31 (D-006): fixed demo accounts + shared passcode. */
function DemoLogin({ accounts, onLogin }) {
  const [email, setEmail] = useState(accounts[0].email);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api('/auth/demo', { method: 'POST', body: { email, password } });
      session.set(r);
      onLogin(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="text-xs font-semibold text-slate-500 uppercase">Demo access</div>
      <div className="grid grid-cols-3 gap-2">
        {accounts.map((a) => (
          <button
            key={a.email}
            type="button"
            onClick={() => setEmail(a.email)}
            title={a.email}
            className={`rounded-lg border px-2 py-2 text-sm font-semibold ${email === a.email ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-slate-300 text-slate-700 hover:bg-slate-50'}`}
          >
            {ROLE_LABEL[a.role] || a.role}
          </button>
        ))}
      </div>
      <p className="truncate text-center text-xs text-slate-500">{email}</p>
      <Field label="Demo passcode">
        <input className={inputCls} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Button className="w-full" size="lg" busy={busy} type="submit">
        Enter as {ROLE_LABEL[accounts.find((a) => a.email === email)?.role] || 'user'}
      </Button>
      {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    </form>
  );
}

export default function Login({ onLogin }) {
  const [methods, setMethods] = useState(null);
  useEffect(() => {
    api('/auth/config').then(setMethods, () => setError('Could not reach the server. Check your connection and reload.'));
  }, []);
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const request = async (e) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api('/auth/request-otp', { method: 'POST', body: { email } });
      setDevCode(r.dev_code || null);
      setStep('code');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const verify = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api('/auth/verify-otp', { method: 'POST', body: { email, code } });
      session.set(r);
      onLogin(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-gradient-to-b from-brand-50 to-white px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <img src="/icon.svg" alt="" className="mx-auto mb-3 size-14 rounded-2xl shadow-sm" />
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Pluckk Procurement</h1>
          <p className="mt-1 text-sm text-slate-600">Nightly mandi indent, quotes and orders</p>
        </div>
        <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          {!methods && <p className="text-center text-sm text-slate-500">Loading…</p>}
          {methods?.demo_logins?.length > 0 && <DemoLogin accounts={methods.demo_logins} onLogin={onLogin} />}
          {methods?.demo_logins?.length > 0 && methods.google_client_id && <div className="border-t border-slate-200" />}
          {methods?.google_client_id && (
            <div className="space-y-3">
              <GoogleButton clientId={methods.google_client_id} onLogin={onLogin} onError={setError} />
              <p className="text-center text-xs text-slate-500">Pluckk staff: your @pluckk Google account. Suppliers: the Google account Pluckk registered for you.</p>
              {IN_APP_BROWSER && (
                <p className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <ExternalLink className="size-4 shrink-0" />
                  <span>Google sign-in does not work inside WhatsApp or other in-app browsers. Open this link in Chrome (Android: ⋮ → Open in Chrome) or Safari (iPhone: Share → Open in Safari).</span>
                </p>
              )}
            </div>
          )}
          {methods && !methods.google_client_id && !methods.email_login && !methods.demo_logins?.length && (
            <p className="text-center text-sm text-red-700">Sign-in is not set up yet. An admin must set GOOGLE_CLIENT_ID.</p>
          )}
          {methods?.email_login && methods.google_client_id && <div className="border-t border-slate-200 pt-4 text-center text-xs font-semibold text-slate-500 uppercase">or use an email code</div>}
          {!methods?.email_login ? null : step === 'email' ? (
            <form onSubmit={request} className="space-y-4">
              <Field label="Email" hint="Pluckk staff: use your @pluckk.in / @pluckk.co.in email. Suppliers: the email Pluckk registered for you.">
                <div className="relative">
                  <Mail className="pointer-events-none absolute top-3 left-3 size-5 text-slate-400" />
                  <input className={inputCls + ' pl-10'} type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoFocus />
                </div>
              </Field>
              <Button className="w-full" size="lg" busy={busy} type="submit">
                Send login code
              </Button>
            </form>
          ) : (
            <form onSubmit={verify} className="space-y-4">
              <button type="button" onClick={() => setStep('email')} className="inline-flex items-center gap-1 text-sm font-medium text-slate-600 hover:text-slate-900">
                <ArrowLeft className="size-4" /> {email}
              </button>
              <Field label="6-digit code" hint="Check your email. The code is valid for 10 minutes.">
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute top-3 left-3 size-5 text-slate-400" />
                  <input
                    className={inputCls + ' pl-10 tracking-[0.4em] tnum'}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    maxLength={6}
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                    autoFocus
                  />
                </div>
              </Field>
              {devCode && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  Development mode (no email server): your code is <b className="tnum text-sm">{devCode}</b>
                </div>
              )}
              <Button className="w-full" size="lg" busy={busy} type="submit">
                Sign in
              </Button>
              <button type="button" onClick={request} className="w-full text-center text-sm font-medium text-brand-700 hover:underline" disabled={busy}>
                Resend code
              </button>
            </form>
          )}
          {error && <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        </div>
      </div>
    </div>
  );
}
