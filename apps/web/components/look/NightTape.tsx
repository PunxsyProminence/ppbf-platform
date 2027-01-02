'use client';

import { useCallback, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDayShort, gymDayIso } from '@/src/lib/gymTime';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';

import s from './NightTape.module.css';

const isDay = (day: unknown): day is string => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && formatGymDayShort(day) !== null;

/**
 * A STRIP OF TAPE FOR EVERY GOOD NIGHT: a day when somebody beat their own best, or a coach marked a milestone
 * (src/server/pilot/goodNights.ts). Each has its date on it and nothing else: who it was, and what, is nobody's to read off
 * a wall. The newest is the cleanest, and they get dirtier as they hang.
 *
 * On the coach's floor they are the gym's, and come down when the next program starts. In an athlete's Locker they are
 * that athlete's own, and never do. With none, or where they could not be read, nothing hangs and nothing is said.
 *
 * Tape is the boxing gym's mark: another sport's gym draws its own (Jason, 2027-01-02).
 */
export default function NightTape({ name, about }: { readonly name: string; readonly about: string }) {
  const [days, setDays] = useState<readonly string[]>([]);
  const read = useCallback(async (signal: AbortSignal) => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/good-nights`, { credentials: 'include', cache: 'no-store', signal });
      const body = (await response.json()) as { days?: unknown };
      if (signal.aborted) return;
      if (response.ok && Array.isArray(body.days)) setDays(body.days.filter(isDay));
      // Signed out, or somebody else now: what hangs here was not theirs. A server that is down leaves it up.
      else if (response.status === 401 || response.status === 403) setDays([]);
    } catch {
      // What hangs stays up.
    }
  }, []);
  useRereadOnReturn(read);

  if (days.length === 0) return null;
  // A strip says its year once the same day has come round again.
  const today = gymDayIso() ?? '';
  const aYearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
  return (
    <section className={s.wall} data-own aria-label={name}>
      <h2 className={s.name}>{name}</h2>
      <p className={s.about}>{about}</p>
      <ul className={s.strips}>
        {days.map((day) => <li key={day}><time dateTime={day}>{day > aYearAgo ? formatGymDayShort(day) : `${formatGymDayShort(day)}, ${day.slice(0, 4)}`}</time></li>)}
      </ul>
    </section>
  );
}
