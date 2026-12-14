'use client';

import { useCallback, useRef, useState } from 'react';
import { apiBase } from '@/lib/apiBase';

// Goals that overlap, for one athlete (CAP-C-012, lane GOAL-1c; plan
// docs/current/GOAL1_PLAN.md section 3). Under the athlete's goals on the Coach
// Workspace; reads nothing until opened. Shows what /api/pilot/coach/goal-overlap
// answers: suggested groups with who set each goal and why they grouped, and the
// coach's links, lead first. Nothing is sent without a tap, and nothing here
// changes a goal: Link, Make lead and Unlink write only the coach's link record.
// A failed read says so; unknown is never shown as "no overlaps". The route
// decides access (coach only).

type Source = 'athlete' | 'family';
interface Goal { source: Source; goal_id: string; title: string; category: string | null; set_by: string; open?: boolean }
type Reason = { rule: 'same_words' } | { rule: 'shared_words'; words: string[] } | { rule: 'same_area'; category: string };
interface Group { goals: Goal[]; pairs: Array<{ a: string; b: string; reasons: Reason[] }> }
interface Member { source: Source; goal_id: string; is_lead: boolean; goal: Goal | null }
interface Link { link_id: string; members: Member[] }

type Reading =
  | { state: 'closed' }
  | { state: 'loading' }
  | { state: 'unavailable'; why: string | null }
  | { state: 'loaded'; suggested: Group[]; linked: Link[] };

const keyOf = (g: { source: Source; goal_id: string }) => `${g.source}:${g.goal_id}`;

// Every element is checked, as CapacityNotesPanel does: one malformed entry
// must land on "unavailable", not throw during render and take the page down.
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const isGoal = (v: unknown): v is Goal => isObj(v) && (v.source === 'athlete' || v.source === 'family')
  && typeof v.goal_id === 'string' && typeof v.title === 'string' && typeof v.set_by === 'string';
// Each reason carries what sayReason reads (Codex on #2493).
const isReason = (v: unknown): v is Reason => isObj(v) && (v.rule === 'same_words'
  || (v.rule === 'shared_words' && Array.isArray(v.words) && v.words.every((w) => typeof w === 'string'))
  || (v.rule === 'same_area' && typeof v.category === 'string'));
const isGroup = (v: unknown): v is Group => isObj(v) && Array.isArray(v.goals) && v.goals.every(isGoal)
  && Array.isArray(v.pairs) && v.pairs.every((p) => isObj(p) && Array.isArray(p.reasons) && p.reasons.every(isReason));
const isLink = (v: unknown): v is Link => isObj(v) && typeof v.link_id === 'string' && Array.isArray(v.members)
  && v.members.every((m) => isObj(m) && (m.source === 'athlete' || m.source === 'family')
    && typeof m.goal_id === 'string' && typeof m.is_lead === 'boolean' && (m.goal === null || isGoal(m.goal)));

function sayReason(reason: Reason): string {
  if (reason.rule === 'same_words') return 'Same words';
  if (reason.rule === 'shared_words') return `Both say: ${reason.words.join(', ')}`;
  return `Both filed under ${reason.category}`;
}

function reasonsFor(group: Group): string[] {
  return [...new Set(group.pairs.flatMap((p) => p.reasons.map(sayReason)))];
}

export default function GoalOverlapPanel({ athleteId, athleteName }: { athleteId: string; athleteName: string }) {
  const [reading, setReading] = useState<Reading>({ state: 'closed' });
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const latestRead = useRef(0);
  const isOpen = useRef(false);

  const read = useCallback(async () => {
    const ticket = latestRead.current + 1;
    latestRead.current = ticket;
    isOpen.current = true;
    setReading({ state: 'loading' });
    const landed = () => isOpen.current && latestRead.current === ticket;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/goal-overlap?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include' },
      );
      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      // Refused (not signed in as a coach, or not this gym's athlete): say so, not "just now".
      if ([401, 403, 404].includes(response.status)) {
        if (landed()) setReading({ state: 'unavailable', why: typeof payload?.error === 'string' ? payload.error : `Refused (${response.status}).` });
        return;
      }
      if (!response.ok || payload?.ok !== true || !Array.isArray(payload.suggested) || !payload.suggested.every(isGroup)
        || !Array.isArray(payload.linked) || !payload.linked.every(isLink)) {
        throw new Error('unreadable');
      }
      if (landed()) setReading({ state: 'loaded', suggested: payload.suggested, linked: payload.linked });
    } catch {
      if (landed()) setReading({ state: 'unavailable', why: null });
    }
  }, [athleteId]);

  const toggle = useCallback(() => {
    setRefusal(null);
    if (isOpen.current) {
      isOpen.current = false;
      setReading({ state: 'closed' });
    } else {
      void read();
    }
  }, [read]);

  const send = useCallback(async (body: Record<string, unknown>, failed: string) => {
    setRefusal(null);
    setBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/goal-overlap`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ athlete_id: athleteId, ...body }),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: unknown; error?: unknown } | null;
      if (!response.ok || payload?.ok !== true) {
        setRefusal(typeof payload?.error === 'string' && payload.error ? payload.error : `${failed} (${response.status}).`);
      }
    } catch {
      // The request may have landed before the connection dropped: the list below is the answer.
      setRefusal(`${failed}: the connection failed. Check the list below.`);
    } finally {
      // Read again either way: a refusal usually means the list is out of date.
      if (isOpen.current) await read();
      setBusy(false);
    }
  }, [athleteId, read]);

  const open = reading.state !== 'closed';
  const panelId = `goal-overlap-${athleteId}`;

  return (
    <div className="mt-[var(--s3)]">
      <button type="button" className="btn btn--ghost" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={toggle}>
        {open ? 'Hide goals that overlap' : 'Goals that overlap'}
      </button>

      {open ? (
        <div id={panelId} className="mat-paper mt-[var(--s3)] rounded-[var(--r-md)] p-[var(--s3)]">
          <p className="t-eyebrow">Goals that overlap — {athleteName}</p>

          {reading.state === 'loading' ? <p className="t-body mt-[var(--s2)]" role="status">Reading…</p> : null}

          {reading.state === 'unavailable' ? (
            <div className="mt-[var(--s2)]" role="alert">
              <p className="t-body">
                {reading.why ? `Overlaps unavailable: ${reading.why}` : 'Overlaps unavailable just now. Unknown is not “no overlaps” — check again.'}
              </p>
              {/* Actions on paper are solid .btn: ghost ink on this panel reads below contrast. */}
              {reading.why ? null : <button type="button" className="btn mt-[var(--s2)]" onClick={() => void read()}>Check again</button>}
            </div>
          ) : null}

          {refusal ? (
            <p className="t-body font-semibold mt-[var(--s2)]" role="alert"><span aria-hidden="true">▲ </span>{refusal}</p>
          ) : null}

          {reading.state === 'loaded' ? (
            <>
              <section className="mt-[var(--s3)]" aria-label="Goals that overlap">
                {reading.suggested.length === 0 ? (
                  <p className="t-body">
                    {reading.linked.length > 0 ? 'No new overlaps to link right now.' : `No open goals of ${athleteName} overlap right now.`}
                  </p>
                ) : (
                  <ul className="space-y-[var(--s3)]">
                    {reading.suggested.map((group) => (
                      <li key={group.goals.map(keyOf).join('|')} className="t-body">
                        <ul>
                          {group.goals.map((g) => <li key={keyOf(g)}>{g.title} <span className="t-data">· {g.set_by}</span></li>)}
                        </ul>
                        <p className="t-data mt-[var(--s1)]">Why: {reasonsFor(group).join('; ')}</p>
                        <button
                          type="button"
                          className="btn mt-[var(--s2)]"
                          disabled={busy}
                          aria-label={`Link these: ${group.goals.map((g) => g.title).join(', ')}`}
                          onClick={() => void send({ action: 'link', goals: group.goals.map((g) => ({ source: g.source, goal_id: g.goal_id })) }, 'Not linked')}
                        >
                          Link these
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {reading.linked.length > 0 ? (
                <section className="mt-[var(--s4)]" aria-label="Linked goals">
                  <p className="t-eyebrow">Linked goals</p>
                  <ul className="space-y-[var(--s3)] mt-[var(--s2)]">
                    {reading.linked.map((link) => (
                      <li key={link.link_id} className="t-body">
                        <ul className="space-y-[var(--s1)]">
                          {link.members.map((m) => (
                            <li key={keyOf(m)}>
                              {m.goal ? m.goal.title : 'A goal no longer listed'}
                              {m.goal ? <span className="t-data"> · {m.goal.set_by}{m.goal.open === false ? ' · done' : ''}</span> : null}
                              {m.is_lead ? <strong> · Lead goal</strong> : m.goal ? (
                                <button
                                  type="button"
                                  className="btn ml-[var(--s2)]"
                                  disabled={busy}
                                  aria-label={`Make lead: “${m.goal.title}”`}
                                  onClick={() => void send({ action: 'lead', link_id: link.link_id, goal: { source: m.source, goal_id: m.goal_id } }, 'Lead not changed')}
                                >
                                  Make lead
                                </button>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          className="btn mt-[var(--s2)]"
                          disabled={busy}
                          aria-label={`Unlink: ${link.members.map((m) => m.goal?.title ?? 'a goal no longer listed').join(', ')}`}
                          onClick={() => void send({ action: 'unlink', link_id: link.link_id }, 'Not unlinked')}
                        >
                          Unlink
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
