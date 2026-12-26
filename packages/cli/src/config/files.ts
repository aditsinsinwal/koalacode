/**
 * KC-211. The user's koalacode config directory, which must never be inside a repository.
 *
 * Purity: I/O. Creates, reads and removes files under `<config>/koalacode` only.
 * Reads: koalacode's own files. In parent directories it only checks whether `.git`, or `HEAD` and
 * `objects`, exist.
 */
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';

export interface ConfigDirs {
  base: string;
  rooms: string;
  tokens: string;
}

type Located =
  { ok: true; value: ConfigDirs } | { ok: false; code: 'configDirUnusable' | 'configInRepository' };

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** The real path of a directory that may not exist yet. Throws on a dangling link or a file. */
function resolveDirectory(path: string): string {
  let existing = path;
  const rest: string[] = [];
  while (!stat(existing)) {
    rest.unshift(basename(existing));
    existing = dirname(existing);
  }
  const real = realpathSync(existing);
  if (!lstatSync(real).isDirectory()) throw new Error('not a directory');
  return join(real, ...rest);
}

function inRepository(path: string): boolean {
  for (let dir = path; ; dir = dirname(dir)) {
    const bare = stat(join(dir, 'HEAD'))?.isFile() && stat(join(dir, 'objects'))?.isDirectory();
    if (bare || stat(join(dir, '.git'))) return true;
    if (dirname(dir) === dir) return false;
  }
}

/** `$XDG_CONFIG_HOME/koalacode`, or `~/.config/koalacode`. Creates nothing. */
export function locateConfig(env: NodeJS.ProcessEnv): Located {
  const xdg = env['XDG_CONFIG_HOME'];
  const home = env['HOME'];
  // The XDG specification says to ignore a relative value.
  const parent =
    xdg && isAbsolute(xdg) ? xdg : home && isAbsolute(home) ? join(home, '.config') : undefined;
  if (parent === undefined) return { ok: false, code: 'configDirUnusable' };
  const base = join(parent, 'koalacode');
  const dirs = { base, rooms: join(base, 'rooms'), tokens: join(base, 'tokens') };
  try {
    for (const dir of Object.values(dirs)) {
      if (inRepository(resolveDirectory(dir))) return { ok: false, code: 'configInRepository' };
    }
  } catch {
    return { ok: false, code: 'configDirUnusable' };
  }
  return { ok: true, value: dirs };
}

/** Writes a whole file that only this user can read, replacing whatever was there. */
export function writePrivateFile(dirs: ConfigDirs, path: string, text: string): void {
  for (const dir of [dirs.base, dirname(path)]) {
    mkdirSync(dir, { recursive: true, mode: DIR_MODE });
    chmodSync(dir, DIR_MODE);
  }
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = openSync(temporary, 'wx', FILE_MODE);
  try {
    // The umask can only remove bits at creation, so set the mode exactly.
    fchmodSync(file, FILE_MODE);
    writeFileSync(file, text);
  } finally {
    closeSync(file);
  }
  renameSync(temporary, path);
}

export type ReadFile =
  | { state: 'missing' }
  /** A link, a directory, or readable by others. */
  | { state: 'unsafe' }
  | { state: 'read'; text: string };

export function readPrivateFile(path: string): ReadFile {
  const found = stat(path);
  if (!found) return { state: 'missing' };
  if (!found.isFile() || (found.mode & 0o077) !== 0) return { state: 'unsafe' };
  return { state: 'read', text: readFileSync(path, 'utf8') };
}

export function removeFile(path: string): void {
  rmSync(path, { force: true });
}
