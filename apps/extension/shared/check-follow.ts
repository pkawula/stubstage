import type { MockCheck } from '@stubstage/core/check';
import type { MockDef } from '@stubstage/core/format';
import { cuesOf, isRecord, type J } from './editor';
import { deepEqual } from './store';

// The problems of the API check box hold cue numbers. When the cues change under it, each one follows its cue, or goes (#248).

/** Where each old cue is now. No entry: it is gone, or which one it is cannot be said. */
function movedTo(old: readonly J[], now: readonly J[], listed: (i: number) => string): Map<number, number> {
  const to = new Map<number, number>();
  // One cue at most differs and no other one moved: an edit where it is.
  const inPlace = old.length === now.length && old.filter((c, i) => !deepEqual(c, now[i])).length <= 1 && old.every((c, i) => [-1, i].includes(now.indexOf(c)));
  if (inPlace) return new Map(old.map((_, i) => [i, i]));
  // Moving, copying and deleting in the form keep the cue objects.
  old.forEach((c, i) => {
    const k = now.indexOf(c);
    if (k >= 0) to.set(i, k);
  });
  // The others (JSON text, stream cues) are known by their content.
  const used = new Set(to.values());
  const done = new Set(to.keys());
  old.forEach((c, i) => {
    if (done.has(i)) return;
    const from = old.flatMap((x, n) => (!done.has(n) && deepEqual(x, c) ? [n] : []));
    const free = now.flatMap((x, n) => (!used.has(n) && deepEqual(x, c) ? [n] : []));
    for (const n of from) done.add(n);
    // Equal cues with different lists, and not as many as before: any choice would be a guess.
    if (from.length !== free.length && new Set(from.map(listed)).size > 1) return;
    // Those at their old number stay, the rest in order.
    const left = new Set(free);
    for (const n of from) if (left.delete(n)) to.set(n, n);
    const rest = [...left];
    for (const n of from) if (!to.has(n) && rest.length > 0) to.set(n, rest.shift()!);
  });
  return to;
}

/**
 * The box after the draft changed from `before` to `after`. `box.mock` keeps each cue as it was checked (its status makes the
 * mark), at its number now. Undefined: the change took the last listed problem, so the box closes.
 */
export function followCheck<T extends { mock: MockDef; result: MockCheck }>(box: T, before: J, after: J): T | undefined {
  const old = cuesOf(before);
  const now = cuesOf(after);
  const { problems, notChecked } = box.result;
  const listed = (i: number) => JSON.stringify([problems, notChecked].map((list) => list.filter((p) => p.cue === i).map((p) => ({ ...p, cue: 0 }))));
  const to = movedTo(old, now, listed);
  const follow = <P extends { cue: number; rule: string }>(list: readonly P[]): P[] =>
    list.flatMap((p) => {
      const k = to.get(p.cue);
      if (k === undefined) return [];
      const was = old[p.cue]!;
      const is = now[k]!;
      // Another type of cue, or no JSON body any more: what was said about it is over ("status" is not about the body).
      // In the JSON view a cue can be anything, also `null`.
      if (!isRecord(is) || was.type !== is.type || (p.rule !== 'status' && was.json !== undefined && is.json === undefined)) return [];
      return [{ ...p, cue: k }];
    });
  const result = { ...box.result, problems: follow(problems), notChecked: follow(notChecked) };
  if (problems.length > 0 && result.problems.length === 0) return undefined;
  const checked = cuesOf(box.mock as unknown as J);
  const cues = [...now];
  for (const [i, k] of to) cues[k] = checked[i]!;
  const mock = { ...box.mock, sequence: { ...box.mock.sequence, cues } } as unknown as MockDef;
  return { ...box, mock, result };
}
