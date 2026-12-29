import { createContext, useContext, useState, type ReactNode } from 'react';
import type { ApiEndpoint } from '@stubstage/core/check';
import type { SceneDef } from '@stubstage/core/format';
import { getIn, isRecord, type FieldError, type J, type Path } from '../../shared/editor';
import { deepEqual } from '../../shared/store';
import { text as ui } from '../../shared/text/text';

// The fields of the form. The form edits the plain JSON of the mock and nothing else: what it does not show is kept as it is.

export interface Ctx {
  mock: J;
  /** Sets (or, with undefined, removes) one value. */
  set(path: Path, value: unknown): void;
  update(fn: (mock: J) => J): void;
  /** Replaces a part with another shape (a type changed): mistakes in the old part go. */
  reshape(path: Path, value: unknown): void;
  /** Errors of the last save try, kept up to date while the form changes. */
  errors: readonly FieldError[];
  /** Mistakes the form itself knows (a box of JSON that does not parse), by dotted path. */
  bad: Readonly<Record<string, Bad>>;
  setBad(path: string, bad: Bad | undefined): void;
  scenes: readonly SceneDef[];
  /** The cue (from 1) that last answered in this tab, when the mock is as saved. */
  played?: number;
  /** A mock that is not saved yet: what its start is about is shown, not folded. */
  fresh?: boolean;
  /** "Fill body" (issue 27): the endpoints of the kept API file and the seed of this editor. */
  fill?: Fill;
}
/** What a broken box holds: it is kept with the error, so both move and go together (#235). */
export interface Bad {
  message: string;
  text: string;
}
export interface Fill {
  endpoints: readonly ApiEndpoint[];
  seed: string;
  setSeed(seed: string): void;
}
export const Form_ = createContext<Ctx | undefined>(undefined);
export const useForm = (): Ctx => {
  const c = useContext(Form_);
  if (!c) throw new Error('Form context missing');
  return c;
};

export const key = (path: Path) => path.join('.');
export const idOf = (path: Path) => `f-${path.join('-')}`;

/** The errors of one field: its id for the label, `aria-describedby`, and the text to show. */
export function useErr(path: Path, extra: readonly string[] = []) {
  const { errors, bad } = useForm();
  const k = key(path);
  const messages = [...errors.filter((e) => e.path === k).map((e) => e.message), ...(bad[k] ? [bad[k].message] : []), ...extra];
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
export function useText(value: unknown, show: (v: unknown) => string) {
  const [text, setText] = useState(() => show(value));
  const [seen, setSeen] = useState(value);
  if (!Object.is(seen, value)) {
    setSeen(value);
    setText(show(value));
  }
  return {
    text,
    edit(t: string, v: unknown) {
      setText(t);
      setSeen(v);
    },
  };
}

/** A text box. Code-like values (an address, a header, an id) stay left to right (`ltr`); words a person writes take their own direction (`auto`). */
export function Text({ path, label, optional, hint, dir = 'ltr' }: { path: Path; label: ReactNode; optional?: boolean; hint?: string; dir?: 'ltr' | 'auto' }) {
  const { mock, set } = useForm();
  const e = useErr(path);
  const v = getIn(mock, path);
  return (
    <div className="field">
      <label htmlFor={e.id}>{label}</label>
      {hint && <span className="muted hint">{hint}</span>}
      <input type="text" dir={dir} {...e.props} value={typeof v === 'string' ? v : ''} onChange={(ev) => set(path, optional && ev.target.value === '' ? undefined : ev.target.value)} />
      {e.note}
    </div>
  );
}

export function Num({ path, label, empty }: { path: Path; label: ReactNode; optional?: boolean; /** What an empty box means (a fixed delay is 0, not none). */ empty?: number }) {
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

export function Pick({ path, label, value, options, onChange }: { path: Path; label: ReactNode; value: string; options: readonly (readonly [string, string])[]; onChange(v: string): void }) {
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

export function Area({ path, label, optional, rows = 4 }: { path: Path; label: ReactNode; optional?: boolean; rows?: number }) {
  const { mock, set } = useForm();
  const e = useErr(path);
  const v = getIn(mock, path);
  return (
    <div className="field">
      <label htmlFor={e.id}>{label}</label>
      <textarea className="box" dir="ltr" rows={rows} spellCheck={false} {...e.props} value={typeof v === 'string' ? v : ''} onChange={(ev) => set(path, optional && ev.target.value === '' ? undefined : ev.target.value)} />
      {e.note}
    </div>
  );
}

/** A box of JSON. Text that does not parse stays in the box with its error; the saved value is the last good one, and saving is refused. */
export function JsonBox({ path, label, optional }: { path: Path; label: string; /** An empty box removes the value instead of being a mistake. */ optional?: boolean }) {
  const { mock, set, bad, setBad } = useForm();
  const e = useErr(path);
  const v = getIn(mock, path);
  const t = useText(v, (x) => (x === undefined ? '' : JSON.stringify(x, null, 2)));
  return (
    <div className="field">
      <label htmlFor={e.id}>{label}</label>
      <textarea
        className="box"
        dir="ltr"
        rows={5}
        spellCheck={false}
        {...e.props}
        value={bad[key(path)]?.text ?? t.text}
        onChange={(ev) => {
          const raw = ev.target.value;
          if (optional && raw.trim() === '') {
            t.edit(raw, undefined);
            setBad(key(path), undefined);
            set(path, undefined);
            return;
          }
          try {
            const parsed: unknown = JSON.parse(raw);
            t.edit(raw, parsed);
            setBad(key(path), undefined);
            set(path, parsed);
          } catch (err) {
            setBad(key(path), { message: ui.common.notValidJson({ message: err instanceof Error ? err.message : String(err) }), text: raw });
          }
        }}
      />
      {e.note}
    </div>
  );
}

export function Headers({ path, label }: { path: Path; label: string }) {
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
            <label htmlFor={`${e.id}-n${i}`}>{ui.form.headerName({ n: i + 1 })}</label>
            <input id={`${e.id}-n${i}`} type="text" dir="ltr" value={n} onChange={(ev) => change(rows.map((r, k): [string, string] => (k === i ? [ev.target.value, r[1]] : r)))} />
          </div>
          <div className="field">
            <label htmlFor={`${e.id}-v${i}`}>{ui.form.headerValue({ n: i + 1 })}</label>
            <input id={`${e.id}-v${i}`} type="text" dir="ltr" value={v} onChange={(ev) => change(rows.map((r, k): [string, string] => (k === i ? [r[0], ev.target.value] : r)))} />
          </div>
          <button type="button" className="secondary small" aria-label={ui.form.headerDelete({ n: i + 1 })} onClick={() => change(rows.filter((_, k) => k !== i))}>
            {ui.common.delete}
          </button>
        </div>
      ))}
      <button type="button" className="secondary small" onClick={() => setRows([...rows, ['', '']])}>
        {ui.form.addHeader}
      </button>
      {e.note}
    </fieldset>
  );
}
