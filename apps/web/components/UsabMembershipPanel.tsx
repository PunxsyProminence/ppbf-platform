'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { formatCalendarDay } from '@/lib/calendarDay';
import { apiBase } from '@/src/lib/apiBase';
import { gymDayIso } from '@/src/lib/gymTime';
import { refusalWords } from '@/src/lib/serverRefusalWords';

// A member's USA Boxing membership, the staff record (Backbone P12 as SP-3;
// lane BB-2, PR BB2-11), on /coach/usa-boxing for the member the page picked.
// The page remounts it (a key) for another member.
//
// ONE RECORD PER MEMBER (plan #2309 Q1 A), saved whole: every fact is sent,
// with the usab_recorded_at it was read with; the next save sends the one the
// save answered. A record changed meanwhile is refused (409): it is read again
// and the coach's own edits are kept over it. Unknown is never none, no or
// active: a fact not recorded says so, and a club row only the roster import
// made (no usab_recorded_at) is not a recorded membership. Nothing here holds
// any other save. It reimplements NO authorization: the route decides
// standing and every rule.

type Pairs = ReadonlyArray<readonly [string, string]>;
// All words PROPOSED (lane BB-2). The professional label is the research's (RF item 9).
export const TYPE_WORDS: Pairs = [
  ['athlete', 'Athlete'], ['masters', 'Masters'], ['non_athlete', 'Non-athlete'],
  ['junior_fitness_non_contact', 'Junior fitness (non-contact)'], ['adult_fitness_non_contact', 'Adult fitness (non-contact)'],
];
export const STATUS_WORDS: Pairs = [
  ['active', 'Active (PPBF’s word)'], ['administrative_hold', 'Administrative hold'], ['medical_suspension', 'Medical suspension'],
  ['in_progress', 'In progress'], ['suspended', 'Suspended'],
];
export const PASSBOOK_WORDS: Pairs = [
  ['with_member', 'With the member'], ['sent_to_lbc', 'Sent to the LBC registration chair'], ['not_issued', 'Not issued'],
  ['unknown', 'Not recorded'],
];
export const PROFESSIONAL_WORDS: Pairs = [['yes', 'Yes'], ['no', 'No'], ['unknown', 'Not recorded']];
const YES_NO: Pairs = [['yes', 'Yes'], ['no', 'No']];
const PROFESSIONAL_LABEL = 'Competed as a professional in any combat sport (boxing, MMA, kickboxing…)';

const NO_ACCESS = 'You don’t have access to this member’s USA Boxing record. It is shown to the coaches and gym admins of the member’s own gym.';
const NOT_READ = 'The USA Boxing record could not be read. This does not mean there is none.';
// Said with what the re-read found, when the alert is drawn (it sits under the form).
const STALE = 'This member’s USA Boxing record changed since it was read.';
const NOT_KNOWN = 'No answer came back, so this may or may not have saved.';
const REREAD = 'It was read again: what is on file now is listed at the top, and your changes are still in the form. Check them before saving again.';
const NOT_REREAD = 'It could not be read again. Your changes are still in the form; use Try again at the top before saving.';
const KIOSK_TEXT = { fontSize: 'var(--t-md)' } as const;
const KIOSK_TITLE = { fontSize: 'var(--t-md)', lineHeight: 1.25 } as const;

export interface UsabMembership {
  membership_type: string;
  also_masters: boolean | null;
  usab_member_id: string | null;
  usab_status: string | null;
  usab_expires_on: string | null;
  passbook_status: string;
  competed_as_professional: string;
  usab_recorded_at: string | null;
}

function isMembership(value: unknown): value is UsabMembership {
  if (!value || typeof value !== 'object') return false;
  const m = value as Record<string, unknown>;
  return ['membership_type', 'passbook_status', 'competed_as_professional'].every((k) => typeof m[k] === 'string')
    && ['usab_member_id', 'usab_status', 'usab_expires_on', 'usab_recorded_at'].every((k) => m[k] === null || typeof m[k] === 'string')
    && (m.also_masters === null || typeof m.also_masters === 'boolean');
}

const words = (pairs: Pairs, value: string | null) => pairs.find(([key]) => key === value)?.[1] ?? value ?? 'Not recorded';

/** The expiry against the gym's today: a membership runs to its 31 December. */
export function expiryWords(expiresOn: string | null, today: string): string {
  if (!expiresOn) return 'Expiry not recorded';
  return `${expiresOn < today ? 'Expired on' : 'Expires on'} ${formatCalendarDay(expiresOn)}`;
}

type Form = { type: string; also: string; memberId: string; status: string; year: string; passbook: string; professional: string };
const formOf = (m: UsabMembership | null): Form => ({
  type: m?.membership_type ?? '', also: m?.also_masters === true ? 'yes' : m?.also_masters === false ? 'no' : '',
  memberId: m?.usab_member_id ?? '', status: m?.usab_status ?? '', year: m?.usab_expires_on?.slice(0, 4) ?? '',
  passbook: m?.passbook_status ?? 'unknown', professional: m?.competed_as_professional ?? 'unknown',
});

export default function UsabMembershipPanel({ athleteId, athleteName, locked = false, onBusy }: {
  athleteId: string;
  athleteName: string;
  /** The page's other panel has a write out: one write across the page. */
  locked?: boolean;
  /** Told when a save starts and ends, so the page can lock its member pick and the other panel. */
  onBusy?: (busy: boolean) => void;
}) {
  const [onFile, setOnFile] = useState<{ membership: UsabMembership | null; today: string } | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // The coach's edits over the record on file; kept when a stale save reads it again.
  const [edits, setEdits] = useState<Partial<Form>>({});
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [unsure, setUnsure] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const writing = useRef(false);
  const readSeq = useRef(0);

  const read = useCallback(async () => {
    const seq = ++readSeq.current;
    const current = () => live.current && seq === readSeq.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/usab-membership?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include' });
      if (!current()) return;
      const payload = ((await response.json().catch(() => null)) ?? {}) as { membership?: unknown; today?: unknown };
      if (!current()) return;
      if (response.status === 403) {
        setReadError(NO_ACCESS);
      } else if (response.ok && (payload.membership === null || isMembership(payload.membership)) && typeof payload.today === 'string') {
        setReadError(null);
        setOnFile({ membership: payload.membership, today: payload.today });
      } else {
        setReadError(NOT_READ);
      }
    } catch {
      if (current()) setReadError(NOT_READ);
    }
  }, [athleteId]);

  // The read is the outside system this effect keeps in step with; its state lands after the fetch.
  useEffect(() => { void read(); }, [read]);
  useEffect(() => { onBusy?.(busy); }, [busy, onBusy]);
  useEffect(() => () => onBusy?.(false), [onBusy]);
  // The form closed on a save: focus goes to what the save answered.
  useEffect(() => { if (saved) outcomeRef.current?.focus(); }, [saved]);

  const m = onFile?.membership ?? null;
  const recorded = m?.usab_recorded_at ? m : null;
  const form: Form = { ...formOf(recorded), ...edits };
  // Off an athlete membership the Masters answer is null (Q1 A); back on it, the record's own applies again.
  const set = (field: keyof Form, value: string) => setEdits((e) => {
    const next: Partial<Form> = { ...e, [field]: value };
    if (field === 'type' && value === 'athlete') delete next.also;
    else if (field === 'type') next.also = '';
    return next;
  });
  const refuse = (text: string) => { setUnsure(false); setSaved(null); setRefusal(text); };
  const close = () => { setOpen(false); setEdits({}); setRefusal(null); setUnsure(false); };

  const submit = async () => {
    if (writing.current || locked || !onFile) return;
    const year = form.year.trim();
    if (!form.type || (year && !/^\d{4}$/.test(year))) {
      refuse(!form.type ? 'Choose the membership type; Save needs it.' : 'Enter the expiry year as four digits, for example 2026.');
      return;
    }
    writing.current = true;
    setBusy(true);
    setRefusal(null);
    setUnsure(false);
    setSaved(null);
    let after: string | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/usab-membership`, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'record', athlete_id: athleteId, membership_type: form.type,
          also_masters: form.type === 'athlete' && form.also ? form.also === 'yes' : null,
          usab_member_id: form.memberId.trim() || null, usab_status: form.status || null,
          usab_expires_on: year ? `${year}-12-31` : null, passbook_status: form.passbook,
          competed_as_professional: form.professional, expected_recorded_at: onFile.membership?.usab_recorded_at ?? null,
        }),
      });
      const payload = ((await response.json().catch(() => null)) ?? {}) as { error?: string; code?: string; membership?: unknown; today?: unknown };
      if (!live.current) return;
      if (response.ok) {
        setOpen(false);
        setEdits({});
        setSaved('USA Boxing record saved.');
        // The next save sends the usab_recorded_at this answer carries; a read still out is overtaken by it.
        if (isMembership(payload.membership) && typeof payload.today === 'string') {
          readSeq.current += 1;
          setReadError(null);
          setOnFile({ membership: payload.membership, today: payload.today });
        } else {
          await read();
        }
      } else if (response.status === 409 && payload.code === 'USAB_MEMBERSHIP_STALE') {
        after = STALE;
      } else if (response.status < 500) {
        refuse(refusalWords({ error: payload.error, status: response.status }));
      } else {
        after = NOT_KNOWN;
      }
    } catch {
      after = NOT_KNOWN;
    } finally {
      if (live.current && after) {
        await read();
        setUnsure(after === NOT_KNOWN);
        setRefusal(after);
      }
      writing.current = false;
      if (live.current) setBusy(false);
    }
  };

  const select = (id: string, label: string, field: keyof Form, options: Pairs, blank?: string) => (
    <div className="field">
      <label className="t-label" htmlFor={id}>{label}</label>
      <select id={id} className="select input--kiosk" value={form[field]} onChange={(event) => set(field, event.target.value)}>
        {blank !== undefined && <option value="">{blank}</option>}
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </div>
  );
  const action = recorded ? 'Change the USA Boxing record' : 'Record the USA Boxing record';
  const message = refusal === STALE || refusal === NOT_KNOWN ? `${refusal} ${readError ? NOT_REREAD : REREAD}` : refusal;

  return (
    <section className="mat-paper rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s3)]" data-kept="" aria-label={`USA Boxing membership: ${athleteName}`}
      data-testid="usab-membership">
      <p className="t-body">
        PPBF is a registered USA Boxing club: USA Boxing members spar only with USA Boxing members. Source: PPBF owner rule
        (RULES section 9, 2026-10-24); USA Boxing Rule 1.2 (2026).
      </p>
      {readError ? (
        <div className="space-y-[var(--s2)]">
          <p className="t-body" role="alert">{readError}</p>
          {readError === NOT_READ && (
            <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => void read()}>Try again</button>
          )}
        </div>
      ) : !onFile ? (
        <p className="t-muted">Reading the USA Boxing record…</p>
      ) : !m ? (
        <p className="t-body">No USA Boxing membership recorded for this member yet.</p>
      ) : !recorded ? (
        <p className="t-body">Membership type from the roster import: {words(TYPE_WORDS, m.membership_type)}. Not yet recorded by staff.</p>
      ) : (
        <ul className="space-y-[var(--s1)]" aria-label="On file">
          <li className="t-body">
            Membership: {words(TYPE_WORDS, m.membership_type)}
            {m.membership_type === 'athlete' && `; also Masters: ${m.also_masters === null ? 'not recorded' : m.also_masters ? 'yes' : 'no'}`}
          </li>
          <li className="t-body">USA Boxing member id: {m.usab_member_id ?? 'not recorded'}</li>
          <li className="t-body">
            Status: {m.usab_status ? words(STATUS_WORDS, m.usab_status) : 'not recorded'}. Recorded {formatCalendarDay(gymDayIso(recorded.usab_recorded_at))}.
          </li>
          <li className="t-body">{expiryWords(m.usab_expires_on, onFile.today)}</li>
          <li className="t-body">Passbook: {m.passbook_status === 'unknown' ? 'not recorded' : words(PASSBOOK_WORDS, m.passbook_status)}</li>
          <li className="t-body">
            {PROFESSIONAL_LABEL}: {m.competed_as_professional === 'unknown' ? 'not recorded' : words(PROFESSIONAL_WORDS, m.competed_as_professional)}
          </li>
        </ul>
      )}

      {open && onFile ? (
        <fieldset disabled={busy || locked} className="border-0 p-0 m-0 space-y-[var(--s3)]">
          <legend className="t-eyebrow">{action}</legend>
          {select('usab-type', 'Membership type', 'type', TYPE_WORDS, 'Choose the membership type')}
          {form.type === 'athlete' && select('usab-also-masters', 'Also holds a Masters membership (ages 35 to 40 may hold both)', 'also', YES_NO, 'Not recorded')}
          <div className="field">
            <label className="t-label" htmlFor="usab-member-id">USA Boxing member id</label>
            <input id="usab-member-id" className="input input--kiosk" maxLength={40} value={form.memberId}
              onChange={(event) => set('memberId', event.target.value)} />
          </div>
          {select('usab-status', 'Status', 'status', STATUS_WORDS, 'Not recorded')}
          <div className="field">
            <label className="t-label" htmlFor="usab-year">Expiry year (a membership ends on 31 December)</label>
            <input id="usab-year" className="input input--kiosk" inputMode="numeric" maxLength={4} value={form.year}
              onChange={(event) => set('year', event.target.value)} />
          </div>
          {select('usab-passbook', 'Passbook', 'passbook', PASSBOOK_WORDS)}
          {select('usab-professional', PROFESSIONAL_LABEL, 'professional', PROFESSIONAL_WORDS)}
          <div className="flex flex-wrap gap-[var(--s3)]">
            <button type="button" className="btn" onClick={() => void submit()}>{busy ? 'Saving…' : 'Save USA Boxing record'}</button>
            <button type="button" className="btn btn--ghost" onClick={close}>Cancel</button>
          </div>
        </fieldset>
      ) : onFile && !readError && (
        <button type="button" className="btn btn--ghost" disabled={busy || locked} onClick={() => { setSaved(null); setOpen(true); }}>
          {action}
        </button>
      )}

      <div ref={outcomeRef} tabIndex={-1} className="space-y-[var(--s2)]">
        {message && (
          <div className="alert alert--warning" role="alert">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              <p className="alert-title" style={KIOSK_TITLE}>{unsure ? 'Not known if saved' : 'Not saved'}</p>
              <p className="alert-msg" style={KIOSK_TEXT}>{message}</p>
            </div>
          </div>
        )}
        <p className="t-body" role="status">{saved ?? ''}</p>
      </div>

      <p className="t-body text-[color:var(--bone-300)]">
        About status: USA Boxing Rule 2.2.1 (2026) lists administrative hold, medical suspension, in progress and suspended; a
        member under any of them is not eligible for USA Boxing sanctioned competition. “Active” is PPBF’s word, not one of
        USA Boxing’s labels.
      </p>
      <p className="t-body text-[color:var(--bone-300)]">
        About the passbook: USA Boxing’s documents disagree. Rule 5.1(4) (2026) says athlete physicals are not to be stored in
        the passbook; the 2026 Revisions List gives the reason, to comply with federal regulations. The athlete physical form
        (rev. 6/2026) says to attach its signature page to the passbook; for Masters, Rule Book App. H 8b and the Medical
        Handbook (10.4) keep the Fit to Box form in it; and the Handbook (3.2.5) has referral consult notes and test results
        documented in it. The app records the physical’s details, never the form.
      </p>
    </section>
  );
}
