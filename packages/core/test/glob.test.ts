import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  globKey,
  globMatches,
  globsOverlap,
  isAbove,
  normaliseGlob,
  protectedPaths,
} from '../src/glob.ts';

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

test('the order in which two accents were typed never matters', () => {
  // Upper case turns the iota below (U+0345) into a letter, so an accent after it would move to that.
  const [iotaFirst, iotaLast] = ['\u03b1\u0345\u0301', '\u03b1\u0301\u0345'];
  assert.equal(globKey(iotaFirst), globKey(iotaLast));
  for (const [a, b] of [
    [iotaFirst, iotaLast],
    [iotaLast, iotaFirst],
    [iotaFirst, iotaFirst],
  ] as const) {
    assert.equal(globMatches(a, b), true);
    assert.equal(globsOverlap(a, b), true);
    assert.equal(isAbove(a, `${b}/x`), true);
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
const FAMILIES: { name: string; wildcard: '*' | '**'; globs: string[]; paths: string[] }[] = [
  {
    // At most 3 literals each beside a `*`, so 6 characters are enough.
    name: 'one part of up to 4 characters',
    wildcard: '*',
    globs: sequences(['a', 'b', '*'], 4, '').filter((glob) => !glob.includes('**')),
    paths: sequences(['a', 'b'], 6, ''),
  },
  {
    // At most 1 part beside a `**`, so 2 parts are enough, and 2 characters in each.
    name: 'up to 2 parts of up to 2 characters',
    wildcard: '**',
    globs: sequences(sequences(['a', 'b', '*'], 2, ''), 2, '/'),
    paths: sequences(sequences(['a', 'b'], 2, ''), 2, '/'),
  },
  {
    // At most 2 parts beside a `**`, so 4 parts are enough, and 2 characters in each.
    name: 'up to 3 parts',
    wildcard: '**',
    globs: sequences(['a', 'b', '*', 'a*', '*b', '**'], 3, '/'),
    paths: sequences(sequences(['a', 'b'], 2, ''), 4, '/'),
  },
  {
    // Long enough for two `**` with a part after each. At most 3 parts beside a `**`, so 6 are enough.
    name: 'up to 4 parts of 1 character',
    wildcard: '**',
    globs: sequences(['a', 'b', '*', '**'], 4, '/'),
    paths: sequences(['a', 'b'], 6, '/'),
  },
];

/** Whether the glob has a `*` within a part, or a `**` for whole parts. */
const has = (glob: string, wildcard: '*' | '**') =>
  glob
    .split('/')
    .some((part) => (wildcard === '**' ? part === '**' : part !== '**' && part.includes('*')));

for (const { name, wildcard, globs, paths } of FAMILIES) {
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
    // The code takes another way for a wildcard on both sides, on one, and on none.
    const wild = globs.map((glob) => has(glob, wildcard));
    const seen = new Set<string>();
    globs.forEach((a, i) => {
      globs.forEach((b, j) => {
        const expected = ((matched[i] ?? 0n) & (matched[j] ?? 0n)) !== 0n;
        const sides = Number(wild[i]) + Number(wild[j]);
        seen.add(`${sides} with ${wildcard}, ${expected ? 'overlapping' : 'apart'}`);
        if (globsOverlap(a, b) !== expected)
          assert.fail(`globsOverlap: ${a} ${b}, not ${expected}`);
      });
    });
    assert.equal(seen.size, 6, [...seen].join('; '));
  });
}

const ANY = null;

/**
 * Whether two sequences can stand for the same thing, straight from the meaning: an ANY either ends here
 * or takes one more item of the other side. Slow, and only for short sequences.
 */
function agree<T>(
  a: readonly (T | null)[],
  b: readonly (T | null)[],
  same: (x: T, y: T) => boolean,
): boolean {
  const [x, y] = [a[0], b[0]];
  if (x === undefined && y === undefined) return true;
  if (x === ANY) {
    return agree(a.slice(1), b, same) || (y !== undefined && agree(a, b.slice(1), same));
  }
  if (y === ANY) return agree(b, a, same);
  return x !== undefined && y !== undefined && same(x, y) && agree(a.slice(1), b.slice(1), same);
}

test('globMatches and globsOverlap agree with a simple matcher on random text', () => {
  let seed = 124;
  const below = (limit: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((seed / 2_147_483_648) * limit);
  };
  const pick = (items: readonly string[]) => items[below(items.length)] ?? '';
  const some = (max: number, make: () => string) => Array.from({ length: 1 + below(max) }, make);

  const chars = ['a', 'a', 'A', 's', 'S', 'ß', 'ẞ', 'e', '\u0301', E_COMPOSED, '\u0345', '🐨'];
  // In a path, `*` and `**` are ordinary text.
  const newPath = () => some(4, () => some(4, () => pick([...chars, '*', '*'])).join('')).join('/');
  const newGlob = () =>
    some(4, () =>
      below(4) === 0
        ? '**'
        : some(4, () => pick([...chars, '*', '*', '*', '*']))
            .join('')
            .replace(/\*+/g, '*'),
    ).join('/');

  const fold = (text: string) =>
    text.normalize('NFD').toLowerCase().toUpperCase().normalize('NFC').split('/');
  const readPath = (path: string) => fold(path).map((part) => Array.from(part));
  const readGlob = (glob: string) =>
    fold(glob).map((part) =>
      part === '**' ? ANY : Array.from(part, (char) => (char === '*' ? ANY : char)),
    );
  const sameChar = (x: string, y: string) => x === y;
  const samePart = (x: readonly (string | null)[], y: readonly (string | null)[]) =>
    agree(x, y, sameChar);

  const seen = { match: 0, 'no match': 0, overlap: 0, apart: 0 };
  for (let i = 0; i < 6_000; i++) {
    const [a, b] = [newGlob(), newGlob()];
    // Half of the paths are made from the glob, because random ones rarely match.
    const path = below(2) === 0 ? newPath() : a.replace(/\*+/g, () => pick(['a', 'ß', 's*', '**']));
    const matches = agree<readonly (string | null)[]>(readGlob(a), readPath(path), samePart);
    assert.equal(globMatches(a, path), matches, `${a} matches ${path}`);
    seen[matches ? 'match' : 'no match']++;
    const overlap = agree<readonly (string | null)[]>(readGlob(a), readGlob(b), samePart);
    assert.equal(globsOverlap(a, b), overlap, `${a} overlaps ${b}`);
    assert.equal(globsOverlap(b, a), overlap, `${b} overlaps ${a}`);
    seen[overlap ? 'overlap' : 'apart']++;
  }
  for (const [what, times] of Object.entries(seen)) assert.ok(times >= 500, `${what}: ${times}`);
});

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
  // The work grows at most with the product of the two lengths, about a million steps, which takes a
  // few milliseconds. One more factor of the length takes some hundreds. The limit lies between, and
  // the best of a few runs counts, so that a pause of a slow machine does not fail the test.
  const LIMIT_MS = 150;
  const RUNS = 3;
  const stars = '*a'.repeat(511);
  const folders = '**/a/'.repeat(204);
  // The `b` is missing from the fixed text, so each `*` is tried at every place, and each try is long.
  const letters = 'a'.repeat(1024);
  const oneStar = `*${'a'.repeat(511)}b`;
  const twoStars = `${`*${'a'.repeat(340)}`.repeat(2)}b`;
  const parts = `${'a/'.repeat(511)}a`;
  const oneFolder = `**/${'a/'.repeat(255)}b`;
  const twoFolders = `${`**/${'a/'.repeat(168)}`.repeat(2)}b`;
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
    ['one `*` that starts again', [oneStar, letters], () => globMatches(oneStar, letters), false],
    [
      'one `*` that starts again, in two globs',
      [oneStar, letters],
      () => globsOverlap(letters, oneStar),
      false,
    ],
    ['two `*` that start again', [twoStars, letters], () => globMatches(twoStars, letters), false],
    ['one `**` that starts again', [oneFolder, parts], () => globMatches(oneFolder, parts), false],
    [
      'one `**` that starts again, in two globs',
      [oneFolder, parts],
      () => globsOverlap(parts, oneFolder),
      false,
    ],
    ['two `**` that start again', [twoFolders, parts], () => globMatches(twoFolders, parts), false],
    [
      'a long run of `**`',
      [`${'**/'.repeat(341)}a`],
      () => normaliseGlob(`${'**/'.repeat(341)}a`),
      '**/a',
    ],
  ];
  for (const [name, inputs, run, expected] of rows) {
    const longest = Math.max(...inputs.map((input) => input.length));
    assert.ok(longest > 1000 && longest <= 1024, name);
    let took = Number.POSITIVE_INFINITY;
    for (let i = 0; i < RUNS && took >= LIMIT_MS; i++) {
      const start = performance.now();
      assert.equal(run(), expected, name);
      took = Math.min(took, performance.now() - start);
    }
    assert.ok(took < LIMIT_MS, `${name} took ${Math.round(took)} ms`);
  }
});

test('protectedPaths keeps what a glob matches and the folders above one, in order', () => {
  const globs = ['docs/secret/a.md', '**/yarn.lock', '.github/**'];
  const rows: [paths: string[], expected: string[]][] = [
    [
      ['src/a.ts', 'DOCS', 'app/yarn.lock', 'docs/secret', '.github', 'docs/secret/a.md'],
      ['DOCS', 'app/yarn.lock', 'docs/secret', '.github', 'docs/secret/a.md'],
    ],
    // Beside it, below it, part of a name, or above a part with a star on.
    [['docs/open', 'docs/secret/a.md/b', 'doc', 'app'], []],
    [[], []],
  ];
  for (const [paths, expected] of rows) assert.deepEqual(protectedPaths(paths, globs), expected);
  assert.deepEqual(protectedPaths(['docs'], []), []);
});
