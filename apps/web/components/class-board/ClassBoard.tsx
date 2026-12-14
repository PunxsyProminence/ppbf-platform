import type { ReactNode } from 'react';
import { W } from './words';

/**
 * The board: wooden frame, slate, and the header with the class name and the
 * safety tags. It only lays out what it is given (CHALKBOARD-1 ruling 2):
 * `alert`, `strip`, the stage (`children`) and `tray` are drawn in that
 * order, so a new alert gets its own row and never covers the safety tags.
 */
export function ClassBoard({
  title,
  sub,
  safety,
  alert,
  strip,
  tray,
  children,
}: {
  title: string;
  sub?: ReactNode;
  safety?: ReactNode;
  alert?: ReactNode;
  strip?: ReactNode;
  tray?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="cb-board" aria-label={W.board}>
      <header className="cb-head">
        <div className="cb-head__words">
          <h1 className="cb-head__title">{title}</h1>
          {sub ? <p className="cb-head__sub">{sub}</p> : null}
        </div>
        {safety ? (
          <div className="cb-head__safe" role="group" aria-label={W.safetyGroup}>
            {safety}
          </div>
        ) : null}
      </header>
      {alert}
      {strip}
      <div className="cb-stage">{children}</div>
      {tray}
    </section>
  );
}
