import { LOOK_KEY } from '@/components/look/looks';

/**
 * The coach home keeps its longer lists in closed drawers (<details>), and what is in a closed one is not on the
 * screen. A test about what a list SAYS stands where a coach stands who has opened it: every drawer is open from the
 * moment it is drawn. What is open and what is closed by itself is coachWorkspaceNewLook.test.tsx.
 */
export function openDrawersAsTheyAreDrawn(): void {
  let watching: MutationObserver;
  const open = () => document.querySelectorAll('details').forEach((drawer) => { if (!drawer.open) drawer.open = true; });
  beforeEach(() => {
    watching = new MutationObserver(open);
    watching.observe(document, { childList: true, subtree: true });
  });
  afterEach(() => {
    watching.disconnect();
    window.localStorage.removeItem(LOOK_KEY);
  });
}

/** For a test of how the board from before the new look draws something. The new board has tests of its own. */
export const wearTheOldLook = () => window.localStorage.setItem(LOOK_KEY, 'old');
