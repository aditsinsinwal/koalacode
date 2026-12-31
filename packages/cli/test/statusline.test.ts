/**
 * KC-242. `koala statusline`: the line, what it shows when something is missing, and a real
 * loopback room. I/O confined to temporary repositories and a loopback room. Synthetic data only.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startServer } from '../../server/src/index.ts';
import { run } from '../src/cli.ts';
import { inputFolder, SETUP_BLOCK, statusLine } from '../src/statusline.ts';
import { room } from './everyday-room.ts';
import { sandbox } from './sandbox.ts';

const STATUS = {
  room: { id: 'r_1', name: 'Harbour app' },
  me: { id: 'm_sam', name: 'sam', role: 'contributor' },
  leases: [
    { id: 'l_1', state: 'live', memberId: 'm_sam', reservedFor: null },
    { id: 'l_2', state: 'live', memberId: 'm_ana', reservedFor: null },
    { id: 'l_3', state: 'pending', memberId: 'm_sam', reservedFor: 'm_sam' },
    { id: 'l_4', state: 'released', memberId: 'm_sam', reservedFor: null },
    // Being handed over: Ana's lease reserved for Sam is his, and his reserved for Ana is hers.
    { id: 'l_5', state: 'pending', memberId: 'm_ana', reservedFor: 'm_sam' },
    { id: 'l_6', state: 'pending', memberId: 'm_sam', reservedFor: 'm_ana' },
  ],
  approvals: [{ id: 'a_1' }],
  unreadNudges: 3,
  openHandoffs: 0,
};

async function statusline(cwd: string, env: NodeJS.ProcessEnv, input: string, ...args: string[]) {
  let stdout = '';
  let stderr = '';
  const exit = await run(['statusline', ...args], {
    cwd,
    env,
    ask: null,
    input: async () => input,
    timeoutMs: 30_000,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { exit, stdout: stdout.trim(), stderr };
}

test('the line names the room, the role and only the member’s own live and reserved leases (KC-242)', () => {
  assert.equal(
    statusLine(STATUS).line,
    'koala Harbour app · contributor · 3 leases · 1 approval · 3 nudges',
  );
  assert.equal(
    statusLine({ ...STATUS, openHandoffs: 2, unreadNudges: 1, approvals: [] }).line,
    'koala Harbour app · contributor · 3 leases · 0 approvals · 1 nudge · 2 handoffs',
  );
  // Each handover case on its own, so counting by `memberId` alone cannot balance out.
  const [, , , , toSam, toAna] = STATUS.leases;
  assert.match(statusLine({ ...STATUS, leases: [toSam] }).line, / · 1 lease · /);
  assert.match(statusLine({ ...STATUS, leases: [toAna] }).line, / · 0 leases · /);
});

test('a missing or malformed value shows as ?, never as 0 (KC-242)', () => {
  assert.equal(statusLine({}).line, 'koala ? · ? · ? leases · ? approvals · ? nudges · ? handoffs');
  const { line, value } = statusLine({ ...STATUS, me: { role: 'Owner!' }, unreadNudges: -1 });
  // Without the member's id, whose leases they are cannot be told.
  assert.equal(line, 'koala Harbour app · ? · ? leases · 1 approval · ? nudges');
  assert.equal(value['unreadNudges'], null);
  assert.equal(value['leases'], null);
  for (const odd of [
    7,
    { id: 'l_9' },
    { state: 'live', memberId: 1 },
    { state: 'live', memberId: 'm_sam', reservedFor: 5 },
  ]) {
    assert.match(statusLine({ ...STATUS, leases: [...STATUS.leases, odd] }).line, / \? leases /);
  }
});

test('member text in the room name stays on one line, with hidden characters written out (KC-242)', () => {
  const { line } = statusLine({ ...STATUS, room: { name: `a\nb‮c${'x'.repeat(60)}` } });
  assert.doesNotMatch(line, /[\n‮]/);
  assert.match(line, /^koala a b\S*c/);
  assert.match(line, /x… · contributor/);
});

test('the folder comes from workspace.current_dir, then cwd, and only an existing absolute one (KC-242)', () => {
  const folder = mkdtempSync(join(tmpdir(), 'kc242-'));
  try {
    assert.equal(
      inputFolder(JSON.stringify({ workspace: { current_dir: folder }, cwd: '/' })),
      folder,
    );
    assert.equal(inputFolder(JSON.stringify({ cwd: folder })), folder);
    assert.equal(inputFolder(JSON.stringify({ cwd: 'relative' })), undefined);
    assert.equal(inputFolder(JSON.stringify({ cwd: join(folder, 'missing') })), undefined);
    assert.equal(inputFolder('not json'), undefined);
    assert.equal(inputFolder(''), undefined);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('--setup prints the settings block and changes nothing (KC-242)', async () => {
  const box = sandbox();
  try {
    const shown = await statusline(box.repo, box.env, '', '--setup');
    assert.equal(shown.exit, 0);
    assert.match(shown.stdout, /"command": "koala statusline"/);
    assert.match(shown.stdout, /does not change Claude Code settings itself/);
    const json = await statusline(box.repo, box.env, '', '--setup', '--json');
    assert.deepEqual(JSON.parse(json.stdout).settings, SETUP_BLOCK);
  } finally {
    box.remove();
  }
});

test('in a real room it shows the member’s state, and nothing where there is no room (KC-242)', async (t) => {
  const r = await room(t);
  await r.call('claim', 'src/**');
  await r.secondCall('nudge', 'member-one', 'synthetic note');
  const elsewhere = mkdtempSync(join(tmpdir(), 'kc242-'));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  // Claude Code's input names the repository, whatever folder the command starts in.
  const input = JSON.stringify({ workspace: { current_dir: r.repo } });
  const shown = await statusline(elsewhere, r.env, input);
  assert.deepEqual(shown, {
    exit: 0,
    stdout: 'koala sample · owner · 1 lease · 0 approvals · 1 nudge',
    stderr: '',
  });
  assert.deepEqual(await statusline(elsewhere, r.env, ''), { exit: 0, stdout: '', stderr: '' });
});

test('a room that does not answer is one short line and exit 0, so the line is not blanked (KC-242)', async (t) => {
  const box = sandbox();
  t.after(() => box.remove());
  const started = await startServer({ file: join(box.root, 'room.db') });
  assert.ok(started.ok);
  const server = started.value;
  let open = true;
  t.after(() => (open ? server.close() : undefined));
  assert.ok(server.setupCode);
  const init = await run(
    [
      'init',
      '--server',
      server.url,
      '--setup-code',
      server.setupCode,
      '--name',
      'sample',
      '--owner',
      'member-one',
      '--members',
      'member-two:operator',
      '--retention',
      '7,30',
      '--json',
    ],
    {
      cwd: box.repo,
      env: box.env,
      ask: null,
      stdout: () => {},
      stderr: () => {},
      timeoutMs: 30_000,
    },
  );
  assert.equal(init, 0);
  open = false;
  await server.close();
  const shown = await statusline(box.repo, box.env, '');
  assert.deepEqual(shown, { exit: 0, stdout: 'koala: the room is not answering.', stderr: '' });
});
