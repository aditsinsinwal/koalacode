/**
 * KC-111. How a check or a handler refuses a request: it throws, which also undoes the transaction.
 *
 * Reads and writes: nothing.
 */
import type { ErrorParams, Failure, InputProblem, Result } from '@koalacode/core';

export class Refusal extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure.code);
    this.failure = failure;
  }
}

export function refuse({ code, params }: Failure): never {
  throw new Refusal({ code, params } as Failure);
}

export const refuseInput = (field: string | null, problem: InputProblem): never =>
  refuse({ code: 'invalidInput', params: { field, problem } });

export const refuseToken = (reason: ErrorParams['tokenInvalid']['reason']): never =>
  refuse({ code: 'tokenInvalid', params: { reason } });

/** The value of one of core's results, or its refusal. */
export function need<T>(result: Result<T>): T {
  return result.ok ? result.value : refuse(result);
}
