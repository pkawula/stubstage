import { useId, useState, type ReactNode } from 'react';
import { OpenIcon } from './icons';
import { useForm } from './fields';

/**
 * A part of the form most mocks leave as it is: one line with its name and what it holds now. It opens on a click, and by itself
 * when one of its fields (`owns`, by dotted path) has a mistake. The fields stay in the page, so what is typed in them is never lost.
 */
export function Fold({ title, summary, owns, start = false, children }: { title: string; summary: string; owns(path: string): boolean; /** Open from the start: it holds what this mock is about. */ start?: boolean; children: ReactNode }) {
  const { errors, bad } = useForm();
  const [open, setOpen] = useState(start);
  const wrong = errors.some((e) => owns(e.path)) || Object.keys(bad).some(owns);
  // Kept open after the mistake is fixed: a field must not vanish under the cursor.
  if (wrong && !open) setOpen(true);
  const id = useId();
  return (
    <div className="fold">
      <button type="button" className="fold-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span className="grow">
          <strong>{title}</strong>
          <span className="muted">{summary}</span>
        </span>
        <OpenIcon open={open} />
      </button>
      <div id={id} className="fold-body" hidden={!open}>
        {children}
      </div>
    </div>
  );
}
