/**
 * @jest-environment jsdom
 */

// "Start labelling mode" on Teach Shadow (PUNCH-1 4b; 4b-Q1 A condition 2:
// "the start button shown to anyone but coaches and organization admins").

import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import StartLabellingModePanel from './StartLabellingModePanel';
import { leaveLabelling, startLabellingMode } from './labellingModeClient';
import { usePilotSession } from './usePilotSession';

jest.mock('./usePilotSession', () => ({
  ...jest.requireActual('./usePilotSession'),
  usePilotSession: jest.fn(),
}));

jest.mock('./labellingModeClient', () => ({
  ...jest.requireActual('./labellingModeClient'),
  startLabellingMode: jest.fn(),
  leaveLabelling: jest.fn(),
}));

const mockSession = usePilotSession as jest.Mock;
const mockStart = startLabellingMode as jest.MockedFunction<typeof startLabellingMode>;
const mockLeave = leaveLabelling as jest.MockedFunction<typeof leaveLabelling>;

function sessionAs(role: string | null, loading = false) {
  mockSession.mockReturnValue({
    role,
    loading,
    organizationId: 'org-1',
    authProvider: 'ppbf_local',
    accountId: 'acct-1',
    mustChangePin: false,
  });
}

beforeEach(() => {
  mockSession.mockReset();
  mockStart.mockReset();
  mockLeave.mockReset();
});

afterEach(cleanup);

test.each(['coach', 'organization_admin', 'admin'])('drawn for %s', (role) => {
  sessionAs(role);
  render(<StartLabellingModePanel />);
  expect(screen.getByRole('button', { name: /Start labelling mode/ })).toBeInTheDocument();
});

test.each(['athlete', 'parent', 'board', 'volunteer', 'staff', 'platform_owner', null])(
  'drawn for nobody else: %s',
  (role) => {
    sessionAs(role);
    const view = render(<StartLabellingModePanel />);
    expect(view.container).toBeEmptyDOMElement();
  },
);

test('nothing is drawn while the session is still loading', () => {
  sessionAs('coach', true);
  const view = render(<StartLabellingModePanel />);
  expect(view.container).toBeEmptyDOMElement();
});

test('starting loads the hand-over screen as a new document', async () => {
  sessionAs('coach');
  mockStart.mockResolvedValue({ ok: true, error: null, status: 200 });
  render(<StartLabellingModePanel />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Start labelling mode/ }));
  });
  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(mockLeave).toHaveBeenCalledWith('/teach-shadow/labelling');
});

test('a refused start stays here and shows the server words', async () => {
  sessionAs('coach');
  mockStart.mockResolvedValue({ ok: false, error: 'Forbidden', status: 403 });
  render(<StartLabellingModePanel />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Start labelling mode/ }));
  });
  expect(mockLeave).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('Forbidden');
  expect(screen.getByRole('button', { name: /Start labelling mode/ })).toBeEnabled();
});
