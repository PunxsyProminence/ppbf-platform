/**
 * What a coach gets for "Show options" (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Show options"; slice 15b; App
 * Overwatch's GO 8299302130 on #3005), and when the list is opened again: the list as stored (improvementDrafts.ts),
 * and beside it what is read now, because a list keeps no name, no stop rule and no limit's words.
 *
 * THE LIMITS COME FIRST, EVERY TIME. They are read again for a new list, for a repeat and for a list opened later. If
 * they would stop the list today, the answer is that stop and what is missing, and no option (point 1 of that GO): a
 * minor's limit may have been cleared since. Otherwise each limit is given as it is now, with the row an acceptance
 * sends back, and the ones set again or ended since the list was made are named; one that could not be read then or now
 * is not, because nobody can tell. Whether to ask for a minor's 7-day number is said as it is now too. What an option
 * passes, and everything else about it, is as it was when the list was made: an acceptance reads it all again.
 *
 * NO OPTION IS PUT BEFORE ANOTHER. The list's own order means nothing, and the answer says so ("unordered").
 *
 * STOP RULES. A drill's own, and which of the gym's rules apply to it at that level: by the drill's contact level, and
 * by the level's (Overwatch 8299864730), the same rule as readUniversalStopRules (drillLibraryV3.ts). Each of the gym's
 * rules is given once. A version the gym no longer holds is said as such, never as a drill with no stop rules.
 *
 * NOT LIMITS. A hold warns and a medical restriction is refused when work is given out; neither takes anything off the
 * list (section 6). One that could not be read is said as that, never as none.
 */
import type { ActorIdentity } from './access';
import { gymDayIso } from '../../lib/gymTime';
import { query } from './db';
import { ForbiddenError, ValidationError } from './errors';
import { type AskedDraft, askImprovementDraft, hidden, type ImprovementDraft, type ImprovementDraftRequest, limitRowsOf, readImprovementDraft } from './improvementDrafts';
import { limitsGate } from './improvementGather';
import { LIMIT_NAMES, type ImprovementLimitsResult, type LimitName, type PastLimit, SCALE_LEVELS, type ScaleLevel, WHERE_LIMIT_IS_SET } from './improvementLimits';
import { type ImprovementLimitsReading, loadImprovementLimits } from './improvementLimitsLoader';
import { onlyThese } from './improvementOutcomes';
import { isGatedContactLevel, medicalRestrictionNote, type MedicalRestrictionNote } from './medicalRestrictions';
import { readStaffHoldWarning, type StaffHoldWarningRead } from './trainingHolds';

/** One limit as it is now. `row` is what an acceptance sends back as the limit the coach was shown. */
export interface LimitNow {
  row: string;
  /** The coach's own number or words, or the contact level's name; null when it is not set or could not be read. */
  value: number | string | null;
  setOn: string | null;
  setByRole: string | null;
  whereSet: string;
}
/** A drill version at the level an option or a workout's step has it. */
export interface DrillOnList {
  lineage: string;
  version: number;
  level: ScaleLevel | null;
  /** null: the gym no longer holds this version. */
  held: null | {
    name: string;
    contactLevel: string;
    /** What this level asks, and its own contact level; null for no level, or one the drill no longer has. */
    atLevel: { asks: string; contactLevel: string } | null;
    stopRules: string[];
    /** Which of `gymStopRules` apply, by id. */
    gymStopRules: string[];
  };
}
export type OptionsAnswer =
  | { kind: 'stopped'; stop: Extract<ImprovementLimitsResult, { kind: 'stopped' }> }
  | {
      kind: 'listed';
      created: boolean;
      draft: ImprovementDraft;
      athleteIsMinor: boolean;
      limits: Record<LimitName, LimitNow>;
      /** Limits whose row is another one than when the list was made. The two sparring caps are one row, so they come together. */
      changed: LimitName[];
      /** A minor's 7-day number, while none is set and an option spars or may. */
      askFor: LimitName[];
      drills: DrillOnList[];
      /** `contactLevels`: the ones it is for, or null for every drill. */
      gymStopRules: Array<{ id: string; text: string; contactLevels: string[] | null }>;
      /** By option key: does any part spar. null when a part's contact level is not known or not picked, and no other part spars. */
      spars: Record<string, boolean | null>;
      hold: StaffHoldWarningRead;
      restriction: MedicalRestrictionNote | null | 'unreadable';
    };

type Listed = { key: string; identity: { kind: 'drill' | 'workout'; lineage: string; version: number; demandLevel: ScaleLevel | null };
  limits: { contactLevel: string | null; pastLimits: PastLimit[] }; workout: { steps: Array<{ drill: { lineage: string; version: number; demandLevel: ScaleLevel | null; levelMarks: unknown[] } | null }> } | null };

/** An option's drills: its own, or those of a workout's steps that name one. */
const partsOf = ({ identity, workout }: Listed): Array<Pick<Listed['identity'], 'lineage' | 'version' | 'demandLevel'>> => (workout ? workout.steps.flatMap((step) => (step.drill ? [step.drill] : [])) : [identity]);

function limitsNow(read: ImprovementLimitsReading): Record<LimitName, LimitNow> {
  const rows = limitRowsOf(read);
  const { minorLimits, contactCap } = read.reading!;
  return Object.fromEntries(LIMIT_NAMES.map((name) => {
    const found = rows[name] === 'not_set' || rows[name] === 'not_read' ? null
      : name === 'highest_allowed_stage' || name === 'max_hard_open_sessions_per_7_days'
        ? contactCap && contactCap !== 'unavailable' ? { ...contactCap, value: contactCap[name] } : null
        : minorLimits !== 'unavailable' && minorLimits.limits[name]
          ? { ...minorLimits.limits[name], value: minorLimits.limits[name].value_number ?? minorLimits.limits[name].value_text } : null;
    return [name, {
      row: rows[name], value: found?.value ?? null, setOn: found ? gymDayIso(found.set_at as string | Date) : null,
      setByRole: found?.set_by_role ?? null, whereSet: WHERE_LIMIT_IS_SET[name],
    }];
  })) as Record<LimitName, LimitNow>;
}

/** Every drill on the list, each once at each level it is there at, with its stop rules as the library has them now. */
async function drillsOnList(org: string, listed: readonly Listed[]): Promise<Pick<Extract<OptionsAnswer, { kind: 'listed' }>, 'drills' | 'gymStopRules'>> {
  const named = new Map(listed.flatMap(partsOf)
    .map(({ lineage, version, demandLevel }) => [JSON.stringify([lineage, version, demandLevel]), { lineage, version, level: demandLevel }]));
  const wanted = [...named.values()];
  const held = await query<{ drill_id: string; lineage_id: string; version: number; name: string; contact_level: string }>(
    `select drill_id, lineage_id, version, name, contact_level from pilot.drill_library
      where organization_id = $1 and (lineage_id, version) in (select * from unnest($2::text[], $3::int[]))`,
    [org, wanted.map((drill) => drill.lineage), wanted.map((drill) => drill.version)],
  );
  const ids = held.map((drill) => drill.drill_id);
  const levels = await query<{ drill_id: string; scale_level: string; contact_level: string; demand_description: string }>(
    'select drill_id, scale_level, contact_level, demand_description from pilot.drill_scale_levels where organization_id = $1 and drill_id = any($2::text[])',
    [org, ids],
  );
  const own = await query<{ drill_id: string; condition_text: string }>(
    'select drill_id, condition_text from pilot.drill_stop_rules where organization_id = $1 and drill_id = any($2::text[]) order by drill_id, ordinal',
    [org, ids],
  );
  const gym = await query<{ universal_rule_id: string; condition_text: string; applies_to_contact_levels: string[] | null }>(
    `select universal_rule_id, condition_text, applies_to_contact_levels from pilot.universal_stop_rules
      where organization_id = $1 and active and superseded_at is null order by ordinal`,
    [org],
  );
  const drills = wanted.map((drill): DrillOnList => {
    const row = held.find((one) => one.lineage_id === drill.lineage && one.version === drill.version);
    if (!row) return { ...drill, held: null };
    const level = levels.find((one) => one.drill_id === row.drill_id && one.scale_level === drill.level);
    const contact = [row.contact_level, ...(level ? [level.contact_level] : [])];
    return {
      ...drill,
      held: {
        name: row.name, contactLevel: row.contact_level,
        atLevel: level ? { asks: level.demand_description, contactLevel: level.contact_level } : null,
        stopRules: own.filter((rule) => rule.drill_id === row.drill_id).map((rule) => rule.condition_text),
        gymStopRules: gym.filter((rule) => rule.applies_to_contact_levels === null || rule.applies_to_contact_levels.some((one) => contact.includes(one)))
          .map((rule) => rule.universal_rule_id),
      },
    };
  });
  return { drills, gymStopRules: gym.map((rule) => ({ id: rule.universal_rule_id, text: rule.condition_text, contactLevels: rule.applies_to_contact_levels })) };
}

const SEVEN_DAYS = 'max_hard_open_sessions_per_7_days';
/**
 * The list keeps one contact level for an option: not known as soon as one part's is not. The parts that are known still
 * count. A step whose drill has levels, with none picked, is in that one level at the drill's highest, for the limits; a
 * medical restriction is not asked about a level nobody picked (design section 6). So what only such a step brings is not known.
 */
function sparsOf(option: Listed, drills: readonly DrillOnList[]): boolean | null {
  const { limits, workout } = option;
  const unpicked = workout?.steps.some((step) => step.drill?.demandLevel === null && step.drill.levelMarks.length > 0) ?? false;
  if (limits.contactLevel !== 'not_known' && !(unpicked && isGatedContactLevel(limits.contactLevel))) return isGatedContactLevel(limits.contactLevel);
  const held = partsOf(option).map((part) => drills.find((one) => one.lineage === part.lineage && one.version === part.version && one.level === part.demandLevel)?.held);
  const past = !unpicked && limits.pastLimits.some((one) => one.limit === 'highest_allowed_stage' && isGatedContactLevel(one.optionLevel));
  return past || held.some((drill) => isGatedContactLevel(drill?.contactLevel) || isGatedContactLevel(drill?.atLevel?.contactLevel)) ? true : null;
}

async function restrictionOf(organizationId: string, athleteId: string): Promise<MedicalRestrictionNote | null | 'unreadable'> {
  try {
    return await medicalRestrictionNote({ organizationId, athleteId });
  } catch (error) {
    console.error({ event: 'improvement-options-restriction-not-read', name: error instanceof Error ? error.name : 'unknown' });
    return 'unreadable';
  }
}

async function answerFor(actor: ActorIdentity, draft: ImprovementDraft, created: boolean): Promise<OptionsAnswer> {
  const { organizationId: org } = actor;
  const read = await loadImprovementLimits(actor, draft.athleteId);
  // Refused since: the limits' own check of this person's seat and athletes.
  if (!read.reading) throw hidden();
  const gate = limitsGate(read);
  if (gate.kind === 'stopped') return { kind: 'stopped', stop: gate };
  const now = limitRowsOf(read);
  const then = draft.limitRows;
  const listed = [...(draft.list.options as Listed[]), ...(draft.list.pastALimit as Listed[])];
  const { drills, gymStopRules } = await drillsOnList(org, listed);
  const spars = Object.fromEntries(listed.map((option) => [option.key, sparsOf(option, drills)]));
  return {
    kind: 'listed', created, draft, athleteIsMinor: gate.athleteIsMinor, limits: limitsNow(read),
    changed: LIMIT_NAMES.filter((name) => now[name] !== then[name] && now[name] !== 'not_read' && then[name] !== 'not_read'),
    askFor: gate.athleteIsMinor && now[SEVEN_DAYS] === 'not_set' && Object.values(spars).some((answer) => answer !== false) ? [SEVEN_DAYS] : [],
    drills, gymStopRules, spars,
    hold: await readStaffHoldWarning(actor.role, org, draft.athleteId),
    restriction: await restrictionOf(org, draft.athleteId),
  };
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= 200 && !value.includes('\u0000');
const hasOnly = (value: unknown, fields: readonly string[]): value is Record<string, unknown> => typeof value === 'object' && value !== null
  && !Array.isArray(value) && Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
/**
 * The request, field by field, before anything is read: the athlete, what to work on, the gap it was asked from or null,
 * and the drill, version and level that something harder is asked for, or null. All of them, and no other.
 */
export function optionsRequestOf(sent: unknown): ImprovementDraftRequest {
  onlyThese(sent, ['athleteId', 'target', 'gapId', 'harderThan', 'requestKey']);
  const { athleteId, target, gapId, harderThan, requestKey } = sent as Record<string, unknown>;
  const invalid = (message: string, code: string) => new ValidationError(message, code);
  if (!isText(athleteId)) throw invalid('Say which athlete.', 'IMPROVEMENT_OPTIONS_ATHLETE');
  if (!(hasOnly(target, ['kind']) && target.kind === 'energy')
    && !(hasOnly(target, ['kind', 'behaviourKey']) && target.kind === 'behaviour' && isText(target.behaviourKey))) {
    throw invalid('Say what to work on: one behaviour, or energy.', 'IMPROVEMENT_OPTIONS_TARGET');
  }
  if (gapId !== null && !isText(gapId)) throw invalid('Say which gap this was asked from, or null.', 'IMPROVEMENT_OPTIONS_GAP');
  if (harderThan !== null && !(hasOnly(harderThan, ['lineage', 'version', 'demandLevel']) && isText(harderThan.lineage)
    && Number.isInteger(harderThan.version) && (harderThan.version as number) >= 1 && (harderThan.version as number) <= 2_147_483_647
    && (SCALE_LEVELS as readonly unknown[]).includes(harderThan.demandLevel))) {
    throw invalid('Say which drill, version and level something harder is asked for, or null.', 'IMPROVEMENT_OPTIONS_HARDER');
  }
  return { athleteId, target, gapId, harderThan, requestKey } as ImprovementDraftRequest;
}

/** Asks for a list for one athlete, or for the one this request key already made. */
export async function askForOptions(actor: ActorIdentity, request: ImprovementDraftRequest): Promise<OptionsAnswer> {
  let asked: AskedDraft;
  try {
    asked = await askImprovementDraft(actor, request);
  } catch (error) {
    // One answer for an athlete this person does not reach and for one who is not there (point 5 of that GO).
    throw error instanceof ForbiddenError && error.code === 'IMPROVEMENT_DRAFT_NOT_PERMITTED' ? hidden() : error;
  }
  return asked.kind === 'stopped' ? asked : answerFor(actor, asked.draft, asked.created);
}

/** One list again, as it was made, with what is beside it read now. */
export async function readOptions(actor: ActorIdentity, draftId: string): Promise<OptionsAnswer> {
  return answerFor(actor, await readImprovementDraft(actor, draftId), false);
}
