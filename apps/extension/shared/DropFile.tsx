import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { text } from './text/text';

interface Props {
  /** Visible label of the real file input. */
  label: string;
  /** The words in the drop area. */
  prompt: string;
  accept: string;
  disabled?: boolean;
  /** Shows the label to screen readers only (the drop area words say the same). */
  hideLabel?: boolean;
  /** `count` is how many files were dropped at once; only the first is passed. */
  onFile: (file: File | undefined, count: number) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Another way in, shown next to "Choose file" (then without the picture). */
  beside?: ReactNode;
  children?: ReactNode;
}

/** A drop area with a "Choose file" button. The real `<input type=file>` stays (with its label) for screen readers and tests; the button opens it. */
export function DropFile({ label, prompt, accept, disabled, hideLabel, onFile, inputRef, beside, children }: Props) {
  const id = useId();
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef ?? own;
  const [over, setOver] = useState(false);
  const promptId = `${id}-prompt`;
  const choose = (
    <button type="button" className="secondary" disabled={disabled} onClick={() => input.current?.click()}>
      {text.drop.choose}
    </button>
  );
  return (
    <div className="field">
      <label htmlFor={id} className={hideLabel ? 'sr-only' : undefined}>
        {label}
      </label>
      <div
        role="group"
        aria-labelledby={promptId}
        className={over ? 'drop over' : 'drop'}
        onDragOver={(e) => {
          if (disabled) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!disabled) onFile(e.dataTransfer.files[0], e.dataTransfer.files.length);
        }}
      >
        {!beside && <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="drop-icon">
          <path d="M12 15V4" />
          <path d="M7 9l5-5 5 5" />
          <path d="M4 15v4h16v-4" />
        </svg>}
        <strong id={promptId}>{prompt}</strong>
        {beside ? (
          <div className="drop-row">
            {choose}
            {beside}
          </div>
        ) : (
          choose
        )}
        <input
          ref={input}
          id={id}
          type="file"
          className="sr-only"
          tabIndex={-1}
          accept={accept}
          disabled={disabled}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            onFile(f, f ? 1 : 0);
          }}
        />
        {children}
      </div>
    </div>
  );
}
