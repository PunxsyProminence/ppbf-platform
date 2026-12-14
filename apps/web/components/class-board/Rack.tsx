import type { ReactNode } from 'react';
import { W } from './words';

/**
 * The rack of name tags beside the plan: "Who's here 8 of 12", then the tags.
 * A count that was not read says "Not read", never 0. With no names due it
 * says so, and anyone who walks in shows up on it.
 */
export function Rack({ here, of, children }: { here: number | null; of: number | null; children?: ReactNode }) {
  const count = here == null || of == null ? W.dialNotRead : W.hereCount(here, of);
  const empty = !children || (Array.isArray(children) && children.length === 0);
  return (
    <section className="cb-rack" aria-label={`${W.whosHere}: ${count}`}>
      <p className="cb-rack__h" aria-hidden="true">
        {W.whosHere}
        <b>{count}</b>
      </p>
      {empty ? (
        <p className="cb-rack__empty">{W.nobodyDue}</p>
      ) : (
        <div className="cb-rack__tags" role="list">
          {children}
        </div>
      )}
    </section>
  );
}
