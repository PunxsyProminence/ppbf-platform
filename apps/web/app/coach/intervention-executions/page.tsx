'use client';

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import BackHome from '@/components/BackHome';
import { formatGymDateShort, formatGymDateTimeShort } from '@/src/lib/gymTime';
import ClusterNav from '@/components/ClusterNav';
import InterventionStartFields, { gymDateTimeBox, SettingField, settingLabel, startAfter, type InterventionStart } from '@/components/InterventionStartFields';
import KioskSurface from '@/components/KioskSurface';
import { AthleteNameLink } from '@/components/AthleteRecordLinks';
import { THE_WORK_PAGE } from '@/components/athleteRecordPages';
import { takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { useRoomLook } from '@/components/look/roomLook';
import { DaysField, OptionPicker, optionLine, sessionsLine, UNFINISHED, Unread, useDeliveryLibrary } from '@/components/ExecutionDelivery';
import { closeBody, correctionDeliveryFields, daysBeyond, deliveryBody, holdsWhatWasSent, readSaveAnswer, sameOption, type DeliveryOption } from '@/components/executionDeliveryRequest';
import { formatCalendarDay } from '@/lib/calendarDay';

import s from './CarbonSlips.module.css';

// Intervention executions (module 026 slice 2): what was ACTUALLY
// delivered against a protocol. The planned column is a snapshot from the
// protocol at start time and nothing on this page can edit it -- actual
// facts are recorded beside it, and the gap between the two is displayed,
// never smoothed. Adherence is an explicit state; there is no percentage
// slider and no difficulty score anywhere here.

interface ExecutionRow {
  execution_id: string;
  lineage_id: string;
  version: number;
  athlete_id: string;
  athlete_name: string | null;
  protocol_id: string;
  protocol_version: number;
  protocol_title: string | null;
  status: 'in_progress' | 'completed' | 'stopped' | 'superseded';
  session_run_id: string | null;
  planned_exposure: Record<string, number>;
  planned_task_context: string;
  actual_exposure: Record<string, number>;
  trained_context: string;
  adherence: string;
  deviations: string;
  stop_change_reason: string;
  notes: string;
  correction_reason: string;
  created_at: string;
  /** The record's version as the server read it; handed back with a save. */
  row_version?: string;
  /** The setting it was trained in, when it started and the decision behind it: null, or left out by an older answer, when not said. */
  trained_task_context_key?: string | null;
  actual_start?: string | null;
  decision_id?: string | null;
  /** The drill or workout it was and its session days (slice 9): null, or left out by an older answer, when none. */
  option?: DeliveryOption | null;
  option_recorded_on?: string | null;
  delivered_session_days?: string[] | null;
}

interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

interface ProtocolOption {
  protocol_id: string;
  title: string;
  version: number;
  athlete_id: string | null;
  status: string;
}

const EXPOSURE_DIMENSIONS: Array<{ key: string; label: string }> = [
  { key: 'sessions', label: 'Sessions' },
  { key: 'rounds', label: 'Rounds' },
  { key: 'minutes', label: 'Minutes' },
  { key: 'repetitions', label: 'Repetitions' },
  { key: 'live_opportunities', label: 'Live opportunities' },
  { key: 'constrained_opportunities', label: 'Constrained opportunities' },
  { key: 'cue_exposures', label: 'Cue exposures' },
  { key: 'task_exposures', label: 'Task exposures' },
];

const ADHERENCE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'unknown', label: 'Unknown (honest default)' },
  { value: 'delivered_as_planned', label: 'Delivered as planned' },
  { value: 'delivered_with_deviations', label: 'Delivered with deviations' },
  { value: 'under_delivered', label: 'Under-delivered' },
  { value: 'not_delivered', label: 'Not delivered' },
];

const CONTEXT_OPTIONS = ['unknown', 'controlled', 'constrained_live', 'live'];

// Shown when a write went through and only the reload after it failed: the
// work is saved, and saying "Failed" would invite doing it twice.
const NOT_REFRESHED = 'The list could not be refreshed. Use Retry to read it again.';
// A repeat close of a run that is already closed: said as what it is.
const ALREADY_CLOSED = 'This run is already closed, so this close-out was not saved again. What you typed is still below.';
// A start the server answered as one it already had (its first answer was lost).
const START_REPLAYED = 'This start was already recorded by your earlier try, so no new run was made. The run below is that one.';
// A close refused as out of date whose re-read also failed: NOT saved.
const CLOSE_NOT_SAVED = 'This close was not saved: the run changed, and the screen could not refresh. Use Retry, then check the run.';
// A drill-or-days save with no answer, or a 5xx, whose re-read also failed (GO 8248499934, 3): it may have landed.
const DELIVERY_UNREAD = 'Not known whether this was saved: the record could not be read just after. Use Retry, then check its drill or workout and days.';
// A drill-or-days save refused because the record moved on, whose re-read also failed: NOT saved.
const DELIVERY_NOT_SAVED = 'This was not saved: the record changed, and the screen could not refresh. Use Retry, then check the record.';
// A correction with no answer, or a 5xx, whose re-read also failed (GO 8248499934, 3): it may have landed.
const CORRECTION_UNREAD = 'Not known whether this correction was saved: the record could not be read just after. Use Retry, then check the record.';
// A save refused because the record moved on, after one whose answer was lost, and whose re-read also failed.
const EARLIER_UNREAD = 'Not known whether your earlier save was saved, and this one was not: the record changed, and could not be read just after. Use Retry, then check the record.';
// Said as failures, so they stand in the form, but the record holds the coach's save: titled Saved.
const HELD = ['The record now holds what you sent', 'Your earlier save is in the record'];
const UNFINISHED_PICK = 'Finish the pick first (a drill needs the level it was done at), or press Pick another.';
// The messages a save that is not settled leaves, kept until Retry settles it.
const UNSETTLED = [DELIVERY_UNREAD, DELIVERY_NOT_SAVED, CORRECTION_UNREAD, EARLIER_UNREAD];
// A save sent, as settle reads it, with the form opening that sent it and what it said it sent.
type Send = { opening: number; sent: string } & ({ kind: 'correct'; row: ExecutionRow; refused: boolean; on?: string }
  | { kind: 'deliver'; row: ExecutionRow; body: NonNullable<ReturnType<typeof deliveryBody>>; refused: { code?: string; error: string } | null });
// The refusals after which the record is read again, so the form shows what it holds now.
const REREAD_ON = ['INTERVENTION_RECORD_CHANGED', 'INTERVENTION_EXECUTION_CLOSED', 'INTERVENTION_EXECUTION_OPTION_RECORDED'];

// A start refused because its key already started a run with other answers: that run is in the list.
const START_ANSWERS_CHANGED = 'Your earlier try was already recorded, with the answers it had then. It is in the list below: '
  + 'use Correct record there to put the setting or the start time right. Its decision cannot be added or changed. '
  + 'To record another run, press Start execution again.';

// The button says "Start execution", so the start opens on Now; the coach can say otherwise.
const EMPTY_START: InterventionStart = { setting: '', when: 'now', earlier: '', decisionId: '' };

const EMPTY_FACTS = {
  outcome: 'completed', adherence: 'unknown', trained_context: 'unknown',
  deviations: '', deviation_reason: '', stop_change_reason: '', notes: '', setting: '', started: '',
  /** The recorded start as this form opened on it: what `started` is compared with. */
  recordedStart: '',
};

function exposureText(exposure: Record<string, number>): string {
  const entries = Object.entries(exposure);
  if (entries.length === 0) return 'none recorded';
  return entries.map(([dimension, amount]) => `${dimension.replaceAll('_', ' ')}: ${amount}`).join(' · ');
}

/** The slips in the new look, beside the book they are written in. */
function Pile({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <div className={s.pile}>{children}</div> : <>{children}</>;
}

export default function InterventionExecutionsPage() {
  // THE DUPLICATE BOOK (CarbonSlips.module.css) or the page from before it: one drawing, dressed twice.
  const slips = useRoomLook('cornerWork') === 'new';
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  const [protocols, setProtocols] = useState<ProtocolOption[]>([]);
  const [executions, setExecutions] = useState<ExecutionRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // What is on its way: 'start', 'close' or 'correct'.
  const [sending, setSending] = useState<string | null>(null);
  const busy = sending !== null;
  const [notice, setNotice] = useState<string | null>(null);
  // Where the new look says each: under a start or on a run's form, by a key for each; null is over the page, and there
  // it says whose it was.
  const [failedAt, setFailedAt] = useState<string | null>(null);
  const [failedAbout, setFailedAbout] = useState('');
  const [noticeAt, setNoticeAt] = useState<string | null>(null);
  const [noticeAbout, setNoticeAbout] = useState('');
  const [said, setSaid] = useState(0);
  // Which was said last, so a notice said after a "not known" kept about another record is shown beside it.
  const sayRef = useRef(0);
  const [lastSaid, setLastSaid] = useState({ failure: 0, notice: 0 });
  const failureRef = useRef<HTMLDivElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const fail = useCallback((words: string, at: string | null = null, about = '') => {
    setErrorMessage(words);
    setFailedAt(at);
    setFailedAbout(about);
    setSaid((count) => count + 1);
    const order = ++sayRef.current;
    setLastSaid((last) => ({ ...last, failure: order }));
  }, []);
  const tell = (words: string, at: string | null = null, about = '') => {
    setNotice(words);
    setNoticeAt(at);
    setNoticeAbout(about);
    setSaid((count) => count + 1);
    const order = ++sayRef.current;
    setLastSaid((last) => ({ ...last, notice: order }));
  };
  // Brings it into sight, clear of the bars. In an effect, so it is on the page before it is looked for.
  useEffect(() => {
    if (!slips || said === 0) return;
    for (const words of [failureRef, noticeRef]) words.current?.scrollIntoView?.({ block: 'nearest' });
  }, [slips, said]);
  const [athleteId, setAthleteId] = useState('');
  const [protocolId, setProtocolId] = useState('');
  const [start, setStart] = useState(EMPTY_START);
  // The start's request key (25B-F3): made at the first click and kept until
  // the start is confirmed, so a retry after a lost answer is the same
  // request, which the server answers with the run it already started.
  const startKeysRef = useRef<Map<string, string>>(new Map());
  const [closing, setClosing] = useState<string | null>(null);
  const [closeForm, setCloseForm] = useState(EMPTY_FACTS);
  const [closeExposure, setCloseExposure] = useState<Record<string, string>>({});
  // A correction re-states the actual facts, so it borrows the close-out
  // fields and adds the one thing only a correction needs: why. Either way
  // the fields open holding what the record says now -- both acts send every
  // field they show but the setting and the start (sent only when changed),
  // and a blank one would overwrite what was recorded.
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [correctionReason, setCorrectionReason] = useState('');
  // Which drill or workout and which days (slice 10). The form for work in progress adds to the record as the form
  // opened on it (`deliverBase`), never a later read; the correction form starts from the record. `optionPick` is
  // undefined until a pick is made (and in a correction:
  // keep the recorded one), UNFINISHED while a drill's level is not, null for "No drill or workout".
  const [delivering, setDelivering] = useState<string | null>(null);
  const [deliverBase, setDeliverBase] = useState<ExecutionRow | null>(null);
  const [optionPick, setOptionPick] = useState<DeliveryOption | typeof UNFINISHED | null | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  // Work in progress: the days added. A correction: the whole list.
  const [days, setDays] = useState<string[]>([]);
  const deliverSendingRef = useRef(false);
  const correctSendingRef = useRef(false);
  // Each opening of a form is its own, with the last save it sent whose answer was lost; a settle whose read failed,
  // which Retry runs again; and for each record and kind, a save whose answer was lost and not read since (never one
  // refused). A form always sends on the version it opened on, so an answer about one opening never moves another,
  // and the writer refuses any send not built on the record as that form shows it.
  const formRef = useRef<{ opening: number; unknown: Send | null }>({ opening: 0, unknown: null });
  const unreadRef = useRef<Send | null>(null);
  const lostRef = useRef<Map<string, Send>>(new Map());
  // What was said into a form, and what it says once that form is shut or gone from the list: never that form's
  // Record. A form's own check (null) goes with it.
  const shutRef = useRef<{ id: string; words: string; shut: string | null } | null>(null);
  const retryingRef = useRef(false);
  const unbind = () => {
    const bound = shutRef.current;
    shutRef.current = null;
    if (bound) setErrorMessage((current) => (current === bound.words ? bound.shut : current));
  };
  // The record a "not known" said now is about: a later action on another record does not clear it.
  const aboutRef = useRef<string | null>(null);
  /** Clears what was said, but not a "not known" about another record (its own settle says what became of it), nor
   * what was said into the form still open (a form is unbound as it shuts). */
  const clearSaid = (id?: string) => setErrorMessage((current) => (current && ((aboutRef.current !== id
    && (UNSETTLED.includes(current) || current.startsWith('Not known'))) || current === shutRef.current?.words) ? current : null));
  const slotRef = useRef<HTMLButtonElement>(null);
  const library = useDeliveryLibrary(executions.flatMap((row) => (row.option ? [`${row.option.kind} ${row.option.lineage_id}`] : [])));

  // The athlete a link handed to this page (lane AS-11, CF-15; Passbook's
  // line): undefined until it is taken, once, on the first mount; then the id
  // until the roster answers, then null.
  const arrivalAthleteRef = useRef<string | null | undefined>(undefined);
  // Whose executions the list on screen holds: '' for every athlete, or the
  // one athlete a link opened the page on (AS-11 Q2b = A; the filter is the
  // route's own, and the route checks the reader may read that athlete). A
  // read sets the rows and whose they are together, and only the newest read
  // may, so a list is never shown under the wrong scope. A read a newer one
  // has replaced says nothing at all, not even that it failed, and answers
  // false. A read after a write asks for the scope already on screen.
  const listAthleteRef = useRef('');
  const listRequestRef = useRef(0);
  const lastRowsRef = useRef<ExecutionRow[]>([]);
  const [listAthlete, setListAthlete] = useState('');

  // A read with no athlete named keeps the newest read's: it never undoes "Show every athlete" on its way.
  const wantedAthleteRef = useRef('');
  const reload = useCallback(async (signal?: AbortSignal, forAthlete: string = wantedAthleteRef.current) => {
    wantedAthleteRef.current = forAthlete;
    const request = ++listRequestRef.current;
    // A newest read that fails leaves the list as shown, and so the scope a later read keeps.
    const failed = (error: unknown): never => {
      if (listRequestRef.current === request) wantedAthleteRef.current = listAthleteRef.current;
      throw error;
    };
    const filter = forAthlete ? `?athlete_id=${encodeURIComponent(forAthlete)}` : '';
    const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-executions${filter}`, {
      credentials: 'include',
      signal,
    }).catch(failed);
    if (listRequestRef.current !== request) return false;
    if (!response.ok) failed(new Error('Unable to load executions.'));
    const payload = (await response.json().catch(failed)) as { items?: ExecutionRow[] };
    if (listRequestRef.current !== request) return false;
    lastRowsRef.current = payload.items ?? [];
    setExecutions(payload.items ?? []);
    const bound = shutRef.current;
    if (bound && !lastRowsRef.current.some((one) => one.execution_id === bound.id)) {
      shutRef.current = null;
      setErrorMessage((current) => (current === bound.words ? bound.shut : current));
    }
    listAthleteRef.current = forAthlete;
    setListAthlete(forAthlete);
    return true;
  }, []);

  const showEveryAthlete = () => {
    void reload(undefined, '')
      .then((applied) => {
        if (applied) clearSaid();
      })
      .catch(() => fail('Unable to load executions.'));
  };

  useEffect(() => {
    if (arrivalAthleteRef.current === undefined) arrivalAthleteRef.current = takeArrivalAthlete(THE_WORK_PAGE);
    const controller = new AbortController();
    void (async () => {
      try {
        const [, athleteResponse, protocolResponse] = await Promise.all([
          reload(controller.signal),
          fetch(`${apiBase()}/api/pilot/athletes/list`, { credentials: 'include', signal: controller.signal }),
          fetch(`${apiBase()}/api/pilot/coach/intervention-protocols`, { credentials: 'include', signal: controller.signal }),
        ]);
        if (controller.signal.aborted) return;
        let narrowTo = '';
        if (athleteResponse.ok) {
          const payload = (await athleteResponse.json()) as { items?: AthleteOption[] };
          if (!controller.signal.aborted) {
            const items = payload.items ?? [];
            setAthletes(items);
            // Only an athlete this roster, which the server answers, lists:
            // the start form opens on them, and the list is read again for
            // them alone.
            const arriving = arrivalAthleteRef.current;
            arrivalAthleteRef.current = null;
            if (arriving && items.some((athlete) => athlete.athlete_id === arriving)) {
              setAthleteId(arriving);
              narrowTo = arriving;
            }
          }
        }
        if (protocolResponse.ok) {
          const payload = (await protocolResponse.json()) as { items?: ProtocolOption[] };
          if (!controller.signal.aborted) {
            setProtocols((payload.items ?? []).filter((p) => p.status === 'active'));
          }
        }
        // After the protocols, so a failed read leaves the start form whole.
        // If this read fails, the list stays every athlete's, with the error.
        if (narrowTo) await reload(controller.signal, narrowTo);
        setLoaded(true);
      } catch {
        if (controller.signal.aborted) return;
        fail('Unable to load executions.');
        setLoaded(true);
      }
    })();
    return () => controller.abort();
  }, [fail, reload]);

  // Only the chosen athlete's protocols and the org-general ones (25B-F2).
  const pickableProtocols = protocols.filter((p) => p.athlete_id === null || p.athlete_id === athleteId);

  /** Whose start the form holds. What was said about one is said over the page once it holds another. */
  const startOf = `start ${athleteId} ${protocolId}`;
  const startIsAnother = () => setFailedAt((at) => (at?.startsWith('start') ? null : at));

  const chooseAthlete = (next: string) => {
    startIsAnother();
    setNotice(null);
    setAthleteId(next);
    // A decision is one athlete's.
    setStart((current) => ({ ...current, decisionId: '' }));
    const stillFits = protocols.some((p) => p.protocol_id === protocolId
      && (p.athlete_id === null || p.athlete_id === next));
    if (!stillFits) setProtocolId('');
  };

  const handleStart = async () => {
    const wanted = protocols.find((p) => p.protocol_id === protocolId);
    const about = [athletes.find((athlete) => athlete.athlete_id === athleteId)?.full_name, wanted && `${wanted.title} (v${wanted.version})`]
      .filter(Boolean).join(' · ');
    if (!athleteId || !protocolId) {
      fail('Pick an athlete and a protocol first.', startOf, about);
      return;
    }
    if (start.when === 'earlier' && !start.earlier) {
      fail('Say when it started, or pick another answer for when.', startOf, about);
      return;
    }
    setNotice(null);
    setSending('start');
    // One key per athlete-and-protocol pair, so switching away and back
    // before the start is confirmed keeps the same request.
    const pair = `${athleteId}|${protocolId}`;
    const heldKey = startKeysRef.current.get(pair) ?? crypto.randomUUID();
    startKeysRef.current.set(pair, heldKey);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-executions`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          athlete_id: athleteId,
          protocol_id: protocolId,
          request_key: heldKey,
          ...(start.setting ? { trained_task_context_key: start.setting } : {}),
          ...(start.decisionId ? { decision_id: start.decisionId } : {}),
          // "Now" is this press, a retry's included, taken off the server's clock, never the tablet's.
          ...(start.when === 'now' ? { started_ms_ago: 0 } : {}),
          ...(start.when === 'earlier' ? { actual_start: start.earlier } : {}),
        }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
        if (err.code === 'INTERVENTION_EXECUTION_REQUEST_KEY_REUSED') {
          // The earlier try did land, before these answers were changed. Its key is spent; a second
          // run is not made for the coach, who may only have meant to change the first.
          startKeysRef.current.delete(pair);
          const read = await reload(undefined, listAthleteRef.current === athleteId ? athleteId : '').then(() => true, () => false);
          if (read) clearSaid();
          else fail(NOT_REFRESHED);
          tell(START_ANSWERS_CHANGED);
          return;
        }
        throw new Error(err.error || `Start failed (${response.status})`);
      }
      // The start is confirmed: the key is spent.
      startKeysRef.current.delete(pair);
      // The next start is answered afresh, so no answer is carried onto other work unseen. Answers
      // given while this one was on its way are for the next start, and stay.
      setStart((current) => startAfter(start, current, EMPTY_START));
      const started = (await response.json().catch(() => ({}))) as { replayed?: boolean; item?: ExecutionRow };
      // Work started for someone other than the athlete the list is narrowed
      // to would not be in that list: the coach would see nothing new and
      // might start it twice. So that start reads every athlete's list.
      clearSaid();
      if (started.replayed === true) {
        // The earlier try may have said another start than this one did, so the notice says which is recorded.
        const recorded = formatGymDateTimeShort(started.item?.actual_start);
        tell(`${START_REPLAYED} ${recorded ? `Its recorded start is ${recorded}.` : 'It has no recorded start.'} If that is wrong, use Correct record.`);
      }
      await reload(undefined, listAthleteRef.current === athleteId ? athleteId : '')
        .catch(() => fail(NOT_REFRESHED));
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Unable to start the execution.', startOf, about);
    } finally {
      setSending(null);
    }
  };

  // Closing the form needs no reset: every way of opening it loads the record.
  const closeFactsForm = () => {
    formRef.current = { opening: formRef.current.opening + 1, unknown: null };
    unbind();
    setNotice(null);
    setClosing(null);
    setCorrecting(null);
    setDelivering(null);
  };

  const loadFacts = (row: ExecutionRow) => {
    setCorrectionReason('');
    setOptionPick(undefined);
    setPicking(false);
    setDays(row.delivered_session_days ?? []);
    setCloseForm({
      ...EMPTY_FACTS,
      outcome: row.status === 'stopped' ? 'stopped' : 'completed',
      adherence: row.adherence,
      trained_context: row.trained_context,
      deviations: row.deviations,
      stop_change_reason: row.stop_change_reason,
      notes: row.notes,
      setting: row.trained_task_context_key ?? '',
      started: gymDateTimeBox(row.actual_start),
      recordedStart: gymDateTimeBox(row.actual_start),
    });
    setCloseExposure(Object.fromEntries(
      Object.entries(row.actual_exposure).map(([dimension, amount]) => [dimension, String(amount)]),
    ));
  };

  // The version of the record the open form was filled from. It goes back
  // with the save, so a record someone else has closed or added to since is
  // refused instead of being overwritten by what this form still holds.
  const [factsVersion, setFactsVersion] = useState<string | undefined>(undefined);

  /** A form opens with nothing on it that was said about the one before: that is said over the page. */
  const openFresh = () => {
    formRef.current = { opening: formRef.current.opening + 1, unknown: null };
    unbind();
    setFailedAt((at) => (at?.startsWith('start') ? at : null));
    setNoticeAt(null);
  };
  /** The form that is open, and whose it is. */
  const open = closing ? `close ${closing}` : correcting ? `correct ${correcting}` : delivering ? `deliver ${delivering}` : null;
  const whose = (row: ExecutionRow) => `${row.protocol_title ?? row.protocol_id} (v${row.protocol_version}) · ${row.athlete_name ?? row.athlete_id}`;

  const startClosing = (row: ExecutionRow) => {
    openFresh();
    setCorrecting(null);
    setDelivering(null);
    setClosing(row.execution_id);
    setFactsVersion(row.row_version);
    loadFacts(row);
  };

  const startCorrecting = (row: ExecutionRow) => {
    openFresh();
    setClosing(null);
    setDelivering(null);
    setCorrecting(row.execution_id);
    setFactsVersion(row.row_version);
    loadFacts(row);
    library.refresh();
  };

  const startDelivering = (row: ExecutionRow) => {
    openFresh();
    setClosing(null);
    setCorrecting(null);
    setDelivering(row.execution_id);
    setDeliverBase(row);
    setOptionPick(undefined);
    setPicking(!row.option);
    setDays([]);
    library.refresh();
  };

  // The record as read now; null when it is no longer listed, undefined when it could not be read. A read overtaken
  // by a newer one is asked again, in the newest read's scope.
  const readAgain = async (id: string) => {
    for (let tries = 0; tries < 3; tries += 1) {
      const asking = listRequestRef.current + 1;
      const applied = await reload().catch(() => (listRequestRef.current === asking ? undefined : false));
      if (applied === undefined) return undefined;
      if (applied) return lastRowsRef.current.find((one) => one.execution_id === id) ?? null;
    }
    return undefined;
  };

  // A save whose answer was lost (or a 5xx), or refused because the record moved on: read the record again and say
  // what it holds now (GO 8248499934, 3-4). "Holds what you sent" needs an exact match with a save of the same
  // opening whose answer was lost, never a refusal alone. A form no longer open is not touched: that is said over
  // the page, with where to go.
  // `edited` says what the form changed since the send, when Retry finds it changed.
  const settle = async (s: Send, edited: string | null = null) => {
    const id = s.row.execution_id;
    const fresh = await readAgain(id);
    const ours = formRef.current.opening === s.opening;
    const here = ours ? `${s.kind} ${id}` : null;
    const say = (words: string | ((mine: boolean) => string)) => {
      aboutRef.current = id;
      const now = typeof words === 'string' ? words : words(ours);
      shutRef.current = typeof words === 'string' ? null : { id, words: now, shut: words(false) };
      fail(now, here, whose(s.row));
    };
    const done = (words: string) => {
      if (ours) closeFactsForm();
      clearSaid(id);
      tell(words, null, whose(s.row));
    };
    // Only for what is said: a save of this opening whose answer was lost, or one whose read failed before the form
    // was opened again. Neither ever moves a form or takes anything out of one.
    // A refused send is never one that may have landed: only the lost save before it, if any, as remembered now.
    const key = `${s.kind} ${id}`;
    const earlier = (ours ? formRef.current.unknown : null) ?? lostRef.current.get(key) ?? null;
    const unknown = s.refused ? earlier : s;
    // A correction read under its id at another version than it was sent on can never land: it was not saved.
    if (ours && !s.refused && !(s.kind === 'correct' && fresh && fresh.row_version !== s.on)) formRef.current.unknown = s;
    if (fresh === undefined) {
      unreadRef.current = s;
      if (unknown) lostRef.current.set(key, unknown);
    } else {
      if (unreadRef.current?.row.execution_id === id) unreadRef.current = null;
      lostRef.current.delete(key);
    }
    if (fresh === undefined) return say(!s.refused ? (s.kind === 'correct' ? CORRECTION_UNREAD : DELIVERY_UNREAD) : unknown ? EARLIER_UNREAD : DELIVERY_NOT_SAVED);
    const where = (form: string, mine: boolean) => (mine ? `It is read again: check it, then Cancel and open ${form} again`
      : `Check it below, then open its ${form} again`);
    const unsent = ours && edited !== null ? ` ${edited}` : '';
    if (s.kind === 'correct') {
      // A correction replaces the record, so a record still listed under its id was not replaced by one.
      if (!fresh) {
        if (s.refused && !unknown) return done(`Not saved: the record was corrected since you opened it. Check its new version below, and correct it again if it is not right. What you sent: ${s.sent}.${unsent}`);
        return done(`${s.refused ? 'Not known whether your earlier correction was saved, and this one was not' : 'Not known whether this correction was saved'}: the record has a new version now, below. Check it, and correct it again if it is not right. What you sent${s.refused ? ' before' : ''}: ${(unknown ?? s).sent}.${s.refused ? ` What you sent now, not saved: ${s.sent}.` : ''}${unsent}`);
      }
      // Still listed at another version than the one sent on: it cannot land.
      return say((mine) => (s.refused || fresh.row_version !== s.on ? `Not saved: this record changed after you opened it. ${where('Correct record', mine)}.`
        : `Not known whether this correction was saved. ${mine ? 'It is read again: check it, then press Record correction again.' : `${where('Correct record', mine)} if it is not right.`}`));
    }
    const held = (one: Send | null) => (one?.kind === 'deliver' && fresh && holdsWhatWasSent(fresh, one.body) ? one : null);
    const landed = held(unknown);
    // Not where the row no longer offers that form: work recorded as not delivered, with its drill or workout now in.
    const addTo = (mine: boolean) => (fresh?.option && fresh.adherence === 'not_delivered'
      ? `${mine ? 'It is read again: check it, then Cancel' : 'Check it below'}, and use Correct record if it is not right.`
      : `${where('Drill or workout and days', mine)} to add to it as it is now.`);
    if (landed && JSON.stringify(landed.body) === JSON.stringify(s.body)) {
      // The form closes only when it still holds what was sent: what the coach added since is kept on it.
      if (!unsent) return done('The record now holds what you sent.');
      const since = 'The record now holds what you sent, but not what you changed on this form since';
      if (fresh?.status !== 'in_progress') return done(`${since}: the work is closed now. Check it below, and change its drill or workout and days with Correct record.${unsent}`);
      return say((mine) => `${since}. ${addTo(mine)}`);
    }
    if (!fresh || fresh.status !== 'in_progress') {
      // This form's action no longer applies to that record, so it closes, and the notice keeps what was sent.
      const was = landed ? 'Your earlier save is in the record, but this was not saved' : !s.refused ? 'Not known whether this was saved'
        : earlier ? 'Not known whether your earlier save was saved, and this was not saved' : 'Not saved';
      return done(`${was}: ${fresh
        ? 'the work is closed now. Check it below, and change its drill or workout and days with Correct record.'
        : 'the record was corrected since you opened it. Check its new version below.'} What you sent: ${s.sent}.${unsent}`);
    }
    if (landed) return say((mine) => `Your earlier save is in the record; this one was not saved. ${addTo(mine)}`);
    if (!s.refused) {
      const moved = fresh.row_version !== s.body.expected_row_version;
      return say((mine) => (mine && !moved ? 'Not known whether this was saved. It is read again: check its drill or workout and days. Record sends this again on the version this form opened on, so a save that did land is refused, not doubled.'
        : `Not known whether this was saved${moved ? ', and the record has changed since' : ''}. ${addTo(mine)}`));
    }
    say((mine) => `${s.refused?.code === 'INTERVENTION_EXECUTION_OPTION_RECORDED' ? s.refused.error
      : earlier ? 'Not known whether your earlier save was saved, and the record has changed since, so this was not saved.'
        : 'Not saved: this record changed after you opened it.'} ${addTo(mine)}`);
  };

  /** A form's own check: said in it, and gone once it shuts. */
  const check = (row: ExecutionRow, words: string) => {
    fail(words, open, whose(row));
    shutRef.current = { id: row.execution_id, words, shut: null };
  };

  const handleDeliver = async (row: ExecutionRow) => {
    if (deliverSendingRef.current) return;
    if (optionPick === UNFINISHED) {
      check(row, UNFINISHED_PICK);
      return;
    }
    // The record as this form opened on it, always.
    const base = deliverBase ?? row;
    const added = days;
    const body = deliveryBody(base, optionPick ?? null, added);
    if (!body) {
      check(row, base.option ? 'Add a day first.' : base.adherence === 'not_delivered' ? 'Pick a drill or workout first.'
        : 'Pick a drill or workout, or add a day, first.');
      return;
    }
    const opening = formRef.current.opening;
    deliverSendingRef.current = true;
    if (unreadRef.current?.row.execution_id === row.execution_id) unreadRef.current = null;
    setNotice(null);
    setSending('deliver');
    try {
      const answer = await readSaveAnswer(await fetch(`${apiBase()}/api/pilot/coach/intervention-executions`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }).catch(() => null));
      if (answer.kind === 'saved') {
        lostRef.current.delete(`deliver ${row.execution_id}`);
        clearSaid(row.execution_id);
        if (answer.unchanged) {
          tell('Nothing new to save: the record already holds this.', open, whose(row));
          return;
        }
        closeFactsForm();
        const saved = answer.item as ExecutionRow | undefined;
        if (saved?.execution_id) setExecutions((rows) => rows.map((shown) => (shown.execution_id === row.execution_id ? saved : shown)));
        await reload().catch(() => fail(NOT_REFRESHED));
        return;
      }
      const refused = answer.kind === 'refused' ? answer : null;
      if (refused && !REREAD_ON.includes(refused.code ?? '')) {
        fail(refused.error, open, whose(row));
        return;
      }
      const sent = [body.option ? optionLine(body.option, null, library.items) : '', added.length ? sessionsLine(added) : ''].filter(Boolean).join('; ');
      await settle({ kind: 'deliver', row: base, body, refused, sent, opening });
    } finally {
      deliverSendingRef.current = false;
      setSending(null);
    }
  };

  /** The exposure fields as numbers, or null (with the reason shown) when one is not a positive number. */
  const readExposure = (row: ExecutionRow): Record<string, number> | null => {
    const actualExposure: Record<string, number> = {};
    for (const [dimension, raw] of Object.entries(closeExposure)) {
      if (raw.trim() === '') continue;
      const amount = Number(raw);
      if (!Number.isFinite(amount) || amount <= 0) {
        fail(`${dimension.replaceAll('_', ' ')} must be a positive number.`, open, whose(row));
        return null;
      }
      actualExposure[dimension] = amount;
    }
    return actualExposure;
  };

  /** The setting, only when the form changed it: null when it was taken away. */
  const changedSetting = (row: ExecutionRow) => (closeForm.setting === (row.trained_task_context_key ?? '')
    ? {}
    : { trained_task_context_key: closeForm.setting || null });

  /** What the correction form would send for this record, and in words: its reason, the drill or workout and days it changes. */
  const correctionNow = (row: ExecutionRow) => {
    const picked = optionPick === undefined || optionPick === UNFINISHED ? row.option ?? null : optionPick;
    const fields = correctionDeliveryFields(row, picked, days);
    const sent = [`the reason "${correctionReason.trim()}"`, 'option' in fields ? (fields.option ? optionLine(fields.option, null, library.items) : 'no drill or workout') : '',
      'delivered_session_days' in fields ? sessionsLine(fields.delivered_session_days) : ''].filter(Boolean).join('; ');
    return { fields, sent };
  };

  /** What the form open now changed since this send, as said when Retry closes it; null when nothing. Only the
   * change, so a day sent and held is never offered to be recorded twice. */
  const changedSince = (unread: Send) => {
    if (unread.kind === 'correct') {
      const now = `${correctionNow(unread.row).sent}${optionPick === UNFINISHED ? '; a drill with no level yet' : ''}`;
      return now !== unread.sent ? `Not sent, the correction as the form held it since: ${now}.` : null;
    }
    const body = unread.body;
    const sentDays = ('delivered_session_days' in body ? body.delivered_session_days as string[] : [])
      .slice((unread.row.delivered_session_days ?? []).length);
    const sentOption = 'option' in body ? body.option as DeliveryOption : null;
    // The form offers no pick on a record whose drill or workout is recorded, so any pick is a change from it.
    const now = optionPick === UNFINISHED ? UNFINISHED : optionPick ?? null;
    const added = daysBeyond(days, sentDays);
    const off = daysBeyond(sentDays, days);
    const words = [now === UNFINISHED ? 'a drill with no level yet' : sameOption(now, sentOption) ? '' : now ? optionLine(now, null, library.items) : 'no drill or workout picked',
      added.length ? `added ${added.map((day) => formatCalendarDay(day)).join('; ')}` : '',
      off.length ? `took off ${off.map((day) => formatCalendarDay(day)).join('; ')}` : ''].filter(Boolean).join('; ');
    return words ? `Not sent, what you changed on the form since: ${words}.` : null;
  };

  const handleCorrect = async (row: ExecutionRow) => {
    if (correctSendingRef.current) return;
    const reason = correctionReason.trim();
    if (!reason) {
      fail('Say what was wrong with the record before correcting it.', open, whose(row));
      return;
    }
    if (picking && (optionPick === undefined || optionPick === UNFINISHED)) {
      check(row, optionPick ? UNFINISHED_PICK : 'Pick a drill or workout, or press Keep as recorded.');
      return;
    }
    const closed = row.status !== 'in_progress';
    if (closed && closeForm.outcome === 'stopped' && !closeForm.stop_change_reason.trim()) {
      fail('A stopped execution needs its stop/change reason.', open, whose(row));
      return;
    }
    if (closeForm.recordedStart && !closeForm.started) {
      fail('A recorded start time can be changed, not removed.', open, whose(row));
      return;
    }
    const actualExposure = readExposure(row);
    if (!actualExposure) return;
    const opening = formRef.current.opening;
    const { fields, sent } = correctionNow(row);
    const prior = lostRef.current.has(`correct ${row.execution_id}`);
    correctSendingRef.current = true;
    if (unreadRef.current?.row.execution_id === row.execution_id) unreadRef.current = null;
    setNotice(null);
    setSending('correct');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-executions`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        // Only what this form shows. A field it does not show (task
        // constraint, partner context, deviation reason) is left out, and the
        // server carries the recorded value forward.
        body: JSON.stringify({
          action: 'correct',
          execution_id: row.execution_id,
          expected_row_version: factsVersion,
          correction_reason: reason,
          ...(closed ? { outcome: closeForm.outcome } : {}),
          adherence: closeForm.adherence,
          trained_context: closeForm.trained_context,
          deviations: closeForm.deviations,
          stop_change_reason: closeForm.stop_change_reason,
          notes: closeForm.notes,
          actual_exposure: actualExposure,
          ...changedSetting(row),
          // The box holds whole minutes, so an untouched start is not sent: it would lose its seconds.
          ...(closeForm.started !== closeForm.recordedStart ? { actual_start: closeForm.started } : {}),
          // The drill or workout and the days, only a part the coach changed (slice 10).
          ...fields,
        }),
      }).catch(() => null);
      // It now carries the drill or workout and the days: no answer, or a 5xx, is not known (GO 8248499934, 3); and a
      // refusal after a lost save of this record, of either kind, is read again, since that may be what it holds now.
      const pending = (formRef.current.opening === opening && formRef.current.unknown?.kind === 'correct') || prior
        || lostRef.current.has(`deliver ${row.execution_id}`);
      if (!response || response.status >= 500 || (pending && response.status === 409)) {
        await settle({ kind: 'correct', row, refused: response?.status === 409, on: factsVersion, sent, opening });
        return;
      }
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Correction failed (${response.status})`);
      }
      // The correction is in. Show it from the server's own answer, so a
      // reload that fails cannot leave the superseded record on screen.
      const corrected = ((await response.json().catch(() => ({}))) as { item?: ExecutionRow }).item;
      lostRef.current.delete(`correct ${row.execution_id}`);
      closeFactsForm();
      if (corrected?.execution_id) {
        setExecutions((rows) => rows.map((shown) => (shown.execution_id === row.execution_id ? corrected : shown)));
      }
      clearSaid(row.execution_id);
      await reload().catch(() => fail(NOT_REFRESHED));
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Unable to correct the execution.', open, whose(row));
    } finally {
      correctSendingRef.current = false;
      setSending(null);
    }
  };

  const retryRead = () => {
    if (retryingRef.current) return;
    retryingRef.current = true;
    const done = () => { retryingRef.current = false; setSending(null); };
    const unread = unreadRef.current;
    if (unread) {
      // Busy while it reads, so no other form opens under the answer. A form changed since the send is not shut.
      setSending('retry');
      void settle(unread, changedSince(unread)).finally(done);
      return;
    }
    // Busy too. Once its own read is the one shown it clears what a read clears, never a "not known" about a record
    // nor what was said into the form still open; and a read a newer one overtook says nothing.
    setSending('retry');
    const reading = reload();
    const request = listRequestRef.current;
    void reading
      .then((applied) => { if (applied) clearSaid(); })
      // A close that was refused stays "not saved" through a failed Retry:
      // only a write that went through may be called Saved.
      .catch(() => {
        if (listRequestRef.current !== request) return;
        setErrorMessage((current) => (current && [CLOSE_NOT_SAVED, ...UNSETTLED].includes(current) ? current : NOT_REFRESHED));
        setSaid((count) => count + 1);
      })
      .finally(done);
  };

  const handleClose = async (row: ExecutionRow) => {
    const executionId = row.execution_id;
    const actualExposure = readExposure(row);
    if (!actualExposure) return;
    setNotice(null);
    setSending('close');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/coach/intervention-executions`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(closeBody(executionId, factsVersion, closeForm, actualExposure, changedSetting(row))),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
        if (err.code === 'INTERVENTION_RECORD_CHANGED') {
          // Closed (or changed) since this form opened, perhaps by this very
          // save the answer to which was lost: read the run as it stands, and
          // say it is closed if it is.
          // The form stays open until the run has been read again.
          const fresh = await reload().then((applied) => applied, () => false);
          if (!fresh) {
            fail(CLOSE_NOT_SAVED, open, whose(row));
            return;
          }
          // The form and what the coach typed stay: a refused close-out is
          // never silently thrown away.
          const now = lastRowsRef.current.find((r) => r.execution_id === executionId);
          if (now && now.status !== 'in_progress') {
            clearSaid(executionId);
            tell(ALREADY_CLOSED, open, whose(row));
          } else {
            // The form keeps the version it opened on, on purpose: saving it
            // again would overwrite what changed. So say what to do.
            fail('Your close-out was not saved: the run changed after you opened this form. '
              + 'What you typed is still below. Copy it, press Cancel, then open Close out again to see the run as it stands.', open, whose(row));
          }
          return;
        }
        throw new Error(err.error || `Close failed (${response.status})`);
      }
      // The close is saved. Show it from the server's own answer, so a
      // re-read that fails cannot leave the run "in progress" on screen.
      const closed = ((await response.json().catch(() => ({}))) as { item?: ExecutionRow }).item;
      closeFactsForm();
      if (closed?.execution_id) {
        setExecutions((rows) => rows.map((shown) => (shown.execution_id === executionId ? closed : shown)));
      }
      clearSaid(executionId);
      await reload().catch(() => fail(NOT_REFRESHED));
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Unable to close the execution.', open, whose(row));
    } finally {
      setSending(null);
    }
  };

  const adherenceBadge = (row: ExecutionRow) => {
    if (row.adherence === 'delivered_as_planned') {
      return <span className="badge badge--cleared"><i aria-hidden="true">✓</i>as planned</span>;
    }
    if (row.adherence === 'unknown') {
      return <span className="badge badge--monitor"><i aria-hidden="true">◉</i>adherence unknown</span>;
    }
    return <span className="badge badge--restricted"><i aria-hidden="true">△</i>{row.adherence.replaceAll('_', ' ')}</span>;
  };

  // What is about a form on a slip stands on it while that form is open. Once it is shut it is said over the page, as in the old look.
  const shown = executions.some((row) => row.execution_id === (closing ?? correcting ?? delivering));
  // Said over the page in either look, so both name the record it is about.
  const overPage = (at: string | null) => !(at === startOf || (shown && at === open));
  const placeOf = (at: string | null) => (slips && !overPage(at) ? at : null);
  const failureHere = (at: string | null) => placeOf(failedAt) === at;
  const noticeHere = (at: string | null) => placeOf(noticeAt) === at;
  const news = notice && (!errorMessage || errorMessage === NOT_REFRESHED || lastSaid.notice > lastSaid.failure) && (
    <div ref={noticeRef} className="alert alert--info" role="status">
      <div className="alert-body">
        {overPage(noticeAt) && noticeAbout && <p className="alert-msg">{noticeAbout}</p>}
        <p className="alert-msg">{notice}</p>
      </div>
    </div>
  );
  const failure = errorMessage && (
    <div ref={failureRef} className="alert alert--warning" role="alert">
      <span className="alert-icon" aria-hidden="true">▲</span>
      <div className="alert-body">
        <p className="alert-title">{errorMessage === NOT_REFRESHED || HELD.some((words) => errorMessage.startsWith(words)) ? 'Saved'
          : errorMessage.startsWith('Not known') ? 'Not known' : 'Failed'}</p>
        {overPage(failedAt) && failedAbout && <p className="alert-msg">{failedAbout}</p>}
        {/* Written anew each time it is said, so that a screen reader says the same refusal twice. Not the whole notice: the keyboard may be on its Retry. */}
        <p key={said} className="alert-msg">{errorMessage}</p>
        {[NOT_REFRESHED, CLOSE_NOT_SAVED, ...UNSETTLED].includes(errorMessage) && (
          <button type="button" className="btn btn--ghost" disabled={busy} onClick={retryRead}>Retry</button>
        )}
      </div>
    </div>
  );
  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div className={slips ? s.room : 'mx-auto w-full max-w-4xl'}>
          <header className={slips ? s.top : 'mb-[var(--s5)]'}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>The Work</h1>
            <ClusterNav cluster="interventions" />
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              What actually got delivered against each protocol. The plan is frozen when work
              starts; what happened is recorded beside it — deviations named, stops explained,
              nothing smoothed over. A decision is not evidence the work happened. This is.
            </p>
          </header>

          {noticeHere(null) && news}

          {failureHere(null) && failure}

          <section data-paper={slips ? '' : undefined} className={slips ? s.book : 'mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]'}>
            <h2 className={slips ? undefined : 't-label mb-[var(--s3)]'}>Start an execution</h2>
            <div className={slips ? s.lines : 'grid gap-[var(--s3)] md:grid-cols-2'}>
              <div className="field">
                <label className="t-label" htmlFor="exec-athlete">Athlete</label>
                <select id="exec-athlete" className="select" value={athleteId}
                  onChange={(e) => chooseAthlete(e.target.value)}>
                  <option value="">Choose an athlete</option>
                  {athletes.map((athlete) => (
                    <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="t-label" htmlFor="exec-protocol">Protocol</label>
                <select id="exec-protocol" className="select" value={protocolId}
                  onChange={(e) => { startIsAnother(); setProtocolId(e.target.value); }}>
                  <option value="">Select a protocol…</option>
                  {pickableProtocols.map((protocol) => (
                    <option key={protocol.protocol_id} value={protocol.protocol_id}>
                      {protocol.title} (v{protocol.version})
                    </option>
                  ))}
                </select>
              </div>
              <InterventionStartFields idPrefix="exec" athleteId={athleteId} value={start} onChange={setStart} />
            </div>
            <div className={slips ? s.go : 'mt-[var(--s4)]'}>
              <button type="button" className="btn" disabled={busy} onClick={() => void handleStart()}>
                {sending === 'start' ? 'Starting…' : 'Start execution'}
              </button>
              {failureHere(startOf) && failure}
            </div>
          </section>

          <Pile on={slips}>
            {/* The list holds one athlete's executions when a link opened the
                page on them (AS-11 Q2b = A). Their name says whose list it is,
                which an empty list could not; the button widens it again.
                This page has no kiosk layout, and `.btn` (unlayered) beats a
                size utility, so the row carries the kiosk marker itself: that
                is what gives the button the 55px floor and the 19.1px type. */}
            {loaded && listAthlete && (
              <KioskSurface>
                <div className={slips ? s.whose : 'mb-[var(--s4)] flex flex-wrap items-center gap-[var(--s3)]'}>
                  <span data-testid="list-athlete" className="t-body font-semibold text-[length:var(--t-md)] text-[color:var(--bone-100)]">
                    {athletes.find((athlete) => athlete.athlete_id === listAthlete)?.full_name}
                  </span>
                  <button type="button" className="btn btn--ghost" onClick={showEveryAthlete}>
                    Show every athlete
                  </button>
                </div>
              </KioskSurface>
            )}

            {/* Unless a picker on screen offers it itself (ruling 6): not one whose record has left the list. */}
            {loaded && library.items === 'failed' && !((delivering || correcting) && picking && shown) && executions.some((row) => row.option) && (
              <Unread words="The names of the drills and workouts could not be read." again="Read the list again" retry={library.refresh} busy={busy} />
            )}
            {loaded && [closing, delivering, correcting].some((id) => id && !executions.some((row) => row.execution_id === id)) && (
              <p className="t-body" role="status">The record whose form was open is no longer on this list: it was corrected since, or the list now shows other work. Check the list below.</p>
            )}
            {loaded && (
              executions.length === 0 && !errorMessage ? (
                <div data-paper={slips ? '' : undefined} className={slips ? s.none : 'mat-leather rounded-[var(--r-lg)]'}>
                  <div className="empty">
                    <div className="empty-title">No executions on record</div>
                    <p className="empty-msg mx-auto">Intent without delivery is just a plan — the work lands here.</p>
                  </div>
                </div>
              ) : (
                <ul className={slips ? s.slips : 'space-y-[var(--s2)]'}>
                  {executions.map((row) => (
                    <li key={row.execution_id} data-paper={slips ? '' : undefined}
                      className={slips ? `${s.slip} ${row.status === 'in_progress' ? s.running : s.torn}` : 'mat-leather rounded-[var(--r-md)] p-[var(--s3)]'}>
                      <div className={slips ? s.facts : 'flex flex-wrap items-center gap-[var(--s3)]'}>
                        {row.status === 'in_progress' ? (
                          <span className="badge badge--monitor"><i aria-hidden="true">▶</i>in progress</span>
                        ) : row.status === 'stopped' ? (
                          <span className="badge badge--restricted"><i aria-hidden="true">◼</i>stopped</span>
                        ) : (
                          <span className="badge badge--cleared"><i aria-hidden="true">✓</i>completed</span>
                        )}
                        {adherenceBadge(row)}
                        <span className="t-body font-semibold text-[color:var(--bone-100)]">
                          {row.protocol_title ?? row.protocol_id} (v{row.protocol_version})
                        </span>
                        <span className="t-data" style={{ fontSize: 'var(--t-xs)' }}>
                          {/* The name opens this athlete's Passbook (AS-11 Q4 = A).
                              A row with no name keeps its plain id, as before. */}
                          {row.athlete_name
                            ? <AthleteNameLink athleteId={row.athlete_id} name={row.athlete_name} />
                            : row.athlete_id}
                          {' '}· {formatGymDateShort(row.created_at) ?? row.created_at}
                          {row.version > 1 ? ` · corrected (v${row.version})` : ''}
                        </span>
                        {row.session_run_id && (
                          <span className="t-label" title={row.session_run_id}>Logged during a live session</span>
                        )}
                      </div>

                      <div className={slips ? s.halves : 'mt-[var(--s2)] grid gap-[var(--s2)] md:grid-cols-2'}>
                        <p className="t-body" style={{ fontSize: 'var(--t-sm)' }}>
                          <strong>Planned:</strong> {exposureText(row.planned_exposure)}
                        </p>
                        <p className="t-body" style={{ fontSize: 'var(--t-sm)' }}>
                          <strong>Actual:</strong> {exposureText(row.actual_exposure)}
                        </p>
                      </div>
                      <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
                        <strong>Setting:</strong> {settingLabel(row.trained_task_context_key)}
                        {' · '}<strong>Started:</strong> {formatGymDateTimeShort(row.actual_start) ?? 'not recorded'}
                        {' · '}<strong>Decision:</strong> {row.decision_id ? 'named at the start' : 'none named'}
                      </p>
                      <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
                        {optionLine(row.option, row.option_recorded_on, library.items)} · {sessionsLine(row.delivered_session_days)}
                      </p>
                      {row.deviations ? (
                        <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
                          <strong>Deviations:</strong> {row.deviations}
                        </p>
                      ) : null}
                      {row.stop_change_reason ? (
                        <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
                          <strong>Stopped/changed because:</strong> {row.stop_change_reason}
                        </p>
                      ) : null}
                      {row.notes ? (
                        <p className="t-body mt-[var(--s1)] text-[color:var(--bone-300)]" style={{ fontSize: 'var(--t-sm)' }}>{row.notes}</p>
                      ) : null}
                      {row.correction_reason ? (
                        <p className="t-body mt-[var(--s1)]" style={{ fontSize: 'var(--t-sm)' }}>
                          <strong>Corrected because:</strong> {row.correction_reason}
                        </p>
                      ) : null}

                      {closing !== row.execution_id && correcting !== row.execution_id && delivering !== row.execution_id && (
                        <div className={slips ? s.acts : 'mt-[var(--s2)] flex flex-wrap gap-[var(--s2)]'}>
                          {row.status === 'in_progress' && (
                            <button type="button" className="btn btn--ghost" disabled={busy}
                              onClick={() => startClosing(row)}>
                              Close out
                            </button>
                          )}
                          {/* Not where it could do nothing: a recorded drill or workout on work recorded as not delivered. */}
                          {row.status === 'in_progress' && !(row.option && row.adherence === 'not_delivered') && (
                            <button type="button" className="btn btn--ghost" disabled={busy}
                              onClick={() => startDelivering(row)}>
                              Drill or workout and days
                            </button>
                          )}
                          <button type="button" className="btn btn--ghost" disabled={busy}
                            onClick={() => startCorrecting(row)}>
                            Correct record
                          </button>
                        </div>
                      )}

                      {delivering === row.execution_id && (
                        <div className={slips ? s.writing : 'mt-[var(--s3)] border-t border-[color:var(--hide-800)] pt-[var(--s3)]'}>
                          {noticeHere(open) && news}
                          {failureHere(open) && failure}
                          {picking
                            ? <OptionPicker idPrefix={`deliver-${row.execution_id}`} library={library} onPick={setOptionPick} busy={busy} />
                            : <p className="t-body">Change the drill or workout with Correct record.</p>}
                          {/* Work recorded as not delivered has no session days. */}
                          {(deliverBase ?? row).adherence !== 'not_delivered' && (
                            <DaysField idPrefix={`deliver-${row.execution_id}`} fixed={(deliverBase ?? row).delivered_session_days ?? []} days={days} onChange={setDays} busy={busy} />
                          )}
                          <div className={slips ? s.acts : 'mt-[var(--s2)] flex gap-[var(--s2)]'}>
                            <button type="button" className="btn" disabled={busy} onClick={() => void handleDeliver(row)}>
                              {sending === 'deliver' ? 'Recording…' : 'Record'}
                            </button>
                            <button type="button" className="btn btn--ghost" disabled={busy} onClick={closeFactsForm}>Cancel</button>
                          </div>
                        </div>
                      )}

                      {(closing === row.execution_id || correcting === row.execution_id) && (
                        <div className={slips ? s.writing : 'mt-[var(--s3)] border-t border-[color:var(--hide-800)] pt-[var(--s3)]'}>
                          {noticeHere(open) && news}
                          {failureHere(open) && failure}
                          {correcting === row.execution_id && (
                            <div className={slips ? 'field' : 'field mb-[var(--s2)]'}>
                              <label className="t-label" htmlFor={`correct-reason-${row.execution_id}`}>What was wrong? (required)</label>
                              <input id={`correct-reason-${row.execution_id}`} className="input" value={correctionReason}
                                onChange={(e) => setCorrectionReason(e.target.value)} />
                            </div>
                          )}
                          <div className={slips ? s.answers : 'grid gap-[var(--s2)] md:grid-cols-3'}>
                            {/* An in-progress record is closed with Close out, not by a correction. */}
                            {!(correcting === row.execution_id && row.status === 'in_progress') && (
                              <div className="field">
                                <label className="t-label" htmlFor={`close-outcome-${row.execution_id}`}>Outcome</label>
                                <select id={`close-outcome-${row.execution_id}`} className="select" value={closeForm.outcome}
                                  onChange={(e) => setCloseForm((f) => ({ ...f, outcome: e.target.value }))}>
                                  <option value="completed">Completed</option>
                                  <option value="stopped">Stopped early</option>
                                  {/* Correcting a closed record back to unfinished (#1481, Jason
                                      "6B"): its verdict is retired to history on the review page. */}
                                  {correcting === row.execution_id && row.status !== 'in_progress' ? (
                                    <option value="in_progress">Still in progress (reopen)</option>
                                  ) : null}
                                </select>
                              </div>
                            )}
                            <div className="field">
                              <label className="t-label" htmlFor={`close-adherence-${row.execution_id}`}>Adherence</label>
                              <select id={`close-adherence-${row.execution_id}`} className="select" value={closeForm.adherence}
                                onChange={(e) => setCloseForm((f) => ({ ...f, adherence: e.target.value }))}>
                                {ADHERENCE_OPTIONS.map((option) => (
                                  <option key={option.value} value={option.value}>{option.label}</option>
                                ))}
                              </select>
                            </div>
                            <div className="field">
                              <label className="t-label" htmlFor={`close-context-${row.execution_id}`}>Trained context</label>
                              <select id={`close-context-${row.execution_id}`} className="select" value={closeForm.trained_context}
                                onChange={(e) => setCloseForm((f) => ({ ...f, trained_context: e.target.value }))}>
                                {CONTEXT_OPTIONS.map((context) => (
                                  <option key={context} value={context}>{context.replaceAll('_', ' ')}</option>
                                ))}
                              </select>
                            </div>
                            <SettingField id={`close-setting-${row.execution_id}`} value={closeForm.setting}
                              hint="The kind of work it was done in. Trained context says how live it was."
                              onChange={(setting) => setCloseForm((f) => ({ ...f, setting }))} />
                            {correcting === row.execution_id && (
                              <div className="field">
                                <label className="t-label" htmlFor={`correct-start-${row.execution_id}`}>Started at (gym time)</label>
                                <input id={`correct-start-${row.execution_id}`} type="datetime-local" className="input" value={closeForm.started}
                                  onChange={(e) => setCloseForm((f) => ({ ...f, started: e.target.value }))} />
                              </div>
                            )}
                          </div>
                          <fieldset className={slips ? s.amounts : 'mt-[var(--s2)]'}>
                            <legend className="t-label" style={{ fontSize: 'var(--t-xs)' }}>Actual exposure delivered — per dimension, real units</legend>
                            <div className={slips ? s.boxes : 'mt-[var(--s1)] grid gap-[var(--s2)] md:grid-cols-4'}>
                              {EXPOSURE_DIMENSIONS.map((dimension) => (
                                <div className="field" key={dimension.key}>
                                  <label className="t-label" htmlFor={`close-exposure-${dimension.key}-${row.execution_id}`} style={{ fontSize: 'var(--t-xs)' }}>
                                    {dimension.label}
                                  </label>
                                  <input id={`close-exposure-${dimension.key}-${row.execution_id}`} className="input" inputMode="decimal"
                                    value={closeExposure[dimension.key] ?? ''}
                                    onChange={(e) => setCloseExposure((x) => ({ ...x, [dimension.key]: e.target.value }))} />
                                </div>
                              ))}
                            </div>
                          </fieldset>
                          <div className={slips ? s.answers : 'mt-[var(--s2)] grid gap-[var(--s2)] md:grid-cols-2'}>
                            <div className="field">
                              <label className="t-label" htmlFor={`close-deviations-${row.execution_id}`}>Deviations (required if you claimed any)</label>
                              <input id={`close-deviations-${row.execution_id}`} className="input" value={closeForm.deviations}
                                onChange={(e) => setCloseForm((f) => ({ ...f, deviations: e.target.value }))} />
                            </div>
                            <div className="field">
                              <label className="t-label" htmlFor={`close-stop-${row.execution_id}`}>Stop/change reason (required if stopped)</label>
                              <input id={`close-stop-${row.execution_id}`} className="input" value={closeForm.stop_change_reason}
                                onChange={(e) => setCloseForm((f) => ({ ...f, stop_change_reason: e.target.value }))} />
                            </div>
                            <div className="field md:col-span-2">
                              <label className="t-label" htmlFor={`close-notes-${row.execution_id}`}>Notes</label>
                              <input id={`close-notes-${row.execution_id}`} className="input" value={closeForm.notes}
                                onChange={(e) => setCloseForm((f) => ({ ...f, notes: e.target.value }))} />
                            </div>
                          </div>
                          {correcting === row.execution_id && (
                            <div className={slips ? undefined : 'mt-[var(--s2)]'}>
                              <fieldset className="field">
                                <legend className="t-label">Drill or workout</legend>
                                {optionPick === null ? <p className="t-body">None: the recorded one is taken out.</p>
                                  : !picking && <p className="t-body">{optionLine(row.option, row.option_recorded_on, library.items)}</p>}
                                {picking && <OptionPicker idPrefix={`correct-${row.execution_id}`} library={library} onPick={setOptionPick} busy={busy} focusFind />}
                                {picking || optionPick === null
                                  ? <button type="button" className="btn btn--ghost" ref={slotRef} disabled={busy} onClick={() => { setPicking(false); setOptionPick(undefined); }}>Keep as recorded</button>
                                  : <button type="button" className="btn btn--ghost" ref={slotRef} disabled={busy} onClick={() => setPicking(true)}>{row.option ? 'Pick another' : 'Pick one'}</button>}
                                {row.option && optionPick !== null && (
                                  <button type="button" className="btn btn--ghost" disabled={busy}
                                    onClick={() => { setPicking(false); setOptionPick(null); slotRef.current?.focus(); }}>No drill or workout</button>
                                )}
                              </fieldset>
                              {/* Work recorded as not delivered takes no new day; a recorded one can still be taken out. */}
                              {(closeForm.adherence !== 'not_delivered' || days.length > 0) && (
                                <DaysField idPrefix={`correct-${row.execution_id}`} fixed={[]} days={days} onChange={setDays} adding={closeForm.adherence !== 'not_delivered'} busy={busy} />
                              )}
                            </div>
                          )}
                          <div className={slips ? s.acts : 'mt-[var(--s2)] flex gap-[var(--s2)]'}>
                            {correcting === row.execution_id ? (
                              <button type="button" className="btn" disabled={busy}
                                onClick={() => void handleCorrect(row)}>
                                {sending === 'correct' ? 'Recording…' : 'Record correction'}
                              </button>
                            ) : (
                              <button type="button" className="btn" disabled={busy}
                                onClick={() => void handleClose(row)}>
                                {sending === 'close' ? 'Recording…' : 'Record close-out'}
                              </button>
                            )}
                            <button type="button" className="btn btn--ghost" disabled={busy}
                              onClick={closeFactsForm}>
                              Cancel
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )
            )}
          </Pile>

          <div className={slips ? s.back : 'mt-[var(--s5)]'}>
            <Link href="/coach/intervention-protocols" className="btn btn--ghost">Protocols</Link>{' '}
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
