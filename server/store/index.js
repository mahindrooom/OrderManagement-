// Persistence layer. Two interchangeable backends behind one small interface:
//   - JsonStore:  local file, atomic writes (dev / single laptop)
//   - MongoStore: MongoDB Atlas (required in production; Render's disk is wiped on redeploy)
//
// Every collection is cached in memory for fast reads (pilot scale: one DC, tens of
// vendors, ~100 SKUs). Every write is awaited before the API answers, so an action the
// user saw succeed is on disk / in Mongo. The audit trail is append-only and never trimmed.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

export const COLLECTIONS = ['users', 'vendors', 'skus', 'indents', 'subscriptions', 'otps', 'meta', 'applications'];
const AUDIT_CACHE = 500;
// T-031 group commit: writes made inside store.collect() start at once but are awaited by its caller afterwards,
// so the next change need not wait for this one's round trip, and one write can carry several changes.
const group = new AsyncLocalStorage();
/** Run fn once the current change is saved (pushes, alerts, screen updates); dropped if the save fails. Outside a change: now. */
export function afterSave(fn) {
  const g = group.getStore();
  if (g && !g.closed) g.after.push(fn);
  else fn();
}

class BaseStore {
  constructor() {
    this.cache = Object.fromEntries(COLLECTIONS.map((c) => [c, new Map()]));
    this.recentAudit = [];
    this.auditSeq = 0;
  }
  all(col) {
    return [...this.cache[col].values()];
  }
  get(col, id) {
    return this.cache[col].get(id) ?? null;
  }
  find(col, pred) {
    for (const d of this.cache[col].values()) if (pred(d)) return d;
    return null;
  }
  /** Run fn; its writes go into `writes` instead of being awaited one by one. The caller awaits Promise.all(writes). */
  collect(writes, fn) {
    writes.after = [];
    return group.run(writes, async () => {
      try {
        return await fn();
      } finally {
        writes.closed = true; // writes from timers fn started are awaited by their own callers again
      }
    });
  }
  _durable(p) {
    const g = group.getStore();
    if (!g || g.closed) return p;
    p.catch(() => {}); // the group's caller sees the failure
    g.push(p);
  }
  async put(col, doc) {
    if (!doc?.id) throw new Error(`put(${col}) requires doc.id`);
    this.cache[col].set(doc.id, doc);
    await this._durable(this._persist(col, doc));
    return doc;
  }
  /** Many docs in one write (1,700-row product imports would take minutes one by one on Atlas). */
  async putMany(col, docs) {
    for (const d of docs) this.cache[col].set(d.id, d);
    if (docs.length) await this._durable(this._persistMany(col, docs));
  }
  async remove(col, id) {
    this.cache[col].delete(id);
    await this._durable(this._delete(col, id));
  }
  async appendAudit(entry) {
    // Monotonic sequence: exact ordering even when two entries share a millisecond.
    entry.seq = ++this.auditSeq;
    this.recentAudit.push(entry);
    if (this.recentAudit.length > AUDIT_CACHE) this.recentAudit.shift();
    // An audit entry is written only after the changes it describes (earlier writes of the same change) are saved.
    const g = group.getStore();
    const before = g && !g.closed ? Promise.all(g.slice()) : null;
    await this._durable(before ? before.then(() => this._appendAudit(entry)) : this._appendAudit(entry));
  }
}

// ---------------------------------------------------------------- JSON file
class JsonStore extends BaseStore {
  constructor(file) {
    super();
    this.file = file;
    this.kind = 'Local JSON file';
    this.audit = [];
    this._flushing = null;
    this._dirty = false;
  }
  async init() {
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    if (fs.existsSync(this.file)) {
      const raw = JSON.parse(await fsp.readFile(this.file, 'utf8'));
      if (raw.schema !== 2) {
        throw new Error(
          `${this.file} is not a v2 data file. Move it away (the old prototype format is not compatible) and restart.`,
        );
      }
      for (const c of COLLECTIONS) for (const d of raw[c] || []) this.cache[c].set(d.id, d);
      this.audit = raw.audit || [];
      this.auditSeq = this.audit.reduce((m, a) => Math.max(m, a.seq || 0), 0);
      this.recentAudit = this.audit.slice(-AUDIT_CACHE);
    }
  }
  _persist() {
    return this._scheduleFlush();
  }
  _delete() {
    return this._scheduleFlush();
  }
  _persistMany() {
    return this._scheduleFlush();
  }
  _appendAudit(entry) {
    this.audit.push(entry);
    return this._scheduleFlush();
  }
  // Coalesce many writes in the same tick into one atomic file write.
  _scheduleFlush() {
    this._dirty = true;
    if (!this._flushing) {
      this._flushing = new Promise((resolve, reject) => {
        setImmediate(async () => {
          try {
            while (this._dirty) {
              this._dirty = false;
              const snapshot = { schema: 2, saved_at: new Date().toISOString(), audit: this.audit };
              for (const c of COLLECTIONS) snapshot[c] = this.all(c);
              const tmp = `${this.file}.tmp`;
              await fsp.writeFile(tmp, JSON.stringify(snapshot), 'utf8');
              await fsp.rename(tmp, this.file);
            }
            resolve();
          } catch (e) {
            reject(e);
          } finally {
            this._flushing = null;
          }
        });
      });
    }
    return this._flushing;
  }
  async queryAudit({ indentId, type, sku, limit = 100, before, cities } = {}) {
    let rows = this.audit;
    if (cities) rows = rows.filter((r) => cities.includes(r.city_key)); // FR-42 AC1
    if (indentId) rows = rows.filter((r) => r.indent_id === indentId);
    if (type) rows = rows.filter((r) => r.type === type);
    if (sku) rows = rows.filter((r) => r.sku_code === sku);
    if (before) rows = rows.filter((r) => r.at < before);
    return rows.slice(-limit).reverse();
  }
  async close() {
    if (this._flushing) await this._flushing;
  }
}

// ---------------------------------------------------------------- MongoDB
class MongoStore extends BaseStore {
  constructor(uri, dbName) {
    super();
    this.uri = uri;
    this.dbName = dbName;
    this.kind = 'MongoDB';
  }
  async init() {
    const { MongoClient } = await import('mongodb');
    this.client = new MongoClient(this.uri, { serverSelectionTimeoutMS: 10_000 });
    await this.client.connect();
    this.db = this.client.db(this.dbName);
    for (const c of COLLECTIONS) {
      const docs = await this.db.collection(c).find({}).toArray();
      for (const { _id, ...d } of docs) this.cache[c].set(d.id, d);
    }
    this.auditCol = this.db.collection('audit');
    await this.auditCol.createIndex({ at: -1 });
    await this.auditCol.createIndex({ indent_id: 1, at: -1 });
    const recent = await this.auditCol.find({}).sort({ at: -1, seq: -1 }).limit(AUDIT_CACHE).toArray();
    this.auditSeq = recent.reduce((m, a) => Math.max(m, a.seq || 0), 0);
    this.recentAudit = recent.reverse().map(({ _id, ...d }) => d);
  }
  // T-031: one write in flight per record. Changes made meanwhile ride on the next write, which sends the
  // latest copy when it starts, so writes never land out of order and a burst of quotes is a few writes.
  _persist(col, doc) {
    const key = `${col}|${doc.id}`;
    const w = (this.writing ||= new Map()).get(key);
    if (w?.waiting) return w.waiting; // not sent yet: it will carry this change
    const entry = { waiting: null, sending: null };
    entry.waiting = Promise.resolve(w?.sending)
      .catch(() => {})
      .then(() => {
        entry.waiting = null;
        const latest = this.cache[col].get(doc.id);
        if (!latest) return null; // removed meanwhile
        return (entry.sending = this.db.collection(col).replaceOne({ _id: doc.id }, { ...latest, _id: doc.id }, { upsert: true }));
      });
    this.writing.set(key, entry);
    entry.waiting
      .catch(() => {})
      .then(() => entry.sending?.catch(() => {}))
      .then(() => this.writing.get(key) === entry && this.writing.delete(key));
    return entry.waiting;
  }
  /** Run write() after any pending write of these records; later writes of them wait for it (QA T-031 P2/P3). */
  _inOrder(col, ids, write) {
    const map = (this.writing ||= new Map());
    const keys = ids.map((id) => `${col}|${id}`);
    const prior = keys.map((k) => map.get(k)).flatMap((w) => (w ? [w.waiting || w.sending] : []));
    const p = Promise.allSettled(prior).then(write);
    for (const k of keys) {
      const entry = { waiting: null, sending: p };
      map.set(k, entry);
      p.catch(() => {}).then(() => map.get(k) === entry && map.delete(k));
    }
    return p;
  }
  _delete(col, id) {
    return this._inOrder(col, [id], () => this.db.collection(col).deleteOne({ _id: id }));
  }
  _persistMany(col, docs) {
    return this._inOrder(col, docs.map((d) => d.id), () => {
      const live = docs.map((d) => this.cache[col].get(d.id)).filter(Boolean); // latest copies; skip any removed meanwhile
      return live.length ? this.db.collection(col).bulkWrite(live.map((d) => ({ replaceOne: { filter: { _id: d.id }, replacement: { ...d, _id: d.id }, upsert: true } }))) : null;
    });
  }
  _appendAudit(entry) {
    return this.auditCol.insertOne({ ...entry, _id: entry.id });
  }
  async queryAudit({ indentId, type, sku, limit = 100, before, cities } = {}) {
    const q = {};
    if (cities) q.city_key = { $in: cities }; // FR-42 AC1
    if (indentId) q.indent_id = indentId;
    if (type) q.type = type;
    if (sku) q.sku_code = sku;
    if (before) q.at = { $lt: before };
    const rows = await this.auditCol.find(q).sort({ at: -1, seq: -1 }).limit(Math.min(limit, 1000)).toArray();
    return rows.map(({ _id, ...d }) => d);
  }
  async close() {
    await this.client?.close();
  }
}

export async function createStore(cfg) {
  const store = cfg.mongoUri ? new MongoStore(cfg.mongoUri, cfg.mongoDb) : new JsonStore(cfg.dataFile);
  await store.init();
  return store;
}
