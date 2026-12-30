/**
 * KC-292. `koala connect codex`: sets Codex up for this project, as the quick start's steps do by
 * hand. It adds koalacode's hooks to `<project>/.codex/hooks.json` and its MCP server to
 * `<project>/.codex/config.toml`, from the templates in `packages/adapter-codex/templates` (D-211).
 *
 * Purity: I/O. Runs git, to find the project and to ask whether it ignores `.codex/`. It never
 * starts Codex and never opens Codex's own folder, its settings or its sign-in.
 * Reads: PATH, this checkout's Codex templates, and the project's `.codex/hooks.json` and
 * `.codex/config.toml`, which it also writes.
 *
 * A member's own entries are never dropped, changed or reordered. When koala cannot be sure that a
 * file merges cleanly, it leaves that file as it is and prints what to add by hand.
 */
import { randomUUID } from 'node:crypto';
import {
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
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import type { Context, Outcome } from './cli.ts';
import { findProgram, runProgram } from './config/tool.ts';
import { type CliError, EXIT, localError, printable } from './errors.ts';
import { bullets } from './setup.ts';

const DEFAULT_TEMPLATES = fileURLToPath(new URL('../../adapter-codex/templates/', import.meta.url));

/** The programs the templates start. Codex finds them on PATH, as koala does. */
export const PROGRAMS = ['koalacode-codex-hook', 'koalacode-mcp'] as const;
const HOOK_PROGRAM = PROGRAMS[0];

export const BEGIN =
  '# koalacode begin: added by `koala connect codex`. Delete through "koalacode end".';
export const END = '# koalacode end';
const REVIEWER = 'approvals_reviewer = "user"';
/** The member approves stored text themselves (docs/platform/codex.md, Tool approval). */
export const TOP_BLOCK = `${BEGIN}\n${REVIEWER}\n${END}\n`;

const HOOKS_FILE = join('.codex', 'hooks.json');
const GIT_MS = 30_000;
const CONFIG_FILE = join('.codex', 'config.toml');

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The hook template's groups, by event, and the MCP template's text. */
export interface Templates {
  hooks: Record<string, unknown[]>;
  hooksText: string;
  config: string;
}

/** This checkout's templates, when the hook template is the shape koala knows how to merge. */
export function readTemplates(root = DEFAULT_TEMPLATES): Templates | undefined {
  try {
    const hooksText = readFileSync(join(root, 'hooks.json'), 'utf8');
    const config = readFileSync(join(root, 'config.toml'), 'utf8');
    const parsed = parseJson(hooksText);
    if (!isObject(parsed) || !isObject(parsed['hooks'])) return undefined;
    const hooks: Record<string, unknown[]> = {};
    for (const [event, groups] of Object.entries(parsed['hooks'])) {
      if (!Array.isArray(groups) || groups.length === 0) return undefined;
      hooks[event] = groups;
    }
    if (Object.keys(hooks).length === 0 || !config.includes('[mcp_servers.koalacode]')) {
      return undefined;
    }
    return { hooks, hooksText, config };
  } catch {
    return undefined;
  }
}

/** What koala will do with one file. */
export type Plan =
  | { action: 'create'; text: string }
  | { action: 'merge'; text: string; adds: string[]; reformats: boolean }
  | { action: 'same' }
  /** koala cannot merge it with certainty, so a person does. */
  | { action: 'manual'; why: string; lines: string };

/** JSON text without the whitespace between tokens, so two texts can be compared exactly. */
export function minify(text: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (const character of text) {
    if (inString) {
      out += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
      out += character;
    } else if (!/[ \t\n\r]/.test(character)) {
      out += character;
    }
  }
  return out;
}

const mentionsHook = (group: unknown): boolean => JSON.stringify(group).includes(HOOK_PROGRAM);

/**
 * The hooks file with koalacode's groups added at the end of each event's list. Its own entries
 * keep their order. A koalacode entry that differs from the template's, or a file that would not
 * come back exactly as it is, stops the merge.
 */
export function planHooks(existing: string | undefined, templates: Templates): Plan {
  if (existing === undefined) return { action: 'create', text: templates.hooksText };
  const manual = (why: string): Plan => ({ action: 'manual', why, lines: templates.hooksText });
  const parsed = parseJson(existing);
  if (parsed === undefined) return manual('it is not valid JSON');
  if (minify(existing) !== JSON.stringify(parsed)) {
    return manual(
      'koala could not rewrite it without changing something in it, such as a repeated key',
    );
  }
  if (!isObject(parsed)) return manual('it is not a JSON object');
  const hooks = parsed['hooks'] ?? {};
  if (!isObject(hooks)) return manual('its `hooks` is not an object');
  const merged: Record<string, unknown> = { ...hooks };
  const adds: string[] = [];
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) return manual(`its \`hooks.${printable(event)}\` is not a list`);
    const ours = templates.hooks[event] ?? [];
    for (const group of groups) {
      if (mentionsHook(group) && !ours.some((mine) => isDeepStrictEqual(mine, group))) {
        return manual(`it has a ${HOOK_PROGRAM} entry that differs from koala's`);
      }
    }
  }
  for (const [event, groups] of Object.entries(templates.hooks)) {
    const current = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    const missing = groups.filter(
      (group) => !current.some((each) => isDeepStrictEqual(each, group)),
    );
    if (missing.length === 0) continue;
    merged[event] = [...current, ...missing];
    adds.push(event);
  }
  if (adds.length === 0) return { action: 'same' };
  const text = `${JSON.stringify({ ...parsed, hooks: merged }, null, 2)}\n`;
  const reformats = existing.replace(/\n$/, '') !== JSON.stringify(parsed, null, 2);
  return { action: 'merge', text, adds, reformats };
}

/** Lines that are not blank and not whole-line comments. */
const settings = (text: string) =>
  text.split('\n').filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));

/** A table header such as `[a.b]` or `[[a]]`, without a comma, which would mean a list. */
const HEADER = /^\s*\[\[?[^[\],]+\]\]?\s*(#.*)?$/;

/** A `key = value` line or a table header: anything else is part of a value over several lines. */
const oneLine = (line: string) =>
  line.trimStart().startsWith('[') ? HEADER.test(line) : line.includes('=');

/**
 * The config with `approvals_reviewer = "user"` in a marked block at the top, where top-level keys
 * go, and the MCP template in a marked block at the end. A file that already names koalacode, sets
 * another reviewer at the top level, or has a value over several lines is left for a person.
 */
export function planConfig(existing: string | undefined, templates: Templates): Plan {
  const serverBlock = `${BEGIN}\n${templates.config.trimEnd()}\n${END}\n`;
  if (existing === undefined) return { action: 'create', text: `${TOP_BLOCK}\n${serverBlock}` };
  const lines = `At the top, before any [table]:\n${REVIEWER}\n\nAt the end:\n${templates.config}`;
  const manual = (why: string): Plan => ({ action: 'manual', why, lines: lines.trimEnd() });
  if (existing.includes('\uFFFD') || existing.startsWith('\uFEFF')) {
    return manual('it is not plain UTF-8 text');
  }
  if (existing.includes("'''") || existing.includes('"""')) {
    return manual('it has a multi-line string, which koala does not read');
  }
  if (settings(existing).some((line) => !oneLine(line))) {
    return manual('it has a value over several lines, which koala does not read');
  }
  const hasTop = existing.startsWith(TOP_BLOCK);
  const outside = hasTop ? existing.slice(TOP_BLOCK.length) : existing;
  const hasServer = outside.includes(serverBlock);
  const rest = outside.replace(serverBlock, '');
  if (rest.includes(BEGIN) || rest.includes(END)) {
    return manual('a block that koala added was changed or moved');
  }
  const kept = settings(rest);
  const handMade = rest.includes(templates.config.trimEnd());
  if (!hasServer && !handMade && kept.some((line) => /koalacode/i.test(line))) {
    return manual("it already has koalacode settings that differ from koala's");
  }
  const firstTable = kept.findIndex((line) => line.trimStart().startsWith('['));
  const top = firstTable === -1 ? kept : kept.slice(0, firstTable);
  const reviewer = top.filter((line) => /^\s*["']?approvals_reviewer["']?\s*=/.test(line));
  if (reviewer.some((line) => !/^\s*approvals_reviewer\s*=\s*"user"\s*(#.*)?$/.test(line))) {
    return manual('it sets `approvals_reviewer` to something other than "user"');
  }
  if (top.some((line) => /^\s*["']?mcp_servers["']?\s*[.=]/.test(line))) {
    return manual('it sets `mcp_servers` as a key, so koala cannot add a table to it');
  }
  const addTop = !hasTop && reviewer.length === 0;
  const addServer = !hasServer && !handMade;
  if (!addTop && !addServer) return { action: 'same' };
  const ending = existing === '' || existing.endsWith('\n') ? '' : '\n';
  const text = [
    addTop ? `${TOP_BLOCK}\n` : '',
    existing,
    ending,
    addServer ? `\n${serverBlock}` : '',
  ].join('');
  const adds = [...(addTop ? [REVIEWER] : []), ...(addServer ? ['[mcp_servers.koalacode]'] : [])];
  return { action: 'merge', text, adds, reformats: false };
}

const HOOKS_OFF = /^\s*(features\.)?hooks\s*=\s*false\b/;

/** Whether the project's config turns hooks off. */
export const hooksOff = (config: string | undefined) =>
  config !== undefined && settings(config).some((line) => HOOKS_OFF.test(line));

const failure = (code: string, message: string, next: string, exit: number): Outcome => ({
  ok: false,
  error: { code, params: {}, message, next, exit } satisfies CliError,
});

interface Project {
  root: string;
  git: string;
  /** A linked worktree can read its hooks from the main checkout's folder (platform notes). */
  linked: boolean;
}

function findProject(context: Context): Project | CliError {
  const git = findProgram('git', context.env);
  if (!git) return localError('gitUnavailable');
  const args = [
    'rev-parse',
    '--path-format=absolute',
    '--show-toplevel',
    '--git-dir',
    '--git-common-dir',
  ];
  const ran = runProgram(git, args, context.env, { cwd: context.cwd, timeoutMs: GIT_MS });
  const [top, dir, common] = ran.stdout.split('\n');
  if (ran.status !== 0 || !top || !dir || !common) return localError('notARepository');
  const root = realpathSync(top);
  const linked = dir !== common;
  return { root, git, linked };
}

/** `true` when git ignores both files, `false` when it does not, `null` when git cannot say. */
function ignored(project: Project, env: NodeJS.ProcessEnv): boolean | null {
  const args = ['check-ignore', '--', HOOKS_FILE, CONFIG_FILE];
  const ran = runProgram(project.git, args, env, { cwd: project.root, timeoutMs: GIT_MS });
  if (ran.status === 1) return false;
  if (ran.status !== 0) return null;
  const listed = ran.stdout.split('\n');
  return listed.includes(HOOKS_FILE) && listed.includes(CONFIG_FILE);
}

type Found =
  { state: 'missing' } | { state: 'unsafe' } | { state: 'read'; text: string; mode: number };

function readTarget(path: string): Found {
  const found = stat(path);
  if (!found) return { state: 'missing' };
  if (!found.isFile()) return { state: 'unsafe' };
  return { state: 'read', text: readFileSync(path, 'utf8'), mode: found.mode & 0o777 };
}

/**
 * Replaces the file in one step, through a new file next to it. A file that was there keeps its
 * mode. A new one gets the mode the umask gives, as the project's other files do.
 */
function writeTarget(path: string, text: string, mode: number | undefined): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = openSync(temporary, 'wx', mode ?? 0o666);
  try {
    if (mode !== undefined) fchmodSync(file, mode);
    writeFileSync(file, text);
  } catch (error) {
    closeSync(file);
    rmSync(temporary, { force: true });
    throw error;
  }
  closeSync(file);
  renameSync(temporary, path);
}

interface Target {
  name: string;
  path: string;
  found: Found;
  plan: Plan;
}

export interface CodexOptions {
  /** The flag that answers the question: `yes` for the command, `connect` in `koala join`. */
  flag: string;
  /** Tests point this at other templates. */
  templates?: string;
}

const TRACKED =
  'Git does not ignore .codex/, so these files can be committed and shared. They hold no token and no path of this computer, only the names of commands on PATH.';
const LINKED =
  'This is a linked git worktree. Codex may read the hooks from the main checkout instead, so run `koala connect codex` there too.';
const OFF = '.codex/config.toml turns hooks off, so Codex will not run the koalacode hooks.';
const NEXT =
  'Next: start Codex in this project, trust the project if it asks, and run /hooks. Codex skips new or changed hooks until you review them there, so review and accept the ten koalacode-codex-hook commands. Use interactive approvals: with `approval_policy = "never"` or full access the room cannot ask you before stored text is posted.';
export const UNDO_CODEX =
  'To undo it, delete each block from `# koalacode begin` to `# koalacode end` in .codex/config.toml, and the koalacode-codex-hook entries from .codex/hooks.json.';

function describePlan(target: Target): string {
  const { plan, name } = target;
  switch (plan.action) {
    case 'create':
      return `Create ${name}:\n${plan.text.trimEnd()}`;
    case 'merge':
      return `Add to ${name}: ${plan.adds.join(', ')}. The rest stays as it is, in the same order${plan.reformats ? ', written as two-space JSON' : ''}.`;
    case 'same':
      return `${name} already has what koala adds.`;
    case 'manual':
      return `${name} is left as it is, because ${plan.why}. Add this by hand:\n${plan.lines}`;
  }
}

/** A plan for output: never the text of a member's own file, which may hold their secrets. */
function shownPlan(plan: Plan) {
  if (plan.action !== 'merge') return plan;
  return { action: plan.action, adds: plan.adds, reformats: plan.reformats };
}

/** Sets Codex up for this project, or says why not. Running it again changes nothing. */
export async function connectCodex(context: Context, options: CodexOptions): Promise<Outcome> {
  const templates = readTemplates(options.templates);
  if (!templates) {
    return failure(
      'templateMissing',
      "This koalacode checkout's Codex templates are missing or incomplete.",
      'Run `git status` and `npm ci` in the koalacode checkout, then try again.',
      EXIT.notSetUp,
    );
  }
  const dryRun = context.flags['dry-run'] === true;
  const codex = findProgram('codex', context.env);
  if (!codex && !dryRun) {
    return failure(
      'clientNotFound',
      'Codex was not found on PATH.',
      'Install Codex, check that it starts in this terminal, then try again. Nothing was changed.',
      EXIT.notSetUp,
    );
  }
  const absent = PROGRAMS.filter((name) => findProgram(name, context.env) === undefined);
  if (absent.length > 0 && !dryRun) {
    return failure(
      'adapterNotOnPath',
      `Codex would not find ${absent.map((name) => `\`${name}\``).join(' and ')} on PATH, so the koalacode hooks and tools would not start.`,
      "Put the koalacode checkout's node_modules/.bin on PATH, as docs/quickstart-codex.md shows, then try again. Nothing was changed.",
      EXIT.notSetUp,
    );
  }
  const project = findProject(context);
  if ('code' in project) return { ok: false, error: project };
  const folder = join(project.root, '.codex');
  const folderStat = stat(folder);
  if (folderStat && !folderStat.isDirectory()) {
    return failure(
      'unsafePath',
      `${printable(folder)} is a link or not a folder, so koala does not write in it.`,
      'Make .codex a plain folder in the project, or set Codex up by hand as docs/quickstart-codex.md shows. Nothing was changed.',
      EXIT.notSetUp,
    );
  }
  const targets: Target[] = [];
  for (const [name, plan] of [
    [HOOKS_FILE, planHooks],
    [CONFIG_FILE, planConfig],
  ] as const) {
    const path = join(project.root, name);
    const found = readTarget(path);
    if (found.state === 'unsafe') {
      return failure(
        'unsafePath',
        `${printable(path)} is a link or not a file, so koala does not write it.`,
        'Make it a plain file, or set Codex up by hand as docs/quickstart-codex.md shows. Nothing was changed.',
        EXIT.notSetUp,
      );
    }
    const text = found.state === 'read' ? found.text : undefined;
    targets.push({ name, path, found, plan: plan(text, templates) });
  }
  const gitIgnores = ignored(project, context.env);
  const notes: string[] = [];
  if (gitIgnores === false) notes.push(TRACKED);
  if (project.linked) notes.push(LINKED);
  const config = targets[1]?.found;
  if (hooksOff(config?.state === 'read' ? config.text : undefined)) notes.push(OFF);
  const lines = targets.map(describePlan);
  const writes = targets.filter(({ plan }) => plan.action === 'create' || plan.action === 'merge');

  if (dryRun) {
    const text = [
      `Dry run: nothing was changed. In ${printable(project.root)}, koala connect codex would:`,
      bullets(lines),
    ];
    if (!codex) text.push('Codex was not found on PATH, so it would stop before this.');
    for (const name of absent) text.push(`${name} is not on PATH, so it would stop before this.`);
    return {
      ok: true,
      value: {
        client: 'codex',
        dryRun: true,
        project: project.root,
        files: targets.map(({ path, plan }) => ({ path, ...shownPlan(plan) })),
        gitIgnores,
        undo: UNDO_CODEX,
      },
      text: [...text, ...notes, UNDO_CODEX].join('\n'),
    };
  }

  if (writes.length > 0) {
    const agreed = await context.prompt.confirm(
      options.flag,
      [
        `To set up Codex for ${printable(project.root)}, koala will change only these files:`,
        bullets(lines),
        ...notes,
        'Set up Codex for this project?',
      ].join('\n'),
    );
    if (!agreed.ok) return agreed;
    if (!agreed.value) {
      return {
        ok: true,
        value: { client: 'codex', connected: false, changed: false, wrote: [] },
        text: 'Nothing was changed. Run `koala connect codex` when you want to set up Codex here.',
      };
    }
  }

  const wrote: string[] = [];
  for (const target of writes) {
    const { path, plan, found } = target;
    if (plan.action !== 'create' && plan.action !== 'merge') continue;
    const now = readTarget(path);
    const before = found.state === 'read' ? found.text : undefined;
    const still = now.state === 'read' ? now.text === before : now.state === found.state;
    const earlier =
      wrote.length === 0
        ? 'Nothing was changed.'
        : `It wrote ${wrote.map(printable).join(' and ')} first.`;
    if (!still) {
      return failure(
        'writeFailed',
        `${printable(path)} changed while koala was asking, so koala did not write it.`,
        `${earlier} Run \`koala connect codex\` again.`,
        EXIT.refused,
      );
    }
    try {
      mkdirSync(folder, { recursive: true });
      if (!stat(folder)?.isDirectory()) throw new Error('not a folder');
      writeTarget(path, plan.text, found.state === 'read' ? found.mode : undefined);
    } catch {
      return failure(
        'writeFailed',
        `koala could not write ${printable(path)}.`,
        `${earlier} Check that you can write in ${printable(folder)}, then run \`koala connect codex\` again.`,
        EXIT.refused,
      );
    }
    wrote.push(path);
  }

  const manual = targets.filter(({ plan }) => plan.action === 'manual');
  const connected = manual.length === 0;
  const changed = wrote.length > 0;
  const did = changed
    ? `Wrote ${wrote.map(printable).join(' and ')}.`
    : 'Nothing was changed: the project already has what koala adds.';
  const head = connected
    ? [changed ? 'Codex is set up for this project.' : 'Codex was already set up for this project.']
    : ['Codex is not fully set up for this project.'];
  return {
    ok: true,
    value: {
      client: 'codex',
      connected,
      changed,
      wrote,
      project: project.root,
      files: targets.map(({ path, plan }) => ({ path, action: plan.action })),
      gitIgnores,
      undo: UNDO_CODEX,
    },
    text: [...head, did, ...manual.map(describePlan), ...notes, NEXT, UNDO_CODEX].join('\n'),
    ...(connected ? {} : { exit: EXIT.notSetUp }),
  };
}
