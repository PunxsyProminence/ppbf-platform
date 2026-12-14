import type { ReactNode } from 'react';
import { W } from './words';

/**
 * The rack of name tags beside the plan: "Who's here 8 of 12", then the tags.
 * A count that was not read says "Not read", never 0, and an empty rack
 * that was not read says nothing more: never "Nobody is due today".
 * With no `of` (no due number is read yet) the count is "8 here", the tags on
 * Here, never "of" the roster.
 */
export function Rack({ here, of, empty = W.nobodyDue, loading = false, children }: {
  here: number | null;
  of?: number | null;
  empty?: string;
  /** Still being read, not failed: the dial's loading word, never "Not read". */
  loading?: boolean;
  children?: ReactNode;
}) {
  const whole = (n: number | null | undefined): n is number => n != null && Number.isInteger(n) && n >= 0;
  const read = whole(here) && (of === undefined || whole(of));
  const count = !read ? (loading ? W.dialLoading : W.dialNotRead) : of === undefined ? W.hereNow(here) : W.hereCount(here, of as number);
  const none = !children || (Array.isArray(children) && children.length === 0);
  return (
    <section className="cb-rack" aria-label={!read && loading ? W.dialSrLoading(W.whosHere) : `${W.whosHere}: ${count}`}>
      <p className="cb-rack__h" aria-hidden="true">
        {W.whosHere}
        <b>{count}</b>
      </p>
      {none ? (
        read ? <p className="cb-rack__empty">{empty}</p> : null
      ) : (
        <div className="cb-rack__tags">{children}</div>
      )}
    </section>
  );
}
