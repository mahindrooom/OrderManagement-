import { StrictMode, useEffect, useState, Component } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { session, setUnauthorizedHandler, api, pushEndpoint, KEY } from './api.js';
import { Button, Modal, ToastProvider, useAction } from './ui.jsx';
import Login from './Login.jsx';
import VendorApp from './vendor/VendorApp.jsx';
import StaffApp from './staff/StaffApp.jsx';

class ErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center">
        <h1 className="text-lg font-bold">Something went wrong on this screen</h1>
        <p className="max-w-md text-sm text-slate-600">{String(this.state.error.message || this.state.error)}</p>
        <button className="rounded-lg bg-brand-600 px-4 py-2 font-semibold text-white" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}

function Root() {
  const [s, setS] = useState(() => session.get());
  const [leaving, setLeaving] = useState(false);
  const [busy, run] = useAction();
  const signedOut = () => {
    session.clear();
    setS(null);
    setLeaving(false);
  };
  useEffect(() => {
    setUnauthorizedHandler(signedOut);
    // Validate a saved session once (token may have expired or role changed).
    // FR-46 AC3: each app open renews the remembered login.
    if (s?.token)
      api('/auth/me')
        .then((r) => {
          if (session.get()?.user?.id !== r.user.id) return; // signed out or switched user meanwhile
          const next = { ...session.get(), token: r.token, user: r.user };
          session.set(next);
          setS(next);
        })
        .catch(() => {});
    // FR-46 AC4: sign-out or a different login in another tab applies here too.
    const userOf = (v) => (v ? JSON.parse(v)?.user?.id : null);
    const other = (e) => e.key === KEY && userOf(e.oldValue) !== userOf(e.newValue) && location.reload(); // not on a mere renewal
    window.addEventListener('storage', other);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const logout = async () => {
    const endpoint = await Promise.race([pushEndpoint(), new Promise((r) => setTimeout(r, 1000))]); // never let a stuck lookup block signing out
    api('/auth/logout', { method: 'POST', body: { endpoint } }).catch(() => {}); // ends the login on the server too
    signedOut();
  };
  // FR-46 AC5: for a lost phone, so only leave once the server confirms it.
  const logoutAll = async () => {
    const send = () =>
      api('/auth/logout', { method: 'POST', body: { all: true } }).catch((e) => {
        throw e.status ? e : new Error('No connection. No device was signed out: try again.');
      });
    if (await run('all', send, 'Signed out on all devices')) signedOut();
  };
  if (!s?.token) return <Login onLogin={setS} />;
  const App = s.user.role === 'VENDOR' ? VendorApp : StaffApp;
  return (
    <>
      <App user={s.user} onLogout={() => setLeaving(true)} />
      {leaving && (
        <Modal title="Sign out" onClose={() => setLeaving(false)}>
          <p className="mb-4 text-sm text-slate-600">You stop getting alerts on a device once it is signed out. Lost a phone? Sign out on all devices.</p>
          <div className="flex flex-col gap-2">
            <Button onClick={logout}>Sign out on this device</Button>
            <Button variant="secondary" busy={busy === 'all'} onClick={logoutAll}>
              Sign out on all devices
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <ToastProvider>
        <Root />
      </ToastProvider>
    </ErrorBoundary>
  </StrictMode>,
);
