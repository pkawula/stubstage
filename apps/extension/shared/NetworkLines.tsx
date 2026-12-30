import { Fragment, type ReactNode } from 'react';
import type { NameChange, NetworkPart } from '@stubstage/core/format';
import { text as ui } from './text/text';

/** A change in the words of the language. The name comes from the file: its own element, so it keeps its own text direction. */
const change = ({ op, name }: NameChange): ReactNode => ui.share.change({ op, name: (<bdi key="name">{name}</bdi>) as unknown as string });

/**
 * What an imported mock changes, one line per field. In English the text is the core's `networkChanges`. Field paths, names and the
 * redirect address are not words. The mark follows the core's flag only, and is bold so that a name in the file cannot pass for it.
 */
export function NetworkLines({ parts }: { parts: NetworkPart[] }) {
  return parts.map((part) => (
    <div key={part.field} className="notice change">
      {part.field}
      {part.field === 'request.redirect' && (
        <>
          : <bdi>{part.address}</bdi>
        </>
      )}
      {'changes' in part &&
        part.changes.map((c, i) => (
          <Fragment key={i}>
            {i === 0 ? ': ' : ', '}
            {change(c)}
            {c.sensitive && (
              <>
                {' '}
                <strong>{ui.share.securityMark}</strong>
              </>
            )}
          </Fragment>
        ))}
    </div>
  ));
}
