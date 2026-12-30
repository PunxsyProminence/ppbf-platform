/**
 * WHERE WEAR GOES: the style sheet for what has landed (WallWear.tsx says when,
 * compose.ts draws it). It is written here and not in a .css file because each
 * picture is in its rule as text, once: handed round as a variable, a browser would
 * read it again for every sheet on the page.
 *
 * IT NEVER LIES OVER A WORD. The wall's layer is under everything a page draws, and what
 * is laid on a sheet or a button is part of its ground, in the margin where no word
 * begins. Nothing here takes up room, moves anything, or can be pressed. Tags, stamps,
 * notices, photos and fields are not named here, and stay as they are. Neither is paper
 * from a printer: all of it is for a screen.
 */
export interface Pictures {
  readonly share: number;
  readonly wall: string;
  readonly sheets: readonly string[];
  readonly buttons: readonly string[];
  readonly boards: readonly string[];
  readonly ropes?: readonly string[];
  readonly post?: string;
}

/** The look is said over and over, as in house-look.css, to outrank the rules there. */
const LOOK = `:root${"[data-look='new']".repeat(7)}:not(:has([data-room='plain']))`;
/** A page that draws itself (the drill cabinet) has its own buttons and its own words on its wall. */
const HOUSE = `:root${"[data-look='new']".repeat(3)}:not(:has([data-room='plain'], main[data-look='new'])) [data-room][data-room][data-room]`;

const PAPERS = '.mat-leather, .mat-leather--raised, .mat-leather--worn, .mat-paper, .mat-wood, .pap, .note-torn';
/** What hangs loose on a wall, and not what is printed on another sheet. */
const LOOSE = ':not(:is(.mat-leather, .mat-leather--raised, .mat-paper, .pap, .cb) *, [data-session-bar], [data-session-bar] *, main)';
/** Sheets of a room's own, by the room's style sheet and the name in it. Only ones without a border: a border picture would take its place (wallWear.test.tsx looks). */
export const OWN_SHEETS: readonly (readonly [sheet: string, name: string, inside?: string])[] = [
  ['FamilyFridge', 'note'], ['FrontDesk', 'rack', ' > tbody > tr'], ['FileCabinet', 'note'], ['GearDesk', 'card'], ['GearDesk', 'form'], ['KeyWindow', 'slip'], ['LobbyBoard', 'ask'], ['AthleteCheckInRoom', 'card'],
];
const own = (sheet: string, name: string) => `[class*='${sheet}'][class*='_${name}']`;

/** A picture over the whole of a thing's ground and `past` px beyond, under what it says. */
const laid = (on: string, one: string, past: number) => (one === 'none' ? '' : `${on}{border-image:${one} 0 fill / 0 / ${past}px stretch}`);
/** One of a few pictures for each, by where it stands among its neighbours. */
const byTurns = (on: string, pictures: readonly string[], rule: (on: string, one: string) => string, nth = 'nth-of-type') => pictures.map((one, i) => rule(i === 0 ? on : `${on}:${nth}(${pictures.length}n + ${i + 1})`, one)).join('\n');

/** What a word on a wall gets on top of the shade it has: a little as the first marks land, all of it by half way. */
const SHADE = (colour: string) => ['1px 2px', '0 3px', '0 5px', '0 9px', '0 9px'].map((one) => `0 ${one} ${colour}`).join(', ');

export function rules({ share, wall, sheets, buttons, boards, ropes, post }: Pictures): string {
  const sheet = `${LOOK} :is(${PAPERS}, .tile, .stat)${LOOSE}`;
  const ownSheet = `${LOOK} :is(${OWN_SHEETS.map(([file, name, inside = '']) => own(file, name) + inside).join(', ')})`;
  const button = `${HOUSE} .btn:not(.btn--danger, .btn--lever, td .btn, :disabled, [aria-disabled='true'], [aria-busy='true'], [aria-pressed='true'], [aria-current], [aria-selected='true'], :is(.cb, [data-own]) *)`;
  const strip = (on: string, at: string) => `${LOOK} ${on}${LOOSE}{--stock:linear-gradient(var(--edge) 0 0) ${at} / 100% 5px no-repeat border-box, var(--plain-stock)}\n${LOOK} ${on}${LOOSE} > *{--stock:var(--plain-stock)}`;
  const thin = Math.min(100, Math.round(share * 200));
  const cabinet = `${LOOK} [data-room='cabinet'] ${own('DrillCabinet', 'wall')}`;
  return `@media screen{
.wear-wall{position:fixed;inset:0;z-index:-1;pointer-events:none;contain:strict;will-change:transform}
${post ? laid(cabinet, wall, 0) : `.wear-wall{background:${wall} 0 0 / 100% 100% no-repeat}`}
${post ? laid(`${cabinet}::before, ${cabinet}::after`, post, 0) + `${cabinet}::after{rotate:180deg}` : ''}
${byTurns(sheet, sheets, (on, one) => laid(on, one, 20))}
${byTurns(ownSheet, sheets, (on, one) => laid(on, one, 20))}
${/* The strip of its room's colour along a house sheet is its border, and a border picture takes its place: so it is laid into the ground, whose first layer is --stock (house-look.css). */''}
${LOOK} [data-room]{--plain-stock:var(--stock)}
${strip(`:is(${PAPERS})`, '0 0')}
${strip(':is(.tile, .stat)', '0 100%')}
${byTurns(`${LOOK} ${own('CoachHome', 'door')}`, boards, (on, one) => laid(on, one, 14), 'nth-child')}
${ropes ? byTurns(`${LOOK} ${own('AthleteCornerRoom', 'ropes')} > i`, ropes, (on, one) => laid(on, one, 0), 'nth-child') : ''}
${/* A button in another state (picked, busy, off, or one that takes something away) keeps its plain ground, so wear is never taken for a state. */''}
${byTurns(button, buttons, (on, one) => (one === 'none' ? '' : `${on}{background-image:${one};background-origin:border-box;background-repeat:no-repeat;background-size:100% 100%}`))}
${/* A bare wall gets rougher, so a word that stands right on it carries more of the shade it has already. A browser takes the shade off what is inside a button, the help lines are bare buttons on the wall, and the athlete's corner writes on the wall in a hand of its own. */''}
${HOUSE} :is(main, .room){--wall-shade:0 1px 2px #120c07, 0 0 9px #120c07, ${SHADE(`rgb(18 12 7 / ${thin}%)`)};text-shadow:var(--wall-shade)}
${LOOK} :is(${own('AthleteCornerRoom', 'where')}, ${own('AthleteCornerRoom', 'lead')}){text-shadow:var(--wall-shade)}
${/* A heading has none in the house look. --under-stamp is a colour on a wall and 'none' on paper (house-look.css): there this rule comes to nothing, and a dark word on a pale sheet gets no shade. */''}
${HOUSE} :is(main, .room) :is(.t-command, .t-display, .t-painted, .t-gothic, h1, h2, h3):not(:is(.cb, [data-own]) *, .chalkboard *, .mat-slate *){text-shadow:${SHADE(`color-mix(in srgb, var(--under-stamp) ${thin}%, transparent)`)}}
${HOUSE} :is(main, .room) button[aria-expanded]:has(> .t-label):not(:is(${PAPERS}, [data-paper], [data-own]) *){text-shadow:var(--wall-shade)}
}`.replace(/\n{2,}/g, '\n');
}
