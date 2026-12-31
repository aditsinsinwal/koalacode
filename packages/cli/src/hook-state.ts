/**
 * Issue #115. I/O. Reads Git worktree paths and Koala hook directory names.
 * Removes only the selected repository's hook state after confirmation.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, realpathSync, rmdirSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { findGit, listWorktrees } from './worktree.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('Unsafe hook directory');
  return stat !== undefined;
}

function children(path: string) {
  return directory(path)
    ? readdirSync(path).filter((name) => /^[a-f0-9]{64}$/.test(name) && directory(join(path, name)))
    : [];
}

export function hookState(cwd: string, env: NodeJS.ProcessEnv, account: string, remove: boolean) {
  const home = env['HOME'];
  const git = findGit(env);
  const trees = git && listWorktrees(git, cwd);
  if (!home || !isAbsolute(home) || !git || !trees) throw new Error('Missing home or worktrees');
  const config = env['CLAUDE_CONFIG_DIR'] || join(home, '.claude');
  if (!isAbsolute(config)) throw new Error('Relative plugin directory');
  const roots = new Set<string>();
  for (const { path } of trees) {
    if (!lstatSync(join(path, '.git'), { throwIfNoEntry: false })) continue;
    const common = git.run(['rev-parse', '--path-format=absolute', '--git-common-dir'], path);
    if (common.ok && hash(realpathSync(common.out)) === account)
      roots.add(hash(realpathSync.native(path)));
  }
  let found = false;
  if (!roots.size) throw new Error('Missing worktree');
  stores: for (const [base, ...parts] of [
    [home, '.koalacode', 'hooks', 'codex'],
    [config, 'plugins', 'data', 'koala-koalacode'],
  ] as const) {
    let store = base;
    for (const part of parts) {
      store = join(store, part);
      if (!directory(store)) continue stores;
    }
    const rooms = join(store, 'rooms');
    if (directory(rooms)) {
      for (const root of roots) {
        const file = join(rooms, root);
        if (!lstatSync(file, { throwIfNoEntry: false })) continue;
        found = true;
        if (remove) rmSync(file, { force: true });
      }
    }
    const sessions = join(store, 'sessions');
    for (const id of children(sessions)) {
      const session = join(sessions, id);
      for (const key of children(session)) {
        const shared = join(session, key);
        const folder = join(shared, 'roots');
        if (!directory(folder)) continue;
        const owned = readdirSync(folder).filter((root) => roots.has(root));
        if (!owned.length) continue;
        found = true;
        if (remove) {
          for (const root of owned) rmSync(join(folder, root), { recursive: true, force: true });
          if (readdirSync(folder).length === 0) rmSync(shared, { recursive: true, force: true });
          if (readdirSync(session).length === 0) rmdirSync(session);
        }
      }
    }
  }
  return found;
}
