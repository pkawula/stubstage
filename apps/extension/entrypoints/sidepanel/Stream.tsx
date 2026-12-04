import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getIn, isRecord, setIn, type J, type Path } from '../../shared/editor';
import { applyPaste } from '../../shared/paste';
import {
  atTimes, ENDS, FORMATS, KINDS, MATCH_MODES, matchModeOf, newStep, sendHasFraming, stepsOf, stepTypes, switchKind, totalMs, withMatchMode, withSendData,
  type MatchMode, type StepType, type StreamKind,
} from '../../shared/stream-editor';
import { Area, Headers, idOf, key, Num, Pick, Text, useErr, useForm } from './fields';
import { PasteDialog } from './Paste';

// The stream cue in the form: the head (kind and what depends on it) and the timeline with its ending.

const sr = (text: string, n: number): ReactNode => (
  <>
    {text}
    <span className="sr"> (step {n})</span>
  </>
);
const steps = (n: number) => `${n} ${n === 1 ? 'step' : 'steps'}`;

/** Kind, and the fields of that kind: fetch has format, status and headers; WebSocket "Real server too". */
export function StreamHead({ path, cue, i }: { path: Path; cue: J; i: number }) {
  const { reshape, set } = useForm();
  const kind = (cue.kind as StreamKind) ?? 'fetch';
  const e = useErr([...path, 'kind']);
  return (
    <>
      <fieldset className="kinds" aria-describedby={`${e.id}-hint`}>
        <legend>Stream kind</legend>
        <div className="row tight">
          {KINDS.map(([k, label]) => (
            <label key={k} className={`kind${kind === k ? ' on' : ''}`}>
              <input type="radio" name={`kind-${i}`} checked={kind === k} onChange={() => reshape(path, switchKind(cue, k))} />
              {label}
            </label>
          ))}
        </div>
        <span id={`${e.id}-hint`} className="muted hint">
          Fetch: a reply that arrives in parts, like chat tokens. EventSource: live events. WebSocket: messages both ways.
        </span>
        {e.note}
      </fieldset>
      {kind === 'fetch' && (
        <>
          <Pick path={[...path, 'format']} label="Format" value={typeof cue.format === 'string' ? cue.format : ''} options={FORMATS} onChange={(v) => set([...path, 'format'], v)} />
          <Num path={[...path, 'status']} label="Status" optional />
          <Headers path={[...path, 'headers']} label="Headers" />
        </>
      )}
      {kind === 'websocket' && (
        <label className="check box">
          <input type="checkbox" checked={cue.real === true} onChange={(ev) => set([...path, 'real'], ev.target.checked ? true : undefined)} />
          <span className="stack tight">
            <strong>Real server too</strong>
            <span>Connect to the real server as well. These steps add messages on top of its own.</span>
          </span>
        </label>
      )}
    </>
  );
}

const ICONS = { up: 'M10 15V5M5 10l5-5 5 5', down: 'M10 5v10M5 10l5 5 5-5', copy: 'M7 7h9v9H7zM4 13V4h9', del: 'M4 6h12M8 6V4h4v2M6 6l1 10h6l1-10' } as const;
function IconButton({ act, label, disabled, onClick }: { act: keyof typeof ICONS; label: string; disabled?: boolean; onClick(): void }) {
  return (
    <button type="button" className="secondary icon" data-act={act} aria-label={label} disabled={disabled} onClick={onClick}>
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d={ICONS[act]} />
      </svg>
    </button>
  );
}

function Reply({ path, n }: { path: Path; n: number }) {
  const { mock, reshape } = useForm();
  const reply = getIn(mock, path);
  const [as, setAs] = useState<'text' | 'base64'>(isRecord(reply) && reply.base64 !== undefined ? 'base64' : 'text');
  const value = isRecord(reply) && typeof reply[as] === 'string' ? (reply[as] as string) : '';
  const e = useErr(path);
  return (
    <div className="row pair">
      <div className="field narrow">
        <label htmlFor={`${e.id}-as`}>{sr('Reply as', n)}</label>
        <select
          id={`${e.id}-as`}
          value={as}
          onChange={(ev) => {
            const next = ev.target.value as 'text' | 'base64';
            setAs(next);
            if (value !== '') reshape(path, { [next]: value });
          }}
        >
          <option value="text">Text</option>
          <option value="base64">Base64</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor={`${e.id}-v`}>{sr('Reply (optional)', n)}</label>
        <input id={`${e.id}-v`} type="text" {...(e.messages.length ? { 'aria-invalid': true, 'aria-describedby': `${e.id}-err` } : {})} value={value} onChange={(ev) => reshape(path, ev.target.value === '' ? undefined : { [as]: ev.target.value })} />
        {e.note}
      </div>
    </div>
  );
}

function Receive({ path, n }: { path: Path; n: number }) {
  const { mock, set, reshape } = useForm();
  const match = getIn(mock, [...path, 'match']);
  const record = isRecord(match) ? match : {};
  // With no pattern yet, the mode picked is only remembered here.
  const [picked, setPicked] = useState<MatchMode>('equals');
  const mode = MATCH_MODES.some(([m]) => record[m] !== undefined) ? matchModeOf(match) : picked;
  const value = typeof record[mode] === 'string' ? (record[mode] as string) : '';
  const others = Object.keys(record).filter((k) => k !== mode);
  const own = useErr([...path, 'match', mode]);
  const whole = useErr([...path, 'match']);
  const messages = [...own.messages, ...whole.messages];
  const fid = own.id;
  return (
    <>
      <Pick path={[...path, 'match-mode']} label={sr('Match when the message', n)} value={mode} options={MATCH_MODES} onChange={(m) => {
          setPicked(m as MatchMode);
          reshape([...path, 'match'], withMatchMode(match, m as MatchMode));
        }}
      />
      <div className="field">
        <label htmlFor={fid}>{sr('Pattern', n)}</label>
        <input
          id={fid}
          type="text"
          {...(messages.length ? { 'aria-invalid': true, 'aria-describedby': `${fid}-err` } : {})}
          value={value}
          onChange={(ev) => {
            setPicked(mode);
            set([...path, 'match', mode], ev.target.value === '' ? undefined : ev.target.value);
          }}
        />
        {messages.length > 0 && (
          <span className="err" id={`${fid}-err`}>
            {messages.join('. ')}
          </span>
        )}
        {others.length > 0 && <span className="muted hint">This step also has {others.join(' and ')}. Edit as JSON to change {others.length === 1 ? 'it' : 'them'}.</span>}
      </div>
      <Reply path={[...path, 'reply']} n={n} />
    </>
  );
}

function Send({ path, cue, step, n }: { path: Path; cue: J; step: J; n: number }) {
  const { reshape } = useForm();
  const as = step.base64 !== undefined && step.text === undefined ? 'base64' : 'text';
  return (
    <>
      <div className="row pair">
        <Pick path={[...path, 'as']} label={sr('Data as', n)} value={as} options={[['text', 'Text'], ['base64', 'Base64']]} onChange={(v) => reshape(path, withSendData(step, v as 'text' | 'base64'))} />
      </div>
      <Area path={[...path, as]} label={sr(as === 'text' ? 'Message' : 'Message (base64)', n)} rows={2} />
      {sendHasFraming(cue) && (
        <div className="row pair">
          <Text path={[...path, 'event']} label={sr('Event', n)} optional />
          <Text path={[...path, 'id']} label={sr('Id', n)} optional />
          <Num path={[...path, 'retry']} label={sr('Retry (ms)', n)} optional />
        </div>
      )}
    </>
  );
}

function Step({ cuePath, cue, i, count, at, focusAfter, rekey }: { cuePath: Path; cue: J; i: number; count: number; at: number; focusAfter(i: number, act: string): void; rekey(fn: (keys: number[]) => number[]): void }) {
  const { errors, update, reshape } = useForm();
  const path: Path = [...cuePath, 'steps', i];
  const step = stepsOf(cue)[i] ?? {};
  const type = typeof step.do === 'string' ? step.do : '';
  const n = i + 1;
  // The loader judges a step that does not fit the kind on the cue, not on the step: show it beside the row.
  const onCue = type === 'receive' || type === 'reconnect' ? errors.filter((x) => x.path === key(cuePath) && x.message.includes(type)).map((x) => x.message) : [];
  const e = useErr(path, onCue);
  const edit = (fn: (list: J[]) => J[], act: string, to: number, keys: (k: number[]) => number[]) => {
    rekey(keys);
    update((m) => setIn(m, [...cuePath, 'steps'], fn(stepsOf(getIn(m, cuePath) as J))) as J);
    focusAfter(to, act);
  };
  return (
    <li className={`step${e.messages.length ? ' bad' : ''}`} id={e.id} data-step={i}>
      <span className="when">
        <span className="num">{n}</span>
        <span className="at">
          at{' '}
          <br />
          {at} ms
        </span>
      </span>
      <div className="what">
        <div className="row tight head">
          <select aria-label={`Step ${n} type`} value={type} onChange={(ev) => reshape(path, newStep(ev.target.value as StepType))} data-act="type">
            {stepTypes((cue.kind as StreamKind) ?? 'fetch', type).map(([t, label]) => (
              <option key={t} value={t}>
                {label}
              </option>
            ))}
          </select>
          <IconButton act="up" label={`Move step ${n} up`} disabled={i === 0} onClick={() => edit((l) => swap(l, i, i - 1), 'up', i - 1, (k) => swap(k, i, i - 1))} />
          <IconButton act="down" label={`Move step ${n} down`} disabled={i === count - 1} onClick={() => edit((l) => swap(l, i, i + 1), 'down', i + 1, (k) => swap(k, i, i + 1))} />
          <IconButton act="copy" label={`Copy step ${n}`} onClick={() => edit((l) => [...l.slice(0, i + 1), structuredClone(l[i]!), ...l.slice(i + 1)], 'type', i + 1, (k) => [...k.slice(0, i + 1), nextKey++, ...k.slice(i + 1)])} />
          <IconButton act="del" label={`Delete step ${n}`} onClick={() => edit((l) => l.filter((_, k) => k !== i), 'type', Math.min(i, count - 2), (k) => k.filter((_, j) => j !== i))} />
        </div>
        {type === 'send' && <Send path={path} cue={cue} step={step} n={n} />}
        {type === 'wait' && <Num path={[...path, 'ms']} label={sr('Wait (ms)', n)} />}
        {type === 'receive' && <Receive path={path} n={n} />}
        {type === 'reconnect' && (
          <>
            <Num path={[...path, 'ms']} label={sr('Reconnect after (ms)', n)} optional />
            <span className="muted hint">Leave empty to use the retry time of the stream.</span>
          </>
        )}
        {type === 'close' &&
          (cue.kind === 'websocket' ? (
            <div className="row pair">
              <Num path={[...path, 'code']} label={sr('Code', n)} optional />
              <Text path={[...path, 'reason']} label={sr('Reason', n)} optional />
            </div>
          ) : (
            <span className="muted hint">Ends the stream cleanly.</span>
          ))}
        {type === 'error' && <span className="muted hint">Breaks the stream.</span>}
        {e.note}
      </div>
    </li>
  );
}
/** Row identity for React only (never saved): a row keeps its local state when it moves. */
let nextKey = 1;
function swap<T>(list: T[], a: number, b: number): T[] {
  const out = [...list];
  [out[a], out[b]] = [out[b]!, out[a]!];
  return out;
}

/** The timeline: one numbered row for each step with the time it plays, add, paste, and what happens after the last step. */
export function StreamBody({ path, cue }: { path: Path; cue: J }) {
  const { update, reshape, set } = useForm();
  const list = stepsOf(cue);
  const times = atTimes(list);
  // Keys follow the rows through move, copy and delete; any other change of the list (add, paste, JSON) starts them anew.
  const [kept, setKept] = useState<number[]>([]);
  let keys = kept;
  if (kept.length !== list.length) {
    keys = list.map(() => nextKey++);
    setKept(keys);
  }
  const rekey = (fn: (k: number[]) => number[]) => setKept(fn(keys));
  const total = totalMs(list);
  const [pasting, setPasting] = useState(false);
  const focus = useRef<{ i: number; act: string }>(undefined);
  const ol = useRef<HTMLOListElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const stepsPath = [...path, 'steps'];
  // After a move, copy or delete, focus goes to a row that is still there: the moved step's own button when it can be used, else its type.
  useEffect(() => {
    const want = focus.current;
    if (!want) return;
    focus.current = undefined;
    const row = ol.current?.querySelector<HTMLElement>(`[data-step="${want.i}"]`);
    const pick = (act: string) => row?.querySelector<HTMLElement>(`[data-act="${act}"]:not(:disabled)`);
    (pick(want.act) ?? pick(want.act === 'up' ? 'down' : 'up') ?? pick('type') ?? add.current)?.focus();
  });
  const eid = idOf([...path, 'end']);
  return (
    <>
      <div className="row head">
        <h4 id={`${eid}-h`}>Timeline</h4>
        <span className="muted">
          {steps(list.length)}, {total} ms
        </span>
      </div>
      {list.length === 0 ? (
        <p className="muted">No steps yet. The stream ends at once.</p>
      ) : (
        <ol ref={ol} aria-labelledby={`${eid}-h`} className="plain timeline">
          {list.map((_, i) => (
            <Step key={keys[i]} rekey={rekey} cuePath={path} cue={cue} i={i} count={list.length} at={times[i] ?? 0} focusAfter={(to, act) => void (focus.current = { i: to, act })} />
          ))}
        </ol>
      )}
      <div className="row">
        <button
          type="button"
          ref={add}
          className="secondary"
          onClick={() => {
            update((m) => setIn(m, stepsPath, [...list, newStep('send')]) as J);
            focus.current = { i: list.length, act: 'type' };
          }}
        >
          Add step
        </button>
        <button type="button" className="secondary" onClick={() => setPasting(true)}>
          Paste a recorded stream
        </button>
      </div>
      <Pick path={[...path, 'end']} label={`After the last step, at ${total} ms`} value={typeof cue.end === 'string' ? cue.end : ''} options={ENDS} onChange={(v) => set([...path, 'end'], v)} />
      {pasting && (
        <PasteDialog
          kind={(cue.kind as StreamKind) ?? 'fetch'}
          count={list.length}
          onCancel={() => setPasting(false)}
          onApply={(pasted) => {
            setPasting(false);
            reshape(path, applyPaste(cue, pasted));
          }}
        />
      )}
    </>
  );
}
