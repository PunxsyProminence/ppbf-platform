'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { RosterAthlete } from './CoachRecognitionPad';
import { apiBase } from '@/lib/apiBase';
import { gymDayIso } from '@/src/lib/gymTime';

/**
 * THE FIRST TIME THEY DID IT ON THEIR OWN (lane SKILL-1, PR SKILL-1b, CAP-F-013).
 *
 * A coach marks the day an athlete first performed one of the gym's drills
 * without the coach's cue or help, and says what that rests on: one of their
 * sessions, one of their recorded attempts, or a note. The coach decides.
 * Nothing here suggests, scores or awards a mark, and nothing is blocked or
 * warned about.
 *
 * One mark per athlete per drill (its versions count as the same drill). A
 * mark made in error is withdrawn with a short reason; it is never deleted,
 * and the drill can then be marked again.
 */

interface Drill { drill_id: string; name: string }
interface SessionRow { session_id: string; date: string }
interface AttemptRow {
  attempt_id: string; metric_kind: string; achieved_value: string; effective_achieved_value?: string | null; attempted_at: string;
}
interface Mark { mark_id: string; drill_name: string; performed_on: string; evidence_kind: string; note: string }

type Evidence = 'session' | 'attempt' | 'note';

const EVIDENCE_LABEL: Record<Evidence, string> = { session: 'A session', attempt: 'An attempt', note: 'A note only' };

async function getItems<T>(path: string): Promise<T[]> {
  const response = await fetch(`${apiBase()}${path}`, { method: 'GET', credentials: 'include' });
  if (!response.ok) throw new Error('unavailable');
  const body = (await response.json()) as { items?: unknown } | null;
  if (!body || !Array.isArray(body.items)) throw new Error('unavailable');
  return body.items as T[];
}

export default function CoachIndependentMarker({ roster }: { roster: readonly RosterAthlete[] }) {
  const today = gymDayIso() ?? '';
  const [athleteId, setAthleteId] = useState('');
  const [drills, setDrills] = useState<Drill[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [attempts, setAttempts] = useState<AttemptRow[]>([]);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [drillId, setDrillId] = useState('');
  const [day, setDay] = useState(today);
  const [evidence, setEvidence] = useState<Evidence>('session');
  const [evidenceId, setEvidenceId] = useState('');
  const [note, setNote] = useState('');
  const [withdrawing, setWithdrawing] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  // The athlete on screen now: a slow answer for somebody picked earlier is dropped.
  const shown = useRef('');

  const named = useMemo(
    () => [...roster].sort((a, b) => (a.full_name ?? '').localeCompare(b.full_name ?? '')),
    [roster],
  );

  useEffect(() => {
    void (async () => {
      try {
        setDrills(await getItems<Drill>('/api/pilot/drills'));
      } catch {
        setMessage('The drill list did not load.');
      }
    })();
  }, []);

  // Lists are emptied when the athlete changes (choose), never by a late load.
  const load = useCallback(async (id: string) => {
    if (!id) return;
    const query = `athlete_id=${encodeURIComponent(id)}`;
    try {
      const [sessionRows, attemptRows, markRows] = await Promise.all([
        getItems<SessionRow>(`/api/pilot/sessions/list?${query}&limit=60`),
        getItems<AttemptRow>(`/api/pilot/training-attempts?${query}`),
        getItems<Mark>(`/api/pilot/achievements/independent?${query}`),
      ]);
      if (shown.current !== id) return;
      setSessions(sessionRows);
      setAttempts(attemptRows);
      setMarks(markRows);
    } catch {
      if (shown.current === id) setMessage('That athlete’s record did not load.');
    }
  }, []);

  useEffect(() => {
    shown.current = athleteId;
    void (async () => {
      await load(athleteId);
    })();
  }, [athleteId, load]);

  // Somebody else picked: everything typed for the last athlete goes with them.
  const choose = (id: string) => {
    setAthleteId(id);
    setSessions([]);
    setAttempts([]);
    setMarks([]);
    setEvidenceId('');
    setNote('');
    setWithdrawing('');
    setReason('');
    setMessage('');
  };

  const post = useCallback(async (payload: Record<string, unknown>, done: string) => {
    const id = athleteId;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/achievements/independent`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ athlete_id: id, ...payload }),
      });
      // The coach has moved on to somebody else: say nothing over their screen.
      if (shown.current !== id) return false;
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setMessage(body.error || 'That did not save.');
        return false;
      }
      setMessage(done);
      await load(id);
      return true;
    } catch {
      if (shown.current === id) setMessage('That did not save.');
      return false;
    } finally {
      setBusy(false);
    }
  }, [athleteId, load]);

  const mark = async () => {
    const saved = await post({
      drill_id: drillId,
      performed_on: day,
      evidence_kind: evidence,
      session_id: evidence === 'session' ? evidenceId : undefined,
      attempt_id: evidence === 'attempt' ? evidenceId : undefined,
      note,
    }, 'Marked. It is on their record.');
    if (saved) {
      setDrillId('');
      setEvidenceId('');
      setNote('');
    }
  };

  const withdraw = async (markId: string) => {
    if (await post({ withdraw: true, mark_id: markId, reason }, 'Withdrawn.')) {
      setWithdrawing('');
      setReason('');
    }
  };

  const ready = Boolean(athleteId && drillId && day && (evidence === 'note' ? note.trim() : evidenceId));

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)]" aria-label="Did it on their own">
      <header>
        <h2 className="t-command text-[length:var(--t-lg)]">Did it on their own</h2>
        <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
          The first time somebody ran one of the gym&apos;s drills without your cue or your help. You
          decide; say what you saw it in.
        </p>
      </header>

      <div className="mt-[var(--s4)] grid gap-[var(--s4)] md:grid-cols-2">
        <div className="field">
          <label htmlFor="independent-athlete" className="t-label">Who</label>
          <select id="independent-athlete" value={athleteId} className="select input--kiosk" disabled={busy}
            onChange={(event) => choose(event.target.value)}>
            <option value="">Pick somebody</option>
            {named.map((athlete) => (
              <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name || athlete.athlete_id}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="independent-drill" className="t-label">Drill</label>
          <select id="independent-drill" value={drillId} className="select input--kiosk"
            onChange={(event) => setDrillId(event.target.value)}>
            <option value="">Pick a drill</option>
            {drills.map((drill) => <option key={drill.drill_id} value={drill.drill_id}>{drill.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="independent-day" className="t-label">Day it happened</label>
          <input id="independent-day" type="date" value={day} max={today} className="input input--kiosk"
            onChange={(event) => setDay(event.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="independent-evidence" className="t-label">Seen in</label>
          <select id="independent-evidence" value={evidence} className="select input--kiosk"
            onChange={(event) => { setEvidence(event.target.value as Evidence); setEvidenceId(''); }}>
            {(Object.keys(EVIDENCE_LABEL) as Evidence[]).map((kind) => (
              <option key={kind} value={kind}>{EVIDENCE_LABEL[kind]}</option>
            ))}
          </select>
        </div>
        {evidence !== 'note' && (
          <div className="field">
            <label htmlFor="independent-evidence-id" className="t-label">{evidence === 'session' ? 'Which session' : 'Which attempt'}</label>
            <select id="independent-evidence-id" value={evidenceId} className="select input--kiosk"
              onChange={(event) => setEvidenceId(event.target.value)}>
              <option value="">Pick one</option>
              {evidence === 'session'
                ? sessions.map((row) => <option key={row.session_id} value={row.session_id}>{row.date}</option>)
                : attempts.map((row) => (
                  <option key={row.attempt_id} value={row.attempt_id}>
                    {`${gymDayIso(row.attempted_at) ?? ''} · ${row.metric_kind} ${row.effective_achieved_value ?? row.achieved_value}`}
                  </option>
                ))}
            </select>
          </div>
        )}
        <div className="field md:col-span-2">
          <label htmlFor="independent-note" className="t-label">
            Note{evidence === 'note' ? '' : ' (optional)'} · the athlete and their family see it
          </label>
          <textarea id="independent-note" value={note} maxLength={140} className="textarea input--kiosk"
            onChange={(event) => setNote(event.target.value)} />
        </div>
      </div>

      <button type="button" className="btn btn--kiosk mt-[var(--s4)] disabled:opacity-50" disabled={!ready || busy}
        onClick={() => void mark()}>
        Did it on their own
      </button>

      {message && <p className="t-body mt-[var(--s3)] text-[color:var(--bone-200)]" role="status">{message}</p>}

      {athleteId && marks.length > 0 && (
        <ul className="mt-[var(--s5)] space-y-[var(--s3)]" aria-label="Already marked">
          {marks.map((row) => (
            <li key={row.mark_id} className="tcard-sub">
              <span>{`${row.drill_name} · ${row.performed_on} · ${EVIDENCE_LABEL[row.evidence_kind as Evidence] ?? row.evidence_kind}`}</span>
              {row.note && <span>{` · ${row.note}`}</span>}
              {withdrawing === row.mark_id ? (
                <span className="mt-[var(--s2)] flex flex-wrap items-end gap-[var(--s2)]">
                  <label className="t-label" htmlFor={`withdraw-${row.mark_id}`}>Why it is withdrawn</label>
                  <input id={`withdraw-${row.mark_id}`} value={reason} maxLength={140} className="input input--kiosk"
                    onChange={(event) => setReason(event.target.value)} />
                  <button type="button" className="btn btn--kiosk btn--ghost" disabled={!reason.trim() || busy}
                    onClick={() => void withdraw(row.mark_id)}>
                    Withdraw this mark
                  </button>
                </span>
              ) : (
                <button type="button" className="btn btn--kiosk btn--ghost ml-[var(--s3)]"
                  aria-label={`Withdraw ${row.drill_name}, ${row.performed_on}`}
                  onClick={() => { setWithdrawing(row.mark_id); setReason(''); }}>
                  Withdraw
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
