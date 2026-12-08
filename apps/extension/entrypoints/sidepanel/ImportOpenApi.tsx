import { useEffect, useRef } from 'react';
import type { OpenApiEndpoint } from '@stubstage/core/openapi';
import { groupEndpoints } from '../../shared/openapi-remote';
import { extraName, remoteUsers } from '../../shared/openapi-view';
import { chipClass, CloseIcon, ExplainedBox, FileIcon, PathText, type Problem } from './import-parts';
import type { OpenApiImport } from './openapi-import';
import { en } from '../../shared/text/en';

function Row({ e, picked, onToggle }: { e: OpenApiEndpoint; picked: boolean; onToggle: (on: boolean) => void }) {
  const extra = extraName(e);
  // OpenAPI 3.2 streamed response (issue 25): it becomes a stream cue.
  const stream = e.responses.find((r) => r.stream)?.stream;
  return (
    <li>
      <label className="ep">
        <input type="checkbox" checked={picked} onChange={(ev) => onToggle(ev.target.checked)} aria-label={en.openapi.pick(e.method, e.path)} />
        <span className="ep-main">
          <PathText method={e.method} path={e.path} />
          {extra && <span className="muted ep-name">{extra}</span>}
        </span>
        {(e.statuses.length > 0 || stream) && (
          <span className="ep-chips">
            {stream && <span className="chip cue">{en.openapi.stream(stream.format)}</span>}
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
  onDone: (s: string) => void;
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
        <span className="grow" role="status">
          <h3 className="card-title" tabIndex={-1}>
            {loaded.name}
          </h3>
          <span className="muted">{en.openapi.about(file.title, file.version)}</span>
          <span className="muted">{en.openapi.facts(file.format, file.syntax, asking ? undefined : file.endpoints.length)}</span>
        </span>
        <button className="icon ghost" aria-label={en.openapi.remove} onClick={clear}>
          <CloseIcon />
        </button>
      </div>
      {asking && (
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
                      <PathText method={u.endpoint.method} path={u.endpoint.path} />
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
      {!asking && (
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
            <button className="link" onClick={() => toggle(allIds(file), !allOn)}>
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
          <label className="ep check-mine">
            <input type="checkbox" checked={api.check} onChange={(ev) => api.setCheck(ev.target.checked)} />
            <span className="ep-main">{en.check.checkMine}</span>
          </label>
        </>
      )}
      {/* Saving failed: the file itself is fine. */}
      {api.failure && <ExplainedBox x={{ title: en.openapi.notSavedTitle, lines: [api.failure], list: [], fix: en.openapi.notSavedFix }} />}
      {asking ? (
        <div className="p-foot sheet-foot">
          <button className="secondary" disabled={busy} onClick={skip}>
            {en.openapi.skip}
          </button>
          <button disabled={busy} onClick={() => void load()}>
            {busy ? en.openapi.loading : en.openapi.load}
          </button>
        </div>
      ) : (
        <div className="p-foot sheet-foot">
          {none && (
            <p id="openapi-pick-one" className="muted hint">
              {en.openapi.pickOne}
            </p>
          )}
          {/* No endpoint but "Check my mocks" on: the file is only kept for checks. */}
          <button disabled={none || busy} aria-describedby={none ? 'openapi-pick-one' : undefined} onClick={() => void create()}>
            {picked.size === 0 && api.check ? en.check.keepForChecks : en.openapi.create(picked.size)}
          </button>
        </div>
      )}
    </div>
  );
}
