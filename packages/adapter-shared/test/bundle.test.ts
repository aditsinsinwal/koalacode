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

test('each generated hook file matches a fresh build of its sources', () => {
  assert.deepEqual(staleHooks(), [], `Run ${BUILD_COMMAND} and commit the result.`);
});

test('building twice gives the same bytes, with no local path in them', () => {
  for (const { entry, output } of HOOK_BUNDLES) {
    const text = buildHook(entry);
    assert.equal(buildHook(entry), text, entry);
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
  const text = buildLibrary('packages/x/src/lib.ts', root);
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
  const refused: [string, Record<string, string>][] = [
    [
      'an import cycle',
      {
        'packages/x/src/b.ts': "import { a } from './lib.ts';\nexport const b = a;\n",
        'packages/x/src/lib.ts':
          "import { b } from './b.ts';\nexport const a = 1;\nexport const c = b;\n",
      },
    ],
    ['a changing export', { 'packages/x/src/lib.ts': 'export let a = 1;\n' }],
    ['a default export', { 'packages/x/src/lib.ts': 'export default 1;\n' }],
    [
      'a package from outside',
      { 'packages/x/src/lib.ts': "import { a } from 'left-pad';\nexport const b = a;\n" },
    ],
    ['import.meta', { 'packages/x/src/lib.ts': 'export const here = import.meta.url;\n' }],
    [
      'a dynamic import',
      { 'packages/x/src/lib.ts': "export const later = () => import('./b.ts');\n" },
    ],
    [
      'a missing export',
      {
        'packages/x/src/b.ts': 'export const b = 1;\n',
        'packages/x/src/lib.ts': "import { nope } from './b.ts';\nexport const a = nope;\n",
      },
    ],
    ['a reserved name', { 'packages/x/src/lib.ts': 'export const __kc_m0 = 1;\n' }],
  ];
  for (const [what, files] of refused) {
    const root = workspace(t, files);
    assert.throws(() => buildLibrary('packages/x/src/lib.ts', root), BundleError, what);
  }
  const root = workspace(t, { 'packages/x/src/lib.ts': 'export const a = 1;\n' });
  assert.throws(() => buildHook('packages/x/src/lib.ts', root), BundleError, 'a hook that exports');
});

test('a template literal keeps its spaces and lines, and one that looks like an export is refused', async (t) => {
  const kept = 'a  \n\n\n  export b  ';
  const root = workspace(t, {
    'packages/x/src/lib.ts': `export const text: string = \`${kept}\`;\n`,
  });
  const lib = await import(
    `data:text/javascript,${encodeURIComponent(buildLibrary('packages/x/src/lib.ts', root))}`
  );
  assert.equal(lib.text, kept);
  // The build reads statements by line, so a line in a string that starts like one is refused.
  const looks = workspace(t, { 'packages/x/src/lib.ts': 'export const text = `a\nexport b`;\n' });
  assert.throws(() => buildLibrary('packages/x/src/lib.ts', looks), BundleError);
});
