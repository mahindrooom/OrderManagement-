import { useEffect, useState, useCallback } from 'react';
import { UserPlus, Search, Star, Pencil, Plus, Upload, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { Badge, Button, Card, Field, Modal, cx, inputCls, inr, pct, qty, useAction } from '../ui.jsx';
import { CatalogueEditor } from '../vendor/VendorApp.jsx';

export function useLoad(path, key) {
  const [data, setData] = useState(null);
  const reload = useCallback(() => api(path).then((r) => setData(key ? r[key] : r), () => setData([])), [path, key]);
  useEffect(() => {
    reload();
  }, [reload]);
  return [data, reload];
}

/** Uploads a CSV to `path`; any refusal (e.g. the list of bad rows) is shown in a dialog. */
function CsvImport({ label, path, hint, onDone }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const go = async (file) => {
    if (!file) return;
    setBusy(true);
    const form = new FormData();
    form.append('file', file);
    try {
      const r = await api(path, { method: 'POST', form });
      setResult({ ok: true, r });
      onDone();
    } catch (e) {
      setResult({ ok: false, message: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <label className={cx('inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 hover:bg-slate-50', busy && 'opacity-60')} title={hint}>
        <Upload className="size-4" /> {busy ? 'Importing…' : label}
        <input type="file" accept=".csv,text/csv" className="hidden" disabled={busy} onChange={(e) => { go(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      {result && (
        <Modal title={result.ok ? 'Import done' : 'Nothing imported'} onClose={() => setResult(null)}>
          {result.ok ? (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {Object.entries(result.r).map(([k, v]) => (
                <li key={k}>
                  {k.replaceAll('_', ' ')}: <b>{v}</b>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="list-disc space-y-1 pl-5 text-sm text-red-800">
              {result.message
                .replace(/^Nothing (imported|updated)\. Fix these rows: /, '')
                .split('; ')
                .map((m) => (
                  <li key={m}>{m}</li>
                ))}
            </ul>
          )}
        </Modal>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Supplier applications (FR-32)
function Applications({ onApproved }) {
  const [apps, reload] = useLoad('/staff/applications', 'applications');
  const [busy, run] = useAction();
  const pending = (apps || []).filter((a) => a.status === 'PENDING');
  if (!pending.length) return null;
  const review = async (a, action) => {
    if (action === 'APPROVE' && !confirm(`Has finance approved ${a.name}'s vendor onboarding form? Approving lets them sign in and quote.`)) return; // FR-34
    const note = action === 'REJECT' ? prompt(`Reason for rejecting ${a.name} (the applicant sees it):`) : '';
    if (note === null) return;
    const r = await run(a.id + action, () => api(`/staff/applications/${a.id}/review`, { method: 'POST', body: { action, note } }), action === 'APPROVE' ? `${a.name} approved — they can sign in now` : 'Application rejected');
    if (r) {
      reload();
      if (action === 'APPROVE') onApproved();
    }
  };
  return (
    <Card className="border-amber-300 p-4">
      <h2 className="mb-3 font-bold">Applications waiting for review ({pending.length})</h2>
      <div className="space-y-3">
        {pending.map((a) => (
          <div key={a.id} className="flex flex-col gap-2 rounded-lg border border-slate-200 p-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 text-sm">
              <div className="font-semibold">{a.name}</div>
              <div className="text-xs text-slate-500">
                {a.email} · {a.phone}
                {a.contact_person ? ` · ${a.contact_person}` : ''}
                {a.cities?.length ? ` · ${a.cities.join(', ')}` : ''}
              </div>
              <div className="mt-1 text-slate-700">Supplies: {a.supplies}</div>
              {a.notes && <div className="text-xs text-slate-500">{a.notes}</div>}
              {a.vendor_form_submitted && <div className="mt-1 text-xs text-slate-500">Says the vendor onboarding form is submitted; approve once finance has.</div>}
            </div>
            <div className="flex shrink-0 gap-2">
              <Button size="sm" busy={busy === a.id + 'APPROVE'} onClick={() => review(a, 'APPROVE')}>
                Approve
              </Button>
              <Button size="sm" variant="secondary" busy={busy === a.id + 'REJECT'} onClick={() => review(a, 'REJECT')}>
                Reject
              </Button>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- Suppliers
export function Vendors({ isAdmin }) {
  const [vendors, reload] = useLoad('/staff/vendors', 'vendors');
  const [cfg] = useLoad('/admin/settings');
  const cities = isAdmin ? (cfg?.settings?.cities || []).map((c) => c.name) : cfg?.my_cities || []; // Sourcing adds suppliers to their own city
  const [q, setQ] = useState('');
  const [modal, setModal] = useState(null);
  const [busy, run] = useAction(); // FR-44
  if (!vendors) return <div className="py-10 text-center text-sm text-slate-500">Loading…</div>;
  const shown = vendors.filter((v) => !q || `${v.name} ${v.email} ${v.phone}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-4">
      <Applications onApproved={reload} />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-lg font-extrabold">Suppliers ({vendors.length})</h1>
        <div className="flex gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="pointer-events-none absolute top-3 left-3 size-5 text-slate-400" />
            <input className={inputCls + ' pl-10'} placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <CsvImport label="Import CSV" path="/staff/vendors/import" hint="Columns: name, email, phone, cities, sku_codes (separate several with ;), vendor_code. Existing emails are updated." onDone={reload} />
          <Button onClick={() => setModal({ type: 'new' })}>
            <UserPlus className="size-4" /> Onboard
          </Button>
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {shown.map((v) => (
          <Card key={v.id} className={cx('p-4', v.active === false && 'opacity-60')}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-bold">{v.name}</div>
                <div className="truncate text-xs text-slate-500">{v.email}</div>
                <div className="text-xs text-slate-500">
                  {v.phone || 'no phone'} · {v.vendor_code ? `code ${v.vendor_code}` : 'no vendor code'}
                </div>
              </div>
              <div className="text-right">
                <div className="inline-flex items-center gap-1 font-bold">
                  <Star className="size-4 fill-amber-400 text-amber-400" /> {v.composite_rating}
                </div>
                {v.active === false && <Badge>Inactive</Badge>}
              </div>
            </div>
            <div className="mt-3 grid grid-cols-4 gap-1 text-center text-xs">
              {[
                ['Quality', v.ratings.quality],
                ['Price', v.ratings.price],
                ['Fill rate', v.ratings.fill_rate],
                ['Delivery', v.ratings.delivery_time],
              ].map(([l, n]) => (
                <div key={l} className="rounded bg-slate-50 p-1">
                  <div className="text-slate-500">{l}</div>
                  <div className="font-bold">{n}</div>
                </div>
              ))}
            </div>
            <div className="mt-2 text-xs text-slate-600">
              {v.stats.orders} orders · awarded {qty(v.stats.awarded_qty)} · commitment kept <b>{pct(v.stats.commitment_kept_pct)}</b> · {v.stats.release_events} release(s)
            </div>
            {v.application_profile?.supplies && <div className="mt-1 text-xs text-slate-600">Applied: {v.application_profile.supplies}</div>}
            <div className="mt-1 text-xs text-slate-600">
              {v.supplied_skus.length} SKUs in catalogue · {v.cities?.length ? v.cities.join(', ') : 'all cities'}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => setModal({ type: 'catalog', v })}>
                Catalogue
              </Button>
              {isAdmin && (
                <Button size="sm" variant="secondary" onClick={() => setModal({ type: 'ratings', v })}>
                  Ratings
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => setModal({ type: 'edit', v })}>
                <Pencil className="size-3.5" /> Edit
              </Button>
              {v.phone && (
                <a className="inline-flex h-8 items-center rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-800" href={`https://wa.me/${v.phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer">
                  WhatsApp
                </a>
              )}
              <Button
                size="sm"
                variant="danger"
                busy={busy === v.id}
                onClick={() =>
                  confirm(`Remove ${v.name} (${v.email})?\n\nThey can no longer sign in and disappear from this list. Past indents and POs keep their name. This cannot be undone; to pause them instead, use Edit and mark them inactive.`) &&
                  run(v.id, () => api(`/staff/vendors/${v.id}`, { method: 'DELETE' }), `${v.name} removed`).then((r) => r && reload())
                }
              >
                <Trash2 className="size-3.5" /> Remove
              </Button>
            </div>
          </Card>
        ))}
      </div>
      {modal?.type === 'new' && <VendorForm cities={cities} onClose={() => setModal(null)} onDone={reload} />}
      {modal?.type === 'edit' && <VendorForm cities={cities} v={modal.v} onClose={() => setModal(null)} onDone={reload} />}
      {modal?.type === 'catalog' && <CatalogModal v={modal.v} onClose={() => setModal(null)} onDone={reload} />}
      {modal?.type === 'ratings' && <RatingsModal v={modal.v} onClose={() => setModal(null)} onDone={reload} />}
    </div>
  );
}

function VendorForm({ v, cities = [], onClose, onDone }) {
  const [busy, run] = useAction();
  const [f, setF] = useState({ name: v?.name || '', email: v?.email || '', phone: v?.phone || '', vendor_code: v?.vendor_code || '', active: v?.active !== false, cities: v?.cities || (cities.length === 1 ? cities : []) });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <Modal title={v ? `Edit ${v.name}` : 'Onboard supplier'} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await run('s', () => (v ? api(`/staff/vendors/${v.id}`, { method: 'PATCH', body: { name: f.name, phone: f.phone, vendor_code: f.vendor_code, active: f.active, cities: f.cities } }) : api('/staff/vendors', { method: 'POST', body: f })), v ? 'Saved' : 'Supplier onboarded — they can now log in with this email');
          if (r) {
            onDone();
            onClose();
          }
        }}
      >
        <Field label="Supplier name">
          <input className={inputCls} required value={f.name} onChange={set('name')} />
        </Field>
        <Field label="Login email" hint={v ? 'Email cannot be changed (it is the login).' : 'The supplier receives a login code at this address.'}>
          <input className={inputCls} type="email" required disabled={Boolean(v)} value={f.email} onChange={set('email')} />
        </Field>
        <Field label="Phone (WhatsApp)">
          <input className={inputCls} type="tel" value={f.phone} onChange={set('phone')} placeholder="+91…" />
        </Field>
        <Field label="Vendor code" hint="From the WMS, for example 1270YX. It goes into the PO file.">
          <input className={inputCls} maxLength={30} value={f.vendor_code} onChange={set('vendor_code')} />
        </Field>
        {!v && cities.length === 1 && <p className="text-sm text-slate-600">City: <b>{cities[0]}</b></p>}
        {(cities.length > 1 || (v && !v.cities?.length && cities.length > 0)) && (
          <div>
            <div className="mb-1 text-xs font-semibold text-slate-600">City (a supplier belongs to one city)</div>
            <div className="flex flex-wrap gap-3">
              {cities.map((c) => (
                <label key={c} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="radio"
                    name="vendor-city"
                    className="size-4 accent-brand-600"
                    checked={f.cities.includes(c)}
                    onChange={() => setF({ ...f, cities: [c] })}
                  />
                  {c}
                </label>
              ))}
            </div>
          </div>
        )}
        {v && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-brand-600" checked={f.active} onChange={set('active')} /> Active (inactive suppliers cannot log in or quote)
          </label>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy === 's'}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CatalogModal({ v, onClose, onDone }) {
  const [busy, run] = useAction();
  return (
    <Modal title={`Catalogue · ${v.name}`} onClose={onClose} wide>
      <CatalogueEditor
        selected={v.supplied_skus}
        mineLabel="In catalogue"
        saving={busy === 'c'}
        onSave={async (list) => {
          const r = await run('c', () => api(`/staff/vendors/${v.id}/catalog`, { method: 'PUT', body: { supplied_skus: list, was: v.supplied_skus } }), 'Catalogue saved');
          if (r) {
            onDone();
            onClose();
          }
        }}
      />
    </Modal>
  );
}

function RatingsModal({ v, onClose, onDone }) {
  const [busy, run] = useAction();
  const [r, setR] = useState({ ...v.ratings });
  const labels = { quality: 'Quality', price: 'Price competitiveness', fill_rate: 'Fill rate', delivery_time: 'Delivery time' };
  return (
    <Modal title={`Ratings · ${v.name}`} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await run('r', () => api(`/staff/vendors/${v.id}/ratings`, { method: 'PUT', body: r }), 'Ratings saved');
          if (ok) {
            onDone();
            onClose();
          }
        }}
      >
        {Object.entries(labels).map(([k, l]) => (
          <Field key={k} label={`${l} (1–5)`}>
            <input className={inputCls} type="number" min="1" max="5" step="0.1" required value={r[k]} onChange={(e) => setR({ ...r, [k]: e.target.value })} />
          </Field>
        ))}
        <p className="text-xs text-slate-500">
          Used only to break ties between equal rates. Objective record: commitment kept {pct(v.stats.commitment_kept_pct)} over {v.stats.orders} orders.
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy === 'r'}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- SKU master
export function SkuMaster({ isAdmin }) {
  const [skus, reload] = useLoad('/sku-master');
  const [edit, setEdit] = useState(null);
  const [q, setQ] = useState('');
  if (!skus) return <div className="py-10 text-center text-sm text-slate-500">Loading…</div>;
  const shown = skus.filter((s) => !q || `${s.sku_code} ${s.item_name} ${s.category}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-lg font-extrabold">SKU master ({skus.length})</h1>
        <div className="flex gap-2">
          <input className={inputCls + ' sm:w-64'} placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          {isAdmin && <CsvImport label="Import product list" path="/admin/sku-master/import" hint="The full inventory export (sku_code, sku_name, buy_uom). Zero-quantity rows are included." onDone={reload} />}
          {isAdmin && <CsvImport label="Update categories / rates" path="/admin/sku-master/bulk-update" hint="Columns: sku_code, category, benchmark_rate. A blank cell leaves that value as it is. Any bad row: nothing changes." onDone={reload} />}
          {isAdmin && (
            <Button onClick={() => setEdit({})}>
              <Plus className="size-4" /> Add SKU
            </Button>
          )}
        </div>
      </div>
      {!isAdmin && <p className="text-sm text-slate-500">Only admins can edit the SKU master.</p>}
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="p-2">SKU</th>
              <th>Item</th>
              <th>Category</th>
              <th>Unit</th>
              <th className="text-right">Benchmark</th>
              <th className="pl-3">Spec</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shown.map((s) => (
              <tr key={s.sku_code} className={cx(s.active === false && 'text-slate-400')}>
                <td className="p-2 font-mono text-xs">{s.sku_code}</td>
                <td className="font-semibold">
                  {s.item_name} {s.active === false && <Badge>inactive</Badge>}
                </td>
                <td>{s.category}</td>
                <td>{s.unit}</td>
                <td className="tnum text-right">{inr(s.benchmark_rate)}</td>
                <td className="max-w-xs truncate pl-3 text-xs">{s.mandi_spec}</td>
                <td className="pr-2 text-right">
                  {isAdmin && (
                    <Button size="sm" variant="ghost" onClick={() => setEdit(s)}>
                      <Pencil className="size-3.5" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {edit && <SkuForm s={edit} onClose={() => setEdit(null)} onDone={reload} />}
    </div>
  );
}

function SkuForm({ s, onClose, onDone }) {
  const [busy, run] = useAction();
  const [f, setF] = useState({ sku_code: s.sku_code || '', item_name: s.item_name || '', category: s.category || 'Vegetables', unit: s.unit || 'kg', benchmark_rate: s.benchmark_rate ?? '', mandi_spec: s.mandi_spec || '', active: s.active !== false });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <Modal title={s.sku_code ? `Edit ${s.sku_code}` : 'Add SKU'} onClose={onClose}>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await run('s', () => api('/admin/sku-master', { method: 'POST', body: f }), 'SKU saved');
          if (r) {
            onDone();
            onClose();
          }
        }}
      >
        <Field label="SKU code">
          <input className={inputCls} required disabled={Boolean(s.sku_code)} value={f.sku_code} onChange={set('sku_code')} />
        </Field>
        <Field label="Item name">
          <input className={inputCls} required value={f.item_name} onChange={set('item_name')} />
        </Field>
        <Field label="Category">
          <input className={inputCls} value={f.category} onChange={set('category')} list="cats" />
          <datalist id="cats">
            <option>Vegetables</option>
            <option>Fruits</option>
            <option>Exotics</option>
            <option>Herbs</option>
          </datalist>
        </Field>
        <Field label="Unit">
          <input className={inputCls} value={f.unit} onChange={set('unit')} />
        </Field>
        <Field label="Benchmark rate (₹)">
          <input className={inputCls} type="number" step="0.01" min="0" value={f.benchmark_rate} onChange={set('benchmark_rate')} />
        </Field>
        <Field label="Mandi spec">
          <input className={inputCls} value={f.mandi_spec} onChange={set('mandi_spec')} />
        </Field>
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <input type="checkbox" className="size-4 accent-brand-600" checked={f.active} onChange={set('active')} /> Active
        </label>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={busy === 's'}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
