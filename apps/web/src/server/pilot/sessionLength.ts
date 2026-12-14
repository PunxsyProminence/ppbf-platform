// The longest private session an approval may book (SCHED-1 22B-F1): a sanity
// bound on a typed length, not a policy on how long coaching runs. An edit of
// a private session is held to the same (CLASSEDIT-1 PR d, item 3). Its own
// module so the route's tests, which mock the database module, still read it.
export const SESSION_MAX_MINUTES = 480;
