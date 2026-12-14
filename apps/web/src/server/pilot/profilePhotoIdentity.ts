import { createHash } from 'node:crypto';

/**
 * WHICH BYTES A PORTRAIT RECORD NAMES (lane FIX-PRIV item 2).
 *
 * A portrait's blob path is account-stable, and the upload overwrites it
 * BEFORE the row moves to the new photograph (profile/photo/route.ts: the blob
 * write, then setPhoto). Between the two -- and for good if the row write
 * fails -- the row still describes the old photograph while the container
 * holds new bytes nobody has reviewed: a look would attest the old upload
 * time over bytes nobody saw, and a released row would serve them.
 *
 * The upload already records the SHA-256 of the bytes it stores
 * (photo_sha256). Comparing served bytes against it is what ties a look, a
 * release and a released read to the bytes rather than to the upload time.
 * Pure and synchronous, so route tests that mock the blob store still run
 * the real comparison.
 */
export function photoSha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** True only when these bytes are the ones the row records. */
export function photoBytesMatchRecord(bytes: Uint8Array, recordedSha256: string): boolean {
  return photoSha256Hex(bytes) === recordedSha256.toLowerCase();
}
