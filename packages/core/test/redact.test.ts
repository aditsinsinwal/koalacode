/** KC-101. One function removes everything shaped like a credential, before every write. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { redact, redactValue } from '../src/index.ts';
import {
  deepFreeze,
  jwt,
  mixed,
  PREFIXES,
  pemBlock,
  pemBody,
  pemCut,
  roomToken,
  SECRETS,
} from './helpers.ts';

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
const assertRows = (rows: readonly (readonly [string, string])[]) => {
  for (const [text, expected] of rows) {
    assert.equal(redact(text), expected, text);
    assert.equal(redact(expected), expected, `again: ${text}`);
  }
};
/** The same text as it looks inside a JSON string. */
const escaped = (text: string) => JSON.stringify(text).slice(1, -1);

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

test('a JSON Web Token after an escaped line break is removed', () => {
  for (const space of ['\\n', '\\r\\n', '\\t']) {
    const text = redact(`a${space}${jwt} b`);
    assert.ok(text.startsWith(`a${space}${MARK}`) && text.endsWith(`${MARK} b`), text);
    for (const part of jwt.split('.')) assert.ok(!text.includes(part), text);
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
    // A token runs into a name, whose value holds the name that counts.
    const inner = `xoxb-${mixed(12)}token: a1b2c3--${name} : ${secret}`;
    assert.ok(!redact(inner).includes(secret), name);
    // A token of a newer kind runs into the name.
    assert.ok(!redact(`glpat-${mixed(20)}${name}=${secret}`).includes(secret), name);
    // The name ends one line, and the secret starts the next.
    assert.ok(!redact(`Cookie: ${name} =\n${secret}`).includes(secret), name);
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

// KC-118: a rule reads what the rules before it left, so it must not lose the name it needs.

const FIRST = `y8${mixed(12)}`;
/** Without a digit, so that only the rule meant here finds it. NAMED_VALUE wants a digit. */
const SECOND = 'correct-horse-battery';

test('Basic sign-in and a later JSON Web Token do not take the name of a secret', () => {
  // Only its first part starts as a JWT does, so the older rule can't find it after the `n`.
  const later = `${'ey'}J${mixed(20)}.${mixed(20)}`;
  for (const start of ['Authorization: Basic mytoken= ', `x\\n${later}-token=`]) {
    const result = redact(`${start}${SECOND}7`);
    assert.ok(!result.includes(SECOND), result);
  }
  // Only the later rule finds this key, and the token starts where the key ends.
  const key = `${'AK'}IA${'A1B2C3D4'.repeat(2)}`;
  assert.equal(redact(`x\\n${key}${jwt} b`).replaceAll(MARK, ''), 'x\\n b');
});

/** Each ends in a value that can run on into the text after it. */
const BEFORE: [text: string, secret: string][] = [
  ...['token=', 'password=', 'api_key=', '--token ', 'Authorization: Basic '].map(
    (name): [string, string] => [name + FIRST, FIRST],
  ),
  [`Bearer ${FIRST}${FIRST}`, FIRST],
  ...[roomToken(), jwt, `glpat-${mixed(20)}`].map((token): [string, string] => [token, token]),
];
const BETWEEN = [' ', ';', ',', '&', '\\n', '\n', ''];

/** Text that holds SECOND, and what can't come before it: there no rule finds SECOND. */
const AFTER: [text: string, unless: RegExp][] = [
  [`Authorization: Basic ${SECOND}`, /Basic \w+$/],
  [`authorization=Basic ${SECOND}`, /Basic \w+$/],
  // These names have to start a word.
  [`Cookie: sid=${SECOND}`, /\w$/],
  [`Set-Cookie: sid=${SECOND}`, /\w$/],
  // The same rule reads both parts, and its first match takes the second name.
  [`--password ${SECOND}`, /\w$|--token \S+$/],
  [`--token "b ${SECOND}"`, /\w$|--token \S+$/],
  [`api_key: ${SECOND}7`, /(?:token|password|api_key)=\S+$/],
  [`password="b ${SECOND}"`, /^$/],
  [`password=${SECOND}`, /^$/],
];

for (const [after, unless] of AFTER) {
  test(`a secret before it does not hide the one in ${after.replace(SECOND, '…')}`, () => {
    const wrong: string[] = [];
    for (const [before, secret] of BEFORE) {
      for (const between of BETWEEN) {
        // An escaped line break ends a word, although it ends in a letter.
        if (unless.test(between === '\\n' ? `${before};` : before + between)) continue;
        const text = `see ${before}${between}${after}\nHost: x`;
        const result = redact(text);
        const kept = result.startsWith('see ') && result.endsWith('\nHost: x');
        if (result.includes(secret) || result.includes(SECOND) || !kept) wrong.push(text);
      }
    }
    assert.deepEqual(wrong, []);
  });
}

test('what one rule finds is removed, also when the match of another rule ends inside it', () => {
  const texts = [
    `Authorization: Basic --password ${SECOND}`,
    `Authorization: Basic Set-Cookie: sid=${SECOND}`,
    `Authorization: Basic password="${SECOND} b"`,
    `"Cookie: --token "${SECOND} b"`,
    `"Cookie: password="${SECOND} b"`,
    `--secret a --token "--token", "${SECOND}"`,
    `${roomToken()}-Bearer ${SECOND}`,
    `${jwt}-Bearer ${SECOND}`,
    `x\\n${jwt}-token=${SECOND}7`,
  ];
  assert.deepEqual(
    texts.filter((text) => redact(text).includes(SECOND)),
    [],
  );
});

test('ordinary text on the lines around a secret stays', () => {
  for (const plain of PLAIN) {
    assertRows([[`${plain}\ntoken=${FIRST}\n${plain}`, `${plain}\ntoken=${MARK}\n${plain}`]]);
  }
});

test('many secrets that run into each other take less than a second', () => {
  for (const [before] of BEFORE) {
    for (const [after] of AFTER) {
      for (const unit of [`${before};${after}`, `${before}\\n${after.replace(/"$/, '')}`]) {
        const text = unit.repeat(Math.ceil(200_000 / unit.length));
        const started = performance.now();
        redact(text);
        const taken = performance.now() - started;
        assert.ok(taken < 1_000, `${unit}: ${taken} ms`);
      }
    }
  }
});

test('a value does not hide the name of the next one, also for the same rule', () => {
  const long = `${FIRST}${FIRST}`;
  assertRows([
    [`token=${FIRST};api_key: ${SECOND}7`, `token=${MARK} ${MARK}`],
    [`password=${FIRST};api_key: ${SECOND}7 b`, `password=${MARK} ${MARK} b`],
    [`--password a;--token ${SECOND} b`, `--password ${MARK} ${MARK} b`],
    [
      `Authorization: Basic ${FIRST};Authorization: Basic ${SECOND} b`,
      `Authorization: Basic ${MARK};Authorization: Basic ${MARK} b`,
    ],
    [`Bearer ${long}-Bearer ${long} b`, `Bearer ${MARK} ${MARK} b`],
    [`password="a password="${SECOND}" b`, `password="${MARK}"${MARK}" b`],
    [`"Cookie: a; Set-Cookie": sid=${SECOND}`, `"Cookie: ${MARK}": ${MARK}`],
    [`--password a;--token 123456 b`, `--password ${MARK} ${MARK} b`],
    [`token=${FIRST};secret_access_key_name: ${SECOND}7`, `token=${MARK} ${MARK}`],
    // The first value is a word, which stays.
    [`token=see-the-wiki-page;api_key: ${FIRST}`, `token=see-the-wiki-page;api_key: ${MARK}`],
    // A quoted header still ends at its quote.
    ['"Cookie: a; Cookie: b" -v x', `"Cookie: ${MARK}" -v x`],
  ]);
  // Here the marker takes the closing quote of the first value, so a second time would remove more.
  const listed = redact(`"--token", "a '--token', 'b" ${SECOND}' c`);
  assert.equal(listed, `"--token", "${MARK}' c`);
  // The name is far from the end of the value that holds it.
  const far = redact(`--token 'a --password "${'b '.repeat(50)}' ${SECOND}" c`);
  assert.equal(far, `--token '${MARK}" c`);
});

test('a Bearer token after an escaped line break is removed', () => {
  for (const space of ['\\n', '\\r\\n', '\\t']) {
    assertRows([[`x${space}Bearer ${SECOND} b`, `x${space}Bearer ${MARK} b`]]);
  }
});

test('a SendGrid key that starts at the end of another token is removed', () => {
  const key = `SG.${mixed(16)}.${mixed(16)}`;
  assertRows([[`a xoxb-${mixed(10)}-${key} b`, `a ${MARK} b`]]);
});

test('secrets that touch become one marker, and text with nothing left to remove stays', () => {
  const token = roomToken();
  assertRows([
    // The name joins what is before it and after it.
    [`Authorization: Basic abc${token}`, `Authorization: Basic ${MARK}`],
    [`token=abc,${token},def b`, `token=${MARK} b`],
    // One rule removes the name, and what another finds after it starts right there.
    ['Authorization: Basic password=@hunter b', `Authorization: Basic ${MARK} b`],
    // Only a name or signs are left between the markers.
    [`Bearer ${token}=token=${FIRST}`, `Bearer ${MARK}=token=${MARK}`],
    [`Authorization: Basic token=${FIRST}`, `Authorization: Basic token=${MARK}`],
    [`Authorization: Basic password=${FIRST}`, `Authorization: Basic ${MARK}${MARK}`],
    [`(token=${token}).`, `(token=${MARK}).`],
    [`token=${token};${jwt}`, `token=${MARK};${MARK}`],
  ]);
});

test('invite, setup and dashboard codes are removed, and shorter words are left alone', () => {
  for (const prefix of ['inv_', 'setup_', 'dash_']) {
    for (const code of [`${prefix}${mixed(32)}`, `${prefix}${mixed(41)}_-`]) {
      const link = 'https://room.example.test/join#';
      assertRows([
        [code, MARK],
        [`${link}${code} is it`, `${link}${MARK} is it`],
        [`{"setupCode":"${code}"}`, `{"setupCode":"${MARK}"}`],
        [`first\\n${code}`, `first\\n${MARK}`],
      ]);
    }
    for (const text of [prefix + mixed(31), `${prefix}example`, `x${prefix}${mixed(40)}`]) {
      assert.equal(redact(text), text);
    }
  }
});

// KC-163, issue #53: a secret that starts inside the match before it, or right after it.

/** The kinds that `PREFIXES` leaves out, each with the length of what follows. */
const OLDER: [string, number][] = [
  [`${'sk'}-ant-`, 16],
  [`${'sk'}-`, 20],
  [`${'gh'}p_`, 20],
  [`${'github'}_pat_`, 20],
  [`${'npm'}_`, 30],
  [`${'AK'}IA`, 16],
  [`${'xox'}b-`, 10],
  [`${'kc'}_`, 32],
  ['inv_', 32],
  ['setup_', 32],
  ['dash_', 32],
];
/** Every kind of token that its first characters give away, with a body found nowhere else. */
const GLUED: [name: string, make: (body: string) => string][] = [
  ...[...PREFIXES, ...OLDER].map(([prefix, length]): [string, (body: string) => string] => [
    prefix,
    (body) => prefix + body.repeat(Math.ceil(length / body.length)),
  ]),
  ['JWT', (body) => `${'ey'}J${body}${body}.${body}${body}.${body}${body}`],
  ['SendGrid', (body) => `SG.${body}${body}.${body}${body}`],
];
const BODIES = ['Q7W8E9R0T1', 'Z2X3C4V5B6', 'M9N8L7K6J5'] as const;

test('the examples of issue #53', () => {
  const github = `${'gh'}p_${mixed(20)}`;
  const amazon = `${'AK'}IA${'A1B2C3D4'.repeat(2)}`;
  assertRows([
    [`a ${github}${'sk'}-ant-${mixed(24)} b`, `a ${MARK} b`],
    [`a ${amazon}${roomToken()} b`, `a ${MARK}${MARK} b`],
    [`a ${github}-${jwt} b`, `a ${MARK}-${MARK} b`],
    // KC-164: found only because it is glued. The room token above is also found without that.
    [`a ${github}${'xox'}b-${mixed(24)} b`, `a ${MARK} b`],
    // KC-165: the third is found only because the second is glued to the first.
    [`a ${github}${'sk'}-${mixed(20)}${github} b`, `a ${MARK} b`],
  ]);
});

test('no kind of token hides the one that is glued to it, or the one after that', () => {
  const wrong: string[] = [];
  for (const [first, one] of GLUED) {
    for (const [second, two] of GLUED) {
      for (const between of ['', '-', '_', '--_']) {
        const [a, b, c] = BODIES;
        const pair = redact(`a ${one(a)}${between}${two(b)} b`);
        const three = redact(`a ${one(a)}${between}${two(b)}${between}${one(c)} b`);
        for (const text of [pair, three]) {
          // Four characters of a body are enough to tell that a part of it stayed.
          const kept = BODIES.some((body) => text.includes(body.slice(3, 7)));
          if (kept || !text.startsWith('a [') || !text.endsWith('] b') || redact(text) !== text) {
            wrong.push(`${first}${between}${second}: ${text}`);
          }
        }
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test('an earlier start in the same run does not hide a glued secret', () => {
  const body = BODIES[1];
  for (const start of ['xglpat-', `x${'ey'}J`]) {
    for (const glued of [`glpat-${body}${body}`, `${'ey'}J${body}.${body}.${body}`]) {
      const text = redact(`${start}_hf_${mixed(30)}${glued} b`);
      assert.ok(!text.includes(body.slice(3, 7)) && text.endsWith(`${MARK} b`), text);
    }
  }
});

test('a start inside a word counts only next to a secret', () => {
  const token = roomToken();
  const web = `${'ey'}J${mixed(20)}.${mixed(20)}`;
  for (const word of [`ri${'sk'}-${mixed(24)}`, `x${'gh'}p_${mixed(24)}`, `x${web}`]) {
    assertRows([
      [word, word],
      [`${token} ${word}`, `${MARK} ${word}`],
      [`${token}.${word}`, `${MARK}.${word}`],
      [`${word} ${token}`, `${word} ${MARK}`],
    ]);
  }
  const amazon = `${'AK'}IA${'A1B2C3D4'.repeat(2)}`;
  // KC-164: the known limits of D-133. One ordinary letter in between, so the second one stays. And a
  // start inside a secret takes the words with hyphens after it along.
  const github = `${'gh'}p_${mixed(20)}`;
  assertRows([
    [`${amazon}x${github} b`, `${MARK}x${github} b`],
    [`${amazon}-x${github} b`, `${MARK}-x${github} b`],
    [`${github}${'xox'}b-release-notes-draft b`, `${MARK} b`],
  ]);
  // Too short to be a token.
  assertRows([[`${amazon}kc_example b`, `${MARK}kc_example b`]]);
});

test('random runs of tokens, signs and words leave no token behind', () => {
  let state = 163;
  const pick = (size: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * size);
  };
  const signs = ['', '', '', '-', '_', '.', ' ', ';', '/', '\n', '\\n'];
  for (let round = 0; round < 4_000; round++) {
    // The first starts a word. Each of the others is glued to a secret, or starts a word itself.
    let text = '';
    for (let part = 0; part < 2 + pick(4); part++) {
      const make = GLUED[pick(GLUED.length)]?.[1];
      text += `${part === 0 ? '' : signs[pick(signs.length)]}${make?.(BODIES[pick(3)] ?? '')}`;
    }
    const result = redact(text);
    assert.ok(!BODIES.some((body) => result.includes(body.slice(3, 7))), `${text}\n${result}`);
  }
});
