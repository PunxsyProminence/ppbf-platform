'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { requiresDocumentLoad } from './cameraDocuments';
import { useSyncExternalStore } from 'react';

import { endThisSessionWithOutcome, SIGN_OUT_WORDS } from '@/src/lib/signOut';
import { clearRoleSession, getRoleSessionSnapshot, subscribeRoleSession } from './roleSession';
import {
  doorForPath,
  pathAllowsEggs,
  searchDoors,
  visibleDoors,
  type Door,
} from './buildingMap';
import { useBoardSession } from './BoardRoleGate';
import {
  LAB_LABEL,
  ROOM_PLACE_LABEL,
  ROOM_PLACE_ORDER,
  searchGroupOf,
  searchGroups,
  type RoomPlace,
  type SearchGroupKey,
} from './roomPlaces';
import { useRoomNames } from '@/src/client/roomNames';
import type { ClubRole } from './roleRoutes';
import { isTypingTarget } from './shortcuts';
import useGymSound from './useGymSound';
import { beforeDawnNote, catalogNod, recordCatalogOpen } from './gymNotices';

/**
 * THE CARD CATALOG — Cmd/Ctrl+K, or "/" on any surface that is not a field.
 *
 * The file room is walled in cork and lit by a gooseneck; the drawer of index
 * cards is the object that belongs in it. Type and it filters, arrows move,
 * Enter opens, Escape closes.
 *
 * It never shows a door the session cannot open — but that filtering is a
 * courtesy, not a security boundary. Every page keeps its own guard. See the
 * note at the top of buildingMap.ts.
 *
 * ---------------------------------------------------------------------------
 * IT DOES THINGS NOW, NOT JUST GOES PLACES
 * ---------------------------------------------------------------------------
 * A ⌘K that only navigates is a menu with a search box. The rows below marked
 * as ACTS run something instead of pushing a route, and they are drawn
 * differently on purpose — a brass verb bezel instead of a route in mono type.
 * A row that looks like navigation and instead performs an action is the worst
 * thing a command palette can contain, so the two are never allowed to look
 * alike.
 *
 * WHAT MAY BECOME AN ACT — the rule, because it is the part that can hurt
 * somebody. An act may exist only when the thing behind it genuinely exists and
 * is genuinely permitted for the session running it:
 *
 *   · client-only acts (sound, print, copy, the shortcut sheet) touch no
 *     server and are correct for every role by construction; or
 *   · an act calls an endpoint that is in this repository and accepts this
 *     session's role. Sign out is the only one of those here, and it ends the
 *     session through endThisSessionWithOutcome (src/lib/signOut.ts), the
 *     helper GlobalRoleHeader.tsx's Logout calls, which owns the request: the
 *     logout route, with `credentials` and `keepalive`. This file names no
 *     endpoint itself (cardCatalogActs.test.tsx holds it to that).
 *
 * WHAT IS DELIBERATELY ABSENT is coach triage, and the reasoning is written out
 * in shortcuts.ts rather than here so there is one place to read it. The short
 * version: the queue holds intake cases, and binding a key to "approve" would
 * put a keystroke in front of a decision the platform deliberately gates behind
 * a human document review. Read that file before adding one.
 */

/**
 * SEARCH (AS-4, U2-4c). Jump is Search, and the corridor's Rooms list is
 * "All pages" inside it (S2-2 A, OD-2026-11-19-008: "the Rooms list becomes
 * 'All pages' inside Search"). With nothing typed it lists every page the
 * person can open, grouped Home first, then the Room Map's rooms in order, then
 * Lab for the admin and the platform owner only (searchGroups, roomPlaces.ts;
 * QT A and QU A on #2029). Typed, it ranks as before (searchDoors) and tags
 * each page with its group.
 *
 * WHICH PAGES. visibleDoors with the board gate's held seats, so a board member
 * is offered only the seat workspaces they hold (BOA-05). This drawer is
 * mounted by the header, above BoardRoleGate's provider, so there the seats are
 * unknown and are passed as null ("holds none"): a seat it cannot confirm is
 * never offered. Board Hub, which lists the member's seats, stays.
 */

/** The window event that opens Search at a group of All pages (the corridor plate sends it). */
export const OPEN_SEARCH_EVENT = 'ppbf:open-search';

/** Opens Search at All pages, scrolled to `group` when given. */
export function openSearchAt(group: SearchGroupKey | null): void {
  window.dispatchEvent(new CustomEvent(OPEN_SEARCH_EVENT, { detail: { group } }));
}

/**
 * A Search group's name: Home, a Room Map room, or Lab. A room reads the
 * gym's own name when `placeName` is given (useRoomNames().place; lane W4-9,
 * RN-2), else the Room Map's.
 */
export function searchGroupLabel(
  key: SearchGroupKey,
  placeName: (place: RoomPlace) => string = (place) => ROOM_PLACE_LABEL[place],
): string {
  if (key === 'home') return 'Home';
  if (key === 'lab') return LAB_LABEL;
  return placeName(key);
}

/** A row that runs something. */
interface Act {
  id: string;
  label: string;
  hint?: string;
  /** Extra search terms, same idea as a door's. */
  keywords: string;
  /** The verb glyph in the bezel. */
  glyph: string;
  /** The short word beside it — DO, RING, END. */
  tag: string;
  /**
   * Kept out of the browse list and reachable only by searching for it.
   *
   * This is the whole mechanism behind the bell: it is not a puzzle and not a
   * key combination nobody will ever press, it is a thing you find because you
   * typed "bell" into the search box looking for the front desk. Curiosity is
   * rewarded; nothing is hidden from anyone who wonders.
   */
  hidden?: boolean;
  /** Signed-out sessions get no session acts. */
  needsSession?: boolean;
  /**
   * An easter egg, and therefore a thing with a ROOM.
   *
   * docs/shadow-ui/ROOM-PURPOSE-DNA.md answers "Easter eggs?" room by room:
   * the gym floor is their primary home, the front office takes them, and the
   * board room, file room, clinic and after hours all say NEVER. This palette
   * is mounted by the global header on every route (GlobalRoleHeader.tsx), so
   * without this flag the bell was offered to a board member reading a
   * governance screen and to an admin working the clearance ladder in the
   * clinic — the exact thing that document exists to stop.
   *
   * It is a flag rather than a filter written into the row because the rule is
   * about the ROOM, not about the act: see pathAllowsEggs in buildingMap.ts,
   * which is the one place the DNA is read.
   */
  egg?: boolean;
  /**
   * What happens to the drawer afterwards. Deliberately DATA rather than
   * something `run` does itself: closing reads the focus-restore ref, and an
   * act list built during render must not contain closures that touch refs —
   * React cannot guarantee when a render-time traversal reads one. So the
   * acts stay pure descriptions and `perform` below does the ref work, in the
   * event handler where it belongs.
   */
  after?: 'close' | 'print';
  /**
   * Runs it, and returns the line to show, or null for nothing to say.
   *
   * A Promise is an act that waits for the server (Sign out, SIGNOUT-2): while
   * it is out the row cannot be picked again, even by a palette remounted on
   * another page; `after: 'close'` waits for the answer and applies only when
   * it resolves to null ('print' is not supported for a waiting act); and a
   * line it resolves to is a failure, said as an alert -- with the drawer
   * opened again if it was closed meanwhile, so the person is told (Overwatch,
   * #2582 Q2 A).
   */
  run: () => string | null | Promise<string | null>;
}

/* ---- a waiting act's attempt, kept outside the component ----------------
   GlobalRoleHeader mounts this palette keyed on the pathname, so a page change
   while Sign out's answer is out remounts it and would lose a refusal (review
   of #2582: the person told nothing, and a second request possible). The
   attempt therefore lives here, at module scope, and every mounted palette
   reads it: the row stays disabled across a remount, and a failure line is
   shown by whichever palette is mounted when it lands. It is dropped when the
   role session ends (the idle sign-out, another tab, a done sign-out), so a
   later person never inherits "still signed in". */
type Attempt =
  | { actId: string; state: 'pending'; sessionEnded: boolean }
  | { actId: string; state: 'said'; line: string };

let attempt: Attempt | null = null;
let stopWatchingSession: (() => void) | null = null;
const attemptListeners = new Set<() => void>();

function setAttempt(next: Attempt | null) {
  attempt = next;
  if (next === null && stopWatchingSession) {
    stopWatchingSession();
    stopWatchingSession = null;
  }
  for (const listener of [...attemptListeners]) listener();
}

function startAttempt(actId: string) {
  stopWatchingSession?.();
  attempt = { actId, state: 'pending', sessionEnded: false };
  stopWatchingSession = subscribeRoleSession(() => {
    if (getRoleSessionSnapshot() !== null || attempt === null) return;
    if (attempt.state === 'said') setAttempt(null);
    else setAttempt({ ...attempt, sessionEnded: true });
  });
  for (const listener of [...attemptListeners]) listener();
}

/** Clears a failure line once the person has moved on (closed, typed, another act). */
function clearSaidAttempt() {
  if (attempt?.state === 'said') setAttempt(null);
}

function subscribeAttempt(listener: () => void) {
  attemptListeners.add(listener);
  return () => { attemptListeners.delete(listener); };
}

function getAttempt() {
  return attempt;
}

/** Tests only: module state outlives a render. */
export function resetCatalogAttemptForTests() {
  setAttempt(null);
}

type Row =
  | { kind: 'door'; door: Door }
  | { kind: 'act'; act: Act };

function actMatches(act: Act, query: string): boolean {
  const hay = `${act.label} ${act.hint ?? ''} ${act.keywords}`.toLowerCase();
  return query.split(/\s+/).every((term) => hay.includes(term));
}

export default function CardCatalog() {
  const router = useRouter();
  /* Which room this palette is standing in. The parent already keys this
     component on the pathname, so reading it here costs nothing and adds no
     re-render — and it is the only thing that tells a globally-mounted drawer
     whether it is on the gym floor or in the board room. */
  const pathname = usePathname();
  const eggsAllowed = pathAllowsEggs(pathname);
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  const role = session?.role ?? null;
  const heldSeats = useBoardSession()?.seats ?? null;
  /* Destructured rather than held as one object: useGymSound returns a fresh
     object every render (play and setEnabled are the stable parts), so a memo
     keyed on the object would rebuild the act list on every keystroke. */
  const { enabled: soundEnabled, status: soundStatus, play: playSound, setEnabled: setSoundEnabled } = useGymSound();

  const [openState, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  /* What the last act reported. Rule 2 of the sound system in one variable:
     every act says in words what it did, so the bell is never the only channel
     and an act that made no sound is not an act that silently failed. */
  const [said, setSaid] = useState<string | null>(null);
  /* A waiting act's attempt (module scope, above). A failure line is said as
     an alert, ahead of `said` and the gym's notice, because the person has to
     know the device is still signed in; while one waits to be read the drawer
     is open, whether or not it was when the answer landed (#2582 Q2 A). */
  const currentAttempt = useSyncExternalStore(subscribeAttempt, getAttempt, () => null);
  const alarm = role !== null && currentAttempt?.state === 'said' ? currentAttempt.line : null;
  const pendingAct = currentAttempt?.state === 'pending' ? currentAttempt.actId : null;
  const open = openState || alarm !== null;
  const [rung, setRung] = useState(0);
  /* The gym noticing. Both are read once per open, inside the handler that
     opens it — never during render, because both read a clock or storage and a
     render that React discards or replays must do neither. */
  const [notice, setNotice] = useState<string | null>(null);
  /* The group of All pages to bring into view on open (the corridor plate). */
  const [startGroup, setStartGroup] = useState<SearchGroupKey | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Where focus was before we opened, so Escape can hand it back.
  const restoreRef = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setCursor(0);
    setSaid(null);
    clearSaidAttempt();
    // Returning focus is the part most command palettes skip, and it is the
    // part a keyboard user actually notices.
    restoreRef.current?.focus?.();
    restoreRef.current = null;
  }, []);

  /* ---- the acts --------------------------------------------------------- */
  const acts = useMemo<Act[]>(() => {
    const all: Act[] = [
      {
        id: 'sound',
        label: soundEnabled ? 'Turn the gym sound off' : 'Turn the gym sound on',
        hint: soundStatus === 'unavailable'
          ? 'This browser refused audio — the switch will say so.'
          : 'Off by default, and stays off on every floor kiosk until somebody asks.',
        keywords: 'sound audio bell mute unmute volume noise quiet',
        glyph: soundEnabled ? '◍' : '◌',
        tag: 'do',
        run: () => {
          const wanted = !soundEnabled;
          // Called from inside the click/keydown that ran the act, which is the
          // gesture every browser requires before audio may start.
          void setSoundEnabled(wanted);
          return wanted
            ? 'Sound on — it arms on your next click, because browsers require the gesture.'
            : 'Sound off.';
        },
      },
      {
        id: 'bell',
        // Not advertised. Found by typing "bell", which is exactly what
        // somebody looking for the front desk types.
        hidden: true,
        // ...and only in the two rooms whose DNA allows one. See `egg` above.
        egg: true,
        label: 'Ring the bell',
        hint: 'For no reason at all.',
        keywords: 'bell ring gong round chime start end',
        glyph: '◎',
        tag: 'ring',
        run: () => {
          const audible = playSound('bell');
          setRung((n) => n + 1);
          /* Law 3 and rule 2 of the sound system: the ring is VISIBLE first —
             the ring-out on the row, and this line — so somebody with the
             volume down, with audio blocked, or standing on a loud gym floor
             loses nothing. Sound is confirmation here, never information. */
          return audible
            ? 'Rung.'
            : 'Rung — on the screen only. Sound is off.';
        },
      },
      {
        id: 'shortcuts',
        label: 'Show the keyboard shortcuts',
        hint: 'The same card that "?" opens.',
        keywords: 'keys keyboard shortcuts help commands question mark',
        glyph: '⌨',
        tag: 'do',
        run: () => {
          /* CommandsOverlay owns "?" globally (shortcuts.ts records the
             binding). Dispatching the key rather than lifting the overlay's
             state keeps ONE owner for it — two components that can both open
             the same panel is how a panel starts opening twice. */
          window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
          return null;
        },
      },
      {
        id: 'copy-link',
        label: 'Copy a link to this page',
        keywords: 'copy link url share address clipboard',
        glyph: '⧉',
        tag: 'do',
        run: () => {
          const href = window.location.href;
          /* Guarded rather than called blind: clipboard is undefined on
             insecure origins and in several kiosk webviews, and an unhandled
             rejection here would take the palette down mid-keystroke. */
          const clip = navigator.clipboard;
          if (!clip?.writeText) {
            return `Clipboard unavailable here. The address is ${href}`;
          }
          void clip.writeText(href).catch(() => undefined);
          return 'Link copied.';
        },
      },
      {
        id: 'print',
        label: 'Print this page',
        keywords: 'print paper hardcopy pdf',
        glyph: '⎙',
        tag: 'do',
        after: 'print',
        run: () => null,
      },
      {
        id: 'sign-out',
        label: 'Sign out',
        hint: 'Ends the session on this device.',
        keywords: 'sign out log out logout leave lock exit end session',
        glyph: '⏻',
        tag: 'end',
        needsSession: true,
        after: 'close',
        run: async () => {
          /* Exactly what GlobalRoleHeader.tsx's Logout does: wait for the
             answer through endThisSessionWithOutcome (src/lib/signOut.ts). Its
             request carries credentials (the API is a separate origin, so
             without them there is no cookie and nothing to revoke) and
             keepalive (the request outlives a page the person leaves while it
             is out). This used to fire the request and leave whatever came
             back, so a refused sign-out was shown as done.
             Not done: the cache stays, the device is still signed in, and the
             drawer says so (SIGNOUT-2). */
          const outcome = await endThisSessionWithOutcome();
          if (outcome !== 'done') return SIGN_OUT_WORDS[outcome];
          clearRoleSession();
          /* A CAMERA DOCUMENT IS LEFT BY LOADING, even on the way out.
             router.replace is a soft navigation, so signing out from a
             recorder would carry camera=(self) onto the login page and
             onto whatever is opened next in that tab. The page is read when
             the answer lands, not when Sign out was picked: the person may
             have moved while it was out (review of #2582). */
          if (requiresDocumentLoad(window.location.pathname, '/login')) window.location.replace('/login');
          else router.replace('/login');
          return null;
        },
      },
    ];

    return all.filter((act) => (!act.needsSession || role !== null) && (!act.egg || eggsAllowed));
  }, [soundEnabled, soundStatus, playSound, setSoundEnabled, role, router, eggsAllowed]);

  /* ---- results ---------------------------------------------------------- */
  // Every page this person may be offered: the door list with the held seats.
  const openDoors = useMemo(() => visibleDoors(role, { boardSeats: heldSeats }), [role, heldSeats]);
  // The gym's names for its rooms (lane W4-9, RN-2): the groups, the "in ..." tags,
  // the hint and typed Search all use the name shown (OW27-41 A, Q-E A).
  const roomNames = useRoomNames();
  const grouped = useMemo(() => searchGroups(openDoors, role, roomNames.place), [openDoors, role, roomNames]);

  const trimmed = query.trim().toLowerCase();
  // The page you are on, marked in the list (the corridor menu used to).
  const hereHref = useMemo(() => doorForPath(pathname ?? '')?.href ?? null, [pathname]);

  /* Typed: searchDoors' ranking, kept to the pages above. Not typed: All
     pages in the order it is drawn, so the arrow keys walk what the eye
     reads. */
  const doors = useMemo(() => {
    if (!trimmed) return grouped.flatMap((group) => group.doors);
    const allowed = new Set(openDoors.map((door) => door.href));
    // The room as Search shows it: a page filed under Home or Lab shows no room,
    // so it is never matched by a room's name (OW27-41 A: the name shown).
    const roomNameOf = (href: string) => {
      const group = searchGroupOf(href, role);
      return group && group !== 'home' && group !== 'lab' ? roomNames.place(group) : null;
    };
    // A door that is a card (the /profile door) is matched by the name shown (RN-3, OW27-41 A).
    return searchDoors(role, query, roomNameOf, roomNames.door).filter((door) => allowed.has(door.href));
  }, [trimmed, grouped, openDoors, role, query, roomNames]);

  const matchedActs = useMemo(
    () => (trimmed ? acts.filter((a) => actMatches(a, trimmed)) : acts.filter((a) => !a.hidden)),
    [acts, trimmed],
  );

  /* Acts first. They are the shortest list, they are what somebody who typed a
     verb is after, and burying them under twelve routes would make the palette
     feel like it still only navigates. */
  const rows = useMemo<Row[]>(
    () => [
      ...matchedActs.map((act) => ({ kind: 'act' as const, act })),
      ...doors.map((door) => ({ kind: 'door' as const, door })),
    ],
    [matchedActs, doors],
  );

  /* ---- global shortcut ------------------------------------------------- */
  const openCatalog = useCallback((group: SearchGroupKey | null = null) => {
    restoreRef.current = document.activeElement as HTMLElement;
    setOpen(true);
    setSaid(null);
    clearSaidAttempt();
    setStartGroup(group);
    /* Read here rather than in an effect on [open]: both of these touch a
       clock and localStorage, and they belong to the gesture that opened the
       drawer, not to a render pass.

       Both lines are eggs — "Before six. Somebody always is." and "Fifth time.
       You know where the drawer is now." are the gym noticing, which is the
       floor's voice and not the board room's — so in a room that forbids eggs
       nothing is read AND nothing is recorded. Skipping recordCatalogOpen is
       deliberate: the nod fires on the fifth open and only ever once, so
       counting opens in a room that can never show it would spend the egg
       where nobody can see it. The count advances in the rooms the nod
       belongs to, and the person still gets their line there. */
    setNotice(
      eggsAllowed
        ? catalogNod(recordCatalogOpen()) ?? beforeDawnNote(new Date())
        : null,
    );
  }, [eggsAllowed]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Shared with the "?" binding via the registry, so the two guards cannot
      // drift apart — that drift is how a palette starts eating keystrokes.
      const typing = isTypingTarget(e.target);

      // Cmd/Ctrl+K always opens, even mid-field: it is unambiguous.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (open) close();
        else openCatalog();
        return;
      }
      // Bare "/" is a convenience, so it must never steal a keystroke from
      // someone filling in a form.
      if (!open && e.key === '/' && !typing) {
        e.preventDefault();
        openCatalog();
        return;
      }
      if (open && e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close, openCatalog]);

  /* ---- the corridor plate opens Search at its room -------------------- */
  useEffect(() => {
    function onOpenAt(event: Event) {
      const group = (event as CustomEvent<{ group?: SearchGroupKey | null }>).detail?.group ?? null;
      /* The keyboard starts where the eye is sent: on the room's first page,
         so Enter opens a page in it and the arrows walk it (layout review
         round 1). Search is shut here, so `rows` is the empty-query list. */
      // A room that lists nothing for this person: the first page, never an action.
      const inRoom = group
        ? rows.findIndex((row) => row.kind === 'door' && searchGroupOf(row.door.href, role) === group)
        : -1;
      const first = group && inRoom < 0 ? rows.findIndex((row) => row.kind === 'door') : inRoom;
      setQuery('');
      setCursor(Math.max(first, 0));
      openCatalog(group);
    }
    window.addEventListener(OPEN_SEARCH_EVENT, onOpenAt);
    return () => window.removeEventListener(OPEN_SEARCH_EVENT, onOpenAt);
  }, [openCatalog, rows, role]);

  useEffect(() => {
    if (!open || !startGroup) return;
    const heading = listRef.current?.querySelector<HTMLElement>(`[data-group="${startGroup}"]`);
    if (typeof heading?.scrollIntoView === 'function') heading.scrollIntoView({ block: 'start' });
  }, [open, startGroup]);

  /* ---- focus the field on open ----------------------------------------- */
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  /* Closing on navigation is handled by the parent keying this component on the
     pathname, not by an effect: setState inside an effect cascades a render, and
     a remount is both cheaper and exactly the semantics wanted — a fresh, closed
     palette on every surface. */

  /* ---- keep the highlighted row in view ------------------------------- */
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${cursor}"]`);
    // Guarded rather than called blind: this runs inside an effect on every
    // arrow key, so an environment without scrollIntoView (jsdom, and some
    // embedded webviews) would throw mid-navigation and take the palette down.
    if (typeof el?.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  function go(door: Door) {
    close();
    /*
     * A CAMERA DOCUMENT IS NOT ROUTED TO, IT IS LOADED. router.push is a soft
     * navigation: the App Router patches the current document, which keeps
     * whatever Permissions-Policy that document was served with. Pushed INTO a
     * recorder it leaves the camera shut; pushed OUT of one it carries
     * camera=(self) onto every page after it. The catalog reaches every door
     * in the building, so it is one of the two places this can happen with no
     * literal href anywhere for a scan to find. See components/
     * cameraDocuments.ts.
     */
    if (requiresDocumentLoad(pathname, door.href)) {
      window.location.assign(door.href);
      return;
    }
    router.push(door.href);
  }

  function perform(act: Act) {
    if (attempt?.state === 'pending' && attempt.actId === act.id) return;
    const result = act.run();
    if (result instanceof Promise) {
      void settle(act, result);
      return;
    }
    const line = result;
    clearSaidAttempt();

    // The ref work lives here, in the handler, not in the act — see `after`.
    if (act.after) {
      close();
    }
    if (act.after === 'print') {
      window.print();
    }

    if (line === null) {
      // Nothing to report: the act navigated, printed, or opened another panel.
      return;
    }
    /* Otherwise the drawer STAYS OPEN and reports. An action palette that
       vanishes the instant you use it leaves you with no idea whether anything
       happened, which for a silent action (a bell with the sound off, a copy
       on a browser with no clipboard) means it reads as broken. */
    setSaid(line);
  }

  /* A waiting act (see Act.run). Its attempt is module state (above), so the
     answer is said by whichever palette is mounted when it lands, and dropped
     if the role session ended meanwhile, as the session bar drops it. */
  async function settle(act: Act, answer: Promise<string | null>) {
    startAttempt(act.id);
    setSaid(null);
    let line: string | null = null;
    try {
      line = await answer;
    } finally {
      const ended = attempt?.state === 'pending' && attempt.sessionEnded;
      if (line === null || ended) {
        setAttempt(null);
      } else {
        // Closed while the answer was out: it opens again to say so (#2582 Q2 A).
        restoreRef.current ??= document.activeElement as HTMLElement;
        setAttempt({ actId: act.id, state: 'said', line });
      }
    }
    if (line === null && act.after === 'close') close();
  }

  function pick(row: Row) {
    if (row.kind === 'door') go(row.door);
    else perform(row.act);
  }

  function onFieldKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(c + 1, Math.max(rows.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const row = rows[cursor];
      if (row) pick(row);
    }
  }

  if (!open) return <CatalogHint onOpen={() => openCatalog()} />;

  const actCount = matchedActs.length;

  return (
    <div
      className="ppbf fixed inset-0 z-[200] flex items-start justify-center px-4 pt-[8vh]"
      role="presentation"
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      {/* The room goes dark around the open drawer. */}
      <div className="absolute inset-0 bg-[rgba(8,6,4,.72)] backdrop-blur-[2px]" />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search: every page you can open, or something to do"
        className="catalog relative w-full max-w-[620px]"
      >
        <div className="catalog-field">
          <span aria-hidden="true" className="catalog-glyph">⌕</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              // Cursor resets here rather than in an effect on [query]: the two
              // belong to the same user action, so doing it in one handler
              // avoids a second render pass.
              setQuery(e.target.value);
              setCursor(0);
              setSaid(null);
              clearSaidAttempt();
            }}
            onKeyDown={onFieldKey}
            placeholder="Find a page by name, a room, a queue — or type a verb…"
            aria-label="Search pages and actions"
            aria-controls="catalog-results"
            aria-activedescendant={rows[cursor] ? `catalog-opt-${cursor}` : undefined}
            role="combobox"
            aria-expanded="true"
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="catalog-kbd">esc</kbd>
        </div>

        {rows.length === 0 ? (
          <div className="catalog-empty">
            <div className="catalog-empty-glyph" aria-hidden="true">⌾</div>
            <b>Nothing filed under that</b>
            <span>
              Try a room ({ROOM_PLACE_ORDER.slice(0, 3).map((key) => roomNames.place(key)).join(', ')}…), a layer number,
              a word from the surface you want, or a verb like “print” or “sign out”.
            </span>
          </div>
        ) : (
          <ul id="catalog-results" ref={listRef} role="listbox" className="catalog-list">
            {actCount > 0 && (
              <li role="presentation">
                <div className="catalog-group" style={{ fontSize: 'var(--t-sm)' }}>Things you can do here</div>
                <ul role="group" className="contents">
                  {matchedActs.map((act, i) => (
                    <ActRow
                      /* The bell's key carries the ring count so a SECOND ring
                         remounts the row and restarts the ring-out. Without
                         that, ringing twice shows the animation once — the
                         element never changed, so nothing replayed. */
                      key={act.id === 'bell' ? `bell:${rung}` : act.id}
                      act={act}
                      idx={i}
                      active={i === cursor}
                      rungKey={act.id === 'bell' ? rung : 0}
                      waiting={pendingAct === act.id}
                      onPick={() => perform(act)}
                      onHover={() => setCursor(i)}
                    />
                  ))}
                </ul>
              </li>
            )}

            {trimmed
              ? doors.map((door, i) => (
                  <CatalogRow
                    key={door.href}
                    door={door}
                    current={door.href === hereHref}
                    idx={actCount + i}
                    active={actCount + i === cursor}
                    showRoom
                    role={role}
                    placeName={roomNames.place}
                    doorLabel={roomNames.door}
                    onPick={() => go(door)}
                    onHover={() => setCursor(actCount + i)}
                  />
                ))
              : /* Empty query: All pages, Home, the Room Map's rooms, then Lab. */
                [
                  <li key="all-pages" role="presentation">
                    <div className="catalog-group" style={{ fontSize: 'var(--t-sm)' }}>All pages</div>
                  </li>,
                  ...grouped.map((group) => (
                  <li key={group.key} role="presentation">
                    {/* Inline, because the legacy .catalog-group rule (unlayered,
                        9.5px) beats a utility class; these headings are now
                        the only way to browse by room (layout review round 1). */}
                    <div className="catalog-group" data-group={group.key} style={{ fontSize: 'var(--t-sm)' }}>
                      {group.label}
                    </div>
                    <ul role="group" aria-label={group.label} className="contents">
                      {group.doors.map((door) => {
                        const i = actCount + doors.indexOf(door);
                        return (
                          <CatalogRow
                            key={door.href}
                            door={door}
                            current={door.href === hereHref}
                            idx={i}
                            active={i === cursor}
                            doorLabel={roomNames.door}
                            onPick={() => go(door)}
                            onHover={() => setCursor(i)}
                          />
                        );
                      })}
                    </ul>
                  </li>
                  )),
                ]}
          </ul>
        )}

        <div className="catalog-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>↵</kbd> open or run</span>
          <span><kbd>esc</kbd> close</span>
          <span className="catalog-count">
            {doors.length} {doors.length === 1 ? 'page' : 'pages'}
            {actCount > 0 ? ` · ${actCount} to do` : ''}
            {role ? '' : ' · signed out'}
          </span>
          {/* What the last act did. role="status" so it is announced rather
              than only seen — the whole point of the line. */}
          {/* A sign-out that did not happen: an alert, with the ▲ so colour is
              not the only channel, in the session bar's words. */}
          {alarm && (
            <span className="catalog-notice" role="alert">
              <span aria-hidden="true">▲ </span>
              {alarm}
            </span>
          )}
          {!alarm && said && (
            <span className="catalog-notice" role="status">{said}</span>
          )}
          {/* The gym noticing. One line, dry, and it does not repeat. */}
          {!alarm && !said && notice && (
            <span className="catalog-notice">{notice}</span>
          )}
        </div>
      </div>
    </div>
  );
}

function CatalogRow({
  door, idx, active, showRoom, role, current, placeName, doorLabel, onPick, onHover,
}: {
  door: Door; idx: number; active: boolean; showRoom?: boolean; role?: ClubRole | null; current?: boolean;
  placeName?: (place: RoomPlace) => string;
  doorLabel?: (door: Door) => string;
  onPick: () => void; onHover: () => void;
}) {
  const group = showRoom ? searchGroupOf(door.href, role ?? null) : null;
  return (
    <li
      id={`catalog-opt-${idx}`}
      data-idx={idx}
      role="option"
      aria-selected={active}
      aria-current={current ? 'page' : undefined}
      className={`catalog-row${active ? ' is-active' : ''}`}
      onMouseDown={(e) => { e.preventDefault(); onPick(); }}
      onMouseEnter={onHover}
    >
      <div className="catalog-row-main">
        <b>{doorLabel ? doorLabel(door) : door.label}</b>
        {current && <span className="catalog-row-hint" style={{ fontSize: 'var(--t-xs)' }}>You are here.</span>}
        {door.hint && <span className="catalog-row-hint">{door.hint}</span>}
      </div>
      {/* The legacy rule holds this line to one unshrinking row (flex-shrink 0,
          a nowrap tag), so a room tag at a readable size pushed the list
          sideways on a phone (layout review round 2). Here it may wrap, and a
          long address may break. */}
      <div className="catalog-row-meta" style={{ flexWrap: 'wrap', flexShrink: 1, minWidth: 0 }}>
        {/* "in", so a room that shares a page's name (the Operations room
            and the Operations hub) is never read as that page. */}
        {showRoom && group && (
          <span className="catalog-room-tag" style={{ fontSize: 'var(--t-xs)', whiteSpace: 'normal' }}>in {searchGroupLabel(group, placeName)}</span>
        )}
        <code style={{ overflowWrap: 'anywhere' }}>{door.href}</code>
      </div>
    </li>
  );
}

/**
 * A row that RUNS something.
 *
 * Visibly not a door: a verb in a brass bezel where a door shows its route in
 * mono type. Somebody scanning this list has to be able to tell, without
 * reading, which rows move them and which rows change something.
 */
function ActRow({
  act, idx, active, rungKey, waiting, onPick, onHover,
}: {
  act: Act; idx: number; active: boolean; rungKey: number; waiting: boolean;
  onPick: () => void; onHover: () => void;
}) {
  return (
    <li
      id={`catalog-opt-${idx}`}
      data-idx={idx}
      role="option"
      aria-selected={active}
      /* Its answer is out (Sign out): picking it again does nothing (perform). */
      aria-disabled={waiting || undefined}
      style={waiting ? { opacity: 0.6, cursor: 'progress' } : undefined}
      className={`catalog-row${active ? ' is-active' : ''}${rungKey > 0 ? ' catalog-rung' : ''}`}
      onMouseDown={(e) => { e.preventDefault(); onPick(); }}
      onMouseEnter={onHover}
    >
      <div className="catalog-row-main flex items-center gap-[var(--s3)]">
        <span aria-hidden="true" className="catalog-act-glyph">{act.glyph}</span>
        <span>
          <b>{act.label}</b>
          {act.hint && <span className="catalog-row-hint">{act.hint}</span>}
        </span>
      </div>
      <div className="catalog-row-meta">
        <span className="catalog-act-tag">{act.tag}</span>
      </div>
    </li>
  );
}

/** A permanent, quiet affordance. A shortcut nobody knows about is not a feature. */
function CatalogHint({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      className="catalog-hint"
      onClick={onOpen}
      aria-label="Open Search: find any page you can open, or run a command"
    >
      <span aria-hidden="true">⌕</span>
      <span className="catalog-hint-lbl">Search</span>
      <kbd>⌘K</kbd>
    </button>
  );
}
