import { useEffect, useRef, useState, type ClipboardEvent } from 'react';
import { tooBig, TOO_BIG_MESSAGE } from '@stubstage/core/format';
import { readOpenApi, toMockFile, type OpenApiEndpoint, type OpenApiFile } from '@stubstage/core/openapi';
import { DropFile } from '../../shared/DropFile';
import { fetchRemote, groupEndpoints } from '../../shared/openapi-remote';
import { explain, extraName, remoteUsers } from '../../shared/openapi-view';
import { store } from '../../shared/store';
import { en } from '../../shared/text/en';

type Problem = { path: string; message: string };
type Source = 'file' | 'text';
interface Loaded {
  /** File name, or "Pasted text". */
  name: string;
  text: string;
  file: OpenApiFile;
  /** Remote `$ref`s waiting for a choice. */
  asking: boolean;
  failed: { url: string; reason: string }[];
}

const allIds = (f: OpenApiFile) => new Set(f.endpoints.map((e) => e.id));
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);
const chipClass = (s: number) => (s < 300 ? 'chip ok' : s >= 400 ? 'chip bad' : 'chip');

function FileIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true" className="card-icon">
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** The error box: a title, why, what to do; several problems as a short list inside the box. */
function ProblemBox({ problems, source }: { problems: Problem[]; source: Source }) {
  const x = explain(problems, source === 'text');
  return (
    <div role="alert" className="notice bad problem">
      <strong>{x.title}</strong>
      {x.lines.map((l) => (
        <span key={l}>{l}</span>
      ))}
      {x.where && (
        <span className="where">
          <span className="strong">{en.openapi.where}</span>
          <span className="mono">{x.where}</span>
        </span>
      )}
      {x.list.length > 0 && (
        <ul>
          {x.list.map((p, i) => (
            <li key={i}>
              {p.message}
              {p.where && (
                <>
                  {' '}
                  <span className="mono">{p.where}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <span>{x.fix}</span>
    </div>
  );
}

function Row({ e, picked, onToggle }: { e: OpenApiEndpoint; picked: boolean; onToggle: (on: boolean) => void }) {
  const extra = extraName(e);
  return (
    <li>
      <label className="ep">
        <input type="checkbox" checked={picked} onChange={(ev) => onToggle(ev.target.checked)} aria-label={en.openapi.pick(e.method, e.path)} />
        <span className="ep-main">
          <span className="mono ep-path">
            {e.method} {e.path}
          </span>
          {extra && <span className="muted ep-name">{extra}</span>}
        </span>
        {e.statuses.length > 0 && (
          <span className="ep-chips">
            {e.statuses.map((s) => (
              <span key={s} className={chipClass(s)}>
                {s}
              </span>
            ))}
          </span>
        )}
      </label>
    </li>
  );
}

/** "Import an API file": an OpenAPI / Swagger file or pasted text, then a picker of endpoints that become mocks (switched off, in a new scene). */
export function ImportOpenApi() {
  const [loaded, setLoaded] = useState<Loaded>();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [problems, setProblems] = useState<Problem[]>([]);
  const [source, setSource] = useState<Source>('file');
  const [text, setText] = useState('');
  const [pasting, setPasting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const section = useRef<HTMLElement>(null);
  /** Set by "Paste file text": the box takes focus once it shows. */
  const focusBox = useRef(false);

  useEffect(() => {
    if (focusBox.current && pasting) box.current?.focus();
    focusBox.current = false;
  }, [pasting]);

  const start = (src: string, from: Source, name: string) => {
    setDone(undefined);
    setLoaded(undefined);
    setSource(from);
    const r = readOpenApi(src);
    if (!r.ok) return setProblems(r.errors);
    setProblems([]);
    setPicked(allIds(r.file));
    setLoaded({ name, text: src, file: r.file, asking: r.file.remoteRefs.length > 0, failed: [] });
  };

  const openFile = async (f: File | undefined) => {
    setDone(undefined);
    setLoaded(undefined);
    setSource('file');
    if (!f) return setProblems([]);
    if (tooBig(f.size)) return setProblems([{ path: en.share.pathFile, message: TOO_BIG_MESSAGE }]);
    start(await f.text(), 'file', f.name);
  };

  /** ⌘V / Ctrl+V while the section has focus: read the pasted text (a text field keeps its own paste). */
  const onPaste = (e: ClipboardEvent<HTMLElement>) => {
    if (loaded || busy) return;
    if (e.target instanceof HTMLElement && e.target.closest('textarea, input')) return;
    const got = e.clipboardData.getData('text');
    if (got.trim() === '') return;
    e.preventDefault();
    setText(got);
    setPasting(true);
    start(got, 'text', en.openapi.pasted);
  };

  const clear = () => {
    setLoaded(undefined);
    setProblems([]);
    setDone(undefined);
    setText('');
    setPasting(false);
    if (input.current) input.current.value = '';
    section.current?.focus();
  };

  const skip = () => loaded && setLoaded({ ...loaded, asking: false });

  const load = async () => {
    if (!loaded) return;
    setBusy(true);
    const got = await fetchRemote(loaded.file.remoteRefs);
    const r = readOpenApi(loaded.text, { remote: got.texts });
    setBusy(false);
    if (!r.ok) return (setProblems(r.errors), setLoaded(undefined));
    setPicked(allIds(r.file));
    setLoaded({ ...loaded, file: r.file, asking: false, failed: got.failed });
  };

  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setPicked(next);
  };

  const create = async () => {
    if (!loaded) return;
    const incoming = toMockFile(loaded.file, [...picked]);
    const current = await store().read();
    if (!current.ok) return setProblems([{ path: en.share.pathFile, message: en.openapi.saved }]);
    const r = await store().importFile(current.value, incoming, {});
    if (!r.ok) return setProblems([{ path: en.share.pathFile, message: r.error.message }]);
    clear();
    setDone(en.openapi.created(incoming.mocks.length, loaded.file.title));
  };

  const file = loaded?.file;
  const asking = !!loaded?.asking;
  const users = file && asking ? remoteUsers(file.endpoints) : [];
  const allOn = !!file && file.endpoints.every((e) => picked.has(e.id));
  return (
    <section ref={section} aria-labelledby="openapi-title" className="stack openapi" tabIndex={-1} onPaste={onPaste}>
      <h2 id="openapi-title">{en.openapi.heading}</h2>
      {!loaded && (
        <>
          <p className="muted">{en.openapi.intro}</p>
          <DropFile label={en.openapi.file} prompt={en.openapi.drop} accept=".json,.yaml,.yml" inputRef={input} onFile={(f) => void openFile(f)} />
          {pasting ? (
            <div className="field">
              <label htmlFor="openapi-text">{en.openapi.pasteLabel}</label>
              <textarea id="openapi-text" ref={box} className="paste-box" rows={10} spellCheck={false} value={text} aria-invalid={problems.length > 0 && source === 'text' ? true : undefined} onChange={(e) => setText(e.target.value)} />
              <div className="row">
                <button disabled={text.trim() === ''} onClick={() => start(text, 'text', en.openapi.pasted)}>
                  {en.openapi.read}
                </button>
              </div>
            </div>
          ) : (
            <div className="row">
              <button
                className="secondary"
                onClick={() => {
                  focusBox.current = true;
                  setPasting(true);
                }}
              >
                {en.openapi.pasteOpen}
              </button>
            </div>
          )}
          <p className="muted hint">{en.openapi.pasteHint(isMac())}</p>
        </>
      )}
      {problems.length > 0 && <ProblemBox problems={problems} source={source} />}
      {loaded && file && (
        <div className="file-card">
          <FileIcon />
          <span className="grow" role="status">
            <strong>{loaded.name}</strong>
            <span className="muted">{en.openapi.about(file.title, file.version)}</span>
            <span className="muted">{en.openapi.facts(file.format, file.syntax, asking ? undefined : file.endpoints.length)}</span>
          </span>
          <button className="icon ghost" aria-label={en.openapi.remove} onClick={clear}>
            <CloseIcon />
          </button>
        </div>
      )}
      {loaded && file && asking && (
        <>
          <div className="notice bad problem" role="group" aria-labelledby="openapi-remote">
            <strong id="openapi-remote">{en.openapi.remoteTitle(file.remoteRefs.length)}</strong>
            <span>{en.openapi.remoteHelp}</span>
            <ul className="plain urls">
              {file.remoteRefs.map((u) => (
                <li key={u} className="mono">
                  {u}
                </li>
              ))}
            </ul>
          </div>
          {users.length > 0 && (
            <div className="stack tight-s">
              <h3>{en.openapi.ifSkip}</h3>
              <p className="muted">{en.openapi.ifSkipHelp(users.length)}</p>
              <ul className="plain" aria-label={en.openapi.ifSkip}>
                {users.map((u) => (
                  <li key={u.endpoint.id} className="ep">
                    <span className="ep-main">
                      <span className="mono ep-path">
                        {u.endpoint.method} {u.endpoint.path}
                      </span>
                    </span>
                    <span className="ep-chips">
                      {u.files.map((f) => (
                        <span key={f} className="chip">
                          {en.openapi.uses(f)}
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {loaded && file && !asking && (
        <>
          {loaded.failed.length > 0 && (
            <div className="notice">
              <h3>{en.openapi.failedTitle}</h3>
              <ul>
                {loaded.failed.map((f) => (
                  <li key={f.url}>
                    <span className="mono">{f.url}</span>: {f.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {file.skippedRemote.length > 0 && (
            <div className="notice">
              <h3>{en.openapi.skippedTitle}</h3>
              <ul>
                {file.skippedRemote.map((u) => (
                  <li key={u} className="mono">
                    {u}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="pick-head">
            <strong>{en.openapi.pickTitle}</strong>
            <button className="link" onClick={() => toggle([...allIds(file)], !allOn)}>
              {allOn ? en.openapi.none : en.openapi.all}
            </button>
          </div>
          {groupEndpoints(file.endpoints).map((g, i) => {
            const name = g.tag ?? en.openapi.groupNone;
            const ids = g.endpoints.map((e) => e.id);
            const on = ids.every((id) => picked.has(id));
            const head = `openapi-group-${i}`;
            return (
              <div key={name} role="group" aria-labelledby={head} className="pgroup">
                <div className="pick-head">
                  <h3 id={head}>{name}</h3>
                  <button className="link" aria-label={on ? en.openapi.selectNone(name) : en.openapi.selectAll(name)} onClick={() => toggle(ids, !on)}>
                    {on ? en.openapi.none : en.openapi.all}
                  </button>
                </div>
                <ul className="plain">
                  {g.endpoints.map((e) => (
                    <Row key={e.id} e={e} picked={picked.has(e.id)} onToggle={(v) => toggle([e.id], v)} />
                  ))}
                </ul>
              </div>
            );
          })}
          <p className="muted hint">{en.openapi.pickerHelp}</p>
        </>
      )}
      {done && (
        <p role="status" className="notice ok">
          {done}
        </p>
      )}
      {loaded && asking && (
        <div className="p-foot sheet-foot">
          <button className="secondary" disabled={busy} onClick={skip}>
            {en.openapi.skip}
          </button>
          <button disabled={busy} onClick={() => void load()}>
            {busy ? en.openapi.loading : en.openapi.load}
          </button>
        </div>
      )}
      {loaded && !asking && (
        <div className="p-foot sheet-foot">
          {picked.size === 0 && (
            <p id="openapi-pick-one" className="muted hint">
              {en.openapi.pickOne}
            </p>
          )}
          <button disabled={picked.size === 0} aria-describedby={picked.size === 0 ? 'openapi-pick-one' : undefined} onClick={() => void create()}>
            {en.openapi.create(picked.size)}
          </button>
        </div>
      )}
    </section>
  );
}
