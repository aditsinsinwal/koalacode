/**
 * KC-131. Nobody outside a private handoff, nudge or session can learn of it from any page of the dashboard
 * (D-105, D-125). The pages are found by following every link, so a new page is tested without a change here.
 */
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';

import type { Id } from '@koalacode/core';

import {
  ACTIVITY,
  APPROVALS,
  all,
  type Browser,
  everyRole,
  HANDOFFS,
  HOME,
  items,
  type Page,
  page,
  STYLE,
  signedIn,
  TASKS,
} from './dashboard-helpers.ts';
import {
  accept,
  as,
  handOff,
  markRead,
  moveTo,
  nudge,
  report,
  send,
  type Team,
} from './decide-helpers.ts';
import { at } from './helpers.ts';
import { events, joined, ok, type Person } from './http-helpers.ts';

const HIDDEN = {
  channel: 'private' as const,
  ...{ done: 'wombat', remaining: 'bilby', openQuestions: 'quokka' },
  ...{ branch: 'numbat-branch', worktree: 'numbat-tree', commit: 'abad1dea' },
};
/** The text of a nudge is on no page, also not for the two people. */
const NOTE = 'dingo';
const CALL = {
  ...{ callId: 'c_quoll', toolName: 'potoroo', paths: ['bandicoot.ts'] },
  ...{ durationMs: 'unknown', offline: false, occurredAt: at(0) },
};
const ON_PAGES = ['wombat', 'bilby', 'quokka', 'numbat', 'abad1dea', 'potoroo', 'bandicoot'];
const NOWHERE = [NOTE, CALL.callId];

const linksIn = ({ root }: { root: Parameters<typeof all>[0] }): string[] =>
  all(root, 'a')
    .map(({ attrs }) => attrs['href'] ?? '')
    .filter((href) => !href.startsWith('#'));

/** Status, headers and body. Only the date may differ. */
const sentAs = ({ status, headers: { date: _, ...headers }, text }: Page): string =>
  JSON.stringify([status, headers, text]);

/** What the API can filter by, but no link does. */
const UNLINKED = ['open', 'accepted'].map((state) => `${HANDOFFS}?state=${state}`);
UNLINKED.push(`${HANDOFFS}?to=me`);

/** Every page that links lead to, by its address, as it was sent. */
async function everyPage(web: Browser): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const waiting = [HOME, ...UNLINKED];
  for (let path = waiting.pop(); path !== undefined; path = waiting.pop()) {
    if (found.has(path) || path === STYLE) continue;
    assert.ok(found.size < 50, 'it never ends');
    const shown = await page(web, path);
    found.set(path, sentAs(shown));
    waiting.push(...linksIn(shown));
  }
  return found;
}

/** Enough shared events for a second page of activity, and somebody of each role outside. */
async function withOutsiders(t: TestContext) {
  const { room, people } = await everyRole(t);
  const dan = await joined(room, 'dan');
  await turns(room, 'before', 60);
  const outsiders = [await signedIn(room, dan), await signedIn(room, people.viewer)];
  return { room, people, dan, outsiders };
}

async function turns(room: Team, name: string, count: number): Promise<void> {
  const list = Array.from({ length: count }, (_, index) => report(`x_${name}-${index}`));
  ok(await send(room, room.ana, 's_ana', ...list));
}

/** A handoff, a nudge and a tool call that only ana and ben, or only ana, may see. */
async function secrets(room: Team, call: string): Promise<{ handoff: Id; note: Id }> {
  const { ana, ben } = room;
  const handoff = ok(await handOff(room, ana, ben, HIDDEN, as('s_ana')));
  const note = ok(await nudge(room, ana, ben, { text: NOTE }, as('s_ana')));
  const done = report(call, { kind: 'tool.completed', data: CALL });
  ok(await send(room, ana, 's_quiet', done));
  return { handoff: handoff.id, note: note.id };
}

const added = (room: Team, from: number): Id[] =>
  events(room)
    .slice(from)
    .map((event) => event.event_id);

test('for an outsider, every page is the same with and without private items', async (t) => {
  const { room, people, outsiders } = await withOutsiders(t);
  const before: Map<string, string>[] = [];
  for (const web of outsiders) before.push(await everyPage(web));
  for (const pages of before) {
    const paths = [...pages.keys()];
    for (const path of [HOME, APPROVALS, TASKS, HANDOFFS, ACTIVITY]) assert.ok(pages.has(path));
    assert.ok(
      paths.some((path) => path.startsWith(`${ACTIVITY}?after=`)),
      'older events',
    );
  }
  const same = async (when: string) => {
    for (const [index, web] of outsiders.entries()) {
      assert.deepEqual(await everyPage(web), before[index], when);
    }
  };

  const from = events(room).length;
  const { handoff, note } = await secrets(room, 'x_hidden');
  await same('sent');
  ok(await accept(room, room.ben, handoff, as('s_ben')));
  await markRead(room, room.ben, [note], as('s_ben'));
  await same('accepted and read');
  const hidden = added(room, from);
  assert.equal(hidden.length, 5);

  const seen = outsiders.flatMap((web) => web.pages.map(({ text }) => text)).join('\n');
  for (const each of [...ON_PAGES, ...NOWHERE, handoff, note, ...hidden]) {
    assert.equal(seen.includes(each), false, each);
  }
  // The one it is for sees the handoff, but not what the sender did in a private session.
  const his = [...(await everyPage(await signedIn(room, room.ben))).values()].join('\n');
  assert.ok(his.includes(HIDDEN.done));
  for (const each of [CALL.toolName, ...CALL.paths]) assert.equal(his.includes(each), false, each);
  // The same words are there for those who may see them. So the check above can fail.
  for (const person of [room.ana, people.owner, people.operator]) {
    const shown = [...(await everyPage(await signedIn(room, person))).values()].join('\n');
    for (const each of ON_PAGES) assert.ok(shown.includes(each), each);
    for (const each of NOWHERE) assert.equal(shown.includes(each), false, each);
  }
});

test('hidden items leave no gap in a list, and no link points at one', async (t) => {
  const { room, outsiders } = await withOutsiders(t);
  const from = events(room).length;
  const ids: Id[] = [];
  for (let index = 0; index < 55; index += 1) {
    moveTo(room, index);
    const { handoff } = await secrets(room, `x_hidden-${index}`);
    ids.push(handoff);
    ok(await handOff(room, room.ana, room.ben, { done: `Open ${index}` }));
  }
  const hidden = events(room)
    .slice(from)
    .filter(({ channel }) => channel === 'private')
    .map((event) => event.event_id);
  assert.equal(hidden.length, 3 * 55);
  for (const web of outsiders) {
    for (const path of [HANDOFFS, ACTIVITY]) {
      const first = await page(web, path);
      assert.equal(items(first).length, 50, path);
    }
    const pages = await everyPage(web);
    const all = [...pages.keys(), ...pages.values()].join('\n');
    for (const each of [...ids, ...hidden, ...ON_PAGES]) {
      assert.equal(all.includes(each), false, each);
    }
  }
});

test('an address with a hidden id gives the same page as one with an id that does not exist', async (t) => {
  const { room, outsiders } = await withOutsiders(t);
  const from = events(room).length;
  const { handoff } = await secrets(room, 'x_hidden');
  const addresses: [string, Id[]][] = [
    [`${ACTIVITY}?after=`, added(room, from)],
    [`${HANDOFFS}?cursor=`, [handoff]],
  ];
  for (const web of outsiders) {
    for (const [address, ids] of addresses) {
      const unknown = await web.get(`${address}x_none`);
      assert.equal(unknown.status, 404);
      for (const id of ids) {
        const { status, text } = await web.get(address + id);
        assert.deepEqual([status, text], [unknown.status, unknown.text], address);
      }
    }
  }
});

test('there is no link to older items when only hidden ones are left', async (t) => {
  const { room, people } = await everyRole(t);
  for (let index = 0; index < 51; index += 1) await secrets(room, `x_hidden-${index}`);
  const older = async (person: Person, path: string) =>
    linksIn(await page(await signedIn(room, person), path)).filter((href) =>
      /[?&](?:cursor|after)=/.test(href),
    ).length;
  for (const path of [HANDOFFS, ACTIVITY]) {
    assert.equal(await older(people.viewer, path), 0, path);
    assert.equal(await older(people.owner, path), 1, `${path}: the owner sees them`);
  }
});
