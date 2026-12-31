/**
 * Issue #115. Purity: local I/O. Reads Git's worktree list and names in koalacode's hook stores.
 * Removes state only for roots belonging to this repository.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { PLUGIN_ID } from './connect.ts';
import { findGit, listWorktrees } from './worktree.ts';

const directory = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory();

function folders(path: string) {
  if (!directory(path)) return [];
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name))
    .map((entry) => join(path, entry.name));
}

export function hookState(cwd: string, env: NodeJS.ProcessEnv, remove: boolean): boolean {
  const git = findGit(env);
  const trees = git && listWorktrees(git, cwd);
  const home = env['HOME'];
  if (!git || !trees?.length || !home || !isAbsolute(home)) throw new Error('hook state');
  const args = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
  const common = git.run(args, cwd);
  if (!common.ok) throw new Error('repository');
  const keys = new Set<string>();
  for (const { path } of trees) {
    const owner = git.run(args, path);
    if (owner.ok && owner.out === common.out)
      keys.add(createHash('sha256').update(path).digest('hex'));
  }
  if (!keys.size) throw new Error('worktrees');
  const claude = env['CLAUDE_CONFIG_DIR'] || join(home, '.claude');
  if (!isAbsolute(claude)) throw new Error('plugin data');
  const stores = [
    join(home, '.koalacode', 'hooks', 'codex'),
    join(claude, 'plugins', 'data', PLUGIN_ID.replace('@', '-')),
  ];
  let found = false;
  for (const store of stores) {
    if (!directory(store)) continue;
    const rooms = join(store, 'rooms');
    if (directory(rooms)) {
      for (const key of keys) {
        const file = join(rooms, key);
        if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
        found = true;
        if (remove) rmSync(file);
      }
    }
    for (const session of folders(join(store, 'sessions'))) {
      for (const shared of folders(session)) {
        const roots = join(shared, 'roots');
        if (!directory(roots)) continue;
        const ours = readdirSync(roots).filter((key) => keys.has(key));
        if (!ours.length) continue;
        found = true;
        if (!remove) return true;
        for (const key of ours) rmSync(join(roots, key), { recursive: true });
        if (readdirSync(roots).length === 0) {
          rmSync(shared, { recursive: true });
          if (readdirSync(session).length === 0) rmdirSync(session);
        }
      }
    }
  }
  return found;
}
