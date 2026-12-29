'use client';

import type { MouseEvent, ReactNode, Ref } from 'react';

import { SLEEP_HOURS_MAX, SLEEP_HOURS_MIN, SLEEP_HOURS_TYPICAL_MAX, SLEEP_HOURS_TYPICAL_MIN, type WellnessScale } from '@/src/shared/wellnessScales';

import s from './AthleteCheckInRoom.module.css';

/**
 * HOW I FEEL TODAY IN THE NEW LOOK (issue #3131, lane D): a locker door with one question on it, five strips of tape to
 * pick from and a brass gauge; then the answers on a card, pinned up, with Change beside each.
 *
 * AthleteCheckInPanel keeps the answers, the draft, the steps, the double-tap guard and Save, and hands these what to
 * draw. Nothing here is sent or stored.
 *
 * SLEEP IS QUESTION 5 OF 5 HERE (Look Overwatch on #3151, answer A), where the old look keeps it under Add more detail.
 * It is the same field: a number of hours, blank until the athlete fills it in, and not sent when blank.
 *
 * THE GAUGE IS NOT A VERDICT. It has numbers and no red or green, it is hidden from a screen reader, and with nothing
 * picked its needle hangs off the scale.
 */

/** Needle straight down: off the scale. */
const AT_REST = 180;

function Gauge({ marks, angle }: { marks: readonly number[]; angle: number }) {
  return (
    <div className={s.gauge} aria-hidden="true">
      {marks.map((mark, i) => <b key={mark} style={{ rotate: `${-120 + (240 * i) / (marks.length - 1)}deg` }}><span style={{ rotate: `${120 - (240 * i) / (marks.length - 1)}deg` }}>{mark}</span></b>)}
      <i className={s.needle} style={{ rotate: `${angle}deg` }} />
    </div>
  );
}

export function CheckInDoor({ headingRef, children }: { headingRef: Ref<HTMLHeadingElement>; children: ReactNode }) {
  return (
    <div className={s.door} data-own="">
      <h3 ref={headingRef} tabIndex={-1}>How I feel today</h3>
      {children}
    </div>
  );
}

interface StepProps {
  /** "2 of 5", and its id: read with the question when focus lands on it. */
  readonly count: string;
  readonly countId: string;
  readonly legendRef: Ref<HTMLLegendElement>;
  readonly hasBack: boolean;
  readonly onBack: () => void;
  readonly onSkip: () => void;
}

export function CheckInQuestion({ scale, value, onPick, count, countId, legendRef, hasBack, onBack, onSkip, step }: StepProps & {
  readonly scale: WellnessScale;
  readonly value: number | undefined;
  readonly onPick: (value: number, event: MouseEvent<HTMLButtonElement>) => void;
  readonly step: number;
}) {
  return (
    <div className={s.ask} data-check-in-step={step}>
      <p id={countId} className={s.count}>{count}</p>
      <Gauge marks={[1, 2, 3, 4, 5]} angle={value === undefined ? AT_REST : -120 + (value - 1) * 60} />
      <fieldset>
        <legend ref={legendRef} tabIndex={-1} aria-describedby={countId}>{scale.question}</legend>
        <div className={s.strips}>
          {scale.anchors.map((anchor, index) => (
            <button
              key={anchor}
              type="button"
              aria-label={`${scale.question} ${index + 1}: ${anchor}`}
              aria-pressed={value === index + 1}
              onClick={(event) => onPick(index + 1, event)}
            >
              <b>{index + 1}</b><span>{anchor}</span>
            </button>
          ))}
        </div>
        {value === undefined ? <p>Not answered — you can skip this.</p> : null}
      </fieldset>
      <div className={s.ways}>
        {hasBack ? <button type="button" onClick={onBack}>Back</button> : <span />}
        <button type="button" onClick={onSkip}>Skip</button>
      </div>
    </div>
  );
}

export const SLEEP_QUESTION = 'How many hours did you sleep?';

export function CheckInSleep({ value, onChange, onHalfHour, count, countId, legendRef, hasBack, onBack, onSkip, step }: StepProps & {
  readonly value: string;
  readonly onChange: (value: string) => void;
  /** A press on − or +, with what it makes the hours. The panel drops the second half of a double tap. */
  readonly onHalfHour: (value: string, event: MouseEvent<HTMLButtonElement>) => void;
  readonly step: number;
}) {
  const hours = value.trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value);
  // The first press on a blank box says 8, as the mockup does. Nothing is there until it is pressed.
  const by = (more: number) => String(hours === null ? 8 : Math.min(SLEEP_HOURS_MAX, Math.max(SLEEP_HOURS_MIN, Math.round((hours + more) * 10) / 10)));
  return (
    <div className={s.ask} data-check-in-step={step}>
      <p id={countId} className={s.count}>{count}</p>
      <Gauge marks={[4, 6, 8, 10, 12]} angle={hours === null ? AT_REST : -120 + (Math.min(12, Math.max(4, hours)) - 4) * 30} />
      <fieldset>
        <legend ref={legendRef} tabIndex={-1} aria-describedby={countId} id="check-in-sleep-question">{SLEEP_QUESTION}</legend>
        <div className={s.hours}>
          <button type="button" aria-label="Half an hour less" onClick={(event) => onHalfHour(by(-0.5), event)}>−</button>
          <input
            id="check-in-sleep"
            type="number"
            inputMode="decimal"
            step="0.5"
            min={SLEEP_HOURS_TYPICAL_MIN}
            max={SLEEP_HOURS_TYPICAL_MAX}
            value={value}
            aria-labelledby="check-in-sleep-question"
            placeholder="–"
            onChange={(event) => onChange(event.target.value)}
          />
          <button type="button" aria-label="Half an hour more" onClick={(event) => onHalfHour(by(0.5), event)}>+</button>
        </div>
        {value.trim() === '' ? <p>Leave blank to skip</p> : null}
      </fieldset>
      <div className={s.ways}>
        {hasBack ? <button type="button" onClick={onBack}>Back</button> : <span />}
        <button type="button" onClick={onSkip}>{value.trim() === '' ? 'Skip' : 'Next'}</button>
      </div>
    </div>
  );
}

export function CheckInAnswers({ answers, onChange }: {
  /** The words picked, or null for a question left blank. */
  readonly answers: ReadonlyArray<{ readonly question: string; readonly words: string | null }>;
  readonly onChange: (step: number) => void;
}) {
  return (
    <ul role="list" className={s.card} data-paper="" data-check-in-answers="">
      {answers.map(({ question, words }, step) => (
        <li key={question}>
          <p>{question} <b>{words ?? 'Not answered'}</b></p>
          <button type="button" aria-label={`Change: ${question}`} onClick={() => onChange(step)}>Change</button>
        </li>
      ))}
    </ul>
  );
}

export function CheckInSave({ saving, error, onSave }: { saving: boolean; error: string; onSave: () => void }) {
  return (
    <div className={s.save} data-own="">
      <button type="button" onClick={onSave} disabled={saving}>{saving ? 'Saving…' : 'Save how I feel'}</button>
      {error !== '' ? <p role="alert">{error}</p> : null}
    </div>
  );
}
