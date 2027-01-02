/**
 * The words of "Show options" (docs/current/SHADOW_IMPROVE_DESIGN.md 5, 6 and 7.2; slice 15c-1): the answer of
 * /api/pilot/shadow/options as the plain sentences the card draws. Staff only.
 *
 * ONE PASS READS AND WORDS IT. Every field is read by a reader that throws on a value it does not know, so an answer with a
 * new code, a missing field or another shape comes back as null, and the card says it could not read it. Nothing is drawn
 * half-read. Each list of words is typed by the server's own codes, so a code added there does not compile until it has
 * words here. Types only: no screen imports the modules behind the list.
 *
 * WHAT NO SENTENCE SAYS. That one option is better than another, an order, or a change that work made; that a drill is
 * hidden as if it had no current version, or the other way round; and "none" for what could not be read.
 */
import { LIMIT_LABELS } from '@/components/MinorLimitsPanel';
import { humanizeContactLevel, scaleLevelName } from '@/src/lib/drillPresentation';
import { formatGymDateTime, formatGymDay } from '@/src/lib/gymTime';
import { AI_DRAFT_MARK, DRAFT_NOT_CHECKED } from '@/src/lib/sessionScriptWords';
import type { ContactStage } from '@/src/server/pilot/athleteContactCaps';
import type { Delivery, EarlierStanding, GatherNote, GatherReason, GymStanding, Mark } from '@/src/server/pilot/improvementGather';
import type { ImprovementLimitsResult, LimitName, NotOrderedReason, PastLimit, ScaleLevel } from '@/src/server/pilot/improvementLimits';

/** GATHER_WORDS (improvementGather.ts), the design's own; the test holds the two the same. */
export const COPIED_WORDS = {
  harder_link: 'the current drill is recorded as an easier option for this one',
  not_in_gym_drills_yet: "not in the gym's drills yet",
  not_tried_yet: 'Not tried yet',
  past_a_limit: 'Past a limit a coach set',
};

type Row = Record<string, unknown>;
const unknown = (): never => { throw new Error('unknown_options_answer'); };
const row = (value: unknown): Row => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Row : unknown());
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(row) : unknown());
const text = (value: unknown): string => (typeof value === 'string' && value.trim() !== '' ? value : unknown());
/** A text the database lets be blank: said only when something is written. */
const written = (value: unknown, before = ''): string => (typeof value !== 'string' ? unknown() : value.trim() === '' ? '' : `${before}${value.trim()}`);
const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : unknown());
const whole = (value: unknown): number => (Number.isInteger(value) ? number(value) : unknown());
const yesOrNo = (value: unknown): boolean => (typeof value === 'boolean' ? value : unknown());
const wordOf = <T,>(words: Readonly<Record<string, T>>, code: unknown): T => (typeof code === 'string' && Object.hasOwn(words, code) ? words[code] : unknown());
/** A text someone typed, with a full stop if it has no end of its own. */
const ended = (words: string) => (/[.!?]$/.test(words.trim()) ? words.trim() : `${words.trim()}.`);
const sentence = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;

/** The same readers, for the words of what was chosen (gapOpenChoicesWords.ts). */
export { ended, row, rows, text, unknown, whole, wordOf, yesOrNo };

type NameOf = (lineage: unknown) => string;
/** Words for each code: a sentence, or one made from the row the code came in. */
type Words<Code extends string> = Readonly<Record<Code, string | ((from: Row, nameOf: NameOf) => string)>>;
const say = (words: Words<string>, code: unknown, from: Row, nameOf: NameOf): string => {
  const found = wordOf(words, code);
  return typeof found === 'string' ? found : found(from, nameOf);
};

const LEVELS: Readonly<Record<ScaleLevel, string>> = { A: scaleLevelName('A'), B: scaleLevelName('B'), C: scaleLevelName('C') };
export const levelOf = (value: unknown) => (value === null ? null : wordOf(LEVELS, value));
const CONTACT: Readonly<Record<ContactStage, string>> = {
  none: humanizeContactLevel('none'), light_technical: humanizeContactLevel('light_technical'), conditioned: humanizeContactLevel('conditioned'),
  controlled_sparring: humanizeContactLevel('controlled_sparring'), open_sparring: humanizeContactLevel('open_sparring'),
};
const MARKS: Readonly<Record<Mark, string>> = { draft: AI_DRAFT_MARK, not_checked: DRAFT_NOT_CHECKED, not_draft: '' };
export const HOLDS: Readonly<Record<string, string>> = { all_training: 'all training', contact_only: 'contact work', conditioning_only: 'conditioning' };
const SEVEN_DAYS = 'hard or open sessions in any 7 days';
/** Each limit's name and its value as the coach set it. */
const LIMITS: Readonly<Record<LimitName, { name: string; value: (set: unknown) => string }>> = {
  heat_exposure_minutes_per_session: { name: LIMIT_LABELS.heat_exposure_minutes_per_session, value: (set) => String(number(set)) },
  weight_cut_max_percent_body_weight: { name: LIMIT_LABELS.weight_cut_max_percent_body_weight, value: (set) => String(number(set)) },
  supervision: { name: LIMIT_LABELS.supervision, value: text },
  highest_allowed_stage: { name: 'Highest stage', value: (set) => wordOf(CONTACT, set) },
  max_hard_open_sessions_per_7_days: { name: 'Hard or open sessions in any 7 days', value: (set) => `at most ${whole(set)}` },
};
const limitName = (limit: unknown) => wordOf(LIMITS, limit).name;
export const limitOf = (limit: unknown): LimitName => { limitName(limit); return limit as LimitName; };

const DELIVERY: Readonly<Record<Delivery, string>> = { delivered: 'delivered', planned: 'planned', not_delivered: 'not delivered', unknown: 'not known whether delivered' };
const counts = (from: Row) => Object.keys(DELIVERY).filter((each) => whole(from[each]) > 0).map((each) => `${from[each]} ${wordOf(DELIVERY, each)}`).join(', ');

const REASONS: Words<GatherReason['via']> = {
  skill_code: (from) => {
    const mark = wordOf(MARKS, from.mark);
    return `${wordOf({ primary: 'Its skill matches', secondary: 'One of its other skills matches' }, from.code)} what you are working on.${mark ? ` That skill: ${mark}.` : ''}`;
  },
  easier_link: (from, nameOf) => `Recorded as an easier option for ${nameOf(from.easierFor)}.`,
  harder_link: sentence(COPIED_WORDS.harder_link),
  next_demand_level: 'The current drill at the next level up.',
  workout_step: (from, nameOf) => `One of its steps is ${nameOf(from.drillLineage)}.`,
  earlier_work: 'It is in this athlete’s earlier work on this.',
  newer_version: 'The newer version of one that is in earlier work, or that is the current drill.',
};
const NOT_KNOWN: Words<Extract<EarlierStanding, { state: 'not_known' }>['why']> = {
  not_read_yet: 'Earlier work was not read.',
  cannot_be_identified: 'Which work was done for this cannot be identified.',
  some_work_names_no_option: 'Some earlier work does not say what was used.',
  some_work_names_no_level: 'Some earlier work with it does not say the level.',
  done_in_a_workout: 'It was a step of a workout that is in earlier work.',
  done_at_a_level_no_longer_held: (from) => `Earlier work with it was at a level it no longer has: ${counts(from) || unknown()}.`,
  some_work_names_a_workout_no_longer_held: 'Some earlier work was a workout your gym no longer has, and this may have been in it.',
  some_work_has_a_step_in_words: 'Some earlier work was a workout with a step that names no drill from the library, which may have been this.',
};
const GYM: Words<GymStanding> = {
  runs_this_version: 'Your gym runs it.',
  runs_another_version: (from) => `Your gym runs version ${whole(from.gymVersion)} of it, not this one.`,
  retired_by_gym: 'Your gym has retired it.',
  not_in_gym_drills_yet: sentence(COPIED_WORDS.not_in_gym_drills_yet),
  cannot_be_picked: (from) => `Your gym does not run it, and it cannot be brought in${from.hidden === false ? ', because it is not the current version' : ''}.`,
};
/** What stops it from being given out as things stand, by the words of improvementIssue.ts and workoutTemplates.ts. */
const INCOMPLETE = 'is refused if that drill is not complete, for example with no stop rules or without all three levels';
function stopsGivingOut(facts: Row, name: string | null): string[] {
  const it = name ?? 'it';
  const inWorkout = name !== null;
  const gym: Record<GymStanding, string> = {
    runs_this_version: '',
    // A workout brings in a drill that is new to the gym, and brings one up to a newer version, when it is ready to adopt
    // (drillAdoptionReadiness.ts). A single drill does neither.
    not_in_gym_drills_yet: inWorkout ? `Your gym does not run ${it} yet. Giving this out brings it in, and ${INCOMPLETE}.` : 'Your gym does not run it yet. Adopt it in the Drill Library before you give it out.',
    runs_another_version: inWorkout && whole(facts.gymVersion ?? 0) < whole(facts.version) ? `Your gym runs an older version of ${it}. Giving this out brings in the version in this workout, and ${INCOMPLETE}.`
      : inWorkout ? `Your gym runs a newer version of ${it} than this workout has, so this cannot be given out from here.`
        : 'Your gym does not run this version of it, and only a version it runs can be given out.',
    retired_by_gym: `Your gym has retired ${it}. It has to be brought back in the Drill Library before you give this out.`,
    // A hidden one is brought in like any other: today's writer does not ask about it.
    cannot_be_picked: inWorkout && facts.hidden !== false ? `Your gym does not run ${it}. Giving this out tries to bring it in. It is refused if this is not the current version, or is not complete, for example with no stop rules or without all three levels.` : `Your gym does not run ${it} and cannot bring it in, so this cannot be given out.`,
  };
  return [wordOf(gym, facts.gym), yesOrNo(facts.needsCue) && facts.gym !== 'retired_by_gym' ? `${inWorkout ? name : 'It'} has no coaching cue. It needs one before you give this out.` : ''].filter(Boolean);
}
const PAST: Words<PastLimit['limit']> = {
  highest_allowed_stage: (from) => `The highest stage set is “${wordOf(CONTACT, from.highestAllowedStage)}”. This is ${from.atLeast ? 'at least ' : ''}“${wordOf(CONTACT, from.optionLevel)}”.`,
  max_hard_open_sessions_per_7_days: (from) => `The limit is at most ${whole(from.most)} ${SEVEN_DAYS}. With this, there would be more.`,
  heat_exposure_minutes_per_session: `A coach said it does not fit “${LIMIT_LABELS.heat_exposure_minutes_per_session}”.`,
  supervision: `A coach said it does not fit “${LIMIT_LABELS.supervision}”.`,
};
const NOT_CHECKED: Words<NotOrderedReason['reason']> = {
  limit_not_read: (from) => `Not checked against “${limitName(from.limit)}”: that limit could not be read.`,
  no_7_day_number: `Not checked against ${SEVEN_DAYS}: no number is set for this athlete.`,
  hard_open_days_not_counted: `Not checked against ${SEVEN_DAYS}: this athlete’s hard and open days could not be counted.`,
  // The parts that are known were compared, so a limit it passes can stand beside either of these.
  contact_level_not_known: 'Not fully checked against the contact limits: a contact level in it is not known.',
  free_text_item: 'Not fully checked against the contact limits: a step names no drill from the library.',
};
const records = (from: Row) => (whole(from.count) === 1 ? '1 earlier record' : `${whole(from.count)} earlier records`);
const NOTES: Words<GatherNote['note']> = {
  energy_has_no_skill_code: 'Energy has no skill to match, so only what is in this athlete’s earlier work on it is listed.',
  uncoded_drills: (from) => `Drills in the library with no skill set, so they could not be matched: ${whole(from.count)}.`,
  linked_drill_has_no_current_version: 'One or more drills linked as an easier or harder option have no current version, so they were not brought in.',
  linked_drill_hidden: 'One or more drills linked as an easier or harder option are hidden in the Drill Library, so they were not brought in.',
  no_demand_level_above: (from) => `There is no level above ${wordOf(LEVELS, from.demandLevel)}.`,
  next_demand_level_not_on_drill: (from) => `The drill you picked, version ${whole(from.version)}, has no level ${wordOf(LEVELS, from.demandLevel)}.`,
  next_demand_level_hidden: (from) => `The next level up, ${wordOf(LEVELS, from.demandLevel)}, was not added as something harder: the drill you picked is hidden in the Drill Library.`,
  earlier_work_not_read_yet: 'This athlete’s earlier work was not read.',
  earlier_work_cannot_be_identified: 'Which work was done for this cannot be identified.',
  earlier_work_names_no_option: (from) => `${records(from)} on this: what was used is not recorded.`,
  earlier_work_no_current_version: (from) => `${records(from)} on this: of a drill or workout with no current version, so not listed for it.`,
  earlier_work_hidden_drill: (from) => `${records(from)} on this: of a drill that is hidden in the Drill Library and that your gym does not run, so not listed for it.`,
  earlier_work_planned_or_not_delivered: (from) => `${records(from)} on this: planned, or not delivered.`,
  earlier_work_option_no_longer_held: (from) => `${records(from)} on this: of a version or level your gym no longer has.`,
  earlier_work_step_in_words: (from) => `${records(from)} on this: of a workout with a step that names no drill from the library, which may have been any drill.`,
  newer_version_level_not_on_drill: (from, nameOf) => `Version ${whole(from.version)} of ${nameOf(from.lineage)} has no ${from.demandLevel === null ? 'form without a level' : `level ${wordOf(LEVELS, from.demandLevel)}`}, so nothing newer is listed for that.`,
  harder_option_not_used_for_energy: 'The drill you picked for something harder was not used: energy has none.',
};
const STOPPED: Readonly<Record<Extract<ImprovementLimitsResult, { kind: 'stopped' }>['reason'], string>> = {
  limits_not_set: 'No options yet. A limit is not set for this athlete, who is under 18.',
  limits_unavailable: 'No options now. A limit could not be read.',
};

export interface Line { text: string; href?: string }
/** A drill, or a workout's step: its stop rules are never folded away. */
export interface Part { title: string; lines: string[]; stopRules: string[] }
/** What a coach reads and answers before choosing an option (GapOptionChoice.tsx). */
export interface Choosing {
  option: { kind: 'drill' | 'workout'; lineage: string; version: number; demandLevel: ScaleLevel | null };
  /** The limits it goes over, as the list has them. */
  past: PastInWords[];
  /** It spars or may, and there was no 7-day number. */
  noSevenDayNumber: boolean;
  /** What the list knows that stops it from being given out as things stand. It stops no choice. */
  stops: string[];
  /** It is not on the list, so nothing was compared with the athlete's limits before the save. */
  notCompared?: true;
}
export interface PastInWords { limit: LimitName; words: string }
/** `choosing` is a sentence where an acceptance would be refused: why this one cannot be chosen here. */
export interface DrawnOption { key: string; title: string; lines: string[]; stopRules: string[] | null; steps: Part[]; choosing: Choosing | string }
export type DrawnAnswer =
  | { kind: 'stopped'; readBy: string; line: string; notRead: boolean; limits: Line[] }
  | {
      /** Whose sign-in read it: a choice is saved as theirs, or not at all. */
      readBy: string;
      draftId: string; athleteIsMinor: boolean;
      /** Each limit as it is now: the row an acceptance sends back, and its words. */
      limitsNow: Record<LimitName, Line & { row: string }>;
      /** Set again or ended since the list was made, so what the list says an option goes over is about another one. */
      changed: LimitName[];
      kind: 'listed'; athleteId: string; made: string; warnings: string[]; limits: Line[]; notes: Line[];
      options: DrawnOption[]; pastALimit: DrawnOption[];
      /** The drills on it with a level, for "something harder": what is sent, and its words. */
      drillsAtALevel: Array<{ sent: string; words: string }>;
      /** For a drill that is not on it (pickedDrillInWords). */
      restriction: Restriction; gymRules: Array<{ text: string; contactLevels: string[] | null }>;
    };
export type Listed = Extract<DrawnAnswer, { kind: 'listed' }>;

const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(text) : unknown());
const page = (value: unknown) => (text(value).startsWith('/coach/') ? value as string : unknown());

type Restriction = 'in_force' | 'unreadable' | null;
/** Said on each option that spars, or may: this, and not a limit, is why it will not be given out. A level nobody picked is no reason (design section 6). */
function restrictionLine(restriction: Restriction, spars: unknown, levelNotSet = false): string {
  if (spars !== null && !yesOrNo(spars)) return '';
  if (restriction === null) return '';
  if (spars === null && levelNotSet) return 'It may spar: a drill in it has a level that spars, and this workout sets no level for it.';
  const until = restriction === 'in_force' ? 'while the medical restriction is in force' : 'until the medical restrictions can be read';
  return spars ? `It spars, so it will not be given out ${until}.` : `Whether it spars is not known. If it does, it will not be given out ${until}.`;
}

/** What is true of one drill version: hidden, how the gym stands to it, its cue, its level's text, its authorization. */
function factLines(facts: Row, inWorkout = false): string[] {
  const marks = rows(facts.levelMarks).map((each) => {
    const mark = wordOf(MARKS, each.mark) || (each.authoringState === null || text(each.authoringState) === 'authored' ? '' : AI_DRAFT_MARK);
    return mark && `The text of ${wordOf(LEVELS, each.level)}: ${mark}.`;
  });
  return [
    facts.hidden === undefined ? 'This list does not say whether it is hidden in the Drill Library.' : yesOrNo(facts.hidden) ? 'It is hidden in the Drill Library.' : '',
    // A workout brings in a hidden drill too: today's writer does not ask about it.
    inWorkout && facts.gym === 'cannot_be_picked' && facts.hidden !== false ? 'Your gym does not run it.' : say(GYM, facts.gym, facts, unknown),
    // Of one the gym retired, the list knows the library's cues and not the gym's own, which are the ones that count.
    yesOrNo(facts.needsCue) && facts.gym !== 'retired_by_gym' ? 'It has no coaching cue. It needs one before it can be used.' : '',
    ...marks,
    yesOrNo(facts.requiresCoachAuthorization) ? 'Coach authorization required.' : '',
  ];
}

function earlierLine(earlier: Row): string {
  if (earlier.state === 'not_tried_yet') return `${COPIED_WORDS.not_tried_yet}.`;
  if (earlier.state === 'recorded') return `Earlier work with it: ${counts(earlier) || unknown()}.`;
  if (earlier.state !== 'not_known') return unknown();
  const why = say(NOT_KNOWN, earlier.why, earlier, unknown);
  // Done, and at which of its levels today nobody can say.
  if (earlier.why === 'done_at_a_level_no_longer_held') return why;
  const own = 'delivered' in earlier ? counts(earlier) : '';
  return `Whether it was done before is not known. ${why}${own && ` Recorded for it by itself: ${own}.`}`;
}

/** The whole answer in words, or null for one this screen does not know: it is then never drawn. */
export function optionsInWords(body: Row, readAt: Date): DrawnAnswer | null {
  try {
    return body.listed === false ? stoppedInWords(body) : yesOrNo(body.listed) ? listInWords(body, readAt) : unknown();
  } catch {
    return null;
  }
}

function stoppedInWords(body: Row): DrawnAnswer {
  const lines = (value: unknown, state: string) => rows(value).map((each): Line => ({ text: `${limitName(each.limit)}: ${state}.`, href: page(each.whereSet) }));
  const limits = [...lines(body.missing, 'not set'), ...lines(body.unreadable, 'could not be read')];
  return { kind: 'stopped', readBy: text(body.read_by_account_id), line: wordOf(STOPPED, body.reason), notRead: body.reason === 'limits_unavailable', limits: limits.length > 0 ? limits : unknown() };
}

function listInWords(body: Row, readAt: Date): DrawnAnswer {
  if (body.ordering !== 'unordered') unknown();
  const drills = rows(body.drills).map((drill) => ({ drill, held: drill.held === null ? null : row(drill.held) }));
  const gymRules = new Map(rows(body.gymStopRules).map((rule) => [text(rule.id), text(rule.text)]));
  const heldAt = (from: Row) => (drills.find(({ drill }) => drill.lineage === from.lineage && drill.version === from.version && drill.level === from.demandLevel) ?? unknown()).held;
  // By the newest version on the list: a drill can be renamed between two. The one picked for something harder need not be on it.
  const picked = body.harderThan === null ? null : text(row(body.harderThan).lineage);
  const nameOf: NameOf = (lineage) => text(drills.filter(({ drill, held }) => drill.lineage === text(lineage) && held !== null)
    .sort((x, y) => whole(y.drill.version) - whole(x.drill.version))[0]?.held?.name ?? (lineage === picked ? 'the drill you picked' : 'another drill'));
  const stopRules = (held: Row | null): string[] => {
    if (held === null) return ['Not known: your gym no longer has this version.'];
    const own = (Array.isArray(held.stopRules) ? held.stopRules : unknown()).map((rule) => written(rule)).filter(Boolean);
    return [...(own.length > 0 ? own : ['None written for this drill.']), ...(Array.isArray(held.gymStopRules) ? held.gymStopRules : unknown()).map((id) => gymRules.get(text(id)) ?? unknown())];
  };
  const asks = (held: Row | null) => (held && held.atLevel !== null ? written(row(held.atLevel).asks, 'At this level: ') : '');

  const restriction: Restriction = body.restriction === null ? null : body.restriction === 'unreadable' ? 'unreadable' : row(body.restriction) && 'in_force';
  const hold = body.hold === null || body.hold === 'unreadable' ? body.hold : row(body.hold);

  const stepInWords = (step: Row): Part => {
    const title = `Step ${whole(step.ordinal)}: `;
    if (step.drill === null) return { title: `${title}no library drill named`, lines: ['The app cannot check it. Open the workout to read it.'], stopRules: ['Not known: this step names no drill.'] };
    const drill = row(step.drill);
    const held = heldAt(drill);
    // One the contact scale does not have is not known, as the limits' check takes it.
    const contact = held && [held.contactLevel, ...(held.atLevel === null ? [] : [row(held.atLevel).contactLevel])].map((each) => (Object.hasOwn(CONTACT, text(each)) ? wordOf(CONTACT, each) : 'not known'));
    // The drill has levels, and this workout picks none of them.
    const unset = drill.demandLevel === null && rows(drill.levelMarks).length > 0;
    return {
      title: `${title}${held ? text(held.name) : 'a drill your gym no longer has'}, version ${whole(drill.version)}, ${levelOf(drill.demandLevel) ?? (unset ? 'level not set in this workout' : 'no level')}`,
      lines: [`Contact${unset ? ' of the drill itself' : ''}: ${contact ? [...new Set(contact)].join('; at this level, ') : 'not known'}.${unset ? ' A level can have more contact, and more stop rules.' : ''}`, asks(held), ...factLines(drill, true)].filter(Boolean),
      stopRules: stopRules(held),
    };
  };
  const all = [...rows(body.options), ...rows(body.pastALimit)];
  /** Two versions under one name, at one level: each then says which it is. */
  const sameName = (option: Row) => all.some((each) => each.name === option.name && row(each.identity).demandLevel === row(option.identity).demandLevel && row(each.identity).version !== row(option.identity).version);
  const optionInWords = (option: Row, past: boolean): DrawnOption => {
    const identity = row(option.identity);
    const limits = row(option.limits);
    const kind = wordOf({ drill: 'Drill', workout: 'Workout' }, identity.kind);
    const drill = identity.kind === 'drill' ? row(option.drill) : null;
    const workout = drill ? null : row(option.workout);
    const held = drill && heldAt(identity);
    const level = levelOf(identity.demandLevel);
    const reasons = rows(option.reasons);
    const passed = rows(limits.pastLimits);
    // An option in the wrong one of the two lists is not an answer the route gives.
    if (reasons.length === 0 || (passed.length > 0) !== past) unknown();
    // A step's name is the one it has in this workout.
    const named: NameOf = (lineage) => {
      const step = workout && rows(workout.steps).map((each) => each.drill as Row | null).find((each) => each?.lineage === lineage);
      return text((step && heldAt(step)?.name) ?? nameOf(lineage));
    };
    const current = option.currentVersion === null ? null : whole(option.currentVersion);
    const pastInWords = passed.map((each): PastInWords => ({ limit: limitOf(each.limit), words: say(PAST, each.limit, { ...each, atLeast: limits.contactLevel === 'not_known' }, unknown) }));
    // Known for every part, and still not whether it spars: only a level the workout does not set can do that.
    const notGivenOut = restrictionLine(restriction, option.spars, limits.contactLevel !== 'not_known');
    // As acceptImprovementOption refuses them.
    const cannot = option.name === null ? 'Your gym no longer has it, so it cannot be chosen.'
      : drill && identity.demandLevel === null ? 'It has no level, so it cannot be chosen from this list.'
        : drill && held?.atLevel === null ? 'It no longer has this level, so it cannot be chosen.'
          : limits.contactLevel === 'not_known' ? 'The contact level of some of it is not known, so it cannot be chosen from this list.' : '';
    return {
      choosing: cannot || {
        option: { kind: drill ? 'drill' : 'workout', lineage: text(identity.lineage), version: whole(identity.version), demandLevel: identity.demandLevel as ScaleLevel | null },
        past: pastInWords,
        noSevenDayNumber: rows(limits.notOrdered).some((each) => each.reason === 'no_7_day_number'),
        stops: [
          ...(workout && current !== identity.version ? ['This is not the version in use, and only that one can be given out.'] : []),
          ...(drill ? stopsGivingOut(drill, null) : rows(workout!.steps).flatMap((step) => (step.drill === null ? [] : stopsGivingOut(row(step.drill), text(heldAt(row(step.drill))?.name ?? 'one of its drills'))))),
          // A level nobody set does not stop it, so it is said on the option and not here.
          option.spars === true ? notGivenOut : '',
        ].filter((words, index, every) => words !== '' && every.indexOf(words) === index),
      },
      key: text(option.key),
      title: `${option.name === null ? `A ${kind.toLowerCase()} your gym no longer has` : text(option.name)}${drill ? `, ${level ?? 'no level'}` : ''}${sameName(option) ? `, version ${whole(identity.version)}` : ''}`,
      lines: [
        `${kind}, version ${whole(identity.version)}.`,
        // A hidden drill has no current version in the list either: hidden is what is said of it.
        current === null ? (drill && drill.hidden !== false ? '' : 'It has no current version.') : current === identity.version ? '' : `The current version is ${current}.`,
        `Contact${workout ? ', the most in any step' : ''}: ${limits.contactLevel === 'not_known' ? 'not known' : wordOf(CONTACT, limits.contactLevel)}.`,
        // With a part whose contact is not known, the level is only the most among the others.
        ...pastInWords.map(({ words }) => words),
        notGivenOut,
        ...rows(limits.notOrdered).map((each) => say(NOT_CHECKED, each.reason, each, unknown)),
        ...(drill ? [asks(held), ...factLines(drill)] : [yesOrNo(workout!.requiresCoachAuthorization) ? 'Coach authorization required.' : '']),
        `Why it is here: ${reasons.map((each) => say(REASONS, each.via, each, named)).join(' ')}`,
        earlierLine(row(option.earlier)),
      ].filter(Boolean),
      stopRules: drill ? stopRules(held) : null,
      steps: workout ? rows(workout.steps).map(stepInWords) : [],
    };
  };
  // By name; one drill's versions and levels stay together, A to C.
  const byName = (x: Row, y: Row) => {
    const [one, two] = [row(x.identity), row(y.identity)];
    return String(x.name).localeCompare(String(y.name)) || Number(one.version) - Number(two.version) || String(one.demandLevel).localeCompare(String(two.demandLevel));
  };
  const limitsNow = row(body.limits);
  if (Object.keys(limitsNow).length !== Object.keys(LIMITS).length) unknown();
  const limitLines = Object.entries(LIMITS).map(([limit, { name, value }]): Line & { limit: string; row: string } => {
    const now = row(limitsNow[limit]);
    const state = now.row === 'not_set' ? 'not set' : now.row === 'not_read' ? 'could not be read'
      : text(now.row) && `${value(now.value)}${now.setOn === null ? '' : ` (set ${formatGymDay(text(now.setOn)) ?? unknown()})`}`;
    return { limit, row: text(now.row), text: `${name}: ${state}`, href: page(now.whereSet) };
  });
  const changed: unknown[] = Array.isArray(body.changed) ? body.changed : unknown();
  // The app checks an option against these two only.
  const checkedBefore = changed.some((limit) => limit === 'highest_allowed_stage' || limit === 'max_hard_open_sessions_per_7_days');
  const askFor = (Array.isArray(body.askFor) ? body.askFor : unknown()).map((limit): Line => ({
    text: `${limitName(limit)} is not set for this athlete, who is under 18, and something here spars or may. Please set it.`, href: page(row(limitsNow[limit]).whereSet),
  }));
  const made = formatGymDateTime(text(body.createdAt)) ?? unknown();
  return {
    kind: 'listed', athleteId: text(body.athleteId), readBy: text(body.read_by_account_id), draftId: text(body.draftId), athleteIsMinor: yesOrNo(body.athleteIsMinor),
    limitsNow: Object.fromEntries(limitLines.map(({ limit, ...line }) => [limit, line])) as Record<LimitName, Line & { row: string }>,
    changed: changed.map(limitOf),
    made: `This list was made on ${made}. Limits, holds and restrictions are as read on ${formatGymDateTime(readAt) ?? unknown()}.`,
    warnings: [
      hold === 'unreadable' ? 'Whether this athlete is under a training hold could not be read. Do not read this as “no hold”.'
        : hold === null ? '' : `Training hold on ${wordOf(HOLDS, hold.scope)}. ${ended(text(hold.athlete_explanation))} ${ended(written(hold.lift_condition_text, 'To lift it: ') || 'What lifts it is not written down. Ask whoever placed the hold')}`,
      restriction === 'unreadable' ? 'Whether this athlete has a medical restriction could not be read. Do not read this as “none”.'
        : restriction === null ? '' : text(row(body.restriction).message),
    ].filter(Boolean),
    limits: [
      ...askFor, ...limitLines.map(({ text: words, href }) => ({ text: words, href })),
      ...(changed.length > 0 ? [{ text: `Set or ended since this list was made: ${changed.map(limitName).join('; ')}.${checkedBefore ? ' The options were checked against the contact limits as they were then. Press “Show options” for a new list.' : ''}` }] : []),
      ...(['heat_exposure_minutes_per_session', 'supervision'].some((limit) => !['not_set', 'not_read'].includes(text(row(limitsNow[limit]).row)))
        ? [{ text: 'The app cannot check an option against heat or supervision. The limit is here, above the list.' }] : []),
    ],
    // One sentence for each thing left out, however many times; none for a count of 0.
    notes: [...new Map(rows(body.notes).filter((note) => note.note !== 'uncoded_drills' || note.count !== 0).map((note) => {
      const words = say(NOTES, note.note, note, nameOf);
      return [words, { text: words, ...(note.note === 'uncoded_drills' ? { href: '/coach/drills' } : {}) }] as const;
    })).values()],
    restriction, gymRules: rows(body.gymStopRules).map((rule) => ({ text: text(rule.text), contactLevels: rule.contactLevels === null ? null : listOf(rule.contactLevels) })),
    options: rows(body.options).sort(byName).map((option) => optionInWords(option, false)),
    pastALimit: rows(body.pastALimit).sort(byName).map((option) => optionInWords(option, true)),
    drillsAtALevel: [...all].sort(byName).filter((option) => row(option.identity).kind === 'drill' && row(option.identity).demandLevel !== null && option.name !== null).map((option) => {
      const { lineage, version, demandLevel } = row(option.identity);
      return { sent: JSON.stringify({ lineage, version, demandLevel }), words: `${option.name}, version ${version}, ${levelOf(demandLevel)}` };
    }),
  };
}

/** CONTACT_STAGES (athleteContactCaps.ts) and GATED_CONTACT_LEVELS (medicalRestrictions.ts), which no screen imports; the test holds each pair the same. */
export const LADDER = Object.keys(CONTACT) as ContactStage[];
export const SPARRING: readonly ContactStage[] = ['controlled_sparring', 'open_sparring'];
export interface GymDrills { drills: Array<{ id: string; name: string; here: string; needsCue: boolean }>; older: string[] }
/**
 * The drills a coach can pick from the gym's full list: each library drill in its current version that the gym runs in that
 * version, with what the gym calls it where that is another name. `older`: the gym runs another version, and the library has
 * moved on. The library's list leaves hidden drills out.
 */
export function gymDrillsInWords(library: Row, gym: Row): GymDrills | null {
  try {
    const running = rows(gym.items).filter((each) => yesOrNo(each.active));
    const lifecycle = row(library.lifecycle);
    const named = rows(library.drills).map((drill) => ({ id: text(drill.drill_id), name: text(drill.name) })).sort((x, y) => x.name.localeCompare(y.name))
      .map((drill) => ({ ...drill, own: running.filter((each) => each.reference_drill_id === drill.id), now: row(lifecycle[drill.id]) }));
    return {
      drills: named.filter(({ own }) => own.length > 0).map(({ id, name, own }) => ({
        id, name, here: [...new Set(own.map((each) => text(each.name)))].filter((here) => here !== name).join('; '), needsCue: own.every((each) => each.needs_cue === true),
      })),
      older: named.filter(({ own, now }) => own.length === 0 && now.state === 'newer_version_available').flatMap(({ name, now }) => running.filter((each) => each.drill_id === now.operational_drill_id).map((each) => (text(each.name) === name ? name : `${name} (your gym calls it ${text(each.name)})`))),
    };
  } catch {
    return null;
  }
}

/** One of those drills at each of its levels, in the words an option has; null for an answer this screen does not know. An older version still answers by its id. */
export function pickedDrillInWords(body: Row, needsCue: boolean, list: Listed): Array<{ level: string; option: DrawnOption }> | 'moved_on' | null {
  try {
    const drill = row(body.drill);
    if (drill.superseded_at !== null) return typeof drill.superseded_at === 'string' ? 'moved_on' : null;
    const [lineage, version] = [text(drill.lineage_id), whole(drill.version)];
    const marks = drill.field_drafts === undefined ? {} : row(row(drill.field_drafts).scale_levels ?? {});
    const own = rows(drill.stop_rules).map((rule) => written(rule.condition_text)).filter(Boolean);
    return rows(drill.scale_levels).sort((x, y) => text(x.scale_level).localeCompare(text(y.scale_level))).map((at) => {
      const [demandLevel, level] = [at.scale_level as ScaleLevel, wordOf(LEVELS, at.scale_level)];
      const contacts = [drill.contact_level, at.contact_level] as ContactStage[];
      // As on the list: the higher of the two, which is what a limit is compared with (improvementLimits.ts).
      const contact = contacts.map((each) => ({ rank: LADDER.indexOf(each), words: wordOf(CONTACT, each) })).sort((x, y) => y.rank - x.rank)[0].words;
      const notGivenOut = restrictionLine(list.restriction, contacts.some((each) => SPARRING.includes(each)));
      const facts = {
        hidden: false, gym: 'runs_this_version', needsCue, requiresCoachAuthorization: drill.requires_coach_authorization,
        levelMarks: [{ level: demandLevel, authoringState: at.authoring_state, mark: marks[demandLevel] === true ? 'draft' : marks[demandLevel] === false ? 'not_draft' : 'not_checked' }],
      };
      return {
        level,
        option: {
          key: JSON.stringify([lineage, version, demandLevel]), title: `${text(drill.name)}, ${level}`, steps: [],
          lines: [
            `Drill, version ${version}.`, `Contact: ${contact}.`, notGivenOut,
            written(at.demand_description, 'At this level: '), ...factLines(facts),
          ].filter(Boolean),
          stopRules: [...(own.length > 0 ? own : ['None written for this drill.']), ...list.gymRules.filter((rule) => rule.contactLevels === null || rule.contactLevels.some((each) => contacts.includes(each as ContactStage))).map((rule) => rule.text)],
          choosing: list.drillsAtALevel.some(({ sent }) => sent === JSON.stringify({ lineage, version, demandLevel })) ? 'This is on the list above. Choose it there.' : {
            // Which limits it goes over is asked when it is saved: the route judges it as it does any option, and nothing is saved until the coach has looked.
            option: { kind: 'drill', lineage, version, demandLevel }, notCompared: true, past: [], noSevenDayNumber: false, stops: [...stopsGivingOut(facts, null), notGivenOut].filter(Boolean),
          },
        },
      };
    });
  } catch {
    return null;
  }
}

/** What came back in place of a choice, when a coach has to look first: the limits changed, or the option is past one. */
export interface LookFirst {
  limitRows: Record<string, unknown>; changed: LimitName[]; past: PastInWords[]; noSevenDayNumber: boolean;
  /** Heat and supervision, which only the coach can say it fits. */
  toAnswer: LimitName[];
}
/** The "look first" of the accept and the issue route in words, or null for one this screen does not know. */
export function lookFirstInWords(body: Row): LookFirst | null {
  try {
    return {
      limitRows: row(body.limitRows), noSevenDayNumber: yesOrNo(body.noSevenDayNumber),
      changed: (Array.isArray(body.changed) ? body.changed : unknown()).map(limitOf),
      past: rows(body.pastLimits).map((each) => ({ limit: limitOf(each.limit), words: say(PAST, each.limit, each, unknown) })),
      toAnswer: (Array.isArray(body.toAnswer) ? body.toAnswer : unknown()).map(limitOf),
    };
  } catch {
    return null;
  }
}
