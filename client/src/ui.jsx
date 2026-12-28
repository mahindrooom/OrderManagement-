import { useEffect, useState, createContext, useContext, useCallback, useRef } from 'react';
import { X, Loader2, BellRing, Wifi, WifiOff, Smartphone, MapPin } from 'lucide-react';
import { api, pushSupport, enablePush, hasPushSubscription, syncPush } from './api.js';

export const cx = (...c) => c.filter(Boolean).join(' ');
export const inr = (n) => (n === null || n === undefined || n === '' ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
export const qty = (n, unit = '') => (n === null || n === undefined ? '—' : `${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 3 })}${unit ? ` ${unit}` : ''}`);
export const pct = (n) => (n === null || n === undefined ? '—' : `${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`);
export const ist = (iso, opts = {}) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true, ...opts }) : '—';
export const istTime = (iso, seconds = false) =>
  iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hour12: true }) : '—';
export const istMs = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${istTime(iso, true)}.${String(d.getUTCMilliseconds()).padStart(3, '0')}`;
};

export function Button({ variant = 'primary', size = 'md', busy, className, children, ...rest }) {
  const v = {
    primary: 'bg-brand-600 text-white hover:bg-brand-700 disabled:bg-slate-300',
    secondary: 'bg-white text-slate-800 border border-slate-300 hover:bg-slate-50 disabled:text-slate-400',
    danger: 'bg-red-600 text-white hover:bg-red-700 disabled:bg-slate-300',
    warning: 'bg-amber-500 text-white hover:bg-amber-600 disabled:bg-slate-300',
    ghost: 'text-slate-700 hover:bg-slate-100',
  }[variant];
  const s = { sm: 'h-8 px-3 text-xs', md: 'h-10 px-4 text-sm', lg: 'h-12 px-5 text-base' }[size];
  return (
    <button className={cx('inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition disabled:cursor-not-allowed', v, s, className)} disabled={busy || rest.disabled} {...rest}>
      {busy && <Loader2 className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

export const Card = ({ className, children }) => <div className={cx('rounded-xl border border-slate-200 bg-white', className)}>{children}</div>;

const TONES = {
  green: 'bg-brand-50 text-brand-800 border-brand-100',
  amber: 'bg-amber-50 text-amber-800 border-amber-200',
  red: 'bg-red-50 text-red-700 border-red-200',
  slate: 'bg-slate-100 text-slate-700 border-slate-200',
  blue: 'bg-sky-50 text-sky-800 border-sky-200',
};
export const Badge = ({ tone = 'slate', className, children }) => (
  <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-semibold', TONES[tone], className)}>{children}</span>
);

export const STATUS = {
  OPEN: ['No cover yet', 'red'],
  PARTIAL: ['Partly covered', 'amber'],
  COVERED: ['Covered', 'green'],
  FULFILLED: ['Fulfilled', 'green'],
  GAP: ['Gap', 'red'],
  PENDING_MASTER: ['Pending master approval', 'slate'],
};
export const StatusBadge = ({ status }) => {
  const [label, tone] = STATUS[status] || [status, 'slate'];
  return <Badge tone={tone}>{label}</Badge>;
};

export function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-semibold text-slate-600">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
    </label>
  );
}
export const inputCls = 'h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-100';

export function Modal({ title, onClose, children, wide }) {
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={cx('max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-white shadow-xl sm:rounded-2xl', wide ? 'sm:max-w-4xl' : 'sm:max-w-lg')} role="dialog" aria-label={title}>
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3">
          <h2 className="text-base font-bold text-slate-900">{title}</h2>
          <button onClick={onClose} className="rounded-lg p-1 text-slate-500 hover:bg-slate-100" aria-label="Close">
            <X className="size-5" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function useCountdown(targetIso, serverTime) {
  const skew = useRef(0);
  useEffect(() => {
    if (serverTime) skew.current = Date.parse(serverTime) - Date.now();
  }, [serverTime]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!targetIso) return null;
  const ms = Date.parse(targetIso) - (now + skew.current);
  if (ms <= 0) return '00:00:00';
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return [h, m, s].map((x) => String(x).padStart(2, '0')).join(':');
}

// ---------------------------------------------------------------- toasts + alert sound
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const dismiss = useCallback((id) => setItems((x) => x.filter((i) => i.id !== id)), []);
  const push = useCallback(
    (t) => {
      // Local id must win: server alerts carry their own `id`, which previously overwrote this
      // one, so the auto-dismiss timer never matched and alerts stayed on screen forever.
      const id = Math.random().toString(36).slice(2);
      setItems((x) => [...x.slice(-3), { ...t, id }]);
      setTimeout(() => dismiss(id), t.severity === 'critical' ? 12000 : 5000);
    },
    [dismiss],
  );
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-2 z-[60] flex flex-col items-center gap-2 px-3">
        {items.map((t) => (
          <div
            key={t.id}
            className={cx(
              'pointer-events-auto w-full max-w-md rounded-xl border px-4 py-3 text-sm shadow-lg',
              t.severity === 'critical' || t.severity === 'error' ? 'border-red-300 bg-red-50 text-red-900' : t.severity === 'warning' ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-brand-100 bg-white text-slate-900',
            )}
            role="status"
            onClick={() => dismiss(t.id)}
          >
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{t.title}</div>
                {t.body && <div className="mt-0.5 text-slate-700">{t.body}</div>}
              </div>
              <button
                type="button"
                className="-m-1 rounded p-1 text-slate-500 hover:bg-black/5"
                aria-label="Dismiss"
                onClick={(e) => {
                  e.stopPropagation();
                  dismiss(t.id);
                }}
              >
                <X className="size-4" />
              </button>
            </div>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function chime(critical) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const tones = critical ? [880, 660, 880] : [660, 880];
    tones.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      o.connect(g);
      g.connect(ctx.destination);
      g.gain.setValueAtTime(0.15, ctx.currentTime + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.18 + 0.16);
      o.start(ctx.currentTime + i * 0.18);
      o.stop(ctx.currentTime + i * 0.18 + 0.17);
    });
    if (critical) navigator.vibrate?.([250, 100, 250]);
  } catch {
    /* audio blocked until first tap — fine */
  }
}

export function ConnectionDot({ connected }) {
  return connected ? (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-brand-700">
      <Wifi className="size-3.5" /> Live
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
      <WifiOff className="size-3.5" /> Reconnecting…
    </span>
  );
}

// FR-35: Chrome fires this once, possibly before React mounts, so catch it at load.
let installEvent = null;
const installListeners = new Set();
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
  installListeners.forEach((fn) => fn());
});
window.addEventListener('appinstalled', () => {
  installEvent = null;
  installListeners.forEach((fn) => fn(true));
});

/** FR-35: "Install the app" banner (home-screen app); hidden when already running as the app. */
export function InstallApp() {
  const [, rerender] = useState(0);
  const [installed, setInstalled] = useState(() => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true);
  const [help, setHelp] = useState(false);
  const [hidden, setHidden] = useState(() => sessionStorage.getItem('pluckk_install_hidden') === '1');
  useEffect(() => {
    const fn = (done) => (done ? setInstalled(true) : rerender((n) => n + 1));
    installListeners.add(fn);
    return () => installListeners.delete(fn);
  }, []);
  if (installed || hidden) return null;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const install = async () => {
    if (!installEvent) return setHelp(true);
    installEvent.prompt();
    const { outcome } = await installEvent.userChoice;
    installEvent = null;
    if (outcome === 'accepted') setInstalled(true);
    else rerender((n) => n + 1);
  };
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 text-sm">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2 text-slate-800">
          <Smartphone className="mt-0.5 size-4 shrink-0 text-brand-700" />
          <span>Install the Pluckk app on your phone: opens from the home screen, full screen.</span>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" onClick={install}>{installEvent ? 'Install app' : 'How to install'}</Button>
          <Button size="sm" variant="secondary" onClick={() => (sessionStorage.setItem('pluckk_install_hidden', '1'), setHidden(true))}>
            Not now
          </Button>
        </div>
      </div>
      {help && (
        <p className="mt-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-700">
          {ios
            ? 'iPhone: open this link in Safari, tap Share (square with arrow) → Add to Home Screen → Add.'
            : 'Android: open this link in Chrome, tap ⋮ (top right) → Install app (or Add to Home screen). If you opened it from WhatsApp, first tap ⋮ → Open in Chrome.'}
        </p>
      )}
    </div>
  );
}

/** Banner asking for lock-screen notification permission; hides itself once enabled. */
export function PushPrompt({ compact }) {
  const toast = useToast();
  const [state, setState] = useState('checking');
  const [busy, setBusy] = useState(false);
  const support = pushSupport();
  useEffect(() => {
    if (!support.ok) return setState('unsupported');
    hasPushSubscription().then((on) => {
      setState(on ? 'on' : 'off');
      if (on) syncPush();
    });
  }, [support.ok]);
  const devices = (n) => `${n} device${n === 1 ? '' : 's'}`;
  const sendTest = async () => {
    try {
      const { sent, failed } = await api('/push/test', { method: 'POST' });
      if (sent) toast({ title: `Test alert sent to ${devices(sent)}`, body: 'Look for "Pluckk alerts are working" in the phone\'s notifications. This message is not the alert.' });
      if (failed) toast({ severity: 'error', title: `The alert was refused for ${devices(failed)}`, body: 'Open the app on each of your devices, then send the test again.' });
    } catch (e) {
      if (e.status === 409) setState('off'); // the server has no registration for this phone: offer "Turn on alerts" again
      toast({ severity: 'error', title: e.message });
    }
  };
  if (state === 'checking') return null;
  if (state === 'on')
    return (
      <div className="text-xs">
        <button className="font-semibold text-brand-700 hover:underline" onClick={sendTest}>
          Send a test alert to this phone
        </button>
        {/android/i.test(navigator.userAgent) && (
          <details className="mt-2 text-slate-600">
            <summary className="cursor-pointer">Alerts only come when the app is open?</summary>
            <p className="mt-1">Your phone is pausing the app. In the phone's Settings, use the search box:</p>
            <ol className="mt-1 list-decimal space-y-1 pl-5">
              <li>Search "battery": for Chrome and Pluckk, choose "Allow background activity" or "Don't optimize".</li>
              <li>Search "auto launch": if it is there, turn it on for Chrome and Pluckk.</li>
              <li>Turn off power saving mode and restart the phone.</li>
              <li>Open Pluckk, send a test alert and close the app at once. Still nothing? Tell Pluckk, so they can call you.</li>
            </ol>
          </details>
        )}
      </div>
    );
  if (state === 'unsupported')
    return compact ? null : <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{support.reason}</div>;
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-brand-100 bg-brand-50 p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-2 text-sm text-brand-800">
        <BellRing className="mt-0.5 size-4 shrink-0" />
        <span>Turn on alerts so you hear about shortfalls and Round 2 even when the app is closed.</span>
      </div>
      <Button
        size="sm"
        busy={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await enablePush();
            setState('on');
            await sendTest();
          } catch (e) {
            toast({ severity: 'error', title: 'Could not turn on alerts', body: e.message });
          } finally {
            setBusy(false);
          }
        }}
      >
        Turn on alerts
      </Button>
    </div>
  );
}

export function Empty({ icon: Icon, title, children }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
      {Icon && <Icon className="mb-3 size-8 text-slate-400" />}
      <div className="font-semibold text-slate-800">{title}</div>
      {children && <div className="mt-1 max-w-md text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const run = useCallback(
    async (key, fn, success) => {
      setBusy(key);
      try {
        const r = await fn();
        if (success) toast({ title: typeof success === 'function' ? success(r) : success });
        return r;
      } catch (e) {
        toast({ severity: 'error', title: e.message });
        return undefined;
      } finally {
        setBusy(null);
      }
    },
    [toast],
  );
  return [busy, run];
}

/** FR-37: switch between the cities this user works in, and pick them (asked on first use). */
export function CityBar({ board, onCity, canPick, single, hint = 'You can change this any time.' }) {
  const [busy, run] = useAction();
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState(null);
  if (!board?.my_cities) return null;
  const open = board.needs_cities || editing;
  const chosen = picked || (board.needs_cities ? [] : board.my_cities.map((c) => c.name));
  const toggle = (c) => setPicked(single ? [c] : chosen.includes(c) ? chosen.filter((x) => x !== c) : [...chosen, c]); // FR-38: suppliers pick one
  const save = async () => {
    // Reload so the board and live connection pick up the new city (alerts are routed per connection at send time).
    if (await run('cities', () => api('/me/cities', { method: 'PUT', body: { cities: chosen } }), 'Cities saved')) location.reload();
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <MapPin className="size-4 text-slate-500" />
        {board.my_cities.map((c) => (
          <button
            key={c.name}
            onClick={() => onCity(c.name)}
            className={cx('rounded-full border px-3 py-1 text-xs font-semibold', c.name === board.city ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50')}
          >
            {c.name}
            {c.indent ? ' · live' : ''}
          </button>
        ))}
        {canPick && (
          <button onClick={() => setEditing(true)} className="text-xs font-semibold text-brand-700 underline">
            {single ? 'My city' : 'My cities'}
          </button>
        )}
      </div>
      {canPick && open && (
        <Modal title={single ? (hint === CityBar.STAFF_HINT ? 'Which city do you work in?' : 'Which city do you supply?') : 'Which cities do you work in?'} onClose={() => (board.needs_cities ? null : setEditing(false))}>
          <div className="space-y-3 text-sm">
            <p className="text-slate-600">You will see indents, alerts and orders only for {single ? 'this city' : 'these cities'}. {hint}</p>
            {board.all_cities.map((c) => (
              <label key={c} className="flex items-center gap-2 font-semibold">
                <input type={single ? 'radio' : 'checkbox'} name="my-cities" className="size-4 accent-brand-600" checked={chosen.includes(c)} onChange={() => toggle(c)} /> {c}
              </label>
            ))}
            <Button className="w-full" busy={busy === 'cities'} disabled={!chosen.length} onClick={save}>
              Save cities
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
CityBar.STAFF_HINT = 'After this only an Admin can change it.'; // FR-40 AC1

/** FR-46 AC1: each screen (tab) is a history entry, so the phone's Back button returns to the previous screen.
 *  Entries carry the user id, so another login never inherits the previous user's screen. */
export function useHistoryTab(home, user) {
  const [tab, setTabState] = useState(() => (history.state?.user === user && history.state.tab) || home);
  const current = useRef(tab);
  current.current = tab;
  useEffect(() => {
    if (history.state?.user !== user) history.replaceState({ tab: home, user }, '');
    const back = (e) => setTabState((e.state?.user === user && e.state.tab) || home);
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, [home, user]);
  const setTab = useCallback((next) => {
    if (next === current.current) return;
    history.pushState({ tab: next, user }, '');
    setTabState(next);
  }, [user]);
  return [tab, setTab];
}
