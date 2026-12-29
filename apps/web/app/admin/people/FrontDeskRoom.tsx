import type { ReactNode } from 'react';

import s from './FrontDesk.module.css';

/**
 * THE GYM OFFICE IN THE NEW LOOK: the front desk of an old gym. On the left what the desk reads first and the doors
 * to the other office pages; on the right the tabs and a rack of time cards, one a person. The page draws every part
 * and hands it over; nothing here reads, writes or decides anything.
 *
 * On a phone it is one column in the order it is written: the morning check, the people, then the office pages.
 */
export default function FrontDeskRoom({ intro, links, today, officePages, children }: {
  readonly intro: ReactNode;
  readonly links: ReactNode;
  readonly today: ReactNode;
  readonly officePages: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <main className="room room--office min-h-screen px-[var(--s4)] py-[var(--s6)] sm:px-[var(--s5)]">
      <div className={s.desk}>
        <header className={s.top}>
          <div>
            <p className="t-eyebrow">Front desk</p>
            <h1>Gym Office</h1>
            <p className="t-body">{intro}</p>
          </div>
          <div className={s.links}>
            {links}
            <a href="#office-pages" className="btn btn--ghost">Office pages</a>
          </div>
        </header>
        <div className={s.today}>{today}</div>
        <div className={s.work}>{children}</div>
        <div id="office-pages" className={s.pages} data-paper>{officePages}</div>
      </div>
    </main>
  );
}
