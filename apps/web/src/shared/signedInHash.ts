/**
 * The Microsoft door signs a person in by a server redirect, so no page code
 * runs at the moment of sign-in. The callback puts this on the address it sends
 * the browser to, and the session bar turns it into a session boundary, as the
 * other sign-ins record one. It says nothing about who.
 */
export const SIGNED_IN_HASH = '#signed-in';
