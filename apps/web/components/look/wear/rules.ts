import type { Beside } from './compose';
import { own, PAPERS } from './stamp';

/**
 * HOW WEAR IS LAID ON: the style sheet for what has landed (WallWear.tsx says when,
 * compose.ts draws it, stamp.ts marks what wears it and leaves out what is kept up). It is written here and not in a .css file because each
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
  /** Each way a sheet is worn, for a wide one and for a narrow one. */
  readonly sheets: readonly { readonly wide: string; readonly narrow: string }[];
  readonly buttons: readonly string[];
  readonly beside: Beside;
  readonly ropes?: readonly string[];
  readonly post?: string;
}

/** The look is said over and over, as in house-look.css, to outrank the rules there. */
const LOOK = `:root${"[data-look='new']".repeat(9)}`;
/** For the words of a page: under a page's own shade for them, and over the house look's. */
const HOUSE = `:root${"[data-look='new']".repeat(4)} [data-room][data-room][data-room]`;
const worn = (mark: string) => `${LOOK} [data-worn='${mark}'][data-worn][data-worn]`;

/** A picture in nine pieces round the edge of a thing and `past` px beyond, over its ground and under what it says. It takes the place of a border. */
const laid = (on: string, one: string, past = 0) => (one === 'none' ? '' : `${on}{border-image:${one} / ${past}px stretch}`);
/** One picture over the whole of it, stretched to no more than its own size: a wall, a post, a rope. */
const filled = (on: string, one: string) => (one === 'none' ? '' : `${on}{border-image:${one} 0 fill / 0 stretch}`);
/** In nine pieces for a thing whose own border has to stay: a layer of its own, over its ground and its frame, under what it says. */
const under = (on: string, one: string, past: number) => (one === 'none' ? '' : `${on}{position:relative;isolation:isolate}\n${on}::after{content:'';position:absolute;inset:-${past}px;z-index:-1;pointer-events:none;border-image:${one} stretch}`);

/** What a word on a wall gets on top of the shade it has: a little as the first marks land, all of it by half way. */
const SHADE = (colour: string) => ['1px 2px', '0 3px', '0 5px', '0 9px', '0 9px'].map((one) => `0 ${one} ${colour}`).join(', ');

export function rules({ share, wall, sheets, buttons, beside, ropes, post }: Pictures): string {
  /** The strip of its room's colour along a house sheet is its border, and a border picture takes its place: so it is laid into the ground, whose first layer is --stock (house-look.css). What is inside gets the plain one back. */
  const strip = (kind: string, at: string) => `${LOOK} [data-worn^='sheet']${kind}{--stock:linear-gradient(var(--edge) 0 0) ${at} / 100% 5px no-repeat border-box, var(--plain-stock)}\n${LOOK} [data-worn^='sheet']${kind} > *{--stock:var(--plain-stock)}`;
  /** A button in another state (picked, busy, off) keeps its plain frame, so wear is never taken for a state. */
  const READY = ":not(:disabled, [aria-disabled='true'], [aria-busy='true'], [aria-pressed='true'], [aria-current], [aria-selected='true'])";
  const thin = Math.min(100, Math.round(share * 200));
  const cabinet = `${LOOK} [data-room='cabinet'] ${own('DrillCabinet', 'wall')}`;
  return `@media screen and (forced-colors: none){
.wear-wall{position:fixed;inset:0;z-index:-1;pointer-events:none;contain:strict;will-change:transform}
${post ? filled(cabinet, wall) : `.wear-wall{background:${wall} 0 0 / 100% 100% no-repeat}`}
${post ? filled(`${cabinet}::before, ${cabinet}::after`, post) + `${cabinet}::after{rotate:180deg}` : ''}
${sheets.map(({ wide, narrow }, way) => laid(`${worn(`sheet-${way}`)}[data-worn-fit='wide']`, wide, 20) + laid(`${worn(`sheet-${way}`)}[data-worn-fit='narrow']`, narrow, 20)).join('\n')}
${LOOK} [data-room]{--plain-stock:var(--stock)}
${strip(`:is(${PAPERS})`, '0 0')}
${strip(':is(.tile, .stat)', '0 100%')}
${under(worn('card'), beside.card, 0)}
${under(worn('frame-14'), beside.frames[14], 14)}
${under(worn('frame-8'), beside.frames[8], 8)}
${laid(worn('brass'), beside.brass)}
${under(worn('steel'), beside.steel, 0)}
${laid(worn('pad'), beside.pad)}
${beside.tags.map((one, way) => laid(worn(`tag-${way}`), one)).join('\n')}
${beside.hides.map((one, way) => laid(worn(`door-${way}`), one)).join('\n')}
${(ropes ?? []).map((one, i) => filled(`${LOOK} ${own('AthleteCornerRoom', 'ropes')} > i:nth-child(${i + 1})`, one)).join('\n')}
${buttons.map((one, way) => laid(worn(`button-${way}`) + READY, one)).join('\n')}
${/* A bare wall gets rougher, so a word that stands right on it carries more of the shade it has already. A browser takes the shade off what is inside a button, the help lines are bare buttons on the wall, and the athlete's corner and the coach's rack write on the wall in a hand of their own. The drill cabinet has its own words on its wall. */''}
${post ? '' : `${HOUSE} :is(main, .room){--wall-shade:0 1px 2px #120c07, 0 0 9px #120c07, ${SHADE(`rgb(18 12 7 / ${thin}%)`)};text-shadow:var(--wall-shade)}
${LOOK} :is(${own('AthleteCornerRoom', 'where')}, ${own('AthleteCornerRoom', 'lead')}, ${own('CoachHome', 'rack', ' h2')}){text-shadow:var(--wall-shade)}
${/* A heading has none in the house look. --under-stamp is a colour on a wall and 'none' on paper (house-look.css): there this rule comes to nothing, and a dark word on a pale sheet gets no shade. */''}
${HOUSE} :is(main, .room) :is(.t-command, .t-display, .t-painted, .t-gothic, h1, h2, h3):not(:is(.cb, [data-own]) *, .chalkboard *, .mat-slate *){text-shadow:${SHADE(`color-mix(in srgb, var(--under-stamp) ${thin}%, transparent)`)}}
${HOUSE} :is(main, .room) button[aria-expanded]:not(:is(${PAPERS}, [data-paper], [data-own]) *) > :is(.t-label, .t-label ~ span){text-shadow:var(--wall-shade)}`}
}`.replace(/\n{2,}/g, '\n');
}
