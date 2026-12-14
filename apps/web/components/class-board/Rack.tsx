import type { ReactNode } from 'react';
import { W } from './words';

/**
 * The rack of name tags beside the plan: "Who's here 8 of 12", then the tags.
 * A count that was not read says "Not read", never 0, and an empty rack
 * that was not read says nothing more: never "Nobody is due today".
 */
export function Rack({ here, of, children }: { here: number | null; of: number | null; children?: ReactNode }) {
  const read = here != null && of != null && Number.isInteger(here) && Number.isInteger(of) && here >= 0 && of >= 0;
  const count = read ? W.hereCount(here, of) : W.dialNotRead;
  const empty = !children || (Array.isArray(children) && children.length === 0);
  return (
    <section className="cb-rack" aria-label={`${W.whosHere}: ${count}`}>
      <p className="cb-rack__h" aria-hidden="true">
        {W.whosHere}
        <b>{count}</b>
      </p>
      {empty ? (
        read ? <p className="cb-rack__empty">{W.nobodyDue}</p> : null
      ) : (
        <div className="cb-rack__tags">{children}</div>
      )}
    </section>
  );
}
