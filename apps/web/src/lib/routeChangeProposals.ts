import { gymDayIso } from './gymTime';

// Adaptive route changes (CAP-C-006, lane ROUTE-1, docs/current/ROUTE1_PLAN.md;
// OVERWATCH: GO on #2484, Q1 = A): proposals to change an ACTIVE development
// block, each with the evidence it read, for a coach to apply through the
// existing edit path or dismiss. Like progressionSuggestions.ts: computed in the
// coach's browser, never stored, no AI. Every rule is a date comparison (module
// 036 allows "a plain count/date comparison against real recorded rows"), and a
// target is read as a date only while 'planned' (module 036 OQ2 (a)).

export type RouteChangeRule = 'extend_to_target' | 'shorten_to_target' | 'add_objective_for_gap';

export interface ProposalBlock {
  block_id: string;
  starts_on: string;
  ends_on: string;
  status: 'draft' | 'active' | 'completed' | 'cancelled';
  target: { kind: string; name: string; date: string; status: 'planned' | 'completed' | 'cancelled' } | null;
}

export interface ProposalObjective { block_id: string; created_at: string }

/** A gap as GET /api/pilot/progression/gaps returns it to staff (no detection fields). */
export interface ProposalGap {
  gap_id: string;
  gap_type: string;
  gap_description: string;
  severity: string;
  status: string;
  created_at: string;
}

export type RouteChange =
  | { kind: 'set_ends_on'; from: string; to: string }
  | { kind: 'add_objective'; gap_id: string; objective_text: string };

export interface RouteChangeProposal {
  /** Stable for one block and one piece of evidence; the Dismiss key. */
  key: string;
  block_id: string;
  rule: RouteChangeRule;
  change: RouteChange;
  evidence: Record<string, string>;
}

/** The gap statuses the gap engine itself treats as open (progressionSuggestions.ts getOpenGapTypes);
    the others are 'completed' and 'deferred' (infra/azure/pilot_slice_postgres_progression_migration.sql:48). */
export const OPEN_GAP_STATUSES: readonly string[] = ['identified', 'assigned', 'in_progress'];

/* Rules 6 and 7 (progressionSuggestions.ts) file 'endurance' and 'recovery'
   gaps whose coach text carries the load ratio, kept from under-18s
   (OD-2026-11-17-004). Staff reads carry no detected_from, so for both types the
   objective text starts blank and the coach writes it. */
export const BLANK_TEXT_GAP_TYPES: readonly string[] = ['endurance', 'recovery'];

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const instant = (value: string) => Date.parse(value);

export function deriveRouteChangeProposals(
  blocks: readonly ProposalBlock[],
  objectivesByBlock: Readonly<Record<string, readonly ProposalObjective[]>>,
  openGaps: readonly ProposalGap[],
): RouteChangeProposal[] {
  const proposals: RouteChangeProposal[] = [];

  for (const block of blocks) {
    if (block.status !== 'active') continue;
    if (!ISO_DAY.test(block.starts_on) || !ISO_DAY.test(block.ends_on)) continue;

    // RC-1 and RC-2: the block and the event it names disagree about when it
    // ends. ISO days of equal length compare correctly as strings.
    const target = block.target;
    if (target && target.status === 'planned' && ISO_DAY.test(target.date)) {
      const evidence = {
        target_kind: target.kind,
        target_name: target.name,
        target_date: target.date,
        target_status: target.status,
        block_starts_on: block.starts_on,
        block_ends_on: block.ends_on,
      };
      const rule: RouteChangeRule | null = target.date > block.ends_on
        ? 'extend_to_target'
        : target.date >= block.starts_on && target.date < block.ends_on ? 'shorten_to_target' : null;
      if (rule) {
        proposals.push({
          key: `${block.block_id}:${rule}:${target.date}`,
          block_id: block.block_id,
          rule,
          change: { kind: 'set_ends_on', from: block.ends_on, to: target.date },
          evidence,
        });
      }
    }

    // RC-3: a confirmed gap recorded during this block, and the coach has not
    // written any objective on the block since it was recorded (Q1 = A). Needs
    // the block's objectives: without them it cannot tell, so it stays silent.
    const objectives = objectivesByBlock[block.block_id];
    if (!objectives) continue;
    // An unreadable objective time is treated as written now: unsure means
    // quiet, never a duplicate prompt.
    if (objectives.some((objective) => Number.isNaN(instant(objective.created_at)))) continue;
    const latestObjective = objectives.reduce(
      (latest, objective) => Math.max(latest, instant(objective.created_at)),
      Number.NEGATIVE_INFINITY,
    );
    for (const gap of openGaps) {
      if (!OPEN_GAP_STATUSES.includes(gap.status)) continue;
      const recordedOn = gymDayIso(gap.created_at);
      const recordedAt = instant(gap.created_at);
      if (!recordedOn || Number.isNaN(recordedAt)) continue;
      if (recordedOn < block.starts_on) continue;
      // An objective written at or after the gap means the route has been
      // touched since this evidence arrived.
      if (latestObjective >= recordedAt) continue;

      proposals.push({
        key: `${block.block_id}:add_objective_for_gap:${gap.gap_id}`,
        block_id: block.block_id,
        rule: 'add_objective_for_gap',
        change: {
          kind: 'add_objective',
          gap_id: gap.gap_id,
          objective_text: BLANK_TEXT_GAP_TYPES.includes(gap.gap_type) ? '' : gap.gap_description,
        },
        evidence: {
          gap_type: gap.gap_type,
          severity: gap.severity,
          gap_description: gap.gap_description,
          recorded_on: recordedOn,
          block_starts_on: block.starts_on,
        },
      });
    }
  }

  return proposals;
}
