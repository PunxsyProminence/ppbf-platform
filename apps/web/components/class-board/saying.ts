import { GYM_SAYINGS, pickSaying, sayingSource, type LibraryQuote } from '../gymSayings';

/**
 * The line for a day with nothing to show (ruling 8), picked the way
 * components/Chalkboard.tsx picks it: from the gym's quote library, and from
 * the gym's own GYM_SAYINGS when the library is empty or could not be read
 * (pass null); a fixed seed per board, so nothing reshuffles on a re-read.
 * Only a library quote carries its speaker, as on the chalkboard. Null when
 * there is nothing to say. A pure function: the caller does the read.
 */
export function boardSaying(quotes: readonly LibraryQuote[] | null, seed: string): { line: string; by?: string } | null {
  const source = sayingSource(quotes, 'anywhere');
  const saying = pickSaying('anywhere', seed, source);
  if (!saying) return null;
  return source !== GYM_SAYINGS ? { line: saying.line, by: saying.said_by } : { line: saying.line };
}
