/**
 * KC-115, KC-154, KC-159, KC-161. The bench runs the real hooks against a real server, and doesn't
 * believe a hook that is wrong (D-119). I/O in a temporary folder and on loopback, with synthetic data. No keychain.
 */
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { StatementSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { verifyChain } from '../../packages/core/src/index.ts';
import { openStore } from '../../packages/server/src/store/store.ts';
import { type BenchOptions, bench, HOOKS, type Hook } from './bench.ts';
import { isGood } from './bench-report.ts';
import { FULL, makeRoom, type RoomCounts, SMALL } from './bench-room.ts';

// The bench makes its folder in here, so anything that it leaves behind shows.
const base = realpathSync(mkdtempSync(join(tmpdir(), 'kc115-')));
const temp = join(base, 'tmp');
mkdirSync(temp);
const before = { TMPDIR: process.env['TMPDIR'], KC_CANARY: process.env['KC_CANARY'] };
Object.assign(process.env, { TMPDIR: temp, KC_CANARY: 'do not pass on' });
after(() => {
  for (const [name, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(base, { recursive: true, force: true });
});

const tiny: RoomCounts = {
  members: 3,
  leases: 4,
  approvals: 2,
  events: 25,
  decisions: 3,
  tasks: 2,
  handoffs: 1,
};
/** One tiny room, so that a test takes seconds. */
const quick: BenchOptions = {
  samples: 1,
  warmups: 0,
  rooms: [{ name: 'tiny', counts: tiny }],
  heldGlobs: 400,
  note: () => {},
};
const targeted = (rows: Awaited<ReturnType<typeof bench>>) =>
  rows.filter((row) => row.targetMs !== null);

/** A loaded computer can miss the 800 ms that a hook waits for the room, so errors get another chance. */
async function calmBench(options: BenchOptions) {
  let rows = await bench(options);
  for (let tries = 0; tries < 3 && rows.some((row) => row.errors > 0); tries += 1) {
    rows = await bench(options);
  }
  return rows;
}

test('the rooms have the sizes of D-119, and a room holds what was asked for', () => {
  const nothing = { leases: 0, approvals: 0, decisions: 0, tasks: 0, handoffs: 0 };
  assert.deepEqual(SMALL, { ...nothing, members: 2, events: 200 });
  assert.deepEqual(FULL, {
    members: 10,
    leases: 200,
    approvals: 500,
    events: 20_000,
    decisions: 200,
    tasks: 200,
    handoffs: 50,
  });

  const folder = mkdtempSync(join(base, 'room-'));
  const { file } = makeRoom(folder, tiny);
  assert.ok(file.startsWith(folder));
  const opened = openStore({ file, clock: () => new Date() });
  assert.ok(opened.ok);
  try {
    opened.value.read((tx) => {
      const events = tx.events({ after: null, limit: 1000 }) ?? [];
      const { leases } = tx.leaseTable();
      const found: RoomCounts = {
        members: tx.members().length,
        leases: leases.length,
        approvals: tx.approvals().length,
        events: events.length,
        decisions: tx.memory.decisions().length,
        tasks: tx.memory.tasks().length,
        handoffs: tx.memory.handoffs().length,
      };
      assert.deepEqual(found, tiny);
      assert.equal(verifyChain(events, null).ok, true);
      for (const { state, globs, expiresAt } of leases) {
        assert.deepEqual([state, globs.length, expiresAt > tx.now], ['live', 2, true]);
      }
    });
  } finally {
    opened.value.close();
  }
});

test('the hooks are the commands that the clients run, with the targets of the brief', () => {
  const packages = join(import.meta.dirname, '..', '..', 'packages');
  const read = (path: string) => JSON.parse(readFileSync(join(packages, path), 'utf8'));
  const claude = read('adapter-claude-code/plugin/hooks/hooks.json').hooks;
  const codex = read('adapter-codex/templates/hooks.json').hooks;
  const { bin } = read('adapter-codex/package.json');
  const expected = (['PreToolUse', 'SessionStart'] as const).flatMap((event) => {
    const targetMs = event === 'PreToolUse' ? 150 : 1000;
    const [script, ...rest] = claude[event].at(-1).hooks[0].args;
    const plugin = join(packages, 'adapter-claude-code/plugin');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the plugin's own placeholder
    const main = resolve(script.replace('${CLAUDE_PLUGIN_ROOT}', plugin));
    const [name, ...words] = codex[event][0].hooks[0].command.split(' ');
    return [
      { client: 'claude-code', event, args: [main, ...rest], targetMs },
      {
        client: 'codex',
        event,
        args: [join(packages, 'adapter-codex', bin[name]), ...words],
        targetMs,
      },
    ];
  });
  const order = (hook: { client: string; event: string }) => `${hook.event} ${hook.client}`;
  assert.deepEqual(
    [...HOOKS].sort((a, b) => order(a).localeCompare(order(b))),
    expected,
  );
});

test('both adapters reach the room, and the server is measured alone', async () => {
  // The times don't matter here, so that a slow computer can't fail this.
  const hooks = HOOKS.map((hook) => ({ ...hook, targetMs: 60_000 }));
  const rows = await calmBench({ ...quick, warmups: 1, hooks });
  assert.deepEqual(
    rows.map((row) => [row.name, row.samples, row.errors, row.result]),
    [
      ...HOOKS.map(({ client, event }) => `tiny ${client} ${event}`),
      ...['decide', 'claim', 'session', 'brief', 'status'].map((what) => `tiny server ${what}`),
      'dearest claim',
      'git alone',
      'disk write alone',
      'disk write alone, no fullfsync',
    ].map((name) => [name, 1, 0, 'passed']),
  );
  assert.deepEqual(readdirSync(temp), []);
});

test('a hook that crashes or answers wrongly is an error and never a sample', async () => {
  const seen = join(base, 'env.json');
  const answer = (hookEventName: string, fields: object) =>
    `console.log(${JSON.stringify(JSON.stringify({ hookSpecificOutput: { hookEventName, ...fields } }))})`;
  const save = `require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env))`;
  const wrong: [event: Hook['event'], script: string][] = [
    ['PreToolUse', `${save}; process.exit(3)`],
    // An allowed call is silent too. This one never asked the room.
    ['PreToolUse', ''],
    ['PreToolUse', answer('PreToolUse', { permissionDecision: 'deny' })],
    // Without a brief.
    ['SessionStart', ''],
    ['SessionStart', answer('SessionStart', { additionalContext: '' })],
  ];
  const hooks = wrong.map(
    ([event, script]): Hook => ({ client: 'codex', event, args: ['-e', script], targetMs: 60_000 }),
  );
  const notes: string[] = [];
  const rows = await bench({ ...quick, samples: 2, hooks, note: (line) => notes.push(line) });
  assert.deepEqual(
    targeted(rows).map((row) => [row.samples, row.errors, row.result]),
    wrong.map(() => [0, 2, 'failed']),
  );
  assert.equal(isGood(rows), false);
  assert.deepEqual(readdirSync(temp), []);
  // Each of them is said, with what the server did in that time.
  const said = notes.filter((line) => line.startsWith('tiny '));
  assert.equal(said.length, 2 * wrong.length);
  for (const line of said)
    assert.match(line, /^tiny codex \w+: the .+\n {2}This run took \d+ ms, /s);
  assert.match(said[0] ?? '', /the hook ended with 3\n/);

  // What a hook is given: a home of its own, nothing of ours, and no way to a keychain.
  const env = JSON.parse(readFileSync(seen, 'utf8'));
  assert.ok(env.HOME.startsWith(temp), env.HOME);
  assert.equal(env.KC_CANARY, undefined);
  for (const folder of env.PATH.split(delimiter)) {
    for (const tool of ['security', 'secret-tool']) {
      assert.ok(!existsSync(join(folder, tool)), `${tool} in ${folder}`);
    }
  }
});

test('a slow server fails the bench', async () => {
  // A target as long as the delay, because a hook asks twice in its first run. On a busy computer a
  // longer delay takes it past the 800 ms after which it gives up.
  const delayMs = 100;
  const log = join(base, 'order.txt');
  const hooks = HOOKS.filter(({ event }) => event === 'PreToolUse').map((hook) => {
    const note = `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(log)}, '${hook.client}\\n');`;
    const args = ['--import', `data:text/javascript,${encodeURIComponent(note)}`, ...hook.args];
    return { ...hook, args, targetMs: delayMs };
  });
  const notes: string[] = [];
  const note = (line: string) => notes.push(line);
  const rows = await calmBench({ ...quick, delayMs, hooks, note });
  const slow = targeted(rows);
  assert.equal(slow.length, 2);
  for (const row of slow) {
    assert.deepEqual([row.samples, row.errors, row.result], [1, 0, 'failed'], row.name);
    assert.ok(row.p95 !== null && row.p95 >= delayMs, row.name);
    assert.match(row.reason, /earlier rounds: [\d.]+, [\d.]+$/, 'it had three rounds');
  }
  // A round comes after every other hook had its own, so that one busy spell doesn't cover them all.
  const order = readFileSync(log, 'utf8').trim().split('\n').slice(-6);
  const [first, second] = hooks.map(({ client }) => client);
  assert.deepEqual(order, [first, second, first, second, first, second]);
  // The delay is a wait of the server, and the note on the slowest run says so.
  const slowest =
    /the slowest run took (\d+) ms, [\d.]+ s after the start\. The server was busy for (\d+) ms/;
  const [, ms, busyMs] = slowest.exec(notes.at(-1) ?? '') ?? [];
  assert.ok(Number(busyMs) >= delayMs && Number(busyMs) <= Number(ms), notes.at(-1));
  // The start of a hook can take that long too. The server's own time can't, without the delay.
  const decide = rows.find(({ name }) => name === 'tiny server decide');
  assert.ok((decide?.p95 ?? 0) >= delayMs, `${decide?.p95} ms`);
  assert.equal(isGood(rows), false);
});

test('the note on a slow run says how long the commits of the store took', async () => {
  const { run } = StatementSync.prototype;
  const delayMs = 20;
  const slow = function (this: StatementSync, ...values: never[]) {
    if (this.sourceSQL === 'commit') {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    }
    return Reflect.apply(run, this, values);
  };
  StatementSync.prototype.run = slow;
  try {
    const hooks = HOOKS.slice(0, 1).map((hook) => ({ ...hook, targetMs: 60_000 }));
    const notes: string[] = [];
    await calmBench({ ...quick, hooks, note: (line) => notes.push(line) });
    // The bench caught the calls only while it ran.
    assert.equal(StatementSync.prototype.run, slow);
    const slowest = /busy for (\d+) ms .+ Its commits took (\d+) ms\.$/;
    const line = notes.findLast((note) => note.includes('the slowest run took'));
    const [, busyMs, commitMs] = slowest.exec(line ?? '') ?? [];
    assert.ok(Number(commitMs) >= delayMs && Number(commitMs) <= Number(busyMs) + 1, line);
    for (const name of ['git alone', 'disk write alone', 'disk write alone, no fullfsync']) {
      const start = `${name}: the slowest of all runs took `;
      assert.ok(
        notes.some((note) => note.startsWith(start)),
        name,
      );
    }
    assert.ok(notes.some((note) => /^git is .+git/.test(note)));
  } finally {
    StatementSync.prototype.run = run;
  }
});
