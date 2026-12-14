/**
 * @jest-environment jsdom
 */
import '@testing-library/jest-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';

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
  it.each([{ state: 'notRead' as const }, { state: 'read' as const, value: Number.NaN, of: 12 }, { state: 'read' as const, value: -2, of: 12 }, { state: 'read' as const, value: 2.5, of: 12 }])('%j: no needle, no number', (reading) => {
    const { container } = render(<Dial label="Seats" reading={reading} />);
    expect(container.querySelector('.cb-dial__needle')).toBeNull();
    expect(container.querySelector('.cb-dial--nr')).not.toBeNull();
    expect(container.textContent).toBe('SEATSNot read');
    expect(screen.getByRole('img')).toHaveAccessibleName('Seats: could not be read.');
  });
  it.each([
    [0, 0, '0 of 0', -90],
    [3, 0, '3 of 0', 90],
  ])('a true %s of %s is a reading: needle drawn, "%s"', (value, of, words, angle) => {
    const { container } = render(<Dial label="Here" reading={{ state: 'read', value, of }} />);
    expect(container.querySelector('.cb-dial--nr')).toBeNull();
    expect(container.textContent).toContain(words);
    expect((container.querySelector('.cb-dial__needle') as HTMLElement).style.transform).toBe(`rotate(${angle}deg)`);
  });
  it('an old reading keeps a grey needle with the time it was read', () => {
    const { container } = render(<Dial label="Here" reading={{ state: 'read', value: 8, of: 12, at: READ }} />);
    expect(container.querySelector('.cb-dial--old .cb-dial__needle')).not.toBeNull();
    expect(container.textContent).toContain('Read 5:42 PM');
    expect(screen.getByRole('img')).toHaveAccessibleName('Here: 8 of 12, Read 5:42 PM.');
  });
  it('an old reading whose time cannot be read still looks old', () => {
    const { container } = render(<Dial label="Here" reading={{ state: 'read', value: 8, of: 12, at: 'not a time' }} />);
    expect(container.querySelector('.cb-dial--old')).not.toBeNull();
    expect(container.textContent).toContain('Last reading');
  });
});

describe('the bag: Not checked, never 0', () => {
  it('a failed read says Not checked with ?, never 0', () => {
    const { container } = render(<Bag count={null} onPress={PRESS} />);
    expect(container.textContent).toBe('?Not checked');
    expect(screen.getByRole('button')).toHaveAccessibleName('Needs you: not checked.');
  });
  it.each([Number.NaN, -2, 1.5])('a count of %s is not a reading', (count) => {
    const { container } = render(<Bag count={count} />);
    expect(container.textContent).toBe('?Not checked');
  });
  it('red carries the ▲ glyph and says so in words: colour is never the only channel', () => {
    const { container } = render(<Bag count={4} urgent />);
    expect(container.textContent).toContain('▲4');
    expect(screen.getByRole('img')).toHaveAccessibleName('Needs you: 4. A safety report is among them.');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('alerts: kind and name only; a failed check keeps the last known row', () => {
  it('a kind the board does not know, or a bad count, is never printed as data', () => {
    render(<AlertRow alert={{ kind: 'note text' as 'pain', who: 'Cruz', count: Number.NaN }} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/^▲ NEWCruz$/);
  });
  it('a new alert is its own row, with Open only when it opens something', () => {
    const { unmount } = render(<AlertRow alert={{ kind: 'pain', who: 'Cruz', count: 2 }} onOpen={PRESS} />);
    expect(screen.getByRole('alert')).toHaveTextContent('▲ 2 NEWPain report: Cruz, and 1 more');
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
    unmount();
    render(<AlertRow alert={{ kind: 'pain', who: 'Cruz' }} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('a failed check keeps the last known row with its time, and says it could not check', () => {
    render(<AlertRow alert={{ kind: 'pain', who: 'Cruz' }} failed={{ at: READ }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Last known 5:42 PM:Pain report: Cruz? Could not check for new alerts');
    expect(screen.queryByText(/NEW/)).toBeNull();
  });
  it('a failed check with no time still never calls the old row NEW', () => {
    render(<AlertRow alert={{ kind: 'escalation', who: 'Bo' }} failed={{}} />);
    expect(screen.getByRole('status')).toHaveTextContent('Last known:Escalation: Bo? Could not check for new alerts');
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
  it('a failed read says Nobody is marked fine only when it was about people', () => {
    const { unmount } = render(<ConnectionStrip state={{ kind: 'readFailed', what: 'Readings', aboutPeople: true }} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^Readings could not be read\. Nobody is marked fine\.$/);
    unmount();
    render(<ConnectionStrip state={{ kind: 'readFailed', what: 'Notices' }} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^Notices could not be read\.$/);
  });
  it('back online says saved and refused from the answers, with no retry', () => {
    render(<ConnectionStrip state={{ kind: 'back', saved: 1, refused: 1 }} onRetry={PRESS} />);
    expect(screen.getByRole('status')).toHaveTextContent('Back online. 1 tap saved. 1 tap refused: look again.');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('safety tags: names only, never shown as clear', () => {
  it('a restriction is No sparring and a hold is Training hold, your call', () => {
    render(<><SafetyTag kind="restriction" names={['Dee']} /><SafetyTag kind="hold" names={['Jax']} /></>);
    expect(screen.getByRole('group', { name: 'No sparring: Dee.' })).toHaveTextContent('▲ No sparringDee');
    expect(screen.getByRole('group', { name: 'Training hold, your call: Jax.' })).toHaveTextContent('‖ Training hold, your callJax');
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
  it.each([
    ['both', 'Holds and restrictions not read', '▲ No sparring: Dee; ‖ Training hold, your call: Jax'],
    ['holds', 'Holds not read', '‖ Training hold, your call: Jax'],
    ['restrictions', 'Restrictions not read', '▲ No sparring: Dee'],
  ] as const)('%s not read: says which, and the last known names of only that, with their time', (what, head, names) => {
    const { unmount } = render(<SafetyTag kind="notRead" what={what} lastKnown={KNOWN} />);
    expect(screen.getByRole('group')).toHaveTextContent(new RegExp(`^\\? ${head}Last known 5:42 PM: ${names.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    unmount();
    render(<SafetyTag kind="notRead" what={what} lastKnown={null} />);
    expect(screen.getByRole('group')).toHaveAccessibleName(`${head}. Check before contact.`);
  });
  it.each([
    ['both', 'nobody flagged'],
    ['holds', 'no holds'],
    ['restrictions', 'no restrictions'],
  ] as const)('last known with nobody flagged names the same thing (%s): %s', (what, words) => {
    render(<SafetyTag kind="notRead" what={what} lastKnown={{ at: READ, stopped: [], held: [] }} />);
    expect(screen.getByRole('group')).toHaveTextContent(`Last known 5:42 PM: ${words}`);
  });
});

describe('Check before contact', () => {
  it('names who to check, marks who is not here yet, and drops nobody', () => {
    render(<CheckBeforeContact state={{ kind: 'read', stopped: ['Dee'], held: ['Jax'], notHere: ['Jax'] }} />);
    expect(document.body).toHaveTextContent('Check before contact▲ No sparring: Dee‖ Training hold, your call: Jax (not here yet)');
  });
  it('a failed read keeps the last known names, says it could not check, and offers Try again only when it retries', () => {
    const { unmount } = render(<CheckBeforeContact state={{ kind: 'failed', what: 'both', lastKnown: KNOWN }} onRetry={PRESS} />);
    expect(screen.getByRole('status')).toHaveTextContent('Could not check holds and restrictionsLast known 5:42 PM: ▲ No sparring: Dee; ‖ Training hold, your call: JaxTry again');
    expect(screen.getByRole('status')).toHaveClass('cb-check--failed'); // the compact layout: Try again beside the words, the last known line smaller
    expect(screen.getByText(/^Last known 5:42 PM/)).toHaveClass('cb-check__known');
    unmount();
    render(<CheckBeforeContact state={{ kind: 'failed', what: 'both', lastKnown: null }} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^Holds and restrictions not read\. Check before contact\.$/);
  });
  it('when only holds failed, the restrictions that were read still show, and the failure names holds only', () => {
    const { unmount } = render(<CheckBeforeContact state={{ kind: 'failed', what: 'holds', lastKnown: KNOWN, read: { stopped: ['Dee', 'Oz'] } }} />);
    expect(screen.getByRole('status')).toHaveTextContent('▲ No sparring: Dee, OzCould not check holdsLast known 5:42 PM: ‖ Training hold, your call: Jax');
    unmount();
    render(<CheckBeforeContact state={{ kind: 'failed', what: 'restrictions', lastKnown: null, read: { held: ['Jax'] } }} />);
    expect(screen.getByRole('status')).toHaveTextContent('‖ Training hold, your call: JaxRestrictions not read. Check before contact.');
  });
  it('with nobody to check it draws nothing', () => {
    expect(render(<CheckBeforeContact state={{ kind: 'read', stopped: [], held: [] }} />).container.textContent).toBe('');
  });
});

describe('name tags: the side shown is the side the server saved (ruling 3)', () => {
  const face = (c: HTMLElement) => ({
    front: c.querySelector('.cb-tag__front')!,
    back: c.querySelector('.cb-tag__back')!,
  });
  it.each([
    ['saving', 'Saving'],
    ['kept', 'Kept, not saved yet'],
    ['refused', 'Refused: look again'],
  ] as const)('a %s check-in stays on Not here yet and says %s', (pending, words) => {
    const { container } = render(<NameTag name="Ace" saved={false} pending={pending} onPress={PRESS} />);
    const tag = screen.getByRole('button');
    expect(tag).toHaveAttribute('aria-pressed', 'false');
    expect(tag).not.toHaveClass('cb-tag--here');
    expect(face(container).back).toHaveTextContent(`Ace${words}`);
    expect(tag).toHaveAccessibleName(`Ace, Not here yet, ${words}`);
  });
  it.each([
    ['saving', 'Saving'],
    ['kept', 'Kept, not saved yet'],
    ['refused', 'Refused: look again'],
  ] as const)('a %s un-check stays on Here and says %s', (pending, words) => {
    const { container } = render(<NameTag name="Ace" saved pending={pending} onPress={PRESS} />);
    const tag = screen.getByRole('button');
    expect(tag).toHaveAttribute('aria-pressed', 'true');
    expect(tag).toHaveClass('cb-tag--here');
    expect(face(container).front).toHaveTextContent(`Ace${words}`);
    expect(tag).toHaveAccessibleName(`Ace, Here, ${words}`);
  });
  it.each([
    [{ flag: 'restriction' as const }, '▲ No sparring'],
    [{ flag: 'hold' as const }, '‖ Training hold'],
    [{ flagsRead: false }, '✓ Here, ? hold'],
    [{ flag: 'restriction' as const, flagsRead: false }, '▲ Last known'],
  ])('a tap in flight keeps the flag words (%j): %s, then its own line', (props, words) => {
    for (const pending of ['saving', 'kept', 'refused'] as const) {
      const { container, unmount } = render(<NameTag name="Dee" saved pending={pending} {...props} />);
      const front = face(container).front;
      expect(front.querySelector('span')).toHaveTextContent(words);
      expect(front.querySelector('.cb-tag__wait')).toHaveTextContent(pending === 'saving' ? 'Saving' : pending === 'kept' ? 'Kept, not saved yet' : 'Refused: look again');
      unmount();
    }
  });
  it('a tap in flight on an away tag with a flag keeps its words too', () => {
    const { container } = render(<NameTag name="Jax" saved={false} flag="hold" pending="kept" />);
    expect(face(container).back).toHaveTextContent('Jax‖ Not here yetKept, not saved yet');
  });
  it('saved Here shows Here; a flag is optional and shows only when given (ruling 7)', () => {
    const { container } = render(<NameTag name="Ace" saved onPress={PRESS} />);
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
    expect(face(container).front).toHaveTextContent('Ace✓ Here');
    expect(container.textContent).not.toMatch(/hold|sparring/i);
    expect(container.querySelector('.cb-tag__card')).toHaveAttribute('aria-hidden', 'true');
  });
  it('the name says the flag in words, glyphs aside', () => {
    render(<NameTag name="Dee" saved flag="restriction" onPress={PRESS} />);
    expect(screen.getByRole('button')).toHaveAccessibleName('Dee, Here, No sparring');
  });
  it('holds not read: never a clear Here, and the name says so', () => {
    const { container, unmount } = render(<NameTag name="Ace" saved flagsRead={false} />);
    expect(face(container).front).toHaveTextContent('Ace✓ Here, ? hold');
    expect(screen.getByRole('group')).toHaveAccessibleName('Ace, Here, Holds not read');
    unmount();
    const { container: dee } = render(<NameTag name="Dee" saved flag="restriction" flagsRead={false} />);
    expect(face(dee).front).toHaveTextContent('Dee▲ Last known');
    expect(screen.getByRole('group')).toHaveAccessibleName('Dee, Here, No sparring, last known');
  });
  it('holds not read: the away side never looks clearer than a read one', () => {
    const { container, unmount } = render(<NameTag name="Jax" saved={false} flag="hold" flagsRead={false} />);
    expect(face(container).back).toHaveTextContent('Jax‖ Not here yet');
    unmount();
    const { container: ivy } = render(<NameTag name="Ivy" saved={false} flagsRead={false} />);
    expect(face(ivy).back).toHaveTextContent('IvyNot here yet, ? hold');
  });
  it('with no press it is not a button', () => {
    render(<NameTag name="Ace" saved />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('group')).toHaveAccessibleName('Ace, Here');
  });
});

describe('rack, notices and the board message', () => {
  it('a rack count that was not read says Not read, never 0; with nobody due it says so', () => {
    const { unmount } = render(<Rack here={null} of={null}><NameTag name="Ace" saved={false} /></Rack>);
    expect(screen.getByRole('region')).toHaveAccessibleName("Who's here: Not read");
    expect(screen.getByRole('group')).toHaveAccessibleName('Ace, Not here yet');
    unmount();
    const { unmount: u2 } = render(<Rack here={0} of={0} />);
    expect(screen.getByText('Nobody is due today. Anyone who walks in shows up here.')).toBeInTheDocument();
    u2();
    const { container } = render(<Rack here={null} of={null} />);
    expect(container).not.toHaveTextContent(/Nobody/);
  });
  it.each([[Number.NaN, 4], [-1, 4], [2.5, 4], [3, Number.NaN]])('a rack count of %s of %s is not a reading', (here, of) => {
    render(<Rack here={here} of={of} />);
    expect(screen.getByRole('region')).toHaveAccessibleName("Who's here: Not read");
  });
  it('notices that never loaded say so, and are not a button', () => {
    render(<PinnedNotice text={null} index={0} onPress={PRESS} />);
    expect(screen.getByText('Notices could not be read')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('a long notice keeps its whole text for the press and for a screen reader', () => {
    const long = 'Gym closed Sunday for maintenance. Open gym moves to Saturday 10 AM, coaches on the floor.';
    render(<PinnedNotice text={long} index={2} onPress={PRESS} />);
    expect(screen.getByRole('button')).toHaveAccessibleName(long);
  });
  it('a blank notice draws nothing, not an empty paper', () => {
    for (const text of ['', '   ']) {
      const { container, unmount } = render(<PinnedNotice text={text} index={0} onPress={PRESS} />);
      expect(container.innerHTML).toBe('');
      unmount();
    }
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
  const bodyOf = (sel: string) => rules.filter((r) => r.sel.split(',').some((x) => x.trim() === sel)).map((r) => r.body).join(';');
  it('on the yellow strip and the paper row the focus ring is dark, not the white that would vanish', () => {
    for (const sel of ['.cb .cb-strip__retry:focus-visible', '.cb .cb-alert__open:focus-visible']) expect(`${sel} ${bodyOf(sel)}`).toMatch(/outline-color: #17110a/);
  });
  it('a focused tag keeps its whole ring inside the rack: padding at least the ring', () => {
    const pad = Number(/padding: (\d+)px/.exec(bodyOf('.cb-rack__tags'))?.[1] ?? 0);
    const off = Number(/outline-offset: (\d+)px/.exec(bodyOf('.cb .cb-tag:focus-visible'))?.[1] ?? 99);
    expect(pad).toBeGreaterThanOrEqual(3 + off);
  });
  it('on a small watch the bottom line wraps, so "Next when ready" clears the red ring (OVERWATCH on #2759)', () => {
    const small = /@container \(max-width: 260px\) \{([\s\S]*?)\n\}/.exec(SHEET)?.[1] ?? '';
    expect(small).toMatch(/\.cb-watch__b \{[^}]*max-width: 50cqw[^}]*text-wrap: balance/);
    expect(small).toMatch(/\.cb-watch__t \{[^}]*font-size: 25\.5cqw[^}]*line-height: \.9/);
  });
  it('the room\'s word buttons centre their word: the shared button reset inherits its alignment', () => {
    for (const sel of ['.cb-alert__open', '.cb-strip__retry']) expect(`${sel} ${bodyOf(sel)}`).toMatch(/text-align: center/);
  });
  it('wide tags take their own row under the title, never its room; the title breaks between words', () => {
    expect(bodyOf('.cb-head')).toMatch(/flex-wrap: wrap/);
    expect(bodyOf('.cb-head__words')).toMatch(/flex: 1 1 240px/);
    expect(bodyOf('.cb-head__title')).not.toMatch(/overflow-wrap: anywhere|word-break: break-all/);
    expect(bodyOf('.cb-head__safe')).toMatch(/flex-wrap: wrap/);
    expect(bodyOf('.cb-head__safe')).toMatch(/max-width: 100%/);
    expect(bodyOf('.cb-head__safe')).not.toMatch(/flex: none/);
    expect(bodyOf('.cb-stag')).toMatch(/max-width: 100%/);
    expect(bodyOf('.cb-stag b')).not.toMatch(/nowrap/);
  });
  it('on the phone the stacked header leaves no empty band under the title: its words take no flex basis', () => {
    const phone = /@media \(max-width: 699px\) \{([\s\S]*?)\n\}/.exec(SHEET)?.[1] ?? '';
    expect(phone).toMatch(/\.cb-head \{[^}]*flex-direction: column/);
    expect(phone).toMatch(/\.cb-head__words \{ flex: none; \}/);
  });
  it('a notice shows at most four lines inside the torn edge, then "..."', () => {
    expect(bodyOf('.cb-notice__t')).toMatch(/-webkit-line-clamp: 4/);
    expect(bodyOf('.cb-notice__t')).toMatch(/overflow: hidden/);
    for (const sel of ['.cb-notice__words', '.cb-notice--2 .cb-notice__words', '.cb-notice--3 .cb-notice__words']) expect(`${sel} ${bodyOf(sel)}`).toMatch(/inset: 22% /);
  });
  it('a tag grows to fit long words instead of cutting them', () => {
    expect(bodyOf('.cb-tag__front')).not.toMatch(/nowrap|position: absolute/);
    expect(bodyOf('.cb-tag')).not.toMatch(/(^|;)\s*height:/);
    expect(bodyOf('.cb-rack__tags')).toMatch(/grid-auto-rows: max-content/);
  });
  it('the room\'s controls are at least 55px tall', () => {
    for (const sel of ['.cb-stag', '.cb-alert__open', '.cb-strip__retry', '.cb-dial', '.cb-bag', '.cb-tag', '.cb-notice']) {
      const heights = rules.filter((r) => r.sel.split(',').some((s) => s.trim() === sel)).map((r) => r.body.match(/min-height: ([^;]+);/)?.[1]).filter(Boolean) as string[];
      expect(heights.length).toBeGreaterThan(0);
      for (const h of heights) expect(h === 'var(--cb-tap, 55px)' || Number.parseFloat(h) >= 55).toBe(true);
    }
  });
});

/* CHALKBOARD-1 PR b: what the coach home asks of the parts. */
describe('parts for the coach home (PR b)', () => {
  it('a tag\'s other side takes its word from the fixed list, says "Last known" when kept, and a press that opens carries no pressed state', () => {
    const { rerender } = render(<NameTag name="Abe" saved={false} away="absent" lastKnown toggles={false} onPress={() => undefined} />);
    const tag = screen.getByRole('button');
    expect(tag).toHaveAccessibleName('Abe, Absent, Last known');
    expect(tag).not.toHaveAttribute('aria-pressed');
    expect(tag.querySelector('.cb-tag__back')?.textContent).toBe('AbeAbsentLast known');
    rerender(<NameTag name="Abe" saved={false} away={'nonsense' as never} onPress={() => undefined} />);
    expect(screen.getByRole('button')).toHaveAccessibleName('Abe, Not here yet');
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'false');
  });
  it('with no `of` the rack counts "N here"; an unread count stays "Not read"; the empty line is the caller\'s', () => {
    const { rerender } = render(<Rack here={3} />);
    expect(screen.getByRole('region')).toHaveAccessibleName("Who's here: 3 here");
    rerender(<Rack here={null} />);
    expect(screen.getByRole('region')).toHaveAccessibleName("Who's here: Not read");
    rerender(<Rack here={0} empty="No athletes are on the roster." />);
    expect(screen.getByText('No athletes are on the roster.')).toBeInTheDocument();
    rerender(<Rack here={2} of={null} />);
    expect(screen.getByRole('region')).toHaveAccessibleName("Who's here: Not read");
  });
  it('a dial still reading says so, never "Not read"; its note is under it and in its name', () => {
    const { rerender } = render(<Dial label="Readings" reading={{ state: 'loading' }} note="Checking readiness" />);
    expect(screen.getByRole('img')).toHaveAccessibleName('Readings: still reading. Checking readiness.');
    expect(screen.getByRole('img').textContent).not.toMatch(/Not read/);
    rerender(<Dial label="Readings" reading={{ state: 'read', value: 2, of: 3 }} note="1 not validated" />);
    expect(screen.getByRole('img')).toHaveAccessibleName('Readings: 2 of 3. 1 not validated.');
  });
});
