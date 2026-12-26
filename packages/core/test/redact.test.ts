/** KC-101. One function removes everything shaped like a credential, before every write. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { redact, redactValue } from '../src/index.ts';
import { deepFreeze, jwt, pemBlock, pemBody, pemCut, roomToken, SECRETS } from './helpers.ts';

const MARK = '[redacted]';

for (const [name, secret] of Object.entries(SECRETS)) {
  test(`${name}: replaced alone, in a sentence, in quotes and twice`, () => {
    assert.equal(redact(secret), MARK);
    if (name.includes('cut off')) return; // It runs to the end of the text.
    assert.equal(redact(`see ${secret} here`), `see ${MARK} here`);
    assert.equal(redact(`{"a":"${secret}"}`), `{"a":"${MARK}"}`);
    assert.equal(redact(`${secret}\n${secret}\n`), `${MARK}\n${MARK}\n`);
  });
}

test('a private key is removed whole, also without its last line', () => {
  assert.equal(redact(`before\n${pemBlock()}\nafter`), `before\n${MARK}\nafter`);
  const cut = redact(`before\n${pemCut()}`);
  assert.ok(cut.startsWith(`before\n${MARK}`));
  for (const line of pemBody.split('\n')) assert.ok(!cut.includes(line));
});

test('the words around a credential stay', () => {
  const value = 'abcdef123456';
  const rows: [string, string][] = [
    [`Authorization: Bearer ${roomToken()}`, `Authorization: Bearer ${MARK}`],
    [`Bearer ${jwt}`, `Bearer ${MARK}`],
    [`Bearer ${'x1Y2'.repeat(8)}`, `Bearer ${MARK}`],
    ...['password', 'passwd', 'secret', 'token', 'api_key', 'api-key', 'apikey'].flatMap(
      (name): [string, string][] => [
        [`${name}=${value}`, `${name}=${MARK}`],
        [`${name}: ${value}`, `${name}: ${MARK}`],
        [`${name.toUpperCase()}=${value}`, `${name.toUpperCase()}=${MARK}`],
        [`run APP_${name}=${value} now`, `run APP_${name}=${MARK} now`],
      ],
    ),
    [`token=${roomToken()}`, `token=${MARK}`],
    [`{"password": "${value}"}`, `{"password": "${MARK}"}`],
    // When a value looks like a hash but is called a token, removing it is the safe mistake.
    [`token: sha256:${'0a'.repeat(32)}`, `token: ${MARK}`],
  ];
  for (const [text, expected] of rows) assert.equal(redact(text), expected);
});

test('a name and password in a URL are removed, and the scheme and host stay', () => {
  for (const scheme of ['https', 'postgres']) {
    const text = redact(`clone ${scheme}://someone:${'hunter'}2@git.example.test:8080/a.git now`);
    assert.ok(text.startsWith(`clone ${scheme}://`), text);
    assert.ok(text.endsWith('git.example.test:8080/a.git now'), text);
    assert.ok(text.includes(`://${MARK}@git`), text);
    assert.doesNotMatch(text, /someone|hunter/);
  }
});

const HARMLESS = [
  '',
  'Ask sam for the token: it is in the usual place.',
  'The password policy is a secret. Token budget: 1500.',
  'token: see docs/brief.md',
  'password: correcthorsebattery',
  'secret=1234567890123456',
  'token=abcdef12345',
  'src/api/sk-learn/task-force/token.ts',
  'packages/core/src/a-very-long-file-name-that-goes-on-and-on-and-on-1234567890.test.ts',
  '123e4567-e89b-42d3-a456-426614174000',
  '3f2a9c1',
  '0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d',
  `sha256:${'0a'.repeat(32)}`,
  `hmac-sha256:${'0a'.repeat(32)}`,
  'agent:claude-code:s_1',
  'kc_example',
  'Bearer kc_example',
  roomToken(31),
  'npm_config_cache',
  'https://git.example.test:8080/a@b/c:d',
  'mailto:sam@example.test',
  '2027-03-04T12:30:00.000Z',
  `-----${'BEGIN'} PUBLIC KEY-----\nabc\n-----${'END'} PUBLIC KEY-----`,
  'two\nlines\tand 🐨',
  MARK,
];

test('ordinary text, paths, ids and hashes are unchanged', () => {
  for (const text of HARMLESS) assert.equal(redact(text), text);
});

test('redacting twice is the same as once', () => {
  const texts = [
    ...Object.values(SECRETS).flatMap((secret) => [
      secret,
      `token: ${secret}`,
      `Bearer ${secret}`,
      `https://a:${secret}@example.test/`,
    ]),
    ...HARMLESS,
  ];
  for (const text of texts) {
    const once = redact(text);
    assert.equal(redact(once), once);
  }
});

test('a hostile string of the largest size takes less than a second', () => {
  const size = 262_144;
  const units = ['a', ' ', '-', '_', '\n', 'a1', 'a.', 'a:', 'a_', 'sk-', 'xoxb-', 'kc_', '://'];
  units.push('token', 'token=', 'token: ', 'password_', 'Bearer ', 'https://a:', 'a://b:c', 'api_');
  units.push(`${'ey'}J`, `${'ey'}Ja.`, `${'ey'}J${'a'.repeat(20)}.`, pemCut(), '-----BEGIN ');
  units.push(`-----${'BEGIN'} ${'A '.repeat(20)}`);
  for (const unit of units) {
    for (const prefix of ['', 'token=', 'https://', `${'ey'}J`, `${pemCut()}\n`]) {
      const text = (prefix + unit.repeat(Math.ceil(size / unit.length))).slice(0, size);
      const started = performance.now();
      redact(text);
      const taken = performance.now() - started;
      assert.ok(taken < 1_000, `${JSON.stringify((prefix + unit).slice(0, 30))}: ${taken} ms`);
    }
  }
});

test('every string in a value is redacted, in a copy, and nothing else changes', () => {
  const secret = roomToken();
  const value = deepFreeze({
    [secret]: 'a key is left alone',
    text: `use ${secret}`,
    list: ['a', secret, [secret, 5]],
    deep: { er: { still: secret } },
    kept: [0, -1.5, true, false, null, {}, []],
  });
  const result = redactValue(value);
  assert.deepEqual(result, {
    [secret]: 'a key is left alone',
    text: `use ${MARK}`,
    list: ['a', MARK, [MARK, 5]],
    deep: { er: { still: MARK } },
    kept: [0, -1.5, true, false, null, {}, []],
  });
  assert.notEqual(result, value);
  assert.notEqual(result.kept, value.kept);
  assert.equal(redactValue(secret), MARK);
  for (const plain of [5, true, null]) assert.equal(redactValue(plain), plain);
});

test('a key named __proto__ stays an ordinary key', () => {
  const text = `{"__proto__":{"a":"${roomToken()}"}}`;
  const value: unknown = JSON.parse(text);
  assert.equal(JSON.stringify(redactValue(value)), `{"__proto__":{"a":"${MARK}"}}`);
});
