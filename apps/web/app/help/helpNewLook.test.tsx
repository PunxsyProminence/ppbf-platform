/**
 * @jest-environment jsdom
 */

// HELP IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words and links in the
// same order for each kind of person, and in neither drawing a line or a door that is somebody else's.

import { act, cleanup, render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';

import { guideSections, masterTutorialCards, plannedCapabilityGuides } from '@/components/helpContent';
import { LOOK_KEY } from '@/components/look/looks';
import { clearRoleSession, createPersistentRoleSession, mapPilotRoleToClubRole } from '@/components/roleSession';
import type { PilotRole } from '@/src/server/pilot/contracts';
import { helpAudienceFor, plainHelpFor } from '@/src/server/pilot/helpForRole';
import { requirePageRole } from '@/src/server/pilot/pageGuard';

import HelpCenterPage from './page';

jest.mock('@/src/server/pilot/pageGuard', () => ({ requirePageRole: jest.fn() }));

const guard = requirePageRole as jest.Mock;
const ROLES: PilotRole[] = ['platform_owner', 'organization_admin', 'admin', 'coach', 'athlete', 'parent', 'board', 'volunteer', 'staff'];
const PLAIN = ROLES.filter((role) => role !== 'platform_owner');

async function open(look: 'old' | 'new', role: PilotRole) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  guard.mockReset().mockResolvedValue({ role });
  // What the browser itself holds, which is what the Operations door goes by.
  act(() => { createPersistentRoleSession(mapPilotRoleToClubRole(role)!); });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ authenticated: true, role }) })) as unknown as typeof fetch;
  const page = await HelpCenterPage();
  const { container } = render(page);
  await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
  return container;
}

/** Every word with the kind of part it stands in, every door, and every place a link can land. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  return {
    words,
    doors: [...box.querySelectorAll('a, button, input, select, textarea, summary')].map((one) => `${one.tagName} ${one.getAttribute('href')} ${one.textContent}`),
    places: [...box.querySelectorAll('[id]')].map((one) => `${one.tagName} ${one.id}`),
    asked: (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url)),
    gate: guard.mock.calls,
  };
}
/** Whether what is drawn is the painted board. */
const painted = (box: HTMLElement) => box.querySelector('main > .room') !== null;

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); act(() => clearRoleSession()); });

it.each(ROLES)('tells a %s the same, word for word, and offers the same doors', async (role) => {
  const old = await open('old', role);
  expect(painted(old)).toBe(false);
  const before = told(old);
  const board = await open('new', role);
  expect(painted(board)).toBe(true);
  expect(told(board)).toEqual(before);
  expect(before.gate).toEqual([[ROLES]]);
  expect(before.words.length).toBeGreaterThan(4);
});

describe.each(['old', 'new'] as const)('in the %s look', (look) => {
  it.each(PLAIN)('a %s has a plank for each of their own questions and none of anybody else\'s', async (role) => {
    const box = await open(look, role);
    const own = plainHelpFor(helpAudienceFor(role))!;
    expect([...box.querySelectorAll('article')].map((plank) => [...plank.children].map((part) => part.textContent))).toEqual(own.topics.map((topic) => [topic.title, topic.text]));
    const mine = new Set([own.intro, ...own.topics.map((topic) => topic.text)]);
    for (const other of ROLES) {
      const theirs = plainHelpFor(helpAudienceFor(other));
      for (const line of theirs ? [theirs.intro, ...theirs.topics.map((topic) => topic.text)] : []) if (!mine.has(line)) expect(box.innerHTML).not.toContain(line);
    }
    for (const builder of [...masterTutorialCards.map((card) => card.purpose), ...guideSections.map((guide) => guide.whatThisAreaIsFor), ...plannedCapabilityGuides.map((one) => one.whatIsPlanned)]) expect(box.textContent).not.toContain(builder);
  });

  it.each([
    ['platform_owner', ['/operations', '/admin/platform', '/']],
    ['organization_admin', ['/operations', '/admin']],
    ['admin', ['/operations', '/admin']],
    ['coach', []], ['athlete', []], ['parent', []], ['board', []], ['volunteer', []], ['staff', []],
  ] as [PilotRole, string[]][])('a %s is offered %j', async (role, doors) => {
    const box = await open(look, role);
    expect([...box.querySelectorAll('header a')].map((door) => door.getAttribute('href'))).toEqual(doors);
    // The rest of the doors on the page are the builder's own, one to a tutorial card.
    expect(box.querySelectorAll('article a')).toHaveLength(role === 'platform_owner' ? masterTutorialCards.length : 0);
  });

  it('the platform owner has every card and guide, and a link straight to a guide lands on one', async () => {
    const box = await open(look, 'platform_owner');
    expect(box.querySelectorAll('article')).toHaveLength(masterTutorialCards.length + guideSections.length + plannedCapabilityGuides.length);
    for (const guide of guideSections) expect(box.querySelectorAll(`[id="${guide.id}"]`)).toHaveLength(1);
  });
});

it('sends one drawing from the server, and it carries nobody else\'s help', async () => {
  guard.mockReset().mockResolvedValue({ role: 'parent' });
  const html = renderToString(await HelpCenterPage());
  expect(html.match(/<main/g)).toHaveLength(1);
  expect(html).toContain('Help for parents and guardians');
  expect(html).not.toMatch(/Help for (coaches|athletes|board members|gym administrators)|Tester Guide|Operations|Capabilities|Omega/);
});
