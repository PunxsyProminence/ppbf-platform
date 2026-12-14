import { W } from './words';

/**
 * One line of the plan before class: minutes, then the step name in chalk.
 * Pressing it opens the coach note under it (the note is optional, ruling 7).
 * A step with no set minutes says "You set the time" (ruling 11); it never
 * shows a number it does not have.
 */
export function StepLine({
  minutes,
  name,
  open,
  note,
  onToggle,
  onFullDrill,
}: {
  minutes: number | null;
  name: string;
  open: boolean;
  note?: string;
  onToggle?: () => void;
  onFullDrill?: () => void;
}) {
  return (
    <li className="cb-step">
      <button type="button" className="cb-step__line" aria-expanded={open} onClick={onToggle}>
        <b className="cb-step__min">
          {minutes == null ? <span aria-hidden="true">–</span> : minutes}
        </b>
        <span className="cb-step__name">
          {name}
          {minutes == null ? <small className="cb-step__free">{W.youSetTime}</small> : null}
        </span>
      </button>
      {open && (note || onFullDrill) ? (
        <div className="cb-step__det">
          {note ? <p>{note}</p> : null}
          {onFullDrill ? (
            <button type="button" className="cb-chalk-btn" onClick={onFullDrill}>
              {W.fullDrill}
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
