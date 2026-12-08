// A big generated HAR file for the responsiveness test (#23 AC-9): many calls to a few hundred paths, JSON bodies to scrub.
const item = (i: number) => ({ id: i, name: `item ${i}`, price: i * 3, tags: ['a', 'b', 'c'], owner: { id: i % 97, email: `user${i % 97}@shop.test`, token: `tok-${i}` } });

/** About `bytes` of HAR text (Chrome style). */
export function bigHar(bytes: number): string {
  const parts: string[] = ['{"log":{"version":"1.2","creator":{"name":"WebInspector","version":"537.36"},"entries":['];
  let size = parts[0]!.length;
  for (let i = 0; size < bytes; i++) {
    const body = JSON.stringify({ page: i, items: Array.from({ length: 12 }, (_, k) => item(i * 12 + k)) });
    const entry = JSON.stringify({
      startedDateTime: new Date(Date.UTC(2026, 11, 1, 10, 0, 0, i)).toISOString(),
      request: { method: 'GET', url: `https://shop.test/api/list/${i % 300}?page=${i}`, httpVersion: 'http/2.0', headers: [{ name: 'cookie', value: 'sid=big-secret' }], cookies: [], queryString: [], headersSize: -1, bodySize: 0 },
      response: { status: 200, statusText: 'OK', httpVersion: 'http/2.0', headers: [{ name: 'content-type', value: 'application/json' }], cookies: [], content: { size: body.length, mimeType: 'application/json', text: body }, redirectURL: '', headersSize: -1, bodySize: -1 },
      cache: {},
      timings: { send: 0, wait: 1, receive: 0 },
      time: 1,
    });
    parts.push(i === 0 ? entry : `,${entry}`);
    size += entry.length + 1;
  }
  parts.push(']}}');
  return parts.join('');
}
