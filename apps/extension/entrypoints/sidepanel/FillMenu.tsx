import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { MAX_SEED } from '@stubstage/core/sample';
import { fillItems, MODES, newSeed, parseSeed, unfilledText, type FillItem } from '../../shared/sample-fill';
import { text as ui } from '../../shared/text/text';
import { useLanguage } from '../../shared/language-react';

interface Props {
  /** The heading of the body ("Body"). */
  title: string;
  schema: Record<string, unknown>;
  /** The seed as typed (shared by every cue of the editor, starts at "1"). */
  seed: string;
  setSeed(seed: string): void;
  onPick(item: FillItem): void;
  /** The cue's JSON body now: the status line is about the body a pick wrote, and goes when this one changes (edit, delete, move). */
  body: unknown;
}

/**
 * "Fill body ▾" (issue 27): a menu of five ways to fill the body from the kept API file, the seed under it, and a status line
 * naming the fields it could not fill. Arrows move in the menu, Enter picks, Escape closes and focus goes back to the button.
 */
export function FillMenu({ title, schema, seed, setSeed, onPick, body }: Props) {
  const [open, setOpen] = useState(false);
  const [filled, setFilled] = useState<{ text: string; body: string } | undefined>();
  const status = filled && filled.body === JSON.stringify(body) ? filled.text : '';
  const button = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const id = useId();
  const n = parseSeed(seed);
  const language = useLanguage(); // the labels follow the language
  const items = useMemo((): FillItem[] => {
    void language;
    if (!open) return [];
    if (n !== undefined) return fillItems(schema, n);
    return MODES.map((mode) => ({ mode, label: ui.sample.modes[mode].label, hint: ui.sample.needSeed, disabled: true, result: { available: false, bodies: [], unfilled: [] } }));
  }, [open, schema, n, language]);
  const all = () => [...(list.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];

  useEffect(() => {
    if (open) all()[0]?.focus();
  }, [open]);
  // A click outside, or Tab moving focus out of it, closes it.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const out = (e: FocusEvent) => {
      const to = e.relatedTarget as Node | null;
      if (to && !wrap.current?.contains(to)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    const el = wrap.current;
    el?.addEventListener('focusout', out);
    return () => {
      document.removeEventListener('pointerdown', away);
      el?.removeEventListener('focusout', out);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const move = (to: number) => {
    const els = all();
    const i = (to + els.length) % els.length;
    setActive(i);
    els[i]?.focus();
  };
  const keys = (e: KeyboardEvent) => {
    const at = all().indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(at + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      move(e.key === 'Home' ? 0 : items.length - 1);
    }
  };
  const escape = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  const pick = (item: FillItem) => {
    if (item.disabled) return;
    onPick(item);
    const text = unfilledText(item.result.unfilled);
    setFilled(text ? { text, body: JSON.stringify(item.result.bodies[0]) } : undefined);
    close();
  };

  return (
    <div className="fill" ref={wrap} onKeyDown={escape}>
      <div className="fill-head">
        <strong id={`${id}-t`}>{title}</strong>
        <button ref={button} type="button" className="fill-btn" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? `${id}-m` : undefined} onClick={() => {
            setActive(0);
            setOpen(!open);
          }}>
          {ui.sample.fill}
          <span aria-hidden="true" className="fill-caret">
            ▾
          </span>
        </button>
      </div>
      {open && (
        <>
          <div ref={list} id={`${id}-m`} role="menu" aria-label={ui.sample.fill} className="fill-menu" onKeyDown={keys}>
            {items.map((item, i) => (
              <button
                key={item.mode}
                type="button"
                role="menuitem"
                className="fill-item"
                tabIndex={i === active ? 0 : -1}
                aria-disabled={item.disabled ? true : undefined}
                onFocus={() => setActive(i)}
                onClick={() => pick(item)}
              >
                <strong>{item.label}</strong>
                <span className="fill-hint">
                  {item.hint}
                </span>
              </button>
            ))}
          </div>
          <div className="fill-seed">
            <div className="field">
              <label htmlFor={`${id}-seed`}>{ui.sample.seed}</label>
              <input
                id={`${id}-seed`}
                type="number"
                inputMode="numeric"
                min={0}
                max={MAX_SEED}
                step={1}
                value={seed}
                aria-invalid={n === undefined ? true : undefined}
                aria-describedby={`${id}-note${n === undefined ? ` ${id}-bad` : ''}`}
                onChange={(e) => setSeed(e.target.value)}
              />
            </div>
            <button type="button" className="secondary" onClick={() => setSeed(String(newSeed()))}>
              {ui.sample.newSeed}
            </button>
          </div>
          {n === undefined && (
            <span id={`${id}-bad`} className="err">
              {ui.sample.badSeed}
            </span>
          )}
          <p id={`${id}-note`} className="muted fill-note">
            {ui.sample.note}
          </p>
        </>
      )}
      <p role="status" className="fill-status">
        {status}
      </p>
    </div>
  );
}
