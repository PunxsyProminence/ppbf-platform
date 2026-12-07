'use client';

import { useCallback, useEffect, useState } from 'react';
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
function RaiseUnsafeBehaviorForm({ onRaised, onCancel }: { onRaised: () => Promise<void>; onCancel: () => void }) {
  const [roster, setRoster] = useState<RosterAthlete[] | null>(null);
  const [draft, setDraft] = useState(EMPTY_RAISE);
  const [busy, setBusy] = useState(false);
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
    if (!draft.athleteId || !draft.code) return;
    setBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/safety-flags`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athlete_id: draft.athleteId,
          flag_class: 'system_guidance',
          flag_code: draft.code,
          severity: draft.severity,
          trigger_detail: draft.detail.trim(),
        }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Raising the flag failed (${response.status}). No flag was raised.`);
      }
      setError(null);
      await onRaised();
    } catch (raiseError) {
      setError(raiseError instanceof Error ? raiseError.message : 'Raising the flag failed. No flag was raised.');
    } finally {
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
            onChange={(e) => setDraft((d) => ({ ...d, athleteId: e.target.value }))}>
            <option value="">{roster !== null ? 'Choose an athlete' : error ? 'Athlete list unavailable' : 'Getting athletes…'}</option>
            {(roster ?? []).map((athlete) => (
              <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name || athlete.athlete_id}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="t-label" htmlFor="raise-type">What was unsafe</label>
          <select id="raise-type" className="select" value={draft.code}
            onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value }))}>
            <option value="">Choose a type</option>
            {UNSAFE_BEHAVIOR_TYPES.map((type) => (
              <option key={type.code} value={type.code}>{type.label}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="t-label" htmlFor="raise-severity">Severity</label>
          <select id="raise-severity" className="select" value={draft.severity}
            onChange={(e) => setDraft((d) => ({ ...d, severity: e.target.value }))}>
            {RAISE_SEVERITIES.map((severity) => (
              <option key={severity.value} value={severity.value}>{severity.label}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="t-label" htmlFor="raise-detail">What happened (optional)</label>
          <textarea id="raise-detail" className="input" rows={2} value={draft.detail}
            onChange={(e) => setDraft((d) => ({ ...d, detail: e.target.value }))} />
        </div>
        <div className="flex gap-[var(--s2)]">
          <button type="button" className="btn" disabled={busy || !draft.athleteId || !draft.code} onClick={() => void submit()}>
            {busy ? 'Saving…' : 'Raise flag'}
          </button>
          {/* Not while saving: the flag may already be on its way. */}
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={onCancel}>Cancel</button>
        </div>
      </div>
    </section>
  );
}

export default function SafetyFlagsBoardPage() {
  const [flags, setFlags] = useState<FlagRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resolveDraft, setResolveDraft] = useState<{ flagId: string; status: string; resolution: string; note: string } | null>(null);
  const [raising, setRaising] = useState(false);

  const reload = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(`${apiBase()}/api/pilot/safety-flags`, {
      method: 'GET',
      credentials: 'include',
      signal,
    });
    if (!response.ok) throw new Error('Unable to load open safety flags.');
    const payload = (await response.json()) as { flags?: FlagRow[] };
    setFlags(payload.flags ?? []);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await reload(controller.signal);
        setErrorMessage(null);
        setLoading(false);
      } catch (error) {
        // An aborted load is the page unmounting, not a failure to report.
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load open safety flags.');
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reload]);

  const handleResolve = async () => {
    if (!resolveDraft) return;
    if (!resolveDraft.note.trim()) {
      setErrorMessage('A note is required on every resolution — it is the learning signal.');
      return;
    }
    setBusyId(resolveDraft.flagId);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/safety-flags`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          flag_id: resolveDraft.flagId,
          status: resolveDraft.status,
          resolution: resolveDraft.resolution,
          coach_note: resolveDraft.note,
        }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Resolve failed (${response.status})`);
      }
      setResolveDraft(null);
      await reload();
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to resolve the flag.');
    } finally {
      setBusyId(null);
    }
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

          {raising ? (
            <RaiseUnsafeBehaviorForm
              onCancel={() => setRaising(false)}
              onRaised={async () => {
                setRaising(false);
                try {
                  await reload();
                  setErrorMessage(null);
                } catch {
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
                  const resolving = resolveDraft?.flagId === flag.flag_id;
                  return (
                    <li key={flag.flag_id} className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                      <div className="flex flex-wrap items-center gap-[var(--s3)]">
                        <span className="t-body font-semibold text-[color:var(--bone-100)] [overflow-wrap:anywhere]">
                          {unsafeType ? `Unsafe behaviour: ${unsafeType}` : flag.flag_code}
                        </span>
                        <span className={badge.className}><i aria-hidden="true">{badge.glyph}</i>{badge.label}</span>
                        <span className="t-label">{flag.flag_class === 'external_rule' ? 'external rule' : 'system guidance'}</span>
                        {flag.athlete_id ? (
                          <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>Athlete ID {flag.athlete_id}</span>
                        ) : null}
                        <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>raised {formatGymDateShort(flag.created_at) ?? flag.created_at} · {flag.triggered_by.replaceAll('_', ' ')}</span>
                      </div>
                      {flag.trigger_detail ? (
                        <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>{flag.trigger_detail}</p>
                      ) : null}

                      {resolving ? (
                        <div className="mt-[var(--s3)] grid gap-[var(--s2)] md:max-w-lg">
                          <div className="field">
                            <label className="t-label" htmlFor={`status-${flag.flag_id}`}>Outcome</label>
                            <select id={`status-${flag.flag_id}`} className="select" value={resolveDraft.status}
                              onChange={(e) => setResolveDraft((d) => d && { ...d, status: e.target.value })}>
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
                              onChange={(e) => setResolveDraft((d) => d && { ...d, resolution: e.target.value })}>
                              {RESOLUTIONS.map((resolution) => (
                                <option key={resolution.value} value={resolution.value}>{resolution.label}</option>
                              ))}
                            </select>
                          </div>
                          <div className="field">
                            <label className="t-label" htmlFor={`note-${flag.flag_id}`}>Note (required)</label>
                            <textarea id={`note-${flag.flag_id}`} className="input" rows={2} value={resolveDraft.note}
                              onChange={(e) => setResolveDraft((d) => d && { ...d, note: e.target.value })} />
                          </div>
                          <div className="flex gap-[var(--s2)]">
                            <button type="button" className="btn" disabled={busyId === flag.flag_id} onClick={() => void handleResolve()}>
                              {busyId === flag.flag_id ? 'Saving…' : 'Resolve flag'}
                            </button>
                            <button type="button" className="btn btn--ghost" onClick={() => setResolveDraft(null)}>Cancel</button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-[var(--s3)]">
                          <button type="button" className="btn btn--ghost"
                            onClick={() => setResolveDraft({ flagId: flag.flag_id, status: 'acknowledged', resolution: 'acted_on', note: '' })}>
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
