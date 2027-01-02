/**
 * Whether the intake queue offers IMPORT (promote a case to records): its button, and the "I" key that runs the same
 * call. Off because it does not work from this screen yet: it only sends a promotion payload typed into Notes as JSON.
 * The handler and the route are kept as they are; set this to true to offer it again.
 */
export const INTAKE_IMPORT_OFFERED: boolean = false;
