/**
 * KC-003. Plain values used across the contract.
 *
 * Purity: types only.
 * Reads: nothing.
 */

/** An opaque id: 1 to 64 characters from `A-Z a-z 0-9 _ -`. Never parse one. */
export type Id = string;

/** UTC, ISO 8601, with milliseconds and a `Z`: `2027-03-04T13:30:00.000Z`. */
export type Timestamp = string;

/** Relative to the repository root, with `/` separators. Never absolute, never containing `..`. */
export type RepoPath = string;

/** A repository path that may use `*` (within one folder) and `**` (across folders). */
export type RepoGlob = string;

/** `hmac-sha256:` and 64 hex digits, keyed with the member's `hashSalt`. Never a plain hash of the text. */
export type SaltedHash = string;

/** The explicit value for something nobody told us. */
export type Unknown = 'unknown';
