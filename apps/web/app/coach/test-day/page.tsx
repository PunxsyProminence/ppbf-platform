'use client';

import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import RoleStandaloneView from '@/components/RoleStandaloneView';
import { useRoomLook } from '@/components/look/roomLook';
import { playGymSound } from '@/components/useGymSound';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateNumeric, formatGymTimeOfDay, gymDayIso } from '@/src/lib/gymTime';
import { refusalWords } from '@/src/lib/serverRefusalWords';
import { subscribeSessionChange } from '@/src/lib/sessionChanged';

import s from './TestTable.module.css';

// THE QUARTERLY TEST DAY (OD-2026-10-17-026: "A: 20-m shuttle (Rec.)", and
// (b) the coach-entered standing height; the jumps as OD-2026-10-04-020 rules
// them, CMJ height and broad jump, best of 3, either or both). One coach
// records the group's numbers for one date in one save.
//
// A BLANK BOX IS "NOT TESTED": nothing is sent for it, and an athlete with
// every box blank is left off the save. The server writes every filled box or
// none, so a refusal never leaves half a test day behind. The page checks the
// same bounds as the server first, naming the athlete and the box.
//
// ONE SAVE KEY UNTIL THE SERVER SAYS WHAT HAPPENED. The key is kept from the
// first press until a 2xx answer, so a retry after a lost reply -- even one
// where the coach fixed a box or added an athlete -- is the SAME save: the
// server writes what is new, never a second copy, and names any earlier box
// this form no longer carries. A 409 means an earlier press landed with other
// numbers: the first numbers are kept, the boxes clear and nothing is resent.
// One 409 is different: it says the sign-in changed, and keeps the numbers and
// what was held (DF-05), with the roster taken off the screen until it is read again.
// A refusal (4xx) drops the key only if no earlier press on it went unanswered.
// Each test date has its own key (25D-F8): a press on another date is that
// date's own save, because the server's save ids do not hold the date and would
// answer it from the first date's save. An unanswered date keeps its key while
// other dates are pressed, so going back to it is still the same save. The page
// opens on an unanswered date, not today, and says so before any press, so that
// retyping after a reload cannot put the same numbers on a second date. It goes
// on saying so after that save is settled, until the coach changes the date.
// If an unanswered date is after this device's today, the clock is in doubt: the
// page says so and opens on no date, so the coach picks one (DF-02).
//
// HELD SAVES BELONG TO ONE COACH AT ONE GYM (DF-03). Coaches share a tablet and a
// tab, so they are stored under a hash of the signed-in account and gym (an account
// id is often a sign-in email, so it is never written there), and who is signed
// in is asked again before each send. The save says whose form it is, and the
// route refuses it if the sign-in has changed since (DF-05). The next coach never sees, sends or settles
// them; they are still there when the first coach signs back in on this tab.
//
// Staff only: the route refuses everyone but a coach or admin seat of the gym,
// the roster is read only inside the role gate, and this page offers only the
// athletes the route will record for. Heights go to the staff-only height
// record; jumps and the shuttle go to each athlete's own testing history.
// The 55px tap floor comes from this route's layout (KioskSurface). All
// wording here is PROPOSED.
//
// WHOSE NUMBERS (lane 6C7, U2-6c; app scrub CF-13; Overwatch Q3 = A on #2043).
// The list was every athlete the coach can record for, with no way to see only
// tonight's class. One choice now narrows it: "Everyone you can record for"
// (the default, the list as it was) or one class held on the test date. A class
// shows its registered athletes and anyone marked Present on it, and only those
// the route will record for. It is read from GET /api/pilot/scheduler, the read
// /schedule already makes for the same reader, so no new route and nothing new
// is shown. A class is offered only when that read gives it at least one such
// athlete: a coach is not sent the register of a class they do not run, and a
// choice that could only show nobody is not offered. A failed class read says
// so and leaves everyone listed. An athlete with a number typed stays listed
// whatever is chosen, so nothing typed is ever hidden or sent unseen.

interface RosterAthlete { athlete_id: string; full_name?: string }

interface TestDayClass { class_id: string; title: string; start_at: string; end_at: string; status: string }
/** The scheduler read, as Test Day uses it: the classes, and who each has registered or Present. */
interface ClassRead { classes: TestDayClass[]; members: Map<string, Set<string>> }

/** null when the answer cannot be read as a schedule: the page then says the classes could not be loaded. */
function classRead(payload: unknown): ClassRead | null {
  if (!payload || typeof payload !== 'object') return null;
  const { classes, registrations, attendance } = payload as Record<string, unknown>;
  if (!Array.isArray(classes) || !Array.isArray(registrations) || !Array.isArray(attendance)) return null;
  const members = new Map<string, Set<string>>();
  const add = (classId: unknown, athleteId: unknown) => {
    if (typeof classId !== 'string' || typeof athleteId !== 'string') return;
    const set = members.get(classId) ?? new Set<string>();
    set.add(athleteId);
    members.set(classId, set);
  };
  for (const row of registrations as Array<Record<string, unknown> | null>) {
    if (row && row.status === 'registered') add(row.class_id, row.athlete_id);
  }
  for (const row of attendance as Array<Record<string, unknown> | null>) {
    if (row && row.status === 'present') add(row.class_id, row.athlete_id);
  }
  const rows = (classes as Array<Record<string, unknown> | null>).filter((item): item is Record<string, unknown> & TestDayClass =>
    Boolean(item)
    && typeof item?.class_id === 'string'
    && typeof item.title === 'string'
    && typeof item.start_at === 'string'
    && typeof item.end_at === 'string'
    && typeof item.status === 'string');
  // A class row that cannot be read makes the whole answer unreadable: "no class on this date"
  // must never stand for "some classes could not be read" (review of #2057).
  if (rows.length !== classes.length) return null;
  return { classes: rows, members };
}

const FIELDS = [
  { key: 'height_cm', label: 'Height (cm)', inputMode: 'decimal' },
  { key: 'cmj_cm', label: 'CMJ (cm)', inputMode: 'decimal' },
  { key: 'broad_cm', label: 'Broad jump (cm)', inputMode: 'decimal' },
  { key: 'shuttle_level', label: 'Shuttle level', inputMode: 'numeric' },
  { key: 'shuttle_number', label: 'Shuttle number', inputMode: 'numeric' },
] as const;
type FieldKey = (typeof FIELDS)[number]['key'];
type Cells = Partial<Record<FieldKey, string>>;

const MEASURE_WORDS: Record<string, string> = {
  height: 'height',
  'ppbf-jump-cmj-height': 'CMJ',
  'ppbf-jump-broad-distance': 'broad jump',
  'ppbf-shuttle-20m': '20-m shuttle',
};

// The server's limits (athleteHeights.ts, testDay.ts), checked here first so a
// refusal can name the athlete. Typing-slip bounds, not norms.
const MAX_ROWS = 100;
function boundsProblem(key: FieldKey, value: number): string | null {
  switch (key) {
    case 'height_cm':
      return value >= 50 && value <= 250 ? null : 'must be 50 to 250 cm';
    case 'cmj_cm':
    case 'broad_cm':
      return value > 0 && value < 500 ? null : 'must be more than 0 and under 500 cm';
    case 'shuttle_level':
      return Number.isInteger(value) && value >= 1 && value <= 21 ? null : 'must be a whole number from 1 to 21';
    case 'shuttle_number':
      return Number.isInteger(value) && value >= 1 && value <= 16 ? null : 'must be a whole number from 1 to 16';
    default:
      return null;
  }
}

// The save in progress survives a reload or a sign-in in this tab, so a press
// that went unanswered is still the same save afterwards. Per-tab, best effort:
// storage can be missing or refuse, and then the key lives in memory only.
const PENDING_STORE = 'ppbf.testDay.pendingSave';
/** `press` marks the newest press on the date, so an older press answered late does not settle it. */
type Pending = { key: string; uncertain: boolean; press?: string };
/** One entry per test date (YYYY-MM-DD) whose save is not settled. */
type PendingByDate = Record<string, Pending>;
// An owner that could not be hashed: nothing of theirs is stored, and their keys live in memory only.
const MEMORY_ONLY = 'memory-only:';
const storeFor = (owner: string) => `${PENDING_STORE}:${owner}`;
function readPending(owner: string): PendingByDate {
  if (owner.startsWith(MEMORY_ONLY)) return {};
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(storeFor(owner)) ?? 'null') as Record<string, Partial<Pending> | null> | null;
    // A record from before dates were kept has no date to match, so it is not reused. Every answer
    // that settles a save removes its entry, so one still stored here was never answered. A date after
    // today is kept: this device's clock can have moved back, and a dropped key could save twice.
    return Object.fromEntries(Object.entries(parsed ?? {})
      .filter(([day, entry]) => isCompleteDay(day) && day >= FIRST_DAY && typeof entry?.key === 'string' && entry.key !== '')
      .map(([day, entry]) => [day, { key: String(entry?.key), uncertain: true, press: entry?.press }]));
  } catch {
    return {};
  }
}
function writePending(owner: string, value: PendingByDate): void {
  if (owner.startsWith(MEMORY_ONLY)) return;
  try {
    if (Object.keys(value).length > 0) window.sessionStorage.setItem(storeFor(owner), JSON.stringify(value));
    else window.sessionStorage.removeItem(storeFor(owner));
  } catch {
    // Memory only; nothing else depends on it.
  }
}

/** Who is signed in. `owner` names their held saves: a hash of the gym and account. */
type SignedIn = { owner: string; gym: string; account: string };
// A check with no answer by then counts as one that could not be read, so a save never waits on it for good.
const CHECK_WAIT_MS = 15_000;
/** Who is signed in now, or null when that cannot be read. */
async function readSignedIn(): Promise<SignedIn | null> {
  const wait = new AbortController();
  const timer = setTimeout(() => wait.abort(), CHECK_WAIT_MS);
  try {
    const response = await fetch(`${apiBase()}/api/pilot/auth/session`, { method: 'POST', credentials: 'include', cache: 'no-store', signal: wait.signal });
    const session = response.ok ? ((await response.json()) as Record<string, unknown> | null) : null;
    const [gym, account] = [session?.organization_id, session?.account_id];
    if (session?.authenticated !== true || typeof gym !== 'string' || gym === '' || typeof account !== 'string' || account === '') return null;
    const both = JSON.stringify([gym, account]);
    // Browsers hash only on a secure page (https, or localhost).
    if (!globalThis.crypto?.subtle) return { owner: `${MEMORY_ONLY}${both}`, gym, account };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(both));
    return { owner: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(''), gym, account };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function unansweredIn(saves: PendingByDate): string[] {
  return Object.keys(saves).filter((day) => saves[day].uncertain).sort();
}

function newKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `test-day-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * The athletes the route will record for. The server refuses unless `who` is still the one signed in
 * (DF-07); that refusal is answered as 'sign-in-changed', apart from a read that simply failed. So is a
 * 401 or 403: the server checks sign-in and role before the account, so another person's sign-in can get
 * either one instead.
 */
async function readRoster(who: SignedIn): Promise<RosterAthlete[] | 'sign-in-changed'> {
  const res = await fetch(`${apiBase()}/api/pilot/coach/test-day`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'accessible_athletes', expected_organization_id: who.gym, expected_account_id: who.account }),
  });
  if (res.status === 401 || res.status === 403) return 'sign-in-changed';
  if (res.status === 409) {
    const refusal = (await res.json().catch(() => null)) as { code?: unknown } | null;
    if (refusal?.code === 'TEST_DAY_SIGN_IN_CHANGED') return 'sign-in-changed';
  }
  const payload = res.ok ? ((await res.json()) as { athletes?: unknown } | null) : null;
  if (!payload || !Array.isArray(payload.athletes)) throw new Error('roster');
  return payload.athletes as RosterAthlete[];
}

/** Names as shown, with a duplicate full name told apart by the end of its id. */
function displayNames(roster: readonly RosterAthlete[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const athlete of roster) {
    const name = athlete.full_name || athlete.athlete_id;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return new Map(roster.map((athlete) => {
    const name = athlete.full_name || athlete.athlete_id;
    return [athlete.athlete_id, (counts.get(name) ?? 0) > 1 ? `${name} (${athlete.athlete_id.slice(-4)})` : name];
  }));
}

/** A whole, real calendar day written YYYY-MM-DD, from 1900 on: the only test date the class read asks for. */
function isCompleteDay(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1900) return false;
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day;
}

const FIRST_DAY = '2000-01-01';
/** The dates the server records for (testDay.ts parseTestDate): 2000-01-01 to today at the gym. */
function isRecordableDay(value: string): boolean {
  const today = gymDayIso();
  return isCompleteDay(value) && value >= FIRST_DAY && (!today || value <= today);
}

/** The sheet that lies first on the table in the new look: the date and whose numbers, with what the page says about each. */
function Slip({ on, children }: { readonly on: boolean; readonly children: ReactNode }) {
  return on ? <div data-paper="" className={s.slip}>{children}</div> : <>{children}</>;
}

function TestDayForm({ table, who, notice, askSignedIn, onOtherOwner }: {
  /** The new look: the test-day table. */
  readonly table: boolean;
  readonly who: SignedIn;
  readonly notice: string | null;
  readonly askSignedIn: () => Promise<SignedIn | null>;
  /** `sent` says what became of the press, if there was one. */
  readonly onOtherOwner: (signedIn: SignedIn, sent: string) => void;
}) {
  const { owner } = who;
  const [lastRead, setRoster] = useState<RosterAthlete[] | null>(null);
  // The server refused a read or a save because the signed-in account or gym changed. Until a read for this
  // owner succeeds, no athlete is named and nothing can be saved; what was typed stays in state.
  const [disowned, setDisowned] = useState(false);
  const roster = disowned ? null : lastRead;
  // Counts those refusals. A read or a press begun before the latest one neither restores nor sends.
  const refusals = useRef(0);
  const [failed, setFailed] = useState(false);
  const [cells, setCells] = useState<Record<string, Cells>>({});
  const [busy, setBusy] = useState(false);
  // `namesNoOne`: the message stays when the roster is taken down. Any other may name athletes.
  const [message, setMessage] = useState<{ kind: 'saved' | 'refused'; text: string; also?: string[]; namesNoOne?: boolean } | null>(notice ? { kind: 'refused', text: notice, namesNoOne: true } : null);
  const disown = () => {
    refusals.current += 1;
    setDisowned(true);
    setMessage((current) => (current?.namesNoOne ? current : null));
  };
  // The saves in progress, by test date: each one's key, and whether any press on it went unanswered.
  const pending = useRef<PendingByDate>(readPending(owner));
  const [held, setHeld] = useState<string[]>(() => unansweredIn(readPending(owner)));
  // One after today by this device's clock stays held, but cannot be saved on: it puts the clock in doubt.
  const unanswered = held.filter(isRecordableDay);
  const today = gymDayIso();
  const afterToday = held.filter((day) => today !== null && day > today);
  // The earliest unanswered date first; finishing or changing it is the coach's choice. With the
  // clock in doubt its today is not offered: the box is empty until the coach picks a date.
  const [date, setDate] = useState(() => unanswered[0] ?? (afterToday.length > 0 ? '' : today ?? ''));
  // The date is still the unanswered one the page opened on, not one the coach chose.
  const [openedOnUnanswered, setOpenedOnUnanswered] = useState(() => unanswered.length > 0);
  // This copy of the form is no longer on the page.
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const setPending = (day: string, value: Pending | null) => {
    // Over what is stored now: an earlier copy of this page may still be settling its own date. A copy
    // that was left changes only that date: what it remembers of the others may be out of date.
    const next = { ...readPending(owner), ...(gone.current ? {} : pending.current) };
    if (value) next[day] = value;
    else delete next[day];
    pending.current = next;
    writePending(owner, next);
    setHeld(unansweredIn(next));
  };
  // Whose numbers: the classes read for one test date ('failed' when it could not be read), and
  // the class chosen ('' is everyone). An answer read for another date is not this date's: until
  // this date's lands, it is loading (null).
  const [classAnswer, setClassAnswer] = useState<{ day: string; read: ClassRead | 'failed' } | null>(null);
  const classData: ClassRead | 'failed' | null = classAnswer && classAnswer.day === date ? classAnswer.read : null;
  const [classId, setClassId] = useState('');
  // Numbers the class reads: only the newest date's answer lands.
  const classReadSeq = useRef(0);

  // The server gives the roster only to this form's owner (DF-07). It is shown only once the sign-in,
  // asked after the read, is still theirs. A sign-in change announced meanwhile reads it again. The
  // sign-in is asked after a failed read too: the reason may be that someone else is signed in.
  // A page hidden and shown again reads again (React Activity). If that read fails, the roster already
  // shown and the numbers typed stay on screen, and a later good read clears the failure. A read
  // refused because the sign-in changed is not such a failure: the roster is taken off the screen.
  useEffect(() => {
    let changed = false;
    // A newer run of this read has taken over: this one's answer is not set.
    let superseded = false;
    const unsubscribe = subscribeSessionChange(() => {
      changed = true;
    });
    void (async () => {
      try {
        for (;;) {
          changed = false;
          const sentAt = refusals.current;
          const answer = await readRoster(who).catch(() => null);
          const read = answer === 'sign-in-changed' ? null : answer;
          // Hidden at once, not after the sign-in is asked, and whatever that answers.
          if (answer === 'sign-in-changed') disown();
          // Asked once more before a good roster is given up for one lost answer.
          const signedIn = (await askSignedIn()) ?? (await askSignedIn());
          if (gone.current) return;
          if (signedIn && signedIn.owner !== owner) {
            onOtherOwner(signedIn, '');
            return;
          }
          if (superseded) return;
          if (changed) continue;
          // Only a read sent after the latest refusal may put the roster back.
          if (read && signedIn && refusals.current !== sentAt) continue;
          // A roster that could not be read, or whose owner is not known, is never shown as "no athletes".
          if (read && signedIn) {
            setRoster(read);
            setDisowned(false);
          }
          setFailed(!(read && signedIn));
          return;
        }
      } finally {
        unsubscribe();
      }
    })();
    return () => {
      superseded = true;
      unsubscribe();
    };
    // Once per form: another owner gets a new form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The classes for "Whose numbers", read beside the roster (not after it): the roster is the page; this narrows it.
  // Read from the test date on (SCHEDWIN-1), again when the date changes, and only for a whole,
  // real date: a half-typed year is not a day to ask for.
  useEffect(() => {
    if (!isCompleteDay(date)) return;
    const seq = ++classReadSeq.current;
    void (async () => {
      let read: ClassRead | null = null;
      try {
        const res = await fetch(`${apiBase()}/api/pilot/scheduler?from=${date}`, { method: 'GET', credentials: 'include' });
        read = res.ok ? classRead(await res.json().catch(() => null)) : null;
      } catch {
        // The class choice is a convenience: without it, everyone is listed, and the page says why.
        read = null;
      }
      if (seq !== classReadSeq.current) return;
      setClassAnswer({ day: date, read: read ?? 'failed' });
    })();
  }, [date]);

  const names = displayNames(roster ?? []);
  const nameOf = (id: string) => names.get(id) ?? id;

  // The classes held on the test date that the read gives at least one recordable athlete for.
  const classOptions = useMemo(() => {
    if (!roster || !classData || classData === 'failed') return [];
    const recordable = new Set(roster.map((athlete) => athlete.athlete_id));
    return classData.classes
      .filter((item) => item.status !== 'cancelled' && gymDayIso(item.start_at) === date)
      .map((item) => ({
        ...item,
        athletes: new Set([...(classData.members.get(item.class_id) ?? [])].filter((id) => recordable.has(id))),
      }))
      .filter((item) => item.athletes.size > 0)
      .sort((left, right) => new Date(left.start_at).getTime() - new Date(right.start_at).getTime());
  }, [classData, date, roster]);
  // A class that is not among the date's options (the date changed) is not a choice: everyone.
  const chosenClass = classOptions.find((item) => item.class_id === classId) ?? null;
  const hasTyped = (athleteId: string) => FIELDS.some((field) => (cells[athleteId]?.[field.key] ?? '').trim() !== '');
  const shownRoster = roster && chosenClass
    ? roster.filter((athlete) => chosenClass.athletes.has(athlete.athlete_id) || hasTyped(athlete.athlete_id))
    : roster;
  const dayWords = (day: string) => formatGymDateNumeric(`${day}T12:00:00Z`) ?? day;
  const otherUnanswered = unanswered.filter((day) => day !== date).map(dayWords);
  const classLabel = (item: TestDayClass) => {
    const start = formatGymTimeOfDay(item.start_at);
    const end = formatGymTimeOfDay(item.end_at);
    return start && end ? `${item.title}, ${start}-${end}` : item.title;
  };

  const save = async () => {
    if (busy || !roster) return;
    setMessage(null);
    if (!date) {
      setMessage({ kind: 'refused', namesNoOne: true, text: 'Choose the test date first. Nothing was sent.' });
      return;
    }
    // Checked here first, like the boxes: a date the server always refuses could never be finished.
    if (!isRecordableDay(date)) {
      setMessage({ kind: 'refused', namesNoOne: true, text: 'The test date must be from the year 2000 up to today. Nothing was sent.' });
      return;
    }
    const rows: Array<Record<string, unknown>> = [];
    for (const athlete of roster) {
      const typed = cells[athlete.athlete_id] ?? {};
      const filled = FIELDS.filter((field) => (typed[field.key] ?? '').trim() !== '');
      if (filled.length === 0) continue;
      const row: Record<string, unknown> = { athlete_id: athlete.athlete_id };
      for (const field of filled) {
        const text = (typed[field.key] ?? '').trim();
        const raw = /^\d+(\.\d+)?$/.test(text) ? Number(text) : Number.NaN;
        // Centimetres are rounded to one decimal, as the server stores them,
        // before the bounds are checked; shuttle boxes must be whole as typed.
        const value = field.key.startsWith('shuttle') ? raw : Math.round(raw * 10) / 10;
        const problem = Number.isFinite(value) ? boundsProblem(field.key, value) : 'is not a number';
        if (problem) {
          setMessage({ kind: 'refused', text: `${nameOf(athlete.athlete_id)}: ${field.label} "${text}" ${problem}. Nothing was sent.` });
          return;
        }
        row[field.key] = value;
      }
      if (('shuttle_level' in row) !== ('shuttle_number' in row)) {
        setMessage({ kind: 'refused', text: `${nameOf(athlete.athlete_id)}: enter both the shuttle level and the shuttle number, or neither. Nothing was sent.` });
        return;
      }
      rows.push(row);
    }
    if (rows.length === 0) {
      setMessage({ kind: 'refused', namesNoOne: true, text: 'Fill in at least one box first.' });
      return;
    }
    if (rows.length > MAX_ROWS) {
      setMessage({ kind: 'refused', namesNoOne: true, text: `At most ${MAX_ROWS} athletes per save; save this group in two parts. Nothing was sent.` });
      return;
    }
    // The date input is disabled while a save is on its way, so `date` is the date sent.
    // The key is stored at the press, before the sign-in is checked: a reload during the check still names it.
    const before = pending.current[date];
    const key = before?.key ?? newKey();
    const press = newKey();
    setPending(date, { key, uncertain: before?.uncertain ?? false, press });
    setBusy(true);
    // Once this copy was left, a later copy may have pressed or settled this date: then it is not this press's to change.
    const record = (value: Pending | null) => {
      if (!gone.current || readPending(owner)[date]?.press === press) setPending(date, value);
    };
    const refusedBefore = refusals.current;
    // Another tab may have signed someone else in: this form and its keys are not theirs to send.
    const signedIn = await askSignedIn();
    // Left while that was asked: someone else may be signed in by now, or the save made again.
    // Nothing is sent. A page only hidden comes back with its state (React Activity), so it is released.
    if (gone.current) {
      record(before ?? null);
      setBusy(false);
      return;
    }
    if (signedIn?.owner !== owner) {
      setPending(date, before ?? null);
      setBusy(false);
      if (signedIn) onOtherOwner(signedIn, ' Nothing was sent.');
      else setMessage({ kind: 'refused', namesNoOne: true, text: 'Your sign-in could not be checked, so nothing was sent. Press Save test day again. If this keeps happening, sign in again.' });
      return;
    }
    // The roster was refused while the check was out: these numbers are off the screen, so they are not sent.
    if (refusals.current !== refusedBefore) {
      record(before ?? null);
      setBusy(false);
      setMessage({ kind: 'refused', namesNoOne: true, text: 'The signed-in account changed while saving, so nothing was sent. Check who is signed in, then press Save test day again.' });
      return;
    }
    const unknown = () => {
      record({ key, uncertain: true, press });
      setMessage({
        kind: 'refused',
        namesNoOne: true,
        text: 'That did not go through, and it may or may not have saved. Press Save test day again: a retry with the same test date is the same save and never saves anything twice.',
      });
    };
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/test-day`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          administered_on: date, request_key: key, expected_organization_id: signedIn.gym, expected_account_id: signedIn.account, rows,
        }),
      });
      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (response.ok && payload?.ok === true && typeof payload.written === 'number') {
        record(null);
        const written = payload.written;
        const already = typeof payload.already_saved === 'number' ? payload.already_saved : 0;
        const earlier = Array.isArray(payload.earlier_not_on_form)
          ? payload.earlier_not_on_form as Array<{ athlete_id: string; measure: string }>
          : [];
        const when = formatGymDateNumeric(`${date}T12:00:00Z`) ?? date;
        const total = written + already;
        // After a refusal no athlete is named, this answer's earlier cells included.
        const also = refusals.current === refusedBefore
          ? earlier.map((cell) => `${nameOf(cell.athlete_id)}: ${MEASURE_WORDS[cell.measure] ?? cell.measure}`)
          : [];
        setMessage({
          kind: 'saved',
          text: `Test day for ${when} saved: ${total} result${total === 1 ? '' : 's'}`
            + (already > 0 ? ` (${already} of them from an earlier press).` : '.'),
          also,
          namesNoOne: also.length === 0,
        });
        setCells({});
        playGymSound('stamp');
        return;
      }
      if (response.status === 409 && payload?.code === 'TEST_DAY_SIGN_IN_CHANGED') {
        // Refused before anything was written: what was held before this press is still held, and the numbers stay.
        record(before ?? null);
        // Whatever the check below answers.
        disown();
        setMessage({ kind: 'refused', namesNoOne: true, text: 'Signed-in account changed; check who is signed in, then save again. Nothing from this press was saved.' });
        // Asked at once, not at the next check, so this form does not stay up for someone else.
        void askSignedIn().then((now) => {
          if (now && now.owner !== owner && !gone.current) onOtherOwner(now, ' Nothing from that press was saved.');
        });
        return;
      }
      if (response.status === 409) {
        // An earlier press landed with other numbers. Those are kept; resending
        // this form under a new key would save the whole group twice.
        record(null);
        setCells({});
        // The boxes are cleared, so a narrowed list would hide whoever has a missing box: everyone again.
        setClassId('');
        setMessage({
          kind: 'refused',
          namesNoOne: true,
          text: `${refusalWords({ error: payload?.error, status: 409 }, {}, 'An earlier press already saved this test day. The first numbers are kept.')} `
            + 'Anything you added or changed after that press was not saved: enter only the missing boxes for ' + `${dayWords(date)} again.`,
        });
        return;
      }
      if (response.status >= 400 && response.status < 500) {
        // Nothing from THIS press was written. Keep the key if an earlier press
        // went unanswered, so the next try is still the same save.
        if (!pending.current[date]?.uncertain) record(null);
        setMessage({
          kind: 'refused',
          namesNoOne: true,
          text: refusalWords({ error: payload?.error, status: response.status }, {}, 'Nothing from this press was saved. Check the boxes and try again.'),
        });
        return;
      }
      unknown();
    } catch {
      unknown();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Slip on={table}>
        <label className="block space-y-[var(--s1)]">
          <span className="t-label block">Test date</span>
          <input
            type="date"
            value={date}
            max={gymDayIso() ?? undefined}
            disabled={busy}
            onChange={(event) => {
              setDate(event.target.value);
              setOpenedOnUnanswered(false);
            }}
            className="input input--kiosk"
          />
        </label>
        {/* Always on the page, like the class lines below, so what lands in it is read out. */}
        <div aria-live="polite" data-testid="unanswered-line">
          {roster && afterToday.length > 0 ? (
            <div className="alert alert--warning">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Check the date on this device</p>
                <p className="alert-msg">
                  {`This device says today is ${dayWords(today ?? '')}, but an earlier press for ${afterToday.map(dayWords).join(', ')} got no answer and may have saved. `
                    + 'If the device is wrong, correct its date and reload this page before saving. If it is right, choose the test date yourself.'}
                </p>
              </div>
            </div>
          ) : null}
          {roster && unanswered.includes(date) ? (
            <p className="t-body">
              {`The test date is set to ${dayWords(date)}. An earlier press for it got no answer and may have saved. To finish it, `
                + 'enter its numbers again and press Save test day. For another day, or if this date was a mistake, change the test date first.'}
            </p>
          ) : null}
          {roster && openedOnUnanswered && !unanswered.includes(date) ? (
            <p className="t-body">{`The test date is still set to ${dayWords(date)}. For another day, change the test date first.`}</p>
          ) : null}
          {roster && otherUnanswered.length > 0 ? (
            <p className="t-body">
              {`An earlier press for ${otherUnanswered.join(', ')} got no answer and may have saved. To finish it, choose `
                + `${otherUnanswered.length === 1 ? 'that test date' : 'each of those test dates'}, enter its numbers again and press Save test day. If you chose that date by mistake, do not save on it again.`}
            </p>
          ) : null}
        </div>

        {roster && roster.length > 0 && classOptions.length > 0 ? (
          <label className="block space-y-[var(--s1)]">
            <span className="t-label block">Whose numbers</span>
            <select
              value={chosenClass ? chosenClass.class_id : ''}
              disabled={busy}
              onChange={(event) => setClassId(event.target.value)}
              className="select input--kiosk"
            >
              <option value="">Everyone you can record for</option>
              {classOptions.map((item) => (
                <option key={item.class_id} value={item.class_id}>{classLabel(item)}</option>
              ))}
            </select>
          </label>
        ) : null}
        {/* "Whose numbers" lines (review of #2057). One live region that is always on the page, so
            what lands in it is read out: a region inserted with its text already in it often is not.
            aria-live, not a status role, so these lines are not taken for the page's loading or save status. */}
        <div aria-live="polite" data-testid="class-lines" className="space-y-[var(--s2)]">
          {roster && roster.length > 0 && classData === 'failed' ? (
            /* A failed class read is a degraded page, not an empty answer: a warning with a glyph and
               a title (the roster still loaded, so it is not a refusal). */
            <div className="alert alert--warning">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Classes not loaded</p>
                <p className="alert-msg">The classes could not be loaded, so everyone you can record for is listed.</p>
              </div>
            </div>
          ) : null}
          {roster && roster.length > 0 && classData && classData !== 'failed' && classOptions.length === 0 ? (
            <p className="t-body">
              No class on this date has a register you can pick from here, so everyone you can record for is listed.
            </p>
          ) : null}
          {chosenClass ? (
            <p className="t-body">
              {`Registered for, or marked Present on, ${chosenClass.title}, whom you can record for: ${chosenClass.athletes.size}. An athlete with a number typed stays listed.`}
            </p>
          ) : null}
        </div>
      </Slip>

      {/* Always on the page, so the line is read out when it lands. */}
      <div aria-live="polite">
        {failed && roster?.some((athlete) => hasTyped(athlete.athlete_id)) ? (
          <div className="alert alert--warning">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              <p className="alert-msg">Could not re-check the roster; your numbers are kept.</p>
            </div>
          </div>
        ) : null}
      </div>

      {/* An empty list that could not be read again is not "no athletes", nor is a roster taken down "loading". */}
      {(failed || disowned) && !roster?.length ? (
        <div className="alert alert--warning" role="alert">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <div className="alert-body">
            <p className="alert-title">Not loaded</p>
            <p className="alert-msg">The roster could not be loaded. Reload to try again.</p>
          </div>
        </div>
      ) : roster === null ? (
        <p className={table ? `t-body ${s.note}` : 't-body'} data-paper={table ? '' : undefined} role="status">Loading the roster…</p>
      ) : roster.length === 0 ? (
        <p className={table ? `t-body ${s.note}` : 't-body'} data-paper={table ? '' : undefined}>No athletes you can record a test day for.</p>
      ) : (
        <ul className={table ? s.cards : 'space-y-[var(--s3)]'}>
          {(shownRoster ?? roster).map((athlete) => {
            const name = nameOf(athlete.athlete_id);
            const box = (field: (typeof FIELDS)[number]) => (
              <label key={field.key} className="block space-y-[var(--s1)]">
                <span className="t-label block">{field.label}</span>
                <input
                  type="text"
                  inputMode={field.inputMode}
                  autoComplete="off"
                  aria-label={`${name}: ${field.label}`}
                  value={cells[athlete.athlete_id]?.[field.key] ?? ''}
                  disabled={busy}
                  onChange={(event) => {
                    const value = event.target.value;
                    setCells((prev) => ({ ...prev, [athlete.athlete_id]: { ...prev[athlete.athlete_id], [field.key]: value } }));
                  }}
                  className="input input--kiosk w-full"
                />
              </label>
            );
            // What is measured with the tape lies on the tape, and the shuttle run on its lane.
            return table ? (
              <li key={athlete.athlete_id} data-paper="" className={s.card}>
                <p className="t-body">{name}</p>
                <div className={s.tape}>{FIELDS.filter((field) => field.key.endsWith('_cm')).map(box)}</div>
                <div className={s.lane}>{FIELDS.filter((field) => !field.key.endsWith('_cm')).map(box)}</div>
              </li>
            ) : (
              <li key={athlete.athlete_id} className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                <p className="t-body font-semibold text-[color:var(--bone-100)]">{name}</p>
                <div className="mt-[var(--s2)] grid grid-cols-2 gap-[var(--s2)] sm:grid-cols-5">
                  {FIELDS.map(box)}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {roster && roster.length > 0 && (
        <button type="button" className={table ? `btn btn--kiosk ${s.save}` : 'btn btn--kiosk'} disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save test day'}
        </button>
      )}
      {/* A message that can name athletes goes with the roster. */}
      {message && (!disowned || message.namesNoOne) && (
        <div role={message.kind === 'refused' ? 'alert' : 'status'} data-paper={table ? '' : undefined}
          className={table ? `t-body ${s.said} ${message.kind === 'saved' ? s.kept : ''}` : 't-body space-y-[var(--s1)]'}>
          <p>{message.text}</p>
          {message.also && message.also.length > 0 && (
            <>
              <p>Still saved from an earlier press, though not on this form:</p>
              <ul className="list-disc pl-[var(--s4)]">
                {message.also.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
              </ul>
            </>
          )}
        </div>
      )}
    </>
  );
}

/** The form of whoever is signed in: another coach or gym gets a new form, with their own held saves. */
function TestDayForSignedIn({ table }: { readonly table: boolean }) {
  const [who, setWho] = useState<SignedIn | null>(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const shown = useRef<string | null>(null);
  // One order for every sign-in check, the form's before a save included (DF-04): only the newest
  // counts. An older answer is dropped, and whoever asked for it gets the newest one's instead.
  const checks = useRef<{ count: number; waiting: Array<(answer: SignedIn | null) => void> }>({ count: 0, waiting: [] });
  const askSignedIn = () => new Promise<SignedIn | null>((resolve) => {
    const count = ++checks.current.count;
    checks.current.waiting.push(resolve);
    void readSignedIn().then((answer) => {
      if (count === checks.current.count) checks.current.waiting.splice(0).forEach((give) => give(answer));
    });
  });
  const show = (signedIn: SignedIn, sent: string) => {
    if (shown.current && shown.current !== signedIn.owner) {
      setNotice(`The account or gym signed in on this device has changed, so the form was cleared.${sent} Check who is signed in.`);
    }
    shown.current = signedIn.owner;
    setWho(signedIn);
    setFailed(false);
  };
  // Asked again when the sign-in may have changed (another tab) and when this tab is come back to,
  // so one coach's form does not stay up for the next.
  useEffect(() => {
    let left = false;
    const ask = async () => {
      const signedIn = await askSignedIn();
      if (left) return;
      if (signedIn) show(signedIn, '');
      else if (!shown.current) setFailed(true);
    };
    const again = () => void ask();
    again();
    const unsubscribe = subscribeSessionChange(again);
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      left = true;
      unsubscribe();
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, []);

  if (failed) {
    return (
      <div className="alert alert--warning" role="alert">
        <span className="alert-icon" aria-hidden="true">▲</span>
        <div className="alert-body">
          <p className="alert-title">Not loaded</p>
          <p className="alert-msg">Your sign-in could not be checked. Reload to try again.</p>
        </div>
      </div>
    );
  }
  if (!who) return <p className={table ? `t-body ${s.note}` : 't-body'} data-paper={table ? '' : undefined} role="status">Checking your sign-in…</p>;
  return (
    <TestDayForm key={who.owner} table={table} who={who} notice={notice} askSignedIn={askSignedIn} onOtherOwner={show} />
  );
}

export default function TestDayPage() {
  const table = useRoomLook('testDay') === 'new';
  return (
    <RoleStandaloneView
      roleLabel="Coach Workspace"
      routeLabel="/coach/test-day"
      allowedRoles={['coach', 'admin']}
      room="floor"
      showShellHeader={false}
    >
      <div className={table ? s.room : 'mx-auto max-w-5xl space-y-[var(--s5)]'}>
        <header className={table ? s.top : 'mat-leather rounded-[var(--r-lg)] p-[var(--s5)]'}>
          <p className="t-eyebrow">Testing</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-xl)]">Test Day</h1>
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            Record each athlete&apos;s standing height, jumps (best of 3) and 20-m shuttle for one date. Leave a box
            empty for anything not tested. Heights are seen by staff only (coaches and the office); jumps and the
            shuttle go on each athlete&apos;s own testing history.
          </p>
          <p className="t-body mt-[var(--s2)]">
            <Link href="/coach/assessments" className="underline">One athlete at a time: Jump Test and Skill Ratings</Link>
          </p>
        </header>
        {/* Inside the gate: nothing is read until the role check lets the page render. */}
        {table ? <div className={s.table}><TestDayForSignedIn table /></div> : <TestDayForSignedIn table={false} />}
      </div>
    </RoleStandaloneView>
  );
}
