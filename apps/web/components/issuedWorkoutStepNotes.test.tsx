/**
 * @jest-environment jsdom
 */

import { render, screen } from '@testing-library/react';
import IssuedWorkoutStepNotes from './IssuedWorkoutStepNotes';

const base = { scale_level: null, coach_note: null };

describe('IssuedWorkoutStepNotes contact line', () => {
  test('a step with no linked drill says "Contact level: not set", never "No contact"', () => {
    render(<IssuedWorkoutStepNotes step={{ ...base, contact_level: 'none', free_text_step: true }} />);
    const text = screen.getByTestId('step-notes').textContent;
    expect(text).toBe('Contact level: not set');
    expect(text).not.toMatch(/no contact/i);
  });

  test('a free-text step does not show its stored level, whatever it is', () => {
    render(<IssuedWorkoutStepNotes step={{ ...base, contact_level: 'open_sparring', free_text_step: true }} />);
    expect(screen.getByTestId('step-notes').textContent).toBe('Contact level: not set');
  });

  test('a drill-linked step keeps its "Contact:" line', () => {
    render(<IssuedWorkoutStepNotes step={{ ...base, contact_level: 'light_technical', free_text_step: false }} />);
    expect(screen.getByTestId('step-notes').textContent).toBe('Contact: Light technical contact');
  });

  test('a step from an older server (no flag) keeps its "Contact:" line', () => {
    render(<IssuedWorkoutStepNotes step={{ ...base, contact_level: 'none' }} />);
    expect(screen.getByTestId('step-notes').textContent).toBe('Contact: No contact');
  });
});
