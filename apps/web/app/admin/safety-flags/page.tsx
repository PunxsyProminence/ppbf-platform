'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import BackHome from '@/components/BackHome';
import RoleLink from '@/components/RoleLink';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateShort } from '@/src/lib/gymTime';
import { UNSAFE_BEHAVIOR_TYPES, unsafeBehaviorLabel } from '@/src/server/pilot/unsafeBehaviorFlags';

// The safety-flags board (register module 170): the first consumer of the
// open-flag queue API. Everything here rides the existing route's own
// contract -- coach/admin audience, org-scoped reads, a MANDATORY note on
// every resolution (the false-positive learning signal, not friction), and
// the rule the module enforces server-side is mirrored in what the client
// offers: an external_rule flag cannot be bypassed, only acknowledged.
//
// Honesty rules, same as every safety surface: a failed read admits flags
// may exist; an empty healthy read says a flag would appear here; unknown
// is never rendered as clear.

interface FlagRow {
  flag_id: string;
  athlete_id: string | null;
  flag_class: 'system_guidance' | 'external_rule';
  flag_code: string;
  severity: 'advisory' | 'attention' | 'blocking_display';
  triggered_by: string;
  trigger_detail: string;
  evidence_basis: string;
  created_at: string;
  /** Who the flag is about, in words; worded on the server, never an id. */
  subject_label?: string;
}

/*
 * WHICH BLOCKING FLAG IS A MEDICAL STOP (Overwatch Q5, applying Jason's card
 * OW25-48 A: "Medical-stop mark only for a medical stop"; lane U1, SC2-3).
 * Only a clinician's stop keeps the mark: concussion_rest_period and
 * rtp_not_cleared (both human-entry only, safetyFlags.ts
 * MEDICAL_HUMAN_ONLY_FLAG_CODES). Every other blocking flag is "blocking" on
 * the restricted rung, ▲ and the word.
 */
const MEDICAL_STOP_FLAG_CODES: ReadonlySet<string> = new Set(['concussion_rest_period', 'rtp_not_cleared']);

function flagBadge(flag: { severity: string; flag_code: string }): { className: string; glyph: string; label: string } {
  if (flag.severity === 'blocking_display' && !MEDICAL_STOP_FLAG_CODES.has(flag.flag_code)) {
    return { className: 'badge badge--restricted', glyph: '▲', label: 'blocking' };
  }
  return SEVERITY_BADGE[flag.severity] ?? SEVERITY_BADGE.advisory;
}

const SEVERITY_BADGE: Record<string, { className: string; glyph: string; label: string }> = {
  blocking_display: { className: 'badge badge--locked', glyph: '✕', label: 'blocking' },
  attention: { className: 'badge badge--restricted', glyph: '▲', label: 'attention' },
  advisory: { className: 'badge badge--monitor', glyph: '◉', label: 'advisory' },
};

const RESOLUTIONS = [
  { value: 'acted_on', label: 'Acted on' },
  { value: 'true_but_not_actionable', label: 'True, not actionable' },
  { value: 'false_positive', label: 'False positive' },
  { value: 'acknowledged_external_constraint', label: 'Acknowledged external constraint' },
  { value: 'deferred', label: 'Deferred' },
] as const;

interface RosterAthlete { athlete_id: string; full_name?: string }

const RAISE_SEVERITIES = [
  { value: 'advisory', label: 'Advisory' },
  { value: 'attention', label: 'Attention' },
  { value: 'blocking_display', label: 'Blocking' },
] as const;

const EMPTY_RAISE = { athleteId: '', code: '', severity: 'advisory', detail: '' };

/*
 * RAISING AN UNSAFE-BEHAVIOUR FLAG (CAP-K-007, lane SAFE-1; Overwatch GO and
 * answer A on #2481). A person picks one of the listed types
 * (unsafeBehaviorFlags.ts) and the athlete; the existing POST route does the
 * rest under its own roles and athlete gate, and always records the flag as
 * human_entry. The athlete list is the existing roster read, fetched only
 * when the form is opened: a coach gets their whole gym, which is the same
 * set the POST gate admits. Nothing here warns, gates or blocks.
 */
interface RaiseFormProps {
  readonly onRaised: () => Promise<void>;
  readonly onCancel: () => void;
  /** The open flags the page holds now, or null when no read of the list has worked yet. */
  readonly openFlags: () => readonly FlagRow[] | null;
  /** Reads the open list again; 'shown' when the page now holds a newer one. */
  readonly reload: () => Promise<'shown' | 'failed' | 'stale'>;
}

/** The open flags of this kind for this athlete, by id. */
function sameKindOpen(flags: readonly FlagRow[], athleteId: string, code: string): Set<string> {
  return new Set(flags.filter((flag) => flag.athlete_id === athleteId && flag.flag_code === code).map((flag) => flag.flag_id));
}

function RaiseUnsafeBehaviorForm({ onRaised, onCancel, openFlags, reload }: RaiseFormProps) {
  const [roster, setRoster] = useState<RosterAthlete[] | null>(null);
  const [draft, setDraft] = useState(EMPTY_RAISE);
  const [busy, setBusy] = useState(false);
  // Set at the press itself, so a second press in the same moment sends nothing.
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('roster');
        const payload = (await response.json()) as { items?: RosterAthlete[] };
        // The roster read carries more than a picker needs; only the id and
        // the name are kept.
        setRoster((payload.items ?? []).map(({ athlete_id, full_name }) => ({ athlete_id, full_name })));
      } catch {
        if (controller.signal.aborted) return;
        setError('Could not get the athlete list, so a flag cannot be raised here right now.');
      }
    })();
    return () => controller.abort();
  }, []);

  const submit = async () => {
    if (sending.current || !draft.athleteId || !draft.code) return;
    sending.current = true;
    setBusy(true);
    const sent = draft;
    // What the page held before the press, to tell a flag this press may have raised from one already there.
    const held = openFlags();
    const before = held === null ? null : sameKindOpen(held, sent.athleteId, sent.code);
    try {
      const answer = await requestWithDeadline(`${apiBase()}/api/pilot/safety-flags`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athlete_id: sent.athleteId,
          flag_class: 'system_guidance',
          flag_code: sent.code,
          severity: sent.severity,
          trigger_detail: sent.detail.trim(),
        }),
      });
      if (answer.kind === 'answered' && answer.ok) {
        setError(null);
        await onRaised();
        return;
      }
      if (answer.kind === 'answered' && answer.status >= 400 && answer.status < 500) {
        // Only a refusal says nothing was raised.
        const reason = (answer.body as { error?: unknown } | undefined)?.error;
        const said = typeof reason === 'string' && reason.trim() ? reason.trim() : `Raising the flag was refused (${answer.status})`;
        setError(`${/[.!?]$/.test(said) ? said : `${said}.`} No flag was raised.`);
        return;
      }
      // A lost answer or a 5xx: the flag may be there. Read the list again; what was typed stays.
      const read = await reload();
      const unknown = 'It is not known whether this flag was raised.';
      if (read === 'shown') {
        const now = sameKindOpen(openFlags() ?? [], sent.athleteId, sent.code);
        if (before === null) {
          // The list was not known at the press: nothing here can say a flag is new.
          setError(now.size > 0
            ? `${unknown} The open list now shows a flag of this kind for this athlete; it may be this one. Check it before raising again.`
            : `${unknown} The open list was read again and shows no flag of this kind for this athlete.`);
          return;
        }
        const appeared = [...now].some((flagId) => !before.has(flagId));
        setError(appeared
          ? `${unknown} The open list now shows a flag of this kind for this athlete that was not on this page when you pressed. Check it before raising again.`
          : `${unknown} The open list was read again and shows no new flag of this kind for this athlete.`);
      } else if (read === 'failed') {
        setError(`${unknown} The open list could not be read again. Check it before raising again.`);
      } else {
        setError(`${unknown} Check the open list before raising again.`);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="raise-heading" className="mat-leather mb-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s4)]">
      <h2 id="raise-heading" className="t-label">Raise an unsafe-behaviour flag</h2>
      {error && (
        <div className="alert alert--warning mt-[var(--s2)]" role="alert">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <div className="alert-body">
            <p className="alert-title">Attention</p>
            <p className="alert-msg">{error}</p>
          </div>
        </div>
      )}
      <div className="mt-[var(--s3)] grid gap-[var(--s2)] md:max-w-lg">
        <div className="field">
          <label className="t-label" htmlFor="raise-athlete">Athlete</label>
          <select id="raise-athlete" className="select" value={draft.athleteId} disabled={roster === null}
            onChange={(e) => !sending.current && setDraft((d) => ({ ...d, athleteId: e.target.value }))}>
            <option value="">{roster !== null ? 'Choose an athlete' : error ? 'Athlete list unavailable' : 'Getting athletes…'}</option>
            {(roster ?? []).map((athlete) => (
              <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name || athlete.athlete_id}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="t-label" htmlFor="raise-type">What was unsafe</label>
          <select id="raise-type" className="select" value={draft.code}
            onChange={(e) => !sending.current && setDraft((d) => ({ ...d, code: e.target.value }))}>
            <option value="">Choose a type</option>
            {UNSAFE_BEHAVIOR_TYPES.map((type) => (
              <option key={type.code} value={type.code}>{type.label}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="t-label" htmlFor="raise-severity">Severity</label>
          <select id="raise-severity" className="select" value={draft.severity}
            onChange={(e) => !sending.current && setDraft((d) => ({ ...d, severity: e.target.value }))}>
            {RAISE_SEVERITIES.map((severity) => (
              <option key={severity.value} value={severity.value}>{severity.label}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="t-label" htmlFor="raise-detail">What happened (optional)</label>
          {/* Read-only while it is sent: words added then would not go with this flag. */}
          <textarea id="raise-detail" className="input" rows={2} value={draft.detail} readOnly={busy}
            onChange={(e) => !sending.current && setDraft((d) => ({ ...d, detail: e.target.value }))} />
        </div>
        <div className="flex gap-[var(--s2)]">
          {/* aria-disabled while it is sent, not disabled: a disabled button drops focus to the top of the page. */}
          <button type="button" className="btn" disabled={!busy && (!draft.athleteId || !draft.code)}
            aria-disabled={busy} aria-busy={busy} onClick={() => void submit()}>
            {busy ? 'Saving…' : 'Raise flag'}
          </button>
          {/* Not while saving: the flag may already be on its way. */}
          <button type="button" className="btn btn--ghost" aria-disabled={busy}
            onClick={() => { if (!sending.current) onCancel(); }}>Cancel</button>
        </div>
      </div>
    </section>
  );
}

const REQUEST_DEADLINE_MS = 20_000;

type Answer = { kind: 'answered'; ok: boolean; status: number; body: unknown } | { kind: 'lost' };

/** One request under one deadline, the body included. No status by the deadline, or a dropped connection, is 'lost': not known. */
async function requestWithDeadline(url: string, init: RequestInit): Promise<Answer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_DEADLINE_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    // The status has arrived: whatever happens to the body now, this is an answer (a 2xx send is done).
    const body: unknown = await response.json().catch(() => undefined);
    return { kind: 'answered', ok: response.ok, status: response.status, body: controller.signal.aborted ? undefined : body };
  } catch {
    return { kind: 'lost' };
  } finally {
    clearTimeout(timer);
  }
}

type ResolveDraft = { status: string; resolution: string; note: string };

/** A note typed on a flag that has left the open list: kept on screen until the person puts it away. */
interface NoteNotSent { flagId: string; about: string; note: string; sent: 'no' | 'unknown' | 'resolved_with_earlier' }

function describeFlag(flag: FlagRow | undefined): string {
  if (!flag) return 'A flag';
  const unsafeType = unsafeBehaviorLabel(flag.flag_code);
  const name = unsafeType ? `Unsafe behaviour: ${unsafeType}` : flag.flag_code;
  return flag.subject_label ? `The flag \u201c${name}\u201d (${flag.subject_label})` : `The flag \u201c${name}\u201d`;
}

export default function SafetyFlagsBoardPage() {
  const [flags, setFlags] = useState<FlagRow[]>([]);
  const flagsRef = useRef<FlagRow[]>([]);
  const [loading, setLoading] = useState(true);
  // Only a read of the list that failed: the counts and the "no open flags" line wait for a good one.
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // One draft per flag (SAFEQUEUE-1): opening flag B never touches flag A's words.
  const [drafts, setDraftsState] = useState<Record<string, ResolveDraft>>({});
  const draftsRef = useRef<Record<string, ResolveDraft>>({});
  // Each flag's own answer line, so A's refusal is shown on A.
  const [cardLines, setCardLines] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const savingRef = useRef(new Set<string>());
  // Flags whose resolve answer was lost: if they leave the list, whether the note went is not known.
  const answerLost = useRef(new Set<string>());
  const [notSent, setNotSent] = useState<NoteNotSent[]>([]);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const pressedButton = useRef<HTMLElement | null>(null);
  const [settled, setSettled] = useState(0);
  // Reads are numbered; only the newest one is shown.
  const newestRead = useRef(0);
  // Whether the list on the page came from a read that worked; the raise form asks.
  const listKnown = useRef(false);
  const mounted = useRef(true);
  const [raising, setRaising] = useState(false);

  const setDrafts = useCallback((next: Record<string, ResolveDraft>) => {
    draftsRef.current = next;
    setDraftsState(next);
  }, []);
  const setCardLine = useCallback((flagId: string, line: string | null) => {
    setCardLines((current) => {
      const next = { ...current };
      if (line) next[flagId] = line; else delete next[flagId];
      return next;
    });
  }, []);
  const setFlagList = useCallback((next: FlagRow[]) => {
    flagsRef.current = next;
    setFlags(next);
  }, []);

  /** Shows a newer list. A draft whose flag has left it is never dropped silently: its note stays on screen. */
  const showList = useCallback((next: FlagRow[]) => {
    const before = new Map(flagsRef.current.map((flag) => [flag.flag_id, flag]));
    const open = new Set(next.map((flag) => flag.flag_id));
    const kept = { ...draftsRef.current };
    const left: NoteNotSent[] = [];
    for (const [flagId, draft] of Object.entries(draftsRef.current)) {
      // A flag whose resolve is still on its way is left to that resolve's own answer.
      if (open.has(flagId) || savingRef.current.has(flagId)) continue;
      delete kept[flagId];
      if (draft.note.trim()) {
        left.push({
          flagId,
          about: describeFlag(before.get(flagId)),
          note: draft.note,
          sent: answerLost.current.has(flagId) ? 'unknown' : 'no',
        });
      }
      answerLost.current.delete(flagId);
    }
    setFlagList(next);
    if (left.length > 0) {
      setDrafts(kept);
      setNotSent((current) => [...current.filter((item) => !left.some((l) => l.flagId === item.flagId)), ...left]);
    }
  }, [setDrafts, setFlagList]);

  /** Reads the open list. A 2xx without the list it promised is a failed read, never an empty one. */
  const reload = useCallback(async (): Promise<'shown' | 'failed' | 'stale'> => {
    const mine = ++newestRead.current;
    const answer = await requestWithDeadline(`${apiBase()}/api/pilot/safety-flags`, {
      method: 'GET',
      credentials: 'include',
    });
    if (!mounted.current || mine !== newestRead.current) return 'stale';
    const list = answer.kind === 'answered' && answer.ok
      ? (answer.body as { flags?: unknown } | undefined)?.flags
      : undefined;
    if (!Array.isArray(list)) {
      listKnown.current = false;
      setErrorMessage('Unable to load open safety flags.');
      return 'failed';
    }
    listKnown.current = true;
    showList(list as FlagRow[]);
    setErrorMessage(null);
    return 'shown';
  }, [showList]);

  useEffect(() => {
    mounted.current = true;
    void (async () => {
      await reload();
      if (mounted.current) setLoading(false);
    })();
    return () => {
      mounted.current = false;
    };
  }, [reload]);

  // After a resolve settles, if its button has gone and nothing else holds focus, focus the answer line.
  useEffect(() => {
    if (settled === 0 || pressedButton.current?.isConnected) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    statusRef.current?.focus({ preventScroll: true });
  }, [settled]);

  const openDraft = (flagId: string) => {
    setDrafts({ ...draftsRef.current, [flagId]: { status: 'acknowledged', resolution: 'acted_on', note: '' } });
    setCardLine(flagId, null);
  };
  const editDraft = (flagId: string, change: Partial<ResolveDraft>) => {
    const draft = draftsRef.current[flagId];
    if (draft) setDrafts({ ...draftsRef.current, [flagId]: { ...draft, ...change } });
  };
  const closeDraft = (flagId: string) => {
    const rest = { ...draftsRef.current };
    delete rest[flagId];
    setDrafts(rest);
    setCardLine(flagId, null);
  };
  const markSaving = (flagId: string, on: boolean) => {
    if (on) savingRef.current.add(flagId); else savingRef.current.delete(flagId);
    setSaving(new Set(savingRef.current));
  };

  const handleResolve = async (flagId: string, button: HTMLElement) => {
    // aria-disabled, not disabled, keeps focus on the button; this guard keeps a second press from sending.
    if (savingRef.current.has(flagId)) return;
    const draft = draftsRef.current[flagId];
    if (!draft) return;
    if (!draft.note.trim()) {
      setCardLine(flagId, 'A note is required on every resolution — it is the learning signal.');
      return;
    }
    pressedButton.current = button;
    const about = describeFlag(flagsRef.current.find((flag) => flag.flag_id === flagId));
    markSaving(flagId, true);
    setCardLine(flagId, null);
    const answer = await requestWithDeadline(`${apiBase()}/api/pilot/safety-flags`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        flag_id: flagId,
        status: draft.status,
        resolution: draft.resolution,
        coach_note: draft.note,
      }),
    });
    markSaving(flagId, false);
    if (!mounted.current) return;

    if (answer.kind === 'answered' && answer.ok) {
      // Landed: this flag leaves the list now, before any re-read, and only its own draft goes.
      answerLost.current.delete(flagId);
      newestRead.current += 1; // an older read still on its way would put the flag back
      setFlagList(flagsRef.current.filter((flag) => flag.flag_id !== flagId));
      const typedSince = draftsRef.current[flagId]?.note ?? draft.note;
      const rest = { ...draftsRef.current };
      delete rest[flagId];
      setDrafts(rest);
      setCardLine(flagId, null);
      setStatusLine(`${about} was resolved.`);
      if (typedSince !== draft.note && typedSince.trim()) {
        // Words typed while the resolve was on its way were not sent: they stay on screen.
        setNotSent((current) => [
          ...current.filter((item) => item.flagId !== flagId),
          { flagId, about, note: typedSince, sent: 'resolved_with_earlier' },
        ]);
      }
      setSettled((count) => count + 1);
      if ((await reload()) === 'failed') {
        setErrorMessage('The flag was resolved, but the open-flag list could not be loaded again.');
      }
      return;
    }

    const stillOpen = () => flagsRef.current.some((flag) => flag.flag_id === flagId);
    if (answer.kind === 'lost' || answer.status >= 500) {
      answerLost.current.add(flagId);
      setCardLine(flagId, 'Not known whether this was saved. Reading the list again.');
      // 'stale' means a newer read has already been shown: what it shows is the answer too.
      const result = await reload();
      if (result === 'failed') {
        setCardLine(flagId, 'Not known whether this was saved, and the list could not be read again. Your note is kept.');
      } else if (stillOpen()) {
        setCardLine(flagId, 'Not known whether this was saved. The list read since still shows this flag open. Your note is kept.');
      } else {
        // Its note is kept in "No longer open", as not known whether it was saved.
        setStatusLine('A flag you were resolving is no longer open. Your note is kept below.');
      }
      setSettled((count) => count + 1);
      return;
    }

    const body = answer.body as { error?: string; code?: string } | undefined;
    if (answer.status === 404 || (answer.status === 409 && body?.code === 'SAFETY_FLAG_NOT_FOUND_OR_NOT_OPEN')) {
      setCardLine(flagId, 'Reading the list again.');
      const result = await reload();
      if (result !== 'failed' && !stillOpen()) {
        // Someone else resolved it: the newer list moved the typed note to "No longer open".
        setStatusLine('A flag you were resolving is no longer open. Your note is kept below.');
      } else {
        // Still listed (a flag this person may see but not resolve, for one): the server's own words.
        setCardLine(flagId, body?.error || `Resolve failed (${answer.status}).`);
      }
      setSettled((count) => count + 1);
      return;
    }
    setCardLine(flagId, body?.error || `Resolve failed (${answer.status}).`);
  };

  const counts = {
    blocking_display: flags.filter((flag) => flag.severity === 'blocking_display').length,
    attention: flags.filter((flag) => flag.severity === 'attention').length,
    advisory: flags.filter((flag) => flag.severity === 'advisory').length,
  };

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--clinic min-h-screen p-[var(--s5)]">
        <div className="mx-auto w-full max-w-4xl">
          {/* Room DNA (clinic): the room's own varnished cabinetry under the
              masthead, the green banker's shade the wall's light already
              implies, and the blackletter the design system reserves for the
              clinic masthead -- display size only, per the README. The eyebrow
              states --brass-200 because --brass-400 measures 3.34:1 on
              .mat-wood's lit top edge; see the full note on
              /coach/sports-medicine, which also records that the restatement
              belongs in ppbf.css rather than here. */}
          {/* Never nearer the edge than 73px: the shade is 89px and its pool of
              light 233px, centred, so 8% alone put the light past a phone's
              screen and widened the page (#1482 item 5). Unchanged above ~900px. */}
          <i aria-hidden="true" className="lamp lamp--green right-[max(8%,73px)]" />
          <header className="mat-wood mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s5)]">
            <p className="t-eyebrow text-[color:var(--brass-200)]">Safety</p>
            <h1
              className="t-gothic mt-[var(--s3)] text-[color:var(--bone-100)]"
              style={{ fontSize: 'var(--t-2xl)' }}
            >
              Safety Flags
            </h1>
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              Every open flag you can see, worst first. Resolving one requires a note —
              that note records whether the flag was real. External-rule flags can be
              acknowledged, never bypassed.
            </p>
          </header>

          {/* Room DNA (clinic): --locked is a medical stop and nothing else
              (OW25-48 A). This banner carries a failed read, a failed
              write, and the client-side "a note is required" rule -- three
              things that are not that. --restricted carries them, with the
              glyph and the uppercase label Law 3 requires still doing the work
              colour must never do alone. */}
          {errorMessage && (
            <div className="alert alert--warning" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Attention</p>
                <p className="alert-msg">{errorMessage}{errorMessage.includes('load') ? ' Flags may exist that are not shown here.' : ''}</p>
              </div>
            </div>
          )}

          <p ref={statusRef} tabIndex={-1} role="status" className="t-body mb-[var(--s3)]">{statusLine}</p>

          {notSent.map((item) => (
            <div key={item.flagId} className="alert alert--warning mb-[var(--s3)]" role="status">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">No longer open</p>
                <p className="alert-msg">
                  {item.sent === 'resolved_with_earlier'
                    ? `${item.about} was resolved with the note as you sent it. These words were not sent:`
                    : `${item.about} is no longer open. ${item.sent === 'no'
                      ? 'Your note was not sent.'
                      : 'It is not known whether your note was saved with it.'}`}
                </p>
                <p className="t-body mt-[var(--s2)] [overflow-wrap:anywhere]">{item.note}</p>
                <button type="button" className="btn btn--ghost mt-[var(--s2)]"
                  onClick={() => setNotSent((current) => current.filter((other) => other.flagId !== item.flagId))}>
                  Put away
                </button>
              </div>
            </div>
          ))}

          {raising ? (
            <RaiseUnsafeBehaviorForm
              openFlags={() => (listKnown.current ? flagsRef.current : null)}
              reload={reload}
              onCancel={() => setRaising(false)}
              onRaised={async () => {
                setRaising(false);
                if ((await reload()) === 'failed') {
                  // The POST succeeded: say so, so nobody raises it twice.
                  setErrorMessage('The flag was raised, but the open-flag list could not be loaded again.');
                }
              }}
            />
          ) : (
            <div className="mb-[var(--s4)]">
              <button type="button" className="btn btn--ghost" onClick={() => setRaising(true)}>
                Raise an unsafe-behaviour flag…
              </button>
            </div>
          )}

          {!loading && !errorMessage && (
            <div className="mb-[var(--s4)] grid gap-[var(--s3)] md:grid-cols-3">
              {(['blocking_display', 'attention', 'advisory'] as const).map((severity) => (
                <article key={severity} className="mat-leather--raised rounded-[var(--r-md)] p-[var(--s4)]">
                  <p className="t-eyebrow">{SEVERITY_BADGE[severity].label}</p>
                  <p className="mt-[var(--s2)] text-[length:var(--t-xl)] font-black text-[color:var(--bone-100)]">{counts[severity]}</p>
                </article>
              ))}
            </div>
          )}

          {loading ? (
            <div className="flex justify-center py-[var(--s7)]">
              <span className="working">Loading open flags...</span>
            </div>
          ) : !errorMessage && flags.length === 0 ? (
            <div className="mat-leather rounded-[var(--r-lg)]">
              <div className="empty">
                <div className="empty-title">No open safety flags</div>
                <p className="empty-msg mx-auto">A raised flag would appear here until someone resolves it with a note.</p>
              </div>
            </div>
          ) : (
            <ul className="space-y-[var(--s3)]">
              {[...flags]
                .sort((a, b) => {
                  const order = { blocking_display: 0, attention: 1, advisory: 2 } as const;
                  return order[a.severity] - order[b.severity];
                })
                .map((flag) => {
                  const badge = flagBadge(flag);
                  const unsafeType = unsafeBehaviorLabel(flag.flag_code);
                  const resolveDraft = drafts[flag.flag_id];
                  const isSaving = saving.has(flag.flag_id);
                  const cardLine = cardLines[flag.flag_id];
                  return (
                    <li key={flag.flag_id} className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                      <div className="flex flex-wrap items-center gap-[var(--s3)]">
                        <span className="t-body font-semibold text-[color:var(--bone-100)] [overflow-wrap:anywhere]">
                          {unsafeType ? `Unsafe behaviour: ${unsafeType}` : flag.flag_code}
                        </span>
                        <span className={badge.className}><i aria-hidden="true">{badge.glyph}</i>{badge.label}</span>
                        <span className="t-label">{flag.flag_class === 'external_rule' ? 'external rule' : 'system guidance'}</span>
                        {flag.subject_label ? (
                          <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>{flag.subject_label}</span>
                        ) : null}
                        <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>raised {formatGymDateShort(flag.created_at) ?? flag.created_at} · {flag.triggered_by.replaceAll('_', ' ')}</span>
                      </div>
                      {flag.trigger_detail ? (
                        <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>{flag.trigger_detail}</p>
                      ) : null}

                      {cardLine ? <p className="t-body mt-[var(--s2)]" role="status">{cardLine}</p> : null}
                      {resolveDraft ? (
                        <div className="mt-[var(--s3)] grid gap-[var(--s2)] md:max-w-lg">
                          <div className="field">
                            <label className="t-label" htmlFor={`status-${flag.flag_id}`}>Outcome</label>
                            <select id={`status-${flag.flag_id}`} className="select" value={resolveDraft.status}
                              onChange={(e) => editDraft(flag.flag_id, { status: e.target.value })}>
                              <option value="acknowledged">Acknowledged</option>
                              {/* The server refuses bypassing an external rule; the client does not offer it. */}
                              {flag.flag_class !== 'external_rule' && <option value="bypassed">Bypassed</option>}
                              <option value="upheld">Upheld</option>
                              <option value="withdrawn">Withdrawn</option>
                            </select>
                          </div>
                          <div className="field">
                            <label className="t-label" htmlFor={`resolution-${flag.flag_id}`}>Resolution</label>
                            <select id={`resolution-${flag.flag_id}`} className="select" value={resolveDraft.resolution}
                              onChange={(e) => editDraft(flag.flag_id, { resolution: e.target.value })}>
                              {RESOLUTIONS.map((resolution) => (
                                <option key={resolution.value} value={resolution.value}>{resolution.label}</option>
                              ))}
                            </select>
                          </div>
                          <div className="field">
                            <label className="t-label" htmlFor={`note-${flag.flag_id}`}>Note (required)</label>
                            <textarea id={`note-${flag.flag_id}`} className="input" rows={2} value={resolveDraft.note}
                              onChange={(e) => editDraft(flag.flag_id, { note: e.target.value })} />
                          </div>
                          <div className="flex gap-[var(--s2)]">
                            <button type="button" className="btn" aria-disabled={isSaving} aria-busy={isSaving}
                              onClick={(e) => void handleResolve(flag.flag_id, e.currentTarget)}>
                              {isSaving ? 'Saving…' : 'Resolve flag'}
                            </button>
                            {/* Not while saving: the resolve may already be on its way. */}
                            <button type="button" className="btn btn--ghost" aria-disabled={isSaving}
                              onClick={() => { if (!savingRef.current.has(flag.flag_id)) closeDraft(flag.flag_id); }}>Cancel</button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-[var(--s3)]">
                          <button type="button" className="btn btn--ghost"
                            onClick={() => openDraft(flag.flag_id)}>
                            Resolve…
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
            </ul>
          )}

          <div className="mt-[var(--s5)] flex flex-wrap gap-[var(--s3)]">
            {/* Safety Review is admin-only; this queue also admits a coach (lane AS-10, OFF-11). */}
            <RoleLink href="/admin/safety-review" roles={['admin']} className="btn btn--ghost">Safety Review</RoleLink>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
