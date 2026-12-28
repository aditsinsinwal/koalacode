/**
 * KC-251. Canary probes on every page of the dashboard, as each role and as members whose access
 * ended after they signed in. Pages are found by following every link from the home page, with the
 * browser of the server's own dashboard tests (KC-131 does the same with fixed words; this uses the
 * planted canaries, and the roles and secrets of the other probes).
 *
 * Purity: I/O. A loopback room in a temporary folder.
 * Reads: only the pages the dashboard sends.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  all,
  type Browser,
  HANDOFFS,
  HOME,
  STYLE,
  signedIn,
} from '../../server/test/dashboard-helpers.ts';
import { canaryRoom, GONE, type Gone, Probe, READERS } from './canary-room.ts';

/** What the API can filter by, but no link leads to. */
const UNLINKED = [`${HANDOFFS}?state=open`, `${HANDOFFS}?state=accepted`, `${HANDOFFS}?to=me`];

/** Every page that links lead to, with its text. */
async function everyPage(web: Browser): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const waiting = [HOME, ...UNLINKED];
  for (let path = waiting.pop(); path !== undefined; path = waiting.pop()) {
    if (found.has(path) || path === STYLE) continue;
    assert.ok(found.size < 80, 'it never ends');
    const shown = await web.get(path);
    found.set(path, `${shown.status} ${JSON.stringify(shown.headers)} ${shown.text}`);
    if (shown.status !== 200) continue;
    for (const { attrs } of all(shown.root, 'a')) {
      const href = attrs['href'] ?? '';
      if (!href.startsWith('#')) waiting.push(href);
    }
  }
  return found;
}

test('no canary reaches a dashboard reader who must not see it, and each reaches those who may', async (t) => {
  const { room, people, gone, plant } = await canaryRoom(t);
  // rex and zoe sign in while they are members, and keep their browsers.
  const away = {} as Record<Gone, Browser>;
  for (const name of GONE) away[name] = await signedIn(room, gone[name]);
  const { canaries, shared } = await plant();
  const probe = new Probe(canaries);

  for (const name of READERS) {
    const web = await signedIn(room, people[name]);
    const pages = await everyPage(web);
    assert.ok(pages.size >= 5, `${name} found ${pages.size} pages`);
    for (const [path, text] of pages) probe.read('dashboard', name, path, text);
  }

  // The text of a nudge and the call id of a tool are on no page, for anyone (D-125).
  const nowhere = probe.keys(({ key }) => key.endsWith('nudge.text') || key === 'session.call');
  for (const reader of READERS) {
    const seen = probe.seen.get(`dashboard ${reader}`) ?? new Set<string>();
    for (const key of nowhere) assert.ok(!seen.has(key), `the dashboard shows ${key} to ${reader}`);
  }

  // Shared items, the private handoff and the private session's tools reach those who may.
  const handoff = probe.keys(({ key }) =>
    /^handoff\.(done|remaining|questions|branch|worktree|commit)$/.test(key),
  );
  // The dashboard has no page for the goal or decisions, so those are checked as never leaking.
  const onPages = shared.filter((key) => /^(task|lease|shared-handoff)/.test(key));
  assert.equal(onPages.length, 4);
  probe.sees('dashboard', [...onPages, ...handoff, 'session.tool', 'session.path']);

  for (const name of GONE) {
    const pages = await everyPage(away[name]);
    for (const [path, text] of pages) {
      assert.doesNotMatch(text, /^200 /, `${path} for ${name}`);
      probe.read('dashboard', name, path, text);
    }
  }
});
