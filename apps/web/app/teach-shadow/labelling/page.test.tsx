/**
 * @jest-environment jsdom
 */

// The tablet hand-over screen (PUNCH-1 4b; 4b-Q1 A, 7431777214 on #2390).
// What this pins:
// - "Switch labeller" cannot skip the PIN: picking a name opens the pad, and
//   the only write is the PUT carrying that name's id and the four digits;
// - a refused PIN stays on this screen with the server's own words, and no
//   digit is left in the page;
// - a switch and an end each load a new document;
// - a device not in labelling mode gets the ordinary gate, not this screen.

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import {
  endLabellingMode,
  leaveLabelling,
  readLabellingMode,
  switchLabeller,
} from '@/components/labellingModeClient';

import LabellingPage from './page';

jest.mock('@/components/labellingModeClient', () => ({
  ...jest.requireActual('@/components/labellingModeClient'),
  readLabellingMode: jest.fn(),
  switchLabeller: jest.fn(),
  endLabellingMode: jest.fn(),
  leaveLabelling: jest.fn(),
}));

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { readonly children: ReactNode; readonly allowedRoles: string[] }) => (
    <div data-testid="role-standalone-view" data-roles={allowedRoles.join(',')}>{children}</div>
  ),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className }: { readonly children: ReactNode; readonly href: string; readonly className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

const mockRead = readLabellingMode as jest.MockedFunction<typeof readLabellingMode>;
const mockSwitch = switchLabeller as jest.MockedFunction<typeof switchLabeller>;
const mockEnd = endLabellingMode as jest.MockedFunction<typeof endLabellingMode>;
const mockLeave = leaveLabelling as jest.MockedFunction<typeof leaveLabelling>;

const PICKER = [
  { account_id: 'acct-1', display_name: 'Coach Sample' },
  { account_id: 'acct-2', display_name: 'Coach Other' },
];

function labellingFor(minutes: number, picker = PICKER, displayName: string | null = 'Coach Sample') {
  mockRead.mockResolvedValue({
    kind: 'labelling',
    state: { displayName, endsAtLocalMs: Date.now() + minutes * 60_000, picker },
  });
}

async function open() {
  await act(async () => {
    render(<LabellingPage />);
  });
}

function enterPin(digits: string) {
  for (const digit of digits) fireEvent.click(screen.getByRole('button', { name: digit }));
}

beforeEach(() => {
  mockRead.mockReset();
  mockSwitch.mockReset();
  mockEnd.mockReset();
  mockLeave.mockReset();
});

afterEach(cleanup);

test('shows who is labelling, the time left and every labeller by name', async () => {
  labellingFor(37);
  await open();
  expect(screen.getByText('Coach Sample', { selector: 'strong' })).toBeInTheDocument();
  expect(screen.getByText(/Ends in 37 minutes/)).toBeInTheDocument();
  const list = screen.getByRole('list', { name: 'Labellers' });
  expect(within(list).getAllByRole('button').map((button) => button.textContent)).toEqual([
    '☰ Coach Sample',
    '☰ Coach Other',
  ]);
  expect(screen.queryByTestId('role-standalone-view')).not.toBeInTheDocument();
});

test('picking a name opens the PIN pad; nothing is sent until the PIN is in', async () => {
  labellingFor(30);
  await open();
  fireEvent.click(screen.getByRole('button', { name: '☰ Coach Other' }));
  expect(screen.getByText("Enter Coach Other's labelling PIN.")).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Switch to Coach Other/ })).toBeDisabled();
  expect(mockSwitch).not.toHaveBeenCalled();
  expect(mockLeave).not.toHaveBeenCalled();
});

test('a matching PIN switches to that labeller and loads the annotation page anew', async () => {
  labellingFor(30);
  mockSwitch.mockResolvedValue({ ok: true, error: null, status: 200 });
  await open();
  fireEvent.click(screen.getByRole('button', { name: '☰ Coach Other' }));
  enterPin('4821');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Switch to Coach Other/ }));
  });
  expect(mockSwitch).toHaveBeenCalledTimes(1);
  expect(mockSwitch).toHaveBeenCalledWith('acct-2', '4821');
  expect(mockLeave).toHaveBeenCalledWith('/teach-shadow/annotation');
});

test('a refused PIN stays here, says why, and leaves no digit in the page', async () => {
  labellingFor(30);
  mockSwitch.mockResolvedValue({ ok: false, error: 'That name and PIN do not match', status: 403 });
  await open();
  fireEvent.click(screen.getByRole('button', { name: '☰ Coach Other' }));
  enterPin('1357');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Switch to Coach Other/ }));
  });
  expect(screen.getByRole('alert')).toHaveTextContent('That name and PIN do not match');
  expect(mockLeave).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toMatch(/1\s*3\s*5\s*7/);
  expect(screen.getByTestId('pin-dots')).toHaveTextContent('○○○○');
});

test('a slow-down (429) is shown in the server words too', async () => {
  labellingFor(30);
  mockSwitch.mockResolvedValue({ ok: false, error: 'Too many PIN attempts. Wait a moment and try again', status: 429 });
  await open();
  fireEvent.click(screen.getByRole('button', { name: '☰ Coach Other' }));
  enterPin('0000');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Switch to Coach Other/ }));
  });
  expect(screen.getByRole('alert')).toHaveTextContent('Too many PIN attempts');
});

test('"Choose someone else" goes back to the names without sending anything', async () => {
  labellingFor(30);
  await open();
  fireEvent.click(screen.getByRole('button', { name: '☰ Coach Other' }));
  enterPin('12');
  fireEvent.click(screen.getByRole('button', { name: /Choose someone else/ }));
  expect(screen.getByRole('list', { name: 'Labellers' })).toBeInTheDocument();
  expect(mockSwitch).not.toHaveBeenCalled();
});

test('End labelling ends the mode and loads /login', async () => {
  labellingFor(30);
  mockEnd.mockResolvedValue({ ok: true, error: null, status: 200 });
  await open();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /End labelling/ }));
  });
  expect(mockEnd).toHaveBeenCalledTimes(1);
  expect(mockLeave).toHaveBeenCalledWith('/login');
  expect(screen.getByText(/To use the full app, end labelling and sign in with your own account/)).toBeInTheDocument();
});

test('a failed end stays on screen and says so', async () => {
  labellingFor(30);
  mockEnd.mockResolvedValue({ ok: false, error: null, status: 500 });
  await open();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /End labelling/ }));
  });
  expect(mockLeave).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('Could not end labelling mode');
});

test('a switch or an end answered 401 (the mode is gone) leaves for /login instead of offering a retry', async () => {
  labellingFor(30);
  mockSwitch.mockResolvedValue({ ok: false, error: 'Unauthorized', status: 401 });
  await open();
  fireEvent.click(screen.getByRole('button', { name: '☰ Coach Other' }));
  enterPin('4821');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Switch to Coach Other/ }));
  });
  expect(mockLeave).toHaveBeenCalledWith('/login');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();

  cleanup();
  mockLeave.mockReset();
  labellingFor(30);
  mockEnd.mockResolvedValue({ ok: false, error: 'Unauthorized', status: 401 });
  await open();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /End labelling/ }));
  });
  expect(mockLeave).toHaveBeenCalledWith('/login');
});

test('"Forgot your PIN?" sends the labeller to their own sign-in, then Teach Shadow (4-Q1 A)', async () => {
  labellingFor(30);
  await open();
  const forgot = screen.getByText('Forgot your PIN?').closest('details');
  expect(forgot).not.toBeNull();
  // Every role's own sign-in, whatever it is (an emailed link, Microsoft, a board seat's Microsoft): no role is named.
  expect(forgot).toHaveTextContent(/Sign in with your own account, the way you usually do, on any device/);
  expect(forgot).toHaveTextContent(/set a new PIN on Teach Shadow/);
  expect(forgot?.querySelector('a, button, input')).toBeNull();
});

test('a mode started by someone with no PIN says nobody is chosen yet, offers the names, and no way to the bench', async () => {
  labellingFor(30, PICKER, null);
  await open();
  expect(screen.getByText('Nobody is chosen to label yet. Pick your name below and enter your PIN.')).toBeInTheDocument();
  expect(screen.queryByText(/Name not set/)).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Go to Clip Annotation/ })).not.toBeInTheDocument();
  expect(screen.getByRole('list', { name: 'Labellers' })).toBeInTheDocument();
});

test('with nobody holding a PIN, it says how to set one and draws no pad', async () => {
  labellingFor(30, []);
  await open();
  expect(screen.getByText(/Nobody in this gym has a labelling PIN yet/)).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: /PIN for/ })).not.toBeInTheDocument();
});

test('a device not in labelling mode gets the ordinary coach and admin gate, not the hand-over', async () => {
  mockRead.mockResolvedValue({ kind: 'not_labelling' });
  await open();
  const shell = screen.getByTestId('role-standalone-view');
  expect(shell).toHaveAttribute('data-roles', 'coach,admin');
  expect(screen.getByText(/This device is not in labelling mode/)).toBeInTheDocument();
  expect(screen.queryByRole('list', { name: 'Labellers' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /End labelling/ })).not.toBeInTheDocument();
});

test('every control is at least the tap floor', async () => {
  labellingFor(30);
  await open();
  for (const control of screen.getAllByRole('button')) {
    expect(control.className).toMatch(/min-h-\[var\(--tap\)\]/);
  }
  expect(screen.getByText('▶ Go to Clip Annotation').className).toMatch(/min-h-\[var\(--tap\)\]/);
});
