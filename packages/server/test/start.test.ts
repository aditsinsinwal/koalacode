/** KC-128. The command that starts the server (D-118): its options, output, files, signals and exit codes. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { StartFailure } from '../src/index.ts';
import { run } from '../src/start.ts';
import { opened, SETTINGS } from './helpers.ts';
import {
  call,
  FROM,
  folderFor,
  invalid,
  listening,
  ok,
  raw,
  refused,
  within,
} from './http-helpers.ts';
import {
  ABSENT,
  type Certificate,
  certificate,
  fakeNetwork,
  gate,
  LIMIT,
  PRIVATE,
  reachedAt,
  refusedAt,
  secure,
  TAILNET,
  takenPort,
  unfinished,
} from './start-helpers.ts';

const HERE = /http:\/\/127\.0\.0\.1:(\d+)/;
const SETUP = /setup_[\w-]{43}/;
const NAMES = ['den.example', 'attic.example'];
const DEFAULT_FILE = join('koalacode', 'room.sqlite');

interface Settings {
  env?: Record<string, string>;
  /** `null` for a person without a home folder. */
  home?: string | null;
  isTerminal?: boolean;
}

/** One start of the command. */
interface Started {
  /** Everything it has said, on both outputs. */
  said: () => string;
  /** What it said about a problem. */
  problem: () => string;
  /** Waits until it says this. */
  says: (pattern: RegExp) => Promise<RegExpExecArray>;
  signal: () => void;
  /** `null` while it runs. */
  code: () => number | null;
  exit: () => Promise<number>;
  /** Waits until it listens, and gives the way to reach it. */
  door: () => Promise<ReturnType<typeof reachedAt>>;
  stop: () => Promise<void>;
}

/** A home folder of its own. Whatever still runs after the test is stopped. */
function person(t: TestContext) {
  const all: Started[] = [];
  const folder = folderFor(t, async () => {
    for (const one of all) {
      one.signal();
      one.signal();
      await one.exit().catch(() => {});
    }
    // What a broken command leaves open would keep the process alive.
    for (const server of listening) {
      server.close();
      server.closeAllConnections();
    }
  });
  const home = join(folder, 'home');
  mkdirSync(home);
  const start = (args: string[], over: Settings = {}): Started => {
    const text = { out: '', problem: '' };
    let listener = () => {};
    let code: number | null = null;
    let broken: unknown;
    const ended = run({
      args,
      env: over.env ?? {},
      home: over.home === null ? undefined : (over.home ?? home),
      isTerminal: over.isTerminal ?? false,
      print: (line: string) => {
        text.out += `${line}\n`;
      },
      printError: (line: string) => {
        text.problem += `${line}\n`;
      },
      onSignal: (given: () => void) => {
        listener = given;
      },
    }) as Promise<number>;
    ended.then(
      (given) => {
        code = given;
      },
      (error) => {
        broken = error;
      },
    );
    const said = () => text.out + text.problem;
    const one: Started = {
      said,
      problem: () => text.problem,
      says: async (pattern) => {
        const end = performance.now() + LIMIT;
        while (performance.now() < end) {
          const found = pattern.exec(said());
          if (found) return found;
          if (broken !== undefined) assert.fail(`it threw: ${broken}`);
          if (code !== null) assert.fail(`it ended with ${code} and said: ${said()}`);
          await new Promise((done) => setTimeout(done, 5));
        }
        return assert.fail(`it never said ${pattern}, only: ${said()}`);
      },
      signal: () => listener(),
      code: () => code,
      exit: () => within(ended, 'the end', LIMIT),
      door: async () => reachedAt(Number((await one.says(HERE))[1])),
      stop: async () => {
        one.signal();
        assert.equal(await one.exit(), 0, said());
      },
    };
    all.push(one);
    return one;
  };
  return { folder, home, start };
}

/** It says what is wrong and what to do next, and nothing that isn't for the person. */
function isClear(text: string, hint: string): void {
  const sentences = text.split(/[.:?!]\s+|\n/).filter((part) => /\w/.test(part));
  assert.ok(sentences.length >= 2, `${hint}: a problem and a next step, not: ${text}`);
  assert.doesNotMatch(text, /^\s+at .+:\d+|\w*Error:|\bERR_\w+|\[object|undefined/m, hint);
  assert.doesNotMatch(text, /setup_|wombat/, hint);
}

const mode = (path: string): string => (statSync(path).mode & 0o777).toString(8);

const makeRoom = (door: ReturnType<typeof reachedAt>, setupCode: string) =>
  call(door, 'POST /v1/room', { body: { setupCode, ownerName: 'sam', settings: SETTINGS } });

// Where it listens.

test('it uses port 5625 on this computer, and no other when that is taken', async (t) => {
  const { start } = person(t);
  await t.test('free', async (t) => {
    const doors = await fakeNetwork(t, { 5625: 0 });
    const one = start([]);
    await one.says(/http:\/\/127\.0\.0\.1:5625\b/);
    assert.deepEqual(
      doors.map(({ host, asked }) => ({ host, asked })),
      [{ host: '127.0.0.1', asked: 5625 }],
    );
    await one.stop();
  });
  await t.test('taken', async (t) => {
    const port = await takenPort(t);
    const doors = await fakeNetwork(t, { 5625: port });
    const one = start([]);
    assert.equal(await one.exit(), 1);
    assert.deepEqual(
      doors.map(({ asked }) => asked),
      [5625],
    );
    isClear(one.problem(), 'taken');
  });
});

/** The four options that belong together. */
const secureArgs = (host: string, { certFile, keyFile }: Certificate, names = NAMES): string[] => [
  ...['--host', host, '--tls-cert', certFile, '--tls-key', keyFile],
  ...names.flatMap((name) => ['--name', name]),
];

test('with a certificate, others use HTTPS and this computer keeps plain HTTP', async (t) => {
  const { folder, start } = person(t);
  const den = certificate(folder, 'den', NAMES);
  for (const host of [PRIVATE, TAILNET]) {
    await t.test(host, async (t) => {
      const doors = await fakeNetwork(t);
      const one = start(['--port', '0', ...secureArgs(host, den)]);
      const { port } = await one.door();
      const [own, others] = [`http://127.0.0.1:${port}`, `https://den.example:${port}`];
      await one.says(new RegExp(others.replaceAll('.', '\\.')));
      const lines = one.said().split('\n');
      const isFor = (address: string, other: string, who: RegExp) =>
        lines.some((line) => line.includes(address) && !line.includes(other) && who.test(line));
      assert.ok(isFor(own, others, /koala init|this computer/i), one.said());
      assert.ok(isFor(others, own, /member/i), one.said());

      assert.deepEqual(doors.map((door) => door.host).sort(), ['127.0.0.1', host].sort());
      const away = doors.find((door) => door.host === host) ?? assert.fail();
      assert.equal(away.port, port);
      for (const name of NAMES) {
        assert.equal((await secure(away, { name, ca: den.cert })).status, 200, name);
      }
      const evil = { name: 'den.example', ca: den.cert, headers: { Host: `evil.example:${port}` } };
      refused(await secure(away, evil), invalid(null, 'not-allowed'));
      ok(await call(reachedAt(port), 'GET /v1/health'));
      await one.stop();
      assert.doesNotMatch(one.said(), /-----|PRIVATE KEY/);
      for (const line of `${den.cert}\n${den.key}`.split('\n')) {
        assert.ok(line === '' || !one.said().includes(line), 'the certificate or key');
      }
    });
  }
});

test('a certificate or key that will not do is a problem, and no text has what is in it', async (t) => {
  const { folder, start } = person(t);
  const doors = await fakeNetwork(t);
  const den = certificate(folder, 'den', NAMES);
  const other = certificate(folder, 'other', NAMES);
  const missing = join(folder, 'missing.pem');
  const junk = join(folder, 'junk.pem');
  writeFileSync(junk, 'wombat-content\n'.repeat(5));
  const DAY = 86_400_000;
  const cases: Record<string, { args: string[]; later?: number }> = {
    'no certificate': { args: secureArgs(PRIVATE, { ...den, certFile: missing }) },
    'no key': { args: secureArgs(PRIVATE, { ...den, keyFile: missing }) },
    'a folder': { args: secureArgs(PRIVATE, { ...den, certFile: folder }) },
    'a certificate that is none': { args: secureArgs(PRIVATE, { ...den, certFile: junk }) },
    'a key that is none': { args: secureArgs(PRIVATE, { ...den, keyFile: junk }) },
    'the two files swapped': {
      args: secureArgs(PRIVATE, { ...den, certFile: den.keyFile, keyFile: den.certFile }),
    },
    'the key of another': { args: secureArgs(PRIVATE, { ...den, keyFile: other.keyFile }) },
    'a name it does not have': { args: secureArgs(PRIVATE, den, [...NAMES, 'evil.example']) },
    expired: { args: secureArgs(PRIVATE, den), later: 2 * DAY },
  };
  const contents = [den.cert, den.key, other.key].flatMap((text) =>
    text.split('\n').filter((line) => line.length > 0),
  );
  for (const [hint, { args, later = 0 }] of Object.entries(cases)) {
    // The certificate lasts a day, so it has expired when it is the day after tomorrow.
    if (later > 0) t.mock.timers.enable({ apis: ['Date'], now: Date.now() + later });
    const one = start(['--port', '0', ...args]);
    const code = await Promise.race([
      one.exit(),
      one.door().then(
        () => 'it started',
        () => null,
      ),
    ]);
    if (later > 0) t.mock.timers.reset();
    assert.equal(code ?? one.code(), 1, `${hint}: ${one.said()}`);
    isClear(one.problem(), hint);
    for (const line of contents) assert.ok(!one.said().includes(line), hint);
    assert.equal(doors.length, 0, hint);
  }
});

test('an address that stands for all networks is refused, also with a certificate', async (t) => {
  const { folder, start } = person(t);
  const doors = await fakeNetwork(t);
  const den = certificate(folder, 'den', NAMES);
  for (const host of ['0.0.0.0', '::', '0', '0.0', '::0', '::ffff:0.0.0.0']) {
    const one = start(['--port', '0', ...secureArgs(host, den)]);
    assert.equal(await one.exit(), 2, `${host}: ${one.said()}`);
    isClear(one.problem(), host);
  }
  assert.equal(doors.length, 0);
});

// The room's file.

test("the file is in the person's data folder, unless --file names another", async (t) => {
  const { folder, home, start } = person(t);
  const data = join(folder, 'data');
  // Relative, but not in the repository, in case it is used after all.
  const unwanted = join(folder, 'unwanted');
  const XDG_DATA_HOME = relative(process.cwd(), unwanted);
  const usual = join(home, '.local', 'share', DEFAULT_FILE);
  const other = join(folder, 'other.sqlite');
  const third = join(folder, 'third', DEFAULT_FILE);
  const cases: [string, string[], Settings][] = [
    [usual, [], {}],
    [usual, [], { env: { XDG_DATA_HOME: '' } }],
    [usual, [], { env: { XDG_DATA_HOME } }],
    [join(data, DEFAULT_FILE), [], { env: { XDG_DATA_HOME: data } }],
    [third, [], { env: { XDG_DATA_HOME: join(folder, 'third') }, home: null }],
    [other, ['--file', other], { home: null }],
  ];
  for (const [file, args, over] of cases) {
    const one = start(['--port', '0', ...args], over);
    await one.door();
    // Only the file of a store that is open has this one next to it.
    assert.ok(existsSync(`${file}-wal`), `${file} with ${JSON.stringify(over)}`);
    await one.stop();
  }

  for (const env of [{}, { XDG_DATA_HOME }]) {
    const one = start(['--port', '0'], { env, home: null });
    assert.equal(await one.exit(), 1, one.said());
    isClear(one.problem(), 'no home folder');
    assert.match(one.problem(), /--file/);
  }
  assert.equal(existsSync(unwanted), false);
});

test('missing folders and the file are for this user only, and other folders stay as they are', async (t) => {
  const { folder, home, start } = person(t);
  const shared = join(folder, 'shared');
  mkdirSync(shared);
  mkdirSync(join(home, '.local'));
  for (const path of [shared, join(home, '.local')]) chmodSync(path, 0o755);
  const named = join(shared, 'a', 'b', 'den.sqlite');
  for (const args of [[], ['--file', named]]) {
    const one = start(['--port', '0', ...args]);
    await one.door();
    await one.stop();
  }
  const share = join(home, '.local', 'share');
  const made = [share, join(share, 'koalacode'), join(shared, 'a'), join(shared, 'a', 'b')];
  assert.deepEqual(made.map(mode), ['700', '700', '700', '700']);
  assert.deepEqual([shared, join(home, '.local')].map(mode), ['755', '755']);
  assert.deepEqual([join(share, DEFAULT_FILE), named].map(mode), ['600', '600']);
});

// The setup code.

test('the setup code is shown in a terminal, or when --show-setup-code asks for it', async (t) => {
  const { start } = person(t);
  for (const [isTerminal, args] of [
    [true, []],
    [true, ['--show-setup-code']],
    [false, ['--show-setup-code']],
  ] as const) {
    const one = start(['--port', '0', ...args], { isTerminal });
    await one.says(SETUP);
    await one.stop();
  }
  const hidden = start(['--port', '0'], { isTerminal: false });
  await hidden.says(/--show-setup-code/);
  ok(await call(await hidden.door(), 'GET /v1/health'));
  await hidden.stop();
  assert.doesNotMatch(hidden.said(), /setup_/);
});

test('the shown code makes the room, which is still there after a new start', async (t) => {
  const { start } = person(t);
  const args = ['--port', '0', '--show-setup-code'];
  const first = start(args, { isTerminal: true });
  const [code] = await first.says(SETUP);
  const door = await first.door();
  const { token, member } = ok(await makeRoom(door, code));
  ok(await call(door, 'GET /v1/health'));
  await first.stop();
  assert.equal(first.said().split(code).length, 2, 'the code is shown once');
  assert.ok(!first.said().includes(token));

  const second = start(args, { isTerminal: true });
  const again = await second.door();
  assert.equal(ok(await call(again, 'GET /v1/health')).roomReady, true);
  const { items } = ok(await call(again, 'GET /v1/events', { token }));
  assert.ok(items.some(({ on_behalf_of }) => on_behalf_of === `human:${member.id}`));
  await second.stop();
  assert.doesNotMatch(second.said(), /setup_/);
});

// Stopping.

test('a signal finishes the requests in progress, closes the file and ends with 0', async (t) => {
  const { folder, start } = person(t);
  const file = join(folder, 'room.sqlite');
  const one = start(['--port', '0', '--file', file, '--show-setup-code']);
  const [setupCode] = await one.says(SETUP);
  const door = await one.door();
  const { opened: hold, open } = gate();
  const arrived = new Promise((done) => listening.at(-1)?.once('request', done));
  const body = JSON.stringify({ setupCode, ownerName: 'sam', settings: SETTINGS });
  const answer = raw(door, { path: '/v1/room', body, hold });
  await within(arrived, 'the request', LIMIT);
  one.signal();
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(one.code(), null, 'the request is still running');
  open();
  assert.equal((await answer).status, 200);
  assert.equal(await one.exit(), 0);
  assert.equal(await refusedAt(door.port), 'ECONNREFUSED');
  assert.equal(existsSync(`${file}-wal`), false, 'the file is closed');
  const store = opened(file);
  t.after(() => store.close());
  assert.notEqual(
    store.read((tx) => tx.room()),
    null,
  );
});

test('a second signal does not wait for a request in progress', async (t) => {
  const { start } = person(t);
  const one = start(['--port', '0']);
  const { port } = await one.door();
  const arrived = new Promise((done) => listening.at(-1)?.once('request', done));
  const socket = await unfinished(t, port);
  await within(arrived, 'the request', LIMIT);
  one.signal();
  await new Promise((done) => setTimeout(done, 50));
  assert.equal(one.code(), null, 'the first signal waits');
  one.signal();
  assert.equal(await one.exit(), 0);
  socket.destroy();
});

// What it prints.

test('requests are printed only with --log, and never who sent them', async (t) => {
  const { folder, start } = person(t);
  const headers = { [FROM]: '192.0.2.7' };
  const requests = async (args: string[], file: string) => {
    const all = ['--port', '0', '--file', join(folder, file), '--show-setup-code', ...args];
    const one = start(all);
    const [code] = await one.says(SETUP);
    const door = await one.door();
    const before = one.said();
    const { token, member } = ok(await makeRoom(door, code));
    ok(await call(door, 'GET /v1/health', { headers }));
    ok(await call(door, 'GET /v1/events', { token, query: '?limit=7', headers }));
    await raw(door, { method: 'GET', path: '/v1/wombat', token, headers });
    const after = () => one.said().slice(before.length);
    return { one, after, secrets: [code, token, member.id, 'sam', '192.0.2.7', 'limit', 'wombat'] };
  };
  const quiet = await requests([], 'quiet.sqlite');
  assert.equal(quiet.after(), '');
  await quiet.one.stop();

  const { one, after, secrets } = await requests(['--log'], 'log.sqlite');
  await one.says(/GET \/v1\/events/);
  await one.stop();
  const lines = after().split('\n');
  const expected = ['POST /v1/room', 'GET /v1/health', 'GET /v1/events'];
  for (const endpoint of expected) {
    const found = lines.filter((line) => line.includes(endpoint));
    assert.equal(found.length, 1, `${endpoint} in: ${after()}`);
    assert.match(found[0] ?? '', /\d{2}:\d{2}/, 'the time');
    assert.match(found[0] ?? '', /\b200\b/, 'the status');
    assert.match(found[0] ?? '', /\d ?m?s\b/, 'the duration');
  }
  assert.ok(
    lines.some((line) => /\b404\b/.test(line)),
    'an endpoint that does not exist',
  );
  for (const secret of secrets) assert.ok(!after().includes(secret), secret);
});

// What goes wrong.

test('a wrong option ends with 2, and nothing is made', async (t) => {
  const { folder, home, start } = person(t);
  const doors = await fakeNetwork(t);
  const four = secureArgs(PRIVATE, certificate(folder, 'den', NAMES), ['den.example']);
  const pairs = [0, 2, 4, 6].map((at) => four.slice(at, at + 2));
  // Every choice of some of the four without the others.
  const some = Array.from({ length: 14 }, (_, i) =>
    pairs.filter((_, bit) => ((i + 1) >> bit) & 1).flat(),
  );
  const ports = ['', 'abc', '-1', '65536', '1.5', '0x10', '1e3', '+80', ' 80', '80 ', '８０'];
  const wrong = [
    ['--wombat-option'],
    ['-p', '0'],
    ['extra'],
    ['--', 'extra'],
    ['--port'],
    ['--port', '-1'],
    ...ports.map((port) => [`--port=${port}`]),
    ...some,
    ['--file='],
    // One of the four is empty, or there twice.
    ...pairs.map(([option], i) => [...pairs.toSpliced(i, 1).flat(), `${option}=`]),
    ...pairs.slice(0, 3).map((pair) => [...four, ...pair]),
    // There is no plain HTTP for other computers.
    ['--host', PRIVATE, '--private-network'],
    [...four, '--private-network'],
    [...four, '--allowed-host', 'den.example'],
    ['--file', join(home, 'a'), '--file', join(home, 'b')],
    ['--port', '0', '--port', '0'],
    ['--log', '--log'],
    ['--log=yes'],
    ['--show-setup-code=no'],
  ];
  for (const args of wrong) {
    // A port that the system chooses, in case it starts after all.
    const all = args.some((arg) => arg.startsWith('--port')) ? args : ['--port', '0', ...args];
    const one = start(all, { isTerminal: true });
    const hint = JSON.stringify(args);
    const code = await Promise.race([
      one.exit(),
      one.door().then(
        () => 'it started',
        () => null,
      ),
    ]);
    assert.equal(code ?? one.code(), 2, `${hint}: ${one.said()}`);
    const text = one.problem().replaceAll('wombat-option', '');
    isClear(text, hint);
  }
  assert.deepEqual(readdirSync(home), []);
  assert.equal(doors.length, 0);
});

test('each reason not to start has a text with a next step', async (t) => {
  const { folder, start } = person(t);
  const taken = await takenPort(t);
  await fakeNetwork(t);
  const den = certificate(folder, 'den', NAMES);
  const paths = (name: string) => join(folder, name);
  writeFileSync(paths('damaged'), 'wombat-content');
  mkdirSync(paths('unavailable'));
  const newer = new DatabaseSync(paths('newer'));
  newer.exec('pragma user_version = 9999');
  newer.close();
  opened(paths('busy')).close();
  const other = new DatabaseSync(paths('busy'));
  t.after(() => other.close());
  // A lock that keeps readers out too, which a write-ahead log would not.
  other.exec('pragma journal_mode = delete; begin exclusive');

  // The other two are about a host without HTTPS or without names, which the options rule out.
  type Reachable = Exclude<StartFailure['code'], 'notPrivate' | 'noAllowedHosts'>;
  const cases: Partial<Record<Reachable, { args: string[]; hint: RegExp }>> = {
    storeNewer: { args: ['--file', paths('newer')], hint: /newer/i },
    storeDamaged: { args: ['--file', paths('damaged')], hint: /./ },
    storeBusy: { args: ['--file', paths('busy')], hint: /./ },
    storeUnavailable: { args: ['--file', paths('unavailable')], hint: /./ },
    portInUse: { args: ['--port', String(taken)], hint: /--port/ },
    cannotListen: { args: secureArgs(ABSENT, den), hint: /--host|address/ },
  };
  const texts = new Set<string>();
  for (const [code, { args, hint }] of Object.entries(cases)) {
    const port = args.includes('--port') ? [] : ['--port', '0'];
    const one = start([...port, ...args], { isTerminal: true });
    assert.equal(await one.exit(), 1, code);
    isClear(one.said(), code);
    assert.match(one.problem(), hint, code);
    // Two reasons may not share a text that differs only in what the person typed.
    texts.add(args.reduce((text, arg) => text.replaceAll(arg, ''), one.problem()));
  }
  assert.equal(texts.size, Object.keys(cases).length, [...texts].join('\n'));
  assert.equal(readFileSync(paths('damaged'), 'utf8'), 'wombat-content');
});

// The real command.

test('npm run server passes on its options, both signals and the exit code', async (t) => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const [node, ...script] = String(scripts.server ?? assert.fail('no script `server`')).split(' ');
  assert.equal(node, 'node');
  const folder = folderFor(t);
  const { XDG_DATA_HOME: _, ...env } = process.env;
  const options = { cwd: root, env: { ...env, HOME: folder } };
  const usual = join(folder, '.local', 'share', DEFAULT_FILE);

  const wrong = spawnSync(process.execPath, [...script, '--port', 'abc'], {
    ...options,
    encoding: 'utf8',
    timeout: LIMIT,
  });
  assert.equal(wrong.status, 2, wrong.stderr);
  assert.deepEqual(readdirSync(folder), []);

  for (const signals of [['SIGTERM'], ['SIGINT', 'SIGTERM']] as const) {
    const child = spawn(process.execPath, [...script, '--port', '0'], options);
    t.after(() => child.kill('SIGKILL'));
    const ended = once(child, 'close');
    let text = '';
    const port = new Promise<number>((done, fail) => {
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8').on('data', (part: string) => {
          text += part;
          const found = HERE.exec(text)?.[1];
          if (found !== undefined && text.includes('--show-setup-code')) done(Number(found));
        });
      }
      ended.then(() => fail(new assert.AssertionError({ message: `it ended: ${text}` })), fail);
    });
    const door = reachedAt(await within(port, 'the address', LIMIT));
    assert.ok(existsSync(usual));
    if (signals.length === 2) await unfinished(t, door.port);
    ok(await call(door, 'GET /v1/health'));
    for (const signal of signals) child.kill(signal);
    assert.deepEqual(await within(ended, 'the end', LIMIT), [0, null], text);
    // Its output is not a terminal.
    assert.doesNotMatch(text, /setup_|Warning/);
    if (signals.length === 1) assert.equal(existsSync(`${usual}-wal`), false, 'the file is closed');
  }
});
