import { formatGymTimeOfDay } from '@/lib/gymTime';
import { GLYPH, W } from './words';

/**
 * A new thing that needs the coach, in its own row under the header, so it
 * never covers the safety tags or the clock. Kind and name only: there is no
 * prop for report text, because athletes can see the board while a class
 * runs (OD-2026-11-23-006; PACKAGE.md rule 4). Opening it does not clear it.
 *
 * `failed` is a check for new alerts that did not go through: the last known
 * row stays with the time it was read, and the row says it could not check
 * (PACKAGE.md, failed-read table). With no alert and no failure it draws nothing.
 */
/* A known kind only, never free text, so report words cannot reach the board (OD-2026-11-23-006). */
export type Alert = { kind: keyof typeof W.alertKind; who: string; count?: number };

export function AlertRow({ alert, failed, onOpen }: { alert?: Alert | null; failed?: { at?: Date | string }; onOpen?: () => void }) {
  if (!alert && !failed) return null;
  const at = failed?.at ? formatGymTimeOfDay(failed.at) : null;
  const count = alert?.count != null && Number.isInteger(alert.count) && alert.count > 1 ? alert.count : 1;
  /* A kind the board does not know is never printed as data: the row keeps the name and NEW, without a kind word. */
  const kind = alert && Object.hasOwn(W.alertKind, alert.kind) ? W.alertKind[alert.kind] : null;
  return (
    <div className={`cb-alert${alert ? '' : ' cb-alert--quiet'}`} role={alert && !failed ? 'alert' : 'status'}>
      <p>
        {alert ? (
          <>
            <small>{failed ? `${at ? W.lastKnown(at) : W.lastKnownShort}:` : `${GLYPH.stop} ${W.newAlert(count)}`}</small>
            {`${kind ? `${kind}: ` : ''}${alert.who}${count > 1 ? W.andMore(count - 1) : ''}`}
          </>
        ) : null}
        {failed ? <span className="cb-alert__failed">{`${GLYPH.unknown} ${W.alertsNotChecked}`}</span> : null}
      </p>
      {alert && onOpen ? (
        <button type="button" className="cb-alert__open" onClick={onOpen}>
          {W.open}
        </button>
      ) : null}
    </div>
  );
}
