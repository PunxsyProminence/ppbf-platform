/**
 * @jest-environment jsdom
 */

// GUIDED VISUALIZATION IN BOTH LOOKS, through the page itself: the whole script, card by card, with every button pressed
// on the way. The same words in the same kind of part, the same controls, the same thing said aloud, nothing asked of
// the server, and the card with the focus on it.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachVisualizationPage from './page';

let gates: string[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { gates.push(allowedRoles.join(',')); return children; },
}));

const settle = () => act(async () => { await new Promise((done) => { window.requestAnimationFrame(() => done(undefined)); }); });
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const name = (one: Element) => box.ownerDocument.getElementById(one.getAttribute('aria-labelledby') ?? '')?.textContent;
  const offers = [...box.querySelectorAll('a, button, textarea')].map((one) => [one.tagName, name(one) ?? one.textContent, one.getAttribute('href'), (one as HTMLTextAreaElement).value, (one as HTMLButtonElement).disabled].join('|'));
  const parts = [...box.querySelectorAll('section, header, aside, ul')].map((one) => `${one.tagName} ${name(one)}`);
  return { words, offers, parts, heard: box.querySelector('[role="status"][aria-live="polite"]')?.textContent, at: `${document.activeElement?.tagName} ${document.activeElement?.textContent}` };
}
/** Everything a coach meets, from the first screen to a new exposure. */
async function walk(look: 'old' | 'new') {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  gates = [];
  global.fetch = jest.fn() as unknown as typeof fetch;
  const { container } = render(<CoachVisualizationPage />);
  expect(container.querySelector('main > .room') !== null).toBe(look === 'new');
  const seen = [told(container)];
  const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); seen.push(told(container)); };
  await press('Start the guided session');
  for (let card = 0; card < 60 && screen.queryByRole('button', { name: 'Next prompt' }); card += 1) {
    if (card === 3) for (const name of ['Pause', 'Resume', 'Repeat this prompt', 'Rebuild the picture', 'Next prompt', /^Back to /]) await press(name);
    if (screen.queryByRole('button', { name: 'Offer the response options' })) await press('Offer the response options');
    screen.queryAllByRole('textbox').forEach((box, i) => fireEvent.change(box, { target: { value: `Answer ${i}` } }));
    seen.push(told(container));
    await press('Next prompt');
  }
  await press('Back to the debrief');
  await press('Next prompt');
  await press('Start a new exposure');
  expect(global.fetch).not.toHaveBeenCalled();
  return { seen, gates: [...new Set(gates)] };
}

afterEach(() => { cleanup(); window.localStorage.clear(); });

it('says, offers and does the same on every card, and stands behind the same door', async () => {
  const old = await walk('old');
  const rebuilt = await walk('new');
  expect(rebuilt.seen.length).toBeGreaterThan(30);
  rebuilt.seen.forEach((card, i) => expect(card).toEqual(old.seen[i]));
  expect(rebuilt.seen).toHaveLength(old.seen.length);
  expect([old.gates, rebuilt.gates]).toEqual([['coach,admin'], ['coach,admin']]);
  const all = rebuilt.seen.flatMap((card) => card.words).join('\n');
  expect(all).toContain('Nothing on this page is saved.');
  expect(all).toContain('P Paused. Rebuild the picture, then resume. The fight has not moved on.');
  expect(rebuilt.seen.some((card) => card.offers.some((one) => one.includes('|Answer 0|')))).toBe(true);
});
