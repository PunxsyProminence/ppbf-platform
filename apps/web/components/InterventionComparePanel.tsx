'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateShort } from '@/src/lib/gymTime';

// INTERVENTION COMPARISON (CAP-G-016, lane ICOMP-1). Two versions of one
// protocol side by side: what changed between them, field by field, and the
// work run under each with the result the coach recorded for it.
//
// The coach judges. Nothing here counts, totals, ranks, scores or picks a
// side, and nothing calls a model. The panel writes nothing.
//
// WHAT IT SHOWS, AND TO WHOM. The versions come from the protocols GET
// (?lineage_id=), which applies the protocol list's own athlete filter: a
// caller sees a lineage's versions only when the list would show them the
// protocol. The older (superseded) versions' content is new on screen -- no
// screen showed it before, and showing what changed is the point -- but it
// goes to no one who could not read the protocol already. The runs come from
// the review GET as it stands, which only answers executions whose athlete
// this coach can reach, and are kept here only when they were started under
// one of the two versions; each shows no more than the review screen shows
// for it, and less (no decision text, evidence detail or earlier verdicts:
// those are one link away).

export interface ComparedVersion {
  protocol_id: string;
  lineage_id: string;
  version: number;
  athlete_name: string | null;
  title: string;
  target_problem: string;
  hypothesis: string;
  intervention_description: string;
  intended_task_context: string;
  intended_exposure: Record<string, number>;
  expected_outcome: string;
  contradicting_evidence: string;
  alternative_explanations: string;
  evaluation_plan: string;
  status: 'active' | 'retired' | 'superseded';
  supersedes_protocol_id: string | null;
  created_at: string;
  /** Null, or left out by an older answer, when no behaviour is named. */
  behaviour_key?: string | null;
}

interface RunExecution {
  execution_id: string;
  athlete_id: string;
  athlete_name: string | null;
  protocol_id: string;
  status: string;
  planned_exposure: Record<string, number>;
  actual_exposure: Record<string, number>;
  adherence: string;
  deviations: string;
  stop_change_reason: string;
  created_at: string;
}

interface RunReview {
  performance_result: string;
  performance_notes: string;
  hypothesis_result: string;
  learning_signal: string;
  learning_notes: string;
}

interface RunEvidence {
  link_id: string;
  evidence_role: string;
  status: string;
}

interface RunItem {
  execution: RunExecution;
  evidence?: RunEvidence[];
  review: RunReview | null;
  review_history?: unknown[];
}

/* The roles the review screen marks as against the work (its restricted
   badge): shown beside a result so a verdict is never read without them. */
const AGAINST_ROLES = ['counterevidence', 'adverse_response'];

const TEXT_FIELDS: Array<{ key: keyof ComparedVersion; label: string }> = [
  { key: 'title', label: 'Title' },
  { key: 'target_problem', label: 'Target problem' },
  { key: 'hypothesis', label: 'Hypothesis' },
  { key: 'intervention_description', label: 'Intervention' },
  { key: 'intended_task_context', label: 'Task context' },
  { key: 'expected_outcome', label: 'Expected outcome' },
  { key: 'contradicting_evidence', label: 'What would contradict it' },
  { key: 'alternative_explanations', label: 'Alternative explanations' },
  { key: 'evaluation_plan', label: 'Evaluation plan' },
];

const words = (value: string) => value.replaceAll('_', ' ');

/** A field left blank is said so, never shown as an empty cell. */
const shown = (value: string) => (value.trim() === '' ? 'not written' : value);

function exposureText(exposure: Record<string, number>): string {
  const entries = Object.entries(exposure);
  if (entries.length === 0) return 'none recorded';
  return entries.map(([dimension, amount]) => `${words(dimension)}: ${amount}`).join(' · ');
}

function versionLabel(version: ComparedVersion): string {
  return `v${version.version} · ${version.status} · ${formatGymDateShort(version.created_at) ?? version.created_at}`;
}

/** The changed / same mark. The word carries it; both use the administrative
 * badge (--filed, "not safety"), so neither reads as a safety state. */
function Mark({ changed }: { changed: boolean }) {
  return (
    <span className="badge badge--filed">
      <i aria-hidden="true">{changed ? '▪' : '▫'}</i>{changed ? 'changed' : 'same'}
    </span>
  );
}

export default function InterventionComparePanel({
  lineageId,
  behaviourName,
  onClose,
}: {
  readonly lineageId: string;
  /** A behaviour in the gym's words, or "not named"; the page has read the names. */
  readonly behaviourName: (key: string | null | undefined) => string;
  readonly onClose: () => void;
}) {
  const [versions, setVersions] = useState<ComparedVersion[]>([]);
  const [runs, setRuns] = useState<RunItem[]>([]);
  const [leftId, setLeftId] = useState('');
  const [rightId, setRightId] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const [versionResponse, reviewResponse] = await Promise.all([
          fetch(`${apiBase()}/api/pilot/coach/intervention-protocols?lineage_id=${encodeURIComponent(lineageId)}`, {
            credentials: 'include',
            signal: controller.signal,
          }),
          fetch(`${apiBase()}/api/pilot/coach/intervention-review`, {
            credentials: 'include',
            signal: controller.signal,
          }),
        ]);
        if (!versionResponse.ok || !reviewResponse.ok) throw new Error('load failed');
        const versionItems = ((await versionResponse.json()) as { items?: ComparedVersion[] }).items ?? [];
        const runItems = ((await reviewResponse.json()) as { items?: RunItem[] }).items ?? [];
        if (controller.signal.aborted) return;
        setVersions(versionItems);
        setRuns(runItems);
        // The newest on the right, and on the left the version it replaced
        // (its supersedes_protocol_id), not merely the row before it.
        const newest = versionItems[versionItems.length - 1];
        const previous = versionItems.find((version) => version.protocol_id === newest?.supersedes_protocol_id)
          ?? versionItems[versionItems.length - 2] ?? newest;
        setLeftId(previous?.protocol_id ?? '');
        setRightId(newest?.protocol_id ?? '');
        setLoaded(true);
      } catch {
        if (controller.signal.aborted) return;
        setFailed(true);
        setLoaded(true);
      }
    })();
    return () => controller.abort();
  }, [lineageId]);

  const left = versions.find((version) => version.protocol_id === leftId) ?? null;
  const right = versions.find((version) => version.protocol_id === rightId) ?? null;

  const picker = (id: string, label: string, value: string, onChange: (next: string) => void) => (
    <div className="field">
      <label className="t-label" htmlFor={id}>{label}</label>
      <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        {versions.map((version) => (
          <option key={version.protocol_id} value={version.protocol_id}>{versionLabel(version)}</option>
        ))}
      </select>
    </div>
  );

  const runsUnder = (side: ComparedVersion) => {
    const mine = runs.filter((item) => item.execution.protocol_id === side.protocol_id);
    if (mine.length === 0) {
      return (
        <p className="t-body text-[color:var(--bone-300)]" style={{ fontSize: 'var(--t-sm)' }}>
          No recorded runs of this version that you can open.
        </p>
      );
    }
    return (
      <ul className="space-y-[var(--s2)]">
        {mine.map(({ execution, evidence, review, review_history: history }) => (
          <li key={execution.execution_id} className="mat-leather rounded-[var(--r-md)] p-[var(--s3)]">
            <p className="t-data" style={{ fontSize: 'var(--t-xs)' }}>
              {execution.athlete_name ?? execution.athlete_id}
              {' '}· {words(execution.status)} · {formatGymDateShort(execution.created_at) ?? execution.created_at}
            </p>
            <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
              <strong>Planned:</strong> {exposureText(execution.planned_exposure)}
            </p>
            <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
              <strong>Actually did:</strong> {exposureText(execution.actual_exposure)} — adherence {words(execution.adherence)}
              {execution.deviations ? ` — ${execution.deviations}` : ''}
              {execution.stop_change_reason ? ` — stopped: ${execution.stop_change_reason}` : ''}
            </p>
            <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
              <strong>Learned:</strong>{' '}
              {review ? (
                <>
                  <span className="font-semibold">{words(review.performance_result)}</span>
                  {' — '}{review.performance_notes}
                  {' · '}Hypothesis: <span className="font-semibold">{words(review.hypothesis_result)}</span>
                  {' · '}Learning: <span className="font-semibold">{words(review.learning_signal)}</span>
                  {review.learning_notes ? ` — ${review.learning_notes}` : ''}
                </>
              ) : history && history.length > 0
                ? 'No standing verdict since the record was reopened.'
                : 'Not yet reviewed by a human.'}
            </p>
            {/* The roles of the evidence still linked, in the review screen's
                words and badges; the links themselves are on that screen. */}
            <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
              <strong>Evidence linked:</strong>{' '}
              {(evidence ?? []).filter((link) => link.status === 'active').length === 0
                ? 'none.'
                : (evidence ?? []).filter((link) => link.status === 'active').map((link) => (
                  <span key={link.link_id} className={`badge ${AGAINST_ROLES.includes(link.evidence_role) ? 'badge--restricted' : 'badge--monitor'} mr-[var(--s1)]`}>
                    <i aria-hidden="true">▪</i>{words(link.evidence_role)}
                  </span>
                ))}
            </p>
          </li>
        ))}
      </ul>
    );
  };

  const exposureDimensions = left && right
    ? Array.from(new Set([...Object.keys(left.intended_exposure), ...Object.keys(right.intended_exposure)]))
    : [];
  const amount = (version: ComparedVersion, dimension: string) =>
    version.intended_exposure[dimension] === undefined ? 'not set' : String(version.intended_exposure[dimension]);

  return (
    <section className="mt-[var(--s3)] border-t border-[color:var(--hide-800)] pt-[var(--s3)]" aria-label="Compare versions">
      <div className="flex flex-wrap items-center gap-[var(--s3)]">
        <h3 className="t-label">Compare versions</h3>
        <button type="button" className="btn btn--ghost" onClick={onClose}>Close</button>
      </div>
      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]" style={{ fontSize: 'var(--t-sm)' }}>
        Two versions side by side, as recorded, and the work run under each with the result its coach wrote down.
        You judge which approach worked.
      </p>

      {!loaded && <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>Loading…</p>}

      {loaded && failed && (
        <div className="alert alert--warning mt-[var(--s2)]" role="alert">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <div className="alert-body">
            <p className="alert-title">Failed</p>
            <p className="alert-msg">Unable to load the versions to compare.</p>
          </div>
        </div>
      )}

      {loaded && !failed && (!left || !right) && (
        <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>No versions of this protocol to compare.</p>
      )}

      {loaded && !failed && left && right && (
        <>
          {left.protocol_id === right.protocol_id && (
            <p className="t-body mt-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>Both sides show the same version.</p>
          )}
          <div className="mt-[var(--s3)] grid gap-[var(--s3)] md:grid-cols-2">
            {picker(`compare-left-${lineageId}`, 'Left side', leftId, setLeftId)}
            {picker(`compare-right-${lineageId}`, 'Right side', rightId, setRightId)}
          </div>

          <h4 className="t-label mt-[var(--s4)]">What changed</h4>
          <dl className="mt-[var(--s2)] space-y-[var(--s2)]">
            {TEXT_FIELDS.map(({ key, label }) => {
              // Compared as written, less leading and trailing space, which
              // the screen does not show either.
              const a = String(left[key] ?? '').trim();
              const b = String(right[key] ?? '').trim();
              return (
                <div key={key}>
                  <dt className="t-label flex flex-wrap items-center gap-[var(--s2)]" style={{ fontSize: 'var(--t-xs)' }}>
                    {label} <Mark changed={a !== b} />
                  </dt>
                  <dd className="mt-[var(--s1)] grid gap-[var(--s2)] md:grid-cols-2">
                    <p className="t-body" style={{ fontSize: 'var(--t-sm)' }}>{shown(a)}</p>
                    <p className="t-body" style={{ fontSize: 'var(--t-sm)' }}>{shown(b)}</p>
                  </dd>
                </div>
              );
            })}
            <div>
              <dt className="t-label flex flex-wrap items-center gap-[var(--s2)]" style={{ fontSize: 'var(--t-xs)' }}>
                Behaviour <Mark changed={(left.behaviour_key ?? null) !== (right.behaviour_key ?? null)} />
              </dt>
              <dd className="mt-[var(--s1)] grid gap-[var(--s2)] md:grid-cols-2">
                <p className="t-body" style={{ fontSize: 'var(--t-sm)' }}>{behaviourName(left.behaviour_key)}</p>
                <p className="t-body" style={{ fontSize: 'var(--t-sm)' }}>{behaviourName(right.behaviour_key)}</p>
              </dd>
            </div>
            <div>
              <dt className="t-label" style={{ fontSize: 'var(--t-xs)' }}>Intended exposure</dt>
              <dd className="mt-[var(--s1)]">
                {exposureDimensions.length === 0 ? (
                  <p className="t-body" style={{ fontSize: 'var(--t-sm)' }}>None recorded on either version.</p>
                ) : (
                  <ul className="space-y-[var(--s1)]">
                    {exposureDimensions.map((dimension) => {
                      const a = amount(left, dimension);
                      const b = amount(right, dimension);
                      return (
                        <li key={dimension} className="grid items-center gap-[var(--s2)] md:grid-cols-[1fr_1fr_1fr]">
                          <span className="t-body flex flex-wrap items-center gap-[var(--s2)]" style={{ fontSize: 'var(--t-sm)' }}>
                            {words(dimension)} <Mark changed={a !== b} />
                          </span>
                          <span className="t-data" style={{ fontSize: 'var(--t-sm)' }}>{a}</span>
                          <span className="t-data" style={{ fontSize: 'var(--t-sm)' }}>{b}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </dd>
            </div>
          </dl>

          <h4 className="t-label mt-[var(--s4)]">Run under each</h4>
          <div className="mt-[var(--s2)] grid gap-[var(--s3)] md:grid-cols-2">
            <div data-side="left">
              <p className="t-label mb-[var(--s2)]" style={{ fontSize: 'var(--t-xs)' }}>{versionLabel(left)}</p>
              {runsUnder(left)}
            </div>
            <div data-side="right">
              <p className="t-label mb-[var(--s2)]" style={{ fontSize: 'var(--t-xs)' }}>{versionLabel(right)}</p>
              {runsUnder(right)}
            </div>
          </div>
          <p className="t-body mt-[var(--s3)]" style={{ fontSize: 'var(--t-sm)' }}>
            Evidence and earlier verdicts for each run are on{' '}
            <Link href="/coach/intervention-review">What We Learned</Link>.
          </p>
        </>
      )}
    </section>
  );
}
