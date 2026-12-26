import assert from 'node:assert/strict';
import { test } from 'node:test';

import { globKey, globMatches, globsOverlap, isAbove, normaliseGlob } from '../src/glob.ts';

// The same letter in its composed and decomposed Unicode form.
const E_COMPOSED = '\u00e9';
const E_DECOMPOSED = 'e\u0301';
const E_CAPITAL = '\u00c9';
const E_CAPITAL_DECOMPOSED = 'E\u0301';

test('normaliseGlob composes Unicode, collapses runs of `**` and keeps the case', () => {
  const rows: [glob: string, expected: string][] = [
    ['src/api/**', 'src/api/**'],
    ['SRC/Api/*.TS', 'SRC/Api/*.TS'],
    ['**', '**'],
    ['**/**', '**'],
    ['**/**/**/a', '**/a'],
    ['a/**/**/b/**/**', 'a/**/b/**'],
    ['a/**/b/**', 'a/**/b/**'],
    ['a/**/*/**', 'a/**/*/**'],
    ['app/[id]/{a,b}?.ts', 'app/[id]/{a,b}?.ts'],
    [`caf${E_DECOMPOSED}/**`, `caf${E_COMPOSED}/**`],
    [`CAF${E_CAPITAL_DECOMPOSED}/*`, `CAF${E_CAPITAL}/*`],
  ];
  for (const [glob, expected] of rows) {
    assert.equal(normaliseGlob(glob), expected, glob);
    assert.equal(normaliseGlob(expected), expected, `${expected}, a second time`);
  }
});

test('globKey is equal exactly for globs that are the same but for case, form and `**` runs', () => {
  const same: [string, string][] = [
    ['src/api/**', 'src/api/**'],
    ['src/api/**', 'SRC/Api/**'],
    ['a/**/**/b', 'A/**/B'],
    ['**', '**/**'],
    ['app/[id].ts', 'app/[ID].ts'],
    [`${E_COMPOSED}/*`, `${E_DECOMPOSED}/*`],
    [`${E_COMPOSED}/*`, `${E_CAPITAL_DECOMPOSED}/*`],
    [`${E_CAPITAL}/*`, `${E_DECOMPOSED}/*`],
  ];
  for (const [a, b] of same) assert.equal(globKey(a), globKey(b), `${a} and ${b}`);

  const different = [
    'src',
    'src/*',
    'src/**',
    'src/*/**',
    'src/**/*',
    'src*',
    'src/a',
    'srca',
    's/rc',
    '**',
    '*',
    `src/${E_COMPOSED}`,
    'src/e',
  ];
  assert.equal(new Set(different.map(globKey)).size, different.length);
});

test('globMatches', () => {
  const rows: [glob: string, matching: string[], other: string[]][] = [
    // No star.
    ['src/a.ts', ['src/a.ts'], ['src', 'a.ts', 'src/a.tsx', 'src/a.ts/b', 'x/src/a.ts']],
    // `*` stays within one part, and may be empty.
    ['*', ['a', 'abc', '.env'], ['a/b']],
    ['*.ts', ['a.ts', '.ts', 'a.b.ts'], ['a.tsx', 'x/a.ts', 'ts']],
    ['a*', ['a', 'abc'], ['ba', 'a/b']],
    ['a*c', ['ac', 'abc', 'acc', 'abcbc'], ['a', 'acb', 'a/c', 'bac']],
    ['a*b*c', ['abc', 'abbc', 'axxbyyc', 'abcbc'], ['acb', 'ac', 'abcd', 'ab/c']],
    ['*a*', ['a', 'bab', 'aa'], ['b', 'b/a']],
    ['*a*a*', ['aa', 'baba'], ['a', 'bab']],
    ['a*a', ['aa', 'aba'], ['a']],
    ['src/*', ['src/a', 'src/.a'], ['src', 'src/a/b', 'srca']],
    ['*/b', ['a/b'], ['b', 'a/a/b']],
    ['src/*/x.ts', ['src/a/x.ts'], ['src/x.ts', 'src/a/b/x.ts']],
    // `**` is zero or more whole parts.
    ['**', ['a', 'a/b', 'a/b/c'], []],
    ['src/**', ['src', 'src/a', 'src/a/b.ts'], ['srca', 'a/src', 'sr']],
    ['**/x', ['x', 'a/x', 'a/b/x', 'x/x'], ['x/a', 'ax', 'a/bx']],
    ['a/**/b', ['a/b', 'a/x/b', 'a/x/y/b', 'a/b/b'], ['ab', 'a', 'b', 'a/b/c', 'x/a/b']],
    ['a/**/b/**/c', ['a/b/c', 'a/x/b/y/z/c', 'a/b/c/c'], ['a/c', 'a/b', 'a/c/b']],
    ['a/**/**/b', ['a/b', 'a/x/b'], ['a']],
    ['**/*.md', ['README.md', 'docs/a.md', 'docs/b/c.md'], ['README.mdx', 'a.md/b']],
    ['**/a/*', ['a/b', 'a/a/b', 'x/a/a'], ['a', 'a/b/c']],
    ['**/*', ['a', 'a/b'], []],
    ['**/*/*', ['a/b', 'a/b/c'], ['a']],
    // Everything else is literal.
    ['app/[id]/page.tsx', ['app/[id]/page.tsx'], ['app/i/page.tsx', 'app/d/page.tsx']],
    ['[a-c]*', ['[a-c]', '[a-c]1'], ['b', 'b1']],
    ['a?c', ['a?c'], ['abc', 'ac', 'c']],
    ['{a,b}.ts', ['{a,b}.ts'], ['a.ts', 'b.ts']],
    ['a.c', ['a.c'], ['abc']],
    ['a+', ['a+'], ['a', 'aa']],
    ['(a|b)', ['(a|b)'], ['a', 'b']],
    ['^a$', ['^a$'], ['a']],
    ['!a', ['!a'], ['b', 'a']],
    ['*$&', ['$&', 'x$&'], ['x']],
    // Case and Unicode form.
    ['SRC/*.Ts', ['src/a.ts', 'Src/A.TS'], ['src/a.js']],
    [
      `${E_COMPOSED}*`,
      [E_COMPOSED, E_DECOMPOSED, E_CAPITAL, `${E_CAPITAL_DECOMPOSED}x`],
      ['e', 'ex'],
    ],
    [`x/${E_CAPITAL_DECOMPOSED}`, [`x/${E_COMPOSED}`, `x/${E_DECOMPOSED}`], ['x/e', 'x/E']],
  ];
  for (const [glob, matching, other] of rows) {
    for (const path of matching) assert.equal(globMatches(glob, path), true, `${glob} ${path}`);
    for (const path of other) assert.equal(globMatches(glob, path), false, `${glob} ${path}`);
  }
});

test('a `*` next to an accent gives one answer for both Unicode forms of the path', () => {
  for (const glob of ['e*', '*e', '*e*', 'e*x', `*${E_COMPOSED}*`, `*${E_DECOMPOSED}`]) {
    for (const around of ['', 'x']) {
      const [composed, decomposed] = [`${E_COMPOSED}${around}`, `${E_DECOMPOSED}${around}`];
      assert.equal(globMatches(glob, composed), globMatches(glob, decomposed), `${glob} ${around}`);
    }
  }
});

test('every character has one key for all its cases and forms', () => {
  const wrong: string[] = [];
  for (let code = 0x80; code <= 0x1ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const char = String.fromCodePoint(code);
    const others = [char.toLowerCase(), char.toUpperCase(), char.normalize('NFD')];
    if (others.some((other) => globKey(`a${other}`) !== globKey(`a${char}`))) {
      wrong.push(code.toString(16));
    }
  }
  assert.deepEqual(wrong, []);
  // Capitals that a second change to upper case leaves alone.
  for (const [small, capital] of [
    ['\u00df', '\u1e9e'],
    ['\u03b8', '\u03f4'],
  ]) {
    assert.equal(globsOverlap(`src/${small}.ts`, `src/${capital}.ts`), true);
    assert.equal(globMatches(`src/${small}.ts`, `src/${capital}.ts`), true);
  }
});

test('globsOverlap, in both directions', () => {
  const rows: [a: string, b: string, expected: boolean][] = [
    ['src/a.ts', 'src/a.ts', true],
    ['src/a.ts', 'src/b.ts', false],
    ['a*', '*b', true],
    ['a*', 'b*', false],
    ['*a', '*b', false],
    ['a*b', 'a*c', false],
    ['a*c', 'ab*', true],
    ['*ab*', '*ba*', true],
    ['a*b*c', '*c*b*', true],
    ['*.ts', '*.tsx', false],
    ['*.test.ts', 'api.*', true],
    ['*', 'a/b', false],
    ['src/*', 'src', false],
    ['src/*', 'src/a/b', false],
    ['src/**', 'src', true],
    ['src/**', 'src/api/**', true],
    ['src/**', 'srca/**', false],
    ['src/**', 'docs/**', false],
    ['src/**', '**/*.ts', true],
    ['src/*.ts', '**/*.md', false],
    ['a/**', '**/b', true],
    ['a/**/c', 'a/c', true],
    ['a/*/c', 'a/c', false],
    ['a/*/c', 'a/**/c', true],
    ['a/**/x', 'a/b', false],
    ['a/**/b', '**/c/**/b', true],
    ['**', 'a/b/c', true],
    ['**', '*', true],
    ['**', '**', true],
    ['app/[id]/*', 'app/i/*', false],
    ['app/[id]/*', 'app/*/page.tsx', true],
    ['a?c', 'abc', false],
    ['{a,b}', 'a', false],
    ['SRC/Api/**', 'src/api/*.ts', true],
    [`${E_CAPITAL}/**`, `${E_DECOMPOSED}/x`, true],
    [`${E_COMPOSED}*`, 'e', false],
  ];
  for (const [a, b, expected] of rows) {
    assert.equal(globsOverlap(a, b), expected, `${a} and ${b}`);
    assert.equal(globsOverlap(b, a), expected, `${b} and ${a}`);
  }
});

/** Every sequence of 1 to `max` items, joined. */
function sequences(items: readonly string[], max: number, separator: string): string[] {
  let last = [...items];
  const all = [...last];
  for (let length = 2; length <= max; length++) {
    last = last.flatMap((start) => items.map((item) => `${start}${separator}${item}`));
    all.push(...last);
  }
  return all;
}

/** An independent reading of a glob made only of `a`, `b`, `*` and `/`. Test it on `path + '/'`. */
function reference(glob: string): RegExp {
  const parts = glob
    .split('/')
    .map((part) => (part === '**' ? '(?:[^/]+/)*' : `${part.replaceAll('*', '[^/]*')}/`));
  return new RegExp(`^${parts.join('')}$`);
}

/**
 * Each family lists every pattern of one shape, and every path that could be needed as a witness.
 * If both patterns have a wildcard, their shortest common path needs at most the literals of the
 * one followed by the literals of the other. If one has none, it is as long as that pattern.
 */
const FAMILIES: { name: string; globs: string[]; paths: string[] }[] = [
  {
    // At most 3 literals each beside a `*`, so 6 characters are enough.
    name: 'one part of up to 4 characters',
    globs: sequences(['a', 'b', '*'], 4, '').filter((glob) => !glob.includes('**')),
    paths: sequences(['a', 'b'], 6, ''),
  },
  {
    // At most 1 part beside a `**`, so 2 parts are enough, and 2 characters in each.
    name: 'up to 2 parts of up to 2 characters',
    globs: sequences(sequences(['a', 'b', '*'], 2, ''), 2, '/'),
    paths: sequences(sequences(['a', 'b'], 2, ''), 2, '/'),
  },
  {
    // At most 2 parts beside a `**`, so 4 parts are enough, and 2 characters in each.
    name: 'up to 3 parts',
    globs: sequences(['a', 'b', '*', 'a*', '*b', '**'], 3, '/'),
    paths: sequences(sequences(['a', 'b'], 2, ''), 4, '/'),
  },
];

for (const { name, globs, paths } of FAMILIES) {
  test(`globMatches and globsOverlap agree with brute force: ${name}`, () => {
    const matched = globs.map((glob) => {
      const expected = reference(glob);
      const bits = paths.map((path) => {
        const matches = globMatches(glob, path);
        if (matches !== expected.test(`${path}/`)) assert.fail(`globMatches: ${glob} ${path}`);
        return matches ? '1' : '0';
      });
      return BigInt(`0b${bits.join('')}`);
    });
    const seen = { overlapping: 0, apart: 0 };
    globs.forEach((a, i) => {
      globs.forEach((b, j) => {
        const expected = ((matched[i] ?? 0n) & (matched[j] ?? 0n)) !== 0n;
        seen[expected ? 'overlapping' : 'apart'] += 1;
        if (globsOverlap(a, b) !== expected)
          assert.fail(`globsOverlap: ${a} ${b}, not ${expected}`);
      });
    });
    assert.ok(seen.overlapping > 0 && seen.apart > 0);
  });
}

test('isAbove', () => {
  const rows: [path: string, glob: string, expected: boolean][] = [
    ['src', 'src/api/**', true],
    ['src', 'src/api/*.ts', true],
    ['src', 'src/api/a.ts', true],
    ['src/api', 'src/api/a.ts', true],
    ['src/api', 'src/api/v1/**', true],
    ['SRC', 'src/Api/**', true],
    [E_DECOMPOSED, `${E_CAPITAL}/api/**`, true],
    // The folder right above a part with a star.
    ['src/api', 'src/api/*.ts', true],
    ['src/api', 'src/api/**', true],
    ['SRC/api', 'src/API/*/a.ts', true],
    ['src', 'src/*', true],
    ['src', 'src/**/a.ts', true],
    // The same path is not above itself.
    ['src', 'src', false],
    ['src/a.ts', 'src/a.ts', false],
    // Below, beside, or only part of a name.
    ['src/api/a.ts', 'src/api', false],
    ['src/web', 'src/api/**', false],
    ['api', 'src/api/**', false],
    ['sr', 'src/api/**', false],
    ['src/ap', 'src/api/v1/**', false],
    // Nothing is known from the first part with a star on.
    ['docs', '**/*.md', false],
    ['docs', '**', false],
    ['docs', '*', false],
    ['src/api/v1', 'src/api/*.ts', false],
    ['src', '*/api/a.ts', false],
    ['src', 's*/api/a.ts', false],
    ['src/api', 'src/*/a.ts', false],
    ['src/api', 'src/**/api/a.ts', false],
    ['app/[id]', 'app/[id]/x/**', true],
    ['app/i', 'app/[id]/x/**', false],
  ];
  for (const [path, glob, expected] of rows) {
    assert.equal(isAbove(path, glob), expected, `${path} above ${glob}`);
  }
});

test('hostile patterns of up to 1,024 characters finish in time', () => {
  // Far above what dynamic programming needs, and far below what backtracking needs.
  const LIMIT_MS = 3000;
  const stars = '*a'.repeat(511);
  const folders = '**/a/'.repeat(204);
  const rows: [name: string, inputs: string[], run: () => unknown, expected: unknown][] = [
    [
      'many `*` against a path',
      [`${stars}*c`, `${'a'.repeat(1023)}b`],
      () => globMatches(`${stars}*c`, `${'a'.repeat(1023)}b`),
      false,
    ],
    [
      'many `**` against a path',
      [`${folders}c`, `${'a/'.repeat(511)}b`],
      () => globMatches(`${folders}c`, `${'a/'.repeat(511)}b`),
      false,
    ],
    [
      'many `*` in two globs apart',
      [`${stars}*b`, `${stars}*c`],
      () => globsOverlap(`${stars}*b`, `${stars}*c`),
      false,
    ],
    [
      'many `*` in two globs that overlap',
      [`${stars}*b`, `${'a*'.repeat(511)}ab`],
      () => globsOverlap(`${stars}*b`, `${'a*'.repeat(511)}ab`),
      true,
    ],
    [
      'many `**` in two globs apart',
      [`${folders}b`, `${folders}c`],
      () => globsOverlap(`${folders}b`, `${folders}c`),
      false,
    ],
    [
      'many `*` and `**` in two globs apart',
      [`${'**/*a/'.repeat(170)}b`, `${'**/a*/'.repeat(170)}c`],
      () => globsOverlap(`${'**/*a/'.repeat(170)}b`, `${'**/a*/'.repeat(170)}c`),
      false,
    ],
    [
      'a long run of `**`',
      [`${'**/'.repeat(341)}a`],
      () => normaliseGlob(`${'**/'.repeat(341)}a`),
      '**/a',
    ],
  ];
  for (const [name, inputs, run, expected] of rows) {
    for (const input of inputs) assert.ok(input.length > 1000 && input.length <= 1024, name);
    const start = performance.now();
    assert.equal(run(), expected, name);
    const took = performance.now() - start;
    assert.ok(took < LIMIT_MS, `${name} took ${Math.round(took)} ms`);
  }
});
