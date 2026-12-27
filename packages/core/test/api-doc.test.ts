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
  HEADERS,
  HTTP_STATUS,
  LIMITS,
  REPORTABLE_KINDS,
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
  // Other limits are 64 too, so this one is looked up by its name.
  const parts = /^\| Folders in one path or glob\b[^|]*\| ([\d,]+) +\|$/m.exec(doc)?.[1];
  assert.equal(parts, String(LIMITS.pathParts));
  assert.ok(doc.includes(`Contract version: **${API_VERSION}**`));
  const rows = doc.slice(doc.indexOf('## Limits'));
  const values = Object.values(LIMITS).flatMap((limit) =>
    typeof limit === 'number' ? [limit] : Object.values(limit),
  );
  for (const value of values) {
    assert.match(rows, new RegExp(`\\b${value.toLocaleString('en-US')}\\b`), String(value));
  }
});

/** Every `name` in backticks. */
const names = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');

test('an endpoint lists only errors that are in the catalogue', () => {
  const known = new Set<string>(ERROR_CODES);
  let lines = 0;
  for (const endpoint of endpoints) {
    for (const [, listed = ''] of section(endpoint).matchAll(/^Errors:([\s\S]*?)\n\n/gm)) {
      lines += 1;
      assert.ok(names(listed).length > 0, endpoint);
      for (const code of names(listed)) assert.ok(known.has(code), `${endpoint}: ${code}`);
    }
  }
  assert.ok(lines > 0);
  assert.equal(lines, doc.match(/^Errors:/gm)?.length);
});

test('the headers table lists exactly the headers in the types', () => {
  const table = doc.split(/^## /m).find((part) => part.startsWith('Headers\n')) ?? '';
  const shown = [...table.matchAll(/^\| `([^`]+)`/gm)].map((match) => match[1]);
  assert.deepEqual(shown.sort(), ['Authorization', ...Object.values(HEADERS)].sort());
});

test('the page lists exactly the kinds a client may send', () => {
  const sentence = /A client may send only ([\s\S]*?)\. The server/.exec(
    section('POST /v1/events'),
  );
  assert.deepEqual(names(sentence?.[1] ?? '').sort(), [...REPORTABLE_KINDS].sort());
});
