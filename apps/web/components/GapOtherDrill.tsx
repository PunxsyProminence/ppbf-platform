'use client';

// A drill the gym runs that is not on the list, chosen with the same form (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2,
// "Accept"; slice 15c-2b). Drawn by GapOptions.tsx. The gym's drills and a drill's levels are read as the Drill Library reads
// them. Nothing here was checked against the athlete's limits: the route does that when it is saved, and asks first.

import Link from 'next/link';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { type CardSide, endOf, LABEL, SMALL } from '@/components/GapOptionChoice';
import { type DrawnOption, type GymDrills, gymDrillsInWords, type Listed, pickedDrillInWords } from '@/components/gapOptionsWords';
import { ask } from '@/components/GapStartDay';

const TAP = { minHeight: 'var(--tap)' };
const NOT_LOADED = 'could not be loaded. Close this and open it again to try again.';
const MOVED_ON = 'The library has a newer version of this drill by now. Close this and open it again.';
/** An answer that ends the card: who is signed in, or what they may open, has changed. */
const ends = (answer: Awaited<ReturnType<typeof ask>>) => (answer?.status === 401 || answer?.status === 403 ? endOf(answer) : null);

export function OtherDrill({ list, held, onEnded, draw }: Readonly<{ list: Listed; held: boolean; onEnded: CardSide['onEnded']; draw: (option: DrawnOption) => ReactNode }>) {
  const id = useId();
  const [gym, setGym] = useState<GymDrills | 'reading' | 'failed'>('reading');
  const [picked, setPicked] = useState('');
  const [detail, setDetail] = useState<Record<string, unknown> | 'reading' | 'failed'>('reading');
  const [level, setLevel] = useState('');
  // What was read stays. Shown again after the page was hidden, only what is missing is read: a save may be under way here,
  // and its form goes when the drill does.
  const read = useRef({ gym: false, drill: '' });

  useEffect(() => {
    if (read.current.gym) return undefined;
    const controller = new AbortController();
    void Promise.all([ask('/api/pilot/drill-library', undefined, controller.signal), ask('/api/pilot/drills', undefined, controller.signal)]).then(([library, drills]) => {
      if (controller.signal.aborted) return;
      const end = ends(library) ?? ends(drills);
      if (end) { onEnded(end, false); return; }
      const now = library?.status === 200 && drills?.status === 200 ? gymDrillsInWords(library.body, drills.body) : null;
      read.current.gym = now !== null;
      setGym(now ?? 'failed');
    });
    return () => controller.abort();
  // The card's own functions are new at each draw, and do the same.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (picked === '' || read.current.drill === picked) return undefined;
    const controller = new AbortController();
    void ask(`/api/pilot/drill-library?drill_id=${encodeURIComponent(picked)}`, undefined, controller.signal).then((answer) => {
      if (controller.signal.aborted) return;
      const end = ends(answer);
      if (end) { onEnded(end, false); return; }
      if (answer?.status === 200) read.current.drill = picked;
      setDetail(answer?.status === 200 ? answer.body : 'failed');
    });
    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);

  if (gym === 'reading' || gym === 'failed') return <p role="status" className={SMALL}>{gym === 'reading' ? 'Loading your gym’s drills...' : `Your gym’s drills ${NOT_LOADED}`}</p>;
  const drill = gym.drills.find((each) => each.id === picked);
  const answer = !drill || detail === 'reading' ? 'reading' : detail === 'failed' ? null : pickedDrillInWords(detail, drill.needsCue, list);
  const levels = Array.isArray(answer) ? answer : [];
  const option = levels.find((each) => each.level === level)?.option;
  return (
    <div className="space-y-[var(--s2)]">
      <p className={SMALL}>These are the drills your gym runs from the library, in the library’s current version. Listed by name.</p>
      {gym.drills.length === 0 ? <p className={SMALL}>There are none.</p> : (
        <div className="field">
          <label className="t-label" style={LABEL} htmlFor={`${id}-drill`}>Drill</label>
          <select id={`${id}-drill`} className="select" style={TAP} disabled={held} value={picked} onChange={(event) => { read.current.drill = ''; setDetail('reading'); setLevel(''); setPicked(event.target.value); }}>
            <option value="">Pick one</option>
            {gym.drills.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
          </select>
        </div>
      )}
      {gym.older.length > 0 ? (
        <p className={SMALL}>Your gym runs an older version of these than the library has now, so they cannot be picked here: {gym.older.join('; ')}. <Link className="underline" href="/coach/drills">Open the Drill Library</Link></p>
      ) : null}
      <p className={SMALL}>A drill your gym wrote itself, or one that is hidden in the Drill Library, is not here. Give it out with “Assign drill”, as before.</p>
      <p role="status" className={SMALL}>{!drill ? '' : answer === 'reading' ? 'Loading its levels...' : answer === null ? `This drill ${NOT_LOADED}` : answer === 'moved_on' ? MOVED_ON : levels.length === 0 ? 'It has no level, so it cannot be chosen here.' : ''}</p>
      {levels.length > 0 ? (
        <div className="field">
          <label className="t-label" style={LABEL} htmlFor={`${id}-level`}>Level</label>
          <select id={`${id}-level`} className="select" style={TAP} disabled={held} value={level} onChange={(event) => setLevel(event.target.value)}>
            <option value="">Pick one</option>
            {levels.map((each) => <option key={each.level} value={each.level}>{each.level}</option>)}
          </select>
        </div>
      ) : null}
      {option && typeof option.choosing !== 'string' ? <p className={SMALL}>It was not checked against this athlete’s limits yet. That is done when you save, and you are asked about any it goes over.</p> : null}
      {option ? draw(option) : null}
    </div>
  );
}
