/** KC-108. Redaction stays fast on hostile text. In a file of its own, because it takes seconds. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { redact } from '../src/index.ts';
import { mixed, PREFIXES, pemCut } from './helpers.ts';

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
