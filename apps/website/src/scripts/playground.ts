// The playground's only script: the order demo, the edit form, the Then rule, Reset example and Copy file. No framework.
import { AFTERS, cardView, checkEdit, createPlayground, editInput, EDIT_FIELDS, fileText, type After, type EditField, type PlayState, type Shown } from '../lib/playground';
import { CHOOSE } from '../lib/demo';

const root = document.querySelector<HTMLElement>('[data-demo]')!;
const q = <T extends HTMLElement>(sel: string, from: ParentNode = document) => from.querySelector<T>(sel)!;
const cards = [...root.querySelectorAll<HTMLButtonElement>('[data-demo-cue]')];
const edits = [...root.querySelectorAll<HTMLButtonElement>('[data-demo-edit]')];
const form = q<HTMLFormElement>('[data-edit-form]');
const file = q('[data-file]');
const then = q<HTMLSelectElement>('[data-then]');
const copyState = q('[data-copy-state]');
const fields = Object.fromEntries(EDIT_FIELDS.map((f) => [f, q<HTMLInputElement | HTMLTextAreaElement>(`#edit-${f}`)])) as Record<EditField, HTMLInputElement | HTMLTextAreaElement>;
const errors = Object.fromEntries(EDIT_FIELDS.map((f) => [f, q(`#edit-${f}-err`)])) as Record<EditField, HTMLElement>;
/** The cue the form is open for (1 to 4), or 0. */
let open = 0;

function render(state: PlayState, shown: Shown) {
  q('[data-demo-ui]').textContent = shown.waiting === null ? shown.ui : `Waiting ${shown.waiting} s…`;
  q('[data-demo-request]').textContent = shown.request;
  q('[data-demo-status]').textContent = shown.status;
  q('[data-demo-body]').textContent = shown.body;
  cards.forEach((b, i) => {
    const v = cardView(state, i, CHOOSE[i]!.what);
    b.setAttribute('aria-pressed', String(i === shown.index));
    q('strong', b).textContent = v.what;
    q('.txt > span', b).textContent = v.status;
  });
  const text = fileText(state);
  if (file.textContent !== text) file.textContent = text;
  then.value = state.after;
}

const play = createPlayground(render);

function close(refocus: boolean) {
  const n = open;
  open = 0;
  form.hidden = true;
  if (refocus && n) edits[n - 1]!.focus();
}

function clearErrors() {
  for (const f of EDIT_FIELDS) {
    errors[f].hidden = true;
    errors[f].textContent = '';
    fields[f].removeAttribute('aria-invalid');
    fields[f].removeAttribute('aria-describedby');
  }
}

function openForm(n: number) {
  if (open) close(false);
  open = n;
  const v = editInput(play.state.cues[n - 1]!);
  for (const f of EDIT_FIELDS) fields[f].value = v[f];
  clearErrors();
  q('[data-edit-title]').textContent = `Edit cue ${n}`;
  edits[n - 1]!.closest('.cue-row')!.after(form);
  form.hidden = false;
  fields.status.focus();
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const r = checkEdit({ status: fields.status.value, body: fields.body.value, delay: fields.delay.value });
  clearErrors();
  if (!r.ok) {
    for (const f of EDIT_FIELDS) {
      const message = r.errors[f];
      if (!message) continue;
      errors[f].textContent = message;
      errors[f].hidden = false;
      fields[f].setAttribute('aria-invalid', 'true');
      fields[f].setAttribute('aria-describedby', errors[f].id);
    }
    fields[r.first].focus();
    return;
  }
  const n = open;
  play.save(n, r.cue);
  close(true);
});
q('[data-edit-cancel]', form).addEventListener('click', () => close(true));
form.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  close(true);
});

q('[data-demo-send]').addEventListener('click', play.send);
q('[data-demo-reset]').addEventListener('click', play.startOver);
cards.forEach((b) => b.addEventListener('click', () => play.choose(Number(b.dataset['demoCue']))));
edits.forEach((b) => b.addEventListener('click', () => openForm(Number(b.dataset['demoEdit']))));
then.addEventListener('change', () => {
  const after = AFTERS.find((a) => a.value === then.value)?.value as After | undefined;
  if (after) play.setAfter(after);
});
q('[data-reset-all]').addEventListener('click', () => {
  close(false);
  play.reset();
});

let copyTimer: ReturnType<typeof setTimeout> | undefined;
q('[data-copy]').addEventListener('click', async () => {
  let message = 'Copied';
  try {
    await navigator.clipboard.writeText(file.textContent ?? '');
  } catch {
    message = 'Copy failed. Select the text and copy it.';
  }
  // Empty first, so a second "Copied" is announced again.
  copyState.textContent = '';
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => (copyState.textContent = message), 50);
});

document.querySelectorAll<HTMLElement>('[data-js]').forEach((el) => (el.hidden = false));
