'use client';

import { useEffect, useState } from 'react';

import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';
import RoleSessionGate from '@/components/RoleSessionGate';
import { usePilotSession } from '@/components/usePilotSession';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateTime } from '@/src/lib/gymTime';
import {
  APPROVED_GAP_OUTCOME_VERDICT_V2,
  APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
} from '@/src/server/pilot/gapOutcomeVerdictApprovedV2';
import {
  APPROVED_CITATIONS_V1,
  APPROVED_OBSERVER_CALIBRATION_V1,
  APPROVED_PATTERN_FORMATION_V1,
} from '@/src/server/pilot/learningPolicyApprovedV1';
import { APPROVED_LESSON_POLICY_V2, APPROVED_LESSON_POLICY_V2_CITATIONS } from '@/src/server/pilot/lessonPolicyApprovedV2';

import s from './SwitchPanel.module.css';

// PATTERN-1c (PunxsyProminence/ppbf-platform#2082): the learning bars the gym
// owner approved (OD-2026-10-17-027), with the sources each one rests on, and
// which are in force. Staff read them (the route's read roles: coach and
// admin). Only the gym's organization admin on a Microsoft sign-in is offered
// "Put in force" (OD-2026-10-18-003); the route refuses anyone else, and only
// the approved bar can be put in force, so the page sends it as approved.
// SHADOW U5 step 4 adds the gap-outcome verdict bar (OD-2026-12-23-001), put in
// force here by the organization admin (D5 of OD-2026-12-20-004).
// The lesson bar is the v2 set (OD-2026-12-27-006). A v1 lesson bar saved before
// #3009 is not it, so it does not show as saved here. It is shown without
// "Put in force": that waited for the lesson evaluator (OD-2026-12-27-006;
// App Overwatch, #3013 comment 8125884498), and now for the nightly job that
// asks it to be live (#3005 comment 8297970533).

type Kind = 'pattern_formation' | 'athlete_lesson' | 'observer_calibration' | 'gap_outcome_verdict';

interface PolicyRow {
  readonly policy_kind: Kind;
  readonly version: number;
  readonly status: 'active' | 'superseded';
  readonly ratified_at: string;
  readonly parameters?: unknown;
}

const pct = (share: number) => `${Math.round(share * 100)}%`;
const tier = APPROVED_PATTERN_FORMATION_V1.tiers;

/** Who must have seen it, in the bar's own terms. */
function observersLine(rule: (typeof tier)['pattern']['observers']): string {
  if (rule.coachesMustAgree) {
    return `${rule.minimumCoaches}+ coaches`
      + `${rule.minimumSessionsPerCoach ? `, each ${rule.minimumSessionsPerCoach}+ sessions` : ''}, agreeing`;
  }
  const coaches = rule.minimumCoaches === 1 ? '1 coach (shown as single observer)' : `${rule.minimumCoaches}+ coaches`;
  return rule.orDoubleCodedShare === null ? coaches : `${coaches}, or ${pct(rule.orDoubleCodedShare)}+ of sessions double-coded and agreeing`;
}

/** Every number in a bar, read from the bar itself, so none can be left out of what the admin sees. */
function everyNumber(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return [`${path}: ${value.join(', ')}`];
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) => everyNumber(inner, path ? `${path}.${key}` : key));
  }
  return [`${path}: ${String(value)}`];
}
const calibration = APPROVED_OBSERVER_CALIBRATION_V1;
const gap = APPROVED_GAP_OUTCOME_VERDICT_V2;
const { bar: lesson, engineFields: lessonFields } = APPROVED_LESSON_POLICY_V2;

/** The same JSON whatever order its keys come in: the database keeps its own order. */
function sameJson(left: unknown, right: unknown): boolean {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return left === right;
  const keys = Object.keys(left);
  return Array.isArray(left) === Array.isArray(right) && keys.length === Object.keys(right).length
    && keys.every((key) => key in right && sameJson((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

/** Is this row the bar the page shows? A stored lesson bar may be an older one, which the converter refuses. */
const isBarShown = (row: PolicyRow) => row.policy_kind !== 'athlete_lesson' || sameJson(row.parameters, APPROVED_LESSON_POLICY_V2);

interface Bar {
  readonly kind: Kind;
  readonly title: string;
  readonly parameters: unknown;
  /** The approved sources, sent with the bar exactly as approved. */
  readonly citations: readonly { readonly source: string; readonly note?: string }[];
  readonly lines: readonly string[];
  /** Why this bar cannot be put in force from here yet. Set, it is shown and there is no button. */
  readonly waits?: string;
}

/** Said of a bar that `waits`, saved or not. A saved one is not called in force: nothing uses it (#3013 comment 8129310674). */
const UNREAD_BAR = 'No screen shows an answer from this bar yet.';

const BARS: readonly Bar[] = [
  {
    kind: 'pattern_formation',
    title: 'Pattern labels',
    parameters: APPROVED_PATTERN_FORMATION_V1,
    citations: APPROVED_CITATIONS_V1.pattern_formation,
    lines: (['emerging', 'pattern', 'established'] as const).map((name) => {
      const t = tier[name];
      return `${name[0].toUpperCase()}${name.slice(1)}: ${t.minimumSessions}+ sessions, ${pct(t.minimumShare)}+ of at least `
        + `${t.minimumCodedChances} chances, ${t.minimumContexts}+ settings, ${t.minimumSpanDays}+ days, `
        + `${observersLine(t.observers)}; lapses after ${t.lapseAfterMisses} misses in a row.`;
    }).concat(`Only the last ${APPROVED_PATTERN_FORMATION_V1.currentWithinDays} days count.`),
  },
  {
    kind: 'observer_calibration',
    title: 'Coach calibration',
    parameters: APPROVED_OBSERVER_CALIBRATION_V1,
    citations: APPROVED_CITATIONS_V1.observer_calibration,
    lines: [
      `A coach pair agrees on ${pct(calibration.minimumAgreement)}+ (kappa ${calibration.minimumKappa}+) `
        + `over ${calibration.minimumPairedJudgments}+ paired judgments.`,
      `${pct(calibration.ongoingDoubleCodedShare)}+ of sessions double-coded in every phase.`,
      'Until a pair is calibrated, its notes are shown as unverified and count toward nothing; '
        + 'a pair that falls below the bar, its notes stop counting.',
    ],
  },
  {
    kind: 'athlete_lesson',
    title: 'Lesson results',
    parameters: APPROVED_LESSON_POLICY_V2,
    citations: APPROVED_LESSON_POLICY_V2_CITATIONS,
    waits: 'It cannot be put in force from here yet.',
    lines: [
      'It misses most lessons that worked: in made-up test data it found about 1 in 3, and the same-time-of-day rule, not in that test, can only lower it. "No effect found" never means the lesson failed.',
      `Compares ${lesson.baselinePoints}+ sessions before a lesson with ${lesson.afterPoints}+ after, recorded by the same coaches `
        + 'at about the same time of day, once the lesson is logged as delivered.',
      `Check 1: ${pct(lessonFields.minimumNonoverlap)}+ of before/after pairs favor the later session (ties count half), with an exact `
        + `chance test at ${lesson.effectRule.alpha}; not judged if the earlier sessions already trend (|tau| above ${lessonFields.maximumBaselineTrend}).`,
      `Check 2: the conservative dual criterion (a ${lesson.effectRule.shiftSd} SD margin, alpha ${lesson.effectRule.alpha}, a step over the `
        + `first ${lesson.effectRule.immediacyFirstPoints} later sessions); not judged if the earlier sessions were already improving `
        + `(above ${lesson.baselineTrendScreenMaxNap}).`,
      `Both checks must agree. The change must also show in ${lessonFields.minimumTransferContexts}+ setting the lesson did not train, and `
        + `${lessonFields.minimumRetentionObservations}+ time at least ${lessonFields.retentionWindowDays} day later, and a coach's review must match it.`,
      'The owner approved the v1 numbers (listed under "bar" below). Two AI reviewers, not the owner, approved the six under "engineFields" (OD-2026-12-27-006).',
    ],
  },
  {
    kind: 'gap_outcome_verdict',
    title: 'Gap readings before and after',
    parameters: gap,
    citations: APPROVED_GAP_OUTCOME_VERDICT_V2_CITATIONS,
    lines: [
      `Only "Load up, wellness down" gaps raised on energy: the last ${gap.scope.baselinePoints} energy check-ins `
        + `(${gap.scope.scale.minimum} to ${gap.scope.scale.maximum}) before the start day, leaving out the days that raised the gap, `
        + `and the first ${gap.scope.afterPoints} after.`,
      `Check 1: ${pct(gap.mannWhitneyNap.minimumNonoverlap)}+ of before/after pairs favor the after reading (ties count half), `
        + `with an exact chance test at ${gap.mannWhitneyNap.significanceLevel}; not judged if the earlier readings already `
        + `trend steadily (|tau| above ${gap.mannWhitneyNap.maximumBaselineTrend}).`,
      `Check 2: the conservative dual criterion (a ${gap.dualCriterion.shiftSd} SD margin, alpha ${gap.dualCriterion.alpha}, `
        + `a step up over the first ${gap.dualCriterion.immediacyFirstPoints} after readings); not judged if the earlier `
        + `readings were already improving (above ${gap.dualCriterion.baselineTrendScreenMaxNap}).`,
      'Both checks must agree, or nothing is claimed.',
      'Approved by two AI reviewers, not by the owner (OD-2026-12-23-001).',
    ],
  },
];

const ENDPOINT = '/api/pilot/admin/learning-policies';

/**
 * How a bar's knife switch stands in the new look: closed only for a bar the page calls in force. A bar that nothing in the
 * app reads has no wires, saved or not, and one whose state is not known has no blade at all.
 */
function switchOf(known: boolean, inForce: boolean, waits: boolean): string {
  if (!known) return s.unknown;
  if (waits) return s.unwired;
  return inForce ? s.closed : s.open;
}

/** What came of a save can land off the screen: it is brought into sight once, as it is drawn. */
const intoSight = (one: HTMLElement | null) => one?.scrollIntoView?.({ block: 'nearest' });

function LearningBars() {
  // One page, two drawings: the read, the save and the words are the same lines, and only what they are drawn on is
  // chosen here. In the new look, the knife switches on the panel in the workshop.
  const newLook = useRoomLook('learningRules') === 'new';
  const hang = (old: string, panel: string) => ({ className: newLook ? panel : old });
  const session = usePilotSession();
  const [policies, setPolicies] = useState<readonly PolicyRow[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Kind | null>(null);
  const [saving, setSaving] = useState<Kind | null>(null);
  const [saveError, setSaveError] = useState<{ kind: Kind; message: string } | null>(null);
  // What a save returned, kept so the bar reads in force at once, even before (or without) the re-read.
  const [saved, setSaved] = useState<Partial<Record<Kind, PolicyRow>>>({});
  // Bumped after a save, to read the list again.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}${ENDPOINT}`, { credentials: 'include', signal: controller.signal });
        const body = (await response.json().catch(() => ({}))) as { ok?: boolean; policies?: PolicyRow[]; error?: string };
        if (controller.signal.aborted) return;
        if (!response.ok || !Array.isArray(body.policies)) {
          setPolicies(null);
          setReadError(body.error ?? `The server answered ${response.status}.`);
          return;
        }
        setPolicies(body.policies);
        setReadError(null);
      } catch (error) {
        // An aborted read is the page unmounting, not a failure to report.
        if (controller.signal.aborted) return;
        setPolicies(null);
        setReadError(error instanceof Error ? error.message : 'The bars could not be read.');
      }
    })();
    return () => controller.abort();
  }, [reloadKey]);

  // The route's own rule, exactly: the organization admin role (not the legacy
  // admin alias) on a Microsoft-authenticated session.
  const mayRatify = session.role === 'organization_admin' && session.authProvider === 'microsoft';

  async function putInForce(bar: (typeof BARS)[number]) {
    setSaving(bar.kind);
    setSaveError(null);
    try {
      const response = await fetch(`${apiBase()}${ENDPOINT}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: bar.kind, parameters: bar.parameters, citations: bar.citations }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string; policy?: PolicyRow };
      if (!response.ok) {
        setSaveError({ kind: bar.kind, message: body.error ?? 'The bar was not put in force.' });
        return;
      }
      if (body.policy) {
        const policy = body.policy;
        setSaved((current) => ({ ...current, [bar.kind]: policy }));
      }
      setConfirming(null);
      setReloadKey((key) => key + 1);
    } catch (error) {
      setSaveError({ kind: bar.kind, message: error instanceof Error ? error.message : 'The bar was not put in force.' });
    } finally {
      setSaving(null);
    }
  }

  return (
    <main className="min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
      <div {...hang('mx-auto w-full max-w-4xl', s.room)}>
        <header {...hang('mb-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Front Office · Coaching patterns</p>
          <h1 {...(newLook ? { className: 't-command' } : { className: 't-command mt-[var(--s3)]', style: { fontSize: 'var(--t-xl)' } })}>
            Learning Bars
          </h1>
          <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
            The numbers the app uses before it calls something a pattern, a coach pair that agrees or a lesson that helped, as approved,
            with the sources each rests on. The last bar is for checking a gap&apos;s readings before
            and after. A bar does nothing until it is put in force.
          </p>
          {!policies && !readError && <p className="t-body mt-[var(--s3)]">Reading the bars…</p>}
          {!mayRatify && !session.loading && (
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              Only the gym&apos;s organization admin, signed in with Microsoft, can put a bar in force.
            </p>
          )}
        </header>

        {readError && (
          <div {...hang('alert alert--warning', `alert alert--warning ${s.alert}`)} role="alert">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <span>The bars could not be read, so what is in force is not known: {readError}</span>
          </div>
        )}

        {BARS.map((bar) => {
          const inForce = saved[bar.kind]
            ?? policies?.find((row) => row.policy_kind === bar.kind && row.status === 'active' && isBarShown(row)) ?? null;
          const headingId = `bar-${bar.kind}`;
          return (
            <section
              key={bar.kind}
              aria-labelledby={headingId}
              {...hang('mt-[var(--s5)] border border-[var(--hide-700)] bg-[var(--hide-900)] p-[var(--s4)]', `${s.slab} ${switchOf(policies !== null || inForce !== null, inForce !== null, Boolean(bar.waits))}`)}
              {...(newLook ? { 'data-paper': true } : {})}
            >
              <h2 id={headingId} {...(newLook ? { className: s.plate } : { className: 't-title', style: { fontSize: 'var(--t-lg)' } })}>{bar.title}</h2>
              {(policies || inForce) && (
                <p {...hang('t-body mt-[var(--s2)]', s.state)} ref={newLook && saved[bar.kind] ? intoSight : undefined}>
                  {inForce
                    ? `${bar.waits ? 'Saved' : 'In force'}: version ${inForce.version}, since ${formatGymDateTime(inForce.ratified_at) ?? inForce.ratified_at}`
                    : 'Not in force'}
                </p>
              )}
              {bar.waits && <p {...hang('t-body mt-[var(--s2)]', `t-body ${s.waits}`)}>{UNREAD_BAR}{!inForce && ` ${bar.waits}`}</p>}
              <ul {...hang('t-body mt-[var(--s3)] list-disc pl-[var(--s5)] text-[color:var(--bone-300)]', `t-body ${s.lines}`)}>
                {bar.lines.map((line) => <li key={line}>{line}</li>)}
              </ul>
              <details {...hang('mt-[var(--s3)]', s.numbers)}>
                <summary {...hang('t-body min-h-[var(--tap)] cursor-pointer', `t-body ${s.pull}`)}>Every number in this bar</summary>
                <ul {...hang('t-body mt-[var(--s2)] pl-[var(--s5)] text-[color:var(--bone-300)]', s.gauge)}>
                  {everyNumber(bar.parameters).map((line) => <li key={line}>{line}</li>)}
                </ul>
              </details>
              <h3 {...hang('t-eyebrow mt-[var(--s4)]', s.sources)}>Sources</h3>
              <ul {...hang('t-body mt-[var(--s2)] list-disc pl-[var(--s5)] text-[color:var(--bone-300)]', `t-body ${s.lines}`)}>
                {bar.citations.map((citation) => (
                  <li key={citation.source}>
                    <span>{citation.source}</span>
                    {citation.note && <span> ({citation.note})</span>}
                  </li>
                ))}
              </ul>
              {mayRatify && policies && !inForce && !bar.waits && (
                <div {...hang('mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]', s.throw)}>
                  {confirming === bar.kind ? (
                    <>
                      <button
                        type="button"
                        className="btn btn--ghost min-h-[var(--tap)] disabled:opacity-50"
                        disabled={saving !== null}
                        onClick={() => void putInForce(bar)}
                      >
                        {saving === bar.kind ? 'Saving…' : `Yes, put ${bar.title} in force`}
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost min-h-[var(--tap)] disabled:opacity-50"
                        disabled={saving !== null}
                        onClick={() => setConfirming(null)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn--ghost min-h-[var(--tap)] disabled:opacity-50"
                      disabled={saving !== null}
                      onClick={() => setConfirming(bar.kind)}
                    >
                      Put in force
                    </button>
                  )}
                </div>
              )}
              {saveError?.kind === bar.kind && (
                <div {...hang('alert alert--warning mt-[var(--s3)]', `alert alert--warning ${s.refused}`)} role="alert" ref={newLook ? intoSight : undefined}>
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <span>{saveError.message}</span>
                </div>
              )}
            </section>
          );
        })}

        <div {...hang('mt-[var(--s6)]', s.doors)}>
          <BackHome />
        </div>
      </div>
    </main>
  );
}

export default function LearningBarsPage() {
  return (
    <RoleSessionGate allowedRoles={['admin', 'coach']}>
      <LearningBars />
    </RoleSessionGate>
  );
}
