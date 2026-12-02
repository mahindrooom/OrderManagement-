// Email OTP login (closes FR-03 / BRD risk #1: the old login trusted whatever email was typed,
// and its "token" was unsigned base64 that anyone could forge).
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { AppError, newId } from './engine.js';

export function resolveRole(email, cfg) {
  const e = String(email || '').trim().toLowerCase();
  if (cfg.adminEmails.includes(e)) return 'ADMIN';
  const domain = e.split('@')[1] || '';
  if (cfg.staffDomains.includes(domain)) return 'SOURCING';
  return 'VENDOR';
}

const hash = (secret, email, code) => crypto.createHmac('sha256', secret).update(`${email}:${code}`).digest('hex');

export class Auth {
  constructor({ store, cfg, mailer, engine, log = console }) {
    this.store = store;
    this.cfg = cfg;
    this.mailer = mailer;
    this.engine = engine;
    this.log = log;
    this.secret = cfg.jwtSecret;
  }

  async init() {
    if (!this.secret) {
      const meta = this.store.get('meta', 'secrets') || { id: 'secrets' };
      if (!meta.jwt_secret) {
        meta.jwt_secret = crypto.randomBytes(48).toString('base64url');
        await this.store.put('meta', meta);
        if (this.cfg.isProd) this.log.warn('[auth] JWT_SECRET not set; generated one and stored it in the database.');
      }
      this.secret = meta.jwt_secret;
    }
  }

  async requestOtp(rawEmail) {
    const email = String(rawEmail || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError(400, 'Enter a valid email address');
    const role = resolveRole(email, this.cfg);
    if (role === 'VENDOR') {
      const v = this.store.find('vendors', (x) => x.email === email);
      if (!v) throw new AppError(403, 'This email is not registered as a Pluckk supplier. Ask the Pluckk sourcing team to onboard you.');
      if (v.active === false) throw new AppError(403, 'This supplier account is inactive. Contact Pluckk sourcing.');
    }
    const prev = this.store.get('otps', email);
    const now = Date.now();
    if (prev && now - prev.sent_at < this.cfg.otpResendSeconds * 1000)
      throw new AppError(429, `Please wait ${Math.ceil((this.cfg.otpResendSeconds * 1000 - (now - prev.sent_at)) / 1000)}s before requesting another code`);
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    await this.store.put('otps', { id: email, hash: hash(this.secret, email, code), sent_at: now, expires_at: now + this.cfg.otpTtlMinutes * 60_000, attempts: 0 });

    let delivered = false;
    if (this.mailer) {
      try {
        await this.mailer.sendOtp(email, code, this.cfg.otpTtlMinutes);
        delivered = true;
      } catch (e) {
        this.log.error('[auth] OTP email failed:', e.message);
      }
    }
    if (!delivered && !this.cfg.otpDevEcho) {
      await this.store.remove('otps', email);
      throw new AppError(503, 'Could not send the login code. Ask an admin to check the SMTP settings.');
    }
    if (!delivered) this.log.info(`[auth] DEV OTP for ${email}: ${code}`);
    return { sent: true, role, ...(delivered ? {} : { dev_code: code }) };
  }

  async verifyOtp(rawEmail, rawCode) {
    const email = String(rawEmail || '').trim().toLowerCase();
    const code = String(rawCode || '').trim();
    const rec = this.store.get('otps', email);
    if (!rec || Date.now() > rec.expires_at) throw new AppError(401, 'Code expired. Request a new one.');
    if (rec.attempts >= this.cfg.otpMaxAttempts) throw new AppError(429, 'Too many wrong attempts. Request a new code.');
    const ok = crypto.timingSafeEqual(Buffer.from(rec.hash), Buffer.from(hash(this.secret, email, code)));
    if (!ok) {
      await this.store.put('otps', { ...rec, attempts: rec.attempts + 1 });
      throw new AppError(401, 'Incorrect code');
    }
    await this.store.remove('otps', email);

    const role = resolveRole(email, this.cfg);
    let user = this.store.find('users', (u) => u.email === email);
    const vendor = role === 'VENDOR' ? this.store.find('vendors', (v) => v.email === email) : null;
    if (role === 'VENDOR' && !vendor) throw new AppError(403, 'Supplier account not found');
    const now = new Date().toISOString();
    user = {
      id: user?.id || newId('u'),
      email,
      name: user?.name || vendor?.name || email.split('@')[0],
      role,
      vendor_id: vendor?.id || null,
      created_at: user?.created_at || now,
      last_login_at: now,
    };
    await this.store.put('users', user);
    await this.engine.audit(user, 'LOGIN', { title: `${role.toLowerCase()} login: ${email}` });
    const token = jwt.sign({ sub: user.id }, this.secret, { expiresIn: `${this.cfg.sessionHours}h` });
    return { token, user: publicUser(user) };
  }

  /** Resolve a bearer token to the current user; role is re-derived every time so allow-list edits apply immediately. */
  userFromToken(token) {
    if (!token) return null;
    try {
      const { sub } = jwt.verify(token, this.secret);
      const user = this.store.get('users', sub);
      if (!user) return null;
      const role = resolveRole(user.email, this.cfg);
      if (role === 'VENDOR') {
        const v = this.store.find('vendors', (x) => x.email === user.email);
        if (!v || v.active === false) return null;
        return { ...user, role, vendor_id: v.id, name: v.name };
      }
      return { ...user, role, vendor_id: null };
    } catch {
      return null;
    }
  }
}

export const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, vendor_id: u.vendor_id || null });
