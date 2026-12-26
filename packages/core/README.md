# @koalacode/core

Pure logic shared by every other package: roles, leases, approvals, the event log, the brief.

So far it holds the public types of the [v1 contract](../../docs/api-v1.md) and the wording of every
error. The logic comes next.

```ts
import { describeFailure } from '@koalacode/core';

const { message, next } = describeFailure({
  code: 'rateLimited',
  params: { retryAfterSeconds: 5 },
});
```

**Owned by the Room lane.** The other lane does not edit files here. To ask for a change, open an
issue labelled `lane:room`.
