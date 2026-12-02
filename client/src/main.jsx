import { StrictMode, useEffect, useState, Component } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { session, setUnauthorizedHandler, api } from './api.js';
import { ToastProvider } from './ui.jsx';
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
  useEffect(() => {
    setUnauthorizedHandler(() => {
      session.clear();
      setS(null);
    });
    // Validate a saved session once (token may have expired or role changed).
    if (s?.token)
      api('/auth/me')
        .then((r) => setS((cur) => (cur ? { ...cur, user: r.user } : cur)))
        .catch(() => {});
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const logout = () => {
    session.clear();
    setS(null);
  };
  if (!s?.token) return <Login onLogin={setS} />;
  return s.user.role === 'VENDOR' ? <VendorApp user={s.user} onLogout={logout} /> : <StaffApp user={s.user} onLogout={logout} />;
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
