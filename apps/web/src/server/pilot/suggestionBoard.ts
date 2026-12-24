import type { PoolClient } from 'pg';

import { gymDayIso } from '../../lib/gymTime';
import type { ActorIdentity } from './access';
import { readCapForEntry } from './athleteContactCaps';
import { MINOR_LIMIT_TYPES, readAthleteMinorLimits, type MinorLimitType } from './athleteMinorLimits';
import { readOnClient } from './db';
import { ConflictError } from './errors';
import { findBlockingMedicalRestriction } from './medicalRestrictions';
import {
  deriveFromInputs,
  LOAD_SIGNAL_WINDOW_DAYS,
  readinessDropped,
  readSuggestionInputs,
  ruleFromDetectedFrom,
  type GapSuggestion,
  type SuggestionInputs,
  type SuggestionRule,
} from './progressionSuggestions';
import { getTrainingHoldAsOf, readBoardInstant } from './trainingHolds';
import { readLoadWaiting } from './weeklySessionLoad';
import { readWellnessDeclines, WELLNESS_TREND_ITEMS } from './wellnessTrend';

// The coach's Suggested Gaps board (build item 18: D7 A and D22 A, 2026-12-22).
//
//   * BLOCKED means Confirm is unavailable, and only for the suggestion's own
//     incomplete evidence. Today that is one case: the training-load comparison
//     behind Rules 6 and 7 cannot be made because attended sessions are
//     unrated. None of the seven rules needs a coach-set value, and confirming
//     any of them writes a gap, not a contact entry, so the USA Boxing
//     medical-restriction gate (OD-2026-11-10-002) blocks none of them.
//   * A training hold, medical restriction, contact cap or missing coach-set
//     minor limit is a WARNING beside the card (OD-2026-10-06-024,
//     OD-2026-11-29-001). A read that fails says so, never "clear".
//   * Order: gate-related, then evidence-supported (empty until a bar for it
//     exists), then heuristic; newest evidence first; rule order; athlete id,
//     then metric. Blocked cards go last in the same order. Rank is never
//     permission.
//
// Reads only. It adds no gate to anything a coach files by hand.

export interface BoardSuggestion extends GapSuggestion {
  blocked: string[];
  warnings: string[];
  /** 1 gate-related, 3 heuristic. 2 (evidence-supported) has no source yet. */
  tier: 1 | 2 | 3;
  evidence_day: string;
}

const RULE_ORDER: readonly SuggestionRule[] = [
  'readiness_falling',
  'training_days_dropping',
  'assignments_stalled',
  'transfer_check_failed',
  'competition_loss_unresolved',
  'load_jumped',
  'load_up_wellness_down',
];

const LIMIT_WORDS: Readonly<Record<MinorLimitType, string>> = {
  heat_exposure_minutes_per_session: 'heat minutes per session',
  weight_cut_max_percent_body_weight: 'weight-cut percent of body weight',
  supervision: 'supervision',
};

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function sortBoard(items: readonly BoardSuggestion[]): BoardSuggestion[] {
  return [...items].sort((a, b) =>
    Number(a.blocked.length > 0) - Number(b.blocked.length > 0)
    || a.tier - b.tier
    || compareText(b.evidence_day, a.evidence_day)
    || RULE_ORDER.indexOf(a.rule) - RULE_ORDER.indexOf(b.rule)
    || compareText(a.athlete_id, b.athlete_id)
    || compareText(String(a.evidence.metric_kind ?? ''), String(b.evidence.metric_kind ?? '')));
}

const newest = (days: readonly (string | null | undefined)[]) =>
  days.reduce<string>((latest, day) => (day && day > latest ? day : latest), '');

/**
 * The date of the newest record the card's rule used (D22), from that rule's
 * own read; never today's date. Unknown is '' and sorts last within its tier.
 */
function evidenceDay(card: GapSuggestion & { blocked: string[] }, inputs: SuggestionInputs): string {
  const mine = <T extends { athlete_id: string }>(rows: readonly T[]) =>
    rows.filter((row) => row.athlete_id === card.athlete_id);
  const load = () => newest(mine(inputs.weeklyLoads).map((row) => row.newest_day));
  if (card.blocked.length > 0) return newest([load(), ...mine(inputs.loadCoverage).map((row) => row.newest_day)]);
  const readiness = () => newest(mine(inputs.rollup).map((row) => row.readiness_newest_day));
  switch (card.rule) {
    case 'readiness_falling':
      return readiness();
    case 'training_days_dropping':
      return newest(mine(inputs.rollup).map((row) => row.training_newest_day));
    case 'assignments_stalled':
      return newest(mine(inputs.stalled).map((row) => row.newest_due_date ?? row.oldest_due_date));
    case 'transfer_check_failed':
      return newest(mine(inputs.transferFailures)
        .filter((row) => row.metric_kind === card.evidence.metric_kind)
        .map((row) => row.newest_day));
    case 'competition_loss_unresolved':
      return newest(mine(inputs.competitionLosses).map((row) => row.last_entered_day ?? row.most_recent_competition_date));
    case 'load_jumped':
      return load();
    case 'load_up_wellness_down':
      return newest([
        load(),
        ...WELLNESS_TREND_ITEMS.filter((item) => `${item}_recent_avg` in card.evidence)
          .flatMap((item) => mine(inputs.wellnessWindows).map((row) => row[`${item}_newest_day`])),
        'readiness_late_avg' in card.evidence ? readiness() : '',
      ]);
  }
}

/**
 * Cards for load comparisons that are waiting on ratings, each silent only
 * where its own rule would be. With a wellness or readiness decline already on
 * record the card is Rule 7's, which only a recovery gap (open, or completed
 * within the window) silences. Otherwise it is Rule 6's, which an endurance
 * gap silences too.
 */
export function blockedLoadCards(
  inputs: SuggestionInputs,
  today: string,
): (GapSuggestion & { blocked: string[] })[] {
  const first = new Date(`${today}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - (LOAD_SIGNAL_WINDOW_DAYS - 1));
  const windowStart = first.toISOString().slice(0, 10);
  const silenced = (athleteId: string, gapType: string) => {
    const closed = inputs.closedGapDays.get(athleteId)?.get(gapType);
    return Boolean(inputs.openGaps.get(athleteId)?.has(gapType)) || (closed !== undefined && windowStart <= closed);
  };
  const declining = new Set([
    ...readWellnessDeclines(inputs.wellnessWindows).map((decline) => decline.athlete_id),
    ...inputs.rollup.filter(readinessDropped).map((row) => row.athlete_id),
  ]);

  return readLoadWaiting(inputs.weeklyLoads, inputs.loadCoverage).flatMap((reading) => {
    const ruleSeven = declining.has(reading.athlete_id);
    if (silenced(reading.athlete_id, 'recovery')) return [];
    if (!ruleSeven && silenced(reading.athlete_id, 'endurance')) return [];
    return [{
      athlete_id: reading.athlete_id,
      rule: ruleSeven ? 'load_up_wellness_down' as const : 'load_jumped' as const,
      gap_type: ruleSeven ? 'recovery' as const : 'endurance' as const,
      suggested_description: 'Training load cannot be compared with the usual week yet.',
      evidence: {},
      blocked: reading.missing,
    }];
  });
}

async function readWarnings(
  actor: ActorIdentity,
  athleteId: string,
  today: string,
  asOf: Date,
  /** Holds from the instant's own statement; null when they could not be read. */
  boardHolds: Awaited<ReturnType<typeof readBoardInstant>>['holds'],
): Promise<{ warnings: string[]; gated: boolean }> {
  const active: string[] = [];
  const unread: string[] = [];
  const couldNot = (what: string) => unread.push(`${what} could not be read. Do not read this as none.`);
  let holdUnread = boardHolds === null;
  // Either hold read showing one is enough.
  const warnHold = (scope = boardHolds?.get(athleteId)) => {
    if (scope) active.push(`Training hold on file (${scope.replace('_', ' ')}). Warning only.`);
  };
  await Promise.all([
    getTrainingHoldAsOf(actor.organizationId, athleteId, asOf).then(
      (hold) => warnHold(hold?.scope),
      () => {
        warnHold();
        holdUnread = true;
      },
    ),
    findBlockingMedicalRestriction(actor.organizationId, athleteId, today).then(
      (restriction) => {
        if (restriction) {
          active.push('USA Boxing medical restriction on file: sparring entries are not saved. This gap can still be filed.');
        }
      },
      () => couldNot('Medical restriction'),
    ),
    readCapForEntry(actor, athleteId).then((reading) => {
      if (reading.state === 'set') active.push('A coach-set contact cap is in force. Warning only.');
      if (reading.state === 'unknown') couldNot('Contact cap');
    }),
    readAthleteMinorLimits(actor, athleteId, asOf).then(
      (reading) => {
        if (!reading.athlete_is_minor) return;
        const missing = MINOR_LIMIT_TYPES.filter((type) => reading.limits[type] === null).map((type) => LIMIT_WORDS[type]);
        if (missing.length > 0) active.push(`No coach-set limit recorded for ${missing.join(', ')}. Set it on the Sparring and Limits page.`);
      },
      () => couldNot('Coach-set minor limits'),
    ),
  ]);
  if (holdUnread) couldNot('Training hold');
  // The reads finish in any order; sorting keeps the card from shuffling.
  return { warnings: [...active.sort(), ...unread.sort()], gated: active.length > 0 };
}

export async function getSuggestionBoard(
  actor: ActorIdentity,
  athleteIds: readonly string[],
): Promise<BoardSuggestion[]> {
  if (athleteIds.length === 0) return [];
  // One instant for the rule reads, as at confirm, so the board and the
  // re-check judge "overdue" and "this week" by the same gym day.
  const { asOf, holds } = await readBoardInstant(actor.organizationId, athleteIds);
  const today = gymDayIso(asOf) ?? '';
  const inputs = await readSuggestionInputs(actor.organizationId, athleteIds, asOf);
  const confirmable = deriveFromInputs(actor.organizationId, inputs, asOf);
  const cards = [
    ...confirmable.map((s) => ({ ...s, blocked: [] as string[] })),
    ...blockedLoadCards(inputs, today),
  ];
  const gates = new Map<string, ReturnType<typeof readWarnings>>();
  for (const { athlete_id: athleteId } of cards) {
    if (!gates.has(athleteId)) gates.set(athleteId, readWarnings(actor, athleteId, today, asOf, holds));
  }
  return sortBoard(await Promise.all(cards.map(async (card): Promise<BoardSuggestion> => {
    const { warnings, gated } = await gates.get(card.athlete_id)!;
    return { ...card, warnings, tier: gated ? 1 : 3, evidence_day: evidenceDay(card, inputs) };
  })));
}

function sameEvidence(current: Record<string, number | string>, sent: Record<string, unknown> | undefined): boolean {
  const keys = Object.keys(current);
  return sent !== undefined && Object.keys(sent).length === keys.length && keys.every((key) => sent[key] === current[key]);
}

/**
 * The server's re-check at confirm (D7): the rule must still speak for this
 * athlete on the records as they are now. Warnings are not re-checked because
 * they never block.
 *
 * Runs inside the confirm's locked transaction. The athlete's rule evidence is
 * read after the lock, on the transaction's own connection (a second pool
 * connection here can deadlock the pool under many confirms).
 *
 * Accepted residual (App Overwatch ruling, PR #2975 comment 7981357038):
 * The re-check runs after the per-athlete lock, on the transaction's
 * connection, at READ COMMITTED. Each re-check read sees every change
 * committed before that read starts. A change that commits while the re-check
 * is running (about 50 ms measured locally; no maximum is enforced) can be
 * seen by some reads and not others, and a change that commits after the
 * re-check and before the gap is saved is not seen. Effect: a coach can file a
 * suggestion whose evidence changed during that time. Two confirms of
 * suggestions for the same athlete can never file a duplicate gap, because
 * they take the same lock. A hand-filed gap does not take the lock, so a coach
 * hand-filing an equivalent gap at the same moment can still produce two gaps.
 * The re-check is never skipped for a suggestion, and a coach's hand-filed gap
 * is never checked or blocked. A filed gap stays a coach's record that the
 * coach can close.
 */
export async function assertSuggestionStillConfirmable(input: {
  organizationId: string;
  athleteId: string;
  detectedFrom: string;
  gapType: string;
  gapDescription: string;
  detectionData?: Record<string, unknown>;
  /** The instant every time-dependent read below is made as of. */
  asOf?: Date;
}, client: PoolClient): Promise<void> {
  const rule = ruleFromDetectedFrom(input.detectedFrom);
  const inputs = await readOnClient(client, () => readSuggestionInputs(input.organizationId, [input.athleteId], input.asOf));
  const current = deriveFromInputs(input.organizationId, inputs, input.asOf);
  const card = current.find((s) =>
    s.rule === rule
    && s.gap_type === input.gapType
    && (rule !== 'transfer_check_failed' || s.evidence.metric_kind === input.detectionData?.metric_kind));
  if (card) {
    // What gets filed is what the coach sent, so it must be what the records say now.
    if (card.suggested_description === input.gapDescription && sameEvidence(card.evidence, input.detectionData)) return;
    throw new ConflictError(
      'Not filed. The numbers behind this suggestion changed since the page was loaded. Reload the page and check it before confirming.',
      'SUGGESTION_NOT_CURRENT',
    );
  }

  const waiting = rule === 'load_jumped' || rule === 'load_up_wellness_down'
    ? blockedLoadCards(inputs, gymDayIso(input.asOf) ?? '')[0]
    : undefined;
  throw new ConflictError(
    waiting
      ? `Not filed. This suggestion is waiting on data. ${waiting.blocked.join(' ')}`
      : 'Not filed. This suggestion no longer holds on the current records. Reload the page; you can still file a gap by hand.',
    'SUGGESTION_NOT_CURRENT',
  );
}
