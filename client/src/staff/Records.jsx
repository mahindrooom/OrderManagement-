import { useEffect, useState } from 'react';
import { Download, RefreshCw, Plus, Trash2, MapPin } from 'lucide-react';
import { api, download } from '../api.js';
import { Badge, Button, Card, Empty, Field, cx, inputCls, ist, pct, qty, useAction } from '../ui.jsx';

// ---------------------------------------------------------------- Indent history + KPIs
export function IndentHistory() {
  const [rows, setRows] = useState(null);
  const [busy, run] = useAction();
  useEffect(() => {
    api('/staff/indents').then((r) => setRows(r.indents), () => setRows([]));
  }, []);
  if (!rows) return <div className="py-10 text-center text-sm text-slate-500">Loading…</div>;
  if (!rows.length) return <Empty title="No indents yet" />;
  return (
    <div className="space-y-3">
      <h1 className="text-lg font-extrabold">Indent history</h1>
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="p-2">Indent</th>
              <th>Status</th>
              <th className="text-right">SKUs</th>
              <th className="text-right">Required</th>
              <th className="text-right">Fill at cut-off</th>
              <th className="text-right">Final fill</th>
              <th className="text-right">Cost vs target</th>
              <th className="text-right">Recovered</th>
              <th className="text-right">Participation</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((i) => (
              <tr key={i.id}>
                <td className="p-2">
                  <div className="font-semibold">{i.number}</div>
                  <div className="text-xs text-slate-500">{ist(i.created_at)}</div>
                </td>
                <td>
                  <Badge tone={i.status === 'CANCELLED' ? 'red' : i.status === 'CLOSED' ? 'slate' : 'green'}>
                    {i.status === 'CANCELLED' ? 'Cancelled' : i.status === 'CLOSED' ? 'Archived' : i.window.status === 'OPEN' ? 'Bidding' : 'Awarded'}
                  </Badge>
                  {i.cancel_reason && <div className="mt-0.5 max-w-[12rem] text-xs text-slate-500" title={`${i.cancel_reason} (${i.closed_by})`}>{i.cancel_reason}</div>}
                </td>
                <td className="tnum text-right">{i.summary.skus}</td>
                <td className="tnum text-right">{qty(i.summary.required_qty)}</td>
                <td className="tnum text-right">{pct(i.kpis.fill_rate_at_lock_pct)}</td>
                <td className="tnum text-right">{pct(i.kpis.final_fill_rate_pct)}</td>
                <td className="tnum text-right">{pct(i.kpis.procured_vs_target_pct)}</td>
                <td className="tnum text-right">{pct(i.kpis.shortfall_recovery_pct)}</td>
                <td className="tnum text-right">{pct(i.kpis.vendor_participation_pct)}</td>
                <td className="pr-2 text-right whitespace-nowrap">
                  <Button size="sm" variant="ghost" busy={busy === i.id} onClick={() => run(i.id, () => download(`/staff/indents/${i.id}/wms-po.csv`, `PO-${i.number}.csv`))}>
                    <Download className="size-4" /> PO
                  </Button>
                  <Button size="sm" variant="ghost" busy={busy === `d${i.id}`} onClick={() => run(`d${i.id}`, () => download(`/staff/indents/${i.id}/po.csv`, `Orders-${i.number}.csv`))}>
                    <Download className="size-4" /> Details
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <p className="text-xs text-slate-500">Fill rates use the quantity awarded to suppliers. Delivered quantity (GRN) is out of scope for this phase.</p>
    </div>
  );
}

// ---------------------------------------------------------------- Audit log
const SEV = { critical: 'red', warning: 'amber', success: 'green', info: 'slate' };
export function AuditLog() {
  const [rows, setRows] = useState(null);
  const [type, setType] = useState('');
  const [sku, setSku] = useState('');
  const load = (before) =>
    api(`/staff/audit?limit=100${type ? `&type=${type}` : ''}${sku ? `&sku=${encodeURIComponent(sku.toUpperCase())}` : ''}${before ? `&before=${before}` : ''}`).then((r) => setRows((x) => (before ? [...(x || []), ...r.entries] : r.entries)));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type]);
  const types = ['', 'INDENT_UPLOADED', 'QUOTE_SUBMITTED', 'QUOTE_REVISED', 'QUOTE_WITHDRAWN', 'RELEASE_PRELOCK', 'WINDOW_LOCKED', 'WINDOW_REOPENED', 'RELEASE_POSTLOCK', 'ROUND2_OPENED', 'ROUND2_APPLIED', 'ROUND2_ACCEPTED', 'ROUND2_REJECTED', 'SOS_SENT', 'VENDOR_ONBOARDED', 'CATALOG_UPDATED', 'RATINGS_UPDATED', 'SKU_CREATED', 'SKU_UPDATED', 'SETTINGS_UPDATED', 'LOGIN'];
  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <h1 className="text-lg font-extrabold">Audit log</h1>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            load();
          }}
        >
          <select className={inputCls + ' w-48'} value={type} onChange={(e) => setType(e.target.value)}>
            {types.map((t) => (
              <option key={t} value={t}>
                {t ? t.replaceAll('_', ' ').toLowerCase() : 'All events'}
              </option>
            ))}
          </select>
          <input className={inputCls + ' w-40'} placeholder="SKU code" value={sku} onChange={(e) => setSku(e.target.value)} />
          <Button type="submit" variant="secondary">
            <RefreshCw className="size-4" />
          </Button>
        </form>
      </div>
      {!rows ? (
        <div className="py-10 text-center text-sm text-slate-500">Loading…</div>
      ) : (
        <Card className="divide-y divide-slate-100">
          {rows.length === 0 && <p className="p-4 text-sm text-slate-500">No entries.</p>}
          {rows.map((r) => (
            <div key={r.id} className="flex flex-col gap-1 px-4 py-2.5 text-sm sm:flex-row sm:items-start sm:gap-4">
              <div className="tnum w-36 shrink-0 text-xs text-slate-500">{ist(r.at, { second: '2-digit' })}</div>
              <div className="min-w-0 flex-1">
                <div className="font-semibold">
                  <Badge tone={SEV[r.severity]} className="mr-1">
                    {r.type.replaceAll('_', ' ').toLowerCase()}
                  </Badge>
                  {r.title}
                </div>
                {r.message && <div className="text-slate-600">{r.message}</div>}
              </div>
              <div className="shrink-0 text-xs text-slate-500">{r.actor.email}</div>
            </div>
          ))}
          {rows.length >= 100 && rows.length % 100 === 0 && (
            <div className="p-3 text-center">
              <Button size="sm" variant="secondary" onClick={() => load(rows.at(-1).at)}>
                Load older
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Settings
export function SettingsPanel({ isAdmin }) {
  const [data, setData] = useState(null);
  const [f, setF] = useState(null);
  const [busy, run] = useAction();
  useEffect(() => {
    api('/admin/settings').then((d) => {
      setData(d);
      setF({ ...d.settings, max_over_target_pct: d.settings.max_over_target_pct ?? '' });
    });
  }, []);
  if (!f) return <div className="py-10 text-center text-sm text-slate-500">Loading…</div>;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const setW = (k) => (e) => setF({ ...f, rating_weights: { ...f.rating_weights, [k]: e.target.value } });
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-lg font-extrabold">Settings</h1>
      {!isAdmin && <MyCitySettings data={data} />}
      {!isAdmin && <p className="text-sm text-slate-500">Settings for all cities: read-only. Only admins can change them.</p>}
      <Card className="p-4">
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            run('s', () => api('/admin/settings', { method: 'PUT', body: { ...f, max_over_target_pct: f.max_over_target_pct === '' ? null : f.max_over_target_pct } }), 'Settings saved').then(
              (r) => r && setF({ ...r.settings, max_over_target_pct: r.settings.max_over_target_pct ?? '' }),
            );
          }}
        >
          <fieldset disabled={!isAdmin} className="contents">
            {isAdmin && (
              <div className="sm:col-span-2">
                <CitiesEditor cities={f.cities} onChange={(cities) => setF({ ...f, cities })} />
              </div>
            )}
            <Field label="Rate ceiling above target (%)" hint="Empty = no cap (quotes above target are only flagged).">
              <input className={inputCls} type="number" min="0" step="1" value={f.max_over_target_pct} onChange={set('max_over_target_pct')} />
            </Field>
            <div className="sm:col-span-2">
              <div className="mb-1 text-xs font-semibold text-slate-600">Tie-break rating weights (equal = simple average)</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {Object.entries({ quality: 'Quality', price: 'Price', fill_rate: 'Fill rate', delivery_time: 'Delivery' }).map(([k, l]) => (
                  <Field key={k} label={l}>
                    <input className={inputCls} type="number" min="0" step="0.5" value={f.rating_weights[k]} onChange={setW(k)} />
                  </Field>
                ))}
              </div>
            </div>
            <label className="flex items-start gap-2 text-sm sm:col-span-2">
              <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={f.auto_round2_on_gap} onChange={set('auto_round2_on_gap')} />
              <span>Open Round 2 automatically for gaps at the cut-off and when a supplier releases stock after it (applications still need Sourcing to accept).</span>
            </label>
            {isAdmin && (
              <div className="sm:col-span-2">
                <Button type="submit" busy={busy === 's'}>
                  Save settings
                </Button>
              </div>
            )}
          </fieldset>
        </form>
      </Card>
      <Card className="space-y-1 p-4 text-sm">
        <div className="font-bold">Access & system</div>
        <div>
          Admins (env <code>ADMIN_EMAILS</code>): {data.admin_emails.join(', ')}
        </div>
        <div>Sourcing: only people an Admin added under Sourcing team.</div>
        <div>Suppliers: only emails onboarded under Suppliers.</div>
        <div>
          Data store: <b>{data.store}</b>
          {data.store !== 'MongoDB' && <span className="text-amber-700"> — set MONGODB_URI in production; local files are wiped on Render redeploys.</span>}
        </div>
        <div className={cx(data.otp_dev_echo && 'text-amber-700')}>Login codes: {data.otp_dev_echo ? 'shown on screen (development mode — turn off in production)' : 'sent by email'}</div>
        {isAdmin && data.demo_mode && (
          <div className="pt-2">
            <Button size="sm" variant="danger" busy={busy === 'reset'} onClick={() => confirm('Delete ALL indents (demo reset)? Audit log is kept.') && run('reset', () => api('/admin/demo-reset', { method: 'POST' }), 'Demo data reset')}>
              Demo: delete all indents
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}


// ---------------------------------------------------------------- Cities + per-product timing rules
const MATCH = { category: 'Category', sku_prefix: 'SKU code starts with', sku: 'Exact SKU code' };
const blankCity = () => ({ name: '', close_time_ist: '05:00', arrival_cutoff_ist: '08:30', delivery_hub: '', rules: [] });

/** FR-45: Sourcing edits the times, hub and product rules of their own city. */
function MyCitySettings({ data }) {
  const mine = data.my_cities.map((n) => n.toLowerCase());
  const [cities, setCities] = useState(data.settings.cities.filter((c) => mine.includes(c.name.toLowerCase())));
  const [busy, run] = useAction();
  if (!cities.length) return null;
  const save = async (e) => {
    e.preventDefault();
    for (const c of cities) {
      const r = await run('city', () => api(`/staff/cities/${encodeURIComponent(c.name)}`, { method: 'PUT', body: c }), `${c.name} settings saved`);
      if (!r) return;
    }
  };
  return (
    <Card className="p-4">
      <form className="space-y-3" onSubmit={save}>
        <CitiesEditor cities={cities} onChange={setCities} fixed />
        <Button type="submit" busy={busy === 'city'}>
          Save {cities.map((c) => c.name).join(', ')} settings
        </Button>
      </form>
    </Card>
  );
}

function CitiesEditor({ cities, onChange, disabled, fixed }) {
  const upd = (i, patch) => onChange(cities.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const updRule = (i, k, patch) => upd(i, { rules: cities[i].rules.map((r, j) => (j === k ? { ...r, ...patch } : r)) });
  return (
    <div className="space-y-3">
      <div>
        <div className="text-sm font-bold text-slate-900">Cities & cut-off times</div>
        <p className="text-xs text-slate-500">
          Each city has default times. Add rules for products that need a different bidding cut-off or arrival time. The most specific rule wins: exact SKU, then SKU prefix,
          then category. Times apply to indents uploaded after you save.
        </p>
      </div>
      {cities.map((c, i) => (
        <div key={i} className="rounded-xl border border-slate-200 p-3">
          <div className="grid gap-2 sm:grid-cols-[1fr_8rem_8rem_auto]">
            <Field label="City">
              <div className="relative">
                <MapPin className="pointer-events-none absolute top-3 left-3 size-5 text-slate-400" />
                <input className={inputCls + ' pl-10'} value={c.name} disabled={fixed} onChange={(e) => upd(i, { name: e.target.value })} placeholder="e.g. Pune" required />
              </div>
            </Field>
            <Field label="Bidding cut-off">
              <input className={inputCls} type="time" required value={c.close_time_ist} onChange={(e) => upd(i, { close_time_ist: e.target.value })} />
            </Field>
            <Field label="Arrive by">
              <input className={inputCls} type="time" required value={c.arrival_cutoff_ist} onChange={(e) => upd(i, { arrival_cutoff_ist: e.target.value })} />
            </Field>
            <div className="flex items-end">
              {!disabled && !fixed && cities.length > 1 && (
                <Button type="button" variant="ghost" className="h-11" title="Remove city" onClick={() => confirm(`Remove ${c.name || 'this city'} and its rules?`) && onChange(cities.filter((_, j) => j !== i))}>
                  <Trash2 className="size-4" />
                </Button>
              )}
            </div>
          </div>
          <div className="mt-2">
            <Field label="Delivery hub" hint={c.delivery_hub ? undefined : 'No indent can go out for this city until this is filled in.'}>
              <input className={inputCls} required={fixed} value={c.delivery_hub} onChange={(e) => upd(i, { delivery_hub: e.target.value })} placeholder="DC / mandi gate address" />
            </Field>
          </div>
          <div className="mt-3">
            <div className="mb-1 text-xs font-semibold text-slate-600">Product rules ({c.rules.length})</div>
            {c.rules.length === 0 && <p className="text-xs text-slate-500">No rules — every product uses the city times above.</p>}
            <div className="space-y-2">
              {c.rules.map((r, k) => (
                <div key={r.id || k} className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-2 sm:grid-cols-[12rem_1fr]">
                  <Field label="Applies to">
                    <select className={inputCls} value={r.match_type} onChange={(e) => updRule(i, k, { match_type: e.target.value })}>
                      {Object.entries(MATCH).map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label={MATCH[r.match_type]}>
                    <input
                      className={inputCls}
                      required
                      value={r.match}
                      onChange={(e) => updRule(i, k, { match: e.target.value })}
                      placeholder={r.match_type === 'category' ? 'e.g. Leafy' : r.match_type === 'sku_prefix' ? 'e.g. R-1110' : 'e.g. R-111011183AA'}
                    />
                  </Field>
                  <div className="col-span-2 grid grid-cols-[1fr_1fr_auto] gap-2">
                    <Field label="Bidding cut-off">
                      <input className={inputCls} type="time" required value={r.close_time_ist} onChange={(e) => updRule(i, k, { close_time_ist: e.target.value })} />
                    </Field>
                    <Field label="Arrive by (optional)">
                      <input className={inputCls} type="time" value={r.arrival_cutoff_ist || ''} onChange={(e) => updRule(i, k, { arrival_cutoff_ist: e.target.value || null })} />
                    </Field>
                    <div className="flex items-end">
                      {!disabled && (
                        <Button type="button" variant="ghost" className="h-11" title="Remove rule" onClick={() => upd(i, { rules: c.rules.filter((_, j) => j !== k) })}>
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {c.rules.length > 0 && <p className="mt-1 text-xs text-slate-500">Empty arrival time = the city's default.</p>}
            {!disabled && (
              <Button type="button" size="sm" variant="secondary" className="mt-2" onClick={() => upd(i, { rules: [...c.rules, { match_type: 'category', match: '', close_time_ist: c.close_time_ist, arrival_cutoff_ist: null }] })}>
                <Plus className="size-4" /> Add product rule
              </Button>
            )}
          </div>
        </div>
      ))}
      {!disabled && !fixed && (
        <Button type="button" size="sm" variant="secondary" onClick={() => onChange([...cities, blankCity()])}>
          <Plus className="size-4" /> Add city
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- FR-43: Admin manages the Sourcing team
export function Team() {
  const [users, setUsers] = useState(null);
  const [cities, setCities] = useState([]);
  const [form, setForm] = useState({ email: '', name: '', city: '' });
  const [busy, run] = useAction();
  const load = () => api('/admin/staff').then((d) => setUsers(d.users));
  useEffect(() => {
    load();
    api('/admin/settings').then((d) => setCities(d.settings.cities.map((c) => c.name)));
  }, []);
  const add = async (e) => {
    e.preventDefault();
    if (await run('add', () => api('/admin/staff', { method: 'POST', body: { email: form.email, name: form.name, cities: [form.city] } }), `${form.email} added`)) {
      setForm({ email: '', name: '', city: '' });
      load();
    }
  };
  const setCity = async (u, city) => (await run(u.id, () => api(`/admin/staff/${u.id}/city`, { method: 'PUT', body: { cities: [city] } }), `${u.email} now works in ${city}`)) && load();
  const setActive = async (u, active) => (await run(u.id, () => api(`/admin/staff/${u.id}`, { method: 'PATCH', body: { active } }), `${u.email} ${active ? 'switched on' : 'switched off'}`)) && load();
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-lg font-extrabold">Sourcing team</h1>
      <p className="text-sm text-slate-600">Each Sourcing person works in one city. Only people on this list can sign in as Sourcing, with the Google account of that email. Only an Admin can change a city or switch a login off.</p>
      <Card className="p-4">
        <form className="grid gap-3 sm:grid-cols-[2fr_1.5fr_1fr_auto] sm:items-end" onSubmit={add}>
          <Field label="Email">
            <input className={inputCls} type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@pluckk.in" />
          </Field>
          <Field label="Name">
            <input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="City">
            <select className={inputCls} required value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })}>
              <option value="">Pick…</option>
              {cities.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
          <Button busy={busy === 'add'}>
            <Plus className="size-4" /> Add
          </Button>
        </form>
      </Card>
      <Card className="divide-y divide-slate-100">
        {!users ? (
          <div className="p-4 text-sm text-slate-500">Loading…</div>
        ) : !users.length ? (
          <div className="p-4 text-sm text-slate-500">No Sourcing people yet.</div>
        ) : (
          users.map((u) => (
            <div key={u.id} className={cx('flex flex-wrap items-center gap-3 p-4 text-sm', !u.active && 'opacity-60')}>
              <div className="min-w-0 flex-1">
                <div className="font-semibold">
                  {u.name || u.email} {!u.active && <Badge tone="red">Switched off</Badge>}
                </div>
                <div className="truncate text-xs text-slate-500">
                  {u.email} · {u.last_login_at ? `last sign-in ${ist(u.last_login_at)}` : 'not signed in yet'}
                </div>
              </div>
              <select className={cx(inputCls, 'w-36')} disabled={busy === u.id} value={u.cities[0] || ''} onChange={(e) => setCity(u, e.target.value)} aria-label={`City for ${u.email}`}>
                {!u.cities.length && <option value="">No city yet</option>}
                {cities.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
              <Button size="sm" variant={u.active ? 'secondary' : 'primary'} busy={busy === u.id} onClick={() => (u.active ? confirm(`Switch off ${u.email}? They are signed out at once.`) && setActive(u, false) : setActive(u, true))}>
                {u.active ? 'Switch off' : 'Switch on'}
              </Button>
            </div>
          ))
        )}
      </Card>
    </div>
  );
}
