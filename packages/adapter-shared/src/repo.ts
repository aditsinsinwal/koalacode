/**
 * KC-220. Finds the repository around a folder and places paths in it.
 *
 * Purity: I/O. Reads the file system and changes nothing.
 * Reads: links and folder names along a path, and the repository's `.git` entry and `HEAD`.
 */
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  type Stats,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import type { Place } from './classify.ts';

/** The name as the disk has it. A case-insensitive disk also answers to other spellings. */
function diskName(folder: string, name: string, stat: Stats): string {
  const names = readdirSync(folder);
  if (names.includes(name)) return name;
  const fold = (text: string) => text.normalize().toLowerCase();
  const same = (other: string) => {
    const found = lstatSync(join(folder, other));
    return found.ino === stat.ino && found.dev === stat.dev;
  };
  return names.find((other) => fold(other) === fold(name)) ?? names.find(same) ?? name;
}

/**
 * Walks an absolute path the way the system does: `..` applies after links are followed.
 * Parts that do not exist yet are kept as written.
 */
export function real(path: string, followLast: boolean, depth = 0): string {
  const { root } = parse(path);
  const parts = path.slice(root.length).split(sep === '/' ? '/' : /[\\/]/);
  let at = root;
  for (const [index, part] of parts.entries()) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      at = dirname(at);
      continue;
    }
    const next = join(at, part);
    const stat = lstatSync(next, { throwIfNoEntry: false });
    const last = index === parts.length - 1;
    if (!stat || (last && !followLast)) {
      at = stat ? join(at, diskName(at, part, stat)) : next;
      continue;
    }
    try {
      // The native call also gives the name's real case on a case-insensitive disk.
      at = realpathSync.native(next);
    } catch (error) {
      if (!stat.isSymbolicLink() || depth > 16) throw error;
      // A link to nothing: a write through it creates its target.
      const target = readlinkSync(next);
      at = real(isAbsolute(target) ? target : `${at}${sep}${target}`, true, depth + 1);
    }
  }
  return at;
}

/** The nearest folder at or above `cwd` with a `.git` entry, or `cwd` when there is none. */
export function findRoot(cwd: string): string {
  const start = real(resolve(cwd), true);
  for (let at = start; ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return at;
    if (dirname(at) === at) return start;
  }
}

export function placer(root: string, cwd: string): Place {
  return (path, followLast) => {
    const full = isAbsolute(path) ? path : `${resolve(cwd)}${sep}${path}`;
    const inside = relative(root, real(full, followLast));
    if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return null;
    return inside.split(sep).join('/');
  };
}

/** The worktree's folder name and branch, when they can be had without starting git. */
export function describe(root: string): { worktree: string | null; branch: string | null } {
  let branch: string | null = null;
  try {
    let gitDir = join(root, '.git');
    if (lstatSync(gitDir).isFile()) {
      gitDir = resolve(
        root,
        readFileSync(gitDir, 'utf8')
          .replace(/^gitdir: /, '')
          .trim(),
      );
    }
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8');
    branch = /^ref: refs\/heads\/(.+)$/m.exec(head)?.[1]?.trim() ?? null;
  } catch {
    // Not a repository, or one we cannot read: the branch stays unknown.
  }
  return { worktree: basename(root) || null, branch };
}
