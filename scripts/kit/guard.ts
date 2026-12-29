/**
 * KC-001, KC-004, KC-109, KC-153, KC-157. Guard rules for shell commands and git pushes.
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
const MAX_GLOB = 1_000;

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
/** Commands to look for behind a wrapper. `find` is looked for apart, as it may run one of these. */
const COMMANDS = ['rm', 'git', 'gh', ...SHELLS];
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

const baseName = (word: string) => posix.basename(word);
const nameOf = (words: Word[]) => baseName(words[0]?.text ?? '');
const plain = (text: string): Word => ({ text, dynamic: false });

/** Whether `text` is one of these long options, with or without a value, or a short form of one. */
function isOption(text: string, ...names: string[]): boolean {
  const flag = text.split('=')[0] ?? '';
  return flag.length > 2 && flag.startsWith('--') && names.some((name) => name.startsWith(flag));
}

/**
 * Match a name against a shell glob, ignoring case because macOS does. Leans towards matching: a
 * `[...]` set matches any character, and so does a glob too long to compile safely match any name.
 */
function globMatches(glob: string, name: string): boolean {
  if (glob.length > MAX_GLOB) return true;
  const source = glob.replace(/\*+/g, '*').replace(/\[[^\]]*\]|[\s\S]/g, (part) => {
    if (part === '*') return '.*';
    if (part === '?' || part.length > 1) return '.';
    return part.replace(/[.+^${}()|[\]\\/]/, '\\$&');
  });
  return new RegExp(`^${source}$`, 'i').test(name);
}

/** Drop keywords, assignments and wrappers such as `sudo` from the front of a command. */
function unwrap(command: Word[], names: readonly string[] = COMMANDS): Word[] {
  let i = 0;
  while (i < command.length) {
    const text = (command[i] as Word).text;
    if (KEYWORDS.has(text) || ASSIGNMENT.test(text)) {
      i++;
    } else if (WRAPPERS.has(baseName(text))) {
      i++;
      // Skip the wrapper's own flags up to the first known command, so `xargs -n 1 rm` works.
      const known = command.findIndex((w, at) => at >= i && names.includes(baseName(w.text)));
      if (known !== -1) i = known;
      else while (command[i]?.text.startsWith('-')) i++;
    } else {
      break;
    }
  }
  return command.slice(i);
}

interface ScriptContext extends GuardContext {
  /** The whole command names a GraphQL merge. The query may be in a heredoc or a variable. */
  namesMerge: boolean;
  /** The same for a GraphQL mutation that moves, writes to or deletes a branch. */
  namesBranchChange: boolean;
  /** The same for a GraphQL mutation that changes the protection of a branch. */
  namesProtectionChange: boolean;
}

/** Decide whether a shell command may run. */
export function checkCommand(command: string, context: GuardContext): Verdict {
  const names = {
    namesMerge: MERGE_MUTATION.test(command),
    namesBranchChange: BRANCH_MUTATION.test(command),
    namesProtectionChange: PROTECTION_MUTATION.test(command),
  };
  return checkScript(command, { ...context, ...names }, 0);
}

const nestedTooDeeply = () =>
  deny('guardBypass', 'This command nests shells too deeply to check. Run it in steps.');

function checkScript(script: string, context: ScriptContext, depth: number): Verdict {
  if (depth > MAX_DEPTH) return nestedTooDeeply();
  const { commands, nested } = parseShell(script);
  let cwd: string | undefined = context.cwd;
  for (const raw of commands) {
    const words = unwrap(raw);
    const name = nameOf(words);
    const args = words.slice(1);
    if (name === 'cd') {
      cwd = changeDir(cwd, args, context.home);
    } else if (name === 'pushd') {
      const target = args[0];
      // Without a directory, `pushd` moves around a stack that is not known here.
      const known = target !== undefined && !/^[-+]/.test(target.text);
      cwd = known ? changeDir(cwd, args, context.home) : undefined;
    } else if (name === 'popd') {
      cwd = undefined;
    }
    const verdict = checkSimpleCommand(raw, cwd, context, depth);
    if (!verdict.ok) return verdict;
  }
  for (const inner of nested) {
    const verdict = checkScript(inner, context, depth + 1);
    if (!verdict.ok) return verdict;
  }
  return OK;
}

/** Check one command, with its wrappers still on. */
function checkSimpleCommand(
  raw: Word[],
  cwd: string | undefined,
  context: ScriptContext,
  depth: number,
): Verdict {
  if (depth > MAX_DEPTH) return nestedTooDeeply();
  // As well as the checks below, not instead of them: `sudo find x -exec rm …` is both.
  const find = unwrap(raw, ['find']);
  if (nameOf(find) === 'find') {
    const wrappers = raw.slice(0, raw.length - find.length);
    const verdict = checkFind(find.slice(1), cwd, context, runsXargs(wrappers), depth);
    if (!verdict.ok) return verdict;
  }
  const words = unwrap(raw);
  const name = nameOf(words);
  const args = words.slice(1);
  if (name === 'git') return checkGit(args, cwd, context);
  if (name === 'rm') return checkRemove(args, cwd, context, runsXargs(raw));
  if (name === 'gh') return checkGh(args, context);
  const script = scriptOf(words);
  if (script === undefined) return OK;
  return checkScript(script, { ...context, cwd: cwd ?? '/' }, depth + 1);
}

const runsXargs = (words: Word[]) => words.some((w) => baseName(w.text) === 'xargs');

/** The script that `sh -c` or `eval` runs. */
function scriptOf(words: Word[]): string | undefined {
  const name = nameOf(words);
  const args = words.slice(1);
  if (name === 'eval') return args.map((a) => a.text).join(' ');
  if (!SHELLS.has(name)) return undefined;
  const flag = args.findIndex((a) => /^-[a-z]*c$/.test(a.text));
  return flag === -1 ? undefined : args[flag + 1]?.text;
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
  if (sub === 'config' && (isHooksPathWrite(texts) || dropsCoreSection(texts))) {
    return hooksPathDenied();
  }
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

/** Whether `git config` removes or renames the section that holds `core.hooksPath`. */
function dropsCoreSection(texts: string[]): boolean {
  const names: string[] = [];
  let changesSection = false;
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i] as string;
    if (!text.startsWith('-')) names.push(text);
    else if (isOption(text, '--remove-section', '--rename-section')) changesSection = true;
    else if (takesConfigValue(text)) i++;
  }
  // Newer versions of git also take the action as a word: `git config remove-section core`.
  if (!changesSection && /^(?:remove|rename)-section$/.test(names[0] ?? '')) {
    changesSection = true;
    names.shift();
  }
  return changesSection && names[0]?.toLowerCase() === 'core';
}

const takesConfigValue = (text: string) =>
  /^-\w*f$/.test(text) ||
  (!text.includes('=') &&
    isOption(text, '--file', '--blob', '--type', '--default', '--value', '--comment', '--url'));

const PUSH_FLAGS_WITH_VALUE = new Set([
  '-o',
  '--push-option',
  '--repo',
  '--receive-pack',
  '--exec',
]);

const forceDenied = () =>
  deny(
    'forcePush',
    'Force pushes are blocked. To update a pushed branch, merge `origin/main` into it and push normally.',
  );
const mainDenied = () =>
  deny(
    'pushToMain',
    `Pushes to \`${PROTECTED}\` are blocked. Push a \`<lane>/KC-nnn-short-name\` branch and open a draft PR.`,
  );

function checkPush(args: Word[], dir: string | undefined, context: GuardContext): Verdict {
  const force = forceDenied();
  const main = mainDenied();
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

const mergeDenied = () => deny('mergePullRequest', 'Only the owner merges pull requests.');

function checkGh(args: Word[], context: ScriptContext): Verdict {
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const text = (args[i] as Word).text;
    if (text === '-R' || text === '--repo') i++;
    else if (!text.startsWith('-')) {
      if (positional.length === 0 && text === 'api') return checkGhApi(args.slice(i + 1), context);
      positional.push(text);
    }
  }
  return positional[0] === 'pr' && positional[1] === 'merge' ? mergeDenied() : OK;
}

/** Options of `gh api` that take a value. `-i` takes none, and may stand before a short one. */
const API_OPTION =
  /^(?:-i*([XfFHqtp])=?|--(method|field|raw-field|input|header|jq|template|preview|cache|hostname)(?:=|$))/;
const API_BODY = new Set(['f', 'F', 'field', 'raw-field', 'input']);
const GRAPHQL = /(?:^|\/)graphql\/?$/i;
const MERGE_MUTATION = /mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch/;
/** All of them are blocked: the branch can be an id or a variable, so it may be `main`. */
const BRANCH_MUTATION = /\b(?:createCommitOnBranch|updateRefs?|deleteRef)\b/;
const PROTECTION_MUTATION =
  /\b(?:create|update|delete)(?:BranchProtectionRule|RepositoryRuleset)\b/;

function checkGhApi(args: Word[], context: ScriptContext): Verdict {
  const endpoints: string[] = [];
  const fields: string[] = [];
  let method = '';
  let hasBody = false;
  for (let i = 0; i < args.length; i++) {
    const text = (args[i] as Word).text;
    const option = API_OPTION.exec(text);
    if (option) {
      const name = option[1] ?? option[2] ?? '';
      const attached = text.slice(option[0].length);
      const value = attached || text.endsWith('=') ? attached : args[++i]?.text;
      if (name === 'X' || name === 'method') method = (value ?? '').toUpperCase();
      if (API_BODY.has(name)) {
        hasBody = true;
        if (name !== 'input') fields.push(value ?? '');
      }
    } else if (!text.startsWith('-')) {
      endpoints.push(text.split(/[?#]/)[0] ?? '');
    }
  }
  method ||= hasBody ? 'POST' : 'GET';
  // Matched on the end, because any part before it may be a variable.
  const merges = endpoints.some(
    (path) =>
      (method === 'PUT' && /(?:^|\/)pulls\/[^/]*\/merge\/?$/i.test(path)) ||
      (method === 'POST' && /\/merges\/?$/i.test(path) && /(?:^|\/)repos\//i.test(path)) ||
      (GRAPHQL.test(path) && (context.namesMerge || args.some((a) => MERGE_MUTATION.test(a.text)))),
  );
  if (merges) return mergeDenied();
  return method === 'GET' ? OK : checkApiBranch(endpoints, fields, args, context);
}

/** Changes to a branch through the API, which the `pre-push` hook never sees. */
function checkApiBranch(
  endpoints: string[],
  fields: string[],
  args: Word[],
  context: ScriptContext,
): Verdict {
  const branch = fields.find((field) => field.startsWith('branch='))?.slice('branch='.length);
  const changesMain = endpoints.some(
    (path) =>
      /(?:^|\/)git\/refs\/heads\/main\/?$/.test(path) ||
      /(?:^|\/)branches\/main\/rename\/?$/.test(path) ||
      // GitHub commits a file to the default branch unless another one is named.
      (/(?:^|\/)contents\//.test(path) && (branch === undefined || namesMain(branch))) ||
      (GRAPHQL.test(path) &&
        (context.namesBranchChange || args.some((a) => BRANCH_MUTATION.test(a.text)))),
  );
  if (changesMain) return mainDenied();
  const changesProtection = endpoints.some(
    (path) =>
      /(?:^|\/)branches\/[^/]+\/protection(?:\/|$)/.test(path) ||
      /(?:^|\/)rulesets(?:\/[^/]+)?\/?$/.test(path) ||
      (GRAPHQL.test(path) &&
        (context.namesProtectionChange || args.some((a) => PROTECTION_MUTATION.test(a.text)))),
  );
  if (changesProtection) {
    return deny('guardBypass', 'Only the owner changes the protection of branches on GitHub.');
  }
  const forces = fields.includes('force=true');
  return forces && endpoints.some((path) => /(?:^|\/)git\/refs\/heads\//.test(path))
    ? forceDenied()
    : OK;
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

/** Part of a find expression, as far as it matters for what a delete reaches. */
type FindStep = '(' | ')' | '!' | 'or' | 'delete' | 'other' | FindTest;

interface FindTest {
  test: string;
  pattern: Word | undefined;
}

interface Find {
  starts: Word[];
  steps: FindStep[];
  /** What -exec and the like run. */
  commands: Word[][];
}

/** Options that may stand before the start paths, on Linux or macOS. */
const FIND_OPTION = /^-(?:[HLPEXdsxfD]+|O\d|-)$/;
const FIND_OPERATORS = new Map<string, FindStep>([
  ['(', '('],
  [')', ')'],
  ['!', '!'],
  ['-not', '!'],
  ['-o', 'or'],
  ['-or', 'or'],
  [',', 'or'],
  ['-delete', 'delete'],
]);
const FIND_TEST = /^-i?(?:name|path)$/;
/**
 * These also take a pattern, but don't count as a test that narrows a delete. What a regular expression
 * can match is too hard to tell.
 */
const FIND_OTHER_PATTERN = /^-i?(?:wholename|lname|regex)$/;

function parseFind(args: Word[]): Find {
  const starts: Word[] = [];
  const steps: FindStep[] = [];
  const commands: Word[][] = [];
  let i = 0;
  for (; i < args.length; i++) {
    const word = args[i] as Word;
    if (FIND_OPTION.test(word.text)) continue;
    if (word.text.startsWith('-') || FIND_OPERATORS.has(word.text)) break;
    starts.push(word);
  }
  for (; i < args.length; i++) {
    const { text } = args[i] as Word;
    if (FIND_TEST.test(text)) {
      steps.push({ test: text, pattern: args[++i] });
    } else if (/^-(?:exec|ok)(?:dir)?$/.test(text)) {
      const end = endOfExec(args, i + 1);
      const command = args.slice(i + 1, end);
      commands.push(command);
      steps.push(runsRemove(command, 0) ? 'delete' : 'other');
      i = end;
    } else {
      if (FIND_OTHER_PATTERN.test(text)) i++;
      steps.push(FIND_OPERATORS.get(text) ?? 'other');
    }
  }
  return { starts: starts.length > 0 ? starts : [plain('.')], steps, commands };
}

/** Index of the `;`, or of the `+` after `{}`, that ends the command starting at `from`. */
function endOfExec(args: Word[], from: number): number {
  let i = from;
  while (i < args.length) {
    const text = args[i]?.text;
    if (text === ';' || (text === '+' && args[i - 1]?.text === '{}')) break;
    i++;
  }
  return i;
}

/** Whether a command is `rm`, or a shell whose script runs it. */
function runsRemove(command: Word[], depth: number): boolean {
  if (depth > MAX_DEPTH) return true;
  const words = unwrap(command);
  if (nameOf(words) === 'rm') return true;
  const script = scriptOf(words);
  return script !== undefined && scriptRunsRemove(script, depth + 1);
}

function scriptRunsRemove(script: string, depth: number): boolean {
  if (depth > MAX_DEPTH) return true;
  const { commands, nested } = parseShell(script);
  return (
    commands.some((command) => runsRemove(command, depth)) ||
    nested.some((inner) => scriptRunsRemove(inner, depth + 1))
  );
}

function checkFind(
  args: Word[],
  cwd: string | undefined,
  context: ScriptContext,
  fromXargs: boolean,
  depth: number,
): Verdict {
  const { starts, steps, commands } = parseFind(args);
  if (steps.includes('delete')) {
    const isRoot = (word: Word) =>
      isWorktreeRoot(resolvePath(word, cwd, context.home), context.worktreeRoots);
    const roots = [...new Set(starts.filter(isRoot).map((word) => word.text))];
    const narrowed = !fromXargs && isNarrowed(steps, roots);
    const targets = narrowed ? starts.filter((word) => !isRoot(word)) : starts;
    const verdict = checkRemove([plain('-r'), plain('--'), ...targets], cwd, context, fromXargs);
    if (!verdict.ok) return verdict;
  }
  for (const command of commands) {
    const verdict = checkSimpleCommand(withoutFound(command), cwd, context, depth + 1);
    if (!verdict.ok) return verdict;
  }
  return OK;
}

/** Drop the found paths (`{}`) from an `rm`: the start paths answer for them. */
function withoutFound(command: Word[]): Word[] {
  if (nameOf(unwrap(command)) !== 'rm') return command;
  return command.filter(({ text }) => !text.startsWith('{}') || text.includes('..'));
}

const isWorktreeRoot = (path: string | undefined, roots: readonly string[]) =>
  path !== undefined &&
  roots.some((root) => pathParts(root).join('/') === pathParts(path).join('/'));

/**
 * Whether every branch of a find expression has a test that keeps it away from git's data and other
 * worktrees, and every delete comes after one: `find . -delete -name x` deletes everything.
 */
function isNarrowed(steps: FindStep[], starts: string[]): boolean {
  interface Group {
    negated: boolean;
    /** A test before the group narrows it. */
    outside: boolean;
    /** Every finished branch is narrowed. */
    branches: boolean;
    /** The current branch is narrowed. */
    current: boolean;
  }
  const top: Group = { negated: false, outside: false, branches: true, current: false };
  const outer: Group[] = [];
  let group = top;
  let negated = false;
  for (const step of steps) {
    if (step === '(') {
      outer.push(group);
      const outside = group.outside || group.current;
      group = { negated, outside, branches: true, current: false };
    } else if (step === ')') {
      const narrowed = !group.negated && group.branches && group.current;
      group = outer.pop() ?? top;
      if (narrowed) group.current = true;
    } else if (step === 'or') {
      group.branches &&= group.current;
      group.current = false;
    } else if (step === 'delete') {
      if (!group.current && !group.outside) return false;
    } else if (typeof step === 'object' && !negated && testNarrows(step, starts)) {
      group.current = true;
    }
    negated = step === '!';
  }
  return group === top && top.branches && top.current;
}

/** Whether a test can't match git's data, the other worktrees or the start path itself. */
function testNarrows({ test, pattern }: FindTest, starts: string[]): boolean {
  // An unknown pattern could match anything.
  if (pattern === undefined || pattern.dynamic) return false;
  const glob = pattern.text.replaceAll('\\', '');
  if (test.endsWith('name')) {
    const names = ['.git', '.worktrees', ...starts.map(baseName)];
    return !names.some((name) => globMatches(glob, name));
  }
  // In a path, `*` also matches `/`, so what follows the first one says little.
  const star = glob.indexOf('*');
  const head = star === -1 ? glob : glob.slice(0, star + 1);
  return !starts.some((start) => {
    const root = start.replace(/(?<!\/)\/+$/, '') || '.';
    const depth = root.split('/').length + 1;
    const top = head.split('/').slice(0, depth).join('/');
    return (
      globMatches(head, root) ||
      globMatches(top, `${root}/.git`) ||
      globMatches(top, `${root}/.worktrees`)
    );
  });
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
