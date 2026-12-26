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

// KC-108: more tokens, headers, command-line options and short passwords.

/** `length` letters and digits. */
const mixed = (length: number) => 'a1B2c3D4'.repeat(20).slice(0, length);
const assertRows = (rows: readonly (readonly [string, string])[]) => {
  for (const [text, expected] of rows) {
    assert.equal(redact(text), expected, text);
    assert.equal(redact(expected), expected, `again: ${text}`);
  }
};
/** The same text as it looks inside a JSON string. */
const escaped = (text: string) => JSON.stringify(text).slice(1, -1);

const PREFIXES: [string, number][] = [
  ['glpat-', 20],
  ['sk_live_', 16],
  ['sk_test_', 16],
  ['rk_live_', 16],
  ['rk_test_', 16],
  ['AIza', 35],
  ['hf_', 30],
  ['xapp-', 10],
];

test('a token starts at its prefix, at the start of a word, and has its full length', () => {
  for (const [prefix, length] of PREFIXES) {
    const token = prefix + mixed(length);
    assertRows([
      [`(${token}), then`, `(${MARK}), then`],
      [`a\n${token}\nb`, `a\n${MARK}\nb`],
      [`x=${token};`, `x=${MARK};`],
    ]);
    for (const text of [prefix + mixed(length - 1), `x${token}`, `7${token}`]) {
      assert.equal(redact(text), text);
    }
  }
  const [name, value] = [mixed(16), mixed(16)];
  for (const text of [
    `SG.${name}`,
    `SG.${name}.${value.slice(1)}`,
    `SG.${name.slice(1)}.${value}`,
    `MSG.${name}.${value}`,
  ]) {
    assert.equal(redact(text), text);
  }
});

const BASIC = 'c2FtOmh1bnRlcjI=';

test('Basic sign-in is removed after its header name only', () => {
  assertRows([
    [`Authorization: Basic ${BASIC}`, `Authorization: Basic ${MARK}`],
    [`authorization: basic ${BASIC}`, `authorization: basic ${MARK}`],
    [`AUTHORIZATION=BASIC ${BASIC}`, `AUTHORIZATION=BASIC ${MARK}`],
    ['Authorization: Basic dTpwYXNz', `Authorization: Basic ${MARK}`],
    ['Authorization: Basic a+/bc+/d==', `Authorization: Basic ${MARK}`],
    [`{"Authorization": "Basic ${BASIC}"}`, `{"Authorization": "Basic ${MARK}"}`],
    [`{'Authorization' : 'Basic ${BASIC}'}`, `{'Authorization' : 'Basic ${MARK}'}`],
    [
      escaped(`{"Authorization":"Basic ${BASIC}","a":1}`),
      escaped(`{"Authorization":"Basic ${MARK}","a":1}`),
    ],
    [
      `curl -H "Authorization: Basic ${BASIC}" https://example.test/a`,
      `curl -H "Authorization: Basic ${MARK}" https://example.test/a`,
    ],
    [
      `GET /a\nAuthorization: Basic ${BASIC}\nAccept: text/plain`,
      `GET /a\nAuthorization: Basic ${MARK}\nAccept: text/plain`,
    ],
    [`Basic ${BASIC}`, `Basic ${BASIC}`],
    [`the Basic ${BASIC} example`, `the Basic ${BASIC} example`],
    ['Authorization: Basic YTpi', 'Authorization: Basic YTpi'],
  ]);
});

test('a cookie header is removed to the end of its line, or to its closing quote', () => {
  assertRows([
    ['Cookie: sid=abc; theme=dark', `Cookie: ${MARK}`],
    ['Cookie:sid=abc', `Cookie:${MARK}`],
    ['Set-Cookie: sid=abc; Path=/; HttpOnly', `Set-Cookie: ${MARK}`],
    ['a: 1\nCookie: sid=abc; b=c d\nHost: x', `a: 1\nCookie: ${MARK}\nHost: x`],
    ['Set-Cookie: a=1\r\nHost: x', `Set-Cookie: ${MARK}\r\nHost: x`],
    ['Set-Cookie: a=1\nSet-Cookie: b=2\n', `Set-Cookie: ${MARK}\nSet-Cookie: ${MARK}\n`],
    // Quotes inside a header that is not quoted itself do not end it.
    ['Cookie: a="b"; sid=abc\nHost: x', `Cookie: ${MARK}\nHost: x`],
    ["curl -H 'Cookie: sid=abc; b=c' -v x", `curl -H 'Cookie: ${MARK}' -v x`],
    ['curl -H "Cookie: sid=abc; b=c" -v x', `curl -H "Cookie: ${MARK}" -v x`],
    [`curl -H 'Cookie: a="b"; sid=abc' -v x`, `curl -H 'Cookie: ${MARK}' -v x`],
    ['{"Cookie": "sid=abc; b=c", "a": 1}', `{"Cookie": "${MARK}", "a": 1}`],
    ["{'Set-Cookie': 'sid=abc', 'a': 1}", `{'Set-Cookie': '${MARK}', 'a': 1}`],
    [escaped('{"Cookie":"sid=abc","a":1}'), escaped(`{"Cookie":"${MARK}","a":1}`)],
    [escaped('curl -H "Cookie: sid=abc" x'), escaped(`curl -H "Cookie: ${MARK}" x`)],
    // An empty header does not reach into the next line.
    ['Cookie:\nHost: x', 'Cookie:\nHost: x'],
  ]);
});

test('the value of a secret option is removed, of any length', () => {
  for (const name of ['password', 'passwd', 'token', 'secret', 'api-key']) {
    assertRows([
      [`koala --${name} a`, `koala --${name} ${MARK}`],
      [`koala --${name}=a`, `koala --${name}=${MARK}`],
      [`koala --${name} hunter --host x`, `koala --${name} ${MARK} --host x`],
      [`koala --${name}=hunter --host x`, `koala --${name}=${MARK} --host x`],
      [`koala --${name} "a b c" x`, `koala --${name} "${MARK}" x`],
      [`koala --${name}='a b c' x`, `koala --${name}='${MARK}' x`],
      [`a --${name} b\nnext line`, `a --${name} ${MARK}\nnext line`],
      [`{"run":"a --${name} b"}`, `{"run":"a --${name} ${MARK}"}`],
      [escaped(`{"run":"a --${name} b"}`), escaped(`{"run":"a --${name} ${MARK}"}`)],
      [escaped(`a --${name} "b c" d`), escaped(`a --${name} "${MARK}" d`)],
      // No value follows.
      [`koala --${name}`, `koala --${name}`],
      [`koala --${name} --verbose`, `koala --${name} --verbose`],
      [`koala --${name} -v x`, `koala --${name} -v x`],
      [`the option --${name}, then`, `the option --${name}, then`],
      [`\`--${name}\` asks for it`, `\`--${name}\` asks for it`],
    ]);
  }
  assertRows([
    ['koala --password-stdin x', 'koala --password-stdin x'],
    ['koala --token-budget 1500', 'koala --token-budget 1500'],
    ['koala --no-password x', 'koala --no-password x'],
    ['koala --secrets a', 'koala --secrets a'],
  ]);
});

test('a short or quoted password is removed when its name is there', () => {
  for (const name of ['password', 'passwd']) {
    assertRows([
      [`${name}=abcd`, `${name}=${MARK}`],
      [`${name}=hunter now`, `${name}=${MARK} now`],
      [`user=sam\n${name}=hunter\nhost=x`, `user=sam\n${name}=${MARK}\nhost=x`],
      [`${name}="a"`, `${name}="${MARK}"`],
      [`${name}: "a"`, `${name}: "${MARK}"`],
      [`${name}: 'correct horse battery' # a`, `${name}: '${MARK}' # a`],
      [`${name}="correct horse" user="sam"`, `${name}="${MARK}" user="sam"`],
      [`${name}: "it's" b`, `${name}: "${MARK}" b`],
      [`{"${name}": "a b", "user": "sam"}`, `{"${name}": "${MARK}", "user": "sam"}`],
      [`{"${name}":"a\\"b c","d":1}`, `{"${name}":"${MARK}","d":1}`],
      [escaped(`{"${name}":"a b","c":1}`), escaped(`{"${name}":"${MARK}","c":1}`)],
      [escaped(`{"${name}":"${mixed(16)}","c":1}`), escaped(`{"${name}":"${MARK}","c":1}`)],
      // Too short without quotes, or empty.
      [`${name}=abc`, `${name}=abc`],
      [`${name}=""`, `${name}=""`],
      [`${name}: "" and "b"`, `${name}: "" and "b"`],
      [`${name}=\nuser=sam`, `${name}=\nuser=sam`],
      // Without quotes after a colon, the older rule decides.
      [`${name}: hunter`, `${name}: hunter`],
      [`${name}: ${mixed(12)}`, `${name}: ${MARK}`],
    ]);
  }
  // The quote is never closed on its line, so the lines after it are not part of the value.
  assert.ok(redact('password: "abc\nuser: "sam"\n').endsWith('\nuser: "sam"\n'));
});

test('password names with a prefix, and arguments in a JSON list', () => {
  assertRows([
    ['DB_PASSWORD=short', `DB_PASSWORD=${MARK}`],
    ['PG_PASSWD="a b"', `PG_PASSWD="${MARK}"`],
    ['koala --password=-x', `koala --password=${MARK}`],
    ['["--password","x","--host","y"]', `["--password","${MARK}","--host","y"]`],
    ["['--token', 'x']", `['--token', '${MARK}']`],
    ['password = "a b"', `password = "${MARK}"`],
    ['password = value', 'password = value'],
    ['cookie: sid=abc', `cookie: ${MARK}`],
    ['SET-COOKIE: sid=abc', `SET-COOKIE: ${MARK}`],
    [`AIza${mixed(40)}`, MARK],
  ]);
});

test('a credential after an escaped line break or tab is removed', () => {
  for (const [name, secret] of Object.entries(SECRETS)) {
    for (const space of ['\n', '\r\n', '\t']) {
      const text = redact(escaped(`a${space}${secret}${space}b`));
      assert.ok(!text.includes(escaped(secret)), name);
      assert.ok(text.startsWith(escaped(`a${space}`)), name);
    }
  }
});

test('a text too large for the patterns is removed whole instead of throwing', () => {
  const huge = `password="${'\\a'.repeat(8_000_000)}`;
  assert.ok(redact(huge).length < 100);
});

test('longer names of secret options count too', () => {
  for (const name of ['access-token', 'auth-token', 'client-secret', 'api_key']) {
    assertRows([[`koala --${name} a --host x`, `koala --${name} ${MARK} --host x`]]);
  }
});

test('a longer rule does not take the name that another rule needs', () => {
  const secret = `${mixed(12)}x`;
  for (const name of ['token', 'password', 'api-key']) {
    assertRows([
      [`--${name} = ${secret}`, `--${name} = ${MARK}`],
      [`--${name} : ${secret}`, `--${name} : ${MARK}`],
      [`--${name} = "${secret}"`, `--${name} = "${MARK}"`],
    ]);
    assert.ok(!redact(`--${name} token: ${secret}`).includes(secret), name);
    assert.ok(!redact(`--token --${name} secret=${secret}`).includes(secret), name);
  }
});

const PLAIN = [
  // Prose
  'Reset your password: it expires in 90 days.',
  'The password is wrong. Ask Ana for a new one, or change the password yourself.',
  'Passwords and tokens are never logged; a secret stays secret.',
  'password: see the wiki',
  'Basic authentication is documented in docs/http.md, and authorization comes later.',
  'authorization: only the owner may merge',
  'Cookies are small files. The cookie banner and the Set-Cookie header come later.',
  'She said "the password" and "the token" out loud.',
  'We spent 1500 tokens: 700 on the brief, 800 on the task.',
  'cat: /etc/passwd: No such file or directory',
  // Code
  'if (password === confirmation) return true;',
  'if (password == null || password !== other) return;',
  'if(password==null||passwd===other)return',
  'function check(password: string, token: string): boolean {',
  'interface Login { password: string; passwd?: string }',
  'const { password, token } = await readForm();',
  'assert.ok(password.length >= 12);',
  '<input type="password" name="password" id="login-password">',
  'password_min_length=1200',
  'document.cookie.split(";")',
  "import cookieParser from 'cookie-parser';",
  '{"secret":"none","token":"abc"}',
  'pip install hf_transfer && hf_hub_download',
  // Paths
  'src/auth/password/reset-password.test.ts',
  'packages/web/src/Cookie.ts:12:5',
  '/etc/passwd:/etc/passwd:ro',
  'docs/basic/authorization.md',
  'glpat-example/hf_example/AIza-example/sk_live_example.ts',
  // A prefix inside a longer word
  `ta${'sk_live'}_abcdefghijklmnopqrst`,
  `ri${'sk_test'}_abcdefghijklmnopqrst`,
  // Hashes and ids
  'commit 9f0c979a1b2c3d4e5f60718293a4b5c6d7e8f901',
  'af7185d..ce17bcf',
  'index 3f2a9c1..0a1b2c3 100644',
  '550e8400-e29b-41d4-a716-446655440000',
  'human:m_ana agent:codex:s_1 r_1 e_12 l_7 c_1 sa_3 b_4 KC-108',
];

test('prose, code, paths, hashes and ids are left alone', () => {
  for (const text of [...PLAIN, ...PLAIN.map(escaped), PLAIN.join('\n')]) {
    assert.equal(redact(text), text);
  }
});

test('redacting mixed text twice is the same as once', () => {
  const pieces = [
    ...Object.values(SECRETS),
    `Authorization: Basic ${BASIC}`,
    'Cookie: sid=abc; a="b"',
    '"Cookie": "sid=abc"',
    "-H 'Set-Cookie: a=b'",
    '--password hunter',
    '--token="a b"',
    '--secret',
    'password=hunter',
    'passwd: "a b"',
    escaped('{"password":"a b"}'),
    'https://sam:hunter@example.test/a',
    'password="',
    '"',
    "'",
    '\\"',
    MARK,
    'plain text',
  ];
  for (const first of pieces) {
    for (const second of pieces) {
      for (const between of [' ', '\n', '=', ': ', '"']) {
        const text = first + between + second;
        const once = redact(text);
        assert.equal(redact(once), once, text);
      }
    }
  }
});

test('a long run of backslashes in a named value takes less than a second', () => {
  for (const text of [`token=${'\\'.repeat(262_144)}a1 b`, `token=a1${'\\'.repeat(262_144)} b`]) {
    const started = performance.now();
    redact(text);
    assert.ok(performance.now() - started < 1_000);
  }
});

test('hostile text for the newer rules takes less than a second', () => {
  const size = 262_144;
  const units = PREFIXES.map(([prefix]) => prefix);
  units.push('SG.', `SG.${mixed(16)}`, `SG.${mixed(16)}.`, 'SG.a.', 'glpat-_', 'AIzaAIza-');
  units.push('authorization', 'authorization:', 'authorization: ', 'authorization: basic ');
  units.push('authorization="', 'basic ', 'Cookie', 'Cookie:', 'Cookie: ', 'Set-Cookie: a');
  units.push('"Cookie: ', `'Cookie: "`, '"Cookie": "', 'Cookie:\n', '\\"Cookie: ', 'Set-');
  units.push('--', '--password', '--password ', '--password=', '--password "', `--token '`);
  units.push('--secret \\"', '--api-key', 'password=', 'password="', `password='`, 'password: "');
  units.push('password="\\', 'password=\\"', 'passwd', 'passwd:', '"', "'", '\\', '\\"', '=');
  units.push('password=\\\\"', '\t', '\r', '\r\n');
  const prefixes = ['', 'password="', "password='", 'Cookie: ', `'Cookie: `, '"Cookie": "'];
  prefixes.push('--password "', '--password ', 'authorization: basic ', 'password=\\"');
  for (const unit of units) {
    for (const prefix of prefixes) {
      const text = (prefix + unit.repeat(Math.ceil(size / unit.length))).slice(0, size);
      const started = performance.now();
      redact(text);
      const taken = performance.now() - started;
      assert.ok(taken < 1_000, `${JSON.stringify(prefix + unit)}: ${taken} ms`);
    }
  }
});
