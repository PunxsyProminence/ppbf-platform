'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import RoleSessionGate from '@/components/RoleSessionGate';
import WorkAxis from '@/components/WorkAxis';
import FinishedSessions from '@/components/FinishedSessions';
import SessionClassPicker, { classTimes, type ClassChoiceInfo } from '@/components/SessionClassPicker';
import { type ClassChoice, type TieableClassView, defaultClassChoice } from '@/src/shared/sessionClassChoice';
import { apiBase } from '@/lib/apiBase';
import { fetchOwnLiveRun, startClassSession, startRefusalWords } from '@/src/client/startClassSession';
import {
  AI_DRAFT_MARK,
  DRAFT_NOT_CHECKED,
  authoringStateWords,
  blockCoachingLines,
  blockNeedsDrillText,
  holdsUnsetMinutes,
  renderingFormatWords,
  renderingOriginWords,
  stepMinutesWords,
} from '@/src/lib/sessionScriptWords';
import { useLinkedDrillText } from '@/components/drills/useLinkedDrillText';
import SessionScriptEditor, { type SessionScriptEditBecause, type SessionScriptEditOutcome } from './SessionScriptEditor';
import type { LiveSessionScriptRun, SessionScriptRunRow } from '@/src/server/pilot/sessionScriptRuns';
import { formatCalendarDay } from '@/lib/calendarDay';
import { plannedContactWords, plansContact } from '@/src/lib/sessionContactWords';
import type {
  SessionScriptBlockRow,
  SessionScriptRow,
  SessionScriptWithDetail,
} from '@/src/server/pilot/sessionScripts';
import ClusterNav from '@/components/ClusterNav';
import { useRoomLook } from '@/components/look/roomLook';
import { useUnderTheBar } from '@/components/useUnderTheBar';
import { clearOfTheBars } from '../class-plans/clearOfTheBars';
import s from './MusicStand.module.css';

// The session plans the gym actually teaches from, read on the floor.
//
// Until now pilot.session_scripts existed with nothing to open it: the blocks
// were in the database and no coach could see them. This is that surface.
//
// MINUTE OFFSETS ARE SHOWN AS MINUTES, NEVER AS CLOCK TIMES. A script is the
// same script whether the session starts at 4:00 or 6:30, so rendering "4:10pm"
// here would silently bind one night's start time to a plan every night shares.
// Blocks read as "10-25 min", which is what the block actually stores.

// Type-only imports from the server module, so nothing server-side is pulled
// into this client bundle and the shapes cannot drift from the route's own.
type Script = SessionScriptRow;
type ScriptDetail = SessionScriptWithDetail;
/** `drill_withdrawn` is added by the coach and admin plan read only (32D-F1). */
type Block = SessionScriptBlockRow & { drill_withdrawn?: boolean };

// The block kinds a coach most wants to pick out of a dense plan at a glance.
// Anything not listed simply renders without a marker rather than being forced
// into a category it does not belong to.
// The busy marker of the plain-session start button; no script_id can equal it.
const PLAIN_START = '__plain_session__';
/** The class screen, where a live session runs (lane U2-6a). */
const CLASS_SCREEN_HREF = '/coach/class';

const NOTABLE_KINDS: Record<string, string> = {
  drill_round: 'Drill',
  reset_minute: 'Reset',
  teaching_minute: 'Teaching',
  conditioning: 'Conditioning',
  reflection: 'Reflection',
};

// RETIRING A PLAN, AND BRINGING ONE BACK (lane L1, item H). What the PATCH
// answers when it refuses before or inside its transaction; any other status
// says nothing about whether the plan was changed (the rule the editor keeps).
const RETIRE_REFUSAL_STATUSES: readonly number[] = [400, 401, 403, 404, 409, 422];

const RETIRE_REFUSALS: Readonly<Record<string, string>> = {
  // Not "another coach": it may be this coach's own earlier try, whose answer was lost.
  SESSION_SCRIPT_CHANGED:
    'This plan was saved after you opened it, so it was not changed. Open the plan again to see how it stands, then try again.',
  SESSION_SCRIPT_SUPERSEDED:
    'This plan has been replaced by a newer version, so it was not changed. Reload the list and open the current version.',
  SESSION_SCRIPT_NOT_FOUND: 'This plan could not be found, so nothing was changed.',
};

const RETIRE_REFUSALS_BY_STATUS: Readonly<Record<number, string>> = {
  401: 'You are signed out, so the plan was not changed. Sign in and open the plan again.',
  403: 'Your account may not retire session plans, so the plan was not changed.',
};

// MARKING A PLAN REVIEWED (F-092): the coach's word that a draft is fit to run.
// The same refusals as retiring, worded for this press.
const REVIEW_REFUSALS: Readonly<Record<string, string>> = {
  ...RETIRE_REFUSALS,
  SESSION_SCRIPT_RETIRED: 'This plan is retired, so it was not marked reviewed. Bring it back first.',
};

const REVIEW_REFUSALS_BY_STATUS: Readonly<Record<number, string>> = {
  ...RETIRE_REFUSALS_BY_STATUS,
  403: 'Your account may not mark session plans reviewed, so the plan was not changed.',
};

// An ordinary message, so not the medical-stop colour (--locked means a
// medical stop and nothing else: AGENT_KERNEL.md, OD-2026-09-29-001).
const PLAIN_ALERT = 'rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]';

function CoachSessionScripts() {
  // The music stand in the new look (MusicStand.module.css). The parts, their words and their order are the same.
  const stand = useRoomLook('sessionScripts') === 'new';
  const wear = (old: string, sheet: string) => (stand ? sheet : old);
  const [room, setRoom] = useState<HTMLDivElement | null>(null);
  useUnderTheBar(stand ? room : null);

  const [scripts, setScripts] = useState<Script[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [openScriptId, setOpenScriptId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ScriptDetail | null>(null);
  // Lane U2-6e (Overwatch Q4 = A): when a plan opens, one read per linked drill
  // whose block has an empty Say, Watch or Fix line, so the line can show the
  // drill's text instead of "Not written yet".
  const drillTexts = useLinkedDrillText(
    (detail?.blocks ?? []).filter(blockNeedsDrillText).map((block) => block.drill_id as string),
  );
  const [detailLoading, setDetailLoading] = useState(false);
  // THE PLAN AS IT WAS DELIVERED (26C-F4). True when the open plan was opened from a past run's
  // version, not from the list: it is shown read only, with no start, schedule, edit or retire, so
  // an old version is never run or changed from here. The read is the same GET as any open plan.
  // The lock is on this screen only; the server's own refusals (a superseded version cannot be
  // edited or started) are unchanged.
  const [pastVersion, setPastVersion] = useState(false);
  const [detailError, setDetailError] = useState('');

  // What has actually been delivered from the open plan: the settled runs,
  // with the summary the coach recorded at finish. 'unavailable' is distinct
  // from an empty list -- a failed read must never render as "never delivered".
  const [deliveries, setDeliveries] = useState<SessionScriptRunRow[]>([]);
  const [deliveriesState, setDeliveriesState] = useState<'loading' | 'loaded' | 'unavailable'>('loading');

  // Live delivery. The FIRST question this page asks the server is "does this
  // coach already have a session in progress" -- a reload or a locked phone
  // must restore the running session, never offer to start a second one.
  // 'unavailable' is its own state: if that read fails, the truthful thing to
  // say is "a session may be in progress that is not shown", not "no run".
  const [liveRun, setLiveRun] = useState<LiveSessionScriptRun | null>(null);
  const [liveRunCheck, setLiveRunCheck] = useState<'loading' | 'checked' | 'unavailable'>('loading');
  const [liveNotice, setLiveNotice] = useState('');
  const [startBusyScriptId, setStartBusyScriptId] = useState<string | null>(null);
  const [startError, setStartError] = useState('');
  // Which start the error belongs to: a script's id, or PLAIN_START. The error is shown beside the
  // button that was pressed, so a failed plain start is never silent (review 2 of #1523 PR 2).
  const [startErrorFor, setStartErrorFor] = useState<string | null>(null);
  // The class the next session is for (D4, OD-2026-10-21-002); undefined until the coach chooses
  // when the picker could not choose for them (SessionClassPicker).
  const [classChoice, setClassChoice] = useState<ClassChoice>(undefined);
  // Whether the coach picked it, and the list it came from: a default is worked out again at the
  // moment of Start, so a page left open never starts a session on a class that has ended.
  const classPick = useRef<{ picked: boolean; classes: readonly TieableClassView[] }>({ picked: false, classes: [] });
  // The same list, kept for the screen: the opened plan's start names the class chosen above (CF-08).
  const [tieableClasses, setTieableClasses] = useState<readonly TieableClassView[]>([]);
  const onClassChoice = useCallback((choice: ClassChoice, info: ClassChoiceInfo) => {
    classPick.current = info;
    setTieableClasses(info.classes);
    setClassChoice(choice);
  }, []);
  // The chosen class in the picker's own words; null while none is chosen.
  const chosenClass = typeof classChoice === 'string'
    ? tieableClasses.find((item) => item.class_id === classChoice) ?? null
    : null;
  const classChoiceWords = classChoice === null
    ? 'No class (open gym)'
    : chosenClass
      ? `${chosenClass.title}${classTimes(chosenClass) ? `, ${classTimes(chosenClass)}` : ''}`
      : null;

  // Changing the open plan (lane L1): its name, block titles and minutes. The
  // notice says what the save did, in the server's terms -- changed where it
  // was, or kept as a new version because the plan had been delivered.
  const [editing, setEditing] = useState(false);
  const [editNotice, setEditNotice] = useState('');
  // True while a save is running. Opening another plan or starting a session
  // would take the form off the screen, and a save whose form is gone answers
  // to nobody (the rule the workout templates page keeps for an issue).
  const [saving, setSaving] = useState(false);

  // A retired plan is kept and left out of the list. This asks for them too,
  // so a coach can find one and bring it back.
  const [showRetired, setShowRetired] = useState(false);
  const [retireError, setRetireError] = useState('');
  // Jason, "A: Add a confirm" (Overwatch's 6a ruling): retiring asks first. The plan whose
  // "Retire this plan?" is showing; nothing is sent until "Yes, retire it".
  const [confirmRetireId, setConfirmRetireId] = useState<string | null>(null);

  // No state is set before the first await, matching the drill library: a
  // synchronous setState inside an effect cascades a render before the request
  // has even left.
  //
  // Only the LATEST list read may set the list. Two reads can overlap (the
  // retired toggle pressed twice, or pressed right after a retire), and a late
  // answer to the earlier one would otherwise show a list that contradicts
  // the toggle.
  const listRead = useRef(0);
  const load = useCallback(async () => {
    const read = ++listRead.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/session-scripts${showRetired ? '?include_retired=true' : ''}`, {
        method: 'GET',
        credentials: 'include',
      });
      if (!response.ok) throw new Error('The session plans could not be loaded.');
      const payload = (await response.json()) as { scripts?: Script[] };
      if (read !== listRead.current) return;
      setScripts(payload.scripts ?? []);
      setLoadError('');
    } catch (error) {
      if (read !== listRead.current) return;
      setScripts([]);
      setLoadError(error instanceof Error ? error.message : 'The session plans could not be loaded.');
    } finally {
      if (read === listRead.current) setLoading(false);
    }
  }, [showRetired]);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  // Lane U2-6a: a live session runs on the class screen. This page still asks
  // first whether one is live, so it can say so and link there instead of
  // offering a start the server would refuse.
  useEffect(() => {
    void (async () => {
      try {
        const run = await fetchOwnLiveRun();
        setLiveRun(run);
        setLiveRunCheck('checked');
        if (run) setEditing(false);
      } catch {
        setLiveRunCheck('unavailable');
      }
    })();
  }, []);

  // scriptId null starts a PLAIN session (Jason 2026-10-12, issue #1523): no plan, the clock,
  // pause, TV and finish only. Its busy marker is PLAIN_START so no script's button reads busy.
  // One start per press: the busy state disables the buttons only after a render, so two taps
  // landing before it would both start; the in-flight mark is a ref.
  // The start itself is the shared one (src/client/startClassSession.ts, lane U2-6a). A session
  // that starts, or one the server says was already running, opens on the class screen
  // (Overwatch Q5 = A); a refusal is said here, beside the button that was pressed.
  const router = useRouter();
  const startInFlight = useRef(false);
  const startDelivery = useCallback(async (scriptId: string | null) => {
    if (startBusyScriptId || startInFlight.current || classChoice === undefined) return;
    if (!classPick.current.picked) {
      const now = defaultClassChoice(classPick.current.classes, Date.now());
      if (now !== classChoice) {
        setClassChoice(now);
        setStartErrorFor(scriptId ?? PLAIN_START);
        setStartError('The class under way has changed since this page opened. Check the class above, then start again.');
        return;
      }
    }
    startInFlight.current = true;
    setStartBusyScriptId(scriptId ?? PLAIN_START);
    setStartErrorFor(scriptId ?? PLAIN_START);
    setStartError('');
    setLiveNotice('');
    let leaving = false;
    try {
      const outcome = await startClassSession({ scriptId, classId: classChoice });
      if (outcome.kind === 'started' || (outcome.kind === 'already_live' && outcome.run)) {
        leaving = true;
        setEditing(false);
        // ?restored=1: the class screen says the running session was restored, not restarted.
        // Not for one found after a lost answer (FLOOR-1): this press may have started it.
        router.push(outcome.kind === 'already_live' && !outcome.recovered ? `${CLASS_SCREEN_HREF}?restored=1` : CLASS_SCREEN_HREF);
        return;
      }
      setStartError(startRefusalWords(outcome));
    } finally {
      // Busy until the page changes: a navigation in flight is not a reason to offer Start again.
      if (!leaving) {
        startInFlight.current = false;
        setStartBusyScriptId(null);
      }
    }
  }, [classChoice, router, startBusyScriptId]);

  const loadDeliveries = useCallback(async (scriptId: string, isCurrent: () => boolean = () => true) => {
    setDeliveries([]);
    setDeliveriesState('loading');
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/session-scripts/runs?script_id=${encodeURIComponent(scriptId)}`,
        { method: 'GET', credentials: 'include' },
      );
      if (!response.ok) throw new Error('history');
      const payload = (await response.json()) as { runs?: SessionScriptRunRow[] };
      if (!isCurrent()) return;
      setDeliveries(payload.runs ?? []);
      setDeliveriesState('loaded');
    } catch {
      if (!isCurrent()) return;
      setDeliveries([]);
      setDeliveriesState('unavailable');
    }
  }, []);

  // THE OPENED PLAN IS BROUGHT INTO VIEW (lane 6C7, U2-6c; app scrub CF-08). It is drawn below the
  // whole plans grid, and "Open plan" used to change only its own words, so the coach was left at
  // the button with the plan out of sight. Opening one now moves focus to the plan's heading and
  // scrolls it into view, as Workout Templates does (#1983). No smooth scroll: an instant move
  // needs no reduced-motion exception.
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const [focusDetail, setFocusDetail] = useState(0);
  useEffect(() => {
    if (focusDetail === 0) return;
    const heading = detailHeadingRef.current;
    heading?.focus({ preventScroll: true });
    // The page's top bar is sticky and of no fixed height (it wraps on a narrow screen), so 'start'
    // would put the heading under it (review of #2057). 'center' keeps it clear of the bar.
    heading?.scrollIntoView?.({ block: 'center' });
  }, [focusDetail]);

  // Only the latest open may fill the panel (RUNS-1 review): a slow read of a past version that
  // lands after the coach opened the current plan must not show that old version with Start, Edit
  // and Retire, and a late read of anything must not replace what a save just put there.
  const openSeq = useRef(0);
  const openScript = useCallback(async (scriptId: string, options: { pastVersion?: boolean } = {}) => {
    openSeq.current += 1;
    const seq = openSeq.current;
    const isCurrent = () => openSeq.current === seq;
    // Clearing the previous script's detail and error together: leaving either
    // in place shows one script's blocks -- or one script's failure -- under
    // another script's name while the new one loads. The delivery history is
    // cleared on the same principle.
    setOpenScriptId(scriptId);
    setPastVersion(options.pastVersion === true);
    setFocusDetail((count) => count + 1);
    setDetail(null);
    setDetailError('');
    setDetailLoading(true);
    setEditing(false);
    setEditNotice('');
    setRetireError('');
    setConfirmRetireId(null);
    // "X is retired" must not sit above X once it is opened and brought back.
    setLiveNotice('');
    setDeliveries([]);
    setDeliveriesState('loading');

    const detailRead = (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/session-scripts?script_id=${encodeURIComponent(scriptId)}`,
          { method: 'GET', credentials: 'include' },
        );
        if (!response.ok) throw new Error('That session plan could not be opened.');
        const payload = (await response.json()) as { script?: ScriptDetail };
        if (!isCurrent()) return;
        setDetail(payload.script ?? null);
      } catch (error) {
        if (!isCurrent()) return;
        setDetail(null);
        setDetailError(error instanceof Error ? error.message : 'That session plan could not be opened.');
      } finally {
        if (isCurrent()) setDetailLoading(false);
      }
    })();

    const historyRead = loadDeliveries(scriptId, isCurrent);

    await Promise.all([detailRead, historyRead]);
  }, [loadDeliveries]);

  // A link from the workout templates page names the script it just made
  // (?script=...), so the coach lands on that plan rather than on the list.
  // The name is used once and taken out of the address: an edit can replace
  // that script with a newer version, and a reload must not reopen the old one.
  useEffect(() => {
    void (async () => {
      const scriptId = await Promise.resolve(new URLSearchParams(window.location.search).get('script'));
      if (!scriptId) return;
      window.history.replaceState(window.history.state, '', window.location.pathname);
      await openScript(scriptId);
    })();
  }, [openScript]);

  // A save, review or bring-back answer takes over the panel (RUNS-1 PR b, fix 0; Codex on #2647).
  // Any open still in flight is dropped, the panel is not a past version, and the history is read
  // again for the plan now shown, under the new sequence: dropping the old read without starting a
  // new one left "Past deliveries" loading for good.
  const takeOverPanel = useCallback((scriptId: string | null) => {
    openSeq.current += 1;
    const seq = openSeq.current;
    setPastVersion(false);
    if (scriptId !== null) void loadDeliveries(scriptId, () => openSeq.current === seq);
  }, [loadDeliveries]);

  const planSaved = useCallback((outcome: SessionScriptEditOutcome | null, saved: ScriptDetail | null, because?: SessionScriptEditBecause) => {
    setEditing(false);
    // What a save shows is the current plan (takeOverPanel), its history read again.
    takeOverPanel(outcome === null || saved === null ? null : saved.script_id);
    if (outcome === null || saved === null) {
      // Saved, but what was saved did not arrive. The plan on screen is the one
      // from before the save, so it is closed rather than shown as current.
      setOpenScriptId(null);
      setDetail(null);
      setLiveNotice('The plan was saved, but the answer could not be read here. Open it from the list to see it.');
      void load();
      return;
    }
    // A new version is a new row with its own id: the open plan becomes it.
    setDetail(saved);
    setOpenScriptId(saved.script_id);
    if (outcome === 'unchanged') {
      setEditNotice('Nothing was changed, so nothing was saved.');
      return;
    }
    setEditNotice(
      outcome === 'new_version'
        ? because === 'removal'
          ? `Because a block was removed, your changes were saved as version ${saved.version}. `
            + 'The earlier version is kept as it was.'
          : because === 'run'
            ? `This plan has been delivered before, so your changes were saved as version ${saved.version}. `
              + 'The sessions already delivered keep the version they ran.'
            : `Your changes were saved as version ${saved.version}. The earlier version is kept as it was.`
        : 'Saved.',
    );
    void load();
  }, [load, takeOverPanel]);

  // Retire the open plan, or bring a retired one back. The plan is kept either
  // way: retired only leaves it out of the list. Sent in the state this screen
  // read, so a plan another coach has saved since is refused, not changed.
  const retireInFlight = useRef(false);
  const setPlanRetired = useCallback(async (plan: ScriptDetail, retired: boolean) => {
    if (retireInFlight.current) return;
    retireInFlight.current = true;
    setSaving(true);
    setRetireError('');
    setEditNotice('');
    try {
      let response: Response;
      try {
        response = await fetch(`${apiBase()}/api/pilot/session-scripts`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ script_id: plan.script_id, expected_updated_at: plan.updated_at, retired }),
        });
      } catch {
        setRetireError('No answer arrived, so it is not known whether the plan was changed. Reload the list to see which.');
        return;
      }
      const payload = (await response.json().catch(() => null)) as { script?: ScriptDetail | null; error?: unknown } | null;
      if (response.ok) {
        void load();
        if (!retired && payload?.script) {
          takeOverPanel(payload.script.script_id);
          setDetail(payload.script);
          setLiveNotice('');
          setEditNotice('This plan is back in the list.');
          return;
        }
        // Retired, or brought back with an answer that cannot be shown: the
        // plan on screen is the one from before, so it is closed.
        setOpenScriptId(null);
        setDetail(null);
        setLiveNotice(retired
          ? `${plan.name} is retired. It is kept, and is left out of the list unless retired plans are shown.`
          : 'The plan was brought back, but the answer could not be read here. Open it from the list to see it.');
        return;
      }
      if (RETIRE_REFUSAL_STATUSES.includes(response.status)) {
        const code = typeof payload?.error === 'string' ? payload.error : '';
        setRetireError(RETIRE_REFUSALS[code] ?? RETIRE_REFUSALS_BY_STATUS[response.status] ?? 'The server refused, so the plan was not changed.');
        return;
      }
      setRetireError('The server did not answer properly, so it is not known whether the plan was changed. Reload the list to see which.');
    } finally {
      retireInFlight.current = false;
      setSaving(false);
    }
  }, [load, takeOverPanel]);

  // Mark the open draft reviewed. Shares the retire guard: both change where
  // the plan stands, and one press at a time.
  const markPlanReviewed = useCallback(async (plan: ScriptDetail) => {
    if (retireInFlight.current) return;
    retireInFlight.current = true;
    setSaving(true);
    setRetireError('');
    setEditNotice('');
    try {
      let response: Response;
      try {
        response = await fetch(`${apiBase()}/api/pilot/session-scripts`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ script_id: plan.script_id, expected_updated_at: plan.updated_at, reviewed: true }),
        });
      } catch {
        setRetireError('No answer arrived, so it is not known whether the plan was marked reviewed. Reload the list to see which.');
        return;
      }
      const payload = (await response.json().catch(() => null)) as { script?: ScriptDetail | null; error?: unknown } | null;
      if (response.ok) {
        void load();
        if (payload?.script) {
          takeOverPanel(payload.script.script_id);
          setDetail(payload.script);
          setLiveNotice('');
          setEditNotice(`${plan.name} is marked coach reviewed.`);
          return;
        }
        setOpenScriptId(null);
        setDetail(null);
        setLiveNotice('The plan was marked reviewed, but the answer could not be read here. Open it from the list to see it.');
        return;
      }
      if (RETIRE_REFUSAL_STATUSES.includes(response.status)) {
        const code = typeof payload?.error === 'string' ? payload.error : '';
        setRetireError(REVIEW_REFUSALS[code] ?? REVIEW_REFUSALS_BY_STATUS[response.status] ?? 'The server refused, so the plan was not changed.');
        return;
      }
      setRetireError('The server did not answer properly, so it is not known whether the plan was marked reviewed. Reload the list to see which.');
    } finally {
      retireInFlight.current = false;
      setSaving(false);
    }
  }, [load, takeOverPanel]);

  const finished = (
    <FinishedSessions
      onOpenVersion={(scriptId) => void openScript(scriptId, { pastVersion: true })}
      openVersionDisabled={saving || editing}
    />
  );

  return (
    /* data-surface="kiosk" -- Law 5, the app's one-attribute device for a
       gym-floor surface (as on /coach/floor-groups and /coach/recognition): a
       coach reads this at arm's length, so controls take the 55px tap floor
       and voices the 19.1px type floor. It is set on THIS PAGE'S OWN PARTS --
       the header, the notices, the script list, the plan and (since screen
       3b, with its own rendered check) the live run's wrapper -- rather than
       on <main>, so each part was raised when it had been looked at. */
    <main className="ge-scripts room room--floor min-h-screen bg-[var(--hide-950)] px-[var(--s5)] py-[var(--s6)] text-[color:var(--bone-200)]">
      <div ref={setRoom} id={stand ? s.stand : undefined} className={wear('mx-auto max-w-5xl', s.room)} onKeyUp={stand ? clearOfTheBars : undefined}>
        <header data-surface="kiosk" className={wear('border-b-[3px] border-[color:var(--brass-700)] pb-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Coach Workspace</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-2xl)]">Session Plans</h1>
          <ClusterNav cluster="planning" />
          <p className="t-body mt-[var(--s3)] max-w-3xl text-[color:var(--bone-300)]">
            The plan for a session, block by block. Times are minutes from the start of the session,
            not clock times -- the same script runs whether the room opens at 4:00 or 6:30.
          </p>
          <Link href="/coach/drills" className="btn btn--ghost mt-[var(--s4)]">
            Back to drill library
          </Link>
        </header>

        <div data-surface="kiosk" className={stand ? s.notices : undefined}>
        {liveRunCheck === 'loading' && (
          <p className="t-body mt-[var(--s5)] text-[color:var(--bone-300)]">
            Checking for a session in progress...
          </p>
        )}

        {liveRunCheck === 'unavailable' && (
          <div className="mt-[var(--s5)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
            <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
              Whether you have a session in progress could not be checked. A live session may exist
              that is not shown here -- reload to try again. Starting is disabled until this check
              succeeds, so a second session cannot be opened over a running one blindly.
            </p>
          </div>
        )}

        {liveNotice && (
          <p role="status" className="t-body mt-[var(--s5)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.35)] bg-[rgba(0,0,0,.28)] px-[var(--s4)] py-[var(--s3)] text-[color:var(--brass-300)]">
            {liveNotice}
          </p>
        )}
        </div>

        {/* Lane U2-6a: the live session runs on the class screen (moved from here). While one
            is live, this page shows only that and the link -- the plans and starts are put away,
            as they were while the console took this page -- and they come back when it ends. */}
        {liveRun && (
          <section data-surface="kiosk" aria-labelledby="class-running" className={wear('mt-[var(--s5)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]', `mat-leather ${s.running}`)}>
            <h2 id="class-running" className="t-command text-[length:var(--t-lg)]">A class is running</h2>
            <Link href={CLASS_SCREEN_HREF} className="btn mt-[var(--s3)]">
              Class screen
            </Link>
          </section>
        )}

        {!liveRun && (<>
        {/* A session does not need a plan (issue #1523): roster, check-in, notes and the TV all
            work for a plain one. Offered whether or not the gym has scripts. */}
        <section data-surface="kiosk" className={wear('mt-[var(--s6)]', `mat-leather ${s.start}`)}>
          {liveRunCheck === 'checked' && (
            <div className="mb-[var(--s4)]">
              <SessionClassPicker value={classChoice} onChange={onClassChoice} holding={startBusyScriptId !== null} />
            </div>
          )}
          <button
            type="button"
            onClick={() => void startDelivery(null)}
            // Not while a plan is being edited: starting would put the form away and lose its changes
            // (App Overwatch, A, on #2199).
            disabled={startBusyScriptId !== null || liveRunCheck !== 'checked' || saving || editing || classChoice === undefined}
            className="btn px-[var(--s5)] py-[var(--s4)] text-[length:var(--t-md)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {startBusyScriptId === PLAIN_START ? 'Starting...' : 'Start a plain session'}
          </button>
          {startError && startErrorFor === PLAIN_START && (
            <p role="alert" className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
              {startError}
            </p>
          )}
        </section>

        <section data-surface="kiosk" className={wear('mt-[var(--s6)]', s.plans)}>
          <div className="flex flex-wrap items-center justify-between gap-[var(--s3)]">
            <h2 className="t-command text-[length:var(--t-lg)]">Plans</h2>
            <button
              type="button"
              onClick={() => setShowRetired((shown) => !shown)}
              disabled={saving}
              className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
            >
              {showRetired ? 'Hide retired plans' : 'Show retired plans'}
            </button>
          </div>

          {loading && <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">Loading...</p>}

          {!loading && loadError && (
            <div className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
              <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{loadError}</p>
              <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                This is a failure to load, not an empty set of scripts.
              </p>
            </div>
          )}

          {!loading && !loadError && scripts.length === 0 && (
            <div className="mt-[var(--s3)]">
              <p className="t-body text-[color:var(--bone-300)]">
                {showRetired ? 'No session plans yet.' : 'No session plans in the list.'}
              </p>
              {!showRetired && (
                <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                  Retired plans are kept and are not shown here. Show retired plans lists them.
                </p>
              )}
              <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                A workout template can be made into one: open the template and choose Make a session plan.
              </p>
              <Link href="/coach/workout-templates" className="btn btn--ghost mt-[var(--s3)]">
                Workout templates
              </Link>
            </div>
          )}

          <div className={wear('mt-[var(--s4)] grid gap-[var(--s4)] md:grid-cols-2', s.sheets)}>
            {scripts.map((script) => (
              <article
                key={script.script_id}
                className={wear('mat-leather--raised rounded-[var(--r-lg)] p-[var(--s4)]', `mat-leather--raised ${s.sheet}${openScriptId === script.script_id && !pastVersion ? ` ${s.up}` : ''}`)}
              >
                <div className="flex items-baseline justify-between gap-[var(--s3)]">
                  <h3 className="t-command text-[length:var(--t-md)]">{script.name}</h3>
                  <span className="plaque">{authoringStateWords(script.authoring_state)}</span>
                </div>
                <p className="t-label mt-[var(--s2)]">
                  {script.discipline}
                  {script.day_of_week ? ` -- ${script.day_of_week}` : ''}
                  {script.total_minutes === null ? '' : ` -- ${script.total_minutes} min`}
                </p>
                {script.theme.trim() !== '' && (
                  <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">{script.theme}</p>
                )}
                <p data-kept={plansContact(script.contact_structure, script.block_contact_levels) ? '' : undefined} className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                  {plannedContactWords(script.contact_structure, script.block_contact_levels)}
                </p>
                <button
                  type="button"
                  onClick={() => void openScript(script.script_id)}
                  // Not while a plan is being edited: opening a plan puts the form away and loses its
                  // changes (App Overwatch, A, on #2199).
                  disabled={saving || editing}
                  className="btn btn--ghost mt-[var(--s4)] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {openScriptId === script.script_id && !pastVersion ? 'Showing plan' : 'Open plan'}
                </button>
              </article>
            ))}
          </div>
        </section>

        {openScriptId !== null && (
          <section data-surface="kiosk" className={wear('mat-leather mt-[var(--s6)] rounded-[var(--r-lg)] p-[var(--s5)]', `mat-leather ${s.music}`)}>
            <h2 ref={detailHeadingRef} tabIndex={-1} className="t-command text-[length:var(--t-lg)]">
              {detail ? detail.name : 'Session plan'}
            </h2>

            {detailLoading && (
              <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">Loading the plan...</p>
            )}

            {!detailLoading && detailError && (
              <p role="alert" className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                {detailError}
              </p>
            )}

            {!detailLoading && !detailError && detail && (
              <>
                {pastVersion && (
                  <p role="status" className="t-body mt-[var(--s3)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.35)] bg-[rgba(0,0,0,.28)] px-[var(--s4)] py-[var(--s3)] text-[color:var(--brass-300)]">
                    {`Version ${detail.version}, as it was delivered. Read only: start, schedule or edit a plan from the list above.`}
                  </p>
                )}
                {detail.reset_protocol.trim() !== '' && (
                  <div className={wear('mt-[var(--s4)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]', s.reset)}>
                    <p className="t-label">Reset protocol</p>
                    <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">{detail.reset_protocol}</p>
                  </div>
                )}

                {detail.coach_priorities.trim() !== '' && (
                  <div className="mt-[var(--s3)]">
                    <p className="t-label">Priorities, in order</p>
                    <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">{detail.coach_priorities}</p>
                  </div>
                )}

                {/* Live delivery starts from the plan the coach is looking at.
                    The button only exists when the script has blocks -- the
                    server refuses a blockless start anyway; offering the
                    button just to show its refusal would be a fake control. */}
                {editNotice && (
                  <p role="status" className="t-body mt-[var(--s4)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.35)] bg-[rgba(0,0,0,.28)] px-[var(--s4)] py-[var(--s3)] text-[color:var(--brass-300)]">
                    {editNotice}
                  </p>
                )}

                {/* While the plan is being edited the start button is put
                    away: what it would start is the stored plan, not the one
                    on screen. */}
                {/* A retired plan is kept and can be read here. It offers one
                    thing: bringing it back. Start and Edit return with it. */}
                {!pastVersion && detail.authoring_state === 'retired' && (
                  <div className="mt-[var(--s4)]">
                    <p className="t-body text-[color:var(--bone-300)]">
                      This plan is retired. It is kept, and is left out of the list unless retired plans are shown.
                    </p>
                    <button
                      type="button"
                      onClick={() => void setPlanRetired(detail, false)}
                      disabled={saving}
                      className="btn mt-[var(--s3)] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Bring this plan back
                    </button>
                  </div>
                )}

                {!editing && !pastVersion && detail.authoring_state !== 'retired' && (
                  <div className="mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]">
                    {/* The class choice, repeated by the start it belongs to (CF-08): the picker
                        is at the top of the page, a long scroll above this button. */}
                    {detail.blocks.length > 0 && classChoice === undefined && (
                      <p className="t-body w-full text-[color:var(--brass-300)]">Choose the class at the top of the page to start.</p>
                    )}
                    {detail.blocks.length > 0 && classChoiceWords !== null && (
                      <p className="t-body w-full text-[color:var(--bone-300)]">
                        {`This session is for: ${classChoiceWords}. To change it, choose the class at the top of the page.`}
                      </p>
                    )}
                    {detail.blocks.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void startDelivery(detail.script_id)}
                        disabled={startBusyScriptId !== null || liveRunCheck !== 'checked' || saving || classChoice === undefined}
                        className={wear('btn px-[var(--s5)] py-[var(--s4)] text-[length:var(--t-md)] disabled:cursor-not-allowed disabled:opacity-60', `btn ${s.go}`)}
                      >
                        {startBusyScriptId === detail.script_id ? 'Starting...' : 'Start live delivery'}
                      </button>
                    )}
                    {/* OW27-29 A, "Class keeps the plan; Start runs it" (docs/current/OWNER_DECISIONS.md:1514-1523):
                        /schedule schedules a class that keeps this plan. Offered with or without blocks, to
                        plan ahead (the ruling's "Pros: Plan ahead"). */}
                    <button
                      type="button"
                      onClick={() => router.push(`/schedule?plan=${encodeURIComponent(detail.script_id)}`)}
                      disabled={startBusyScriptId !== null || saving}
                      className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Schedule a class
                    </button>
                    <button
                      type="button"
                      onClick={() => { setEditing(true); setEditNotice(''); setConfirmRetireId(null); }}
                      disabled={startBusyScriptId !== null || saving}
                      className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Edit minutes and titles
                    </button>
                    {detail.authoring_state === 'draft' && (
                      <button
                        type="button"
                        onClick={() => void markPlanReviewed(detail)}
                        disabled={startBusyScriptId !== null || saving}
                        className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Mark reviewed
                      </button>
                    )}
                    {confirmRetireId !== detail.script_id && (
                      <button
                        type="button"
                        onClick={() => { setConfirmRetireId(detail.script_id); setRetireError(''); }}
                        disabled={startBusyScriptId !== null || saving}
                        className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Retire this plan
                      </button>
                    )}
                  </div>
                )}
                {!editing && !pastVersion && confirmRetireId === detail.script_id && (
                  <div className="mt-[var(--s3)] space-y-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] p-[var(--s3)]">
                    <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                      Retire this plan? It leaves the plan list. It is kept, and you can bring it back.
                    </p>
                    <div className="flex flex-wrap gap-[var(--s3)]">
                      <button
                        type="button"
                        onClick={() => { setConfirmRetireId(null); void setPlanRetired(detail, true); }}
                        disabled={startBusyScriptId !== null || saving}
                        className="btn disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Yes, retire it
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRetireId(null)}
                        disabled={saving}
                        className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Keep it
                      </button>
                    </div>
                  </div>
                )}
                {retireError && (
                  <p role="alert" className={`mt-[var(--s3)] ${PLAIN_ALERT}`}>{retireError}</p>
                )}
                {!editing && startError && startErrorFor === detail.script_id && (
                  <p role="alert" className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                    {startError}
                  </p>
                )}

                <h3 className="t-command mt-[var(--s5)] text-[length:var(--t-md)]">The plan</h3>

                {editing && (
                  <>
                    <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
                      Save or cancel your changes to open another plan or start a class.
                    </p>
                    <SessionScriptEditor
                      key={detail.script_id}
                      script={detail}
                      onSaved={planSaved}
                      onCancel={() => setEditing(false)}
                      onBusyChange={setSaving}
                    />
                  </>
                )}

                {!editing && detail.blocks.length === 0 && (
                  <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
                    This plan has no blocks yet. It cannot be delivered live until it has blocks.
                  </p>
                )}

                {/* Named, because this page now holds more than one list and
                    an unlabelled one is indistinguishable to a screen reader
                    (and to a test) from any other. The name also states the
                    ordering the list actually carries: block_order, which is
                    the sequence a coach runs, NOT start offset -- two blocks
                    legitimately share an offset. */}
                {!editing && (
                <ol
                  aria-label="Session blocks, in the order they run"
                  className={wear('mt-[var(--s4)] flex flex-col gap-[var(--s3)]', s.cues)}
                >
                  {detail.blocks.map((block) => (
                    <li
                      key={block.block_id}
                      className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]"
                    >
                      <div className="flex flex-wrap items-baseline gap-[var(--s3)]">
                        <span className="plaque">{stepMinutesWords(block, holdsUnsetMinutes(detail.blocks))}</span>
                        <h4 className="t-command text-[length:var(--t-md)]">{block.block_label}</h4>
                        {NOTABLE_KINDS[block.block_kind] && (
                          <span className="t-label">{NOTABLE_KINDS[block.block_kind]}</span>
                        )}
                        {block.scale_level && (
                          <span className="t-label">Scale {block.scale_level}</span>
                        )}
                        {(block as Block).drill_withdrawn && (
                          <span className="t-label" data-testid="block-drill-withdrawn">withdrawn</span>
                        )}
                      </div>

                      {blockCoachingLines(
                        block,
                        block.drill_id !== null && blockNeedsDrillText(block)
                          ? drillTexts.get(block.drill_id) ?? { state: 'loading' }
                          : null,
                      ).map((line) => (
                        <p
                          key={`${block.block_id}-${line.label}`}
                          className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]"
                        >
                          <span className="t-label">{line.label}: </span>
                          {line.value}
                          {/* OW25-57: the per-field AI-draft mark, for coaches and admins (this page's gate). */}
                          {line.fromDrill && line.draft === true && (
                            <>
                              {' '}
                              <span className="badge badge--filed ml-[var(--s2)]"><i aria-hidden="true">◉</i>{AI_DRAFT_MARK}</span>
                            </>
                          )}
                          {line.fromDrill && line.draft === null && (
                            <>
                              {' '}
                              <span className="t-muted">({DRAFT_NOT_CHECKED})</span>
                            </>
                          )}
                        </p>
                      ))}
                    </li>
                  ))}
                </ol>
                )}

                {/* The plan's other formats, each opened in place (audit
                    2026-10-17 item 8), and said plainly whether an edit to the
                    blocks above reaches it (sessionScriptAuthoring.ts,
                    RENDERINGS FOLLOW THE BLOCKS). */}
                {detail.renderings.length > 0 && (
                  <section aria-labelledby="session-plan-other-formats" className="mt-[var(--s5)] space-y-[var(--s2)]">
                    <h4 id="session-plan-other-formats" className="t-label">Other formats of this plan</h4>
                    {detail.renderings.map((rendering) => (
                      <details
                        key={rendering.rendering_id}
                        className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.2)] px-[var(--s3)] py-[var(--s2)]"
                      >
                        <summary className="t-label min-h-[44px] cursor-pointer py-[var(--s3)]">
                          {renderingFormatWords(rendering.format)}
                        </summary>
                        <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                          {renderingOriginWords(rendering.format, rendering.generated_from_blocks)}
                        </p>
                        {(rendering.audience_note ?? '').trim() !== '' && (
                          <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                            <span className="t-label">For: </span>
                            {rendering.audience_note}
                          </p>
                        )}
                        {(rendering.body ?? '').trim() !== '' && (
                          <p className="t-body mt-[var(--s2)] whitespace-pre-wrap text-[color:var(--bone-200)]">{rendering.body}</p>
                        )}
                      </details>
                    ))}
                  </section>
                )}
              </>
            )}

            {/* What actually happened to this plan: the settled runs and the
                summary the coach recorded at finish. Deliberately outside the
                detail conditional -- the history read is its own request, and
                a failed plan read must not hide a history that loaded. */}
            <h3 className="t-command mt-[var(--s6)] text-[length:var(--t-md)]">Past deliveries</h3>

            {deliveriesState === 'loading' && (
              <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">Loading past deliveries...</p>
            )}

            {deliveriesState === 'unavailable' && (
              <p className="t-body mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                The delivery history could not be loaded. Deliveries may exist that are not shown --
                this is a failed read, not an empty history.
              </p>
            )}

            {deliveriesState === 'loaded' && deliveries.length === 0 && (
              <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
                No deliveries recorded for this plan yet. A session delivered live appears here once
                it is ended.
              </p>
            )}

            {deliveriesState === 'loaded' && deliveries.length > 0 && (
              <ul className="mt-[var(--s3)] flex flex-col gap-[var(--s3)]">
                {deliveries.map((run) => (
                  <li
                    key={run.run_id}
                    className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]"
                  >
                    <div className="flex flex-wrap items-baseline gap-[var(--s3)]">
                      <span className="plaque">{typeof run.delivered_on === 'string' ? formatCalendarDay(run.delivered_on.slice(0, 10)) : run.delivered_on}</span>
                      <span className="t-label">
                        {run.run_state === 'completed' && 'Completed'}
                        {run.run_state === 'abandoned' && 'Abandoned'}
                        {run.run_state === null && 'Recorded before live delivery tracking'}
                      </span>
                      {run.script_id ? (
                        <button
                          type="button"
                          className="btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60"
                          disabled={saving || editing}
                          aria-label={`Open plan version ${run.script_version}, as delivered ${typeof run.delivered_on === 'string' ? formatCalendarDay(run.delivered_on.slice(0, 10)) : run.delivered_on}`}
                          onClick={() => void openScript(run.script_id as string, { pastVersion: true })}
                        >
                          {`Open plan version ${run.script_version}`}
                        </button>
                      ) : (
                        <span className="t-label text-[color:var(--bone-400)]">Plan version {run.script_version}</span>
                      )}
                    </div>
                    {/* Only what the coach actually recorded. A null count is
                        "not stated", never rendered as zero. */}
                    {(run.blocks_completed !== null || run.athletes_present !== null || run.reset_protocol_used) && (
                      <p className="t-data mt-[var(--s2)] text-[color:var(--bone-300)]">
                        {run.blocks_completed !== null && `${run.blocks_completed} ${run.blocks_completed === 1 ? 'block' : 'blocks'} completed. `}
                        {run.athletes_present !== null && `${run.athletes_present} ${run.athletes_present === 1 ? 'athlete' : 'athletes'} present. `}
                        {run.reset_protocol_used && 'Reset protocol used.'}
                      </p>
                    )}
                    {(run.deviation_note ?? '').trim() !== '' && (
                      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                        <span className="t-label">Deviation: </span>{run.deviation_note}
                      </p>
                    )}
                    {(run.what_worked ?? '').trim() !== '' && (
                      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                        <span className="t-label">Worked: </span>{run.what_worked}
                      </p>
                    )}
                    {(run.what_did_not ?? '').trim() !== '' && (
                      <p className="t-body mt-[var(--s2)] text-[color:var(--bone-300)]">
                        <span className="t-label">Did not work: </span>{run.what_did_not}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* Every session the gym has ended, plain ones included (F-067). It is not shown over a
            live session, so it is mounted, and reads, again once a session ends here. */}
        {/* Disabled while a plan is being edited or saved, as "Open plan" is: opening would drop the edit. */}
        {stand ? <div className={`mat-leather ${s.done}`}>{finished}</div> : finished}
        </>)}

      {/* The four words, at the foot of the page — the same foot the
          approved boards put under every full screen. See WorkAxis. */}
      <WorkAxis />
      </div>
    </main>
  );
}

export default function CoachSessionScriptsPage() {
  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <CoachSessionScripts />
    </RoleSessionGate>
  );
}
