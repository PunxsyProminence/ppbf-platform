import { apiBase } from '@/lib/apiBase';

/**
 * Ends the session in this browser's cookie, and says whether it is gone
 * (lane U1, AS2-b: the gym tablet's idle sign-out WAITS for this answer).
 *
 * The session cookie is HttpOnly, so script cannot clear it: only the logout
 * route's response can. A sign-out that did not reach the server leaves the
 * session alive on the device, and /login would then send the next person
 * straight back into it. So a failed request is reported as not done, never
 * assumed done.
 *
 * 401 counts as done: the route found no session to end (it had already
 * expired or been revoked elsewhere), which is the state this was asked for.
 * keepalive lets the request finish if the page is unloading.
 */
export async function endThisSession(fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await fetcher(`${apiBase()}/api/pilot/auth/logout`, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
    });
    return response.ok || response.status === 401;
  } catch {
    return false;
  }
}

/**
 * A gateway in front of the API answers these itself, possibly after the
 * revoke ran, so they say nothing about whether the session ended.
 */
export const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * What a sign-out control says when it did not end the session (review
 * 21G-F3, SIGNOUT-1 #2572). One copy for the session bar, the search palette,
 * change-pin and /login?logout=true (SIGNOUT-2). Profile settings' "Sign out
 * of every device" (logout-all) keeps its own: its 401 rule differs
 * (Overwatch, #2582).
 * "refused": the server answered and did not end the session.
 * "unanswered": the request never got an answer of its own (no response, or a
 * gateway's 502/503/504), so the screen cannot know whether the session ended,
 * and says only that.
 */
export const SIGN_OUT_WORDS = {
  refused: 'That did not sign you out. You are still signed in here.',
  unanswered: 'Could not confirm the sign-out. Try again.',
} as const;

export type SignOutOutcome = 'done' | keyof typeof SIGN_OUT_WORDS;

/**
 * endThisSession, with the reason when it is not done. "done" is exactly
 * endThisSession's true (OK or 401); the rest only splits its false into a
 * server's refusal and no answer of its own.
 */
export async function endThisSessionWithOutcome(fetcher: typeof fetch = fetch): Promise<SignOutOutcome> {
  let unanswered = false;
  const ended = await endThisSession(async (input, init) => {
    try {
      const response = await fetcher(input, init);
      if (GATEWAY_STATUSES.has(response.status)) unanswered = true;
      return response;
    } catch (error) {
      unanswered = true;
      throw error;
    }
  });
  if (ended) return 'done';
  return unanswered ? 'unanswered' : 'refused';
}

/**
 * A full document load of /login, not a router move: nothing of the last
 * person's page stays in memory. replace, so Back does not return to it.
 */
export function leaveForLogin(): void {
  window.location.replace('/login');
}
