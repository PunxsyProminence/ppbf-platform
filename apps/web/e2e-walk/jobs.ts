/* The 37 jobs people do in this app, and five things that are not a job of one person (T1 to T5).
   The list is App Overwatch's, issue #3013, 2027-01-02. `first` marks the jobs inside the twelve that
   must all pass before the gym opens. */

export interface Job {
  readonly id: string;
  readonly title: string;
  readonly first?: true;
}

export const JOBS: readonly Job[] = [
  { id: 'AT1', title: 'First sign-in with a code, choose a PIN, sign in later', first: true },
  { id: 'AT2', title: 'Register for today\'s class and "I\'m here"', first: true },
  { id: 'AT3', title: 'Daily check-in', first: true },
  { id: 'AT4', title: 'Report pain; the coach gets it', first: true },
  { id: 'AT5', title: 'See the coach\'s work and log it done; record an attempt' },
  { id: 'AT6', title: 'Start and end a training session' },
  { id: 'AT7', title: 'Read the coach\'s note', first: true },
  { id: 'AT8', title: 'Set a goal; see progress and what was earned' },
  { id: 'MI1', title: 'First sign-in with a code from the gym', first: true },
  { id: 'MI2', title: 'Register and "I\'m here"; staff and the parent see it' },
  { id: 'MI3', title: 'Check-in and pain report; the coach sees it, the parent does not see private notes', first: true },
  { id: 'MI4', title: 'Be stopped by a hold or restriction and read why in plain words', first: true },
  { id: 'MI5', title: 'Sparring log within coach-set limits, and the after-sparring symptom ticks' },
  { id: 'MI6', title: 'Do the assigned drills' },
  { id: 'PA1', title: 'Accept the invite; sign in by emailed link or password', first: true },
  { id: 'PA2', title: 'See only my child: this week, attendance, progress', first: true },
  { id: 'PA3', title: 'Register my child and "is here"' },
  { id: 'PA4', title: 'Answer photo and video consent' },
  { id: 'PA5', title: 'See holds, safety standing and waivers' },
  { id: 'PA6', title: 'Write to the coach and read the answer' },
  { id: 'PA7', title: 'Do family tasks, report a barrier, get alerts' },
  { id: 'CO1', title: 'Sign in by link; read who needs me today', first: true },
  { id: 'CO2', title: 'Run today\'s class: start, mark attendance, finish', first: true },
  { id: 'CO3', title: 'See who is hurt, held or limited before they train', first: true },
  { id: 'CO4', title: 'Place or lift a hold, record an injury or restriction, set sparring limits' },
  { id: 'CO5', title: 'Assign a drill or card and verify what comes back' },
  { id: 'CO6', title: 'Message an athlete; answer a family' },
  { id: 'CO7', title: 'Plan: session plan, workout template, development plan' },
  { id: 'CO8', title: 'First week: upload certifications, get verified' },
  { id: 'AD1', title: 'Sign in with Microsoft', first: true },
  { id: 'AD2', title: 'Add coaches and staff by invite' },
  { id: 'AD3', title: 'Add athletes, give codes, reset a PIN, correct a record', first: true },
  { id: 'AD4', title: 'Link a parent to a child and invite them' },
  { id: 'AD5', title: 'Record waivers and consent; find who is missing' },
  { id: 'AD6', title: 'Put classes on the schedule with a coach; set each athlete\'s coach; cover a coach', first: true },
  { id: 'AD7', title: 'Work the safety queues and what members sent in' },
  { id: 'AD8', title: 'Post a notice; read attendance; see what setup is left' },
  { id: 'T1', title: 'The TV page shows today\'s class', first: true },
  { id: 'T2', title: 'SHADOW answers with its source; a pain or danger message reaches a coach', first: true },
  { id: 'T3', title: 'A dropped connection loses nothing: a class and a check-in', first: true },
  { id: 'T4', title: 'After a sign-out, the next person on the same screen sees nothing of the last one\'s goals' },
  { id: 'T5', title: 'Signed out in one tab, the other tab shows nothing of that person\'s goals' },
];

/** The 37 are the jobs of a person; T1 to T5 are reported beside them. */
export const IS_ONE_OF_THE_37 = (id: string) => !id.startsWith('T');

/** What a job can say about itself besides passing or failing: walk.ts writes these, reporter.ts reads them. */
export const CANNOT = 'cannot-test-here';
export const NOTE = 'note';
export const SHOT = 'shot';
