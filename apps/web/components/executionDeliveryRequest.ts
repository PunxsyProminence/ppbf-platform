// WHICH DRILL OR WORKOUT, AND ON WHICH DAYS (slice 10, GO 8248499934): the requests The Work sends, built here
// and nowhere else, so the PostgreSQL suite sends exactly what the screen sends. Only what the coach picked goes:
// no drill guessed from a protocol, no day the coach did not tap, never the recorded day (the server's own clock).

export type DeliveryLevel = 'A' | 'B' | 'C';
export interface DeliveryOption {
  kind: 'drill' | 'workout';
  lineage_id: string;
  version: number;
  /** A drill's level; a workout has none. */
  demand_level?: DeliveryLevel | null;
}
/** The fields of a record this module reads, as the executions list gives them. */
export interface DeliveryRecord {
  execution_id: string;
  athlete_id: string;
  row_version?: string;
  option?: DeliveryOption | null;
  delivered_session_days?: string[] | null;
}

/** The option as the server takes it: a level for a drill only. */
const sent = (option: DeliveryOption) => ({
  kind: option.kind,
  lineage_id: option.lineage_id,
  version: option.version,
  ...(option.kind === 'drill' ? { demand_level: option.demand_level } : {}),
});

const optionKey = (option: DeliveryOption | null | undefined) => (option
  ? `${option.kind} ${option.lineage_id} ${option.version} ${option.kind === 'drill' ? option.demand_level : ''}` : '');
export const sameOption = (a: DeliveryOption | null | undefined, b: DeliveryOption | null | undefined) => optionKey(a) === optionKey(b);
const sameDays = (a: readonly string[], b: readonly string[]) => [...a].sort().join() === [...b].sort().join();

/** `record_delivery` for work in progress: the option when it is not the stored one (another stored one is the
 * writer's to refuse, by name), the days only when one was added, after every stored day (the writer refuses a list
 * that drops one). Null when there is nothing to send. */
export function deliveryBody(record: DeliveryRecord, picked: DeliveryOption | null, addedDays: readonly string[]) {
  const option = picked && !sameOption(picked, record.option) ? sent(picked) : undefined;
  const days = addedDays.length > 0 ? [...(record.delivered_session_days ?? []), ...addedDays] : undefined;
  if (!option && !days) return null;
  return {
    action: 'record_delivery',
    execution_id: record.execution_id,
    athlete_id: record.athlete_id,
    expected_row_version: record.row_version,
    ...(option ? { option } : {}),
    ...(days ? { delivered_session_days: days } : {}),
  };
}

/** What a correction sends of the two, beside its reason: only a part the coach changed. Null clears it. */
export function correctionDeliveryFields(record: DeliveryRecord, option: DeliveryOption | null, days: readonly string[]) {
  const stored = record.delivered_session_days ?? [];
  return {
    ...(sameOption(option, record.option) ? {} : { option: option ? sent(option) : null }),
    ...(sameDays(days, stored) ? {} : { delivered_session_days: days.length > 0 ? [...days] : null }),
  };
}

const CLOSE_FIELDS = ['outcome', 'adherence', 'trained_context', 'deviations', 'deviation_reason', 'stop_change_reason', 'notes'] as const;
/** The close-out The Work sends: the form's facts, the exposure, and `setting` (the trained setting) only when changed. */
export function closeBody(executionId: string, version: string | undefined, facts: Record<(typeof CLOSE_FIELDS)[number], string>,
  actualExposure: Record<string, number>, setting: { trained_task_context_key?: string | null }) {
  return {
    action: 'close', execution_id: executionId, expected_row_version: version,
    ...Object.fromEntries(CLOSE_FIELDS.map((field) => [field, facts[field]])),
    actual_exposure: actualExposure,
    ...setting,
  };
}

/** What an answer to a save says. No answer, and any 5xx, cannot say whether it was saved (GO 8248499934, 3; Overwatch 8258238934, 1). */
export type SaveAnswer =
  | { kind: 'saved'; item?: DeliveryRecord; unchanged: boolean }
  | { kind: 'refused'; status: number; code?: string; error: string }
  | { kind: 'not_known' };

export async function readSaveAnswer(response: Response | null): Promise<SaveAnswer> {
  if (!response || response.status >= 500) return { kind: 'not_known' };
  const payload = (await response.json().catch(() => ({}))) as { item?: DeliveryRecord; unchanged?: boolean; error?: string; code?: string };
  if (response.ok) return { kind: 'saved', item: payload.item, unchanged: payload.unchanged === true };
  return { kind: 'refused', status: response.status, code: payload.code, error: payload.error || `Not saved (${response.status}).` };
}

// THE WORDS A SAVE LEAVES, the same on every screen that records a drill or workout and its days. Moved unchanged
// from The Work's page, so the live console says exactly what The Work says (Overwatch 8281217451).

/** Record's refusals that close its form (Overwatch 8258238934, 3). Each speaks only of the send it answers. */
export const CLOSES_ON: readonly string[] = ['INTERVENTION_RECORD_CHANGED', 'INTERVENTION_EXECUTION_CLOSED', 'INTERVENTION_EXECUTION_OPTION_RECORDED'];
export const UNFINISHED_PICK = 'Finish the pick first (a drill needs the level it was done at), or press Pick another.';

/** What Record asks for when the form holds nothing to send. */
export const nothingToSend = (record: { option?: DeliveryOption | null; adherence?: string | null }) => (record.option ? 'Add a day first.'
  : record.adherence === 'not_delivered' ? 'Pick a drill or workout first.' : 'Pick a drill or workout, or add a day, first.');

/** A save with no answer or a 5xx: fixed words that quote what was sent and judge nothing (Overwatch 8258238934, 2;
 * a correction's, 8258860805). */
export const notKnownWords = (sent: string, correction = false) => (correction
  ? `Not known whether this correction was saved. You sent: ${sent}. Check what the record holds before you send it again.`
  : `Not known whether this was saved. You sent: ${sent}. Check what the record holds before you add anything.`);

/** A Record refused with one of `CLOSES_ON`: why, as its words say it, and those words. */
export const refusalOf = (refused: { code?: string; error: string }) => (refused.code === 'INTERVENTION_RECORD_CHANGED'
  ? 'this record changed after you opened it' : refused.error.replace(/\.$/, ''));
export const notSavedWords = (refusal: string, sent: string) => `Not saved: ${refusal}. You sent: ${sent}. Check what it holds now before you add anything.`;
