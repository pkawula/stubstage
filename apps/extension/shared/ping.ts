/** The lab's ping (gh-68): one exact message, one constant answer. Anything else gets no answer. */
const MAX = 4096;

/** `{ version }` for exactly `{ type: 'ping' }` (plain object, own key only); else `undefined` (stay silent). */
export function pingReply(message: unknown, version: string): { version: string } | undefined {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) return;
  const proto = Object.getPrototypeOf(message);
  if (proto !== Object.prototype && proto !== null) return;
  const keys = Reflect.ownKeys(message);
  if (keys.length !== 1 || keys[0] !== 'type') return;
  if (Object.getOwnPropertyDescriptor(message, 'type')?.value !== 'ping') return;
  try {
    if (JSON.stringify(message).length > MAX) return;
  } catch {
    return;
  }
  return { version };
}
