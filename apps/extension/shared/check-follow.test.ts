import { describe, expect, it } from 'vitest';
import type { MockCheck, Problem } from '@stubstage/core/check';
import type { MockDef } from '@stubstage/core/format';
import { followCheck } from './check-follow';
import { addCue, copyCue, deleteCue, moveCue, retypeCue, setIn, withBody, type J } from './editor';
import { canonStreams } from './stream-editor';

const res = (n: unknown, status = 200): J => ({ type: 'response', status, json: { n } });
const mockOf = (...cues: J[]): J => ({ id: 'm', sequence: { pick: 'order', cues } });
const bad = (cue: number, field = 'n', rule: Problem['rule'] = 'type'): Problem => ({ cue, field, rule, message: field });
type Box = { mode: string; mock: MockDef; result: MockCheck };
const boxOf = (mock: J, ...problems: Problem[]): Box => ({ mode: 'open', mock: mock as unknown as MockDef, result: { mockId: 'm', state: 'checked', problems, notChecked: [] } });
const at = (box: Box | undefined) => box?.result.problems.map((p) => `${p.cue}:${p.field}`);
const statuses = (box: Box | undefined) => box?.mock.sequence?.cues.map((c) => (c as unknown as J).status);
const parsed = (m: J) => JSON.parse(JSON.stringify(m)) as J;
const follow = (before: J, after: J, ...problems: Problem[]) => followCheck(boxOf(before, ...problems), before, after);
const set = (m: J, path: (string | number)[], v: unknown) => setIn(m, ['sequence', 'cues', ...path], v) as J;

const A = res('a');
const B = res('b', 500);
const AB = mockOf(A, B);

describe('#248 AC-1: a move', () => {
  it('takes the problem and the checked status along', () => {
    const box = follow(AB, moveCue(AB, 0, 1), bad(0));
    expect(at(box)).toEqual(['1:n']);
    expect(statuses(box)).toEqual([500, 200]);
    expect(at(follow(AB, moveCue(AB, 1, -1), bad(0)))).toEqual(['1:n']);
  });
});

describe('#248 AC-2 and AC-3: add, copy, delete of another cue', () => {
  const m = mockOf(res(0), A);
  it('keeps the problem on its cue', () => {
    expect(at(follow(m, copyCue(m, 0), bad(1)))).toEqual(['2:n']);
    expect(at(follow(m, deleteCue(m, 0), bad(1)))).toEqual(['0:n']);
    expect(at(follow(m, addCue(m), bad(1)))).toEqual(['1:n']);
  });
  it('a copied cue leaves the problem with the original, stream cues too', () => {
    expect(at(follow(AB, copyCue(AB, 0), bad(0)))).toEqual(['0:n']);
    const stream = (text: string): J => ({ type: 'stream', kind: 'fetch', steps: [{ do: 'send', text }], end: 'close' });
    const s = canonStreams(mockOf(stream('a'), stream('b')));
    expect(at(follow(s, canonStreams(copyCue(s, 0)), bad(0)))).toEqual(['0:n']);
    expect(at(follow(s, canonStreams(moveCue(s, 0, 1)), bad(0)))).toEqual(['1:n']);
  });
});

describe('#248 AC-4: delete and remove all', () => {
  it('drops the problems of the deleted cue and closes the box with the last one', () => {
    expect(at(follow(AB, deleteCue(AB, 0), bad(0), bad(1)))).toEqual(['0:n']);
    expect(follow(AB, deleteCue(AB, 0), bad(0))).toBeUndefined();
    expect(follow(AB, { id: 'm' }, bad(0), bad(1))).toBeUndefined();
  });
  it('a box with nothing listed stays', () => {
    expect(follow(AB, deleteCue(AB, 0))).toBeDefined();
  });
});

describe('#248 AC-5: equal cues', () => {
  const m = mockOf(res(1), res(1), res(1));
  const all = [bad(0), bad(1), bad(2)];
  it('each keeps its own over a move and a delete', () => {
    expect(at(follow(m, moveCue(m, 0, 1), bad(0)))).toEqual(['1:n']);
    expect(at(follow(m, deleteCue(m, 1), ...all))).toEqual(['0:n', '1:n']);
    expect(at(follow(m, parsed(deleteCue(m, 1)), ...all))).toEqual(['0:n', '1:n']);
  });
  it('equal cues with different problems, one deleted in JSON: none is guessed', () => {
    const two = mockOf(res(1), res(1), res(2));
    expect(at(follow(two, parsed(deleteCue(two, 0)), bad(0), bad(2)))).toEqual(['1:n']);
  });
});

describe('#248 AC-7: type and body kind', () => {
  it('another cue type drops the problems of that cue', () => {
    expect(at(follow(AB, set(AB, [0], retypeCue(A, 'real')), bad(0), bad(1)))).toEqual(['1:n']);
  });
  it('another body kind drops the body problems, the status one stays', () => {
    const after = set(AB, [0], withBody(A, 'text'));
    const box = follow(AB, after, bad(0), bad(0, 'status', 'status'), bad(0, 'status', 'enum'));
    expect(box?.result.problems.map((p) => p.rule)).toEqual(['status']);
  });
  it('the not-checked lines follow the cue, or go with its body', () => {
    const box = boxOf(AB, bad(1));
    box.result.notChecked = [{ cue: 0, field: 'n', rule: 'pattern' }];
    expect(followCheck(box, AB, moveCue(AB, 0, 1))?.result.notChecked).toEqual([{ cue: 1, field: 'n', rule: 'pattern' }]);
    expect(followCheck(box, AB, set(AB, [0], withBody(A, 'none')))?.result.notChecked).toEqual([]);
  });
  it('a cue that is no longer an object takes its problem with it', () => {
    for (const gone of [null, 1, 'x', []]) {
      const after = mockOf(gone as unknown as J, B);
      expect(at(follow(AB, after, bad(0), bad(1)))).toEqual(['1:n']);
      expect(follow(AB, after, bad(0))).toBeUndefined();
    }
  });
});

describe('#248 AC-8: edits in place', () => {
  it('keeps the problem and the checked status', () => {
    const box = follow(AB, set(AB, [0, 'status'], 201), bad(0));
    expect(at(box)).toEqual(['0:n']);
    expect(statuses(box)).toEqual([200, 500]);
    expect(at(follow(AB, set(AB, [0, 'json'], { n: 'z' }), bad(0)))).toEqual(['0:n']);
  });
});

describe('#248 AC-10 and AC-11: a JSON edit', () => {
  const C = res('c');
  const m = mockOf(A, B, C);
  const all = [bad(0), bad(1), bad(2)];
  it('unchanged cues are followed, deleted ones go', () => {
    expect(at(follow(m, parsed(mockOf(C, A)), ...all))).toEqual(['1:n', '0:n']);
    expect(at(follow(m, parsed(mockOf(res('new'), A, B, C)), ...all))).toEqual(['1:n', '2:n', '3:n']);
  });
  it('one cue edited in place keeps its problem, also when it becomes equal to another and then differs', () => {
    const same = parsed(mockOf(A, A, C));
    expect(at(follow(m, same, ...all))).toEqual(['0:n', '1:n', '2:n']);
    const box = follow(m, same, ...all)!;
    expect(at(followCheck(box, same, parsed(mockOf(A, res('x'), C))))).toEqual(['0:n', '1:n', '2:n']);
  });
  it('moved and edited at once: that problem goes', () => {
    expect(at(follow(m, parsed(mockOf(B, res('edited'), C)), ...all))).toEqual(['0:n', '2:n']);
    expect(follow(AB, parsed(mockOf(res('x'), res('y'))), bad(0), bad(1))).toBeUndefined();
  });
});
