'use client';

import { useEffect, useState } from 'react';
import { apiBase } from '@/lib/apiBase';
import { formatGymClock24, formatGymDateShort, formatGymDateTimeShort, gymDayIso } from '@/src/lib/gymTime';

// What a coach says about an intervention as it starts (SHADOW-LEDGER-1, SIA-05 and SIA-19): the
// setting it is trained in, when it started, and the decision behind it. Each is the coach's answer
// or no answer: nothing here is filled in by a guess, and an unanswered field is sent as nothing.
// Wording PROPOSED.

/** The nine setting words the behaviour reports use (ATTEMPT_CONTEXTS, behaviourObservations.ts). */
export const SETTINGS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'context:session', label: 'Session' },
  { value: 'context:drill_assignment', label: 'Drill assignment' },
  { value: 'context:assessment', label: 'Assessment' },
  { value: 'context:film_study', label: 'Film study' },
  { value: 'context:open_floor', label: 'Open floor' },
  { value: 'context:technical_sparring', label: 'Technical sparring' },
  { value: 'context:sparring_games', label: 'Sparring games' },
  { value: 'context:sparring_drills', label: 'Sparring drills' },
  { value: 'context:open_sparring', label: 'Open sparring' },
];

export function settingLabel(key: string | null | undefined): string {
  if (!key) return 'not answered';
  return SETTINGS.find((setting) => setting.value === key)?.label ?? key;
}

/** A recorded time as a datetime-local box holds it, on the gym's clock; '' when there is none. */
export function gymDateTimeBox(iso: string | null | undefined): string {
  if (!iso) return '';
  const day = gymDayIso(iso);
  const clock = formatGymClock24(iso);
  // Some engines write midnight as "24:00".
  return day && clock ? `${day}T${clock.replace(/^24:/, '00:')}` : '';
}

export function SettingField({ id, value, hint, onChange }: {
  readonly id: string;
  readonly value: string;
  readonly hint?: string;
  readonly onChange: (next: string) => void;
}) {
  return (
    <div className="field">
      <label className="t-label" htmlFor={id}>Setting trained in (optional)</label>
      <select id={id} className="select" value={value} aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(e) => onChange(e.target.value)}>
        <option value="">Not answered</option>
        {SETTINGS.map((setting) => (
          <option key={setting.value} value={setting.value}>{setting.label}</option>
        ))}
      </select>
      {hint && <p id={`${id}-hint`} className="t-body text-[color:var(--bone-300)]" style={{ fontSize: 'var(--t-sm)' }}>{hint}</p>}
    </div>
  );
}

export interface InterventionStart {
  setting: string;
  when: '' | 'now' | 'earlier';
  /** The typed date and time, on the gym's clock. Used only when `when` is 'earlier'. */
  earlier: string;
  decisionId: string;
}

/** The form after `sent` went through: an answer not touched since goes back to how the form opens, so
 * it is never carried onto other work; one given while `sent` was on its way is for the next start. */
export function startAfter(sent: InterventionStart, current: InterventionStart, opening: InterventionStart): InterventionStart {
  const sameTime = current.when === sent.when && current.earlier === sent.earlier;
  return {
    setting: current.setting === sent.setting ? opening.setting : current.setting,
    when: sameTime ? opening.when : current.when,
    earlier: sameTime ? opening.earlier : current.earlier,
    decisionId: current.decisionId === sent.decisionId ? opening.decisionId : current.decisionId,
  };
}

interface DecisionOption {
  decision_id: string;
  /** Left out on the class screen, which other people in the gym can see. */
  decision_text?: string;
  decided_at: string;
}

const DECISION_TEXT_SHOWN = 90;
const shortened = (text: string) => (text.length > DECISION_TEXT_SHOWN ? `${text.slice(0, DECISION_TEXT_SHOWN)}…` : text);

export default function InterventionStartFields({ idPrefix, floor = false, athleteId, value, onChange }: {
  readonly idPrefix: string;
  /** On the class screen: floor type and tap sizes, words for logging work already done, and each
   * decision by its date and time only. Its text is about an athlete, and the screen is shared, so
   * the server is asked to send none of it. */
  readonly floor?: boolean;
  readonly athleteId: string;
  readonly value: InterventionStart;
  readonly onChange: (next: InterventionStart) => void;
}) {
  // The decisions read, and whose they are: another athlete's are never offered while theirs load.
  const [read, setRead] = useState<{ athleteId: string; decisions: DecisionOption[]; failed: boolean } | null>(null);

  useEffect(() => {
    if (!athleteId) return undefined;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/shadow/decisions?athleteId=${encodeURIComponent(athleteId)}${floor ? '&details=none' : ''}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('load failed');
        const { decisions } = (await response.json()) as { decisions?: Array<DecisionOption & { status: string }> };
        if (controller.signal.aborted) return;
        // One replaced or reversed since is no longer what the work rests on. Only what the list shows
        // is kept: The Work's answer also carries the athlete's medical status, which it has no use for.
        const standing = (decisions ?? []).filter((decision) => decision.status === 'active')
          .map(({ decision_id, decision_text, decided_at }) => (floor ? { decision_id, decided_at } : { decision_id, decision_text, decided_at }));
        setRead({ athleteId, decisions: standing, failed: false });
      } catch {
        if (!controller.signal.aborted) setRead({ athleteId, decisions: [], failed: true });
      }
    })();
    return () => controller.abort();
  }, [athleteId, floor]);

  const mine = read?.athleteId === athleteId ? read : null;
  const hint = !athleteId ? 'Choose an athlete to see their decisions.'
    : !mine ? 'Loading their decisions…'
      : mine.failed ? `Their decisions could not be loaded. You can still ${floor ? 'log' : 'start'} without one.`
        : mine.decisions.length === 0 ? 'This athlete has no current decision on record.'
          : `It cannot be added or changed ${floor ? 'once this is logged' : 'after the start'}.`;

  return (
    <>
      <SettingField id={`${idPrefix}-setting`} value={value.setting} onChange={(setting) => onChange({ ...value, setting })} />
      <div className="field">
        <label className="t-label" htmlFor={`${idPrefix}-when`}>{floor ? 'When it started (optional)' : 'When it started'}</label>
        <select id={`${idPrefix}-when`} className="select" value={value.when}
          onChange={(e) => onChange({ ...value, when: e.target.value as InterventionStart['when'] })}>
          <option value="">Not answered</option>
          <option value="now">Now</option>
          <option value="earlier">Earlier</option>
        </select>
      </div>
      {value.when === 'earlier' && (
        <div className="field">
          <label className="t-label" htmlFor={`${idPrefix}-earlier`}>Started at (gym time)</label>
          <input id={`${idPrefix}-earlier`} type="datetime-local" className={floor ? 'input input--kiosk' : 'input'} value={value.earlier}
            onChange={(e) => onChange({ ...value, earlier: e.target.value })} />
        </div>
      )}
      <div className="field md:col-span-2">
        <label className="t-label" htmlFor={`${idPrefix}-decision`}>Decision behind this (optional)</label>
        <select id={`${idPrefix}-decision`} className="select" value={value.decisionId} aria-describedby={`${idPrefix}-decision-hint`}
          onChange={(e) => onChange({ ...value, decisionId: e.target.value })}>
          <option value="">None named</option>
          {(mine?.decisions ?? []).map((decision) => (
            <option key={decision.decision_id} value={decision.decision_id}>
              {decision.decision_text === undefined
                ? formatGymDateTimeShort(decision.decided_at) ?? decision.decided_at
                : `${formatGymDateShort(decision.decided_at) ?? decision.decided_at} · ${shortened(decision.decision_text)}`}
            </option>
          ))}
        </select>
        <p id={`${idPrefix}-decision-hint`} className="t-body text-[color:var(--bone-300)]" style={floor ? undefined : { fontSize: 'var(--t-sm)' }}>{hint}</p>
      </div>
    </>
  );
}
