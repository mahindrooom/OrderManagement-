// IST helpers. Server clocks run in UTC on most hosts; all business times are IST (UTC+5:30).
const IST_OFFSET_MS = 330 * 60 * 1000;

export function parseHHMM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return { h, min };
}

/** Next occurrence of HH:MM IST strictly after `fromMs`. */
export function nextIstTime(hhmm, fromMs = Date.now()) {
  const t = parseHHMM(hhmm);
  if (!t) throw new Error(`Invalid time "${hhmm}", expected HH:MM`);
  const ist = new Date(fromMs + IST_OFFSET_MS);
  let candidate = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), t.h, t.min) - IST_OFFSET_MS;
  if (candidate <= fromMs) candidate += 24 * 3600 * 1000;
  return candidate;
}

/** "YYYY-MM-DD" business date in IST. */
export function istDate(ms = Date.now()) {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** "YYYY-MM-DD HH:MM:SS" in IST (FR-53). */
export function istDateTime(ms) {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
}

export function fmtIst(ms) {
  return new Date(ms).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}
