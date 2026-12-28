/**
 * KC-220. Which room a hook call belongs to.
 *
 * Purity: I/O. Reads the file system and calls the lookup it is given. Changes nothing.
 * Reads: the payload text, which folders exist along a path, and `.git` entries above them.
 *
 * The working folder follows `cd`, so it alone cannot say which room a call is for: an agent that
 * has moved out of the repository would otherwise go unchecked (KC-220 B1).
 */
import { lstatSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { toolPath } from './classify.ts';
import { findRoot, real } from './repo.ts';

/** What a lookup says about one repository. `notConnected` means it has no room. */
export type Lookup = { ok: true; value: unknown } | { ok: false; code: string };

/**
 * The nearest folder at or above `path` that exists, so a lookup can run in it. `findRoom` follows
 * the links in `path` first, so a link to a folder or file counts where it points (KC-220 B1).
 */
function existingFolder(path: string): string {
  for (let at = path; ; at = dirname(at)) {
    if (lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) return at;
    if (dirname(at) === at) return at;
  }
}

type ToolPaths = (name: string, input: Record<string, unknown>, remote: boolean) => string[];

function payloadOf(text: string, pathsFor: ToolPaths): { cwd?: string; paths?: string[] } {
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
    const { cwd, tool_name: toolName, tool_input: input } = raw as Record<string, unknown>;
    if (typeof cwd !== 'string' || cwd === '') return {};
    const isInput = typeof input === 'object' && input !== null && !Array.isArray(input);
    const paths =
      typeof toolName === 'string' && isInput
        ? pathsFor(
            toolName,
            input as Record<string, unknown>,
            (raw as Record<string, unknown>)['tool_target_is_remote'] === true,
          )
        : [];
    return { cwd, paths: paths.map((path) => resolve(cwd, path)) };
  } catch {
    // The caller decides what a bad payload means.
    return {};
  }
}

/**
 * The room for one hook call, as the repository root to work from and what `lookup` said for it.
 *
 * Folders are tried in this order, and the first whose repository has a room wins:
 * 1. for a file tool, the folder of the file's own path, so a file is checked by its own room;
 * 2. the working folder from the payload;
 * 3. `projectDir`, the folder the session started in.
 * A lookup that fails for any reason other than `notConnected` also wins, so a room that cannot be
 * read is never skipped. When the payload cannot be read, only `projectDir` is tried, or `fallback`
 * when there is none. With no room anywhere, the answer is `notConnected` for the first folder.
 */
export async function findRoom<T extends Lookup>(
  text: string,
  projectDir: string | undefined,
  fallback: string,
  lookup: (root: string) => Promise<T>,
  pathsFor: ToolPaths = (name, input) => {
    const path = toolPath(name, input);
    return path === undefined ? [] : [path];
  },
  inspectTargets?: (roots: string[]) => void,
): Promise<{ root: string; connection: T }> {
  const { cwd, paths = [] } = payloadOf(text, pathsFor);
  const start = projectDir !== undefined && isAbsolute(projectDir) ? projectDir : undefined;
  const folders =
    cwd === undefined
      ? [start ?? fallback]
      : [...paths, cwd, start].filter((at) => at !== undefined);
  const resolved = folders.map((at) => findRoot(existingFolder(real(resolve(at), true))));
  inspectTargets?.(resolved.slice(0, paths.length));
  const roots = new Set(resolved);
  let first: { root: string; connection: T } | undefined;
  for (const root of roots) {
    const connection = await lookup(root);
    if (connection.ok || connection.code !== 'notConnected') return { root, connection };
    first ??= { root, connection };
  }
  if (first === undefined) throw new Error('no folder');
  return first;
}
