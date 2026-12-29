import { useState, useRef } from 'react';
import { LayoutDashboard, Zap, Users, Boxes, History, ScrollText, Settings, LogOut, Bell, UserCog, IndianRupee } from 'lucide-react';
import { useLiveBoard } from '../api.js';
import { Badge, CityBar, ConnectionDot, InstallApp, PushPrompt, chime, cx, useHistoryTab, useToast, istTime } from '../ui.jsx';
import LiveIndent from './LiveIndent.jsx';
import Round2 from './Round2.jsx';
import Prices from './Prices.jsx';
import { Vendors, SkuMaster } from './Directory.jsx';
import { IndentHistory, AuditLog, SettingsPanel, Team } from './Records.jsx';

export default function StaffApp({ user, onLogout }) {
  const toast = useToast();
  const isAdmin = user.role === 'ADMIN';
  const [tab, setTab] = useHistoryTab('live', user.id); // FR-46
  const [alerts, setAlerts] = useState([]);
  const [unread, setUnread] = useState(0);
  const [city, setCity] = useState(null); // FR-37
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const { board, connected } = useLiveBoard('/staff/board', (a) => {
    toast(a);
    chime(a.severity === 'critical');
    setAlerts((x) => [a, ...x].slice(0, 50));
    if (a.severity === 'critical' || a.severity === 'warning') setUnread((n) => n + 1);
  }, city);

  const r2Pending = (board?.items || []).reduce((n, i) => n + i.round2.applications.filter((a) => a.status === 'PENDING').length, 0);
  const gaps = (board?.items || []).filter((i) => i.phase === 'AWARDED' && i.remaining_qty > 0).length;

  const tabs = [
    { id: 'live', label: 'Live indent', icon: LayoutDashboard },
    { id: 'r2', label: 'Gaps & Round 2', icon: Zap, badge: r2Pending || gaps || null, tone: r2Pending ? 'amber' : 'red' },
    { id: 'prices', label: 'Daily prices', icon: IndianRupee }, // FR-52
    { id: 'vendors', label: 'Suppliers', icon: Users },
    { id: 'skus', label: 'SKU master', icon: Boxes },
    { id: 'history', label: 'Indent history', icon: History },
    { id: 'audit', label: 'Audit log', icon: ScrollText },
    ...(isAdmin ? [{ id: 'team', label: 'Sourcing team', icon: UserCog }] : []), // FR-43
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="min-h-dvh lg:flex">
      <aside className="border-b border-slate-200 bg-white lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-60 lg:shrink-0 lg:flex-col lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between gap-2 px-4 py-3 lg:px-5 lg:py-5">
          <div className="flex min-w-0 items-center gap-2">
            <img src="/icon.svg" className="size-9 rounded-xl" alt="" />
            <div className="min-w-0">
              <div className="text-xs font-semibold tracking-wide text-brand-700 uppercase">{isAdmin ? 'Admin' : 'Sourcing'}</div>
              <div className="truncate text-sm font-bold">{user.email}</div>
            </div>
          </div>
          <button onClick={onLogout} className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="Sign out">
            <LogOut className="size-5" />
          </button>
        </div>
        <nav className="grid grid-cols-4 gap-1 px-2 pb-2 sm:grid-cols-8 lg:flex lg:flex-1 lg:flex-col lg:space-y-1 lg:px-3">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setTab(t.id);
                if (t.id === 'live') setUnread(0);
              }}
              className={cx(
                'flex flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-semibold lg:flex-row lg:gap-3 lg:px-3 lg:py-2.5 lg:text-sm',
                tab === t.id ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-100',
              )}
            >
              <t.icon className="size-4 shrink-0" />
              <span className="text-center lg:flex-1 lg:text-left">{t.label}</span>
              {t.badge ? <Badge tone={tab === t.id ? 'slate' : t.tone}>{t.badge}</Badge> : null}
            </button>
          ))}
        </nav>
        <div className="hidden border-t border-slate-200 p-3 lg:block">
          <button onClick={onLogout} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-100">
            <LogOut className="size-4" /> Sign out
          </button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 space-y-4 p-4 lg:p-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ConnectionDot connected={connected} />
          {alerts.length > 0 && (
            <button
              onClick={() => {
                setTab('live');
                setUnread(0);
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700"
            >
              <Bell className="size-3.5" /> {alerts[0].title} · {istTime(alerts[0].at)}
              {unread > 0 && <Badge tone="red">{unread} new</Badge>}
            </button>
          )}
        </div>
        <CityBar board={board} onCity={setCity} canPick={!isAdmin && board?.needs_cities} single hint={CityBar.STAFF_HINT} />
        <PushPrompt compact />
        <InstallApp />
        {tab === 'live' && <LiveIndent board={board} alerts={alerts} goR2={() => setTab('r2')} />}
        {tab === 'r2' && <Round2 board={board} />}
        {tab === 'prices' && board?.city && <Prices key={board.city} city={board.city} />}
        {tab === 'vendors' && <Vendors isAdmin={isAdmin} />}
        {tab === 'skus' && <SkuMaster isAdmin={isAdmin} />}
        {tab === 'history' && <IndentHistory />}
        {tab === 'audit' && <AuditLog />}
        {tab === 'settings' && <SettingsPanel isAdmin={isAdmin} />}
        {isAdmin && tab === 'team' && <Team />}
      </main>
    </div>
  );
}
