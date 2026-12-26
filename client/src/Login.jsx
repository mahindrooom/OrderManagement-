import { useCallback, useEffect, useRef, useState } from 'react';
import { Mail, KeyRound, ArrowLeft, ExternalLink } from 'lucide-react';
import { api, session } from './api.js';
import { Button, Field, InstallApp, inputCls } from './ui.jsx';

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
            onError(e.message, e.data);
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

/** FR-32 (D-007): an unknown supplier's Google sign-in opens this form; a pending one sees its status. */
function SupplierApplication({ application, cities, formUrl, onDone }) {
  const [f, setF] = useState({ name: '', contact_person: '', phone: '', cities: cities.length === 1 ? [cities[0]] : [], supplies: '', notes: '', vendor_form_submitted: false });
  // FR-34 (D-008): the company's Zoho onboarding form, with the verified Google email filled in.
  const zohoLink = formUrl && `${formUrl}${formUrl.includes('?') ? '&' : '?'}Email=${encodeURIComponent(application.email)}`;
  const zohoButton = (label) => (
    <a href={zohoLink} target="_blank" rel="noreferrer" className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-brand-600 bg-white px-4 text-sm font-semibold text-brand-700 hover:bg-brand-50">
      <ExternalLink className="size-4" /> {label}
    </a>
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  if (application.status === 'PENDING' || sent)
    return (
      <div className="space-y-2 rounded-xl border border-brand-100 bg-brand-50 p-4 text-sm text-brand-900">
        <div className="font-bold">Your application is under approval</div>
        <p>
          {sent ? 'Submitted just now.' : `Submitted ${new Date(application.submitted_at).toLocaleDateString('en-IN')}.`} Pluckk finance is reviewing your vendor onboarding form. Once approved, sign in with the same Google account.
        </p>
        {zohoLink && zohoButton("Haven't submitted the onboarding form? Open it")}
        <button className="font-semibold text-brand-700 underline" onClick={onDone}>
          Back to sign-in
        </button>
      </div>
    );
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/apply', { method: 'POST', body: { apply_token: application.apply_token, form: f } });
      setSent(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <div>
        <div className="font-bold text-slate-900">Apply to supply Pluckk</div>
        <p className="text-xs text-slate-500">{application.email} is not a Pluckk supplier yet. Pluckk finance approves every new vendor.</p>
      </div>
      {application.previous?.status === 'REJECTED' && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          Your last application was not approved: {application.previous.reason}
        </p>
      )}
      {zohoLink && (
        <div className="space-y-2 rounded-xl border border-slate-200 p-3">
          <div className="text-sm font-semibold text-slate-800">Step 1: Fill Pluckk's vendor onboarding form</div>
          <p className="text-xs text-slate-500">KYC, GST/PAN and bank details. It opens in a new tab; Pluckk finance approves it.</p>
          {zohoButton('Open vendor onboarding form')}
          <div className="pt-1 text-sm font-semibold text-slate-800">Step 2: Your details for the procurement app</div>
        </div>
      )}
      <Field label="Business name *">
        <input className={inputCls} required value={f.name} onChange={set('name')} />
      </Field>
      <Field label="Contact person">
        <input className={inputCls} value={f.contact_person} onChange={set('contact_person')} />
      </Field>
      <Field label="Phone (WhatsApp) *">
        <input className={inputCls} type="tel" required value={f.phone} onChange={set('phone')} placeholder="+91…" />
      </Field>
      {cities.length > 1 && (
        <div>
          <div className="mb-1 text-xs font-semibold text-slate-600">City you supply *</div>
          <div className="flex flex-wrap gap-3">
            {cities.map((c) => (
              <label key={c} className="flex items-center gap-1.5 text-sm">
                <input type="radio" name="apply-city" required className="size-4 accent-brand-600" checked={f.cities.includes(c)} onChange={() => setF({ ...f, cities: [c] })} />
                {c}
              </label>
            ))}
          </div>
        </div>
      )}
      <Field label="What do you supply? *" hint="e.g. onion, potato, leafy vegetables; which mandi you buy from">
        <textarea className={inputCls + ' h-20 py-2'} required value={f.supplies} onChange={set('supplies')} />
      </Field>
      <Field label="Anything else">
        <input className={inputCls} value={f.notes} onChange={set('notes')} />
      </Field>
      {zohoLink && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" required className="mt-0.5 size-4 accent-brand-600" checked={f.vendor_form_submitted} onChange={(e) => setF({ ...f, vendor_form_submitted: e.target.checked })} />I have submitted the vendor onboarding form
        </label>
      )}
      <Button className="w-full" size="lg" busy={busy} type="submit">
        Submit application
      </Button>
      {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <button type="button" className="w-full text-center text-sm text-slate-600 hover:underline" onClick={onDone}>
        Cancel
      </button>
    </form>
  );
}

/** FR-39: "New vendor" path: the company onboarding form, then Google sign-in once finance approves. */
function NewVendor({ formUrl, onBack }) {
  return (
    <div className="space-y-3 text-sm">
      <div className="font-bold text-slate-900">Become a Pluckk vendor</div>
      <ol className="list-decimal space-y-2 pl-5 text-slate-700">
        <li>Fill Pluckk's vendor onboarding form (KYC, GST/PAN, bank details).</li>
        <li>Pluckk finance reviews it. Once you are approved you get an email with your vendor ID.</li>
        <li>Come back here, choose <b>Already a supplier</b> and sign in with Google using the same email you gave in the form.</li>
      </ol>
      {formUrl ? (
        <a href={formUrl} target="_blank" rel="noreferrer" className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 font-semibold text-white hover:bg-brand-700">
          <ExternalLink className="size-4" /> Open vendor onboarding form
        </a>
      ) : (
        <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">The onboarding form link is not set up yet. Contact Pluckk sourcing.</p>
      )}
      <button type="button" className="w-full text-center text-sm text-slate-600 hover:underline" onClick={onBack}>
        Back
      </button>
    </div>
  );
}

/** FR-31 (D-006): one-tap demo accounts, no passcode. */
function DemoLogin({ accounts, onLogin }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const enter = async (email) => {
    setBusy(email);
    setError(null);
    try {
      const r = await api('/auth/demo', { method: 'POST', body: { email } });
      session.set(r);
      onLogin(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-3">
      <div className="text-xs font-semibold text-slate-500 uppercase">Demo access</div>
      {accounts.map((a) => (
        <Button key={a.email} className="w-full" size="lg" variant="secondary" busy={busy === a.email} disabled={Boolean(busy)} onClick={() => enter(a.email)} title={a.email}>
          Enter as {ROLE_LABEL[a.role] || a.role}
        </Button>
      ))}
      {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    </div>
  );
}

export default function Login({ onLogin }) {
  const [methods, setMethods] = useState(null);
  const [application, setApplication] = useState(null);
  const [mode, setMode] = useState('existing'); // FR-39: 'existing' supplier/staff or 'new' vendor
  // Stable callback: the Google button re-initialises whenever it changes.
  const onGoogleError = useCallback((message, data) => (data?.application ? setApplication(data.application) : setError(message)), []);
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
          {!application && methods && (
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 text-sm font-semibold">
              {[
                ['existing', 'Already a supplier'],
                ['new', 'New vendor'],
              ].map(([id, label]) => (
                <button key={id} type="button" onClick={() => setMode(id)} className={`rounded-lg px-2 py-2 ${mode === id ? 'bg-white text-brand-800 shadow-sm' : 'text-slate-600'}`}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {!application && mode === 'new' && methods && <NewVendor formUrl={methods.vendor_form_url} onBack={() => setMode('existing')} />}
          {application && <SupplierApplication application={application} cities={methods?.cities || []} formUrl={methods?.vendor_form_url} onDone={() => setApplication(null)} />}
          {!methods && <p className="text-center text-sm text-slate-500">Loading…</p>}
          {!application && mode === 'existing' && methods?.demo_logins?.length > 0 && <DemoLogin accounts={methods.demo_logins} onLogin={onLogin} />}
          {!application && mode === 'existing' && methods?.demo_logins?.length > 0 && methods.google_client_id && <div className="border-t border-slate-200" />}
          {!application && mode === 'existing' && methods?.google_client_id && (
            <div className="space-y-3">
              <GoogleButton clientId={methods.google_client_id} onLogin={onLogin} onError={onGoogleError} />
              <p className="text-center text-xs text-slate-500">Pluckk staff: the Google account your Admin added. Suppliers: the Google account with the email you gave Pluckk.</p>
              <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
                <b>Account not in the list?</b> It is signed out in this browser. Open{' '}
                <a href="https://accounts.google.com" target="_blank" rel="noreferrer" className="font-semibold text-brand-700 underline">
                  accounts.google.com
                </a>
                , tap your profile picture, sign in to that account, then come back and try again.
              </p>
              {IN_APP_BROWSER && (
                <p className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <ExternalLink className="size-4 shrink-0" />
                  <span>Google sign-in does not work inside WhatsApp or other in-app browsers. Open this link in Chrome (Android: ⋮ → Open in Chrome) or Safari (iPhone: Share → Open in Safari).</span>
                </p>
              )}
            </div>
          )}
          {mode === 'existing' && methods && !methods.google_client_id && !methods.email_login && !methods.demo_logins?.length && (
            <p className="text-center text-sm text-red-700">Sign-in is not set up yet. An admin must set GOOGLE_CLIENT_ID.</p>
          )}
          {!application && mode === 'existing' && methods?.email_login && methods.google_client_id && <div className="border-t border-slate-200 pt-4 text-center text-xs font-semibold text-slate-500 uppercase">or use an email code</div>}
          {application || mode !== 'existing' || !methods?.email_login ? null : step === 'email' ? (
            <form onSubmit={request} className="space-y-4">
              <Field label="Email" hint="Pluckk staff: the email your Admin added. Suppliers: the email Pluckk registered for you.">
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
        <div className="mt-4">
          <InstallApp />
        </div>
      </div>
    </div>
  );
}
