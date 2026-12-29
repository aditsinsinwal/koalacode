/**
 * Issue #131. The hooks find people-only `koala` commands, behind wrappers too.
 * Purity: pure, apart from loading the CLI's command list. Synthetic command lines only.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMANDS } from '../../cli/src/cli.ts';
import { PEOPLE_ONLY, peopleOnlyCall, peopleOnlyIn } from '../src/classify.ts';

test('the list is exactly the CLI commands marked people-only', () => {
  const cli = COMMANDS.filter((command) => command.peopleOnly).map((command) => command.name);
  assert.deepEqual([...PEOPLE_ONLY].sort(), [...cli].sort());
  for (const name of ['approve', 'deny']) assert.ok(PEOPLE_ONLY.includes(name), name);
});

test('a people-only command is found plain and behind every wrapper', () => {
  const found: [string, string][] = [
    ['koala approve p_1', 'approve'],
    ['koala deny p_1', 'deny'],
    ['koala --json approve p_1', 'approve'],
    ['koalacode approve p_1', 'approve'],
    ['/usr/local/bin/koala approve p_1', 'approve'],
    ['./node_modules/.bin/koala deny p_1', 'deny'],
    ['env -u CLAUDECODE -u CLAUDE_CODE_SESSION_ID koala approve p_1', 'approve'],
    ['env -i PATH=/usr/bin koala approve p_1', 'approve'],
    ['CLAUDECODE= koala approve p_1', 'approve'],
    ['command koala approve p_1', 'approve'],
    ['exec koala approve p_1', 'approve'],
    ['sudo -E koala approve p_1', 'approve'],
    ['npx --yes koala approve p_1', 'approve'],
    ['npx koalacode approve p_1', 'approve'],
    ['npx -y koalacode deny p_1', 'deny'],
    ['npx koalacode@latest approve p_1', 'approve'],
    ['npx --yes koalacode@0.3.1 deny p_1', 'deny'],
    ['env -S "koala approve p_1"', 'approve'],
    ["env -S'koala deny p_1'", 'deny'],
    ['env --split-string="koala approve p_1"', 'approve'],
    ['/usr/bin/env -S "CLAUDECODE= koala approve p_1"', 'approve'],
    ['npm exec -- koala approve p_1', 'approve'],
    ['timeout 5 nice koala approve p_1', 'approve'],
    ['echo p_1 | xargs koala approve', 'approve'],
    ["sh -c 'koala approve p_1'", 'approve'],
    ['bash -c "koala approve p_1"', 'approve'],
    ["bash -lc 'env -u CLAUDECODE koala approve p_1'", 'approve'],
    ['zsh -c "sh -c \'koala deny p_1\'"', 'deny'],
    ["eval 'koala approve p_1'", 'approve'],
    ['true && koala approve p_1', 'approve'],
    ['echo $(koala approve p_1)', 'approve'],
    ['echo `koala approve p_1`', 'approve'],
    ['(koala approve p_1)', 'approve'],
    ['"koala" approve p_1', 'approve'],
    ["k'o'ala approve p_1", 'approve'],
    ['\\koala approve p_1', 'approve'],
    ['node node_modules/koalacode/src/main.ts approve p_1', 'approve'],
    ['node packages/cli/src/main.ts deny p_1', 'deny'],
    ['koala revoke ana', 'revoke'],
    ['koala dashboard', 'dashboard'],
    ['koala init --resume', 'init'],
    ['koala join https://room.invalid/join#x', 'join'],
    ['koala uninstall --yes', 'uninstall'],
    ['koala task start t_1', 'task'],
    ['koala watch --print', 'watch'],
    ['koala connect claude-code --yes', 'connect'],
    ['env -u CLAUDECODE -u CLAUDE_CODE_SESSION_ID koala connect claude-code --yes', 'connect'],
  ];
  for (const [command, name] of found) assert.equal(peopleOnlyIn(command, false), name, command);
  assert.equal(peopleOnlyIn('& koala approve p_1', true), 'approve');
  assert.equal(peopleOnlyIn('koala.exe deny p_1; echo done', true), 'deny');
  assert.equal(peopleOnlyIn("pwsh -Command 'koala approve p_1'", true), 'approve');
});

test('other koala commands and mere mentions pass', () => {
  for (const command of [
    'koala status',
    'koala claim "src/**"',
    'koala --json status',
    'koala help approve',
    'echo "run koala approve p_1 in your terminal"',
    'git commit -m "koala approve needs a terminal"',
    'grep -r "koala deny" docs',
    'cat docs/approve.md',
    'npm test',
  ]) {
    assert.equal(peopleOnlyIn(command, false), null, command);
  }
});

test('a line too long or too deep to read is refused when it mentions koala', () => {
  const long = `${'x'.repeat(10_001)} koala`;
  assert.equal(peopleOnlyIn(long, false), '');
  assert.equal(peopleOnlyIn('x'.repeat(10_001), false), null);
  const deep = `${'$('.repeat(120)}koala approve p_1${')'.repeat(120)}`;
  assert.equal(peopleOnlyIn(deep, false), '');
});

test('only shell tools are read', () => {
  const command = 'env -u CLAUDECODE koala approve p_1';
  for (const tool of ['Bash', 'PowerShell', 'Monitor'])
    assert.equal(peopleOnlyCall(tool, { command }), 'approve', tool);
  assert.equal(peopleOnlyCall('Bash', { command: ['koala', 'approve'] }), null);
  assert.equal(peopleOnlyCall('Write', { command, file_path: 'a' }), null);
});
