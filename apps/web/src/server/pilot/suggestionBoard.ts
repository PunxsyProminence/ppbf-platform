import type { PoolClient } from 'pg';

import { gymDayIso } from '../../lib/gymTime';
import type { ActorIdentity } from './access';
import { readCapForEntry } from './athleteContactCaps';
import { MINOR_LIMIT_TYPES, readAthleteMinorLimits, type MinorLimitType } from './athleteMinorLimits';
import { ConflictError } from './errors';
import { findBlockingMedicalRestriction } from './medicalRestrictions';
import {
  deriveFromInputs,
  getClosedGapDays,
  getOpenGapTypes,
  LOAD_SIGNAL_WINDOW_DAYS,
  readSuggestionInputs,
  ruleFromDetectedFrom,
  type GapSuggestion,
  type SuggestionInputs,
  type SuggestionRule,
} from './progressionSuggestions';
import { getActiveTrainingHold } from './trainingHolds';
import { readLoadWaiting } from './weeklySessionLoad';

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

/** The date of the freshest record a rule read. Rolling-window rules read through today. */
function evidenceDay(suggestion: GapSuggestion, inputs: SuggestionInputs, today: string): string {
  if (suggestion.rule === 'assignments_stalled') {
    const row = inputs.stalled.find((stalled) => stalled.athlete_id === suggestion.athlete_id);
    return row?.newest_due_date ?? row?.oldest_due_date ?? today;
  }
  if (suggestion.rule === 'competition_loss_unresolved') {
    const row = inputs.competitionLosses.find((loss) => loss.athlete_id === suggestion.athlete_id);
    return row?.last_entered_day ?? row?.most_recent_competition_date ?? today;
  }
  return today;
}

/**
 * Cards for load comparisons that are waiting on ratings. Silent wherever Rule
 * 6 would be: an open endurance or recovery gap, one completed within the
 * window, or another endurance or recovery suggestion for the athlete.
 */
export function blockedLoadCards(
  inputs: SuggestionInputs,
  confirmable: readonly GapSuggestion[],
  today: string,
): (GapSuggestion & { blocked: string[] })[] {
  const first = new Date(`${today}T00:00:00Z`);
  first.setUTCDate(first.getUTCDate() - (LOAD_SIGNAL_WINDOW_DAYS - 1));
  const windowStart = first.toISOString().slice(0, 10);
  const silenced = (athleteId: string) =>
    ['endurance', 'recovery'].some((gapType) => {
      const closed = inputs.closedGapDays.get(athleteId)?.get(gapType);
      return inputs.openGaps.get(athleteId)?.has(gapType) || (closed !== undefined && windowStart <= closed);
    })
    || confirmable.some((s) => s.athlete_id === athleteId && (s.gap_type === 'endurance' || s.gap_type === 'recovery'));

  return readLoadWaiting(inputs.weeklyLoads, inputs.loadCoverage)
    .filter((reading) => !silenced(reading.athlete_id))
    .map((reading) => ({
      athlete_id: reading.athlete_id,
      rule: 'load_jumped',
      gap_type: 'endurance',
      suggested_description: 'Training load cannot be compared with the usual week yet.',
      evidence: {},
      blocked: reading.missing,
    }));
}

async function readWarnings(
  actor: ActorIdentity,
  athleteId: string,
  today: string,
): Promise<{ warnings: string[]; gated: boolean }> {
  const active: string[] = [];
  const unread: string[] = [];
  const couldNot = (what: string) => unread.push(`${what} could not be read. Do not read this as none.`);
  await Promise.all([
    getActiveTrainingHold(actor.organizationId, athleteId).then(
      (hold) => {
        if (hold) active.push(`Training hold on file (${hold.scope.replace('_', ' ')}). Warning only.`);
      },
      () => couldNot('Training hold'),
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
    readAthleteMinorLimits(actor, athleteId).then(
      (reading) => {
        if (!reading.athlete_is_minor) return;
        const missing = MINOR_LIMIT_TYPES.filter((type) => reading.limits[type] === null).map((type) => LIMIT_WORDS[type]);
        if (missing.length > 0) active.push(`No coach-set limit recorded for ${missing.join(', ')}. Set it on the Sparring and Limits page.`);
      },
      () => couldNot('Coach-set minor limits'),
    ),
  ]);
  // The reads finish in any order; sorting keeps the card from shuffling.
  return { warnings: [...active.sort(), ...unread.sort()], gated: active.length > 0 };
}

export async function getSuggestionBoard(
  actor: ActorIdentity,
  athleteIds: readonly string[],
): Promise<BoardSuggestion[]> {
  if (athleteIds.length === 0) return [];
  const today = gymDayIso() ?? '';
  const inputs = await readSuggestionInputs(actor.organizationId, athleteIds);
  const confirmable = deriveFromInputs(actor.organizationId, inputs);
  const cards = [
    ...confirmable.map((s) => ({ ...s, blocked: [] as string[] })),
    ...blockedLoadCards(inputs, confirmable, today),
  ];
  const gates = new Map<string, ReturnType<typeof readWarnings>>();
  for (const { athlete_id: athleteId } of cards) {
    if (!gates.has(athleteId)) gates.set(athleteId, readWarnings(actor, athleteId, today));
  }
  return sortBoard(await Promise.all(cards.map(async (card): Promise<BoardSuggestion> => {
    const { warnings, gated } = await gates.get(card.athlete_id)!;
    return { ...card, warnings, tier: gated ? 1 : 3, evidence_day: evidenceDay(card, inputs, today) };
  })));
}

/**
 * The server's re-check at confirm (D7): the rule must still speak for this
 * athlete on the records as they are now. Warnings are not re-checked because
 * they never block.
 *
 * Runs inside the confirm's locked transaction and must use only `client`: a
 * second pool connection here can deadlock the pool under many confirms. So
 * the rule inputs are read before the transaction, and only what another
 * confirm can change (open gap types, closed gap days) is read again.
 */
export async function assertSuggestionStillConfirmable(input: {
  organizationId: string;
  athleteId: string;
  detectedFrom: string;
  gapType: string;
  detectionData?: Record<string, unknown>;
  inputs: SuggestionInputs;
}, client: PoolClient): Promise<void> {
  const rule = ruleFromDetectedFrom(input.detectedFrom);
  const inputs: SuggestionInputs = {
    ...input.inputs,
    openGaps: await getOpenGapTypes(input.organizationId, [input.athleteId], client),
    closedGapDays: await getClosedGapDays(input.organizationId, [input.athleteId], client),
  };
  const current = deriveFromInputs(input.organizationId, inputs);
  const holds = current.some((s) =>
    s.rule === rule
    && s.gap_type === input.gapType
    && (rule !== 'transfer_check_failed' || s.evidence.metric_kind === input.detectionData?.metric_kind));
  if (holds) return;

  const waiting = rule === 'load_jumped' || rule === 'load_up_wellness_down'
    ? blockedLoadCards(inputs, current, gymDayIso() ?? '')[0]
    : undefined;
  throw new ConflictError(
    waiting
      ? `Not filed. This suggestion is waiting on data. ${waiting.blocked.join(' ')}`
      : 'Not filed. This suggestion no longer holds on the current records. Reload the page; you can still file a gap by hand.',
    'SUGGESTION_NOT_CURRENT',
  );
}
