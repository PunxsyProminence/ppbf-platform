/**
 * @jest-environment jsdom
 */

// THE WORK IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests. What the page does with an answer is held in page.test.tsx.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { THE_WORK_PAGE } from '@/components/athleteRecordPages';
import { handOffArrivalAthlete } from '@/components/decisionLoopArrival';
import { LOOK_KEY } from '@/components/look/looks';

import InterventionExecutionsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));
const mockWho = { role: 'coach' };
jest.mock('@/components/roleSession', () => ({ getRoleSessionSnapshot: () => mockWho, subscribeRoleSession: () => () => {} }));
jest.mock('next/navigation', () => ({ usePathname: () => '/coach/intervention-executions' }));
if (!globalThis.crypto?.randomUUID) Object.defineProperty(globalThis, 'crypto', { value: { randomUUID: () => 'one' }, configurable: true });

const LONG = 'Maximiliana Bartholomew-Featherstonehaugh de la Cruz y Montgomery-Wellington';
const run = (n: number, more: object = {}) => ({
  execution_id: `e-${n}`, lineage_id: `line-${n}`, version: 1, athlete_id: 'ath-1', athlete_name: 'Jordan P.', protocol_id: 'p-1', protocol_version: 2, protocol_title: `Hands home ${n}`, status: 'in_progress', session_run_id: null,
  planned_exposure: { rounds: 6 }, planned_task_context: '', actual_exposure: {}, trained_context: 'unknown', adherence: 'unknown', deviations: '', stop_change_reason: '', notes: '', correction_reason: '', created_at: '2026-08-16T16:00:00.000Z', row_version: `v-${n}`,
  trained_task_context_key: null, actual_start: null, decision_id: null, ...more,
});
const RUNS = [
  run(1, { session_run_id: 'sess-1', trained_task_context_key: 'context:open_floor', actual_start: '2026-08-16T16:00:00.000Z', decision_id: 'd-1' }),
  run(2, { status: 'completed', adherence: 'delivered_as_planned', actual_exposure: { rounds: 6 }, notes: 'Asked for one more.' }),
  run(3, { status: 'stopped', adherence: 'under_delivered', actual_exposure: { rounds: 2 }, deviations: 'two, not six', stop_change_reason: 'out of time', correction_reason: 'miscounted', version: 2, athlete_name: LONG }),
  run(4, { status: 'completed', athlete_name: null, protocol_title: null, planned_exposure: {}, created_at: 'not a time' }),
];
type Read = object[] | 'fails' | 'waiting';
type Write = 'saved' | 'refused' | 'waiting' | 'late' | 'replayed' | 'reused' | 'changed';
interface Server { runs?: Read; protocols?: Read; decisions?: Read; write?: Write; reread?: Read; arrives?: string }
let asked: string[] = [];
/** Lets a write that is `late` be refused at last. */
let answerNow = () => {};
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  if (server.arrives) handOffArrivalAthlete(server.arrives, THE_WORK_PAGE);
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '').replace(/"request_key":"[^"]+"/, '"request_key":"one"')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (what: Read, key = 'items') => (what === 'waiting' ? new Promise(() => {}) : what === 'fails' ? answer({}, 500) : answer({ [key]: what }));
    if (init?.method) {
      if (server.write === 'late') return new Promise((resolve) => { answerNow = () => resolve({ ok: false, status: 409, json: async () => ({ error: 'Not while it is in use.' }) }); });
      if (server.write === 'waiting') return new Promise(() => {});
      if (server.write === 'refused') return answer({ error: 'Not while it is in use.' }, 409);
      if (server.write === 'reused') return answer({ code: 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED' }, 409);
      if (server.write === 'changed') return answer({ code: 'INTERVENTION_RECORD_CHANGED' }, 409);
      return answer({ replayed: server.write === 'replayed', item: init.method === 'POST' ? run(9) : run(1, { status: 'stopped', stop_change_reason: 'as the server has it' }) });
    }
    if (url.includes('/intervention-executions')) return read(asked.some((one) => /^(POST|PATCH)/.test(one)) && server.reread ? server.reread : server.runs ?? RUNS);
    if (url.endsWith('/intervention-protocols')) return read(server.protocols ?? [{ protocol_id: 'p-1', title: 'Hands home', version: 2, athlete_id: null, status: 'active' }]);
    if (url.endsWith('/athletes/list')) return read([{ athlete_id: 'ath-1', full_name: 'Jordan P.' }, { athlete_id: 'ath-3', full_name: LONG }]);
    if (url.includes('/shadow/decisions')) return read(server.decisions ?? [{ decision_id: 'd-1', decision_text: 'Guard first', decided_at: '2026-08-10T16:00:00.000Z', status: 'active' }], 'decisions');
    return read([]);
  }) as unknown as typeof fetch;
  const { container } = render(<InterventionExecutionsPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = async (id: string, value: string) => { fireEvent.change(document.getElementById(id)!, { target: { value } }); await settle(); };
const start = async () => { await type('exec-athlete', 'ath-1'); await type('exec-protocol', 'p-1'); await type('exec-decision', 'd-1'); await press('Start execution'); };
const close = async () => { await press('Close out'); await type('close-exposure-rounds-e-1', '5'); await type('close-notes-e-1', 'typed'); await press('Record close-out'); };
const correct = async () => { await press('Correct record', 1); await type('correct-reason-e-2', 'miscounted'); await press('Record correction'); };

/** Every word with the kind of part it stands in, every control, every notice and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, [title]')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('inputmode'), one.getAttribute('title'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, box.querySelector(`label[for="${one.id}"]`)?.textContent,
  ].join('|'));
  const notices = [...box.querySelectorAll('.alert, .badge, .empty, [role]')].map((one) => `${one.getAttribute('role')} ${one.className} ${one.textContent}`);
  // What stands elsewhere in the new look: what was said, and its Retry, beside what was pressed.
  return { words: words.sort(), offers: offers.sort(), notices: notices.sort(), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('.book') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].offers.length).toBeGreaterThan(6);
  return seen[1];
}
beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const SHUT = [run(1, { status: 'completed' }), ...RUNS.slice(1)];
describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['runs of every kind', {}, () => {}, 'SPAN Logged during a live session'],
    ['nothing on record', { runs: [] }, () => {}, 'DIV No executions on record'],
    ['the runs on their way', { runs: 'waiting' }, () => {}, 'BUTTON Start execution'],
    ['runs that could not be read', { runs: 'fails' }, () => {}, 'P Unable to load executions.'],
    ['one athlete\'s list', { arrives: 'ath-3' }, () => {}, 'BUTTON Show every athlete'],
    ['decisions that could not be read', { decisions: 'fails' }, () => type('exec-athlete', 'ath-1'), 'P Their decisions could not be loaded. You can still start without one.'],
    ['an earlier start', {}, () => type('exec-when', 'earlier'), 'LABEL Started at (gym time)'],
    ['a start with nobody picked', {}, () => press('Start execution'), 'P Pick an athlete and a protocol first.'],
    ['a start that is kept', {}, start, 'BUTTON Start execution'],
    ['a start on its way', { write: 'waiting' }, start, 'BUTTON Starting…'],
    ['a start that is refused', { write: 'refused' }, start, 'P Not while it is in use.'],
    ['a start that was already in', { write: 'replayed' }, start, 'P This start was already recorded by your earlier try, so no new run was made. The run below is that one. It has no recorded start. If that is wrong, use Correct record.'],
    ['a start that was in with other answers, and no new list', { write: 'reused', reread: 'fails' }, start, 'P Saved'],
    ['a close-out being written', {}, () => press('Close out'), 'BUTTON Record close-out'],
    ['a close-out that is kept', {}, close, 'BUTTON Close out'],
    ['a close-out that is kept and the list not read again', { reread: 'fails' }, close, 'P as the server has it'],
    ['a close-out that is refused', { write: 'refused' }, close, 'P Not while it is in use.'],
    ['a close-out of a run that was already closed', { write: 'changed', reread: SHUT }, close, 'P This run is already closed, so this close-out was not saved again. What you typed is still below.'],
    ['a close-out of a run that changed', { write: 'changed' }, close, 'P Failed'],
    ['a close-out that is not saved and the list not read again', { write: 'changed', reread: 'fails' }, close, 'P This close was not saved: the run changed, and the screen could not refresh. Use Retry, then check the run.'],
    ['a correction being written', {}, () => press('Correct record', 2), 'OPTION Still in progress (reopen)'],
    ['a correction with no reason', {}, async () => { await press('Correct record', 1); await press('Record correction'); }, 'P Say what was wrong with the record before correcting it.'],
    ['a correction that is refused', { write: 'refused' }, correct, 'P Not while it is in use.'],
    ['a correction that is kept', {}, correct, 'BUTTON Correct record'],
    ['a correction given up', {}, async () => { await press('Correct record', 1); await press('Cancel'); }, 'BUTTON Correct record'],
  ] as [string, Server, () => Promise<void> | void, string][])('with %s', async (_what, server, then, says) => {
    expect((await bothWays(server, then)).words).toContain(says);
  });

  it('keeps what was typed when a close-out is refused, and sends each once', async () => {
    const seen = await bothWays({ write: 'refused' }, close);
    expect(seen.offers.filter((one) => /^INPUT\|close-(exposure-rounds|notes)-e-1\|/.test(one)).map((one) => one.split('|')[7])).toEqual(['5', 'typed']);
    expect(seen.asked.filter((one) => one.startsWith('PATCH'))).toHaveLength(1);
  });
});

describe('in both looks', () => {
  it.each([['a start', start, 'Starting…'], ['a close-out', close, 'Recording…'], ['a correction', correct, 'Recording…']] as const)('says of the button that was pressed for %s that it is at work, and of no other', async (_, go, says) => {
    const seen = await bothWays({ write: 'waiting' }, async () => { if (go === start) await press('Close out'); await go(); });
    expect(seen.words.filter((one) => one.endsWith('ing…'))).toEqual([`BUTTON ${says}`]);
  });
});

describe('the duplicate book', () => {
  const alert = () => screen.getByRole('alert');

  it('keeps work in progress in the book and shows a closed run torn out, whatever came of it', async () => {
    const box = await open('new', {});
    expect([...box.querySelectorAll('.slips > .slip')].map((one) => [one.classList.contains('running'), one.classList.contains('torn')])).toEqual([[true, false], [false, true], [false, true], [false, true]]);
  });

  it('has the plan on the copy and what was done beside it, on every slip', async () => {
    const box = await open('new', {});
    expect([...box.querySelectorAll('.halves')].map((one) => [...one.children].map((half) => half.textContent)))
      .toEqual([['Planned: rounds: 6', 'Actual: none recorded'], ['Planned: rounds: 6', 'Actual: rounds: 6'], ['Planned: rounds: 6', 'Actual: rounds: 2'], ['Planned: none recorded', 'Actual: none recorded']]);
  });

  it('never says that there is nothing while the runs are on their way or could not be read', async () => {
    for (const runs of ['waiting', 'fails'] as const) {
      await open('new', { runs });
      expect(screen.queryByText('No executions on record')).toBeNull();
    }
  });

  it('says a refusal where it was pressed, over the fields it is about, and what is about the list over the page', async () => {
    let box = await open('new', { write: 'refused' });
    await start();
    expect(alert().closest('.book')).not.toBeNull();
    await close();
    expect(alert().closest('.slip')).toBe(box.querySelector('.slip'));
    expect(alert().closest('.writing')?.firstElementChild).toBe(alert());
    // The form it was about is shut: it is said over the page and not lost.
    await press('Cancel');
    expect(alert().nextElementSibling).toBe(box.querySelector('.book'));
    for (const [server, then] of [[{ reread: 'fails' }, close], [{ reread: 'fails' }, start], [{ runs: 'fails' }, () => {}]] as [Server, () => Promise<void> | void][]) {
      box = await open('new', server);
      await then();
      expect(alert().nextElementSibling).toBe(box.querySelector('.book'));
    }
  });

  const overThePage = (box: HTMLElement, what = alert()) => {
    expect(what.closest('.book, .slip')).toBeNull();
    expect(what.nextElementSibling).toBe(box.querySelector('.book'));
  };

  it('never leaves the refusal of one start under the button for another: it goes over the page and says whose it was', async () => {
    for (const change of [() => type('exec-athlete', 'ath-3'), () => type('exec-protocol', '')]) {
      const box = await open('new', { write: 'refused' });
      await start();
      expect(alert().closest('.book')).not.toBeNull();
      await change();
      overThePage(box);
      expect(alert().textContent).toContain('Not while it is in use.');
      expect(alert().textContent).toContain('Jordan P. · Hands home (v2)');
      // Picked again, it is a start nobody has tried yet.
      await type('exec-athlete', 'ath-1');
      await type('exec-protocol', 'p-1');
      overThePage(box);
    }
  });

  it('says a refusal that comes after somebody else was picked over the page', async () => {
    const box = await open('new', { write: 'late' });
    await start();
    await type('exec-athlete', 'ath-3');
    answerNow();
    await settle();
    overThePage(box);
    expect(alert().textContent).toContain('Jordan P. · Hands home (v2)');
  });

  it('opens a form fresh, with nothing on it that was said about the one before', async () => {
    for (const again of [() => press('Close out'), () => press('Correct record')]) {
      const box = await open('new', { write: 'changed' });
      await close();
      expect(alert().closest('.writing')).not.toBeNull();
      await press('Cancel');
      await again();
      expect(box.querySelector('.writing')).not.toBeNull();
      overThePage(box);
      expect(alert().textContent).toContain('Hands home 1 (v2) · Jordan P.');
    }
    const box = await open('new', { write: 'changed', reread: SHUT });
    await close();
    await press('Correct record', 0);
    overThePage(box, screen.getByRole('status'));
    expect(screen.getByRole('status').textContent).toContain('Hands home 1 (v2) · Jordan P.');
  });

  it('says that a run was closed already over what was typed, and that a start was in already over the page', async () => {
    const box = await open('new', { write: 'changed', reread: SHUT });
    await close();
    expect(box.querySelector('.writing')?.firstElementChild).toBe(screen.getByRole('status'));
    const again = await open('new', { write: 'replayed' });
    await start();
    expect(screen.getByRole('status').nextElementSibling).toBe(again.querySelector('.book'));
  });

  it('says the same refusal anew the second time, so that a screen reader does too, and leaves the keyboard on Retry', async () => {
    await open('new', { write: 'refused' });
    await start();
    const first = alert().querySelector('.alert-msg');
    await press('Start execution');
    expect(alert().querySelector('.alert-msg')).not.toBe(first);
    expect(alert().querySelector('.alert-msg')?.textContent).toBe(first?.textContent);
    await open('new', { reread: 'fails' });
    await start();
    const [retry, words] = [screen.getByRole('button', { name: 'Retry' }), alert().querySelector('.alert-msg')];
    retry.focus();
    await press('Retry');
    expect(alert().querySelector('.alert-msg')).not.toBe(words);
    expect(document.activeElement).toBe(retry);
  });

  it('brings what was said into sight once it is on the page', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function into(this: Element) { seen.push(this.textContent ?? ''); };
    await open('new', { write: 'refused' });
    await close();
    expect(seen).toEqual([alert().textContent]);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['coach,admin']);
});
