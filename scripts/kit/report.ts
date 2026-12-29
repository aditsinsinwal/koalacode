/**
 * KC-001. Text for verification records and pull request bodies.
 *
 * Purity: pure. Reads: only its arguments.
 */
import type { CheckResult } from './checks.ts';

const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ');

/** Pads every column to one width, as the formatter does. Widths are right for ASCII only. */
export function checkTable(results: readonly CheckResult[]): string {
  const header = ['Check', 'Result', 'Command', 'Reason'];
  const rows = results.map((r) => [r.id, r.status, `\`${cell(r.command)}\``, cell(r.reason)]);
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)),
  );
  const line = (cells: readonly string[]) =>
    `| ${widths.map((width, column) => (cells[column] ?? '').padEnd(width)).join(' | ')} |`;
  return [header, widths.map((width) => '-'.repeat(width)), ...rows].map(line).join('\n');
}

export interface RecordInput {
  task: string;
  sha: string;
  date: string;
  platform: string;
  verifier: string | undefined;
  /** When an earlier run produced `results`. Undefined when the checks ran for this record. */
  checksRunAt: string | undefined;
  results: readonly CheckResult[];
  evidence: string | undefined;
  findings: string | undefined;
}

/** Anything the verifier did not supply is reported as not_run, never as a pass. */
export function renderRecord(input: RecordInput): string {
  return `# Verification record: ${input.task}

- **Head SHA:** \`${input.sha}\`
- **Date:** ${input.date}
- **Platform:** ${input.platform}
- **Verifier:** ${input.verifier ?? 'unknown (pass `--verifier`)'}
- **Checks run:** ${input.checksRunAt === undefined ? 'for this record' : `${input.checksRunAt}, by an earlier full \`scripts/kc verify\` of this commit`}

## Checks

${checkTable(input.results)}

## Gate-failure evidence

${input.evidence?.trim() || 'not_run: no evidence was supplied (`--evidence <file>`).'}

## Findings

${input.findings?.trim() || 'not_run: no review findings were supplied (`--findings <file>`).'}
`;
}

export interface HandoffInput {
  task: string | undefined;
  sha: string;
  commits: readonly string[];
  files: readonly string[];
  /** Results for exactly this commit on a clean tree, or undefined. */
  results: readonly CheckResult[] | undefined;
  checkIds: readonly string[];
}

export function renderHandoff(input: HandoffInput): string {
  const results =
    input.results ??
    input.checkIds.map((id) => ({
      id,
      status: 'not_run' as const,
      command: `scripts/kc verify --only ${id}`,
      reason: 'no `scripts/kc verify` result for this commit on a clean tree',
    }));
  return `## Task

${input.task ?? 'unknown: the branch name has no KC-nnn'}

## What changed

${input.commits.map((c) => `- ${c}`).join('\n') || '- no commits yet'}

<details><summary>${input.files.length} files</summary>

${input.files.map((f) => `- \`${f}\``).join('\n')}

</details>

## Checks at \`${input.sha}\`

${checkTable(results)}

## Gate-failure evidence

TODO: for each gate this PR adds or changes, show the test failing against a broken build.

## What to verify

TODO

## Decisions and open questions

TODO
`;
}
