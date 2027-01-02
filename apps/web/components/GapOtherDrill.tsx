'use client';

// A drill the gym runs that is not on the list, chosen with the same form (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2,
// "Accept"; slice 15c-2b). Drawn by GapOptions.tsx. The gym's drills and a drill's levels are read as the Drill Library reads
// them. Nothing here was checked against the athlete's limits: the route does that when it is saved, and asks first.

import Link from 'next/link';
import { type ReactNode, useEffect, useId, useState } from 'react';

import { type CardSide, endOf, LABEL, SMALL } from '@/components/GapOptionChoice';
import { type DrawnOption, type GymDrills, gymDrillsInWords, type Listed, pickedDrillInWords } from '@/components/gapOptionsWords';
import { ask } from '@/components/GapStartDay';

const TAP = { minHeight: 'var(--tap)' };
const NOT_LOADED = 'could not be loaded. Close this and open it again to try again.';
type Detail = { of: string; body: Record<string, unknown> | null };

export function OtherDrill({ list, held, onEnded, draw }: Readonly<{ list: Listed; held: boolean; onEnded: CardSide['onEnded']; draw: (option: DrawnOption) => ReactNode }>) {
  const id = useId();
  const [gym, setGym] = useState<GymDrills | 'reading' | 'failed'>('reading');
  const [picked, setPicked] = useState('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [level, setLevel] = useState('');

  // Shown again after the page was hidden, each is read again. One that fails then leaves what is here: a save may be under way.
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([ask('/api/pilot/drill-library', undefined, controller.signal), ask('/api/pilot/drills', undefined, controller.signal)]).then(([library, drills]) => {
      if (controller.signal.aborted) return;
      const signedOut = [library, drills].find((each) => each?.status === 401);
      if (signedOut) { onEnded(endOf(signedOut)!, false); return; }
      const read = library?.status === 200 && drills?.status === 200 ? gymDrillsInWords(library.body, drills.body) : null;
      setGym((now) => read ?? (now === 'reading' ? 'failed' : now));
    });
    return () => controller.abort();
  // The card's own functions are new at each draw, and do the same.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (picked === '') return undefined;
    const controller = new AbortController();
    void ask(`/api/pilot/drill-library?drill_id=${encodeURIComponent(picked)}`, undefined, controller.signal).then((answer) => {
      if (controller.signal.aborted) return;
      if (answer?.status === 401) { onEnded(endOf(answer)!, false); return; }
      const body = answer?.status === 200 ? answer.body : null;
      setDetail((now) => (body === null && now?.of === picked ? now : { of: picked, body }));
    });
    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);

  if (gym === 'reading' || gym === 'failed') return <p role="status" className={SMALL}>{gym === 'reading' ? 'Loading your gym’s drills...' : `Your gym’s drills ${NOT_LOADED}`}</p>;
  const drill = gym.drills.find((each) => each.id === picked);
  const levels = drill && detail?.of === picked ? (detail.body && pickedDrillInWords(detail.body, drill.needsCue, list)) : undefined;
  const option = levels?.find((each) => each.level === level)?.option;
  return (
    <div className="space-y-[var(--s2)]">
      <p className={SMALL}>These are the drills your gym runs from the library, in the library’s current version. Listed by name.</p>
      {gym.drills.length === 0 ? <p className={SMALL}>There are none.</p> : (
        <div className="field">
          <label className="t-label" style={LABEL} htmlFor={`${id}-drill`}>Drill</label>
          <select id={`${id}-drill`} className="select" style={TAP} disabled={held} value={picked} onChange={(event) => { setLevel(''); setPicked(event.target.value); }}>
            <option value="">Pick one</option>
            {gym.drills.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
          </select>
        </div>
      )}
      {gym.older.length > 0 ? (
        <p className={SMALL}>Your gym runs an older version of these than the library has now, so they cannot be picked here: {gym.older.join('; ')}. <Link className="underline" href="/coach/drills">Open the Drill Library</Link></p>
      ) : null}
      <p className={SMALL}>A drill your gym wrote itself, or one that is hidden in the Drill Library, is not here. Give it out with “Assign drill”, as before.</p>
      <p role="status" className={SMALL}>{!drill ? '' : levels === undefined ? 'Loading its levels...' : levels === null ? `This drill ${NOT_LOADED}` : levels.length === 0 ? 'It has no level, so it cannot be chosen here.' : ''}</p>
      {levels && levels.length > 0 ? (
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
