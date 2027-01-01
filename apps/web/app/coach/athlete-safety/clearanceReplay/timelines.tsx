/**
 * The clearance replay: the generator and driver posted on #3028 (comment 8064633439), which made its 123 aimed and
 * 366 general timelines. Used by replay.fuzz.tsx (the totals) and by ../clearanceTimelines.test.tsx (fixed cases).
 *
 * Changed here, and nothing else: types; the generator's modes those totals do not use are gone; the badge names
 * not seen in them ("pending", "restricted", "no record") are known; each clearance answer carries the server's
 * time, `sent + latency * up`, the moment the generator already read the server's state at (a fixed case can set
 * that clock back, or send another `stamp`); a url that is neither a hold nor a clearance read goes to `env.other`,
 * and `env.open` runs before the clock starts, so the fixed cases can drive the whole page. A confirming read is
 * counted as an end-date read ('E'), as the comment warned.
 */
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { type ComponentType, StrictMode } from 'react';

export const T0 = Date.parse('2026-10-01T17:00:00Z');
/** The server's state from `from` on: a status, and its end date. All times are milliseconds after T0. */
export interface Phase { from: number; status: string; end: number | null }
/** One reply: `l` ms to arrive (null: never), evaluated by the server at that fraction `up` of it. */
export interface Reply { l: number | null; up: number; /** true: 500. */ fail?: boolean | 401 | 403; /** The answer's `evaluatedAt`, when it is not the server's time. */ stamp?: unknown }
export interface Timeline {
  dur: number;
  tl: Phase[];
  returns: number[];
  strict?: boolean;
  lat: (kind: 'R' | 'E', sent: number, n: number) => Reply;
  /** How far off the server's clock is when it evaluates an answer at `t`: its stamp and "expired" both go by it. */
  serverClock?: (t: number) => number;
  other?: (url: string, init?: RequestInit) => Promise<unknown>;
  open?: () => Promise<void>;
}
export interface Sent { id: number; kind: 'R' | 'E'; sent: number; land: number | null; ans: string; endsAt: number | null; aborted: boolean }
export interface Shown { t: number; s: string; id: number | null }

/** What the server holds at `t`: the truth a badge is measured against. `clock`: its own time then, which "expired" goes by. */
export function truth(tl: Phase[], t: number, clock = t): { p: Phase; st: string } {
  let p = tl[0];
  for (const q of tl) if (q.from <= t) p = q;
  return { p, st: p.status === 'cleared' && p.end !== null && p.end <= clock ? 'cleared_expired' : p.status };
}

/** The route's form of `ms` after T0, to the microsecond. */
export function serverTime(ms: number): string {
  const micros = Math.round(ms * 1000);
  const whole = Math.floor(micros / 1000);
  return `${new Date(T0 + whole).toISOString().slice(0, -1)}${String(micros - whole * 1000).padStart(3, '0')}Z`;
}

const day = (n: number) => new Date(Date.UTC(2000, 0, 1 + n, 17)).toISOString();
const LABELS: Record<string, string> = {
  cleared: 'cleared', 'not cleared': 'not_cleared', 'clearance expired': 'cleared_expired', unavailable: 'unavailable',
  pending: 'pending', restricted: 'restricted', 'no record': 'no_record',
};

/** Renders `Component` over the timeline and logs every change of the clearance badge, looked at every 500 ms. */
export async function run(Component: ComponentType<{ athleteId: string; name: string }>, env: Timeline) {
  jest.useFakeTimers();
  jest.setSystemTime(T0);
  const reqs: Sent[] = [];
  let expectReturn = false;
  const now = () => Date.now() - T0;
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (url.includes('training-holds')) {
      expectReturn = true;
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, holds: [] }) });
    }
    if (env.other && !url.includes('medical-status')) return env.other(url, init);
    const kind = expectReturn ? 'R' : 'E';
    expectReturn = false;
    if (kind === 'R') reqs.forEach((r) => { if (r.kind === 'R' && (r.land === null || r.land > now())) r.aborted = true; });
    const sent = now();
    const id = reqs.length + 1;
    const reply = env.lat(kind, sent, id);
    const { l, up, fail } = reply;
    const at = sent + (l ?? 0) * up;
    const clock = at + (env.serverClock?.(at) ?? 0);
    const { p, st } = truth(env.tl, at, clock);
    reqs.push({ id, kind, sent, land: l === null ? null : sent + l, ans: fail ? 'unavailable' : st, endsAt: p.end, aborted: false });
    if (l === null) return new Promise(() => undefined);
    const body = {
      ok: true,
      status: {
        athlete_id: 'a', status: p.status, effective_at: day(id),
        expires_at: p.end === null ? null : new Date(T0 + p.end).toISOString(),
      },
      effectiveStatus: st,
      evaluatedAt: 'stamp' in reply ? reply.stamp : serverTime(clock),
    };
    return new Promise((resolve) => {
      setTimeout(() => resolve({ ok: !fail, status: fail === true ? 500 : fail || 200, json: async () => body }), l);
    });
  }) as unknown as typeof fetch;
  const element = <Component athleteId="a" name="A" />;
  const view = render(env.strict ? <StrictMode>{element}</StrictMode> : element);
  const log: Shown[] = [];
  const returns = [...env.returns];
  const look = () => {
    const badge = document.querySelector('[data-clearance] .badge');
    const glyph = badge?.querySelector('i')?.textContent ?? '';
    const s = badge ? LABELS[(badge.textContent ?? '').slice(glyph.length)] ?? '?' : 'blank';
    // Each answer's `effective_at` is a day of its own, so "since" says which answer is on screen.
    const m = /since (\d+)\/(\d+)\/(\d+)/.exec(document.querySelector('[data-clearance]')?.textContent ?? '');
    const id = m && s !== 'unavailable'
      ? Math.round((Date.UTC(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[1] - 1, +m[2]) - Date.UTC(2000, 0, 1)) / 864e5)
      : null;
    const last = log[log.length - 1];
    if (!last || last.s !== s || last.id !== id) log.push({ t: now(), s, id });
  };
  if (env.open) await env.open();
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  look();
  while (now() < env.dur) {
    if (returns.length && returns[0] <= now()) {
      returns.shift();
      await act(async () => { fireEvent(window, new Event('focus')); await jest.advanceTimersByTimeAsync(0); });
      look();
    }
    await act(async () => { await jest.advanceTimersByTimeAsync(500); });
    look();
  }
  view.unmount();
  const before = reqs.length;
  await act(async () => { await jest.advanceTimersByTimeAsync(120_000); });
  const after = reqs.length - before;
  cleanup();
  jest.useRealTimers();
  return { log, reqs, after };
}

/** Milliseconds for which "cleared" was on screen while the server held something else, unavoidable delay included. */
export function untrueCleared(log: Shown[], env: Pick<Timeline, 'tl' | 'dur'>, from = 0): number {
  let ms = 0;
  log.forEach((shown, i) => {
    for (let t = shown.t; t < (log[i + 1]?.t ?? env.dur); t += 500) {
      if (t >= from && shown.s === 'cleared' && truth(env.tl, t).st !== 'cleared') ms += 500;
    }
  });
  return ms;
}

function rng(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One generated timeline. `healT`: two end dates seconds apart (the aimed ones). `fail`: general, 15% failed reads. */
export function generate(seed: number, mode: 'healT' | 'fail'): Timeline {
  if (mode === 'healT') {
    const r = rng(seed * 104729 + 7);
    const h = (a: number, b: number) => Math.round((a + r() * (b - a)) * 2) * 500;
    const D2 = 60e3 + h(5, 20);
    const a = h(50, 59.5);
    const b = h(61, Math.max(61.5, D2 / 1000 - 0.5));
    const mid = h(61, 80);
    const tl: Phase[] = [
      { from: -1e9, status: 'cleared', end: 60e3 }, { from: 30e3, status: 'cleared', end: D2 },
      { from: 59.8e3, status: 'not_cleared', end: null }, { from: 61e3, status: 'cleared', end: r() < 0.5 ? null : h(90, 300) },
    ];
    if (r() < 0.5) tl.push({ from: mid + 2e3, status: 'not_cleared', end: null }, { from: 110e3, status: 'cleared', end: null });
    const L = [300, 60137 - a + h(0, 3), h(4, 30) + 137, h(5, 40) + 137, h(1, 14) + 137];
    const f5 = r() < 0.7;
    const U = [0.5, 0, 0, r() * 0.4, r()];
    return {
      dur: 260e3, tl, returns: [a, b, 200e3],
      lat: (_kind, s, n) => (s >= 120e3 || n > 5 ? { l: 300, up: 0.5 } : { l: L[n - 1], up: U[n - 1], fail: n === 5 && f5 }),
    };
  }
  const r = rng(seed * 7919 + 13);
  const sec = (a: number, b: number) => Math.round((a + r() * (b - a)) * 2) * 500;
  const tl: Phase[] = [{ from: -1e9, status: 'cleared', end: sec(20, 80) }];
  let t = 0;
  const k = Math.floor(r() * 4);
  for (let i = 0; i < k; i += 1) {
    t += sec(5, 70);
    const x = r();
    tl.push(x < 0.4 ? { from: t, status: 'not_cleared', end: null } : { from: t, status: 'cleared', end: r() < 0.3 ? null : t + sec(5, 150) });
  }
  const returns: number[] = [];
  t = 0;
  const nr = Math.floor(r() * 6);
  for (let i = 0; i < nr; i += 1) { t += sec(2, 50); returns.push(t); }
  const pn = r() * 0.4;
  const max = [5, 20, 40, 60][Math.floor(r() * 4)];
  const strict = seed % 5 === 0;
  return {
    dur: 260e3, tl, returns, strict,
    lat: (kind, s, n) => {
      if (n <= (strict ? 2 : 1)) return { l: 300, up: 0.5 };
      const q = rng(seed * 31 + s * 17 + (kind === 'R' ? 1 : 2));
      q();
      const a = q();
      const b = q();
      const c = q();
      const f = q();
      return { l: a < pn ? null : Math.round(b * max * 1000) + 137, up: c, fail: f < 0.15 };
    },
  };
}
