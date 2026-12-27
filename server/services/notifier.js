// Targeted notifications. Two channels:
//   1. Socket.io 'alert' event to the right room (staff room / one supplier's room) — app open
//   2. Web Push (VAPID) to that user's saved subscriptions — app closed / phone locked
// The old build pushed every alert (including "your quote was approved") to every subscriber.
import * as webpush from 'web-push';
import crypto from 'node:crypto';
import { afterSave } from '../store/index.js';

const PUSH_HOSTS = ['fcm.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com'];

export class Notifier {
  constructor({ store, cfg, log = console, sendPush = webpush.sendNotification }) {
    this.store = store;
    this.cfg = cfg;
    this.log = log;
    this.sendPush = sendPush; // tests pass a stub so no alert goes to a real push service
    this.io = null;
    this.publicKey = '';
  }

  async init() {
    let pub = this.cfg.vapidPublic;
    let priv = this.cfg.vapidPrivate;
    if (!pub || !priv) {
      const meta = this.store.get('meta', 'secrets') || { id: 'secrets' };
      if (!meta.vapid_public) {
        const keys = webpush.generateVAPIDKeys();
        meta.vapid_public = keys.publicKey;
        meta.vapid_private = keys.privateKey;
        await this.store.put('meta', meta);
        this.log.info('[push] Generated VAPID keys and stored them in the database.');
      }
      pub = meta.vapid_public;
      priv = meta.vapid_private;
    }
    webpush.setVapidDetails(this.cfg.vapidSubject, pub, priv);
    this.publicKey = pub;
  }

  attach(io) {
    this.io = io;
  }

  async subscribe(user, subscription) {
    if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) throw new Error('Invalid push subscription');
    // Only browser push services: stops the server being used to call arbitrary hosts (SSRF).
    let host = '';
    try { const u = new URL(subscription.endpoint); host = u.protocol === 'https:' && !u.port ? u.hostname : ''; } catch { /* invalid URL */ }
    if (!PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) throw new Error('Invalid push subscription');
    const id = crypto.createHash('sha256').update(subscription.endpoint).digest('hex').slice(0, 32);
    await this.store.put('subscriptions', {
      id,
      endpoint: subscription.endpoint,
      keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
      user_id: user.id,
      sid: user.sid, // FR-46 AC5: signing out of this login stops these alerts
      role: user.role,
      vendor_id: user.vendor_id || null,
      created_at: new Date().toISOString(),
    });
  }

  async unsubscribe(user, endpoint) {
    const sub = this.store.find('subscriptions', (s) => s.endpoint === endpoint && s.user_id === user.id);
    if (sub) await this.store.remove('subscriptions', sub.id);
  }

  /** FR-37 AC4: with a city, only staff who work in it (Admin always; Sourcing with no city: none, FR-40 AC3). */
  staff(msg, city) {
    afterSave(() => this._staff(msg, city)); // D-017: never announce a change before it is saved
  }
  _staff(msg, city) {
    const c = String(city || '').toLowerCase();
    const works = (role, userId) => {
      const u = this.store.get('users', userId); // read now: a user may have changed cities since connecting
      if (u?.active === false) return false; // FR-43: switched off
      return role === 'ADMIN' || (role === 'SOURCING' && (!c || u?.cities?.[0]?.toLowerCase() === c)); // DS-007: Sourcing works in their first city only
    };
    for (const s of this.io?.sockets.sockets.values() || []) if (works(s.data.user?.role, s.data.user?.id)) s.emit('alert', this._alert(msg));
    this._push((s) => works(s.role, s.user_id), msg);
  }

  vendors(ids, msg) {
    afterSave(() => this._vendors(ids, msg));
  }
  _vendors(ids, msg) {
    const set = new Set(ids);
    if (!set.size) return;
    for (const id of set) this._socket(`vendor:${id}`, msg);
    this._push((s) => s.vendor_id && set.has(s.vendor_id), msg);
  }

  _socket(room, msg) {
    this.io?.to(room).emit('alert', this._alert(msg));
  }
  _alert(msg) {
    return { id: crypto.randomUUID(), at: new Date().toISOString(), severity: msg.severity || 'info', title: msg.title, body: msg.body };
  }

  /** FR-36 AC4: a test alert to the caller's own phones; returns how many the push service accepted and refused. */
  async test(user) {
    const accepted = await Promise.all(this._push((s) => s.user_id === user.id, { title: 'Pluckk alerts are working', body: 'You will get alerts like this even when the app is closed.', tag: 'test' }));
    const sent = accepted.filter(Boolean).length;
    return { sent, failed: accepted.length - sent };
  }

  _push(filter, msg) {
    const subs = this.store.all('subscriptions').filter(filter);
    if (!subs.length) return [];
    const payload = JSON.stringify({ title: msg.title, body: msg.body, tag: msg.tag || undefined, url: '/', severity: msg.severity || 'info' });
    // Fire-and-forget: never block a business action on a phone being reachable.
    // FR-36: every alert here is time-critical (night bidding), so ask for immediate delivery (Android Doze).
    return subs.map((sub) =>
      this.sendPush({ endpoint: sub.endpoint, keys: sub.keys }, payload, { TTL: 3600, urgency: 'high', timeout: 10_000 }).then(() => true, (err) => {
        if (err.statusCode === 404 || err.statusCode === 410) this.store.remove('subscriptions', sub.id).catch(() => {});
        else this.log.warn('[push] send failed', err.statusCode || err.message);
        return false;
      }),
    );
  }
}

export class Mailer {
  constructor(cfg) {
    this.cfg = cfg;
    this.transport = null;
  }
  async init() {
    if (!this.cfg.smtp.url) return false;
    const nodemailer = (await import('nodemailer')).default;
    this.transport = nodemailer.createTransport(this.cfg.smtp.url);
    return true;
  }
  async sendOtp(email, code, ttl) {
    if (!this.transport) throw new Error('SMTP not configured');
    await this.transport.sendMail({
      from: this.cfg.smtp.from,
      to: email,
      subject: `${code} is your Pluckk login code`,
      text: `Your Pluckk procurement login code is ${code}. It expires in ${ttl} minutes. If you did not ask for it, ignore this email.`,
    });
  }
}
