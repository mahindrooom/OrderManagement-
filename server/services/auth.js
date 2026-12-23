// Email OTP login (closes FR-03 / BRD risk #1: the old login trusted whatever email was typed,
// and its "token" was unsigned base64 that anyone could forge).
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { AppError, newId } from './engine.js';

export function resolveRole(email, cfg) {
  const e = String(email || '').trim().toLowerCase();
  if (cfg.adminEmails.includes(e)) return 'ADMIN';
  if (cfg.sourcingEmails.includes(e)) return 'SOURCING';
  return 'VENDOR';
}

const hash = (secret, email, code) => crypto.createHmac('sha256', secret).update(`${email}:${code}`).digest('hex');

export class Auth {
  constructor({ store, cfg, mailer, engine, log = console, fetchJwks = fetchGoogleJwks }) {
    this.store = store;
    this.cfg = cfg;
    this.mailer = mailer;
    this.engine = engine;
    this.log = log;
    this.secret = cfg.jwtSecret;
    this.fetchJwks = fetchJwks;
  }

  /** FR-43 (D-020): the env lists first; an email an Admin added on the Team tab is Sourcing. */
  roleOf(email) {
    const role = resolveRole(email, this.cfg);
    if (role !== 'VENDOR') return role;
    return this.store.find('users', (u) => u.email === email && u.added_by_admin) ? 'SOURCING' : role;
  }
  _isStaffDomain(email) {
    return this.cfg.staffDomains.includes(email.split('@')[1]);
  }
  /** FR-43 AC4: someone at Pluckk is sent to an Admin, everyone else to supplier onboarding. */
  _noAccess(email) {
    return new AppError(403, this._isStaffDomain(email) ? 'You do not have access yet. Ask an Admin to add you to the Sourcing team.' : 'This email is not registered as a Pluckk supplier. Ask the Pluckk sourcing team to onboard you.');
  }
  _staffBlocked(email) {
    if (this.store.find('users', (u) => u.email === email)?.active === false) throw new AppError(403, 'Your Pluckk login is switched off. Ask an Admin.');
  }

  async init() {
    // D-020: before it, any staff-domain email was Sourcing; those users keep their access. Once only.
    if (!this.store.get('meta', 'sourcing_by_admin')) {
      for (const u of this.store.all('users').filter((x) => x.role === 'SOURCING' && !x.added_by_admin && this._isStaffDomain(x.email)))
        await this.store.put('users', { ...u, added_by_admin: true });
      await this.store.put('meta', { id: 'sourcing_by_admin' });
    }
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
    if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) throw new AppError(400, 'Enter a valid email address'); // T-032: linear-time check (old one stalled the server)
    const role = this.roleOf(email);
    if (role !== 'VENDOR') this._staffBlocked(email);
    if (role === 'VENDOR') {
      const v = this.store.find('vendors', (x) => x.email === email);
      if (!v) throw this._noAccess(email);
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
    return this._startSession(email, 'email code');
  }

  /** FR-31 (D-006): one-tap demo account (no passcode), until Google sign-in is set up. */
  async loginDemo(rawEmail) {
    if (!this.cfg.demoLogins.length) throw new AppError(403, 'Demo login is turned off.');
    const email = String(rawEmail || '').trim().toLowerCase();
    if (!this.cfg.demoLogins.includes(email)) throw new AppError(401, 'Not a demo account.');
    return this._startSession(email, 'demo login');
  }

  /** FR-03 (D-004): sign in with a Google ID token that we verify ourselves (no Google library). */
  async loginWithGoogle(credential) {
    if (!this.cfg.googleClientId) throw new AppError(503, 'Google sign-in is not configured (GOOGLE_CLIENT_ID).');
    const raw = String(credential || '');
    const header = jwt.decode(raw, { complete: true })?.header;
    let jwk = header && (await this._googleKeys()).find((k) => k.kid === header.kid);
    if (header && !jwk) jwk = (await this._googleKeys(true)).find((k) => k.kid === header.kid);
    if (!jwk) throw new AppError(401, 'Google sign-in failed. Please try again.');
    let claims;
    try {
      claims = jwt.verify(raw, crypto.createPublicKey({ key: jwk, format: 'jwk' }), {
        algorithms: ['RS256'],
        audience: this.cfg.googleClientId,
        issuer: ['accounts.google.com', 'https://accounts.google.com'],
      });
    } catch {
      throw new AppError(401, 'Google sign-in failed. Please try again.');
    }
    // The role comes from the email, so only an email Google has verified may be used.
    if (claims.email_verified !== true || !claims.email) throw new AppError(401, 'This Google account has no verified email.');
    const email = String(claims.email).toLowerCase();
    // A personal Google account can carry a verified @pluckk address without being a Workspace user.
    if (this._isStaffDomain(email) && claims.hd !== email.split('@')[1])
      throw new AppError(403, 'Use your Pluckk Google Workspace account to sign in.');
    const existing = this.store.find('users', (u) => u.email === email);
    if (existing?.google_sub && existing.google_sub !== claims.sub) throw new AppError(403, 'This email is linked to a different Google account.');
    const isUnknownSupplier = this.roleOf(email) === 'VENDOR' && !this.store.find('vendors', (v) => v.email === email);
    if (isUnknownSupplier) throw this._isStaffDomain(email) ? this._noAccess(email) : this._applicationState(email, claims.sub);
    return this._startSession(email, 'google', { google_sub: claims.sub });
  }

  /** FR-32: what an unknown supplier sees after Google sign-in (no session is created). */
  _applicationState(email, sub) {
    const app = this.engine.latestApplication(email);
    if (app?.status === 'PENDING')
      return new AppError(403, 'Your supplier application is being reviewed by Pluckk. You can sign in once it is approved.', { application: { status: 'PENDING', email, name: app.name, submitted_at: app.created_at } }); // email: FR-34 AC3 form link
    const pass = jwt.sign({ purpose: 'apply', email, sub }, this.secret, { expiresIn: '30m' });
    const rejected = app?.status === 'REJECTED' ? { previous: { status: 'REJECTED', reason: app.review_note } } : {};
    return new AppError(403, 'This Google account is not a Pluckk supplier yet. Fill in the application to request access.', { application: { status: 'NONE', email, apply_token: pass, ...rejected } });
  }

  /** FR-32 AC2: the apply pass proves the email was verified by Google moments ago. */
  submitApplication(applyToken, form) {
    let claims;
    try {
      claims = jwt.verify(String(applyToken || ''), this.secret, { algorithms: ['HS256'] });
    } catch {
      throw new AppError(401, 'This application link has expired. Sign in with Google again.');
    }
    if (claims.purpose !== 'apply') throw new AppError(401, 'This application link has expired. Sign in with Google again.');
    if (this.cfg.vendorFormUrl && form?.vendor_form_submitted !== true) throw new AppError(400, 'Fill and submit the Pluckk vendor onboarding form first, then tick the box.'); // FR-34
    return this.engine.submitApplication(claims.email, claims.sub, form || {});
  }

  /** Google's signing keys (JWK), cached for as long as Google's Cache-Control allows. */
  async _googleKeys(force = false) {
    if (!force && this._jwks && Date.now() < this._jwks.until) return this._jwks.keys;
    const { keys, maxAge } = await this.fetchJwks();
    this._jwks = { keys, until: Date.now() + maxAge * 1000 };
    return keys;
  }

  async _startSession(email, via, extra = {}) {
    const role = this.roleOf(email);
    if (role !== 'VENDOR') this._staffBlocked(email);
    let user = this.store.find('users', (u) => u.email === email);
    const vendor = role === 'VENDOR' ? this.store.find('vendors', (v) => v.email === email) : null;
    if (role === 'VENDOR' && (!vendor || vendor.active === false))
      throw this._noAccess(email);
    const now = new Date().toISOString();
    user = {
      ...(user || {}),
      ...extra,
      id: user?.id || newId('u'),
      email,
      name: user?.name || vendor?.name || email.split('@')[0],
      role,
      vendor_id: vendor?.id || null,
      created_at: user?.created_at || now,
      last_login_at: now,
    };
    await this.store.put('users', user);
    await this.engine.audit(user, 'LOGIN', { title: `${role.toLowerCase()} login (${via}): ${email}`, city: role === 'ADMIN' ? null : (vendor?.cities?.[0] ?? user.cities?.[0] ?? null) }); // FR-42 AC1
    return { token: this.issue(user), user: publicUser(user) };
  }

  /** FR-46 AC5 (D-019): sign out ends this login (`user.sid`) and its phone alerts (`endpoint`: also ones saved without a sid); `all` ends every login of the user. */
  async logout(user, { all = false, endpoint } = {}) {
    const u = this.store.get('users', user.id);
    const now = Date.now();
    // An ended login id is remembered until its newest possible token has expired.
    const live = Object.entries(u?.ended_logins || {}).filter(([, until]) => until > now);
    const ended_logins = all ? {} : Object.fromEntries([...live, [user.sid, now + this.cfg.sessionHours * 3600_000]]);
    if (u) await this.store.put('users', { ...u, ended_logins, session_v: (u.session_v || 0) + (all ? 1 : 0) });
    for (const s of this.store.all('subscriptions').filter((x) => x.user_id === user.id && (all || x.sid === user.sid || x.endpoint === endpoint))) await this.store.remove('subscriptions', s.id); // T-032: no alerts to a signed-out phone
    this.onSignOut?.(); // open screens of the ended logins close now, not at their next update
    return { ok: true };
  }

  /** A session token; /auth/me re-issues it (same `sid`) so a login stays while the app is used (FR-46 AC3). */
  issue(user) {
    return jwt.sign({ sub: user.id, v: user.session_v || 0, sid: user.sid || newId('s') }, this.secret, { expiresIn: `${this.cfg.sessionHours}h` });
  }

  /** Resolve a bearer token to the current user; role is re-derived every time so allow-list edits apply immediately. */
  userFromToken(token) {
    if (!token) return null;
    try {
      const { sub, purpose, v, iat, sid = `iat_${iat}` } = jwt.verify(token, this.secret, { algorithms: ['HS256'] });
      if (purpose) return null; // an apply pass (FR-32) is never a session
      const user = this.store.get('users', sub);
      if (!user) return null;
      if ((v || 0) !== (user.session_v || 0)) return null; // FR-46 AC3: logins from before a switch-off stay ended
      if (user.ended_logins?.[sid]) return null; // FR-46 AC5: signed out on this device
      const role = this.roleOf(user.email);
      if (role !== 'VENDOR' && user.active === false) return null; // FR-43: switched off by Admin
      if (role === 'VENDOR') {
        const v = this.store.find('vendors', (x) => x.email === user.email);
        if (!v || v.active === false) return null;
        return { ...user, role, vendor_id: v.id, name: v.name, sid };
      }
      return { ...user, role, vendor_id: null, sid };
    } catch {
      return null;
    }
  }
}

async function fetchGoogleJwks() {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/certs', { signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!res?.ok) throw new AppError(503, 'Could not reach Google to check the sign-in. Try again.');
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') || '')?.[1] || 3600);
  return { keys: (await res.json()).keys || [], maxAge };
}

export const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, vendor_id: u.vendor_id || null });
