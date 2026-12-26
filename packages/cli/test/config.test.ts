/**
 * KC-211. Where the room connection and its token are kept.
 *
 * Purity: I/O. Temporary directories and fake keychain tools only. No real keychain is reachable.
 * Reads: only its own temporary files.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { loadConnection, removeConnection, saveConnection } from '../src/config/index.ts';
import { type Sandbox, sandbox, TOKEN } from './sandbox.ts';

const CONNECTION = {
  serverUrl: 'http://127.0.0.1:4100',
  token: TOKEN,
  room: { id: 'r_1', name: 'Harbour app' },
  member: { id: 'm_sam', name: 'sam' },
  expiresAt: null,
};

const made: Sandbox[] = [];
function setup(tools: Parameters<typeof sandbox>[0] = [], platform: NodeJS.Platform = 'darwin') {
  const box = sandbox(tools);
  made.push(box);
  return { box, system: { env: box.env, platform } };
}
afterEach(() => {
  for (const box of made.splice(0)) box.remove();
});

const mode = (path: string) => statSync(path).mode & 0o777;
const saved = <T>(result: { ok: true; value: T } | { ok: false; code: string }): T => {
  if (!result.ok) assert.fail(result.code);
  return result.value;
};
const code = (result: { ok: boolean; code?: string }) => (result.ok ? 'ok' : result.code);

describe('without a keychain', () => {
  test('keeps the token in a 0600 file under a 0700 directory', () => {
    const { box, system } = setup();
    assert.equal(saved(saveConnection(box.repo, CONNECTION, system)).tokenStore, 'file');
    assert.deepEqual(saved(loadConnection(box.repo, system)), {
      ...CONNECTION,
      tokenStore: 'file',
    });
    const files = box.written();
    assert.equal(files.length, 2);
    for (const { path } of files) {
      assert.equal(mode(path), 0o600, path);
      assert.equal(mode(join(path, '..')), 0o700, path);
    }
    assert.equal(mode(join(box.root, 'config', 'koalacode')), 0o700);
    assert.equal(files.filter((f) => f.text.includes(TOKEN)).length, 1);
  });

  test('sets the modes whatever the umask, and tightens a loose directory', () => {
    const { box, system } = setup();
    mkdirSync(join(box.root, 'config', 'koalacode'), { recursive: true });
    chmodSync(join(box.root, 'config', 'koalacode'), 0o755);
    const before = process.umask(0o000);
    try {
      saved(saveConnection(box.repo, CONNECTION, system));
    } finally {
      process.umask(before);
    }
    assert.equal(mode(join(box.root, 'config', 'koalacode')), 0o700);
    for (const { path } of box.written()) assert.equal(mode(path), 0o600, path);
  });

  test('refuses a token file that others can read', () => {
    const { box, system } = setup();
    saved(saveConnection(box.repo, CONNECTION, system));
    const token = box.written().find((f) => f.text.includes(TOKEN));
    assert.ok(token);
    chmodSync(token.path, 0o644);
    assert.equal(code(loadConnection(box.repo, system)), 'tokenFileExposed');
  });

  test('uses ~/.config/koalacode when XDG_CONFIG_HOME is unset or relative', () => {
    for (const value of [undefined, 'relative']) {
      const { box, system } = setup();
      box.env['XDG_CONFIG_HOME'] = value;
      saved(saveConnection(box.repo, CONNECTION, system));
      assert.ok(existsSync(join(box.home, '.config', 'koalacode')));
    }
  });
});

describe('which room a folder belongs to', () => {
  test('is missing, explicitly, until one is saved', () => {
    const { box, system } = setup();
    assert.deepEqual(loadConnection(box.repo, system), { ok: false, code: 'notConnected' });
    assert.deepEqual(removeConnection(box.repo, system), { ok: true, value: { removed: false } });
  });

  test('is shared by every worktree and subfolder of a repository, and by no other', () => {
    const { box, system } = setup();
    saved(saveConnection(box.repo, CONNECTION, system));
    const worktree = join(box.root, 'tree');
    box.git(['worktree', 'add', '-q', worktree, '-b', 'side']);
    mkdirSync(join(box.repo, 'sub'));
    for (const cwd of [worktree, join(box.repo, 'sub')]) {
      assert.equal(saved(loadConnection(cwd, system)).room.id, 'r_1');
    }
    const other = join(box.root, 'other');
    mkdirSync(other);
    box.git(['init', '-q'], other);
    assert.equal(code(loadConnection(other, system)), 'notConnected');
  });

  test('needs a repository', () => {
    const { box, system } = setup();
    assert.equal(code(loadConnection(box.home, system)), 'notARepository');
    assert.equal(code(saveConnection(box.home, CONNECTION, system)), 'notARepository');
    assert.equal(code(removeConnection(box.home, system)), 'notARepository');
  });

  test('is forgotten by remove, token included', () => {
    const { box, system } = setup();
    saved(saveConnection(box.repo, CONNECTION, system));
    assert.equal(saved(removeConnection(box.repo, system)).removed, true);
    assert.deepEqual(box.written(), []);
    assert.equal(code(loadConnection(box.repo, system)), 'notConnected');
  });
});

describe('never inside a repository', () => {
  const places: [string, (box: Sandbox) => string][] = [
    ['in the work tree', (box) => join(box.repo, '.config')],
    ['in the git directory', (box) => join(box.repo, '.git', 'x')],
    [
      'behind a link into the work tree',
      (box) => {
        symlinkSync(box.repo, join(box.root, 'link'));
        return join(box.root, 'link', 'cfg');
      },
    ],
    [
      'in another repository',
      (box) => {
        const other = join(box.root, 'other');
        mkdirSync(other);
        box.git(['init', '-q'], other);
        return join(other, 'cfg');
      },
    ],
    [
      'in a bare repository',
      (box) => {
        const bare = join(box.root, 'bare.git');
        mkdirSync(bare);
        box.git(['init', '-q', '--bare'], bare);
        return bare;
      },
    ],
  ];
  for (const [where, place] of places) {
    test(`refuses a config directory ${where}, and writes nothing`, () => {
      const { box, system } = setup(['security']);
      const dir = place(box);
      box.env['XDG_CONFIG_HOME'] = dir;
      for (const result of [
        saveConnection(box.repo, CONNECTION, system),
        loadConnection(box.repo, system),
        removeConnection(box.repo, system),
      ]) {
        assert.equal(code(result), 'configInRepository');
      }
      assert.equal(existsSync(join(dir, 'koalacode')), false);
      assert.deepEqual(box.calls(), []);
    });
  }

  test('refuses a subdirectory that links into the repository', () => {
    const { box, system } = setup();
    mkdirSync(join(box.root, 'config', 'koalacode'), { recursive: true });
    symlinkSync(box.repo, join(box.root, 'config', 'koalacode', 'tokens'));
    assert.equal(code(saveConnection(box.repo, CONNECTION, system)), 'configInRepository');
    assert.equal(existsSync(join(box.repo, 'koalacode')), false);
  });

  test('refuses a dangling link and a missing HOME', () => {
    const { box, system } = setup();
    mkdirSync(join(box.root, 'config'));
    symlinkSync(join(box.repo, 'gone'), join(box.root, 'config', 'koalacode'));
    assert.equal(code(saveConnection(box.repo, CONNECTION, system)), 'configDirUnusable');
    box.env['XDG_CONFIG_HOME'] = undefined;
    box.env['HOME'] = undefined;
    assert.equal(code(loadConnection(box.repo, system)), 'configDirUnusable');
  });
});

describe('strict validation', () => {
  test('refuses a connection that is not well formed, and stores nothing', () => {
    const { box, system } = setup(['security']);
    const bad = [
      { token: `${TOKEN}\ndelete-generic-password` },
      { token: `${TOKEN} -s other` },
      { token: `${TOKEN}"` },
      { token: 'nope' },
      { token: 'kc_' },
      { serverUrl: 'ftp://127.0.0.1' },
      { serverUrl: 'http://user:pw@127.0.0.1' },
      { serverUrl: 'http://127.0.0.1/#code' },
      { room: { id: '../r', name: 'x' } },
      { room: { id: 'r_1', name: 'a\u001bb' } },
      { member: { id: 'm_1', name: '' } },
      { expiresAt: 'tomorrow' },
    ];
    for (const change of bad) {
      const result = saveConnection(box.repo, { ...CONNECTION, ...change }, system);
      assert.deepEqual(result, { ok: false, code: 'invalidInput' }, JSON.stringify(change));
    }
    assert.deepEqual(box.calls(), []);
    assert.deepEqual(box.written(), []);
  });

  test('refuses a stored file that was changed, and can still remove it', () => {
    const { box, system } = setup();
    saved(saveConnection(box.repo, CONNECTION, system));
    const record = box.written().find((f) => f.path.endsWith('.json'));
    assert.ok(record);
    const good = JSON.parse(record.text) as Record<string, unknown>;
    const bad = [
      'not json',
      '[]',
      'null',
      JSON.stringify({ ...good, extra: 1 }),
      JSON.stringify({ ...good, version: '1' }),
      JSON.stringify({ ...good, tokenStore: 'elsewhere' }),
      JSON.stringify({ ...good, gitCommonDir: '/somewhere/else' }),
      JSON.stringify({ ...good, room: { id: 'r_1' } }),
      JSON.stringify({ ...good, serverUrl: 3 }),
    ];
    for (const text of bad) {
      writeFileSync(record.path, text);
      assert.equal(code(loadConnection(box.repo, system)), 'configInvalid', text);
    }
    assert.equal(saved(removeConnection(box.repo, system)).removed, true);
    assert.deepEqual(box.written(), []);
  });
});

const KEYCHAINS = [
  { platform: 'darwin', tool: 'security', store: 'keychain' },
  { platform: 'linux', tool: 'secret-tool', store: 'secret-service' },
] as const;

for (const { platform, tool, store } of KEYCHAINS) {
  describe(`with ${tool}`, () => {
    test('keeps the token in the keychain and never in argv or a file', () => {
      const { box, system } = setup([tool], platform);
      assert.equal(saved(saveConnection(box.repo, CONNECTION, system)).tokenStore, store);
      assert.equal(saved(loadConnection(box.repo, system)).token, TOKEN);
      for (const file of box.written()) assert.ok(!file.text.includes(TOKEN), file.path);
      assert.equal(box.written().length, 1);
      assert.equal(saved(removeConnection(box.repo, system)).removed, true);
      assert.deepEqual(JSON.parse(readFileSync(join(box.root, 'vault.json'), 'utf8')), {});

      const calls = box.calls();
      assert.ok(calls.some((call) => call.stdin.includes(TOKEN)));
      for (const call of calls) {
        assert.ok(!call.args.join(' ').includes('canary'), `token in argv of ${tool}`);
        const words = call.args[0] === '-i' ? call.stdin.trim().split(' ') : call.args;
        const service = words[words.indexOf(tool === 'security' ? '-s' : 'service') + 1];
        assert.equal(service, 'koalacode', words.join(' '));
      }
    });

    test('reports a token that has gone, and a keychain that stops answering', () => {
      const { box, system } = setup([tool], platform);
      saved(saveConnection(box.repo, CONNECTION, system));
      writeFileSync(join(box.root, 'vault.json'), '{}');
      assert.equal(code(loadConnection(box.repo, system)), 'tokenMissing');
      box.env['FAKE_MODE'] = 'broken';
      assert.notEqual(code(loadConnection(box.repo, system)), 'ok');
      assert.equal(code(removeConnection(box.repo, system)), 'tokenStoreFailed');
      assert.equal(box.written().length, 1, 'the record stays until the token is gone');
    });

    for (const fault of ['broken', 'forgets']) {
      test(`falls back to the file when the keychain is ${fault}, and says so`, () => {
        const { box, system } = setup([tool], platform);
        box.env['FAKE_MODE'] = fault;
        assert.equal(saved(saveConnection(box.repo, CONNECTION, system)).tokenStore, 'file');
        assert.equal(saved(loadConnection(box.repo, system)).token, TOKEN);
      });
    }

    test('a chatty tool does not put the token on stdout or stderr', () => {
      const { box } = setup([tool], platform);
      const config = new URL('../src/config/index.ts', import.meta.url).href;
      const script = `
        const c = await import(${JSON.stringify(config)});
        const system = { env: process.env, platform: ${JSON.stringify(platform)} };
        const results = [
          c.saveConnection(process.cwd(), ${JSON.stringify(CONNECTION)}, system),
          c.loadConnection(process.cwd(), system),
          c.removeConnection(process.cwd(), system),
        ];
        console.log(results.map((r) => r.ok).join());
      `;
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: box.repo,
        env: { ...box.env, FAKE_MODE: 'chatty' },
        encoding: 'utf8',
      });
      assert.equal(child.status, 0, child.stderr);
      assert.equal(child.stdout, 'true,true,true\n');
      assert.ok(!child.stderr.includes('canary'), 'token reached stderr');
    });
  });
}

test('never runs a keychain tool found through a relative PATH entry', () => {
  const { box, system } = setup();
  const ran = join(box.root, 'planted-ran');
  writeFileSync(join(box.repo, 'security'), `#!/bin/sh\n: > '${ran}'\n`);
  chmodSync(join(box.repo, 'security'), 0o755);
  box.env['PATH'] = `${relative(process.cwd(), box.repo)}:${box.bin}`;
  assert.equal(saved(saveConnection(box.repo, CONNECTION, system)).tokenStore, 'file');
  assert.equal(existsSync(ran), false);
});
