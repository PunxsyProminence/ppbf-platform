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

/** The days of `a` beyond those of `b`, each as many times as it is not matched there. */
export function daysBeyond(a: readonly string[], b: readonly string[]) {
  const left = [...b];
  return a.filter((day) => {
    const at = left.indexOf(day);
    if (at < 0) return true;
    left.splice(at, 1);
    return false;
  });
}

/** True when the record as read holds what was sent: its option, and every day sent, as many times. */
export function holdsWhatWasSent(record: DeliveryRecord, body: NonNullable<ReturnType<typeof deliveryBody>>) {
  const optionHeld = !('option' in body) || sameOption(record.option, body.option as DeliveryOption);
  const days = 'delivered_session_days' in body ? body.delivered_session_days as string[] : null;
  return optionHeld && (days === null || sameDays(record.delivered_session_days ?? [], days));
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

/** What an answer to a save says. No answer, and any 5xx, cannot say whether it was saved (GO 8248499934, 3). */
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
