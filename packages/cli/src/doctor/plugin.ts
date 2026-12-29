/**
 * KC-291. Whether Claude Code loads the koalacode plugin, and from this checkout (D-210).
 *
 * Purity: I/O. Runs `claude --version` and `claude plugin list --json`, with a list of arguments
 * and no shell. Neither starts a model turn or changes anything.
 * Reads: their output, this checkout's plugin files and, when Claude Code reports that it loads a
 * copy of the plugin, that copy's plugin files, to compare them. Never Claude Code's settings or
 * sign-in.
 */
import type { Context } from '../cli.ts';
import {
  checkVersion,
  describeState,
  findCheckout,
  findClaude,
  listPlugins,
  MIN_TEXT,
  namesakes,
  PLUGIN,
  PLUGINS_ARGS,
  pluginState,
  shown,
} from '../connect.ts';
import type { Check } from '../doctor.ts';
import { EXIT, printable } from '../errors.ts';

const STEP = 'claude-code plugin';

export function checkPlugin(context: Context, checkoutRoot?: string): Check[] {
  const claude = findClaude(context.env);
  if (!claude) {
    return [
      {
        step: STEP,
        result: 'not_applicable',
        message: 'Claude Code was not found, so its plugin was not checked.',
      },
    ];
  }
  const checkout = findCheckout(checkoutRoot);
  if (!checkout) {
    return [
      {
        step: STEP,
        result: 'failed',
        message: "This koalacode checkout's Claude Code plugin is missing or incomplete.",
        next: 'Run `git status` and `npm ci` in the koalacode checkout.',
        exit: EXIT.notSetUp,
      },
    ];
  }
  const version = checkVersion(claude);
  if (!version.ok) {
    if (version.why === 'old') {
      return [
        {
          step: STEP,
          result: 'failed',
          message: `Claude Code ${version.version} is too old for koalacode, which needs ${MIN_TEXT} or later.`,
          next: 'Update Claude Code.',
          exit: EXIT.notSetUp,
        },
      ];
    }
    return [
      {
        step: STEP,
        result: 'not_run',
        message:
          'The Claude Code plugin was not checked, because `claude --version` gave no version.',
        next: 'Check that `claude --version` works in this terminal.',
      },
    ];
  }
  const entries = listPlugins(claude);
  if (!entries) {
    return [
      {
        step: STEP,
        result: 'not_run',
        message: `The Claude Code plugin was not checked, because \`${shown(PLUGINS_ARGS)}\` failed.`,
        next: 'Run that command yourself to see why.',
      },
    ];
  }
  const state = pluginState(entries, checkout);
  const { connected, message, next } = describeState(state, checkout);
  const checks: Check[] = [
    connected
      ? { step: STEP, result: 'passed', value: version.version, message }
      : {
          step: STEP,
          result: 'failed',
          message,
          ...(next ? { next } : {}),
          exit: EXIT.notSetUp,
        },
  ];
  const others = namesakes(entries);
  if (others.length > 0) {
    checks.push({
      step: `${STEP} name`,
      result: 'failed',
      message: `Another plugin named ${PLUGIN} is also on: ${others.map(printable).join(', ')}. Only one of them runs its hooks.`,
      next: 'Run `claude plugin disable <id>` for the one you do not use.',
      exit: EXIT.notSetUp,
    });
  }
  return checks;
}
