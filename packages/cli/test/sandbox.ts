/**
 * KC-211. A temporary HOME, repository and fake keychain tools for the CLI tests.
 *
 * Purity: I/O. Writes only inside its own temporary directory.
 * Reads: the PATH, to find git, and its own temporary files.
 */
import { spawnSync } from 'node:child_process';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

/** Assembled, so the credential scanner does not take it for a real token. */
export const TOKEN = `kc_${'canary'.repeat(7)}`;

/**
 * Stands in for `security` and `secret-tool`. It logs argv and stdin, and keeps its "keychain" in
 * a JSON file. FAKE_MODE: `broken` fails, `forgets` reports success and stores nothing, `chatty`
 * echoes what it was given to stderr.
 */
const FAKE = `
const fs = require('node:fs');
const path = require('node:path');
const tool = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const dir = path.join(path.dirname(process.argv[1]), '..');
const stdin = args[0] === '-i' || args[0] === 'store' ? fs.readFileSync(0, 'utf8') : '';
fs.appendFileSync(path.join(dir, 'calls.log'), JSON.stringify({ tool, args, stdin }) + '\\n');
const mode = process.env.FAKE_MODE;
if (mode === 'chatty') process.stderr.write(tool + ' ' + args.join(' ') + ' ' + stdin);
if (mode === 'broken') { process.stderr.write('no keychain ' + stdin); process.exit(1); }
const file = path.join(dir, 'vault.json');
const vault = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const save = () => fs.writeFileSync(file, JSON.stringify(vault));
const after = (list, flag) => list[list.indexOf(flag) + 1];
if (tool === 'security') {
  const words = args[0] === '-i' ? stdin.trim().split(' ') : args;
  const key = after(words, '-s') + '/' + after(words, '-a');
  if (words[0] === 'add-generic-password') {
    if (mode !== 'forgets') { vault[key] = after(words, '-w'); save(); }
  } else if (!(key in vault)) process.exit(44);
  else if (words[0] === 'find-generic-password') process.stdout.write(vault[key] + '\\n');
  else if (words[0] === 'delete-generic-password') { delete vault[key]; save(); }
  else process.exit(2);
} else {
  const key = after(args, 'service') + '/' + after(args, 'account');
  if (args[0] === 'store') { if (mode !== 'forgets') { vault[key] = stdin; save(); } }
  else if (!(key in vault)) process.exit(1);
  else if (args[0] === 'lookup') process.stdout.write(vault[key]);
  else if (args[0] === 'clear') { delete vault[key]; save(); }
  else process.exit(2);
}
`;

function onPath(name: string, path: string): string | undefined {
  for (const dir of path.split(delimiter)) {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {}
  }
  return undefined;
}

const realGit = onPath('git', process.env['PATH'] ?? '');
// From here on the test process itself cannot find a keychain tool by name, so code that ignored
// the sandbox's environment could not reach the real one.
process.env['PATH'] = '/nonexistent-koala-test';

export interface Call {
  tool: string;
  args: string[];
  stdin: string;
}

export function sandbox(tools: readonly ('security' | 'secret-tool')[] = []) {
  if (!realGit) throw new Error('the tests need git');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'koala-cli-')));
  const bin = join(root, 'bin');
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  for (const dir of [bin, home, repo]) mkdirSync(dir);
  // Only git and the fakes: never a directory that also holds a real keychain tool.
  symlinkSync(realGit, join(bin, 'git'));
  for (const tool of tools) {
    writeFileSync(join(bin, tool), `#!${process.execPath}\n${FAKE}`);
    chmodSync(join(bin, tool), 0o755);
  }
  const env: NodeJS.ProcessEnv = {
    PATH: bin,
    HOME: home,
    XDG_CONFIG_HOME: join(root, 'config'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  for (const name of ['security', 'secret-tool']) {
    const found = onPath(name, bin);
    if (found && found !== join(bin, name)) throw new Error(`a real ${name} is reachable`);
    if (existsSync(join(bin, name)) !== tools.includes(name as 'security')) {
      throw new Error(`unexpected ${name} in the sandbox`);
    }
  }

  const git = (args: string[], cwd = repo) => {
    const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
  };
  git(['init', '-q', '-b', 'main']);
  git([
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '-qm',
    'x',
    '--allow-empty',
  ]);

  const calls = (): Call[] =>
    existsSync(join(root, 'calls.log'))
      ? readFileSync(join(root, 'calls.log'), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as Call)
      : [];

  /** Every file koalacode could have written, with its text. */
  const written = (dir = join(root, 'config')): { path: string; text: string }[] =>
    existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
          const path = join(dir, entry.name);
          return entry.isDirectory() ? written(path) : [{ path, text: readFileSync(path, 'utf8') }];
        })
      : [];

  return {
    root,
    bin,
    home,
    repo,
    env,
    git,
    calls,
    written,
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

export type Sandbox = ReturnType<typeof sandbox>;
