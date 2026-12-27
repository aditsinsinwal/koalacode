/**
 * KC-123. Pure Node test reporter. Reads only test events. Never echo test output or paths.
 */
import type { TestEvent } from 'node:test/reporters';

export default async function* verdict(events: AsyncIterable<TestEvent>) {
  let failed = false;
  let ran = false;
  let invalid = false;
  for await (const event of events) {
    // Node emits a synthetic file pass without a source location for an empty file.
    if (
      event.type === 'test:pass' &&
      event.data.file &&
      event.data.details.type !== 'suite' &&
      !event.data.skip &&
      !event.data.todo
    )
      ran = true;
    if (event.type === 'test:fail' && !event.data.todo) {
      const error = event.data.details.error as { failureType?: string; cause?: { code?: string } };
      if (error.failureType === 'subtestsFailed') continue;
      if (error.failureType !== 'testCodeFailure' || error.cause?.code !== 'ERR_ASSERTION') {
        invalid = true;
        continue;
      }
      failed = true;
    }
  }
  yield invalid ? 'error' : failed ? 'failed' : ran ? 'passed' : 'empty';
}
