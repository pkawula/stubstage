import type { OpenApiEndpoint } from '@stubstage/core/openapi';
import { groupEndpoints } from '../../shared/openapi-remote';
import { extraName, remoteUsers } from '../../shared/openapi-view';
import { chipClass, CloseIcon, FileIcon, ProblemBox, type Problem, type Source } from './import-parts';
import type { OpenApiImport } from './openapi-import';
import { en } from '../../shared/text/en';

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

/** An API file (#24): the file card, the remote-ref question, the endpoint picker and "Import N endpoints". State: `useOpenApiImport`. */
export function ImportOpenApi({
  api,
  source,
  onClear,
  onFail,
  onDone,
}: {
  api: OpenApiImport;
  /** Where the text came from: the fix line of a failed create says so. */
  source: Source;
  onClear: () => void;
  onFail: (p: Problem[]) => void;
  onDone: (s: string) => void;
}) {
  const { loaded, picked, busy } = api;
  const load = async () => {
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
  const asking = !!loaded?.asking;
  const users = file && asking ? remoteUsers(file.endpoints) : [];
  const allOn = !!file && file.endpoints.every((e) => picked.has(e.id));
  const skip = api.skip;
  const clear = onClear;
  if (!loaded || !file) return null;
  return (
    <div className="stack flow">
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
        </>
      )}
      {api.failure && <ProblemBox problems={[{ path: en.share.pathFile, message: api.failure }]} source={source} />}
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
    </div>
  );
}
