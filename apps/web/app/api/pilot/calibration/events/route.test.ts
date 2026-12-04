import type { NextRequest } from 'next/server';

import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { resolveLabellingPrincipal, resolvePrincipal } from '@/src/server/pilot/auth';
import {
  deleteAnnotationEvent,
  getAnnotationSet,
  listAnnotationEvents,
  recordAnnotationEvent,
  updateAnnotationEvent,
} from '@/src/server/pilot/calibration/annotations';
import { eventHasReceivedLink } from '@/src/server/pilot/calibration/annotations';
import { eventHoldsBodyMarks } from '@/src/server/pilot/calibration/bodyPoints';
import {
  VideoNotClippableError,
  assertVideoClippable,
  getCalibrationClip,
} from '@/src/server/pilot/calibration/projects';
import { PilotError } from '@/src/server/pilot/errors';
import { requireLabellingPrincipal } from '@/src/server/pilot/http';

import { DELETE, PATCH, POST, PUT } from './route';

/**
 * The write path for one annotator's events.
 *
 * WHAT THIS SUITE IS FOR. Every refusal below is one an annotator could
 * otherwise route around, and three of them are the reason the study means
 * anything at all: a submitted set is frozen, another annotator's set is not
 * reachable, and footage that has left 'ready' cannot be annotated. The rest
 * pin the shape of what reaches the calibration modules -- particularly that a
 * blank optional control becomes null ("not recorded") and never a vocabulary
 * value nobody chose.
 *
 * The calibration modules themselves are mocked. Their validation is theirs
 * and is tested against a real database in calibrationAnnotations.pg.test.ts;
 * what is under test here is what the route does BEFORE and AFTER calling
 * them, and that it does not duplicate, weaken or bypass any of it.
 */

jest.mock('@/src/server/pilot/calibration/annotations', () => ({
  // The real class: the route throws it, and jsonError reads its status.
  EventHoldsBodyMarksError: jest.requireActual('@/src/server/pilot/calibration/annotations').EventHoldsBodyMarksError,
  ReceivedPunchLinkConflictError: jest.requireActual('@/src/server/pilot/calibration/annotations')
    .ReceivedPunchLinkConflictError,
  eventHasReceivedLink: jest.fn(),
  getAnnotationSet: jest.fn(),
  listAnnotationSetsForClip: jest.fn(),
  listAnnotationEvents: jest.fn(),
  recordAnnotationEvent: jest.fn(),
  deleteAnnotationEvent: jest.fn(),
  updateAnnotationEvent: jest.fn(),
}));

jest.mock('@/src/server/pilot/calibration/bodyPoints', () => ({
  eventHoldsBodyMarks: jest.fn(),
}));

jest.mock('@/src/server/pilot/calibration/projects', () => {
  const actual = jest.requireActual('@/src/server/pilot/calibration/projects');
  return {
    ...actual,
    getCalibrationClip: jest.fn(),
    assertVideoClippable: jest.fn(),
  };
});

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requireLabellingPrincipal: jest.fn() };
});

// The labelling-session tests at the end run the real gate over these.
jest.mock('@/src/server/pilot/auth', () => ({
  ...jest.requireActual('@/src/server/pilot/auth'),
  resolvePrincipal: jest.fn(),
  resolveLabellingPrincipal: jest.fn(),
}));

const mockPrincipal = requireLabellingPrincipal as jest.Mock;
const mockResolve = resolvePrincipal as jest.Mock;
const mockResolveLabelling = resolveLabellingPrincipal as jest.Mock;
const realGates = jest.requireActual<typeof import('@/src/server/pilot/http')>('@/src/server/pilot/http');
const mockGetSet = getAnnotationSet as jest.Mock;
const mockListEvents = listAnnotationEvents as jest.Mock;
const mockRecord = recordAnnotationEvent as jest.Mock;
const mockDelete = deleteAnnotationEvent as jest.Mock;
const mockUpdate = updateAnnotationEvent as jest.Mock;
const mockHoldsMarks = eventHoldsBodyMarks as jest.Mock;
const mockHoldsLink = eventHasReceivedLink as jest.Mock;
const mockGetClip = getCalibrationClip as jest.Mock;
const mockClippable = assertVideoClippable as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

const COACH = { accountId: 'coach-1', role: 'coach', organizationId: 'org-1' };

const OPEN_SET = {
  organization_id: 'org-1',
  annotation_set_id: 'set-1',
  calibration_clip_id: 'clip-1',
  annotator_account_id: 'coach-1',
  superseded_by_later_pass: false,
  ontology_version: 'boxing-ontology-0.1',
  status: 'in_progress',
  submitted_at: null,
};

const CLIP = {
  organization_id: 'org-1',
  calibration_clip_id: 'clip-1',
  calibration_project_id: 'proj-1',
  video_session_id: 'vid-1',
  athlete_id: 'ath-1',
  clip_code: 'C-01',
  start_ms: 12_000,
  end_ms: 18_000,
  primary_sampling_reason: 'combination',
};

const PUNCH_BODY = {
  annotation_set_id: 'set-1',
  event_class: 'punch',
  actor_track: 'red corner',
  opponent_track: 'blue corner',
  start_ms: 12_400,
  end_ms: 12_760,
  contact_ms: '12600',
  peak_ms: '',
  physical_hand: 'left',
  hand_role: 'lead',
  stance: 'orthodox',
  punch_type: 'lead_straight',
  target_zone: 'head',
  contact_result: 'glancing_target_contact',
  contact_zone: '',
  visibility: 'partially_occluded',
  certainty: 'probable',
  combination_group: '',
  sequence_order: '',
  counter_against_event_id: '',
};

const DEFENSE_BODY = {
  annotation_set_id: 'set-1',
  event_class: 'defense',
  actor_track: 'blue corner',
  start_ms: 12_500,
  end_ms: 12_900,
  physical_hand: 'right',
  hand_role: 'rear',
  stance: '',
  defense_type: 'parry',
  visibility: 'clear',
  certainty: 'clear',
  defends_against_event_id: '',
};

function post(body: unknown): NextRequest {
  return new Request('http://localhost/api/pilot/calibration/events', {
    method: 'POST',
    body: JSON.stringify(body),
  }) as NextRequest;
}

function put(body: unknown): NextRequest {
  return new Request('http://localhost/api/pilot/calibration/events', {
    method: 'PUT',
    body: JSON.stringify(body),
  }) as NextRequest;
}

function patch(body: unknown): NextRequest {
  return new Request('http://localhost/api/pilot/calibration/events', {
    method: 'PATCH',
    body: JSON.stringify(body),
  }) as NextRequest;
}

function del(body: unknown): NextRequest {
  return new Request('http://localhost/api/pilot/calibration/events', {
    method: 'DELETE',
    body: JSON.stringify(body),
  }) as NextRequest;
}

function storedEvent(overrides: Record<string, unknown> = {}) {
  return {
    event_id: 'evt-new',
    annotation_set_id: 'set-1',
    event_class: 'punch',
    start_ms: 12_400,
    end_ms: 12_760,
    ...overrides,
  };
}

function openSetReady() {
  mockPrincipal.mockResolvedValue(COACH);
  mockGetSet.mockResolvedValue(OPEN_SET);
  mockGetClip.mockResolvedValue(CLIP);
  mockClippable.mockResolvedValue({ videoSessionId: 'vid-1', athleteId: 'ath-1' });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAudit.mockResolvedValue(undefined);
});

const HAS_MARKS = () => new PilotError(409, 'Conflict: this event has body marks', 'CALIBRATION_EVENT_HAS_BODY_MARKS');

describe('recording an event', () => {
  test('a punch reaches the module with every required field the annotator chose', async () => {
    openSetReady();
    mockRecord.mockResolvedValueOnce(storedEvent());

    const response = await POST(post(PUNCH_BODY));

    expect(response.status).toBe(200);
    const input = mockRecord.mock.calls[0][0];
    expect(input).toMatchObject({
      organizationId: 'org-1',
      annotationSetId: 'set-1',
      eventClass: 'punch',
      actorTrack: 'red corner',
      opponentTrack: 'blue corner',
      startMs: 12_400,
      endMs: 12_760,
      contactMs: 12_600,
      physicalHand: 'left',
      handRole: 'lead',
      stance: 'orthodox',
      punchType: 'lead_straight',
      targetZone: 'head',
      contactResult: 'glancing_target_contact',
      visibility: 'partially_occluded',
      certainty: 'probable',
    });
  });

  test('a defense carries no punch fields, and its blanks are null rather than a value', async () => {
    openSetReady();
    mockRecord.mockResolvedValueOnce(storedEvent({ event_id: 'evt-d', event_class: 'defense' }));

    const response = await POST(post(DEFENSE_BODY));

    expect(response.status).toBe(200);
    const input = mockRecord.mock.calls[0][0];
    expect(input.defenseType).toBe('parry');
    expect(input.punchType).toBeNull();
    expect(input.targetZone).toBeNull();
    expect(input.contactResult).toBeNull();
    expect(input.contactZone).toBeNull();
    expect(input.combinationGroup).toBeNull();
    expect(input.sequenceOrder).toBeNull();
    expect(input.counterAgainstEventId).toBeNull();
    // A blank stance is "not recorded" -- never 'unknown', which is the
    // recorded observation "I looked and could not tell".
    expect(input.stance).toBeNull();
  });

  test('every field of a punch reaches the module, each under its own name, and nothing else does', async () => {
    openSetReady();
    mockRecord.mockResolvedValueOnce(storedEvent());

    await POST(post({
      ...PUNCH_BODY,
      peak_ms: 12_650,
      contact_zone: 'glove',
      combination_group: 'combo-1',
      sequence_order: '2',
      counter_against_event_id: 'evt-0',
      organization_id: 'org-2',
    }));

    expect(mockRecord.mock.calls[0][0]).toEqual({
      organizationId: 'org-1',
      annotationSetId: 'set-1',
      eventId: expect.any(String),
      eventClass: 'punch',
      actorTrack: 'red corner',
      opponentTrack: 'blue corner',
      startMs: 12_400,
      endMs: 12_760,
      contactMs: 12_600,
      peakMs: 12_650,
      physicalHand: 'left',
      handRole: 'lead',
      stance: 'orthodox',
      punchType: 'lead_straight',
      targetZone: 'head',
      contactResult: 'glancing_target_contact',
      contactZone: 'glove',
      defenseType: null,
      visibility: 'partially_occluded',
      certainty: 'probable',
      combinationGroup: 'combo-1',
      sequenceOrder: 2,
      counterAgainstEventId: 'evt-0',
      defendsAgainstEventId: null,
      receivedFromEventId: null,
    });
  });

  test('every field of a defence reaches the module the same way, on a replace too', async () => {
    openSetReady();
    mockListEvents.mockResolvedValueOnce([{ event_id: 'evt-1' }]);
    mockRecord.mockResolvedValueOnce(storedEvent({ event_class: 'defense' }));
    mockDelete.mockResolvedValueOnce(true);

    await PUT(put({ ...DEFENSE_BODY, event_id: 'evt-1', defends_against_event_id: 'evt-0' }));

    expect(mockRecord.mock.calls[0][0]).toEqual({
      organizationId: 'org-1',
      annotationSetId: 'set-1',
      eventId: expect.any(String),
      eventClass: 'defense',
      actorTrack: 'blue corner',
      opponentTrack: null,
      startMs: 12_500,
      endMs: 12_900,
      contactMs: null,
      peakMs: null,
      physicalHand: 'right',
      handRole: 'rear',
      stance: null,
      punchType: null,
      targetZone: null,
      contactResult: null,
      contactZone: null,
      defenseType: 'parry',
      visibility: 'clear',
      certainty: 'clear',
      combinationGroup: null,
      sequenceOrder: null,
      counterAgainstEventId: null,
      defendsAgainstEventId: 'evt-0',
      receivedFromEventId: null,
    });
  });

  test('a received punch (0.5) reaches the module with its link, under its own name', async () => {
    openSetReady();
    mockRecord.mockResolvedValueOnce(storedEvent({ event_class: 'received_punch' }));

    const response = await POST(post({
      annotation_set_id: 'set-1',
      event_class: 'received_punch',
      actor_track: 'fighter_2',
      opponent_track: 'fighter_1',
      start_ms: 12_450,
      end_ms: 12_800,
      contact_ms: 12_600,
      contact_result: 'guard_contact',
      contact_zone: 'head',
      visibility: 'clear',
      certainty: 'clear',
      received_from_event_id: 'evt-punch',
    }));

    expect(response.status).toBe(200);
    expect(mockRecord.mock.calls[0][0]).toMatchObject({
      eventClass: 'received_punch',
      actorTrack: 'fighter_2',
      contactResult: 'guard_contact',
      contactZone: 'head',
      contactMs: 12_600,
      receivedFromEventId: 'evt-punch',
      punchType: null,
      physicalHand: null,
    });
  });

  test('an unpicked "from which punch" is no link, never an empty id', async () => {
    openSetReady();
    mockRecord.mockResolvedValueOnce(storedEvent({ event_class: 'received_punch' }));

    await POST(post({ ...PUNCH_BODY, received_from_event_id: '' }));

    expect(mockRecord.mock.calls[0][0].receivedFromEventId).toBeNull();
  });

  test("the module's refusal of a link is a 400 naming the field", async () => {
    openSetReady();
    mockRecord.mockRejectedValueOnce(new Error("Missing received_from_event_id: it must name the other fighter's punch"));

    const response = await POST(post({ ...PUNCH_BODY, received_from_event_id: 'evt-own' }));

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/^Missing received_from_event_id/);
  });

  test('an unselected optional control never becomes an ontology value', async () => {
    openSetReady();
    mockRecord.mockResolvedValueOnce(storedEvent());

    await POST(post(PUNCH_BODY));

    const input = mockRecord.mock.calls[0][0];
    expect(input.contactZone).toBeNull();
    expect(input.peakMs).toBeNull();
    expect(input.combinationGroup).toBeNull();
    expect(input.sequenceOrder).toBeNull();
  });

  test('an empty timestamp is passed on as absent, never as zero', async () => {
    openSetReady();
    mockRecord.mockRejectedValueOnce(
      new Error('Missing start_ms: expected a whole number of milliseconds, zero or greater'),
    );

    const response = await POST(post({ ...PUNCH_BODY, start_ms: '' }));
    const body = await response.json();

    expect(mockRecord.mock.calls[0][0].startMs).toBeNull();
    expect(response.status).toBe(400);
    expect(body.error).toContain('start_ms');
  });

  test('a timestamp the module refuses is reported as a 400 naming the field', async () => {
    openSetReady();
    mockRecord.mockRejectedValueOnce(new Error('Missing end_ms: an event must end after it starts'));

    const response = await POST(post({ ...PUNCH_BODY, end_ms: 12_000 }));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toBe('Missing end_ms: an event must end after it starts');
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('an event outside the clip is the module\'s refusal, not a rewritten one', async () => {
    openSetReady();
    mockRecord.mockRejectedValueOnce(
      new Error('Missing start_ms: the event falls outside the clip it belongs to'),
    );

    const response = await POST(post({ ...PUNCH_BODY, start_ms: 9_000, end_ms: 9_500 }));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toContain('outside the clip');
  });

  test('the audit row is written with the SHADOW mirror switched off', async () => {
    openSetReady();
    mockRecord.mockResolvedValueOnce(storedEvent());

    await POST(post(PUNCH_BODY));

    expect(mockAudit).toHaveBeenCalledTimes(1);
    const event = mockAudit.mock.calls[0][0];
    expect(event.shadow_mirror).toBe(false);
    expect(event.event_type).toBe('create');
    expect(event.entity_type).toBe('calibration_annotation_event');
    expect(event.organization_id).toBe('org-1');
  });
});

describe('the submitted set is read-only', () => {
  const SUBMITTED = { ...OPEN_SET, status: 'submitted', submitted_at: '2026-08-01T00:00:00.000Z' };

  test('a new event is refused before the module is called', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue(SUBMITTED);

    const response = await POST(post(PUNCH_BODY));
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.error).toContain('submitted');
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('an edit is refused, and nothing is written on the way to refusing', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue(SUBMITTED);

    const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));

    expect(response.status).toBe(403);
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  test('a delete is refused', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue(SUBMITTED);

    const response = await DELETE(del({ annotation_set_id: 'set-1', event_id: 'evt-1' }));

    expect(response.status).toBe(403);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  test('a status this build has never heard of is treated as closed, not open', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue({ ...OPEN_SET, status: 'adjudicated' });

    const response = await POST(post(PUNCH_BODY));

    expect(response.status).toBe(403);
    expect(mockRecord).not.toHaveBeenCalled();
  });
});

describe('whose set it is', () => {
  test('another annotator\'s set reads as absent, never as forbidden', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue({ ...OPEN_SET, annotator_account_id: 'coach-2' });

    const response = await POST(post(PUNCH_BODY));
    const body = await response.json();

    // 404, and the wording must not confirm that a set exists -- otherwise
    // this route tells annotator A that annotator B has started, which is
    // already a fact about B's work.
    expect(response.status).toBe(404);
    expect(body.error).not.toContain('Forbidden');
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('a set in another organization is simply not there', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    // The module is organization-scoped in its WHERE, so a foreign id returns
    // null. The route must not turn that into anything more informative.
    mockGetSet.mockResolvedValue(null);

    const response = await POST(post(PUNCH_BODY));

    expect(response.status).toBe(404);
    expect(mockGetSet).toHaveBeenCalledWith('org-1', 'set-1');
  });

  test('an organization named in the body is ignored entirely', async () => {
    openSetReady();
    mockRecord.mockResolvedValueOnce(storedEvent());

    await POST(post({ ...PUNCH_BODY, organization_id: 'org-9' }));

    expect(mockGetSet).toHaveBeenCalledWith('org-1', 'set-1');
    expect(mockRecord.mock.calls[0][0].organizationId).toBe('org-1');
  });

  test.each(['athlete', 'parent', 'volunteer', 'staff', 'board', 'platform_owner'])(
    'a %s cannot write an annotation at all',
    async (role) => {
      mockPrincipal.mockResolvedValue({ ...COACH, role });

      const response = await POST(post(PUNCH_BODY));

      expect(response.status).toBe(403);
      expect(mockGetSet).not.toHaveBeenCalled();
      expect(mockRecord).not.toHaveBeenCalled();
    },
  );
});

describe('footage that may not be annotated', () => {
  test('a video that has left ready stops the write, with the module\'s own refusal', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue(OPEN_SET);
    mockGetClip.mockResolvedValue(CLIP);
    mockClippable.mockRejectedValue(new VideoNotClippableError('quarantined'));

    const response = await POST(post(PUNCH_BODY));
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.error).toContain('not available for calibration');
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a video that is not in this organization reads as not found', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue(OPEN_SET);
    mockGetClip.mockResolvedValue(CLIP);
    mockClippable.mockRejectedValue(new VideoNotClippableError(null));

    const response = await POST(post(PUNCH_BODY));

    expect(response.status).toBe(404);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('the clippability gate is the calibration module\'s, called with the clip\'s own video', async () => {
    openSetReady();
    mockRecord.mockResolvedValueOnce(storedEvent());

    await POST(post(PUNCH_BODY));

    expect(mockClippable).toHaveBeenCalledWith('org-1', 'vid-1');
  });

  test('withdrawing an event does NOT require the footage to still be available', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue(OPEN_SET);
    mockDelete.mockResolvedValue(true);

    const response = await DELETE(del({ annotation_set_id: 'set-1', event_id: 'evt-1' }));

    // A clip quarantined mid-study must not trap an annotator's own
    // unsubmitted work with no way to withdraw it.
    expect(response.status).toBe(200);
    expect(mockClippable).not.toHaveBeenCalled();
  });
});

describe('editing an event', () => {
  test('the replacement is written before the original is removed', async () => {
    openSetReady();
    mockListEvents.mockResolvedValueOnce([{ event_id: 'evt-1' }]);
    const order: string[] = [];
    mockRecord.mockImplementationOnce(async () => {
      order.push('record');
      return storedEvent();
    });
    mockDelete.mockImplementationOnce(async () => {
      order.push('delete');
      return true;
    });

    const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));
    const body = await response.json();

    expect(response.status).toBe(200);
    // Order is the whole safety property: a rejected correction must leave the
    // original in place, so the new row is written first.
    expect(order).toEqual(['record', 'delete']);
    expect(body.replaced_event_id).toBe('evt-1');
    expect(mockDelete).toHaveBeenCalledWith('org-1', 'set-1', 'evt-1');
  });

  test('a 0.1 set can hold no marks, so its replace never asks about them', async () => {
    openSetReady();
    mockListEvents.mockResolvedValueOnce([{ event_id: 'evt-1' }]);
    mockRecord.mockResolvedValueOnce(storedEvent());
    mockDelete.mockResolvedValueOnce(true);

    const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));

    expect(response.status).toBe(200);
    expect(mockHoldsMarks).not.toHaveBeenCalled();
    expect(mockDelete.mock.calls[0]).toHaveLength(3);
  });

  describe.each(['boxing-ontology-0.2', 'boxing-ontology-0.3', 'boxing-ontology-0.4'])('on a %s set', (version) => {
    function bodyPointSetReady() {
      openSetReady();
      mockGetSet.mockResolvedValue({ ...OPEN_SET, ontology_version: version });
      mockListEvents.mockResolvedValueOnce([{ event_id: 'evt-1' }]);
    }

    test('an event that holds body marks is not replaced: 409 before anything is written', async () => {
      bodyPointSetReady();
      mockHoldsMarks.mockResolvedValueOnce(true);

      const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body.code).toBe('CALIBRATION_EVENT_HAS_BODY_MARKS');
      expect(body.error).toContain('replacing it would remove them');
      // Asked of the caller's organization, this set and this event.
      expect(mockHoldsMarks).toHaveBeenCalledWith('org-1', 'set-1', 'evt-1', undefined);
      expect(mockRecord).not.toHaveBeenCalled();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(mockAudit).not.toHaveBeenCalled();
    });

    test('an event without marks is replaced, and the delete is told to ask again under its own lock', async () => {
      bodyPointSetReady();
      mockHoldsMarks.mockResolvedValue(false);
      mockRecord.mockResolvedValueOnce(storedEvent());
      mockDelete.mockResolvedValueOnce(true);

      const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));

      expect(response.status).toBe(200);
      expect(mockDelete).toHaveBeenCalledWith('org-1', 'set-1', 'evt-1', { keepIf: expect.any(Function) });
      // The question the delete asks is the same one, on the delete's own
      // connection.
      const client = { query: jest.fn() };
      mockHoldsMarks.mockClear();
      mockHoldsMarks.mockResolvedValueOnce(true);
      await expect(mockDelete.mock.calls[0][3].keepIf(client)).resolves.toBe(true);
      expect(mockHoldsMarks).toHaveBeenCalledWith('org-1', 'set-1', 'evt-1', client);
    });

    test('a mark that lands mid-replace is the same 409: the old event is kept and the replacement withdrawn', async () => {
      bodyPointSetReady();
      // No marks when first asked; marks by the time the delete asked.
      mockHoldsMarks.mockReset();
      mockHoldsMarks.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      mockRecord.mockResolvedValueOnce(storedEvent({ event_id: 'evt-new' }));
      mockDelete.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

      const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body.code).toBe('CALIBRATION_EVENT_HAS_BODY_MARKS');
      expect(mockDelete).toHaveBeenCalledTimes(2);
      expect(mockDelete.mock.calls[0].slice(0, 3)).toEqual(['org-1', 'set-1', 'evt-1']);
      // The withdrawal: the new row, by its own id, with no question asked.
      expect(mockDelete.mock.calls[1]).toEqual(['org-1', 'set-1', 'evt-new']);
      expect(mockAudit).not.toHaveBeenCalled();
    });

    test('an original that was already gone is still reported, not refused: nothing held marks', async () => {
      bodyPointSetReady();
      mockHoldsMarks.mockReset();
      mockHoldsMarks.mockResolvedValue(false);
      mockRecord.mockResolvedValueOnce(storedEvent({ event_id: 'evt-new' }));
      mockDelete.mockResolvedValueOnce(false);

      const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.replaced_event_removed).toBe(false);
      expect(mockDelete).toHaveBeenCalledTimes(1);
      expect(mockAudit.mock.calls[0][0].details).toMatchObject({ replaced_event_removed: false });
    });
  });

  describe('on a boxing-ontology-0.5 set, a received punch\'s link', () => {
    function receivedSetReady(events: Record<string, unknown>[]) {
      openSetReady();
      mockGetSet.mockResolvedValue({ ...OPEN_SET, ontology_version: 'boxing-ontology-0.5' });
      mockListEvents.mockResolvedValueOnce(events);
      mockHoldsMarks.mockReset();
      mockHoldsMarks.mockResolvedValue(false);
      mockHoldsLink.mockReset();
    }

    test.each([
      ['a received punch holding a link', [{ event_id: 'evt-1', received_from_event_id: 'evt-0' }]],
      ['a punch a received punch is linked to', [
        { event_id: 'evt-1', received_from_event_id: null },
        { event_id: 'evt-2', received_from_event_id: 'evt-1' },
      ]],
    ])('%s is not replaced: 409 before anything is written', async (_label, events) => {
      receivedSetReady(events);

      const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body.code).toBe('CALIBRATION_EVENT_HAS_RECEIVED_LINK');
      expect(body.error).toContain('Edit it in place');
      expect(mockRecord).not.toHaveBeenCalled();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(mockAudit).not.toHaveBeenCalled();
    });

    test('an unlinked event is replaced, and the delete asks about marks and links on its own connection', async () => {
      receivedSetReady([{ event_id: 'evt-1', received_from_event_id: null }]);
      mockHoldsLink.mockResolvedValue(false);
      mockRecord.mockResolvedValueOnce(storedEvent());
      mockDelete.mockResolvedValueOnce(true);

      const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));

      expect(response.status).toBe(200);
      const client = { query: jest.fn() };
      mockHoldsLink.mockResolvedValueOnce(true);
      await expect(mockDelete.mock.calls[0][3].keepIf(client)).resolves.toBe(true);
      expect(mockHoldsMarks).toHaveBeenLastCalledWith('org-1', 'set-1', 'evt-1', client);
      expect(mockHoldsLink).toHaveBeenLastCalledWith('org-1', 'set-1', 'evt-1', client);
    });

    test('a link that lands mid-replace is the same 409: the old event is kept and the replacement withdrawn', async () => {
      receivedSetReady([{ event_id: 'evt-1', received_from_event_id: null }]);
      mockHoldsLink.mockResolvedValue(true);
      mockRecord.mockResolvedValueOnce(storedEvent({ event_id: 'evt-new' }));
      mockDelete.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

      const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));
      const body = await response.json();

      expect(response.status).toBe(409);
      expect(body.code).toBe('CALIBRATION_EVENT_HAS_RECEIVED_LINK');
      expect(mockDelete.mock.calls[1]).toEqual(['org-1', 'set-1', 'evt-new']);
      expect(mockAudit).not.toHaveBeenCalled();
    });
  });

  test('a 0.4 set can hold no received punch, so its replace never asks about links', async () => {
    openSetReady();
    mockGetSet.mockResolvedValue({ ...OPEN_SET, ontology_version: 'boxing-ontology-0.4' });
    mockListEvents.mockResolvedValueOnce([{ event_id: 'evt-1' }]);
    mockHoldsMarks.mockReset();
    mockHoldsMarks.mockResolvedValue(false);
    mockHoldsLink.mockReset();
    mockRecord.mockResolvedValueOnce(storedEvent());
    mockDelete.mockResolvedValueOnce(true);

    const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));

    expect(response.status).toBe(200);
    await mockDelete.mock.calls[0][3].keepIf({ query: jest.fn() });
    expect(mockHoldsLink).not.toHaveBeenCalled();
  });

  test.each([
    'Missing stance: boxing-ontology-0.2 records the lead side at each marked moment, not a stance on the event',
    'Missing peak_ms: boxing-ontology-0.2 has no peak time',
    'Missing contact_ms: in boxing-ontology-0.2 a punch carries a contact time exactly when its result made contact',
  ])('a version rule the module refuses is a 400 with its own words, on a new event and on a replace: %s', async (message) => {
    openSetReady();
    mockGetSet.mockResolvedValue({ ...OPEN_SET, ontology_version: 'boxing-ontology-0.2' });
    mockHoldsMarks.mockResolvedValue(false);
    mockListEvents.mockResolvedValueOnce([{ event_id: 'evt-1' }]);
    mockRecord.mockRejectedValueOnce(new Error(message)).mockRejectedValueOnce(new Error(message));

    const created = await POST(post(PUNCH_BODY));
    expect(created.status).toBe(400);
    expect((await created.json()).error).toBe(message);

    const replaced = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));
    expect(replaced.status).toBe(400);
    expect((await replaced.json()).error).toBe(message);
    // A refused replacement leaves the original where it was.
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a rejected correction leaves the original untouched', async () => {
    openSetReady();
    mockListEvents.mockResolvedValueOnce([{ event_id: 'evt-1' }]);
    mockRecord.mockRejectedValueOnce(new Error('Missing punch_type: not a value in the event vocabulary'));

    const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1', punch_type: 'haymaker' }));

    expect(response.status).toBe(400);
    expect(mockDelete).not.toHaveBeenCalled();
  });

  test('an event id that is not in this set writes nothing at all', async () => {
    openSetReady();
    mockListEvents.mockResolvedValueOnce([{ event_id: 'evt-1' }]);

    const response = await PUT(put({ ...PUNCH_BODY, event_id: 'evt-elsewhere' }));

    expect(response.status).toBe(404);
    // No duplicate left behind for a row the annotator never had.
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  test('the replacement is a new row, not the old id written over', async () => {
    openSetReady();
    mockListEvents.mockResolvedValueOnce([{ event_id: 'evt-1' }]);
    mockRecord.mockResolvedValueOnce(storedEvent());
    mockDelete.mockResolvedValueOnce(true);

    await PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }));

    expect(mockRecord.mock.calls[0][0].eventId).not.toBe('evt-1');
    expect(mockAudit.mock.calls[0][0]).toMatchObject({
      event_type: 'update',
      entity_type: 'calibration_annotation_event',
      shadow_mirror: false,
    });
    expect(mockAudit.mock.calls[0][0].details).toMatchObject({
      action: 'replace',
      replaced_event_id: 'evt-1',
    });
  });
});

describe('editing an event in place', () => {
  const EDIT = { annotation_set_id: 'set-1', event_id: 'evt-1', certainty: 'clear' };

  test('only the keys sent reach the module, under the same event id, with blanks as null', async () => {
    openSetReady();
    mockUpdate.mockResolvedValueOnce(storedEvent({ event_id: 'evt-1' }));

    const response = await PATCH(patch({
      annotation_set_id: 'set-1',
      event_id: 'evt-1',
      punch_type: 'lead_hook',
      contact_zone: '',
      contact_ms: '12600',
      sequence_order: '',
    }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.event.event_id).toBe('evt-1');
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    // Exactly these keys: a field the annotator did not send is not in the
    // input at all, so the module leaves it as stored.
    expect(mockUpdate.mock.calls[0][0]).toEqual({
      organizationId: 'org-1',
      annotationSetId: 'set-1',
      eventId: 'evt-1',
      punchType: 'lead_hook',
      contactZone: null,
      contactMs: 12_600,
      sequenceOrder: null,
    });
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  test('the organization, set and event an edit lands on are the caller and the two ids, never other body keys', async () => {
    openSetReady();
    mockUpdate.mockResolvedValueOnce(storedEvent({ event_id: 'evt-1' }));

    await PATCH(patch({
      ...EDIT,
      organization_id: 'org-2',
      organizationId: 'org-2',
      eventId: 'evt-other',
      annotationSetId: 'set-other',
      calibration_clip_id: 'clip-2',
    }));

    expect(mockUpdate.mock.calls[0][0]).toEqual({
      organizationId: 'org-1',
      annotationSetId: 'set-1',
      eventId: 'evt-1',
      certainty: 'clear',
    });
  });

  test('a received punch is linked, or unlinked with a blank, in place', async () => {
    openSetReady();
    mockUpdate
      .mockResolvedValueOnce(storedEvent({ event_id: 'evt-1', event_class: 'received_punch' }))
      .mockResolvedValueOnce(storedEvent({ event_id: 'evt-1', event_class: 'received_punch' }));

    await PATCH(patch({ annotation_set_id: 'set-1', event_id: 'evt-1', received_from_event_id: 'evt-punch' }));
    await PATCH(patch({ annotation_set_id: 'set-1', event_id: 'evt-1', received_from_event_id: '' }));

    expect(mockUpdate.mock.calls[0][0]).toEqual({
      organizationId: 'org-1', annotationSetId: 'set-1', eventId: 'evt-1', receivedFromEventId: 'evt-punch',
    });
    expect(mockUpdate.mock.calls[1][0]).toEqual({
      organizationId: 'org-1', annotationSetId: 'set-1', eventId: 'evt-1', receivedFromEventId: null,
    });
  });

  test('a linked punch the module holds is a 409 with its code', async () => {
    openSetReady();
    mockUpdate.mockRejectedValueOnce(new PilotError(
      409,
      'Conflict: a received punch is linked to this punch',
      'CALIBRATION_PUNCH_HAS_RECEIVED_EVENT',
    ));

    const response = await PATCH(patch({ annotation_set_id: 'set-1', event_id: 'evt-1', contact_result: 'no_contact' }));

    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe('CALIBRATION_PUNCH_HAS_RECEIVED_EVENT');
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  test('the audit row names the fields, not their values, with the SHADOW mirror off', async () => {
    openSetReady();
    mockUpdate.mockResolvedValueOnce(storedEvent({ event_id: 'evt-1' }));

    await PATCH(patch({ annotation_set_id: 'set-1', event_id: 'evt-1', punch_type: 'lead_hook', visibility: 'clear' }));

    expect(mockAudit.mock.calls[0][0]).toMatchObject({
      event_type: 'update',
      entity_type: 'calibration_annotation_event',
      entity_id: 'evt-1',
      shadow_mirror: false,
    });
    expect(mockAudit.mock.calls[0][0].details).toEqual({
      action: 'edit_in_place',
      annotation_set_id: 'set-1',
      fields: ['punch_type', 'visibility'],
    });
  });

  test('a frozen field on an event with marks is the module refusal: 409 with its code, no replace, no audit row', async () => {
    openSetReady();
    mockUpdate.mockRejectedValueOnce(HAS_MARKS());

    const response = await PATCH(patch({ annotation_set_id: 'set-1', event_id: 'evt-1', start_ms: 12_500 }));
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.code).toBe('CALIBRATION_EVENT_HAS_BODY_MARKS');
    expect(mockRecord).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('nothing to change is a 400, not an empty write', async () => {
    openSetReady();

    const response = await PATCH(patch({ annotation_set_id: 'set-1', event_id: 'evt-1', event_code: 'x' }));

    expect(response.status).toBe(400);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test.each([
    [{ event_id: 'evt-1', certainty: 'clear' }, 'annotation_set_id'],
    [{ annotation_set_id: 'set-1', certainty: 'clear' }, 'event_id'],
    [{ annotation_set_id: 5, event_id: 'evt-1', certainty: 'clear' }, 'annotation_set_id'],
    [{ annotation_set_id: 'set-1', event_id: { id: 'evt-1' }, certainty: 'clear' }, 'event_id'],
    [null, 'annotation_set_id'],
    ['certainty', 'annotation_set_id'],
  ])('a missing or malformed id, or a body that is not an object, is a 400 naming the id', async (body, field) => {
    openSetReady();

    const response = await PATCH(patch(body));

    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(field);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test('a submitted set is refused before the module is called', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue({ ...OPEN_SET, status: 'submitted', submitted_at: '2026-08-01T00:00:00.000Z' });

    const response = await PATCH(patch(EDIT));

    expect(response.status).toBe(403);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a set that belongs to another annotator reads as absent', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue({ ...OPEN_SET, annotator_account_id: 'coach-2' });

    const response = await PATCH(patch(EDIT));

    expect(response.status).toBe(404);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  test.each(['athlete', 'parent', 'volunteer', 'staff', 'board', 'platform_owner'])(
    'a %s cannot edit an event',
    async (role) => {
      mockPrincipal.mockResolvedValue({ ...COACH, role });

      const response = await PATCH(patch(EDIT));

      expect(response.status).toBe(403);
      expect(mockGetSet).not.toHaveBeenCalled();
      expect(mockUpdate).not.toHaveBeenCalled();
    },
  );

  test('footage that has left ready stops the edit', async () => {
    openSetReady();
    mockClippable.mockRejectedValueOnce(new Error('Forbidden: this video is not available'));

    const response = await PATCH(patch(EDIT));

    expect(response.status).toBe(403);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe('deleting an event', () => {
  test('removes it and records the withdrawal without mirroring to SHADOW', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue(OPEN_SET);
    mockDelete.mockResolvedValueOnce(true);

    const response = await DELETE(del({ annotation_set_id: 'set-1', event_id: 'evt-1' }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.event_id).toBe('evt-1');
    expect(mockAudit.mock.calls[0][0]).toMatchObject({
      event_type: 'update',
      entity_type: 'calibration_annotation_event',
      entity_id: 'evt-1',
      shadow_mirror: false,
    });
  });

  test('an event that was not there is a 404 and no audit row', async () => {
    mockPrincipal.mockResolvedValue(COACH);
    mockGetSet.mockResolvedValue(OPEN_SET);
    mockDelete.mockResolvedValueOnce(false);

    const response = await DELETE(del({ annotation_set_id: 'set-1', event_id: 'evt-nope' }));

    expect(response.status).toBe(404);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a missing field is a 400 naming it', async () => {
    mockPrincipal.mockResolvedValue(COACH);

    const response = await DELETE(del({ annotation_set_id: 'set-1' }));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toContain('event_id');
  });
});

/*
 * PUNCH-1 item 4 (PR 4a-2): the labelling page calls all four methods here, so they take a
 * labelling session. These run the REAL requireLabellingPrincipal over mocked
 * resolvers, as the labelling-mode route's suite does. That every other gate
 * refuses the session is auth.ts's default deny, proven against Postgres in
 * labellingMode.pg.test.ts.
 */
describe('a labelling session, through the real gate', () => {
  const LABELLING = {
    ...COACH,
    signInMethod: 'labelling_pin',
    labellingModeId: '4a2d0000-0000-4000-8000-000000000001',
    expiresAt: new Date('2026-12-04T13:00:00.000Z'),
  };
  const FULL = { ...COACH, signInMethod: 'magic_link', labellingModeId: null, expiresAt: null };
  const calls: Array<[string, () => Promise<Response>]> = [
    ['POST', () => POST(post(PUNCH_BODY))],
    ['PUT', () => PUT(put({ ...PUNCH_BODY, event_id: 'evt-1' }))],
    ['PATCH', () => PATCH(patch({ annotation_set_id: 'set-1', event_id: 'evt-1', certainty: 'clear' }))],
    ['DELETE', () => DELETE(del({ annotation_set_id: 'set-1', event_id: 'evt-1' }))],
  ];

  beforeEach(() => {
    openSetReady();
    mockPrincipal.mockReset();
    mockPrincipal.mockImplementation(realGates.requireLabellingPrincipal);
    mockListEvents.mockResolvedValue([{ event_id: 'evt-1' }]);
    mockRecord.mockResolvedValue(storedEvent());
    mockUpdate.mockResolvedValue(storedEvent({ event_id: 'evt-1' }));
    mockDelete.mockResolvedValue(true);
  });

  test.each(calls)('%s serves a labelling session as it serves a full one', async (_method, call) => {
    for (const session of [LABELLING, FULL]) {
      mockResolveLabelling.mockResolvedValueOnce(session);
      const response = await call();
      expect({ session: session.signInMethod, status: response.status }).toEqual({ session: session.signInMethod, status: 200 });
    }
    expect(mockAudit).toHaveBeenCalled();
    expect(mockAudit.mock.calls.filter(([event]) => event.actor_account_id !== 'coach-1')).toEqual([]);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  test.each(calls)('%s still holds a labelling session to requireAnnotator', async (_method, call) => {
    mockResolveLabelling.mockResolvedValueOnce({ ...LABELLING, role: 'volunteer' });

    expect((await call()).status).toBe(403);
    expect(mockGetSet).not.toHaveBeenCalled();
  });

  // requirePrincipal refused a full session that owes a PIN change; the
  // labelling gate must too, before the handler runs (review of 4a-2, B1).
  test.each(calls)('%s refuses a full session that still owes a PIN change before the handler runs', async (_method, call) => {
    mockResolveLabelling.mockResolvedValueOnce({ ...FULL, mustChangePin: true });

    const response = await call();

    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatch(/PIN change required/);
    expect(mockGetSet).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test.each(calls)('%s with no session is the gate\'s 401', async (_method, call) => {
    mockResolveLabelling.mockResolvedValueOnce(null);

    expect((await call()).status).toBe(401);
    expect(mockGetSet).not.toHaveBeenCalled();
  });
});
