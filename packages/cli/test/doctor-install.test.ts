/**
 * KC-232. Installation checks.
 * Purity: I/O. Reads and writes a synthetic workspace and PATH only.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkInstall, installedAdapters } from '../src/doctor/install.ts';
import { createPrompt } from '../src/prompt.ts';
import { sandbox } from './sandbox.ts';

test('doctor checks the executable, asks before restoring a matching adapter and detects skew', async (t) => {
  const s = sandbox();
  t.after(s.remove);
  const cli = join(s.root, 'packages/cli');
  const bundled = join(s.root, 'packages/adapter-claude-code');
  const scope = join(s.root, 'node_modules/@koalacode');
  for (const dir of [join(cli, 'src'), join(bundled, 'src'), scope])
    mkdirSync(dir, { recursive: true });
  const link = join(scope, 'adapter-claude-code');
  const main = join(cli, 'src/main.ts');
  writeFileSync(main, '', { mode: 0o755 });
  writeFileSync(join(cli, 'package.json'), JSON.stringify({ name: 'koalacode', version: '1.0.0' }));
  writeFileSync(join(bundled, 'src/index.ts'), '');
  const manifest = (version: string) =>
    writeFileSync(
      join(bundled, 'package.json'),
      JSON.stringify({ name: '@koalacode/adapter-claude-code', version }),
    );
  manifest('1.0.0');
  symlinkSync(main, join(s.bin, 'claude'));
  const run = (fix: boolean, answer: string | null = null) =>
    checkInstall(
      {
        env: s.env,
        cwd: s.repo,
        session: null,
        args: [],
        flags: { fix },
        prompt: createPrompt({}, async () => answer),
      },
      cli,
    );
  assert.equal((await run(false, 'yes'))[0]?.result, 'failed');
  symlinkSync(main, join(s.bin, 'koala'));
  assert.equal((await run(true, 'no'))[1]?.result, 'failed');
  assert.equal((await run(true))[1]?.result, 'failed');
  assert.equal(existsSync(link), false);
  assert.deepEqual(
    (await run(true, 'yes')).map((c) => c.result),
    ['passed', 'passed', 'not_applicable'],
  );
  assert.equal(installedAdapters(cli)[0]?.version, '1.0.0');
  manifest('2.0.0');
  assert.equal((await run(false))[1]?.result, 'failed');
  manifest('invalid');
  assert.equal((await run(true, 'yes'))[1]?.result, 'failed');
  assert.deepEqual(s.calls(), []);
});
