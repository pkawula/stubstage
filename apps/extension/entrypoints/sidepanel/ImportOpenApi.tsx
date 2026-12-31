import { useEffect, useRef } from 'react';
import type { OpenApiEndpoint } from '@stubstage/core/openapi';
import { groupEndpoints } from '../../shared/openapi-remote';
import type { Done } from '../../shared/import-done';
import { extraName, remoteUsers } from '../../shared/openapi-view';
import { chipClass, CloseIcon, ExplainedBox, FileIcon, PathText, type Problem } from './import-parts';
import type { OpenApiImport } from './openapi-import';
import { text } from '../../shared/text/text';
import { openapiAbout, openapiFacts } from '../../shared/text/compose';

function Row({ e, picked, onToggle }: { e: OpenApiEndpoint; picked: boolean; onToggle: (on: boolean) => void }) {
  const extra = extraName(e);
  // OpenAPI 3.2 streamed response (issue 25): it becomes a stream cue.
  const stream = e.responses.find((r) => r.stream)?.stream;
  return (
    <li>
      <label className="ep">
        <input type="checkbox" checked={picked} onChange={(ev) => onToggle(ev.target.checked)} aria-label={text.openapi.pick({ method: e.method, path: e.path })} />
        <span className="ep-main">
          <PathText method={e.method} path={e.path} />
          {extra && <span className="muted ep-name">{extra}</span>}
        </span>
        {(e.statuses.length > 0 || stream) && (
          <span className="ep-chips">
            {stream && <span className="chip cue">{text.openapi.stream({ format: stream.format })}</span>}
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

/** An API file (#24): the file card, the remote-ref question, the endpoint picker and "Import N endpoints". State: `useOpenApiImport`. */
export function ImportOpenApi({
  api,
  onClear,
  onFail,
  onDone,
}: {
  api: OpenApiImport;
  onClear: () => void;
  onFail: (p: Problem[]) => void;
  onDone: (done: Done) => void;
}) {
  const { loaded, picked, busy } = api;
  const root = useRef<HTMLDivElement>(null);
  // "Skip them" / "Load them" go away with the question: focus goes to the first endpoint, else the Import button, else the card (#92).
  const answered = useRef(false);
  const asking = !!loaded?.asking;
  useEffect(() => {
    if (asking || !answered.current) return;
    answered.current = false;
    const r = root.current;
    (r?.querySelector<HTMLElement>('.pgroup input[type="checkbox"]') ?? r?.querySelector<HTMLElement>('.sheet-foot button:not(:disabled)') ?? r?.querySelector<HTMLElement>('h3.card-title'))?.focus();
  }, [asking]);
  const load = async () => {
    answered.current = true;
    const errors = await api.load();
    if (errors) onFail(errors);
  };
  const create = async () => {
    const done = await api.create();
    if (done) onDone(done);
  };
  const toggle = api.toggle;
  const allIds = (f: NonNullable<typeof loaded>['file']) => f.endpoints.map((e) => e.id);
  const file = loaded?.file;
  const users = file && asking ? remoteUsers(file.endpoints) : [];
  const allOn = !!file && file.endpoints.every((e) => picked.has(e.id));
  const skip = () => {
    answered.current = true;
    api.skip();
  };
  const none = picked.size === 0 && !api.check;
  const clear = onClear;
  if (!loaded || !file) return null;
  return (
    <div ref={root} className="stack flow">
      <div className="file-card">
        <FileIcon />
        <div className="grow" role="status">
          <h3 className="card-title" tabIndex={-1}>
            {loaded.name}
          </h3>
          <span className="muted">{openapiAbout(file.title, file.version)}</span>
          <span className="muted">{openapiFacts(file.format, file.syntax, asking ? undefined : file.endpoints.length)}</span>
        </div>
        <button className="icon ghost" aria-label={text.openapi.remove} onClick={clear}>
          <CloseIcon />
        </button>
      </div>
      {asking && (
        <>
          <div className="notice bad problem" role="group" aria-labelledby="openapi-remote">
            <strong id="openapi-remote">{text.openapi.remoteTitle({ n: file.remoteRefs.length })}</strong>
            <span>{text.openapi.remoteHelp}</span>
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
              <h3>{text.openapi.ifSkip}</h3>
              <p className="muted">{text.openapi.ifSkipHelp({ n: users.length })}</p>
              <ul className="plain" aria-label={text.openapi.ifSkip}>
                {users.map((u) => (
                  <li key={u.endpoint.id} className="ep">
                    <span className="ep-main">
                      <PathText method={u.endpoint.method} path={u.endpoint.path} />
                    </span>
                    <span className="ep-chips">
                      {u.files.map((f) => (
                        <span key={f} className="chip">
                          {text.openapi.uses({ file: f })}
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
      {!asking && (
        <>
          {loaded.failed.length > 0 && (
            <div className="notice">
              <h3>{text.openapi.failedTitle}</h3>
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
              <h3>{text.openapi.skippedTitle}</h3>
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
            <strong>{text.openapi.pickTitle}</strong>
            <button className="link" onClick={() => toggle(allIds(file), !allOn)}>
              {allOn ? text.openapi.none : text.openapi.all}
            </button>
          </div>
          {groupEndpoints(file.endpoints).map((g, i) => {
            const name = g.tag ?? text.openapi.groupNone;
            const ids = g.endpoints.map((e) => e.id);
            const on = ids.every((id) => picked.has(id));
            const head = `openapi-group-${i}`;
            return (
              <div key={name} role="group" aria-labelledby={head} className="pgroup">
                <div className="pick-head">
                  <h3 id={head}>{name}</h3>
                  <button className="link" aria-label={on ? text.openapi.selectNone({ g: name }) : text.openapi.selectAll({ g: name })} onClick={() => toggle(ids, !on)}>
                    {on ? text.openapi.none : text.openapi.all}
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
          <p className="muted hint">{text.openapi.pickerHelp}</p>
          <label className="ep check-mine">
            <input type="checkbox" checked={api.check} onChange={(ev) => api.setCheck(ev.target.checked)} />
            <span className="ep-main">{text.check.checkMine}</span>
          </label>
        </>
      )}
      {/* Saving failed: the file itself is fine. */}
      {api.failure && <ExplainedBox x={{ title: text.openapi.notSavedTitle, lines: [api.failure], list: [], fix: text.openapi.notSavedFix }} />}
      {asking ? (
        <div className="p-foot sheet-foot">
          <button className="secondary" disabled={busy} onClick={skip}>
            {text.openapi.skip}
          </button>
          <button data-once disabled={busy} onClick={() => void load()}>
            {busy ? text.openapi.loading : text.openapi.load}
          </button>
        </div>
      ) : (
        <div className="p-foot sheet-foot">
          {none && (
            <p id="openapi-pick-one" className="muted hint">
              {text.openapi.pickOne}
            </p>
          )}
          {/* No endpoint but "Check my mocks" on: the file is only kept for checks. */}
          <button disabled={none || busy} aria-describedby={none ? 'openapi-pick-one' : undefined} onClick={() => void create()}>
            {picked.size === 0 && api.check ? text.check.keepForChecks : text.openapi.create({ n: picked.size })}
          </button>
        </div>
      )}
    </div>
  );
}
