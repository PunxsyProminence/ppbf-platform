/**
 * @jest-environment jsdom
 */

// PROGRAM PHASES IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, notices and requests. The new one says a refusal where the press was.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { subscribeWear, wearNow } from '@/components/look/wearShare';

import ProgramPhasesPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const phase = (phase_id: string, phase_name: string, state: 'current' | 'upcoming' | 'closed', more: object = {}) => ({
  phase_id, program_name: 'Youth Boxing', phase_name, focus: '', started_on: '2026-03-01', ended_on: null, notes: '', state, ...more,
});
const PHASES = [
  phase('next', 'Off season', 'upcoming', { started_on: '2099-06-01' }),
  phase('now', 'Competition prep', 'current', { focus: 'live rounds', notes: 'Film every Friday.' }),
  phase('last-day', 'Base', 'current', { program_name: 'Fight Camp', ended_on: '2099-05-31' }),
  phase('before', 'Foundation', 'closed', { started_on: '2026-01-01', ended_on: '2026-02-28' }),
];
const PROGRAMS = [{ program_id: 'p1', program_name: 'Youth Boxing', status: 'active' }, { program_id: 'p2', program_name: 'Fight Camp', status: 'archived' }];
type Read = object[] | 'fails' | 'waiting';
interface Server { phases?: Read; programs?: Read; gymWears?: boolean; dated?: 'refused' | 'lost'; write?: 'saved' | 'refused' | 'lost' | 'waiting' | 'saved, then the list fails' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const written = asked.some((one) => /^(POST|PATCH)/.test(one));
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (what: Read) => (what === 'waiting' ? new Promise(() => {}) : what === 'fails' ? answer({}, 500) : answer({ items: what }));
    if (init?.method) {
      if (server.write === 'waiting') return new Promise(() => {});
      if (server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (init.method === 'PATCH' && server.dated === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      return server.write === 'refused' || (init.method === 'PATCH' && server.dated) ? answer({ error: 'That cannot be done.' }, 409) : answer({ item: { phase_id: 'made' } });
    }
    if (url.endsWith('/programs')) return read(server.programs ?? PROGRAMS);
    const list = written && server.write === 'saved, then the list fails' ? 'fails' : server.phases ?? PHASES;
    return Array.isArray(list) ? answer({ items: list, gym_wears: server.gymWears ?? false }) : read(list);
  }) as unknown as typeof fetch;
  const { container } = render(<ProgramPhasesPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const letter = () => { fill('Program', 'Youth Boxing'); fill('Phase name', 'Taper'); fill('Starts on', '2099-07-01'); fill('Focus (optional)', 'rest'); fill('Notes (optional)', 'short rounds'); };

/** Every word with the kind of part it stands in, every control as it stands, and the notices, which may stand elsewhere. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const part = walker.currentNode.parentElement as HTMLElement;
    if (walker.currentNode.textContent?.trim() && !part.closest('[role="alert"]')) words.push(`${part.tagName} ${walker.currentNode.textContent}`);
  }
  const offers = [...box.querySelectorAll('a, button, input, select')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('type'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  return { words, offers, notices: [...box.querySelectorAll('[role="alert"]')].map((one) => one.textContent), gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toBe('coach,admin');
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['one of each', {}, 'P Film every Friday.'],
    ['none declared', { phases: [] }, 'DIV No phases declared'],
    ['the list on its way', { phases: 'waiting' }, 'SPAN Loading phases...'],
    ['the programs on their way', { programs: 'waiting' }, 'OPTION Loading programs…'],
    ['programs that failed', { programs: 'fails' }, 'P The program list could not be read. Reload the page to try again.'],
    ['no programs', { programs: [] }, 'P No programs yet. Add one on the Memberships page first.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.asked).toEqual(['GET /api/pilot/admin/program-phases ', 'GET /api/pilot/admin/programs ']);
  });

  it('with a list that failed: never as if there were none', async () => {
    const seen = await bothWays({ phases: 'fails' });
    expect(seen.notices).toEqual(['▲FailedUnable to load program phases.']);
    expect(seen.words).not.toContain('DIV No phases declared');
  });

  it.each([
    ['saved', [], 'INPUT|phase-name|||' + '||false'],
    ['refused', ['▲FailedThat cannot be done.'], 'INPUT|phase-name|||' + '|Taper|false'],
    ['lost', ['▲FailedFailed to fetch'], 'INPUT|phase-name|||' + '|Taper|false'],
    ['waiting', [], 'BUTTON||Starting…||button||true'],
    ['saved, then the list fails', ['▲FailedUnable to load program phases.'], 'INPUT|phase-name|||' + '||false'],
  ] as const)('with a new phase that is %s', async (write, notices, offer) => {
    const seen = await bothWays({ write }, async () => { letter(); await press('Start phase'); });
    expect(seen.notices).toEqual(notices);
    expect(seen.offers).toContain(offer);
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toEqual([
      'POST /api/pilot/admin/program-phases {"program_name":"Youth Boxing","phase_name":"Taper","focus":"rest","started_on":"2099-07-01","notes":"short rounds"}',
    ]);
  });

  it.each(['saved', 'refused', 'lost', 'waiting', 'saved, then the list fails'] as const)('with an end that is %s', async (write) => {
    const seen = await bothWays({ write }, async () => { await press('Set the last day', 1); fill('Last day', '2026-08-01'); await press('Save the last day'); });
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toEqual(['PATCH /api/pilot/admin/program-phases {"phase_id":"now","ended_on":"2026-08-01"}']);
    expect(seen.notices).toHaveLength(write === 'saved' || write === 'waiting' ? 0 : 1);
  });

  it.each(['saved', 'refused', 'lost', 'waiting', 'saved, then the list fails'] as const)('with a queued phase taken off, %s', async (write) => {
    const seen = await bothWays({ write }, async () => { await press('Cancel queued phase'); await press('Remove queued phase'); });
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toEqual(['PATCH /api/pilot/admin/program-phases {"phase_id":"next","cancel":true}']);
  });

  it('with a question opened, and closed again', async () => {
    const opened = await bothWays({}, async () => { await press('Cancel queued phase'); await press('Set the last day'); });
    expect(opened.words).toContain('P Remove this phase before it starts? Any phase it was going to replace carries on.');
    expect(opened.offers.some((one) => one.startsWith('INPUT|end-next|'))).toBe(true);
    const closed = await bothWays({}, async () => { await press('Cancel queued phase'); await press('Keep it'); await press('Set the last day'); await press('Cancel'); });
    expect(closed.asked).toHaveLength(2);
    expect(closed.offers.filter((one) => one.startsWith('BUTTON')).map((one) => one.split('|')[2])).toEqual(['Start phase', 'Set the last day', 'Cancel queued phase', 'Set the last day', 'Change the last day']);
  });
});

describe('a last day', () => {
  const dated = async () => { letter(); fill('Last day (optional)', '2099-09-20'); await press('Start phase'); };
  const patch = 'PATCH /api/pilot/admin/program-phases {"phase_id":"made","ended_on":"2099-09-20"}';

  it('picked with a new phase is saved on it, right after it', async () => {
    const seen = await bothWays({ write: 'saved' }, dated);
    expect(seen.asked.slice(2)).toEqual([expect.stringMatching(/^POST /), patch, 'GET /api/pilot/admin/program-phases ']);
    expect(seen.notices).toEqual([]);
    expect(seen.offers).toContain('INPUT|phase-end||' + '|date||false');
  });

  it.each(['refused', 'lost'] as const)('that is %s is said, and the phase that did start is not called failed', async (how) => {
    const seen = await bothWays({ write: 'saved', dated: how }, dated);
    expect(seen.notices).toEqual(['▲FailedThe phase is started, but its last day was not saved. Set it on the phase below.']);
    expect(seen.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
    expect(seen.asked.at(-1)).toBe('GET /api/pilot/admin/program-phases ');
  });

  it('on or before the first is refused before anything is sent', async () => {
    const seen = await bothWays({}, async () => { letter(); fill('Last day (optional)', '2099-07-01'); await press('Start phase'); });
    expect(seen.notices).toEqual(['▲FailedThe last day comes after the first.']);
    expect(seen.asked).toHaveLength(2);
  });

  it('that is ahead can be changed, from what it is now', async () => {
    const seen = await bothWays({ write: 'saved' }, async () => {
      await press('Change the last day');
      expect((screen.getByLabelText('Last day') as HTMLInputElement).value).toBe('2099-05-31');
      fill('Last day', '2099-06-30');
      await press('Save the last day');
    });
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toEqual(['PATCH /api/pilot/admin/program-phases {"phase_id":"last-day","ended_on":"2099-06-30"}']);
  });
});

describe('what the gym wears with', () => {
  const card = () => screen.queryByRole('region', { name: 'How worn the gym looks' });
  /** What is drawn now, where the real share is a quarter. */
  const drawn = () => wearNow(0.25);
  beforeEach(() => { window.sessionStorage.clear(); jest.useFakeTimers({ now: new Date('2026-03-31T16:00:00Z') }); });
  afterEach(() => { cleanup(); jest.useRealTimers(); });
  const running = [phase('short', 'Taper', 'current', { program_name: 'Fight Camp', ended_on: '2026-04-04' }), phase('long', 'Spring', 'current', { ended_on: '2026-04-30' })];

  it('is said in words, and is the longest that is running', async () => {
    await open('new', { phases: running, gymWears: true });
    expect(card()?.textContent).toContain('wear with Youth Boxing — Spring: new on Mar 1, 2026, worn out on Apr 30, 2026. Today they are 50% of the way.');
  });

  it('is nothing until a running phase has a last day', async () => {
    await open('new', { phases: [phase('now', 'Prep', 'current')], gymWears: true });
    expect(card()?.textContent).toContain('it starts once a running phase has an end date');
  });

  it('is not said to another gym, whose phases the walls do not follow, nor in the old look, which does not wear', async () => {
    await open('new', { phases: running });
    expect(card()).toBeNull();
    await open('old', { phases: running, gymWears: true });
    expect(card()).toBeNull();
  });

  it('plays from the first day to the last, stands there a moment, and is back at today', async () => {
    await open('new', { phases: running, gymWears: true });
    const sees: number[] = [];
    const leave = subscribeWear(() => sees.push(drawn()));
    await press('▶ Play it, first day to last');
    act(() => { jest.advanceTimersByTime(60_000); });
    leave();
    expect(sees[0]).toBe(0.25); // whatever played before is let go
    expect(sees[1]).toBe(0);
    expect(Math.max(...sees)).toBe(1);
    expect([...sees.slice(1, 52)].sort((a, b) => a - b)).toEqual(sees.slice(1, 52));
    expect(sees.at(-1)).toBe(0.25);
    expect(screen.getByRole('button', { name: '▶ Play it, first day to last' })).toBeTruthy();
  });

  it('stops where it is pressed, and when the page is left', async () => {
    await open('new', { phases: running, gymWears: true });
    await press('▶ Play it, first day to last');
    act(() => { jest.advanceTimersByTime(3_000); });
    expect(drawn()).toBe(0.2);
    await press('■ Back to today');
    expect(drawn()).toBe(0.25);
    await press('▶ Play it, first day to last');
    act(() => { jest.advanceTimersByTime(3_000); });
    cleanup();
    expect(drawn()).toBe(0.25);
    act(() => { jest.advanceTimersByTime(60_000); });
    expect(drawn()).toBe(0.25);
  });

  it('is the last day at once, and stays, where less movement was asked for', async () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes('reduce') })) as unknown as typeof window.matchMedia;
    try {
      await open('new', { phases: running, gymWears: true });
      await press('▶ Play it, first day to last');
      act(() => { jest.advanceTimersByTime(60_000); });
      expect(drawn()).toBe(1);
      await press('■ Back to today');
      expect(drawn()).toBe(0.25);
    } finally { delete (window as Partial<typeof window>).matchMedia; }
  });
});

describe('the banners', () => {
  it('hang by how each phase stands', async () => {
    const box = await open('new', {});
    expect([...box.querySelectorAll('ul > li')].map((one) => one.className)).toEqual(['banner rolled', 'banner up', 'banner up', 'banner down']);
  });

  it('none of them hangs over an empty list: that is a card on the wall', async () => {
    const box = await open('new', { phases: [] });
    expect(screen.getByText('No phases declared').closest('[data-paper]')?.className).toBe('blank');
    expect(box.querySelector('.banner')).toBeNull();
  });

  it('say a refusal on the one that was pressed, and in sight', async () => {
    const seen = jest.fn();
    Element.prototype.scrollIntoView = seen;
    const box = await open('new', { write: 'refused' });
    await press('Set the last day', 1);
    await press('Save the last day');
    const now = box.querySelectorAll('ul > li')[1];
    expect(now.querySelector('[role="alert"]')?.textContent).toContain('Pick the last day of the phase.');
    fill('Last day', '2026-08-01');
    await press('Save the last day');
    expect(now.querySelector('[role="alert"]')?.textContent).toContain('That cannot be done.');
    await press('Start phase');
    expect(now.querySelector('[role="alert"]')).toBeNull();
    expect(box.querySelector('section [role="alert"]')?.textContent).toContain('A phase needs a program, a name, and a start date.');
    expect(seen).toHaveBeenCalledTimes(3);
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it.each([
    ['a start', async () => { letter(); await press('Start phase'); }],
    ['an end', async () => { await press('Set the last day', 1); fill('Last day', '2026-08-01'); await press('Save the last day'); }],
    ['a queued phase taken off', async () => { await press('Cancel queued phase'); await press('Remove queued phase'); }],
  ])('say a list that failed after %s that was saved at the head of the page, not on the button that worked', async (_what, then) => {
    const box = await open('new', { write: 'saved, then the list fails' });
    await then();
    expect(box.querySelector(':is(li, section) [role="alert"]')).toBeNull();
    expect(box.querySelector('.room > [role="alert"]')?.textContent).toContain('Unable to load program phases.');
  });
});
