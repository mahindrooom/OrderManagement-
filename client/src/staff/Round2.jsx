import { Zap, Check, X, MessageCircle, CheckCircle2 } from 'lucide-react';
import { api } from '../api.js';
import { Badge, Button, Card, Empty, cx, inr, istMs, istTime, qty, useAction } from '../ui.jsx';

export default function Round2({ board }) {
  const [busy, run] = useAction();
  if (!board?.indent) return <Empty icon={Zap} title="No active indent" />;
  if (!board.items.some((i) => i.locked_at))
    return <Empty icon={Zap} title="Round 2 starts after a line's cut-off">Before the cut-off, shortfalls re-open to the live bidding pool automatically.</Empty>;
  const short = board.items.filter((i) => i.matched && i.locked_at && (i.remaining_qty > 0 || i.round2.status !== 'IDLE'));
  const stillBidding = board.items.filter((i) => !i.locked_at).length;
  const gaps = short.filter((i) => i.remaining_qty > 0);
  const notOpen = gaps.filter((i) => i.round2.status !== 'ACTIVE');
  const r2open = board.items.filter((i) => i.round2.status === 'ACTIVE');
  const final = board.indent.round2_final; // FR-50

  // FR-33: one WhatsApp message per supplier, listing only the gaps that supplier carries.
  const waPhone = (p) => {
    const d = String(p || '').replace(/\D/g, '');
    return d.length === 10 ? `91${d}` : d.length === 11 && d.startsWith('0') ? `91${d.slice(1)}` : d;
  };
  const recipients = (board.vendor_contacts || [])
    .map((v) => ({ ...v, items: gaps.filter((i) => i.catalogue_vendor_ids?.includes(v.id)) }))
    .filter((v) => v.items.length)
    .sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name));
  const uncovered = gaps.filter((i) => !i.catalogue_vendor_ids?.length);
  const waLink = (v) =>
    `https://wa.me/${waPhone(v.phone)}?text=${encodeURIComponent(
      `Pluckk Round 2: ${board.indent.number}. Can you supply these?\n` +
        v.items.map((i) => `• ${i.item_name}: ${qty(i.remaining_qty, i.unit)}${i.target_rate != null ? ` (target ₹${i.target_rate})` : ''}`).join('\n') +
        `\nApply in the Pluckk app: ${location.origin}`,
    )}`;

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-lg font-extrabold">Gaps & Round 2 (Fastest Finger First)</h1>
          {final ? (
            <p className="text-sm text-slate-600">
              <Badge tone="slate">Closed for good</Badge> Round 2 was closed for this indent at {istTime(final.at)} by {final.by}. It opens again with the next indent.
            </p>
          ) : gaps.length === 0 && stillBidding === 0 ? (
            <p className="text-sm text-slate-600">
              <Badge tone="green">Complete</Badge> All gaps are filled.{board.settings.auto_round2_on_gap ? ' Round 2 opens again automatically only if a supplier releases a quantity.' : ''}
            </p>
          ) : (
          <p className="text-sm text-slate-600">
            {gaps.length} SKU(s) short. Applications are listed by server arrival time; review the first in line to move on.
            {board.settings.auto_round2_on_gap ? ' Round 2 opens automatically for gaps.' : ''}
            {stillBidding > 0 ? ` ${stillBidding} line(s) are still in bidding and not shown here.` : ''}
          </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {!final && notOpen.length > 0 && (
            <Button variant="warning" busy={busy === 'all'} onClick={() => run('all', () => api('/staff/round2/open', { method: 'POST', body: { indent_id: board.indent.id } }), (r) => `Round 2 opened for ${r.opened.length} SKU(s)`)}>
              <Zap className="size-4" /> Open Round 2 for all gaps ({notOpen.length})
            </Button>
          )}
          {r2open.length > 0 && (
            <Button
              variant="danger"
              busy={busy === 'stop'}
              onClick={() =>
                confirm(`Stop Round 2 for all ${r2open.length} open item(s)? Waiting applications are dropped and those suppliers are told. Offers you already accepted stay.`) &&
                run('stop', () => api('/staff/round2/stop', { method: 'POST', body: { indent_id: board.indent.id } }), (r) => `Round 2 stopped for ${r.stopped.length} SKU(s)`)
              }
            >
              <X className="size-4" /> Stop Round 2 ({r2open.length})
            </Button>
          )}
          {!final && stillBidding === 0 && (
            <Button
              variant="secondary"
              busy={busy === 'final'}
              onClick={() =>
                confirm('Close Round 2 for good for this indent? Open items stop, waiting suppliers are told, and Round 2 cannot be opened again until the next indent. Accepted offers stay.') &&
                run('final', () => api('/staff/round2/stop', { method: 'POST', body: { indent_id: board.indent.id, final: true } }), 'Round 2 closed for good')
              }
            >
              <CheckCircle2 className="size-4" /> Close Round 2 for good
            </Button>
          )}
        </div>
      </Card>

      {!final && gaps.length > 0 && (
        <Card className="p-4">
          <div className="font-bold">Message suppliers on WhatsApp</div>
          <p className="text-sm text-slate-600">Each button opens that supplier's chat with only the gaps they supply (from their catalogue). Press send in WhatsApp.</p>
          <div className="mt-3 divide-y divide-slate-100">
            {recipients.map((v) => (
              <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <div className="font-semibold">{v.name}</div>
                  <div className="truncate text-xs text-slate-500">
                    {v.items.length} product(s): {v.items.slice(0, 4).map((i) => i.item_name).join(', ')}{v.items.length > 4 ? ' …' : ''}
                  </div>
                </div>
                {v.phone ? (
                  <a href={waLink(v)} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50">
                    <MessageCircle className="size-4" /> WhatsApp
                  </a>
                ) : (
                  <span className="text-xs text-slate-500">No phone saved</span>
                )}
              </div>
            ))}
            {recipients.length === 0 && <p className="py-2 text-sm text-slate-500">No supplier in this city has these products in their catalogue.</p>}
          </div>
          {uncovered.length > 0 && (
            <p className="mt-2 text-xs text-amber-700">
              {uncovered.length} gap(s) no supplier carries: {uncovered.slice(0, 5).map((i) => i.item_name).join(', ')}{uncovered.length > 5 ? ' …' : ''}
            </p>
          )}
        </Card>
      )}

      {short.length === 0 && (
        <Empty icon={CheckCircle2} title="Every SKU is covered">
          You’ll be alerted the moment a supplier reports a shortfall.
        </Empty>
      )}

      {short.map((i) => {
        const apps = i.round2.applications;
        return (
          <Card key={i.sku_code} className={cx('p-4', i.remaining_qty > 0 ? 'border-amber-300' : '')}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="font-bold">{i.item_name}</div>
                <div className="text-sm text-slate-600">
                  Required {qty(i.required_qty, i.unit)} · awarded {qty(i.allocated_qty, i.unit)} · target {inr(i.target_rate)} · arrive by {i.arrival_cutoff_ist}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {i.remaining_qty > 0 ? <Badge tone="red">Short {qty(i.remaining_qty, i.unit)}</Badge> : <Badge tone="green">Covered</Badge>}
                <Badge tone={i.round2.status === 'ACTIVE' ? 'amber' : 'slate'}>Round 2 {i.round2.status.toLowerCase()}</Badge>
                {!final && i.round2.status !== 'ACTIVE' && i.remaining_qty > 0 && (
                  <Button size="sm" variant="warning" busy={busy === `o${i.sku_code}`} onClick={() => run(`o${i.sku_code}`, () => api('/staff/round2/open', { method: 'POST', body: { indent_id: board.indent.id, sku_codes: [i.sku_code] } }), 'Round 2 opened')}>
                    Open
                  </Button>
                )}
                {i.round2.status === 'ACTIVE' && (
                  <Button size="sm" variant="secondary" busy={busy === `c${i.sku_code}`} onClick={() => confirm('Close Round 2 for this SKU? Waiting applications are dropped.') && run(`c${i.sku_code}`, () => api('/staff/round2/close', { method: 'POST', body: { indent_id: board.indent.id, sku_code: i.sku_code } }), 'Round 2 closed')}>
                    Close
                  </Button>
                )}
              </div>
            </div>
            <div className="mt-3 overflow-x-auto">
              {apps.length === 0 ? (
                <p className="text-sm text-slate-500">{i.round2.status === 'ACTIVE' ? 'Waiting for applications… catalogue suppliers have been alerted.' : 'No applications.'}</p>
              ) : (
                <table className="w-full min-w-[560px] text-sm">
                  <thead className="text-left text-xs text-slate-500">
                    <tr>
                      <th className="py-1">Arrived (IST)</th>
                      <th>Supplier</th>
                      <th className="text-right">Qty</th>
                      <th className="text-right">Rate</th>
                      <th className="pl-3">Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {apps.map((a) => {
                      const head = i.round2.queue_head === a.id;
                      return (
                        <tr key={a.id} className={cx('border-t border-slate-100', head && 'bg-amber-50')}>
                          <td className="tnum py-2">{istMs(a.received_at)}</td>
                          <td className="font-semibold">{a.vendor_name}</td>
                          <td className="tnum text-right">{qty(a.qty, i.unit)}</td>
                          <td className={cx('tnum text-right', i.target_rate != null && a.rate > i.target_rate && 'font-semibold text-amber-700')}>{inr(a.rate)}</td>
                          <td className="pl-3">
                            <Badge tone={a.status === 'ACCEPTED' ? 'green' : a.status === 'PENDING' ? 'amber' : 'slate'}>
                              {a.status === 'ACCEPTED' ? `Accepted ${qty(a.accepted_qty)}` : a.status.replace('_', ' ').toLowerCase()}
                            </Badge>
                          </td>
                          <td className="py-1 text-right whitespace-nowrap">
                            {head && (
                              <>
                                <Button size="sm" busy={busy === `a${a.id}`} onClick={() => run(`a${a.id}`, () => api('/staff/round2/review', { method: 'POST', body: { indent_id: board.indent.id, sku_code: i.sku_code, application_id: a.id, action: 'ACCEPT' } }), 'Accepted — supplier notified')}>
                                  <Check className="size-4" /> Accept
                                </Button>{' '}
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  busy={busy === `r${a.id}`}
                                  onClick={() => {
                                    const note = prompt('Reason for rejecting (shown to the supplier):', 'Rate too high');
                                    if (note !== null) run(`r${a.id}`, () => api('/staff/round2/review', { method: 'POST', body: { indent_id: board.indent.id, sku_code: i.sku_code, application_id: a.id, action: 'REJECT', note } }), 'Rejected — next in line');
                                  }}
                                >
                                  <X className="size-4" /> Reject
                                </Button>
                              </>
                            )}
                            {!head && a.status === 'PENDING' && <span className="text-xs text-slate-500">waiting in line</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
}
