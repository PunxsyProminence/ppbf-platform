/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, render, screen } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

import { LOOK_FOR_EVERYBODY, type LookRoom, type RoomLook, useRoomLook } from './roomLook';
import RoomSwitch from './RoomSwitch';

/** Any room that is not on yet, so that turning one on changes one line here: the list below. */
const off = (Object.entries(LOOK_FOR_EVERYBODY) as [LookRoom, RoomLook][]).filter(([, look]) => look === 'old').map(([one]) => one).at(-1);
let room: LookRoom = 'drills';
function Room() {
  return <p>{useRoomLook(room)}</p>;
}
/** The page as it loads at an address, or as it is reloaded where the last one left off. */
function load(address = window.location.pathname + window.location.search) {
  window.history.replaceState(null, '', address);
  document.body.innerHTML = '';
  render(<Room />);
  act(() => { jest.runAllTimers(); });
  return screen.getByRole('paragraph').textContent;
}
const address = () => window.location.pathname + window.location.search;

beforeEach(() => {
  room = 'drills';
  jest.useFakeTimers();
  window.localStorage.clear();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

it('shows everybody the new look in each finished room, and the old one everywhere else', () => {
  expect(Object.entries(LOOK_FOR_EVERYBODY).filter(([, look]) => look === 'new').map(([on]) => on)).toEqual(['house', 'drills', 'coachHome', 'classTimer', 'athleteCorner', 'checkIn', 'familyHome', 'frontWindow', 'signIn', 'frontDesk', 'safetyDesk', 'schedule', 'gearStore', 'donate', 'myCard', 'wallNames', 'officeHome', 'myFilm', 'bookshelf', 'coachPlans', 'athleteBook', 'goodWork', 'coachCards', 'backOffice', 'boardRoom', 'gymSetup', 'gearDesk', 'filmRoom', 'filmIt', 'athleteFiles', 'attendanceBook', 'noticeBoard', 'myProfile', 'helpDesk', 'myWorkspace', 'lockers', 'headGame', 'visualization', 'firstTimeIn', 'coachGroups', 'onePercent', 'stoppedComing', 'testDay', 'attemptLog', 'keyBoard', 'doorRegister', 'suggestionBox', 'sayings', 'floorHours', 'helpers', 'coachCover', 'operations', 'awayDays', 'assessments', 'sessionScripts', 'filmLibrary', 'familyFilm', 'passbookGaps', 'gettingHere', 'houseRules', 'myBlocks', 'childsPath', 'allGyms', 'platformDesk', 'grants', 'boardSeats', 'myPapers', 'myPath', 'coachGrowth', 'chalkTalk', 'gearPegs', 'figures', 'transferCheck', 'paperwork', 'contentImport', 'evidence', 'redString', 'retroLab', 'cornerNotes', 'coachPath', 'trainingPlan', 'programPhases', 'callers', 'adultPath', 'boilerRoom', 'simulator', 'auditTrail', 'researchDesk', 'cornerWork', 'portraits', 'learningRules', 'calibrationDesk', 'decisionLoop', 'teachShadow', 'teachCut', 'labellingTablet', 'labelAgreement', 'trainingExport', 'ringCorner', 'wireDesk', 'printRoom', 'chalkBoards', 'stampCounter', 'boardTotals', 'waitingBell', 'shadowReviews', 'shadowDesk']);
  expect(load('/coach/drills')).toBe('new');
});

(off ? describe : describe.skip)('a room that is not on yet', () => {
  beforeEach(() => { room = off as LookRoom; });

  it('is the old page to a device that never chose', () => {
    expect(load('/coach')).toBe('old');
  });

  it('is not shown to a device that only chose the new look', () => {
    expect(load('/coach/class?look=new')).toBe('old');
    expect(load()).toBe('old');
  });

  it('is shown to a device that asked to try it, and stays, until it goes back to what everybody sees', () => {
    expect(load('/coach/class?look=try')).toBe('new');
    expect(address()).toBe('/coach/class');
    expect(load()).toBe('new');
    room = 'drills';
    expect(load('/coach/drills')).toBe('new');
    room = off as LookRoom;
    expect(load('/coach/class?look=new')).toBe('old');
    expect(load('/coach/class')).toBe('old');
  });

  it('is the old page from the server, and in the old look', () => {
    window.localStorage.setItem('ppbf.look', 'try');
    expect(renderToString(<Room />)).toBe('<p>old</p>');
    expect(load('/coach/class?look=old')).toBe('old');
  });

  it('is picked for a page the server renders, too', () => {
    const page = () => <RoomSwitch room={off as LookRoom} old={<p>the old page</p>} rebuilt={<p>the rebuilt one</p>} />;
    expect(renderToString(page())).toBe('<p>the old page</p>');
    const { unmount } = render(page());
    expect(screen.getByRole('paragraph')).toHaveTextContent('the old page');
    unmount();
    window.localStorage.setItem('ppbf.look', 'try');
    render(page());
    expect(screen.getByRole('paragraph')).toHaveTextContent('the rebuilt one');
  });
});

it('goes back when asked, and stays back through a reload', () => {
  expect(load('/coach/drills?look=old')).toBe('old');
  expect(load()).toBe('old');
  expect(load('/coach/drills')).toBe('old');
});

it('comes round again on a device that went back, and stays', () => {
  load('/coach/drills?look=old');
  expect(load('/coach/drills?look=new')).toBe('new');
  expect(load('/coach/drills')).toBe('new');
});

it('takes only the look out of the address, so a copied link switches nobody else', () => {
  load('/coach/drills?drill_id=d-7&look=new#card');
  expect(address()).toBe('/coach/drills?drill_id=d-7');
  expect(window.location.hash).toBe('#card');
});

it('leaves the address alone until Next has taken over the history, or Back would go dead', () => {
  window.history.replaceState(null, '', '/coach/drills?look=new');
  const write = jest.spyOn(window.history, 'replaceState');
  render(<Room />);
  expect(write).not.toHaveBeenCalled();
  act(() => { jest.runAllTimers(); });
  expect(write).toHaveBeenCalledTimes(1);
});

it('ignores a look it does not have, in the address and in storage', () => {
  window.localStorage.setItem('ppbf.look', 'shiny');
  expect(load('/coach/drills?look=../../etc')).toBe('new');
});

it('works from the address alone when the device blocks storage, a reload included', () => {
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  expect(load('/coach/drills?look=old')).toBe('old');
  expect(load()).toBe('old');
  expect(load('/coach/drills?look=new')).toBe('new');
});

it('never changes a page that is open, whatever another tab chooses', () => {
  window.history.replaceState(null, '', '/coach/drills');
  const page = render(<Room />);
  act(() => {
    window.localStorage.setItem('ppbf.look', 'old');
    window.dispatchEvent(new StorageEvent('storage', { key: 'ppbf.look' }));
  });
  page.rerender(<Room />);
  expect(screen.getByRole('paragraph')).toHaveTextContent('new');
});

it('takes the server\'s page over without a mismatch, then wears its own look', async () => {
  const complaints = jest.spyOn(console, 'error').mockImplementation(() => {});
  window.history.replaceState(null, '', '/coach/drills?look=old');
  const box = document.createElement('div');
  document.body.append(box);
  box.innerHTML = '<p>new</p>';
  const mismatch = jest.fn();
  const root = await act(async () => hydrateRoot(box, <Room />, { onRecoverableError: mismatch }));
  expect(box).toHaveTextContent('old');
  expect(mismatch).not.toHaveBeenCalled();
  expect(complaints).not.toHaveBeenCalled();
  act(() => root.unmount());
  // What the server sends, whatever it is asked.
  expect(renderToString(<Room />)).toBe('<p>new</p>');
});
