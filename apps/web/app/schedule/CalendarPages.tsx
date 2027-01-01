import type { ReactNode } from 'react';

import { formatGymCustom, gymDayIso } from '@/src/lib/gymTime';

import s from './ScheduleRoom.module.css';

/**
 * THE SCHEDULE AS A WALL CALENDAR: one page a day, by the gym's own clock, with that day's classes listed on it in the
 * order they came. The page draws each class and hands it over; nothing here reads, writes or decides anything.
 *
 * A class whose start cannot be read hangs on a page without a date, and its row says what the page says of it.
 */
export default function CalendarPages<Item extends { readonly class_id: string; readonly start_at: string }>({ items, draw, past = false }: {
  readonly items: readonly Item[];
  readonly draw: (item: Item) => ReactNode;
  /** The list under "Past and cancelled": a smaller page, one heading further down. */
  readonly past?: boolean;
}) {
  const days = new Map<string | null, Item[]>();
  for (const item of items) {
    const day = gymDayIso(item.start_at);
    days.set(day, [...(days.get(day) ?? []), item]);
  }
  const Heading = past ? 'h4' : 'h3';
  return (
    <div className={past ? `${s.days} ${s.past}` : s.days}>
      {[...days].map(([day, classes]) => {
        const part = (options: Intl.DateTimeFormatOptions) => formatGymCustom(classes[0].start_at, options);
        return (
          <div key={day ?? 'no date'} className={s.day} data-paper>
            {day ? (
              <Heading className={s.date}>
                <span className="sr-only">{part({ weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</span>
                <span aria-hidden="true">{part({ weekday: 'short' })}</span>
                <b aria-hidden="true">{part({ day: 'numeric' })}</b>
                <span aria-hidden="true">{part({ month: 'short' })} {part({ year: 'numeric' })}</span>
              </Heading>
            ) : null}
            <ul role="list" className={s.classes}>
              {classes.map((item) => <li key={item.class_id}>{draw(item)}</li>)}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
