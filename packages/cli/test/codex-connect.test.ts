/**
 * KC-292. `koala connect codex`: what it writes in a sandbox project's `.codex/`, what it leaves as
 * it is, that it never starts Codex, and that it never touches Codex's own folder.
 *
 * Purity: I/O. A temporary HOME and repository, and fakes on PATH. No network and no real Codex.
 * Reads: this checkout's Codex templates, and the sandbox's own files.
 */
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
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
  otherReviewer,
  plainText,
  planConfig,
  planHooks,
  readTemplates,
  type Templates,
} from '../src/codex-connect.ts';
import { EXIT } from '../src/errors.ts';
import { fakeCodex } from './fake-codex.ts';
import { type Sandbox, sandbox } from './sandbox.ts';

const loaded = readTemplates();
if (!loaded) throw new Error('the Codex templates are missing');
const templates: Templates = loaded;
const BLOCK = `${BEGIN}\n${templates.config.trimEnd()}\n${END}\n`;
const HOOKS = join('.codex', 'hooks.json');
const CONFIG = join('.codex', 'config.toml');
const BOM = String.fromCharCode(0xfeff);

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
const put = (name: string, text: string | Buffer) => {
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
    assert.equal(read(CONFIG), BLOCK);
    assert.doesNotMatch(read(CONFIG), /approvals_reviewer/);
    assert.match(first.stdout, /^Codex is set up for this project\./);
    assert.match(first.stdout, /run \/hooks/);
    assert.match(first.stdout, /Check that `approvals_reviewer` is "user"/);
    assert.match(first.stdout, /To undo it/);
    assert.match(first.stdout, /What koala adds holds no token/);
    assert.doesNotMatch(first.stdout, /also hold your own settings/);
    const second = await koala(['connect', 'codex', '--json']);
    assert.equal(second.exit, 0, second.stderr);
    const value = JSON.parse(second.stdout) as Record<string, unknown>;
    assert.equal(value['client'], 'codex');
    assert.equal(value['connected'], true);
    assert.equal(value['changed'], false);
    assert.deepEqual(value['wrote'], []);
    assert.equal((value['next'] as string[]).length, 2);
    assert.match((value['notes'] as string[]).join(' '), /also hold your own settings/);
    assert.equal(asked.length, 1);
    assert.equal(read(CONFIG), BLOCK);
  });

  test("adds to a member's files, keeping their order and the file's mode", async () => {
    const own = { hooks: [{ type: 'command', command: 'say done' }] };
    put(HOOKS, `${JSON.stringify({ hooks: { Stop: [own] }, other: true }, null, 2)}\n`);
    const config = 'approvals_reviewer = "auto_review"\n\n[profiles.a]\nmodel = "n"';
    put(CONFIG, config);
    chmodSync(path(CONFIG), 0o640);
    const result = await koala(['connect', 'codex', '--yes']);
    assert.equal(result.exit, 0, result.stderr);
    const hooks = JSON.parse(read(HOOKS)) as { hooks: Record<string, unknown[]>; other: unknown };
    assert.equal(hooks.other, true);
    const events = Object.keys(templates.hooks).filter((event) => event !== 'Stop');
    assert.deepEqual(Object.keys(hooks.hooks), ['Stop', ...events]);
    assert.deepEqual(hooks.hooks['Stop'], [own, ...(templates.hooks['Stop'] ?? [])]);
    assert.equal(read(CONFIG), `${config}\n\n${BLOCK}`);
    assert.equal(statSync(path(CONFIG)).mode & 0o777, 0o640);
    assert.match(result.stdout, /sets `approvals_reviewer` to something other than "user"/);
    assert.match(result.stdout, /also hold your own settings, which may include a token/);
    const again = await koala(['connect', 'codex', '--yes', '--json']);
    assert.equal((JSON.parse(again.stdout) as { changed: boolean }).changed, false);
  });

  test('leaves a file it cannot merge with certainty, and prints what to add', async () => {
    const cases: [string, string, RegExp][] = [
      [HOOKS, '{ "hooks": ', /it is not valid JSON/],
      [HOOKS, '{ "hooks": {}, "hooks": {} }', /such as a repeated key/],
      [HOOKS, '{ "n": 1.0 }', /could not rewrite it/],
      [HOOKS, '{ "hooks": { "Stop": {} } }', /one of its `hooks` values is not a list/],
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
      [CONFIG, `${templates.config}enabled = false\n`, /koalacode settings that differ/],
      [CONFIG, 'notes = """\nkoalacode\n"""\n', /multi-line string/],
      [CONFIG, BLOCK.replace('"prompt"', '"approve"'), /was changed or moved/],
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

  test('leaves a file that is not plain UTF-8 as it is, byte for byte', async () => {
    const latin = (text: string) => Buffer.from(text, 'latin1');
    const cases: [string, Buffer][] = [
      [HOOKS, latin('{"note":"caf\u00e9","hooks":{}}')],
      [CONFIG, latin('model = "caf\u00e9"\n')],
      [HOOKS, Buffer.from(`${BOM}{"hooks":{}}`)],
      [CONFIG, Buffer.from(`${BOM}model = "m"\n`)],
    ];
    for (const [name, bytes] of cases) {
      fresh();
      put(name, bytes);
      const result = await koala(['connect', 'codex', '--yes']);
      assert.equal(result.exit, EXIT.notSetUp, name);
      assert.match(result.stdout, /it is not UTF-8 text without a byte order mark/);
      assert.ok(readFileSync(path(name)).equals(bytes), `${name} was changed`);
      assert.ok(existsSync(path(name === HOOKS ? CONFIG : HOOKS)));
    }
  });

  test('--dry-run says what it would write, and writes nothing', async () => {
    rmSync(join(box.bin, 'codex'));
    put(CONFIG, '[profiles.a]\nmodel = "zebra-private"\n');
    const result = await koala(['connect', 'codex', '--dry-run']);
    assert.equal(result.exit, 0, result.stderr);
    assert.match(result.stdout, /^Dry run: nothing was changed\./);
    assert.match(result.stdout, /Create \.codex\/hooks\.json:/);
    assert.match(result.stdout, /Add to \.codex\/config\.toml: \[mcp_servers\.koalacode\]/);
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

describe("koala connect codex never touches Codex's own folder", () => {
  /** A folder with a file in it that nobody may list or read, until `open` is called. */
  function locked(folder: string) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'config.toml'), 'model = "mine"\n');
    chmodSync(folder, 0o000);
    return () => chmodSync(folder, 0o755);
  }

  test('refuses a repository at the home folder, before reading anything', async () => {
    box.git(['init', '-q', '-b', 'main'], box.home);
    const open = locked(join(box.home, '.codex'));
    try {
      for (const flag of ['--yes', '--dry-run']) {
        const result = await koala(['connect', 'codex', flag], { cwd: box.home });
        assert.equal(result.exit, EXIT.notSetUp, flag);
        assert.match(result.stderr, /is your home folder, so its \.codex is Codex's own folder/);
        assert.match(result.stderr, /inside a project repository/);
      }
    } finally {
      open();
    }
    const kept = readFileSync(join(box.home, '.codex', 'config.toml'), 'utf8');
    assert.equal(kept, 'model = "mine"\n');
    assert.ok(!existsSync(join(box.home, '.codex', 'hooks.json')));
  });

  test("refuses when CODEX_HOME is the project's .codex, however it is named", async () => {
    const folder = join(box.repo, '.codex');
    const alias = join(box.root, 'codex-link');
    symlinkSync(folder, alias);
    const repoAlias = join(box.root, 'repo-link');
    symlinkSync(box.repo, repoAlias);
    const refused = async (home: string) => {
      for (const flag of ['--yes', '--dry-run']) {
        const env = { ...box.env, CODEX_HOME: home };
        const result = await koala(['connect', 'codex', flag], { env });
        assert.equal(result.exit, EXIT.notSetUp, `${home} ${flag}`);
        assert.match(result.stderr, /is Codex's own folder, which holds its settings/);
      }
    };
    // While the folder does not exist yet: by name, through a link and through a linked parent.
    await refused(folder);
    await refused(alias);
    await refused(join(repoAlias, '.codex'));
    assert.ok(!existsSync(folder));
    // Once it exists, and no one may read it: directly and through a link.
    const open = locked(folder);
    try {
      await refused(folder);
      await refused(alias);
      await refused(join(repoAlias, '.codex'));
    } finally {
      open();
    }
    assert.equal(readFileSync(join(folder, 'config.toml'), 'utf8'), 'model = "mine"\n');
    assert.ok(!existsSync(join(folder, 'hooks.json')));
  });

  test('checks ~/.codex too when CODEX_HOME points elsewhere', async () => {
    const folder = join(box.repo, '.codex');
    const elsewhere = join(box.root, 'codex-elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(folder, join(box.home, '.codex'));
    const refused = async (home: string) => {
      for (const flag of ['--yes', '--dry-run']) {
        const env = { ...box.env, CODEX_HOME: home };
        const result = await koala(['connect', 'codex', flag], { env });
        assert.equal(result.exit, EXIT.notSetUp, `${home} ${flag}`);
        assert.match(result.stderr, /is Codex's own folder, which holds its settings/);
        assert.match(result.stderr, /check where CODEX_HOME and ~\/\.codex point/);
      }
    };
    // While the folder does not exist yet, then once it does and no one may read it.
    await refused(elsewhere);
    assert.ok(!existsSync(folder));
    const open = locked(folder);
    try {
      await refused(elsewhere);
      await refused(folder);
    } finally {
      open();
    }
    assert.equal(readFileSync(join(folder, 'config.toml'), 'utf8'), 'model = "mine"\n');
    assert.ok(!existsSync(join(folder, 'hooks.json')));
    assert.deepEqual(readdirSync(elsewhere), []);
  });

  test('sets the project up when CODEX_HOME and ~/.codex are other folders', async () => {
    const elsewhere = join(box.root, 'codex-elsewhere');
    mkdirSync(elsewhere);
    mkdirSync(join(box.home, '.codex'));
    const env = { ...box.env, CODEX_HOME: elsewhere };
    const result = await koala(['connect', 'codex', '--yes'], { env });
    assert.equal(result.exit, 0, result.stderr);
    assert.ok(existsSync(join(box.repo, '.codex', 'hooks.json')));
    assert.ok(existsSync(join(box.repo, '.codex', 'config.toml')));
    assert.deepEqual(readdirSync(elsewhere), []);
    assert.deepEqual(readdirSync(join(box.home, '.codex')), []);
  });

  test('compares letter case as the disk does', async () => {
    mkdirSync(join(box.repo, '.codex'));
    const other = join(box.repo, '.CODEX');
    const sameOnDisk = existsSync(other);
    const result = await koala(['connect', 'codex', '--yes'], {
      env: { ...box.env, CODEX_HOME: other },
    });
    assert.equal(result.exit, sameOnDisk ? EXIT.notSetUp : 0, result.stderr);
  });
});

describe('merging the Codex files', () => {
  test('reads only UTF-8 without a byte order mark', () => {
    assert.equal(plainText(Buffer.from('model = "m"\n')), 'model = "m"\n');
    assert.equal(plainText(Buffer.from([0x63, 0x61, 0x66, 0xe9])), undefined);
    assert.equal(plainText(Buffer.from(`${BOM}{}`)), undefined);
  });

  test('the config: koala finds its block again, and leaves anything unsure', () => {
    assert.deepEqual(planConfig(undefined, templates), { action: 'create', text: BLOCK });
    assert.deepEqual(planConfig(BLOCK, templates), { action: 'same' });
    const later = `${BLOCK}\n[profiles.a]\nmodel = "m"\n`;
    assert.deepEqual(planConfig(later, templates), { action: 'same' });
    assert.deepEqual(planConfig(`x = 1\n\n${templates.config}`, templates), { action: 'same' });
    const followed = `${templates.config}\n[profiles.a]\nmodel = "m"\n`;
    assert.deepEqual(planConfig(followed, templates), { action: 'same' });
    const bare = planConfig('model = "m"', templates);
    assert.deepEqual(bare, {
      action: 'merge',
      text: `model = "m"\n\n${BLOCK}`,
      adds: ['[mcp_servers.koalacode]'],
      reformats: false,
    });
    const reviewer = 'approvals_reviewer = "auto_review"\n';
    assert.equal(planConfig(reviewer, templates).action, 'merge');
    assert.equal(otherReviewer(reviewer), true);
    assert.equal(otherReviewer('approvals_reviewer = "user" # mine\n'), false);
    assert.equal(otherReviewer('[profiles.a]\napprovals_reviewer = "auto_review"\n'), false);
    for (const text of [
      "notes = '''\n'''\n",
      'x = 1 # koalacode\n',
      'x = [\n  "a",\n]\n',
      'x = [\n  [1, 2]]\n',
      'x = [\n["a"]]\n',
      'mcp_servers = { other = { command = "x" } }\n',
      `${BLOCK}${BLOCK}`,
      `${BLOCK}\n${templates.config}`,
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
    const inherited = '{"hooks":{"constructor":[{"command":"koalacode-codex-hook x"}]}}';
    assert.equal(planHooks(inherited, templates).action, 'manual');
    assert.equal(planHooks('{"hooks":{"constructor":[]}}', templates).action, 'merge');
    for (const text of ['[]', '{"hooks":[]}', '{"a":"\\u0041"}', '{"a":1e2}']) {
      assert.equal(planHooks(text, templates).action, 'manual', text);
    }
  });
});
