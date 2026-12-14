/*
 * ONE ID PER RECORDING (FILMCAP-1 PR b). The page makes it once, when a
 * recording is finished or a file is chosen, and sends it with every try; the
 * server stores the footage once under it, however often it arrives.
 *
 * MAKING IT NEVER COSTS A RECORDING. crypto.randomUUID is missing on older
 * phones and outside https: then a version-4 id is built from
 * crypto.getRandomValues, and without that no id is sent, as before this
 * change. Nothing here throws. Always lower case, the one form the server
 * compares and stores.
 */
export function makeUploadId(): string | null {
  try {
    const source = typeof globalThis.crypto === 'object' ? globalThis.crypto : undefined;
    if (source && typeof source.randomUUID === 'function') return source.randomUUID().toLowerCase();
    if (source && typeof source.getRandomValues === 'function') {
      const bytes = source.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6]! & 0x0f) | 0x40;
      bytes[8] = (bytes[8]! & 0x3f) | 0x80;
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {
    // Fall through: no id, the upload goes as before.
  }
  return null;
}

/** The shape the server accepts: a lower-case UUID. */
export const UPLOAD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/*
 * A CHOSEN FILE KEEPS ITS ID (OVERWATCH, PR b point 3). Its only retry is
 * choosing it again, so the same file for the same athlete or take reuses the
 * id it was first sent with; for another athlete or take it gets a new one.
 * Held in page memory only, for as long as the page is open.
 */
export function chosenFileIds() {
  const ids = new Map<string, string | null>();
  return (file: File, belongsTo: string): string | null => {
    const key = JSON.stringify([file.name, file.size, file.lastModified, belongsTo]);
    if (!ids.has(key)) ids.set(key, makeUploadId());
    return ids.get(key) ?? null;
  };
}

/*
 * A LOST ANSWER IS "NOT KNOWN" (FILMCAP-1 PR b, GO 13). A dropped connection,
 * a timeout or a 5xx does not say the footage did not arrive. With one id per
 * recording a try again is safe: it is never stored twice. A raw browser
 * message ("Failed to fetch") is never shown.
 */
export class UploadNotKnownError extends Error {
  readonly notKnown = true;
  constructor() {
    super('No answer came back, so it is not known whether this recording arrived.');
  }
}

export function isUploadNotKnown(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { notKnown?: unknown }).notKnown === true);
}

/* A refusal: the server answered 4xx. `status` says which. */
export class UploadRefusedError extends Error {
  constructor(message: string, readonly status: number, readonly reason: string | null = null) {
    super(message);
  }
}

/*
 * Whether this answer settles a recording that was "not known". Only a 409
 * does: it comes after the lookup by id (the take is closed and no row has the
 * id, or the row with the id is not this send's). Any other refusal (signed
 * out, too many sends, too large at a proxy) comes before it and says nothing
 * about whether an earlier try arrived.
 */
export function settlesNotKnown(error: unknown): boolean {
  // A 409 that says a row has the id but is not this send's settles nothing.
  return error instanceof UploadRefusedError && error.status === 409 && error.reason !== 'not_matched';
}

// On the whole request, the body included. Long, because a large file on gym wifi is slow.
export const UPLOAD_DEADLINE_MS = 10 * 60_000;

/*
 * One upload. A 2xx is done, whatever its body: its words are returned when
 * they can be read. A 4xx is a refusal, with the server's words or `refused`.
 * Anything else throws UploadNotKnownError.
 */
export async function postUpload<T extends { error?: string }>(url: string, form: FormData, refused: string): Promise<T> {
  let response: Response;
  let payload: T;
  // AbortController and a timer, not AbortSignal.timeout, which older phones lack.
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), UPLOAD_DEADLINE_MS) : null;
  try {
    response = await fetch(url, { method: 'POST', credentials: 'include', body: form, signal: controller?.signal });
    payload = (await response.json().catch(() => ({}))) as T;
  } catch {
    throw new UploadNotKnownError();
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (response.ok) return payload;
  if (response.status >= 400 && response.status < 500) {
    const reason: unknown = (payload as { reason?: unknown }).reason;
    throw new UploadRefusedError(payload.error || refused, response.status, typeof reason === 'string' ? reason : null);
  }
  throw new UploadNotKnownError();
}
