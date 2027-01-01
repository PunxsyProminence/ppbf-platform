'use client';

import { createContext, type KeyboardEvent, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';

import s from './OpenBook.module.css';

/**
 * ONE ATHLETE'S PASSBOOK AS AN OPEN BOOK (issue #3131): the athlete and their attendance on the left page, and on the
 * right one page at a time, turned by the tabs along its edge. The page hands every part over; nothing here reads,
 * writes or decides anything.
 *
 * A SHUT PAGE IS STILL THERE. Every part is drawn, and reads what it reads, when the book opens, so what was typed on a
 * page is on it when the coach turns back. A shut page is out of sight by the sheet's own rule and not by `hidden`,
 * because paper has no tabs: printing the book prints all of it.
 *
 * AND IT HIDES NO TROUBLE. While a part shows an alert of its own (a read that failed, a save nobody is sure of), its tab
 * says there is a notice behind it. What the notice says stays the part's own business.
 */
export interface BookTab {
  readonly id: string;
  readonly name: string;
  /** The book holds nothing for this page, and its tab says so. Not said of a part that does its own reading. */
  readonly empty?: boolean;
  /** What the book already knows behind this tab that must not wait for a press, in its own words. */
  readonly says?: string;
}

const Open = createContext<{ readonly at: string; readonly prefix: string; readonly tell: (tab: string, notice: boolean) => void } | null>(null);

/** Give it the athlete as its `key`: another athlete's book opens on its first page. */
export default function OpenBook({ drawn, tabs, left, children }: {
  /** False in the old look: the parts, one under the other, and no book. */
  readonly drawn: boolean;
  readonly tabs: readonly BookTab[];
  readonly left: ReactNode;
  readonly children: ReactNode;
}) {
  const [at, setAt] = useState(tabs[0].id);
  const [notices, setNotices] = useState<readonly string[]>([]);
  const tell = useCallback((tab: string, notice: boolean) => {
    setNotices((now) => (now.includes(tab) === notice ? now : notice ? [...now, tab] : now.filter((one) => one !== tab)));
  }, []);
  const prefix = useId();
  const rail = useRef<HTMLDivElement>(null);
  if (!drawn) return <>{left}{children}</>;

  const turn = (event: KeyboardEvent) => {
    // Alt and an arrow is the browser's own Back.
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const now = tabs.findIndex((tab) => tab.id === at);
    const to = { ArrowRight: now + 1, ArrowDown: now + 1, ArrowLeft: now - 1, ArrowUp: now - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = (to + tabs.length) % tabs.length;
    setAt(tabs[next].id);
    rail.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div className={s.cover}>
      <div className={`mat-paper ${s.spread}`}>
        <div className={s.left}>{left}</div>
        <div className={s.right}>
          <div ref={rail} role="tablist" aria-label="Pages of the book" className={s.tabs} data-own onKeyDown={turn}>
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`${prefix}-tab-${tab.id}`}
                aria-controls={`${prefix}-page-${tab.id}`}
                aria-selected={tab.id === at}
                tabIndex={tab.id === at ? 0 : -1}
                className={s.tab}
                onClick={() => setAt(tab.id)}
              >
                {tab.name}
                {tab.empty ? <small>nothing on record</small> : null}
                {tab.says ? <small>{tab.says}</small> : null}
                {notices.includes(tab.id) ? <small>▲ has a notice</small> : null}
                {tab.id === at ? <em aria-hidden="true">✓ open</em> : null}
              </button>
            ))}
          </div>
          <p role="status" className="sr-only" data-shut-notices>
            {tabs.filter((tab) => tab.id !== at && notices.includes(tab.id)).map((tab) => `${tab.name} has a notice.`).join(' ')}
          </p>
          <Open.Provider value={{ at, prefix, tell }}>{children}</Open.Provider>
        </div>
      </div>
    </div>
  );
}

/** What stands behind one tab. In the old look it is only what is inside it. */
export function BookPage({ tab, children }: { readonly tab: string; readonly children: ReactNode }) {
  const open = useContext(Open);
  const page = useRef<HTMLDivElement>(null);
  const tell = open?.tell;
  useEffect(() => {
    const here = page.current;
    if (!here || !tell) return undefined;
    const look = () => tell(tab, here.querySelector('[role="alert"]') !== null);
    look();
    const watching = new MutationObserver(look);
    watching.observe(here, { childList: true, subtree: true, attributes: true, attributeFilter: ['role'] });
    return () => watching.disconnect();
  }, [tab, tell]);
  if (!open) return <>{children}</>;
  return (
    <div
      ref={page}
      role="tabpanel"
      id={`${open.prefix}-page-${tab}`}
      aria-labelledby={`${open.prefix}-tab-${tab}`}
      tabIndex={0}
      className={open.at === tab ? s.page : `${s.page} ${s.shut}`}
    >
      {children}
    </div>
  );
}
