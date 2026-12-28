/**
 * KC-111. How a check or a handler refuses a request: it throws, which also undoes the transaction.
 *
 * Reads and writes: nothing.
 */
import {
  describeFailure,
  type ErrorBody,
  type ErrorParams,
  type Failure,
  type InputProblem,
  type Result,
} from '@koalacode/core';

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

export const refuseItem = (): never => refuse({ code: 'notFound', params: { what: 'item' } });

export const refuseToken = (reason: ErrorParams['tokenInvalid']['reason']): never =>
  refuse({ code: 'tokenInvalid', params: { reason } });

/** What the client gets to see of a failure. */
export function errorBody({ code, params }: Failure): ErrorBody {
  const failure = { code, params } as Failure;
  return { ...failure, ...describeFailure(failure) };
}

/** The value of one of core's results, or its refusal. */
export function need<T>(result: Result<T>): T {
  return result.ok ? result.value : refuse(result);
}
