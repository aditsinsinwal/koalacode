/**
 * KC-220. Works out what a tool call does, on the member's machine, so the command and the input
 * never have to be sent.
 *
 * Purity: pure. The caller passes in how to place a path.
 * Reads: only its arguments.
 *
 * Destructive detection errs towards asking. It reads command text and is not a security boundary.
 */
import type { DestructiveOperation, RepoPath, ToolAction } from '@koalacode/core';

export interface Classification {
  action: ToolAction;
  paths: RepoPath[] | null;
  outsideRepo: boolean;
  destructive: DestructiveOperation | null;
}

/**
 * The repository path of `path`, `''` for the root itself, or `null` when it is outside.
 * With `followLast` false, a link at the end stands for itself, as `rm` treats it.
 */
export type Place = (path: string, followLast: boolean) => RepoPath | null;

const FILE_TOOLS: Readonly<Record<string, readonly [ToolAction, string]>> = {
  Read: ['read', 'file_path'],
  Glob: ['read', 'path'],
  Grep: ['read', 'path'],
  Edit: ['write', 'file_path'],
  Write: ['write', 'file_path'],
  NotebookEdit: ['write', 'notebook_path'],
};
const SHELL_TOOLS = ['Bash', 'PowerShell', 'Monitor'];

export const isReadTool = (toolName: string) =>
  Object.hasOwn(FILE_TOOLS, toolName) && FILE_TOOLS[toolName]?.[0] === 'read';

/** Most serious first. */
const SEVERITY: readonly DestructiveOperation[] = [
  'force-push',
  'history-rewrite',
  'recursive-delete',
  'delete-files',
];

const POSIX_DELETE = ['rm', 'rmdir', 'unlink', 'shred'];
const POWERSHELL_DELETE = ['remove-item', 'rm', 'ri', 'rd', 'rmdir', 'del', 'erase'];
const RECURSIVE_POSIX = /^(-[A-Za-z]*[rR][A-Za-z]*|--recursive)$/;
const RECURSIVE_POWERSHELL = /^(-r(e(c(u(r(se?)?)?)?)?)?(:.*)?|\/s)$/i;

const has = (args: readonly string[], pattern: RegExp) => args.some((arg) => pattern.test(arg));

function git(args: readonly string[]): { found?: DestructiveOperation; quiet: boolean } {
  let at = 0;
  while (args[at]?.startsWith('-')) {
    at += /^(-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[at] ?? '') ? 2 : 1;
  }
  const sub = args[at];
  const rest = args.slice(at + 1);
  const rewrite = { found: 'history-rewrite' as const, quiet: false };
  switch (sub) {
    case 'push':
      return has(rest, /^(--force.*|--mirror|--delete|--prune|-[A-Za-z]*[fd][A-Za-z]*|[+:].*)$/)
        ? { found: 'force-push', quiet: false }
        : { quiet: false };
    case 'rebase':
    case 'filter-branch':
    case 'filter-repo':
      return rewrite;
    case 'reset':
      return rest.includes('--hard') ? rewrite : { quiet: false };
    case 'commit':
      // The rest of a commit, log or grep is text, which may well mention `rm`.
      return rest.includes('--amend') ? { ...rewrite, quiet: true } : { quiet: true };
    case 'log':
    case 'grep':
      return { quiet: true };
    case 'branch':
      return has(rest, /^(-D|-M|-f|--force)$/) ? rewrite : { quiet: false };
    case 'update-ref':
    case 'reflog':
      return has(rest, /^(-d|delete|expire)$/) ? rewrite : { quiet: false };
    case 'clean':
      if (!has(rest, /^(--force|-[A-Za-z]*f[A-Za-z]*)$/)) return { quiet: false };
      return {
        found: has(rest, /^-[A-Za-z]*d/) ? 'recursive-delete' : 'delete-files',
        quiet: false,
      };
    case 'rm':
      return {
        found: has(rest, RECURSIVE_POSIX) ? 'recursive-delete' : 'delete-files',
        quiet: true,
      };
    default:
      return { quiet: false };
  }
}

export function destructiveIn(command: string, powershell: boolean): DestructiveOperation | null {
  // Quotes and escapes are dropped, so `bash -c "rm -rf x"` and `r''m` are still seen.
  const text = command.replace(/\\\r?\n/g, ' ').replace(powershell ? /["'`]/g : /["'\\]/g, '');
  const deletes = powershell ? POWERSHELL_DELETE : POSIX_DELETE;
  const found = new Set<DestructiveOperation>();
  for (const segment of text.split(/[;&|\n(){}<>`]+/)) {
    const words = segment.split(/\s+/).filter((word) => word !== '');
    for (const [index, word] of words.entries()) {
      const name = word.slice(word.lastIndexOf('/') + 1).toLowerCase();
      const args = words.slice(index + 1);
      if (name === 'git' || name === 'git.exe') {
        const result = git(args);
        if (result.found) found.add(result.found);
        if (result.quiet) break;
      } else if (deletes.includes(name)) {
        const recursive = has(args, powershell ? RECURSIVE_POWERSHELL : RECURSIVE_POSIX);
        found.add(recursive ? 'recursive-delete' : 'delete-files');
      } else if (name === 'find' && args.includes('-delete')) {
        found.add('recursive-delete');
      } else if (name === 'rsync' && has(args, /^--delete/)) {
        found.add('delete-files');
      }
    }
  }
  return SEVERITY.find((operation) => found.has(operation)) ?? null;
}

/** The files of a command that is one plain `rm` or `rmdir`, with nothing for a shell to expand. */
function removed(command: string): string[] | undefined {
  if (!/^[A-Za-z0-9_.,@%+=:/ -]+$/.test(command)) return undefined;
  const [name, ...args] = command.trim().split(/ +/);
  if (name !== 'rm' && name !== 'rmdir') return undefined;
  const end = args.indexOf('--');
  const operands = args.filter((arg, i) =>
    end >= 0 && i > end ? true : !arg.startsWith('-') && i !== end,
  );
  return operands.length > 0 ? operands : undefined;
}

const unnamed = (destructive: DestructiveOperation | null): Classification => ({
  action: 'execute',
  paths: null,
  outsideRepo: false,
  destructive,
});

function located(
  action: ToolAction,
  placed: readonly (RepoPath | null)[],
  destructive: DestructiveOperation | null,
): Classification {
  const inside = placed.filter((path): path is RepoPath => path !== null && path !== '');
  return {
    action,
    paths: [...new Set(inside)],
    outsideRepo: placed.includes(null),
    destructive,
  };
}

export function classify(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
  place: Place,
): Classification {
  if (SHELL_TOOLS.includes(toolName)) {
    const command = input['command'];
    if (typeof command !== 'string') return unnamed(null);
    const destructive = destructiveIn(command, toolName === 'PowerShell');
    const files = toolName === 'PowerShell' ? undefined : removed(command);
    if (!files || files.length > 200) return unnamed(destructive);
    const placed = files.map((file) => place(file, file.endsWith('/')));
    // Removing the whole repository names no path a lease could cover.
    return placed.includes('') ? unnamed(destructive) : located('write', placed, destructive);
  }
  const tool = Object.hasOwn(FILE_TOOLS, toolName) ? FILE_TOOLS[toolName] : undefined;
  if (!tool) return unnamed(null);
  const [action, field] = tool;
  const value = input[field];
  const optional = field === 'path';
  if (typeof value !== 'string' && !(optional && value === undefined)) return unnamed(null);
  const result = located(action, typeof value === 'string' ? [place(value, true)] : [], null);
  const pattern = toolName === 'Glob' ? input['pattern'] : undefined;
  if (typeof pattern === 'string' && /^\/|(^|\/)\.\.(\/|$)/.test(pattern)) {
    result.outsideRepo = true;
  }
  return result;
}

/** JSON with every object's keys in order, so the same input always hashes the same. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  const fields = Object.entries(value)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`);
  return `{${fields.join(',')}}`;
}
