import { explain, type Explained } from '../../shared/openapi-view';
import { en } from '../../shared/text/en';

// Pieces shared by the import sections (API file, network log): the error box, the file card icons, status chips.

export type Problem = { path: string; message: string };
export type Source = 'file' | 'text';

export const chipClass = (s: number) => (s < 300 ? 'chip ok' : s >= 400 ? 'chip bad' : 'chip');

export function FileIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true" className="card-icon">
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
    </svg>
  );
}

export function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** The error box: a title, why, what to do; several problems as a short list inside the box. */
export function ProblemBox({ problems, source }: { problems: Problem[]; source: Source }) {
  return <ExplainedBox x={explain(problems, source === 'text')} />;
}

/** An explained problem. `info` is a notice, not an error (AsyncAPI): no alert, no error colour. */
export function ExplainedBox({ x, info }: { x: Explained; info?: boolean }) {
  return (
    <div role={info ? 'status' : 'alert'} className={info ? 'notice problem' : 'notice bad problem'}>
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
