import { randomOf } from './field';
import { bringsKept, holdsKept, isKept, warns } from './kept';

/**
 * WHAT ON A PAGE WEARS, AND HOW: every sheet, button, tag and frame that may is marked once,
 * with `data-worn`, and rules.ts draws by that mark alone. So the browser never has to ask a
 * sheet what it holds, and nothing that is opened, added or taken away beside a sheet
 * changes what is on it.
 *
 * A TEAR BELONGS TO THE SHEET: which of the ways it is worn comes from its room and what it is
 * called, not from where it stands, and it keeps it for as long as it is there. Two called
 * alike, or that would look alike side by side, are told apart when the second one comes.
 *
 * This is the one thing that runs after a page has loaded, and only while something has
 * landed: when the page itself puts something new on the screen, that part is looked at.
 */
export type Kind = 'sheet' | 'button' | 'card' | 'tag' | 'door' | 'pad' | 'brass' | 'steel' | 'frame-14' | 'frame-8';

type Named = readonly (readonly [sheet: string, name: string, inside?: string])[];
/** Sheets of a room's own, by the room's style sheet and the name in it. Only ones without a border: a border picture would take its place (wallWear.test.tsx looks). */
export const OWN_SHEETS: Named = [
  ['BannerPole', 'worn'], ['FamilyFridge', 'note'], ['FrontDesk', 'rack', ' > tbody > tr'], ['FileCabinet', 'note'], ['GearDesk', 'card'], ['GearDesk', 'form'], ['KeyWindow', 'slip'], ['LobbyBoard', 'ask'], ['AthleteCheckInRoom', 'card'],
  ['BackRoom', 'card'], ['BoundBook', 'pasted'], ['CueBoxes', 'card'], ['FilmLibrary', 'scrap'], ['LightBox', 'slip'], ['PlansRoom', 'slip'], ['RedString', 'slip'], ['SignUpBook', 'sheet'], ['TableTopRing', 'card'], ['TemplatesRoom', 'pad'], ['ToolRoll', 'card'],
];
/** Cards that have a frame or a bound side of their own, and nothing drawn after them: worn a little, inside the frame. */
export const OWN_CARDS: Named = [['OfficeDesk', 'card'], ['FrontDesk', 'pages'], ['FilmLibrary', 'card'], ['FilmLibrary', 'label'], ['OpenBook', 'pick'], ['TaleOfTheTape', 'marked'], ['BackRoom', 'form'], ['FilmRoom', 'pad'], ['CircuitMap', 'title']];
/** Chalkboards in a wooden frame 14px wide. */
export const OWN_FRAMES: Named = [['CoachHome', 'slate'], ['AthleteCornerRoom', 'slate']];
/** Brass that is one flat plate. */
export const OWN_BRASS: Named = [['CoachHome', 'start'], ['ClassScreen', 'plate']];
/** Painted steel with nothing drawn after it: a clock's box, a rack. */
export const OWN_STEEL: Named = [['CoachHome', 'clock'], ['CoachHome', 'waiting'], ['FrontDesk', 'rack', ' > tbody']];

/** A class of a room's own sheet, by its whole name: what a build puts before and after it is not known here. */
export const own = (sheet: string, name: string, inside = '') => `[class*='${sheet}']:is([class$='_${name}'], [class*='_${name} '], [class*='_${name}__'])${inside}`;
const all = (named: Named) => named.map((one) => own(...one)).join(', ');

export const PAPERS = '.mat-leather, .mat-leather--raised, .mat-leather--worn, .mat-paper, .mat-wood, .pap, .note-torn';
/** What is printed on another sheet is not a sheet of its own, and neither is the app's bar or a page. */
const LOOSE = ':not(:is(.mat-leather, .mat-leather--raised, .mat-paper, .pap, .cb) *, [data-session-bar], [data-session-bar] *, main)';

/** What each kind is, how many ways it is worn, and whether what is on it can keep it clean. */
const KINDS: readonly (readonly [Kind, on: string, ways: number, holds: boolean])[] = [
  ['card', all(OWN_CARDS), 1, true],
  ['tag', own('CoachHome', 'tag'), 3, true],
  ['door', own('CoachHome', 'door'), 2, true],
  ['pad', own('AthleteCornerRoom', 'pad'), 1, false],
  ['brass', all(OWN_BRASS), 1, true],
  ['steel', all(OWN_STEEL), 1, false],
  ['frame-14', all(OWN_FRAMES), 1, true],
  ['frame-8', '.chalkboard', 1, true],
  ['sheet', `:is(${PAPERS}, .tile, .stat)${LOOSE}, ${all(OWN_SHEETS)}`, 7, true],
  ['button', '.btn:not(.btn--danger, .btn--lever, td .btn, :is(.cb, [data-own], [data-session-bar]) *)', 3, true],
];
export const WAYS = KINDS.find(([kind]) => kind === 'sheet')![2];
export const BUTTONS = KINDS.find(([kind]) => kind === 'button')![2];
const ANY = KINDS.map(([, on]) => on).join(', ');
/** What nothing on it can keep clean, so neither can what comes on it later. */
const CARRIES = new RegExp(`^(?:${KINDS.filter(([, , , holds]) => !holds).map(([kind]) => kind).join('|')})$`);

/**
 * HOW WIDE A SHEET MUST BE to hold the wide drawing and the narrow one: narrower than that
 * and a browser shrinks a border picture, but not how far it hangs over the edge, and a tear
 * floats beside the sheet (paper.ts has the sizes, and the test measures it).
 */
export type Fit = 'wide' | 'narrow' | '';
export const fitOf = (width: number, height: number): Fit => (height < 60 || width < 128 ? '' : width < 424 ? 'narrow' : 'wide');

/** What a sheet is called: its own heading, or what the markup calls it. No figures, which count things and change. */
function nameOf(one: Element): string {
  const said = one.getAttribute('aria-label') ?? one.querySelector('h1, h2, h3, h4, legend, summary, caption, .t-label, .stat-label, .t-eyebrow')?.textContent ?? one.getAttribute('data-testid') ?? one.id;
  return (said || (one.matches('.btn') ? one.textContent : '') || String(one.getAttribute('class'))).replace(/[\d\s]+/g, ' ').trim();
}

/** Starts marking what is on the page, and goes on with whatever comes, until it is told to stop. `need` is told each mark that is carried, a sheet's with how wide it is: 'card', 'sheet-3/narrow'. */
export function stamp(page: HTMLElement, room: string, need: (mark: string) => void = () => {}): () => void {
  /** What stays clean, for as long as it is there. */
  const clean = new WeakSet<Element>();
  /** The way each name was worn last, so that what is closed and opened again comes back the same. */
  const before = new Map<string, number>();
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
    for (const { target, borderBoxSize: [box] } of entries) {
      const fit = fitOf(box.inlineSize, box.blockSize);
      if (target.getAttribute('data-worn-fit') !== fit) target.setAttribute('data-worn-fit', fit);
      if (fit && target.hasAttribute('data-worn')) need(`${target.getAttribute('data-worn')}/${fit}`);
    }
  });

  const onAClean = (one: Element): boolean => { for (let at: Element | null = one; at; at = at.parentElement) if (clean.has(at)) return true; return false; };

  /** One that is not worn by a sheet close to it: the five before it on the page, and the one after. */
  function wayOf(one: Element, kind: Kind, ways: number, sheets: Element[]): number {
    const name = `${room}/${kind}/${nameOf(one)}`;
    const wanted = before.get(name) ?? Math.floor(randomOf(name)() * ways);
    if (kind !== 'sheet') return wanted;
    let at = sheets.length;
    while (at > 0 && sheets[at - 1].compareDocumentPosition(one) & Node.DOCUMENT_POSITION_PRECEDING) at -= 1;
    const near = [...sheets.slice(Math.max(0, at - 5), at), ...sheets.slice(at, at + 1)].map((other) => Number(other.getAttribute('data-worn')?.slice(6)));
    sheets.splice(at, 0, one);
    let way = wanted;
    while (near.includes(way)) way = (way + 1) % ways;
    before.set(name, way);
    return way;
  }

  function wear(root: Element) {
    const found = [...(root.matches(ANY) ? [root] : []), ...root.querySelectorAll(ANY)].filter((one) => !one.hasAttribute('data-worn'));
    if (found.length === 0) return;
    const sheets = [...page.querySelectorAll("[data-worn^='sheet']")];
    for (const one of found) {
      const [kind, , ways, holds] = KINDS.find(([, on]) => one.matches(on))!;
      if (onAClean(one)) continue;
      if (isKept(one) || (holds && holdsKept(one))) { clean.add(one); continue; }
      one.setAttribute('data-worn', ways > 1 ? `${kind}-${wayOf(one, kind, ways, sheets)}` : kind);
      if (kind === 'sheet') sizes?.observe(one);
      else need(one.getAttribute('data-worn')!);
    }
  }

  const bare = (one: Element) => { sizes?.unobserve(one); one.removeAttribute('data-worn'); one.removeAttribute('data-worn-fit'); };
  /** Something it may not carry has come to it: it, whatever it stands on, and all that is on that, is clean from now on. */
  function keep(one: Element) {
    let top: Element | null = null;
    for (let at: Element | null = one; at && at !== page; at = at.parentElement) if (at.matches('[data-worn]') && !CARRIES.test(at.getAttribute('data-worn')!)) top = at;
    const all = top ?? (isKept(one) ? one : null);
    if (!all) return;
    clean.add(all);
    if (all.hasAttribute('data-worn')) bare(all);
    all.querySelectorAll('[data-worn]').forEach(bare);
  }

  const seen = new MutationObserver((records) => {
    for (const { type, target, addedNodes } of records) {
      if (type === 'childList') {
        for (const node of addedNodes) {
          if (!node.isConnected || !(target instanceof Element)) continue;
          if (bringsKept(node)) keep(target);
          if (node instanceof Element) wear(node);
        }
      } else if (type === 'characterData') {
        if (target.parentElement && bringsKept(target)) keep(target.parentElement);
      } else if (target instanceof Element) {
        if (warns(target)) keep(target);
        else if (isKept(target)) { if (target.hasAttribute('data-worn')) { clean.add(target); bare(target); } }
        else if (target.hasAttribute('data-worn') !== target.matches(ANY)) { if (target.hasAttribute('data-worn')) bare(target); else if (!clean.has(target)) wear(target); }
      }
    }
  });

  wear(page);
  seen.observe(page, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'role', 'href', 'data-kept'] });
  return () => {
    seen.disconnect(); sizes?.disconnect();
    page.querySelectorAll('[data-worn]').forEach(bare);
  };
}
