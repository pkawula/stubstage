import { createContext, useContext, useState } from 'react';
import type { SceneDef } from '@stubstage/core/format';
import {
  addCue, bodyKindOf, copyCue, cuesOf, deleteCue, getIn, isRecord, moveCue, refault, retypeCue, setIn, tidy, usesCalls, usesRepeat, usesTime, usesWeight, withBody,
  type BodyKind, type CueKind, type FaultKind, type FieldError, type J, type Path,
} from '../../shared/editor';
import { deepEqual } from '../../shared/store';

// The form of the editor. It edits the plain JSON of the mock and nothing else: what it does not show is kept as it is.

interface Ctx {
  mock: J;
  /** Sets (or, with undefined, removes) one value. */
  set(path: Path, value: unknown): void;
  update(fn: (mock: J) => J): void;
  /** Replaces a part with another shape (a type changed): mistakes in the old part go. */
  reshape(path: Path, value: unknown): void;
  /** Errors of the last save try, kept up to date while the form changes. */
  errors: readonly FieldError[];
  /** Mistakes the form itself knows (a box of JSON that does not parse), by dotted path. */
  bad: Readonly<Record<string, string>>;
  setBad(path: string, message: string | undefined): void;
  scenes: readonly SceneDef[];
  /** The cue (from 1) that last answered in this tab, when the mock is as saved. */
  played?: number;
}
const Form_ = createContext<Ctx | undefined>(undefined);
const useForm = (): Ctx => {
  const c = useContext(Form_);
  if (!c) throw new Error('Form context missing');
  return c;
};

const key = (path: Path) => path.join('.');
const idOf = (path: Path) => `f-${path.join('-')}`;

/** The errors of one field: its id for the label, `aria-describedby`, and the text to show. */
function useErr(path: Path, extra: readonly string[] = []) {
  const { errors, bad } = useForm();
  const k = key(path);
  const messages = [...errors.filter((e) => e.path === k).map((e) => e.message), ...(bad[k] ? [bad[k]] : []), ...extra];
  const id = idOf(path);
  return {
    id,
    messages,
    props: { id, ...(messages.length > 0 ? { 'aria-invalid': true, 'aria-describedby': `${id}-err` } : {}) },
    note: messages.length > 0 ? (
      <span className="err" id={`${id}-err`}>
        {messages.join('. ')}
      </span>
    ) : null,
  };
}

/** A text box that keeps what is typed, and takes a new value when the data under it changes (a cue moved). */
function useText(value: unknown, show: (v: unknown) => string) {
  const [text, setText] = useState(() => show(value));
  const [seen, setSeen] = useState(value);
  if (!Object.is(seen, value)) {
    setSeen(value);
    setText(show(value));
  }
  return {
    text,
    type: setText,
    edit(t: string, v: unknown) {
      setText(t);
      setSeen(v);
    },
  };
}

function Text({ path, label, optional, hint }: { path: Path; label: string; optional?: boolean; hint?: string }) {
  const { mock, set } = useForm();
  const e = useErr(path);
  const v = getIn(mock, path);
  return (
    <div className="field">
      <label htmlFor={e.id}>{label}</label>
      {hint && <span className="muted hint">{hint}</span>}
      <input type="text" {...e.props} value={typeof v === 'string' ? v : ''} onChange={(ev) => set(path, optional && ev.target.value === '' ? undefined : ev.target.value)} />
      {e.note}
    </div>
  );
}

function Num({ path, label, empty }: { path: Path; label: string; optional?: boolean; /** What an empty box means (a fixed delay is 0, not none). */ empty?: number }) {
  const { mock, set } = useForm();
  const e = useErr(path);
  const v = getIn(mock, path);
  const t = useText(v, (x) => (typeof x === 'number' ? String(x) : ''));
  return (
    <div className="field">
      <label htmlFor={e.id}>{label}</label>
      <input
        type="number"
        step="any"
        {...e.props}
        value={t.text}
        onChange={(ev) => {
          const raw = ev.target.value;
          const n = raw.trim() === '' ? NaN : Number(raw);
          const next = Number.isNaN(n) ? empty : n;
          t.edit(raw, next);
          set(path, next);
        }}
      />
      {e.note}
    </div>
  );
}

function Pick({ path, label, value, options, onChange }: { path: Path; label: string; value: string; options: readonly (readonly [string, string])[]; onChange(v: string): void }) {
  const e = useErr(path);
  return (
    <div className="field">
      <label htmlFor={e.id}>{label}</label>
      <select {...e.props} value={options.some(([v]) => v === value) ? value : ''} onChange={(ev) => onChange(ev.target.value)}>
        {!options.some(([v]) => v === '') && !options.some(([v]) => v === value) && <option value="" />}
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      {e.note}
    </div>
  );
}

function Area({ path, label, optional }: { path: Path; label: string; optional?: boolean }) {
  const { mock, set } = useForm();
  const e = useErr(path);
  const v = getIn(mock, path);
  return (
    <div className="field">
      <label htmlFor={e.id}>{label}</label>
      <textarea className="box" rows={4} spellCheck={false} {...e.props} value={typeof v === 'string' ? v : ''} onChange={(ev) => set(path, optional && ev.target.value === '' ? undefined : ev.target.value)} />
      {e.note}
    </div>
  );
}

/** A box of JSON. A value that does not parse stays in the box with its error; the saved value is the last good one, and saving is refused. */
function JsonBox({ path, label }: { path: Path; label: string }) {
  const { mock, set, setBad } = useForm();
  const e = useErr(path);
  const v = getIn(mock, path);
  const t = useText(v, (x) => (x === undefined ? '' : JSON.stringify(x, null, 2)));
  return (
    <div className="field">
      <label htmlFor={e.id}>{label}</label>
      <textarea
        className="box"
        rows={5}
        spellCheck={false}
        {...e.props}
        value={t.text}
        onChange={(ev) => {
          const raw = ev.target.value;
          try {
            const parsed: unknown = JSON.parse(raw);
            t.edit(raw, parsed);
            setBad(key(path), undefined);
            set(path, parsed);
          } catch (err) {
            t.type(raw);
            setBad(key(path), `Not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
          }
        }}
      />
      {e.note}
    </div>
  );
}

function Headers({ path, label }: { path: Path; label: string }) {
  const { mock, set } = useForm();
  const e = useErr(path);
  const value = getIn(mock, path);
  const record = isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([, x]) => typeof x === 'string')) as Record<string, string> : {};
  const [rows, setRows] = useState<[string, string][]>(() => Object.entries(record));
  const asRecord = (r: [string, string][]) => Object.fromEntries(r.filter(([n]) => n !== ''));
  // The data changed under the rows (a cue moved): follow it.
  if (!deepEqual(asRecord(rows), record)) setRows(Object.entries(record));
  const change = (next: [string, string][]) => {
    setRows(next);
    const r = asRecord(next);
    set(path, Object.keys(r).length === 0 ? undefined : r);
  };
  return (
    <fieldset className="sub" aria-describedby={e.messages.length ? `${e.id}-err` : undefined}>
      <legend>{label}</legend>
      {rows.map(([n, v], i) => (
        <div className="row pair" key={i}>
          <div className="field">
            <label htmlFor={`${e.id}-n${i}`}>Header {i + 1} name</label>
            <input id={`${e.id}-n${i}`} type="text" value={n} onChange={(ev) => change(rows.map((r, k): [string, string] => (k === i ? [ev.target.value, r[1]] : r)))} />
          </div>
          <div className="field">
            <label htmlFor={`${e.id}-v${i}`}>Header {i + 1} value</label>
            <input id={`${e.id}-v${i}`} type="text" value={v} onChange={(ev) => change(rows.map((r, k): [string, string] => (k === i ? [r[0], ev.target.value] : r)))} />
          </div>
          <button type="button" className="secondary small" aria-label={`Delete header ${i + 1}`} onClick={() => change(rows.filter((_, k) => k !== i))}>
            Delete
          </button>
        </div>
      ))}
      <button type="button" className="secondary small" onClick={() => setRows([...rows, ['', '']])}>
        Add header
      </button>
      {e.note}
    </fieldset>
  );
}

const BODY_OPTIONS: readonly (readonly [string, string])[] = [
  ['json', 'JSON'],
  ['text', 'Text'],
  ['base64', 'Base64'],
];

/** One body of kind json, text or base64 held directly in `holder` (a cue, or a "replace" change). */
function Body({ holder, label, required }: { holder: Path; label: string; required?: boolean }) {
  const { mock, reshape } = useForm();
  const value = getIn(mock, holder);
  const kind = bodyKindOf(value);
  const options: readonly (readonly [string, string])[] = [...(required && kind !== 'none' ? [] : [['none', required ? 'Choose a kind' : 'No body'] as const]), ...BODY_OPTIONS];
  return (
    <>
      <Pick path={[...holder, 'body-kind']} label={`${label} kind`} value={kind} options={options} onChange={(k) => reshape(holder, withBody(isRecord(value) ? value : {}, k as BodyKind))} />
      {kind === 'json' && <JsonBox path={[...holder, 'json']} label={`${label} (JSON)`} />}
      {kind === 'text' && <Area path={[...holder, 'text']} label={`${label} (text)`} />}
      {kind === 'base64' && <Area path={[...holder, 'base64']} label={`${label} (base64)`} />}
    </>
  );
}

function Range({ path, label }: { path: Path; label: string }) {
  return (
    <div className="row pair">
      <Num path={[...path, 'from']} label={`${label} from`} optional />
      <Num path={[...path, 'to']} label={`${label} to`} optional />
    </div>
  );
}

function Delay({ cue }: { cue: Path }) {
  const { mock, reshape } = useForm();
  const path = [...cue, 'delay'];
  const v = getIn(mock, path);
  const kind = v === undefined ? 'none' : isRecord(v) ? 'range' : 'fixed';
  return (
    <>
      <Pick
        path={[...path, 'kind']}
        label="Delay"
        value={kind}
        options={[
          ['none', 'No delay'],
          ['fixed', 'Fixed (ms)'],
          ['range', 'Random between (ms)'],
        ]}
        onChange={(k) => reshape(path, k === 'none' ? undefined : k === 'fixed' ? 0 : { min: 0, max: 0 })}
      />
      {kind === 'fixed' && <Num path={path} label="Delay in ms" empty={0} optional />}
      {kind === 'range' && (
        <div className="row pair">
          <Num path={[...path, 'min']} label="Delay from (ms)" empty={0} optional />
          <Num path={[...path, 'max']} label="Delay to (ms)" empty={0} optional />
        </div>
      )}
    </>
  );
}

function Cue({ i, count }: { i: number; count: number }) {
  const { mock, reshape, update, played } = useForm();
  const path: Path = ['sequence', 'cues', i];
  const cue = cuesOf(mock)[i] ?? {};
  const pick = getIn(mock, ['sequence', 'pick']);
  const type = typeof cue.type === 'string' ? cue.type : '';
  const e = useErr(path);
  const last = played === i + 1;
  return (
    <section className={`cue-block${last ? ' played' : ''}`} aria-labelledby={`${idOf(path)}-h`} id={e.id}>
      <div className="cue-head">
        <h4 id={`${idOf(path)}-h`}>Cue {i + 1}</h4>
        {last && <span className="chip cue">Last played</span>}
      </div>
      {type === 'stream' ? (
        <p className="muted">This is a stream cue. Edit it as JSON.</p>
      ) : (
        <>
          <Pick
            path={[...path, 'type']}
            label="Cue type"
            value={type}
            options={[
              ['response', 'Answer'],
              ['fault', 'Fail'],
              ['real', 'Real server'],
            ]}
            onChange={(t) => reshape(path, retypeCue(cue, t as CueKind))}
          />
          <Delay cue={path} />
          {usesRepeat(pick) && <Num path={[...path, 'repeat']} label="Repeat" optional />}
          {usesWeight(pick) && <Num path={[...path, 'weight']} label="Weight" optional />}
          {usesCalls(pick) && <Range path={[...path, 'calls']} label="Calls" />}
          {usesTime(pick) && <Range path={[...path, 'time']} label="Time (ms)" />}
          {type === 'response' && (
            <>
              <Num path={[...path, 'status']} label="Status" />
              <Headers path={[...path, 'headers']} label="Headers" />
              <Body holder={path} label="Body" />
            </>
          )}
          {type === 'fault' && (
            <>
              <Pick
                path={[...path, 'kind']}
                label="Failure"
                value={typeof cue.kind === 'string' ? cue.kind : ''}
                options={[
                  ['network-error', 'Network error'],
                  ['timeout', 'Never answers (timeout)'],
                  ['block', 'Blocked'],
                  ['cut-body', 'Cut the body short'],
                ]}
                onChange={(k) => reshape(path, refault(cue, k as FaultKind))}
              />
              {cue.kind === 'cut-body' && (
                <>
                  <Num path={[...path, 'bytes']} label="Bytes to send" />
                  <Num path={[...path, 'status']} label="Status" optional />
                  <Headers path={[...path, 'headers']} label="Headers" />
                  <Body holder={path} label="Body" />
                </>
              )}
            </>
          )}
        </>
      )}
      {e.note}
      <div className="mock-actions">
        <button type="button" className="secondary small" aria-label={`Move cue ${i + 1} up`} disabled={i === 0} onClick={() => update((m) => moveCue(m, i, -1))}>
          Up
        </button>
        <button type="button" className="secondary small" aria-label={`Move cue ${i + 1} down`} disabled={i === count - 1} onClick={() => update((m) => moveCue(m, i, 1))}>
          Down
        </button>
        <button type="button" className="secondary small" aria-label={`Copy cue ${i + 1}`} onClick={() => update((m) => copyCue(m, i))}>
          Copy
        </button>
        <button type="button" className="secondary small" aria-label={`Delete cue ${i + 1}`} disabled={count <= 1} onClick={() => update((m) => deleteCue(m, i))}>
          Delete
        </button>
      </div>
    </section>
  );
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

function Methods() {
  const { mock, set } = useForm();
  const raw = getIn(mock, ['match', 'methods']);
  const chosen = Array.isArray(raw) ? raw.filter((m): m is string => typeof m === 'string') : [];
  const all = [...METHODS, ...chosen.filter((m) => !METHODS.includes(m))];
  const e = useErr(['match', 'methods']);
  const flip = (m: string) => {
    const next = all.filter((x) => (x === m ? !chosen.includes(m) : chosen.includes(x)));
    set(['match', 'methods'], next.length === 0 ? undefined : next);
  };
  return (
    <fieldset className="sub" id={e.id}>
      <legend>Methods</legend>
      <p className="muted hint">None picked means any method.</p>
      <div className="row">
        {all.map((m) => (
          <label className="check" key={m}>
            <input type="checkbox" checked={chosen.includes(m)} onChange={() => flip(m)} />
            {m}
          </label>
        ))}
      </div>
      {e.note}
    </fieldset>
  );
}

const ADDRESS_TYPES: readonly (readonly [string, string])[] = [
  ['any', 'Any address'],
  ['exact', 'Exactly'],
  ['contains', 'Contains'],
  ['wildcard', 'Wildcard'],
  ['regex', 'Regex'],
  ['param', 'With :params'],
];

function Address() {
  const { mock, reshape } = useForm();
  const url = getIn(mock, ['match', 'url']);
  const type = isRecord(url) && typeof url.type === 'string' ? url.type : 'any';
  return (
    <>
      <Pick
        path={['match', 'url', 'type']}
        label="Address type"
        value={type}
        options={ADDRESS_TYPES}
        onChange={(t) => reshape(['match', 'url'], t === 'any' ? undefined : { type: t, value: isRecord(url) && typeof url.value === 'string' ? url.value : '' })}
      />
      {type !== 'any' && <Text path={['match', 'url', 'value']} label="Address" />}
    </>
  );
}

function Sequence() {
  const { mock, set, update, reshape } = useForm();
  const seq = getIn(mock, ['sequence']);
  if (!isRecord(seq)) {
    return (
      <section className="sub" aria-labelledby="f-cues-h">
        <h3 id="f-cues-h">Answers</h3>
        <p className="muted">This mock sends requests on to the real server.</p>
        <button type="button" className="secondary" onClick={() => reshape(['sequence'], { pick: 'order', cues: [{ type: 'response', status: 200, json: {} }] })}>
          Add cues
        </button>
      </section>
    );
  }
  const cues = cuesOf(mock);
  const pick = typeof seq.pick === 'string' ? seq.pick : '';
  return (
    <section className="sub" aria-labelledby="f-cues-h">
      <h3 id="f-cues-h">Answers</h3>
      <Pick
        path={['sequence', 'pick']}
        label="Pick a cue"
        value={pick}
        options={[
          ['order', 'In order'],
          ['random', 'At random'],
          ['call', 'By call number'],
          ['time', 'By time since the first call'],
        ]}
        onChange={(v) => set(['sequence', 'pick'], v)}
      />
      {usesRepeat(pick) && (
        <Pick
          path={['sequence', 'after']}
          label="After the last cue"
          value={typeof seq.after === 'string' ? seq.after : ''}
          options={[
            ['', 'Stay on the last cue (default)'],
            ['last', 'Stay on the last cue'],
            ['loop', 'Start again'],
            ['real', 'Go to the real server'],
          ]}
          onChange={(v) => set(['sequence', 'after'], v === '' ? undefined : v)}
        />
      )}
      <Pick
        path={['sequence', 'count']}
        label="Count calls"
        value={typeof seq.count === 'string' ? seq.count : ''}
        options={[
          ['', 'Per page (default)'],
          ['page', 'Per page'],
          ['tab', 'Per browser tab'],
        ]}
        onChange={(v) => set(['sequence', 'count'], v === '' ? undefined : v)}
      />
      <Text path={['sequence', 'counterBy']} label="Count separately by" hint="Leave empty for one counter. Use path, or the name of a query key." optional />
      {cues.map((_, i) => (
        <Cue key={i} i={i} count={cues.length} />
      ))}
      <div className="row">
        <button type="button" className="secondary" onClick={() => update(addCue)}>
          Add cue
        </button>
        <button type="button" className="quiet" onClick={() => reshape(['sequence'], undefined)}>
          Remove all cues
        </button>
      </div>
    </section>
  );
}

const CHANGE_TYPES: readonly (readonly [string, string])[] = [
  ['none', 'No change'],
  ['replace', 'Replace it'],
  ['json-patch', 'JSON Patch'],
  ['merge-patch', 'Merge Patch'],
];

function BodyChange({ path, label }: { path: Path; label: string }) {
  const { mock, reshape } = useForm();
  const change = getIn(mock, path);
  const type = isRecord(change) && typeof change.type === 'string' ? change.type : 'none';
  return (
    <>
      <Pick
        path={[...path, 'type']}
        label={label}
        value={type}
        options={CHANGE_TYPES}
        onChange={(t) => reshape(path, t === 'none' ? undefined : t === 'replace' ? { type: t, text: '' } : t === 'json-patch' ? { type: t, ops: [] } : { type: t, patch: {} })}
      />
      {type === 'replace' && <Body holder={path} label="New body" required />}
      {type === 'json-patch' && <JsonBox path={[...path, 'ops']} label="Operations (JSON list)" />}
      {type === 'merge-patch' && <JsonBox path={[...path, 'patch']} label="Patch (JSON)" />}
    </>
  );
}

const ONLY_JSON = ['redirect', 'replaceUrl', 'query', 'headers'];

function Changes() {
  const { mock, update } = useForm();
  const request = mock.request;
  const response = mock.response;
  return (
    <>
      <section className="sub" aria-labelledby="f-req-h">
        <h3 id="f-req-h">Change what is sent</h3>
        {isRecord(request) ? (
          <>
            <BodyChange path={['request', 'body']} label="Request body" />
            {ONLY_JSON.some((k) => request[k] !== undefined) && <p className="muted">Other changes to the request are edited as JSON.</p>}
          </>
        ) : (
          <button type="button" className="secondary" onClick={() => update((m) => setIn(m, ['request'], { body: { type: 'replace', text: '' } }) as J)}>
            Change the request body
          </button>
        )}
      </section>
      <section className="sub" aria-labelledby="f-res-h">
        <h3 id="f-res-h">Change the answer</h3>
        {isRecord(response) ? (
          <>
            <Num path={['response', 'status']} label="New status" optional />
            <BodyChange path={['response', 'body']} label="Answer body" />
            {response.headers !== undefined && <p className="muted">Header changes are edited as JSON.</p>}
          </>
        ) : (
          <button type="button" className="secondary" onClick={() => update((m) => setIn(m, ['response'], { status: 200 }) as J)}>
            Change the real answer
          </button>
        )}
      </section>
    </>
  );
}

export interface FormProps {
  mock: J;
  /** `reshape`: a part changed shape, so mistakes held for the old parts go. */
  change(mock: J, reshape?: boolean): void;
  errors: readonly FieldError[];
  bad: Readonly<Record<string, string>>;
  setBad(path: string, message: string | undefined): void;
  scenes: readonly SceneDef[];
  played?: number;
}

/** The form: name, scene, methods, address, cues and their options, and body and status changes. */
export function Form({ mock, change, errors, bad, setBad, scenes, played }: FormProps) {
  const set = (path: Path, value: unknown) => {
    let next = setIn(mock, path, value) as J;
    const last = path[path.length - 1];
    if (value === undefined && (last === 'from' || last === 'to')) {
      const parent = path.slice(0, -1);
      const at = getIn(next, parent);
      if (isRecord(at) && Object.keys(at).length === 0) next = setIn(next, parent, undefined) as J;
    }
    change(tidy(next));
  };
  const sceneId = getIn(mock, ['sceneId']);
  const known = scenes.some((s) => s.id === sceneId);
  return (
    <Form_.Provider value={{ mock, set, update: (fn) => change(tidy(fn(mock)), true), reshape: (path, value) => change(tidy(setIn(mock, path, value) as J), true), errors, bad, setBad, scenes, played }}>
      <div className="stack form">
        <Text path={['name']} label="Name" />
        <Pick
          path={['sceneId']}
          label="Scene"
          value={typeof sceneId === 'string' ? sceneId : ''}
          options={[['', 'No scene'], ...scenes.map((s): [string, string] => [s.id, s.name]), ...(typeof sceneId === 'string' && !known ? [[sceneId, `${sceneId} (missing)`] as [string, string]] : [])]}
          onChange={(v) => set(['sceneId'], v === '' ? undefined : v)}
        />
        <Methods />
        <Address />
        <Sequence />
        <Changes />
      </div>
    </Form_.Provider>
  );
}
