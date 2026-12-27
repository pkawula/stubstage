import { explain, type Explained } from '../../shared/openapi-view';
import type { Problem } from '../../shared/problem-text';
import { text } from '../../shared/text/text';

// Pieces shared by the import sections (API file, network log): the error box, the file card icons, status chips.

export type { Problem };
export type Source = 'file' | 'text';

export const chipClass = (s: number) => (s < 300 ? 'chip ok' : s >= 400 ? 'chip bad' : 'chip');

/**
 * `METHOD /path` that wraps only after a `/` (#92): each piece up to and with its `/` is one box, the method goes with the
 * first. The text is unchanged (the pieces are only boxes around it).
 */
export function PathText({ method, path, operation }: { method: string; path: string; operation?: string }) {
  const pieces = path.split(/(?<=\/)/);
  pieces[0] = `${method} ${pieces[0] ?? ''}`;
  return (
    <span className="mono ep-path">
      {pieces.map((p, i) => (
        <span key={i} className="ep-seg">
          {p}
        </span>
      ))}
      {operation !== undefined && (
        <>
          {' '}
          <span className="ep-seg" dir="auto">
            {operation}
          </span>
        </>
      )}
    </span>
  );
}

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

/** An explained problem. */
export function ExplainedBox({ x }: { x: Explained }) {
  return (
    <div role="alert" className="notice bad problem">
      <strong>{x.title}</strong>
      {x.lines.map((l) => (
        <span key={l}>{l}</span>
      ))}
      {x.where && (
        <span className="where">
          <span className="strong">{text.openapi.where}</span>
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
