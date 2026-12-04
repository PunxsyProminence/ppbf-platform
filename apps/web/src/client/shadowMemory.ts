/**
 * MEM-1: what SHADOW remembers about the signed-in person, and their Forget
 * and Replace (GET and POST /api/pilot/shadow/memory).
 *
 * Neither call names an account: the server reads the session and touches
 * only that person's own memory (shadowConversations.ts). A failed read is an
 * error, never an empty list -- "SHADOW remembers nothing" is a claim the
 * screen may make only on an answer that says so.
 */

export type RememberedFactSupport = 'single observation' | 'repeated' | 'consistent';

export interface RememberedFactView {
  key: string;
  value: string | null;
  support: RememberedFactSupport;
  firstObservedAt: string | null;
  updatedAt: string | null;
}

export type ShadowMemoryFetch = (input: string, init?: RequestInit) => Promise<Response>;

export class ShadowMemoryRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The server's own `error` text, for refusalWords; never shown raw. */
    readonly serverError?: string,
  ) {
    super(message);
    this.name = 'ShadowMemoryRequestError';
  }
}

const SUPPORTS: readonly RememberedFactSupport[] = ['single observation', 'repeated', 'consistent'];

function memoryUrl(apiBaseUrl: string): string {
  return `${apiBaseUrl.replace(/\/+$/, '')}/api/pilot/shadow/memory`;
}

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  const payload: unknown = await response.json().catch(() => null);
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : null;
}

function toFact(entry: unknown): RememberedFactView | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const fact = entry as Record<string, unknown>;
  if (typeof fact.key !== 'string' || !fact.key.trim()) return null;
  return {
    key: fact.key,
    value: typeof fact.value === 'string' ? fact.value : null,
    // An unknown word reads as the weakest support, never a stronger one.
    support: SUPPORTS.includes(fact.support as RememberedFactSupport)
      ? fact.support as RememberedFactSupport
      : 'single observation',
    firstObservedAt: typeof fact.firstObservedAt === 'string' ? fact.firstObservedAt : null,
    updatedAt: typeof fact.updatedAt === 'string' ? fact.updatedAt : null,
  };
}

const READ_FAILED = 'SHADOW could not read what it remembers.';
const WRITE_FAILED = 'SHADOW could not change what it remembers.';

export async function fetchOwnRememberedFacts(
  apiBaseUrl: string,
  signal?: AbortSignal,
  fetchImpl: ShadowMemoryFetch = fetch,
): Promise<RememberedFactView[]> {
  const response = await fetchImpl(memoryUrl(apiBaseUrl), { method: 'GET', credentials: 'include', signal });
  const payload = await readJson(response);
  if (!response.ok || payload === null || payload.success !== true || !Array.isArray(payload.facts)) {
    throw new ShadowMemoryRequestError(response.ok ? 502 : response.status, READ_FAILED);
  }
  return payload.facts.map(toFact).filter((fact): fact is RememberedFactView => fact !== null);
}

export async function correctRememberedFact(
  apiBaseUrl: string,
  input: { factKey: string; action: 'forget' } | { factKey: string; action: 'replace'; correctedValue: string },
  fetchImpl: ShadowMemoryFetch = fetch,
): Promise<{ factRemoved: boolean; message: string }> {
  const response = await fetchImpl(memoryUrl(apiBaseUrl), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const payload = await readJson(response);
  if (!response.ok || payload === null || payload.success !== true || typeof payload.message !== 'string') {
    const serverError = typeof payload?.error === 'string' ? payload.error : undefined;
    throw new ShadowMemoryRequestError(response.ok ? 502 : response.status, WRITE_FAILED, serverError);
  }
  return { factRemoved: payload.factRemoved === true, message: payload.message };
}

function spoken(raw: string): string {
  return raw.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
}

function sentence(text: string): string {
  const trimmed = text.trim().replace(/\.$/, '');
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}.`;
}

const TOPIC_PREFIX = 'engaged_topic_';

/**
 * A stored fact in words. The learning loop writes three kinds of key
 * (shadowLearningLoop.ts factsFromSignal); each says what the person did,
 * never what they have. Any other key is said as its own words. PROPOSED
 * wording; Jason and Overwatch may change it (OD-2026-10-02-004).
 */
export function rememberedFactWords(fact: Pick<RememberedFactView, 'key' | 'value'>): string {
  if (fact.key.startsWith(TOPIC_PREFIX) && fact.key.length > TOPIC_PREFIX.length) {
    return `You engaged with answers about ${spoken(fact.key.slice(TOPIC_PREFIX.length))}.`;
  }
  if (fact.key === 'prefers_deep_analysis') return 'You liked a deeper Heavy Bag answer.';
  if (fact.key === 'asks_follow_up_questions') return 'You ask follow-up questions.';
  const name = spoken(fact.key);
  const value = fact.value?.trim();
  return value && value !== 'true' ? sentence(`${name}: ${value}`) : sentence(name);
}

/** How often it was seen, from the support word (shadowPersonalizationGate.ts). PROPOSED. */
export function rememberedFactSupportWords(support: RememberedFactSupport): string {
  if (support === 'consistent') return 'Seen many times';
  if (support === 'repeated') return 'Seen a few times';
  return 'Seen once';
}
