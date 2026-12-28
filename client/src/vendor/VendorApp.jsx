import { useEffect, useMemo, useState } from 'react';
import { Gavel, Package, History, BookOpen, LogOut, Clock, Lock, Zap, MapPin, Search, CheckCircle2, AlertTriangle } from 'lucide-react';
import { api, useLiveBoard } from '../api.js';
import { Badge, Button, Card, CityBar, ConnectionDot, Empty, Field, InstallApp, Modal, PushPrompt, chime, cx, inputCls, inr, ist, istTime, qty, useAction, useCountdown, useHistoryTab, useToast } from '../ui.jsx';

const TABS = [
  { id: 'bid', label: 'Live bidding', icon: Gavel },
  { id: 'orders', label: 'My orders', icon: Package },
  { id: 'history', label: 'Order history', icon: History },
  { id: 'catalog', label: 'My catalogue', icon: BookOpen },
];

export default function VendorApp({ user, onLogout }) {
  const toast = useToast();
  const [tab, setTab] = useHistoryTab('bid', user.id); // FR-46
  const [city, setCity] = useState(null); // FR-37
  const { board, connected, error } = useLiveBoard('/vendor/board', (a) => {
    toast(a);
    chime(a.severity === 'critical' || a.severity === 'warning');
  }, city);

  const myOrders = useMemo(() => (board?.items || []).flatMap((i) => i.my_awards.map((a) => ({ ...a, item: i }))), [board]);
  const counts = { bid: board?.items.filter((i) => i.in_catalogue).length ?? 0, orders: myOrders.filter((o) => o.net_qty > 0).length };

  return (
    <div className="min-h-dvh md:flex">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        <Brand name={board?.vendor?.name || user.name} />
        <nav className="flex-1 space-y-1 px-3">
          {TABS.map((t) => (
            <NavBtn key={t.id} t={t} active={tab === t.id} count={counts[t.id]} onClick={() => setTab(t.id)} />
          ))}
        </nav>
        <div className="border-t border-slate-200 p-3">
          <Button variant="ghost" className="w-full justify-start" onClick={onLogout}>
            <LogOut className="size-4" /> Sign out
          </Button>
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        {/* Mobile header + row-wise menu (no horizontal scrolling) */}
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white md:hidden">
          <div className="flex items-center justify-between px-4 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <img src="/icon.svg" className="size-8 rounded-lg" alt="" />
              <div className="min-w-0">
                <div className="truncate text-sm font-bold text-slate-900">{board?.vendor?.name || user.name}</div>
                <ConnectionDot connected={connected} />
              </div>
            </div>
            <button onClick={onLogout} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100">
              <LogOut className="size-4" /> Sign out
            </button>
          </div>
          <nav className="grid grid-cols-4 gap-1 px-2 pb-2">
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={cx('flex flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-semibold leading-tight', tab === t.id ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-100')}
              >
                <t.icon className="size-4" />
                <span className="text-center">{t.label}</span>
                {counts[t.id] > 0 && <span className={cx('rounded-full px-1.5 text-[10px]', tab === t.id ? 'bg-white/25' : 'bg-brand-50 text-brand-700')}>{counts[t.id]}</span>}
              </button>
            ))}
          </nav>
        </header>

        <main className="mx-auto max-w-3xl space-y-4 p-4 md:p-8">
          <div className="hidden items-center justify-end md:flex">
            <ConnectionDot connected={connected} />
          </div>
          <CityBar board={board} onCity={setCity} canPick={board?.needs_cities} single hint="After this only Pluckk can change it." />
          <PushPrompt />
          <InstallApp />
          {error && !board && <Card className="p-4 text-sm text-red-700">{error}</Card>}
          {!board ? (
            <div className="py-20 text-center text-sm text-slate-500">Loading…</div>
          ) : tab === 'bid' ? (
            <Bidding board={board} goCatalog={() => setTab('catalog')} />
          ) : tab === 'orders' ? (
            <Orders board={board} orders={myOrders} />
          ) : tab === 'history' ? (
            <OrderHistory />
          ) : (
            <Catalogue board={board} />
          )}
        </main>
      </div>
    </div>
  );
}

const Brand = ({ name }) => (
  <div className="flex items-center gap-2 px-5 py-5">
    <img src="/icon.svg" className="size-9 rounded-xl" alt="" />
    <div className="min-w-0">
      <div className="text-xs font-semibold tracking-wide text-brand-700 uppercase">Pluckk supplier</div>
      <div className="truncate text-sm font-bold text-slate-900">{name}</div>
    </div>
  </div>
);

const NavBtn = ({ t, active, count, onClick }) => (
  <button onClick={onClick} className={cx('flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold', active ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-100')}>
    <t.icon className="size-4" />
    <span className="flex-1 text-left">{t.label}</span>
    {count > 0 && <span className={cx('rounded-full px-2 text-xs', active ? 'bg-white/25' : 'bg-brand-50 text-brand-700')}>{count}</span>}
  </button>
);

// ---------------------------------------------------------------- Live bidding
function WindowBanner({ board }) {
  const w = board.indent.window;
  const mineOpen = board.items.filter((i) => !i.locked_at && (i.in_catalogue || i.my_quote));
  const next = mineOpen.map((i) => i.closes_at).sort()[0] || null;
  const left = useCountdown(next, board.server_time);
  if (next)
    return (
      <Card className="border-brand-100 bg-brand-50 p-4">
        <div className="flex items-start gap-3">
          <Clock className="mt-0.5 size-5 shrink-0 text-brand-700" />
          <div className="flex-1">
            <div className="font-bold text-brand-800">
              {board.indent.city} bidding open · next cut-off {istTime(next)}
            </div>
            <div className="text-sm text-brand-800/80">Each item shows its own cut-off. Change your quote any number of times before it. Lowest rate wins; ties go to the better-rated supplier.</div>
          </div>
          <div className="text-right">
            <div className="text-xs text-brand-700">closes in</div>
            <div className="tnum text-lg font-bold text-brand-800">{left}</div>
          </div>
        </div>
      </Card>
    );
  return (
    <Card className="border-slate-300 bg-slate-50 p-4">
      <div className="flex items-start gap-3">
        <Lock className="mt-0.5 size-5 shrink-0 text-slate-700" />
        <div>
          <div className="font-bold text-slate-900">Bidding closed{w.locked_at ? ` at ${istTime(w.locked_at)}` : ''} · orders awarded</div>
          <div className="text-sm text-slate-600">
            See <b>My orders</b> for what you won. Items still short are listed below under Round 2 — first to apply is reviewed first.
          </div>
        </div>
      </div>
    </Card>
  );
}

function Bidding({ board, goCatalog }) {
  if (!board.indent) return <Empty icon={Gavel} title="No indent yet">Tonight’s indent has not been released. You’ll get an alert when it is.</Empty>;
  const items = board.items.filter((i) => i.in_catalogue || i.my_quote);
  const open = items.filter((i) => !i.locked_at);
  const closed = items.filter((i) => i.locked_at);
  const r2 = closed.filter((i) => i.round2.status === 'ACTIVE' && i.remaining_qty > 0);
  return (
    <div className="space-y-4">
      <WindowBanner board={board} />
      {items.length === 0 && (
        <Empty icon={BookOpen} title="Nothing from your catalogue in tonight’s indent">
          Pluckk only shows you items you supply.{' '}
          <button className="font-semibold text-brand-700 underline" onClick={goCatalog}>
            Update your catalogue
          </button>
        </Empty>
      )}
      {r2.length > 0 && (
        <>
          <SectionTitle icon={Zap} title={`Round 2 · ${r2.length} item${r2.length === 1 ? '' : 's'} short`} />
          {r2.map((i) => (
            <Round2Card key={i.sku_code} item={i} board={board} />
          ))}
        </>
      )}
      {open.length > 0 && (
        <>
          {closed.length > 0 && <SectionTitle icon={Clock} title={`Still open · ${open.length}`} />}
          {[...open]
            .sort((a, b) => a.closes_at.localeCompare(b.closes_at))
            .map((i) => (
              <QuoteCard key={i.sku_code} item={i} board={board} />
            ))}
        </>
      )}
      {closed.length > 0 && (
        <>
          <SectionTitle icon={Gavel} title="Results" />
          {r2.length === 0 && open.length === 0 && <p className="text-sm text-slate-500">No open shortfalls right now. You’ll be alerted if one appears.</p>}
          {closed.map((i) => (
            <ResultRow key={i.sku_code} item={i} />
          ))}
        </>
      )}
    </div>
  );
}

const SectionTitle = ({ icon: Icon, title }) => (
  <h2 className="flex items-center gap-2 pt-2 text-sm font-bold tracking-wide text-slate-700 uppercase">
    <Icon className="size-4" /> {title}
  </h2>
);

function ItemHead({ item, right }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="font-bold text-slate-900">{item.item_name}</div>
        <div className="text-xs text-slate-500">
          {item.sku_code} · {item.category}
        </div>
        {item.mandi_spec && <div className="mt-1 text-xs text-slate-600">Spec: {item.mandi_spec}</div>}
      </div>
      {right}
    </div>
  );
}

function QuoteCard({ item, board }) {
  const [busy, run] = useAction();
  const mine = item.my_quote?.status === 'ACTIVE' ? item.my_quote : null;
  const [rate, setRate] = useState(mine?.rate ?? '');
  const [q, setQ] = useState(mine?.qty ?? '');
  const [withdraw, setWithdraw] = useState(false);
  useEffect(() => {
    setRate(mine?.rate ?? '');
    setQ(mine?.qty ?? '');
  }, [mine?.rate, mine?.qty]);
  const dirty = !mine || Number(rate) !== mine.rate || Number(q) !== mine.qty;
  const cap = board.rate_cap_pct;
  const hasT = item.target_rate !== null && item.target_rate !== undefined;
  const above = hasT && Number(rate) > item.target_rate;

  return (
    <Card className="p-4">
      <ItemHead item={item} />
      <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <div className="rounded-lg bg-slate-50 p-2">
          <div className="text-xs text-slate-500">Pluckk target</div>
          <div className="tnum font-bold">{hasT ? `${inr(item.target_rate)}/${item.unit}` : 'Quote your best rate'}</div>
        </div>
        <div className="rounded-lg bg-slate-50 p-2">
          <div className="text-xs text-slate-500">Requirement</div>
          <div className="tnum font-bold">{qty(item.required_qty, item.unit)}</div>
        </div>
      </div>
      <p className="mt-2 flex items-center gap-1 text-xs font-semibold text-brand-700">
        <Clock className="size-3.5" /> Bidding closes {istTime(item.closes_at)} · deliver by {item.arrival_cutoff_ist}
      </p>
      {mine && (
        <p className="mt-3 text-sm text-slate-600">
          Your quote {inr(mine.rate)} × {qty(mine.qty, item.unit)}. Lowest rates win at cut-off; you’ll be told your order then.
        </p>
      )}
      <form
        className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          run('save', () => api('/vendor/quotes', { method: 'POST', body: { indent_id: board.indent.id, sku_code: item.sku_code, rate, qty: q } }), mine ? 'Quote updated' : 'Quote submitted');
        }}
      >
        <Field label={`Your rate (₹/${item.unit})`}>
          <input className={inputCls} type="number" inputMode="decimal" step="0.01" min="0.01" required value={rate} onChange={(e) => setRate(e.target.value)} />
        </Field>
        <Field label={`Quantity (${item.unit})`}>
          <input className={inputCls} type="number" inputMode="decimal" step="0.001" min="0.001" max={item.required_qty} required value={q} onChange={(e) => setQ(e.target.value)} />
        </Field>
        <div className="col-span-2 flex items-end gap-2 sm:col-span-1">
          <Button className="h-11 flex-1" type="submit" busy={busy === 'save'} disabled={!dirty}>
            {mine ? 'Update' : 'Submit quote'}
          </Button>
        </div>
      </form>
      {above && rate !== '' && (
        <p className="mt-2 flex items-center gap-1 text-xs text-amber-700">
          <AlertTriangle className="size-3.5" /> Above Pluckk’s target rate{cap !== null && cap !== undefined && hasT ? ` (max allowed ${inr(Math.round(item.target_rate * (1 + cap / 100) * 100) / 100)})` : ''}.
        </p>
      )}
      {mine && (
        <button className="mt-3 text-sm font-semibold text-red-700 hover:underline" onClick={() => setWithdraw(true)}>
          Can’t supply? Withdraw quote
        </button>
      )}
      {item.my_quote?.status === 'WITHDRAWN' && <p className="mt-2 text-xs text-slate-500">You withdrew your quote ({item.my_quote.withdrawn_reason}). Submit again to re-join.</p>}
      {withdraw && (
        <ReasonModal
          title={`Withdraw quote: ${item.item_name}`}
          reasons={board.release_reasons}
          note="Pluckk sourcing is alerted and the quantity is re-offered to other suppliers. Tip: to supply less instead of nothing, just lower the quantity above."
          onClose={() => setWithdraw(false)}
          onSubmit={(reason) => api('/vendor/quotes/withdraw', { method: 'POST', body: { indent_id: board.indent.id, sku_code: item.sku_code, reason } })}
          success="Quote withdrawn"
        />
      )}
    </Card>
  );
}

function ResultRow({ item }) {
  const won = item.my_awards.reduce((n, a) => n + a.net_qty, 0);
  const r = item.my_quote?.result;
  return (
    <Card className="flex items-center justify-between gap-3 p-3">
      <div className="min-w-0">
        <div className="truncate text-sm font-semibold">{item.item_name}</div>
        <div className="text-xs text-slate-500">{item.my_quote ? `Your quote ${inr(item.my_quote.rate)} × ${qty(item.my_quote.qty, item.unit)}` : 'You did not quote'}</div>
      </div>
      {won > 0 ? <Badge tone="green">Won {qty(won, item.unit)}</Badge> : r === 'WITHDRAWN' ? <Badge>Withdrawn</Badge> : item.my_quote ? <Badge tone="slate">Not awarded</Badge> : null}
    </Card>
  );
}

function Round2Card({ item, board }) {
  const [busy, run] = useAction();
  const pending = item.round2.my_applications.find((a) => a.status === 'PENDING');
  const last = item.round2.my_applications.at(-1);
  const [q, setQ] = useState(item.remaining_qty);
  const [rate, setRate] = useState(item.target_rate ?? '');
  return (
    <Card className="border-amber-300 p-4">
      <ItemHead item={item} right={<Badge tone="amber">Need {qty(item.remaining_qty, item.unit)}</Badge>} />
      <p className="mt-2 text-sm text-slate-600">
        {item.target_rate != null ? `Target ${inr(item.target_rate)}/${item.unit}. ` : ''}Deliver by {item.arrival_cutoff_ist}. Applications are reviewed strictly in order of arrival.
      </p>
      {pending ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-amber-50 p-3 text-sm">
          <span>
            Applied {qty(pending.qty, item.unit)} @ {inr(pending.rate)} at {istTime(pending.received_at, true)} · <b>#{pending.position} in queue</b>
          </span>
          <Button size="sm" variant="secondary" busy={busy === 'w'} onClick={() => run('w', () => api('/vendor/round2/withdraw', { method: 'POST', body: { application_id: pending.id } }), 'Application withdrawn')}>
            Withdraw
          </Button>
        </div>
      ) : (
        <form
          className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            run('apply', () => api('/vendor/round2/apply', { method: 'POST', body: { indent_id: board.indent.id, sku_code: item.sku_code, qty: q, rate } }), (r) => `Applied · #${r.position} in queue`);
          }}
        >
          <Field label={`Quantity (${item.unit})`}>
            <input className={inputCls} type="number" inputMode="decimal" step="0.001" min="0.001" max={item.remaining_qty} required value={q} onChange={(e) => setQ(e.target.value)} />
          </Field>
          <Field label={`Rate (₹/${item.unit})`}>
            <input className={inputCls} type="number" inputMode="decimal" step="0.01" min="0.01" required value={rate} onChange={(e) => setRate(e.target.value)} />
          </Field>
          <div className="col-span-2 flex items-end sm:col-span-1">
            <Button className="h-11 w-full" variant="warning" busy={busy === 'apply'} type="submit">
              <Zap className="size-4" /> Apply now
            </Button>
          </div>
        </form>
      )}
      {last && last.status !== 'PENDING' && (
        <p className="mt-2 text-xs text-slate-600">
          Your last application: {last.status.toLowerCase().replace('_', ' ')}
          {last.note ? ` — ${last.note}` : ''}
        </p>
      )}
      {board.rate_cap_pct != null && item.target_rate != null && <p className="mt-1 text-xs text-slate-500">Max allowed rate: {inr(Math.round(item.target_rate * (1 + board.rate_cap_pct / 100) * 100) / 100)}</p>}
    </Card>
  );
}

function ReasonModal({ title, reasons, note, onClose, onSubmit, success, maxQty, unit }) {
  const [busy, run] = useAction();
  const [reason, setReason] = useState(reasons?.[0] || '');
  const [other, setOther] = useState('');
  const [q, setQ] = useState(maxQty ?? '');
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await run('go', () => onSubmit(reason === 'Other' ? other || 'Other' : reason, q), success);
          if (r) onClose();
        }}
      >
        {maxQty !== undefined && (
          <Field label={`Quantity you cannot supply (${unit})`} hint={`Up to ${qty(maxQty, unit)}. Enter less to keep part of the order.`}>
            <input className={inputCls} type="number" inputMode="decimal" step="0.001" min="0.001" max={maxQty} required value={q} onChange={(e) => setQ(e.target.value)} />
          </Field>
        )}
        <Field label="Reason">
          <select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)}>
            {reasons.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </Field>
        {reason === 'Other' && (
          <Field label="Details">
            <input className={inputCls} required value={other} onChange={(e) => setOther(e.target.value)} maxLength={200} />
          </Field>
        )}
        {note && <p className="text-sm text-slate-600">{note}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" busy={busy === 'go'}>
            Confirm
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- My orders
function Orders({ board, orders }) {
  const [release, setRelease] = useState(null);
  if (!board.indent || !orders.length)
    return (
      <Empty icon={Package} title="No confirmed orders yet">
        Orders are awarded at each item’s cut-off. Check Round 2 on the Live bidding tab for open shortfalls.
      </Empty>
    );
  const total = orders.reduce((n, o) => n + o.net_qty * o.rate, 0);
  return (
    <div className="space-y-3">
      <Card className="flex items-start gap-3 p-4">
        <MapPin className="mt-0.5 size-5 shrink-0 text-brand-700" />
        <div className="text-sm">
          <div className="font-bold text-slate-900">Deliver to {board.indent.delivery.hub}</div>
          <div className="text-slate-600">
            {board.indent.city} · Indent {board.indent.number} · arrival time is shown on each order
          </div>
        </div>
      </Card>
      {orders.map((o) => (
        <Card key={o.id} className="p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-bold">{o.item.item_name}</div>
              <div className="text-xs text-slate-500">
                {o.source === 'ROUND2' ? 'Round 2' : 'Awarded at cut-off'} · {ist(o.awarded_at)}
              </div>
              <div className="text-xs font-semibold text-brand-700">
                Arrive by {o.item.arrival_cutoff_ist} ({ist(o.item.arrival_cutoff_at)})
              </div>
            </div>
            {o.net_qty > 0 ? (
              <Badge tone="green">
                <CheckCircle2 className="size-3.5" /> Confirmed
              </Badge>
            ) : (
              <Badge>Released</Badge>
            )}
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 text-sm">
            <Stat label="Quantity" value={qty(o.net_qty, o.item.unit)} />
            <Stat label="Rate" value={`${inr(o.rate)}/${o.item.unit}`} />
            <Stat label="Amount" value={inr(Math.round(o.net_qty * o.rate))} />
          </div>
          {o.released_qty > 0 && (
            <p className="mt-2 text-xs text-slate-600">
              You released {qty(o.released_qty, o.item.unit)} of {qty(o.qty, o.item.unit)} ({o.releases.map((r) => r.reason).join('; ')}).
            </p>
          )}
          {o.net_qty > 0 && (
            <button className="mt-3 text-sm font-semibold text-red-700 hover:underline" onClick={() => setRelease(o)}>
              Short on stock? Report shortfall
            </button>
          )}
        </Card>
      ))}
      <p className="text-right text-sm text-slate-600">
        Total confirmed value <b className="tnum text-slate-900">{inr(Math.round(total))}</b>
      </p>
      {release && (
        <ReasonModal
          title={`Report shortfall: ${release.item.item_name}`}
          reasons={board.release_reasons}
          maxQty={release.net_qty}
          unit={release.item.unit}
          note="Pluckk is alerted immediately and the quantity is offered to other suppliers. Releases are recorded on your supplier record."
          onClose={() => setRelease(null)}
          onSubmit={(reason, q) => api('/vendor/release', { method: 'POST', body: { award_id: release.id, qty: q, reason } })}
          success="Shortfall reported to Pluckk"
        />
      )}
    </div>
  );
}

const Stat = ({ label, value }) => (
  <div className="rounded-lg bg-slate-50 p-2">
    <div className="text-xs text-slate-500">{label}</div>
    <div className="tnum font-bold text-slate-900">{value}</div>
  </div>
);

// ---------------------------------------------------------------- Order history (real data)
function OrderHistory() {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    api('/vendor/history').then((r) => setRows(r.orders), () => setRows([]));
  }, []);
  if (!rows) return <div className="py-10 text-center text-sm text-slate-500">Loading…</div>;
  if (!rows.length) return <Empty icon={History} title="No past orders yet" />;
  const byIndent = rows.reduce((m, r) => (m[r.indent_number] ||= []).push(r) && m, {});
  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-500">Committed quantity = awarded minus what you released. Delivery receipt (GRN) and payment status are not tracked in this version.</p>
      {Object.entries(byIndent).map(([num, list]) => (
        <Card key={num} className="overflow-hidden">
          <div className="flex items-center justify-between bg-slate-50 px-4 py-2 text-sm">
            <b>{num}</b>
            <span className="text-slate-600">{list[0].business_date}</span>
          </div>
          <div className="divide-y divide-slate-100">
            {list.map((r, i) => (
              <div key={i} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{r.item_name}</div>
                  <div className="text-xs text-slate-500">
                    {r.source === 'ROUND2' ? 'Round 2' : 'Cut-off award'}
                    {r.released_qty > 0 && ` · released ${qty(r.released_qty, r.unit)}`}
                  </div>
                </div>
                <div className="tnum text-right">
                  <div className="font-semibold">
                    {qty(r.committed_qty, r.unit)} @ {inr(r.rate)}
                  </div>
                  <div className="text-xs text-slate-500">{inr(r.amount)}</div>
                </div>
              </div>
            ))}
          </div>
        </Card>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Catalogue
/** FR-26 AC4: the saved products (untick to remove) and the ones to add (tick to add) are separate sections. */
export function CatalogueEditor({ selected, onSave, saving, mineLabel = 'My catalogue' }) {
  const [skus, setSkus] = useState(null);
  const [sel, setSel] = useState(() => new Set(selected));
  const [q, setQ] = useState('');
  const [section, setSection] = useState(selected.length ? 'mine' : 'add');
  useEffect(() => {
    api('/sku-master').then((r) => setSkus(r.filter((s) => s.active !== false)), () => setSkus([]));
  }, []);
  useEffect(() => setSel(new Set(selected)), [selected.join()]); // by content: every live update brings a new list, and must not wipe unsaved ticks
  if (!skus) return <div className="py-6 text-center text-sm text-slate-500">Loading products…</div>;
  if (!skus.length) return <p className="py-6 text-center text-sm text-red-700">The products did not load. Check your connection and open the app again.</p>;
  // FR-26: one option per name + unit (D-001); ticking it selects every SKU code in that group.
  const groups = [...skus.reduce((m, s) => {
    const g = m.get(s.group_key) || { key: s.group_key, item_name: s.item_name, unit: s.unit, codes: [] };
    g.codes.push(s.sku_code);
    return m.set(s.group_key, g);
  }, new Map()).values()].sort((a, b) => a.item_name.localeCompare(b.item_name));
  const isOn = (g) => g.codes.some((c) => sel.has(c));
  const saved = new Set(selected);
  const isMine = (g) => g.codes.some((c) => saved.has(c));
  const mine = groups.filter(isMine);
  const rest = groups.filter((g) => !isMine(g));
  const list = section === 'mine' ? mine : rest;
  const needle = q.trim().toLowerCase();
  const matches = list.filter((g) => !needle || `${g.item_name} ${g.unit} ${g.codes.join(' ')}`.toLowerCase().includes(needle));
  const LIMIT = 60;
  const shown = section === 'mine' ? matches : needle ? matches.slice(0, 200) : [...matches.filter(isOn), ...matches.filter((g) => !isOn(g)).slice(0, LIMIT)];
  const toggle = (g) =>
    setSel((x) => {
      const n = new Set(x);
      const on = g.codes.some((c) => n.has(c));
      g.codes.forEach((c) => (on ? n.delete(c) : n.add(c)));
      return n;
    });
  const changed = sel.size !== selected.length || selected.some((s) => !sel.has(s));
  const adding = rest.filter(isOn).length;
  const removing = mine.filter((g) => !isOn(g)).length;
  const pending = [adding && `${adding} to add`, removing && `${removing} to remove`].filter(Boolean).join(', ');
  const tab = (id, label) => (
    <button
      role="tab"
      aria-selected={section === id}
      onClick={() => { setSection(id); setQ(''); }}
      className={cx('flex-1 rounded-md px-3 py-2 text-sm font-semibold', section === id ? 'bg-white text-brand-700 shadow-sm' : 'text-slate-600')}
    >
      {label}
    </button>
  );
  return (
    <div className="space-y-3">
      <div role="tablist" className="flex gap-1 rounded-lg bg-slate-100 p-1">
        {tab('mine', `${mineLabel} (${mine.length})`)}
        {tab('add', 'Add products')}
      </div>
      <p className="text-sm text-slate-600">{section === 'mine' ? 'Untick a product to remove it, then save.' : 'Tick the products you want to add, then save.'}</p>
      <div className="relative">
        <Search className="pointer-events-none absolute top-3 left-3 size-5 text-slate-400" />
        <input className={inputCls + ' pl-10'} placeholder={`Search ${list.length} products`} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="grid gap-1 sm:grid-cols-2">
        {shown.map((g) => (
          <label key={g.key} title={g.codes.join(', ')} className={cx('flex cursor-pointer items-center gap-3 rounded-lg border p-3', isOn(g) ? 'border-brand-600 bg-brand-50' : 'border-slate-200 bg-white')}>
            <input type="checkbox" className="size-4 accent-brand-600" checked={isOn(g)} onChange={() => toggle(g)} />
            <span className="min-w-0 flex-1 text-sm font-semibold">{g.item_name}</span>
            <Badge>{g.unit}</Badge>
          </label>
        ))}
      </div>
      {!needle && matches.length - shown.length > 0 && <p className="text-center text-xs text-slate-500">Showing {shown.length} of {matches.length} products — search to find the rest.</p>}
      {needle && matches.length === 0 && <p className="text-center text-sm text-slate-500">No product matches “{q}” here.</p>}
      {section === 'mine' && mine.length === 0 && <p className="py-4 text-center text-sm text-slate-500">No products yet. Open “Add products” to choose them.</p>}
      <div className="sticky bottom-0 flex items-center justify-between gap-2 border-t border-slate-200 bg-white py-3">
        <span className="text-sm text-slate-600">{pending || 'No changes to save'}</span>
        <Button busy={saving} disabled={!changed} onClick={() => onSave([...sel])}>
          Save catalogue
        </Button>
      </div>
    </div>
  );
}

function Catalogue({ board }) {
  const [busy, run] = useAction();
  const live = board.vendor.supplied_skus;
  const [selected, setSelected] = useState(live); // what a save returned counts at once, even when live updates are down
  useEffect(() => setSelected(live), [live.join()]);
  const save = async (list) => {
    const r = await run('cat', () => api('/vendor/catalog', { method: 'PUT', body: { supplied_skus: list, was: selected } }), 'Catalogue saved');
    if (r) setSelected(r.supplied_skus);
  };
  return (
    <Card className="p-4">
      <h2 className="font-bold">What do you supply?</h2>
      <p className="mb-4 text-sm text-slate-600">You only see indent items that are in your catalogue.</p>
      <CatalogueEditor selected={selected} saving={busy === 'cat'} onSave={save} />
    </Card>
  );
}
