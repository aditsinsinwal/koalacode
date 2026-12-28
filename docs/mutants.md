# Proving a gate can fail

Run `scripts/kc mutants` from a checkout with dependencies installed. It runs
`npm test --silent` first. If that baseline fails, it names the tests that failed and stops. Then each
change gets a fresh temporary copy and just its named test file. The runner uses the same network
guard as the unit suite. CI runs this through `scripts/kc verify --only mutants`.
`scripts/kc verify --fast` leaves it out and reports it as `not_run`. So run the breaks for a gate
you add or touch yourself, with `--only`, before you push.

- `scripts/kc mutants --list` shows the catalogue without running tests.
- `scripts/kc mutants --only chain. --only 'viewer edit'` selects the union of case-sensitive
  substrings in ids or gates. Each pattern must match an active mutant.
- Add `--json` to either a list or a run for machine-readable output in catalogue order.

Only **killed** counts as proof. An assertion failed after the change. **Survived** means the tests
still passed. Add a test for the missing behavior. **Timeout** means the test exceeded 60
seconds. **Error** includes a stale or ambiguous search, a broken test process, a runtime
exception or no active tests.
All three fail the command. **Pending** names the task that will add a gate and is excluded
from the totals.

The temporary copy excludes links and `node_modules`. The packages in it can import each other by
name. Target tests that use built-ins, relative imports and our own packages. A test that needs an
installed dependency will require isolated dependency setup before it can serve as evidence.

## When a gate lands

1. Add a `change` in the `mutants.ts` of the package for each distinct way the gate could fail.
   Use a unique id, the brief §12 gate name where applicable, the source module, an exact
   string that occurs once, its literal replacement and a one-line description. The test
   module defaults to the source module. For a new package, add its own `mutants.ts`, which
   exports only lists. The runner finds it by itself.
2. Remove the corresponding pending entry in `scripts/kit/mutants.ts`. Keep other pending
   gates even if they share a task.
3. Run `scripts/kc mutants --only <id>`. If the break survives, add a regression test in
   the package. Run the full catalogue and include the results in the gate PR.
