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

/** The path a file tool names, as written, or `undefined` for any other call. */
export function toolPath(toolName: string, input: Readonly<Record<string, unknown>>) {
  const field = Object.hasOwn(FILE_TOOLS, toolName) ? FILE_TOOLS[toolName]?.[1] : undefined;
  const value = field === undefined ? undefined : input[field];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** Most serious first. */
const SEVERITY: readonly DestructiveOperation[] = [
  'force-push',
  'history-rewrite',
  'recursive-delete',
  'delete-files',
];

const POSIX_DELETE = ['rm', 'rmdir', 'unlink', 'shred'];
const POWERSHELL_DELETE = ['remove-item', 'rm', 'ri', 'rd', 'rmdir', 'del', 'erase'];
const RECURSIVE_POWERSHELL = /^(-r(e(c(u(r(se?)?)?)?)?)?(:.*)?|\/s)$/i;

const has = (args: readonly string[], pattern: RegExp) => args.some((arg) => pattern.test(arg));

/**
 * A long flag, or a cluster of short ones holding one of `letters`. Each pattern reads the word once:
 * one pattern for the whole cluster backtracks for seconds on a built word.
 */
const flag = (args: readonly string[], long: RegExp, letters: RegExp) =>
  args.some((arg) => long.test(arg) || (/^-[A-Za-z]+$/.test(arg) && letters.test(arg)));

const recursivePosix = (args: readonly string[]) => flag(args, /^--recursive$/, /[rR]/);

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
      return flag(rest, /^(--force.*|--mirror|--delete|--prune|[+:].*)$/, /[fd]/)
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
      return flag(rest, /^--force$/, /[DMf]/) ? rewrite : { quiet: false };
    case 'update-ref':
    case 'reflog':
      return has(rest, /^(-d|delete|expire)$/) ? rewrite : { quiet: false };
    case 'clean':
      if (!flag(rest, /^--force$/, /f/)) return { quiet: false };
      return {
        found: has(rest, /^-[A-Za-z]*d/) ? 'recursive-delete' : 'delete-files',
        quiet: false,
      };
    case 'rm':
      return {
        found: recursivePosix(rest) ? 'recursive-delete' : 'delete-files',
        quiet: true,
      };
    default:
      return { quiet: false };
  }
}

/** Programs whose quoted argument is itself a command line. */
const RUNNERS = ['bash', 'sh', 'zsh', 'dash', 'ksh', 'eval', 'ssh', 'su', 'pwsh', 'powershell'];

/** Reading a longer command could outlast the hook's deadline, and deeper nesting the stack. */
const MAX_COMMAND_CHARS = 10_000;
const MAX_DEPTH = 100;

/**
 * The commands in a line, each as its words, the way a shell reads quotes and escapes. A quoted
 * argument stays one word. So does the word around `$(…)`, backticks or `${…}`, quoted or not, and
 * what they hold is read as a command of its own.
 */
export function quoted(text: string, powershell: boolean, tooDeep: () => void): string[][] {
  const escaper = powershell ? '`' : '\\';
  const commands: string[][] = [];
  /** Reads from `at` up to `close`, and returns where it stopped. */
  const scan = (at: number, close: string, depth = 0): number => {
    if (depth > MAX_DEPTH) {
      tooDeep();
      return text.length;
    }
    let words: string[] = [];
    let word: string | undefined;
    const add = (part: string) => {
      word = (word ?? '') + part;
    };
    const endWord = () => {
      if (word !== undefined) words.push(word);
      word = undefined;
    };
    const endCommand = () => {
      endWord();
      if (words.length > 0) commands.push(words);
      words = [];
    };
    let i = at;
    for (; i < text.length && text[i] !== close; i += 1) {
      const c = text[i] as string;
      if (c === escaper) {
        i += 1;
        if (text[i] === '\r') i += 1;
        if (text[i] !== '\n') add(text[i] ?? '');
      } else if (c === "'") {
        const end = text.indexOf("'", i + 1);
        add(text.slice(i + 1, end < 0 ? text.length : end));
        i = end < 0 ? text.length : end;
      } else if (c === '"') {
        add('');
        for (i += 1; i < text.length && text[i] !== '"'; i += 1) {
          if (text[i] === escaper && /["\\$`\n]/.test(text[i + 1] ?? '')) {
            i += 1;
            if (text[i] !== '\n') add(text[i] as string);
          } else if (text.startsWith('$(', i)) {
            i = scan(i + 2, ')', depth + 1);
          } else if (text[i] === '`' && !powershell) {
            i = scan(i + 1, '`', depth + 1);
          } else add(text[i] as string);
        }
      } else if (text.startsWith('$(', i) || text.startsWith('${', i)) {
        add('');
        i = scan(i + 2, text[i + 1] === '(' ? ')' : '}', depth + 1);
      } else if (c === '`') {
        add('');
        i = scan(i + 1, '`', depth + 1);
      } else if (c === '(') {
        endCommand();
        i = scan(i + 1, ')', depth + 1);
      } else if (/[;&|\n){}<>]/.test(c)) endCommand();
      else if (/\s/.test(c)) endWord();
      else add(c);
    }
    endCommand();
    return i;
  };
  // A stray `)` ends one pass early, so carry on after it.
  for (let at = 0; at < text.length; at = scan(at, ')') + 1);
  return commands;
}

/** The same line with quotes and escapes dropped, so `bash -c "rm -rf x"` and `r''m` are seen. */
function unquoted(text: string, powershell: boolean): string[][] {
  return text
    .replace(/\\\r?\n/g, ' ')
    .replace(powershell ? /["'`]/g : /["'\\]/g, '')
    .split(/[;&|\n(){}<>`]+/)
    .map((segment) => segment.split(/\s+/).filter((word) => word !== ''));
}

export function destructiveIn(command: string, powershell: boolean): DestructiveOperation | null {
  // The contract has no value for "not read", so the mildest one makes the room ask for approval.
  if (command.length > MAX_COMMAND_CHARS) return 'delete-files';
  const deletes = powershell ? POWERSHELL_DELETE : POSIX_DELETE;
  const found = new Set<DestructiveOperation>();
  /** Part of the command was not read, so the room is asked to approve it. */
  const unread = () => found.add('delete-files');
  const inspect = (words: readonly string[]) => {
    // Once is enough: a later runner in the same command has the same arguments after it.
    let ran = false;
    // Likewise, the first delete word sees every later flag. Looking again is too slow.
    let deleted = false;
    for (const [index, word] of words.entries()) {
      const name = word.slice(word.lastIndexOf('/') + 1).toLowerCase();
      const args = words.slice(index + 1);
      if (name === 'git' || name === 'git.exe') {
        const result = git(args);
        if (result.found) found.add(result.found);
        if (result.quiet) break;
      } else if (!deleted && deletes.includes(name)) {
        deleted = true;
        const recursive = powershell ? has(args, RECURSIVE_POWERSHELL) : recursivePosix(args);
        found.add(recursive ? 'recursive-delete' : 'delete-files');
      } else if (name === 'find' && args.includes('-delete')) {
        found.add('recursive-delete');
      } else if (name === 'rsync' && has(args, /^--delete/)) {
        found.add('delete-files');
      } else if (!ran && RUNNERS.includes(name)) {
        ran = true;
        for (const line of args.filter((arg) => /\s/.test(arg))) {
          quoted(line, powershell, unread).forEach(inspect);
        }
      }
    }
  };
  // Both readings, because each sees what the other misses. Erring towards asking.
  [...quoted(command, powershell, unread), ...unquoted(command, powershell)].forEach(inspect);
  return SEVERITY.find((operation) => found.has(operation)) ?? null;
}

/**
 * Issue #131. The `koala` commands the CLI marks `peopleOnly`. An agent never runs them, so a
 * person decides as themselves. A test in this package checks the list against the CLI.
 */
export const PEOPLE_ONLY: readonly string[] = [
  'approve',
  'connect',
  'dashboard',
  'deny',
  'export',
  'forget',
  'init',
  'join',
  'revoke',
  'settings',
  'task',
  'uninstall',
  'watch',
];

/** The `koala` executable, its Windows forms, or the CLI's own entry file. */
const KOALA = /^(koala|koalacode)(@[^@/\\\s]*)?(\.(exe|cmd|ps1))?$/i;
const KOALA_ENTRY = /(^|[/\\])(koalacode|cli)[/\\]src[/\\]main\.[cm]?[jt]s$/i;

/**
 * Issue #131. The people-only `koala` command a shell line runs: its name, `''` when part of the line
 * was not read and it mentions koala, or `null`. Any word may be the executable, so a wrapper such
 * as `env`, `command`, `exec`, `sudo`, `npx` or `xargs` hides nothing, and the quoted line of a
 * runner such as `sh -c` is read as a command of its own. Like the rest of this file, it reads
 * command text and is not a security boundary.
 */
export function peopleOnlyIn(command: string, powershell: boolean): string | null {
  const mentions = /koala/i.test(command);
  if (command.length > MAX_COMMAND_CHARS) return mentions ? '' : null;
  let found: string | null = null;
  let unread = false;
  const tooDeep = () => {
    unread = true;
  };
  const inspect = (words: readonly string[]) => {
    for (const [index, word] of words.entries()) {
      const name = word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1);
      const args = words.slice(index + 1);
      if (KOALA.test(name) || KOALA_ENTRY.test(word)) {
        // As the CLI reads it: the first word that is not a flag names the command.
        const sub = args.find((arg) => !arg.startsWith('-'));
        if (sub !== undefined && PEOPLE_ONLY.includes(sub)) found ??= sub;
      } else if (RUNNERS.includes(name.toLowerCase()) || name === 'env') {
        // `env -S 'koala approve p_1'` splits its string into a command, as a runner does.
        for (const arg of args.filter((arg) => /\s/.test(arg))) {
          const line = name === 'env' ? arg.replace(/^(-S|--split-string=)/, '') : arg;
          quoted(line, powershell, tooDeep).forEach(inspect);
        }
      }
    }
  };
  quoted(command, powershell, tooDeep).forEach(inspect);
  return found ?? (unread && mentions ? '' : null);
}

/** Issue #131. The people-only `koala` command a shell tool call runs, as `peopleOnlyIn` says. */
export function peopleOnlyCall(
  toolName: string,
  input: Readonly<Record<string, unknown>>,
): string | null {
  const command = input['command'];
  if (!SHELL_TOOLS.includes(toolName) || typeof command !== 'string') return null;
  return peopleOnlyIn(command, toolName === 'PowerShell');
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

export function located(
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
