import { createHash } from 'node:crypto';

/*
 * The row's key for a page's id. Not the page's id itself: a hash of the gym
 * and the id, in the form of a UUID. Two sends of one recording meet on one
 * key; a send from another gym can never reach the row; and an id seen in a
 * listing cannot be sent back to land on it, since the page's id behind it is
 * stored nowhere. The account is left out on purpose: a file held on a page
 * whose account changed, sent again, meets the row and is refused, not stored
 * twice.
 */
export function rowIdFor(organizationId: string, pageId: string): string {
  const hex = createHash('sha256').update(`video-upload-id\0${organizationId}\0${pageId}`).digest('hex');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
