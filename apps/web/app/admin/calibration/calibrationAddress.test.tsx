/**
 * @jest-environment jsdom
 */

// The two calibration pages keep what they show in the address. The picker changes it without a new page, and so does the
// browser's Back: what was on the page for the clip before may not stay there, and what is being read says so.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import AdjudicatePage from './adjudicate/page';
import ReviewPage from './review/page';

let mockAddress = '';
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockAddress) }));
jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));

const clip = (code: string) => ({ calibration_clip_id: code, clip_code: code, start_ms: 0, end_ms: 6000, primary_sampling_reason: 'random' });
const mark = (event_id: string) => ({ event_id, event_class: 'punch', actor_track: 'red', start_ms: 0, end_ms: 400, punch_type: 'jab', defense_type: null, visibility: 'clear', certainty: 'clear' });
const reading = (one: string) => ({ annotation_set_id: `set-${one}`, annotator_account_id: `coach-${one}`, ontology_version: 'v', status: 'submitted' });
function answerFor(code: string) {
  return {
    ok: true,
    clip: clip(code),
    comparison: {
      calibrationClipId: code, annotationSetIdA: 'set-a', annotationSetIdB: 'set-b', annotatorAccountIdA: 'coach-a', annotatorAccountIdB: 'coach-b', ontologyVersion: 'v',
      matchingPolicy: { policyVersion: 'p', calibrationState: 'UNCALIBRATED', overlapToleranceMs: 0 }, pairings: [],
    },
    sets: { a: reading('a'), b: reading('b') },
    events: { a: [mark('m-1')], b: [] },
    adjudications: [],
    vocabularies: { resolution_types: ['agreement'], missed_event_verdicts: [], resolved_from_sources: [], disagreement_categories: [] },
  };
}
const waiting: Record<string, () => void> = {};
let reread: 'answers' | 'lost' = 'answers';
let posted = false;
let unreadable = false;
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

beforeEach(() => {
  reread = 'answers';
  posted = false;
  unreadable = false;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const answer = (what: object) => ({ ok: true, status: 200, json: async () => what }) as Response;
    if (init?.method === 'POST' && unreadable) { posted = true; return Promise.resolve({ ok: true, status: 200, json: async () => { throw new SyntaxError('cut off'); } } as unknown as Response); }
    if (init?.method === 'POST') { posted = true; return Promise.resolve(answer({ ok: true, adjudication: { adjudication_id: 'adj-7' } })); }
    const code = new URL(String(input), 'http://gym').searchParams.get('calibration_clip_id');
    if (!code) return Promise.resolve(answer({ ok: true, projects: [] }));
    if (posted && reread === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return new Promise((ok) => { waiting[code] = () => ok(answer(answerFor(code))); });
  }) as unknown as typeof fetch;
});
afterEach(cleanup);
const arrives = async (code: string) => { waiting[code](); await settle(); };

describe.each([['review', ReviewPage], ['adjudication', AdjudicatePage]] as const)('the %s page', (_name, Page) => {
  it('says it is reading the clip that was just picked, and shows nothing of the one before while it does', async () => {
    mockAddress = '';
    const { rerender } = render(<Page />);
    await settle();
    expect(screen.getByText('Pick a clip')).toBeTruthy();
    mockAddress = 'calibration_clip_id=C-1';
    rerender(<Page />);
    await settle();
    expect(screen.getByText('Loading both readings…')).toBeTruthy();
    await arrives('C-1');
    expect(screen.getByText('Clip C-1')).toBeTruthy();
    mockAddress = 'calibration_clip_id=C-2';
    rerender(<Page />);
    await settle();
    expect(screen.queryByText('Clip C-1')).toBeNull();
    expect(screen.getByText('Loading both readings…')).toBeTruthy();
    await arrives('C-2');
    expect(screen.getByText('Clip C-2')).toBeTruthy();
    mockAddress = '';
    rerender(<Page />);
    await settle();
    expect(screen.queryByText('Clip C-2')).toBeNull();
  });
});

it('a decision that is on the record is never called "Not recorded" because the clip could not be read again', async () => {
  mockAddress = 'calibration_clip_id=C-1';
  reread = 'lost';
  render(<AdjudicatePage />);
  await settle();
  await arrives('C-1');
  fireEvent.click(screen.getByRole('button', { name: 'Record this decision' }));
  await settle();
  expect(screen.getByText('Decision adj-7 is on the record.')).toBeTruthy();
  expect(screen.queryByText('Not recorded')).toBeNull();
  expect(screen.getByText('Not shown')).toBeTruthy();
  expect(screen.getByText('Failed to fetch')).toBeTruthy();
});

it('starts over for another pair of readings of the same clip: nothing of the pair before stays while it is read', async () => {
  mockAddress = 'calibration_clip_id=C-1&set_a=set-a&set_b=set-b';
  const { rerender } = render(<AdjudicatePage />);
  await settle();
  await arrives('C-1');
  fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'About the first pair' } });
  for (const pair of ['set_a=set-c&set_b=set-b', 'set_a=set-c&set_b=set-d']) {
    mockAddress = `calibration_clip_id=C-1&${pair}`;
    rerender(<AdjudicatePage />);
    await settle();
    expect(screen.getByText('Loading both readings…')).toBeTruthy();
    expect(screen.queryByText('Record a decision')).toBeNull();
    await arrives('C-1');
    expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('');
  }
});

it.each(['old', 'try'])('a decision whose answer cannot be read is on the record all the same (?look=%s)', async (look) => {
  window.localStorage.setItem('ppbf.look', look);
  mockAddress = 'calibration_clip_id=C-1';
  unreadable = true;
  render(<AdjudicatePage />);
  await settle();
  await arrives('C-1');
  fireEvent.click(screen.getByRole('button', { name: 'Record this decision' }));
  await settle();
  expect(screen.queryByText('Not recorded')).toBeNull();
  expect(screen.getByText('This decision is on the record.')).toBeTruthy();
  window.localStorage.removeItem('ppbf.look');
});
