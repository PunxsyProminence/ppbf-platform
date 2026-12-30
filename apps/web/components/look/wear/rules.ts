import { type Beside, FRAMES, WAYS } from './compose';
import { ABOUT_SAFETY } from './marks';

/**
 * WHERE WEAR GOES: the style sheet for what has landed (WallWear.tsx says when,
 * compose.ts draws it). It is written here and not in a .css file because each
 * picture is in its rule as text, once: handed round as a variable, a browser would
 * read it again for every sheet on the page.
 *
 * IT NEVER LIES OVER A WORD. The wall's layer is under everything a page draws, and what
 * is laid on a sheet or a button is part of its ground, in the margin where no word
 * begins. Nothing here takes up room, moves anything, or can be pressed. Fields and
 * photos are not named here, and stay as they are. Neither is paper from a printer: all of
 * it is for a screen, and for one that shows the page in its own colours.
 */
export interface Pictures {
  readonly share: number;
  readonly wall: string;
  readonly sheets: readonly string[];
  readonly buttons: readonly string[];
  readonly beside: Beside;
  readonly ropes?: readonly string[];
  readonly post?: string;
}

/**
 * WHAT IS KEPT UP, ON ANY PAGE. Nothing about safety, consent or a medical matter, and no
 * warning, may look neglected: not the notice, not the tag or the stamp, and not the
 * sheet they stand on, nor a button on that sheet. Three ways to be one of these:
 *  - it says so itself, with `data-kept` in the markup (the parts and cards that are about
 *    nothing else: wallWear.test.tsx names them);
 *  - it is a notice, a flag or a stamp, or there is a tag on it of any kind but the three that say all is well, or a
 *    word in the colour of a warning;
 *  - it leads to a page about one of these things, by the words of the address (marks.ts).
 */
const NOTICE = "[data-kept], .alert, .badge, .stamp, .plaque, [role='alert'], [data-unread]";
const WARNING = `[data-kept], [class*='badge--']:not(.badge--filed, .badge--cleared, .badge--monitor), [class*='--restricted'], [class*='alert--']:not(.alert--success, .alert--info), ${ABOUT_SAFETY.map((word) => `[href*='${word}']`).join(', ')}`;
/** Not one of them, and not inside one; and, for a thing that holds others, none of them is inside it. */
const PLAIN = `:not(:is(${NOTICE}, ${WARNING}), :is(${NOTICE}) *)`;
export const FREE = `${PLAIN}:not(:has(${WARNING}))`;

/** The look is said over and over, as in house-look.css, to outrank the rules there. */
const LOOK = `:root${"[data-look='new']".repeat(7)}:not(:has([data-room='plain']))`;
/** A page that draws itself (the drill cabinet) has its own buttons and its own words on its wall. */
const HOUSE = `:root${"[data-look='new']".repeat(3)}:not(:has([data-room='plain'], main[data-look='new'])) [data-room][data-room][data-room]`;

const PAPERS = '.mat-leather, .mat-leather--raised, .mat-leather--worn, .mat-paper, .mat-wood, .pap, .note-torn';
/** What hangs loose on a wall, and not what is printed on another sheet. */
const LOOSE = ':not(:is(.mat-leather, .mat-leather--raised, .mat-paper, .pap, .cb) *, [data-session-bar], [data-session-bar] *, main)';
type Named = readonly (readonly [sheet: string, name: string, inside?: string])[];
/** Sheets of a room's own, by the room's style sheet and the name in it. Only ones without a border: a border picture would take its place (wallWear.test.tsx looks). */
export const OWN_SHEETS: Named = [
  ['FamilyFridge', 'note'], ['FrontDesk', 'rack', ' > tbody > tr'], ['FileCabinet', 'note'], ['GearDesk', 'card'], ['GearDesk', 'form'], ['KeyWindow', 'slip'], ['LobbyBoard', 'ask'], ['AthleteCheckInRoom', 'card'],
  ['BackRoom', 'card'], ['BoundBook', 'pasted'], ['CueBoxes', 'card'], ['FilmLibrary', 'scrap'], ['LightBox', 'slip'], ['PlansRoom', 'slip'], ['RedString', 'slip'], ['SignUpBook', 'sheet'], ['TableTopRing', 'card'], ['TemplatesRoom', 'pad'], ['ToolRoll', 'card'],
];
/** Cards that have a frame or a bound side of their own, and nothing drawn after them: worn a little, inside the frame. */
export const OWN_CARDS: Named = [['OfficeDesk', 'card'], ['FrontDesk', 'pages'], ['FilmLibrary', 'card'], ['FilmLibrary', 'label'], ['OpenBook', 'pick'], ['TaleOfTheTape', 'marked'], ['BackRoom', 'form'], ['FilmRoom', 'pad'], ['CircuitMap', 'title']];
/** Chalkboards in a wooden frame: how wide the frame is, in px (FRAMES). */
export const OWN_FRAMES: readonly (readonly [sheet: string, name: string, wide: (typeof FRAMES)[number]])[] = [['CoachHome', 'slate', 14], ['AthleteCornerRoom', 'slate', 14]];
/** Brass that is one flat plate. */
export const OWN_BRASS: Named = [['CoachHome', 'start'], ['ClassScreen', 'plate']];

/** Painted steel with nothing drawn after it: a clock's box, a rack. */
export const OWN_STEEL: Named = [['CoachHome', 'clock'], ['CoachHome', 'waiting'], ['FrontDesk', 'rack', ' > tbody']];

/** A class of a room's own sheet, by its whole name: what a build puts before and after it is not known here. */
const own = (sheet: string, name: string, inside = '') => `[class*='${sheet}']:is([class$='_${name}'], [class*='_${name} '], [class*='_${name}__'])${inside}`;
const all = (named: Named) => named.map((one) => own(...one)).join(', ');

/** A picture in nine pieces round the edge of a thing and `past` px beyond, over its ground and under what it says. It takes the place of a border. */
const laid = (on: string, one: string, past = 0) => (one === 'none' ? '' : `${on}{border-image:${one} / ${past}px stretch}`);
/** One picture over the whole of it, stretched to no more than its own size: a wall, a post, a rope. */
const filled = (on: string, one: string) => (one === 'none' ? '' : `${on}{border-image:${one} 0 fill / 0 stretch}`);
/** In nine pieces for a thing whose own border has to stay: a layer of its own, over its ground and its frame, under what it says. */
const under = (on: string, one: string, past: number) => (one === 'none' ? '' : `${on}{position:relative;isolation:isolate}\n${on}::after{content:'';position:absolute;inset:-${past}px;z-index:-1;pointer-events:none;border-image:${one} stretch}`);
/** One of a few pictures for each, by where it stands among its neighbours. */
const byTurns = (on: string, pictures: readonly string[], rule: (on: string, one: string) => string, nth = 'nth-of-type') => pictures.map((one, i) => rule(i === 0 ? on : `${on}:${nth}(${pictures.length}n + ${i + 1})`, one)).join('\n');

/**
 * WHICH OF THE SEVEN WAYS A SHEET IS WORN: by its place among its neighbours, its parent's
 * place among its own, and the place of the one above that. So two that stand side by side,
 * or one under the other, are worn differently, also where each has a box to itself.
 */
export function places(way: number): string {
  const nth = (n: number) => `:nth-child(${WAYS}n + ${(((n % WAYS) + WAYS) % WAYS) + 1})`; const many = Array.from({ length: WAYS }, (_, i) => i);
  // Its own place, three times its parent's and six times the next one's come to `way`, going round by sevens (where 6 times 6 is 1).
  return many.map((mine) => `:is(${many.map((parent) => `${nth((way - mine - parent * 3) * 6)} > ${nth(parent)}`).join(', ')}) > ${nth(mine)}`).join(', ');
}

/** What a word on a wall gets on top of the shade it has: a little as the first marks land, all of it by half way. */
const SHADE = (colour: string) => ['1px 2px', '0 3px', '0 5px', '0 9px', '0 9px'].map((one) => `0 ${one} ${colour}`).join(', ');

export function rules({ share, wall, sheets, buttons, beside, ropes, post }: Pictures): string {
  const sheet = `:is(:is(${PAPERS}, .tile, .stat)${LOOSE}, ${all(OWN_SHEETS)})${FREE}`;
  const button = `${HOUSE} .btn:not(.btn--danger, .btn--lever, td .btn, :disabled, [aria-disabled='true'], [aria-busy='true'], [aria-pressed='true'], [aria-current], [aria-selected='true'], :is(.cb, [data-own]) *)${PLAIN}:not(:is(${PAPERS}, ${all(OWN_SHEETS)}):has(${WARNING}) *)`;
  const strip = (on: string, at: string) => `${LOOK} ${on}${LOOSE}${FREE}{--stock:linear-gradient(var(--edge) 0 0) ${at} / 100% 5px no-repeat border-box, var(--plain-stock)}\n${LOOK} ${on}${LOOSE}${FREE} > *{--stock:var(--plain-stock)}`;
  const thin = Math.min(100, Math.round(share * 200));
  const cabinet = `${LOOK} [data-room='cabinet'] ${own('DrillCabinet', 'wall')}`;
  return `@media screen and (forced-colors: none){
.wear-wall{position:fixed;inset:0;z-index:-1;pointer-events:none;contain:strict;will-change:transform}
${post ? filled(cabinet, wall) : `.wear-wall{background:${wall} 0 0 / 100% 100% no-repeat}`}
${post ? filled(`${cabinet}::before, ${cabinet}::after`, post) + `${cabinet}::after{rotate:180deg}` : ''}
${sheets.map((one, way) => laid(`${LOOK} ${sheet}:is(${places(way)})`, one, 20)).join('\n')}
${/* The strip of its room's colour along a house sheet is its border, and a border picture takes its place: so it is laid into the ground, whose first layer is --stock (house-look.css). */''}
${LOOK} [data-room]{--plain-stock:var(--stock)}
${strip(`:is(${PAPERS})`, '0 0')}
${strip(':is(.tile, .stat)', '0 100%')}
${under(`${LOOK} :is(${all(OWN_CARDS)})${FREE}`, beside.card, 0)}
${under(`${LOOK} :is(${all(OWN_FRAMES.filter(([, , wide]) => wide === 14).map(([file, one]) => [file, one] as const))})${PLAIN}`, beside.frames[14], 14)}
${under(`${LOOK} .chalkboard${PLAIN}`, beside.frames[8], 8)}
${laid(`${LOOK} :is(${all(OWN_BRASS)})${PLAIN}`, beside.brass)}
${under(`${LOOK} :is(${all(OWN_STEEL)})${PLAIN}`, beside.steel, 0)}
${laid(`${LOOK} ${own('AthleteCornerRoom', 'pad')}${PLAIN}`, beside.pad)}
${byTurns(`${LOOK} ${own('CoachHome', 'tag')}${FREE}`, beside.tags, laid, 'nth-child')}
${byTurns(`${LOOK} ${own('CoachHome', 'door')}${FREE}`, beside.hides, laid, 'nth-child')}
${ropes ? byTurns(`${LOOK} ${own('AthleteCornerRoom', 'ropes')} > i`, ropes, filled, 'nth-child') : ''}
${/* A button in another state (picked, busy, off, or one that takes something away) keeps its plain frame, so wear is never taken for a state. */''}
${byTurns(button, buttons, laid)}
${/* A bare wall gets rougher, so a word that stands right on it carries more of the shade it has already. A browser takes the shade off what is inside a button, the help lines are bare buttons on the wall, and the athlete's corner and the coach's rack write on the wall in a hand of their own. */''}
${HOUSE} :is(main, .room){--wall-shade:0 1px 2px #120c07, 0 0 9px #120c07, ${SHADE(`rgb(18 12 7 / ${thin}%)`)};text-shadow:var(--wall-shade)}
${LOOK} :is(${own('AthleteCornerRoom', 'where')}, ${own('AthleteCornerRoom', 'lead')}, ${own('CoachHome', 'rack', ' h2')}){text-shadow:var(--wall-shade)}
${/* A heading has none in the house look. --under-stamp is a colour on a wall and 'none' on paper (house-look.css): there this rule comes to nothing, and a dark word on a pale sheet gets no shade. */''}
${HOUSE} :is(main, .room) :is(.t-command, .t-display, .t-painted, .t-gothic, h1, h2, h3):not(:is(.cb, [data-own]) *, .chalkboard *, .mat-slate *){text-shadow:${SHADE(`color-mix(in srgb, var(--under-stamp) ${thin}%, transparent)`)}}
${HOUSE} :is(main, .room) button[aria-expanded]:has(> .t-label):not(:is(${PAPERS}, [data-paper], [data-own]) *){text-shadow:var(--wall-shade)}
}`.replace(/\n{2,}/g, '\n');
}
