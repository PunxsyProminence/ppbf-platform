import { apiBase } from '@/lib/apiBase';

/*
 * THE SYNC CUE'S ONE WRITE, kept out of the cut page on purpose.
 *
 * The cutter page may not mention the Film Study video routes at all
 * (src/server/pilot/teachingFootagePlayableContract.test.ts): they refuse
 * teaching footage, and a page that named them is how the labelling screen
 * once shipped unable to play anything. This write goes to a different route
 * under the same prefix, the capture-session route, which the take marks panel
 * beside it already writes to from its own module. It lives here, next to that
 * panel, so the page's ban stays a plain text check with no exception in it.
 *
 * Resolves to the stored cue in milliseconds, or null once it is cleared.
 * Throws with the route's own refusal, or a plain sentence when there is none.
 */
export async function postSyncCue(videoSessionId: string, syncCueMs: number | null): Promise<number | null> {
  const response = await fetch(`${apiBase()}/api/pilot/video/capture-session`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'set_file_marks', video_session_id: videoSessionId, sync_cue_ms: syncCueMs }),
  });
  const payload = (await response.json().catch(() => ({}))) as { file?: { syncCueMs: number | null }; error?: string };
  if (!response.ok || !payload.file) throw new Error(payload.error || 'The sync cue could not be saved.');
  return payload.file.syncCueMs;
}
