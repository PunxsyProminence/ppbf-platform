'use client';

import { Suspense, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';

import { useRoomLook } from '@/components/look/roomLook';
import RoleSessionGate from '@/components/RoleSessionGate';
import GymTvPanel from '@/components/GymTvPanel';
import { ColleagueBehaviourWindows } from '@/components/BehaviourSampleWindow';
import { COACH_TILES_REFRESH_MS } from '@/components/CoachLiveTiles';
import PainReportsPanel from '@/components/PainReportsPanel';
import SaveQueueNotice from '@/components/SaveQueueNotice';
import SessionScriptLiveDelivery, { RUN_GONE } from '@/components/SessionScriptLiveDelivery';
import { SessionContactLevelsOutcome, type SettledContactLevels } from '@/components/SessionContactLevels';
import SessionClassPicker, { type ClassChoiceInfo } from '@/components/SessionClassPicker';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateTime } from '@/src/lib/gymTime';
import { fetchOwnLiveRun, startClassSession, startRefusalWords } from '@/src/client/startClassSession';
import { classPlanStart, defaultClassChoice, type ClassChoice, type TieableClassView } from '@/src/shared/sessionClassChoice';
import type { LiveSessionScriptRun } from '@/src/server/pilot/sessionScriptRuns';
import { painTileRead, usePainReports, type PainReportsRead } from '@/components/usePainReports';
import { prepareSaveQueue, saveQueueGeneration, subscribeSaveQueue } from '@/src/lib/saveQueue';
import { readGymTabletSignedOutAt } from '@/src/lib/gymTabletMark';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import own from './ClassScreen.module.css';

// THE CLASS SCREEN (lane U2-6a; app scrub AS-6; Overwatch GO 6a, Q4 = A, Q5 = A, Q6 = A, Q8 = A).
//
// One screen for running tonight's class on the gym floor tablet:
//   - no live session: today's classes (the picker Session Plans uses) and one Start, which starts
//     a session tied to the chosen class or open gym. ?class=<id> chooses that class when it is one
//     of today's free classes. A class scheduled with a plan runs its newest version, named in one
//     line under the picker; a retired plan, or one with no blocks, starts the session without it
//     and the line says so (OW27-29 A, "Class keeps the plan; Start runs it"; App Overwatch
//     7215533652 on #2189). Session Plans' own start is unchanged;
//   - a live session: the live console (SessionScriptLiveDelivery, moved here from Session Plans)
//     and Gym TVs (GymTvPanel), so the coach sends the session to a TV from the same screen.
// While a session is live the pain list shows under the console and Gym TVs (lane U2-6b-2;
// QH = B on #2023): one read of the pain feed, every two minutes (6b Q4 = A, on #2005), draws
// the list and the console's pain tile, so the two read the same rows over the same window
// (Overwatch's 6b ruling).
//
// THE SERVER DECIDES. The first question is the same one Session Plans asks: does this coach
// already have a session in progress? A failed read is its own state -- "a session may exist that
// is not shown" -- never "no session", and Start waits for it.

/** Shown when ?class=<id> names a class that is not one of today's free classes (Q4 = A). */
const CLASS_NOT_FREE = "That class is not one of today's free classes.";
/** Session Plans' words for a start that found a session already running (unchanged). */
const RESTORED = 'You already had a session in progress. It has been restored, not restarted.';

/** An earlier session's finish that landed while this screen was about another (SP-14). */
interface EarlierSettle {
  readonly runId: string;
  readonly line: string;
  readonly levels: SettledContactLevels | null;
}
/** What the screen is about while a start is on its way: no run id is this. */
const A_START_IN_FLIGHT = '(a start in flight)';
/** This screen's TV switch, named for Gym TVs below it (lane U2-6a). */
const CLASS_SCREEN_TV_SWITCH = { name: 'Allow on a TV', place: 'above' } as const;

/** The one pain read, made only while a session is live (it mounts with the console). */
function LiveSessionPainRead({ children }: { children: (read: PainReportsRead) => ReactNode }) {
  // The gym floor tablet: the read asks for no notes, so no note text or admin-only marker
  // reaches this screen at all (Jason's Q11, OD-2026-11-23-006, "A: Keep them off").
  const read = usePainReports({ refreshMs: COACH_TILES_REFRESH_MS, withNotes: false });
  return <>{children(read)}</>;
}

function ClassScreen() {
  const newLook = useRoomLook('classTimer') === 'new';
  const params = useSearchParams();
  const wantedClass = params.get('class');
  // Session Plans and the coach home send ?restored=1 when the start they made found a session
  // already running: it is that one shown here, and the screen says it was not restarted.
  const restored = params.get('restored') === '1';

  // liveRun is the run this page mounted the console with (it keys the console); reportedRun is
  // the latest the console has told the page, which can differ when the console adopts another
  // live run in place. Gym TVs reads the latest, so it never works from an older copy.
  const [liveRun, setLiveRunState] = useState<LiveSessionScriptRun | null>(null);
  const [reportedRun, setReportedRun] = useState<LiveSessionScriptRun | null>(null);
  // The session this screen is about: the run it shows, or the last one it showed once that has
  // gone, or a start in flight. Set as each change is asked for, never after a render. A finish's
  // answer can land from a console that has gone (a kept finish sent again): for any other run it
  // is an earlier session's (SP-14; OVERWATCH 7419556953 on #2432; reviewer A).
  const screenRunId = useRef<string | null>(null);
  const shownRun = reportedRun ?? liveRun;
  const [liveRunCheck, setLiveRunCheck] = useState<'loading' | 'checked' | 'unavailable'>('loading');
  const [notice, setNotice] = useState('');
  // What the settled session's contact levels answered (lane SP14), shown under its line until the
  // next session; null when the finish sent no levels. The lines are about the session that line
  // names, whenever its answer lands.
  const [settledLevels, setSettledLevels] = useState<SettledContactLevels | null>(null);
  // An earlier session's finish that landed while a newer session is on the screen: its own line
  // and its levels' lines, above the newer session's console, which stays. Until the next start.
  const [earlierSettled, setEarlierSettled] = useState<readonly EarlierSettle[]>([]);
  // The settle the "This session was recorded ..." line is about, as an earlier session's would
  // read. If the screen then shows another session with no start between (Gym TVs' re-check found
  // one), that line and its lines move above the console as an earlier session's, until the next
  // start, so nothing above a live console reads as about it (reviewer on 5556e84).
  const lastSettled = useRef<{ readonly runId: string; readonly said: string; readonly earlier: EarlierSettle | null } | null>(null);
  const clearSettled = useCallback(() => {
    lastSettled.current = null;
    setSettledLevels(null);
  }, []);
  const setLiveRun = useCallback((run: LiveSessionScriptRun | null) => {
    const last = lastSettled.current;
    // Any run shown ends what the line is about here: the same run shown again (a late answer that
    // still has it live) is no longer settled on this screen, and a re-check that then finds none
    // says so as before (reviewer on e3a0183d).
    if (run && last) {
      lastSettled.current = null;
      if (last.runId !== run.run_id) {
        const { earlier } = last;
        if (earlier) setEarlierSettled((list) => [...list.filter((entry) => entry.runId !== earlier.runId), earlier]);
        setSettledLevels(null);
        setNotice((current) => (current === last.said ? '' : current));
      }
    }
    if (run) screenRunId.current = run.run_id;
    setLiveRunState(run);
    setReportedRun(null);
  }, []);
  // They name members and carry P22's words: any drop of the save queue (a sign-out, another
  // account, a 401) takes them off the screen at once, as the queue's own words go (a shared floor
  // tablet; SessionRunPresence does the same). The queue's sign-out watch starts when this screen
  // opens, not only with a live console: after a reload with no session live, the lines read back
  // from what is stored would otherwise stay when someone signs in from another tab (lane LIVESESS-1
  // PR b, 31A-F2; OVERWATCH GO on #2709).
  useEffect(() => {
    prepareSaveQueue();
  }, []);
  // The "This session was recorded ..." line names no member and stays while no session is shown;
  // its lines never come back. If another session is then shown, it goes with no lines, as a drop
  // takes an earlier session's line and lines away.
  // Bumped with them: the open behaviour windows name athletes too, so that block starts again, empty.
  const [namesForgotten, setNamesForgotten] = useState(0);
  const forgetSettledLines = useCallback(() => {
    setNamesForgotten((count) => count + 1);
    const last = lastSettled.current;
    if (last) lastSettled.current = { ...last, earlier: null };
    setSettledLevels(null);
    setEarlierSettled([]);
  }, []);
  useEffect(() => {
    let seen = saveQueueGeneration();
    return subscribeSaveQueue(() => {
      if (saveQueueGeneration() === seen) return;
      seen = saveQueueGeneration();
      forgetSettledLines();
    });
  }, [forgetSettledLines]);
  // The queue's watch is armed only once it has confirmed who is signed in; until then (its first
  // check could not answer), this screen watches the device itself: a sign-in or sign-out mark written
  // since it opened (this tab or another), or the role session cleared, takes the lines off too
  // (reviewer A on #2709, finding 1).
  useEffect(() => {
    let mark = readGymTabletSignedOutAt();
    const check = () => {
      const now = readGymTabletSignedOutAt();
      if (now === mark && getRoleSessionSnapshot()) return;
      mark = now;
      forgetSettledLines();
    };
    window.addEventListener('storage', check);
    const offRole = subscribeRoleSession(check);
    return () => {
      window.removeEventListener('storage', check);
      offRole();
    };
  }, [forgetSettledLines]);
  // The words said after a start about what started (below), and the class they were said for:
  // they go if the session is tied to another class or untied, as they would then read as untrue
  // (reviewer Q on #2259).
  const startedNote = useRef<{ text: string; classId: string } | null>(null);
  const onRunChange = useCallback((run: LiveSessionScriptRun) => {
    screenRunId.current = run.run_id;
    setReportedRun(run);
    const said = startedNote.current;
    if (said && run.class_id !== said.classId) {
      startedNote.current = null;
      setNotice((current) => (current === said.text ? '' : current));
    }
  }, []);
  // Bumped when Gym TVs sends, takes off or changes a TV, so the console reads TV status again
  // (Overwatch Q10 = A: no timer).
  const [tvChanges, setTvChanges] = useState(0);

  // After a reload or a return with no session live (lane FLOOR-1, 27D-F5; Q2 A on #2644): what End
  // session answered for this coach's last session, read back from what is stored, shown as a fresh
  // finish shows it until the next start. Only while nothing else is on the screen: a start made, a
  // session shown, a finish answered here or a drop of the save queue while it was read leaves it unshown.
  // A read that fails adds nothing.
  const showStoredFinish = useCallback(async () => {
    const generation = saveQueueGeneration();
    let finish: Record<string, unknown> | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/session-scripts/runs?finish_answer=latest`, { credentials: 'include' });
      if (!response.ok) return;
      finish = ((await response.json().catch(() => null)) as { finish?: Record<string, unknown> | null } | null)?.finish ?? null;
    } catch {
      return;
    }
    if (!finish || typeof finish.run_id !== 'string' || (finish.run_state !== 'completed' && finish.run_state !== 'abandoned')) return;
    if (screenRunId.current !== null || lastSettled.current || saveQueueGeneration() !== generation) return;
    const names = finish.names && typeof finish.names === 'object' ? (finish.names as Record<string, string>) : {};
    const levels: SettledContactLevels = {
      answer: {
        contact_levels: finish.contact_levels,
        medical_restriction_notes: finish.medical_restriction_notes,
        ...('app_notes' in finish ? { app_notes: finish.app_notes } : {}),
      },
      names,
    };
    // Read back later, so the line says when it ended (reviewer A): it may be hours or days ago.
    const ended = typeof finish.ended_at === 'string' ? formatGymDateTime(finish.ended_at) : null;
    const recorded = `recorded as ${finish.run_state}${ended ? ` when it ended on ${ended}` : ''}. `
      + 'It is settled and can no longer be changed from this screen.';
    lastSettled.current = {
      runId: finish.run_id,
      said: `This session was ${recorded}`,
      earlier: { runId: finish.run_id, line: `An earlier session was ${recorded}`, levels },
    };
    setSettledLevels(levels);
    setNotice(`This session was ${recorded}`);
  }, []);

  const loadLiveRun = useCallback(async () => {
    try {
      const run = await fetchOwnLiveRun();
      setLiveRun(run);
      setLiveRunCheck('checked');
      if (run && restored) setNotice(RESTORED);
      if (!run) void showStoredFinish();
    } catch {
      setLiveRunCheck('unavailable');
    }
  }, [restored, setLiveRun, showStoredFinish]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadLiveRun();
  }, [loadLiveRun]);

  // The class the session is for (D4, OD-2026-10-21-002), as Session Plans keeps it: undefined
  // until chosen when the picker cannot choose; a default is worked out again at Start.
  const [classChoice, setClassChoice] = useState<ClassChoice>(undefined);
  const classPick = useRef<{ picked: boolean; classes: readonly TieableClassView[] }>({ picked: false, classes: [] });
  // The same list as state, so the plan line follows the list as well as the choice.
  const [pickedClasses, setPickedClasses] = useState<readonly TieableClassView[]>([]);
  const keepPick = useCallback((pick: { picked: boolean; classes: readonly TieableClassView[] }) => {
    classPick.current = pick;
    setPickedClasses(pick.classes);
  }, []);
  // Bumped to remount the picker, which reads today's classes again.
  const [classReads, setClassReads] = useState(0);
  const [classNote, setClassNote] = useState('');
  // ?class=<id>: applied once, to the first list the picker reads; after that the coach's picks rule.
  const preselect = useRef<'pending' | 'applied' | 'done'>(wantedClass ? 'pending' : 'done');
  // After a superseded refusal the coach chooses again (App Overwatch 7215533652 on #2189, accepting
  // "Today's classes are read again, the coach chooses again, and one more press starts"): the
  // re-read list's clock default does not choose for them, as it could be another class than the
  // one they chose (reviewers N and O on #2241). Until their own pick, nothing is chosen, and the
  // picker says "Choose the class, or No class, to start."
  const choosesAgain = useRef(false);
  const onClassChoice = useCallback((choice: ClassChoice, info: ClassChoiceInfo) => {
    if (!info.picked && choosesAgain.current) {
      keepPick(info);
      setClassChoice(undefined);
      return;
    }
    if (info.picked) choosesAgain.current = false;
    if (!info.picked && preselect.current === 'pending') {
      const named = info.classes.find((item) => item.class_id === wantedClass && !item.held_by_other_session);
      if (named) {
        preselect.current = 'applied';
        keepPick({ picked: true, classes: info.classes });
        setClassChoice(named.class_id);
        return;
      }
      preselect.current = 'done';
      // With no class today the picker already says so; the note is for a list that has others.
      if (info.classes.length > 0) setClassNote(CLASS_NOT_FREE);
    } else if (!info.picked && preselect.current === 'applied') {
      // The picker's clock default does not replace the class the link named.
      return;
    }
    if (info.picked) preselect.current = 'done';
    keepPick(info);
    setClassChoice(choice);
  }, [wantedClass, keepPick]);
  const resetClassChoice = useCallback(() => {
    preselect.current = 'done';
    choosesAgain.current = false;
    keepPick({ picked: false, classes: [] });
    setClassChoice(undefined);
    setClassNote('');
  }, [keepPick]);
  const planLine = classPlanStart(pickedClasses.find((item) => item.class_id === classChoice)).line;

  // Gym TVs was told the session is not live (it ended elsewhere, or was replaced). Ask the server
  // which session is live now. None: the console goes, and the screen says why, in the console's
  // own words. A failed re-read leaves the screen as it was; Gym TVs shows what it was refused.
  const recheckLiveRun = useCallback(async () => {
    let run: LiveSessionScriptRun | null;
    try {
      run = await fetchOwnLiveRun();
    } catch {
      return;
    }
    if (run) {
      setLiveRun(run);
      return;
    }
    // None live, and the screen already says the session it showed was settled here (a re-check on
    // its way when that settle landed): the line and its lines stay (lane SP14).
    if (lastSettled.current) return;
    setLiveRun(null);
    resetClassChoice();
    clearSettled();
    setNotice(RUN_GONE);
  }, [resetClassChoice, setLiveRun, clearSettled]);

  // One start per press: the busy state disables the button only after a render, so the in-flight
  // mark is a ref. The start is the shared one (src/client/startClassSession.ts).
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
  const inFlight = useRef(false);
  const start = useCallback(async () => {
    if (inFlight.current || classChoice === undefined) return;
    if (!classPick.current.picked) {
      const now = defaultClassChoice(classPick.current.classes, Date.now());
      if (now !== classChoice) {
        setClassChoice(now);
        setStartError('The class under way has changed since this page opened. Check the class above, then start again.');
        return;
      }
    }
    // A class's plan is resolved by the server when Start is committed, not taken from this list:
    // a plan retired, brought back or given its first blocks while the screen stayed open would
    // otherwise start the wrong way (Codex P1 on #2241; App Overwatch 7229515935). The newest
    // version runs, or none when it is retired or has no blocks (OW27-29 A; App Overwatch
    // 7215533652, Q2 and Q3). The line the coach read is kept to compare with what started.
    const lineAtPress = classPlanStart(classPick.current.classes.find((item) => item.class_id === classChoice)).line;
    inFlight.current = true;
    setStarting(true);
    setStartError('');
    setNotice('');
    clearSettled();
    setEarlierSettled([]);
    // From the press on, this screen is about the session being started: a finish for the last
    // one that lands meanwhile is an earlier session's (reviewer A). A start refused leaves it so.
    screenRunId.current = A_START_IN_FLIGHT;
    try {
      const outcome = await startClassSession({ scriptId: null, classId: classChoice, classPlan: classChoice !== null });
      if ((outcome.kind === 'started' || outcome.kind === 'already_live') && outcome.run) {
        setLiveRun(outcome.run);
        setLiveRunCheck('checked');
        if (outcome.kind === 'already_live') {
          // Found after a lost answer (FLOOR-1, 27D-F4): this press may have started it, so not "restored".
          setNotice(outcome.recovered ? 'Your session is live.' : RESTORED);
        } else if (outcome.classPlan) {
          // What started, in the same words, when it is not what the line said: the line goes with
          // the picker once the session is live (Q2 A: "the screen says" it starts without the plan).
          const started = classPlanStart({ plan: outcome.classPlan }).line;
          if (started && started !== lineAtPress && classChoice) {
            startedNote.current = { text: started, classId: classChoice };
            setNotice(started);
          }
        }
        return;
      }
      setStartError(startRefusalWords(outcome));
      // The plan was replaced between the read and Start: no retry (startClassSession.ts:1-5).
      // Today's classes are read again, the coach chooses again, and one more press starts
      // (App Overwatch 7215533652 on #2189).
      if (outcome.kind === 'refused' && outcome.code === 'SESSION_SCRIPT_SUPERSEDED') {
        resetClassChoice();
        choosesAgain.current = true;
        setClassReads((count) => count + 1);
      }
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  }, [classChoice, setLiveRun, resetClassChoice, clearSettled]);

  return (
    <main className="room room--floor min-h-screen bg-[var(--hide-950)] px-[var(--s5)] py-[var(--s6)] text-[color:var(--bone-200)]">
      <div className={newLook ? own.screen : 'mx-auto max-w-5xl'}>
        <header className={newLook ? own.top : 'border-b-[3px] border-[color:var(--brass-700)] pb-[var(--s5)]'}>
          <p className="t-eyebrow">Coach Workspace</p>
          <h1 className="t-command mt-[var(--s3)] text-[length:var(--t-2xl)]">Class screen</h1>
        </header>

        {liveRunCheck === 'loading' && (
          <p className="t-body mt-[var(--s5)] text-[color:var(--bone-300)]">Checking for a session in progress...</p>
        )}

        {liveRunCheck === 'unavailable' && (
          <div role="alert" className="mt-[var(--s5)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
            <p className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
              Whether you have a session in progress could not be checked. A live session may exist
              that is not shown here -- reload to try again. Starting is disabled until this check
              succeeds, so a second session cannot be opened over a running one blindly.
            </p>
          </div>
        )}

        {/* An earlier session's finish that landed while this one is on the screen (SP-14): its line
            and its levels' lines, information on mat-paper, until the next start. */}
        <div role="status" data-surface="kiosk" data-testid="earlier-settled-region">
          {earlierSettled.map((earlier) => (
            <div key={earlier.runId}>
              <div className="mat-paper mt-[var(--s5)] rounded-[var(--r-md)] p-[var(--s3)]" data-testid="earlier-settled">
                <p className="t-body">{earlier.line}</p>
              </div>
              {earlier.levels && <SessionContactLevelsOutcome settled={earlier.levels} />}
            </div>
          ))}
        </div>

        {/* A status region that stays on the page while its words come and go, so a notice is
            announced when it appears, as the Start section goes (reviewer Q on #2259). */}
        <div role="status">
          {notice && (
            <p className="t-body mt-[var(--s5)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.35)] bg-[rgba(0,0,0,.28)] px-[var(--s4)] py-[var(--s3)] text-[color:var(--brass-300)]">
              {notice}
            </p>
          )}
        </div>

        {/* Under the "This session was recorded ..." line: P22's words, the members no longer marked
            here and the P14 notes the finish answered (lane SP14). Information only. */}
        {!liveRun && settledLevels && <SessionContactLevelsOutcome settled={settledLevels} />}

        {/* The live-floor saves this page keeps (W4 item 7): on the page, not in the console, so
            their words stay when a session ends while one still waits. */}
        <SaveQueueNotice />

        {liveRun && (
          <LiveSessionPainRead>
            {(painRead) => (
              <>
                <div className="mt-[var(--s5)]">
                  <SessionScriptLiveDelivery
                    key={liveRun.run_id}
                    initialRun={liveRun}
                    painFeed={painTileRead(painRead)}
                    tvStatusRefresh={tvChanges}
                    // Every run the console adopts is the page's too, so Gym TVs below never works
                    // from an older copy of the switch or of which run is live.
                    onRunChange={onRunChange}
                    onSettled={(settled, current) => {
                      const recorded = `recorded as ${settled.run_state === 'abandoned' ? 'abandoned' : 'completed'}. `
                        + 'It is settled and can no longer be changed from this screen.';
                      // An earlier session's: the session on the screen stays. Wording PROPOSED
                      // (Jason's to change; OVERWATCH 7419556953). Each earlier session keeps its own
                      // line and lines; the same run settling again replaces its own. A console that
                      // has taken another run over in place says so with the settle (current: false),
                      // before its onRunChange effect reaches this page (reviewer on 5556e84).
                      const earlier: EarlierSettle = {
                        runId: settled.run_id, line: `An earlier session was ${recorded}`, levels: settled.levels ?? null,
                      };
                      if (!current || settled.run_id !== screenRunId.current) {
                        setEarlierSettled((list) => [...list.filter((entry) => entry.runId !== settled.run_id), earlier]);
                        return;
                      }
                      setLiveRun(null);
                      resetClassChoice();
                      setSettledLevels(settled.levels ?? null);
                      setNotice(`This session was ${recorded}`);
                      lastSettled.current = { runId: settled.run_id, said: `This session was ${recorded}`, earlier };
                    }}
                    onRunGone={(message) => {
                      setLiveRun(null);
                      resetClassChoice();
                      clearSettled();
                      setNotice(message);
                    }}
                  />
                </div>
                <div className="mt-[var(--s6)]">
                  <GymTvPanel
                    liveRun={{ run_id: (shownRun ?? liveRun).run_id, show_on_wall: (shownRun ?? liveRun).show_on_wall }}
                    liveRunKnown
                    // The live run read is the coach's own (getLiveRunForCoach), so this is the
                    // signed-in coach: "your session" is said honestly.
                    coachAccountId={(shownRun ?? liveRun).delivered_by_account_id}
                    onRunStale={recheckLiveRun}
                    onTvsChanged={() => setTvChanges((count) => count + 1)}
                    tvSwitch={CLASS_SCREEN_TV_SWITCH}
                  />
                </div>
                {/* Under Gym TVs (QH = B on #2023): the top row's tile already shows the count, so up
                    to 50 cards never push the TV controls off screen. No floor board on this screen:
                    "Record What You Did" is the panel's link. The read is every two minutes
                    (COACH_TILES_REFRESH_MS), which the panel's line under an empty list says. */}
                <div className="mt-[var(--s6)]">
                  {/* The floor tablet: no athlete's note is drawn here (DR-25, PR 3 reviewer B). */}
                  <PainReportsPanel read={painRead} boardShown={false} readsEveryTwoMinutes showsNotes={false} />
                </div>
              </>
            )}
          </LiveSessionPainRead>
        )}

        {/* With the live-session check failed, Start shows but stays off, as the alert above says. */}
        {!liveRun && liveRunCheck !== 'loading' && (
          <section aria-label="Start a session" className={newLook ? `mat-paper ${own.start}` : 'mt-[var(--s6)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.35)] bg-[var(--hide-950)] p-[var(--s5)]'}>
            <SessionClassPicker key={classReads} value={classChoice} onChange={onClassChoice} holding={starting} />
            {/* A status region that stays while the line comes and goes, so the line is announced
                when it appears, not only when it changes (reviewer O on #2241). */}
            <div role="status">
              {planLine && <p className="t-body mt-[var(--s3)] text-[color:var(--brass-300)]">{planLine}</p>}
            </div>
            {classNote && <p role="status" className="t-body mt-[var(--s3)] text-[color:var(--brass-300)]">{classNote}</p>}
            <div data-own={newLook ? '' : undefined}>
            <button
              type="button"
              onClick={() => void start()}
              disabled={starting || liveRunCheck !== 'checked' || classChoice === undefined}
              className={newLook ? own.plate : 'btn mt-[var(--s4)] px-[var(--s5)] py-[var(--s4)] text-[length:var(--t-md)] disabled:cursor-not-allowed disabled:opacity-60'}
            >
              {starting ? 'Starting...' : 'Start'}
            </button>
            </div>
            {startError && (
              <p role="alert" className="mt-[var(--s3)] rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
                {startError}
              </p>
            )}
          </section>
        )}

        {/* A coach with no session of their own joins a colleague's behaviour window here (SHADOW-JOIN-1). It reads
            nothing until asked. Not beside a live session: its athletes' panels list the same windows, and two
            panels on one window would file a tap over an earlier chance. */}
        {!liveRun && liveRunCheck === 'checked' && <ColleagueBehaviourWindows key={namesForgotten} />}
      </div>
    </main>
  );
}

export default function CoachClassPage() {
  return (
    // Overwatch Q8 = A: a new gate on a new page, copied from Session Plans.
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      {/* useSearchParams needs a Suspense boundary to prerender (as app/admin/calibration/review). */}
      <Suspense fallback={null}>
        <ClassScreen />
      </Suspense>
    </RoleSessionGate>
  );
}
