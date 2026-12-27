/**
 * The looks and where a device keeps its choice. NOT a client module: the root
 * layout builds a script out of these on the server (houseLookScript.ts), and
 * anything a server file imports from a 'use client' module arrives there as
 * undefined.
 */
export type RoomLook = 'old' | 'new';

/**
 * What has a new look, and the look each wears for somebody who never asked:
 * `house` is every page's walls, paper and lettering, the rest are rooms rebuilt
 * on top of that. A device asks once, for all of them.
 */
export const LOOK_FOR_EVERYBODY = { house: 'old', drills: 'old' } as const satisfies Record<string, RoomLook>;
export type LookRoom = keyof typeof LOOK_FOR_EVERYBODY;

export const LOOK_KEY = 'ppbf.look';
export const isLook = (value: unknown): value is RoomLook => value === 'old' || value === 'new';
