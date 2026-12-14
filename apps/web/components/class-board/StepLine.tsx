import { W } from './words';

/**
 * One line of the plan before class: minutes, then the step name in chalk.
 * Pressing it opens the coach note under it (the note is optional, ruling 7);
 * a line with no note and no drill is not a button.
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
  const inner = (
    <>
      <b className="cb-step__min">{minutes == null ? <span aria-hidden="true">–</span> : minutes}</b>
      <span className="cb-step__name">
        {name}
        {minutes == null ? <small className="cb-step__free">{W.youSetTime}</small> : null}
      </span>
    </>
  );
  /* A line opens only when it has something to show; otherwise it is not a button (no press that does nothing). */
  const opens = !!onToggle && !!(note || onFullDrill);
  return (
    <li className="cb-step">
      {opens ? (
        <button type="button" className="cb-step__line" aria-expanded={open} onClick={onToggle}>
          {inner}
        </button>
      ) : (
        <div className="cb-step__line">{inner}</div>
      )}
      {opens && open ? (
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
