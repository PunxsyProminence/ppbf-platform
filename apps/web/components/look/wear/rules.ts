import { own, PAPERS } from './stamp';

/**
 * HOW WEAR IS LAID ON: the style sheets for what has landed (WallWear.tsx says when,
 * compose.ts draws it, stamp.ts marks what wears it and leaves out what is kept up). They are written here and not in a .css file because each
 * picture is in its rule as text, once: handed round as a variable, a browser would
 * read it again for every sheet on the page. One for what needs no picture, and one for each
 * picture, in whatever order they are done (easel.ts): no two of them say anything about the same thing.
 *
 * IT NEVER LIES OVER A WORD. The wall's layer is under everything a page draws, and what
 * is laid on a sheet or a button is part of its ground, in the margin where no word
 * begins. Nothing here takes up room, moves anything, or can be pressed. Fields and
 * photos are not named here, and stay as they are. Neither is paper from a printer: all of
 * it is for a screen, and for one that shows the page in its own colours.
 */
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

const onScreen = (says: string) => (says ? `@media screen and (forced-colors: none){\n${says}\n}` : '');
/** A button in another state (picked, busy, off) keeps its plain frame, so wear is never taken for a state. */
const READY = ":not(:disabled, [aria-disabled='true'], [aria-busy='true'], [aria-pressed='true'], [aria-current], [aria-selected='true'])";
const CABINET = `${LOOK} [data-room='cabinet'] ${own('DrillCabinet', 'wall')}`;

/** Where a picture goes, by the mark of what carries it. The drill cabinet has a wall and posts of its own. */
export function rule(mark: string, picture: string, cabinet: boolean): string {
  if (picture === 'none') return '';
  const [, kind, which, fit] = /^([a-z]+)(?:-(\d+))?(?:\/(\w+))?$/.exec(mark) ?? [];
  if (kind === 'wall') return onScreen(cabinet ? filled(CABINET, picture) : `.wear-wall{background:${picture} 0 0 / 100% 100% no-repeat}`);
  if (kind === 'post') return onScreen(`${filled(`${CABINET}::before, ${CABINET}::after`, picture)}${CABINET}::after{rotate:180deg}`);
  if (kind === 'rope') return onScreen(filled(`${LOOK} ${own('AthleteCornerRoom', 'ropes')} > i:nth-child(${Number(which) + 1})`, picture));
  if (kind === 'sheet') return onScreen(laid(`${worn(`sheet-${which}`)}[data-worn-fit='${fit}']`, picture, 20));
  if (kind === 'button') return onScreen(laid(worn(mark) + READY, picture));
  if (kind === 'frame') return onScreen(under(worn(mark), picture, Number(which)));
  return onScreen(kind === 'card' || kind === 'steel' ? under(worn(mark), picture, 0) : laid(worn(mark), picture));
}

/** What needs no picture: the wall's own layer, the strip a border picture takes the place of, and the shade of words on a bare wall. */
export function ground(share: number, cabinet: boolean): string {
  /** The strip of its room's colour along a house sheet is its border, and a border picture takes its place: so it is laid into the ground, whose first layer is --stock (house-look.css). What is inside gets the plain one back. */
  const strip = (kind: string, at: string) => `${LOOK} [data-worn^='sheet']${kind}{--stock:linear-gradient(var(--edge) 0 0) ${at} / 100% 5px no-repeat border-box, var(--plain-stock)}\n${LOOK} [data-worn^='sheet']${kind} > *{--stock:var(--plain-stock)}`;
  const thin = Math.min(100, Math.round(share * 200));
  return onScreen(`.wear-wall{position:fixed;inset:0;z-index:-1;pointer-events:none;contain:strict;will-change:transform}
${LOOK} [data-room]{--plain-stock:var(--stock)}
${strip(`:is(${PAPERS})`, '0 0')}
${strip(':is(.tile, .stat)', '0 100%')}
${/* A bare wall gets rougher, so a word that stands right on it carries more of the shade it has already. A browser takes the shade off what is inside a button, the help lines are bare buttons on the wall, and the athlete's corner and the coach's rack write on the wall in a hand of their own. The drill cabinet has its own words on its wall. */''}
${cabinet ? '' : `${HOUSE} :is(main, .room){--wall-shade:0 1px 2px #120c07, 0 0 9px #120c07, ${SHADE(`rgb(18 12 7 / ${thin}%)`)};text-shadow:var(--wall-shade)}
${LOOK} :is(${own('AthleteCornerRoom', 'where')}, ${own('AthleteCornerRoom', 'lead')}, ${own('CoachHome', 'rack', ' h2')}){text-shadow:var(--wall-shade)}
${/* A heading has none in the house look. --under-stamp is a colour on a wall and 'none' on paper (house-look.css): there this rule comes to nothing, and a dark word on a pale sheet gets no shade. */''}
${HOUSE} :is(main, .room) :is(.t-command, .t-display, .t-painted, .t-gothic, h1, h2, h3):not(:is(.cb, [data-own]) *, .chalkboard *, .mat-slate *){text-shadow:${SHADE(`color-mix(in srgb, var(--under-stamp) ${thin}%, transparent)`)}}
${HOUSE} :is(main, .room) button[aria-expanded]:not(:is(${PAPERS}, [data-paper], [data-own]) *) > :is(.t-label, .t-label ~ span){text-shadow:var(--wall-shade)}`}`.replace(/\n{2,}/g, '\n'));
}
