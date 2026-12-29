import { useState } from 'react';
import { IndianRupee, Upload } from 'lucide-react';
import { api } from '../api.js';
import { Badge, Button, Card, Empty, Modal, inputCls, inr, ist, useAction } from '../ui.jsx';
import { useLoad } from './Directory.jsx';

/** FR-52: the city's daily price list; it sets the target rates of the next indent. */
export default function Prices({ city }) {
  const [list, reload] = useLoad(`/staff/prices?city=${encodeURIComponent(city)}`);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  if (!list) return <div className="py-10 text-center text-sm text-slate-500">Loading…</div>;
  if (!list.rows) return <p className="py-10 text-center text-sm text-red-700">The prices did not load. Check your connection and open this page again.</p>;
  const old = list.uploaded_at && Date.now() - Date.parse(list.uploaded_at) > 24 * 3600 * 1000;
  const shown = list.rows.filter((r) => `${r.item_name} ${r.sku_code}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-lg font-extrabold">Daily prices · {city}</h1>
          <p className="text-sm text-slate-600">
            {list.uploaded_at ? `${list.rows.length} products, uploaded ${ist(list.uploaded_at)} by ${list.uploaded_by}. ` : ''}
            These become the target prices when tonight's indent is published. An indent that is already live does not change.
          </p>
          {old && <Badge tone="amber">Not from today: upload today's list</Badge>}
        </div>
        <Button className="shrink-0" onClick={() => setOpen(true)}>
          <Upload className="size-4" /> Upload price list
        </Button>
      </Card>
      {list.rows.length === 0 ? (
        <Empty icon={IndianRupee} title={`No price list for ${city} yet`}>
          Upload the day's list before the night's indent.
        </Empty>
      ) : (
        <Card className="p-4">
          <input className={inputCls} placeholder={`Search ${list.rows.length} products`} value={q} onChange={(e) => setQ(e.target.value)} />
          <PriceTable rows={shown} />
        </Card>
      )}
      {open && <PriceUpload city={city} onClose={() => setOpen(false)} onDone={reload} />}
    </div>
  );
}

function PriceTable({ rows }) {
  return (
    <div className="mt-3 max-h-96 overflow-auto rounded-lg border border-slate-200">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
          <tr>
            <th className="p-2">Product</th>
            <th className="p-2">SKU</th>
            <th className="p-2 text-right">Price</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.sku_code} className="border-t border-slate-100">
              <td className="p-2 font-semibold">{r.item_name}</td>
              <td className="p-2 font-mono text-xs">{r.sku_code}</td>
              <td className="tnum p-2 text-right whitespace-nowrap">
                {inr(r.price)}/{r.unit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PriceUpload({ city, onClose, onDone }) {
  const [busy, run] = useAction();
  const [preview, setPreview] = useState(null);
  const load = async (file) => {
    setPreview(null);
    if (!file) return;
    const form = new FormData();
    form.append('city', city);
    form.append('file', file);
    const r = await run('pv', () => api('/staff/prices/preview', { method: 'POST', form }));
    if (r) setPreview(r);
  };
  const save = async () => {
    const r = await run('go', () => api('/staff/prices', { method: 'POST', body: { city, rows: preview.rows } }), (x) => `${x.saved} prices saved for ${city}`);
    if (!r) return;
    onDone();
    onClose();
  };
  return (
    <Modal title={`Upload price list · ${city}`} onClose={onClose} wide>
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          A CSV file with the columns <code className="rounded bg-slate-100 px-1">sku_code, price</code> (name and unit are optional). In Excel: File, Save As, CSV. It replaces the whole {city} list.
        </p>
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={Boolean(busy)}
          onClick={(e) => (e.target.value = '')} // so the same file, once fixed, can be chosen again
          onChange={(e) => load(e.target.files?.[0])}
          className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-brand-600 file:px-4 file:py-2 file:font-semibold file:text-white"
        />
        {busy === 'pv' && <p className="text-sm text-slate-500">Reading file…</p>}
        {preview && (
          <>
            {preview.errors.length > 0 && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                <b>{preview.errors.length} row(s) rejected. Fix the file and upload it again:</b>
                <ul className="mt-1 list-disc pl-5">
                  {preview.errors.slice(0, 10).map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
            {preview.warnings.length > 0 && (
              <ul className="list-disc rounded-lg border border-amber-200 bg-amber-50 p-3 pl-8 text-sm text-amber-900">
                {preview.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            <PriceTable rows={preview.rows} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button busy={busy === 'go'} disabled={!preview.rows.length || preview.errors.length > 0} onClick={save}>
                Save {preview.rows.length} prices for {city}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
