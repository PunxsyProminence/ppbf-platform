/**
 * @jest-environment jsdom
 */
import fs from 'node:fs';
import path from 'node:path';
import { readDesignSystemCss, DESIGN_SYSTEM_ENTRY } from './readDesignSystemCss';

/**
 * UI WALK 2026-12-23, U-03, U-04 AND U-05: the inks, grounds and edges, read
 * out of the components and the sheets and computed (WCAG 2.x). 4.5:1 for
 * text (1.4.3), 3:1 for a control's boundary (1.4.11).
 */

const read = (file: string) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8').replace(/\r\n/g, '\n');
const CSS = readDesignSystemCss(DESIGN_SYSTEM_ENTRY).replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '');

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
function luminance(colour: Rgb): number {
  const [r, g, b] = colour.map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Every rule whose selector list holds `selector`, joined. */
function rules(selector: string): string {
  return [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => m[1].split(/,\s*\n/).some((s) => s.trim() === selector))
    .map((m) => m[2])
    .join('\n');
}
/** A token as the athlete's locker resolves it: its own ramp first, then :root. */
function token(name: string): Rgb {
  const pattern = new RegExp(String.raw`(?:^|[;\s{])${name}\s*:\s*(#[0-9a-fA-F]{6})\b`);
  const found = rules('.ge-locker').match(pattern) ?? CSS.match(pattern);
  if (!found) throw new Error(`token ${name} not found`);
  return rgb(found[1]);
}
const hexes = (body: string): Rgb[] => (body.match(/#[0-9a-fA-F]{6}\b/g) ?? []).map(rgb);

describe('U-03: the athlete paper cards', () => {
  const SOURCES = [read('components/AthleteAchievements.tsx'), read('components/PersonalGoalBoard.tsx')];
  /* The .pap--card shell stops (legacy sheet, .pap--card): what a tint lies on. */
  const SHELL = [rgb('#FBF7EA'), rgb('#EDE4CC')];

  /** The athlete-side tiles: every quoted class string that states a ground and is not a family arm. */
  const tiles = SOURCES.flatMap((source) =>
    [...source.matchAll(/["']((?:[^"'\n]*\s)?bg-(?:\[var\(--[a-z0-9-]+\)\]|\[rgba\(0,0,0,\.\d+\)\])[^"'\n]*text-\[color:var\(--[a-z0-9-]+\)\][^"'\n]*)["']/g)]
      .map((m) => m[1]));

  /* 5, not 4.5: the card's ageing overlay lies over its tiles. --card-ink-muted on
     --paper-2 computes 4.75 and rendered 4.35 (headless Edge, 2026-12-24). */
  const PAPER_TILE_FLOOR = 5;

  it('finds the milestone, mentorship, goal and program tiles', () => {
    expect(tiles.length).toBeGreaterThanOrEqual(6);
  });

  it('every tile ink clears 4.5:1 on its own ground, with room for the card overlay', () => {
    const low: string[] = [];
    for (const tile of tiles) {
      const ink = tile.match(/text-\[color:var\((--[a-z0-9-]+)\)\]/)![1];
      const solid = tile.match(/bg-\[var\((--[a-z0-9-]+)\)\]/)?.[1];
      const wash = Number(tile.match(/bg-\[rgba\(0,0,0,(\.\d+)\)\]/)?.[1] ?? 0);
      const grounds = solid ? [token(solid)] : SHELL.map((s) => s.map((c) => c * (1 - wash)) as Rgb);
      const ratio = Math.min(...grounds.map((ground) => contrast(token(ink), ground)));
      if (ratio < (solid?.startsWith('--paper') ? PAPER_TILE_FLOOR : 4.5)) low.push(`${ink} on ${solid ?? `black ${wash} over the card`}: ${ratio.toFixed(2)}`);
    }
    expect(low).toEqual([]);
  });

  it('the working goal reads on its own tile', () => {
    const board = SOURCES[1];
    const tile = board.match(/className="([^"]*p-\[var\(--s4\)\])"\s*>\s*<p[^>]*>\{goal\.title\}/)![1];
    const wash = Number(tile.match(/bg-\[rgba\(0,0,0,(\.\d+)\)\]/)?.[1] ?? 0);
    const solid = tile.match(/bg-\[var\((--[a-z0-9-]+)\)\]/)?.[1];
    const grounds = solid ? [token(solid)] : SHELL.map((s) => s.map((c) => c * (1 - wash)) as Rgb);
    const inks = [
      board.match(/text-\[color:var\((--[a-z0-9-]+)\)\][^"]*">\{goal\.title\}/)![1],
      board.match(/className="mt-\[var\(--s2\)\] text-\[length:var\(--t-md\)\] text-\[color:var\((--[a-z0-9-]+)\)\][^"]*"/)![1],
    ];
    for (const ink of inks) {
      for (const ground of grounds) expect(contrast(token(ink), ground)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('the save line reads on the card', () => {
    const ink = SOURCES[0].match(/text-\[color:var\((--[a-z0-9-]+)\)\]" role="status">/)![1];
    expect(contrast(token(ink), SHELL[1])).toBeGreaterThanOrEqual(4.5);
  });

  it('"I did it" and Undo do not wear the leather ghost face on paper', () => {
    const source = SOURCES[0];
    const buttons = [...source.matchAll(/className="(btn[^"]*)"\s*>\s*(?:I did it|\{state\.undoing)/g)].map((m) => m[1]);
    expect(buttons).toHaveLength(2);
    expect(buttons.filter((classes) => classes.includes('btn--ghost'))).toEqual([]);
  });

  it('nor do Try again and Show older: the athlete arm of PAPER_BTN is the plain face', () => {
    const source = SOURCES[0];
    const [, family, athlete] = source.match(/function PAPER_BTN\(isFamily: boolean\): string \{\s*return isFamily \? '([^']*)' : '([^']*)';/)!;
    expect(athlete.split(' ')).toEqual(['btn']);
    expect(family).toContain('btn--ghost');
    expect(source).toMatch(/onClick=\{\(\) => void load\(\)\} className=\{`\$\{PAPER_BTN\(isFamily\)\} [^`]*`\}>\s*Try again/);
    expect(source).toMatch(/className=\{`\$\{PAPER_BTN\(isFamily\)\} [^`]*`\}\s*disabled=\{[^}]*\}\s*onClick=\{\(\) => void showOlder\(\)\}/);
  });

  it('the face they do wear reads at 4.5:1 in the locker', () => {
    const face = rules('.ge-locker .btn');
    const ink = token(face.match(/(?:^|[;\s])color:\s*var\((--[a-z0-9-]+)\)/)![1]);
    const stops = hexes(face);
    expect(stops.length).toBeGreaterThan(1);
    for (const stop of stops) expect(contrast(ink, stop)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('U-04: the class question on /coach/class', () => {
  const PAGE = read('app/coach/class/page.tsx');
  // The new look stands it on the house look's opaque paper (.mat-paper, checked in houseLookSheet.test.ts); this reads the old one.
  const section = PAGE.match(/<section aria-label="Start a session" className=\{newLook \? `mat-paper \$\{own\.start\}` : '([^']*)'\}/)?.[1] ?? '';

  it('stands on an opaque backing, not on the brick photo, and reads there', () => {
    const ground = section.match(/(?:^|\s)bg-\[var\((--[a-z0-9-]+)\)\]/)?.[1];
    expect(ground).toBeDefined();
    const legend = token(rules('.t-label').match(/(?:^|[;\s])color:\s*var\((--[a-z0-9-]+)\)/)![1]);
    expect(contrast(legend, token(ground!))).toBeGreaterThanOrEqual(4.5);
    for (const ink of ['--bone-200', '--bone-300', '--brass-300']) {
      expect(contrast(token(ink), token(ground!))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('U-05: How I feel and End training', () => {
  /* The grounds those controls stand on: the check-in's steel well, and the
     brown leather of My Corner's End training panel. */
  const grounds = () => [
    ...hexes(rules('.ge-locker .mat-leather--raised')),
    ...hexes(rules('.athlete-corner__wide:not(.athlete-corner__panel):not(:empty)')),
  ];
  const edge = () => {
    const body = rules('.ge-locker .locker-controls :is(.btn, .input, .select, .textarea)');
    const name = body.match(/border:\s*2px solid var\((--[a-z0-9-]+)\)/)?.[1];
    if (!name) throw new Error('no edge rule for .locker-controls');
    return token(name);
  };

  it('reads both panels', () => {
    expect(grounds().length).toBeGreaterThanOrEqual(6);
  });

  it('gives every control a boundary at 3:1 or better on both panels', () => {
    for (const ground of grounds()) expect(contrast(edge(), ground)).toBeGreaterThanOrEqual(3);
  });

  it('paints the main action in a brass face: dark ink at 4.5:1, the face at 3:1 on the panel', () => {
    const body = rules('.ge-locker .locker-controls .btn.btn--main');
    const ink = token(body.match(/(?:^|[;\s])color:\s*var\((--[a-z0-9-]+)\)/)![1]);
    const stops = [...body.match(/linear-gradient\([^;]*;/)![0].matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => token(m[1]));
    expect(stops).toHaveLength(3);
    for (const stop of stops) {
      expect(contrast(ink, stop)).toBeGreaterThanOrEqual(4.5);
      for (const ground of grounds()) expect(contrast(stop, ground)).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps a chosen answer readable on the gradient the sheet actually paints', () => {
    const body = rules('.ge-locker .locker-controls .btn[aria-pressed="true"]');
    const ink = token(body.match(/(?:^|[;\s])color:\s*var\((--[a-z0-9-]+)\)/)![1]);
    const gradient = body.match(/linear-gradient\([^;]*;/)![0];
    const stops = [...gradient.matchAll(/var\((--[a-z0-9-]+)\)|(#[0-9a-fA-F]{6})\b/g)].map((m) => (m[1] ? token(m[1]) : rgb(m[2])));
    expect(stops.length).toBeGreaterThanOrEqual(2);
    for (const stop of stops) expect(contrast(ink, stop)).toBeGreaterThanOrEqual(4.5);
  });

  it('is worn by the two forms and their main actions', () => {
    const panel = read('components/AthleteCheckInPanel.tsx');
    const workspace = read('components/AthleteWorkspace.tsx');
    /* The open form only: the saved card's body-mass and baseline controls share PANEL_RAISED_CLASS. */
    expect(panel.match(/locker-controls/g)).toHaveLength(1);
    expect(panel).toMatch(/<div className=\{`locker-controls \$\{PANEL_RAISED_CLASS\} [^`]*`\}>\s*<h3 ref=\{headingRef\}/);
    expect(panel).toMatch(/className="btn btn--main btn--kiosk[^"]*"\s*>\s*\{saving \?/);
    expect(workspace).toMatch(/<div className="locker-controls [^"]*">\s*\{note \?/);
    expect(workspace).toMatch(/className="btn btn--main btn--kiosk">\s*End training/);
    expect(workspace).toMatch(/className="btn btn--main btn--kiosk[^"]*"\s*>\s*\{isCheckingOut \?/);
  });
});

describe('the other words on the athlete paper cards', () => {
  /* The darkest point of the paper card, as achievementsPaperLabelInk.test.ts takes it. */
  const PAPER = rgb('#CFB88F');
  const SHELL_FOOT = rgb('#EDE4CC');
  const inkOf = (selector: string) => {
    const found = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => m[1].split(',').some((s) => s.trim() === selector))
      .map((m) => m[2].match(/(?:^|[;\s])color:\s*var\((--[a-z0-9-]+)\)/)?.[1])
      .filter(Boolean);
    return token(found[found.length - 1]!);
  };

  it('"Older ones are shown." takes the muted card ink on the athlete card', () => {
    const line = read('components/AthleteAchievements.tsx')
      .match(/\{olderShown \? <p role="status" className=\{isFamily \? '[^']*' : '([^']*)'\}>Older ones are shown\./)![1];
    const ink = line.match(/text-\[color:var\((--[a-z0-9-]+)\)\]/)![1];
    expect(contrast(token(ink), SHELL_FOOT)).toBeGreaterThanOrEqual(4.5);
  });

  it('"Reading the record..." reads on the card', () => {
    expect(contrast(inkOf('.tcard .working'), PAPER)).toBeGreaterThanOrEqual(4.5);
  });

  it('the goal card headings and field labels wear the card ink', () => {
    const board = read('components/PersonalGoalBoard.tsx');
    const labels = [...board.matchAll(/<(?:label htmlFor="[^"]*"|h4) className="(t-label[^"]*)"/g)].map((m) => m[1]);
    expect(labels).toHaveLength(5);
    expect(labels.filter((classes) => !classes.split(' ').includes('card-ink-label'))).toEqual([]);
    expect(contrast(inkOf('.t-label.card-ink-label'), PAPER)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('a focused check-in or check-out field', () => {
  const border = (selector: string) => rules(selector).match(/border(?:-color)?:[^;]*var\((--[a-z0-9-]+)\)/)?.[1];

  it('changes its border from the resting one and keeps the brass ring', () => {
    const resting = border('.ge-locker .locker-controls :is(.btn, .input, .select, .textarea)');
    const focused = border('.ge-locker .locker-controls :is(.input, .select, .textarea):focus');
    expect(focused).toBeDefined();
    expect(token(focused!)).not.toEqual(token(resting!));
    for (const ground of [...hexes(rules('.ge-locker .mat-leather--raised')), ...hexes(rules('.athlete-corner__wide:not(.athlete-corner__panel):not(:empty)'))]) {
      expect(contrast(token(focused!), ground)).toBeGreaterThanOrEqual(3);
    }
    expect(CSS).toMatch(/\.input:focus, \.select:focus, \.textarea:focus \{[^}]*box-shadow:[^;}]*var\(--focus\)/);
  });
});

/** Every translucent `rgba()` in a rule, as [colour, alpha]. */
const washes = (body: string) => [...body.matchAll(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d*\.?\d+)\s*\)/g)]
  .map((m) => ({ colour: [Number(m[1]), Number(m[2]), Number(m[3])] as Rgb, alpha: Number(m[4]) }));

describe('the "More reads" link on the coach board', () => {
  it('reads on the board leather with its highlight laid over the lightest stop', () => {
    const link = read('components/CoachNeedsYouStrip.tsx').match(/href="\/coach\/intelligence" className=\{`([^`]*)`\}/)![1];
    const ink = link.match(/text-\[color:var\((--[a-z0-9-]+)\)\]/)?.[1];
    expect(ink).toBeDefined();
    const panel = rules('.coach-floor-focus__panel');
    const leather = hexes(panel);
    /* Only a wash lighter than the leather can lower the ratio of a light ink. */
    const highlights = washes(panel.match(/background-image:[^;]*;/)![0]).filter((w) => luminance(w.colour) > 0.5);
    expect(leather.length).toBeGreaterThan(0);
    expect(highlights.length).toBeGreaterThan(0);
    for (const stop of leather) {
      const lit = highlights.reduce((ground, w) => ground.map((c, i) => c * (1 - w.alpha) + w.colour[i] * w.alpha) as Rgb, stop);
      expect(contrast(token(ink!), lit)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('the programme buttons under the card ageing overlay', () => {
  /* .age-1::before multiplies over the whole card, ink and face alike. Each of its
     gradients is taken at its strongest stop, the two together: the aged corner. */
  const overlay = [...rules('.age-1::before').matchAll(/(?:radial|linear)-gradient\((?:[^()]|\([^()]*\))*\)/g)]
    .map((layer) => washes(layer[0]).sort((a, b) => b.alpha - a.alpha)[0]);
  const aged = (colour: Rgb) => overlay.reduce(
    (under, w) => under.map((c, i) => c * (1 - w.alpha + (w.alpha * w.colour[i]) / 255)) as Rgb, colour);
  const source = read('components/AthleteAchievements.tsx');
  const states = source.match(/\+ \(program === option\s*\? '([^']*)'\s*: '([^']*)'\)/)!;

  it('finds the two overlay gradients', () => {
    expect(overlay.map((w) => w.alpha)).toEqual([0.26, 0.16]);
  });

  it.each([['selected', 1], ['unselected', 2]])('%s reads at 4.5:1 after the overlay', (_name, index) => {
    const classes = states[index as number];
    const ink = token(classes.match(/text-\[color:var\((--[a-z0-9-]+)\)\]/)![1]);
    const face = token(classes.match(/bg-\[var\((--[a-z0-9-]+)\)\]/)![1]);
    expect(contrast(aged(ink), aged(face))).toBeGreaterThanOrEqual(4.5);
  });
});

/** The rules outside any at-rule, in source order: what applies unlayered on a screen. */
function topLevelRules(css: string): { selector: string; body: string }[] {
  const found: { selector: string; body: string }[] = [];
  let depth = 0;
  let head = '';
  let body = '';
  for (const char of css.replace(/@(?:import|charset)[^;{]*;/g, '')) {
    if (char === '{') {
      depth += 1;
      if (depth === 1) continue;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        if (!head.trim().startsWith('@')) found.push({ selector: head.trim(), body });
        head = '';
        body = '';
        continue;
      }
    }
    if (depth === 0) head += char;
    else body += char;
  }
  return found;
}
/** Classes, attributes and pseudo-classes, then elements. No id selector reaches these buttons. */
function weight(selector: string): number {
  const plain = selector.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, '').replace(/:(?:is|not)\(/g, ' (');
  const classes = plain.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/g)?.length ?? 0;
  const elements = plain.replace(/\.[\w-]+|\[[^\]]*\]|::?[\w-]+/g, '').match(/(?:^|[\s>+~(])[a-z]+/g)?.length ?? 0;
  return classes * 100 + elements;
}
/** The box-shadow the cascade gives `element`, at rest or keyboard-focused. */
function paintedShadow(element: Element, focused: boolean): string {
  let won = { weight: -1, value: '' };
  for (const rule of topLevelRules(CSS)) {
    const value = rule.body.match(/(?:^|;)\s*box-shadow\s*:\s*([^;]+)/)?.[1].trim();
    if (!value) continue;
    for (const selector of rule.selector.split(/,(?![^(]*\))/).map((s) => s.trim())) {
      if (/::|:(?:hover|active|disabled|focus-within)|:focus(?!-visible)/.test(selector)) continue;
      if (!focused && selector.includes(':focus-visible')) continue;
      let matches = false;
      try { matches = element.matches(selector.replace(/:focus-visible/g, '') || '*'); } catch { matches = false; }
      if (matches && weight(selector) >= won.weight) won = { weight: weight(selector), value };
    }
  }
  return won.value;
}

describe('the chosen programme', () => {
  const source = read('components/AthleteAchievements.tsx');
  const base = source.match(/'(ach-program [^']*)'\s*\+ \(program === option/)?.[1] ?? '';
  const chosen = source.match(/\+ \(program === option\s*\? '([^']*)'/)![1];
  const button = (pressed: boolean) => {
    document.body.innerHTML = '<div class="ge-locker"><section class="pap pap--card tcard"><button></button></section></div>';
    const element = document.querySelector('button')!;
    element.className = `${base} ${chosen}`;
    element.setAttribute('aria-pressed', String(pressed));
    return element;
  };

  it.each([['at rest', false], ['focused', true]])('paints its ring in the real cascade, %s', (_name, focused) => {
    const painted = paintedShadow(button(true), focused as boolean);
    expect(painted).toContain('inset 0 0 0 3px var(--hide-950)');
    if (focused) expect(painted).toContain('var(--focus)');
  });

  it('gives the unchosen one no ring, and the ring clears 3:1 against the chosen fill', () => {
    expect(paintedShadow(button(false), false)).not.toContain('--hide-950');
    const face = chosen.match(/bg-\[var\((--[a-z0-9-]+)\)\]/)![1];
    expect(contrast(token('--hide-950'), token(face))).toBeGreaterThanOrEqual(3);
  });
});

describe('the goal card on the floor', () => {
  const board = read('components/PersonalGoalBoard.tsx');

  it('gives Undo the plain face, not the leather ghost', () => {
    const undo = board.match(/aria-label=\{`Undo "\$\{goal\.title\}"`\}\s*className="([^"]*)"/)![1];
    expect(undo.split(' ')).toContain('btn');
    expect(undo).not.toContain('btn--ghost');
  });

  /* jsdom lays nothing out, so the class is what can be held. */
  it('lets an athlete\'s own words wrap, however long one word is', () => {
    const wraps = '[overflow-wrap:anywhere]';
    const title = board.match(/<p className="([^"]*)">\{goal\.title\}<\/p>/)![1];
    const why = board.match(/className="([^"]*)"\s*style=\{\{ fontFamily: 'var\(--font-hand\)' \}\}\s*>\s*\{goal\.why_it_matters\}/)![1];
    const done = board.match(/className=\{\s*'([^']*)'\s*\+ \(pressed === `goal:/)![1];
    for (const classes of [title, why, done]) expect(classes.split(' ')).toContain(wraps);
  });

  it('wraps the title again on the "You did it" line', () => {
    expect(board).toMatch(/<b className="\[overflow-wrap:anywhere\]">\{pressedGoal\.title\}<\/b>/);
  });

  it('sets no type below --t-md: the athlete pages are a kiosk surface (Law 5)', () => {
    expect(read('app/athlete/layout.tsx')).toContain('data-surface="kiosk"');
    expect(board.match(/var\(--t-(?:sm|xs)\)|\btext-(?:xs|sm|base)\b/g)).toBeNull();
    expect(board.match(/text-\[length:var\(--t-md\)\]/g)!.length).toBeGreaterThanOrEqual(3);
  });
});
