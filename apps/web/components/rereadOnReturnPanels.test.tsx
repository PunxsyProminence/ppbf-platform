/**
 * @jest-environment jsdom
 */

// REREAD-1 PR a: each adult screen shows the other person's action when the
// screen comes back into view, without a reload. Every case renders a panel
// with a first answer, changes what the (mocked) route answers, fires the
// return event, and expects the new answer on the same mounted panel.

import '@testing-library/jest-dom';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';

import AnnouncementBanner, { type AnnouncementItem } from './AnnouncementBanner';
import AthleteCheckInPanel from './AthleteCheckInPanel';
import AthleteImHere, { useTodaySchedulerRead } from './AthleteImHere';
import FromYourCoach from './FromYourCoach';
import IndependentSkills from './IndependentSkills';
import MedicalRestrictionNotice from './MedicalRestrictionNotice';
import MyInjuries from './MyInjuries';
import ProfileSettings from './ProfileSettings';
import TrainingHoldBanner from './TrainingHoldBanner';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));
jest.mock('next/navigation', () => ({
  usePathname: () => '/profile',
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
jest.mock('./roleSession', () => ({ clearRoleSession: jest.fn() }));
jest.mock('./FightCard', () => ({ __esModule: true, default: () => null }));

const originalFetch = global.fetch;
const REAL_NOW = Date.now();
let clock = REAL_NOW;
let answer: unknown;
let calls: string[];

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

/** One answer for every GET; a test changes `answer` between a mount and a return. */
function serve(initial: unknown) {
  answer = initial;
  calls = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return { ok: true, status: 200, json: async () => answer } as unknown as Response;
  }) as unknown as typeof fetch;
}

async function mount(ui: ReactNode) {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(ui);
  });
  return view!;
}

/** The person comes back to the tab: past the one-second gap, visible, event fired. */
async function comeBack() {
  clock += 5000;
  setVisibility('visible');
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

beforeEach(() => {
  clock = REAL_NOW;
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
  setVisibility('visible');
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  global.fetch = originalFetch;
});

describe('20G-F1: the training hold banner', () => {
  const HOLD = {
    scope: 'contact_only',
    athlete_explanation: 'No contact this week while your wrist settles.',
    lift_condition_text: null,
    placed_at: '2026-09-28T15:00:00.000Z',
    expires_at: null,
    placed_by_name: 'Coach Rivera',
  };

  test('a hold the coach places reaches the open banner', async () => {
    serve({ ok: true, hold: null });
    await mount(<TrainingHoldBanner />);
    expect(screen.queryByText(/No contact this week/)).toBeNull();
    answer = { ok: true, hold: HOLD };
    await comeBack();
    expect(screen.getByText(/No contact this week/)).toBeInTheDocument();
  });

  test('a hold the coach lifts leaves the open banner', async () => {
    serve({ ok: true, hold: HOLD });
    await mount(<TrainingHoldBanner />);
    expect(screen.getByText(/No contact this week/)).toBeInTheDocument();
    answer = { ok: true, hold: null };
    await comeBack();
    expect(screen.queryByText(/No contact this week/)).toBeNull();
  });
});

describe('20G-F2: the medical restriction notice', () => {
  const IN_FORCE = { on_file: true, minimum_end_date: '2026-12-01', release_needed: true };

  test('a restriction placed shows, and one that ended goes', async () => {
    serve({ ok: true, medical_restriction: null });
    await mount(<MedicalRestrictionNotice />);
    expect(screen.queryByTestId('restricted-mark')).toBeNull();
    answer = { ok: true, medical_restriction: IN_FORCE };
    await comeBack();
    expect(screen.getByTestId('restricted-mark')).toBeInTheDocument();
    answer = { ok: true, medical_restriction: null };
    await comeBack();
    expect(screen.queryByTestId('restricted-mark')).toBeNull();
  });

  test('an expired session on return (401) leaves a restriction on screen, never "none"', async () => {
    serve({ ok: true, medical_restriction: IN_FORCE });
    await mount(<MedicalRestrictionNotice />);
    expect(screen.getByTestId('restricted-mark')).toBeInTheDocument();
    global.fetch = jest.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }) as unknown as Response) as unknown as typeof fetch;
    await comeBack();
    expect(screen.getByTestId('restricted-mark')).toBeInTheDocument();
  });

  test('a read that then fails shows the one neutral line, never "none"', async () => {
    serve({ ok: true, medical_restriction: IN_FORCE });
    await mount(<MedicalRestrictionNotice />);
    global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }) as unknown as Response) as unknown as typeof fetch;
    await comeBack();
    expect(screen.getByTestId('medical-restriction-unread')).toBeInTheDocument();
    expect(screen.queryByTestId('restricted-mark')).toBeNull();
  });
});

describe('20G-F3: the injury record', () => {
  const ROW = {
    injury_id: 'inj-1', injury_date: '2026-09-01', body_area: 'lower_leg', injury_type: 'sprain_strain',
    context: 'competition', reported_by: 'clinician', expected_return_date: '2026-09-20', returned_on: null,
  };

  test("the coach's change shows on the open record", async () => {
    serve({ ok: true, injuries: [] });
    await mount(<MyInjuries />);
    expect(screen.getByText('No injuries on record.')).toBeInTheDocument();
    answer = { ok: true, injuries: [ROW] };
    await comeBack();
    expect(screen.getByText(/Lower leg · Sprain \/ strain · Competition/)).toBeInTheDocument();
  });

  test('a late answer for the child shown before is dropped when another child is shown', async () => {
    const replies: Record<string, (value: unknown) => void> = {};
    global.fetch = jest.fn((input: RequestInfo | URL) => new Promise<Response>((resolve) => {
      const who = new URL(String(input), 'http://x').searchParams.get('athlete_id') ?? '';
      replies[who] = (body) => resolve({ ok: true, status: 200, json: async () => body } as unknown as Response);
    })) as unknown as typeof fetch;
    const view = await mount(<MyInjuries athleteId="child-1" />);
    await act(async () => {
      view.rerender(<MyInjuries athleteId="child-2" />);
    });
    await act(async () => {
      replies['child-2']({ ok: true, injuries: [] });
    });
    await act(async () => {
      replies['child-1']({ ok: true, injuries: [ROW] });
    });
    expect(screen.getByText('No injuries on record.')).toBeInTheDocument();
    expect(screen.queryByText(/Lower leg/)).toBeNull();
  });
});

describe('20F-F3: from your coach', () => {
  test('a new coach message appears on the open Dashboard', async () => {
    const msg = (id: string, text: string) => ({ note_id: id, note_text: text, created_at: '2026-10-13T22:00:00.000Z', from_name: 'Coach Pat' });
    serve({ ok: true, items: [] });
    await mount(<FromYourCoach />);
    expect(screen.getByText('No messages from your coach yet.')).toBeInTheDocument();
    answer = { ok: true, items: [msg('n1', 'Great work on the jab.')] };
    await comeBack();
    expect(screen.getByText(/Great work on the jab\./)).toBeInTheDocument();
  });
});

describe('20F-F4: the announcement banner', () => {
  const item = (overrides: Partial<AnnouncementItem> = {}): AnnouncementItem => ({
    announcement_id: 'ann-1', message: 'Gloves on at 5.', author_name: 'Coach M.', author_role: 'coach',
    created_at: '2026-07-30T12:00:00.000Z', placement: 'gym_notices', kind: 'notice', active: true,
    starts_at: null, ends_at: null, ...overrides,
  });

  test('a retired notice leaves the open screen', async () => {
    serve({ ok: true, announcements: [item()] });
    await mount(<AnnouncementBanner placement="gym_notices" />);
    expect(screen.getByText(/Gloves on at 5\./)).toBeInTheDocument();
    answer = { ok: true, announcements: [item({ active: false })] };
    await comeBack();
    expect(screen.queryByText(/Gloves on at 5\./)).toBeNull();
  });

  test('a notice whose end has passed leaves the open screen', async () => {
    serve({ ok: true, announcements: [item()] });
    await mount(<AnnouncementBanner placement="gym_notices" />);
    answer = { ok: true, announcements: [item({ ends_at: '2020-01-01T00:00:00.000Z' })] };
    await comeBack();
    expect(screen.queryByText(/Gloves on at 5\./)).toBeNull();
  });
});

describe('20B-F6: the check-in panel body mass', () => {
  const entry = (id: string, pounds: number) => ({ observation_id: id, kilograms: 0, pounds, observed_at: '2026-10-04T17:00:00.000Z' });
  const today = {
    check_in_id: 'ci-1', athlete_id: 'ath-1', organization_id: 'org-1', checked_in_on: '2026-10-04',
    energy: null, soreness: null, focus: null, sleep_hours: null, hydration: null, motivation: null,
    mental_clarity: null, stress: null, nutrition_compliance: null, note: '', created_at: '2026-10-04T17:00:00.000Z',
  };

  test("a coach's body-mass correction reaches the open panel", async () => {
    const read = (pounds: number) => ({ body_mass: { latest: entry('obs-1', pounds), correctable_entries: [entry('obs-1', pounds)] } });
    serve(read(15.2));
    await mount(<AthleteCheckInPanel today={today as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    expect((await screen.findByTestId('own-body-mass')).textContent).toContain('Your latest body mass: 15.2 lb');
    answer = read(152.4);
    await comeBack();
    expect(screen.getByTestId('own-body-mass').textContent).toContain('Your latest body mass: 152.4 lb');
  });
});

describe('a write is not undone by a re-read that started before it', () => {
  const entry = (id: string, pounds: number) => ({ observation_id: id, kilograms: 0, pounds, observed_at: '2026-10-04T17:00:00.000Z' });
  const body = (pounds: number) => ({ body_mass: { latest: entry('obs-1', pounds), correctable_entries: [entry('obs-1', pounds)] } });
  const today = {
    check_in_id: 'ci-1', athlete_id: 'ath-1', organization_id: 'org-1', checked_in_on: '2026-10-04',
    energy: null, soreness: null, focus: null, sleep_hours: null, hydration: null, motivation: null,
    mental_clarity: null, stress: null, nutrition_compliance: null, note: '', created_at: '2026-10-04T17:00:00.000Z',
  };

  test('a slow body-mass read answering after the correction does not put the old weight back', async () => {
    let slow: ((value: unknown) => void) | null = null;
    let reads = 0;
    global.fetch = jest.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ corrected: {}, ...body(152.4) }) } as unknown as Response);
      }
      reads += 1;
      if (reads === 2) {
        return new Promise<Response>((resolve) => {
          slow = (value) => resolve({ ok: true, status: 200, json: async () => value } as unknown as Response);
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => body(15.2) } as unknown as Response);
    }) as unknown as typeof fetch;
    await mount(<AthleteCheckInPanel today={today as never} recent={[]} loading={false} loadError={null} onSaved={() => undefined} />);
    await screen.findByTestId('own-body-mass');
    await comeBack(); // read 2 is now in flight and slow
    fireEvent.click(screen.getByRole('button', { name: /^Correct the 15.2 lb entry/ }));
    fireEvent.change(screen.getByLabelText('Correct weight'), { target: { value: '152.4' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    });
    expect(screen.getByTestId('own-body-mass').textContent).toContain('152.4 lb');
    await act(async () => {
      slow!(body(15.2));
    });
    expect(screen.getByTestId('own-body-mass').textContent).toContain('152.4 lb');
    expect(screen.getByTestId('own-body-mass').textContent).not.toContain('15.2 lb');
  });

  test('a slow profile read answering after a save does not put the pre-save card back', async () => {
    const card = (state: string, hasPhoto: boolean) => ({
      settings: { nickname: null, nickname_locked: false, corner: 'red', program: 'fitness', has_photo: hasPhoto, photo_review_state: state },
      card: null,
    });
    let slow: ((value: unknown) => void) | null = null;
    let gets = 0;
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response);
      // The alert switches on the page read their own routes; only the card read counts.
      if (!String(input).endsWith('/api/pilot/profile/me')) return Promise.resolve({ ok: true, status: 200, json: async () => ({}) } as unknown as Response);
      gets += 1;
      if (gets === 2) {
        return new Promise<Response>((resolve) => {
          slow = (value) => resolve({ ok: true, status: 200, json: async () => value } as unknown as Response);
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => (gets === 1 ? card('pending_review', true) : card('none', false)) } as unknown as Response);
    }) as unknown as typeof fetch;
    await mount(<ProfileSettings />);
    await screen.findByText(/Only you can see this until/);
    await comeBack(); // read 2 in flight and slow
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    });
    expect(screen.queryByText(/Only you can see this until/)).toBeNull();
    await act(async () => {
      slow!(card('pending_review', true));
    });
    expect(screen.queryByText(/Only you can see this until/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove photo' })).toBeNull();
  });
});

describe('20D-F5: independent skills', () => {
  const SKILL = { drill_name: 'Jab-cross', performed_on: '2026-10-04', evidence_kind: 'session', note: '', marked_by_name: 'Coach Oak' };

  test('a skill awarded shows, and one withdrawn goes', async () => {
    serve({ ok: true, items: [] });
    await mount(<IndependentSkills athleteId="ath-1" />);
    answer = { ok: true, items: [SKILL] };
    await comeBack();
    expect(screen.getByText(/Jab-cross/)).toBeInTheDocument();
    answer = { ok: true, items: [] };
    await comeBack();
    expect(screen.queryByText(/Jab-cross/)).toBeNull();
  });
});

describe('20K-F4: the check-in card', () => {
  const NOW = Date.now();
  const read = (attendance: unknown[]) => ({
    ok: true,
    classes: [{ class_id: 'cls_today', title: 'Youth Boxing', start_at: new Date(NOW).toISOString(), status: 'open' }],
    registrations: [{ class_id: 'cls_today', athlete_id: 'ath_1', status: 'registered' }],
    attendance,
  });
  function OnToday() {
    const { read: schedule, reload } = useTodaySchedulerRead(true);
    return <AthleteImHere athleteId="ath_1" schedule={schedule} onReload={reload} />;
  }

  test("the coach's attendance mark shows instead of the button", async () => {
    serve(read([]));
    await mount(<OnToday />);
    expect(screen.getByRole('button', { name: "I'm here" })).toBeInTheDocument();
    answer = read([{ class_id: 'cls_today', athlete_id: 'ath_1', status: 'excused' }]);
    await comeBack();
    expect(screen.getByText('Your coach marked you excused for this class.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "I'm here" })).toBeNull();
  });

  test('a disabled hook (no athlete) reads nothing on return', async () => {
    serve(read([]));
    await mount(<span />);
    const { result } = renderHook(() => useTodaySchedulerRead(false));
    await comeBack();
    expect(calls).toHaveLength(0);
    expect(result.current.read.state).toBe('loading');
  });
});

describe('20L-F5: profile settings', () => {
  const settings = (overrides: Record<string, unknown> = {}) => ({
    settings: {
      nickname: null, nickname_locked: false, corner: 'red', program: 'fitness',
      has_photo: true, photo_review_state: 'pending_review', ...overrides,
    },
    card: null,
  });

  test('"pending" gives way to "taken down" after the coach acts', async () => {
    serve(settings());
    await mount(<ProfileSettings />);
    expect(await screen.findByText(/Only you can see this until a coach or an administrator releases it/)).toBeInTheDocument();
    answer = settings({ photo_review_state: 'blocked' });
    await comeBack();
    expect(screen.getByText(/taken down by the gym/)).toBeInTheDocument();
    expect(screen.queryByText(/Only you can see this until/)).toBeNull();
  });

  test('a ring name being typed survives a re-read', async () => {
    serve(settings());
    await mount(<ProfileSettings />);
    const input = (await screen.findByPlaceholderText(/Sugar/)) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Lefty' } });
    answer = settings({ photo_review_state: 'blocked' });
    await comeBack();
    expect(screen.getByText(/taken down by the gym/)).toBeInTheDocument();
    expect((screen.getByPlaceholderText(/Sugar/) as HTMLInputElement).value).toBe('Lefty');
  });

  test('an untouched ring name follows what the coach set', async () => {
    serve(settings());
    await mount(<ProfileSettings />);
    await screen.findByPlaceholderText(/Sugar/);
    answer = settings({ nickname: 'Sugar' });
    await comeBack();
    expect((screen.getByPlaceholderText(/Sugar/) as HTMLInputElement).value).toBe('Sugar');
  });

  test('a failed background re-read keeps the card on screen', async () => {
    serve(settings());
    await mount(<ProfileSettings />);
    await screen.findByPlaceholderText(/Sugar/);
    global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }) as unknown as Response) as unknown as typeof fetch;
    await comeBack();
    expect(screen.getByPlaceholderText(/Sugar/)).toBeInTheDocument();
    expect(screen.queryByText('Could not load your card.')).toBeNull();
  });
});
