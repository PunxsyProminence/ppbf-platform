'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import s from './FamilyFridge.module.css';

/**
 * THE FAMILY HOME IN THE NEW LOOK: a fridge door, and what a family keeps on one. ParentHub.tsx reads, decides and
 * writes; this only draws what it is handed. Each note says for itself when its read is still out, or failed: a
 * read that did not answer never looks like nothing to tell.
 */

type Read = 'loading' | 'loaded' | 'failed';

export interface FamilyFridgeProps {
  readonly safety: ReactNode;
  /** Whether there is a child to speak of: chosen, the list still being read, or nobody. */
  readonly chosen: 'yes' | 'reading' | 'no';
  readonly childLabel: string | null;
  readonly schedule: Read;
  readonly next: { readonly date: string; readonly title: string; readonly location: string; readonly standing: string } | null;
  readonly messages: Read;
  readonly tasks: Read;
  /** Who wrote last and when. Not what they wrote: that is opened, and counted as opened, on the Messages tab. */
  readonly newest: { readonly from: string; readonly at: string; readonly isNew: boolean } | null;
  /** null while the week cannot be shown. */
  readonly jobs: { readonly line: string; readonly notice: string | null; readonly thisWeek: readonly ReactNode[]; readonly earlier: readonly ReactNode[] } | null;
  /** The child's card; or that its read is out, or did not bring one. */
  readonly card: ReactNode | 'reading' | 'unread';
  /** null until this child's own answer is in. */
  readonly progress: string | null;
  readonly onPrint: () => void;
  readonly onOpen: (tab: 'messages' | 'parent-floor' | 'attendance' | 'progress' | 'resources') => void;
}

/** What the gym says to everybody, at the top of the door on every tab. */
export function GymSays({ children }: { readonly children: ReactNode }) {
  return <div className={s.says}>{children}</div>;
}

export default function FamilyFridge({ safety, chosen, childLabel, schedule, next, messages, tasks, newest, jobs, card, progress, onPrint, onOpen }: FamilyFridgeProps) {
  /** A note about one child has nothing to say until there is one. */
  const noChild = chosen === 'reading' ? <p className="working">Reading...</p> : <p>Unavailable - no child selected.</p>;
  const door = (tab: Parameters<typeof onOpen>[0], words: string) => (
    <button type="button" className="btn btn--ghost" onClick={() => onOpen(tab)}>{words}</button>
  );
  const about = childLabel ? <small>{childLabel}</small> : null;

  return (
    <div className={s.door}>
      <div data-kept="" className={`${s.note} ${s.safe}`} data-paper>{safety}</div>

      <section className={`${s.note} ${s.manila}`} data-paper aria-labelledby="fridge-gym">
        <h2 id="fridge-gym">Next at the gym {about}</h2>
        {chosen !== 'yes' ? noChild
          : schedule === 'loading' ? <p className="working">Reading the schedule</p>
          : schedule === 'failed' ? <p>Unavailable - the schedule could not be read.</p>
          : next ? (
            <>
              <p className={s.hand}>{next.date}</p>
              <p>{next.title}</p>
              <p>{next.location} | {next.standing}</p>
            </>
          ) : <p>No upcoming sessions this athlete is registered for.</p>}
        <div className={s.ways}>
          <Link href="/schedule" className="btn">Open Schedule</Link>
          {door('attendance', 'See attendance')}
        </div>
      </section>

      <section className={`${s.note} ${s.lined}`} data-paper aria-labelledby="fridge-coach">
        <h2 id="fridge-coach">From the coach {about}</h2>
        {messages === 'loading' ? <p className="working">Reading your messages</p>
          : messages === 'failed' ? <p>Unavailable - your messages have not loaded. This is not an empty inbox.</p>
          : chosen !== 'yes' ? noChild
          : newest ? (
            <>
              <p className={s.hand}>From {newest.from}</p>
              <p>{newest.at}</p>
              {newest.isNew ? <p><span className="badge badge--filed"><i aria-hidden="true">◉</i><span>New</span></span></p> : null}
            </>
          ) : <p>No messages yet.</p>}
        <div className={s.ways}>{door('messages', 'Read and write back')}</div>
      </section>

      <section className={`${s.note} ${s.yellow} ${s.jobs}`} data-paper aria-labelledby="fridge-jobs">
        <h2 id="fridge-jobs">Your jobs this week</h2>
        {jobs ? (
          <>
            <p>{jobs.line}</p>
            {jobs.notice ? <p role="alert" className={s.failed}>{jobs.notice}</p> : null}
            {jobs.thisWeek.length > 0 ? <ul aria-label="Due this week">{jobs.thisWeek}</ul> : null}
            {jobs.earlier.length > 0 ? (
              <>
                <h3>Still open: earlier or no due date</h3>
                <ul aria-label="Still open: earlier or no due date">{jobs.earlier}</ul>
              </>
            ) : null}
          </>
        ) : tasks === 'loading' ? <p className="working">Reading your messages</p>
          : <p>Unavailable - your tasks could not be shown. This is not an empty list.</p>}
        <div className={s.ways}>{door('parent-floor', 'Open Parent Floor')}</div>
      </section>

      <section className={`${s.note} ${s.card}`} data-paper aria-labelledby="fridge-card">
        <h2 id="fridge-card">Their card {about}</h2>
        {chosen !== 'yes' ? noChild : (
          <>
            {card === 'reading' ? <p className="working">Reading their card</p>
              : card === 'unread' ? <p>Unavailable - their card could not be read.</p> : card}
            {progress === null ? <p className="working">Reading...</p> : <p>{progress}</p>}
          </>
        )}
        <div className={s.ways}>{door('progress', 'See what they earned')}</div>
      </section>

      <section className={`${s.note} ${s.kraft}`} data-paper aria-labelledby="fridge-home">
        <h2 id="fridge-home">For home</h2>
        <div className={s.ways}>
          {door('resources', 'Guides and home exercises')}
          {chosen === 'yes' ? (
            <>
              <Link href="/print" onClick={onPrint} className="btn btn--ghost">Print their card and certificate</Link>
              <Link href="/names" className="btn btn--ghost">The Wall of Names</Link>
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}
