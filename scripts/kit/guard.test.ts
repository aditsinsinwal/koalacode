/** KC-001, KC-004. Tests for the guard rules. Pure: no I/O. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkCommand,
  checkPushedRefs,
  type GuardContext,
  parsePrePush,
  parseShell,
} from './guard.ts';

const context: GuardContext = {
  cwd: '/work/repo',
  worktreeRoots: ['/work/repo', '/work/wt/KC-001', '/work/repo/.worktrees/KC-009'],
  home: '/home/sam',
  branchOf: (dir) => (dir === '/work/repo' ? 'main' : 'room/KC-001-x'),
};
const codeOf = (command: string) => {
  const verdict = checkCommand(command, context);
  return verdict.ok ? 'ok' : verdict.code;
};

const cases: Array<[expected: string, commands: string[]]> = [
  [
    'pushToMain',
    [
      'git push origin main',
      'git push origin HEAD:main',
      'git push origin HEAD:refs/heads/main',
      'git push origin feature:main',
      'git push origin --delete main',
      'git push origin :main',
      'git push', // the current branch is main
      'git push origin HEAD',
      'git push --all origin',
      'npm test && git push origin main',
      'cd /work/wt/KC-001; git push origin main',
      'bash -c "git push origin main"',
      'GIT_TRACE=1 git push origin main',
      'git -C /work/wt/KC-001 push origin main',
      'if true; then git push origin main; fi',
      'echo $(git push origin main)',
      'echo "`git push origin main`"',
      'git push -o ci.skip origin main',
      'git push origin main 2>&1 | tail -3',
      // A redirection is not a refspec, so these push the current branch.
      'git push origin 2>&1',
      'git push -u origin 2>&1',
      'git push origin 2>&1 | tail -3',
      'git push origin > push.log',
      'git push origin >push.log 2>&1',
      'git push origin >> push.log',
      'git push origin &> push.log',
      'git push origin &>>push.log',
      'git push origin >| push.log',
      'git push origin < /dev/null',
      'git push origin <<< yes',
      'git push origin > "push log.txt"',
      '2>&1 git push origin main',
      'git push origin main>log',
      'git push origin main&>log',
      'git push > push.log origin main',
      'git push origin room/x > "$(git push origin main)"',
      'diff <(git push origin main) x',
      'git push origin heads/main',
      'git push origin HEAD:heads/main',
      'git push origin :',
      "git push origin 'refs/heads/*:refs/heads/*'",
      "git push origin 'refs/heads/ma*'",
      'git push --al origin',
      'timeout 60 git push origin main',
      'git --namespace x push origin main',
    ],
  ],
  [
    'forcePush',
    [
      'git push --force origin room/x',
      'git push -f origin room/x',
      'git push -uf origin room/x',
      'git push --force-with-lease origin room/x',
      'git push --force-with-lease=room/x origin room/x',
      'git push origin +room/x',
      'git push --mirror origin',
      'git push --mirr origin',
      'git push --force-w origin room/x',
      'git push origin room/x --force>log',
    ],
  ],
  [
    'resetHard',
    [
      'git reset --hard',
      'git reset --hard origin/main',
      'git -C /work/wt/KC-001 reset HEAD~1 --hard',
      'sudo git reset --hard',
      'git reset --har',
      'git reset --hard>log',
    ],
  ],
  [
    'removeOutsideWorktree',
    [
      'rm -rf /',
      'rm -r ../other',
      'rm -rf ~/projects',
      'rm -rf $HOME/x',
      'rm -rf "$DIR"',
      'rm -fr /tmp/x',
      'rm --recursive /tmp/x',
      'rm -rf .',
      'rm -rf *',
      'rm -rf .git',
      'rm -rf /work/wt/KC-001',
      'rm -rf src /etc',
      'rm -rf {src,/etc}',
      'cd .. && rm -rf repo2',
      'cd "$X" && rm -rf src',
      'find . -name x | xargs rm -rf',
      '/bin/rm -rf /etc',
      'rm -rf -- /etc',
      'rm -rf /etc > /dev/null',
      'rm -rf > /dev/null /etc',
      'rm -rf ">/etc" /etc',
      'rm --recur /etc',
      'timeout 60 rm -rf /etc',
      'pushd /etc && rm -rf x',
      // Whole worktrees, wherever they are, and git's own data.
      'rm -rf .worktrees',
      'rm -rf .worktrees/',
      'rm -rf .worktrees/KC-009',
      'rm -rf .worktrees/KC-010', // not registered, but still a whole task folder
      'rm -rf .worktrees/*',
      'rm -rf .worktrees/KC-*',
      'rm -rf .work*',
      'rm -rf /work/repo/.worktrees/KC-009/',
      'rm -rf .worktrees/KC-009/*',
      'rm -rf .worktrees/KC-009/.git',
      'rm -rf .worktrees/*/.git',
      'cd .worktrees && rm -rf KC-009',
      'rm -rf /work/*/src',
      'rm -rf .*',
      'rm -rf .g*',
      'rm -rf .g*/objects',
      'rm -rf .gi[t]',
      'rm -rf .gi?',
      'rm -rf .GIT',
      'rm -rf .git/objects',
      'rm -rf **',
      'rm -rf **/.git',
      'rm -rf ./*',
      'rm -rf ?*',
      'rm -rf [a-z]*',
    ],
  ],
  [
    'guardBypass',
    [
      'git push --no-verify origin room/x',
      'git push --no-verif origin room/x',
      'git --config-env=core.hooksPath=V push origin room/x',
      'git config core.hooksPath /dev/null',
      'git config --unset core.hooksPath',
      'git config unset core.hooksPath',
      'git -c core.hooksPath=/dev/null push origin room/x',
    ],
  ],
  [
    'mergePullRequest',
    [
      'gh pr merge 3',
      'gh pr merge 3 --squash',
      'gh -R o/r pr merge 3',
      'gh pr --repo o/r merge 3',
      'gh pr -R o/r merge 3',
    ],
  ],
  [
    'ok',
    [
      '',
      'git status',
      'git push origin room/KC-001-x',
      'git push -u origin room/KC-001-x',
      'git push origin room/main-menu',
      'cd /work/wt/KC-001 && git push',
      'git -C /work/wt/KC-001 push origin HEAD',
      'git push origin --delete room/old',
      'git reset --soft HEAD~1',
      'git reset HEAD file',
      'git config --get core.hooksPath',
      'git commit -m "KC-001: block git push origin main and rm -rf /"',
      "echo 'git reset --hard'",
      'rm file.txt',
      'rm -rf node_modules',
      'rm -rf ./dist packages/core/dist 2>/dev/null',
      'rm -rf /work/wt/KC-001/dist',
      'cd /work/wt/KC-001 && rm -rf dist/*',
      'grep -rn "rm -rf" . # rm -rf /',
      'gh pr view 3',
      'gh pr create --title "merge"',
      'gh pr view merge',
      'git push origin room/x 2>&1 | tail -3',
      'git push origin room/x > push.log',
      'git push origin --follow-tags room/x',
      'cd /work/wt/KC-001 && git push origin 2>&1',
      'rm -rf dist > /dev/null',
      'rm -rf dist 2> /dev/null',
      'rm -rf dist >/dev/null 2>&1',
      'rm -rf dist &> /dev/null',
      'rm -rf dist 2>&1 | tail -3',
      'rm -rf .worktrees/KC-009/dist',
      'rm -rf .worktrees/KC-009/packages/*/dist',
      'rm -rf .cache',
      'rm -rf dist*',
      'rm -rf packages/*',
      'rm -rf */dist',
      'echo "git push > main"',
      'echo a \\> b',
    ],
  ],
];

for (const [expected, commands] of cases) {
  for (const command of commands) {
    test(`${expected}: ${command || '(empty)'}`, () => assert.equal(codeOf(command), expected));
  }
}

test('unfinished quotes and odd input never throw', () => {
  for (const input of [
    '"',
    "'",
    '`',
    '$(',
    '>',
    '2>',
    '&>',
    '<(',
    'rm -rf [',
    'rm -rf x[z-a]*',
    '\\',
    '&&',
    'git',
    'git -C',
    'rm -rf',
    'bash -c',
    '}{',
  ])
    assert.doesNotThrow(() => checkCommand(input, context), input);
});

test('a redirection is dropped with its target, and quoted text is not a redirection', () => {
  const wordsOf = (input: string) => parseShell(input).commands.map((c) => c.map((w) => w.text));
  const cases: Array<[input: string, words: string[][]]> = [
    ['a 2>&1 b', [['a', 'b']]],
    ['a > x b >>y c 2>z d', [['a', 'b', 'c', 'd']]],
    ['a &>x; b &>> y', [['a'], ['b']]],
    ['a <x <<<y 0<&3 b', [['a', 'b']]],
    ['a b2>x', [['a', 'b2']]],
    ['a "2">x', [['a', '2']]],
    [`a '>' ">x" \\> b`, [['a', '>', '>x', '>', 'b']]],
    ['a >&2 & b', [['a'], ['b']]],
    ['a > x\nb', [['a'], ['b']]],
    ['a >\nb', [['a'], ['b']]],
  ];
  for (const [input, words] of cases) assert.deepEqual(wordsOf(input), words, input);
});

test('every denial says what to do in a sentence', () => {
  const verdict = checkCommand('git push origin main', context);
  assert.ok(!verdict.ok && /draft PR\.$/.test(verdict.reason));
});

const a = 'a'.repeat(40);
const b = 'b'.repeat(40);
const zero = '0'.repeat(40);

test('pre-push blocks main, including deleting it', () => {
  for (const local of [a, zero]) {
    const refs = parsePrePush(`refs/heads/x ${local} refs/heads/main ${b}\n`);
    const verdict = checkPushedRefs(refs, () => true);
    assert.ok(!verdict.ok && verdict.code === 'pushToMain');
  }
});

test('pre-push blocks rewriting a remote branch', () => {
  const refs = parsePrePush(`refs/heads/x ${a} refs/heads/x ${b}\n`);
  const verdict = checkPushedRefs(refs, () => false);
  assert.ok(!verdict.ok && verdict.code === 'forcePush');
});

test('pre-push allows new branches, fast-forwards and deleting a branch', () => {
  const lines = [`x ${a} refs/heads/x ${zero}`, `(delete) ${zero} refs/heads/x ${b}`].join('\n');
  assert.deepEqual(
    checkPushedRefs(parsePrePush(lines), () => false),
    { ok: true },
  );
  assert.deepEqual(
    checkPushedRefs(parsePrePush(`x ${a} refs/heads/x ${b}`), () => true),
    {
      ok: true,
    },
  );
});
