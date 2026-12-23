"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  clearRoleSession,
  forgetRoleSessionName,
  getRoleSessionSnapshot,
  loadAuthoritativeRoleSession,
  persistAuthoritativeRoleSession,
  subscribeRoleSession,
} from "./roleSession";
import { apiBase } from '@/lib/apiBase';
import { roleWords } from '@/src/shared/roleWords';
import { isRefusalSurface } from "./buildingMap";
import ChromeLink from "./ChromeLink";
import { requiresDocumentLoad } from "./cameraDocuments";
import { canUseOperationsHub } from "./operationsAccess";
import FeedbackBox from "./FeedbackBox";
import Corridor from "./Corridor";
import JobBar from "./JobBar";
import CardCatalog from "./CardCatalog";
import CommandsOverlay from "./CommandsOverlay";
import SafetyAttentionBadge from "./SafetyAttentionBadge";
import SoundToggle from "./SoundToggle";
import TabletIdleSignOut from "./TabletIdleSignOut";
import { isCurrentSessionAnswer, markSessionBoundary, subscribeSessionBoundary } from "@/src/lib/gymTabletMark";
import { endThisSessionWithOutcome, SIGN_OUT_WORDS } from "@/src/lib/signOut";
import { CONTROL_EXIT, CONTROL_QUIET } from "./sessionBarControls";

// The queue the "Tell Us" box fills is worked by the people who can act on it:
// a gym's own administrators, and the platform owner reading across gyms.
const FEEDBACK_TRIAGE_ROLES = ["admin", "platform_owner"];

/* The session bar is chassis, so it is built from chassis materials: a leather
   ground under a brass rule, framing the warm paper the pages sit on. Every
   value below comes off the design system's scales -- type from the root-phi
   ladder, space from Fibonacci -- rather than being picked by eye.

   Two things here are corrections, not restyling:

   - Targets were px-3 py-1, about 26px tall. That is under the 44px WCAG floor
     on a bar that ships on every route including phones. They are now --tap.
   - The role badge was --safety-locked, which aliases to --locked: the safety
     gate's "this athlete may not participate" medical stop, and a job title is
     not one. Role is identity, so it wears patina brass and --locked goes back
     to meaning only what it should. (Red itself is not reserved,
     OD-2026-09-29-001.)

   Note the text-[length:...] / text-[color:...] hints below. Tailwind v4 cannot
   tell whether text-[var(--x)] is a font size or a colour, so it silently emits
   nothing for either -- the class lands in the DOM and no rule backs it. The
   hints are what make these resolve. */
const SHELL =
  "mat-leather sticky top-0 z-50 border-b-2 border-[var(--brass-700)] shadow-[0_3px_10px_rgba(0,0,0,.45)]";
const BAR =
  "mx-auto flex w-full max-w-[1600px] flex-wrap items-center justify-between gap-[var(--s3)] px-[var(--s4)] py-[var(--s2)] "
  + "sm:gap-[var(--s4)] sm:px-[var(--s5)] sm:py-[var(--s3)]";
const EYEBROW =
  "font-mono text-[length:var(--t-xs)] uppercase tracking-[0.32em] text-[color:var(--bone-400)]";
/* The bar's controls are --tap (55px) tall already; on /wall, where a child at
   a tablet may be standing back from it, they are --tap wide as well. */
const WALL_EXIT_WIDTH = "min-w-[var(--tap)] justify-center";
/* A sign-out that did not happen is said on the bar, in bone on the leather
   (the ramp's contrast promise on ink leather) at the kiosk minimum, with the
   ▲ mark so colour is not the only channel (Law 3). No `.t-body`: the legacy
   sheet's unlayered `.t-body` (14px, bone-200) would outrank both utilities. */
const SIGN_OUT_PROBLEM = "text-[length:var(--t-md)] leading-[1.4] text-[color:var(--bone-100)]";

/* Review 21G-F3: what a sign-out that did not end the session says, and which
   answers count as no answer, are in src/lib/signOut.ts (SIGN_OUT_WORDS,
   GATEWAY_STATUSES), one copy shared with the search palette, change-pin and
   /login?logout=true (SIGNOUT-2). */

/* Control geometry now lives in sessionBarControls.ts, because FeedbackBox and
   SoundToggle render on this same bar and could not reach these constants from
   here. Both fell back to `.btn` and both had their corrections silently
   outranked by it -- see that file for the measurements. */

export default function GlobalRoleHeader() {
  const router = useRouter();
  const pathname = usePathname();
  const session = useSyncExternalStore(subscribeRoleSession, getRoleSessionSnapshot, () => null);
  const isWallRoute = pathname === "/wall" || pathname?.startsWith("/wall/");
  /* Held against the signed-in stretch it was pressed in. The stretch ends
     whenever the cache goes empty (a sign-out, the idle sign-out), so a later
     person on this device never inherits a "still signed in" line or a
     disabled Logout. Not keyed on the snapshot object: a gate re-persisting
     the same session makes a new one (roleSession.ts), and an answer arriving
     after that must still be shown (review of #2572). The previous-render
     comparison below is React's pattern for state derived from a change. */
  const [signOutAttempt, setSignOutAttempt] = useState<{
    state: "pending" | keyof typeof SIGN_OUT_WORDS;
    stretch: number;
  } | null>(null);
  const [stretch, setStretch] = useState(0);
  const [signedInBefore, setSignedInBefore] = useState(session !== null);
  if (signedInBefore !== (session !== null)) {
    setSignedInBefore(session !== null);
    if (session === null) setStretch(stretch + 1);
  }
  const signOutState = signOutAttempt && signOutAttempt.stretch === stretch ? signOutAttempt.state : "idle";

  /* This bar is the one component mounted on every route (see app/layout.tsx),
     so it is the only place guaranteed to run regardless of which page-level
     gate -- RoleSessionGate, /login's own effect, neither -- happens to be
     present. Before this effect existed, the Logout button and role badge
     depended entirely on some OTHER component having already populated the
     shared in-memory cache: on any page without that gate (or before its
     fetch resolved), this bar rendered the pre-auth look even though the
     HttpOnly server session was still perfectly valid. A user who landed
     there had no visible way to sign out short of knowing to revisit /login.

     This self-heals that gap by asking the server directly whenever the
     cache is empty, rather than waiting on someone else's side effect. It
     never redirects on failure -- an unauthenticated visitor to a public
     page is not an error, and redirect-on-401 stays RoleSessionGate's job so
     this bar does not fight it over the URL.

     /wall asks too (lane SIGNIN-FIX, scrub ATH-09). It used to be skipped, and
     the cache is in memory only, so a /wall opened by address or reloaded
     never learned that someone was signed in: no way out and no idle sign-out
     (see the /wall branch below). On the gym TV, which nobody signs in to,
     this is one session POST per page load; its "nobody is signed in" answer
     marks a session boundary, which touches only this browser's tablet keys
     (gymTabletMark.ts). */
  // Raised when an answer was overtaken by a sign-in or sign-out: ask again.
  const [askAgain, setAskAgain] = useState(0);
  useEffect(() => {
    if (session || pathname === "/login") {
      return;
    }

    const controller = new AbortController();

    void (async () => {
      try {
        // POST: /api/pilot/auth/session only implements POST (no GET export
        // in its route.ts). RoleSessionGate briefly called this with 'GET'
        // and 405'd on every check -- see the fix there for the incident.
        const resolution = await loadAuthoritativeRoleSession(
          `${apiBase()}/api/pilot/auth/session`,
          { signal: controller.signal },
        );

        if (controller.signal.aborted) {
          return;
        }

        if (resolution.ok) {
          if (persistAuthoritativeRoleSession(resolution.session, resolution.askedIn) === null) setAskAgain((n) => n + 1);
        } else if (resolution.signedOut && !getRoleSessionSnapshot()) {
          // (Not when a sign-in in another tab filled the cache while this
          // answer was on its way: that session is live. Review A, round 4 NIT.)
          // The server ANSWERED that nobody is signed in on this device: a
          // session boundary for a gym tablet (lane U1, AS2-b). The next person
          // starts a fresh idle clock, and older tabs leave. An error proves
          // nothing and marks nothing.
          if (isCurrentSessionAnswer(resolution.askedIn)) markSessionBoundary();
          else setAskAgain((n) => n + 1);
        }
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
          return;
        }
        // Best-effort refresh only. A failed check here leaves the pre-auth
        // bar showing, which is correct for a genuinely signed-out visitor;
        // it is RoleSessionGate's job, not this bar's, to act on a refusal.
      }
    })();

    return () => controller.abort();
  }, [session, pathname, askAgain]);

  /* WHO IS SIGNED IN IS ASKED AGAIN when this tab's answer is in doubt: the
     page comes back from the browser's back/forward cache, or another tab
     records a sign-out or sign-in. The cached name goes at once, so the last
     person is never named while the answer is out or if none comes. Only with
     something cached, so two signed-out tabs cannot set each other off. */
  useEffect(() => {
    let latest: AbortController | null = null;
    const revalidate = () => {
      if (!getRoleSessionSnapshot()) return;
      forgetRoleSessionName();
      latest?.abort();
      const controller = new AbortController();
      latest = controller;
      void (async () => {
        try {
          const resolution = await loadAuthoritativeRoleSession(
            `${apiBase()}/api/pilot/auth/session`,
            { signal: controller.signal },
          );
          if (controller.signal.aborted) return;
          if (resolution.ok) {
            if (persistAuthoritativeRoleSession(resolution.session, resolution.askedIn) === null) revalidate();
          }
          // Any answer that is not this person signed in ends the cache; a
          // failed request proves nothing and leaves the role (name dropped).
          else if (resolution.signedOut || !["unauthenticated", "server_error"].includes(resolution.reason)) {
            if (!clearRoleSession(resolution.askedIn)) revalidate();
          }
        } catch {
          // No answer: the role stays, the name stays dropped.
        }
      })();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) revalidate();
    };
    window.addEventListener("pageshow", onPageShow);
    const unsubscribe = subscribeSessionBoundary(revalidate);
    return () => {
      latest?.abort();
      window.removeEventListener("pageshow", onPageShow);
      unsubscribe();
    };
  }, []);

  /* The wall display stands alone. /wall is a television bolted to the gym
     floor: no pointer, no keyboard, nobody signed in, and nobody within fifteen
     feet of it. A sticky session bar there is a strip of furniture that can
     never be used, and on a screen that runs twelve hours a day it is also a
     fixed high-contrast band in the same pixels all evening -- the exact shape
     that burns into a panel. So with nobody signed in, this draws nothing.

     SOMEONE SIGNED IN ON /wall GETS A WAY OUT (lane SIGNIN-FIX, scrub ATH-09;
     Overwatch Q1 = A on #2143). /wall is also reachable from a tablet, by
     address or a link, and there it was a dead end: no Home, no Logout, and,
     because this bar is what mounts it, no idle sign-out on a marked gym
     tablet. So a signed-in /wall gets the bar's own two controls, same words
     and classes, in a corner plate laid over the board rather than a bar that
     would push the full-screen board down, and the idle watch without its
     plate. It shows for as long as someone is signed in (Q1 = A). A paired TV
     is never signed in (it reads with the device cookie), so the TV is
     unchanged. The watch still does nothing on an unmarked device (ATH-10).

     Pinned inline. Today the plate is NOT a direct child of <body>: it sits in
     ThemeProvider's <div data-theme-ready> (PlateVariantGround is display:
     contents), so globals.css's unlayered `body > * { position: relative;
     z-index: 2 }` does not reach it. The inline style keeps it fixed even if
     that wrapper goes, which is why TabletIdleSignOut's banner is pinned the
     same way (review A, NIT 1). Its 900 counts inside the wrapper's stacking
     context, above the board; the idle banner (1000) and its cover (1002) are
     appended to <body> itself, so the plate never hides either.

     This is placed AFTER every hook above deliberately: an early return before
     useSyncExternalStore would make the hook order depend on the route. */
  const signOutProblem = signOutState === "refused" || signOutState === "unanswered" ? (
    <p role="alert" className={SIGN_OUT_PROBLEM}>
      <span aria-hidden="true">▲ </span>
      <span>{SIGN_OUT_WORDS[signOutState]}</span>
    </p>
  ) : null;

  if (isWallRoute) {
    if (!session) {
      return null;
    }
    return (
      <div
        data-wall-session-exit=""
        style={{ position: "fixed", top: "var(--s4)", right: "var(--s4)", zIndex: 900 }}
        className="mat-leather flex items-center gap-[var(--s3)] rounded-[var(--r-sm)] border-2 border-[var(--brass-700)] p-[var(--s2)] shadow-[0_3px_10px_rgba(0,0,0,.45)]"
      >
        <ChromeLink href="/dashboard" className={`${CONTROL_QUIET} ${WALL_EXIT_WIDTH}`}>
          Home
        </ChromeLink>
        <button type="button" onClick={() => void signOut()} disabled={signOutState === "pending"} className={`${CONTROL_EXIT} ${WALL_EXIT_WIDTH}`}>
          Logout
        </button>
        {signOutProblem}
        <TabletIdleSignOut showPlate={false} />
      </div>
    );
  }

  /* A REFUSAL IS A WHOLE SCREEN, AND THIS BAR IS PART OF IT.
     P0.2 (docs/shadow-ui/PRODUCTION-FAST-TRACK.md) says the SHADOW deny screen
     is "Title + body + Dashboard + Logout only -- no library, no mode badge, no
     chat, no Master Mode". The page had that exactly right and this bar
     overruled it from above: the full signed-in chassis rendered over every
     refusal, including the Corridor, which opens a `room--board` panel naming
     every board door a board member holds. ROOM-PURPOSE-DNA.md forbids that in
     as many words -- "Forbidden: Board chrome on deny". Beside it the bar put a
     second Dashboard (labelled Bell) and a second Logout next to the pair the
     refusal already offers, plus the catalog, the sound switch, Tell Us and
     Operations, on a screen whose whole content is meant to be a refusal.

     So a refusal gets the same bar a signed-out visitor gets: the mark, and
     nothing to press. That is the branch immediately below rather than a second
     minimal header, because two ways to draw "no controls here" is how one of
     them drifts. Which surfaces refuse in place is buildingMap.ts's answer, not
     this component's -- see `refusesInPlace` there. It decides chrome only; the
     page's own guard is still the thing that refuses. */
  const refusedHere = isRefusalSurface(session?.role ?? null, pathname);

  // Minimal bar pre-auth, on login, and on a screen refusing this session.
  if (!session || pathname === "/login" || refusedHere) {
    return (
      <header className={SHELL}>
        <div className={BAR}>
          <span className={EYEBROW}>PPBF</span>
          {/* A refusal screen is still a signed-in screen: a marked gym tablet
              left on one must still sign itself out (lane U1, AS2-b). No plate
              here, so the refusal keeps its minimal chrome. */}
          {/* /change-pin too, with nothing cached: a session that still owes
              a PIN change is never written to the cache (change-pin/page.tsx),
              and left there it would stay open to anyone who knows the
              starting PIN (AS2-b review A). */}
          {(session && pathname !== "/login") || pathname === "/change-pin" ? <TabletIdleSignOut showPlate={false} /> : null}
        </div>
      </header>
    );
  }

  /* WAITS FOR THE ANSWER (review 21G-F3). This used to fire the request and
     leave for /login whatever came back, so a sign-out the server refused --
     the session still alive in the HttpOnly cookie -- was shown as done. It
     now asks endThisSessionWithOutcome (src/lib/signOut.ts; endThisSession,
     the gym tablet's idle sign-out's rule): OK or 401 is done, anything else
     is not, split into a refusal and no answer.
     That helper keeps `credentials: 'include'`, without which the server has
     no session to revoke (cross-origin: SWA static + Container App API), and
     `keepalive`, so a camera page's document-load exit cannot cancel it.
     Not done: this device stays signed in, keeps its role cache, and is told
     so; Logout can be pressed again. */
  async function signOut() {
    if (signOutState === "pending") return;
    const pressedIn = stretch;
    setSignOutAttempt({ state: "pending", stretch: pressedIn });
    const outcome = await endThisSessionWithOutcome();
    if (outcome !== "done") {
      setSignOutAttempt({ state: outcome, stretch: pressedIn });
      return;
    }
    setSignOutAttempt(null);
    clearRoleSession();
    /* A CAMERA DOCUMENT IS LEFT BY LOADING, even on the way out.
       router.replace is a soft navigation, so signing out from a
       recorder would carry camera=(self) onto the login page and
       onto whatever is opened next in that tab. */
    if (requiresDocumentLoad(pathname, "/login")) window.location.replace("/login");
    else router.replace("/login");
  }

  return (
    <header className={SHELL}>
      <div className={BAR}>
        {/* PHONE (parent walk 2026-10-19 item 11: the room name read "FRONT OF…").
            This group held the caption, the role plate and the corridor on one
            row that could not wrap, so at 375px the corridor took what was left
            and cut its own room name. Two changes: the "Session active" caption
            steps off the phone (the role plate and Logout still say who is
            signed in), which is what gives the corridor the width, and the group
            may wrap, so a long role name moves the corridor to a row of its own
            rather than clipping it. The caption is `hidden` on its own element,
            which has no competing display class. PROPOSED. */}
        <div className="flex flex-wrap items-center gap-[var(--s4)]">
          <span className={`${EYEBROW} hidden sm:inline`}>Session active</span>
          {/* WHO is signed in, beside the role (Jason 2026-12-23). The person's
              own name only, as real text in the letters it was written in; a
              long one wraps in full, never cut, so it can be read at any width
              and with widened text spacing. The role plate drops below it when
              they do not fit side by side. It stays on the phone: a shared
              screen is where it matters. */}
          <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-[var(--s2)]">
            {session.displayName ? (
              <>
                <span
                  data-signed-in-name=""
                  className="min-w-0 max-w-full [overflow-wrap:anywhere] sm:max-w-[24rem] text-[length:var(--t-md)] text-[color:var(--bone-100)]"
                >
                  <span className="sr-only">Signed in as </span>
                  {session.displayName}
                </span>
                <span aria-hidden="true" className="text-[color:var(--bone-400)]">·</span>
              </>
            ) : null}
            {/* An engraved plate, not a painted one. This badge was
                .mat-brass--patina with ink type, which reads fine in a mockup and
                fails in pixels: patina is a mottled material, and its gradient
                runs from rgb(72,68,32) to rgb(181,170,110). Sampling the rendered
                badge put the ink label at 1.91:1 over the dark stops and 8.06:1
                over the light ones -- legibility that depends on where in the
                gradient a given role name happens to land.

                A material with a range cannot carry small text. This is
                ppbf.css's .plaque treatment instead: a recessed dark plate,
                brass-700 rim, brass-200 legend. Flat ground, one contrast value,
                and it is still unmistakably brass. Written out rather than using
                .plaque itself because that class pins 13px through the `font:`
                shorthand, which would beat the ladder size every other control on
                this bar uses. */}
            <span className="inline-flex min-h-[var(--s6)] items-center rounded-[var(--r-sm)] border border-[color:var(--brass-700)] bg-[rgba(0,0,0,.4)] px-[var(--s4)] font-mono text-[length:var(--t-xs)] uppercase tracking-[0.14em] text-[color:var(--brass-200)] shadow-[inset_0_1px_0_rgb(var(--brass-300-rgb)_/_.16)]">
              {roleWords(session.role)}
            </span>
          </span>
          {/* Gym tablet idle sign-out (lane U1, AS2-b; OW25-53 A). Renders
              nothing on an unmarked device; on a marked one, a "Gym tablet"
              plate beside the role, the countdown and the sign-out. */}
          <TabletIdleSignOut />
          {/* The corridor: the other 61 routes used to be reachable only by
              typing a URL. It lives in the header so every surface gets it.
              Keyed on the pathname so walking through a door leaves it shut --
              a remount rather than a setState-in-effect, which would cascade a
              render on every navigation. */}
          <Corridor key={`corridor:${pathname}`} />
        </div>

        <div className="flex flex-wrap items-center gap-[var(--s3)]">
          {/* An unacknowledged high or critical safety escalation, on every
              screen this bar reaches.

              It sits FIRST in this group, ahead of the catalog and the
              conveniences, because that is the whole point: /api/pilot/escalations
              is a pull surface by construction -- its own header records that
              no email from this platform says what happened -- so a red flag about a child
              waited on somebody choosing to open the right page. This bar is
              the one component mounted on every route, which makes it the
              only place a coach cannot walk past.

              It renders NOTHING for a role the escalations route does not
              serve, and nothing on a confirmed-clear read. It carries a count
              and a severity word and never an athlete, a reason or a source:
              this bar is on whatever screen faces the room. */}
          <SafetyAttentionBadge role={session.role} />
          {/* Keyed for the same reason as the corridor: a fresh, closed palette
              on every surface, with no effect writing state on navigation. */}
          <CardCatalog key={`catalog:${pathname}`} />
          <CommandsOverlay />
          {/* Sound is opt-in and off by default, and turning it on has to
              happen inside a click because no browser starts audio otherwise.
              The bar is where it belongs: on every signed-in surface, so
              anyone who wants it can find it, and saying one short thing
              rather than advertising itself. Nothing in this app needs sound
              to be understood — see useGymSound.ts. */}
          {/* SOUND AND THE BELL LINK STEP OFF THE PHONE BAR, and neither is
              hidden: both are ACTS or DOORS in the Card Catalog, whose own
              control -- Jump -- stays on this bar at every width, one tap
              away. `hidden` rather than a visual clip on purpose: a control
              that is present to a screen reader and absent to the eye is a
              worse answer than one that is consistently somewhere else.

              MEASURED, and the reason this is the shape of the fix: at 412px
              this bar wrapped onto four rows and stood 267px tall, the role
              masthead under it another 163px, and the first line of the page
              began at 516px -- 56% of a 915px screen spent before the coach
              reaches what they opened the page to do.

              WHAT DELIBERATELY DOES NOT STEP OFF. Logout stays: on a tablet
              bolted to a gym wall, signing out is the control a person needs
              to find without knowing a palette exists, and burying it is how
              a shared device keeps somebody else's session. Tell Us stays
              because it is the control a child taps to say someone hurt them
              and it has no catalog act to fall back to. The safety badge,
              the role plate and the room stay because they are the reason
              this bar is on every route at all. */}
          <div className="hidden items-center gap-[var(--s3)] sm:flex">
            <SoundToggle />
          </div>
          <FeedbackBox />
          {FEEDBACK_TRIAGE_ROLES.includes(session.role) ? (
            <ChromeLink href="/admin/feedback" className={CONTROL_QUIET}>
              Feedback Triage
            </ChromeLink>
          ) : null}
          {/* Administration, not a cross-role launcher (owner decision,
              2026-08-26). This link sat on every signed-in surface for every
              role, one tab stop from Logout, and led to a page that now
              bounces fourteen of the sixteen roles straight back to their own
              dashboard -- a control whose only outcome is a silent redirect.
              The same predicate the page's own gate uses, so the two cannot
              disagree about who this is for. */}
          {canUseOperationsHub(session.role) ? (
            <ChromeLink href="/operations" className={CONTROL_QUIET}>
              Operations
            </ChromeLink>
          ) : null}
          {/* THE BAR'S BELL STAYS AT EVERY WIDTH. It went behind the catalog
              on the phone in the first draft of this slice and e2e/coach-
              journey.spec.ts turned red twice for it, correctly: one test
              asserts the bar is still there by looking for this link -- its
              own comment calls that "the half that catches a removal that took
              its neighbours with it" -- and a second uses it as the signal
              that the chassis has mounted. Re-reading the ruling, it names the
              duplicate in RoleStandaloneView, not this one. This is the
              original; the copy one band down is what goes. */}
          <ChromeLink href="/dashboard" className={CONTROL_QUIET}>
            Home
          </ChromeLink>
          <button type="button" onClick={() => void signOut()} disabled={signOutState === "pending"} className={CONTROL_EXIT}>
            Logout
          </button>
          {signOutProblem}
        </div>
      </div>
      {/* THE JOB BAR, tablet and desk (AS-4, U2-4b; scrub Q13 A: "tags on
          tablet and desk, plain bar on phones"). A row of leather tags under
          the session controls, from the md width up; below it, app/layout.tsx
          draws the same bar as a plain bar along the bottom of the screen.
          Only on this full branch: a signed-out, /login or refusal screen
          gets no bar, and JobBar checks the same itself. */}
      <JobBar variant="rail" />
    </header>
  );
}
