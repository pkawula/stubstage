import { MAX_RECORD_BODY } from './record';

// The GraphQL operation name of a request (#227): one rule for a HAR file, a recording and the page script.

export const MAX_OPERATION_NAME = 200;
export const JWT_PATTERN = 'eyJ[A-Za-z0-9_-]{2,}\\.[A-Za-z0-9_-]{2,}\\.[A-Za-z0-9_-]*';
const JWT = new RegExp(JWT_PATTERN);

/** `name` when it can name the operation of a `method` request: text, not blank, at most 200 characters, no JWT. */
export const operationName = (method: string, name: unknown): string | undefined =>
  !/^(GET|HEAD)$/i.test(method) && typeof name === 'string' && name.length <= MAX_OPERATION_NAME && name.trim() !== '' && !JWT.test(name) ? name : undefined;

/** The top-level `operationName` of a body of at most 1 MB that is a JSON object. */
export function bodyOperationName(method: string, body: unknown): string | undefined {
  if (typeof body !== 'string' || body.length > MAX_RECORD_BODY || (body.length * 3 > MAX_RECORD_BODY && new TextEncoder().encode(body).length > MAX_RECORD_BODY)) return undefined;
  try {
    const data = JSON.parse(body) as Record<string, unknown> | null;
    if (typeof data === 'object' && data !== null && !Array.isArray(data) && Object.hasOwn(data, 'operationName')) return operationName(method, data.operationName);
  } catch {
    // not JSON
  }
  return undefined;
}
