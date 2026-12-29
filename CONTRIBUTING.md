# Contributing

Thanks for helping. The product brief is [docs/brief.md](docs/brief.md), and the working rules for
people and agents are in [AGENTS.md](AGENTS.md).

## Set up

You need Node 22 LTS (22.18 or later) and git.

```sh
npm ci
scripts/kc install-hooks
scripts/kc doctor
```

`install-hooks` turns on a git hook that blocks pushes to `main` and force pushes from your clone.

## Make a change

1. Open or pick an issue first, so the work has a task id.
2. Branch from `main`.
3. Write the failing test, then the change.
4. Run `scripts/kc verify --fast`. It runs what CI runs except `mutants` and `latency`, and prints
   only what failed. `scripts/kc verify` runs everything. `npm run format` fixes formatting.
5. Open a draft pull request against `main`. `scripts/kc handoff` drafts the description.

Report each check as `passed`, `failed`, `not_run` or `not_applicable`. Never report something that
didn't run as passed.

## Things a change may not do

- Import a model SDK, contact a model or auth host, or run `claude` or `codex`.
- Read, store or log anyone's Claude or ChatGPT credentials.
- Use real people, projects or tokens in tests and examples.

CI checks the first two. [Brief §2](docs/brief.md) explains why.

## Conduct and security

Everyone follows the [Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities as described in
[SECURITY.md](SECURITY.md).
