/**
 * KC-120. When the server prunes, what it does when that fails, and that nothing is left in the files
 * (D-121, 1, 6 and 11).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { connect as connectSocket } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';

import { startPruning } from '../src/prune.ts';
import { run } from '../src/start.ts';
import { MIGRATIONS } from '../src/store/migrations.ts';
import type { Store } from '../src/store/store.ts';
import {
  at,
  connect,
  dump,
  event,
  newRoom as newStoreRoom,
  opened,
  SAM,
  SETTINGS,
  type Room as StoreRoom,
  seal,
  tempFolder,
} from './helpers.ts';
import {
  call,
  createRoom,
  folderFor,
  listening,
  newRoom,
  newServer,
  ok,
  until,
  within,
} from './http-helpers.ts';
import {
  addItems,
  appendAt,
  checkpointsOf,
  DAY,
  days,
  decisionAt,
  exported,
  FOREVER,
  handoffAt,
  isSound,
  itemsOf,
  keep,
  logOf,
  nudgeAt,
} from './prune-helpers.ts';
import { LIMIT, reachedAt } from './start-helpers.ts';

/** Milliseconds between two looks. */
const OFTEN = 2;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

interface Job {
  /** How often it has asked for the time. */
  looks: () => number;
  failures: () => number;
  /** Waits until it has looked a few more times. */
  looksOn: () => Promise<void>;
  stop: () => void;
}

/** Prunes the store of a room by the room's clock. It stops after the test. */
function startJob(t: TestContext, { store, clock }: StoreRoom, everyMs?: number): Job {
  const count = { looks: 0, failures: 0 };
  const { stop } = startPruning({
    store,
    clock: () => {
      count.looks += 1;
      return clock.now;
    },
    ...(everyMs === undefined ? {} : { everyMs }),
    onFailure: () => {
      count.failures += 1;
    },
  });
  t.after(stop);
  return {
    looks: () => count.looks,
    failures: () => count.failures,
    looksOn: () => {
      const wanted = count.looks + 5;
      return until(() => count.looks >= wanted, 'five more looks');
    },
    stop,
  };
}

/** Content is kept for 7 days, and it is day 8. One of each item is due. */
function dueRoom(t: TestContext): StoreRoom {
  const room = newStoreRoom(t);
  keep(room.store, { events: days(7), content: days(7) });
  addItems(room.store, 0);
  room.clock.now = new Date(at(8 * DAY));
  return room;
}
const isEmpty = (store: Store) => itemsOf(store).length === 0;

const BROKEN = 'wombat-detail';
/** Makes every prune of content fail. */
const breakPruning = (raw: StoreRoom['raw']) =>
  raw.exec(
    `create trigger broken before delete on nudges begin select raise(abort, '${BROKEN}'); end`,
  );
const repair = (raw: StoreRoom['raw']) => raw.exec('drop trigger broken');

// When.

test('it prunes at once', async (t) => {
  const room = dueRoom(t);
  // The next look would be in 10 minutes.
  const job = startJob(t, room);
  await until(() => isEmpty(room.store), 'the first prune');
  assert.equal(job.failures(), 0);
});

test('it prunes once on each UTC day', async (t) => {
  const room = dueRoom(t);
  const { store, clock } = room;
  const job = startJob(t, room, OFTEN);
  await until(() => isEmpty(store), 'the first prune');

  addItems(store, 0);
  // The tests start at 09:00, so this is the last moment of the same day.
  clock.now = new Date('2027-03-12T23:59:59.999Z');
  await job.looksOn();
  assert.equal(isEmpty(store), false, 'the same day');
  clock.now = new Date('2027-03-13T00:00:00.000Z');
  await until(() => isEmpty(store), 'the prune of the next day');
  assert.equal(job.failures(), 0);
});

test('it looks every 10 minutes unless it is told otherwise', async (t) => {
  const room = dueRoom(t);
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const turns = async () => {
    for (let turn = 0; turn < 5; turn += 1) await new Promise((done) => setImmediate(done));
  };
  const job = startJob(t, room);
  await turns();
  assert.ok(isEmpty(room.store));
  addItems(room.store, 0);
  room.clock.now = new Date(at(9 * DAY));
  t.mock.timers.tick(599_999);
  await turns();
  assert.equal(isEmpty(room.store), false, 'a millisecond too early');
  t.mock.timers.tick(1);
  await turns();
  assert.ok(isEmpty(room.store));
  job.stop();
});

test('after a failure it says so and tries again at the next look, on the same day', async (t) => {
  const room = dueRoom(t);
  breakPruning(room.raw);
  const before = dump(room.raw);
  const job = startJob(t, room, OFTEN);
  await until(() => job.failures() >= 3, 'three failures');
  assert.deepEqual(dump(room.raw), before);
  repair(room.raw);
  await until(() => isEmpty(room.store), 'a prune that works');
  const failures = job.failures();
  await job.looksOn();
  assert.equal(job.failures(), failures);
});

test('settings that can not be read are a failure, and the next look after a repair deletes', async (t) => {
  const room = dueRoom(t);
  const { store } = room;
  keep(store, { events: days(7), content: { keep: 'days', days: null } } as never);
  const before = dump(room.raw);
  const job = startJob(t, room, OFTEN);
  await until(() => job.failures() >= 3, 'three failures');
  assert.deepEqual(dump(room.raw), before);
  keep(store, { events: days(7), content: days(7) });
  await until(() => isEmpty(store), 'a prune that works');
});

test('a failure that nobody asked about is no error', async (t) => {
  const room = dueRoom(t);
  breakPruning(room.raw);
  const { store } = room;
  const { stop } = startPruning({ store, clock: () => room.clock.now, everyMs: OFTEN });
  t.after(stop);
  await wait(20);
  repair(room.raw);
  await until(() => isEmpty(store), 'a prune that works');
});

test('after stop it does nothing, and stop can be called twice', async (t) => {
  const room = dueRoom(t);
  const job = startJob(t, room, OFTEN);
  await until(() => isEmpty(room.store), 'the first prune');
  job.stop();
  job.stop();
  const looks = job.looks();
  addItems(room.store, 0);
  room.clock.now = new Date(at(9 * DAY));
  await wait(30);
  assert.equal(job.looks(), looks);
  assert.equal(isEmpty(room.store), false);
});

test('it does not keep the process alive', (t) => {
  const [prune, store] = ['../src/prune.ts', '../src/store/store.ts'].map((path) =>
    JSON.stringify(new URL(path, import.meta.url).href),
  );
  const code = `
    import { startPruning } from ${prune};
    import { openStore } from ${store};
    const opened = openStore({ file: process.argv[1], clock: () => new Date() });
    startPruning({ store: opened.value, clock: () => new Date(), everyMs: 3_600_000 });
    console.log('started');`;
  const args = ['--disable-warning=ExperimentalWarning', '--input-type=module', '--eval', code];
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [...args, '--', join(tempFolder(t), 'room.db')],
    { encoding: 'utf8', timeout: LIMIT },
  );
  assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: 'started\n', stderr: '' });
});

// In parts.

/**
 * Adds events of the tests' first moment. For speed it goes past the store, and their hashes are made up.
 * They are all deleted, so only the last one matters: the next event has to follow it.
 */
function addMany(file: string, count: number, person: string): void {
  const db = new DatabaseSync(file);
  db.function('event_fits', { varargs: true }, () => 1);
  const add = db.prepare('insert into events (body) values (?)');
  const one = seal({ actor_id: person, on_behalf_of: person });
  db.exec('begin immediate');
  for (let index = 1; index <= count; index += 1) {
    const hash = `sha256:${index.toString(16).padStart(64, '0')}`;
    add.run(JSON.stringify({ ...one, event_id: `e_many_${index}`, hash }));
  }
  db.exec('commit');
  db.close();
}

test('no batch follows after stop', async (t) => {
  const room = newStoreRoom(t);
  addMany(room.file, 10_001, 'human:m_ana');
  room.clock.now = new Date(at(31 * DAY));
  const job = startJob(t, room, OFTEN);
  job.stop();
  await wait(30);
  assert.ok(checkpointsOf(room.store).length <= 1);
  assert.ok(logOf(room.store).some(({ event_id }) => event_id === 'e_many_10001'));
  assert.equal(job.failures(), 0);
});

test('25,000 events go in three batches, and a request in between gets its answer', async (t) => {
  const room = await newRoom(t, { pruneEveryMs: OFTEN });
  const store = room.store();
  addMany(room.file, 25_000 - logOf(store).length, `human:${room.owner.id}`);
  assert.equal(logOf(store).length, 25_000);

  // Each time the server asks for the time, a request is on its way before it goes on. It asks at the
  // start of every batch. On a busy computer a batch takes longer than an idle connection is kept.
  const server = listening.at(-1) ?? assert.fail('no server');
  server.keepAliveTimeout = 0;
  const socket = connectSocket(room.port, '127.0.0.1');
  t.after(() => socket.destroy());
  await new Promise((done) => socket.once('connect', done));
  socket.resume();
  const batches = room.raw().prepare('select count(*) as count from checkpoints');
  const done = () => Number(batches.get()?.['count']);
  const answeredAfter: number[] = [];
  server.on('request', (_request, response) => {
    response.on('finish', () => {
      assert.equal(response.statusCode, 200);
      answeredAfter.push(done());
    });
  });
  const lines = ['GET /v1/health HTTP/1.1', `Host: 127.0.0.1:${room.port}`, 'Koala-Version: 1.0'];
  const request = `${lines.join('\r\n')}\r\n\r\n`;
  const later = new Date(at(31 * DAY));
  let sent = 0;
  const { clock } = room;
  Object.defineProperty(clock, 'now', {
    get: () => {
      if (sent < 50) socket.write(request);
      sent += 1;
      return later;
    },
  });
  await until(() => done() === 3, 'three batches');
  await wait(20);

  assert.ok(
    answeredAfter.some((count) => count === 1 || count === 2),
    `answered after ${answeredAfter} batches`,
  );
  assert.deepEqual(
    checkpointsOf(store).map(({ eventsDeleted }) => eventsDeleted),
    [10_000, 10_000, 5_000],
  );
  assert.deepEqual(
    logOf(store).map(({ kind }) => kind),
    ['retention.pruned', 'retention.pruned', 'retention.pruned'],
  );
  isSound(store);
});

// The server.

test('the server prunes when it starts, and on each new day', async (t) => {
  let failures = 0;
  const onPruneFailure = () => {
    failures += 1;
  };
  const room = await newRoom(t, { pruneEveryMs: OFTEN, onPruneFailure });
  const store = room.store();
  keep(store, { events: FOREVER, content: days(7) });
  const body = { title: 'Use UTC', text: 'Why.' };
  const { token } = room.owner;
  const decide = () => call(room, 'POST /v1/decisions', { token, body });
  ok(await decide());
  room.clock.now = new Date(at(8 * DAY));
  await until(() => isEmpty(store), 'the prune of the day');
  ok(await decide());
  await room.server.close();
  room.clock.now = new Date(at(16 * DAY));
  await wait(20);
  assert.equal(isEmpty(store), false, 'a closed server does nothing');
  await room.restart();
  await until(() => isEmpty(store), 'the prune at the start');
  assert.equal(failures, 0, 'nor does it try to');
});

test('a server without a room has nothing to prune, and that is no failure', async (t) => {
  let failures = 0;
  const running = await newServer(t, {
    pruneEveryMs: OFTEN,
    onPruneFailure: () => {
      failures += 1;
    },
  });
  const before = dump(running.raw());
  for (const day of [1, 2, 3]) {
    running.clock.now = new Date(at(day * DAY));
    await wait(10);
  }
  assert.deepEqual(dump(running.raw()), before);
  ok(await createRoom(running));
  assert.equal(failures, 0);
});

test('when pruning fails, the server says so, goes on, and tries again', async (t) => {
  let failures = 0;
  const room = await newRoom(t, {
    pruneEveryMs: OFTEN,
    onPruneFailure: () => {
      failures += 1;
    },
  });
  const store = room.store();
  keep(store, { events: FOREVER, content: days(7) });
  store.write(({ memory }) => {
    const by = {
      createdBy: `human:${room.owner.id}`,
      onBehalfOf: `human:${room.owner.id}`,
    } as const;
    memory.addNudge(nudgeAt('n_1', 0, { ...by, toMemberId: room.owner.id }));
  });
  breakPruning(room.raw());
  room.clock.now = new Date(at(8 * DAY));
  await until(() => failures >= 2, 'two failures');
  const { token } = room.owner;
  assert.equal(ok(await call(room, 'GET /v1/nudges', { token })).items.length, 1);
  ok(await call(room, 'PUT /v1/goal', { token, body: { text: 'Go on.' } }));
  repair(room.raw());
  await until(() => itemsOf(store).join() === 'goal', 'a prune that works');
  assert.doesNotMatch(JSON.stringify([room.answers, room.log, logOf(store)]), new RegExp(BROKEN));
});

test('the start command says in one line on stderr that pruning failed, and goes on', async (t) => {
  let stop = () => {};
  let ended: Promise<number> = Promise.resolve(0);
  const folder = folderFor(t, async () => {
    stop();
    stop();
    await ended;
  });
  const file = join(folder, 'room.db');
  // The command goes by the real clock, so this is long ago.
  const old = opened(file, () => new Date('2020-01-01T00:00:00.000Z'));
  old.write((tx) => {
    const retention = { events: FOREVER, content: days(1) };
    tx.createRoom({ id: 'r_1', settings: { ...SETTINGS, retention } });
    tx.addMember(SAM);
    const by = { createdBy: 'human:m_sam', onBehalfOf: 'human:m_sam' } as const;
    tx.memory.addNudge(nudgeAt('n_1', 0, { ...by, createdAt: '2020-01-01T00:00:00.000Z' }));
  });
  old.close();
  const raw = connect(file);
  breakPruning(raw);
  raw.close();

  const [out, problems]: [string[], string[]] = [[], []];
  ended = run({
    ...{ args: ['--port', '0', '--file', file], env: {}, home: folder, isTerminal: false },
    print: (line) => out.push(line),
    printError: (line) => problems.push(line),
    onSignal: (listener) => {
      stop = listener;
    },
  });
  await until(() => problems.length > 0, 'a line about it');
  const address = /http:\/\/127\.0\.0\.1:(\d+)/;
  await until(() => address.test(out.join('\n')), 'the address');
  const door = reachedAt(Number(address.exec(out.join('\n'))?.[1]));
  assert.equal(ok(await call(door, 'GET /v1/health')).roomReady, true);
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0] ?? '', /^[^\n]*(?:delet|prun)[^\n]*$/i);
  assert.doesNotMatch(problems.join() + out.join(), new RegExp(`${BROKEN}|Error|nudges|SQL`));
  stop();
  assert.equal(await within(ended, 'the end', LIMIT), 0);
});

// What is left in the files.

/** In no other test, so that finding it means something. */
const WORD = 'quokkaberry';
/** More than fits into one page of the file. */
const LONG = `${WORD} `.repeat(700);

/** The files of the store that hold the word. */
const holding = (folder: string): string[] =>
  readdirSync(folder).filter((name) => readFileSync(join(folder, name)).includes(WORD));

test('what was deleted is nowhere in the files any more', async (t) => {
  const room = newStoreRoom(t);
  const { store, folder, file, clock } = room;
  keep(store, { events: days(7), content: days(7) });
  addItems(store, 0, LONG);
  const globs = [`src/${WORD}/**`];
  const { data } = event('e_1');
  store.write((tx) => tx.append(event('e_1', { data: { ...data, globs } })));
  // Some of it is in the file itself, and some is only in the write-ahead log.
  room.raw.exec('pragma wal_checkpoint(truncate)');
  store.write(({ memory }) => {
    memory.addDecision(decisionAt('d_2', 0, { text: LONG }));
    memory.addNudge(nudgeAt('n_2', 0, { text: WORD }));
  });
  assert.deepEqual(holding(folder).sort(), ['room.db', 'room.db-wal']);

  clock.now = new Date(at(8 * DAY));
  const job = startJob(t, room);
  await until(() => isEmpty(store) && statSync(`${file}-wal`).size === 0, 'an empty log');
  assert.deepEqual(holding(folder), []);
  assert.equal(job.failures(), 0);
  store.close();
  assert.deepEqual(holding(folder), [], 'after closing');
});

test('the text of a file of version 6 is gone after a prune too', async (t) => {
  const closing: { close(): void }[] = [];
  const folder = tempFolder(t, closing);
  const file = join(folder, 'old.db');
  // Migration 7 makes new tables, and the old ones held the same text.
  const old = connect(file);
  for (const { sql } of MIGRATIONS.slice(0, 6)) old.exec(sql);
  old.exec('pragma user_version = 6');
  const by = `'human:m_ana', 'human:m_ana', '${at(0)}'`;
  old.exec(`
    insert into members (id, name, role, state) values
      ('m_sam', 'sam', 'owner', 'active'), ('m_ana', 'ana', 'contributor', 'active');
    insert into decisions (id, created_by, on_behalf_of, created_at, title, text)
      values ('d_1', ${by}, 'x', '${LONG}'), ('d_2', ${by}, 'x', '${WORD}');
    insert into handoffs (id, created_by, on_behalf_of, created_at, to_member_id, channel, state,
        drafted_by, done, remaining, open_questions, lease_ids)
      values ('h_1', ${by}, 'm_sam', 'shared', 'open', 'agent', '${LONG}', '${WORD}', '', '[]')`);
  old
    .prepare('insert into room (only_row, id, settings) values (1, ?, ?)')
    .run('r_1', JSON.stringify({ ...SETTINGS, retention: { events: FOREVER, content: days(7) } }));
  old.close();
  assert.deepEqual(holding(folder), ['old.db']);

  const store = opened(file, () => new Date(at(8 * DAY)));
  closing.push(store);
  assert.deepEqual(itemsOf(store), ['d_2', 'd_1', 'h_1']);
  const { stop } = startPruning({ store, clock: () => new Date(at(8 * DAY)) });
  closing.unshift({ close: stop });
  await until(() => isEmpty(store) && statSync(`${file}-wal`).size === 0, 'an empty log');
  assert.deepEqual(holding(folder), []);
});

test('text that is still kept stays in the file', async (t) => {
  const room = newStoreRoom(t);
  const { store, folder } = room;
  keep(store, { events: days(7), content: days(7) });
  appendAt(room, 0);
  store.write(({ memory }) => memory.addHandoff(handoffAt('h_1', 7 * DAY, {}, WORD)));
  room.clock.now = new Date(at(8 * DAY));
  startJob(t, room);
  await until(() => exported(store).checkpoints.length === 1, 'the prune');
  assert.notDeepEqual(holding(folder), []);
});
