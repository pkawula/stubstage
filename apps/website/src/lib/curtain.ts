/** Curtain width on the landing stage (AC-2): wider screens show the design's 190px curtains, narrow ones thinner. */
export const CURTAIN_MIN = 14;
export const CURTAIN_MAX = 190;
export const TEXT_GAP = 16;
export const PAGE_PAD = 24;
/** CSS value of --curtain-w; `curtainWidth` is the same formula in px. */
export const CURTAIN_W_CSS = `clamp(${CURTAIN_MIN}px, calc(6vw + (100vw - 800px) * 0.2), ${CURTAIN_MAX}px)`;

export function curtainWidth(viewport: number): number {
  return Math.min(CURTAIN_MAX, Math.max(CURTAIN_MIN, 0.06 * viewport + (viewport - 800) * 0.2));
}

/** Left/right inset of header and hero text (CSS: --text-inset). */
export function textInset(viewport: number): number {
  return Math.max(PAGE_PAD, curtainWidth(viewport) + TEXT_GAP);
}
