import { GLYPH, W } from './words';

export type TrayStep = { name: string; state: 'reached' | 'now' | 'ahead' };

/**
 * The chalk tray under the board: one slot per step. A step the class got to
 * is "reached", never "done" (PACKAGE.md rule 6); the step running now is
 * lit. The caller decides which is which. `steps: null` is a read that
 * failed, so it never looks like a class with no plan. With no `onPick` the
 * slots are not buttons: nothing offers a press that does nothing.
 */
export function ChalkTray({ steps, onPick }: { steps: TrayStep[] | null; onPick?: (index: number) => void }) {
  if (steps == null || steps.length === 0) {
    return (
      <div className="cb-tray" role="group" aria-label={W.stepsInClass}>
        {steps == null ? (
          <p className="cb-tray__slot cb-tray__note" role="status">
            <span aria-hidden="true">{`${GLYPH.unknown} `}</span>
            {W.stepsNotRead}
          </p>
        ) : (
          <p className="cb-tray__slot cb-tray__note">{W.noStepsToday}</p>
        )}
      </div>
    );
  }
  return (
    <div className="cb-tray" role={onPick ? 'group' : 'list'} aria-label={W.stepsInClass}>
      {steps.map((s, i) => {
        const props = {
          className: `cb-tray__slot cb-tray__slot--${s.state}`,
          'aria-current': s.state === 'now' ? ('step' as const) : undefined,
          'aria-label': `${W.stepOf(i + 1, steps.length)}: ${s.name}${s.state === 'ahead' ? '' : `, ${W[s.state]}`}`,
        };
        const mark = <span aria-hidden="true">{s.state === 'reached' ? GLYPH.here : i + 1}</span>;
        return onPick ? (
          <button key={i} type="button" {...props} onClick={() => onPick(i)}>
            {mark}
          </button>
        ) : (
          <span key={i} role="listitem" {...props}>
            {mark}
          </span>
        );
      })}
    </div>
  );
}
