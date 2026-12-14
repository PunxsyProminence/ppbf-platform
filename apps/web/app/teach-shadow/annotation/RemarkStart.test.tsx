/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';

import RemarkStart from './RemarkStart';

describe('RemarkStart (PUNCH-1, item 3)', () => {
  test('names the pass that opens and the pass that leaves this screen, before anything is pressed', () => {
    render(<RemarkStart passNumber={3} busy={false} onRemark={() => {}} />);

    expect(screen.getByTestId('remark-start')).toHaveTextContent(
      'To read this clip again yourself, re-mark it blind. Pass 4 opens empty, and from then on this screen shows you that pass, not pass 3: a repeat reading counts only if it is made without the first. Pass 3 stays submitted as it is.',
    );
  });

  test('one press asks once; a busy page cannot ask', () => {
    const onRemark = jest.fn();
    const { rerender } = render(<RemarkStart passNumber={1} busy={false} onRemark={onRemark} />);

    fireEvent.click(screen.getByRole('button', { name: 'Re-mark this clip blind' }));
    expect(onRemark).toHaveBeenCalledTimes(1);

    rerender(<RemarkStart passNumber={1} busy onRemark={onRemark} />);
    expect(screen.getByRole('button', { name: 'Re-mark this clip blind' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Re-mark this clip blind' }));
    expect(onRemark).toHaveBeenCalledTimes(1);
  });

  test('says only that, and nothing about the screen, the lighting, the device or anyone else', () => {
    render(<RemarkStart passNumber={1} busy={false} onRemark={() => {}} />);

    // The whole block, child by child: a line added anywhere in it fails here.
    expect(Array.from(screen.getByTestId('remark-start').children).map((child) => child.textContent)).toStrictEqual([
      'To read this clip again yourself, re-mark it blind. Pass 2 opens empty, and from then on this screen shows you that pass, not pass 1: a repeat reading counts only if it is made without the first. Pass 1 stays submitted as it is.',
      'Re-mark this clip blind',
    ]);
    expect(screen.getByTestId('remark-start').textContent).not.toMatch(/screen size|lighting|device|other annotator|coach/i);
  });
});
