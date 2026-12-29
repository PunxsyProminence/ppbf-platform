'use client';

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatGymDay, gymDayIso } from '@/src/lib/gymTime';
import { refusalWords } from '@/src/lib/serverRefusalWords';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import s from './SignUpBook.module.css';

// Program memberships and scholarships (radar rows "Membership Tracking" and
// "Scholarship Tracking"). A scholarship is a stored DISCOUNT on a real
// membership -- 100% for a full scholarship -- never a bypass: the athlete
// has a membership row like everyone else, and when charging arrives the fee
// computes from this record. Nothing on this page bills anyone.
//
// Membership rows carry athlete links; names come from the org-scoped
// athlete read. Admin-only, both directions (the API enforces it).

interface MembershipRow {
  membership_id: string;
  athlete_id: string;
  athlete_name: string;
  program_name: string;
  status: string;
  started_on: string;
  ended_on: string | null;
  scholarship_percent: number;
  scholarship_note: string;
}

interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

// The programs catalog (pilot.programs): enrollment picks a program from
// here instead of retyping its name, so "Junior Boxing" can never drift
// into "Jr Boxing" and silently split one group into two ledgers.
interface ProgramRow {
  program_id: string;
  program_name: string;
  status: string;
  active_member_count: number;
}

const STATUS_BADGE: Record<string, { className: string; glyph: string }> = {
  active: { className: 'badge badge--cleared', glyph: '✓' },
  lapsed: { className: 'badge badge--restricted', glyph: '▲' },
  ended: { className: 'badge badge--filed', glyph: '▣' },
};

const NEXT_ACTIONS: Record<string, Array<{ status: string; label: string }>> = {
  active: [{ status: 'lapsed', label: 'Mark lapsed' }, { status: 'ended', label: 'End membership' }],
  lapsed: [{ status: 'active', label: 'Reactivate' }, { status: 'ended', label: 'End membership' }],
  ended: [],
};

const SCHOLARSHIP_LEVELS = [0, 25, 50, 75, 100];

const PROGRAM_BADGE: Record<string, { className: string; glyph: string }> = {
  active: { className: 'badge badge--cleared', glyph: '✓' },
  archived: { className: 'badge badge--filed', glyph: '▣' },
};

type EnrollForm = { athlete_id: string; program_name: string; started_on: string; scholarship_percent: number };
const EMPTY_FORM: EnrollForm = { athlete_id: '', program_name: '', started_on: '', scholarship_percent: 0 };
const sameForm = (a: EnrollForm, b: EnrollForm) => a.athlete_id === b.athlete_id && a.program_name === b.program_name
  && a.started_on === b.started_on && a.scholarship_percent === b.scholarship_percent;

/** One act per PATCH (route.ts): a status move or a scholarship change. */
type RowChange = { status: string } | { scholarship_percent: number };
const showsChange = (row: Partial<MembershipRow> | undefined, change: RowChange) =>
  !!row && ('status' in change ? row.status === change.status : row.scholarship_percent === change.scholarship_percent);

/** What a write is known to have done. `recheck`: Check again re-reads the
 *  list ('list'), or re-reads it to settle a write whose answer was lost. */
type Notice = { tone: 'critical' | 'warning' | 'success'; text: string; recheck: 'list' | 'settle' | null };
type PendingSave = { seq: number; sent: EnrollForm };
type PendingRow = { seq: number; membershipId: string; athleteName: string; change: RowChange };

// The enrollment route's own refusals, in words an office admin can act on
// (route.ts POST). The duplicate-active sentence is already words and passes
// through. PROPOSED (lane L41).
const ENROLL_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  'Missing athlete_id.': 'Choose an athlete.',
  'Missing program_name.': 'Choose a program.',
  'started_on must be YYYY-MM-DD.': 'Choose a start date.',
  'Not found': "That athlete is not on this gym's roster.",
};
// PROPOSED (lane L41).
const ROW_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  'Not found': 'That membership could not be found.',
};

/** A save counts as confirmed only when the reply carries the row that was asked for. */
function isSavedRow(item: unknown, sent: EnrollForm): item is MembershipRow {
  if (!item || typeof item !== 'object') return false;
  const row = item as Partial<MembershipRow>;
  return typeof row.membership_id === 'string' && row.membership_id !== ''
    && row.athlete_id === sent.athlete_id
    && row.program_name === sent.program_name.trim()
    && row.started_on === sent.started_on
    && row.scholarship_percent === sent.scholarship_percent
    && row.status === 'active';
}

/** Words for a write the server refused (a 4xx): nothing was changed. */
async function refusedWords(response: Response, known: Readonly<Record<string, string>>): Promise<string> {
  const payload = (await response.json().catch(() => ({}))) as { error?: unknown };
  return `Not saved. ${refusalWords({ error: payload.error, status: response.status }, known, 'Try again.')}`;
}

/** POSTs or PATCHes; null when no answer came back at all. */
async function sendWrite(method: 'POST' | 'PATCH', body: unknown): Promise<Response | null> {
  try {
    return await fetch(`${apiBase()}/api/pilot/admin/memberships`, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return null;
  }
}

/** A 4xx: the server refused before writing. */
const isRefusal = (status: number) => status >= 400 && status < 500;

/* The class is chosen, not built from the tone: a 'critical' notice (a save
   that did not land) is not a medical stop, so it is never alert--critical,
   the medical-stop mark (OW25-48 A; lane U1, SC2-3). Its word says "Not saved". */
const NOTICE_CLASS: Record<Notice['tone'], string> = {
  critical: 'alert--warning',
  warning: 'alert--warning',
  success: 'alert--success',
};

function OutcomeNotice({ notice, checking, onCheckAgain }: { notice: Notice; checking: boolean; onCheckAgain: () => void }) {
  return (
    <div className={`alert ${NOTICE_CLASS[notice.tone]} mb-[var(--s4)]`} role={notice.tone === 'critical' ? 'alert' : 'status'}>
      <span className="alert-icon" aria-hidden="true">{notice.tone === 'success' ? '✓' : '▲'}</span>
      <div className="alert-body">
        {notice.tone === 'critical' && <p className="alert-title">Not saved</p>}
        <p className="alert-msg">{notice.text}</p>
        {notice.recheck && (
          <div className="alert-action">
            <button type="button" className="btn btn--ghost" disabled={checking} onClick={onCheckAgain}>
              {checking ? 'Checking…' : 'Check again'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// The athlete list feeds every athlete picker on this page. A failed read is
// not an empty roster, so each picker says which one it is.
function RosterNotice({ state, empty, hint, onCheckAgain }: {
  state: 'loading' | 'loaded' | 'unavailable';
  empty: boolean;
  /** What else this picker's admin can do while the list is unread. */
  hint?: string;
  onCheckAgain: () => void;
}) {
  if (state === 'loading') return <p className="working mt-[var(--s2)]">Loading the athlete list…</p>;
  if (state === 'unavailable') {
    return (
      <div className="mt-[var(--s2)] flex flex-wrap items-center gap-[var(--s2)]" role="status">
        <p className="t-body">Couldn&apos;t load the athlete list.{hint ? ` ${hint}` : ''}</p>
        <button type="button" className="btn--lever" onClick={onCheckAgain}>Check again</button>
      </div>
    );
  }
  return empty ? <p className="t-body mt-[var(--s2)]">No athletes on this gym&apos;s roster yet.</p> : null;
}

// Support the gym gave a family (PH-12b). What is typed here the family may
// later see (PH-13); there is no private note. Retired, never edited or deleted.
interface SupportRow {
  record_id: string;
  support_kind: string;
  provided_on: string;
  recorded_by_name: string;
}

async function errorFrom(response: Response, fallback: string): Promise<Error> {
  const err = (await response.json().catch(() => ({}))) as { error?: string };
  return new Error(err.error || `${fallback} (${response.status})`);
}

/** In the new look a table too wide for its sheet moves in a box of its own, and the fields under it stay put. */
function Wide({ newLook, children }: { newLook: boolean; children: ReactNode }) {
  return newLook ? <div className={s.wide}>{children}</div> : <>{children}</>;
}

// Keyed by athlete, so switching athletes starts from a clean read, form and error.
function SupportRecords({ newLook, athleteId }: { newLook: boolean; athleteId: string }) {
  const [rows, setRows] = useState<SupportRow[]>([]);
  const [load, setLoad] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [form, setForm] = useState({ support_kind: '', provided_on: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A second click lands before React re-renders the disabled button; the ref
  // is what stops it.
  const inFlight = useRef(false);
  const readSeq = useRef(0);

  const read = useCallback(async (id: string) => {
    const seq = ++readSeq.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/family-support?athlete_id=${encodeURIComponent(id)}`, {
        credentials: 'include',
      });
      if (!response.ok) throw new Error('unreadable');
      const payload = (await response.json()) as { items?: SupportRow[] };
      if (seq !== readSeq.current) return;
      setRows(payload.items ?? []);
      setLoad('loaded');
    } catch {
      if (seq !== readSeq.current) return;
      setLoad('unavailable');
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await read(athleteId);
    })();
  }, [athleteId, read]);

  const send = async (key: string, method: 'POST' | 'PATCH', body: Record<string, unknown>, fallback: string) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(key);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/family-support`, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw await errorFrom(response, fallback);
      setError(null);
      await read(athleteId);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : fallback);
      return false;
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const handleRecord = async () => {
    const saved = await send('new', 'POST', { athlete_id: athleteId, ...form }, 'Could not record the support');
    if (saved) setForm({ support_kind: '', provided_on: '' });
  };

  return (
    <>
      {error && <p className="t-body mt-[var(--s3)]" role="alert">{error}</p>}
      {load === 'loading' ? (
        <p className="working mt-[var(--s3)]">Loading support…</p>
      ) : load === 'unavailable' ? (
        <div className="empty">
          <div className="empty-title">Support could not be read</div>
          <p className="empty-msg mx-auto">This is not a record of none. Reload the page to try again.</p>
        </div>
      ) : rows.length === 0 ? (
        <p className="t-body mt-[var(--s3)]">No support recorded for this athlete.</p>
      ) : (
        <Wide newLook={newLook}>
        <table className="ledger mt-[var(--s3)]">
          <caption className="text-left">Support provided</caption>
          <thead>
            <tr><th scope="col">What was provided</th><th scope="col">Date</th><th scope="col">Recorded by</th><th scope="col">Actions</th></tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.record_id}>
                <td>{row.support_kind}</td>
                <td className="ledger-id whitespace-nowrap">{formatGymDay(row.provided_on)}</td>
                <td>{row.recorded_by_name}</td>
                <td>
                  <button type="button" className="btn--lever" disabled={busy !== null}
                    aria-label={`Retire: ${row.support_kind}, ${formatGymDay(row.provided_on) ?? row.provided_on}`}
                    onClick={() => void send(row.record_id, 'PATCH', { record_id: row.record_id, action: 'retire' }, 'Could not retire the record')}>
                    {busy === row.record_id ? 'Retiring…' : 'Retire'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </Wide>
      )}

      <div className="mt-[var(--s4)] grid gap-[var(--s3)] md:grid-cols-2">
        <div className="field">
          <label className="t-label" htmlFor="support-kind">What the gym provided (the family will see this and the date)</label>
          <input id="support-kind" className="input" maxLength={200} value={form.support_kind}
            onChange={(e) => setForm((f) => ({ ...f, support_kind: e.target.value }))} />
        </div>
        <div className="field">
          <label className="t-label" htmlFor="support-date">Date provided</label>
          <input id="support-date" type="date" className="input" max={gymDayIso() ?? undefined} value={form.provided_on}
            onChange={(e) => setForm((f) => ({ ...f, provided_on: e.target.value }))} />
        </div>
      </div>
      <div className="mt-[var(--s3)]">
        <button type="button" className="btn" disabled={busy !== null || !form.support_kind.trim() || !form.provided_on}
          onClick={() => void handleRecord()}>
          {busy === 'new' ? 'Saving…' : 'Record support'}
        </button>
      </div>
    </>
  );
}

function SupportSection({ newLook, athletes, athletesLoad, onRetryAthletes, athleteId, onAthlete }: {
  newLook: boolean;
  athletes: AthleteOption[];
  athletesLoad: 'loading' | 'loaded' | 'unavailable';
  onRetryAthletes: () => void;
  athleteId: string;
  onAthlete: (athleteId: string) => void;
}) {
  return (
    <section
      {...(newLook ? { className: `${s.sheet} ${s.support}`, 'data-paper': true } : { className: 'mat-paper mt-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s5)]' })}
      aria-labelledby="support-heading"
    >
      <h2 id="support-heading" className={newLook ? undefined : 't-command'} style={newLook ? undefined : { fontSize: 'var(--t-lg)' }}>Support provided</h2>
      <div className="field mt-[var(--s3)]">
        <label className="t-label" htmlFor="support-athlete">Support for</label>
        <select id="support-athlete" className="select" value={athleteId} disabled={athletesLoad === 'loading'}
          onChange={(e) => onAthlete(e.target.value)}>
          <option value="">{athletesLoad === 'loading' ? 'Loading athletes…' : 'Choose an athlete'}</option>
          {athletes.map((athlete) => (
            <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
          ))}
        </select>
        {/* One wording for a failed athlete list on both pickers (Overwatch ruling A,
            2026-10-17); the select itself says it is loading. */}
        {athletesLoad !== 'loading' && (
          <RosterNotice state={athletesLoad} empty={athletes.length === 0}
            hint="Or open Support on a membership row." onCheckAgain={onRetryAthletes} />
        )}
      </div>
      {athleteId && <SupportRecords key={athleteId} newLook={newLook} athleteId={athleteId} />}
    </section>
  );
}

export default function MembershipsPage() {
  // The new look (SignUpBook.module.css) is the same page in other clothes.
  const newLook = useRoomLook('backOffice') === 'new';
  const [items, setItems] = useState<MembershipRow[]>([]);
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  // Until the roster read comes back, an empty picker is not a gym with no athletes.
  const [athletesLoad, setAthletesLoad] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [athletesNonce, setAthletesNonce] = useState(0);
  const [loading, setLoading] = useState(true);
  // True once a read of the memberships list has come back. Until then an
  // empty list is not a record of none, so the empty sentence stays hidden.
  const [listRead, setListRead] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<EnrollForm>(EMPTY_FORM);
  // One outcome slot for the enroll form and one for the rows, so a row
  // action never wipes what an unsettled enrollment still needs to say.
  const [enrollNotice, setEnrollNotice] = useState<Notice | null>(null);
  const [rowNotice, setRowNotice] = useState<Notice | null>(null);
  const [pendingSave, setPendingSave] = useState<PendingSave | null>(null);
  const [pendingRow, setPendingRow] = useState<PendingRow | null>(null);
  const [checking, setChecking] = useState(false);
  // Each write and each list read takes a number; only the newest may speak.
  const saveSeq = useRef(0);
  const rowSeq = useRef(0);
  const listSeq = useRef(0);
  const programsSeq = useRef(0);
  // The member counts after a membership write could not be re-read.
  const [countsStale, setCountsStale] = useState(false);
  // The form as typed now, for a reply that lands after the admin kept typing.
  const formRef = useRef(form);
  useEffect(() => {
    formRef.current = form;
  }, [form]);
  const [programs, setPrograms] = useState<ProgramRow[]>([]);
  const [programsLoad, setProgramsLoad] = useState<'loading' | 'loaded' | 'unavailable'>('loading');
  const [showNewProgram, setShowNewProgram] = useState(false);
  const [newProgramName, setNewProgramName] = useState('');
  const [catalogProgramName, setCatalogProgramName] = useState('');
  const [supportAthleteId, setSupportAthleteId] = useState('');
  // A row's Support button can pick an athlete the roster does not list (the roster
  // was not read): the picker then offers that athlete too, so it names who is shown.
  const supportAthletes = useMemo(() => {
    if (!supportAthleteId || athletes.some((athlete) => athlete.athlete_id === supportAthleteId)) return athletes;
    const row = items.find((item) => item.athlete_id === supportAthleteId);
    return row ? [...athletes, { athlete_id: row.athlete_id, full_name: row.athlete_name }] : athletes;
  }, [athletes, items, supportAthleteId]);

  const reload = useCallback(async (signal?: AbortSignal): Promise<MembershipRow[]> => {
    const seq = ++listSeq.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/memberships`, {
        method: 'GET',
        credentials: 'include',
        signal,
      });
      if (!response.ok) throw new Error('Unable to load memberships.');
      const payload = (await response.json()) as { items?: unknown };
      // A reply without a list is not a list of none.
      if (!Array.isArray(payload.items)) throw new Error('Unable to load memberships.');
      const rows = payload.items as MembershipRow[];
      // A read that a later one overtook does not repaint the table.
      if (seq === listSeq.current) {
        setItems(rows);
        setListRead(true);
      }
      return rows;
    } catch (error) {
      // A failed re-read after a write leaves the list stale: rows on screen
      // stay, but an empty list is no longer a record of none.
      if (seq === listSeq.current) setListRead(false);
      throw error;
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await reload(controller.signal);
      } catch {
        // The list block says it could not load; an aborted load is the page
        // unmounting, not a failure to report.
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reload]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Unable to load athletes.');
        const payload = (await response.json()) as { items?: unknown };
        // A reply without a list is not a gym with no athletes.
        if (!Array.isArray(payload.items)) throw new Error('Unable to load athletes.');
        if (controller.signal.aborted) return;
        setAthletes(payload.items as AthleteOption[]);
        setAthletesLoad('loaded');
      } catch {
        // The memberships list still renders; each athlete picker says the roster was not read.
        if (!controller.signal.aborted) setAthletesLoad('unavailable');
      }
    })();
    return () => controller.abort();
  }, [athletesNonce]);

  // Both athlete pickers read this one list; a re-read starts from "loading".
  const retryAthletes = () => {
    setAthletesLoad('loading');
    setAthletesNonce((n) => n + 1);
  };

  const reloadPrograms = useCallback(async (signal?: AbortSignal) => {
    const seq = ++programsSeq.current;
    const response = await fetch(`${apiBase()}/api/pilot/admin/programs`, {
      method: 'GET',
      credentials: 'include',
      signal,
    });
    if (!response.ok) throw new Error('Unable to load programs.');
    const payload = (await response.json()) as { items?: unknown };
    // A reply without a list is not a catalogue of none: the programs on screen stay.
    if (!Array.isArray(payload.items)) throw new Error('Unable to load programs.');
    // A read that a later one overtook does not repaint the counts.
    if (seq !== programsSeq.current) return;
    setPrograms(payload.items as ProgramRow[]);
    setProgramsLoad('loaded');
    setCountsStale(false);
  }, []);

  /** After a membership write: the programs' member counts follow. A failed
   *  read says so beside the counts, never in what the page says about the save. */
  const refreshCounts = async () => {
    const mine = programsSeq.current + 1;
    try {
      await reloadPrograms();
    } catch {
      if (programsSeq.current !== mine) return;
      setCountsStale(true);
      // It may have overtaken the first read: "loading" would then stand for good.
      setProgramsLoad((current) => (current === 'loading' ? 'unavailable' : current));
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await reloadPrograms(controller.signal);
      } catch {
        // The select degrades to empty; the catalog section says the list
        // could not be read rather than "no programs", which would invite a
        // duplicate program. The page still renders.
        if (controller.signal.aborted) return;
        setProgramsLoad((current) => (current === 'loaded' ? current : 'unavailable'));
      }
    })();
    return () => controller.abort();
  }, [reloadPrograms]);

  /** POSTs a new program to the catalog; returns the created row or null. */
  const postProgram = async (name: string): Promise<ProgramRow | null> => {
    setBusyId('program-new');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/programs`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ program_name: name }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Create failed (${response.status})`);
      }
      const payload = (await response.json()) as { item?: ProgramRow };
      const created = payload.item ?? null;
      // The catalog write has already succeeded; from here on nothing may
      // report the create as failed or lose the new program. The POST
      // returns the counted row shape, so it can stand in for the list
      // entry until a refresh lands.
      if (created) {
        setPrograms((current) => [
          ...current.filter((program) => program.program_id !== created.program_id),
          created,
        ]);
      }
      try {
        await reloadPrograms();
        setErrorMessage(null);
      } catch {
        // Non-fatal: the optimistic row keeps the flow working; the banner
        // only reports the stale list.
        setErrorMessage('The program was created, but the program list could not be refreshed.');
      }
      return created;
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to create the program.');
      return null;
    } finally {
      setBusyId(null);
    }
  };

  /** The enroll form's inline affordance: create, then select the new program. */
  const handleAddProgram = async () => {
    const created = await postProgram(newProgramName);
    if (!created) return;
    setForm((f) => ({ ...f, program_name: created.program_name }));
    setNewProgramName('');
    setShowNewProgram(false);
  };

  const patchProgram = async (programId: string, status: 'active' | 'archived') => {
    setBusyId(`program-${programId}`);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/programs`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ program_id: programId, status }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Update failed (${response.status})`);
      }
      await reloadPrograms();
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to update the program.');
    } finally {
      setBusyId(null);
    }
  };

  /** Closes and clears the form only if it still holds what was sent. */
  const clearFormIfSent = (sent: EnrollForm) => {
    if (!sameForm(formRef.current, sent)) return;
    setShowForm(false);
    setForm(EMPTY_FORM);
  };

  // Says what a list read shows about an unsettled save. Rows read after the
  // write was answered are fresh enough; a newer save owns the outcome.
  const judgeSave = (pending: PendingSave, rows: MembershipRow[]) => {
    if (pending.seq !== saveSeq.current) return;
    setPendingSave(null);
    const { sent } = pending;
    const program = sent.program_name.trim();
    const shown = rows.find((row) => row.athlete_id === sent.athlete_id && row.program_name === program && row.status === 'active');
    if (shown && !isSavedRow({ ...shown }, sent)) {
      // One active row per athlete and program: one with other values was
      // there already, or was changed since. The form keeps what was typed.
      setEnrollNotice({
        tone: 'critical',
        text: `Not saved as typed: the list shows ${shown.athlete_name} already active in ${shown.program_name}, started ${formatGymDay(shown.started_on) ?? shown.started_on}, ${shown.scholarship_percent}% scholarship. Change that row if needed.`,
        recheck: null,
      });
      return;
    }
    if (!shown) {
      const pickedName = athletes.find((athlete) => athlete.athlete_id === sent.athlete_id)?.full_name ?? 'this athlete';
      setEnrollNotice({ tone: 'critical', text: `Not saved: the list does not show ${pickedName} active in ${program}. Save again when ready.`, recheck: null });
      return;
    }
    setEnrollNotice({ tone: 'success', text: `The list now shows ${shown.athlete_name} active in ${shown.program_name}. No need to save again.`, recheck: null });
    clearFormIfSent(sent);
  };

  // The same for an unsettled row change. PROPOSED copy.
  const judgeRow = (pending: PendingRow, rows: MembershipRow[]) => {
    if (pending.seq !== rowSeq.current) return;
    setPendingRow(null);
    setRowNotice(showsChange(rows.find((row) => row.membership_id === pending.membershipId), pending.change)
      ? { tone: 'success', text: `Saved: the list now shows the change for ${pending.athleteName}.`, recheck: null }
      : { tone: 'critical', text: `Not saved: the list does not show the change for ${pending.athleteName}. Try again when ready.`, recheck: null });
  };

  /** Re-reads the list; true when it came back. A read that comes back clears
   *  "didn't refresh" and settles whatever was waiting on it. */
  const recheckList = async (): Promise<boolean> => {
    // reload takes the next read number before its first await.
    const mine = listSeq.current + 1;
    let rows: MembershipRow[];
    try {
      rows = await reload();
    } catch {
      return false;
    }
    // Only the read that repainted the table may say the table is current.
    if (listSeq.current === mine) {
      const clearStale = (current: Notice | null) => (current?.recheck === 'list' ? null : current);
      setEnrollNotice(clearStale);
      setRowNotice(clearStale);
    }
    if (pendingSave) judgeSave(pendingSave, rows);
    if (pendingRow) judgeRow(pendingRow, rows);
    return true;
  };

  /** Settles a write whose answer was lost: read the list, then say what it shows. */
  const settle = async (pending: { kind: 'save'; at: PendingSave } | { kind: 'row'; at: PendingRow }) => {
    let rows: MembershipRow[];
    try {
      rows = await reload();
    } catch {
      if (pending.kind === 'save') {
        if (pending.at.seq !== saveSeq.current) return;
        // The form keeps what was typed until the list can be read.
        setPendingSave(pending.at);
        setEnrollNotice({ tone: 'warning', text: 'Not sure it was saved, and the list could not be read. Check before saving again.', recheck: 'settle' });
      } else {
        if (pending.at.seq !== rowSeq.current) return;
        setPendingRow(pending.at);
        setRowNotice({ tone: 'warning', text: 'Not sure it was saved, and the list could not be read. Check before trying again.', recheck: 'settle' });
      }
      return;
    }
    if (pending.kind === 'save') judgeSave(pending.at, rows);
    else judgeRow(pending.at, rows);
  };

  const patch = async (row: MembershipRow, change: RowChange) => {
    const seq = ++rowSeq.current;
    // Not refused: once the list has said what it shows, the counts follow.
    let wrote = false;
    setBusyId(row.membership_id);
    setRowNotice(null);
    setPendingRow(null);
    try {
      const response = await sendWrite('PATCH', { membership_id: row.membership_id, ...change });
      // Not refused: the counts follow, even when a newer change speaks for the rows.
      wrote = !(response && isRefusal(response.status));
      // One notice slot for the rows: the newest change speaks, and the
      // table shows every row as the server holds it.
      if (seq !== rowSeq.current) return;
      if (response && isRefusal(response.status)) {
        const words = await refusedWords(response, ROW_REFUSAL_WORDS);
        if (seq === rowSeq.current) setRowNotice({ tone: 'critical', text: words, recheck: null });
        return;
      }
      const payload = response?.ok ? ((await response.json().catch(() => null)) as { item?: Partial<MembershipRow> } | null) : null;
      if (payload?.item?.membership_id === row.membership_id && showsChange(payload.item, change)) {
        // The change is saved; a failed refresh is only a stale list.
        if (!(await recheckList()) && seq === rowSeq.current) {
          setRowNotice({ tone: 'warning', text: "Saved. The list didn't refresh.", recheck: 'list' });
        }
        return;
      }
      // A 5xx, no answer, or a reply that does not show the change: not known yet.
      await settle({ kind: 'row', at: { seq, membershipId: row.membership_id, athleteName: row.athlete_name, change } });
    } finally {
      setBusyId(null);
      if (wrote) void refreshCounts();
    }
  };

  const handleCreate = async () => {
    const sent = form;
    const seq = ++saveSeq.current;
    let wrote = false;
    setBusyId('new');
    setEnrollNotice(null);
    setPendingSave(null);
    try {
      const response = await sendWrite('POST', sent);
      if (response && isRefusal(response.status)) {
        // Refused before writing: nothing saved, and the form keeps what was typed.
        setEnrollNotice({ tone: 'critical', text: await refusedWords(response, ENROLL_REFUSAL_WORDS), recheck: null });
        return;
      }
      wrote = true;
      const payload = response?.ok ? ((await response.json().catch(() => null)) as { item?: unknown } | null) : null;
      if (payload && isSavedRow(payload.item, sent)) {
        // Confirmed: from here nothing may report the save as failed or lose
        // the row. The reply is the list's own row shape, so it stands in
        // until a refresh lands.
        const saved = payload.item;
        setItems((current) => [...current.filter((row) => row.membership_id !== saved.membership_id), saved]);
        clearFormIfSent(sent);
        if (!(await recheckList())) {
          setEnrollNotice({ tone: 'warning', text: `Saved: ${saved.athlete_name} in ${saved.program_name}. The list didn't refresh.`, recheck: 'list' });
        }
        return;
      }
      // A 5xx, no answer, or a reply that does not show the row: not known yet.
      await settle({ kind: 'save', at: { seq, sent } });
    } finally {
      setBusyId(null);
      if (wrote) void refreshCounts();
    }
  };

  const checkAgain = async () => {
    setChecking(true);
    try {
      await recheckList();
    } finally {
      setChecking(false);
    }
  };

  /* The catalog itself: every persistent group this gym runs, with
     its live headcount. Archiving retires the name from the enroll
     select; it never touches membership rows -- enrollment history
     is a record, not a casualty of tidying the list. */
  // Lane BT, BOA-20: on a gym's first run there is no program to enroll
  // into, and "Create program" sat at the foot of the page, after the
  // memberships list and Support provided. When the catalog read has answered
  // and holds none, the catalog comes first; loading, unread, or one program
  // or more, it stays where it was. One element, placed in one spot or the other.
  const programsFirst = programsLoad === 'loaded' && programs.length === 0;
  const programsCatalog = (
    <section
      {...(newLook
        ? { className: `${s.sheet} ${s.programs}`, 'data-paper': true }
        : { className: `mat-paper ${programsFirst ? 'mb-[var(--s5)]' : 'mt-[var(--s5)]'} overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]` })}
    >
      {programsLoad === 'loading' ? (
        <div className="flex justify-center py-[var(--s5)]">
          <span className="working">Loading programs…</span>
        </div>
      ) : programsLoad === 'unavailable' ? (
        <div className="empty">
          <div className="empty-title">Programs could not be read</div>
          <p className="empty-msg mx-auto">This is not a record of none, and a program may already exist. Reload the page before creating one.</p>
        </div>
      ) : programs.length === 0 ? (
        <div className="empty">
          <div className="empty-title">No programs on record</div>
          <p className="empty-msg mx-auto">Create the first program to enroll athletes into it.</p>
        </div>
      ) : (
        <Wide newLook={newLook}>
        <table className="ledger">
          <caption className="text-left">
            Programs
            {countsStale ? <span className="block t-body">The member counts may be out of date: the programs could not be read again.</span> : null}
          </caption>
          <thead>
            <tr>
              <th scope="col">Program</th>
              <th scope="col">Status</th>
              <th scope="col">Active members</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {programs.map((program) => {
              const badge = PROGRAM_BADGE[program.status] ?? PROGRAM_BADGE.active;
              return (
                <tr key={program.program_id}>
                  <td className="font-bold">{program.program_name}</td>
                  <td><span className={badge.className}><i aria-hidden="true">{badge.glyph}</i>{program.status}</span></td>
                  <td>{program.active_member_count}</td>
                  <td>
                    <button type="button" className="btn--lever"
                      disabled={busyId === `program-${program.program_id}`}
                      onClick={() => void patchProgram(program.program_id, program.status === 'active' ? 'archived' : 'active')}>
                      {program.status === 'active' ? 'Archive' : 'Reactivate'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </Wide>
      )}
      <div className={newLook ? s.create : 'mt-[var(--s4)] flex items-center gap-[var(--s2)]'}>
        <label className="t-label" htmlFor="program-create-name">Program name</label>
        <input id="program-create-name" className="input" value={catalogProgramName}
          onChange={(e) => setCatalogProgramName(e.target.value)} />
        <button type="button" className="btn" disabled={busyId === 'program-new' || !catalogProgramName.trim()}
          onClick={() => void (async () => {
            const created = await postProgram(catalogProgramName);
            if (created) setCatalogProgramName('');
          })()}>
          {busyId === 'program-new' ? 'Creating…' : 'Create program'}
        </button>
      </div>
    </section>
  );

  return (
    <RoleSessionGate allowedRoles={['admin']}>
      <main className="room room--office min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div className={newLook ? s.room : 'mx-auto w-full max-w-4xl'}>
          <header className={newLook ? undefined : 'mb-[var(--s5)]'}>
            {newLook ? null : <p className="t-eyebrow">Revenue</p>}
            <h1 className={newLook ? undefined : 't-command mt-[var(--s3)]'} style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Program Memberships</h1>
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              Who is enrolled in what, with scholarships recorded as discounts — a full scholarship
              is 100%, never an athlete waved invisibly past the system. No billing happens here;
              fees are planned with the payment lanes, and nothing reads these records for billing yet.
            </p>
          </header>

          {errorMessage && (
            <div className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Failed</p>
                <p className="alert-msg">{errorMessage}</p>
              </div>
            </div>
          )}

          {programsFirst ? programsCatalog : null}

          <div className="mb-[var(--s4)]">
            <button type="button" className="btn" onClick={() => setShowForm((current) => !current)}>
              {showForm ? 'Close form' : 'Enroll athlete'}
            </button>
          </div>

          {enrollNotice && <OutcomeNotice notice={enrollNotice} checking={checking} onCheckAgain={() => void checkAgain()} />}

          {showForm && (
            /* "Paper forms" is this room's Feel line and mat-paper appeared on
               no /admin route. The design system's own guardian-portal screen
               is the pattern: .field / .input / .select / .btn on a paper
               panel. */
            <section {...(newLook ? { className: `${s.sheet} ${s.form}`, 'data-paper': true } : { className: 'mat-paper mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s5)]' })}>
              <div className="grid gap-[var(--s3)] md:grid-cols-2">
                <div className="field">
                  <label className="t-label" htmlFor="membership-athlete">Athlete</label>
                  <select id="membership-athlete" className="select" value={form.athlete_id}
                    onChange={(e) => setForm((f) => ({ ...f, athlete_id: e.target.value }))}>
                    <option value="">Choose an athlete</option>
                    {athletes.map((athlete) => (
                      <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                    ))}
                  </select>
                  <RosterNotice state={athletesLoad} empty={athletes.length === 0} onCheckAgain={retryAthletes} />
                </div>
                <div className="field">
                  <label className="t-label" htmlFor="program-name">Program</label>
                  {/* A select fed by the catalog, not free text: retyping the
                      name is how one group used to split into two spellings. */}
                  <select id="program-name" className="select" value={form.program_name}
                    onChange={(e) => setForm((f) => ({ ...f, program_name: e.target.value }))}>
                    <option value="">Select a program…</option>
                    {programs.filter((program) => program.status === 'active').map((program) => (
                      <option key={program.program_id} value={program.program_name}>{program.program_name}</option>
                    ))}
                  </select>
                  {showNewProgram ? (
                    <div className="mt-[var(--s2)] flex items-center gap-[var(--s2)]">
                      <input aria-label="New program name" className="input" value={newProgramName}
                        onChange={(e) => setNewProgramName(e.target.value)} />
                      <button type="button" className="btn" disabled={busyId === 'program-new' || !newProgramName.trim()}
                        onClick={() => void handleAddProgram()}>
                        {busyId === 'program-new' ? 'Adding…' : 'Add program'}
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="btn--lever mt-[var(--s2)]" onClick={() => setShowNewProgram(true)}>
                      New program
                    </button>
                  )}
                </div>
                <div className="field">
                  <label className="t-label" htmlFor="started-on">Start date</label>
                  <input id="started-on" type="date" className="input" value={form.started_on}
                    onChange={(e) => setForm((f) => ({ ...f, started_on: e.target.value }))} />
                </div>
                <div className="field">
                  <label className="t-label" htmlFor="scholarship-percent">Scholarship</label>
                  <select id="scholarship-percent" className="select" value={form.scholarship_percent}
                    onChange={(e) => setForm((f) => ({ ...f, scholarship_percent: Number(e.target.value) }))}>
                    {SCHOLARSHIP_LEVELS.map((level) => (
                      <option key={level} value={level}>{level === 0 ? 'None' : `${level}% discount`}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="mt-[var(--s4)]">
                <button type="button" className="btn" disabled={busyId === 'new'} onClick={() => void handleCreate()}>
                  {busyId === 'new' ? 'Saving…' : 'Save membership'}
                </button>
              </div>
            </section>
          )}

          {rowNotice && <OutcomeNotice notice={rowNotice} checking={checking} onCheckAgain={() => void checkAgain()} />}

          {loading ? (
            <div className="flex justify-center py-[var(--s7)]">
              <span className="working">Loading memberships…</span>
            </div>
          ) : !listRead && items.length === 0 ? (
            <div className="mat-leather rounded-[var(--r-lg)]">
              <div className="empty">
                <div className="empty-title">Couldn&apos;t load memberships.</div>
                <button type="button" className="btn btn--ghost mt-[var(--s3)]" disabled={checking} onClick={() => void checkAgain()}>
                  {checking ? 'Checking…' : 'Check again'}
                </button>
              </div>
            </div>
          ) : items.length === 0 ? (
            <div className="mat-leather rounded-[var(--r-lg)]">
              <div className="empty">
                <div className="empty-title">No memberships on record</div>
                <p className="empty-msg mx-auto">When an athlete enrolls in a program, it gets filed here.</p>
              </div>
            </div>
          ) : (
            /* Enrollments are records, not cards: one ruled row each, on the
               sheet this office keeps its registers on. */
            <section {...(newLook ? { className: `${s.sheet} ${s.book}`, 'data-paper': true } : { className: 'mat-paper overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]' })}>
              <table className="ledger">
                <caption className="text-left">Program memberships</caption>
                <thead>
                  <tr>
                    <th scope="col">Athlete</th>
                    <th scope="col">Program</th>
                    <th scope="col">Status</th>
                    <th scope="col">Scholarship</th>
                    <th scope="col">Dates</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => {
                    const badge = STATUS_BADGE[row.status] ?? STATUS_BADGE.active;
                    return (
                      <tr key={row.membership_id}>
                        <td className="font-bold">{row.athlete_name}</td>
                        <td>{row.program_name}</td>
                        <td><span className={badge.className}><i aria-hidden="true">{badge.glyph}</i>{row.status}</span></td>
                        <td>
                          {row.scholarship_percent > 0 ? (
                            <span className="badge badge--monitor"><i aria-hidden="true">◉</i>{row.scholarship_percent}% scholarship</span>
                          ) : (
                            <span aria-hidden="true">—</span>
                          )}
                        </td>
                        <td className="ledger-id whitespace-nowrap">
                          {/* Plain dates: formatGymDay keeps the calendar day (a date read as
                              UTC midnight showed the day before at the gym). */}
                          since {formatGymDay(row.started_on)}
                          {row.ended_on ? ` — ended ${formatGymDay(row.ended_on)}` : ''}
                        </td>
                        <td>
                          <div className="flex flex-wrap items-center gap-[var(--s2)]">
                            {/* .btn--ghost is bone text on a translucent black
                                wash, tuned for leather; a lever carries its own
                                dark surface and reads on the sheet. */}
                            {(NEXT_ACTIONS[row.status] ?? []).map((action) => (
                              <button key={action.status} type="button" className="btn--lever"
                                disabled={busyId === row.membership_id}
                                onClick={() => void patch(row, { status: action.status })}>
                                {action.label}
                              </button>
                            ))}
                            <button type="button" className="btn--lever"
                              aria-label={`Support provided to ${row.athlete_name}`}
                              onClick={() => setSupportAthleteId(row.athlete_id)}>
                              Support
                            </button>
                            {row.status !== 'ended' && (
                              <label className="t-label flex items-center gap-[var(--s2)]" htmlFor={`scholarship-${row.membership_id}`}>
                                Scholarship
                                <select id={`scholarship-${row.membership_id}`} className="select" value={row.scholarship_percent}
                                  disabled={busyId === row.membership_id}
                                  onChange={(e) => void patch(row, { scholarship_percent: Number(e.target.value) })}>
                                  {SCHOLARSHIP_LEVELS.map((level) => (
                                    <option key={level} value={level}>{level === 0 ? 'None' : `${level}%`}</option>
                                  ))}
                                </select>
                              </label>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          )}

          <SupportSection newLook={newLook} athletes={supportAthletes} athletesLoad={athletesLoad} onRetryAthletes={retryAthletes}
            athleteId={supportAthleteId} onAthlete={setSupportAthleteId} />

          {programsFirst ? null : programsCatalog}

          <div className="mt-[var(--s5)]">
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
