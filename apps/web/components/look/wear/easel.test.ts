/**
 * @jest-environment jsdom
 */

// THE WEAR IS DRAWN A LITTLE AT A TIME, so that a phone goes on answering: only what the page carries, one picture after
// another, and what is there stays until its new picture is done. What is drawn is wallWear.test.tsx.

import { bare, whole } from './compose';
import { makeEasel } from './easel';
import * as rules from './rules';

/** The browser's idle time, by hand: each turn is as long as is said here. */
let turns: ((idle: { timeRemaining: () => number }) => void)[] = [];
let clock = 0; let step = 1;
const turn = () => { const now = turns; turns = []; for (const one of now) one({ timeRemaining: () => 0 }); };
const allTurns = () => { let count = 0; while (turns.length > 0 && count < 5000) { turn(); count += 1; } return count; };
beforeEach(() => {
  turns = []; clock = 0; step = 1;
  Object.assign(window, { requestIdleCallback: (work: (idle: { timeRemaining: () => number }) => void) => turns.push(work), cancelIdleCallback: () => { turns = []; } });
  jest.spyOn(performance, 'now').mockImplementation(() => (clock += step));
});
afterEach(() => { jest.restoreAllMocks(); });
const says = (mark: string, share: number, room: Parameters<typeof whole>[2]) => rules.rule(mark, whole(mark, share, room), room === 'cabinet');
let nth = 0;
/** A share of its own for each test: what was drawn before for a share is kept. */
const fresh = () => { nth += 1; return 0.5 + nth / 1000; };

it('draws nothing at once, then the wall, then what the page carries and nothing else', () => {
  const easel = makeEasel(); const share = fresh();
  easel.turn(share, 'floor');
  easel.need('card'); easel.need('sheet-3/narrow'); easel.need('card');
  expect(easel.drawn()).toEqual([]);
  expect(turns).toHaveLength(1);
  allTurns();
  expect(easel.drawn()).toEqual([['wall', says('wall', share, 'floor')], ['card', says('card', share, 'floor')], ['sheet-3/narrow', says('sheet-3/narrow', share, 'floor')]]);
  expect(turns).toEqual([]);
  easel.need('button-1');
  allTurns();
  expect(easel.drawn().map(([mark]) => mark)).toEqual(['wall', 'card', 'sheet-3/narrow', 'button-1']);
});

it('puts the wall down after a mark when its time is up, and gives the browser a turn', () => {
  step = 100; // every look at the clock is past the end of the turn
  const easel = makeEasel();
  easel.turn(1, 'floor');
  let shown = 0; easel.subscribe(() => { shown += 1; });
  const count = allTurns();
  expect(count).toBeGreaterThan(30);
  expect(shown).toBe(1);
  expect(easel.drawn()).toEqual([['wall', says('wall', 1, 'floor')]]);
});

it('keeps what is there until its new picture is done, and draws the newest share next', () => {
  const easel = makeEasel(); const before = fresh(); const after = fresh(); const last = fresh();
  easel.turn(before, 'floor'); easel.need('card'); allTurns();
  step = 100;
  easel.turn(after, 'floor');
  expect(easel.drawn().map(([, one]) => one)).toEqual([says('wall', before, 'floor'), says('card', before, 'floor')]);
  turn(); turn();
  easel.turn(last, 'floor'); // while the wall is half done
  for (let i = 0; i < 2000 && turns.length > 0; i += 1) { expect(easel.drawn()).toHaveLength(2); turn(); }
  expect(easel.drawn().map(([, one]) => one).sort()).toEqual([says('wall', last, 'floor'), says('card', last, 'floor')].sort());
});

it('every piece gets its turn while Play goes on faster than a phone can draw', () => {
  const easel = makeEasel(); const drawn = new Set<string>();
  easel.turn(0.2, 'floor'); easel.need('card'); easel.need('button-0');
  step = 100;
  for (let i = 1; i <= 60; i += 1) { easel.turn(0.2 + i / 100, 'floor'); for (let k = 0; k < 12; k += 1) turn(); for (const [mark] of easel.drawn()) drawn.add(mark); }
  expect([...drawn].sort()).toEqual(['button-0', 'card', 'wall']);
});

it('starts clean in another room, and has the one it came from ready at once', () => {
  const easel = makeEasel(); const share = fresh();
  easel.turn(share, 'floor'); easel.need('card'); allTurns();
  const floor = easel.drawn();
  easel.turn(share, 'corner');
  expect(easel.drawn()).toEqual([]);
  allTurns();
  expect(easel.drawn().map(([mark]) => mark)).toEqual(bare('corner'));
  easel.turn(share, 'floor');
  expect(easel.drawn()).toEqual([floor[0]]);
  easel.need('card');
  expect(easel.drawn()).toEqual(floor);
  expect(turns).toEqual([]);
});

it('leaves out a picture that goes wrong, and draws the rest', () => {
  const easel = makeEasel(); const share = fresh();
  const wrong = jest.spyOn(rules, 'rule').mockImplementationOnce(() => { throw new Error('no wall today'); });
  easel.turn(share, 'floor'); easel.need('card');
  allTurns();
  wrong.mockRestore();
  expect(easel.drawn()).toEqual([['card', says('card', share, 'floor')]]);
  expect(turns).toEqual([]);
});

it('does not hang the wall of a room that was left half done in the next one', () => {
  const easel = makeEasel(); const share = fresh();
  step = 100;
  easel.turn(share, 'floor'); turn(); turn(); turn();
  easel.turn(share, 'corner');
  allTurns();
  expect(Object.fromEntries(easel.drawn()).wall).toBe(says('wall', share, 'corner'));
});

it('does not keep a picture begun for one share as the picture of another', () => {
  const easel = makeEasel(); const share = fresh(); const later = fresh();
  step = 100;
  easel.turn(share, 'floor'); turn(); turn(); turn();
  easel.turn(later, 'floor');
  while (easel.drawn().length === 0) turn();
  expect(easel.drawn()).toEqual([['wall', says('wall', share, 'floor')]]); // it was begun, so it is finished, and shown until the new one is
  easel.turn(later, 'corner'); easel.turn(later, 'floor');
  expect(easel.drawn()).toEqual([]);
  allTurns();
  expect(easel.drawn()).toEqual([['wall', says('wall', later, 'floor')]]);
});

it('stops where it is left, and goes on when it is taken up again', () => {
  const easel = makeEasel(); const share = fresh();
  easel.turn(share, 'floor');
  easel.stop();
  expect(turns).toEqual([]);
  easel.need('card');
  expect(turns).toEqual([]);
  easel.turn(share, 'floor'); easel.need('card'); allTurns();
  expect(easel.drawn()).toHaveLength(2);
});

it('draws in a browser that tells nobody when it is idle', async () => {
  jest.restoreAllMocks();
  Object.assign(window, { requestIdleCallback: undefined });
  const easel = makeEasel();
  await new Promise<void>((done) => { easel.subscribe(() => { if (easel.drawn().length > 0) done(); }); easel.turn(fresh(), 'floor'); });
  expect(easel.drawn()[0][0]).toBe('wall');
  easel.stop();
});
