/**
 * KC-101. How the checks in core refuse a value and name the field at fault. Not exported.
 *
 * Purity: pure.
 * Reads: only its arguments.
 */
import type { Failure, InputProblem } from './errors.ts';
import type { Result } from './result.ts';

export type Checked<T> = Result<T, Failure<'invalidInput'>>;

/** `''` is the value as a whole. `null` is a place that can't be named, because a key is not safe. */
export type Path = string | null;

export function refuse(path: Path, problem: InputProblem): { ok: false } & Failure<'invalidInput'> {
  return { ok: false, code: 'invalidInput', params: { field: path === '' ? null : path, problem } };
}

export function fieldIn(path: Path, name: string): Path {
  if (path === null || !/^[\w-]{1,64}$/.test(name)) return null;
  return path === '' ? name : `${path}.${name}`;
}

export function entryIn(path: Path, index: number): Path {
  return path === null ? null : `${path}[${index}]`;
}

/** Runs a check on input whose getters or proxy traps may throw. */
export function guarded<R>(check: () => R): R | ReturnType<typeof refuse> {
  try {
    return check();
  } catch {
    return refuse(null, 'wrong-type');
  }
}
