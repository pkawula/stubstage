// A check problem is a sentence with its field inside (`check.rule.*` take `{path}`), so a language puts the field where its word order needs it.
// The panel shows the field in mono type: these helpers find it in the sentence. Texts kept before the field moved into the sentence
// (a stored AI pack) are the words alone: the field is put in front, as it was shown then.

const before = /[A-Za-z0-9_$.\]]/;
const after = /[A-Za-z0-9_$[]/;

/** Where `field` stands in `message` as a whole path (not inside a longer word or path), or -1. */
export function fieldAt(message: string, field: string): number {
  if (field === '') return -1;
  for (let at = message.indexOf(field); at !== -1; at = message.indexOf(field, at + 1)) {
    const prev = message[at - 1];
    const rest = message.slice(at + field.length);
    const next = rest[0];
    if (prev !== undefined && before.test(prev)) continue;
    if (next !== undefined && (after.test(next) || (next === '.' && /^\.[A-Za-z_$]/.test(rest)))) continue;
    return at;
  }
  return -1;
}

/**
 * The words around the field: `{ before, after }`, so the page writes `before`, the field in mono type, `after`.
 * `whole`: the message is a sentence with the field inside (a rule of the API file): it is split there. Otherwise the message is the words that
 * follow the field (a scenario shape, a text kept earlier): the field goes first, and a leading copy of the field in the words is dropped.
 * `bare`: a `status` sentence that names the status in its own words ("Status 200 …", "el estado 200 …"): the page writes it without the field (#297).
 */
export function fieldParts(field: string, message: string, whole: boolean): { before: string; after: string; bare?: true } {
  if (whole) {
    const at = fieldAt(message, field);
    if (at !== -1) return { before: message.slice(0, at), after: message.slice(at + field.length) };
    if (field === 'status') return { before: message, after: '', bare: true };
  }
  const words = message.startsWith(`${field} `) ? message.slice(field.length + 1) : message;
  return { before: '', after: words === '' ? '' : ` ${words}` };
}
