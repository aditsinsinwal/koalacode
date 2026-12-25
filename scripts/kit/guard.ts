/**
 * KC-001. Guard rules for shell commands and git pushes.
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

/** Split a shell string into simple commands. Understands quotes, escapes and separators. */
export function parseShell(input: string): Parsed {
  const commands: Word[][] = [];
  const nested: string[] = [];
  let words: Word[] = [];
  let text = '';
  let started = false;
  let dynamic = false;

  const endWord = () => {
    if (started) words.push({ text, dynamic });
    text = '';
    started = false;
    dynamic = false;
  };
  const endCommand = () => {
    endWord();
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
      }
    } else if (c === "'") {
      const end = input.indexOf("'", i + 1);
      const stop = end === -1 ? input.length : end;
      text += input.slice(i + 1, stop);
      started = true;
      i = stop;
    } else if (c === '"') {
      started = true;
      for (i++; i < input.length && input[i] !== '"'; i++) {
        if (input[i] === '\\') text += input[++i] ?? '';
        else if (input[i] === '$' || input[i] === '`') i = substitution(i);
        else text += input[i];
      }
    } else if (c === '$' || c === '`') {
      i = substitution(i);
    } else if (c === '#' && !started) {
      while (i + 1 < input.length && input[i + 1] !== '\n') i++;
    } else if (c === '&' && (input[i - 1] === '>' || input[i + 1] === '>')) {
      // `2>&1` and `&>file` are redirections, not separators.
      text += c;
      started = true;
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
const WRAPPERS = new Set(['sudo', 'command', 'exec', 'nohup', 'env', 'xargs', 'nice', 'builtin']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

const baseName = (word: string) => posix.basename(word);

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
    } else if (word.text === '--git-dir' || word.text === '--work-tree') {
      i++;
    } else if (!word.text.startsWith('-')) {
      break;
    }
  }
  const sub = args[i]?.text;
  const rest = args.slice(i + 1);
  const texts = rest.map((a) => a.text);
  if (sub === 'reset' && texts.includes('--hard')) {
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
    else if (t === '--force' || /^--force-(with-lease|if-includes)/.test(t) || t === '--mirror')
      return force;
    else if (/^-[a-zA-Z]*f/.test(t)) return force;
    else if (t === '--no-verify')
      return deny('guardBypass', '`--no-verify` skips the push guard. Push without it.');
    else if (t === '--all' || t === '--branches') return main;
    else if (t === '--delete' || t === '-d') deleting = true;
    else if (PUSH_FLAGS_WITH_VALUE.has(t)) i++;
  }
  const refspecs = positional.slice(1);
  const branch = () => (dir === undefined ? undefined : context.branchOf(dir));
  if (refspecs.length === 0) return branch() === PROTECTED ? main : OK;
  for (const { text } of refspecs) {
    if (text.startsWith('+')) return force;
    const colon = text.lastIndexOf(':');
    let target = colon === -1 ? text : text.slice(colon + 1);
    if (!deleting && colon === -1 && (target === 'HEAD' || target === '@')) target = branch() ?? '';
    if (target === PROTECTED || target === `refs/heads/${PROTECTED}`) return main;
  }
  return OK;
}

function checkGh(args: Word[]): Verdict {
  const texts = args.map((a) => a.text);
  const pr = texts.indexOf('pr');
  if (pr !== -1 && texts[pr + 1] === 'merge') {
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
    else if (word.text === '--recursive' || /^-[a-zA-Z]*[rR]/.test(word.text)) recursive = true;
  }
  if (!recursive) return OK;
  if (fromXargs) {
    return deny(
      'removeOutsideWorktree',
      '`xargs rm -r` hides what is deleted. Name the paths, inside this repository’s worktrees.',
    );
  }
  for (const word of targets) {
    if (/^\d*>/.test(word.text)) continue;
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
        `\`${path}\` is not inside a worktree of this repository, so the recursive delete is blocked. Ask the owner. To remove a whole worktree, use \`git worktree remove\`.`,
      );
    }
  }
  return OK;
}

/** Strictly inside a root, and not git's own data. A root itself does not count. */
function isInsideWorktree(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => {
    const relative = posix.relative(root, path);
    if (relative === '' || relative.startsWith('..')) return false;
    // `*` directly under the root would delete the whole worktree.
    if (relative === '*') return false;
    return relative.split('/')[0] !== '.git';
  });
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
