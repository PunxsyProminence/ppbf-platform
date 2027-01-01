'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateNumeric } from '@/src/lib/gymTime';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import s from '../AwayDays.module.css';

// External competition minimal skeleton (owner decision 2026-08-15: build
// both competition skeletons deliberately skeletal). Competition and entry
// records -- enough to write down where the gym is taking athletes and who
// is going. Federation integration, result sync, brackets, travel, and
// compliance checklists stay unbuilt until real competitions define them;
// the page says so instead of pretending.
//
// Entry rows carry athlete links; names come from the org-scoped athlete
// read. Coaches can read everything here; creating records is admin work
// (the API enforces it -- COMPETITION_WRITE_ROLES).

interface CompetitionRow {
  competition_id: string;
  competition_name: string;
  competition_date: string;
  location: string;
  sanctioning_body: string;
  status: string;
  notes: string;
}

interface EntryRow {
  entry_id: string;
  athlete_id: string;
  athlete_name: string;
  status: string;
  result: string | null;
  lesson_note: string;
}

// A loss requires a lesson (owner doctrine 2026-08-16). The lesson field
// only becomes mandatory when 'lost' is selected -- and the record refuses
// an unexamined loss at the route and the database too.
const RESULT_OPTIONS = [
  { value: 'won', label: 'Won' },
  { value: 'lost', label: 'Lost' },
  { value: 'draw', label: 'Draw' },
  { value: 'no_contest', label: 'No contest' },
];

const RESULT_BADGE: Record<string, { className: string; glyph: string }> = {
  won: { className: 'badge badge--cleared', glyph: '✓' },
  lost: { className: 'badge badge--filed', glyph: '▣' },
  draw: { className: 'badge badge--monitor', glyph: '◉' },
  no_contest: { className: 'badge badge--filed', glyph: '▣' },
};

interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

const COMPETITION_BADGE: Record<string, { className: string; glyph: string }> = {
  planned: { className: 'badge badge--monitor', glyph: '◉' },
  completed: { className: 'badge badge--filed', glyph: '▣' },
  cancelled: { className: 'badge badge--restricted', glyph: '▲' },
};

const COMPETITION_ACTIONS: Record<string, Array<{ status: string; label: string }>> = {
  planned: [{ status: 'completed', label: 'Mark completed' }, { status: 'cancelled', label: 'Cancel' }],
  completed: [{ status: 'planned', label: 'Reopen' }],
  cancelled: [{ status: 'planned', label: 'Reopen' }],
};

// WRONGREC-1 (12E-F2): each entry is one athlete's. The result form opens
// empty for every entry and Cancel empties it, so a result and lesson typed
// for one athlete are never saved on another's entry.
const EMPTY_RESULT_FORM = { result: 'won', lesson_note: '' };

// RESULT-1 (24D-F9, 12E-F3): Correct result opens with the entry's own stored
// result and lesson, so changing one field keeps the other. A stored result
// that is not a known value is never shown as Won: `result` stays empty and
// the form says it cannot be read.
function formForEntry(entry: EntryRow) {
  if (!entry.result) return { ...EMPTY_RESULT_FORM, lesson_note: entry.lesson_note ?? '' };
  const known = RESULT_OPTIONS.some((option) => option.value === entry.result);
  return { result: known ? entry.result : '', lesson_note: entry.lesson_note ?? '' };
}

export default function ExternalCompetitionPlatformPage() {
  // The page's own drawing in the new look: tickets under the strap of the van's sun visor. One page, two drawings: the
  // reads, the writes, the refusals and the words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('awayDays') === 'new';
  const hang = (old: string, van: string, paper = false) =>
    newLook ? { className: van, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const sized = (fontSize: string) => (newLook ? undefined : { fontSize });
  const [competitions, setCompetitions] = useState<CompetitionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // A failed read must not render as "No competitions on record" or "No
  // athletes entered"; these say which list is unread, apart from the message.
  const [competitionsFailed, setCompetitionsFailed] = useState(false);
  const [entriesFailed, setEntriesFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ competition_name: '', competition_date: '', location: '', sanctioning_body: '' });

  const [selectedCompetitionId, setSelectedCompetitionId] = useState<string | null>(null);
  const [entries, setEntries] = useState<EntryRow[]>([]);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  /* Whether the athlete list for the entry picker could not be read. An empty
     picker after a failed read says so and offers a retry; it is not "no
     athletes". Kept apart from errorMessage on purpose. */
  const [athletesUnreadable, setAthletesUnreadable] = useState(false);
  // Each read takes a ticket; an answer that is not the newest read is dropped.
  const athletesTicket = useRef(0);
  const [entryAthleteId, setEntryAthleteId] = useState('');
  const [resultFor, setResultFor] = useState<string | null>(null);
  const [resultForm, setResultForm] = useState(EMPTY_RESULT_FORM);
  // WRONGREC-1 (12E-F2): the competition whose entries are open, read when a
  // list answers. An answer for a competition no longer open is dropped.
  const openCompetition = useRef<string | null>(null);

  const reloadCompetitions = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(`${apiBase()}/api/pilot/operations/external-competition/competitions`, {
      method: 'GET',
      credentials: 'include',
      signal,
    });
    if (!response.ok) throw new Error('Unable to load competitions.');
    const payload = (await response.json()) as { items?: CompetitionRow[] };
    setCompetitions(payload.items ?? []);
    setCompetitionsFailed(false);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await reloadCompetitions(controller.signal);
        setErrorMessage(null);
        setLoading(false);
      } catch (error) {
        // An aborted load is the page unmounting, not a failure to report.
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load competitions.');
        setCompetitionsFailed(true);
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reloadCompetitions]);

  const reloadEntries = useCallback(async (competitionId: string, signal?: AbortSignal) => {
    const response = await fetch(
      `${apiBase()}/api/pilot/operations/external-competition/entries?competition_id=${encodeURIComponent(competitionId)}`,
      { credentials: 'include', signal },
    );
    if (!response.ok) throw new Error('Unable to load the entry list.');
    const payload = (await response.json()) as { items?: EntryRow[] };
    if (openCompetition.current !== competitionId) return;
    setEntries(payload.items ?? []);
    setEntriesFailed(false);
  }, []);

  // The loading flag is raised in the click handler that selects the
  // competition, not here: setState synchronously inside an effect body
  // cascades renders (react-hooks/set-state-in-effect). The effect only
  // loads and lowers it.
  useEffect(() => {
    if (!selectedCompetitionId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        await reloadEntries(selectedCompetitionId, controller.signal);
        if (controller.signal.aborted) return;
        setErrorMessage(null);
        setEntriesLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load the entry list.');
        setEntriesFailed(true);
        setEntriesLoading(false);
      }
    })();
    return () => controller.abort();
  }, [selectedCompetitionId, reloadEntries]);

  // Athlete options for the entry picker, read on mount and again by "Try
  // again". A refused answer or a failed read marks the list unreadable; a read
  // that succeeds clears the mark. The entry POST is still the real gate.
  const loadAthletes = useCallback(async (signal?: AbortSignal) => {
    const ticket = ++athletesTicket.current;
    const stale = () => signal?.aborted || ticket !== athletesTicket.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, { credentials: 'include', signal });
      if (!response.ok) throw new Error('athletes refused');
      const payload = (await response.json()) as { items?: AthleteOption[] };
      if (stale()) return;
      setAthletes(payload.items ?? []);
      setAthletesUnreadable(false);
    } catch {
      if (!stale()) setAthletesUnreadable(true);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAthletes(controller.signal);
    return () => controller.abort();
  }, [loadAthletes]);

  const handleCreate = async () => {
    setBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/operations/external-competition/competitions`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Create failed (${response.status})`);
      }
      setShowForm(false);
      setForm({ competition_name: '', competition_date: '', location: '', sanctioning_body: '' });
      await reloadCompetitions();
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to create the competition.');
    } finally {
      setBusy(false);
    }
  };

  const handleStatus = async (competitionId: string, status: string) => {
    setBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/operations/external-competition/competitions`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ competition_id: competitionId, status }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Update failed (${response.status})`);
      }
      await reloadCompetitions();
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to update the competition.');
    } finally {
      setBusy(false);
    }
  };

  // Adding an athlete and re-entering a withdrawn one are the same POST: the server reopens a
  // withdrawn entry and runs every existing check again (WO-N8-03). A refusal is shown as the
  // server worded it, and the withdrawn row stays as it is.
  const postEntry = async (athleteId: string): Promise<void> => {
    if (!selectedCompetitionId) return;
    const response = await fetch(`${apiBase()}/api/pilot/operations/external-competition/entries`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ competition_id: selectedCompetitionId, athlete_id: athleteId }),
    });
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Entry failed (${response.status})`);
    }
  };

  const handleReenter = async (entry: EntryRow) => {
    if (!selectedCompetitionId) return;
    setBusy(true);
    try {
      await postEntry(entry.athlete_id);
      await reloadEntries(selectedCompetitionId);
      setErrorMessage(null);
    } catch (error) {
      // Re-read first, so a row another screen already re-entered is not left under Withdrawn
      // beside the server's answer.
      await reloadEntries(selectedCompetitionId).catch(() => undefined);
      setErrorMessage(error instanceof Error ? error.message : 'Unable to re-enter the athlete.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddEntry = async () => {
    if (!selectedCompetitionId || !entryAthleteId) return;
    setBusy(true);
    try {
      await postEntry(entryAthleteId);
      setEntryAthleteId('');
      await reloadEntries(selectedCompetitionId);
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to add the entry.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordResult = async (entryId: string) => {
    if (resultForm.result === 'lost' && !resultForm.lesson_note.trim()) {
      setErrorMessage('A loss cannot be recorded without its lesson. What did it teach?');
      return;
    }
    if (!selectedCompetitionId) return;
    setBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/operations/external-competition/entries`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entry_id: entryId, result: resultForm.result, lesson_note: resultForm.lesson_note }),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Result failed (${response.status})`);
      }
      setResultFor(null);
      setResultForm(EMPTY_RESULT_FORM);
      await reloadEntries(selectedCompetitionId);
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to record the result.');
    } finally {
      setBusy(false);
    }
  };

  // Withdrawal shares the entries PATCH ({ entry_id, status: 'withdrawn' }).
  // The route only moves an entry that is still 'entered', and answers 404 for
  // anything else, so a refusal is explained here instead of shown as "Not found".
  const handleWithdraw = async (entry: EntryRow) => {
    if (!selectedCompetitionId) return;
    const confirmed = window.confirm(
      `Withdraw ${entry.athlete_name} from this competition? The entry stays on record as withdrawn.`,
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/operations/external-competition/entries`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entry_id: entry.entry_id, status: 'withdrawn' }),
      });
      if (!response.ok) {
        if (response.status === 404) {
          throw new Error('This entry could not be withdrawn. It may already be withdrawn; reload the list.');
        }
        if (response.status === 403) {
          throw new Error('Only an admin role can withdraw an athlete from a competition.');
        }
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Withdraw failed (${response.status})`);
      }
      await reloadEntries(selectedCompetitionId);
      setErrorMessage(null);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to withdraw the entry.');
    } finally {
      setBusy(false);
    }
  };

  const enteredEntries = entries.filter((entry) => entry.status !== 'withdrawn');
  const withdrawnEntries = entries.filter((entry) => entry.status === 'withdrawn');

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      {/* Front office: forms and tables recording where the gym is taking
          athletes and who is entered. Records and roster work, which is the
          office's stated purpose -- the training itself is the floor's. */}
      <main className="room room--office min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
        <div {...hang('mx-auto w-full max-w-6xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]', s.room)}>
          <header {...hang('space-y-[var(--s4)] border-b-2 border-[color:var(--brass-700)] pb-[var(--s6)]', s.top)}>
            <p className="t-eyebrow tracking-[0.18em]">Operations Workspace</p>
            <h1 className="t-command" style={sized('var(--t-2xl)')}>External Competition</h1>
            <p className="t-body max-w-[80ch]">
              Minimal skeleton by owner decision: competition and entry records only.
              Federation integration, result sync, brackets, travel, and compliance checklists
              stay unbuilt until real competitions define what they must be. Admin roles create
              records; coaches read.
            </p>
          </header>

          {errorMessage && (
            <div className="alert alert--warning mt-[var(--s5)]" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Failed</p>
                <p className="alert-msg">{errorMessage}</p>
              </div>
            </div>
          )}

          <section {...hang('mt-[var(--s6)]', s.trips)}>
            <div {...hang('flex flex-wrap items-center gap-[var(--s3)]', s.visor)}>
              <h2 {...hang('t-command', s.name)} style={sized('var(--t-lg)')}>Competitions</h2>
              <button type="button" className="btn" onClick={() => setShowForm((current) => !current)}>
                {showForm ? 'Close form' : 'Add competition'}
              </button>
            </div>

            {showForm && (
              <div {...hang('mat-leather mt-[var(--s4)] rounded-[var(--r-lg)] p-[var(--s4)]', s.blank, true)}>
                <div className="grid gap-[var(--s3)] md:grid-cols-2">
                  <div className="field">
                    <label className="t-label" htmlFor="competition-name">Competition name</label>
                    <input id="competition-name" className="input" value={form.competition_name}
                      onChange={(e) => setForm((f) => ({ ...f, competition_name: e.target.value }))} />
                  </div>
                  <div className="field">
                    <label className="t-label" htmlFor="competition-date">Date</label>
                    <input id="competition-date" type="date" className="input" value={form.competition_date}
                      onChange={(e) => setForm((f) => ({ ...f, competition_date: e.target.value }))} />
                  </div>
                  <div className="field">
                    <label className="t-label" htmlFor="competition-location">Location (optional)</label>
                    <input id="competition-location" className="input" value={form.location}
                      onChange={(e) => setForm((f) => ({ ...f, location: e.target.value }))} />
                  </div>
                  <div className="field">
                    <label className="t-label" htmlFor="sanctioning-body">Sanctioning body (optional)</label>
                    <input id="sanctioning-body" className="input" value={form.sanctioning_body}
                      onChange={(e) => setForm((f) => ({ ...f, sanctioning_body: e.target.value }))} />
                  </div>
                </div>
                <div className="mt-[var(--s4)]">
                  <button type="button" className="btn" disabled={busy} onClick={() => void handleCreate()}>
                    {busy ? 'Saving…' : 'Save competition'}
                  </button>
                </div>
              </div>
            )}

            {loading ? (
              <div className="flex justify-center py-[var(--s7)]">
                <span className="working">Loading competitions...</span>
              </div>
            ) : competitionsFailed ? (
              <div {...hang('mat-leather mt-[var(--s4)] rounded-[var(--r-lg)]', s.none, true)}>
                <div className="empty">
                  <div className="empty-title">Could not load competitions</div>
                  <p className="empty-msg mx-auto">The list could not be read just now. Reload to try again.</p>
                </div>
              </div>
            ) : competitions.length === 0 ? (
              <div {...hang('mat-leather mt-[var(--s4)] rounded-[var(--r-lg)]', s.none, true)}>
                <div className="empty">
                  <div className="empty-title">No competitions on record</div>
                  <p className="empty-msg mx-auto">When the gym enters an outside meet or tournament, it gets filed here.</p>
                </div>
              </div>
            ) : (
              <ul {...hang('mt-[var(--s4)] space-y-[var(--s3)]', s.tickets)}>
                {competitions.map((competition) => {
                  const badge = COMPETITION_BADGE[competition.status] ?? COMPETITION_BADGE.planned;
                  const selected = competition.competition_id === selectedCompetitionId;
                  return (
                    <li key={competition.competition_id} {...hang(`mat-leather rounded-[var(--r-lg)] p-[var(--s4)]${selected ? ' mat-leather--raised' : ''}`, s.ticket, true)}>
                      <div {...hang('flex flex-wrap items-center gap-[var(--s3)]', s.face)}>
                        <span {...hang('t-body font-semibold text-[color:var(--bone-100)]', s.what)}>{competition.competition_name}</span>
                        <span className={badge.className}><i aria-hidden="true">{badge.glyph}</i>{competition.status}</span>
                        <span {...hang('t-data', s.when)} style={sized('var(--t-xs)')}>
                          {formatGymDateNumeric(competition.competition_date)}
                          {competition.location ? ` · ${competition.location}` : ''}
                          {competition.sanctioning_body ? ` · ${competition.sanctioning_body}` : ''}
                        </span>
                        {/* Held while a write is in flight (WRONGREC-1), as the attempt
                            log's athlete picker is: its answer, and the error or re-read
                            after it, land under the competition it was for. */}
                        <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => {
                          const next = selected ? null : competition.competition_id;
                          setEntriesLoading(!selected);
                          // WRONGREC-1: nothing typed or picked for one
                          // competition's entries is carried to another's.
                          openCompetition.current = next;
                          setResultFor(null);
                          setResultForm(EMPTY_RESULT_FORM);
                          setEntryAthleteId('');
                          setSelectedCompetitionId(next);
                        }}>
                          {selected ? 'Close entries' : 'Open entries'}
                        </button>
                        {(COMPETITION_ACTIONS[competition.status] ?? []).map((action) => (
                          <button key={action.status} type="button" className="btn btn--ghost" disabled={busy}
                            onClick={() => void handleStatus(competition.competition_id, action.status)}>
                            {action.label}
                          </button>
                        ))}
                      </div>

                      {selected && (
                        entriesLoading ? (
                          <div className="mt-[var(--s4)]"><span className="working">Loading entries...</span></div>
                        ) : (
                          <div {...hang('mt-[var(--s4)]', s.list)}>
                            <h3 id="entries-heading" className="t-command" style={sized('var(--t-sm)')}>Entries</h3>
                            {entriesFailed ? (
                              <p className="t-body mt-[var(--s2)]" style={sized('var(--t-sm)')}>The entry list could not be loaded just now.</p>
                            ) : enteredEntries.length === 0 ? (
                              <p className="t-body mt-[var(--s2)]" style={sized('var(--t-sm)')}>No athletes entered.</p>
                            ) : (
                              <ul className="mt-[var(--s2)] space-y-[var(--s2)]" aria-labelledby="entries-heading">
                                {enteredEntries.map((entry) => (
                                  <li key={entry.entry_id} className="t-body" style={sized('var(--t-sm)')}>
                                    <span className="inline-flex flex-wrap items-center gap-[var(--s2)]">
                                      {entry.athlete_name} · {entry.status}
                                      {entry.result && (
                                        <span className={RESULT_BADGE[entry.result]?.className ?? 'badge badge--filed'}>
                                          <i aria-hidden="true">{RESULT_BADGE[entry.result]?.glyph ?? '▣'}</i>
                                          {entry.result.replaceAll('_', ' ')}
                                        </span>
                                      )}
                                      {entry.status === 'entered' && resultFor !== entry.entry_id && (
                                        <button type="button" className="btn btn--ghost" disabled={busy}
                                          onClick={() => { setResultFor(entry.entry_id); setResultForm(formForEntry(entry)); }}>
                                          {entry.result ? 'Correct result' : 'Record result'}
                                        </button>
                                      )}
                                      {entry.status === 'entered' && (
                                        <button type="button" className="btn btn--ghost" disabled={busy}
                                          onClick={() => void handleWithdraw(entry)}>
                                          Withdraw
                                        </button>
                                      )}
                                    </span>
                                    {entry.lesson_note ? (
                                      <span className="block text-[color:var(--bone-300)]">
                                        Lesson: {entry.lesson_note}
                                      </span>
                                    ) : null}
                                    {resultFor === entry.entry_id && (
                                      <span className="mt-[var(--s2)] grid gap-[var(--s2)] md:max-w-md">
                                        {resultForm.result === '' && (
                                          <span role="alert" className="t-body" style={sized('var(--t-sm)')}>
                                            The stored result could not be read, so it can&apos;t be corrected here.
                                          </span>
                                        )}
                                        <span className="field">
                                          <label className="t-label" htmlFor={`result-${entry.entry_id}`}>Result</label>
                                          <select id={`result-${entry.entry_id}`} className="select" value={resultForm.result}
                                            onChange={(e) => setResultForm((f) => ({ ...f, result: e.target.value }))}>
                                            {resultForm.result === '' && <option value="" disabled>Not readable</option>}
                                            {RESULT_OPTIONS.map((option) => (
                                              <option key={option.value} value={option.value}>{option.label}</option>
                                            ))}
                                          </select>
                                        </span>
                                        <span className="field">
                                          <label className="t-label" htmlFor={`lesson-${entry.entry_id}`}>
                                            Lesson {resultForm.result === 'lost' ? '(required — a loss without a lesson is refused)' : '(optional)'}
                                          </label>
                                          <input id={`lesson-${entry.entry_id}`} className="input" value={resultForm.lesson_note}
                                            onChange={(e) => setResultForm((f) => ({ ...f, lesson_note: e.target.value }))} />
                                        </span>
                                        <span className="flex gap-[var(--s2)]">
                                          <button type="button" className="btn" disabled={busy || resultForm.result === ''}
                                            onClick={() => void handleRecordResult(entry.entry_id)}>
                                            Record
                                          </button>
                                          <button type="button" className="btn btn--ghost" disabled={busy}
                                            onClick={() => { setResultFor(null); setResultForm(EMPTY_RESULT_FORM); }}>
                                            Cancel
                                          </button>
                                        </span>
                                      </span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {/* Withdrawn athletes are not competitors: they leave the Entries list and
                                show their history here, result and lesson included. Re-enter reopens
                                the entry, and the server clears that result and lesson when it does. */}
                            {!entriesFailed && withdrawnEntries.length > 0 && (
                              <div className="mt-[var(--s3)]">
                                <h3 id="withdrawn-heading" className="t-command" style={sized('var(--t-sm)')}>Withdrawn</h3>
                                <ul className="mt-[var(--s2)] space-y-[var(--s2)]" aria-labelledby="withdrawn-heading">
                                  {withdrawnEntries.map((entry) => (
                                    <li key={entry.entry_id} className="t-body" style={sized('var(--t-sm)')}>
                                      <span className="inline-flex flex-wrap items-center gap-[var(--s2)]">
                                        {entry.athlete_name} · withdrawn
                                        {entry.result && (
                                          <span className={RESULT_BADGE[entry.result]?.className ?? 'badge badge--filed'}>
                                            <i aria-hidden="true">{RESULT_BADGE[entry.result]?.glyph ?? '▣'}</i>
                                            {entry.result.replaceAll('_', ' ')}
                                          </span>
                                        )}
                                        <button type="button" className="btn btn--ghost" disabled={busy}
                                          onClick={() => void handleReenter(entry)}>
                                          Re-enter
                                        </button>
                                      </span>
                                      {entry.lesson_note ? (
                                        <span className="block text-[color:var(--bone-300)]">
                                          Lesson: {entry.lesson_note}
                                        </span>
                                      ) : null}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            <div className="mt-[var(--s3)] grid gap-[var(--s2)] md:max-w-sm">
                              <div className="field">
                                <label className="t-label" htmlFor="entry-athlete">Enter athlete</label>
                                <select id="entry-athlete" className="select" value={entryAthleteId}
                                  onChange={(e) => setEntryAthleteId(e.target.value)}>
                                  <option value="">Choose an athlete</option>
                                  {athletes.map((athlete) => (
                                    <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
                                  ))}
                                </select>
                                {athletesUnreadable && (
                                  <p className="t-body mt-[var(--s2)]" role="status">
                                    The athlete list could not be read.{' '}
                                    <button type="button" className="btn btn--ghost" onClick={() => void loadAthletes()}>
                                      Try again
                                    </button>
                                  </p>
                                )}
                              </div>
                              <div>
                                <button type="button" className="btn" disabled={busy || !entryAthleteId} onClick={() => void handleAddEntry()}>
                                  Add entry
                                </button>
                              </div>
                            </div>
                          </div>
                        )
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <div className="mt-[var(--s6)]">
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
