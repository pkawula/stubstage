// The landing page's only script: the hero demo and the clip player. No framework.
import clips from '../data/clips.json';
import { chooseDemo, initialDemo, resetDemo, sendDemo, viewDemo, type DemoState } from '../lib/demo';
import { nextTab } from '../lib/tabs';
import { afterTabChange, playback, pressed, type Intent } from '../lib/player';

function initDemo(root: HTMLElement) {
  let state: DemoState = initialDemo();
  const text = (sel: string) => root.querySelector<HTMLElement>(sel)!;
  const cues = [...root.querySelectorAll<HTMLButtonElement>('[data-demo-cue]')];
  const render = () => {
    const v = viewDemo(state);
    text('[data-demo-ui]').textContent = v.ui;
    text('[data-demo-request]').textContent = v.request;
    text('[data-demo-status]').textContent = v.status;
    text('[data-demo-body]').textContent = v.body;
    cues.forEach((b, i) => b.setAttribute('aria-pressed', String(i === v.index)));
  };
  text('[data-demo-send]').addEventListener('click', () => ((state = sendDemo(state)), render()));
  text('[data-demo-reset]').addEventListener('click', () => ((state = resetDemo()), render()));
  cues.forEach((b) => b.addEventListener('click', () => ((state = chooseDemo(Number(b.dataset.demoCue))), render())));
}

function initPlayer(root: HTMLElement) {
  const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const panel = q('[role="tabpanel"]');
  const poster = q<HTMLImageElement>('[data-clip-poster]');
  const video = q<HTMLVideoElement>('[data-clip-video]');
  const button = q<HTMLButtonElement>('[data-clip-play]');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let active = 0;
  let intent: Intent = 'auto';
  let near = false;
  let inView = false;
  /** The clip whose files are attached to the video, -1 for none. */
  let attached = -1;
  /** The video shows once it has played; until then (and after a tab change) the poster does. */
  let shown = false;

  const input = () => ({ near, inView, reducedMotion: motion.matches, intent, hasMedia: true });
  const apply = () => {
    const p = playback(input());
    button.textContent = p.label;
    button.setAttribute('aria-label', p.label === 'Pause' ? 'Pause clip' : 'Play clip');
    button.disabled = false;
    if (p.load && attached !== active) {
      // Files come from this site only: WebM first, then MP4.
      const slug = clips[active]!.slug;
      video.replaceChildren(
        ...(['webm', 'mp4'] as const).map((kind) => Object.assign(document.createElement('source'), { src: `/clips/${slug}.${kind}`, type: `video/${kind}` })),
      );
      video.load();
      attached = active;
    }
    if (p.play) {
      shown = true;
      void video.play().catch(() => {});
    } else if (!video.paused) {
      video.pause();
    }
    video.hidden = !shown;
  };

  const select = (n: number, focus: boolean) => {
    const clip = clips[n]!;
    active = n;
    tabs.forEach((t, i) => {
      t.setAttribute('aria-selected', String(i === n));
      t.tabIndex = i === n ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', tabs[n]!.id);
    poster.src = `/clips/${clip.slug}.webp`;
    poster.alt = clip.shows;
    video.pause();
    video.setAttribute('aria-label', clip.shows);
    shown = false;
    q('[data-clip-path]').textContent = clip.path;
    q('[data-clip-secs]').textContent = String(clip.seconds);
    q('[data-clip-caption]').textContent = clip.caption;
    intent = afterTabChange(intent);
    if (focus) tabs[n]!.focus();
    apply();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(i, false));
    t.addEventListener('keydown', (e) => {
      const to = nextTab(e.key, active, tabs.length);
      if (to === null) return;
      e.preventDefault();
      select(to, true);
    });
  });
  button.addEventListener('click', () => ((intent = pressed(input())), apply()));
  motion.addEventListener('change', apply);

  if ('IntersectionObserver' in window) {
    const watch = (margin: string, threshold: number, set: (on: boolean) => void) =>
      new IntersectionObserver((entries) => (set(entries.at(-1)!.isIntersecting), apply()), { rootMargin: margin, threshold }).observe(root);
    watch('300px 0px', 0, (on) => (near = on));
    watch('0px', 0.25, (on) => (inView = on));
  }
  apply();
}

const demo = document.querySelector<HTMLElement>('[data-demo]');
if (demo) initDemo(demo);
const player = document.querySelector<HTMLElement>('[data-player]');
if (player) initPlayer(player);
