/**
 * KC-225. The generated hook files: fresh, deterministic, free of local paths, and built by rules
 * that refuse what they cannot inline faithfully.
 *
 * Purity: I/O. Reads the hook sources and generated files. Writes only its own temporary folders.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
import {
  BUILD_COMMAND,
  BundleError,
  buildHook,
  buildLibrary,
  HOOK_BUNDLES,
  REPO_ROOT,
  staleHooks,
} from '../src/bundle.ts';

/** A build that throws fails the test as an assertion, which the mutants runner counts as a kill. */
function built<T>(make: () => T): T {
  try {
    return make();
  } catch (error) {
    assert.fail(`the build failed: ${(error as Error).message}`);
  }
}

test('each generated hook file matches a fresh build of its sources', () => {
  assert.deepEqual(
    built(() => staleHooks()),
    [],
    `Run ${BUILD_COMMAND} and commit the result.`,
  );
});

test('building twice gives the same bytes, with no local path in them', () => {
  for (const { entry, output } of HOOK_BUNDLES) {
    const text = built(() => buildHook(entry));
    assert.equal(
      built(() => buildHook(entry)),
      text,
      entry,
    );
    for (const local of [REPO_ROOT, homedir(), tmpdir()]) assert.ok(!text.includes(local), entry);
    assert.ok(!/\/Users\/|\/home\/|[A-Z]:\\\\/.test(text), entry);
    assert.match(text, /^#!\/usr\/bin\/env node\n/);
    // Node loads nothing else: every import is a built-in.
    for (const [, spec] of text.matchAll(/^import .* from '([^']+)';$/gm))
      assert.match(spec ?? '', /^node:/, entry);
    assert.ok(!/^\s*import\s*\{/m.test(text), entry);
    assert.equal(statSync(join(REPO_ROOT, output)).mode & 0o111, 0o111, output);
  }
});

/** A workspace of its own, with one package `x` whose files are given. */
function workspace(t: TestContext, files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'kc-bundle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const all = {
    'packages/x/package.json': JSON.stringify({ name: 'x', exports: { '.': './src/lib.ts' } }),
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

test('a generated file that is missing, edited or older than its source is stale', (t) => {
  const root = workspace(t, {
    'packages/x/src/lib.ts': 'export const a = 1;\n',
    'packages/x/src/main.ts': "import { a } from './lib.ts';\nprocess.exitCode = a;\n",
  });
  const bundles = [{ entry: 'packages/x/src/main.ts', output: 'packages/x/hook.mjs' }];
  const output = join(root, 'packages/x/hook.mjs');
  assert.deepEqual(staleHooks(root, bundles), ['packages/x/hook.mjs']);
  writeFileSync(output, buildHook('packages/x/src/main.ts', root));
  assert.deepEqual(staleHooks(root, bundles), []);
  writeFileSync(output, `${buildHook('packages/x/src/main.ts', root)}\n`);
  assert.deepEqual(staleHooks(root, bundles), ['packages/x/hook.mjs']);
  writeFileSync(output, buildHook('packages/x/src/main.ts', root));
  writeFileSync(join(root, 'packages/x/src/lib.ts'), 'export const a = 2;\n');
  assert.deepEqual(staleHooks(root, bundles), ['packages/x/hook.mjs']);
});

test('inlined modules keep names, renames, stars and evaluation order', async (t) => {
  const root = workspace(t, {
    'packages/x/src/lib.ts': [
      "import { order } from './order.ts';",
      "import { type Shape, two as second } from './two.ts';",
      "export * from './a.ts';",
      "export * from './b.ts';",
      "export { one as uno } from './a.ts';",
      "order.push('lib');",
      'const area = (s: Shape): number => s.w * s.h;',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text for the build
      'export const both = `${second}:${area({ w: 2, h: 3 })}`;',
      'export { order };',
    ].join('\n'),
    'packages/x/src/order.ts': 'export const order: string[] = [];\n',
    'packages/x/src/a.ts':
      "import { order } from './order.ts';\norder.push('a');\nexport const one = 1;\nexport const clash = 'a';\n",
    'packages/x/src/b.ts':
      "import { order } from './order.ts';\norder.push('b');\nexport function three(): number { return 3; }\nexport const clash = 'b';\n",
    'packages/x/src/two.ts':
      "import { order } from './order.ts';\norder.push('two');\nexport interface Shape { w: number; h: number }\nexport const two = 2;\n",
  });
  const text = built(() => buildLibrary('packages/x/src/lib.ts', root));
  const lib = await import(`data:text/javascript,${encodeURIComponent(text)}`);
  // As ESM: dependencies in import order, a name that two stars give differently is left out.
  assert.deepEqual(lib.order, ['two', 'a', 'b', 'lib']);
  assert.equal(lib.both, '2:6');
  assert.equal(lib.uno, 1);
  assert.equal(lib.one, 1);
  assert.equal(lib.three(), 3);
  assert.ok(!('clash' in lib));
});

test('the build refuses what it cannot inline faithfully', (t) => {
  const lib = 'packages/x/src/lib.ts';
  const b = 'packages/x/src/b.ts';
  const refused: [string, Record<string, string>, RegExp][] = [
    [
      'an import cycle',
      {
        [b]: "import { a } from './lib.ts';\nexport const b = a;\n",
        [lib]: "import { b } from './b.ts';\nexport const a = 1;\nexport const c = b;\n",
      },
      /import cycle/,
    ],
    ['export let', { [lib]: 'export let a = 1;\n' }, /unsupported import or export/],
    [
      'a let in an export list',
      { [lib]: 'let n = 0;\nexport function bump() {\n  n += 1;\n}\nexport { n };\n' },
      /exported n is not const/,
    ],
    [
      'a var in an export list',
      { [lib]: 'var v = 0;\nexport { v as w };\n' },
      /exported v is not const/,
    ],
    [
      'a reassigned function',
      { [lib]: 'export function f() {\n  return 1;\n}\nf = () => 2;\n' },
      /exported f is assigned to/,
    ],
    [
      'a reassigned class in an export list',
      { [lib]: 'class C {}\nexport { C };\nC = class {};\n' },
      /exported C is assigned to/,
    ],
    [
      'an exported const with two names',
      { [lib]: 'export const a = 1,\n  b = 2;\n' },
      /declares more than one name/,
    ],
    ['a default export', { [lib]: 'export default 1;\n' }, /unsupported import or export/],
    [
      'an indented import',
      {
        [b]: 'export const b = 1;\n',
        [lib]: "  import { b } from './b.ts';\nexport const a = b;\n",
      },
      /unsupported import or export/,
    ],
    [
      'a package from outside',
      { [lib]: "import { a } from 'left-pad';\nexport const b = a;\n" },
      /not a koalacode or node: module/,
    ],
    ['import.meta', { [lib]: 'export const here = import.meta.url;\n' }, /import\.meta/],
    [
      'a dynamic import',
      { [lib]: "export const later = () => import('./b.ts');\n" },
      /dynamic import/,
    ],
    [
      'a missing import',
      {
        [b]: 'export const b = 1;\n',
        [lib]: "import { nope } from './b.ts';\nexport const a = nope;\n",
      },
      /has no export nope/,
    ],
    [
      'a missing name in export from',
      { [b]: 'export const b = 1;\n', [lib]: "export { nope } from './b.ts';\n" },
      /has no export nope/,
    ],
    [
      'a duplicate export',
      { [lib]: 'export const a = 1;\nconst c = 2;\nexport { c as a };\n' },
      /exports a twice/,
    ],
    ['a reserved name', { [lib]: 'export const __kc_m0 = 1;\n' }, /reserved/],
  ];
  for (const [what, files, reason] of refused) {
    const root = workspace(t, files);
    assert.throws(
      () => buildLibrary(lib, root),
      (error) => error instanceof BundleError && reason.test(error.message),
      what,
    );
  }
  const root = workspace(t, { [lib]: 'export const a = 1;\n' });
  assert.throws(() => buildHook(lib, root), /a hook entry exports nothing/);
});

test('a build that would name a local path is refused', (t) => {
  const root = workspace(t, { 'packages/x/src/lib.ts': '' });
  writeFileSync(
    join(root, 'packages/x/src/lib.ts'),
    `export const where = ${JSON.stringify(root)};\n`,
  );
  assert.throws(() => buildLibrary('packages/x/src/lib.ts', root), /names a local path/);
});

test('comments, strings and templates are text, even when they look like statements', async (t) => {
  const kept = 'a  \n\n\nexport const b = 1;\nimport { c } from "./side.ts";\n  ';
  const root = workspace(t, {
    'packages/x/src/side.ts': "export const side = 'ran';\n",
    'packages/x/src/lib.ts': [
      '/*',
      "import { side } from './side.ts';",
      'export const hidden = 1;',
      '*/',
      "// import './side.ts';",
      `export const text: string = \`${kept}\`;`,
      'export const quoted = \'import x from "./side.ts";\';',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text for the build
      'export const nested = `${`${{ a: [1, 2] }.a.length}`}`;',
      'export const pattern = /export \\/ import/;',
      'export function local() {',
      '  const local2 = 1;',
      '  let shadow = local2;',
      '  shadow = 2;',
      '  return shadow;',
      '}',
      'export const pair = [1, 2];',
      'export const call = Math.max(1, 2);',
      '',
    ].join('\n'),
  });
  const text = built(() => buildLibrary('packages/x/src/lib.ts', root));
  assert.ok(
    !text.includes('// packages/x/src/side.ts'),
    'a module named only in comments is not inlined',
  );
  const lib = await import(`data:text/javascript,${encodeURIComponent(text)}`);
  assert.deepEqual(Object.keys(lib).sort(), [
    'call',
    'local',
    'nested',
    'pair',
    'pattern',
    'quoted',
    'text',
  ]);
  assert.equal(lib.text, kept);
  assert.equal(lib.nested, '2');
  assert.equal(lib.local(), 2);
  assert.deepEqual([lib.pair, lib.call], [[1, 2], 2]);
});
