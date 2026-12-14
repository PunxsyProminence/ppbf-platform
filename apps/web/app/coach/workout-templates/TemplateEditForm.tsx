'use client';

import { useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { humanizeContactLevel, NOT_SET, scaleLevelName } from '@/src/lib/drillPresentation';
import { VOCABULARIES } from '@/src/server/pilot/contentImport/vocabularies';
import type { WorkoutTemplateItemWithDrillHead, WorkoutTemplateRow } from '@/src/server/pilot/workoutTemplates';

// THE TEMPLATE EDIT FORM (OD-2026-11-19-005, OW25-51; lane ED-UI PR2): PATCH /api/pilot/workout-templates writes
// the next version. Only changed fields are sent (OD-2026-11-15-011 ruling 2); items are edited in place (Q6 = A);
// a refusal names the field as labelled here (Q-PR1-1). Labels: the plan's words (Q5, Q6 = A).

type Template = WorkoutTemplateRow;
type Item = WorkoutTemplateItemWithDrillHead;

const TEXT = [
  { key: 'name', label: 'Name', max: 200 },
  { key: 'session_type', label: 'Session type', max: 200 },
  { key: 'age_band', label: 'Age group', max: 200 },
] as const;
type TextKey = (typeof TEXT)[number]['key'];

/** An item's editable parts, as the plan named them (Q6 = A). Order is the order on screen. */
const ITEM_FIELDS = [
  { key: 'block', label: 'Block' },
  { key: 'free_text_drill', label: 'Words' },
  { key: 'scale_level', label: 'Scale' },
  { key: 'duration_minutes', label: 'Minutes' },
  { key: 'rep_count', label: 'Reps' },
  { key: 'contact_level', label: 'Contact' },
  { key: 'coach_note', label: 'Note for coaches' },
] as const;
type ItemKey = (typeof ITEM_FIELDS)[number]['key'];
const NUMBER_ITEM_KEYS: readonly ItemKey[] = ['duration_minutes', 'rep_count'];

/** Every key this form can send beside template_id; the test runs them through the route's own parser. */
export const TEMPLATE_EDIT_FORM_KEYS = [
  ...TEXT.map((field) => field.key), 'difficulty', 'duration_minutes', 'intent', 'coach_notes', 'requires_coach_authorization', 'items',
] as const;

type ItemValues = Record<ItemKey, string>;
/** One step on screen: an existing step (item set) keeps its stored row; a new one has none. key is stable across moves. */
interface Step {
  key: number;
  item: Item | null;
  drill: string;
  v: ItemValues;
}
interface Values {
  text: Record<TextKey, string>;
  difficulty: string;
  duration: string;
  intent: string;
  coachNotes: string;
  requiresAuthorization: boolean;
  items: Step[];
}

const asText = (value: string | number | null | undefined) => (value === null || value === undefined ? '' : String(value));
/** A field as shown: Block, Session type and Age group with underscores as spaces, case kept, as the page shows them
 * (Overwatch on #2022, Q-PR2-2/3). An untouched box equals this, so is never sent; a changed one is sent as typed. */
const spaced = (value: string | null) => (value ?? '').replace(/_/g, ' ');
const shown = (item: Item, key: ItemKey) => (key === 'block' ? spaced(item.block) : asText(item[key]));
const shownText = (template: Template, key: TextKey) => (key === 'name' ? template.name ?? '' : spaced(template[key]));

function initialValues(template: Template, items: readonly Item[]): Values {
  return {
    text: { name: shownText(template, 'name'), session_type: shownText(template, 'session_type'), age_band: shownText(template, 'age_band') },
    difficulty: template.difficulty ?? '',
    duration: asText(template.duration_minutes),
    intent: template.intent ?? '',
    coachNotes: template.coach_notes ?? '',
    requiresAuthorization: Boolean(template.requires_coach_authorization),
    items: items.map((item, index) => ({
      key: index,
      item,
      drill: item.drill_id ?? '',
      v: Object.fromEntries(ITEM_FIELDS.map(({ key }) => [key, shown(item, key)])) as ItemValues,
    })),
  };
}

const blankStep = (key: number): Step => ({
  key, item: null, drill: '',
  v: { block: '', free_text_drill: '', scale_level: '', duration_minutes: '', rep_count: '', contact_level: 'none', coach_note: '' },
});

/** What a new step sends: its block and contact level, and each other part only when filled in. */
function newStepEntry(step: Step): Record<string, unknown> {
  const entry: Record<string, unknown> = { block: step.v.block, contact_level: step.v.contact_level || 'none' };
  if (step.drill) entry.drill_id = step.drill;
  for (const key of ['free_text_drill', 'scale_level', 'coach_note'] as const) if (step.v[key] !== '') entry[key] = step.v[key];
  for (const key of NUMBER_ITEM_KEYS) if (step.v[key].trim() !== '') entry[key] = numberOrNull(step.v[key]);
  return entry;
}

/** A whole number, null when empty, else sent as typed for the route to refuse (text boxes: type="number" reads a typo as empty). */
function numberOrNull(typed: string): number | null | string {
  const trimmed = typed.trim();
  if (trimmed === '') return null;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : typed;
}

/** The PATCH body's changed parts, or null when nothing changed. */
function changedParts(template: Template, items: readonly Item[], values: Values): Record<string, unknown> | null {
  const body: Record<string, unknown> = {};
  for (const { key } of TEXT) if (values.text[key] !== shownText(template, key)) body[key] = values.text[key];
  // "not set" (lane NOTSET) is the empty option, sent as null, as an empty Minutes box is.
  if (values.difficulty !== (template.difficulty ?? '')) body.difficulty = values.difficulty === '' ? null : values.difficulty;
  if (values.duration !== asText(template.duration_minutes)) body.duration_minutes = numberOrNull(values.duration);
  if (values.intent !== (template.intent ?? '')) body.intent = values.intent;
  if (values.coachNotes !== (template.coach_notes ?? '')) body.coach_notes = values.coachNotes === '' ? null : values.coachNotes;
  if (values.requiresAuthorization !== Boolean(template.requires_coach_authorization)) {
    body.requires_coach_authorization = values.requiresAuthorization;
  }
  // The route takes the whole ordered list: an existing step by its id alone (the server carries every stored field,
  // so a step that only moved sends nothing else) with only its changed fields; a new step with no id.
  const entries = values.items.map((step) => {
    if (!step.item) return { changed: true, entry: newStepEntry(step) };
    const { item } = step;
    const changes: Record<string, unknown> = Object.fromEntries(ITEM_FIELDS.filter(({ key }) => step.v[key] !== shown(item, key)).map(({ key }) => {
      if (NUMBER_ITEM_KEYS.includes(key)) return [key, numberOrNull(step.v[key])];
      return [key, step.v[key] === '' && key !== 'block' && key !== 'contact_level' ? null : step.v[key]];
    }));
    if (step.drill !== (item.drill_id ?? '')) changes.drill_id = step.drill === '' ? null : step.drill;
    return { changed: Object.keys(changes).length > 0, entry: { item_id: item.item_id, ...changes } };
  });
  const reshaped = values.items.length !== items.length || values.items.some((step, index) => step.item?.item_id !== items[index].item_id);
  if (reshaped || entries.some((entry) => entry.changed)) body.items = entries.map((entry) => entry.entry);
  return Object.keys(body).length > 0 ? body : null;
}

const TOP_LABELS: Record<string, string> = {
  ...Object.fromEntries(TEXT.map(({ key, label }) => [key, label])),
  difficulty: 'Difficulty',
  duration_minutes: 'Minutes',
  intent: 'Intent',
  coach_notes: 'Coach notes',
  requires_coach_authorization: 'Coach authorization',
  items: 'The blocks',
};

/** A refusal in the form's words (Overwatch Q-PR1-1): "Missing <label>: ...", the rest of the server's sentence kept. */
function inFormWords(message: string, itemNames: readonly string[]): string {
  const match = /^(Missing|Unsupported) ([a-z_]+(?:\[\d+\]\.[a-z_]+)?): /.exec(message);
  if (!match) return message;
  const item = /^items\[(\d+)\]\.([a-z_]+)$/.exec(match[2]);
  const field = item ? [...ITEM_FIELDS, { key: 'drill_id', label: 'Library drill' }].find(({ key }) => key === item[2]) : undefined;
  const label = item
    ? (field && itemNames[Number(item[1])] !== undefined ? `${itemNames[Number(item[1])]} ${field.label}` : null)
    : TOP_LABELS[match[2]] ?? null;
  return label ? `${match[1]} ${label}: ${message.slice(match[0].length)}` : message;
}

export type TemplateEditOutcome = { changed: false } | { changed: true; templateId: string; version: number };

// --bone-200, the design system's lift for .t-label on lit leather (OD-2026-10-02-010); inline, as .t-label is unlayered.
const LABEL = { className: 't-label', style: { color: 'var(--bone-200)' } } as const;
const SAVE_FAILED = 'The template could not be saved.';
// The drill form's words for the same two outcomes (DrillEditForm.tsx).
const SAVE_UNKNOWN = 'It is not known whether this change was saved.';
const NOTHING_CHANGED = 'Nothing was changed. This template is as it was.';

function optionsFor(list: readonly string[], current: string): string[] {
  return list.includes(current) ? [...list] : [current, ...list];
}

export default function TemplateEditForm({
  template,
  items,
  itemNames,
  onCancel,
  onSaved,
  onSaving,
  onFailed,
  busy,
}: {
  template: Template;
  items: readonly Item[];
  /** Each item's name as the page shows it, numbered by position ("2. Jab return"). */
  itemNames: readonly string[];
  onCancel: () => void;
  onSaved: (outcome: TemplateEditOutcome) => void;
  onSaving: () => void;
  /** A sent save failed: its status, or null when the outcome is not known. */
  onFailed: (status: number | null) => void;
  /** The page is still busy with this save's re-reads. */
  busy: boolean;
}) {
  const [values, setValues] = useState<Values>(() => initialValues(template, items));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [unknown, setUnknown] = useState(false);
  // A save with no known outcome may have written: no later refusal may then say nothing changed.
  const [earlierUnknown, setEarlierUnknown] = useState(false);
  const [stale, setStale] = useState(false);
  const [drills, setDrills] = useState<{ status: 'idle' | 'loading' | 'ready' | 'failed'; list: { id: string; name: string }[] }>({ status: 'idle', list: [] });
  const [focusAt, setFocusAt] = useState<{ key: number; target: 'block' | 'up' | 'down' | 'add' } | null>(null);
  const nextKey = useRef(items.length);
  const sectionRef = useRef<HTMLElement | null>(null);
  const savingRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const alertRef = useRef<HTMLDivElement | null>(null);
  const id = (key: string) => `edit-template-${template.template_id}-${key}`;

  useEffect(() => { // Centred: the fields below show, clear of the sticky bar.
    headingRef.current?.focus({ preventScroll: true });
    headingRef.current?.scrollIntoView?.({ block: 'center' });
  }, []);
  useEffect(() => { // After add or move, focus stays with the step the coach just worked on.
    if (!focusAt) return;
    const find = (target: string) => sectionRef.current?.querySelector<HTMLElement>(`[data-step="${focusAt.key}"][data-target="${target}"]:not(:disabled)`);
    (find(focusAt.target) ?? find('up') ?? find('down') ?? find('block'))?.focus();
    setFocusAt(null);
  }, [focusAt]);
  useEffect(() => { // Save disables itself while it runs; focus goes to what went wrong, not the page.
    if (error) alertRef.current?.focus();
  }, [error]);

  async function save() {
    if (savingRef.current || busy) return;
    const body = changedParts(template, items, values);
    if (!body) {
      onSaved({ changed: false });
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError('');
    setUnknown(false);
    onSaving();
    let status: number | null = null;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/workout-templates`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: template.template_id, ...body }),
      });
      status = response.status;
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string; changed?: unknown; template_id?: unknown; version?: unknown;
      };
      if (!response.ok) throw new Error(payload.error ? inFormWords(payload.error, stepNames) : SAVE_FAILED);
      if (payload.changed === false) {
        onSaved({ changed: false });
      } else if (payload.changed === true && typeof payload.template_id === 'string' && typeof payload.version === 'number') {
        onSaved({ changed: true, templateId: payload.template_id, version: payload.version });
      } else {
        status = null;
        throw new Error(SAVE_FAILED);
      }
    } catch (failure) {
      const outcomeUnknown = status === null || status >= 500;
      setError(outcomeUnknown ? SAVE_UNKNOWN : (failure instanceof Error && failure.message) || SAVE_FAILED);
      setUnknown(outcomeUnknown);
      if (outcomeUnknown) setEarlierUnknown(true);
      setStale(status === 409);
      onFailed(status);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const setItem = (index: number, key: ItemKey, value: string) =>
    setValues((prev) => ({ ...prev, items: prev.items.map((step, at) => (at === index ? { ...step, v: { ...step.v, [key]: value } } : step)) }));
  const setDrill = (index: number, drill: string) =>
    setValues((prev) => ({ ...prev, items: prev.items.map((step, at) => (at === index ? { ...step, drill } : step)) }));
  const addStep = () => {
    const key = nextKey.current++;
    setValues((prev) => ({ ...prev, items: [...prev.items, blankStep(key)] }));
    setFocusAt({ key, target: 'block' });
  };
  const removeStep = (index: number) => {
    const neighbour = values.items[index + 1] ?? values.items[index - 1];
    setValues((prev) => ({ ...prev, items: prev.items.filter((_, at) => at !== index) }));
    setFocusAt(neighbour ? { key: neighbour.key, target: 'up' } : null);
  };
  const moveStep = (index: number, by: -1 | 1) => {
    const key = values.items[index].key;
    setValues((prev) => {
      const next = [...prev.items];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return { ...prev, items: next };
    });
    setFocusAt({ key, target: by === -1 ? 'up' : 'down' });
  };
  /** The gym's library drills (pilot.drill_library, the table a step's drill_id names and the save checks; NOT /api/pilot/drills, whose
   * ids are another table's, as session-scripts/BlockDrillPicker.tsx explains), read once when the coach asks to choose one. For a coach or
   * admin the route answers the current, active versions as `drills`. A failure is said, never read as "no drill". */
  async function loadDrills() {
    if (drills.status === 'loading' || drills.status === 'ready') return;
    setDrills({ status: 'loading', list: [] });
    try {
      const response = await fetch(`${apiBase()}/api/pilot/drill-library`, { credentials: 'include' });
      if (!response.ok) throw new Error('drills');
      const payload = (await response.json()) as { drills?: { drill_id?: unknown; name?: unknown; active?: unknown }[] };
      if (!Array.isArray(payload.drills)) throw new Error('drills');
      const list = payload.drills
        .filter((drill) => drill.active !== false && typeof drill.drill_id === 'string' && typeof drill.name === 'string')
        .map((drill) => ({ id: drill.drill_id as string, name: drill.name as string }));
      setDrills({ status: 'ready', list });
    } catch {
      setDrills({ status: 'failed', list: [] });
    }
  }
  /** Each step's name by its place now: an existing step keeps its words, a new one is "New step". */
  const stepNames = values.items.map((step, index) => {
    const base = step.item ? itemNames[step.key]?.replace(/^\d+\.\s*/, '') ?? 'Step' : 'New step';
    return `${index + 1}. ${base}`;
  });
  const select = (fieldId: string, value: string, list: readonly string[], onChange: (value: string) => void, show: (value: string) => string, extra?: Record<string, string>) => (
    <select id={fieldId} {...extra} value={value} onChange={(event) => onChange(event.target.value)} className="select input--kiosk">
      {optionsFor(list, value).map((option) => <option key={option} value={option}>{show(option)}</option>)}
    </select>
  );

  return (
    // The page's own inset and kiosk floor, as the Issue control wears them (page.tsx IssueToAthlete).
    <section ref={sectionRef} data-surface="kiosk" aria-labelledby={id('heading')} className="space-y-[var(--s4)] rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] bg-[rgba(0,0,0,.28)] p-[var(--s4)]">
      <h3 id={id('heading')} ref={headingRef} tabIndex={-1} className="t-command text-[length:var(--t-md)]">Edit {template.name}</h3>

      <fieldset disabled={saving || busy} className="min-w-0 space-y-[var(--s4)]">
        <div className="grid gap-[var(--s4)] md:grid-cols-2">
          {TEXT.map(({ key, label, max }) => (
            <div key={key} className="field">
              <label htmlFor={id(key)} {...LABEL}>{label}</label>
              <input id={id(key)} value={values.text[key]} onChange={(event) => setValues((prev) => ({ ...prev, text: { ...prev.text, [key]: event.target.value } }))} maxLength={max} className="input input--kiosk" />
            </div>
          ))}
          <div className="field">
            <label htmlFor={id('difficulty')} {...LABEL}>Difficulty</label>
            {select(id('difficulty'), values.difficulty, ['', ...VOCABULARIES.difficulty.values], (value) => setValues((prev) => ({ ...prev, difficulty: value })), (value) => (value === '' ? NOT_SET : value))}
          </div>
          <div className="field">
            <label htmlFor={id('duration')} {...LABEL}>Minutes</label>
            <input id={id('duration')} aria-describedby={id('duration-hint')} type="text" inputMode="numeric" value={values.duration} onChange={(event) => setValues((prev) => ({ ...prev, duration: event.target.value }))} className="input input--kiosk" />
            <p id={id('duration-hint')} className="text-[length:var(--t-md)] text-[color:var(--bone-200)]">Leave empty for {NOT_SET}.</p>
          </div>
          <div className="field">
            <label htmlFor={id('authorization')} {...LABEL}>Coach authorization</label>
            <select id={id('authorization')} value={values.requiresAuthorization ? 'required' : 'not_required'} onChange={(event) => setValues((prev) => ({ ...prev, requiresAuthorization: event.target.value === 'required' }))} className="select input--kiosk">
              <option value="required">Required</option>
              <option value="not_required">Not required</option>
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor={id('intent')} {...LABEL}>Intent</label>
          <textarea id={id('intent')} value={values.intent} onChange={(event) => setValues((prev) => ({ ...prev, intent: event.target.value }))} rows={3} maxLength={4000} className="textarea input--kiosk" />
        </div>
        <div className="field">
          <label htmlFor={id('notes')} {...LABEL}>Coach notes</label>
          <textarea id={id('notes')} value={values.coachNotes} onChange={(event) => setValues((prev) => ({ ...prev, coachNotes: event.target.value }))} rows={3} maxLength={4000} className="textarea input--kiosk" />
        </div>

        <fieldset className="min-w-0 space-y-[var(--s4)]">
          <legend className="t-command mb-[var(--s3)] text-[length:var(--t-md)]">The blocks</legend>
          {values.items.map((step, index) => {
            const stepId = (suffix: string) => id(`item-${step.key}${suffix}`);
            const last = values.items.length - 1;
            const control = 'btn btn--ghost disabled:cursor-not-allowed disabled:opacity-60';
            // The drill as the step holds it is always an option, named from the stored row, so a drill the list does not
            // carry (retired, or not loaded yet) never reads as "no library drill".
            const heldName = step.item ? step.item.head_drill_name ?? step.item.drill_name ?? 'The drill now on this step' : '';
            const listed = drills.list.some((drill) => drill.id === step.drill);
            return (
              <fieldset key={step.key} className="min-w-0 rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s4)]">
                <legend id={stepId('')} className="mb-[var(--s2)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">{stepNames[index]}</legend>
                <div className="mb-[var(--s3)] flex flex-wrap gap-[var(--s3)]">
                  <button type="button" data-step={step.key} data-target="up" aria-describedby={stepId('')} disabled={index === 0} onClick={() => moveStep(index, -1)} className={control}>Move up</button>
                  <button type="button" data-step={step.key} data-target="down" aria-describedby={stepId('')} disabled={index === last} onClick={() => moveStep(index, 1)} className={control}>Move down</button>
                  <button type="button" data-step={step.key} data-target="remove" aria-describedby={stepId('')} disabled={values.items.length === 1} onClick={() => removeStep(index)} className={control}>Remove step</button>
                </div>
                <div className="grid gap-[var(--s4)] md:grid-cols-2">
                  <div className="field md:col-span-2">
                    <label id={stepId('-drill-label')} htmlFor={stepId('-drill')} {...LABEL}>Library drill</label>
                    <select id={stepId('-drill')} aria-labelledby={`${stepId('')} ${stepId('-drill-label')}`} value={step.drill} onChange={(event) => setDrill(index, event.target.value)} className="select input--kiosk">
                      <option value="">No library drill (words below)</option>
                      {step.drill !== '' && !listed && <option value={step.drill}>{heldName || 'The drill chosen for this step'}</option>}
                      {drills.list.map((drill) => <option key={drill.id} value={drill.id}>{drill.name}</option>)}
                    </select>
                    {drills.status !== 'ready' && (
                      <button type="button" onClick={() => void loadDrills()} disabled={drills.status === 'loading'} className="btn btn--ghost mt-[var(--s2)]">
                        {drills.status === 'loading' ? 'Loading drills…' : drills.status === 'failed' ? 'Try loading the drills again' : 'Choose from the gym’s drills'}
                      </button>
                    )}
                  </div>
                  {ITEM_FIELDS.map(({ key, label }) => {
                    const fieldId = stepId(`-${key}`);
                    const named = { 'aria-labelledby': `${stepId('')} ${fieldId}-label` };
                    const value = step.v[key];
                    const onChange = (next: string) => setItem(index, key, next);
                    let field;
                    if (key === 'contact_level') {
                      field = select(fieldId, value, VOCABULARIES.contact_level.values, onChange, humanizeContactLevel, named);
                    } else if (key === 'scale_level') {
                      field = select(fieldId, value, ['', ...VOCABULARIES.scale_level.values], onChange, (level) => (level === '' ? 'None' : scaleLevelName(level)), named);
                    } else if (NUMBER_ITEM_KEYS.includes(key)) {
                      field = <input id={fieldId} {...named} type="text" inputMode="numeric" value={value} onChange={(event) => onChange(event.target.value)} className="input input--kiosk" />;
                    } else if (key === 'block') {
                      field = <input id={fieldId} {...named} data-step={step.key} data-target="block" value={value} onChange={(event) => onChange(event.target.value)} maxLength={200} className="input input--kiosk" />;
                    } else {
                      field = <textarea id={fieldId} {...named} value={value} onChange={(event) => onChange(event.target.value)} rows={2} maxLength={1000} className="textarea input--kiosk" />;
                    }
                    return (
                      <div key={key} className={key === 'free_text_drill' || key === 'coach_note' ? 'field md:col-span-2' : 'field'}>
                        <label id={`${fieldId}-label`} htmlFor={fieldId} {...LABEL}>{label}</label>
                        {field}
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}
          {drills.status === 'failed' && <p role="alert" className="text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]"><span aria-hidden="true">▲</span> The drill list could not be loaded. The drill this step already has is kept.</p>}
          <button type="button" data-step="add" onClick={addStep} className="btn btn--ghost">Add a step</button>
        </fieldset>
      </fieldset>

      {error && (
        <div role="alert" ref={alertRef} tabIndex={-1} className="rounded-[var(--r-md)] border-2 border-[color:var(--brass-300)] bg-[rgba(0,0,0,.28)] px-[var(--s3)] py-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--bone-100)]">
          <p><span aria-hidden="true">▲</span> <span>{error}</span></p>
          {/* A 409 means the template changed meanwhile, so "as it was" would not be true. */}
          {!unknown && (earlierUnknown || !stale) && <p className="mt-[var(--s2)]">{earlierUnknown ? SAVE_UNKNOWN : NOTHING_CHANGED}</p>}
        </div>
      )}

      <div className="flex flex-wrap gap-[var(--s3)]">
        <button type="button" onClick={() => void save()} disabled={saving || busy} className="btn disabled:cursor-not-allowed disabled:opacity-60">
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" onClick={onCancel} disabled={saving || busy} className="btn btn--ghost">Cancel</button>
      </div>
    </section>
  );
}
