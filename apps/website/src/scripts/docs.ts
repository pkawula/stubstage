// Docs search (gh-39a AC-7): a small field over the Pagefind index built with the site. Nothing loads until the first
// time someone types: then the Pagefind script and the index come from this site only. No cookie, no storage.
interface Hit { url: string; excerpt: string; meta: { title?: string } }
interface Pagefind {
  options(o: { basePath: string }): Promise<void>;
  init(): Promise<void>;
  search(q: string): Promise<{ results: { data(): Promise<Hit> }[] }>;
}

import { playback, pressed, type Intent } from '../lib/player';

// Clips (gh-39b AC-7): poster and Play. The landing player's rules (lib/player.ts) with `reducedMotion` always on, so nothing plays until
// Play is pressed, and no video file is asked for before that. Out of view, a clip pauses.
for (const root of document.querySelectorAll<HTMLElement>('[data-clip]')) {
  const video = root.querySelector<HTMLVideoElement>('[data-clip-video]');
  const button = root.querySelector<HTMLButtonElement>('[data-clip-play]');
  if (!video || !button) continue;
  let intent: Intent = 'auto';
  let inView = true;
  let attached = false;
  const input = () => ({ near: intent !== 'auto', inView, reducedMotion: true, intent, hasMedia: true });
  const apply = () => {
    const p = playback(input());
    button.textContent = p.label;
    button.setAttribute('aria-label', p.label === 'Pause' ? 'Pause clip' : 'Play clip');
    if (p.load && !attached) {
      video.replaceChildren(
        ...(['webm', 'mp4'] as const).map((kind) => Object.assign(document.createElement('source'), { src: `/clips/${root.dataset.clip}.${kind}`, type: `video/${kind}` })),
      );
      video.load();
      attached = true;
    }
    if (p.play) {
      video.hidden = false;
      void video.play().catch(() => {});
    } else if (!video.paused) video.pause();
  };
  button.addEventListener('click', () => ((intent = pressed(input())), apply()));
  if ('IntersectionObserver' in window) new IntersectionObserver((e) => ((inView = e.at(-1)!.isIntersecting), apply()), { threshold: 0.25 }).observe(root);
  button.hidden = false;
}

// From 768 px the menu is an open side list. Setting `open` works in every Chrome, unlike `::details-content`.
const menu = document.querySelector<HTMLDetailsElement>('details.docs-menu');
const wide = window.matchMedia('(min-width: 768px)');
if (menu) {
  menu.open = wide.matches;
  wide.addEventListener('change', () => { menu.open = wide.matches; });
}

const MIN = 2;
const SHOWN = 8;
const root = document.querySelector<HTMLElement>('[data-search]');
const input = root?.querySelector('input');
const count = root?.querySelector<HTMLElement>('[data-search-count]');
const list = root?.querySelector<HTMLElement>('[data-search-results]');

if (root && input && count && list) {
  root.hidden = false;
  let engine: Promise<Pagefind> | undefined;
  let latest = 0;
  /** Loads the engine once, on the first search. The path is built here so the bundler leaves it alone. */
  const load = () =>
    (engine ??= (async () => {
      const base = '/pagefind/';
      const pf = (await import(/* @vite-ignore */ `${base}pagefind.js`)) as Pagefind;
      await pf.options({ basePath: base });
      await pf.init();
      return pf;
    })());
  /** Plain text of an excerpt: Pagefind marks matches with <mark>; the tags are dropped without running anything. */
  const plain = (html: string) => {
    const t = document.createElement('template');
    t.innerHTML = html;
    return t.content.textContent ?? '';
  };
  const clear = () => {
    latest++;
    list.replaceChildren();
    count.textContent = '';
  };
  const run = async () => {
    const q = input.value.trim();
    if (q.length < MIN) return clear();
    const mine = ++latest;
    let hits: Hit[];
    let total = 0;
    try {
      const pf = await load();
      const found = await pf.search(q);
      total = found.results.length;
      hits = await Promise.all(found.results.slice(0, SHOWN).map((r) => r.data()));
    } catch {
      if (mine === latest) {
        list.replaceChildren();
        count.textContent = 'Search is not available right now';
      }
      return;
    }
    if (mine !== latest) return;
    list.replaceChildren(
      ...hits.map((h) => {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = h.url;
        const title = document.createElement('b');
        title.textContent = h.meta.title ?? h.url;
        const text = document.createElement('span');
        text.textContent = plain(h.excerpt);
        a.append(title, text);
        li.append(a);
        return li;
      }),
    );
    count.textContent = total === 0 ? `No results for “${q}”` : `${total} ${total === 1 ? 'result' : 'results'}`;
  };
  input.addEventListener('input', () => void run());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      input.value = '';
      clear();
    }
  });
}
