/**
 * KC-291. A stand-in for `claude` in a sandbox, for `koala connect` and `koala doctor`. It answers
 * only `--version` and the `plugin` commands koala runs, logs each argv, and keeps its marketplaces
 * and plugins in a JSON file next to the sandbox's bin folder. It never starts a model turn.
 *
 * Purity: I/O. Writes only inside the sandbox.
 * Reads: its own files.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Sandbox } from './sandbox.ts';

export interface FakeClaudeState {
  version: string;
  marketplaces: { name: string; source: string; path?: string }[];
  plugins: Record<string, unknown>[];
  /** By command (`version`, `list`, `install`, `marketplace add`, ...): what to answer instead. */
  fail?: Record<string, { status: number; stdout?: string; stderr?: string }>;
  /** Install as a copy in the cache: `claude plugin list --json` then has no `readFromFolder`. */
  copy?: boolean;
}

const FAKE = `
const fs = require('node:fs');
const path = require('node:path');
const dir = path.join(path.dirname(process.argv[1]), '..');
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'claude-calls.log'), JSON.stringify(args) + '\\n');
const file = path.join(dir, 'claude-state.json');
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => fs.writeFileSync(file, JSON.stringify(state));
const words = args.filter((arg) => !arg.startsWith('-'));
const command = words[0] !== 'plugin' ? 'version'
  : words[1] === 'marketplace' ? 'marketplace ' + words[2] : words[1];
const out = (text) => process.stdout.write(text + '\\n');
const fail = state.fail && state.fail[command];
if (fail) {
  if (fail.stdout) process.stdout.write(fail.stdout);
  if (fail.stderr) process.stderr.write(fail.stderr);
  process.exit(fail.status);
}
if (command === 'version' && args[0] === '--version') out(state.version);
else if (command === 'marketplace list') out(JSON.stringify(state.marketplaces, null, 2));
else if (command === 'list') out(JSON.stringify(state.plugins, null, 2));
else if (command === 'marketplace add') {
  const source = words[3];
  const name = JSON.parse(fs.readFileSync(path.join(source, '.claude-plugin', 'marketplace.json'), 'utf8')).name;
  state.marketplaces.push({ name, source: 'directory', path: source, installLocation: source });
  save();
  out(JSON.stringify({ command: 'marketplace-add', outcome: 'ok', marketplace: name, message: 'Successfully added marketplace: ' + name }));
} else if (command === 'install') {
  const id = words[2];
  const [name, market] = id.split('@');
  const found = state.marketplaces.find((each) => each.name === market);
  if (!found) {
    out(JSON.stringify({ command: 'install', outcome: 'failed', message: 'Marketplace not found' }));
    process.exit(1);
  }
  const cache = path.join(dir, 'cache', market, name, '0.1.0');
  const entry = { id, version: '0.1.0', scope: 'user', enabled: true, installPath: cache };
  if (!state.copy) entry.readFromFolder = path.join(found.path, 'plugin');
  state.plugins.push(entry);
  save();
  out(JSON.stringify({ command: 'install', outcome: 'ok', pluginId: id, scope: 'user', message: 'Successfully installed plugin: ' + id }));
} else process.exit(2);
`;

const DEFAULT: FakeClaudeState = {
  version: '2.1.358 (Claude Code)',
  marketplaces: [],
  plugins: [],
};

export function fakeClaude(box: Sandbox, state: Partial<FakeClaudeState> = {}) {
  const program = join(box.bin, 'claude');
  writeFileSync(program, `#!${process.execPath}\n${FAKE}`);
  chmodSync(program, 0o755);
  const file = join(box.root, 'claude-state.json');
  const log = join(box.root, 'claude-calls.log');
  const read = (): FakeClaudeState => JSON.parse(readFileSync(file, 'utf8'));
  const write = (next: FakeClaudeState) => writeFileSync(file, JSON.stringify(next));
  write({ ...DEFAULT, ...state });
  return {
    program,
    state: read,
    set: (patch: Partial<FakeClaudeState>) => write({ ...read(), ...patch }),
    /** Every argv the fake was started with, in order. */
    calls: (): string[][] =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => JSON.parse(line) as string[])
        : [],
    clearCalls: () => writeFileSync(log, ''),
  };
}
