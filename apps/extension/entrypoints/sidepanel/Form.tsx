import { useRef, useState, type ReactNode } from 'react';
import type { SceneDef } from '@stubstage/core/format';
import {
  addCue, bodyKindOf, copyCue, cuesOf, deleteCue, getIn, isRecord, moveCue, refault, retypeCue, setIn, switchBodyMatch, tidy, usesCalls, usesRepeat, usesTime, usesWeight, withBody,
  type BodyKind, type BodyMatch, type CueKind, type FaultKind, type FieldError, type J, type Path,
} from '../../shared/editor';
import { canonStreams } from '../../shared/stream-editor';
import { text } from '../../shared/text/text';
import { foldLine } from '../../shared/text/compose';
import { applyFill, fillSchema } from '../../shared/sample-fill';
import { Area, Form_, Headers, idOf, JsonBox, Num, Pick, Text, useErr, useForm, type Bad, type Fill } from './fields';
import { FillMenu } from './FillMenu';
import { Fold } from './Fold';
import { OpenIcon } from './icons';
import { MoreMenu } from './MoreMenu';
import { formats } from '../../shared/stream-editor';
import { StreamBody, StreamFields, StreamHead } from './Stream';

const bodyOptions = (): readonly (readonly [string, string])[] => [
  ['json', text.form.json],
  ['text', text.common.text],
  ['base64', text.common.base64],
];

/**
 * One body of kind json, text or base64 held directly in `holder` (a cue, or a "replace" change).
 * `cue`: a response cue; with a kept API file that lists a schema for its status, "Fill body" fills it (issue 27).
 */
function Body({ holder, label, required, cue }: { holder: Path; label: string; required?: boolean; cue?: number }) {
  const { mock, reshape, update, fill, setBad } = useForm();
  const value = getIn(mock, holder);
  const kind = bodyKindOf(value);
  const options: readonly (readonly [string, string])[] = [...(required && kind !== 'none' ? [] : [['none', required ? text.form.chooseKind : text.form.noBody] as const]), ...bodyOptions()];
  const schema = fill && cue !== undefined ? fillSchema(mock, fill.endpoints, cue) : undefined;
  return (
    <>
      {schema && fill && cue !== undefined && (
        <FillMenu title={label} schema={schema} seed={fill.seed} setSeed={fill.setSeed} onPick={(item) => {
          update((m) => applyFill(m, cue, item.result.bodies));
          // The body is rewritten, also when the new value equals the old one.
          setBad([...holder, 'json'].join('.'), undefined);
        }} body={isRecord(value) ? value.json : undefined} />
      )}
      <Pick path={[...holder, 'body-kind']} label={text.form.bodyKind({ label })} value={kind} options={options} onChange={(k) => reshape(holder, withBody(isRecord(value) ? value : {}, k as BodyKind))} />
      {kind === 'json' && <JsonBox path={[...holder, 'json']} label={text.form.bodyJson({ label })} />}
      {kind === 'text' && <Area path={[...holder, 'text']} label={text.form.bodyText({ label })} />}
      {kind === 'base64' && <Area path={[...holder, 'base64']} label={text.form.bodyBase64({ label })} />}
    </>
  );
}

function Range({ path, label }: { path: Path; label: string }) {
  return (
    <div className="row pair">
      <Num path={[...path, 'from']} label={text.form.rangeFrom({ label })} optional />
      <Num path={[...path, 'to']} label={text.form.rangeTo({ label })} optional />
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
        label={text.form.delay}
        value={kind}
        options={[
          ['none', text.form.noDelay],
          ['fixed', text.form.fixed],
          ['range', text.form.random],
        ]}
        onChange={(k) => reshape(path, k === 'none' ? undefined : k === 'fixed' ? 0 : { min: 0, max: 0 })}
      />
      {kind === 'fixed' && <Num path={path} label={text.form.delayMs} empty={0} optional />}
      {kind === 'range' && (
        <div className="row pair">
          <Num path={[...path, 'min']} label={text.form.delayFrom} empty={0} optional />
          <Num path={[...path, 'max']} label={text.form.delayTo} empty={0} optional />
        </div>
      )}
    </>
  );
}

/** What the fold of a cue holds now, in one line. */
function moreLine(cue: J, pick: unknown, headers: boolean): string {
  const d = cue.delay;
  const n = isRecord(cue.headers) ? Object.keys(cue.headers).length : 0;
  const stream = cue.type === 'stream' && cue.kind === 'fetch';
  return foldLine([
    stream && formats().find(([f]) => f === cue.format)?.[1],
    stream && cue.status !== undefined && text.form.statusIs({ status: String(cue.status) }),
    typeof d === 'number' ? text.form.delayIs({ ms: d }) : isRecord(d) ? text.form.delayBetween({ from: Number(d.min ?? 0), to: Number(d.max ?? 0) }) : text.form.noDelay,
    usesRepeat(pick) && typeof cue.repeat === 'number' && text.form.repeatIs({ n: cue.repeat }),
    headers && text.form.extraHeaders({ n }),
  ]);
}

function Cue({ i, count }: { i: number; count: number }) {
  const { mock, reshape, update, played, fresh } = useForm();
  const path: Path = ['sequence', 'cues', i];
  const cue = cuesOf(mock)[i] ?? {};
  const pick = getIn(mock, ['sequence', 'pick']);
  const type = typeof cue.type === 'string' ? cue.type : '';
  const e = useErr(path);
  const last = played === i + 1;
  const stream = type === 'stream' && cue.kind === 'fetch';
  const headers = stream || type === 'response' || (type === 'fault' && cue.kind === 'cut-body');
  const repeat = usesRepeat(pick);
  const own = `${path.join('.')}.`;
  // Most cues need none of these: one line says what they hold.
  const more = (
    <Fold
      title={text.form.moreTitle({ kind: stream ? (repeat ? 'streamAll' : 'stream') : headers ? (repeat ? 'all' : 'headers') : repeat ? 'repeat' : 'other' })}
      summary={moreLine(cue, pick, headers)}
      owns={(p) => p.startsWith(own) && (/^(delay|repeat|headers)\b/.test(p.slice(own.length)) || (stream && /^(format|status)\b/.test(p.slice(own.length))))}
      start={!!fresh && cue.delay !== undefined}
    >
      {stream && <StreamFields path={path} cue={cue} />}
      <Delay cue={path} />
      {repeat && <Num path={[...path, 'repeat']} label={text.form.repeat} optional />}
      {headers && <Headers path={[...path, 'headers']} label={text.common.headers} />}
    </Fold>
  );
  return (
    <section className={`cue-block${last ? ' played' : ''}`} aria-labelledby={`${idOf(path)}-h`} id={e.id}>
      <div className="cue-head">
        <h4 id={`${idOf(path)}-h`}>{text.editor.cuePath({ n: i + 1 })}</h4>
        {last && <span className="chip cue">{text.form.lastPlayed}</span>}
        <MoreMenu
          label={text.common.more({ name: text.editor.cuePath({ n: i + 1 }) })}
          items={() => [
            { label: text.common.copy, onPick: () => update((m) => copyCue(m, i)) },
            { label: text.common.moveUp, off: i === 0, onPick: () => update((m) => moveCue(m, i, -1)) },
            { label: text.common.moveDown, off: i === count - 1, onPick: () => update((m) => moveCue(m, i, 1)) },
            { label: text.common.delete, danger: true, off: count <= 1, onPick: () => update((m) => deleteCue(m, i)) },
          ]}
        />
      </div>
      <div className="row pair top">
      <Pick
        path={[...path, 'type']}
        label={text.form.cueType}
        value={type}
        options={[
          ['response', text.form.cueTypes.response],
          ['fault', text.common.fail],
          ['real', text.common.realServer],
          ['stream', text.common.stream],
        ]}
        onChange={(t) => reshape(path, retypeCue(cue, t as CueKind))}
      />
      {type === 'response' && <Num path={[...path, 'status']} label={text.common.status} />}
      </div>
      {type === 'stream' && <StreamHead path={path} cue={cue} i={i} />}
      {usesWeight(pick) && <Num path={[...path, 'weight']} label={text.form.weight} optional />}
      {usesCalls(pick) && <Range path={[...path, 'calls']} label={text.form.calls} />}
      {usesTime(pick) && <Range path={[...path, 'time']} label={text.form.timeMs} />}
      {type === 'stream' && more}
      {type === 'stream' && <StreamBody path={path} cue={cue} />}
      {type === 'response' && (
        <>
          <Body holder={path} label={text.form.body} cue={i} />
        </>
      )}
      {type === 'fault' && (
        <>
          <Pick
            path={[...path, 'kind']}
            label={text.form.failure}
            value={typeof cue.kind === 'string' ? cue.kind : ''}
            options={[
              ['network-error', text.mocks.faults['network-error']],
              ['timeout', text.form.faultKinds.timeout],
              ['block', text.mocks.faults.block],
              ['cut-body', text.form.faultKinds['cut-body']],
            ]}
            onChange={(k) => reshape(path, refault(cue, k as FaultKind))}
          />
          {cue.kind === 'cut-body' && (
            <>
              <Num path={[...path, 'bytes']} label={text.form.bytes} />
              <Num path={[...path, 'status']} label={text.common.status} optional />
              <Body holder={path} label={text.form.body} />
            </>
          )}
        </>
      )}
      {type !== 'stream' && more}
      {e.note}
    </section>
  );
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** The methods (a list to tick, shown on a press) and, beside them, the address. */
function MethodsAndAddress({ children }: { children?: ReactNode }) {
  const { mock, set } = useForm();
  const raw = getIn(mock, ['match', 'methods']);
  const chosen = Array.isArray(raw) ? raw.filter((m): m is string => typeof m === 'string') : [];
  const all = [...METHODS, ...chosen.filter((m) => !METHODS.includes(m))];
  const e = useErr(['match', 'methods']);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const box = `${e.id}-box`;
  const flip = (m: string) => {
    const next = all.filter((x) => (x === m ? !chosen.includes(m) : chosen.includes(x)));
    set(['match', 'methods'], next.length === 0 ? undefined : next);
  };
  return (
    <>
      <div className="row pair top">
        <div className="field methods">
          <span id={`${e.id}-l`}>{text.form.methods}</span>
          <button ref={button} type="button" {...e.props} className="pick" aria-labelledby={`${e.id}-l ${e.id}`} aria-expanded={open} aria-controls={box} onClick={() => setOpen(!open)}>
            {chosen.length === 0 ? text.mocks.anyMethod : chosen.join(', ')}
            <OpenIcon open={open} />
          </button>
          {e.note}
        </div>
        {children}
      </div>
      <fieldset
        id={box}
        className="method-box"
        hidden={!open}
        onKeyDown={(ev) => {
          if (ev.key !== 'Escape') return;
          setOpen(false);
          button.current?.focus();
        }}
      >
        <legend className="sr-only">{text.form.methods}</legend>
        <p className="muted hint">{text.form.anyMethodHint}</p>
        <div className="row">
          {all.map((m) => (
            <label className="check" key={m}>
              <input type="checkbox" checked={chosen.includes(m)} onChange={() => flip(m)} />
              {m}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

const addressTypes = (): readonly (readonly [string, string])[] => [
  ['any', text.common.anyAddress],
  ['exact', text.form.addressTypes.exact],
  ['contains', text.common.contains],
  ['wildcard', text.form.addressTypes.wildcard],
  ['regex', text.form.addressTypes.regex],
  ['param', text.form.addressTypes.param],
];

/** The body condition (gh-51): one type at a time. A condition the form cannot show is only named. */
function BodyCondition({ type, onType }: { type: BodyMatch; onType(type: BodyMatch): void }) {
  const { mock, set, setBad } = useForm();
  const types = text.form.bodyTypes;
  const pickType = (next: string) => {
    if (next === 'kept') return;
    const to = next as Exclude<BodyMatch, 'kept'>;
    // The boxes of the old type go, and their mistakes with them; other mistakes stay.
    setBad('match.body.json', undefined);
    setBad('match.body.json.variables', undefined);
    onType(to);
    set(['match', 'body'], getIn(switchBodyMatch(mock, to), ['match', 'body']));
  };
  return (
    <>
      <Pick
        path={['match', 'body']}
        label={text.form.bodyMatch}
        value={type}
        options={[['any', types.any], ['graphql', types.graphql], ['json', types.json], ...(type === 'kept' ? [['kept', types.kept] as const] : [])]}
        onChange={pickType}
      />
      {type === 'kept' && <p className="muted">{text.form.bodyKept}</p>}
      {type === 'graphql' && (
        <>
          <Text path={['match', 'body', 'json', 'operationName']} label={text.form.operationName} />
          <JsonBox key="variables" path={['match', 'body', 'json', 'variables']} label={text.form.variables} optional />
        </>
      )}
      {type === 'json' && <JsonBox key="json" path={['match', 'body', 'json']} label={text.form.bodyHasJson} />}
    </>
  );
}

/** Which requests: methods and address, then how the address is matched and the scene, then the body. */
function Match({ children, bodyType, onBodyType }: { children?: ReactNode; bodyType: BodyMatch; onBodyType(type: BodyMatch): void }) {
  const { mock, reshape } = useForm();
  const url = getIn(mock, ['match', 'url']);
  const type = isRecord(url) && typeof url.type === 'string' ? url.type : 'any';
  return (
    <>
      <MethodsAndAddress>{type !== 'any' && <Text path={['match', 'url', 'value']} label={text.common.address} />}</MethodsAndAddress>
      <div className="row pair top">
        <Pick
          path={['match', 'url', 'type']}
          label={text.form.addressType}
          value={type}
          options={addressTypes()}
          onChange={(t) => reshape(['match', 'url'], t === 'any' ? undefined : { type: t, value: isRecord(url) && typeof url.value === 'string' ? url.value : '' })}
        />
        {children}
      </div>
      <BodyCondition type={bodyType} onType={onBodyType} />
    </>
  );
}

const ORDER = /^sequence\.(pick|after|count|counterBy)\b/;

function Sequence() {
  const { mock, set, update, reshape } = useForm();
  const seq = getIn(mock, ['sequence']);
  if (!isRecord(seq)) {
    return (
      <section className="sub" aria-labelledby="f-cues-h">
        <h3 id="f-cues-h">{text.form.answers}</h3>
        <p className="muted">{text.form.sendsOn}</p>
        <button type="button" className="secondary" onClick={() => reshape(['sequence'], { pick: 'order', cues: [{ type: 'response', status: 200, json: {} }] })}>
          {text.form.addCues}
        </button>
      </section>
    );
  }
  const cues = cuesOf(mock);
  const pick = typeof seq.pick === 'string' ? seq.pick : '';
  const picks = text.form.picks;
  const orderLine = foldLine([
    Object.hasOwn(picks, pick) && picks[pick as keyof typeof picks],
    usesRepeat(pick) && text.form.afters[seq.after === 'loop' || seq.after === 'real' ? seq.after : 'last'],
    text.form.countsIn[seq.count === 'tab' ? 'tab' : 'page'],
  ]);
  return (
    <section className="sub" aria-labelledby="f-cues-h">
      <h3 id="f-cues-h">{text.form.answers}</h3>
      {cues.map((_, i) => (
        <Cue key={i} i={i} count={cues.length} />
      ))}
      <div className="row">
        <button type="button" className="secondary" onClick={() => update(addCue)}>
          {text.form.addCue}
        </button>
      </div>
      <Fold title={text.form.orderTitle} summary={orderLine} owns={(p) => ORDER.test(p)}>
      <Pick
        path={['sequence', 'pick']}
        label={text.form.pickCue}
        value={pick}
        options={[
          ['order', text.form.picks.order],
          ['random', text.form.picks.random],
          ['call', text.form.picks.call],
          ['time', text.form.picks.time],
        ]}
        onChange={(v) => set(['sequence', 'pick'], v)}
      />
      {usesRepeat(pick) && (
        <Pick
          path={['sequence', 'after']}
          label={text.form.afterLast}
          value={typeof seq.after === 'string' ? seq.after : ''}
          options={[
            ['', text.form.afters.default],
            ['last', text.form.afters.last],
            ['loop', text.form.afters.loop],
            ['real', text.form.afters.real],
          ]}
          onChange={(v) => set(['sequence', 'after'], v === '' ? undefined : v)}
        />
      )}
      <Pick
        path={['sequence', 'count']}
        label={text.form.countCalls}
        value={typeof seq.count === 'string' ? seq.count : ''}
        options={[
          ['', text.form.counts.default],
          ['page', text.form.counts.page],
          ['tab', text.form.counts.tab],
        ]}
        onChange={(v) => set(['sequence', 'count'], v === '' ? undefined : v)}
      />
      <Text path={['sequence', 'counterBy']} label={text.form.counterBy} hint={text.form.counterByHint} optional />
        <button type="button" className="quiet" onClick={() => reshape(['sequence'], undefined)}>
          {text.form.removeAllCues}
        </button>
      </Fold>
    </section>
  );
}

const changeTypes = (): readonly (readonly [string, string])[] => [
  ['none', text.form.changeTypes.none],
  ['replace', text.form.changeTypes.replace],
  ['json-patch', text.form.changeTypes['json-patch']],
  ['merge-patch', text.form.changeTypes['merge-patch']],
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
        options={changeTypes()}
        onChange={(t) => reshape(path, t === 'none' ? undefined : t === 'replace' ? { type: t, text: '' } : t === 'json-patch' ? { type: t, ops: [] } : { type: t, patch: {} })}
      />
      {type === 'replace' && <Body holder={path} label={text.form.newBody} required />}
      {type === 'json-patch' && <JsonBox path={[...path, 'ops']} label={text.form.operations} />}
      {type === 'merge-patch' && <JsonBox path={[...path, 'patch']} label={text.form.patch} />}
    </>
  );
}

const ONLY_JSON = ['redirect', 'replaceUrl', 'query', 'headers'];

function Changes() {
  const { mock, update, fresh } = useForm();
  const request = mock.request;
  const response = mock.response;
  const changes = request !== undefined || response !== undefined;
  return (
    <Fold
      title={text.form.changesTitle}
      summary={changes ? foldLine([request !== undefined && text.form.requestChanged, response !== undefined && text.form.answerChanged]) : text.form.nothingChanged}
      owns={(p) => /^(request|response)\b/.test(p)}
      // Open when the mock is about it: it has no answers of its own, or was started with "Change what is sent".
      start={changes && (!!fresh || mock.sequence === undefined)}
    >
      <section className="sub" aria-labelledby="f-req-h">
        <h3 id="f-req-h">{text.common.changeSent}</h3>
        {isRecord(request) ? (
          <>
            <BodyChange path={['request', 'body']} label={text.form.requestBody} />
            {ONLY_JSON.some((k) => request[k] !== undefined) && <p className="muted">{text.form.otherRequestChanges}</p>}
          </>
        ) : (
          <button type="button" className="secondary" onClick={() => update((m) => setIn(m, ['request'], { body: { type: 'replace', text: '' } }) as J)}>
            {text.form.changeRequestBody}
          </button>
        )}
      </section>
      <section className="sub" aria-labelledby="f-res-h">
        <h3 id="f-res-h">{text.form.changeAnswer}</h3>
        {isRecord(response) ? (
          <>
            <Num path={['response', 'status']} label={text.form.newStatus} optional />
            <BodyChange path={['response', 'body']} label={text.form.answerBody} />
            {response.headers !== undefined && <p className="muted">{text.form.headerChanges}</p>}
          </>
        ) : (
          <button type="button" className="secondary" onClick={() => update((m) => setIn(m, ['response'], { status: 200 }) as J)}>
            {text.form.changeRealAnswer}
          </button>
        )}
      </section>
    </Fold>
  );
}

export interface FormProps {
  mock: J;
  /** `reshape`: a part changed shape, so mistakes held for the old parts go. */
  change(mock: J, reshape?: boolean): void;
  errors: readonly FieldError[];
  bad: Readonly<Record<string, Bad>>;
  setBad(path: string, bad: Bad | undefined): void;
  scenes: readonly SceneDef[];
  played?: number;
  fill?: Fill;
  /** The AI review's editor (#35): the scenario has no scene to pick. */
  hideScene?: boolean;
  fresh?: boolean;
  /** The type of the body condition shown (the editor holds it: a save judges by it). */
  bodyType: BodyMatch;
  onBodyType(type: BodyMatch): void;
}

/** The form: name, scene, methods, address, body condition, cues and their options, and body and status changes. */
export function Form({ mock, change, errors, bad, setBad, scenes, played, fill, hideScene, fresh, bodyType, onBodyType }: FormProps) {
  const set = (path: Path, value: unknown) => {
    let next = setIn(mock, path, value) as J;
    const last = path[path.length - 1];
    if (value === undefined && (last === 'from' || last === 'to')) {
      const parent = path.slice(0, -1);
      const at = getIn(next, parent);
      if (isRecord(at) && Object.keys(at).length === 0) next = setIn(next, parent, undefined) as J;
    }
    change(canonStreams(tidy(next)));
  };
  const sceneId = getIn(mock, ['sceneId']);
  const known = scenes.some((s) => s.id === sceneId);
  return (
    <Form_.Provider value={{ mock, set, update: (fn) => change(canonStreams(tidy(fn(mock))), true), reshape: (path, value) => change(canonStreams(tidy(setIn(mock, path, value) as J)), true), errors, bad, setBad, scenes, played, fill, fresh }}>
      <div className="stack form">
        <Text path={['name']} label={text.common.name} dir="auto" />
        <Match bodyType={bodyType} onBodyType={onBodyType}>
          {!hideScene && (
          <Pick
            path={['sceneId']}
            label={text.common.scene}
            value={typeof sceneId === 'string' ? sceneId : ''}
            options={[['', text.common.noScene], ...scenes.map((s): [string, string] => [s.id, s.name]), ...(typeof sceneId === 'string' && !known ? [[sceneId, text.form.missing({ id: sceneId })] as [string, string]] : [])]}
            onChange={(v) => set(['sceneId'], v === '' ? undefined : v)}
          />
          )}
        </Match>
        <Sequence />
        <Changes />
      </div>
    </Form_.Provider>
  );
}
