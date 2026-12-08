import { useRef, useState } from 'react';
import { tooBig, TOO_BIG_MESSAGE } from '@stubstage/core/format';
import { readOpenApi, toMockFile, type OpenApiFile } from '@stubstage/core/openapi';
import { fetchRemote, groupEndpoints } from '../../shared/openapi-remote';
import { store } from '../../shared/store';
import { en } from '../../shared/text/en';

type Problem = { path: string; message: string };
interface Loaded {
  text: string;
  file: OpenApiFile;
  /** Remote `$ref`s waiting for a choice. */
  asking: boolean;
  failed: { url: string; reason: string }[];
}

const allIds = (f: OpenApiFile) => new Set(f.endpoints.map((e) => e.id));

/** "Import an API file": an OpenAPI / Swagger file or pasted text, then a picker of endpoints that become mocks (switched off, in a new scene). */
export function ImportOpenApi() {
  const [loaded, setLoaded] = useState<Loaded>();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [problems, setProblems] = useState<Problem[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const input = useRef<HTMLInputElement>(null);

  const start = (source: string) => {
    setDone(undefined);
    setLoaded(undefined);
    const r = readOpenApi(source);
    if (!r.ok) return setProblems(r.errors);
    setProblems([]);
    setPicked(allIds(r.file));
    setLoaded({ text: source, file: r.file, asking: r.file.remoteRefs.length > 0, failed: [] });
  };

  const openFile = async (f: File | undefined) => {
    setDone(undefined);
    setLoaded(undefined);
    if (!f) return setProblems([]);
    if (tooBig(f.size)) return setProblems([{ path: en.share.pathFile, message: TOO_BIG_MESSAGE }]);
    start(await f.text());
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
    setLoaded({ text: loaded.text, file: r.file, asking: false, failed: got.failed });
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
    setProblems([]);
    setDone(en.openapi.created(incoming.mocks.length, loaded.file.title));
    setLoaded(undefined);
    setText('');
    if (input.current) input.current.value = '';
  };

  const file = loaded?.file;
  return (
    <section aria-labelledby="openapi-title" className="stack">
      <h2 id="openapi-title">{en.openapi.heading}</h2>
      <p className="muted">{en.openapi.intro}</p>
      <label className="field">
        {en.openapi.file} <input ref={input} type="file" accept=".json,.yaml,.yml" onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            void openFile(f);
          }} />
      </label>
      <div className="field">
        <label htmlFor="openapi-text">{en.openapi.pasteLabel}</label>
        <textarea id="openapi-text" className="box" rows={6} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <div className="row">
        <button className="secondary" disabled={text.trim() === ''} onClick={() => start(text)}>
          {en.openapi.read}
        </button>
      </div>
      {problems.length > 0 && (
        <ul role="alert" className="notice bad">
          {problems.slice(0, 50).map((p, i) => (
            <li key={i}>
              {p.path}: {p.message}
            </li>
          ))}
        </ul>
      )}
      {loaded && file && loaded.asking && (
        <div className="notice stack" role="group" aria-labelledby="openapi-remote">
          <h3 id="openapi-remote">{en.openapi.remoteTitle}</h3>
          <p>{en.openapi.remoteHelp}</p>
          <ul>
            {file.remoteRefs.map((u) => (
              <li key={u}>{u}</li>
            ))}
          </ul>
          <div className="row">
            <button disabled={busy} onClick={() => void load()}>
              {busy ? en.openapi.loading : en.openapi.load}
            </button>
            <button className="secondary" disabled={busy} onClick={skip}>
              {en.openapi.skip}
            </button>
          </div>
        </div>
      )}
      {loaded && file && !loaded.asking && (
        <div className="stack">
          <p role="status">
            <strong>{en.openapi.summary(file.title, file.version, file.format, file.syntax)}</strong>
          </p>
          {loaded.failed.length > 0 && (
            <div className="notice">
              <h3>{en.openapi.failedTitle}</h3>
              <ul>
                {loaded.failed.map((f) => (
                  <li key={f.url}>
                    {f.url}: {f.reason}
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
                  <li key={u}>{u}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="muted">{en.openapi.pickerHelp}</p>
          {groupEndpoints(file.endpoints).map((g) => {
            const name = g.tag ?? en.openapi.groupNone;
            const ids = g.endpoints.map((e) => e.id);
            return (
              <fieldset key={name} className="stack">
                <legend>{name}</legend>
                <div className="row">
                  <button className="secondary" onClick={() => toggle(ids, true)} aria-label={en.openapi.selectAll(name)}>
                    {en.openapi.selectAll(name)}
                  </button>
                  <button className="secondary" onClick={() => toggle(ids, false)} aria-label={en.openapi.selectNone(name)}>
                    {en.openapi.selectNone(name)}
                  </button>
                </div>
                <ul className="plain">
                  {g.endpoints.map((e) => (
                    <li key={e.id} className="mock">
                      <label className="row">
                        <input type="checkbox" checked={picked.has(e.id)} onChange={(ev) => toggle([e.id], ev.target.checked)} aria-label={en.openapi.pick(e.method, e.path)} />
                        <span className="chip">{e.method}</span> <span className="mono">{e.path}</span> <span className="muted">{e.name}</span>
                      </label>
                      {e.statuses.length > 0 && (
                        <span className="row">
                          {e.statuses.map((s) => (
                            <span key={s} className={s < 300 ? 'chip ok' : s >= 400 ? 'chip bad' : 'chip'}>
                              {s}
                            </span>
                          ))}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </fieldset>
            );
          })}
          <div className="row">
            <button disabled={picked.size === 0} onClick={() => void create()}>
              {en.openapi.create(picked.size)}
            </button>
          </div>
        </div>
      )}
      {done && (
        <p role="status" className="notice ok">
          {done}
        </p>
      )}
    </section>
  );
}
