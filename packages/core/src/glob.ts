/**
 * KC-103. Lease globs: what they match, and when two of them meet.
 *
 * Purity: pure.
 * Reads: only its arguments, which must be valid `RepoGlob` and `RepoPath` values.
 *
 * `**` stands for any number of whole parts, also none. `*` stands for any characters within one part,
 * also none. Everything else is literal. Case and Unicode form never matter (D-104).
 */
import type { RepoGlob, RepoPath } from './ids.ts';

/** Takes the place of `**` in a list of parts, and of `*` in a list of characters. */
const ANY = null;
type Sequence<T> = readonly (T | typeof ANY)[];
type Part = Sequence<string>;

/**
 * One spelling for every case and Unicode form of a text. Lower case comes first, because `ẞ` is upper
 * case already and only its lower case `ß` becomes `SS`.
 */
function fold(text: string): string {
  return text.normalize('NFD').toLowerCase().toUpperCase().normalize('NFC');
}

function globParts(glob: RepoGlob): Sequence<Part> {
  return globKey(glob)
    .split('/')
    .map((part) => (part === '**' ? ANY : Array.from(part, (char) => (char === '*' ? ANY : char))));
}

/** A `*` in a path is a character like any other. */
function pathParts(path: RepoPath): Sequence<Part> {
  return fold(path)
    .split('/')
    .map((part) => Array.from(part));
}

/**
 * Whether some sequence fits both `a` and `b`. Dynamic programming over their beginnings, so the time
 * is at most the product of the two lengths.
 */
function meet<T>(a: Sequence<T>, b: Sequence<T>, itemsMeet: (x: T, y: T) => boolean): boolean {
  // fits[j]: the part of `a` read so far and the first `j` items of `b` have a sequence in common.
  let fits = [true];
  for (const [j, y] of b.entries()) fits.push(y === ANY && fits[j] === true);
  for (const x of a) {
    const next = [x === ANY && fits[0] === true];
    for (const [j, y] of b.entries()) {
      // An ANY on either side stands for nothing, or for one more item of the other side.
      const fit =
        x === ANY || y === ANY
          ? fits[j + 1] === true || next[j] === true
          : fits[j] === true && itemsMeet(x, y);
      next.push(fit);
    }
    fits = next;
  }
  return fits[b.length] === true;
}

const sameChar = (x: string, y: string): boolean => x === y;
const partsMeet = (x: Part, y: Part): boolean => meet(x, y, sameChar);

/** Composes Unicode and writes each run of `**` once. Keeps the case. */
export function normaliseGlob(glob: RepoGlob): RepoGlob {
  const parts = glob.normalize('NFC').split('/');
  return parts.filter((part, i) => part !== '**' || parts[i - 1] !== '**').join('/');
}

/** Equal exactly when two globs are the same but for case, Unicode form and runs of `**`. */
export function globKey(glob: RepoGlob): string {
  return fold(normaliseGlob(glob));
}

export function globMatches(glob: RepoGlob, path: RepoPath): boolean {
  return meet(globParts(glob), pathParts(path), partsMeet);
}

/** Whether some path matches both. */
export function globsOverlap(a: RepoGlob, b: RepoGlob): boolean {
  return meet(globParts(a), globParts(b), partsMeet);
}

/**
 * Whether the path is a folder above everything the glob matches, as far as its leading parts without
 * a `*` tell.
 */
export function isAbove(path: RepoPath, glob: RepoGlob): boolean {
  const above = fold(path).split('/');
  const parts = globKey(glob).split('/');
  return (
    above.length < parts.length &&
    above.every((part, i) => part === parts[i] && !part.includes('*'))
  );
}
