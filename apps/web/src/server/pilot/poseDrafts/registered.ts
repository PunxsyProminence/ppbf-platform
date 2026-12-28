/**
 * What a pose draft may be made from (docs/current/SHADOW_POSE_LINK_DESIGN.md 5.4, lock 3; App Overwatch 8134910539, Q2 A).
 * Both lists are empty, so no draft can be made anywhere. Slice 3c fills them, by a reviewed PR.
 */

/** The SHA-256 of each synthetic test clip, as the command that made it printed it. */
export const REGISTERED_CLIPS: readonly string[] = [];

/** Each model a run file may name: all three must match one entry, so no free text of a run file is ever stored. */
export const REGISTERED_MODELS: readonly { readonly name: string; readonly sha256: string; readonly runtime: string }[] = [];
