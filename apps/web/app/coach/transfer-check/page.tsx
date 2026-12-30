'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import BackHome from '@/components/BackHome';
import SessionStartEndPanel from '@/components/SessionStartEndPanel';
import { useRoomLook } from '@/components/look/roomLook';

import s from './LightBox.module.css';

// Transfer check (module 053): the honesty check on gains. A rep that
// holds in drills and vanishes in sparring is not progress yet. Every flag
// shows its raw counts -- the coach sees the same facts the rule saw and
// is free to disagree. Nothing here is a score, and nothing compares one
// athlete to another.

interface ReadoutRow {
  metric_kind: string;
  controlled_makes: number;
  controlled_misses: number;
  live_makes: number;
  live_misses: number;
  state: 'not_transferring' | 'untested_live' | 'transferring' | 'insufficient_evidence';
}

interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

const STATE_DISPLAY: Record<ReadoutRow['state'], { className: string; glyph: string; label: string; copy: string }> = {
  not_transferring: {
    className: 'badge badge--restricted', glyph: '▲', label: 'not transferring',
    copy: 'Strong in practice, breaking down live — the gain has not transferred yet. Worth designing live exposure for.',
  },
  untested_live: {
    className: 'badge badge--monitor', glyph: '◉', label: 'untested live',
    copy: 'Strong in practice but never attempted in a live context — untested, not failing. Unknown is not clear.',
  },
  transferring: {
    className: 'badge badge--cleared', glyph: '✓', label: 'transferring',
    copy: 'Holding up under live conditions.',
  },
  insufficient_evidence: {
    className: 'badge badge--filed', glyph: '▣', label: 'insufficient evidence',
    // True for every way the rule stays silent: under the minimum on a side,
    // or plenty of practice attempts that are not yet mostly made.
    copy: 'Not enough here yet for the rule to say anything either way: too few targeted attempts on one side, or practice is not yet holding.',
  },
};

/**
 * One measure in the new look: two windows on one card, practice and live, in the words and counts the old line has.
 * A side nobody has tried is an empty window, so "0 of 0" never looks like a miss.
 */
function Pair({ row }: { row: ReadoutRow }) {
  const display = STATE_DISPLAY[row.state];
  const practice = row.controlled_makes + row.controlled_misses;
  const live = row.live_makes + row.live_misses;
  return (
    <li className={s.card}>
      <div className={s.head}>
        <span className={display.className}><i aria-hidden="true">{display.glyph}</i>{display.label}</span>
        <span className={s.measure}>{row.metric_kind.replaceAll('_', ' ')}</span>
      </div>
      <div className={s.pair}>
        <span className={practice === 0 ? `${s.practice} ${s.untried}` : s.practice}>practice: <b>{row.controlled_makes} of {practice} made</b></span>
        <span className={s.hinge}>{' · '}</span>
        <span className={live === 0 ? `${s.live} ${s.untried}` : s.live}>live: <b>{row.live_makes} of {live} made</b></span>
      </div>
      <p className={s.copy}>{display.copy}</p>
    </li>
  );
}

/** The new look's own box round what the old page set straight on the wall. The old look gets no box. */
function Laid({ on, className, lit, children }: { on: boolean; className: string; lit?: boolean; children: ReactNode }) {
  return on ? <div className={className} data-lit={lit}>{children}</div> : <>{children}</>;
}

export default function TransferCheckPage() {
  const box = useRoomLook('transferCheck') === 'new';
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  const [athleteId, setAthleteId] = useState('');
  const [rosterFailed, setRosterFailed] = useState(false);
  const [rosterTry, setRosterTry] = useState(0);
  const [items, setItems] = useState<ReadoutRow[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('roster read failed');
        const payload = (await response.json()) as { items?: AthleteOption[] };
        if (controller.signal.aborted) return;
        // An answer with no list is an unreadable read, not an empty roster.
        if (!Array.isArray(payload.items)) throw new Error('roster read unreadable');
        setAthletes(payload.items);
      } catch {
        if (controller.signal.aborted) return;
        // A failed roster read says so and offers Retry; it must not look
        // like an empty gym.
        setRosterFailed(true);
      }
    })();
    return () => controller.abort();
  }, [rosterTry]);

  const reload = useCallback(async (id: string, signal?: AbortSignal) => {
    const response = await fetch(`${apiBase()}/api/pilot/coach/transfer-check?athlete_id=${encodeURIComponent(id)}`, {
      credentials: 'include',
      signal,
    });
    if (!response.ok) throw new Error('Unable to load the transfer check.');
    const payload = (await response.json()) as { items?: ReadoutRow[] };
    // An answer for an athlete the coach has since switched away from.
    if (signal?.aborted) return;
    setItems(payload.items ?? []);
  }, []);

  // A readout belongs to the athlete it was read for: picking another athlete
  // clears it, so one athlete's flags never render under another's name --
  // including an athlete the server refuses (the picker lists the whole gym,
  // the readout is per athlete). Loading flag raised here, lowered in the
  // effect (react-hooks/set-state-in-effect).
  const selectAthlete = (id: string) => {
    setItems([]);
    setErrorMessage(null);
    setListLoading(id !== '');
    setAthleteId(id);
  };

  useEffect(() => {
    if (!athleteId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        await reload(athleteId, controller.signal);
        if (controller.signal.aborted) return;
        setErrorMessage(null);
        setListLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load the transfer check.');
        setListLoading(false);
      }
    })();
    return () => controller.abort();
  }, [athleteId, reload]);

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div className={box ? s.room : 'mx-auto w-full max-w-4xl'}>
          <header className={box ? s.top : 'mb-[var(--s5)]'}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className={box ? undefined : 't-command mt-[var(--s3)]'} style={box ? undefined : { fontSize: 'var(--t-xl)' }}>Transfer Check</h1>
            <p className={box ? undefined : 't-body mt-[var(--s3)] text-[color:var(--bone-300)]'}>
              The honesty check on gains: does what holds in practice hold live? Deterministic
              flags from the last 60 days of targeted attempts, raw counts shown with every one.
              A flag is a reason to look, never a verdict — and one athlete at a time, always.
            </p>
          </header>

          {errorMessage && (
            <div className={box ? `alert alert--warning ${s.notice}` : 'alert alert--warning'} role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Failed</p>
                <p className="alert-msg">{errorMessage}</p>
              </div>
            </div>
          )}

          {rosterFailed && (
            <div className={box ? `alert alert--warning ${s.notice}` : 'alert alert--warning mb-[var(--s4)]'} role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-msg">Your roster could not be loaded.</p>
                <button
                  type="button"
                  className="btn btn--ghost mt-[var(--s2)]"
                  onClick={() => { setRosterFailed(false); setRosterTry((n) => n + 1); }}
                >
                  Retry
                </button>
              </div>
            </div>
          )}

          <Laid on={box} className={s.box}>
          <div className={box ? `field ${s.label}` : 'field mb-[var(--s5)] md:max-w-sm'} data-paper={box ? true : undefined}>
            <label className="t-label" htmlFor="transfer-athlete">Athlete</label>
            <select id="transfer-athlete" className="select" value={athleteId}
              onChange={(e) => selectAthlete(e.target.value)}>
              <option value="">Choose an athlete</option>
              {athletes.map((athlete) => (
                <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
              ))}
            </select>
          </div>

          <Laid on={box} className={s.glass} lit={athleteId !== '' && !errorMessage}>
          {athleteId && (
            listLoading ? (
              <div className={box ? s.slip : 'flex justify-center py-[var(--s6)]'} data-paper={box ? true : undefined}>
                <span className="working">Reading attempts...</span>
              </div>
            ) : items.length === 0 && !errorMessage ? (
              <div className={box ? s.slip : 'mat-leather rounded-[var(--r-lg)]'} data-paper={box ? true : undefined}>
                <div className="empty">
                  <div className="empty-title">No targeted attempts in the window</div>
                  <p className="empty-msg mx-auto">
                    Transfer needs attempts with targets, in practice and live, to say anything.
                  </p>
                </div>
              </div>
            ) : (
              <ul className={box ? s.cards : 'space-y-[var(--s2)]'}>
                {items.map((row) => {
                  if (box) return <Pair key={row.metric_kind} row={row} />;
                  const display = STATE_DISPLAY[row.state];
                  return (
                    <li key={row.metric_kind} className="mat-leather rounded-[var(--r-md)] p-[var(--s3)]">
                      <div className="flex flex-wrap items-center gap-[var(--s3)]">
                        <span className={display.className}><i aria-hidden="true">{display.glyph}</i>{display.label}</span>
                        <span className="t-body font-semibold text-[color:var(--bone-100)]">
                          {row.metric_kind.replaceAll('_', ' ')}
                        </span>
                        <span className="t-data">
                          practice: {row.controlled_makes} of {row.controlled_makes + row.controlled_misses} made
                          {' · '}live: {row.live_makes} of {row.live_makes + row.live_misses} made
                        </span>
                      </div>
                      <p className="t-body mt-[var(--s2)]">{display.copy}</p>
                    </li>
                  );
                })}
              </ul>
            )
          )}

          </Laid>
          </Laid>

          {athleteId && <Laid on={box} className={`mat-paper ${s.session}`}><SessionStartEndPanel athleteId={athleteId} /></Laid>}

          <div className={box ? s.doors : 'mt-[var(--s5)]'}>
            <Link href="/coach/attempt-log" className="btn btn--ghost">Attempt Log</Link>{' '}
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
