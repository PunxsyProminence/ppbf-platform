/**
 * @jest-environment jsdom
 */

// A ROOM KNOWS HOW HIGH THE APP'S BAR IS, through the pages themselves and the real gate in front of them: the gate
// asks the server before it draws the room, so the room comes on the page long after the page's own code first ran.

import type { ComponentType } from 'react';
import { act, cleanup, render } from '@testing-library/react';

import CoachAssessmentsPage from '@/app/coach/assessments/page';
import CoachSessionScriptsPage from '@/app/coach/session-scripts/page';
import TeachShadowAnnotationPage from '@/app/teach-shadow/annotation/page';
import TeachShadowCapturePage from '@/app/teach-shadow/capture/page';

import { clearRoleSession } from './roleSession';
import { useUnderTheBar } from './useUnderTheBar';

jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));

const before = { fetch: global.fetch, watch: global.ResizeObserver };
let bar: HTMLElement;
let high = 96;
/** As a browser's: it answers once, in the first frame after it is asked, and then only when the size changes. */
class Watch {
  constructor(private readonly tell: () => void) {}
  observe() { window.requestAnimationFrame(() => this.tell()); }
  unobserve() {}
  disconnect() {}
}
const wait = () => act(async () => { await new Promise((done) => { setTimeout(done, 60); }); });
beforeEach(() => {
  window.localStorage.clear();
  high = 96;
  bar = document.body.appendChild(document.createElement('header'));
  bar.setAttribute('data-session-bar', '');
  bar.getBoundingClientRect = () => ({ height: high }) as DOMRect;
  global.ResizeObserver = Watch as unknown as typeof ResizeObserver;
});
afterEach(() => { cleanup(); clearRoleSession(); bar.remove(); global.fetch = before.fetch; global.ResizeObserver = before.watch; });

it.each([['/coach/assessments', CoachAssessmentsPage, '#table'], ['/coach/session-scripts', CoachSessionScriptsPage, '#stand'],
  ['/teach-shadow/annotation', TeachShadowAnnotationPage, '.marking'], ['/teach-shadow/capture', TeachShadowCapturePage, '.filming']] as [string, ComponentType, string][])('%s, though the bar was there first and never changes', async (_path, Page, id) => {
  let admit: (answer: object) => void = () => {};
  global.fetch = jest.fn((url: unknown) => (String(url).includes('/auth/session') ? new Promise((done) => { admit = done; })
    // The marking bench asks first whether this device is lent to a labeller: it is not.
    : String(url).includes('/labelling-mode') ? Promise.resolve({ ok: false, status: 401, json: async () => ({}) }) : new Promise(() => {}))) as unknown as typeof fetch;
  window.localStorage.setItem('ppbf.look', 'try');
  const { container } = render(<Page />);
  await wait();
  expect(container.querySelector(id)).toBeNull();
  admit({ ok: true, status: 200, json: async () => ({ authenticated: true, role: 'coach', auth_provider: 'microsoft', account_id: 'c', organization_id: 'o' }) });
  await wait();
  expect((container.querySelector(id) as HTMLElement).style.getPropertyValue('--bar')).toBe('96px');
  expect(document.documentElement.style.scrollPaddingTop).toBe(''); // which would come off what Page Down turns
});

it('is told nothing of a bar that scrolls away with the page, and all of it once a safety flag holds that bar', async () => {
  function Room({ at }: { at: HTMLElement }) { useUnderTheBar(at); return null; }
  const room = document.createElement('div');
  bar.style.position = 'relative';
  render(<Room at={room} />);
  expect(room.style.getPropertyValue('--bar')).toBe('0px');
  bar.style.position = 'sticky';
  bar.append('1 flag');
  await wait();
  expect(room.style.getPropertyValue('--bar')).toBe('96px');
});

it('and all of it once the device is marked as a gym tablet, and nothing again when the mark is taken off', async () => {
  function Room({ at }: { at: HTMLElement }) { useUnderTheBar(at); return null; }
  const room = document.createElement('div');
  bar.style.position = 'relative';
  render(<Room at={room} />);
  bar.style.position = 'sticky';
  document.documentElement.toggleAttribute('data-gym-tablet', true);
  await wait();
  expect(room.style.getPropertyValue('--bar')).toBe('96px');
  bar.style.position = 'relative';
  document.documentElement.removeAttribute('data-gym-tablet');
  await wait();
  expect(room.style.getPropertyValue('--bar')).toBe('0px');
});
