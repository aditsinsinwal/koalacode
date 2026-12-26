/**
 * KC-001, KC-004. Guard rules for shell commands and git pushes.
 *
 * Purity: pure. No I/O, clock or randomness. Everything about the machine arrives in
 * GuardContext, and the functions never throw.
 * Reads: only its arguments.
 *
 * These guards catch honest mistakes. They are not a security boundary: a shell command can
 * always be written in a way a parser does not recognise.
 */
import { posix } from 'node:path';

export type Verdict = { ok: true } | { ok: false; code: GuardCode; reason: string };

export type GuardCode =
  | 'pushToMain'
  | 'forcePush'
  | 'resetHard'
  | 'removeOutsideWorktree'
  | 'guardBypass'
  | 'mergePullRequest';

export interface GuardContext {
  /** Absolute directory the command starts in. */
  cwd: string;
  /** Absolute roots of this repository's worktrees. Recursive deletes are allowed inside them. */
  worktreeRoots: readonly string[];
  /** Home directory, for `~`. */
  home: string;
  /** Current branch of a directory, or undefined when it is unknown. */
  branchOf: (dir: string) => string | undefined;
}

const OK: Verdict = { ok: true };
const PROTECTED = 'main';
const MAX_DEPTH = 5;

const deny = (code: GuardCode, reason: string): Verdict => ({ ok: false, code, reason });

interface Word {
  text: string;
  /** Holds a variable or command substitution, so its value is not known here. */
  dynamic: boolean;
}

interface Parsed {
  commands: Word[][];
  /** Text of `$(...)` and backtick substitutions, to be checked as commands themselves. */
  nested: string[];
}

/** Longest first, so `>>` is not read as `>` twice. */
const REDIRECTION = /^(?:&>>?|>>|>\||>&|>|<<<|<<-|<<|<&|<>|<)/;

/**
 * Split a shell string into simple commands. Understands quotes, escapes, separators and
 * redirections, which are dropped with their targets. The body of a heredoc is read as commands.
 */
export function parseShell(input: string): Parsed {
  const commands: Word[][] = [];
  const nested: string[] = [];
  let words: Word[] = [];
  let text = '';
  let started = false;
  let dynamic = false;
  /** Part of the word was quoted, escaped or substituted, so digits in it are not an fd number. */
  let quoted = false;
  /** The next word is the target of a redirection, not an argument. */
  let redirecting = false;

  const resetWord = () => {
    text = '';
    started = false;
    dynamic = false;
    quoted = false;
  };
  const endWord = () => {
    if (started && !redirecting) words.push({ text, dynamic });
    if (started) redirecting = false;
    resetWord();
  };
  const endCommand = () => {
    endWord();
    redirecting = false;
    if (words.length > 0) commands.push(words);
    words = [];
  };
  /** `at` points just past an opening `$(`. Returns the index of the matching `)`. */
  const closeParen = (at: number): number => {
    let depth = 1;
    for (let j = at; j < input.length; j++) {
      if (input[j] === '(') depth++;
      else if (input[j] === ')' && --depth === 0) return j;
    }
    return input.length;
  };
  /** Handles `$` and backtick at `i`. Returns the index of the last character consumed. */
  const substitution = (i: number): number => {
    started = true;
    dynamic = true;
    quoted = true;
    if (input[i] === '`') {
      const end = input.indexOf('`', i + 1);
      const stop = end === -1 ? input.length : end;
      nested.push(input.slice(i + 1, stop));
      return stop;
    }
    if (input[i + 1] === '(') {
      const stop = closeParen(i + 2);
      nested.push(input.slice(i + 2, stop));
      return stop;
    }
    text += '$';
    return i;
  };

  for (let i = 0; i < input.length; i++) {
    const c = input[i] as string;
    if (c === '\\') {
      const next = input[++i];
      if (next !== undefined && next !== '\n') {
        text += next;
        started = true;
        quoted = true;
      }
    } else if (c === "'") {
      const end = input.indexOf("'", i + 1);
      const stop = end === -1 ? input.length : end;
      text += input.slice(i + 1, stop);
      started = true;
      quoted = true;
      i = stop;
    } else if (c === '"') {
      started = true;
      quoted = true;
      for (i++; i < input.length && input[i] !== '"'; i++) {
        if (input[i] === '\\') text += input[++i] ?? '';
        else if (input[i] === '$' || input[i] === '`') i = substitution(i);
        else text += input[i];
      }
    } else if (c === '$' || c === '`') {
      i = substitution(i);
    } else if (c === '#' && !started) {
      while (i + 1 < input.length && input[i + 1] !== '\n') i++;
    } else if ((c === '<' || c === '>') && input[i + 1] === '(') {
      // Process substitution: a command whose output is named by a path.
      const stop = closeParen(i + 2);
      nested.push(input.slice(i + 2, stop));
      started = true;
      dynamic = true;
      quoted = true;
      i = stop;
    } else if (c === '<' || c === '>' || (c === '&' && input[i + 1] === '>')) {
      if (c !== '&' && !quoted && /^\d+$/.test(text)) resetWord();
      else endWord();
      redirecting = true;
      i += (REDIRECTION.exec(input.slice(i, i + 3))?.[0].length ?? 1) - 1;
    } else if (';&|\n(){}'.includes(c)) {
      // `{` and `}` only separate when they stand alone; inside a word they are brace expansion.
      if ((c === '{' || c === '}') && (started || !/\s|;|^$/.test(input[i + 1] ?? ''))) {
        text += c;
        started = true;
        dynamic = true;
      } else {
        endCommand();
      }
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      text += c;
      started = true;
    }
  }
  endCommand();
  return { commands, nested };
}

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time']);
const WRAPPERS = new Set([
  'sudo',
  'command',
  'exec',
  'nohup',
  'env',
  'xargs',
  'nice',
  'builtin',
  'timeout',
]);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

const baseName = (word: string) => posix.basename(word);

/** Whether `text` is one of these long options, with or without a value, or a short form of one. */
function isOption(text: string, ...names: string[]): boolean {
  const flag = text.split('=')[0] ?? '';
  return flag.length > 2 && flag.startsWith('--') && names.some((name) => name.startsWith(flag));
}

/**
 * Match a name against a shell glob, ignoring case because macOS does. Leans towards matching: a
 * `[...]` set matches any character.
 */
function globMatches(glob: string, name: string): boolean {
  const source = glob.replace(/\*+/g, '*').replace(/\[[^\]]*\]|[\s\S]/g, (part) => {
    if (part === '*') return '.*';
    if (part === '?' || part.length > 1) return '.';
    return part.replace(/[.+^${}()|[\]\\/]/, '\\$&');
  });
  return new RegExp(`^${source}$`, 'i').test(name);
}

/** Drop keywords, assignments and wrappers such as `sudo` from the front of a command. */
function unwrap(command: Word[]): Word[] {
  let i = 0;
  while (i < command.length) {
    const text = (command[i] as Word).text;
    if (KEYWORDS.has(text) || ASSIGNMENT.test(text)) {
      i++;
    } else if (WRAPPERS.has(baseName(text))) {
      i++;
      // Skip the wrapper's own flags up to the first known command, so `xargs -n 1 rm` works.
      const known = command.findIndex(
        (w, at) => at >= i && ['rm', 'git', 'gh', ...SHELLS].includes(baseName(w.text)),
      );
      if (known !== -1) i = known;
      else while (command[i]?.text.startsWith('-')) i++;
    } else {
      break;
    }
  }
  return command.slice(i);
}

/** Decide whether a shell command may run. */
export function checkCommand(command: string, context: GuardContext): Verdict {
  return checkScript(command, context, 0);
}

function checkScript(script: string, context: GuardContext, depth: number): Verdict {
  if (depth > MAX_DEPTH) {
    return deny('guardBypass', 'This command nests shells too deeply to check. Run it in steps.');
  }
  const { commands, nested } = parseShell(script);
  let cwd: string | undefined = context.cwd;
  for (const raw of commands) {
    const words = unwrap(raw);
    const name = baseName(words[0]?.text ?? '');
    const args = words.slice(1);
    let verdict: Verdict = OK;
    if (name === 'cd') {
      cwd = changeDir(cwd, args, context.home);
    } else if (name === 'pushd') {
      const target = args[0];
      // Without a directory, `pushd` moves around a stack that is not known here.
      const known = target !== undefined && !/^[-+]/.test(target.text);
      cwd = known ? changeDir(cwd, args, context.home) : undefined;
    } else if (name === 'popd') {
      cwd = undefined;
    } else if (name === 'git') {
      verdict = checkGit(args, cwd, context);
    } else if (name === 'rm') {
      const fromXargs = raw.some((w) => baseName(w.text) === 'xargs');
      verdict = checkRemove(args, cwd, context, fromXargs);
    } else if (name === 'gh') {
      verdict = checkGh(args);
    } else if (SHELLS.has(name)) {
      const flag = args.findIndex((a) => /^-[a-z]*c$/.test(a.text));
      const inner = flag === -1 ? undefined : args[flag + 1];
      if (inner) {
        verdict = checkScript(inner.text, { ...context, cwd: cwd ?? '/' }, depth + 1);
      }
    } else if (name === 'eval') {
      const inner = args.map((a) => a.text).join(' ');
      verdict = checkScript(inner, { ...context, cwd: cwd ?? '/' }, depth + 1);
    }
    if (!verdict.ok) return verdict;
  }
  for (const inner of nested) {
    const verdict = checkScript(inner, context, depth + 1);
    if (!verdict.ok) return verdict;
  }
  return OK;
}

function resolvePath(word: Word, cwd: string | undefined, home: string): string | undefined {
  let text = word.text;
  if (text === '~' || text.startsWith('~/')) text = home + text.slice(1);
  else if (/^\$(HOME|\{HOME\})(\/|$)/.test(text)) text = text.replace(/^\$(HOME|\{HOME\})/, home);
  else if (word.dynamic || text.startsWith('~')) return undefined;
  if (posix.isAbsolute(text)) return posix.normalize(text);
  return cwd === undefined ? undefined : posix.resolve(cwd, text);
}

function changeDir(cwd: string | undefined, args: Word[], home: string): string | undefined {
  const target = args.find((a) => !a.text.startsWith('-') || a.text === '-');
  if (!target) return home;
  if (target.text === '-') return undefined;
  return resolvePath(target, cwd, home);
}

const GIT_FLAGS_WITH_VALUE = new Set(['--git-dir', '--work-tree', '--namespace', '--attr-source']);

function checkGit(args: Word[], cwd: string | undefined, context: GuardContext): Verdict {
  let dir = cwd;
  let i = 0;
  for (; i < args.length; i++) {
    const word = args[i] as Word;
    if (word.text === '-C') {
      const target = args[++i];
      dir = target ? resolvePath(target, dir, context.home) : undefined;
    } else if (word.text === '-c' || word.text === '--config-env') {
      if (/^core\.hookspath/i.test(args[++i]?.text ?? '')) return hooksPathDenied();
    } else if (/^--config-env=core\.hookspath/i.test(word.text)) {
      return hooksPathDenied();
    } else if (GIT_FLAGS_WITH_VALUE.has(word.text)) {
      i++;
    } else if (!word.text.startsWith('-')) {
      break;
    }
  }
  const sub = args[i]?.text;
  const rest = args.slice(i + 1);
  const texts = rest.map((a) => a.text);
  if (sub === 'reset' && texts.some((t) => isOption(t, '--hard'))) {
    return deny(
      'resetHard',
      '`git reset --hard` throws away uncommitted work. Use `git stash`, `git restore <file>` or `git revert`, or ask the owner.',
    );
  }
  if (sub === 'config' && isHooksPathWrite(texts)) return hooksPathDenied();
  if (sub === 'push') return checkPush(rest, dir, context);
  return OK;
}

const hooksPathDenied = () =>
  deny('guardBypass', 'Changing `core.hooksPath` would switch off the git guards. Ask the owner.');

function isHooksPathWrite(texts: string[]): boolean {
  const key = texts.findIndex((t) => /^core\.hookspath$/i.test(t));
  if (key === -1) return false;
  if (texts.some((t) => t === '--get' || t === '--get-all' || t === 'get')) return false;
  return texts.some((t) => /^(--)?unset(-all)?$/.test(t)) || key < texts.length - 1;
}

const PUSH_FLAGS_WITH_VALUE = new Set([
  '-o',
  '--push-option',
  '--repo',
  '--receive-pack',
  '--exec',
]);

function checkPush(args: Word[], dir: string | undefined, context: GuardContext): Verdict {
  const force = deny(
    'forcePush',
    'Force pushes are blocked. To update a pushed branch, merge `origin/main` into it and push normally.',
  );
  const main = deny(
    'pushToMain',
    `Pushes to \`${PROTECTED}\` are blocked. Push a \`<lane>/KC-nnn-short-name\` branch and open a draft PR.`,
  );
  const positional: Word[] = [];
  let deleting = false;
  for (let i = 0; i < args.length; i++) {
    const word = args[i] as Word;
    const t = word.text;
    if (!t.startsWith('-')) positional.push(word);
    else if (isOption(t, '--force', '--force-with-lease', '--force-if-includes', '--mirror'))
      return force;
    else if (/^-[a-zA-Z]*f/.test(t)) return force;
    else if (isOption(t, '--no-verify'))
      return deny('guardBypass', '`--no-verify` skips the push guard. Push without it.');
    else if (isOption(t, '--all', '--branches')) return main;
    else if (isOption(t, '--delete') || t === '-d') deleting = true;
    else if (PUSH_FLAGS_WITH_VALUE.has(t)) i++;
  }
  const refspecs = positional.slice(1);
  const branch = () => (dir === undefined ? undefined : context.branchOf(dir));
  if (refspecs.length === 0) return branch() === PROTECTED ? main : OK;
  for (const { text } of refspecs) {
    if (text.startsWith('+')) return force;
    // `:` alone pushes every branch that exists on both sides.
    if (text === ':') return main;
    const colon = text.lastIndexOf(':');
    let target = colon === -1 ? text : text.slice(colon + 1);
    if (!deleting && colon === -1 && (target === 'HEAD' || target === '@')) target = branch() ?? '';
    if (namesMain(target)) return main;
  }
  return OK;
}

/** Whether a push target is `main`, in any of the ways git lets it be written. */
function namesMain(target: string): boolean {
  const names = [PROTECTED, `heads/${PROTECTED}`, `refs/heads/${PROTECTED}`];
  return names.some(
    (name) => target === name || (target.includes('*') && globMatches(target, name)),
  );
}

function checkGh(args: Word[]): Verdict {
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const text = (args[i] as Word).text;
    if (text === '-R' || text === '--repo') i++;
    else if (!text.startsWith('-')) positional.push(text);
  }
  if (positional[0] === 'pr' && positional[1] === 'merge') {
    return deny('mergePullRequest', 'Only the owner merges pull requests.');
  }
  return OK;
}

function checkRemove(
  args: Word[],
  cwd: string | undefined,
  context: GuardContext,
  fromXargs: boolean,
): Verdict {
  const targets: Word[] = [];
  let recursive = false;
  let onlyPaths = false;
  for (const word of args) {
    if (onlyPaths || !word.text.startsWith('-')) targets.push(word);
    else if (word.text === '--') onlyPaths = true;
    else if (isOption(word.text, '--recursive') || /^-[a-zA-Z]*[rR]/.test(word.text))
      recursive = true;
  }
  if (!recursive) return OK;
  if (fromXargs) {
    return deny(
      'removeOutsideWorktree',
      '`xargs rm -r` hides what is deleted. Name the paths, inside this repository’s worktrees.',
    );
  }
  for (const word of targets) {
    const path = resolvePath(word, cwd, context.home);
    if (path === undefined) {
      return deny(
        'removeOutsideWorktree',
        `Can't tell what \`${word.text || '$(...)'}\` points to, so the recursive delete is blocked. Write the path out.`,
      );
    }
    if (!isInsideWorktree(path, context.worktreeRoots)) {
      return deny(
        'removeOutsideWorktree',
        `\`${path}\` is not inside a worktree of this repository, or is a whole worktree or git's own data, so the recursive delete is blocked. Ask the owner. To remove a whole worktree, use \`git worktree remove\`.`,
      );
    }
  }
  return OK;
}

const pathParts = (path: string) => path.split('/').filter((part) => part !== '');

/** Strictly inside a root, and neither a whole worktree nor git's own data. `path` may be a glob. */
function isInsideWorktree(path: string, roots: readonly string[]): boolean {
  const parts = pathParts(path);
  let inside = false;
  for (const root of roots.map(pathParts)) {
    // Compare as far as both go. A shorter path may still name a folder that holds the root.
    const shared = parts.slice(0, root.length);
    if (!shared.every((part, at) => globMatches(part, root[at] as string))) continue;
    if (holdsWorktreeOrGit(parts.slice(root.length))) return false;
    if (root.every((part, at) => part === parts[at])) inside = true;
  }
  return inside;
}

/** Whether a path, given from the root of a worktree, takes in git's data or another worktree. */
function holdsWorktreeOrGit(fromRoot: string[]): boolean {
  let parts = fromRoot;
  while (parts.length > 1 && parts[0] === '**') parts = parts.slice(1);
  const first = parts[0];
  if (first === undefined) return true;
  // A shell glob matches a hidden name only when it starts with a dot. `*` alone still empties the
  // worktree, so it counts, while `*/dist` does not.
  const explicit = first.startsWith('.');
  if ((explicit || parts.length === 1) && globMatches(first, '.git')) return true;
  if (explicit && globMatches(first, '.worktrees')) {
    return parts.length <= 2 || holdsWorktreeOrGit(parts.slice(2));
  }
  return false;
}

export interface PushedRef {
  localSha: string;
  remoteRef: string;
  remoteSha: string;
}

/** Parse the lines git gives a pre-push hook on stdin. */
export function parsePrePush(stdin: string): PushedRef[] {
  return stdin
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields.length === 4)
    .map(([, localSha, remoteRef, remoteSha]) => ({
      localSha: localSha as string,
      remoteRef: remoteRef as string,
      remoteSha: remoteSha as string,
    }));
}

const isZero = (sha: string) => /^0+$/.test(sha);

/**
 * Decide whether a push may go ahead.
 * `isAncestor` answers "is the remote commit part of the local history?", and is false when the
 * remote commit is not known locally.
 */
export function checkPushedRefs(
  refs: readonly PushedRef[],
  isAncestor: (remoteSha: string, localSha: string) => boolean,
): Verdict {
  for (const ref of refs) {
    if (ref.remoteRef === `refs/heads/${PROTECTED}`) {
      return deny('pushToMain', `Pushes to \`${PROTECTED}\` are blocked. Open a pull request.`);
    }
    if (isZero(ref.localSha) || isZero(ref.remoteSha)) continue;
    if (!isAncestor(ref.remoteSha, ref.localSha)) {
      return deny(
        'forcePush',
        `This push would overwrite commits on \`${ref.remoteRef}\`. Run \`git fetch\`, merge the remote branch, and push again.`,
      );
    }
  }
  return OK;
}
