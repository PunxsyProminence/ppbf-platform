import { GLYPH, W } from './words';

export type TrayStep = { name: string; state: 'reached' | 'now' | 'ahead' };

/**
 * The chalk tray under the board: one slot per step. A step the class got to
 * is "reached", never "done" (PACKAGE.md rule 6); the step running now is
 * lit. The caller decides which is which.
 */
export function ChalkTray({ steps, onPick }: { steps: TrayStep[]; onPick?: (index: number) => void }) {
  return (
    <div className="cb-tray" role="group" aria-label={W.stepsInClass}>
      {steps.length === 0 ? (
        <button type="button" className="cb-tray__slot" disabled>
          <span>{W.noStepsToday}</span>
        </button>
      ) : (
        steps.map((s, i) => (
          <button
            key={i}
            type="button"
            className={`cb-tray__slot cb-tray__slot--${s.state}`}
            aria-current={s.state === 'now' ? 'step' : undefined}
            aria-label={`${W.stepOf(i + 1, steps.length)}: ${s.name}${s.state === 'ahead' ? '' : `, ${W[s.state]}`}`}
            onClick={onPick ? () => onPick(i) : undefined}
          >
            <span aria-hidden="true">{s.state === 'reached' ? GLYPH.here : i + 1}</span>
          </button>
        ))
      )}
    </div>
  );
}
