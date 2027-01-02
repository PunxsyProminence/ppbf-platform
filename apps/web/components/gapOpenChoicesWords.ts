/**
 * The words of what was chosen for an athlete (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2; slice 15c-3b): the answers of
 * /api/pilot/shadow/options?athleteId= and of .../options/issue as the sentences GapOpenChoices.tsx draws. Staff only.
 * As in gapOptionsWords.ts: one pass reads and words an answer, and one it does not know is null and is never drawn.
 */
import { type NotesAnswer, readNotesAnswer } from '@/components/AppNotesList';
import { ended, HOLDS, levelOf, limitOf, row, rows, text, unknown, whole, wordOf, yesOrNo } from '@/components/gapOptionsWords';
import { formatGymDateTimeShort, formatGymDay } from '@/src/lib/gymTime';
import type { LimitName } from '@/src/server/pilot/improvementLimits';

type Row = Record<string, unknown>;

export interface DrawnChoice {
  id: string;
  title: string;
  /** What it is for: energy, or a behaviour by its key. The page has the names. */
  target: 'energy' | { behaviourKey: string };
  lines: string[];
  /** The coach's own two texts; null once their decision is gone. */
  texts: { work: string; expects: string } | null;
  /** What a coach picks when this work is logged. */
  record: string;
}
export interface ToGive extends DrawnChoice {
  /** The list it was chosen from, which answers with the limits as they are now. */
  draftId: string;
  /** Each limit's row as the coach who chose it was shown it. */
  limitRows: Record<LimitName, string>;
  /** Why it cannot be given out today; null when it can. */
  not: { head: string; why: string; link: { href: string; words: string } | null } | null;
  untested: string;
}
export interface OpenInWords { athleteId: string; readBy: string; toGive: ToGive[]; given: DrawnChoice[] }

/** As the workout page says it before today's own button (app/coach/workout-templates/page.tsx). */
const NOT_CHECKED = 'Whether every step can be given out, and which drills have not been floor-tested by a coach of this gym, could not be checked. Giving it out will check again and name them.';
const untestedLine = (names: readonly string[]) => (names.length === 0 ? '' : names.length === 1
  ? `This drill has not been floor-tested by a coach of this gym: ${names[0]}.` : `These drills have not been floor-tested by a coach of this gym: ${names.join(', ')}.`);

/** Where a coach sees to it: most of it in the gym's own drills. */
const DRILLS = { href: '/coach/drills', words: 'Open the Drill Library' };
const WHERE: Readonly<Record<string, { href: string; words: string }>> = { IMPROVEMENT_ISSUE_GYM_RUNS_NEWER: { href: '/coach/workout-templates', words: 'Open Workout Templates' } };

function choiceInWords(from: Row): DrawnChoice {
  const option = row(from.option);
  const kind = wordOf({ drill: 'Drill', workout: 'Workout' }, option.kind);
  const name = from.name === null ? null : text(from.name);
  const level = levelOf(option.demandLevel);
  const target = row(from.target);
  const decision = from.decision === null ? null : row(from.decision);
  const texts = decision && { work: text(decision.text), expects: text(decision.expectedOutcome) };
  const when = decision && (formatGymDateTimeShort(text(decision.decidedAt)) ?? unknown());
  const mine = yesOrNo(from.byThisAccount);
  const picks = [when && `the decision of ${when}`, name && `the ${kind.toLowerCase()} ${name}`, level && `the level ${level}`].filter(Boolean) as string[];
  return {
    id: text(from.acceptanceId),
    title: `${name ?? `A ${kind.toLowerCase()} your gym no longer has`}${level ? `, ${level}` : ''}`,
    target: target.kind === 'energy' ? 'energy' : target.kind === 'behaviour' ? { behaviourKey: text(target.behaviourKey) } : unknown(),
    lines: [
      `${kind}, version ${whole(option.version)}.`,
      // The decision goes when the account that made it is removed; the choice and its day stay.
      when ? `Chosen on ${when} by ${mine ? 'you' : 'someone else on the staff'}.` : `Chosen on ${formatGymDay(text(from.acceptedOn)) ?? unknown()}. The time and the words of that decision are not kept any more.`,
      ...(texts ? [`What to work on: ${ended(texts.work)}`, `What is expected from it: ${ended(texts.expects)}`] : []),
    ],
    texts,
    record: `When you log this work, pick ${picks.length > 1 ? `${picks.slice(0, -1).join(', ')} and ${picks.at(-1)}` : picks[0] ?? 'what was done'}.${when ? '' : ' Its decision is not kept any more, so the log cannot name it.'}`,
  };
}

function toGiveInWords(from: Row): ToGive {
  const not = from.not === null ? null : row(from.not);
  const over = not !== null && yesOrNo(not.over);
  const rowsThen = Object.entries(row(from.limitRows)).map(([limit, then]) => [limitOf(limit), text(then)] as const);
  return {
    ...choiceInWords(from), draftId: text(from.draftId),
    limitRows: Object.fromEntries(rowsThen) as Record<LimitName, string>,
    not: not && {
      head: over ? 'This can no longer be given out' : 'This cannot be given out as things stand',
      why: `${text(not.why)}${over ? ' For this athlete, ask for a new list.' : ''}`,
      link: over ? null : WHERE[text(not.code)] ?? DRILLS,
    },
    // Of one that cannot be given out, nothing more was looked at.
    untested: not ? '' : from.untested === null ? NOT_CHECKED : untestedLine((Array.isArray(from.untested) ? from.untested : unknown()).map(text)),
  };
}

/** What was chosen and not given out, and what was given out with no work logged on it yet; null for an answer this screen does not know. */
export function openChoicesInWords(body: Row): OpenInWords | null {
  try {
    return {
      athleteId: text(body.athleteId), readBy: text(body.read_by_account_id), toGive: rows(body.notGivenOut).map(toGiveInWords),
      given: rows(body.givenOut).map((from) => {
        const choice = choiceInWords(from);
        const steps = from.steps === null ? '' : `, in ${whole(from.steps)} ${from.steps === 1 ? 'step' : 'steps'}`;
        return { ...choice, lines: [...choice.lines, `Given out on ${formatGymDay(text(from.givenOutOn)) ?? unknown()}${steps}.`] };
      }),
    };
  } catch {
    return null;
  }
}

const namesIn = (value: unknown): string[] => (Array.isArray(value) ? value.map((each) => (each as { name?: unknown } | null)?.name).filter((name): name is string => typeof name === 'string' && name.trim() !== '') : []);
/** What a coach reads once the work is out. It is out, so a part this screen cannot read is said as that, and hides nothing else. */
export function givenInWords(body: Row, { title }: DrawnChoice): { head: string; lines: string[]; notes?: NotesAnswer } {
  const scope = (body.hold_warning as { scope?: unknown } | null | undefined)?.scope;
  const note = body.medical_restriction_note as { message?: unknown } | null | undefined;
  const [adopted, updated] = [namesIn(body.adopted_drills), namesIn(body.updated_drills)];
  return {
    head: body.created === false ? `This was given out already: ${title}. This press gave out nothing more.` : `Given out: ${title}.`,
    lines: [
      adopted.length > 0 ? `New in your gym’s drills: ${adopted.join(', ')}.` : '',
      updated.length > 0 ? `Brought up to the version in this workout: ${updated.join(', ')}.` : '',
      untestedLine(namesIn(body.untested_drills)),
      body.hold_warning === undefined || body.hold_warning === null ? ''
        : typeof scope === 'string' && Object.hasOwn(HOLDS, scope) ? `This athlete has a training hold on ${HOLDS[scope]}. That did not stop this. Check that the hold allows it.`
          : 'Whether this athlete is under a training hold could not be read. Check the training holds.',
      note === undefined || note === null ? '' : typeof note.message === 'string' && note.message.trim() !== '' ? note.message : 'This athlete has a medical restriction on file, and its words could not be read. Check the medical restrictions.',
    ].filter(Boolean),
    ...('app_notes' in body ? { notes: readNotesAnswer(body.app_notes) } : {}),
  };
}
