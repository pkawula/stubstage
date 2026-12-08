import { createHarSession, type HarIn, type HarOut } from '../../shared/har-session';

// The HAR reader runs here, off the panel's main thread (#23). Messages: see shared/har-session.ts.
const scope = self as unknown as { postMessage(m: HarOut): void; onmessage: ((e: MessageEvent<HarIn>) => void) | null };
const session = createHarSession((m) => scope.postMessage(m));
// One message at a time, in order: a preview never runs before the read it needs. `handle` posts `failed` when a message
// throws and never rejects; the `catch` keeps the queue going even so.
let queue = Promise.resolve();
scope.onmessage = (e) => {
  queue = queue.then(() => session.handle(e.data)).catch(() => undefined);
};
