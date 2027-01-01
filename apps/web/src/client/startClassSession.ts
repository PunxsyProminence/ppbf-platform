// The one way a coach screen starts a session (lane U2-6a; the start existed
// twice, in Session Plans' startDelivery and the coach home's one-tap start in
// CoachFloorFocus). It POSTs /api/pilot/session-scripts/runs -- the route that
// decides everything -- and says back what the server answered, in kinds a
// screen can word. It decides nothing itself and retries nothing.
//
// THE ONE-LIVE-PER-COACH REFUSAL IS A RECOVERY, NOT AN ERROR. The route refuses
// a second live session (SESSION_RUN_ALREADY_LIVE). The honest answer is the
// session the server says is running, so this reads it -- never retrying the
// start, never pretending nothing is live. If that read fails too, the caller
// is told so ('already_live' with run null) and says the session could not be
// loaded.
//
// A LOST ANSWER IS NOT A "NO" (lane FLOOR-1, 27D-F4). The route commits the
// start before it answers, so a POST whose answer never came back, or came back
// as a server or gateway failure with no refusal code, may have started the
// session. Before saying anything, this reads the coach's own live session: if
// there is one it is the answer ('already_live', opened as a second press would
// open it); if there is none, or it cannot be read, the screen says the start
// may not have gone through ('unconfirmed') -- never that nothing started.

import { playGymSound } from '@/components/useGymSound';
import { apiBase } from '@/lib/apiBase';
import type { LiveSessionScriptRun } from '@/src/server/pilot/sessionScriptRuns';
import type { ClassPlanView } from '@/src/shared/sessionClassChoice';

export type StartClassSessionOutcome =
  /**
   * The server started it; this is the run it returned. classPlan, for a start of the class's own
   * plan: the plan as the server resolved it at the start (null: the class has none).
   */
  | { readonly kind: 'started'; readonly run: LiveSessionScriptRun; readonly classPlan?: ClassPlanView | null }
  /**
   * The coach already had a live session; run is it, or null when it could not be read. recovered:
   * found after an answer that proved nothing, so this press may be what started it (not "already").
   */
  | { readonly kind: 'already_live'; readonly run: LiveSessionScriptRun | null; readonly recovered?: true }
  /** The server refused. code is its error code, message its own words, when it sent them. */
  | { readonly kind: 'refused'; readonly code: string | null; readonly message: string | null }
  /**
   * No clear answer arrived, so the start may or may not have gone through. checked: the coach's
   * live session was read again and there is none; false: that read failed too.
   */
  | { readonly kind: 'unconfirmed'; readonly checked: boolean };

/**
 * The class's plan as the server resolved it, or null when it sent none or one of another shape:
 * a value not read is never shown as a plan (reviewer Q on #2259).
 */
function classPlanFrom(value: unknown): ClassPlanView | null {
  if (!value || typeof value !== 'object') return null;
  const plan = value as Record<string, unknown>;
  return typeof plan.script_id === 'string' && typeof plan.name === 'string'
    && typeof plan.retired === 'boolean' && typeof plan.has_blocks === 'boolean'
    ? { script_id: plan.script_id, name: plan.name, retired: plan.retired, has_blocks: plan.has_blocks }
    : null;
}

/**
 * After an answer that proves nothing: the session the coach now has live, if any. A live run is
 * opened as a second press would open it; none, or a read that fails, is 'unconfirmed'.
 */
async function afterLostAnswer(): Promise<StartClassSessionOutcome> {
  try {
    const run = await fetchOwnLiveRun();
    return run ? { kind: 'already_live', run, recovered: true } : { kind: 'unconfirmed', checked: true };
  } catch {
    return { kind: 'unconfirmed', checked: false };
  }
}

/** The coach's own live session, or null when there is none. Throws when it cannot be read. */
export async function fetchOwnLiveRun(): Promise<LiveSessionScriptRun | null> {
  const response = await fetch(`${apiBase()}/api/pilot/session-scripts/runs`, { method: 'GET', credentials: 'include' });
  if (!response.ok) throw new Error('live-run');
  const payload = (await response.json()) as { run?: LiveSessionScriptRun | null };
  return payload.run ?? null;
}

/**
 * Start a session: with a plan (scriptId) or plain (null), tied to a class
 * (classId) or open gym (null). classPlan: the class's own plan instead, which
 * the server resolves at the start (class_plan; Codex P1 on #2241). Exactly one
 * POST per call.
 */
export async function startClassSession(input: {
  readonly scriptId: string | null;
  readonly classId: string | null;
  readonly classPlan?: boolean;
}): Promise<StartClassSessionOutcome> {
  const classPlan = input.classPlan === true && Boolean(input.classId);
  let response: Response;
  try {
    response = await fetch(`${apiBase()}/api/pilot/session-scripts/runs`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(input.scriptId && !classPlan ? { script_id: input.scriptId } : {}),
        ...(input.classId ? { class_id: input.classId } : {}),
        ...(classPlan ? { class_plan: true } : {}),
      }),
    });
  } catch {
    return afterLostAnswer();
  }

  // A body that is not JSON, or JSON null (a gateway's page), reads as no fields at all.
  const payload = ((await response.json().catch(() => null)) ?? {}) as {
    run?: LiveSessionScriptRun;
    class_plan?: unknown;
    error?: string;
    message?: string;
  };

  // A yes whose run did not come back readable: the route answers 2xx only once the start committed.
  if (response.ok && !payload.run) return afterLostAnswer();

  if (response.ok && payload.run) {
    playGymSound('bell');
    return classPlan
      ? { kind: 'started', run: payload.run, classPlan: classPlanFrom(payload.class_plan) }
      : { kind: 'started', run: payload.run };
  }

  if (payload.error === 'SESSION_RUN_ALREADY_LIVE') {
    const run = await fetchOwnLiveRun().catch(() => null);
    return { kind: 'already_live', run };
  }

  // The class is already live. When the coach's own live session is the one (a second press after a
  // lost answer: the insert breaks both one-live rules, and which the database names first is not
  // pinned), it is opened as SESSION_RUN_ALREADY_LIVE would open it (FLOOR-1). Another coach's: the
  // refusal stands.
  if (payload.error === 'SESSION_CLASS_ALREADY_LIVE') {
    const own = await fetchOwnLiveRun().catch(() => null);
    if (own) return { kind: 'already_live', run: own };
  }

  // A server or gateway failure, or a refusal with no code (the route always sends one): not a "no".
  if (!response.ok && (response.status >= 500 || typeof payload.error !== 'string')) return afterLostAnswer();

  return {
    kind: 'refused',
    code: typeof payload.error === 'string' ? payload.error : null,
    message: typeof payload.message === 'string' ? payload.message : null,
  };
}

/** The words for a start whose answer was lost (lane FLOOR-1, 27D-F4): it may have gone through. */
export function unconfirmedStartWords(checked: boolean): string {
  return checked
    ? 'No clear answer came back, so the start may not have gone through. No live session was found when this screen checked again; you can start it again.'
    : 'No clear answer came back, so the start may not have gone through, and this screen could not check. '
      + 'Starting again is safe: if it did start, that session is opened, not started twice.';
}

/**
 * Session Plans' words for a start that did not open a session (the wording it
 * had before lane U2-6a, unchanged). The class refusals -- not today,
 * cancelled, not yours, another session runs it -- and a superseded plan are
 * worded by the route (session-scripts/runs/route.ts), so its text is shown.
 */
export function startRefusalWords(outcome: StartClassSessionOutcome): string {
  switch (outcome.kind) {
    case 'started':
      return '';
    case 'unconfirmed':
      return unconfirmedStartWords(outcome.checked);
    case 'already_live':
      return outcome.run
        ? ''
        : 'The server reports a session already in progress, but it could not be loaded. Reload this page to recover it.';
    case 'refused':
      if (outcome.code === 'SESSION_SCRIPT_HAS_NO_BLOCKS') {
        return 'This plan has no blocks, so there is nothing to deliver. It stays start-disabled until blocks exist.';
      }
      if (outcome.code === 'SESSION_SCRIPT_NOT_FOUND') return 'That plan could not be found, so no session was started.';
      if (outcome.code === 'SESSION_SCRIPT_SUPERSEDED') {
        return outcome.message ?? 'This plan has been replaced by a newer version, so no session was started.';
      }
      return outcome.message ?? `The server refused to start the session${outcome.code ? `: ${outcome.code}` : '.'}`;
  }
}
