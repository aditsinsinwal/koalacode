/**
 * KC-211. KC-240. Questions that a flag can also answer (brief §7).
 *
 * Purity: I/O through the `ask` function it is given.
 * Reads: only the flags and the answer typed.
 */
import { type CliError, usageError } from './errors.ts';

/** Asks at a terminal. Resolves to `null` when input ends. With `hidden`, the answer is not shown. */
export type Ask = (question: string, hidden?: boolean) => Promise<string | null>;

export type Answer<T> = { ok: true; value: T } | { ok: false; error: CliError };

export interface Prompt {
  answer: (flag: string, question: string, suggestion?: string) => Promise<Answer<string>>;
  /** Yes or no. The flag means yes. */
  confirm: (flag: string, question: string) => Promise<Answer<boolean>>;
  /** A secret typed without being shown. `null` when there is no terminal or input ends. */
  secret: (question: string) => Promise<string | null>;
  /** True when someone is at a terminal to answer, or to use an editor (KC-240). */
  interactive: boolean;
}

/** With `ask` set to `null` nothing is ever asked, so a script cannot hang. */
export function createPrompt(flags: Record<string, unknown>, ask: Ask | null): Prompt {
  const missing = (flag: string) => ({
    ok: false as const,
    error: usageError(
      `This needs an answer, and none was given. Pass \`--${flag}\`.`,
      `Add \`--${flag}\` to the command. \`koala help\` explains each flag.`,
    ),
  });
  const typed = async (flag: string, question: string): Promise<Answer<string>> => {
    const value = ask ? await ask(question) : null;
    return value === null ? missing(flag) : { ok: true, value };
  };
  return {
    interactive: ask !== null,
    secret: async (question) => (ask ? ask(question, true) : null),
    answer: async (flag, question, suggestion) => {
      const value = flags[flag];
      if (typeof value === 'string') return { ok: true, value };
      if (suggestion === undefined) return typed(flag, `${question} `);
      if (!ask) return { ok: true, value: suggestion };
      const reply = await typed(flag, `${question} [${suggestion}] `);
      return reply.ok && reply.value === '' ? { ok: true, value: suggestion } : reply;
    },
    confirm: async (flag, question) => {
      if (flags[flag] === true) return { ok: true, value: true };
      const reply = await typed(flag, `${question} [y/N] `);
      return reply.ok ? { ok: true, value: /^\s*y(es)?\s*$/i.test(reply.value) } : reply;
    },
  };
}
