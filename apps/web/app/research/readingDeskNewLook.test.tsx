/**
 * @jest-environment jsdom
 */

// THE RESEARCH INBOX, THE LIBRARY AND THE SUBMISSION REVIEW IN BOTH LOOKS, through the pages themselves (issue #3131): one server, two
// drawings, the same words, controls, notices and requests, in the same order. The new one is a reading desk, and it may
// never blur whose words they are: a person's, an approved source's, or the page's own.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import ResearchQAChatPage from './chat/page';
import ResearchIntakePage from './page';
import ResearchSubmissionReviewPage from './review/page';

const mockShell: object[] = [];
jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, ...shell }: { children: ReactNode }) => { mockShell.push(shell); return children; },
}));

type Answer = object | number | 'lost' | 'waiting';
/** An answer that comes when the test says so. */
function later() {
  let say: (answer: object | number) => void = () => {};
  const answer: Promise<object | number> = new Promise((resolve) => { say = resolve; });
  return { answer, say: async (what: object | number) => { say(what); await settle(); } };
}
/** What the server says to each address, in the order it is asked; the last answer is said again. */
type Server = Record<string, Answer[]>;
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });

async function open(Page: () => ReactNode, look: 'old' | 'new', server: Server, role: 'admin' | 'coach' | 'parent' | 'platform_owner') {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  createPersistentRoleSession(role);
  asked = [];
  mockShell.length = 0;
  const left = Object.entries(server).map(([part, answers]): [string, Answer[]] => [part, [...answers]]);
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    if (url.includes('/auth/session')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ authenticated: true, role: role === 'admin' ? 'organization_admin' : role }) });
    const answers = left.find(([part]) => `${init?.method ?? 'GET'} ${url}`.includes(part))?.[1];
    const how = (answers && answers.length > 1 ? answers.shift() : answers?.[0]) ?? { items: [] };
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve(how).then((what: object | number) => {
      const status = typeof what === 'number' ? what : 200;
      return { ok: status < 400, status, json: async () => (typeof what === 'number' ? { error: 'That cannot be done.' } : JSON.parse(JSON.stringify(what))) };
    });
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}

/** Every word with the kind of part it stands in, every control and its state, every notice. Two things stand elsewhere in the
    new look, and are put back where the old one has them before the two are compared: how sure an answer is (before it, not
    under it), and what came back for a corrected label (on its own card, not beside the form). */
function told(page: HTMLElement) {
  const box = page.cloneNode(true) as HTMLElement;
  // A copy keeps what is written in the page, and not what somebody typed or picked.
  const typed = [...page.querySelectorAll<HTMLInputElement>('a, button, input, textarea')].map((one) => one.value);
  for (const foot of box.querySelectorAll('.answer > .foot')) foot.parentElement?.append(foot);
  for (const said of box.querySelectorAll('.corrected')) {
    const form = [...box.querySelectorAll('button')].find((one) => one.textContent === 'Register general research')?.parentElement;
    if (said.textContent) form?.append(said); else said.remove();
  }
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`.replace(/\d\d:\d\d:\d\d/g, 'TIME'));
  const controls = [...box.querySelectorAll<HTMLInputElement>('a, button, input, textarea')].map((one, at) => [one.tagName, one.textContent, one.getAttribute('href'), typed[at], one.getAttribute('placeholder'), one.disabled].join('|'));
  const notices = [...box.querySelectorAll('.badge, .plaque, [role="alert"], [role="status"], [role="log"], [role="tab"], [role="tabpanel"]')].map((one) => `${one.tagName} ${one.getAttribute('role')} ${one.getAttribute('aria-live')} ${one.getAttribute('aria-selected')} ${(one as HTMLElement).hidden} ${one.getAttribute('role') === 'tabpanel' ? '' : one.textContent}`.replace(/\d\d:\d\d:\d\d/g, 'TIME'));
  return { words, controls, notices, asked: [...asked], shell: mockShell.at(-1) };
}
const inBoth = (Page: () => ReactNode) => async (server: Server, then: () => Promise<void> | void = () => {}, role: Parameters<typeof open>[3] = 'admin') => {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(Page, look, server, role);
    expect(box.querySelectorAll('.desk')).toHaveLength(look === 'new' ? 1 : 0);
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
};
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };

const looked = jest.fn();
beforeEach(() => { window.localStorage.clear(); looked.mockClear(); Element.prototype.scrollIntoView = looked; });
afterEach(() => { cleanup(); clearRoleSession(); });

describe('The Library', () => {
  const bothWays = inBoth(ResearchQAChatPage);
  const signal = (event_id: number, more: object = {}) => ({ event_id, source_event_name: `SIGNAL_${event_id}`, evidence_label: null, source_status: 'recorded', review_state: 'pending_review', ...more });
  const claim = (more: object = {}) => ({ ok: true, claim: {
    answer: 'Longer rest, the study says.', status: 'supported', confidence: 78, researchRequirementId: null,
    evidence: [{ source_title: 'Demo Journal', document_name: 'Paper', authority_tier: 2, text_content: 'They rested longer.', study_population: 'adolescents', population_applicability: 'does_not_apply' }], ...more,
  } });
  const NOTHING = claim({ answer: 'Nothing approved answers this.', status: 'unsupported', confidence: 0, evidence: [], researchRequirementId: 41 });
  const ask = async (question: string) => { fireEvent.change(screen.getByPlaceholderText(/^Ask the Library/), { target: { value: question } }); await press('Ask'); };
  const STREAM = 'POST /api/pilot/shadow/research-projection {"limit":20}';

  it.each(['admin', 'coach', 'parent'] as const)('opens for the same people, on the same words and doors, for %s', async (role) => {
    const seen = await bothWays({ projection: [{ items: [1, 2, 3, 4, 5, 6, 7].map((id) => signal(id)) }] }, undefined, role);
    expect(seen.shell).toEqual({ roleLabel: 'The Library', routeLabel: '/research/chat', allowedRoles: ['athlete', 'coach', 'parent', 'admin', 'platform_owner', 'staff', 'volunteer'], room: 'file', showShellHeader: false });
    expect(seen.words).toContain('P SIGNAL_6');
    expect(seen.words).toContain('SPAN pending_review');
    expect(seen.controls.some((one) => one.startsWith('A|SHADOW Admin Console'))).toBe(role === 'admin');
    expect(seen.asked.filter((one) => !one.includes('/auth/session'))).toEqual([STREAM]);
  });

  it.each([
    ['is empty', { items: [] }, 'P No SHADOW research signals available.'],
    ['failed', 500, 'P Unable to load SHADOW research stream.'],
    ['never came', 'lost', 'P Failed to fetch'],
  ] as [string, Answer, string][])('when the stream %s', async (_what, answer, says) => {
    expect((await bothWays({ projection: [answer] })).words).toContain(says);
  });

  it('does not say there are no signals before the stream has answered', async () => {
    await open(ResearchQAChatPage, 'new', { projection: ['waiting'] }, 'admin');
    expect(screen.getByRole('heading', { name: 'SHADOW Research Stream' })).toBeTruthy();
    expect(screen.queryByText('No SHADOW research signals available.')).toBeNull();
  });

  it.each([
    ['answered from approved sources', [claim()], ['P Longer rest, the study says.', 'P Sources', 'SPAN A reviewer found it does not fit our athletes.', 'P Backed by approved Library evidence']],
    ['answered with nothing', [NOTHING], ['P Nothing approved answers this.', 'P No approved evidence found — logged as a research need']],
    ['not answered', [500], []],
    ['still out', ['waiting'], ['BUTTON Searching…']],
  ] as [string, Answer[], string[]][])('with a question %s', async (_what, answers, says) => {
    const seen = await bothWays({ claims: answers }, () => ask('  How long to rest?  '));
    expect(seen.words).toEqual(expect.arrayContaining(['P How long to rest?', ...says]));
    expect(seen.asked.filter((one) => one.includes('claims'))).toHaveLength(1);
    expect(seen.controls.filter((one) => one.endsWith('|true'))).toHaveLength(answers[0] === 'waiting' ? 2 : 0);
    expect(document.querySelectorAll('.lift.shut')).toHaveLength(answers[0] === 'waiting' ? 1 : 0);
  });

  it('with a note, kept on the page and sent nowhere', async () => {
    const seen = await bothWays({}, async () => { fireEvent.change(screen.getByPlaceholderText('Write your findings...'), { target: { value: 'Ask again.' } }); await press('Add Note To Transcript'); });
    expect(seen.words).toContain('P Note: Ask again.');
    expect(seen.asked.filter((one) => !one.includes('/auth/session'))).toEqual([STREAM]);
  });

  it('lays each kind of words on a paper of its own, and frames only an answer that names its sources', async () => {
    const box = await open(ResearchQAChatPage, 'new', { claims: [claim(), NOTHING] }, 'admin');
    await ask('First?');
    await ask('Second?');
    const kinds = [...box.querySelectorAll('[role="log"] > div > div')].map((one) => `${one.className.trim()}: ${one.querySelector('.words')?.textContent?.slice(0, 22)}`);
    expect(kinds).toEqual([
      "plate: The Library searches y", 'asked: First?', 'answer: Longer rest, the study', 'asked: Second?', 'answer bare: Nothing approved answe', 'plate: This gap is now resear',
    ]);
  });

  it('does not move the page when it opens, and then goes to the newest words by their beginning', async () => {
    const box = await open(ResearchQAChatPage, 'new', { claims: [claim()] }, 'admin');
    expect(looked).not.toHaveBeenCalled();
    await ask('First?');
    const lines = [...box.querySelectorAll('[role="log"] > div')];
    expect(looked.mock.instances.at(-1)).toBe(lines.at(-2));
    expect(lines.at(-2)?.textContent).toContain('Longer rest, the study says.');
    expect(looked.mock.calls.at(-1)).toEqual([expect.objectContaining({ block: 'nearest' })]);
  });
});

describe('Submission Review', () => {
  const bothWays = inBoth(ResearchSubmissionReviewPage);
  const question = (research_requirement_id: number, more: object = {}) => ({ research_requirement_id, source_event_name: 'question', research_requirement: `Question ${research_requirement_id}?`, knowledge_gap: 'a gap', status: 'open', ...more });
  const sent = (submission_id: string, research_requirement_id: number, applicability_state: string, more: object = {}) => ({
    submission_id, research_requirement_id, source_id: `src-${submission_id}`, document_id: null, provenance: { doi_or_pmid: '10.1000/x' }, submission_note: `Note on ${submission_id}.`, applicability_state,
    reviewed_at: null, review_note: '', created_at: '2026-08-10T12:00:00.000Z', ...more,
  });
  const SEVEN = { items: [sent('a', 7, 'unreviewed'), sent('b', 7, 'responsive', { review_note: 'Answers it.' }), sent('c', 7, 'duplicate', { source_id: undefined, provenance: undefined, submission_note: undefined })] };
  const EIGHT = { items: [sent('d', 8, 'not_responsive'), sent('e', 8, 'partially_responsive')] };
  const DESK: Server = {
    'GET /api/pilot/shadow/research-requirements': [{ items: [question(7), question(8), question(9, { status: 'resolved' })] }],
    'research_requirement_id=7': [SEVEN], 'research_requirement_id=8': [EIGHT],
    'library/sources': [{ sources: [{ source_id: 'src-a', title: 'Demo Journal', source_type: 'peer_reviewed', approval_state: 'pending_review', verification_state: 'unverified' }] }],
  };
  const PATCH = 'PATCH /api/pilot/shadow/research-submissions';

  it('with every verdict there is', async () => {
    const seen = await bothWays(DESK);
    expect(seen.shell).toEqual({ roleLabel: 'Submission Review', routeLabel: '/research/review', allowedRoles: ['admin', 'platform_owner'], room: 'file', breadcrumbs: [{ label: 'Research Inbox', href: '/research' }, { label: 'Submission Review' }] });
    expect(seen.words).toEqual(expect.arrayContaining(['H2 Question 7?', 'P Demo Journal (peer_reviewed)', 'P Evidence review: Pending Review · Unverified', 'P Source src-b', 'P Unnamed source', 'P Answers it.', 'P doi or pmid: 10.1000/x']));
    expect(seen.notices.filter((one) => /◉|✓|▲|◌/.test(one))).toEqual(['◉Unreviewed', '✓Responsive', '◌Duplicate', '▲Not Responsive', '▲Partially Responsive'].map((one) => `SPAN null null null false ${one}`));
    expect(seen.notices.slice(0, 2)).toEqual(['SPAN null null null false SUBMISSIONS: 5', 'SPAN null null null false UNREVIEWED: 1']);
    // Every sheet is drawn alike: only its tag says what somebody decided.
    expect(new Set([...document.querySelectorAll('article')].map((one) => one.className))).toEqual(new Set(['sheet']));
  });

  it.each([
    ['nothing sent in', { ...DESK, 'research_requirement_id=7': [{ items: [] }], 'research_requirement_id=8': [{ items: [] }] }, 'P No sources have been submitted against an open requirement yet.', 0],
    ['the list on its way', { ...DESK, 'GET /api/pilot/shadow/research-requirements': ['waiting'] }, 'H1 Submission Review', 1],
    ['a list that failed', { ...DESK, 'GET /api/pilot/shadow/research-requirements': [500] }, 'I ▲', 1],
    ['one question that could not be read', { ...DESK, 'research_requirement_id=8': [500] }, 'P Submissions for 1 open requirement could not be read. Anything listed below is not the full set.', 0],
  ] as [string, Server, string, number][])('with %s', async (_what, server, says, down) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(document.querySelectorAll('.rolltop')).toHaveLength(down);
  });

  it.each([
    ['saved', [{ item: sent('a', 7, 'duplicate', { review_note: 'Seen.' }) }], 'P Marked Duplicate.'],
    ['refused', [409], 'P That cannot be done.'],
    ['on its way', ['waiting'], 'P Saving…'],
  ] as [string, Answer[], string][])('with a verdict %s', async (_what, answers, says) => {
    const seen = await bothWays({ [PATCH]: answers, ...DESK }, async () => { fireEvent.change(screen.getAllByLabelText('Review note (optional)')[0], { target: { value: ' Seen. ' } }); await press('Mark Duplicate'); });
    expect(seen.words).toContain(says);
    expect(seen.asked.at(-1)).toBe(`${PATCH} {"submission_id":"a","applicability_state":"duplicate","review_note":"Seen."}`);
  });

  it('with a question closed: it leaves the desk, and the line that says so is brought into sight with the keyboard on it', async () => {
    const seen = await bothWays({ 'POST /api/pilot/shadow/research-requirements': [{ ok: true }], ...DESK }, () => press('Close requirement with this submission'));
    expect(seen.words).toContain('P Closed on a Responsive submission: ');
    expect(seen.words).not.toContain('H2 Question 7?');
    expect(seen.words).toContain('H2 Question 8?');
    expect(document.activeElement).toBe(screen.getByRole('status', { name: 'Closed requirements' }));
    expect(looked.mock.instances.at(-1)).toBe(document.activeElement);
  });

  it('with a close that is refused, or not this reader\'s to make', async () => {
    const seen = await bothWays({ 'POST /api/pilot/shadow/research-requirements': [409], ...DESK }, () => press('Close requirement with this submission'));
    expect(seen.words).toContain('P That cannot be done.');
    expect(seen.words).toContain('H2 Question 7?');
    const owner = await bothWays(DESK, undefined, 'platform_owner');
    expect(owner.controls.some((one) => one.includes('Close requirement'))).toBe(false);
  });
});

describe('Research Inbox', () => {
  const bothWays = inBoth(ResearchIntakePage);
  const card = (event_id: number, review_state: string, more: object = {}) => ({ event_id, requirement: `Wanted ${event_id}`, knowledge_gap: null, evidence_label: null, source_status: 'recorded', review_state, source_event_name: `CARD_${event_id}`, created_at: '2026-08-01T12:00:00.000Z', ...more });
  const need = (research_requirement_id: number, more: object = {}) => ({
    research_requirement_id, source_event_name: 'MANUAL_RESEARCH_NOTE', source_entity_type: 'manual_note', source_entity_id: 'x', research_requirement: `Question ${research_requirement_id}?`, knowledge_gap: 'a gap', evidence_label: null,
    source_status: 'observed', source_confidence_tier: 'SUFFICIENT_FOR_REVIEW', source_verification_state: 'unverified', status: 'open', created_at: '2026-08-10T12:00:00.000Z', ...more,
  });
  const INBOX: Server = {
    'research-projection': [{ items: ['pending_review', 'approved', 'rejected', 'promoted', 'unknown'].map((state, at) => card(at + 1, state)) }],
    'GET /api/pilot/shadow/research-requirements': [{ items: [need(7, { source_event_name: 'shadow_unanswered_question' }), need(8), need(9, { status: 'resolved', metadata: { closing_note: 'Read it.' } })], next_cursor: 'more' }],
    'research_requirement_ids=': [{ answer_states: { 7: 'sources_submitted', 8: 'needs_evidence' } }],
    'research_requirement_id=': [{ items: [{ submission_id: 'a', source_id: 'src-a', applicability_state: 'unreviewed', review_note: '' }, { submission_id: 'b', source_id: 'src-b', applicability_state: 'responsive', review_note: 'Fits.' }] }],
    'GET /api/pilot/shadow/library/sources': [{ sources: [{ source_id: 'src-a', title: 'Demo Journal', source_type: 'peer_reviewed', approval_state: 'pending_review', verification_state: 'unverified', publisher: 'Demo Press', metadata: { general_research: true, classification_domain: 'training' } }] }],
  };
  const tab = async (name: string) => { fireEvent.click(screen.getByRole('tab', { name })); await settle(); };

  it('opens for the same people, with every tab, card, question and tag', async () => {
    const seen = await bothWays(INBOX);
    expect(seen.shell).toEqual({ roleLabel: 'Research Inbox', routeLabel: '/research', allowedRoles: ['athlete', 'coach', 'parent', 'admin', 'platform_owner', 'staff', 'volunteer'], room: 'file', showShellHeader: false });
    expect(seen.words).toEqual(expect.arrayContaining(['P CARD_5', 'DD Not provided', 'P Asked in SHADOW', 'P Question 8?', 'P Read it.', 'BUTTON Load more requirements', 'H2 General Research Intake', 'P Demo Journal']));
    expect(seen.notices.filter((one) => /◉|✓|▲|◌/.test(one)).length).toBeGreaterThan(9);
    // What SHADOW wrote and what somebody asked never lie on the same kind of card.
    expect([...document.querySelectorAll('article')].map((one) => one.className)).toEqual(expect.arrayContaining(['punched', 'query']));
    expect(document.querySelectorAll('.punched')).toHaveLength(5);
    expect(document.querySelectorAll('.query')).toHaveLength(3);
    expect(document.querySelectorAll('.punched.query, .punched .query')).toHaveLength(0);
  });

  it.each(['coach', 'parent', 'platform_owner'] as const)('for %s, who may do less', async (role) => {
    const seen = await bothWays(role === 'platform_owner' ? INBOX : { ...INBOX, 'GET /api/pilot/shadow/library/sources': [403] }, () => tab('Intake Cards'), role);
    expect(seen.words).toContain('P Question 7?');
    expect(seen.words.includes('BUTTON Save Requirement')).toBe(role === 'coach');
    expect(seen.words.includes('H2 General Research Intake')).toBe(role === 'platform_owner');
  });

  it.each([
    ['on their way', 'waiting', 'SPAN Loading research projection...', 1],
    ['not read', 500, 'P The research requirements could not be read.', 1],
    ['empty', { items: [] }, 'P No research requirements to show.', 0],
  ] as [string, Answer, string, number][])('with its lists %s', async (_what, answer, says, down) => {
    const seen = await bothWays({ ...INBOX, 'research-projection': [answer], 'GET /api/pilot/shadow/research-requirements': [answer] });
    expect(seen.words).toContain(says);
    expect(seen.notices).toContain(`SPAN null null null false ITEMS: ${down ? '--' : '0'}`);
    expect(document.querySelectorAll('.rolltop')).toHaveLength(down);
  });

  it('with everything open that a question can open', async () => {
    const seen = await bothWays(INBOX, async () => { await press('Submitted sources'); await press('Mark Resolved'); await press('Answer this gap', 1); await press(/^Register a new source/); });
    expect(seen.words).toEqual(expect.arrayContaining(['LEGEND Close with a submission reviewed Responsive', 'P Answer this gap — submission is not an answer until review says so', 'SUMMARY More provenance (optional)']));
    expect(document.querySelectorAll('.inner').length).toBeGreaterThan(2);
  });

  it('with a question saved, and one refused', async () => {
    for (const [answer, says] of [[{ research_requirement_id: 10 }, 'P Research requirement saved.'], [500, 'P Unable to create SHADOW research requirement.']] as [Answer, string][]) {
      const seen = await bothWays({ 'POST /api/pilot/shadow/research-requirements': [answer], ...INBOX }, async () => {
        fireEvent.change(screen.getByPlaceholderText('Source entity id'), { target: { value: 'note-1' } });
        fireEvent.change(screen.getByPlaceholderText('Research requirement'), { target: { value: 'Does it hold?' } });
        await press('Save Requirement');
      });
      expect(seen.words).toContain(says);
      expect(seen.asked.at(-1)).toContain('"source_entity_id":"note-1","research_requirement":"Does it hold?"');
    }
  });

  it('with a question closed: the keyboard goes to its card, which says so', async () => {
    const seen = await bothWays({ 'POST /api/pilot/shadow/research-requirements': [{ ok: true }], ...INBOX }, async () => {
      await press('Mark Resolved');
      fireEvent.change(screen.getByLabelText('Closing note'), { target: { value: 'Done.' } });
      await press('Resolve');
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 40); }); });
    });
    expect(seen.words).toContain('P Research requirement resolved.');
    expect(document.activeElement?.id).toBe('research-requirement-7');
    expect(document.activeElement?.textContent).toContain('Resolved');
  });

  it('with a label corrected: it is said on the card of that source, and the page stays where it is', async () => {
    const seen = await bothWays({ 'PATCH /api/pilot/shadow/library/sources': [{ ok: true }], ...INBOX }, async () => {
      await tab('General Research');
      const pick = screen.getByLabelText('Correct classification for Demo Journal') as HTMLSelectElement;
      fireEvent.change(pick, { target: { value: pick.options[2].value } });
      await settle();
    });
    expect(seen.words).toContain('P Classification corrected.');
    expect(screen.getByText('Classification corrected.').closest('article')?.textContent).toContain('Demo Journal');
    expect(looked).not.toHaveBeenCalled();
  });
});

// Two things at once, and answers that come late: what an independent review of these pages found.
describe('an answer that comes late', () => {
  const need = (research_requirement_id: number) => ({
    research_requirement_id, source_event_name: 'MANUAL_RESEARCH_NOTE', source_entity_type: 'manual_note', source_entity_id: 'x', research_requirement: `Question ${research_requirement_id}?`, knowledge_gap: 'a gap', evidence_label: null,
    source_status: 'observed', source_confidence_tier: 'SUFFICIENT_FOR_REVIEW', source_verification_state: 'unverified', status: 'open', created_at: '2026-08-10T12:00:00.000Z',
  });
  const paper = (source_id: string, title: string) => ({ source_id, title, source_type: 'peer_reviewed', metadata: { general_research: true, classification_domain: 'training' } });
  const row = (submission_id: string, research_requirement_id: number, applicability_state = 'unreviewed') => ({ submission_id, research_requirement_id, source_id: `src-${submission_id}`, provenance: {}, submission_note: '', applicability_state, reviewed_at: null, review_note: '', created_at: '2026-08-10T12:00:00.000Z' });
  const READS: Server = {
    'GET /api/pilot/shadow/research-requirements': [{ items: [need(7), need(8)] }],
    'research_requirement_id=7': [{ items: [row('a', 7, 'responsive'), row('b', 7)] }],
    'research_requirement_id=8': [{ items: [row('c', 8)] }],
    'GET /api/pilot/shadow/library/sources': [{ sources: [paper('src-a', 'Paper A'), paper('src-b', 'Paper B')] }],
  };
  const PATCH_SOURCE = 'PATCH /api/pilot/shadow/library/sources';
  const correct = async (title: string) => {
    const pick = screen.getByLabelText(`Correct classification for ${title}`) as HTMLSelectElement;
    fireEvent.change(pick, { target: { value: pick.options[2].value } });
    await settle();
  };
  const cardOf = (title: string) => screen.getByLabelText(`Correct classification for ${title}`).closest('article') as HTMLElement;
  const says = (title: string) => within(cardOf(title)).queryAllByRole('status').map((one) => one.textContent).join('');
  /** What is said by a line that names a source it is not about. */
  const mixed = (title: string, words: RegExp) => screen.queryAllByRole('status').map((one) => one.textContent ?? '').filter((one) => one.includes(title) && words.test(one));
  const openGeneral = async (server: Server) => {
    await open(ResearchIntakePage, 'new', { ...server, ...READS }, 'admin');
    fireEvent.click(screen.getByRole('tab', { name: 'General Research' }));
    await settle();
  };

  it('never says that a source was corrected when it was the one before it', async () => {
    const [a, b] = [later(), later()];
    await openGeneral({ [PATCH_SOURCE]: [a.answer, b.answer] });
    await correct('Paper A');
    await correct('Paper B');
    await a.say({ ok: true });
    expect(mixed('Paper B', /corrected/)).toEqual([]);
    expect([says('Paper A'), says('Paper B')]).toEqual(['Classification corrected.', '']);
    // Paper B is still on its way, and cannot be picked again until it is answered.
    expect((screen.getByLabelText('Correct classification for Paper B') as HTMLSelectElement).disabled).toBe(true);
    await b.say(409);
    expect([says('Paper A'), says('Paper B')]).toEqual(['Classification corrected.', 'That cannot be done.']);
    // Nothing takes the reader away from the card.
    expect(looked).not.toHaveBeenCalled();
  });

  it('never puts what a registration came back with under the name of a source', async () => {
    const [registered, corrected] = [later(), later()];
    await openGeneral({ 'POST /api/pilot/shadow/library/sources': [registered.answer], [PATCH_SOURCE]: [corrected.answer] });
    const form = screen.getByRole('button', { name: 'Register general research' }).closest('section') as HTMLElement;
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Paper C' } });
    const domain = within(form).getByLabelText('Classification domain') as HTMLSelectElement;
    fireEvent.change(domain, { target: { value: domain.options[1].value } });
    await press('Register general research');
    await correct('Paper B');
    await registered.say({ source: { source_id: 'src-c', title: 'Paper C' } });
    expect(mixed('Paper B', /registered/)).toEqual([]);
    expect(says('Paper B')).toBe('');
    expect(screen.getByText(/^Source registered and classified/)).toBeTruthy();
    await corrected.say({ ok: true });
    expect(says('Paper B')).toBe('Classification corrected.');
    // The two were about two things, and both can still be read.
    expect(screen.getByText(/^Source registered and classified/)).toBeTruthy();
  });

  it('never says that something was corrected without saying what', async () => {
    const corrected = later();
    await openGeneral({ [PATCH_SOURCE]: [corrected.answer] });
    await correct('Paper A');
    await press('Register general research');
    await corrected.say({ ok: true });
    expect(says('Paper A')).toBe('Classification corrected.');
    expect(screen.getAllByText('Classification corrected.')).toHaveLength(1);
    expect(screen.getByText('A title and a classification domain are required.')).toBeTruthy();
  });

  it('does not take the keyboard from somebody who went on to another field after Resolve', async () => {
    const closed = later();
    await open(ResearchIntakePage, 'new', { 'POST /api/pilot/shadow/research-requirements': [closed.answer], ...READS }, 'admin');
    await press('Mark Resolved');
    fireEvent.change(screen.getByLabelText('Closing note'), { target: { value: 'Done.' } });
    screen.getByRole('button', { name: 'Resolve' }).focus();
    await press('Resolve');
    const field = screen.getByPlaceholderText('Knowledge gap');
    field.focus();
    await closed.say({ ok: true });
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 40); }); });
    expect(screen.getByText('Research requirement resolved.')).toBeTruthy();
    expect(document.activeElement).toBe(field);
  });

  it('does not take the keyboard, or the page, from somebody who went on to another note after Close', async () => {
    const closed = later();
    await open(ResearchSubmissionReviewPage, 'new', { 'POST /api/pilot/shadow/research-requirements': [closed.answer], ...READS }, 'admin');
    screen.getByRole('button', { name: 'Close requirement with this submission' }).focus();
    await press('Close requirement with this submission');
    const note = screen.getAllByLabelText('Review note (optional)')[2];
    note.focus();
    await closed.say({ ok: true });
    expect(screen.getByRole('status', { name: 'Closed requirements' }).textContent).toContain('Question 7?');
    expect(document.activeElement).toBe(note);
    expect(looked).not.toHaveBeenCalled();
  });

  describe.each(['old', 'new'] as const)('in the %s look', (look) => {
    const answerGap = async (nth: number, why: string) => {
      await press('Answer this gap', nth);
      fireEvent.change(screen.getByLabelText('Library source'), { target: { value: 'src-a' } });
      fireEvent.change(screen.getByLabelText('Why this source answers it'), { target: { value: why } });
    };

    // After Cancel both questions offer Answer this gap again: the second time, 0 is question 7 and 1 is question 8.
    it.each([['another question', 1], ['the same question', 0]] as const)('keeps what is being written about %s when an earlier source is answered', async (_what, nth) => {
      const sent = later();
      await open(ResearchIntakePage, look, { 'POST /api/pilot/shadow/research-submissions': [sent.answer], ...READS }, 'admin');
      await answerGap(0, 'It says so.');
      await press('Submit source');
      await press('Cancel');
      await answerGap(nth, 'Half a sentence');
      await sent.say({ item: {} });
      expect((screen.getByLabelText('Why this source answers it') as HTMLTextAreaElement).value).toBe('Half a sentence');
      expect((screen.getByLabelText('Library source') as HTMLSelectElement).value).toBe('src-a');
    });

    it('holds only the question whose source is on its way', async () => {
      const sent = later();
      await open(ResearchIntakePage, look, { 'POST /api/pilot/shadow/research-submissions': [sent.answer], ...READS }, 'admin');
      await answerGap(0, 'It says so.');
      await press('Submit source');
      expect((screen.getByRole('button', { name: 'Submitting…' }) as HTMLButtonElement).disabled).toBe(true);
      await press('Cancel');
      await answerGap(1, 'So does this');
      expect((screen.getByRole('button', { name: 'Submit source' }) as HTMLButtonElement).disabled).toBe(false);
      expect(screen.queryByText('Submitting…')).toBeNull();
      await sent.say({ item: {} });
    });

    const LIST = 'general_research=true';
    it.each([['lost', 'lost'], ['refused', 500]] as const)('says that a correction is in when only the list behind it is %s', async (_how, list) => {
      await open(ResearchIntakePage, look, { [PATCH_SOURCE]: [{ ok: true }], [LIST]: [READS['GET /api/pilot/shadow/library/sources'][0], list], ...READS }, 'admin');
      fireEvent.click(screen.getByRole('tab', { name: 'General Research' }));
      await settle();
      await correct('Paper A');
      expect(screen.getByText('Classification corrected. The list could not be read again, so this screen may not show it.')).toBeTruthy();
      expect(screen.queryByText('Failed to fetch')).toBeNull();
    });

    it('does not put an older list over a newer one', async () => {
      const [first, second] = [later(), later()];
      const list = (a: string, b: string) => ({ sources: [paper('src-a', a), paper('src-b', b)] });
      await open(ResearchIntakePage, look, { [PATCH_SOURCE]: [{ ok: true }], [LIST]: [list('Paper A', 'Paper B'), first.answer, second.answer], ...READS }, 'admin');
      fireEvent.click(screen.getByRole('tab', { name: 'General Research' }));
      await settle();
      await correct('Paper A');
      await correct('Paper B');
      await second.say(list('Paper A', 'Paper B, second read'));
      await first.say(list('Paper A', 'Paper B, first read'));
      expect(screen.getByLabelText('Correct classification for Paper B, second read')).toBeTruthy();
      expect(screen.queryByLabelText('Correct classification for Paper B, first read')).toBeNull();
    });

    it('says Saving under each verdict that is on its way, and lets go only of the one that was answered', async () => {
      const [first, second] = [later(), later()];
      await open(ResearchSubmissionReviewPage, look, { 'PATCH /api/pilot/shadow/research-submissions': [first.answer, second.answer], ...READS }, 'admin');
      const sheets = () => screen.getAllByRole('article').map((one) => ({
        saving: within(one).queryByText('Saving…') !== null,
        held: (within(one).getByRole('button', { name: 'Mark Duplicate' }) as HTMLButtonElement).disabled,
      }));
      const [free, held] = [{ saving: false, held: false }, { saving: true, held: true }];
      await press('Mark Duplicate', 2);
      await press('Mark Duplicate', 1);
      expect(sheets()).toEqual([free, held, held]);
      await first.say({ item: row('c', 8, 'duplicate') });
      expect(sheets()).toEqual([free, held, free]);
      await second.say(409);
      expect(sheets()).toEqual([free, free, free]);
    });
  });
});

describe('the Library, for somebody who hears it', () => {
  it('says how sure an answer is before the answer', async () => {
    const box = await open(ResearchQAChatPage, 'new', { claims: [{ ok: true, claim: { answer: 'Longer rest, the study says.', status: 'weak', confidence: 40, researchRequirementId: null, evidence: [{ source_title: 'Demo Journal', document_name: 'Paper', authority_tier: 2, text_content: 'They rested longer.' }] } }] }, 'admin');
    fireEvent.change(screen.getByPlaceholderText(/^Ask the Library/), { target: { value: 'How long?' } });
    await press('Ask');
    const heard = box.querySelector('.answer')?.textContent ?? '';
    expect(heard).toMatch(/^\d\d:\d\d:\d\dLimited Library evidence — treat as a starting pointLonger rest, the study says\.Sources/);
  });

  it('says that the stream is on its way until it has answered', async () => {
    const stream = later();
    await open(ResearchQAChatPage, 'new', { projection: [stream.answer] }, 'admin');
    const box = screen.getByRole('heading', { name: 'SHADOW Research Stream' }).closest('section') as HTMLElement;
    expect(box.getAttribute('aria-busy')).toBe('true');
    await stream.say({ items: [] });
    expect(box.getAttribute('aria-busy')).not.toBe('true');
    expect(within(box).getByText('No SHADOW research signals available.')).toBeTruthy();
  });
});
