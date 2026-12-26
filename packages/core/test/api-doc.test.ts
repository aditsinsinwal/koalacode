/** Keeps `docs/api-v1.md` in step with the types: same endpoints, same codes, same examples. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  API_VERSION,
  describeFailure,
  ENDPOINTS,
  type Endpoint,
  ERROR_CODES,
  type Failure,
  HTTP_STATUS,
  LIMITS,
} from '../src/index.ts';
import { ERROR_EXAMPLES, EXAMPLES } from './api-examples.ts';

const doc = readFileSync(new URL('../../../docs/api-v1.md', import.meta.url), 'utf8');

/** The text under each `### ` heading, keyed by heading. */
const sections = new Map(
  doc
    .split(/^### /m)
    .slice(1)
    .map((part): [string, string] => {
      const end = part.indexOf('\n');
      return [part.slice(0, end).replaceAll('`', ''), part.slice(end).split(/^## /m)[0] ?? ''];
    }),
);

function section(name: string): string {
  const text = sections.get(name);
  assert.ok(text !== undefined, `docs/api-v1.md has no section "${name}"`);
  return text;
}

function example(text: string, label: string): unknown {
  const block = new RegExp(`^${label}:\\n\\n\`\`\`json\\n([\\s\\S]*?)\\n\`\`\``, 'm').exec(text);
  return block?.[1] === undefined ? undefined : JSON.parse(block[1]);
}

const endpoints = Object.keys(ENDPOINTS) as Endpoint[];

test('the page documents exactly the endpoints and codes in the types', () => {
  assert.deepEqual([...sections.keys()].sort(), [...endpoints, ...ERROR_CODES].sort());
});

for (const endpoint of endpoints) {
  test(`${endpoint}: the page shows the checked example and who may call it`, () => {
    const text = section(endpoint);
    const { query, request, response } = EXAMPLES[endpoint];
    assert.deepEqual(example(text, 'Request'), request ?? undefined);
    assert.deepEqual(example(text, 'Response'), response);
    const shown = /^Example query: `\?(.*)`$/m.exec(text)?.[1];
    const expected = Object.entries(query ?? {}).map(([key, value]) => `${key}=${value}`);
    assert.equal(shown, expected.length > 0 ? expected.join('&') : undefined);

    const { roles, agents } = ENDPOINTS[endpoint];
    const who =
      roles === null
        ? 'no member token'
        : `${roles.length === 4 ? 'every role' : roles.join(', ')}${agents ? '' : '; people only'}`;
    assert.ok(text.includes(`**Who:** ${who}.`), `expected "**Who:** ${who}."`);
  });
}

for (const code of ERROR_CODES) {
  test(`${code}: the page shows the status and the catalogue's own wording`, () => {
    const failure = { code, params: ERROR_EXAMPLES[code] } as Failure;
    assert.ok(section(code).includes(`HTTP ${HTTP_STATUS[code]}.`));
    assert.deepEqual(example(section(code), 'Example'), {
      error: { ...failure, ...describeFailure(failure) },
    });
  });
}

test('the page states the current version and limits', () => {
  assert.ok(doc.includes(`Contract version: **${API_VERSION}**`));
  const rows = doc.slice(doc.indexOf('## Limits'));
  for (const value of [
    LIMITS.bodyBytes,
    LIMITS.title,
    LIMITS.goalText,
    LIMITS.itemText,
    LIMITS.nudgeText,
    LIMITS.path,
    LIMITS.paths,
    LIMITS.leaseGlobs,
    LIMITS.eventsPerBatch,
    LIMITS.leaseMinutes.default,
    LIMITS.leaseMinutes.max,
    LIMITS.pendingLeaseMinutes,
    LIMITS.approvalHours,
    LIMITS.inviteHours,
    LIMITS.retentionDays.max,
  ]) {
    assert.match(rows, new RegExp(`\\b${value.toLocaleString('en-US')}\\b`), String(value));
  }
});
