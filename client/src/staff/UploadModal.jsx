import { useState } from 'react';
import { api } from '../api.js';
import { Badge, Button, Field, Modal, cx, inputCls, inr, qty, useAction } from '../ui.jsx';

// Upload → preview (city, per-line cut-off, supplier coverage) → publish.
export default function UploadModal({ onClose, myCities }) {
  const [busy, run] = useAction();
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [city, setCity] = useState('');
  const [title, setTitle] = useState('Nightly indent');
  const [hub, setHub] = useState('');
  const [showAll, setShowAll] = useState(false);

  const load = async (f, c) => {
    if (!f) return;
    const form = new FormData();
    form.append('file', f);
    if (c) form.append('city', c);
    const r = await run('pv', () => api('/staff/indents/preview', { method: 'POST', form }));
    if (r) {
      setPreview(r);
      setCity(r.city);
      setHub(r.delivery_hub || '');
    }
  };
  const rows = preview ? (showAll ? preview.rows : preview.rows.slice(0, 60)) : [];
  const cutoffs = preview ? Object.entries(preview.rows.reduce((m, r) => ((m[r.close_time_ist] = (m[r.close_time_ist] || 0) + 1), m), {})).sort() : [];
  const otherWarnings = preview ? preview.warnings.filter((w) => !w.includes('skipped')) : [];
  const replacing = myCities?.find((c) => c.name === city)?.indent; // FR-37: only the chosen city's active indent is archived
  const detected = preview?.filename && preview.filename.toLowerCase().includes(preview.city.toLowerCase());

  const publish = async () => {
    const r = await run(
      'go',
      () => api('/staff/indents', { method: 'POST', body: { rows: preview.rows, title, city, delivery_hub: hub, replace: Boolean(replacing) } }),
      (x) => `Indent ${x.number} published${x.new_skus ? ` · ${x.new_skus} new SKUs added to the master` : ''}`,
    );
    if (r) onClose();
  };

  return (
    <Modal title="Upload indent" onClose={onClose} wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          Upload the inventory export (<code className="rounded bg-slate-100 px-1">sku_code, sku_name, buy_uom, total_quantity_buy_uom</code>) or a CSV/JSON with{' '}
          <code className="rounded bg-slate-100 px-1">sku_code, required_qty[, target_rate]</code>. Rows with quantity 0 are skipped. Cut-off times come from Settings → Cities.
        </p>
        <input
          type="file"
          accept=".csv,.json,text/csv,application/json"
          onClick={(e) => (e.target.value = '')} // so the same file, once fixed, can be chosen again
          onChange={(e) => {
            const f = e.target.files?.[0];
            setFile(f);
            setPreview(null);
            setShowAll(false);
            load(f, '');
          }}
          className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-brand-600 file:px-4 file:py-2 file:font-semibold file:text-white"
        />
        {busy === 'pv' && <p className="text-sm text-slate-500">Reading file…</p>}
        {preview && (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="City" hint={detected ? 'Detected from the file name' : undefined}>
                <select
                  className={inputCls}
                  value={city}
                  disabled={busy === 'pv'}
                  onChange={(e) => load(file, e.target.value)}
                >
                  {preview.cities.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label="Title">
                <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
              </Field>
              <Field label="Delivery hub">
                <input className={inputCls} value={hub} onChange={(e) => setHub(e.target.value)} />
              </Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <Badge tone="green">{preview.rows.length} lines to publish</Badge>
              {preview.skipped_zero > 0 && <Badge>{preview.skipped_zero} zero-quantity rows skipped</Badge>}
              {preview.skipped_inactive > 0 && <Badge>{preview.skipped_inactive} switched-off SKUs left out</Badge>}
              {preview.from_prices > 0 && <Badge tone="green">{preview.from_prices} target{preview.from_prices > 1 ? 's' : ''} from Daily prices</Badge>}
              {cutoffs.map(([t, n]) => (
                <Badge key={t} tone="blue">
                  {n} line{n > 1 ? 's' : ''} close at {t}
                </Badge>
              ))}
            </div>
            {preview.blocked && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-800">{preview.blocked}</p>}
            {preview.errors.length > 0 && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                <b>{preview.errors.length} row(s) rejected — fix the file and upload again:</b>
                <ul className="mt-1 list-disc pl-5">
                  {preview.errors.slice(0, 10).map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
            {otherWarnings.length > 0 && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <ul className="list-disc pl-5">
                  {otherWarnings.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="max-h-72 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[640px] text-xs">
                <thead className="sticky top-0 bg-slate-50 text-left text-slate-500">
                  <tr>
                    <th className="p-2">SKU</th>
                    <th>Item</th>
                    <th className="text-right">Qty</th>
                    <th className="text-right">Target</th>
                    <th className="pl-3">Cut-off</th>
                    <th>Arrive by</th>
                    <th className="p-2 text-right">Suppliers</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.sku_code} className="border-t border-slate-100">
                      <td className="p-2 font-mono">
                        {r.components.map((c) => c.sku_code).join(' + ')} {!r.matched && <Badge tone="blue">new</Badge>}
                      </td>
                      <td>{r.item_name}</td>
                      <td className="tnum text-right">{qty(r.required_qty, r.unit)}</td>
                      <td className="tnum text-right">{inr(r.target_rate)}</td>
                      <td className="pl-3" title={r.timing_source}>
                        {r.close_time_ist}
                      </td>
                      <td>{r.arrival_cutoff_ist}</td>
                      <td className={cx('tnum p-2 text-right', r.catalogue_vendors === 0 && 'font-semibold text-red-700')}>{r.catalogue_vendors}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!showAll && preview.rows.length > rows.length && (
                <button className="w-full p-2 text-center text-xs font-semibold text-brand-700" onClick={() => setShowAll(true)}>
                  Show all {preview.rows.length} lines
                </button>
              )}
            </div>
            {replacing && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Indent {replacing} is still active. Publishing archives it (its awards stay in history and the audit log).</p>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button busy={busy === 'go'} disabled={busy === 'pv' || !preview.rows.length || preview.errors.length > 0 || Boolean(preview.blocked)} onClick={publish}>
                Publish {preview.rows.length} lines to {city} suppliers
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
