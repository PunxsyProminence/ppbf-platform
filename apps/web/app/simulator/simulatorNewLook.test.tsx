/**
 * @jest-environment jsdom
 */

// THE VALIDATION SANDBOX IN BOTH LOOKS, through the page itself (issue #3131): the same words in the same order, the same
// links, tags and plaques. The new one is a model ring with wooden boxers, and a what-if must not look like something that
// happened: nothing stands in the ring but the note that says nothing was run.

import { act, cleanup, render } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import ScenarioSimulatorPage from './page';

const asked = jest.fn();
async function open(look: 'old' | 'new', role: 'admin' | 'coach' | null) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked.mockClear();
  global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
    asked(init?.method ?? 'GET', String(url).replace(/^https?:\/\/[^/]+/, ''));
    return { ok: true, status: 200, json: async () => ({ authenticated: false }) };
  }) as unknown as typeof fetch;
  if (role) createPersistentRoleSession(role); else clearRoleSession();
  const { container } = render(<ScenarioSimulatorPage />);
  await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
  return container;
}

/** Every word with the kind of part it stands in, every link, and every tag, plaque and stamp. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const controls = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => `${one.tagName} ${one.textContent} ${one.getAttribute('href')} ${one.getAttribute('aria-current')}`);
  const marks = [...box.querySelectorAll('.badge, .plaque, .stamp')].map((one) => `${one.classList[0]} ${one.classList[1] ?? ''} ${one.textContent}`);
  return { words, controls, marks, named: [...box.querySelectorAll('[aria-label]')].map((one) => one.getAttribute('aria-label')), asked: asked.mock.calls.map(String) };
}

afterEach(() => { cleanup(); clearRoleSession(); window.localStorage.clear(); });

it.each(['admin', 'coach', null] as const)('says, offers and asks for what the old look does, to %s', async (role) => {
  const old = told(await open('old', role));
  expect(document.querySelector('.ring')).toBeNull();
  const now = told(await open('new', role));
  expect(document.querySelectorAll('.ring')).toHaveLength(1);
  expect(now).toEqual(old);
  expect(now.words).toContain('P Athlete Readiness');
  expect(now.controls.join('\n')).toMatch(/A Audit Trace \/audit/);
  expect(now.marks.filter((one) => one === 'badge badge--filed ◌Not Evaluated')).toHaveLength(7);
  expect(now.marks.filter((one) => one.startsWith('plaque'))).toHaveLength(4);
});

it('keeps every boxer out of the ring, and nothing in it but the note', async () => {
  const box = await open('new', 'admin');
  const ring = box.querySelector('.ring') as HTMLElement;
  expect(ring.textContent).toMatch(/^Empty State\s*No scenario has been run or recorded for your organization, and none can be/);
  expect(ring.querySelector('.boxer, .badge, .plaque, li')).toBeNull();
  const boxers = [...box.querySelectorAll('.boxer')];
  expect(boxers).toHaveLength(7);
  // Each says it was not evaluated, and is drawn just as the others are.
  for (const one of boxers) expect(one.textContent).toMatch(/Not Evaluated$/);
  expect(new Set(boxers.map((one) => `${one.className} ${one.getAttribute('style')}`)).size).toBe(1);
});
