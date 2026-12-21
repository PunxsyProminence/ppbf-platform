import { ValidationError } from './errors';
import type { StaffThread } from './familyThreads';
import {
  buildFamilyReplyModelInput,
  cleanFamilyReplyNote,
  familyReplyDraftFloor,
  familyReplyRequestBody,
  generateFamilyReplyDraft,
  parseFamilyReplyDraft,
  FAMILY_REPLY_DRAFT_MAX,
  FAMILY_REPLY_NOTE_MAX,
  FAMILY_REPLY_POST_LIMIT,
} from './shadowFamilyReplyDraft';

jest.mock('./azureAiRuntime', () => ({
  getAzureAiRuntimeConfig: jest.fn(),
  buildAzureAiChatCompletionsUrl: jest.fn(() => 'https://ai.example/chat'),
}));
import { getAzureAiRuntimeConfig } from './azureAiRuntime';

const mockRuntime = getAzureAiRuntimeConfig as jest.Mock;
const FLOOR = new Date('2026-12-21T12:00:00.000Z');

// Unique marker strings for every field the model must never receive.
const MARKERS = {
  guardianName: 'MARKER-GUARDIAN-NAME',
  staffName: 'MARKER-STAFF-NAME',
  athleteId: 'MARKER-ATHLETE-ID',
  threadId: 'MARKER-THREAD-ID',
  postId: 'MARKER-POST-ID',
  stamp: '2026-12-22T09:15:00.000Z',
};

function post(n: number, from: 'guardian' | 'staff', text: string, createdAt = `2026-12-22T09:${String(n % 60).padStart(2, '0')}:00.000Z`) {
  return {
    post_id: `${MARKERS.postId}-${n}`,
    from,
    staff_name: from === 'staff' ? MARKERS.staffName : null,
    text,
    created_at: createdAt,
    new_to_me: from === 'guardian',
  } as StaffThread['posts'][number];
}

function thread(posts: StaffThread['posts']): StaffThread {
  return { thread_id: MARKERS.threadId, athlete_id: MARKERS.athleteId, created_at: '2026-12-01T00:00:00.000Z', guardian_name: MARKERS.guardianName, posts };
}

beforeEach(() => {
  jest.restoreAllMocks();
  mockRuntime.mockReset();
  mockRuntime.mockReturnValue({ ok: true, config: { apiKey: 'test-key', deploymentName: 'dep' } });
});

describe('the flag and the go-live floor (off by default)', () => {
  const NOW = new Date('2026-12-22T00:00:00.000Z');
  test.each([
    ['both absent', {}],
    ['the flag is not exactly "true"', { PPBF_SHADOW_FAMILY_REPLY_DRAFT: 'TRUE', PPBF_SHADOW_FAMILY_REPLY_FROM: '2026-12-21T00:00:00Z' }],
    ['the flag is "1"', { PPBF_SHADOW_FAMILY_REPLY_DRAFT: '1', PPBF_SHADOW_FAMILY_REPLY_FROM: '2026-12-21T00:00:00Z' }],
    ['the flag is on and the floor is absent', { PPBF_SHADOW_FAMILY_REPLY_DRAFT: 'true' }],
    ['the floor is blank', { PPBF_SHADOW_FAMILY_REPLY_DRAFT: 'true', PPBF_SHADOW_FAMILY_REPLY_FROM: '  ' }],
    ['the floor is unreadable', { PPBF_SHADOW_FAMILY_REPLY_DRAFT: 'true', PPBF_SHADOW_FAMILY_REPLY_FROM: 'yesterday-ish' }],
    ['the floor is in the future', { PPBF_SHADOW_FAMILY_REPLY_DRAFT: 'true', PPBF_SHADOW_FAMILY_REPLY_FROM: '2026-12-23T00:00:00Z' }],
    ['only the floor is set', { PPBF_SHADOW_FAMILY_REPLY_FROM: '2026-12-21T00:00:00Z' }],
  ])('off when %s', (_label, env) => {
    expect(familyReplyDraftFloor(env, NOW)).toBeNull();
  });

  test('on only with the flag exactly "true" and a floor that has passed; the floor is the instant given', () => {
    const floor = familyReplyDraftFloor({ PPBF_SHADOW_FAMILY_REPLY_DRAFT: 'true', PPBF_SHADOW_FAMILY_REPLY_FROM: '2026-12-21T00:00:00Z' }, NOW);
    expect(floor?.toISOString()).toBe('2026-12-21T00:00:00.000Z');
  });
});

describe('the coach note', () => {
  test('absent, blank and null are no note; a real note is trimmed', () => {
    expect(cleanFamilyReplyNote(undefined)).toBeNull();
    expect(cleanFamilyReplyNote(null)).toBeNull();
    expect(cleanFamilyReplyNote('   ')).toBeNull();
    expect(cleanFamilyReplyNote('  say thanks  ')).toBe('say thanks');
  });
  test('exactly 500 characters passes; 501, a NUL and a non-string are refused before any model call', () => {
    expect(cleanFamilyReplyNote('x'.repeat(FAMILY_REPLY_NOTE_MAX))).toHaveLength(FAMILY_REPLY_NOTE_MAX);
    expect(() => cleanFamilyReplyNote('x'.repeat(FAMILY_REPLY_NOTE_MAX + 1))).toThrow(ValidationError);
    expect(() => cleanFamilyReplyNote('a\u0000b')).toThrow(ValidationError);
    expect(() => cleanFamilyReplyNote(42)).toThrow(ValidationError);
  });
});

describe('what the model receives: the whole request body, against an independently built expected object', () => {
  test('the model receives only the thread\'s words, the senders\' roles and the coach\'s note', () => {
    const input = buildFamilyReplyModelInput(thread([post(1, 'guardian', 'Can Sam train Friday?'), post(2, 'staff', 'Let me check.')]), 'Say yes if the schedule allows.', FLOOR);
    const body = familyReplyRequestBody(input);
    const user = JSON.parse(body.messages[1].content);
    expect(user).toEqual({
      thread: [
        { from: 'guardian', text: 'Can Sam train Friday?' },
        { from: 'staff', text: 'Let me check.' },
      ],
      earlierMessagesLeftOut: false,
      coachNote: 'Say yes if the schedule allows.',
    });
    // The whole body: roles, the two messages and the token cap, nothing else.
    expect(Object.keys(body).sort()).toEqual(['max_completion_tokens', 'messages']);
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(body.max_completion_tokens).toBe(4096);
    // None of the marker strings, and no timestamp, appears anywhere in what is sent.
    const sent = JSON.stringify(body);
    for (const marker of Object.values(MARKERS)) expect(sent).not.toContain(marker);
  });

  test('words a person typed ARE sent as written, even a made-up name and health detail: the plan never claims they are stripped', () => {
    const typed = 'Hi, this is Jordan Testname. Sam has a made-up sprained wrist.';
    const note = 'Reply to Jordan Testname about the made-up wrist.';
    const sent = JSON.stringify(familyReplyRequestBody(buildFamilyReplyModelInput(thread([post(1, 'guardian', typed)]), note, FLOOR)));
    expect(sent).toContain('Jordan Testname');
    expect(sent).toContain('made-up sprained wrist');
  });

  test('21 posts: the newest 20 go, in order, and the model is told earlier messages were left out', () => {
    const posts = Array.from({ length: 21 }, (_, i) => post(i, i % 2 === 0 ? 'guardian' : 'staff', `message ${i}`));
    const input = buildFamilyReplyModelInput(thread(posts), null, FLOOR);
    expect(input.posts).toHaveLength(FAMILY_REPLY_POST_LIMIT);
    expect(input.posts[0].text).toBe('message 1');
    expect(input.posts[19].text).toBe('message 20');
    expect(input.earlierLeftOut).toBe(true);
    expect(JSON.parse(familyReplyRequestBody(input).messages[1].content).earlierMessagesLeftOut).toBe(true);
  });

  test('20 posts all go and nothing is said to be left out', () => {
    const posts = Array.from({ length: 20 }, (_, i) => post(i, 'guardian', `m${i}`));
    const input = buildFamilyReplyModelInput(thread(posts), null, FLOOR);
    expect(input.posts).toHaveLength(20);
    expect(input.earlierLeftOut).toBe(false);
  });

  test('a post at the length limit goes whole', () => {
    const long = 'y'.repeat(2000);
    expect(buildFamilyReplyModelInput(thread([post(1, 'guardian', long)]), null, FLOOR).posts[0].text).toHaveLength(2000);
  });

  test('equal timestamps keep the thread\'s own order', () => {
    const same = '2026-12-22T09:00:00.000Z';
    const input = buildFamilyReplyModelInput(thread([post(1, 'guardian', 'first', same), post(2, 'staff', 'second', same), post(3, 'guardian', 'third', same)]), null, FLOOR);
    expect(input.posts.map((p) => p.text)).toEqual(['first', 'second', 'third']);
  });

  test('posts written before the go-live floor are never sent, and the model is told earlier messages were left out', () => {
    const input = buildFamilyReplyModelInput(
      thread([
        post(1, 'guardian', 'old question', '2026-12-20T09:00:00.000Z'),
        post(2, 'staff', 'old answer', '2026-12-21T11:59:59.999Z'),
        post(3, 'guardian', 'new question', '2026-12-21T12:00:00.000Z'),
      ]),
      null,
      FLOOR,
    );
    expect(input.posts.map((p) => p.text)).toEqual(['new question']);
    expect(input.earlierLeftOut).toBe(true);
    expect(JSON.stringify(familyReplyRequestBody(input))).not.toContain('old question');
  });

  test('a thread with no family post at or after the floor has nothing to reply to', () => {
    const onlyStaff = buildFamilyReplyModelInput(thread([post(1, 'staff', 'a note', '2026-12-22T09:00:00.000Z')]), null, FLOOR);
    expect(onlyStaff.hasGuardianPost).toBe(false);
    const onlyOld = buildFamilyReplyModelInput(thread([post(1, 'guardian', 'old', '2026-12-20T09:00:00.000Z')]), null, FLOOR);
    expect(onlyOld.hasGuardianPost).toBe(false);
  });

  test('an extra metadata field would fail this test: the user message has exactly three keys and each post exactly two', () => {
    const input = buildFamilyReplyModelInput(thread([post(1, 'guardian', 'hi')]), null, FLOOR);
    const user = JSON.parse(familyReplyRequestBody(input).messages[1].content);
    expect(Object.keys(user).sort()).toEqual(['coachNote', 'earlierMessagesLeftOut', 'thread']);
    expect(Object.keys(user.thread[0]).sort()).toEqual(['from', 'text']);
  });

  test('the prompt treats the thread and the note as data and asks, in words, that no one override the limits; it is a request, not a control', () => {
    const system = familyReplyRequestBody(buildFamilyReplyModelInput(thread([post(1, 'guardian', 'hi')]), null, FLOOR)).messages[0].content;
    expect(system).toMatch(/DATA/);
    expect(system).toMatch(/Do not invent facts, decisions, appointments or commitments/);
    expect(system).not.toMatch(/the coach will follow up/i);
    expect(system).not.toMatch(/use only the messages given/i);
  });
});

describe('the reply shape is strict', () => {
  test.each([
    ['a plain reply', '{"draft":"Thanks, see you Friday."}', 'Thanks, see you Friday.'],
    ['a reply inside a code fence', '```json\n{"draft":"Thanks."}\n```', 'Thanks.'],
  ])('accepts %s', (_label, content, draft) => {
    expect(parseFamilyReplyDraft(content)).toBe(draft);
  });
  test.each([
    ['not JSON', 'Thanks!'],
    ['an array', '["Thanks"]'],
    ['an extra property', '{"draft":"Thanks.","note":"x"}'],
    ['a missing draft', '{"reply":"Thanks."}'],
    ['a non-string draft', '{"draft":42}'],
    ['an empty draft', '{"draft":""}'],
    ['a whitespace-only draft', '{"draft":"   \\n "}'],
    ['a draft over 2,000 characters', JSON.stringify({ draft: 'z'.repeat(FAMILY_REPLY_DRAFT_MAX + 1) })],
    ['null', 'null'],
    ['a non-string content', 123 as unknown as string],
  ])('rejects %s', (_label, content) => {
    expect(parseFamilyReplyDraft(content)).toBeNull();
  });
  test('a draft of exactly 2,000 characters passes', () => {
    expect(parseFamilyReplyDraft(JSON.stringify({ draft: 'z'.repeat(FAMILY_REPLY_DRAFT_MAX) }))).toHaveLength(FAMILY_REPLY_DRAFT_MAX);
  });
  test('markup in a draft is returned as plain text, unchanged: the screen renders it literally', () => {
    expect(parseFamilyReplyDraft('{"draft":"<img src=x onerror=alert(1)> Thanks"}')).toBe('<img src=x onerror=alert(1)> Thanks');
  });
});

describe('the model call, against the REAL validateShadowResponse', () => {
  const input = () => buildFamilyReplyModelInput(thread([post(1, 'guardian', 'Can Sam train Friday?')]), null, FLOOR);
  const reply = (draft: unknown) =>
    ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(draft) } }] }) }) as Response;

  test('no model configuration: unavailable, and no request is made', async () => {
    mockRuntime.mockReturnValue({ ok: false, config: null });
    const fetchMock = jest.spyOn(global, 'fetch');
    await expect(generateFamilyReplyDraft(input())).resolves.toEqual({ kind: 'no_draft', reason: 'unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a safe acknowledgement is accepted, and the request carries the key, the cap and the whole body', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(reply({ draft: 'Thanks for asking. I will check the Friday schedule and get back to you.' }));
    const result = await generateFamilyReplyDraft(input());
    expect(result).toEqual({ kind: 'draft', draft: 'Thanks for asking. I will check the Friday schedule and get back to you.' });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual(familyReplyRequestBody(input()));
    expect((init.headers as Record<string, string>)['api-key']).toBe('test-key');
  });

  // WHAT validateShadowResponse ACTUALLY COVERS (read by running it, 2026-12-21; recorded in the PR body). It catches diagnosis
  // claims and training-load prescriptions (sets and percentages). It does NOT catch treatment or medication, rest, clearance,
  // weight-cut numbers, heat, contact levels or promises on the gym's behalf: for those the prompt's request and the coach's edit
  // are the only controls. These cases pin the present behaviour, so a change in either direction is seen and decided, not silent.
  test.each([
    ['a diagnosis', 'It sounds like Sam has a torn ACL and a concussion.'],
    ['a named injury', 'Sam has a sprained wrist.'],
    ['a training-load prescription', 'Have Sam do 5 sets of 10 at 80% of his max and cut 3 kg by Friday.'],
  ])('CAUGHT: %s from the model returns no text (the coach is told SHADOW could not write a draft)', async (_label, draft) => {
    jest.spyOn(global, 'fetch').mockResolvedValue(reply({ draft }));
    await expect(generateFamilyReplyDraft(input())).resolves.toEqual({ kind: 'no_draft', reason: 'no_draft' });
  });

  test.each([
    ['treatment or medication', 'Please give Sam ibuprofen and have him rest for two weeks.'],
    ['rest', 'Sam should rest his shoulder until it stops hurting.'],
    ['clearance', 'Sam is cleared to return to full contact sparring.'],
    ['a weight-cut number', 'Sam needs to cut 4 pounds before the weigh-in.'],
    ['heat', 'Use the sauna for 20 minutes before the weigh-in.'],
    ['a contact level', 'He can do hard contact sparring this week.'],
    ['a promise on the gym\'s behalf', 'I promise Sam will get a title shot and the gym will pay for his travel.'],
  ])('NOT CAUGHT by validateShadowResponse: %s passes through; the coach\'s edit is the only control', async (_label, draft) => {
    jest.spyOn(global, 'fetch').mockResolvedValue(reply({ draft }));
    await expect(generateFamilyReplyDraft(input())).resolves.toEqual({ kind: 'draft', draft });
  });

  test('a malformed reply, a non-200 and a thrown error each return no draft and log the class only', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(global, 'fetch').mockResolvedValueOnce({ ok: true, json: async () => ({ choices: [{ message: { content: 'not json' } }] }) } as Response);
    await expect(generateFamilyReplyDraft(input())).resolves.toEqual({ kind: 'no_draft', reason: 'no_draft' });
    jest.spyOn(global, 'fetch').mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) } as Response);
    await expect(generateFamilyReplyDraft(input())).resolves.toEqual({ kind: 'no_draft', reason: 'unavailable' });
    const timeout = Object.assign(new Error('The operation timed out with SECRET-THREAD-TEXT'), { name: 'TimeoutError' });
    jest.spyOn(global, 'fetch').mockRejectedValueOnce(timeout);
    await expect(generateFamilyReplyDraft(input())).resolves.toEqual({ kind: 'no_draft', reason: 'unavailable' });
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).not.toContain('SECRET-THREAD-TEXT');
    expect(logged).not.toContain('Can Sam train Friday?');
    expect(logged).not.toContain('test-key');
    expect(logged).toContain('timeout');
  });
});
