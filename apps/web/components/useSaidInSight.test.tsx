/**
 * @jest-environment jsdom
 */

import { render } from '@testing-library/react';

import { useSaidInSight } from './useSaidInSight';

function Panel({ on = true, message, near }: { on?: boolean; message: { text: string } | null; near?: 'section' | 'div' }) {
  const said = useSaidInSight(on, message, near);
  return <div><section id="form">{message && <p ref={said}>{message.text}</p>}</section><section /></div>;
}

const into = jest.fn();
/** Where each part is on a screen 768 px high. */
let at: { form: number; panel: number; word: number };
let position: string;
beforeEach(() => {
  into.mockClear();
  at = { form: 100, panel: 100, word: 100 };
  position = 'relative';
  Element.prototype.scrollIntoView = into;
  jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function where(this: Element) {
    const top = this.tagName === 'P' ? at.word : this.tagName === 'SECTION' ? at.form : at.panel;
    return { top, bottom: top + 200 } as DOMRect;
  });
  jest.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ position }) as CSSStyleDeclaration);
});
afterEach(() => { jest.restoreAllMocks(); delete (Element.prototype as Partial<Element>).scrollIntoView; });

it('brings a word into sight as it is said, and once', () => {
  const view = render(<Panel message={null} />);
  expect(into).not.toHaveBeenCalled();
  const first = { text: 'Not saved.' };
  view.rerender(<Panel message={first} />);
  expect(into.mock.contexts.map((one) => (one as HTMLElement).textContent)).toEqual(['Not saved.']);
  expect(into).toHaveBeenCalledWith({ block: 'nearest' });
  view.rerender(<Panel message={first} />);
  expect(into).toHaveBeenCalledTimes(1);
  view.rerender(<Panel message={{ text: 'Not saved.' }} />); // the same words again, after another press
  expect(into).toHaveBeenCalledTimes(2);
});

it.each([
  ['in the old look', () => {}, { on: false }, 0],
  ['stuck under the bar, in sight by itself', () => { position = 'sticky'; }, {}, 0],
  ['of a form the coach has left', () => { at = { form: -900, panel: -700, word: -900 }; }, {}, 0],
  ['of a form further up in a panel that is in sight, for a success', () => { at = { form: -900, panel: 0, word: -900 }; }, {}, 0],
  ['and for a refusal, which is worth the way', () => { position = 'sticky'; at = { form: -900, panel: 0, word: -900 }; }, { near: 'div' }, 1],
] as [string, () => void, { on?: boolean; near?: 'div' }, number][])('a word %s', (_what, place, how, times) => {
  place();
  render(<Panel message={{ text: 'Saved.' }} {...how} />);
  expect(into).toHaveBeenCalledTimes(times);
});
