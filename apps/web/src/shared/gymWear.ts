/**
 * WHAT THE GYM'S WEAR FOLLOWS: the days of a program phase, from its first to its last (/admin/program-phases). New on the
 * first day, worn out on the last, and clean again when it is over. By time, not by how many people come (the owner).
 *
 * One rule for the server, which draws every page by it, and for the page where the dates are picked, which says so.
 */
export interface WearingPhase {
  readonly phase_id: string;
  readonly started_on: string;
  readonly ended_on: string | null;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A calendar day as a count of days: no clock and no zone in it. NaN for anything else. */
function dayNumber(day: string | null): number {
  const parts = DAY.exec(day ?? '');
  return parts ? Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])) / 86_400_000 : NaN;
}
const length = (phase: WearingPhase) => dayNumber(phase.ended_on) - dayNumber(phase.started_on);

/**
 * The phase the walls follow on a day, or null: one that is running and has a last day. Of several programs' at once, the
 * longest, so that a two-week block beside it does not make the gym new again; then the one that began first.
 */
export function wearPhase<Phase extends WearingPhase>(phases: readonly Phase[], today: string): Phase | null {
  const running = phases.filter((one) => one.started_on <= today && one.ended_on !== null && today <= one.ended_on && length(one) > 0);
  return [...running].sort((a, b) => length(b) - length(a) || a.started_on.localeCompare(b.started_on) || a.phase_id.localeCompare(b.phase_id))[0] ?? null;
}

/**
 * How far through its days a phase is, 0 on the first and 1 on the last. In hundredths: every page carries it, for anybody
 * to see, and an exact fraction would give the two dates away. It draws the same to a mark or so.
 */
export function wearShare(phase: WearingPhase | null, today: string): number {
  if (!phase) return 0;
  const share = (dayNumber(today) - dayNumber(phase.started_on)) / length(phase);
  return Number.isFinite(share) ? Math.floor(Math.min(1, Math.max(0, share)) * 100 + 1e-9) / 100 : 0;
}

/** An athlete's own phone is as worn as it gets at this many hours trained. */
const PHONE_HOURS = 2000;
/**
 * How worn an athlete's own phone is, from the minutes they have trained: quicker at first, and a small mark now
 * and then after that. It follows no program and never starts over (the owner).
 */
export function ownWear(minutes: number): number {
  return Number.isFinite(minutes) && minutes > 0 ? Math.min(1, (minutes / 60 / PHONE_HOURS) ** 0.6) : 0;
}
