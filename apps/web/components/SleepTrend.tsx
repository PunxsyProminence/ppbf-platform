import { formatCalendarDay } from '@/lib/calendarDay';
import { SLEEP_HOURS_TYPICAL_MAX } from '@/src/shared/wellnessScales';

// Map item 20: the sleep hours an athlete reported on their recent check-ins,
// newest first. Shown to the athlete (their own) and to staff (one athlete at
// a time).
//
// READ ONLY AND NOTHING DERIVED. Each row is the day and the hours as stored;
// a skipped question says so rather than drawing as zero. No average, no
// target line, no colour that grades the night, and no advice: there is no
// sourced guidance in the app for it, and a self-report is not a measurement.
// The bar is only a visual length -- full width at SLEEP_HOURS_TYPICAL_MAX,
// the top of the typical range the check-in form already uses -- not a score.

export interface SleepTrendItem {
  checked_in_on: string;
  sleep_hours: number | null;
}

export function sleepBarPercent(hours: number): number {
  return Math.max(0, Math.min(100, (hours / SLEEP_HOURS_TYPICAL_MAX) * 100));
}

export default function SleepTrend({ items, heading }: { items: readonly SleepTrendItem[]; heading: string }) {
  return (
    <section aria-label={heading} className="space-y-[var(--s2)]">
      <h4 className="t-label">{heading}</h4>
      {items.length === 0 ? (
        <p className="t-muted">No check-ins recorded yet.</p>
      ) : (
        <ul className="space-y-[var(--s3)]">
          {items.map((item) => (
            /* The words on one line, wrapping whole when the panel is narrow, and
               the bar on its own full-width line. Fixed side columns could not
               hold the kiosk's .t-data size: the date broke and "not answered"
               ran to the panel edge (UI walk 2026-12-23, U-12). Every bar keeps
               the same track, so the lengths still compare. The gap between rows is
               wider than the gap inside one, so a bar reads with its own date. */
            <li
              key={item.checked_in_on}
              className="flex flex-wrap items-baseline justify-between gap-x-[var(--s3)] gap-y-[var(--s1)]"
              style={{ fontSize: 'var(--t-sm)' }}
            >
              <span className="t-data whitespace-nowrap">{formatCalendarDay(item.checked_in_on)}</span>
              <span aria-hidden="true" className="order-last block h-[0.5rem] basis-full rounded-[var(--r-sm)] bg-[rgba(0,0,0,.28)]">
                {item.sleep_hours !== null && (
                  <span
                    className="block h-full rounded-[var(--r-sm)] bg-[color:var(--bone-400)]"
                    style={{ width: `${sleepBarPercent(item.sleep_hours)}%` }}
                  />
                )}
              </span>
              <span className={`t-data whitespace-nowrap${item.sleep_hours === null ? ' text-[color:var(--bone-400)]' : ''}`}>
                {item.sleep_hours === null ? 'not answered' : `${item.sleep_hours} hours`}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="t-muted">Self-reported at check-in.</p>
    </section>
  );
}
