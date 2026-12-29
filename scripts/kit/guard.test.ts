/** KC-001, KC-004, KC-109, KC-153, KC-157. Tests for the guard rules. Pure: no I/O. */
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

// KC-109. What the verification of KC-004 left open.

const followUps: Array<[rule: string, expected: string, commands: string[]]> = [
  ['process substitution', 'pushToMain', ['cat <(git push origin main)']],
  [
    'process substitution',
    'removeOutsideWorktree',
    [
      'tee >(rm -rf ~/x)',
      // The words after it still belong to the command.
      'rm -rf dist > >(tee rm.log) /etc',
    ],
  ],
  [
    'process substitution',
    'ok',
    [
      'diff <(git log) <(git status)',
      // It runs in a subshell, so its `cd` does not move the rest of the line.
      'diff <(cd /tmp && ls) <(ls) && rm -rf dist',
    ],
  ],
  [
    'find that deletes',
    'removeOutsideWorktree',
    [
      'find /etc -delete',
      'find /etc -name x -delete',
      'find ~/projects -name "*.log" -delete',
      'find $HOME/x -type f -delete',
      'find ../other -name x -delete',
      'find src /etc -delete',
      'find /etc src -name x -delete',
      'find /etc -exec rm -rf {} +',
      'find /etc -exec rm {} \\;',
      "find /etc -exec rm {} ';'",
      'find /etc -execdir rm {} +',
      'find /etc -ok rm {} \\;',
      'find /etc -okdir rm {} \\;',
      'find /etc -exec /bin/rm -f {} +',
      'find /etc -exec echo {} \\; -exec rm {} \\;',
      'find /etc -exec echo {} \\; -delete',
      `find /etc -type f -exec sh -c 'rm "$1"' _ {} \\;`,
      `find /etc -exec bash -c 'echo "$0" && rm -rf "$0"' {} \\;`,
      'find / \\( -name a -o -name b \\) -delete',
      '/usr/bin/find /etc -delete',
      'sudo find /etc -delete',
      'timeout 60 find /etc -delete',
      'ls && find /etc -delete',
      'echo $(find /etc -delete)',
      // The options before the paths are not paths.
      'find -L /etc -name x -delete',
      'find -H -P /etc -delete',
      // No start path means the current directory.
      'find -delete',
      'cd /tmp && find -name x -delete',
      'cd /tmp && find . -name x -delete',
      // A whole worktree without a test on the name or path.
      'find . -delete',
      'find . -type f -delete',
      'find . -mtime +3 -exec rm {} +',
      'find -L -type f -delete',
      'find /work/wt/KC-001 -delete',
      'find * -delete',
      // Folders that hold worktrees.
      'find .. -name x -delete',
      'find /work/wt -name x -delete',
      'find / -name node_modules -exec rm -rf {} +',
      // Unknown paths.
      'find "$DIR" -name x -delete',
      'find $(pwd) -name x -delete',
      'find src "$DIR" -delete',
      'cd "$X" && find . -name x -delete',
      'cd "$X" && find -name x -delete',
      // Git's own data and the folder of worktrees, with or without a test.
      'find .git -delete',
      'find .git -name "*.lock" -delete',
      'find .git/objects -type f -delete',
      'find .worktrees -delete',
      'find .worktrees -name x -delete',
      'find .worktrees -exec rm -rf {} +',
      'find .worktrees/KC-010 -name x -delete',
    ],
  ],
  [
    'find that deletes',
    'ok',
    [
      'find dist -delete',
      'find ./dist -type f -delete',
      'find src packages/core/dist -name "*.js" -delete',
      'find packages/* -name "*.tmp" -delete',
      'find src -name "*.tmp" -exec rm {} \\;',
      'find src -name "*.tmp" -exec rm -f {} +',
      `find src -exec sh -c 'rm "$1"' _ {} \\;`,
      'find src \\( -name a -o -name b \\) -delete',
      'find src ! -name keep -delete',
      'find -L src -delete',
      'find -H -P src -delete',
      'find /work/wt/KC-001/dist -delete',
      'find .worktrees/KC-009/dist -delete',
      'cd src && find . -delete',
      'cd src && find -type f -delete',
      'cd /work/wt/KC-001 && find dist -delete',
      // The root of a worktree, with a test on the name or path.
      'find . -name "*.log" -delete',
      'find ./ -name "*.log" -delete',
      'find . -name node_modules -prune -exec rm -rf {} +',
      'find . -iname "*.LOG" -delete',
      'find . -path "./dist/*" -delete',
      'find . -ipath "./DIST/*" -delete',
      'find . -type f -name "*.log" -exec rm {} \\;',
      'find -name "*.log" -delete',
      'find -L . -name "*.log" -delete',
      'find /work/repo -name "*.log" -delete',
      'find /work/repo/ -name "*.log" -delete',
      'find /work/wt/KC-001 -name "*.log" -delete',
    ],
  ],
  [
    'find that deletes nothing',
    'ok',
    [
      'find',
      'find .',
      'find / -name rm',
      'find /etc -type f',
      'find ~ -maxdepth 1',
      'find "$DIR" -name x',
      'find .git -name "*.lock"',
      'find .worktrees -maxdepth 1',
      'find . -name "*.ts" | head',
      'find . -name "*.ts" | xargs grep -n rm',
      'find / -exec grep -l rm {} +',
      'find /etc -exec echo rm {} \\;',
      'find /etc -exec echo -delete \\;',
      'find /etc -name -delete',
      `find /etc -exec sh -c 'echo rm' \\;`,
      'echo "find / -delete"',
    ],
  ],
  [
    'find that runs git',
    'pushToMain',
    [
      'find . -exec git push origin main \\;',
      'find . -name x -exec git push origin HEAD:main \\;',
      'find . -exec echo {} \\; -exec git push origin main \\;',
    ],
  ],
  ['find that runs git', 'forcePush', ['find . -execdir git push --force origin room/x \\;']],
  ['find that runs git', 'resetHard', ['find . -name x -exec git reset --hard \\;']],
  [
    'find that runs git',
    'ok',
    [
      'find . -name x -exec git log --oneline {} \\;',
      'find . -exec git push origin room/x \\;',
      'find /etc -exec git status \\;',
    ],
  ],
  [
    'gh api merge',
    'mergePullRequest',
    [
      'gh api -X PUT repos/o/r/pulls/3/merge',
      'gh api -XPUT repos/o/r/pulls/3/merge',
      'gh api --method PUT repos/o/r/pulls/3/merge',
      'gh api --method=PUT repos/o/r/pulls/3/merge',
      'gh api -X put repos/o/r/pulls/3/merge',
      'gh api -Xput repos/o/r/pulls/3/merge',
      'gh api --method Put repos/o/r/pulls/3/merge',
      'gh api --method=put repos/o/r/pulls/3/merge',
      'gh api repos/o/r/pulls/3/merge -X PUT',
      'gh api repos/o/r/pulls/3/merge --method=PUT',
      'gh api /repos/o/r/pulls/3/merge -X PUT',
      'gh api -X PUT https://api.github.com/repos/o/r/pulls/3/merge',
      'gh api -X PUT "repos/o/r/pulls/3/merge?x=1"',
      'gh api -X PUT "https://api.github.com/repos/o/r/pulls/3/merge?x=1"',
      // `gh` fills these in from the current repository.
      'gh api -X PUT repos/{owner}/{repo}/pulls/3/merge',
      'gh api -X PUT repos/o/r/pulls/3/merge -f merge_method=squash',
      'gh api -f merge_method=squash repos/o/r/pulls/3/merge -X PUT',
      'gh api -H "Accept: application/json" -X PUT repos/o/r/pulls/3/merge',
      'gh api -X PUT -H "Accept: application/json" repos/o/r/pulls/3/merge',
      'gh api --jq .merged --method PUT repos/o/r/pulls/3/merge',
      'gh api --input body.json repos/o/r/pulls/3/merge --method PUT',
      'gh api --silent repos/o/r/pulls/3/merge -X PUT > /dev/null',
      'echo $(gh api -X PUT repos/o/r/pulls/3/merge)',
    ],
  ],
  [
    'gh api merges',
    'mergePullRequest',
    [
      'gh api -X POST repos/o/r/merges',
      'gh api -X post /repos/o/r/merges',
      'gh api --method=POST https://api.github.com/repos/o/r/merges',
      'gh api repos/o/r/merges -f base=main -f head=x',
      'gh api -f base=main -f head=x repos/o/r/merges',
      'gh api repos/o/r/merges -F base=main',
      'gh api repos/o/r/merges --field base=main',
      'gh api repos/o/r/merges --field=base=main',
      'gh api repos/o/r/merges --raw-field base=main',
      'gh api repos/o/r/merges --raw-field=base=main',
      'gh api repos/o/r/merges --input body.json',
      'gh api repos/o/r/merges --input=body.json',
      'gh api "repos/o/r/merges?x=1" -f base=main',
    ],
  ],
  [
    'gh api graphql merge',
    'mergePullRequest',
    [
      `gh api graphql -f query='mutation { mergePullRequest(input: { pullRequestId: "x" }) { clientMutationId } }'`,
      `gh api graphql -f query='mutation { enablePullRequestAutoMerge(input: { pullRequestId: "x" }) { clientMutationId } }'`,
      `gh api graphql -f query='mutation { mergeBranch(input: { base: "main" }) { clientMutationId } }'`,
      `gh api graphql -F id=x --raw-field query='mutation($id: ID!) {\n  mergePullRequest(input: { pullRequestId: $id }) { clientMutationId }\n}'`,
      `gh api graphql --raw-field=query='mutation { mergePullRequest(input: {}) { clientMutationId } }'`,
      `gh api -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }' graphql`,
      `gh api graphql -f query='mutation { enqueuePullRequest(input: {}) { clientMutationId } }'`,
      `gh api graphql -f query="$(cat <<'EOF'\nmutation {\n  mergePullRequest(input: {}) { clientMutationId }\n}\nEOF\n)"`,
      `gh api graphql --input - <<'EOF'\n{"query": "mutation { mergePullRequest(input: {}) { clientMutationId } }"}\nEOF`,
      `Q='mutation { mergePullRequest(input: {}) { clientMutationId } }'; gh api graphql -f query="$Q"`,
      `Q='mutation { mergePullRequest(input: {}) { clientMutationId } }'; R=$(gh api graphql -f query="$Q")`,
      `Q='mutation { mergePullRequest(input: {}) { clientMutationId } }'; echo "$(gh api graphql -f query="$Q")"`,
      `Q='mutation { mergePullRequest(input: {}) { clientMutationId } }'; if true; then out=\`gh api graphql -f query="$Q"\`; fi`,
      `export Q='mutation { mergePullRequest(input: {}) { clientMutationId } }'; bash -c 'gh api graphql -f query="$Q"'`,
      `Q='mutation { mergePullRequest(input: {}) { clientMutationId } }'; find . -name x -exec gh api graphql -f query="$Q" \\;`,
      // Part of the name is quoted, so only the word itself shows it.
      `gh api graphql -f query='mutation { merge''PullRequest(input: {}) { clientMutationId } }'`,
    ],
  ],
  [
    'gh api that changes main',
    'pushToMain',
    [
      'gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc',
      'gh api repos/o/r/git/refs/heads/main -f sha=abc',
      'gh api repos/o/r/git/refs/heads/main --method=patch --input body.json',
      'gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc -F force=true',
      'gh api -X DELETE "https://api.github.com/repos/o/r/git/refs/heads/main?x=1"',
      'gh api -X PATCH "$REPO/git/refs/heads/main" -f sha=abc',
      'gh api -X POST repos/o/r/branches/main/rename -f new_name=x',
      // Without a branch, the file is committed to the default one.
      'gh api -X PUT repos/o/r/contents/README.md -f message=x -f content=eA==',
      'gh api -X PUT repos/o/r/contents/README.md --input body.json',
      'gh api -X PUT repos/o/r/contents/README.md -f message=x -f branch=main',
      'gh api -X PUT repos/o/r/contents/docs/a.md -f branch=refs/heads/main',
      'gh api -X DELETE repos/o/r/contents/docs/a.md -f sha=abc',
      `gh api graphql -f query='mutation { createCommitOnBranch(input: {}) { clientMutationId } }'`,
      `gh api graphql -f query='mutation { updateRef(input: {}) { clientMutationId } }'`,
      `gh api graphql -f query='mutation { updateRefs(input: {}) { clientMutationId } }'`,
      `gh api graphql -f query='mutation { deleteRef(input: {}) { clientMutationId } }'`,
      `Q='mutation { updateRef(input: {}) { clientMutationId } }'; gh api graphql -f query="$Q"`,
      `gh api graphql -f query='mutation { update''Ref(input: {}) { clientMutationId } }'`,
      'echo $(gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abc)',
    ],
  ],
  [
    'gh api that changes main',
    'forcePush',
    [
      'gh api -X PATCH repos/o/r/git/refs/heads/room/x -f sha=abc -F force=true',
      'gh api -X PATCH repos/o/r/git/refs/heads/room/x --field=force=true --field sha=abc',
    ],
  ],
  [
    'gh api that changes main',
    'ok',
    [
      'gh api repos/o/r/git/refs/heads/main',
      'gh api repos/o/r/git/ref/heads/main --jq .object.sha',
      'gh api -X GET repos/o/r/git/refs/heads/main -f x=1',
      'gh api repos/o/r/branches/main',
      'gh api repos/o/r/contents/README.md',
      'gh api -X GET repos/o/r/contents/README.md -f ref=main',
      'gh api -X PUT repos/o/r/contents/README.md -f message=x -f branch=room/x',
      'gh api -X PATCH repos/o/r/git/refs/heads/room/x -f sha=abc',
      'gh api -X PATCH repos/o/r/git/refs/heads/room/main -f sha=abc',
      'gh api -X PATCH repos/o/r/git/refs/heads/main-2 -f sha=abc',
      'gh api repos/o/r/issues/3/comments -f body="see git/refs/heads/main and updateRef"',
      `gh api graphql -f query='{ repository(owner: "o", name: "r") { ref(qualifiedName: "refs/heads/main") { name } } }'`,
    ],
  ],
  [
    'gh api that changes the protection of a branch',
    'guardBypass',
    [
      'gh api -X DELETE repos/o/r/branches/main/protection',
      'gh api -X PUT repos/o/r/branches/main/protection --input body.json',
      'gh api -X PATCH repos/o/r/branches/main/protection/required_status_checks -F strict=false',
      'gh api -X DELETE repos/o/r/branches/main/protection/enforce_admins',
      'gh api -X DELETE "repos/o/r/branches/$B/protection"',
      'gh api repos/o/r/rulesets -f name=x',
      'gh api -X PUT repos/o/r/rulesets/7 -f enforcement=disabled',
      'gh api -X DELETE https://api.github.com/repos/o/r/rulesets/7',
      `gh api graphql -f query='mutation { deleteBranchProtectionRule(input: {}) { clientMutationId } }'`,
      `gh api graphql -f query='mutation { updateRepositoryRuleset(input: {}) { clientMutationId } }'`,
      `Q='mutation { updateBranchProtectionRule(input: {}) { clientMutationId } }'; gh api graphql -f query="$Q"`,
      `gh api graphql -f query='mutation { delete''RepositoryRuleset(input: {}) { clientMutationId } }'`,
    ],
  ],
  [
    'gh api that changes the protection of a branch',
    'ok',
    [
      'gh api repos/o/r/branches/main/protection',
      'gh api repos/o/r/branches/main/protection/required_status_checks --jq .contexts',
      'gh api -X GET repos/o/r/rulesets -f per_page=5',
      'gh api repos/o/r/rulesets/7',
      'gh api repos/o/r/issues/3/comments -f body="see branches/main/protection and rulesets/7"',
      `gh api graphql -f query='{ repository(owner: "o", name: "r") { branchProtectionRules(first: 5) { totalCount } } }'`,
    ],
  ],
  [
    'gh that merges nothing',
    'ok',
    [
      'gh',
      'gh api',
      'gh pr view 3 --json mergeable',
      'gh pr checks 3',
      'gh pr create --title "mergePullRequest"',
      'gh pr create --title graphql --body "about mergePullRequest"',
      'gh api repos/o/r/issues/3/comments -f body="see mergePullRequest"',
      `gh api graphql -f query="$(cat <<'EOF'\nquery { viewer { login } }\nEOF\n)"`,
      'gh issue create --body "gh api -X PUT repos/o/r/pulls/3/merge"',
      'gh api user',
      'gh api repos/o/r/pulls',
      'gh api repos/o/r/pulls/3',
      'gh api repos/o/r/pulls/3/files --jq ".[].filename"',
      // A GET asks if a pull request is merged.
      'gh api repos/o/r/pulls/3/merge',
      'gh api /repos/o/r/pulls/3/merge --silent',
      'gh api -X GET repos/o/r/pulls/3/merge',
      'gh api --method=get repos/o/r/pulls/3/merge',
      'gh api -X GET repos/o/r/pulls/3/merge -f x=1',
      'gh api -X GET repos/o/r/merges -f x=1',
      'gh api -X PUT repos/o/r/pulls/3/update-branch',
      'gh api -X POST repos/o/r/issues/3/comments -f body=merge',
      'gh api repos/o/r/issues/3/comments -f body="see repos/o/r/merges"',
      `gh api graphql -f query='{ viewer { login } }'`,
      `gh api graphql -f query='query { repository(owner: "o", name: "r") { pullRequest(number: 3) { mergeable merged } } }'`,
    ],
  ],
  [
    'git config sections',
    'guardBypass',
    [
      'git config --remove-section core',
      'git config --rename-section core x',
      'git config remove-section core',
      'git config rename-section core x',
      'git config --remove-section CORE',
      'git config --rename-section Core x',
      'git config remove-section Core',
      'git config rename-section CORE x',
      'git config --global --remove-section core',
      'git config --local --remove-section core',
      'git config -f .git/config --remove-section core',
      'git config --global --rename-section core x',
      'git config --local --rename-section core x',
      'git config -f .git/config --rename-section core x',
      'git config remove-section --global core',
      'git config remove-section --local core',
      'git config remove-section -f .git/config core',
      'git config rename-section --local core x',
      'git config rename-section -f .git/config core x',
      'git -C /work/wt/KC-001 config --remove-section core',
    ],
  ],
  [
    'git config sections',
    'ok',
    [
      'git config --remove-section branch.room/x',
      'git config remove-section branch.room/x',
      'git config --rename-section branch.a branch.b',
      'git config rename-section branch.a branch.b',
      'git config --global --remove-section alias',
      'git config -f core --remove-section alias',
      'git config user.name',
      'git config user.name "Sam"',
      'git config user.name "remove-section core"',
      'git config --list',
      'git config core.editor',
      'git config core.editor vim',
      'git config --unset core.editor',
    ],
  ],
  [
    'find at the root of a worktree',
    'removeOutsideWorktree',
    [
      // The test must not be one that takes in git's data, or everything but a name.
      'find . -name .git -exec rm -rf {} +',
      'find . -name ".g*" -delete',
      'find . -path "./.git/*" -delete',
      'find . -path "*/.git/*" -delete',
      'find . -name .worktrees -exec rm -rf {} +',
      'find . -name "*" -delete',
      'find . -delete -name x',
      'find . -delete -name x -delete',
      'find . -regex ".*\\.log" -delete',
      'find . -iregex ".*[.]log" -delete',
      `find . -regex './.*' -delete`,
      `find . -regex '\\./.*' -delete`,
      `find . -regex '.*/.*' -delete`,
      `find . -regex '.+/.+' -delete`,
      `find . -regex '.*[a-z].*' -delete`,
      `find . -iregex './.*' -delete`,
      `find . -regex './.*' -exec rm -rf {} +`,
      'find . -not -name x -delete',
      'find . ! -name x -delete',
      'find . -name x -o -type f -delete',
      'find . \\( -type f -o -name x \\) -delete',
    ],
  ],
  [
    'find at the root of a worktree',
    'ok',
    [
      'find . -name .DS_Store -delete',
      'find . -regex ".*[.]log" -name "*.log" -delete',
      'find . -name .gitkeep -delete',
      'find . -name "*.log" -not -path "./.git/*" -delete',
    ],
  ],
  [
    'a shell inside find',
    'removeOutsideWorktree',
    [
      `find src -exec sh -c 'rm -rf /etc' \\;`,
      `find src -name x -exec bash -c 'cd / && rm -rf x' \\;`,
    ],
  ],
  ['a shell inside find', 'pushToMain', [`find . -exec sh -c 'git push origin main' \\;`]],
  [
    'gh api merge',
    'mergePullRequest',
    ['gh api -X PUT "repos/o/r/pulls/$PR/merge"', 'gh api -X PUT repos/$REPO/pulls/3/merge'],
  ],
  [
    'git config sections',
    'guardBypass',
    ['git config --remove-sec core', 'git config --rename-s core x'],
  ],
  ['unchanged', 'removeOutsideWorktree', ['rm -rf *t']],
  ['unchanged', 'ok', ['git push origin "$BRANCH"']],
];

for (const [rule, expected, commands] of followUps) {
  for (const command of commands) {
    test(`${rule}, ${expected}: ${command}`, () => assert.equal(codeOf(command), expected));
  }
}

test('a process substitution is one word of its command, and is checked on its own', () => {
  const { commands, nested } = parseShell('diff -u <(git log) >(git status) x');
  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.length, 5);
  assert.deepEqual(
    commands[0]?.map((word) => word.dynamic),
    [false, false, true, true, false],
  );
  assert.deepEqual(nested, ['git log', 'git status']);
});

test('unfinished find, gh and git config commands never throw', () => {
  for (const input of [
    'find -H',
    'find -exec',
    'find . -exec',
    'find . -exec \\;',
    'find . -exec sh -c',
    'find . -exec sh -c \\;',
    'find . -exec git \\;',
    'find . -name',
    'find . -delete -name',
    'find /etc -exec rm',
    'gh api -X',
    'gh api --method',
    'gh api --method=',
    'gh api -f',
    'gh api graphql',
    'gh api -X PUT',
    'gh api -X PUT https://',
    'gh api -X PUT "repos/%/%/pulls/%/merge"',
    'git config',
    'git config -f',
    'git config --remove-section',
    'git config rename-section',
  ])
    assert.doesNotThrow(() => checkCommand(input, context), input);
});

for (const [name, command] of [
  ['find with many paths', `find ${'src '.repeat(20_000)}-delete`],
  ['find with many commands', `find src ${'-exec rm {} \\; '.repeat(20_000)}`],
  ['find with many unfinished commands', `find src ${'-exec '.repeat(20_000)}`],
  ['find with many tests', `find . ${'-name x -o '.repeat(20_000)}-delete`],
  ['gh with a path of slashes', `gh api -X PUT ${'/'.repeat(100_000)}x`],
  ['gh with a long repeated path', `gh api -X PUT ${'repos/o/r/pulls/3/merge/'.repeat(10_000)}x`],
  ['gh with many options', `gh api ${'-X PUT -f a=b '.repeat(20_000)}user`],
  ['gh with a long query', `gh api graphql -f query='${'merge '.repeat(40_000)}'`],
  ['git config with many options', `git config ${'--global -f x '.repeat(20_000)}user.name`],
] as const) {
  test(`checking a long command stays fast: ${name}`, () => {
    const started = performance.now();
    checkCommand(command, context);
    assert.ok(performance.now() - started < 2_000);
  });
}
