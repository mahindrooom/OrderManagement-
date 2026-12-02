import { Zap, Check, X, Share2, CheckCircle2 } from 'lucide-react';
import { api } from '../api.js';
import { Badge, Button, Card, Empty, cx, inr, istMs, qty, useAction } from '../ui.jsx';

export default function Round2({ board }) {
  const [busy, run] = useAction();
  if (!board?.indent) return <Empty icon={Zap} title="No active indent" />;
  if (!board.items.some((i) => i.locked_at))
    return <Empty icon={Zap} title="Round 2 starts after a line's cut-off">Before the cut-off, shortfalls re-open to the live bidding pool automatically.</Empty>;
  const short = board.items.filter((i) => i.matched && i.locked_at && (i.remaining_qty > 0 || i.round2.status !== 'IDLE'));
  const stillBidding = board.items.filter((i) => !i.locked_at).length;
  const gaps = short.filter((i) => i.remaining_qty > 0);
  const notOpen = gaps.filter((i) => i.round2.status !== 'ACTIVE');

  const waText = encodeURIComponent(
    `Pluckk Round 2 — still needed for ${board.indent.number}:\n` +
      gaps.map((i) => `• ${i.item_name}: ${qty(i.remaining_qty, i.unit)}${i.target_rate != null ? ` (target ₹${i.target_rate})` : ''}`).join('\n') +
      `\nApply in the Pluckk app: ${location.origin}`,
  );

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-lg font-extrabold">Gaps & Round 2 (Fastest Finger First)</h1>
          <p className="text-sm text-slate-600">
            {gaps.length} SKU(s) short. Applications are listed by server arrival time; review the first in line to move on.
            {board.settings.auto_round2_on_gap ? ' Round 2 opens automatically for gaps.' : ''}
            {stillBidding > 0 ? ` ${stillBidding} line(s) are still in bidding and not shown here.` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {notOpen.length > 0 && (
            <Button variant="warning" busy={busy === 'all'} onClick={() => run('all', () => api('/staff/round2/open', { method: 'POST', body: {} }), (r) => `Round 2 opened for ${r.opened.length} SKU(s)`)}>
              <Zap className="size-4" /> Open Round 2 for all gaps ({notOpen.length})
            </Button>
          )}
          {gaps.length > 0 && (
            <a href={`https://wa.me/?text=${waText}`} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50">
              <Share2 className="size-4" /> Share gaps on WhatsApp
            </a>
          )}
        </div>
      </Card>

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
                {i.round2.status !== 'ACTIVE' && i.remaining_qty > 0 && (
                  <Button size="sm" variant="warning" busy={busy === `o${i.sku_code}`} onClick={() => run(`o${i.sku_code}`, () => api('/staff/round2/open', { method: 'POST', body: { sku_codes: [i.sku_code] } }), 'Round 2 opened')}>
                    Open
                  </Button>
                )}
                {i.round2.status === 'ACTIVE' && (
                  <Button size="sm" variant="secondary" busy={busy === `c${i.sku_code}`} onClick={() => confirm('Close Round 2 for this SKU? Waiting applications are dropped.') && run(`c${i.sku_code}`, () => api('/staff/round2/close', { method: 'POST', body: { sku_code: i.sku_code } }), 'Round 2 closed')}>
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
                                <Button size="sm" busy={busy === `a${a.id}`} onClick={() => run(`a${a.id}`, () => api('/staff/round2/review', { method: 'POST', body: { sku_code: i.sku_code, application_id: a.id, action: 'ACCEPT' } }), 'Accepted — supplier notified')}>
                                  <Check className="size-4" /> Accept
                                </Button>{' '}
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  busy={busy === `r${a.id}`}
                                  onClick={() => {
                                    const note = prompt('Reason for rejecting (shown to the supplier):', 'Rate too high');
                                    if (note !== null) run(`r${a.id}`, () => api('/staff/round2/review', { method: 'POST', body: { sku_code: i.sku_code, application_id: a.id, action: 'REJECT', note } }), 'Rejected — next in line');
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
