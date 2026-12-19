'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { SESSION_LOG_TEXT_MAX } from '@/src/shared/sessionLogScale';
import { getRoleSessionSnapshot, subscribeRoleSession } from './roleSession';
import { connectionDroppedLine } from './saveFailureWords';

/*
 * The athlete's after-training notes, from the moment the check-out has saved until they are saved or left
 * (NUTRI-1 PR 5b; docs/current/NUTRI1_PR5B_PLAN.md points 3-6, App Overwatch's GO on #2853).
 *
 * THE PAGE OWNS THE WORDS AND THE OUTCOME; the card is only a view of an entry. One entry per ended session id.
 * - handOver() is called by the check-out right after the server took it. It is synchronous, awaits nothing and
 *   cannot throw into the check-out's own try: the send runs here, never there. A failed or lost send can
 *   therefore never fail, undo or re-word a check-out that saved.
 * - The FIRST send starts once per entry (a ref keyed by session id), so a remount, a StrictMode double-run or a
 *   parent re-render never sends twice. send() is the only other start (Try again), one at a time per entry.
 * - An answer for an entry that was cleared (the role session ended, the page unmounted) is dropped: it never
 *   recreates the entry and never shows words.
 * - MEMORY ONLY. The words are never written to localStorage, sessionStorage, IndexedDB or a cookie, never put in
 *   the URL or the history state, never logged. A reload or leaving the page loses them (said on the card). They are
 *   cleared when the role session ends (the CardCatalog pattern) and on unmount; sign-out also ends in a full
 *   document load (leaveForLogin).
 * - Failure words by status: only a 4xx is "did not save" (the route's own words); a 5xx, a lost reply or no usable
 *   answer is "not known whether", like the check-out.
 * The log records; it never judges: nothing here derives, scores or warns.
 */

export type SessionLogStatus = 'sending' | 'unknown' | 'refused' | 'saved';

export interface SessionLogAnswers {
  readonly quality: number | null;
  readonly firstSlip: string;
  readonly nextTime: string;
}

export interface EndedSessionLog extends SessionLogAnswers {
  readonly sessionId: string;
  readonly status: SessionLogStatus;
  /** What the card says about the outcome ('' while sending or after saved). */
  readonly line: string;
  /** Whether Try again is offered. */
  readonly retryable: boolean;
}

/** How long "Saved." stays before the card goes. The hook owns this timer, so a remount neither restarts nor doubles it. */
export const SAVED_CARD_MS = 2500;

export const UNKNOWN_LINE = connectionDroppedLine(
  'these notes saved',
  'Your training is logged. If you leave this page these notes are gone.',
);

const hasWords = (answers: SessionLogAnswers) =>
  answers.quality !== null || answers.firstSlip.trim() !== '' || answers.nextTime.trim() !== '';

const clip = (text: string) => Array.from(text).slice(0, SESSION_LOG_TEXT_MAX).join('');

export function useEndedSessionLogs() {
  const [entries, setEntries] = useState<ReadonlyMap<string, EndedSessionLog>>(new Map());
  // The refs hold what must survive a remount or a second effect run: which entries have started, which are
  // sending, and the epoch that the end of the role session or the unmount moves.
  const startedRef = useRef(new Set<string>());
  const sendingRef = useRef(new Set<string>());
  const epochRef = useRef(0);
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const latestRef = useRef<ReadonlyMap<string, EndedSessionLog>>(new Map());

  const commit = useCallback((next: ReadonlyMap<string, EndedSessionLog>) => {
    latestRef.current = next;
    setEntries(next);
  }, []);

  const clearAll = useCallback(() => {
    epochRef.current += 1;
    for (const timer of timersRef.current.values()) clearTimeout(timer);
    timersRef.current.clear();
    startedRef.current.clear();
    sendingRef.current.clear();
    commit(new Map());
  }, [commit]);

  const patch = useCallback((sessionId: string, epoch: number, change: Partial<EndedSessionLog>) => {
    // An answer for a cleared entry (or a later epoch) never recreates it.
    if (epoch !== epochRef.current) return;
    const current = latestRef.current.get(sessionId);
    if (!current) return;
    const next = new Map(latestRef.current);
    next.set(sessionId, { ...current, ...change });
    commit(next);
  }, [commit]);

  const doSend = useCallback(async (sessionId: string, answers: SessionLogAnswers) => {
    const epoch = epochRef.current;
    sendingRef.current.add(sessionId);
    try {
      let response: Response;
      try {
        response = await fetch(`${apiBase()}/api/pilot/athlete/session-log`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: sessionId,
            session_quality: answers.quality,
            first_technical_failure: answers.firstSlip.trim() === '' ? null : clip(answers.firstSlip.trim()),
            next_training_adjustment: answers.nextTime.trim() === '' ? null : clip(answers.nextTime.trim()),
          }),
        });
      } catch {
        patch(sessionId, epoch, { status: 'unknown', line: UNKNOWN_LINE, retryable: true });
        return;
      }
      if (response.ok) {
        // A 2xx is a save only when the answer is the route's own: { log: { session_id } } for THIS session. A captive
        // portal or proxy answering 200 with a page (or an empty 204) is not a save: not known, words kept.
        const answer = (await response.json().catch(() => null)) as { log?: { session_id?: unknown } } | null;
        if (answer?.log?.session_id !== sessionId) {
          patch(sessionId, epoch, { status: 'unknown', line: UNKNOWN_LINE, retryable: true });
          return;
        }
        patch(sessionId, epoch, { status: 'saved', line: 'Saved.', retryable: false });
        if (epoch === epochRef.current && latestRef.current.has(sessionId)) {
          const earlier = timersRef.current.get(sessionId);
          if (earlier) clearTimeout(earlier);
          timersRef.current.set(sessionId, setTimeout(() => {
            timersRef.current.delete(sessionId);
            if (epoch !== epochRef.current) return;
            const next = new Map(latestRef.current);
            next.delete(sessionId);
            commit(next);
          }, SAVED_CARD_MS));
        }
        return;
      }
      // 408 (the server may have read it before timing out) is not known, like a 5xx.
      if (response.status >= 500 || response.status === 408) {
        patch(sessionId, epoch, { status: 'unknown', line: UNKNOWN_LINE, retryable: true });
        return;
      }
      // A 4xx is the server refusing: the only "did not save".
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (response.status === 401) {
        patch(sessionId, epoch, {
          status: 'refused',
          line: "Your sign-in ended. These notes can't be saved from here, and they are gone if you sign in again.",
          retryable: false,
        });
        return;
      }
      patch(sessionId, epoch, {
        status: 'refused',
        line: payload.error ? `These notes did not save: ${payload.error}` : 'These notes did not save.',
        // 400: the words can be changed. 425 and 429: the request was not processed, so sending it again is right.
        retryable: response.status === 400 || response.status === 425 || response.status === 429,
      });
    } finally {
      sendingRef.current.delete(sessionId);
    }
  }, [commit, patch]);

  /** Called by the check-out right after the server took it. Synchronous; swallows everything. */
  const handOver = useCallback((sessionId: string, answers: SessionLogAnswers) => {
    try {
      if (!hasWords(answers) || startedRef.current.has(sessionId)) return;
      startedRef.current.add(sessionId);
      const next = new Map(latestRef.current);
      next.set(sessionId, { sessionId, ...answers, status: 'sending', line: '', retryable: false });
      commit(next);
      void doSend(sessionId, answers);
    } catch {
      // Never into the check-out.
    }
  }, [commit, doSend]);

  /** The athlete edits an entry's words (after a failed or unknown outcome). Memory only. */
  const edit = useCallback((sessionId: string, change: Partial<SessionLogAnswers>) => {
    const current = latestRef.current.get(sessionId);
    if (!current || sendingRef.current.has(sessionId)) return;
    const next = new Map(latestRef.current);
    next.set(sessionId, {
      ...current,
      ...change,
      ...(change.firstSlip !== undefined ? { firstSlip: clip(change.firstSlip) } : {}),
      ...(change.nextTime !== undefined ? { nextTime: clip(change.nextTime) } : {}),
    });
    commit(next);
  }, [commit]);

  /** Try again: only for an unknown or a retryable refusal, one at a time per entry. */
  const send = useCallback((sessionId: string) => {
    const current = latestRef.current.get(sessionId);
    if (!current || sendingRef.current.has(sessionId)) return;
    if (!(current.status === 'unknown' || (current.status === 'refused' && current.retryable))) return;
    const next = new Map(latestRef.current);
    next.set(sessionId, { ...current, status: 'sending', line: '', retryable: false });
    commit(next);
    void doSend(sessionId, current);
  }, [commit, doSend]);

  /** The athlete leaves the card (only offered once an outcome is known or after "not known"). */
  const close = useCallback((sessionId: string) => {
    if (sendingRef.current.has(sessionId)) return;
    const timer = timersRef.current.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(sessionId);
    }
    const next = new Map(latestRef.current);
    next.delete(sessionId);
    commit(next);
  }, [commit]);

  // The role session ending, with no navigation (another tab, a failed sign-out), clears every entry. A
  // sign-out that navigates is a full document load and loses the memory anyway.
  useEffect(() => {
    let had = getRoleSessionSnapshot() !== null;
    const stop = subscribeRoleSession(() => {
      const has = getRoleSessionSnapshot() !== null;
      if (had && !has) clearAll();
      had = has;
    });
    const timers = timersRef.current;
    return () => {
      stop();
      // Unmount: nothing of the words stays, and no late answer can bring them back.
      epochRef.current += 1;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, [clearAll]);

  return { entries: Array.from(entries.values()), handOver, edit, send, close };
}
