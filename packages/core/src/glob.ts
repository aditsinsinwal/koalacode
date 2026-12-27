/**
 * KC-103. KC-112. Globs of leases and protected paths: what they match, and when two of them meet.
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

/** Whether some sequence fits both `a` and `b`. */
function meet<T>(a: Sequence<T>, b: Sequence<T>, itemsMeet: (x: T, y: T) => boolean): boolean {
  const itemFits = (x: T | typeof ANY | undefined, y: T | typeof ANY | undefined) =>
    x != null && y != null && itemsMeet(x, y);
  const [startA, startB] = [a.indexOf(ANY), b.indexOf(ANY)];
  if (startA === -1) return startB === -1 ? sameLength(a, b, itemFits) : fits(b, a, itemFits);
  if (startB === -1) return fits(a, b, itemFits);
  // With an ANY on both sides, each one can stand for the middle of the other. Only the items before
  // the first ANY and after the last one have to agree.
  for (let i = 0; i < Math.min(startA, startB); i++) if (!itemFits(a[i], b[i])) return false;
  const [endA, endB] = [a.length - a.lastIndexOf(ANY), b.length - b.lastIndexOf(ANY)];
  for (let i = 1; i < Math.min(endA, endB); i++) if (!itemFits(a.at(-i), b.at(-i))) return false;
  return true;
}

type ItemFits<T> = (x: T | typeof ANY | undefined, y: T | typeof ANY | undefined) => boolean;

function sameLength<T>(a: Sequence<T>, b: Sequence<T>, itemFits: ItemFits<T>): boolean {
  return a.length === b.length && a.every((x, i) => itemFits(x, b[i]));
}

/**
 * Whether `pattern` fits `fixed`, which has no ANY. Each ANY stands for as little as possible. When that
 * fails, only the last one has to stand for more.
 */
function fits<T>(pattern: Sequence<T>, fixed: Sequence<T>, itemFits: ItemFits<T>): boolean {
  let at = 0;
  let lastAny = -1;
  let resume = 0;
  for (let i = 0; i < fixed.length; ) {
    if (pattern[at] === ANY) {
      lastAny = at++;
      resume = i;
    } else if (itemFits(pattern[at], fixed[i])) {
      at++;
      i++;
    } else if (lastAny !== -1) {
      at = lastAny + 1;
      i = ++resume;
    } else {
      return false;
    }
  }
  return pattern.slice(at).every((x) => x === ANY);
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

/** KC-112. The paths that a protected glob matches, or that are a folder above one (D-112, 9). */
export function protectedPaths(paths: readonly RepoPath[], globs: readonly RepoGlob[]): RepoPath[] {
  return paths.filter((path) =>
    globs.some((glob) => globMatches(glob, path) || isAbove(path, glob)),
  );
}
