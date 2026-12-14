/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';

import { readDesignSystemCss, DESIGN_SYSTEM_ENTRY } from '../../src/design/readDesignSystemCss';
import { mmss, dialAngle } from './clock';
import { BrassButton, ChalkTray, ClassBoard, StepLine, StepNow, Stopwatch, clockShows, contactLabel, W, type ClockFace } from './index';
import { specimenHtml } from './specimen';

const REPO = join(__dirname, '..', '..', '..', '..');
const SHEET = readFileSync(join(REPO, 'design-system', 'current', 'ppbf-class-board.css'), 'utf8');
const RESOLVED = readDesignSystemCss(DESIGN_SYSTEM_ENTRY);
const PARTS = ['BrassButton', 'ChalkTray', 'ClassBoard', 'StepLine', 'StepNow', 'Stopwatch', 'specimen'].map((f) =>
  readFileSync(join(__dirname, `${f}.tsx`), 'utf8'),
);
const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('the clock says each moment in words', () => {
  const cases: [ClockFace, string[]][] = [
    [{ kind: 'before', minutes: 12 }, ['Starts in', '12', 'minutes']],
    [{ kind: 'plan', leftSeconds: 385, ofSeconds: 480 }, ['Plan time left', '6:25', 'of 8:00']],
    [{ kind: 'plan', leftSeconds: 9, ofSeconds: 300 }, ['Plan time left', '0:09', 'Last 10']],
    [{ kind: 'over', overSeconds: 35 }, ['Over plan', '+0:35', 'Next when ready']],
    [{ kind: 'round', n: 1, of: 2, leftSeconds: 145, ofSeconds: 180, rest: false }, ['Round 1 of 2', '2:25']],
    [{ kind: 'round', n: 1, of: 3, leftSeconds: 50, ofSeconds: 60, rest: true }, ['REST', '0:50']],
    [{ kind: 'round', n: 1, of: 3, leftSeconds: 8, ofSeconds: 60, rest: true }, ['REST', '0:08', 'Get ready']],
    [{ kind: 'noSetTime', sparring: true }, ['Sparring', 'You set the time', 'Tap to set rounds']],
    [{ kind: 'noSetTime' }, ['You set the time', 'Tap to set rounds']],
    [{ kind: 'after', ranSeconds: 2832, plannedSeconds: 2700 }, ['Class ran', '47:12', 'planned 45:00']],
    [{ kind: 'after', ranSeconds: 2832, plannedSeconds: null }, ['Class ran', '47:12', 'plan length not set']],
    [{ kind: 'none' }, ['No class', 'today']],
    [{ kind: 'notRead' }, ['Not read']],
  ];
  it.each(cases)('%j', (face, words) => {
    const { container } = render(<Stopwatch face={face} />);
    const text = container.querySelector('.cb-watch__face')!.textContent!;
    for (const w of words) expect(text).toContain(w);
    // the screen reader gets the same words without the needle
    for (const w of words) expect(screen.getByRole('button').getAttribute('aria-label')).toContain(w);
  });

  it('the last ten seconds of work and of the plan are red, and say so in words too', () => {
    expect(clockShows({ kind: 'plan', leftSeconds: 10, ofSeconds: 60 })).toMatchObject({ warn: true, b: 'Last 10' });
    expect(clockShows({ kind: 'plan', leftSeconds: 11, ofSeconds: 60 }).warn).toBeFalsy();
    expect(clockShows({ kind: 'round', n: 1, of: 2, leftSeconds: 5, ofSeconds: 60, rest: false })).toMatchObject({ warn: true, b: 'Last 10' });
    // rest is blue, never the red ring, and says REST
    expect(clockShows({ kind: 'round', n: 1, of: 2, leftSeconds: 5, ofSeconds: 60, rest: true })).toMatchObject({ warn: false, rest: true, a: 'REST' });
  });

  it('paused says CLASS PAUSED in words', () => {
    render(<Stopwatch face={{ kind: 'plan', leftSeconds: 200, ofSeconds: 420 }} paused />);
    expect(screen.getByRole('button')).toHaveAccessibleName(expect.stringContaining('CLASS PAUSED'));
    expect(screen.getByText('CLASS PAUSED')).toBeInTheDocument();
  });

  it('the phone bar shows the same words', () => {
    render(<Stopwatch face={{ kind: 'over', overSeconds: 35 }} variant="bar" />);
    expect(screen.getByRole('button')).toHaveTextContent('Over plan+0:35');
  });
});

describe('a failed read, or a step with no countdown, never shows a number or a clear', () => {
  it.each<ClockFace>([{ kind: 'notRead' }, { kind: 'noSetTime' }, { kind: 'noSetTime', sparring: true }, { kind: 'none' }])('%j: no digits, no hand, no ring', (face) => {
    const { container } = render(<Stopwatch face={face} />);
    expect(container.querySelector('.cb-watch__face')!.textContent).not.toMatch(/\d/);
    expect(container.querySelector('.cb-watch__hand')).toBeNull();
    expect(container.querySelector('.cb-watch__ring')).toBeNull();
  });

  it.each(['dial', 'bar'] as const)('%s: the round timer that could not be loaded says so on screen, in the class screen\'s own words', (variant) => {
    render(<Stopwatch face={{ kind: 'notRead' }} variant={variant} />);
    expect(screen.getByText('The round timer could not be loaded.')).toBeInTheDocument();
    expect(screen.getByRole('button')).toHaveAccessibleName(expect.stringContaining('The round timer could not be loaded.'));
    expect(screen.queryByText('Try again')).toBeNull(); // the part wires no retry
  });

  it.each(['dial', 'bar'] as const)('%s: an old reading stays with the time it was read and the class screen\'s words', (variant) => {
    render(<Stopwatch face={{ kind: 'round', n: 2, of: 3, leftSeconds: 64, ofSeconds: 120, rest: false }} stale={{ at: '2026-12-14T22:42:00Z' }} variant={variant} />);
    expect(screen.getByRole('button')).toHaveAccessibleName(expect.stringMatching(/^The clock\. Tap to change it\. Read 5:42 PM 1:04 .*Last reading -- the server could not be reached just now\.$/));
    expect(screen.getByText('Read 5:42 PM')).toBeInTheDocument();
    expect(screen.getByText('Last reading -- the server could not be reached just now.')).toBeInTheDocument();
  });

  it('paused and stale together still say both on the phone bar', () => {
    render(<Stopwatch face={{ kind: 'plan', leftSeconds: 60, ofSeconds: 120 }} paused stale={{ at: '2026-12-14T22:42:00Z' }} variant="bar" />);
    expect(screen.getByRole('button')).toHaveTextContent(/CLASS PAUSED.*Last reading -- the server could not be reached just now\./);
  });

  it('the running step keeps the last good step after a failed read, with the time and Try again', () => {
    render(<StepNow index={2} total={7} name="Guard" contact="none" lastRead={{ at: '2026-12-14T22:42:00Z', onRetry: () => undefined }} next={null} />);
    expect(screen.getByText(/Last read/)).toHaveTextContent('Last read 5:42 PM');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Guard' })).toBeInTheDocument();
  });

  it.each<ClockFace>([
    { kind: 'before', minutes: Number.NaN },
    { kind: 'before', minutes: -3 },
    { kind: 'plan', leftSeconds: -5, ofSeconds: 60 },
    { kind: 'plan', leftSeconds: Number.NaN, ofSeconds: 60 },
    { kind: 'plan', leftSeconds: 300, ofSeconds: 0 },
    { kind: 'over', overSeconds: Number.NaN },
    { kind: 'round', n: 1, of: 2, leftSeconds: 90, ofSeconds: 60, rest: false },
    { kind: 'after', ranSeconds: -1, plannedSeconds: 2700 },
  ])('a value it cannot show truthfully reads as Not read, with no claim around it: %j', (face) => {
    expect(clockShows(face)).toEqual(clockShows({ kind: 'notRead' }));
    for (const variant of ['dial', 'bar'] as const) {
      const { container, unmount } = render(<Stopwatch face={face} variant={variant} />);
      const btn = container.querySelector('button')!;
      expect(btn.textContent + (btn.getAttribute('aria-label') ?? '')).not.toMatch(/\d|NaN|Last 10|Plan time left|Over plan/);
      expect(container.querySelector('.cb-watch--warn, .cb-watch__hand, .cb-watch__ring')).toBeNull();
      unmount();
    }
  });

  it('helpers never invent a number', () => {
    expect(mmss(-1)).toBeNull();
    expect(mmss(Number.NaN)).toBeNull();
    expect(dialAngle(null, 12)).toBeNull();
    expect(dialAngle(3, 0)).toBeNull();
    expect(dialAngle(20, 12)).toBe(90);
  });

  it('a step with no set minutes says You set the time and shows no number (ruling 11)', () => {
    render(<ol><StepLine minutes={null} name="Sparring" open={false} /></ol>);
    const line = screen.getByRole('button');
    expect(line).toHaveTextContent('You set the time');
    expect(line.textContent).not.toMatch(/\d/);
    render(<StepNow index={0} total={2} name="Warm-up" contact="none" next={{ name: 'Sparring', minutes: null }} />);
    expect(screen.getByText(/Next:/).textContent).toBe('Next: Sparring, you set the time');
  });

  it('contact level and coach notes are optional, and leave no gap (ruling 7)', () => {
    const { container } = render(<StepNow index={0} total={1} name="Breath control" next={null} />);
    expect(container.querySelector('.cb-chip, .cb-now__cue, .cb-now__look, .cb-now__stale')).toBeNull();
    expect(container.querySelector('.cb-now__k')!.textContent).toBe('Step 1 of 1');
    expect(container.textContent).not.toMatch(/undefined|null|No contact/);
    const { container: line } = render(<ol><StepLine minutes={5} name="Warm-up" open /></ol>);
    expect(line.querySelector('.cb-step__det')).toBeNull();
    // and no control that does nothing: Full drill only when something opens it
    expect(container.querySelector('.cb-chalk-btn')).toBeNull();
    const { container: stale } = render(<StepNow index={0} total={1} name="Guard" lastRead={{ at: '2026-12-14T22:42:00Z' }} next={null} />);
    expect(stale.querySelector('button')).toBeNull();
  });

  it('a contact level it does not know is shown as it is, never as No contact', () => {
    expect(contactLabel('mystery')).toEqual({ label: 'Contact: mystery', tone: 'light' });
    expect(contactLabel('open_sparring').tone).toBe('live');
  });
});

describe('the words wait for what is real', () => {
  const allWords = JSON.stringify(Object.values(W).map((v) => (typeof v === 'function' ? (v as (...a: number[]) => string)(1, 2) : v)));

  it('a plain step says Plan time left or Over plan; Step time and Time is up wait for PR e', () => {
    expect(allWords).toContain('Plan time left');
    expect(allWords).toContain('Over plan');
    expect(allWords).not.toMatch(/Step time|Time is up/i);
  });

  it('a step the class got to is reached, never done', () => {
    render(<ChalkTray steps={[{ name: 'Warm-up', state: 'reached' }, { name: 'Guard', state: 'now' }, { name: 'Cool-down', state: 'ahead' }]} />);
    const slots = screen.getAllByRole('button');
    expect(slots[0]).toHaveAccessibleName('Step 1 of 3: Warm-up, reached');
    expect(slots[1]).toHaveAccessibleName('Step 2 of 3: Guard, now');
    expect(slots[1]).toHaveAttribute('aria-current', 'step');
    expect(slots[2]).toHaveAccessibleName('Step 3 of 3: Cool-down');
    expect(document.body.textContent + slots.map((s) => s.getAttribute('aria-label')).join()).not.toMatch(/\bdone\b/i);
  });

  it('the board draws what it is given, in order: header, alert, strip, stage, tray', () => {
    render(
      <ClassBoard title="Week 1 Monday" sub="5:30 PM" alert={<p>ALERT</p>} strip={<p>STRIP</p>} tray={<p>TRAY</p>}>
        <p>STAGE</p>
      </ClassBoard>,
    );
    expect(screen.getByRole('region', { name: 'The board' }).textContent).toBe('Week 1 Monday5:30 PMALERTSTRIPSTAGETRAY');
  });

  it('the board takes a heading level, so the coach home and the class screen keep their own h1', () => {
    const { rerender } = render(<ClassBoard title="Week 1 Monday"><p>STAGE</p></ClassBoard>);
    expect(screen.getByRole('heading', { level: 1, name: 'Week 1 Monday' })).toBeInTheDocument();
    rerender(<ClassBoard title="Week 1 Monday" level={2}><StepNow index={1} total={3} name="Jab" next={null} level={3} /></ClassBoard>);
    expect(screen.getByRole('heading', { level: 2, name: 'Week 1 Monday' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Jab' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });
});

describe('the floors (ruling 5)', () => {
  const rules = [...noComments(SHEET).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));

  it('every rule is scoped to the board', () => {
    for (const r of rules) {
      if (r.sel.startsWith('@')) continue;
      for (const s of r.sel.split(/,(?![^(]*\))/)) expect(s.trim()).toMatch(/^(\.cb\b|\.cb-)/);
    }
  });

  it('no text under 19.2px', () => {
    const px = [...noComments(SHEET).matchAll(/font(?:-size)?:[^;]*?(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    expect(px.length).toBeGreaterThan(20);
    for (const v of px) expect(v).toBeGreaterThanOrEqual(19.2);
    expect(SHEET).toMatch(/--cb-text: 19\.2px;/);
    // clock words sized by the watch: at the smallest watch the sheet sets, still 19.2px or more
    const smallest = Math.min(...[...SHEET.matchAll(/--cb-watch: (\d+)px/g)].map((m) => Number(m[1])));
    for (const [, cq] of SHEET.matchAll(/font-size: (\d+(?:\.\d+)?)cqw/g)) expect((Number(cq) * smallest) / 100).toBeGreaterThanOrEqual(19.2);
  });

  it('every control is at least 55px tall; the phone tray is the one exception, 45 wide', () => {
    expect(SHEET).toMatch(/--cb-tap: 55px;/);
    for (const cls of ['cb-tray__slot', 'cb-plate', 'cb-tab', 'cb-chalk-btn', 'cb-step__line', 'cb-watchbar']) {
      const heights = rules.filter((r) => r.sel.split(',').some((s) => s.trim() === `.${cls}`)).map((r) => r.body.match(/min-height: ([^;]+);/)?.[1]).filter(Boolean) as string[];
      expect(heights.length).toBeGreaterThan(0);
      for (const h of heights) expect(h === 'var(--cb-tap, 55px)' || Number.parseFloat(h) >= 55).toBe(true);
    }
    // tray slots never shrink under the floor: they wrap to a second row instead
    const slot = rules.find((r) => r.sel === '.cb-tray__slot')!.body;
    expect(slot).toMatch(/min-width: var\(--cb-tap, 55px\);/);
    expect(rules.find((r) => r.sel === '.cb-tray')!.body).toMatch(/flex-wrap: wrap;/);
    const slotWidths = rules.filter((r) => r.sel === '.cb-tray__slot').map((r) => r.body.match(/min-width: ([^;]+);/)?.[1]);
    expect(slotWidths).toEqual(['var(--cb-tap, 55px)', '45px']); // base, then the phone's one exception
    // outside a .cb wrapper the floors still hold: every use carries its fallback
    expect(noComments(SHEET)).not.toMatch(/var\(--cb-(tap|text)\)/);
  });

  it('keyboard focus is visible', () => {
    expect(rules.find((r) => r.sel === '.cb button:focus-visible')?.body).toMatch(/outline: 3px solid/);
  });

  it('nothing moves when the device asks for reduced motion', () => {
    const block = noComments(SHEET).match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?\})\s*\}/)?.[1] ?? '';
    expect(block).toMatch(/\.cb \*, \.cb \*::before, \.cb \*::after \{ transition: none !important; animation: none !important; \}/);
    // and that block comes last, so no later rule can bring movement back
    const after = noComments(SHEET).split('@media (prefers-reduced-motion: reduce)')[1];
    expect(after.match(/transition|animation/g)).toHaveLength(2);
    // no sweeping hand: the numbers carry the time
    expect(after).toMatch(/\.cb-watch__hand \{ visibility: hidden; \}/);
  });
});

describe('the parts are joined to the design system', () => {
  it('the sheet is reached from ppbf.css, and every cb- class the parts use is defined there', () => {
    expect(RESOLVED).toContain('THE CLASS BOARD (CHALKBOARD-1');
    const defined = new Set([...noComments(RESOLVED).matchAll(/\.(cb[\w-]*)/g)].map((m) => m[1]));
    const used = new Set(PARTS.flatMap((src) => [...src.matchAll(/\b(cb-[a-z0-9_-]+?)(?=[\s"'`}$]|--\$)/g)].map((m) => m[1])));
    expect(used.size).toBeGreaterThan(30);
    for (const c of used) if (!c.endsWith('-') && !c.endsWith('--')) expect([c, defined.has(c)]).toEqual([c, true]);
  });

  it('the parts only draw: no fetch, no timer, no state of their own (ruling 2)', () => {
    for (const src of PARTS) expect(src).not.toMatch(/\bfetch\(|setInterval|setTimeout|useState|useEffect|useReducer/);
  });

  it('the specimen page is in step with the parts', () => {
    expect(readFileSync(join(REPO, 'design-system', 'components', 'class-board.html'), 'utf8')).toBe(specimenHtml());
  });

  it('the watch is drawn as the design: brass rim, lit face, and a bell that stands still', () => {
    const { container } = render(<Stopwatch face={{ kind: 'plan', leftSeconds: 300, ofSeconds: 600 }} />);
    for (const part of ['cb-watch__brass', 'cb-watch__dial', 'cb-watch__bell']) expect(container.querySelector(`.${part}`)).not.toBeNull();
    const css = noComments(SHEET);
    expect(css).toMatch(/\.cb-watch__brass \{[^}]*radial-gradient/);
    expect(css).toMatch(/\.cb-watch__dial \{[^}]*radial-gradient/);
    expect(css).not.toMatch(/\.cb-watch__bell[^{]*\{[^}]*(animation|transition)/);
  });

  it('the word faces wrap inside the marks, and on the upright tablet the failed-read note sits beside the watch', () => {
    const css = noComments(SHEET);
    expect(css).toMatch(/\.cb-watch--word \.cb-watch__t \{[^}]*text-wrap: balance/);
    expect(css).toMatch(/\.cb-watch--word \.cb-watch__b \{[^}]*max-width: 50cqw[^}]*text-wrap: balance/);
    expect(css).toMatch(/@media \(max-width: 1000px\) and \(min-width: 700px\) \{[^@]*\.cb-side \.cb-watchbox \{[^}]*flex-direction: row/);
  });

  it('the brass plate and tabs are real buttons with their words', () => {
    render(<><BrassButton label="Start class" /><BrassButton variant="tab" label="Tap again to end" armed /></>);
    expect(screen.getByRole('button', { name: 'Start class' })).toHaveClass('cb-plate');
    expect(screen.getByRole('button', { name: 'Tap again to end' })).toHaveClass('cb-tab', 'cb-tab--armed');
  });
});
