import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import {
  AlertRow,
  Bag,
  BoardMessage,
  BrassButton,
  ChalkTray,
  CheckBeforeContact,
  ClassBoard,
  ConnectionStrip,
  Dial,
  NameTag,
  PinnedNotice,
  Rack,
  SafetyTag,
  StepLine,
  StepNow,
  Stopwatch,
  type CheckState,
  type Pending,
  type ClockFace,
  type DialReading,
  type LastKnown,
  type StripState,
  type TrayStep,
  W,
  boardSaying,
} from './index';

/**
 * The specimen page, design-system/components/class-board.html, drawn from
 * these parts so it cannot drift from them. Regenerate with
 *   npx tsx apps/web/scripts/build-class-board-specimen.tsx
 * and classBoard.test.tsx fails if the committed page is out of step.
 *
 * Sample data only. The people and times are made up; the steps are the
 * week 1 Monday workout the design was drawn with (docs/lane-briefs/chalkboard/D.json),
 * except step 6, swapped for a made-up sparring step with no set minutes.
 * Where a clock shows rounds, it stands for the round timer the coach set
 * (ruling 10); plan steps hold no rounds.
 */
const STEPS: { name: string; min: number | null; contact: string }[] = [
  { name: 'General Movement Warm-Up', min: 5, contact: 'none' },
  { name: 'Stance width and weight distribution with static holds', min: 9, contact: 'none' },
  { name: 'Neck mobility and chin tuck position with mirror work', min: 7, contact: 'none' },
  { name: 'High guard positioning and elbow placement with partner checks', min: 8, contact: 'light_technical' },
  { name: 'Breath control during static holds', min: 8, contact: 'none' },
  { name: 'Sparring', min: null, contact: 'controlled_sparring' },
  { name: 'Cool-Down Walk and Breathe', min: 3, contact: 'none' },
];
const CUE = 'Demonstrate for 1 minute then give each partner 3 minutes holding guard with 1 minute to switch; check one hand or elbow position per short hold.';
/* 5:42 PM at the gym (America/New_York), a made-up time. */
const LAST_GOOD = '2026-12-14T22:42:00Z';
/* 5:30 PM at the gym, the made-up class time. */
const CLASS_AT = '2026-12-14T22:30:00Z';
const SPAR_CUE = 'You pick who spars. You set the rounds and you stop them.';
const LOOK = 'Lead hand at cheek/eyebrow height, elbow in front of the ribs, not flared';

const NOOP = () => undefined;

/* The room: twelve made-up names, as in the design. Dee has a USA Boxing restriction, Jax a training hold. */
type Person = { n: string; here: boolean; flag?: 'restriction' | 'hold' };
const PEOPLE: Person[] = [
  { n: 'Ace', here: true }, { n: 'Bo', here: true }, { n: 'Cruz', here: true }, { n: 'Dee', here: true, flag: 'restriction' },
  { n: 'Eli', here: true }, { n: 'Finn', here: true }, { n: 'Gia', here: true }, { n: 'Huck', here: true },
  { n: 'Ivy', here: false }, { n: 'Jax', here: false, flag: 'hold' }, { n: 'Kit', here: false }, { n: 'Lou', here: false },
];
/* Sixteen names, eight of them flagged: every flagged name must still be reachable. */
const MANY: Person[] = ['Ace', 'Bo', 'Cruz', 'Dee', 'Eli', 'Finn', 'Gia', 'Huck', 'Ivy', 'Jax', 'Kit', 'Lou', 'Mo', 'Nia', 'Oz', 'Pip'].map((n, i) => ({
  n,
  here: i % 4 !== 3,
  flag: i < 8 ? (i % 2 ? 'hold' : 'restriction') : undefined,
}));
/* The third is 90 letters: longer than four lines, so it ends in "..." and the press shows it whole. */
const NOTICES = ['Tournament prep starts Monday', 'New equipment arriving Thursday', 'Gym closed Sunday for maintenance. Open gym moves to Saturday 10 AM, coaches on the floor.'];
const LAST_KNOWN: LastKnown = { at: LAST_GOOD, stopped: ['Dee'], held: ['Jax'] };
/* The eight flagged names of MANY, as last known: the widest header the board can get. */
const MANY_KNOWN: LastKnown = { at: LAST_GOOD, stopped: MANY.filter((p) => p.flag === 'restriction').map((p) => p.n), held: MANY.filter((p) => p.flag === 'hold').map((p) => p.n) };
/* A day with no class: the gym's own saying, picked as the members' chalkboard picks it (library unread here). */
const SAYING = boardSaying(null, 'class-board-specimen');

type Reads = 'ok' | 'failed';
function Safety({ people, reads, known }: { people: Person[]; reads: Reads; known?: LastKnown }) {
  if (reads === 'failed') return <SafetyTag kind="notRead" what="both" lastKnown={known ?? LAST_KNOWN} onPress={NOOP} />;
  return (
    <>
      <SafetyTag kind="restriction" names={people.filter((p) => p.flag === 'restriction').map((p) => p.n)} onPress={NOOP} />
      <SafetyTag kind="hold" names={people.filter((p) => p.flag === 'hold').map((p) => p.n)} onPress={NOOP} />
    </>
  );
}
function RackOf({ people, reads, pending = {} }: { people: Person[]; reads: Reads; pending?: Record<string, Pending> }) {
  return (
    <Rack here={reads === 'failed' ? null : people.filter((p) => p.here).length} of={reads === 'failed' ? null : people.length}>
      {people.map((p) => (
        <NameTag key={p.n} name={p.n} saved={p.here} pending={pending[p.n]} flag={p.flag ?? null} flagsRead={reads === 'ok'} onPress={NOOP} />
      ))}
    </Rack>
  );
}
function Dials({ reads, people }: { reads: Reads; people: Person[] }) {
  const r = (value: number, of: number): DialReading => (reads === 'failed' ? { state: 'notRead' } : { state: 'read', value, of });
  return (
    <div className="cb-dials">
      <Dial label="Here" reading={r(people.filter((p) => p.here).length, people.length)} onPress={NOOP} />
      <Dial label="Seats" reading={r(people.length, 16)} onPress={NOOP} />
      <Dial label="Readings" reading={r(8, people.length)} onPress={NOOP} />
    </div>
  );
}
const tray = (now: number): TrayStep[] => STEPS.map((s, i) => ({ name: s.name, state: i < now ? 'reached' : i === now ? 'now' : 'ahead' }));
const next = (i: number) => (STEPS[i + 1] ? { name: STEPS[i + 1].name, minutes: STEPS[i + 1].min } : null);

function Room({ id, caption, live, board, face, paused, stale, go, rack, shelf }: { id: string; caption: string; live: boolean; board: ReactNode; face: ClockFace; paused?: boolean; stale?: boolean; go: ReactNode; rack?: ReactNode; shelf?: ReactNode }) {
  return (
    <section className={`cb cb-room spec-full${live ? ' cb-room--live' : ''}`} id={id} aria-label={caption}>
      <div className="cb-room__main">
        {board}
        <div className="cb-side">
          <Stopwatch face={face} paused={paused} stale={stale ? { at: LAST_GOOD } : undefined} onPress={NOOP} />
          {rack}
        </div>
      </div>
      <footer className="cb-shelf">
        <Stopwatch face={face} paused={paused} stale={stale ? { at: LAST_GOOD } : undefined} variant="bar" onPress={NOOP} />
        {shelf}
        {go}
      </footer>
    </section>
  );
}

function Running({ id, caption, i, face, pace, paused, stale, bare, alert, strip, reads = 'ok', known = LAST_KNOWN }: { id: string; caption: string; i: number; face: ClockFace; pace?: string; paused?: boolean; stale?: boolean; bare?: boolean; alert?: boolean; strip?: StripState; reads?: Reads; known?: LastKnown }) {
  const s = STEPS[i];
  /* Check before contact: on a step with contact, the caller names who is stopped for its level and who is held. */
  const check: CheckState | null = bare || s.contact === 'none' ? null : reads === 'failed' ? { kind: 'failed', what: 'both', lastKnown: known } : { kind: 'read', stopped: s.contact.endsWith('sparring') ? ['Dee'] : [], held: ['Jax'], notHere: ['Jax'] };
  const last = i === STEPS.length - 1;
  return (
    <Room
      id={id}
      caption={caption}
      live
      face={face}
      paused={paused}
      stale={stale}
      board={
        <ClassBoard
          title="Week 1 Monday"
          safety={bare ? undefined : <Safety people={PEOPLE} reads={reads} known={known} />}
          alert={alert || reads === 'failed' ? <AlertRow alert={{ kind: 'pain', who: 'Cruz' }} failed={reads === 'failed' ? { at: LAST_GOOD } : undefined} onOpen={NOOP} /> : undefined}
          strip={strip ? <ConnectionStrip state={strip} onRetry={NOOP} /> : undefined}
          tray={<ChalkTray steps={tray(i)} />}
        >
          <StepNow
            index={i}
            total={STEPS.length}
            name={s.name}
            contact={bare ? undefined : s.contact}
            pace={pace}
            lastRead={stale ? { at: LAST_GOOD, onRetry: NOOP } : undefined}
            cue={bare ? undefined : i === 3 ? CUE : i === 5 ? SPAR_CUE : undefined}
            lookFor={bare ? undefined : i === 3 ? LOOK : undefined}
            check={check ? <CheckBeforeContact state={check} onRetry={NOOP} /> : undefined}
            next={next(i)}
            onFullDrill={NOOP}
          />
        </ClassBoard>
      }
      shelf={bare ? undefined : <Bag count={reads === 'failed' ? null : alert ? 2 : 1} urgent={alert} onPress={NOOP} />}
      go={
        <div className="cb-shelf__go">
          <BrassButton variant="tab" label={paused ? 'Resume' : 'Pause'} />
          <BrassButton label={last ? 'Finish' : 'Next'} />
          <BrassButton variant="tab" label="End" />
        </div>
      }
    />
  );
}

const FACES: [string, ClockFace, { paused?: boolean; stale?: boolean; noPress?: boolean }?][] = [
  ['Before', { kind: 'before', minutes: 12, startsAt: CLASS_AT }],
  ['Before, more than an hour', { kind: 'before', minutes: 240, startsAt: CLASS_AT }],
  ['Before, one minute', { kind: 'before', minutes: 1, startsAt: CLASS_AT }],
  ['Class time, nobody has started it', { kind: 'before', minutes: -3, startsAt: CLASS_AT }],
  ['Plan time left', { kind: 'plan', leftSeconds: 385, ofSeconds: 480 }],
  ['Last ten seconds', { kind: 'plan', leftSeconds: 9, ofSeconds: 300 }],
  ['Over plan', { kind: 'over', overSeconds: 35 }],
  ['Round, work', { kind: 'round', n: 1, of: 2, leftSeconds: 145, ofSeconds: 180, rest: false }],
  ['Round, rest', { kind: 'round', n: 1, of: 3, leftSeconds: 50, ofSeconds: 60, rest: true }],
  ['Round, last ten', { kind: 'round', n: 2, of: 3, leftSeconds: 8, ofSeconds: 120, rest: false }],
  ['Sparring, no round timer set', { kind: 'noSetTime', sparring: true }],
  ['A step with no set minutes', { kind: 'noSetTime' }],
  ['No set minutes, a clock with no press', { kind: 'noSetTime' }, { noPress: true }],
  ['Rounds set, not started', { kind: 'roundReady', of: 3, roundSeconds: 180 }],
  ['All rounds done', { kind: 'roundsDone' }],
  ['Sparring, rounds set', { kind: 'round', n: 2, of: null, leftSeconds: 70, ofSeconds: 120, rest: false, sparring: true }],
  ['Paused', { kind: 'plan', leftSeconds: 200, ofSeconds: 420 }, { paused: true }],
  ['Read failed, last reading kept', { kind: 'round', n: 2, of: 3, leftSeconds: 64, ofSeconds: 120, rest: false }, { stale: true }],
  ['Read failed in the last ten: no red ring', { kind: 'round', n: 1, of: 3, leftSeconds: 6, ofSeconds: 60, rest: true }, { stale: true }],
  ['After class', { kind: 'after', ranSeconds: 2832, plannedSeconds: 2700 }],
  ['No class', { kind: 'none' }],
  ['Round timer not loaded', { kind: 'notRead', what: 'timer' }],
  ['Plan time not read', { kind: 'notRead', what: 'time' }],
];

function Page() {
  return (
    <>
      <div className="cb spec-parts">
        <h2>Clock faces</h2>
        <div className="spec-grid">
          {FACES.map(([label, face, opt]) => (
            <figure key={label}>
              <Stopwatch face={face} paused={opt?.paused} stale={opt?.stale ? { at: LAST_GOOD } : undefined} onPress={opt?.noPress ? undefined : NOOP} />
              <figcaption>{label}</figcaption>
            </figure>
          ))}
        </div>
        <h2>Chalk tray, a sixteen-step plan (slots keep 55px and wrap)</h2>
        <div className="spec-tray">
          <ChalkTray steps={Array.from({ length: 16 }, (_, i) => ({ name: `Step ${i + 1}`, state: i < 9 ? 'reached' : i === 9 ? 'now' : 'ahead' }))} />
        </div>
        <h2>Chalk tray, the steps could not be read</h2>
        <div className="spec-tray">
          <ChalkTray steps={null} />
        </div>
        <h2>Brass plate and wooden tabs</h2>
        <div className="spec-row">
          <BrassButton label="Start class" />
          <BrassButton label="Next" />
          <BrassButton label="Start open gym" long />
          <BrassButton variant="tab" label="Pause" />
          <BrassButton variant="tab" label="End" />
          <BrassButton variant="tab" label="Tap again to end" armed />
        </div>
      </div>
      <Before id="before" caption="Before class: Ivy kept for wifi, Lou refused and back on its saved side" people={PEOPLE} reads="ok" pending={{ Ivy: 'kept', Lou: 'refused' }} />
      <Before id="many" caption="Before class: sixteen names, eight flagged, every one reachable" people={MANY} reads="ok" />
      <Before id="before-fail" caption="Before class, nothing could be read: no number, no clear" people={PEOPLE} reads="failed" />
      <Running id="run" caption="Running, the coach's round timer set" i={3} face={{ kind: 'round', n: 1, of: 2, leftSeconds: 145, ofSeconds: 180, rest: false }} pace="2 min behind" />
      <Running id="rest" caption="Running, rest" i={1} face={{ kind: 'round', n: 1, of: 3, leftSeconds: 50, ofSeconds: 60, rest: true }} pace="On time" />
      <Running id="ten" caption="Running, plan time left, last ten seconds" i={0} face={{ kind: 'plan', leftSeconds: 9, ofSeconds: 300 }} pace="On time" />
      <Running id="over" caption="Running, over plan" i={2} face={{ kind: 'over', overSeconds: 35 }} pace="1 min behind" />
      <Running id="spar" caption="Running, sparring" i={5} face={{ kind: 'noSetTime', sparring: true }} />
      <Running id="stale" caption="Running, the read failed: last good step and reading kept" i={3} face={{ kind: 'round', n: 2, of: 2, leftSeconds: 64, ofSeconds: 180, rest: false }} pace="2 min behind" stale />
      <Running id="notread" caption="Running, the round timer could not be loaded" i={3} face={{ kind: 'notRead', what: 'timer' }} pace="2 min behind" />
      <Running id="bare" caption="Running, with no contact level and no coach notes (ruling 7)" i={4} face={{ kind: 'plan', leftSeconds: 385, ofSeconds: 480 }} pace="On time" bare />
      <Running id="alert" caption="Running, a new alert in its own row" i={3} face={{ kind: 'round', n: 1, of: 2, leftSeconds: 145, ofSeconds: 180, rest: false }} pace="2 min behind" alert />
      <Running id="wifi" caption="Running, no wifi: taps kept, not saved yet" i={2} face={{ kind: 'plan', leftSeconds: 200, ofSeconds: 420 }} pace="On time" strip={{ kind: 'offline', since: LAST_GOOD, kept: 2 }} />
      <Running id="fail" caption="Running, the reads failed: last known names with their time" i={3} face={{ kind: 'round', n: 2, of: 2, leftSeconds: 64, ofSeconds: 180, rest: false }} stale strip={{ kind: 'readFailed', what: 'Readings', aboutPeople: true }} reads="failed" />
      <Running id="fail-many" caption="Running, the reads failed with eight names last known: the tags take their own row" i={3} face={{ kind: 'round', n: 2, of: 2, leftSeconds: 64, ofSeconds: 180, rest: false }} stale strip={{ kind: 'readFailed', what: 'Readings', aboutPeople: true }} reads="failed" known={MANY_KNOWN} />
      <Message id="after" caption="After class">
        <BoardMessage
          heading="Week 1 Monday is done"
          numbers={[{ value: '8 of 12', label: 'were here' }, { value: '7 of 7', label: 'steps reached' }, { value: '47 min', label: 'planned 45' }, { value: null, label: 'still need you' }]}
          line="Next class: Open gym, 6:45 PM. No plan picked yet."
        />
      </Message>
      <Message id="none" caption="No class today: a saying, with the status line under it (ruling 8)">
        <BoardMessage heading="No class today" saying={SAYING} line="Next class: Week 1 Wednesday, 5:30 PM Wednesday." />
      </Message>
      <Message id="unread" caption="Today's class could not be read: never No class today">
        <BoardMessage heading="Could not read today's class" actions={<button type="button" className="cb-chalk-btn" onClick={NOOP}>{W.tryAgain}</button>} />
      </Message>
      <Running id="paused" caption="Running, paused" i={2} face={{ kind: 'plan', leftSeconds: 200, ofSeconds: 420 }} pace="On time" paused />
    </>
  );
}

function Before({ id, caption, people, reads, pending }: { id: string; caption: string; people: Person[]; reads: Reads; pending?: Record<string, Pending> }) {
  return (
    <Room
      id={id}
      caption={caption}
      live={false}
      face={{ kind: 'before', minutes: 12, startsAt: CLASS_AT }}
      board={
        <ClassBoard title="Week 1 Monday" sub="5:30 PM, 45 minutes, 7 steps." safety={reads === 'failed' ? <SafetyTag kind="notRead" what="both" lastKnown={null} /> : <Safety people={people} reads={reads} />}>
          <div className="cb-before">
            <ol className="cb-steps">
              {STEPS.map((s, i) => (
                <StepLine key={i} minutes={s.min} name={s.name} open={i === 3} note={i === 3 ? CUE : undefined} onToggle={NOOP} onFullDrill={NOOP} />
              ))}
            </ol>
            <div className="cb-notices">
              {reads === 'failed' ? <PinnedNotice text={null} index={0} /> : NOTICES.map((t, i) => <PinnedNotice key={t} text={t} index={i} onPress={NOOP} />)}
            </div>
          </div>
        </ClassBoard>
      }
      rack={<RackOf people={people} reads={reads} pending={pending} />}
      shelf={
        <>
          <Dials reads={reads} people={people} />
          <Bag count={reads === 'failed' ? null : 4} urgent onPress={NOOP} />
        </>
      }
      go={
        <div className="cb-shelf__go cb-shelf__go--one">
          <BrassButton label="Start class" />
        </div>
      }
    />
  );
}

function Message({ id, caption, children }: { id: string; caption: string; children: ReactNode }) {
  return (
    <Room
      id={id}
      caption={caption}
      live={false}
      face={id === 'after' ? { kind: 'after', ranSeconds: 2832, plannedSeconds: 2700 } : id === 'none' ? { kind: 'none' } : { kind: 'notRead', what: 'time' }}
      board={<ClassBoard title={id === 'none' ? 'Monday' : 'Week 1 Monday'}>{children}</ClassBoard>}
      go={null}
    />
  );
}

const STYLE = `
  html, body { margin: 0; background: #120a04; }
  /* From disk the app's absolute picture paths do not resolve; point them at the files. */
  .cb {
    --cb-pic-wood: url("../../apps/web/public/class-board/wood-wall.webp");
    --cb-pic-frame: url("../../apps/web/public/class-board/board-frame.webp");
    --cb-pic-slate: url("../../apps/web/public/class-board/slate.webp");
    --cb-pic-paper: url("../../apps/web/public/class-board/paper-strip-and-tag.webp");
    --cb-pic-plate: url("../../apps/web/public/class-board/brass-plate-button.webp");
    --cb-pic-dial: url("../../apps/web/public/class-board/brass-dial.webp");
    --cb-pic-bag-plain: url("../../apps/web/public/class-board/bag-plain.webp");
    --cb-pic-bag-red: url("../../apps/web/public/class-board/bag-red.webp");
    --cb-pic-bag-yellow: url("../../apps/web/public/class-board/bag-yellow.webp");
    --cb-pic-notice-1: url("../../apps/web/public/class-board/notice-1.webp");
    --cb-pic-notice-2: url("../../apps/web/public/class-board/notice-2.webp");
    --cb-pic-notice-3: url("../../apps/web/public/class-board/notice-3.webp");
  }
  .spec-parts { padding: 24px; background: #1a0f07; }
  .spec-parts h2 { font-size: 28px; color: var(--cb-brass); margin: 24px 0 12px; }
  .spec-grid { display: grid; gap: 18px; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); --cb-watch: 220px; }
  .spec-grid figure { margin: 0; text-align: center; }
  .spec-grid figcaption { font-size: 19.2px; margin-top: 6px; }
  .spec-row { display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); align-items: center; }
  .spec-tray { max-width: 650px; }
  .spec-full { height: 100vh; }
`;

export function specimenHtml(): string {
  return [
    '<!-- @dsCard group="Components" name="Class board" subtitle="The coach\'s live chalkboard: board, step lines, chalk tray, running step, stopwatch, brass plate, in every state. Generated from apps/web/components/class-board; do not hand-edit." -->',
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    '<title>Class board: the parts</title>',
    '<link rel="stylesheet" href="../ppbf.css">',
    `<style>${STYLE}</style>`,
    '</head><body>',
    renderToStaticMarkup(<Page />),
    '</body></html>',
    '',
  ].join('\n');
}
