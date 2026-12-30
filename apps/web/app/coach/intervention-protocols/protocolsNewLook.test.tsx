/**
 * @jest-environment jsdom
 */

// INTERVENTION PROTOCOLS IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, notices and requests. What the page does with an answer is held in page.test.tsx.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import InterventionProtocolsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));
const mockWho = { role: 'coach' };
jest.mock('@/components/roleSession', () => ({ getRoleSessionSnapshot: () => mockWho, subscribeRoleSession: () => () => {} }));
jest.mock('next/navigation', () => ({ usePathname: () => '/coach/intervention-protocols' }));

const protocol = (n: number, more: object = {}) => ({
  protocol_id: `p-${n}`, lineage_id: `line-${n}`, version: 1, athlete_id: 'ath-1', athlete_name: 'Jordan P.', title: `Hands home ${n}`, target_problem: 'the right hand drops', hypothesis: 'he rushes', intervention_description: 'jab, touch the cheek',
  intended_task_context: '', intended_exposure: { rounds: 6 }, expected_outcome: 'hand back 8 of 10', contradicting_evidence: 'drops when fresh', alternative_explanations: '', evaluation_plan: 'count from film', status: 'active',
  supersedes_protocol_id: null, created_at: '2026-08-16T16:00:00.000Z', behaviour_key: 'guard', ...more,
});
const LONG = 'Maximiliana Bartholomew-Featherstonehaugh de la Cruz y Montgomery-Wellington';
const PROTOCOLS = [
  protocol(1),
  protocol(2, { version: 2, athlete_id: null, athlete_name: null, behaviour_key: null, contradicting_evidence: '', intended_exposure: {} }),
  protocol(3, { version: 3, status: 'retired', athlete_name: LONG, created_at: 'not a time' }),
  protocol(4, { status: 'retired', behaviour_key: 'gone' }),
];
type Read = object[] | 'fails' | 'waiting';
interface Server { protocols?: Read; roster?: Read; names?: Read; versions?: Read; write?: 'saved' | 'refused' | 'waiting' | 'late' | 'lost' | 'broken'; rereadFails?: true; rereadWaits?: true }
let asked: string[] = [];
/** Lets a write that is `late` be kept, or refused, at last. */
let answerNow: (kept: boolean) => void = () => {};
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const read = (what: Read, key = 'items') => (what === 'waiting' ? new Promise(() => {}) : what === 'fails' ? answer({}, 500) : answer({ [key]: what }));
    if (init?.method && server.write === 'late') return new Promise((resolve) => { answerNow = (kept) => resolve({ ok: kept, status: kept ? 200 : 409, json: async () => (kept ? { item: {} } : { error: 'Not while it is in use.' }) }); });
    if (init?.method && server.write === 'broken') return answer({ error: 'Internal error.' }, 500);
    if (init?.method && server.write === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (init?.method) return server.write === 'waiting' ? new Promise(() => {}) : server.write === 'refused' ? answer({ error: 'Not while it is in use.' }, 409) : answer({ item: init.method === 'POST' ? {} : protocol(9, { title: 'As the server has it' }) });
    if (url.includes('lineage_id')) return read(server.versions ?? [protocol(20, { status: 'superseded', title: 'Hands' }), protocol(2, { version: 2, supersedes_protocol_id: 'p-20' })]);
    if (server.rereadWaits && asked.some((one) => one.startsWith('POST'))) return new Promise(() => {});
    if (server.rereadFails && asked.some((one) => /^(POST|PATCH)/.test(one))) return read('fails');
    if (url.endsWith('/intervention-protocols')) return read(server.protocols ?? PROTOCOLS);
    if (url.endsWith('/athletes/list')) return read(server.roster ?? [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }, { athlete_id: 'ath-3', full_name: LONG }]);
    if (url.endsWith('/behaviour-keys')) return read(server.names ?? [{ behaviour_key: 'guard', label: 'Guard comes back', status: 'active' }, { behaviour_key: 'gone', label: 'An old name', status: 'retired' }], 'keys');
    return read([]);
  }) as unknown as typeof fetch;
  const { container } = render(<InterventionProtocolsPage />);
  await settle();
  return container;
}
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } });
const fill = () => { type('proto-title', 'Slip outside'); type('proto-target_problem', 'square feet'); type('proto-athlete', 'ath-1'); type('proto-behaviour', 'guard'); type('exposure-rounds', '4'); };

/** Every word with the kind of part it stands in, every control, every notice and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim() && !walker.currentNode.parentElement?.matches('.shut > p')) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('inputmode'), one.getAttribute('aria-describedby'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, box.querySelector(`label[for="${one.id}"]`)?.textContent,
  ].join('|'));
  const notices = [...box.querySelectorAll('.alert, .badge, .empty, [role]')].map((one) => `${one.getAttribute('role')} ${one.className} ${one.textContent}`);
  // Not here: why the roll is strapped up, which the old look has no roll to say it on.
  // What stands elsewhere in the new look: the buttons of a protocol under its card, and what went wrong beside what was pressed.
  return { words: words.sort(), offers, notices: notices.sort(), asked: [...asked] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('.card') !== null).toBe(look === 'new');
    await then();
    await settle();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].offers.length).toBeGreaterThan(15);
  return seen[1];
}
beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['active, retired, revised and general ones', {}, () => {}, 'P not written'],
    ['nothing on record', { protocols: [] }, () => {}, 'DIV No protocols on record'],
    ['the protocols on their way', { protocols: 'waiting' }, () => {}, 'BUTTON File protocol'],
    ['protocols that could not be read', { protocols: 'fails' }, () => {}, 'P Unable to load protocols.'],
    ['a roster that could not be read', { roster: 'fails' }, () => {}, 'OPTION Org-general'],
    ['no behaviour names', { names: [] }, () => {}, 'P This gym has no behaviour names yet.'],
    ['behaviour names that could not be read', { names: 'fails' }, () => {}, 'P The behaviour names could not be loaded. You can still file without one.'],
    ['one being revised', {}, () => press('Revise', 1), 'H2 Revise protocol (files version 3)'],
    ['a revision given up', {}, async () => { await press('Revise'); await press('Cancel'); }, 'H2 File a protocol'],
    ['an amount that is not one', {}, async () => { type('exposure-rounds', '-2'); await press('File protocol'); }, 'P rounds must be a positive number.'],
    ['a new one that is kept', {}, async () => { fill(); await press('File protocol'); }, 'BUTTON File protocol'],
    ['a new one that is refused', { write: 'refused' }, async () => { fill(); await press('File protocol'); }, 'P Not while it is in use.'],
    ['a new one on its way', { write: 'waiting' }, async () => { fill(); await press('File protocol'); }, 'BUTTON Filing…'],
    ['a new one kept and the list not read again', { rereadFails: true }, async () => { fill(); await press('File protocol'); }, 'P Saved'],
    ['a revision kept and the list not read again', { rereadFails: true }, async () => { await press('Revise'); await press('File revision'); }, 'SPAN As the server has it'],
    ['one retired', {}, () => press('Retire'), 'SPAN retired'],
    ['one that could not be retired', { write: 'refused' }, () => press('Retire', 1), 'P Not while it is in use.'],
    ['one retired and the list not read again', { rereadFails: true }, () => press('Retire'), 'P Saved'],
    ['one retired and no answer', { write: 'lost' }, () => press('Retire'), 'P Not known'],
    ['one retired and a server error', { write: 'broken' }, () => press('Retire'), 'P Not known'],
    ['a new one sent and a server error', { write: 'broken' }, async () => { fill(); await press('File protocol'); }, 'P Not known'],
    ['a new one sent and no answer', { write: 'lost' }, async () => { fill(); await press('File protocol'); }, 'P Not known'],
    ['two versions side by side', {}, () => press('Compare versions'), 'H3 Compare versions'],
    ['versions that could not be read', { versions: 'fails' }, () => press('Compare versions'), 'P Unable to load the versions to compare.'],
  ] as [string, Server, () => Promise<void> | void, string][])('with %s', async (_what, server, then, says) => {
    expect((await bothWays(server, then)).words).toContain(says);
  });

  it('keeps what was typed when a protocol is refused, clears it when it is kept, and sends it once', async () => {
    const go = async () => { fill(); await press('File protocol'); };
    const typed = (seen: { offers: string[] }) => seen.offers.filter((one) => /\|(proto-title|exposure-rounds|proto-athlete)\|/.test(one)).map((one) => one.split('|')[6]);
    expect(typed(await bothWays({ write: 'refused' }, go))).toEqual(['ath-1', 'Slip outside', '4']);
    const kept = await bothWays({}, go);
    expect(typed(kept)).toEqual(['', '', '']);
    expect(kept.asked.filter((one) => one.startsWith('POST'))).toHaveLength(1);
  });
});

describe('in both looks', () => {
  const held = (seen: { offers: string[] }, id: string) => seen.offers.find((one) => one.split('|')[1] === id)?.split('|')[6];
  const posts = (seen: { asked: string[] }) => seen.asked.filter((one) => one.startsWith('POST')).map((one) => JSON.parse(one.slice(one.indexOf('{'))) as Record<string, unknown>);

  it('keeps the words typed while a filing is on its way, with whose they are, and clears the words that were sent', async () => {
    const seen = await bothWays({ write: 'late' }, async () => {
      fill();
      await press('File protocol');
      type('proto-hypothesis', 'typed since');
      type('proto-title', 'Another one');
      type('exposure-minutes', '9');
      answerNow(true);
      await settle();
      await press('File protocol');
    });
    expect(['proto-title', 'proto-target_problem', 'proto-hypothesis', 'proto-athlete', 'proto-behaviour', 'exposure-rounds', 'exposure-minutes'].map((id) => held(seen, id))).toEqual(['Another one', '', 'typed since', 'ath-1', 'guard', '', '9']);
    // Without the athlete it would be an org-general protocol, which every coach can read.
    expect(posts(seen).map((one) => [one.title, one.athlete_id, one.behaviour_key])).toEqual([['Slip outside', 'ath-1', 'guard'], ['Another one', 'ath-1', 'guard']]);
  });

  it('keeps whose they are for a number typed since, too, and lets the coach say that it is for nobody', async () => {
    const go = (since: () => void) => async () => { fill(); await press('File protocol'); since(); answerNow(true); await settle(); };
    expect(held(await bothWays({ write: 'late' }, go(() => type('exposure-minutes', '9'))), 'proto-athlete')).toBe('ath-1');
    expect(held(await bothWays({ write: 'late' }, go(() => { type('proto-title', 'For anybody'); type('proto-athlete', ''); })), 'proto-athlete')).toBe('');
    // Nothing typed since, or only blanks: the sheet is clean.
    expect(held(await bothWays({ write: 'late' }, go(() => type('proto-title', '  '))), 'proto-athlete')).toBe('');
  });

  it('keeps and shows whose they are after a revision, also when the roster was not read and the behaviour is an old one', async () => {
    const seen = await bothWays({ write: 'late', roster: 'fails', protocols: [protocol(1, { behaviour_key: 'gone' })] }, async () => {
      await press('Revise');
      await press('File revision');
      type('proto-target_problem', 'typed since');
      answerNow(true);
      await settle();
      expect(screen.getByRole('heading', { name: 'File a protocol' })).toBeTruthy();
      const picked = (id: string) => (document.getElementById(id) as HTMLSelectElement).selectedOptions[0]?.textContent;
      expect([picked('proto-athlete'), picked('proto-behaviour')]).toEqual(['Jordan P.', 'An old name (current)']);
      await press('File protocol');
    });
    expect(posts(seen).map((one) => [one.target_problem, one.athlete_id, one.behaviour_key])).toEqual([['typed since', 'ath-1', 'gone']]);
  });

  it('says that there is none whenever the list was read and is empty, also under a refusal', async () => {
    for (const go of [async () => { type('exposure-rounds', '-2'); await press('File protocol'); }, async () => { fill(); await press('File protocol'); }]) {
      const seen = await bothWays({ protocols: [], write: 'refused' }, go);
      expect(seen.words).toContain('P Failed');
      expect(seen.words).toContain('DIV No protocols on record');
    }
    expect((await bothWays({ protocols: 'fails' })).words).not.toContain('DIV No protocols on record');
  });

  it('says of the button that was pressed that it is at work, and of no other', async () => {
    const seen = await bothWays({ write: 'waiting' }, () => press('Retire'));
    expect(seen.words).toContain('BUTTON File protocol');
    expect(seen.words).not.toContain('BUTTON Filing…');
  });

  it('never says that there is none when the list was never read, also not between a filing that is kept and the next read', async () => {
    const seen = await bothWays({ protocols: 'fails', rereadWaits: true }, async () => { fill(); await press('File protocol'); });
    expect(seen.asked.filter((one) => one.startsWith('GET /api/pilot/coach/intervention-protocols'))).toHaveLength(2);
    expect(seen.notices).toEqual([]);
    expect(seen.words).not.toContain('DIV No protocols on record');
  });
});

describe('the tool roll', () => {
  const alerts = () => screen.getAllByRole('alert');

  it('has a pocket for each protocol, the words on the card and the buttons on the lip under it', async () => {
    const box = await open('new', {});
    const pockets = [...box.querySelectorAll('.pockets > .pocket')] as HTMLElement[];
    expect(pockets.map((one) => one.classList.contains('retired'))).toEqual([false, false, true, true]);
    expect(pockets.map((one) => within(one.querySelector('.lip') as HTMLElement).queryAllByRole('button').map((button) => button.textContent)))
      .toEqual([['Revise', 'Retire'], ['Revise', 'Retire', 'Compare versions'], ['Compare versions'], []]);
    expect(pockets[2].textContent).toContain(LONG);
  });

  it.each([['on its way', 'waiting', 'Loading…'], ['not read', 'fails', 'Unable to load protocols.']] as const)('stays strapped up, and says why on itself, while it is %s', async (_, protocols, says) => {
    const box = await open('new', { protocols });
    expect(box.querySelector('.shut')?.textContent).toBe(says);
    // A refusal of the form takes nothing away from that.
    type('exposure-rounds', '-2');
    await press('File protocol');
    expect(box.querySelector('.shut')?.textContent).toBe(says);
    expect(screen.queryByText('No protocols on record')).toBeNull();
    expect(box.querySelectorAll('.pocket')).toHaveLength(0);
  });

  it('lies open when it was read, also with nothing in it', async () => {
    const box = await open('new', { protocols: [] });
    expect(box.querySelector('.shut')).toBeNull();
    // An empty roll that was read is not strapped up again by a refusal of the form.
    type('exposure-rounds', '-2');
    await press('File protocol');
    expect(alerts()).toHaveLength(1);
    expect(box.querySelector('.shut')).toBeNull();
    expect((await open('new', {})).querySelector('.shut')).toBeNull();
  });

  it('says a refusal beside what was pressed, and what is about the list over the page', async () => {
    let box = await open('new', { write: 'refused' });
    await press('Retire', 1);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].closest('.pocket')).toBe(box.querySelectorAll('.pocket')[1]);
    await press('File protocol');
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].closest('.card')).not.toBeNull();
    for (const [server, button] of [[{ rereadFails: true }, 'Retire'], [{ rereadFails: true }, 'File protocol'], [{ protocols: 'fails' }, null]] as [Server, string | null][]) {
      box = await open('new', server);
      if (button) await press(button);
      expect(alerts()[0].nextElementSibling).toBe(box.querySelector('.card'));
    }
  });

  it('never leaves the refusal of one filing on the sheet for another: it goes over the page and says whose it was', async () => {
    const overThePage = (box: HTMLElement) => {
      expect(alerts()[0].closest('.card')).toBeNull();
      expect(alerts()[0].nextElementSibling).toBe(box.querySelector('.card'));
      expect(alerts()[0].textContent).toContain('Not while it is in use.');
    };
    for (const change of [() => type('proto-athlete', 'ath-3'), () => press('Revise')]) {
      const box = await open('new', { write: 'refused' });
      fill();
      await press('File protocol');
      expect(alerts()[0].closest('.card')).not.toBeNull();
      await change();
      overThePage(box);
      expect(alerts()[0].textContent).toContain('Slip outside · Jordan P.');
    }
    let box = await open('new', { write: 'refused' });
    await press('Revise');
    await press('File revision');
    expect(alerts()[0].closest('.card')).not.toBeNull();
    await press('Cancel');
    overThePage(box);
    expect(alerts()[0].textContent).toContain('Hands home 1 · Jordan P.');
    // The athlete changed while it was on its way.
    box = await open('new', { write: 'late' });
    fill();
    await press('File protocol');
    type('proto-athlete', 'ath-3');
    answerNow(false);
    await settle();
    overThePage(box);
    expect(alerts()[0].textContent).toContain('Slip outside · Jordan P.');
  });

  it('says the same refusal anew the second time, so that a screen reader does too', async () => {
    await open('new', { write: 'refused' });
    await press('Retire', 1);
    const [first, words] = [alerts()[0].querySelector('.alert-msg'), alerts()[0].textContent];
    await press('Retire', 1);
    expect(alerts()[0].textContent).toBe(words);
    expect(alerts()[0].querySelector('.alert-msg')).not.toBe(first);
  });

  it('names the athlete kept from a revision in a refusal, also when the roster was not read', async () => {
    await open('new', { write: 'late', roster: 'fails', protocols: [protocol(1)] });
    await press('Revise');
    await press('File revision');
    type('proto-title', 'Typed since');
    answerNow(true);
    await settle();
    await press('File protocol');
    answerNow(false);
    await settle();
    expect(alerts()[0].closest('.card')).not.toBeNull();
    type('proto-athlete', '');
    expect(alerts()[0].closest('.card')).toBeNull();
    expect(alerts()[0].textContent).toContain('Typed since · Jordan P.');
  });

  it('brings what went wrong into sight once it is on the page', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function into(this: Element) { seen.push(this.textContent ?? ''); };
    await open('new', { write: 'refused' });
    await press('Retire', 1);
    expect(seen).toEqual([alerts()[0].textContent]);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
});

it.each(['old', 'new'] as const)('stands behind the same door in the %s look', async (look) => {
  const box = await open(look, {});
  expect([...box.querySelectorAll('[data-gate]')].map((one) => one.getAttribute('data-gate'))).toEqual(['coach,admin']);
});
