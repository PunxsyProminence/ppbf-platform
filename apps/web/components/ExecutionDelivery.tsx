'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { gymDayIso } from '@/src/lib/gymTime';
import type { DeliveryLevel, DeliveryOption } from './executionDeliveryRequest';

// WHICH DRILL OR WORKOUT, AND ITS SESSION DAYS (slice 10): the parts a screen draws to record them, house parts only.
// The lists are the gym's existing reads, read whole (neither is cut at a number of rows); a drill's levels come from
// that drill's own read, so a level is offered only once the read has answered.

export interface LibraryItem {
  kind: 'drill' | 'workout';
  /** drill_id or template_id: the one version this is. */
  id: string;
  lineage_id: string;
  version: number;
  name: string;
  /** The version this one replaced, or null. */
  supersedes: string | null;
  /** A drill's discipline: two drills may share a name in two disciplines. */
  discipline?: string;
}
export interface Level { scale_level: DeliveryLevel; is_starting_point: boolean }
type Reading<T> = 'reading' | 'failed' | T;
type Row = Record<string, unknown>;

async function read(path: string): Promise<Row> {
  const response = await fetch(`${apiBase()}${path}`, { credentials: 'include' });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return (await response.json()) as Row;
}
const detailPath = (kind: LibraryItem['kind'], id: string) => (kind === 'drill'
  ? `/api/pilot/drill-library?drill_id=${encodeURIComponent(id)}`
  : `/api/pilot/workout-templates?template_id=${encodeURIComponent(id)}`);
function itemOf(kind: LibraryItem['kind'], row: Row): LibraryItem {
  const id = row[kind === 'drill' ? 'drill_id' : 'template_id'];
  if (typeof id !== 'string' || typeof row.lineage_id !== 'string' || typeof row.version !== 'number') throw new Error('unreadable row');
  const supersedes = row[kind === 'drill' ? 'supersedes_drill_id' : 'supersedes_template_id'];
  return { kind, id, lineage_id: row.lineage_id, version: row.version, name: String(row.name ?? ''), supersedes: typeof supersedes === 'string' ? supersedes : null,
    ...(typeof row.discipline === 'string' ? { discipline: row.discipline } : {}) };
}
function levelsOf(drill: unknown): Level[] {
  const levels = (drill as Row | undefined)?.scale_levels;
  if (!Array.isArray(levels)) throw new Error('no levels read');
  return levels.map((level: Row) => ({ scale_level: level.scale_level as DeliveryLevel, is_starting_point: level.is_starting_point === true }));
}
export const optionOf = (item: LibraryItem, level?: DeliveryLevel): DeliveryOption => ({
  kind: item.kind, lineage_id: item.lineage_id, version: item.version, ...(item.kind === 'drill' ? { demand_level: level } : {}),
});

/** One drill version, by its id, with its levels: the read the picker makes, for a screen that already names a drill.
 * Throws when it cannot be read, or carries no levels. */
export async function readDrill(drillId: string): Promise<{ item: LibraryItem; levels: Level[] }> {
  const payload = await read(detailPath('drill', drillId));
  const item = itemOf('drill', payload.drill as Row);
  // None is not a drill that can be recorded; the picker says so of its own pick, but a screen offering one must not.
  const levels = levelsOf(payload.drill);
  if (levels.length === 0) throw new Error('no levels read');
  return { item, levels };
}

/**
 * Every current drill and workout of the gym, the newest version of each lineage, or why not. Read once rows `shown`
 * hold an option, again (once for that set) when they hold one the read lacks, and by `refresh` as each form opens,
 * so a drill added since is found: until that read answers, `current` is false.
 */
export function useDeliveryLibrary(shown: readonly string[]) {
  const [items, setItems] = useState<Reading<LibraryItem[]>>('reading');
  const [current, setCurrent] = useState(false);
  const asking = useRef(0);
  const asked = useRef(false);
  const load = useCallback(() => {
    asked.current = true;
    const ask = ++asking.current;
    const answer = (list: Reading<LibraryItem[]>) => { if (asking.current === ask) { setItems(list); setCurrent(true); } };
    Promise.all([read('/api/pilot/drill-library'), read('/api/pilot/workout-templates')])
      .then(([drills, workouts]) => {
        // Half a list would make a drill that was not read look like one that does not exist.
        if (!Array.isArray(drills.drills) || !Array.isArray(workouts.templates)) throw new Error('list not read');
        const newest = new Map<string, LibraryItem>();
        for (const item of [...drills.drills.map((row: Row) => itemOf('drill', row)), ...workouts.templates.map((row: Row) => itemOf('workout', row))]) {
          const key = `${item.kind} ${item.lineage_id}`;
          if ((newest.get(key)?.version ?? 0) < item.version) newest.set(key, item);
        }
        answer([...newest.values()].sort((a, b) => a.name.localeCompare(b.name)));
      })
      .catch(() => answer('failed'));
  }, []);
  const shownKey = shown.join('|');
  const missing = Array.isArray(items) ? shown.filter((key) => !items.some((item) => `${item.kind} ${item.lineage_id}` === key)).join('|') : '';
  const askedMissing = useRef('');
  useEffect(() => {
    if (!shownKey) return;
    if (!asked.current) load();
    else if (missing && missing !== askedMissing.current) { askedMissing.current = missing; load(); }
  }, [shownKey, missing, load]);
  return { items, current, refresh: () => { setCurrent(false); load(); } };
}
export type DeliveryLibrary = ReturnType<typeof useDeliveryLibrary>;

/** Its name, and its discipline when another of the list's drills has that name too. */
export function nameOf(item: LibraryItem, items: DeliveryLibrary['items']) {
  const twin = Array.isArray(items) && items.some((one) => one.kind === item.kind && one.name === item.name && one.lineage_id !== item.lineage_id);
  return twin && item.discipline ? `${item.name} (${item.discipline})` : item.name;
}

/** "Drill: Jab ladder, version 3, level B. Recorded Dec 31, 2026", from what the record holds. */
export function optionLine(option: DeliveryOption | null | undefined, recordedOn: string | null | undefined, items: DeliveryLibrary['items']) {
  if (!option) return 'No drill or workout recorded';
  const found = Array.isArray(items) ? items.find((item) => item.kind === option.kind && item.lineage_id === option.lineage_id) : undefined;
  // The list holds each lineage's newest version, whose name an older one may not have had.
  const named = found && `${nameOf(found, items)}${found.version !== option.version ? ' (its current name)' : ''}`;
  const name = named ?? (items === 'failed' ? '(its name could not be read)' : items === 'reading' ? '(reading its name)' : '(not in the current library)');
  const on = formatCalendarDay(recordedOn);
  return `${option.kind === 'drill' ? 'Drill' : 'Workout'}: ${name}, version ${option.version}`
    + `${option.demand_level ? `, level ${option.demand_level}` : ''}${on ? `. Recorded ${on}` : ''}`;
}
export function sessionsLine(days: readonly string[] | null | undefined) {
  if (!days || days.length === 0) return 'No sessions recorded';
  return `Sessions: ${[...days].sort().map((day) => formatCalendarDay(day)).join('; ')} (${days.length})`;
}

/** What Record sent, as its note and its refusal quote it: the drill or workout, then the days added. */
export function recordSentLine(option: DeliveryOption | undefined, added: readonly string[], items: DeliveryLibrary['items']) {
  return [option ? optionLine(option, null, items) : '', added.length ? sessionsLine(added) : ''].filter(Boolean).join('; ');
}

/** A save with no answer or a 5xx (Overwatch 8258238934, 2): its fixed words and the record's name, until the coach
 * presses "I've checked it", the only way it goes. Its id, from `noteKey`, lets a screen bring it into sight. */
export function NotKnownNote({ noteKey, about, words, busy, onChecked }: { noteKey: number; about: string; words: string; busy: boolean; onChecked: () => void }) {
  return (
    <div id={`not-known-${noteKey}`} className="alert alert--warning" role="alert">
      <span className="alert-icon" aria-hidden="true">▲</span>
      <div className="alert-body">
        <p className="alert-title">Not known</p>
        <p className="alert-msg">{about}</p>
        <p className="alert-msg">{words}</p>
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={onChecked}>
          I&apos;ve checked it
        </button>
      </div>
    </div>
  );
}

export function Unread({ words, again, retry, busy = false, focus }: { words: string; again: string; retry: () => void; busy?: boolean; focus?: (el: HTMLElement | null) => void }) {
  return (
    <div className="alert alert--warning" role="alert">
      <div className="alert-body">
        <p className="alert-msg">{words}</p>
        <button type="button" className="btn btn--ghost" ref={focus} disabled={busy} onClick={retry}>{again}</button>
      </div>
    </div>
  );
}

const MOST_SHOWN = 12;

/** A drill picked with no level yet: not a pick, and never sent as none. */
export const UNFINISHED = 'unfinished';
/** Find, pick, a drill's level, and an older version if it was done on one. `onPick` gets undefined until a drill or
 * workout is picked, and UNFINISHED while a drill's level is not. */
export function OptionPicker({ idPrefix, library, onPick, busy, focusFind = false }: {
  idPrefix: string; library: DeliveryLibrary; onPick: (option: DeliveryOption | typeof UNFINISHED | undefined) => void; busy: boolean; focusFind?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [head, setHead] = useState<LibraryItem | null>(null);
  const [chosen, setChosen] = useState<LibraryItem | null>(null);
  const [levels, setLevels] = useState<Reading<Level[]>>('reading');
  const [level, setLevel] = useState<DeliveryLevel | null>(null);
  const [older, setOlder] = useState<Reading<Array<{ item: LibraryItem; levels: Level[] | null }>> | null>(null);
  // Only the newest read may answer: a drill picked after another is not given the other's levels or versions.
  const asking = useRef(0);
  const askingOlder = useRef(0);
  // Where focus goes once the part a tap asked for is drawn, since the button tapped is gone.
  const focusTo = useRef<'picked' | 'find' | 'older' | null>(focusFind ? 'find' : null);
  const grab = (which: 'picked' | 'find' | 'older') => (el: HTMLElement | null) => {
    if (el && focusTo.current === which) { focusTo.current = null; el.focus(); }
  };
  // A picker drawn anew shows no pick, so it holds none: a pick made on one drawn before is never sent from it
  // (Overwatch 8275857099, 4).
  const pickedFirst = useRef(onPick);
  useEffect(() => { pickedFirst.current(undefined); }, []);

  const readLevels = (item: LibraryItem) => {
    const ask = ++asking.current;
    setLevels('reading');
    read(detailPath('drill', item.id)).then((payload) => levelsOf(payload.drill), () => 'failed' as const)
      .catch(() => 'failed' as const)
      .then((answer) => { if (asking.current === ask) setLevels(answer); });
  };
  const choose = (item: LibraryItem, known?: Level[] | null) => {
    asking.current += 1;
    setChosen(item);
    setLevel(null);
    onPick(item.kind === 'workout' ? optionOf(item) : UNFINISHED);
    if (item.kind === 'drill') {
      if (known) setLevels(known);
      else readLevels(item);
    }
  };
  const readOlder = async (from: LibraryItem) => {
    const ask = ++askingOlder.current;
    setOlder('reading');
    try {
      const found: Array<{ item: LibraryItem; levels: Level[] | null }> = [];
      for (let id = from.supersedes, seen = new Set<string>([from.id]); id && !seen.has(id); id = found[found.length - 1].item.supersedes) {
        seen.add(id);
        const payload = await read(detailPath(from.kind, id));
        const row = (from.kind === 'drill' ? payload.drill : payload.template) as Row;
        const item = itemOf(from.kind, row);
        if (item.lineage_id !== from.lineage_id) break;
        found.push({ item, levels: from.kind === 'drill' ? levelsOf(row) : null });
      }
      if (askingOlder.current === ask) setOlder(found);
    } catch {
      if (askingOlder.current === ask) setOlder('failed');
    }
  };

  // A pick made stays in sight whatever the list's read does next: it is what Record sends. Beside it, focus stays
  // on "Read the list again" while the list is not read, and goes to the pick once it is.
  const listUnread = library.items === 'failed' && (
    <Unread words="The list of drills and workouts could not be read." again="Read the list again" busy={busy} focus={chosen ? undefined : grab('find')}
      retry={() => { focusTo.current = chosen ? 'picked' : 'find'; library.refresh(); }} />
  );
  if (!chosen || !head) {
    if (library.items === 'reading' || !library.current) return <p className="t-body">Reading the gym&apos;s drills and workouts…</p>;
    if (library.items === 'failed') return listUnread;
    const words = query.trim().toLowerCase();
    const matches = words ? library.items.filter((item) => item.name.toLowerCase().includes(words)) : [];
    return (
      <div className="field">
        <label className="t-label" htmlFor={`${idPrefix}-find`}>Find a drill or workout (part of its name)</label>
        <input id={`${idPrefix}-find`} ref={grab('find')} className="input" disabled={busy} value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="flex flex-wrap gap-[var(--s2)]">
        {matches.slice(0, MOST_SHOWN).map((item) => (
          <button key={`${item.kind} ${item.id}`} type="button" className="btn btn--ghost" disabled={busy}
            onClick={() => { askingOlder.current += 1; focusTo.current = 'picked'; setHead(item); setOlder(null); choose(item); }}>
            {nameOf(item, library.items)} ({item.kind})
          </button>
        ))}
        </div>
        {matches.length > MOST_SHOWN && <p className="t-body">{matches.length - MOST_SHOWN} more match: type more of the name.</p>}
        {words && matches.length === 0 && <p className="t-body">No current drill or workout of this gym has that in its name.</p>}
      </div>
    );
  }
  const versions = Array.isArray(older) ? [{ item: head, levels: null }, ...older] : null;
  return (
    <div className="field">
      {listUnread}
      <p className="t-body" tabIndex={-1} ref={listUnread ? undefined : grab('picked')}><strong>{chosen.kind === 'drill' ? 'Drill' : 'Workout'}:</strong> {nameOf(chosen, library.items)}, version {chosen.version}</p>
      <button type="button" className="btn btn--ghost" disabled={busy}
        onClick={() => { asking.current += 1; askingOlder.current += 1; focusTo.current = 'find'; setChosen(null); onPick(undefined); }}>Pick another</button>
      {head.supersedes && older === null && (
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => { focusTo.current = 'older'; void readOlder(head); }}>Done on an older version?</button>
      )}
      {older === 'reading' && <p className="t-body">Reading its older versions…</p>}
      {older === 'failed' && <Unread words="Its older versions could not be read." again="Read its older versions again" busy={busy} focus={grab('older')}
        retry={() => { focusTo.current = 'older'; void readOlder(head); }} />}
      {versions && (
        <>
          <label className="t-label" htmlFor={`${idPrefix}-version`}>Version it was done on</label>
          <select id={`${idPrefix}-version`} ref={grab('older')} className="select" disabled={busy} value={chosen.id}
            onChange={(e) => { const at = versions.find((one) => one.item.id === e.target.value); if (at) choose(at.item, at.levels); }}>
            {versions.map((one, i) => <option key={one.item.id} value={one.item.id}>Version {one.item.version}{i === 0 ? ' (newest)' : ''}</option>)}
          </select>
        </>
      )}
      {chosen.kind === 'drill' && (levels === 'reading' ? <p className="t-body">Reading its levels…</p>
        : levels === 'failed' ? <Unread words="This drill's levels could not be read." again="Read its levels again" busy={busy}
          retry={() => { focusTo.current = 'picked'; readLevels(chosen); }} />
          : levels.length === 0 ? <p className="t-body">This version of the drill has no levels in the library, so it cannot be recorded.</p>
            : (
              <fieldset>
                <legend className="t-label">Level it was done at</legend>
                <div className="flex flex-wrap gap-[var(--s2)]">
                {levels.map((one) => (
                  <button key={one.scale_level} type="button" className={level === one.scale_level ? 'btn' : 'btn btn--ghost'} aria-pressed={level === one.scale_level} disabled={busy}
                    onClick={() => { setLevel(one.scale_level); onPick(optionOf(chosen, one.scale_level)); }}>
                    Level {one.scale_level}{one.is_starting_point ? ' (its starting level)' : ''}
                  </button>
                ))}
                </div>
              </fieldset>
            ))}
    </div>
  );
}

/** The session days: `fixed` are listed only; `days` can be taken out. Unless `adding` is false, today and any
 * earlier day can be added. */
export function DaysField({ idPrefix, fixed, days, onChange, adding = true, busy }: {
  idPrefix: string; fixed: readonly string[]; days: readonly string[]; onChange: (days: string[]) => void; adding?: boolean; busy: boolean;
}) {
  const today = gymDayIso() ?? '';
  const [other, setOther] = useState('');
  // A removed day's button is gone, and "Add this day" is off once used: focus stays in the field.
  const box = useRef<HTMLFieldSetElement>(null);
  const dayBox = useRef<HTMLInputElement>(null);
  return (
    <fieldset className="field" ref={box} tabIndex={-1}>
      <legend className="t-label">Session days</legend>
      {fixed.length + days.length === 0 && <p className="t-body">No sessions recorded</p>}
      <ul>
        {fixed.map((day, i) => <li key={`fixed ${i}`} className="t-body">{formatCalendarDay(day)}</li>)}
        {days.map((day, i) => (
          <li key={`day ${i}`} className="t-body">
            {formatCalendarDay(day)}{' '}
            <button type="button" className="btn btn--ghost" aria-label={`Remove ${formatCalendarDay(day)}`} disabled={busy}
              onClick={() => { onChange(days.filter((_, at) => at !== i)); box.current?.focus(); }}>Remove</button>
          </li>
        ))}
      </ul>
      {fixed.length > 0 && <p className="t-body">A recorded day is taken out with Correct record.</p>}
      {adding && (
        <>
          <button type="button" className="btn btn--ghost" disabled={busy || !today} onClick={() => onChange([...days, today])}>
            Today, {formatCalendarDay(today)}
          </button>
          <label className="t-label" htmlFor={`${idPrefix}-day`}>Another day</label>
          <input id={`${idPrefix}-day`} ref={dayBox} type="date" className="input" disabled={busy} max={today} value={other} onChange={(e) => setOther(e.target.value)} />
          <button type="button" className="btn btn--ghost" disabled={busy || !other || other > today}
            onClick={() => { onChange([...days, other]); setOther(''); dayBox.current?.focus(); }}>Add this day</button>
        </>
      )}
    </fieldset>
  );
}
