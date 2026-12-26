/**
 * KC-123. Pure Node test reporter. Reads only test events. Never echo test output or paths.
 */
import type { TestEvent } from 'node:test/reporters';

export default async function* verdict(events: AsyncIterable<TestEvent>) {
  let failed = false;
  let ran = false;
  for await (const event of events) {
    if (event.type === 'test:pass' && !event.data.skip && !event.data.todo) ran = true;
    if (event.type === 'test:fail' && !event.data.todo) {
      const error = event.data.details.error as { failureType?: string };
      if (error.failureType === 'testCodeFailure') failed = true;
    }
  }
  yield failed ? 'failed' : ran ? 'passed' : 'empty';
}
