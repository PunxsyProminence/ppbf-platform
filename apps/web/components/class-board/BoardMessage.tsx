import type { ReactNode } from 'react';
import { W } from './words';

/**
 * The slate when no step is running: after class (a few big numbers), a day
 * with no class (a saying with the status line under it, ruling 8; pick it
 * with `boardSaying`), or a class that could not be read ("Could not read
 * today's class", never "No class today"). A number that was not read says
 * "Not read"; it never shows as 0 or as complete. `level` is the heading level.
 */
export type BigNumber = { value: string | null; label: string };

export function BoardMessage({
  heading,
  level = 2,
  saying,
  numbers = [],
  line,
  actions,
}: {
  heading: string;
  level?: 2 | 3 | 4;
  saying?: { line: string; by?: string } | null;
  numbers?: BigNumber[];
  line?: string;
  actions?: ReactNode;
}) {
  const H = `h${level}` as const;
  return (
    <div className="cb-msg">
      {saying ? (
        <blockquote className="cb-msg__quote">
          <p>{saying.line}</p>
          {saying.by ? <footer>{`— ${saying.by}`}</footer> : null}
        </blockquote>
      ) : null}
      <H className="cb-msg__h">{heading}</H>
      {numbers.length ? (
        <ul className="cb-msg__big">
          {numbers.map((n) => (
            <li key={n.label}>
              <b className={n.value == null ? 'cb-msg__nr' : undefined}>{n.value ?? W.dialNotRead}</b>
              {n.label}
            </li>
          ))}
        </ul>
      ) : null}
      {actions ? <div className="cb-msg__row">{actions}</div> : null}
      {line ? <p className="cb-msg__line">{line}</p> : null}
    </div>
  );
}
