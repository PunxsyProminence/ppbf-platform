/**
 * What a page says and offers, for a test that draws it in the old look and in the new one and expects the same of both
 *. In the order a reader meets it: every word, every heading with its
 * level, every control with what it holds and whether it can be used, and every notice with its role.
 */
export function toldBy(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(walker.currentNode.textContent.trim());
  const headings = [...box.querySelectorAll('h1, h2, h3, h4')].map((one) => `${one.tagName} ${one.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.id, one.getAttribute('type'), one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('target'),
    one.getAttribute('placeholder'), one.getAttribute('maxlength'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"], .badge, .stamp')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  return { words, headings, offers, notices };
}
