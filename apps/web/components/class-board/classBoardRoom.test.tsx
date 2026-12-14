/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within } from '@testing-library/react';

import { GYM_SAYINGS } from '../gymSayings';
import { AlertRow, Bag, BoardMessage, CheckBeforeContact, ConnectionStrip, Dial, NameTag, PinnedNotice, Rack, SafetyTag, boardSaying } from './index';
import { specimenHtml } from './specimen';

/* CHALKBOARD-1 PR a2: the room's parts. Rulings 3, 4, 5, 7, 8 and PACKAGE.md's failed-read table. */
const SHEET = readFileSync(join(__dirname, '..', '..', '..', '..', 'design-system', 'current', 'ppbf-class-board.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const PRESS = () => undefined;
const READ = '2026-12-14T22:42:00Z'; // 5:42 PM at the gym
const KNOWN = { at: READ, stopped: ['Dee'], held: ['Jax'] };

describe('dials: a failed read is grey, has no needle and says Not read', () => {
  it('a reading shows its number in words and a needle', () => {
    const { container } = render(<Dial label="Here" reading={{ state: 'read', value: 8, of: 12 }} onPress={PRESS} />);
    expect(screen.getByRole('button')).toHaveAccessibleName('Here: 8 of 12.');
    expect(container.querySelector('.cb-dial__needle')).not.toBeNull();
  });
  it.each([{ state: 'notRead' as const }, { state: 'read' as const, value: Number.NaN, of: 12 }, { state: 'read' as const, value: 3, of: 0 }])('%j: no needle, no number', (reading) => {
    const { container } = render(<Dial label="Seats" reading={reading} />);
    expect(container.querySelector('.cb-dial__needle')).toBeNull();
    expect(container.querySelector('.cb-dial--nr')).not.toBeNull();
    expect(container.textContent).toBe('SEATSNot read');
    expect(screen.getByRole('img')).toHaveAccessibleName('Seats: could not be read.');
  });
  it('an old reading keeps a grey needle with the time it was read', () => {
    const { container } = render(<Dial label="Here" reading={{ state: 'read', value: 8, of: 12, at: READ }} />);
    expect(container.querySelector('.cb-dial--old .cb-dial__needle')).not.toBeNull();
    expect(container.textContent).toContain('Read 5:42 PM');
    expect(screen.getByRole('img')).toHaveAccessibleName('Here: 8 of 12, Read 5:42 PM.');
  });
});

describe('the bag: Not checked, never 0', () => {
  it('a failed read says Not checked with ?, never 0', () => {
    const { container } = render(<Bag count={null} onPress={PRESS} />);
    expect(container.textContent).toBe('?Not checked');
    expect(screen.getByRole('button')).toHaveAccessibleName('Needs you: not checked.');
  });
  it('red carries the ▲ glyph and says so in words: colour is never the only channel', () => {
    const { container } = render(<Bag count={4} urgent />);
    expect(container.textContent).toContain('▲4');
    expect(screen.getByRole('img')).toHaveAccessibleName('Needs you: 4. A safety report is among them.');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('alerts: kind and name only; a failed check keeps the last known row', () => {
  it('a new alert is its own row, with Open only when it opens something', () => {
    const { unmount } = render(<AlertRow alert={{ kind: 'Pain report', who: 'Cruz', count: 2 }} onOpen={PRESS} />);
    expect(screen.getByRole('alert')).toHaveTextContent('▲ 2 NEWPain report: Cruz, and 1 more');
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
    unmount();
    render(<AlertRow alert={{ kind: 'Pain report', who: 'Cruz' }} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('a failed check keeps the last known row with its time, and says it could not check', () => {
    render(<AlertRow alert={{ kind: 'Pain report', who: 'Cruz' }} failed={{ at: READ }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Last known 5:42 PM:Pain report: Cruz? Could not check for new alerts');
    expect(screen.queryByText(/NEW/)).toBeNull();
  });
  it('with nothing to show it draws nothing; a failed check alone still says so', () => {
    expect(render(<AlertRow />).container.textContent).toBe('');
    expect(render(<AlertRow failed={{}} />).container.textContent).toBe('? Could not check for new alerts');
  });
});

describe('the strip says what is true of kept taps', () => {
  it('no wifi, with the kept taps; Try again only when it retries', () => {
    const { container, unmount } = render(<ConnectionStrip state={{ kind: 'offline', since: READ, kept: 2 }} onRetry={PRESS} />);
    expect(container.textContent).toBe('No wifi since 5:42 PM. 2 taps kept, not saved yet.Try again');
    unmount();
    render(<ConnectionStrip state={{ kind: 'offline', since: null, kept: 0 }} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^No wifi\.$/);
  });
  it('back online says saved and refused from the answers, with no retry', () => {
    render(<ConnectionStrip state={{ kind: 'back', saved: 1, refused: 1 }} onRetry={PRESS} />);
    expect(screen.getByRole('status')).toHaveTextContent('Back online. 1 tap saved. 1 tap refused: look again.');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('safety tags: names only, never shown as clear', () => {
  it('a restriction is No sparring and a hold is Contact hold, your call', () => {
    render(<><SafetyTag kind="restriction" names={['Dee']} /><SafetyTag kind="hold" names={['Jax']} /></>);
    expect(screen.getByRole('group', { name: 'No sparring: Dee.' })).toHaveTextContent('▲ No sparringDee');
    expect(screen.getByRole('group', { name: 'Contact hold, your call: Jax.' })).toHaveTextContent('‖ Contact hold, your callJax');
  });
  it('eight names: two show, then a count, and every name is reachable', () => {
    const names = ['Ace', 'Bo', 'Cruz', 'Dee', 'Eli', 'Finn', 'Gia', 'Huck'];
    render(<SafetyTag kind="restriction" names={names} onPress={PRESS} />);
    const tag = screen.getByRole('button');
    expect(tag).toHaveTextContent('▲ No sparring (8)Ace, Bo +6 more');
    for (const n of names) expect(tag.getAttribute('aria-label')).toContain(n);
  });
  it('optional: nobody to name draws nothing (ruling 7)', () => {
    expect(render(<SafetyTag kind="hold" names={[]} />).container.textContent).toBe('');
  });
  it('holds not read: the last known names with their time, or Holds not read. Check before contact.', () => {
    const { unmount } = render(<SafetyTag kind="notRead" lastKnown={KNOWN} />);
    expect(screen.getByRole('group')).toHaveTextContent('? Holds not readLast known 5:42 PM: ▲ Dee, ‖ Jax');
    unmount();
    render(<SafetyTag kind="notRead" lastKnown={null} />);
    expect(screen.getByRole('group')).toHaveAccessibleName('Holds not read. Holds not read. Check before contact.');
  });
});

describe('Check before contact', () => {
  it('names who to check, marks who is not here yet, and drops nobody', () => {
    render(<CheckBeforeContact state={{ kind: 'read', stopped: ['Dee'], held: ['Jax'], notHere: ['Jax'] }} />);
    expect(document.body).toHaveTextContent('Check before contact▲ No sparring: Dee‖ Contact hold, your call: Jax (not here yet)');
  });
  it('a failed read keeps the last known names, says it could not check, and offers Try again only when it retries', () => {
    const { unmount } = render(<CheckBeforeContact state={{ kind: 'failed', lastKnown: KNOWN }} onRetry={PRESS} />);
    expect(screen.getByRole('status')).toHaveTextContent('Could not check holdsLast known 5:42 PM: ▲ Dee, ‖ JaxTry again');
    unmount();
    render(<CheckBeforeContact state={{ kind: 'failed', lastKnown: null }} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^Holds not read\. Check before contact\.$/);
  });
  it('with nobody to check it draws nothing', () => {
    expect(render(<CheckBeforeContact state={{ kind: 'read', stopped: [], held: [] }} />).container.textContent).toBe('');
  });
});

describe('name tags: Here only when the server saved it (ruling 3)', () => {
  const face = (c: HTMLElement) => ({
    front: c.querySelector('.cb-tag__front')!,
    back: c.querySelector('.cb-tag__back')!,
  });
  it.each([
    ['saving', 'Saving'],
    ['kept', 'Kept, not saved yet'],
    ['refused', 'Refused: look again'],
    ['away', 'Not here yet'],
  ] as const)('%s shows the back of the tag: %s', (presence, words) => {
    const { container } = render(<NameTag name="Ace" presence={presence} onPress={PRESS} />);
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'false');
    expect(face(container).back).toHaveTextContent(`Ace${words}`);
    expect(face(container).front).toHaveAttribute('aria-hidden', 'true');
  });
  it('here shows Here; a flag is optional and shows only when given (ruling 7)', () => {
    const { container } = render(<NameTag name="Ace" presence="here" onPress={PRESS} />);
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
    expect(face(container).front).toHaveTextContent('Ace✓ Here');
    expect(container.textContent).not.toMatch(/hold|sparring/i);
  });
  it('holds not read: never a clear Here', () => {
    const { container, unmount } = render(<NameTag name="Ace" presence="here" flagsRead={false} />);
    expect(face(container).front).toHaveTextContent('Ace✓ Here, ? hold');
    unmount();
    const { container: dee } = render(<NameTag name="Dee" presence="here" flag="restriction" flagsRead={false} />);
    expect(face(dee).front).toHaveTextContent('Dee▲ Last known');
  });
  it('with no press it is not a button', () => {
    render(<NameTag name="Ace" presence="here" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('rack, notices and the board message', () => {
  it('a rack count that was not read says Not read, never 0; with nobody due it says so', () => {
    const { unmount } = render(<Rack here={null} of={null}><NameTag name="Ace" presence="away" /></Rack>);
    expect(screen.getByRole('region')).toHaveAccessibleName("Who's here: Not read");
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(1);
    unmount();
    render(<Rack here={0} of={0} />);
    expect(screen.getByText('Nobody is due today. Anyone who walks in shows up here.')).toBeInTheDocument();
  });
  it('notices that never loaded say so, and are not a button', () => {
    render(<PinnedNotice text={null} index={0} onPress={PRESS} />);
    expect(screen.getByText('Notices could not be read')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('a number that was not read says Not read, never 0', () => {
    const { container } = render(<BoardMessage heading="Week 1 Monday is done" numbers={[{ value: '8 of 12', label: 'were here' }, { value: null, label: 'still need you' }]} />);
    expect(container.querySelector('.cb-msg__big')).toHaveTextContent('8 of 12were hereNot readstill need you');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Week 1 Monday is done');
  });
  it('a day with nothing to show: the saying, then the status line (ruling 8)', () => {
    const { container } = render(<BoardMessage heading="No class today" level={3} saying={{ line: 'CHECK IN. THEN WORK.' }} line="Next class: Week 1 Wednesday." />);
    expect(container.textContent).toBe('CHECK IN. THEN WORK.No class todayNext class: Week 1 Wednesday.');
    expect(screen.getByRole('heading', { level: 3 })).toBeInTheDocument();
  });
});

describe('the saying is picked the way the members\' chalkboard picks it (ruling 8)', () => {
  it('library unread or empty: the gym\'s own line, with no speaker; the same seed gives the same line', () => {
    const a = boardSaying(null, 'board-1');
    expect(GYM_SAYINGS.map((s) => s.line)).toContain(a!.line);
    expect(a!.by).toBeUndefined();
    expect(boardSaying([], 'board-1')).toEqual(a);
  });
  it('a library quote carries who said it', () => {
    const q = boardSaying([{ quote_text: 'Keep your hands up.', speaker: 'A coach', shown: ['anywhere'] }], 'board-1');
    expect(q).toEqual({ line: 'Keep your hands up.', by: 'A coach' });
  });
});

describe('the room on the specimen page', () => {
  const page = specimenHtml();
  it('shows every state the brief lists', () => {
    for (const id of ['before', 'many', 'before-fail', 'run', 'rest', 'ten', 'over', 'spar', 'stale', 'alert', 'wifi', 'fail', 'after', 'none', 'unread']) expect(page).toContain(`id="${id}"`);
  });
  it('sixteen names, eight flagged, and every flagged name is reachable from the header', () => {
    const many = page.slice(page.indexOf('id="many"'), page.indexOf('id="before-fail"'));
    expect(many.match(/class="cb-tag[ "]/g)).toHaveLength(16);
    const header = [...many.matchAll(/class="cb-stag[^"]*" aria-label="([^"]*)"/g)].map((m) => m[1]).join(' ');
    for (const n of ['Ace', 'Bo', 'Cruz', 'Dee', 'Eli', 'Finn', 'Gia', 'Huck']) expect(header).toContain(n);
  });
});

describe('the room keeps the floors (ruling 5)', () => {
  const rules = [...SHEET.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  it('every button in the room sets its text size, so none falls to the browser\'s 13px', () => {
    expect(SHEET).not.toMatch(/\.cb-[a-z_-]+ button\b/); // a class of their own, which the kiosk floor's guard accepts
    for (const sel of ['.cb-alert__open', '.cb-strip__retry']) {
      const sized = rules.some((r) => r.sel.split(',').some((x) => x.trim() === sel) && /font-size: /.test(r.body));
      expect(`${sel}: ${sized}`).toBe(`${sel}: true`);
    }
  });
  it('the room\'s controls are at least 55px tall', () => {
    for (const sel of ['.cb-stag', '.cb-alert__open', '.cb-strip__retry', '.cb-dial', '.cb-bag', '.cb-tag', '.cb-notice']) {
      const heights = rules.filter((r) => r.sel.split(',').some((s) => s.trim() === sel)).map((r) => r.body.match(/min-height: ([^;]+);/)?.[1]).filter(Boolean) as string[];
      expect(heights.length).toBeGreaterThan(0);
      for (const h of heights) expect(h === 'var(--cb-tap, 55px)' || Number.parseFloat(h) >= 55).toBe(true);
    }
  });
});
