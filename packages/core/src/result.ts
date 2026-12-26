/**
 * KC-003. The result every pure function returns.
 *
 * Purity: types only.
 * Reads: nothing.
 */
import type { Failure } from './errors.ts';

/** Functions in core return this and never throw. Branch on `ok`, then on `code`. */
export type Result<T, F extends Failure = Failure> = { ok: true; value: T } | ({ ok: false } & F);
