import { useState } from 'react';
import { Mail, KeyRound, ArrowLeft } from 'lucide-react';
import { api, session } from './api.js';
import { Button, Field, inputCls } from './ui.jsx';

export default function Login({ onLogin }) {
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
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          {step === 'email' ? (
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
