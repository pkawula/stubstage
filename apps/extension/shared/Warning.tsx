import { useEffect, useState } from 'react';
import { parseConfirmed } from './confirmations';
import { CONFIRM_KEY } from './keys';
import type { WarnView } from './network-view';
import { text } from './text/text';

/** The confirmed destinations (gh-55), kept up to date. Unreadable counts as none. */
export function useConfirmed(): string[] {
  const [list, setList] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void browser.storage.local.get(CONFIRM_KEY).then(
        (r) => alive && setList(parseConfirmed(r[CONFIRM_KEY])),
        () => alive && setList([]),
      );
    load();
    const onChange = (changes: Record<string, unknown>, area: string) => area === 'local' && CONFIRM_KEY in changes && load();
    browser.storage.onChanged.addListener(onChange);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChange);
    };
  }, []);
  return list;
}

/** A triangle with a mark: the warning never relies on color alone. */
const Icon = () => (
  <svg className="warn-icon" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16">
    <path d="M8 1.5 15 14H1Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    <path d="M8 6v3.6M8 11.4v.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

/**
 * The warning of a mock that may send requests to another site (gh-55): icon, the word "Warning" and the text, with the confirm
 * button when it waits for one. `id` ties the warning to the controls of its mock (`aria-describedby`). `short` gives the chip.
 */
export function OffSiteWarning({
  id,
  warn,
  short,
  onConfirm,
  button = warn.confirm,
  problems = [],
}: {
  id: string;
  warn: WarnView;
  short?: boolean;
  onConfirm?: () => void;
  /** Another button (the editor's "Save and confirm"). */
  button?: { text: string; label: string };
  /** Why the button is off (an invalid draft). */
  problems?: readonly string[];
}) {
  return (
    <div className={short ? 'warn-row' : 'notice bad warn'}>
      <span id={id} className={short ? 'chip bad warn' : undefined}>
        <Icon /> <strong>{warn.title}:</strong> {short ? warn.chip : warn.text}
        {warn.confirmed ? ` (${text.offsite.confirmed})` : ''}
      </span>
      {onConfirm && !warn.confirmed && (
        <button className="secondary small" aria-label={button.label} aria-describedby={id} disabled={problems.length > 0} onClick={onConfirm}>
          {button.text}
        </button>
      )}
      {onConfirm && !warn.confirmed && problems.length > 0 && (
        <div>
          <p>{text.offsite.fixFirst}</p>
          <ul>
            {problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
