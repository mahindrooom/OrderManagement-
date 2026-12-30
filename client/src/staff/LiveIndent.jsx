import { Fragment, useState } from 'react';
import { Upload, Lock, Unlock, Download, XCircle, ChevronDown, ChevronRight, AlertTriangle, FileSpreadsheet, Megaphone } from 'lucide-react';
import { api, download } from '../api.js';
import UploadModal from './UploadModal.jsx';
import { Badge, Button, Card, Empty, Field, Modal, StatusBadge, cx, inputCls, inr, ist, istTime, pct, qty, useAction, useCountdown } from '../ui.jsx';

export default function LiveIndent({ board, alerts, goR2 }) {
  const [upload, setUpload] = useState(false);
  if (!board) return <div className="py-20 text-center text-sm text-slate-500">Loading…</div>;
  if (!board.indent)
    return (
      <>
        <Empty icon={FileSpreadsheet} title="No active indent">
          Upload tonight’s indent (CSV or JSON). Suppliers are alerted and bidding runs until {board.settings.close_time_ist} IST.
          <div className="mt-4">
            <Button onClick={() => setUpload(true)}>
              <Upload className="size-4" /> Upload indent
            </Button>
          </div>
        </Empty>
        {upload && <UploadModal onClose={() => setUpload(false)} myCities={board.my_cities} />}
      </>
    );
  return (
    <div className="space-y-4">
      <Header board={board} onUpload={() => setUpload(true)} goR2={goR2} />
      <Kpis board={board} />
      {alerts.filter((a) => a.severity === 'critical').length > 0 && (
        <Card className="border-red-200 bg-red-50 p-3">
          <div className="mb-1 text-xs font-bold tracking-wide text-red-800 uppercase">Shortfall alerts this session</div>
          <ul className="space-y-1 text-sm text-red-900">
            {alerts
              .filter((a) => a.severity === 'critical')
              .slice(0, 5)
              .map((a) => (
                <li key={a.id}>
                  <b>{istTime(a.at)}</b> · {a.title} — {a.body}
                </li>
              ))}
          </ul>
        </Card>
      )}
      <ItemsTable board={board} />
      {upload && <UploadModal onClose={() => setUpload(false)} myCities={board.my_cities} />}
    </div>
  );
}

function Header({ board, onUpload, goR2 }) {
  const { indent } = board;
  const w = indent.window;
  const open = w.status !== 'LOCKED';
  const left = useCountdown(open ? w.next_close_at : null, board.server_time);
  const openLines = board.items.filter((i) => !i.locked_at).length;
  const [busy, run] = useAction();
  const [reopen, setReopen] = useState(false);
  const [cancel, setCancel] = useState(false);
  return (
    <Card className="p-4">
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-extrabold">{indent.number}</h1>
            <Badge tone="blue">{indent.city}</Badge>
            {w.status === 'OPEN' ? (
              <Badge tone="green">Bidding open</Badge>
            ) : w.status === 'PARTLY_LOCKED' ? (
              <Badge tone="amber">
                {board.items.length - openLines} of {board.items.length} lines awarded
              </Badge>
            ) : (
              <Badge tone="slate">All awarded · {istTime(w.locked_at)}</Badge>
            )}
            {w.lock_delay_seconds > 60 && <Badge tone="amber">Auto-lock ran {Math.round(w.lock_delay_seconds / 60)} min late</Badge>}
          </div>
          <p className="mt-1 text-sm text-slate-600">
            {indent.title} · uploaded {ist(indent.created_at)} by {indent.created_by}
          </p>
          <p className="text-sm text-slate-600">
            Delivery: {indent.delivery.hub} · cut-offs {istTime(w.first_close_at)}
            {w.closes_at !== w.first_close_at ? `–${istTime(w.closes_at)}` : ''} (per line, see table)
          </p>
        </div>
        {open && (
          <div className="rounded-xl bg-brand-50 px-4 py-2 text-right">
            <div className="text-xs text-brand-700">
              Next auto-award {istTime(w.next_close_at)} ({board.items.filter((i) => !i.locked_at && i.closes_at === w.next_close_at).length} lines)
            </div>
            <div className="tnum text-2xl font-extrabold text-brand-800">{left}</div>
          </div>
        )}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {open && (
          <Button
            variant="secondary"
            busy={busy === 'lock'}
            onClick={() => confirm(`Close bidding now for all ${openLines} open line(s) and award by lowest rate? Suppliers can no longer change those quotes.`) && run('lock', () => api('/staff/window/lock', { method: 'POST', body: { indent_id: indent.id } }), 'Bidding closed and awarded')}
          >
            <Lock className="size-4" /> Close all open lines now
          </Button>
        )}
        {w.status !== 'OPEN' && (
          <>
            <Button variant="warning" onClick={goR2}>
              Gaps & Round 2
            </Button>
            <Button variant="secondary" onClick={() => setReopen(true)}>
              <Unlock className="size-4" /> Re-open bidding
            </Button>
          </>
        )}
        <Button variant="secondary" busy={busy === 'po'} onClick={() => run('po', () => download(`/staff/indents/${indent.id}/wms-po.csv`, `PO-${indent.number}.csv`))}>
          <Download className="size-4" /> PO file
        </Button>
        <Button variant="secondary" busy={busy === 'od'} onClick={() => run('od', () => download(`/staff/indents/${indent.id}/po.csv`, `Orders-${indent.number}.csv`))}>
          <Download className="size-4" /> Order details
        </Button>
        <Button variant="secondary" busy={busy === 'sum'} onClick={() => run('sum', () => download(`/staff/indents/${indent.id}/summary.csv`, `SKU-summary-${indent.number}.csv`))}>
          <Download className="size-4" /> SKU summary
        </Button>
        <Button variant="secondary" onClick={onUpload} title="Upload a new file for this city; this indent is archived">
          <Upload className="size-4" /> Replace with new indent
        </Button>
        {w.status === 'OPEN' && (
          <Button variant="danger" onClick={() => setCancel(true)}>
            <XCircle className="size-4" /> Cancel indent
          </Button>
        )}
      </div>
      {board.no_vendor_code?.length > 0 && <p className="mt-3 text-sm text-amber-800">No vendor code in the PO file for: {board.no_vendor_code.join(', ')}. Add it under Suppliers, Edit.</p>}
      {reopen && <ReopenModal onClose={() => setReopen(false)} closeTime={board.settings.close_time_ist} indentId={indent.id} />}
      {cancel && <CancelModal onClose={() => setCancel(false)} indent={indent} />}
    </Card>
  );
}

/** FR-48: cancel the whole indent before any line is awarded. */
function CancelModal({ onClose, indent }) {
  const [busy, run] = useAction();
  const [reason, setReason] = useState('');
  return (
    <Modal title={`Cancel ${indent.number}`} onClose={onClose}>
      <form
        className="space-y-4 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await run('x', () => api(`/staff/indents/${indent.id}/cancel`, { method: 'POST', body: { reason } }), (x) => `Indent cancelled · ${x.suppliers_alerted} supplier(s) alerted`);
          if (r) onClose();
        }}
      >
        <p className="rounded-lg bg-red-50 p-3 text-red-900">
          Bidding stops for {indent.city}, every quote on this indent is void and suppliers who quoted get an alert. Nothing is ordered. The indent stays in Indent history marked Cancelled. To fix a wrong file
          instead, use “Replace with new indent”.
        </p>
        <Field label="Reason (saved in the audit log)">
          <input className={inputCls} required minLength={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. wrong file uploaded" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Keep indent
          </Button>
          <Button type="submit" variant="danger" busy={busy === 'x'}>
            Cancel indent
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ReopenModal({ onClose, closeTime, indentId }) {
  const [busy, run] = useAction();
  const [mins, setMins] = useState('');
  return (
    <Modal title="Re-open bidding" onClose={onClose}>
      <div className="space-y-4 text-sm">
        <p className="rounded-lg bg-amber-50 p-3 text-amber-900">This deletes every award and all Round 2 activity for this indent. Suppliers keep their quotes and can revise them. It is recorded in the audit log.</p>
        <Field label="Close again in (minutes)" hint={`Leave empty to close at the next ${closeTime} IST.`}>
          <input className={inputCls} type="number" min="1" value={mins} onChange={(e) => setMins(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" busy={busy} onClick={async () => (await run('r', () => api('/staff/window/reopen', { method: 'POST', body: { indent_id: indentId, close_in_minutes: mins || null } }), 'Bidding re-opened')) && onClose()}>
            Clear awards & re-open
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function Kpis({ board }) {
  const { summary: s, kpis: k, indent } = board;
  const locked = indent.window.status !== 'OPEN';
  const tiles = [
    [locked ? 'Fill rate now' : 'Covered by quotes', pct(s.fill_rate_pct), `${qty(s.allocated_qty)} of ${qty(s.required_qty)}`],
    ['Fill at cut-off', pct(k.fill_rate_at_lock_pct), indent.lock_snapshot ? `${indent.lock_snapshot.lines_locked} of ${indent.lock_snapshot.lines_total} lines locked` : 'after cut-off'],
    ['Cost vs target', pct(s.cost_vs_target_pct), inr(Math.round(s.cost))],
    ['Supplier participation', pct(k.vendor_participation_pct), `${k.vendors_quoting} of ${k.vendors_with_catalogue_match} quoting`],
    ['Shortfall recovered', pct(k.shortfall_recovery_pct), `${qty(k.released_qty_after_lock)} released after cut-off`],
    ['Time to re-source', k.avg_minutes_to_resource == null ? '—' : `${k.avg_minutes_to_resource} min`, 'release → Round 2 accept'],
  ];
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
      {tiles.map(([label, value, sub]) => (
        <Card key={label} className="p-3">
          <div className="text-xs text-slate-500">{label}</div>
          <div className="tnum text-xl font-extrabold text-slate-900">{value}</div>
          <div className="truncate text-xs text-slate-500">{sub}</div>
        </Card>
      ))}
    </div>
  );
}

function ItemsTable({ board }) {
  const [open, setOpen] = useState(null);
  const [filter, setFilter] = useState('all');
  const [busy, run] = useAction();
  const items = board.items.filter((i) => filter === 'all' || (filter === 'short' ? i.remaining_qty > 0 : i.status === 'PENDING_MASTER'));
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
        <h2 className="font-bold">SKUs ({board.items.length})</h2>
        <div className="flex gap-1 text-xs">
          {[
            ['all', 'All'],
            ['short', 'Short'],
            ['pm', 'Pending master'],
          ].map(([k, l]) => (
            <button key={k} onClick={() => setFilter(k)} className={cx('rounded-full px-3 py-1 font-semibold', filter === k ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700')}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="w-8" />
              <th className="px-2 py-2">Item</th>
              <th className="px-2 py-2 text-right">Required</th>
              <th className="px-2 py-2 text-right">Target</th>
              <th className="px-2 py-2 text-right">Quotes</th>
              <th className="px-2 py-2 text-right">Best rate</th>
              <th className="px-2 py-2">Cut-off</th>
              <th className="px-2 py-2 text-right">Covered / awarded</th>
              <th className="px-2 py-2 text-right">Short</th>
              <th className="px-2 py-2">Status</th>
              <th className="px-2 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((i) => (
              <Fragment key={i.sku_code}>
                <tr className={cx('cursor-pointer hover:bg-slate-50', open === i.sku_code && 'bg-slate-50')} onClick={() => setOpen(open === i.sku_code ? null : i.sku_code)}>
                  <td className="pl-3 text-slate-400">{open === i.sku_code ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}</td>
                  <td className="px-2 py-2.5">
                    <div className="font-semibold">{i.item_name}</div>
                    <div className="text-xs text-slate-500">
                      {i.components.map((c) => c.sku_code).join(' + ')} · {i.catalogue_vendor_count} supplier{i.catalogue_vendor_count === 1 ? '' : 's'} in catalogue
                    </div>
                  </td>
                  <td className="tnum px-2 text-right">{qty(i.required_qty, i.unit)}</td>
                  <td className="tnum px-2 text-right">{inr(i.target_rate)}</td>
                  <td className="tnum px-2 text-right">{i.quote_count}</td>
                  <td className={cx('tnum px-2 text-right', i.target_rate != null && i.best_rate > i.target_rate && 'font-semibold text-amber-700')}>{inr(i.best_rate)}</td>
                  <td className="px-2 text-xs whitespace-nowrap" title={i.timing_source}>
                    {i.locked_at ? <Badge>awarded {istTime(i.locked_at)}</Badge> : <span className="font-semibold text-brand-700">{istTime(i.closes_at)}</span>}
                    <div className="text-slate-500">arrive {i.arrival_cutoff_ist}</div>
                  </td>
                  <td className="tnum px-2 text-right">{qty(i.allocated_qty)}</td>
                  <td className={cx('tnum px-2 text-right font-semibold', i.remaining_qty > 0 ? 'text-red-700' : 'text-slate-400')}>{qty(i.remaining_qty)}</td>
                  <td className="px-2">
                    <StatusBadge status={i.status} />
                  </td>
                  <td className="px-2 text-right" onClick={(e) => e.stopPropagation()}>
                    {i.matched && i.remaining_qty > 0 && !(i.locked_at && board.indent.round2_final) && (
                      <Button size="sm" variant="ghost" busy={busy === i.sku_code} title="Alert catalogue suppliers" onClick={() => run(i.sku_code, () => api('/staff/sos', { method: 'POST', body: { indent_id: board.indent.id, sku_code: i.sku_code } }), (r) => `SOS sent to ${r.sent_to} supplier(s)`)}>
                        <Megaphone className="size-4" />
                      </Button>
                    )}
                  </td>
                </tr>
                {open === i.sku_code && (
                  <tr>
                    <td colSpan={11} className="bg-slate-50 px-4 pb-4">
                      <ItemDetail item={i} locked={Boolean(i.locked_at)} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function ItemDetail({ item, locked }) {
  if (!item.matched)
    return <p className="py-3 text-sm text-slate-600">This SKU is not in the SKU Master, so no supplier can see it. An admin can add it under <b>SKU master</b>; it then goes live for suppliers who add it to their catalogue.</p>;
  return (
    <div className="grid gap-4 pt-3 lg:grid-cols-2">
      <div>
        <div className="mb-1 text-xs font-bold text-slate-500 uppercase">Quotes {locked ? '(final)' : '(live ranking)'}</div>
        {item.quotes.length === 0 ? (
          <p className="text-sm text-slate-500">No quotes.</p>
        ) : (
          <table className="w-full text-xs">
            <thead className="text-left text-slate-500">
              <tr>
                <th className="py-1">#</th>
                <th>Supplier</th>
                <th className="text-right">Rating</th>
                <th className="text-right">Rate</th>
                <th className="text-right">Qty</th>
                <th className="text-right">{locked ? 'Awarded' : 'Would win'}</th>
              </tr>
            </thead>
            <tbody>
              {item.quotes.map((q) => (
                <tr key={q.id} className={cx('border-t border-slate-200', q.status !== 'ACTIVE' && 'text-slate-400 line-through')}>
                  <td className="py-1">{q.rank ?? '–'}</td>
                  <td>
                    {q.vendor_name}
                    {q.revisions > 0 && <span className="ml-1 text-slate-400 no-underline">({q.revisions} edits)</span>}
                  </td>
                  <td className="tnum text-right">{q.rating}</td>
                  <td className={cx('tnum text-right', q.above_target && 'font-semibold text-amber-700')}>{inr(q.rate)}</td>
                  <td className="tnum text-right">{qty(q.qty)}</td>
                  <td className="tnum text-right font-semibold">{qty(locked ? q.awarded_qty : q.provisional_qty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="space-y-3">
        {locked && (
          <div>
            <div className="mb-1 text-xs font-bold text-slate-500 uppercase">Awards</div>
            {item.awards.length === 0 && <p className="text-sm text-slate-500">None.</p>}
            {item.awards.map((a) => (
              <div key={a.id} className="flex justify-between border-t border-slate-200 py-1 text-xs">
                <span>
                  {a.vendor_name} <Badge tone={a.source === 'ROUND2' ? 'amber' : 'green'}>{a.source === 'ROUND2' ? 'Round 2' : 'L1'}</Badge>
                </span>
                <span className="tnum">
                  {qty(a.net_qty, item.unit)} @ {inr(a.rate)}
                  {a.released_qty > 0 && <span className="text-red-700"> (released {qty(a.released_qty)})</span>}
                  {item.components.length > 1 && a.split?.length > 0 && <span className="block text-slate-500">{a.split.map((p) => `${p.sku_code} ${qty(p.qty)}`).join(' · ')}</span>}
                </span>
              </div>
            ))}
          </div>
        )}
        {(item.prelock_releases.length > 0 || item.awards.some((a) => a.releases.length)) && (
          <div>
            <div className="mb-1 flex items-center gap-1 text-xs font-bold text-red-700 uppercase">
              <AlertTriangle className="size-3.5" /> Releases
            </div>
            {[...item.prelock_releases.map((r) => ({ ...r, when: 'before cut-off' })), ...item.awards.flatMap((a) => a.releases.map((r) => ({ ...r, vendor_name: a.vendor_name, when: 'after cut-off' })))].map((r, idx) => (
              <div key={idx} className="border-t border-slate-200 py-1 text-xs">
                {istTime(r.at)} · <b>{r.vendor_name}</b> −{qty(r.qty, item.unit)} ({r.when}){r.reason ? ` · ${r.reason}` : ''}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

