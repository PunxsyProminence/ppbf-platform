/**
 * @jest-environment jsdom
 */

// THE CUE LIBRARY IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls
// and requests.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CueLibraryPage from './page';

jest.mock('next/link', () => ({ __esModule: true, default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));
jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));

const cue = (cue_id: string, over: object = {}) => ({
  cue_id, cue_text: `Say ${cue_id}`, cue_family: 'ground-force', focus_type: 'external', evidence_note: '', drill_id: `d ${cue_id}`, drill_name: 'Heavy Bag Drive', discipline: 'boxing', category: 'power', ...over,
});
const CUES = [cue('one', { evidence_note: 'External focus beats internal.' }), cue('two', { cue_family: '' }), cue('three', { cue_family: 'a family name that is long enough to need two lines on a phone' }), cue('four')];
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', items: object[] | 'fails' | 'waiting') {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown) => {
    asked.push(String(input).replace(/^https?:\/\/[^/]+/, ''));
    return items === 'waiting' ? new Promise(() => {}) : Promise.resolve({ ok: items !== 'fails', json: async () => ({ items }) });
  }) as unknown as typeof fetch;
  const { container } = render(<CueLibraryPage />);
  await settle();
  return container;
}
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, input, select')].map((one) => [one.tagName, one.id, one.textContent, one.getAttribute('href'), (one as HTMLInputElement).value, one.getAttribute('placeholder')].join('|'));
  return { words, offers, alerts: [...box.querySelectorAll('[role="alert"]')].map((one) => one.textContent), asked: [...asked] };
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

it.each([
  ['cues in three families', CUES, false, 'P External focus beats internal.'],
  ['no cues at all', [], false, 'P Cues written into drill records appear here — nobody has written any yet.'],
  ['nothing that matches', [], true, 'P Nothing matches this filter.'],
  ['a filter on', CUES, true, 'H2 (no family)'],
  ['cues on their way', 'waiting', false, 'SPAN Loading cues...'],
  ['cues that could not be read', 'fails', false, 'P Failed'],
] as [string, object[] | 'fails' | 'waiting', boolean, string][])('says and offers what the old look does with %s', async (_what, items, filtered, says) => {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, items);
    expect(box.querySelector('.find') !== null).toBe(look === 'new');
    if (filtered) {
      fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'hands' } });
      fireEvent.change(screen.getByLabelText('Focus type'), { target: { value: 'internal' } });
      await settle();
    }
    seen.push(told(box));
  }
  expect(seen[0].words.shift()).toBe('P Coach Workspace');
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words).toContain(says);
  if (filtered) expect(seen[1].asked.at(-1)).toContain('focus_type=internal&search=hands');
});

it('has one box a family and one card a cue, in the order they came', async () => {
  const box = await open('new', CUES);
  expect([...box.querySelectorAll('.box')].map((one) => [one.querySelector('h2')?.textContent, one.querySelectorAll('.card').length])).toEqual([
    ['ground-force', 2], ['(no family)', 1], ['a family name that is long enough to need two lines on a phone', 1],
  ]);
});
