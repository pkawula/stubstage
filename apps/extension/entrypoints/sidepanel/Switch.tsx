import { text } from '../../shared/text/text';

/** An on/off switch with its state in words beside it. */
export function Switch({ on, label, disabled, onFlip }: { on: boolean; label: string; disabled?: boolean; onFlip(): void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`switch${on ? ' on' : ''}`} onClick={onFlip}>
      <span className="track" aria-hidden="true">
        <span className="knob" />
      </span>
      {on ? text.common.on : text.common.off}
    </button>
  );
}
