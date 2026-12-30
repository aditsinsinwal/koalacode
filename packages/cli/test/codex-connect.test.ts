/**
 * KC-292. `koala connect codex`: what it writes in a sandbox project's `.codex/`, what it leaves as
 * it is, and that it never starts Codex.
 *
 * Purity: I/O. A temporary HOME and repository, and fakes on PATH. No network and no real Codex.
 * Reads: this checkout's Codex templates, and the sandbox's own files.
 */
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { type Io, run } from '../src/cli.ts';
import {
  BEGIN,
  END,
  planConfig,
  planHooks,
  readTemplates,
  type Templates,
  TOP_BLOCK,
} from '../src/codex-connect.ts';
import { EXIT } from '../src/errors.ts';
import { fakeCodex } from './fake-codex.ts';
import { type Sandbox, sandbox } from './sandbox.ts';

const loaded = readTemplates();
if (!loaded) throw new Error('the Codex templates are missing');
const templates: Templates = loaded;
const SERVER = `${BEGIN}\n${templates.config.trimEnd()}\n${END}\n`;
const FRESH = `${TOP_BLOCK}\n${SERVER}`;
const HOOKS = join('.codex', 'hooks.json');
const CONFIG = join('.codex', 'config.toml');

let box: Sandbox;
let asked: string[];
let codex: ReturnType<typeof fakeCodex>;
beforeEach(() => {
  box = sandbox();
  asked = [];
  codex = fakeCodex(box);
});
afterEach(() => {
  const calls = codex.calls();
  box.remove();
  assert.deepEqual(calls, [], 'koala started a Codex program');
});

async function koala(argv: string[], more: Partial<Io> = {}) {
  let stdout = '';
  let stderr = '';
  const exit = await run(argv, {
    env: box.env,
    cwd: box.repo,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    ask: null,
    ...more,
  });
  return { exit, stdout, stderr };
}

const answering = (reply: string) => async (question: string) => {
  asked.push(question);
  return reply;
};
const path = (name: string) => join(box.repo, name);
const read = (name: string) => readFileSync(path(name), 'utf8');
const put = (name: string, text: string) => {
  mkdirSync(join(box.repo, '.codex'), { recursive: true });
  writeFileSync(path(name), text);
};
const fresh = () => rmSync(join(box.repo, '.codex'), { recursive: true, force: true });

describe('koala connect codex', () => {
  test('sets up a fresh project after asking, and a second run changes nothing', async () => {
    const first = await koala(['connect', 'codex'], { ask: answering('y') });
    assert.equal(first.exit, 0, first.stderr);
    assert.equal(asked.length, 1);
    assert.match(asked[0] ?? '', /Create \.codex\/hooks\.json:/);
    assert.match(asked[0] ?? '', /Create \.codex\/config\.toml:/);
    assert.match(asked[0] ?? '', /Set up Codex for this project\?/);
    assert.equal(read(HOOKS), templates.hooksText);
    assert.equal(read(CONFIG), FRESH);
    assert.match(first.stdout, /^Codex is set up for this project\./);
    assert.match(first.stdout, /run \/hooks/);
    assert.match(first.stdout, /To undo it/);
    assert.match(first.stdout, /Git does not ignore \.codex\//);
    const second = await koala(['connect', 'codex', '--json']);
    assert.equal(second.exit, 0, second.stderr);
    const value = JSON.parse(second.stdout) as Record<string, unknown>;
    assert.equal(value['client'], 'codex');
    assert.equal(value['connected'], true);
    assert.equal(value['changed'], false);
    assert.deepEqual(value['wrote'], []);
    assert.equal(asked.length, 1);
    assert.equal(read(CONFIG), FRESH);
  });

  test("adds to a member's files, keeping their order and the file's mode", async () => {
    const own = { hooks: [{ type: 'command', command: 'say done' }] };
    put(HOOKS, `${JSON.stringify({ hooks: { Stop: [own] }, other: true }, null, 2)}\n`);
    const config = 'model = "m"\n\n[profiles.a]\nmodel = "n"';
    put(CONFIG, config);
    chmodSync(path(CONFIG), 0o640);
    const result = await koala(['connect', 'codex', '--yes']);
    assert.equal(result.exit, 0, result.stderr);
    const hooks = JSON.parse(read(HOOKS)) as { hooks: Record<string, unknown[]>; other: unknown };
    assert.equal(hooks.other, true);
    const events = Object.keys(templates.hooks).filter((event) => event !== 'Stop');
    assert.deepEqual(Object.keys(hooks.hooks), ['Stop', ...events]);
    assert.deepEqual(hooks.hooks['Stop'], [own, ...(templates.hooks['Stop'] ?? [])]);
    assert.equal(read(CONFIG), `${TOP_BLOCK}\n${config}\n\n${SERVER}`);
    assert.equal(statSync(path(CONFIG)).mode & 0o777, 0o640);
    const again = await koala(['connect', 'codex', '--yes', '--json']);
    assert.equal((JSON.parse(again.stdout) as { changed: boolean }).changed, false);
  });

  test('leaves a file it cannot merge with certainty, and prints what to add', async () => {
    const cases: [string, string, RegExp][] = [
      [HOOKS, '{ "hooks": ', /it is not valid JSON/],
      [HOOKS, '{ "hooks": {}, "hooks": {} }', /such as a repeated key/],
      [HOOKS, '{ "n": 1.0 }', /could not rewrite it/],
      [HOOKS, '{ "hooks": { "Stop": {} } }', /`hooks\.Stop` is not a list/],
      [
        HOOKS,
        JSON.stringify({
          hooks: {
            SessionStart: [
              { hooks: [{ type: 'command', command: 'koalacode-codex-hook SessionStart' }] },
            ],
          },
        }),
        /koalacode-codex-hook entry that differs/,
      ],
      [CONFIG, '[mcp_servers.koalacode]\ncommand = "other"\n', /koalacode settings that differ/],
      [CONFIG, 'approvals_reviewer = "auto_review"\n', /`approvals_reviewer` to something/],
      [CONFIG, 'notes = """\nkoalacode\n"""\n', /multi-line string/],
      [CONFIG, FRESH.replace('"prompt"', '"approve"'), /was changed or moved/],
    ];
    for (const [name, text, why] of cases) {
      fresh();
      put(name, text);
      const result = await koala(['connect', 'codex', '--yes']);
      assert.equal(result.exit, EXIT.notSetUp, text);
      assert.match(result.stdout, why, text);
      assert.match(result.stdout, /Codex is not fully set up for this project\./, text);
      assert.match(result.stdout, /is left as it is, because .*Add this by hand:/, text);
      assert.equal(read(name), text, 'the file was changed');
      const other = name === HOOKS ? CONFIG : HOOKS;
      assert.ok(existsSync(path(other)), `${other} was not written`);
    }
  });

  test('--dry-run says what it would write, and writes nothing', async () => {
    rmSync(join(box.bin, 'codex'));
    put(CONFIG, '[profiles.a]\nmodel = "zebra-private"\n');
    const result = await koala(['connect', 'codex', '--dry-run']);
    assert.equal(result.exit, 0, result.stderr);
    assert.match(result.stdout, /^Dry run: nothing was changed\./);
    assert.match(result.stdout, /Create \.codex\/hooks\.json:/);
    assert.match(result.stdout, /Add to \.codex\/config\.toml: approvals_reviewer/);
    assert.match(result.stdout, /Codex was not found on PATH, so it would stop before this\./);
    const json = await koala(['connect', 'codex', '--dry-run', '--json']);
    const value = JSON.parse(json.stdout) as { dryRun: boolean; files: { action: string }[] };
    assert.equal(value.dryRun, true);
    assert.deepEqual(
      value.files.map((file) => file.action),
      ['create', 'merge'],
    );
    for (const text of [result.stdout, json.stdout]) assert.ok(!text.includes('zebra-private'));
    assert.ok(!existsSync(path(HOOKS)));
    assert.equal(read(CONFIG), '[profiles.a]\nmodel = "zebra-private"\n');
  });

  test('without a terminal or --yes, or when told no, changes nothing', async () => {
    const silent = await koala(['connect', 'codex']);
    assert.equal(silent.exit, EXIT.usage);
    assert.match(silent.stderr, /--yes/);
    const declined = await koala(['connect', 'codex'], { ask: answering('n') });
    assert.equal(declined.exit, 0, declined.stderr);
    assert.match(declined.stdout, /Nothing was changed\./);
    assert.ok(!existsSync(join(box.repo, '.codex')));
  });

  test('is refused in an agent session', async () => {
    for (const marker of [{ CLAUDE_CODE_SESSION_ID: 's_1' }, { CODEX_THREAD_ID: 't' }]) {
      const result = await koala(['connect', 'codex', '--yes'], {
        env: { ...box.env, ...marker },
      });
      assert.equal(result.exit, EXIT.refused, JSON.stringify(marker));
      assert.match(result.stderr, /Only a person/);
    }
    assert.ok(!existsSync(join(box.repo, '.codex')));
  });

  test('refuses a linked .codex folder or file, and writes nothing', async () => {
    const elsewhere = join(box.root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(box.repo, '.codex'));
    const folder = await koala(['connect', 'codex', '--yes']);
    assert.equal(folder.exit, EXIT.notSetUp);
    assert.match(folder.stderr, /is a link or not a folder/);
    fresh();
    mkdirSync(join(box.repo, '.codex'));
    writeFileSync(join(elsewhere, 'hooks.json'), '{}');
    symlinkSync(join(elsewhere, 'hooks.json'), path(HOOKS));
    const file = await koala(['connect', 'codex', '--yes']);
    assert.equal(file.exit, EXIT.notSetUp);
    assert.match(file.stderr, /is a link or not a file/);
    assert.equal(readFileSync(join(elsewhere, 'hooks.json'), 'utf8'), '{}');
    assert.ok(!existsSync(path(CONFIG)));
  });

  test('needs Codex and both koalacode programs on PATH', async () => {
    rmSync(join(box.bin, 'koalacode-mcp'));
    const program = await koala(['connect', 'codex', '--yes']);
    assert.equal(program.exit, EXIT.notSetUp);
    assert.match(program.stderr, /`koalacode-mcp` on PATH/);
    rmSync(join(box.bin, 'codex'));
    const client = await koala(['connect', 'codex', '--yes']);
    assert.equal(client.exit, EXIT.notSetUp);
    assert.match(client.stderr, /Codex was not found on PATH\./);
    assert.ok(!existsSync(join(box.repo, '.codex')));
  });

  test('says nothing about sharing when git ignores .codex/', async () => {
    writeFileSync(join(box.repo, '.gitignore'), '.codex/\n');
    const result = await koala(['connect', 'codex', '--yes', '--json']);
    assert.equal(result.exit, 0, result.stderr);
    const value = JSON.parse(result.stdout) as { gitIgnores: unknown; connected: unknown };
    assert.equal(value.gitIgnores, true);
    assert.equal(value.connected, true);
    const text = await koala(['connect', 'codex', '--yes']);
    assert.doesNotMatch(text.stdout, /Git does not ignore/);
  });
});

describe('merging the Codex files', () => {
  test('the config: koala finds its blocks again, and leaves anything unsure', () => {
    assert.deepEqual(planConfig(undefined, templates), { action: 'create', text: FRESH });
    assert.deepEqual(planConfig(FRESH, templates), { action: 'same' });
    const later = `${FRESH}\n[profiles.a]\nmodel = "m"\n`;
    assert.deepEqual(planConfig(later, templates), { action: 'same' });
    const byHand = `approvals_reviewer = "user"\n\n${templates.config}`;
    assert.deepEqual(planConfig(byHand, templates), { action: 'same' });
    const reviewer = planConfig('approvals_reviewer = "user" # mine\n', templates);
    assert.equal(reviewer.action, 'merge');
    assert.deepEqual(reviewer.action === 'merge' && reviewer.adds, ['[mcp_servers.koalacode]']);
    const bare = planConfig('model = "m"', templates);
    assert.deepEqual(bare, {
      action: 'merge',
      text: `${TOP_BLOCK}\nmodel = "m"\n\n${SERVER}`,
      adds: ['approvals_reviewer = "user"', '[mcp_servers.koalacode]'],
      reformats: false,
    });
    for (const text of [
      '\uFEFFmodel = "m"\n',
      "notes = '''\n'''\n",
      'x = 1 # koalacode\n',
      'x = [\n  "a",\n]\napprovals_reviewer = "user"\n',
      'x = [\n  [1, 2]]\n',
      'mcp_servers = { other = { command = "x" } }\n',
    ]) {
      assert.equal(planConfig(text, templates).action, 'manual', text);
    }
  });

  test('the hooks: only an exact round trip is rewritten', () => {
    assert.deepEqual(planHooks(undefined, templates), {
      action: 'create',
      text: templates.hooksText,
    });
    assert.deepEqual(planHooks(templates.hooksText, templates), { action: 'same' });
    const wide = JSON.stringify(JSON.parse(templates.hooksText), null, 4);
    assert.deepEqual(planHooks(wide, templates), { action: 'same' });
    const empty = planHooks('{"hooks":{}}', templates);
    assert.equal(empty.action, 'merge');
    assert.ok(empty.action === 'merge' && empty.reformats);
    assert.deepEqual(empty.action === 'merge' && empty.adds, Object.keys(templates.hooks));
    for (const text of ['[]', '{"hooks":[]}', '{"a":"\\u0041"}', '{"a":1e2}']) {
      assert.equal(planHooks(text, templates).action, 'manual', text);
    }
  });
});
