import type { SceneDef } from '@stubstage/core/format';
import {
  addCue, bodyKindOf, copyCue, cuesOf, deleteCue, getIn, isRecord, moveCue, refault, retypeCue, setIn, tidy, usesCalls, usesRepeat, usesTime, usesWeight, withBody,
  type BodyKind, type CueKind, type FaultKind, type FieldError, type J, type Path,
} from '../../shared/editor';
import { canonStreams } from '../../shared/stream-editor';
import { en } from '../../shared/text/en';
import { applyFill, fillSchema } from '../../shared/sample-fill';
import { Area, Form_, Headers, idOf, JsonBox, Num, Pick, Text, useErr, useForm, type Fill } from './fields';
import { FillMenu } from './FillMenu';
import { StreamBody, StreamHead } from './Stream';

const BODY_OPTIONS: readonly (readonly [string, string])[] = [
  ['json', en.form.json],
  ['text', en.common.text],
  ['base64', en.common.base64],
];

/**
 * One body of kind json, text or base64 held directly in `holder` (a cue, or a "replace" change).
 * `cue`: a response cue; with a kept API file that lists a schema for its status, "Fill body" fills it (issue 27).
 */
function Body({ holder, label, required, cue }: { holder: Path; label: string; required?: boolean; cue?: number }) {
  const { mock, reshape, update, fill } = useForm();
  const value = getIn(mock, holder);
  const kind = bodyKindOf(value);
  const options: readonly (readonly [string, string])[] = [...(required && kind !== 'none' ? [] : [['none', required ? en.form.chooseKind : en.form.noBody] as const]), ...BODY_OPTIONS];
  const schema = fill && cue !== undefined ? fillSchema(mock, fill.endpoints, cue) : undefined;
  return (
    <>
      {schema && fill && cue !== undefined && (
        <FillMenu title={label} schema={schema} seed={fill.seed} setSeed={fill.setSeed} onPick={(item) => update((m) => applyFill(m, cue, item.result.bodies))} body={isRecord(value) ? value.json : undefined} />
      )}
      <Pick path={[...holder, 'body-kind']} label={en.form.bodyKind(label)} value={kind} options={options} onChange={(k) => reshape(holder, withBody(isRecord(value) ? value : {}, k as BodyKind))} />
      {kind === 'json' && <JsonBox path={[...holder, 'json']} label={en.form.bodyJson(label)} />}
      {kind === 'text' && <Area path={[...holder, 'text']} label={en.form.bodyText(label)} />}
      {kind === 'base64' && <Area path={[...holder, 'base64']} label={en.form.bodyBase64(label)} />}
    </>
  );
}

function Range({ path, label }: { path: Path; label: string }) {
  return (
    <div className="row pair">
      <Num path={[...path, 'from']} label={en.form.rangeFrom(label)} optional />
      <Num path={[...path, 'to']} label={en.form.rangeTo(label)} optional />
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
        label={en.form.delay}
        value={kind}
        options={[
          ['none', en.form.noDelay],
          ['fixed', en.form.fixed],
          ['range', en.form.random],
        ]}
        onChange={(k) => reshape(path, k === 'none' ? undefined : k === 'fixed' ? 0 : { min: 0, max: 0 })}
      />
      {kind === 'fixed' && <Num path={path} label={en.form.delayMs} empty={0} optional />}
      {kind === 'range' && (
        <div className="row pair">
          <Num path={[...path, 'min']} label={en.form.delayFrom} empty={0} optional />
          <Num path={[...path, 'max']} label={en.form.delayTo} empty={0} optional />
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
        <h4 id={`${idOf(path)}-h`}>{en.form.cueHeading(i + 1)}</h4>
        {last && <span className="chip cue">{en.form.lastPlayed}</span>}
      </div>
      <Pick
        path={[...path, 'type']}
        label={en.form.cueType}
        value={type}
        options={[
          ['response', en.form.cueTypes.response],
          ['fault', en.form.cueTypes.fault],
          ['real', en.form.cueTypes.real],
          ['stream', en.form.cueTypes.stream],
        ]}
        onChange={(t) => reshape(path, retypeCue(cue, t as CueKind))}
      />
      {type === 'stream' && <StreamHead path={path} cue={cue} i={i} />}
      <Delay cue={path} />
      {usesRepeat(pick) && <Num path={[...path, 'repeat']} label={en.form.repeat} optional />}
      {usesWeight(pick) && <Num path={[...path, 'weight']} label={en.form.weight} optional />}
      {usesCalls(pick) && <Range path={[...path, 'calls']} label={en.form.calls} />}
      {usesTime(pick) && <Range path={[...path, 'time']} label={en.form.timeMs} />}
      {type === 'stream' && <StreamBody path={path} cue={cue} />}
      {type === 'response' && (
        <>
          <Num path={[...path, 'status']} label={en.common.status} />
          <Headers path={[...path, 'headers']} label={en.common.headers} />
          <Body holder={path} label={en.form.body} cue={i} />
        </>
      )}
      {type === 'fault' && (
        <>
          <Pick
            path={[...path, 'kind']}
            label={en.form.failure}
            value={typeof cue.kind === 'string' ? cue.kind : ''}
            options={[
              ['network-error', en.form.faultKinds['network-error']],
              ['timeout', en.form.faultKinds.timeout],
              ['block', en.form.faultKinds.block],
              ['cut-body', en.form.faultKinds['cut-body']],
            ]}
            onChange={(k) => reshape(path, refault(cue, k as FaultKind))}
          />
          {cue.kind === 'cut-body' && (
            <>
              <Num path={[...path, 'bytes']} label={en.form.bytes} />
              <Num path={[...path, 'status']} label={en.common.status} optional />
              <Headers path={[...path, 'headers']} label={en.common.headers} />
              <Body holder={path} label={en.form.body} />
            </>
          )}
        </>
      )}
      {e.note}
      <div className="mock-actions">
        <button type="button" className="secondary small" aria-label={en.form.cueUp(i + 1)} disabled={i === 0} onClick={() => update((m) => moveCue(m, i, -1))}>
          {en.common.up}
        </button>
        <button type="button" className="secondary small" aria-label={en.form.cueDown(i + 1)} disabled={i === count - 1} onClick={() => update((m) => moveCue(m, i, 1))}>
          {en.common.down}
        </button>
        <button type="button" className="secondary small" aria-label={en.form.cueCopy(i + 1)} onClick={() => update((m) => copyCue(m, i))}>
          {en.common.copy}
        </button>
        <button type="button" className="secondary small" aria-label={en.form.cueDelete(i + 1)} disabled={count <= 1} onClick={() => update((m) => deleteCue(m, i))}>
          {en.common.delete}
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
      <legend>{en.form.methods}</legend>
      <p className="muted hint">{en.form.anyMethodHint}</p>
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
  ['any', en.form.addressTypes.any],
  ['exact', en.form.addressTypes.exact],
  ['contains', en.form.addressTypes.contains],
  ['wildcard', en.form.addressTypes.wildcard],
  ['regex', en.form.addressTypes.regex],
  ['param', en.form.addressTypes.param],
];

function Address() {
  const { mock, reshape } = useForm();
  const url = getIn(mock, ['match', 'url']);
  const type = isRecord(url) && typeof url.type === 'string' ? url.type : 'any';
  return (
    <>
      <Pick
        path={['match', 'url', 'type']}
        label={en.form.addressType}
        value={type}
        options={ADDRESS_TYPES}
        onChange={(t) => reshape(['match', 'url'], t === 'any' ? undefined : { type: t, value: isRecord(url) && typeof url.value === 'string' ? url.value : '' })}
      />
      {type !== 'any' && <Text path={['match', 'url', 'value']} label={en.common.address} />}
    </>
  );
}

function Sequence() {
  const { mock, set, update, reshape } = useForm();
  const seq = getIn(mock, ['sequence']);
  if (!isRecord(seq)) {
    return (
      <section className="sub" aria-labelledby="f-cues-h">
        <h3 id="f-cues-h">{en.form.answers}</h3>
        <p className="muted">{en.form.sendsOn}</p>
        <button type="button" className="secondary" onClick={() => reshape(['sequence'], { pick: 'order', cues: [{ type: 'response', status: 200, json: {} }] })}>
          {en.form.addCues}
        </button>
      </section>
    );
  }
  const cues = cuesOf(mock);
  const pick = typeof seq.pick === 'string' ? seq.pick : '';
  return (
    <section className="sub" aria-labelledby="f-cues-h">
      <h3 id="f-cues-h">{en.form.answers}</h3>
      <Pick
        path={['sequence', 'pick']}
        label={en.form.pickCue}
        value={pick}
        options={[
          ['order', en.form.picks.order],
          ['random', en.form.picks.random],
          ['call', en.form.picks.call],
          ['time', en.form.picks.time],
        ]}
        onChange={(v) => set(['sequence', 'pick'], v)}
      />
      {usesRepeat(pick) && (
        <Pick
          path={['sequence', 'after']}
          label={en.form.afterLast}
          value={typeof seq.after === 'string' ? seq.after : ''}
          options={[
            ['', en.form.afters.default],
            ['last', en.form.afters.last],
            ['loop', en.form.afters.loop],
            ['real', en.form.afters.real],
          ]}
          onChange={(v) => set(['sequence', 'after'], v === '' ? undefined : v)}
        />
      )}
      <Pick
        path={['sequence', 'count']}
        label={en.form.countCalls}
        value={typeof seq.count === 'string' ? seq.count : ''}
        options={[
          ['', en.form.counts.default],
          ['page', en.form.counts.page],
          ['tab', en.form.counts.tab],
        ]}
        onChange={(v) => set(['sequence', 'count'], v === '' ? undefined : v)}
      />
      <Text path={['sequence', 'counterBy']} label={en.form.counterBy} hint={en.form.counterByHint} optional />
      {cues.map((_, i) => (
        <Cue key={i} i={i} count={cues.length} />
      ))}
      <div className="row">
        <button type="button" className="secondary" onClick={() => update(addCue)}>
          {en.form.addCue}
        </button>
        <button type="button" className="quiet" onClick={() => reshape(['sequence'], undefined)}>
          {en.form.removeAllCues}
        </button>
      </div>
    </section>
  );
}

const CHANGE_TYPES: readonly (readonly [string, string])[] = [
  ['none', en.form.changeTypes.none],
  ['replace', en.form.changeTypes.replace],
  ['json-patch', en.form.changeTypes['json-patch']],
  ['merge-patch', en.form.changeTypes['merge-patch']],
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
      {type === 'replace' && <Body holder={path} label={en.form.newBody} required />}
      {type === 'json-patch' && <JsonBox path={[...path, 'ops']} label={en.form.operations} />}
      {type === 'merge-patch' && <JsonBox path={[...path, 'patch']} label={en.form.patch} />}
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
        <h3 id="f-req-h">{en.form.changeSent}</h3>
        {isRecord(request) ? (
          <>
            <BodyChange path={['request', 'body']} label={en.form.requestBody} />
            {ONLY_JSON.some((k) => request[k] !== undefined) && <p className="muted">{en.form.otherRequestChanges}</p>}
          </>
        ) : (
          <button type="button" className="secondary" onClick={() => update((m) => setIn(m, ['request'], { body: { type: 'replace', text: '' } }) as J)}>
            {en.form.changeRequestBody}
          </button>
        )}
      </section>
      <section className="sub" aria-labelledby="f-res-h">
        <h3 id="f-res-h">{en.form.changeAnswer}</h3>
        {isRecord(response) ? (
          <>
            <Num path={['response', 'status']} label={en.form.newStatus} optional />
            <BodyChange path={['response', 'body']} label={en.form.answerBody} />
            {response.headers !== undefined && <p className="muted">{en.form.headerChanges}</p>}
          </>
        ) : (
          <button type="button" className="secondary" onClick={() => update((m) => setIn(m, ['response'], { status: 200 }) as J)}>
            {en.form.changeRealAnswer}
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
  fill?: Fill;
  /** The AI review's editor (#35): the scenario has no scene to pick. */
  hideScene?: boolean;
}

/** The form: name, scene, methods, address, cues and their options, and body and status changes. */
export function Form({ mock, change, errors, bad, setBad, scenes, played, fill, hideScene }: FormProps) {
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
    <Form_.Provider value={{ mock, set, update: (fn) => change(canonStreams(tidy(fn(mock))), true), reshape: (path, value) => change(canonStreams(tidy(setIn(mock, path, value) as J)), true), errors, bad, setBad, scenes, played, fill }}>
      <div className="stack form">
        <Text path={['name']} label={en.common.name} />
        {!hideScene && (
        <Pick
          path={['sceneId']}
          label={en.common.scene}
          value={typeof sceneId === 'string' ? sceneId : ''}
          options={[['', en.common.noScene], ...scenes.map((s): [string, string] => [s.id, s.name]), ...(typeof sceneId === 'string' && !known ? [[sceneId, en.form.missing(sceneId)] as [string, string]] : [])]}
          onChange={(v) => set(['sceneId'], v === '' ? undefined : v)}
        />
        )}
        <Methods />
        <Address />
        <Sequence />
        <Changes />
      </div>
    </Form_.Provider>
  );
}
