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

/** Takes the place of `**` in a list of parts. */
const ANY = null;
/** The texts around each `*` of one part. A part without a `*` is a single text. */
type Part = readonly string[];
/** A glob or path, read once so that it can be compared many times. */
export type Parts = readonly (Part | typeof ANY)[];

/**
 * One spelling for every case and Unicode form of a text. Lower case comes first, because `ẞ` is upper
 * case already and only its lower case `ß` becomes `SS`.
 */
function fold(text: string): string {
  return text.normalize('NFD').toLowerCase().toUpperCase().normalize('NFC');
}

export function readGlob(glob: RepoGlob): Parts {
  return globKey(glob)
    .split('/')
    .map((part) => (part === '**' ? ANY : part.split('*')));
}

/** A `*` in a path is a character like any other. */
export function readPath(path: RepoPath): Parts {
  return fold(path)
    .split('/')
    .map((part) => [part]);
}

/** Whether some path fits both `a` and `b`. */
export function partsMeet(a: Parts, b: Parts): boolean {
  const [startA, startB] = [a.indexOf(ANY), b.indexOf(ANY)];
  if (startA === -1) return startB === -1 ? sameLength(a, b) : fits(b, a);
  if (startB === -1) return fits(a, b);
  // With an ANY on both sides, each one can stand for the middle of the other. Only the parts before
  // the first ANY and after the last one have to agree.
  for (let i = 0; i < Math.min(startA, startB); i++) if (!partMeets(a[i], b[i])) return false;
  const [endA, endB] = [a.length - a.lastIndexOf(ANY), b.length - b.lastIndexOf(ANY)];
  for (let i = 1; i < Math.min(endA, endB); i++) if (!partMeets(a.at(-i), b.at(-i))) return false;
  return true;
}

function sameLength(a: Parts, b: Parts): boolean {
  return a.length === b.length && a.every((part, i) => partMeets(part, b[i]));
}

/**
 * Whether `pattern` fits `fixed`, which has no ANY. Each ANY stands for as little as possible. When that
 * fails, only the last one has to stand for more.
 */
function fits(pattern: Parts, fixed: Parts): boolean {
  let at = 0;
  let lastAny = -1;
  let resume = 0;
  for (let i = 0; i < fixed.length; ) {
    if (pattern[at] === ANY) {
      lastAny = at++;
      resume = i;
    } else if (partMeets(pattern[at], fixed[i])) {
      at++;
      i++;
    } else if (lastAny !== -1) {
      at = lastAny + 1;
      i = ++resume;
    } else {
      return false;
    }
  }
  return pattern.slice(at).every((part) => part === ANY);
}

/** Whether some text fits both parts. Whole texts are compared, because a loop over characters is slow. */
function partMeets(a: Part | null | undefined, b: Part | null | undefined): boolean {
  if (a == null || b == null) return false;
  const [startA = '', startB = ''] = [a[0], b[0]];
  if (a.length === 1) return b.length === 1 ? startA === startB : textFits(b, startA);
  if (b.length === 1) return textFits(a, startB);
  // With a `*` on both sides, only the ends have to agree, as in `partsMeet`.
  const [endA = '', endB = ''] = [a.at(-1), b.at(-1)];
  return (
    (startA.startsWith(startB) || startB.startsWith(startA)) &&
    (endA.endsWith(endB) || endB.endsWith(endA))
  );
}

/** Whether a part with a `*` fits a text. Each text between two `*` is taken where it first occurs. */
function textFits(part: Part, text: string): boolean {
  const [start = '', end = ''] = [part[0], part.at(-1)];
  if (!text.startsWith(start) || !text.endsWith(end)) return false;
  let at = start.length;
  for (let i = 1; i < part.length - 1; i++) {
    const middle = part[i] ?? '';
    const found = text.indexOf(middle, at);
    if (found === -1) return false;
    at = found + middle.length;
  }
  return at <= text.length - end.length;
}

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
  return partsMeet(readGlob(glob), readPath(path));
}

/** Whether some path matches both. */
export function globsOverlap(a: RepoGlob, b: RepoGlob): boolean {
  return partsMeet(readGlob(a), readGlob(b));
}

/**
 * Whether the path is a folder above everything the glob matches, as far as its leading parts without
 * a `*` tell.
 */
export function isAbove(path: RepoPath, glob: RepoGlob): boolean {
  return partsAbove(readPath(path), readGlob(glob));
}

/** `isAbove` for a path and a glob that are already read. */
export function partsAbove(path: Parts, glob: Parts): boolean {
  return (
    path.length < glob.length &&
    path.every((part, i) => glob[i]?.length === 1 && partMeets(part, glob[i]))
  );
}

/** KC-112. The paths that a protected glob matches, or that are a folder above one (D-112, 9). */
export function protectedPaths(paths: readonly RepoPath[], globs: readonly RepoGlob[]): RepoPath[] {
  const read = globs.map(readGlob);
  return paths.filter((path) => {
    const parts = readPath(path);
    return read.some((glob) => partsMeet(glob, parts) || partsAbove(parts, glob));
  });
}
