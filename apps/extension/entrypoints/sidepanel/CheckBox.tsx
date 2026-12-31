import { useId, type Ref } from 'react';
import type { MockCheck, Problem } from '@stubstage/core/check';
import type { MockDef } from '@stubstage/core/format';
import { isMarked, type Mark } from '../../shared/api-check';
import { fieldParts } from '../../shared/field-words';
import { text } from '../../shared/text/text';

/** `open`: a saved mock was opened (no Cancel / Save anyway). `save`: Save was pressed with problems left (AC-13). */
export type CheckMode = 'open' | 'save';

interface Props {
  mode: CheckMode;
  /** The API file name. */
  name: string;
  /** The mock the result is for (the cue statuses of the marks). */
  mock: MockDef;
  result: MockCheck;
  marks: readonly Mark[];
  busy: boolean;
  onFix(p: Problem): void;
  onMark(p: Problem): void;
  onUndo(p: Problem): void;
  onCancel(): void;
  /** `anyway`: problems are left open ("Save anyway"); else this Save checks again (#248). */
  onSave(anyway: boolean): void;
  ref?: Ref<HTMLDivElement>;
  /** In the AI review's editor (#35): the API file is named above, and a required field kept on purpose says so in words. */
  ai?: boolean;
}

/** "status must be …": the sentence with its field in mono type, wherever the language puts it. `words` (a fixed text) goes after the field. */
function Title({ p, id, words: given }: { p: Problem; id: string; words?: string }) {
  const { before, after, bare } = fieldParts(p.field, given ?? p.message, given === undefined);
  return (
    <strong id={id} className="check-title">
      {p.status !== undefined && (
        <>
          <span className="sr-only">{text.check.inCue({ status: p.status })} </span>
          <span className="chip" aria-hidden="true">
            {p.status}
          </span>{' '}
        </>
      )}
      {before}{!bare && <span className="mono check-field">{p.field}</span>}{after}
    </strong>
  );
}

function Item({ p, marked, busy, ai, onFix, onMark, onUndo }: { p: Problem; marked: boolean; busy: boolean; ai?: boolean; onFix(): void; onMark(): void; onUndo(): void }) {
  const id = useId();
  // A required field left out on purpose (#35, design AiEdit).
  const left = ai && marked && p.rule === 'required';
  return (
    <li className={marked ? 'check-item kept' : 'check-item'}>
      <Title p={p} id={id} {...(left ? { words: text.ai.gen.reviewScreen.required } : {})} />
      {left ? <span>{text.ai.gen.reviewScreen.requiredNote}</span> : p.detail && <span>{p.detail}</span>}
      {marked ? (
        <span className="check-actions">
          <span className="chip">{text.check.keptOnPurpose}</span>
          <button data-once className="secondary" aria-describedby={id} disabled={busy} onClick={onUndo}>
            {text.check.undo}
          </button>
        </span>
      ) : (
        <span className="check-actions">
          {p.fix && (
            <button className="secondary" aria-describedby={id} disabled={busy} onClick={onFix}>
              {p.fix.label}
            </button>
          )}
          <button data-once className="secondary" aria-describedby={id} disabled={busy} onClick={onMark}>
            {text.check.keepOnPurpose}
          </button>
        </span>
      )}
    </li>
  );
}

/** The problems of one mock against the kept API file (AC-13, AC-14): field, words, fix, "Keep on purpose". */
export function CheckBox({ mode, name, mock, result, marks, busy, onFix, onMark, onUndo, onCancel, onSave, ref, ai }: Props) {
  const head = useId();
  const open = result.problems.filter((p) => !isMarked(marks, mock, p)).length;
  return (
    <div ref={ref} tabIndex={-1} role={mode === 'save' ? 'alert' : 'group'} aria-labelledby={head} className="check-box">
      <div className="check-head">
        {!ai && (
          <span id={head} className="chip">
            {text.check.checkedAgainst({ name })}
          </span>
        )}
        <span id={ai ? head : undefined} className={open > 0 ? 'chip bad' : 'chip ok'}>
          {text.check.problems({ n: open })}
        </span>
      </div>
      <ul className="plain check-list">
        {result.problems.map((p, i) => (
          <Item key={`${p.cue}|${p.field}|${p.rule}|${i}`} p={p} marked={isMarked(marks, mock, p)} busy={busy} {...(ai ? { ai } : {})} onFix={() => onFix(p)} onMark={() => onMark(p)} onUndo={() => onUndo(p)} />
        ))}
      </ul>
      {result.notChecked.length > 0 && (
        <div className="check-skipped">
          <strong>{text.ai.gen.reviewScreen.chipNotChecked}</strong>
          <ul className="plain">
            {result.notChecked.map((n, i) => (
              <li key={i}>
                <span className="mono">{n.field}</span> {text.check.notCheckedPattern}
              </li>
            ))}
          </ul>
        </div>
      )}
      {mode === 'save' && (
        <div className="row bar check-foot">
          <button className="secondary" disabled={busy} onClick={onCancel}>
            {text.common.cancel}
          </button>
          <button data-once disabled={busy} onClick={() => onSave(open > 0)}>
            {open > 0 ? text.check.saveAnyway : text.common.save}
          </button>
        </div>
      )}
    </div>
  );
}
