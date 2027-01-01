/**
 * WHAT IS KEPT UP, ON ANY PAGE. Nothing about somebody's health, safety or consent, and no
 * warning, may look neglected: not the notice, not the tag or the stamp, and not the
 * sheet they stand on, nor a button on that sheet. In doubt, it stays clean. A thing is
 * one of these if:
 *  - it says so itself, with `data-kept` in the markup: the parts and cards that are about
 *    nothing else (wallWear.test.tsx walks the sources and finds the ones that do not say so);
 *  - it is a notice, a flag or a stamp;
 *  - a tag of any kind but the three that say all is well is on it, or words in the colour of a warning;
 *  - it leads to a page about one of these things, by the words of the address;
 *  - its own words are about one of them, whoever wrote it and whenever they arrive.
 */

/** Words of an address: a page about one of these stays clean (marks.ts), and so does whatever leads there. */
export const ABOUT_SAFETY = ['safety', 'consent', 'waiver', 'medical', 'medicine', 'injur', 'physical', 'clearance', 'sparring', 'contact', 'escalation', 'compliance', 'credential', 'limits'] as const;

/** Words on a sheet. "Hold" alone is what a hand does on a pad; the other kind says what it holds back. */
export const HEALTH = /\b(?:pain(?:s|ful)?|injur\w*|sore(?:ness)?|symptoms?|concuss\w*|knock(?:ed)? ?-?outs?|kos?|weights?|weigh(?:ed|ing|-?ins?)?|sleep\w*|wellness|readiness|how (?:i|they|you) feel|cycles?|medic\w*|supplements?|nutrition\w*|fluids?|menstru\w*|ill(?:ness)?|sick(?:ness)?|allerg\w*|headaches?|dizz\w*|doctors?|physicians?|hospitals?|ambulance|emergenc\w*|consents?|waivers?|clearances?|not cleared|safety|(?:training|medical|active|open|past|safety) holds?|holds? (?:expir\w*|and restrict\w*|on (?:file|record))|restrictions?|safeguarding|spar(?:s|red|ring)?|(?:full|light|moderate|heavy|hard|controlled|conditioned|technical|planned|head|body) contact|contact work|authori[sz]ation required)\b/i;
export const aboutHealth = (words: string): boolean => HEALTH.test(words);

const NOTICE = "[data-kept], .alert, .badge, .stamp, .plaque, [role='alert'], [data-unread]";
const WARNING = `[data-kept], [class*='badge--']:not(.badge--filed, .badge--cleared, .badge--monitor), [class*='--restricted'], [class*='alert--']:not(.alert--success, .alert--info), ${ABOUT_SAFETY.map((word) => `[href*='${word}']`).join(', ')}`;

/** What it calls itself where nobody reads it, and where a screen reader does. */
const called = (one: Element) => ['aria-label', 'id', 'data-testid', 'title', 'name'].map((name) => one.getAttribute(name) ?? '').join(' ').replace(/[-_]/g, ' ');

/** All it says, with a space wherever one part of it ends: "Pain" beside "0" is not one word. */
function words(one: Node): string {
  const said: string[] = []; const walk = document.createTreeWalker(one, NodeFilter.SHOW_TEXT);
  for (let at = one.nodeType === Node.TEXT_NODE ? one : walk.nextNode(); at; at = walk.nextNode()) said.push(at.nodeValue ?? '');
  return said.join(' ');
}

/** It is a warning, or about one of these by itself. */
export const warns = (one: Element): boolean => one.matches(WARNING);
/** It is one of these, or stands on or in one. */
export const isKept = (one: Element): boolean => one.closest(NOTICE) !== null || warns(one) || aboutHealth(called(one));
/** It has one of these on it, or words about one. */
export const holdsKept = (one: Element): boolean => one.querySelector(WARNING) !== null || aboutHealth(words(one));
/** Something that has just come: it, or something in it, or its words. */
export const bringsKept = (one: Node): boolean => (one instanceof Element && (warns(one) || one.querySelector(WARNING) !== null || aboutHealth(called(one)))) || aboutHealth(words(one));
