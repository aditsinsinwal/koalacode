/**
 * KC-291. `koala connect claude-code`: installs the koalacode plugin in Claude Code for this user,
 * through Claude Code's own plugin commands, so that a plain `claude` loads it (D-210).
 *
 * Purity: I/O. Starts `claude` from an absolute PATH entry with a list of arguments, never through
 * a shell, and runs only `claude --version` and `claude plugin ...`, so it never starts a model
 * turn. Claude Code's own commands make every change. koalacode never opens Claude Code's settings,
 * its sign-in, or any other file of it.
 * Reads: PATH, the output of those commands, this checkout's plugin files and, only when Claude
 * Code reports that it loads a copy of the plugin, that copy's plugin files, to compare them.
 * KC-292 routes `koala connect codex` to codex-connect.ts.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Command, Context, Outcome } from './cli.ts';
import { connectCodex } from './codex-connect.ts';
import { findProgram, type Ran, runProgram } from './config/tool.ts';
import { type CliError, EXIT, printable, usageError } from './errors.ts';
import { bullets } from './setup.ts';

export const MARKETPLACE = 'koalacode';
export const PLUGIN = 'koala';
export const PLUGIN_ID = `${PLUGIN}@${MARKETPLACE}`;
/** `onFailure: "block"`, which fails a hook closed, needs this (platform notes §1). */
export const MIN_VERSION: readonly number[] = [2, 1, 295];
export const MIN_TEXT = MIN_VERSION.join('.');

/** Reading a list is quick. Adding and installing copy nothing for a local folder, but may wait. */
const READ_MS = 30_000;
const CHANGE_MS = 120_000;

/** The files a copy is compared on: the manifest and what the hooks and the MCP server run. */
const COMPARED = [
  '.claude-plugin/plugin.json',
  'hooks/hooks.json',
  'hooks/koala-hook.mjs',
  '.mcp.json',
];

const DEFAULT_ROOT = fileURLToPath(new URL('../../adapter-claude-code/', import.meta.url));

/** The folder with `.claude-plugin/marketplace.json`, and the plugin folder inside it. */
export interface Checkout {
  marketplace: string;
  plugin: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** This checkout's marketplace, when its manifest lists the plugin at `./plugin`. */
export function findCheckout(root = DEFAULT_ROOT): Checkout | undefined {
  try {
    const marketplace = realpathSync(root);
    const plugin = join(marketplace, 'plugin');
    const manifest = parseJson(
      readFileSync(join(marketplace, '.claude-plugin', 'marketplace.json'), 'utf8'),
    );
    if (!isObject(manifest) || manifest['name'] !== MARKETPLACE) return undefined;
    const entries: unknown[] = Array.isArray(manifest['plugins']) ? manifest['plugins'] : [];
    const listed = entries.some(
      (entry) => isObject(entry) && entry['name'] === PLUGIN && entry['source'] === './plugin',
    );
    if (!listed || !COMPARED.every((file) => isFile(join(plugin, file)))) return undefined;
    return { marketplace, plugin };
  } catch {
    return undefined;
  }
}

/** `2.1.358 (Claude Code)` gives `[2, 1, 358]`. */
export function parseVersion(text: string): number[] | undefined {
  const match = /^\s*(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?![\d.])/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function atLeast(version: readonly number[], floor: readonly number[]): boolean {
  for (let i = 0; i < floor.length; i++) {
    const part = version[i] ?? 0;
    const least = floor[i] ?? 0;
    if (part !== least) return part > least;
  }
  return true;
}

/** One entry of `claude plugin list --json`, with only the fields used here. */
export interface Installed {
  id: string;
  scope: string;
  enabled: boolean;
  installPath?: string;
  readFromFolder?: string;
  /** The project a `project` or `local` scope install belongs to. */
  projectPath?: string;
}

/** One entry of `claude plugin marketplace list --json`. */
export interface Marketplace {
  name: string;
  source: string;
  path?: string;
}

/** Entries without the documented fields are left out, never guessed at. */
export function parseInstalled(stdout: string): Installed[] | undefined {
  const value = parseJson(stdout);
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item): Installed[] => {
    if (!isObject(item)) return [];
    const { id, scope, enabled, installPath, readFromFolder, projectPath } = item;
    if (typeof id !== 'string' || typeof scope !== 'string' || typeof enabled !== 'boolean') {
      return [];
    }
    return [
      {
        id,
        scope,
        enabled,
        ...(typeof installPath === 'string' ? { installPath } : {}),
        ...(typeof readFromFolder === 'string' ? { readFromFolder } : {}),
        ...(typeof projectPath === 'string' ? { projectPath } : {}),
      },
    ];
  });
}

export function parseMarketplaces(stdout: string): Marketplace[] | undefined {
  const value = parseJson(stdout);
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item): Marketplace[] => {
    if (!isObject(item)) return [];
    const { name, source, path } = item;
    if (typeof name !== 'string' || typeof source !== 'string') return [];
    return [{ name, source, ...(typeof path === 'string' ? { path } : {}) }];
  });
}

const samePath = (a: string, b: string) => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

const sameFiles = (copy: string, plugin: string) =>
  COMPARED.every((file) => {
    try {
      return readFileSync(join(copy, file)).equals(readFileSync(join(plugin, file)));
    } catch {
      return false;
    }
  });

/** Where Claude Code loads `koala@koalacode` from, as `claude plugin list --json` reports it. */
export type PluginState =
  | { kind: 'missing' }
  /** Installed only for a project or a folder, which `koala connect` never does. */
  | { kind: 'notForUser'; installs: readonly Installed[] }
  | { kind: 'off'; scope: string }
  | { kind: 'here'; scope: string }
  /** Loaded in place, but from another folder, such as another checkout. */
  | { kind: 'elsewhere'; scope: string; folder: string }
  /** Copied to Claude Code's cache. `current` says whether its files match this checkout's. */
  | { kind: 'copy'; scope: string; folder: string; current: boolean }
  | { kind: 'unknown'; scope: string };

export function pluginState(entries: readonly Installed[], checkout: Checkout): PluginState {
  const mine = entries.filter((entry) => entry.id === PLUGIN_ID);
  const entry = mine.find((each) => each.scope === 'user');
  if (!entry) {
    return mine.length === 0 ? { kind: 'missing' } : { kind: 'notForUser', installs: mine };
  }
  const { scope } = entry;
  if (!entry.enabled) return { kind: 'off', scope };
  const folder = entry.readFromFolder ?? entry.installPath;
  if (folder === undefined || !isAbsolute(folder)) return { kind: 'unknown', scope };
  if (samePath(folder, checkout.plugin)) return { kind: 'here', scope };
  if (entry.readFromFolder !== undefined) return { kind: 'elsewhere', scope, folder };
  return { kind: 'copy', scope, folder, current: sameFiles(folder, checkout.plugin) };
}

/** Other enabled plugins named `koala`. Only one plugin of a name runs its hooks. */
export const namesakes = (entries: readonly Installed[]) =>
  entries
    .filter((each) => each.enabled && each.id !== PLUGIN_ID && each.id.startsWith(`${PLUGIN}@`))
    .map((each) => each.id);

/** A command as a person would type it. The quotes are for reading only: no shell runs it. */
export const shown = (args: readonly string[]) =>
  ['claude', ...args]
    .map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`))
    .map(printable)
    .join(' ');

export const VERSION_ARGS = ['--version'];
export const MARKETPLACES_ARGS = ['plugin', 'marketplace', 'list', '--json'];
export const PLUGINS_ARGS = ['plugin', 'list', '--json'];
export const INSTALL_ARGS = ['plugin', 'install', PLUGIN_ID, '--scope', 'user', '--json'];
export const addArgs = (checkout: Checkout) => [
  'plugin',
  'marketplace',
  'add',
  checkout.marketplace,
  '--scope',
  'user',
  '--json',
];
const UNINSTALL_ARGS = ['plugin', 'uninstall', PLUGIN_ID, '--scope', 'user'];
const REMOVE_ARGS = ['plugin', 'marketplace', 'remove', MARKETPLACE];
export const UNDO_TEXT = `To undo it, run \`${shown(UNINSTALL_ARGS)}\`, then \`${shown(REMOVE_ARGS)}\`.`;
const UNDO = [UNINSTALL_ARGS, REMOVE_ARGS].map((args) => ['claude', ...args]);
const RERUN = 'then run `koala connect claude-code` from this checkout.';
const RESTART =
  'Start a new Claude Code session, or run /reload-plugins in an open one, then run /hooks to see the koalacode hooks.';

/** What Claude Code said: the `message` of its `--json` result line, else its last line. */
function said(ran: Ran): string {
  const lines = `${ran.stdout}\n${ran.stderr}`.split('\n').filter((line) => line.trim() !== '');
  const result = parseJson(ran.stdout.trim().split('\n').at(-1) ?? '');
  const text =
    isObject(result) && typeof result['message'] === 'string' ? result['message'] : lines.at(-1);
  return text === undefined ? '' : printable(text.trim()).slice(0, 300);
}

const failure = (code: string, message: string, next: string, exit: number): Outcome => ({
  ok: false,
  error: { code, params: {}, message, next, exit } satisfies CliError,
});

export interface Client {
  program: string;
  run: (args: readonly string[], timeoutMs: number) => Ran;
}

/** Claude Code, found on an absolute PATH entry, run with a list of arguments and no shell. */
export function findClaude(env: NodeJS.ProcessEnv): Client | undefined {
  const program = findProgram('claude', env);
  if (program === undefined) return undefined;
  return { program, run: (args, timeoutMs) => runProgram(program, args, env, { timeoutMs }) };
}

export type VersionCheck =
  | { ok: true; version: string }
  | { ok: false; why: 'failed' | 'unreadable' }
  | { ok: false; why: 'old'; version: string };

export function checkVersion(claude: Client): VersionCheck {
  const ran = claude.run(VERSION_ARGS, READ_MS);
  if (ran.status !== 0) return { ok: false, why: 'failed' };
  const version = parseVersion(ran.stdout);
  if (!version) return { ok: false, why: 'unreadable' };
  const text = version.join('.');
  return atLeast(version, MIN_VERSION)
    ? { ok: true, version: text }
    : { ok: false, why: 'old', version: text };
}

export function listPlugins(claude: Client): Installed[] | undefined {
  const ran = claude.run(PLUGINS_ARGS, READ_MS);
  return ran.status === 0 ? parseInstalled(ran.stdout) : undefined;
}

/** An install's scope, and the project it belongs to when Claude Code names one. */
const scopeOf = ({ scope, projectPath }: Installed) =>
  `${printable(scope)} scope${projectPath === undefined ? '' : ` in ${printable(projectPath)}`}`;

/** Where the plugin loads from, in a sentence, and what to do when it is not this checkout. */
export function describeState(
  state: PluginState,
  checkout: Checkout,
): { connected: boolean; message: string; next?: string } {
  switch (state.kind) {
    case 'here':
      return {
        connected: true,
        message: `Claude Code loads the koalacode plugin (${PLUGIN_ID}, ${state.scope} scope) from this checkout: ${printable(checkout.plugin)}`,
      };
    case 'missing':
      return {
        connected: false,
        message: `The koalacode plugin (${PLUGIN_ID}) is not installed in Claude Code.`,
        next: 'Run `koala connect claude-code`, or start Claude Code with `--plugin-dir` as the quick start shows.',
      };
    case 'notForUser': {
      const where = state.installs.map(scopeOf).join(', ');
      return {
        connected: false,
        message: `The koalacode plugin (${PLUGIN_ID}) is installed in Claude Code only for a project, not for your user: ${where}.`,
        next: `Run \`koala connect claude-code\` to install it for your user. To remove a project install, run \`claude plugin uninstall ${PLUGIN_ID} --scope <scope>\` in that project.`,
      };
    }
    case 'off':
      return {
        connected: false,
        message: `The koalacode plugin (${PLUGIN_ID}) is installed in Claude Code but turned off.`,
        next: `Run \`claude plugin enable ${PLUGIN_ID}\`. If it stays off, a project's settings or your organization's turn it off.`,
      };
    case 'elsewhere':
      return {
        connected: false,
        message: `Claude Code loads the koalacode plugin from another folder, not from this checkout: ${printable(state.folder)}`,
        next: `If that is an old checkout, run \`${shown(REMOVE_ARGS)}\`, which also uninstalls the plugin, ${RERUN}`,
      };
    case 'copy':
      return {
        connected: false,
        message: state.current
          ? `Claude Code loads a copy of the koalacode plugin that does not follow this checkout and cannot start the koala MCP server: ${printable(state.folder)}`
          : `Claude Code loads a copy of the koalacode plugin that differs from this checkout, so it is probably older: ${printable(state.folder)}`,
        next: `Run \`${shown(REMOVE_ARGS)}\`, which also uninstalls that copy, ${RERUN}`,
      };
    case 'unknown':
      return {
        connected: false,
        message: `Claude Code lists the koalacode plugin (${PLUGIN_ID}) but does not say where it loads it from.`,
        next: 'Check that Claude Code is up to date, then run `koala doctor` again.',
      };
  }
}

export interface ConnectOptions {
  /** The flag that answers the question: `yes` for the command, `connect` in `koala join`. */
  flag: string;
  /** Tests point this at another adapter folder. */
  checkoutRoot?: string;
}

/** Connects Claude Code, or says why not. Running it again changes nothing that is already done. */
export async function connectClaudeCode(
  context: Context,
  options: ConnectOptions,
): Promise<Outcome> {
  const checkout = findCheckout(options.checkoutRoot);
  if (!checkout) {
    return failure(
      'pluginMissing',
      "This koalacode checkout's Claude Code plugin is missing or incomplete.",
      'Run `git status` and `npm ci` in the koalacode checkout, then try again.',
      EXIT.notSetUp,
    );
  }
  const add = addArgs(checkout);
  const claude = findClaude(context.env);

  if (context.flags['dry-run'] === true) {
    const plan: [string[], string][] = [
      [VERSION_ARGS, `checks for Claude Code ${MIN_TEXT} or later`],
      [MARKETPLACES_ARGS, 'looks for the koalacode marketplace'],
      [PLUGINS_ARGS, 'looks for the koala plugin'],
      [add, 'only when the marketplace is not there yet'],
      [INSTALL_ARGS, 'only when the plugin is not installed for your user yet'],
    ];
    return {
      ok: true,
      value: {
        client: 'claude-code',
        dryRun: true,
        program: claude?.program ?? null,
        commands: plan.map(([args]) => ['claude', ...args]),
        undo: UNDO,
      },
      text: [
        'Dry run: nothing was run and nothing was changed. koala connect claude-code would run, in order:',
        bullets(plan.map(([args, why]) => `${shown(args)}   (${why})`)),
        claude
          ? `Claude Code is ${printable(claude.program)}.`
          : 'Claude Code was not found on PATH, so these would not run.',
        UNDO_TEXT,
      ].join('\n'),
    };
  }

  if (!claude) {
    return failure(
      'clientNotFound',
      'Claude Code was not found on PATH.',
      `Install Claude Code ${MIN_TEXT} or later, check that \`claude --version\` works in this terminal, then try again.`,
      EXIT.notSetUp,
    );
  }
  const version = checkVersion(claude);
  if (!version.ok) {
    if (version.why === 'old') {
      return failure(
        'clientTooOld',
        `Claude Code ${version.version} is too old for koalacode, which needs ${MIN_TEXT} or later.`,
        'Update Claude Code, then try again. Nothing was changed.',
        EXIT.notSetUp,
      );
    }
    return failure(
      'clientFailed',
      `\`${shown(VERSION_ARGS)}\` did not print a version koalacode can read.`,
      'Check that `claude --version` works in this terminal, then try again. Nothing was changed.',
      EXIT.notSetUp,
    );
  }

  const listed = claude.run(MARKETPLACES_ARGS, READ_MS);
  const marketplaces = listed.status === 0 ? parseMarketplaces(listed.stdout) : undefined;
  if (!marketplaces) return unreadable(MARKETPLACES_ARGS, listed);
  const existing = marketplaces.find((each) => each.name === MARKETPLACE);
  if (
    existing &&
    (existing.source !== 'directory' ||
      existing.path === undefined ||
      !samePath(existing.path, checkout.marketplace))
  ) {
    const from = existing.path === undefined ? existing.source : printable(existing.path);
    return failure(
      'marketplaceTaken',
      `Claude Code already has a marketplace named ${MARKETPLACE} that is not this checkout: ${from}`,
      `If it is an old checkout, run \`${shown(REMOVE_ARGS)}\`, which also uninstalls its plugin, then try again. Nothing was changed.`,
      EXIT.notSetUp,
    );
  }
  const plugins = claude.run(PLUGINS_ARGS, READ_MS);
  const before = plugins.status === 0 ? parseInstalled(plugins.stdout) : undefined;
  if (!before) return unreadable(PLUGINS_ARGS, plugins);
  const installed = before.some((each) => each.id === PLUGIN_ID && each.scope === 'user');

  const steps = [...(existing ? [] : [add]), ...(installed ? [] : [INSTALL_ARGS])];
  if (steps.length === 0) return report(checkout, before, [], version.version);

  const agreed = await context.prompt.confirm(
    options.flag,
    [
      `To connect Claude Code ${version.version} to koalacode, koala will run Claude Code's own commands:`,
      bullets(steps.map(shown)),
      `They install the koalacode plugin for your user, so every new Claude Code session loads it from ${printable(checkout.plugin)}. In a repository that has not joined a room it does nothing.`,
      'Connect Claude Code?',
    ].join('\n'),
  );
  if (!agreed.ok) return agreed;
  if (!agreed.value) {
    return {
      ok: true,
      value: { client: 'claude-code', connected: false, changed: false, ran: [] },
      text: 'Nothing was changed. Run `koala connect claude-code` when you want to connect Claude Code.',
    };
  }

  const ran: string[][] = [];
  for (const args of steps) {
    const result = claude.run(args, CHANGE_MS);
    if (result.status !== 0) {
      const reply = said(result);
      const earlier =
        ran.length === 0
          ? 'Nothing was changed.'
          : `It ran ${ran.map((done) => `\`${shown(done)}\``).join(' and ')} first.`;
      return failure(
        'clientFailed',
        `\`${shown(args)}\` ${result.status === null ? 'did not finish' : 'failed'}${reply ? `: ${reply}` : '.'}`,
        `${earlier} Fix what Claude Code said, then run \`koala connect claude-code\` again. ${UNDO_TEXT}`,
        EXIT.refused,
      );
    }
    ran.push(args);
  }
  return report(checkout, listPlugins(claude), ran, version.version);
}

function unreadable(args: readonly string[], ran: Ran): Outcome {
  const reply = ran.status === 0 ? '' : said(ran);
  const what = ran.status === 0 ? 'printed something koalacode cannot read' : 'failed';
  return failure(
    'clientFailed',
    `\`${shown(args)}\` ${what}${reply ? `: ${reply}` : '.'}`,
    'Check that Claude Code is up to date and that this command works in your terminal, then try again. Nothing was changed.',
    EXIT.notSetUp,
  );
}

function report(
  checkout: Checkout,
  entries: Installed[] | undefined,
  ran: string[][],
  version: string,
): Outcome {
  const changed = ran.length > 0;
  const did = changed
    ? `Ran ${ran.map((args) => `\`${shown(args)}\``).join(' and ')}.`
    : 'Nothing was changed: the koalacode marketplace and plugin were already there.';
  if (!entries) {
    return {
      ok: true,
      value: { client: 'claude-code', connected: false, changed, ran, version },
      text: [
        did,
        `\`${shown(PLUGINS_ARGS)}\` did not answer, so koala cannot tell where Claude Code loads the plugin from. Run \`koala doctor\` to check.`,
        UNDO_TEXT,
      ].join('\n'),
      exit: EXIT.notSetUp,
    };
  }
  const state = pluginState(entries, checkout);
  const { connected, message, next } = describeState(state, checkout);
  const others = namesakes(entries);
  const clash =
    others.length === 0
      ? []
      : [
          `Another plugin named ${PLUGIN} is also on: ${others.map(printable).join(', ')}. Only one of them runs its hooks, so run \`claude plugin disable <id>\` for the other.`,
        ];
  const lines = connected
    ? [
        changed ? 'Claude Code is connected to koalacode.' : 'Claude Code was already connected.',
        did,
        message,
        `Next: ${RESTART} Keep this checkout where it is, and run \`npm ci\` in it after each pull: every session loads the plugin from it.`,
        ...clash,
        UNDO_TEXT,
      ]
    : [did, message, ...(next ? [next] : []), ...clash, UNDO_TEXT];
  return {
    ok: true,
    value: {
      client: 'claude-code',
      connected,
      changed,
      ran: ran.map((args) => ['claude', ...args]),
      version,
      plugin: PLUGIN_ID,
      folder: checkout.plugin,
      state: state.kind,
      namesakes: others,
      undo: UNDO,
    },
    text: lines.join('\n'),
    ...(connected && others.length === 0 ? {} : { exit: EXIT.notSetUp }),
  };
}

export const connectCommand: Command = {
  name: 'connect',
  summary:
    'Connect a client: `koala connect claude-code` installs the plugin for your user, `koala connect codex` sets Codex up for this project. --dry-run changes nothing.',
  flags: {
    yes: { type: 'boolean', description: 'Make the changes without asking.' },
    'dry-run': {
      type: 'boolean',
      description: 'Print what it would run or write, and change nothing.',
    },
  },
  maxArgs: 1,
  talksToRoom: false,
  // It changes Claude Code for every project, or what Codex runs in this one, so only a person runs
  // it, and the hooks stop an agent that strips its session variables (D-210, D-211).
  peopleOnly: true,
  run: async (context) => {
    const target = context.args[0];
    if (target === 'codex') return connectCodex(context, { flag: 'yes' });
    if (target !== 'claude-code') {
      return {
        ok: false,
        error: usageError(
          target === undefined
            ? 'Name the client to connect.'
            : `\`${printable(target)}\` is not a client koala can connect.`,
          'Run `koala connect claude-code` or `koala connect codex`. Add `--dry-run` to see what it would do first.',
        ),
      };
    }
    return connectClaudeCode(context, { flag: 'yes' });
  },
};
