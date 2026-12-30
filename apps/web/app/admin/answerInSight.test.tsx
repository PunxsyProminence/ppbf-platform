/**
 * @jest-environment jsdom
 */

// Who is brought to an answer, and who is left where they are. jsdom lays nothing out, so where things stand is told here.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { useAnswerInSight } from './answerInSight';

let above = 0; // what the page has put in over the rows
let scrolled = 0;
const into = jest.fn();
const by = jest.fn(({ top }: { top: number }) => { scrolled += top; });

function Rows({ said }: { readonly said: readonly string[] }) {
  const { pressed, answered } = useAnswerInSight();
  return (
    <>
      <input aria-label="Elsewhere" />
      <button type="button">Beside</button>
      {['a', 'b'].map((id, index) => (
        <div key={id} data-row="" data-place={index}>
          <button type="button" onClick={() => pressed(id)}>{`Press ${id}`}</button>
          <textarea aria-label={`Notes of ${id}`} />
          {said.includes(id) ? <p ref={answered} data-about={id}>{`No to ${id}`}</p> : null}
        </div>
      ))}
    </>
  );
}

let said: string[] = [];
let page: ReturnType<typeof render>;
const redraw = () => page.rerender(<Rows said={said} />);
const answer = (id: string) => { said = [...said, id]; redraw(); };

beforeEach(() => {
  said = [];
  above = 0; scrolled = 0; into.mockClear(); by.mockClear();
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrolled });
  window.scrollBy = by as unknown as typeof window.scrollBy;
  window.HTMLElement.prototype.scrollIntoView = into;
  jest.spyOn(window.Element.prototype, 'getBoundingClientRect').mockImplementation(function place(this: Element) {
    const row = this.closest('[data-place]');
    const top = row ? 100 + 300 * Number(row.getAttribute('data-place')) + above - scrolled : -scrolled;
    return { left: 0, top, bottom: top + 50 } as DOMRect;
  });
  page = render(<Rows said={said} />);
});
afterEach(() => { cleanup(); jest.restoreAllMocks(); });
const press = (id: string) => fireEvent.click(screen.getByRole('button', { name: `Press ${id}` }));

it('brings the answer to the last press into sight, and to no press before it', () => {
  press('b');
  press('a');
  answer('b');
  expect(into).not.toHaveBeenCalled();
  answer('a');
  expect(into.mock.instances).toEqual([screen.getByText('No to a')]);
});

it.each([
  ['scrolled', () => { scrolled = 240; }],
  ['pressed something else', () => { fireEvent.click(screen.getByRole('button', { name: 'Beside' })); }],
  ['touched something else', () => { fireEvent.pointerDown(document.body); }],
  ['typed', () => { fireEvent.keyDown(document.body, { key: 'x' }); }],
  ['gone on with the keyboard', () => { screen.getByLabelText('Elsewhere').focus(); }],
])('leaves whoever has %s since where they are', (_what, go) => {
  press('b');
  go();
  answer('b');
  expect(screen.getByText('No to b')).toBeTruthy();
  expect(into).not.toHaveBeenCalled();
  expect(by).not.toHaveBeenCalled();
});

it('holds the pressed row where it is on the screen when something comes in over it, and then still brings its answer', () => {
  press('b');
  above = 160;
  redraw();
  expect(by).toHaveBeenCalledTimes(1);
  expect(by).toHaveBeenCalledWith({ top: 160, behavior: 'instant' });
  above = 40;
  answer('b');
  expect(by).toHaveBeenLastCalledWith({ top: -120, behavior: 'instant' });
  expect(into).toHaveBeenCalledTimes(1);
});

it('holds the row somebody types in where it is, and does not take them from their words to an answer', () => {
  press('b');
  screen.getByLabelText('Notes of b').focus();
  fireEvent.keyDown(screen.getByLabelText('Notes of b'), { key: 'x' });
  above = 160;
  answer('b');
  expect(by).toHaveBeenCalledWith({ top: 160, behavior: 'instant' });
  expect(into).not.toHaveBeenCalled();
});

it('holds it where they have brought it since, by scrolling to it', () => {
  press('b');
  scrolled = 240;
  screen.getByLabelText('Notes of b').focus();
  above = 90;
  redraw();
  expect(by).toHaveBeenCalledWith({ top: 90, behavior: 'instant' });
});

it('does not move the page back for somebody who has scrolled', () => {
  press('b');
  scrolled = 240;
  above = 160;
  redraw();
  expect(by).not.toHaveBeenCalled();
});

it('leaves alone a row the browser itself kept in its place', () => {
  press('b');
  above = 160; scrolled = 160;
  answer('b');
  expect(by).not.toHaveBeenCalled();
  expect(into).toHaveBeenCalledTimes(1);
});

it('moves nothing for an answer that is in sight already', () => {
  document.elementFromPoint = () => screen.queryByText('No to b');
  press('b');
  answer('b');
  expect(into).not.toHaveBeenCalled();
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
});
