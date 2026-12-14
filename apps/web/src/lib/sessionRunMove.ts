/**
 * A step move of a live session, as the coach's screens send it (WEEKONE-1 PR c). The one sender:
 * the class screen uses it, and the chalkboard's moves will too, so every move says the step it
 * was tapped from in the same way.
 *
 * from_block_id is the step on the screen at the tap, kept moves included (the step the last kept
 * move asked for), never the run as last read: three Nexts kept with no wifi carry 2, 3 and 4. The
 * server moves the class only if it is still on that step, so a late tap never moves a class back
 * after another device moved it on. null means "no step yet".
 */
export function advanceBody(toBlockId: string, fromBlockId: string | null): Record<string, unknown> {
  return { action: 'advance', to_block_id: toBlockId, from_block_id: fromBlockId };
}

/** The refusal of a step move whose from-step the class has left; its answer names the step it is on. */
export const RUN_MOVED_ELSEWHERE = 'SESSION_RUN_MOVED_ELSEWHERE';
