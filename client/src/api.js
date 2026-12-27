import { useEffect, useRef, useState, useCallback } from 'react';
import { io } from 'socket.io-client';

// FR-46 (D-011): the session is remembered on the device (localStorage) like any app; all tabs share it.
export const KEY = 'pluckk_session_v2';
export const session = {
  get() {
    try {
      return JSON.parse(localStorage.getItem(KEY));
    } catch {
      return null;
    }
  },
  set(s) {
    localStorage.setItem(KEY, JSON.stringify(s));
  },
  clear() {
    localStorage.removeItem(KEY);
  },
};

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => (onUnauthorized = fn);

export async function api(path, { method = 'GET', body, form } = {}) {
  const s = session.get();
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...(s?.token ? { authorization: `Bearer ${s.token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: form || (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && s?.token) onUnauthorized();
  // Keep the response body on the error: some refusals carry data the screen needs (FR-32 application state).
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { data, status: res.status });
  return data;
}

export async function download(path, filename) {
  const s = session.get();
  const res = await fetch(`/api${path}`, { headers: { authorization: `Bearer ${s?.token}` } });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Download failed');
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Live board over Socket.io with REST fallback. Refetches when the tab becomes visible again,
 * because mobile browsers silently drop sockets in the background.
 */
export function useLiveBoard(restPath, onAlert, city) {
  const [board, setBoard] = useState(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState(null);
  const alertRef = useRef(onAlert);
  alertRef.current = onAlert;

  const reload = useCallback(async () => {
    try {
      setBoard(await api(city ? `${restPath}?city=${encodeURIComponent(city)}` : restPath)); // FR-37
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  }, [restPath, city]);

  useEffect(() => {
    const s = session.get();
    const socket = io({ auth: { token: s?.token, city }, transports: ['websocket', 'polling'] });
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', (reason) => {
      setConnected(false);
      if (reason === 'io server disconnect') socket.connect(); // this login has ended: the refusal below shows the login page (FR-46 AC5)
    });
    socket.on('connect_error', (e) => {
      setConnected(false);
      if (e.message === 'unauthorized') onUnauthorized();
    });
    socket.on('board', (b) => setBoard(b));
    socket.on('alert', (a) => alertRef.current?.(a));
    reload();
    const vis = () => {
      if (document.visibilityState === 'visible') {
        socket.connected ? socket.emit('refresh') : socket.connect();
      }
    };
    document.addEventListener('visibilitychange', vis);
    return () => {
      document.removeEventListener('visibilitychange', vis);
      socket.close();
    };
  }, [reload, city]);

  return { board, connected, error, reload };
}

// ---------------------------------------------------------------- web push
const b64ToBytes = (b64) => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

export function pushSupport() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    const ios = /iphone|ipad/i.test(navigator.userAgent);
    return { ok: false, reason: ios ? 'On iPhone, tap Share → Add to Home Screen, then open Pluckk from the home screen to allow alerts.' : 'This browser cannot show lock-screen alerts. Open the link in Chrome, or install the app.' };
  }
  return { ok: true, permission: Notification.permission };
}

/** FR-36 AC5: this phone's registration, made again if it belongs to a different server key (alerts to it would be refused). */
async function subscription(reg) {
  const key = b64ToBytes((await api('/push/public-key')).publicKey);
  const sub = await reg.pushManager.getSubscription();
  const used = sub?.options?.applicationServerKey;
  if (sub && (!used || new Uint8Array(used).join() === key.join())) return sub;
  await sub?.unsubscribe();
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

export async function enablePush() {
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications are blocked. Allow them in your browser/site settings.');
  const sub = await subscription(reg);
  await api('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
  return true;
}

/** FR-36: re-link this phone's existing subscription to whoever is signed in now (shared phones). */
export async function syncPush() {
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    if (!(await reg?.pushManager.getSubscription()) || Notification.permission !== 'granted') return;
    const sub = await subscription(reg);
    await api('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
  } catch {
    /* best effort */
  }
}

/** This device's push endpoint, so a sign-out can stop its alerts (FR-46 AC5). */
export async function pushEndpoint() {
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    return (await reg?.pushManager.getSubscription())?.endpoint;
  } catch {
    return undefined;
  }
}

export async function hasPushSubscription() {
  try {
    const reg = await navigator.serviceWorker.getRegistration('/sw.js');
    return Boolean(await reg?.pushManager.getSubscription()) && Notification.permission === 'granted';
  } catch {
    return false;
  }
}
