import type { AsyncApiMessage } from '@stubstage/core/asyncapi';
import { en } from '../../shared/text/en';
import type { AsyncApiImport } from './asyncapi-import';
import { CloseIcon, ExplainedBox, FileIcon } from './import-parts';

/** "AsyncAPI 3.0.0" → "AsyncAPI 3.0", as the card shows it. */
const shortFormat = (f: string) => f.replace(/^(AsyncAPI \d+\.\d+)\.\d+.*$/, '$1');

function Row({ m, picked, onToggle }: { m: AsyncApiMessage; picked: boolean; onToggle: (on: boolean) => void }) {
  return (
    <li>
      <label className="ep">
        <input type="checkbox" checked={picked} onChange={(ev) => onToggle(ev.target.checked)} />
        <span className="ep-main">
          <strong className="ep-path">{m.name}</strong>
        </span>
        <span className="ep-chips">
          <span className="chip">{m.direction === 'server-sends' ? en.asyncapi.serverSends : en.asyncapi.pageSends}</span>
          {m.shape === 'not-read' && (
            <span className="chip" title={en.asyncapi.notReadWhy(m.schemaFormat ?? '')}>
              {en.asyncapi.notRead}
            </span>
          )}
        </span>
      </label>
    </li>
  );
}

/** An AsyncAPI file (issue 25): the file card, one group per WebSocket channel with its messages, and "Import N messages". */
export function ImportAsyncApi({ api, onClear, onDone }: { api: AsyncApiImport; onClear: () => void; onDone: (s: string) => void }) {
  const { loaded, picked, busy } = api;
  if (!loaded) return null;
  const { file } = loaded;
  const none = picked.size === 0;
  const notLoaded = file.remoteRefs.length + file.skippedRemote.length;
  const create = async () => {
    const done = await api.create();
    if (done) onDone(done);
  };
  return (
    <div className="stack flow">
      <div className="file-card">
        <FileIcon />
        <span className="grow" role="status">
          <h3 className="card-title" tabIndex={-1}>
            {loaded.name}
          </h3>
          <span className="muted">{en.openapi.about(file.title, file.version)}</span>
          <span className="muted">{en.asyncapi.facts(shortFormat(file.format), file.syntax, file.channels.length)}</span>
        </span>
        <button className="icon ghost" aria-label={en.openapi.remove} onClick={onClear}>
          <CloseIcon />
        </button>
      </div>
      {notLoaded > 0 && <p className="notice">{en.check.notLoaded(notLoaded)}</p>}
      <strong>{en.asyncapi.pickTitle}</strong>
      {file.channels.map((c, i) => {
        const head = `asyncapi-channel-${i}`;
        return (
          <div key={c.id} role="group" aria-labelledby={head} className="pgroup">
            <div className="ch-head">
              <h3 id={head}>{c.title}</h3>
              <span className="mono ch-url">{c.url}</span>
            </div>
            <ul className="plain">
              {c.messages.map((m) => (
                <Row key={m.id} m={m} picked={picked.has(m.id)} onToggle={(v) => api.toggle(m.id, v)} />
              ))}
            </ul>
          </div>
        );
      })}
      <p className="notice">{en.asyncapi.help}</p>
      {/* Saving failed: the file itself is fine. */}
      {api.failure && <ExplainedBox x={{ title: en.openapi.notSavedTitle, lines: [api.failure], list: [], fix: en.openapi.notSavedFix }} />}
      <div className="p-foot sheet-foot">
        {none && (
          <p id="asyncapi-pick-one" className="muted hint">
            {en.asyncapi.pickOne}
          </p>
        )}
        <button disabled={none || busy} aria-describedby={none ? 'asyncapi-pick-one' : undefined} onClick={() => void create()}>
          {en.asyncapi.create(picked.size)}
        </button>
      </div>
    </div>
  );
}
