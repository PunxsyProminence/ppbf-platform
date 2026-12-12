import { fetchCoachVideoPage, readCoachVideosThrough } from './coachVideoList';

type Row = { video_session_id: string; created_at: string };

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();
const row = (n: number, minute = n): Row => ({ video_session_id: `v${String(n).padStart(3, '0')}`, created_at: at(minute) });

// The route, newest first with the id breaking ties, honouring limit and cursor.
function serve(rows: Row[], { failWith }: { failWith?: number } = {}) {
  const sorted = [...rows].sort((a, b) =>
    a.created_at === b.created_at ? (a.video_session_id < b.video_session_id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1);
  return jest.fn(async (input: string) => {
    if (failWith) return { ok: false, status: failWith, json: async () => ({}) };
    const url = new URL(input, 'http://localhost');
    const limit = Number(url.searchParams.get('limit') ?? 50);
    const beforeAt = url.searchParams.get('before_at');
    const beforeId = url.searchParams.get('before_id');
    const older = sorted.filter((r) => beforeAt === null || r.created_at < beforeAt || (r.created_at === beforeAt && r.video_session_id < (beforeId as string)));
    return { ok: true, status: 200, json: async () => ({ items: older.slice(0, limit), has_more: older.length > limit }) };
  });
}

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

describe('fetchCoachVideoPage', () => {
  test('COACHREACH-1: asks the coach list for the page before a cursor and reports has_more', async () => {
    const fetchMock = serve(Array.from({ length: 60 }, (_, i) => row(i)));
    global.fetch = fetchMock as unknown as typeof fetch;

    const first = await fetchCoachVideoPage<Row>();
    expect(first?.items).toHaveLength(50);
    expect(first?.more).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/pilot/video/list');

    const older = await fetchCoachVideoPage<Row>({ before: first!.items[49] });
    expect(older?.items).toHaveLength(10);
    expect(older?.more).toBe(false);
    const url = new URL(fetchMock.mock.calls[1][0] as string, 'http://localhost');
    expect(url.searchParams.get('before_at')).toBe(first!.items[49].created_at);
    expect(url.searchParams.get('before_id')).toBe(first!.items[49].video_session_id);
  });

  test('a refused read is null, not an empty list', async () => {
    global.fetch = serve([], { failWith: 500 }) as unknown as typeof fetch;
    expect(await fetchCoachVideoPage<Row>()).toBeNull();
  });
});

describe('readCoachVideosThrough', () => {
  test('with nothing held it is one first page', async () => {
    const fetchMock = serve(Array.from({ length: 60 }, (_, i) => row(i)));
    global.fetch = fetchMock as unknown as typeof fetch;

    const page = await readCoachVideosThrough<Row>([]);
    expect(page?.items).toHaveLength(50);
    expect(page?.more).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('COACHREACH-1: a re-read keeps every older row the coach paged back to, and shows a new clip on top', async () => {
    const rows = Array.from({ length: 400 }, (_, i) => row(i));
    // The coach had paged back to the 230th newest clip.
    const held = [...rows].reverse().slice(0, 230);

    rows.push(row(999, 999)); // uploaded since
    global.fetch = serve(rows) as unknown as typeof fetch;
    const page = await readCoachVideosThrough<Row>(held);

    expect(page?.items[0].video_session_id).toBe('v999');
    const ids = page!.items.map((r) => r.video_session_id);
    for (const r of held) expect(ids).toContain(r.video_session_id);
    // And no further: exactly the held rows plus the new one, older ones still offered.
    expect(page?.items).toHaveLength(231);
    expect(page?.more).toBe(true);
  });

  test('COACHREACH-1: a re-read never grows the list by itself (an upload adds one, not another page)', async () => {
    const rows = Array.from({ length: 120 }, (_, i) => row(i));
    const held = [...rows].reverse().slice(0, 50); // the first page, nothing paged back
    rows.push(row(999, 999));
    global.fetch = serve(rows) as unknown as typeof fetch;

    const page = await readCoachVideosThrough<Row>(held);

    expect(page?.items).toHaveLength(51);
    expect(page?.items[50].video_session_id).toBe(held[49].video_session_id);
    expect(page?.more).toBe(true);
  });

  test('a re-read stops exactly at the held row when it shares a timestamp with the next one', async () => {
    // v010 and v011 share a time; the list orders them v011, v010 (id descending).
    const rows = [...Array.from({ length: 10 }, (_, i) => row(i + 20)), row(10, 5), row(11, 5), row(1, 1)];
    global.fetch = serve(rows) as unknown as typeof fetch;
    const held = [...rows.slice(0, 10)].reverse().concat([row(11, 5)]); // paged back to v011

    const page = await readCoachVideosThrough<Row>(held);

    expect(page?.items.map((r) => r.video_session_id).slice(-2)).toEqual(['v020', 'v011']);
    expect(page?.more).toBe(true);
  });

  test('a refused page during a re-read is null, so the page keeps what it shows', async () => {
    global.fetch = serve([], { failWith: 503 }) as unknown as typeof fetch;
    expect(await readCoachVideosThrough<Row>([row(1)])).toBeNull();
  });
});
