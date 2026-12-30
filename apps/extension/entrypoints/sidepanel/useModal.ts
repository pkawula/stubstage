import { useEffect, useRef } from 'react';

// A modal dialog closes on the first click of a double click, and the rest of the series would land on what shows below (#259).
// A save button acts once, and saving can move the page under the pointer (#260): such a button opts in with `data-once`, on it or around it.
// Later clicks are told by the browser's own count (`detail` > 1), so there is no waiting time, and keys (0) are never touched.

/** Where the running series got its first click: a `data-once` button, or the dialog around another button. */
let pressed: Element | null = null;

function dropRestOfSeries(e: MouseEvent) {
  if (e.detail <= 1) {
    if (e.type !== 'mousedown') return;
    const button = (e.target as Element).closest('button');
    pressed = button?.closest('[data-once]') ? button : (button?.closest('dialog') ?? null);
  } else if (pressed && (pressed.tagName === 'BUTTON' || !pressed.isConnected)) {
    // A button drops them wherever they land; a dialog only once it is gone. The press too: it is what moves focus to a field and opens a select.
    e.preventDefault();
    e.stopPropagation();
  }
}
// On the window and in capture, so it runs before every handler; outside the dialogs' own life, which ends with the first click.
for (const type of ['mousedown', 'mouseup', 'click', 'dblclick'] as const) window.addEventListener(type, dropRestOfSeries, true);

/** For a `<dialog>` shown while mounted: opens it as a modal, and on close focus goes back to where it was. */
export function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const dialog = ref.current;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return ref;
}
