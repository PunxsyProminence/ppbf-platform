// Which parts of a drill a workout card opens at which level (lane RH-1).
//
// Pure and client-safe, and read by the server too: the closed card is told
// whether level 3 has anything before any drill is read, and it must be told by
// the same rule the open card uses, or a closed card would offer a level 3 that
// opens empty (OVERWATCH GO on #2798, change 6).

import { isNotWritten } from './drillPresentation';

export interface ScaleLevelLine {
  level: string;
  isStartingPoint: boolean;
}

/**
 * The scale level level 2 opens: the one the coach chose when the drill has a
 * row for it, otherwise the drill's starting point, otherwise none. The same
 * rule DrillDetail opens its expanders by (DrillDetail.tsx, openLevel).
 */
export function levelTwoScale(levels: readonly ScaleLevelLine[], chosen: string | null | undefined): string | null {
  if (chosen && levels.some((level) => level.level === chosen)) return chosen;
  return levels.find((level) => level.isStartingPoint)?.level ?? null;
}

/** Every scale level level 2 does not show: level 3's "all other scale levels". */
export function otherScaleLevels<T extends ScaleLevelLine>(levels: readonly T[], chosen: string | null | undefined): T[] {
  const shown = levelTwoScale(levels, chosen);
  return levels.filter((level) => level.level !== shown);
}

/** Level 3's three written fields: common errors, corrections, what to avoid. */
export function levelThreeTextWritten(fields: { commonErrors: string; corrections: string; bad: string }): boolean {
  return !isNotWritten(fields.commonErrors) || !isNotWritten(fields.corrections) || !isNotWritten(fields.bad);
}

/** Whether level 3 has anything to open: the one rule for the closed and the open card. */
export function hasLevelThree(
  textWritten: boolean,
  levels: readonly ScaleLevelLine[],
  chosen: string | null | undefined,
): boolean {
  return textWritten || otherScaleLevels(levels, chosen).length > 0;
}

/**
 * Level 2's words for a template step written against an older drill version
 * (RH-1 PR b, Overwatch answer 2 on #2807). True to the issue path
 * (workoutTemplates.ts): issuing names the lineage head (namedByLineageHead),
 * except that a head the gym cannot be moved onto -- withdrawn or not ready --
 * falls back to an older version of it the gym runs, when the workout names one
 * (resolveStepsToHead); with none, the WHOLE workout is refused and the step named
 * (issueWorkoutTemplate: any refused drill refuses the issue, nothing written). A head the
 * gym runs is issued as the gym's drill even when its reference was withdrawn,
 * and a head the gym retired refuses the whole workout (planTemplateIssue).
 * workoutTemplateIssue.pg.test.ts pins these words to those branches.
 */
export function olderVersionWords(drillName: string): string {
  return `This step opens ${drillName}, the version it was written against. `
    + 'Issuing gives the newest version when the gym runs it or can adopt it, and the workout is not issued, with this step named, when the gym retired it. '
    + 'If the newest version is withdrawn or not ready, issuing gives an older version of it that the gym runs and this workout names, '
    + 'and the workout is not issued, with this step named, when there is none.';
}
