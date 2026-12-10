/** What the person asked for: nothing yet (`auto`), a Play press, or a Pause press. */
export type Intent = 'auto' | 'playing' | 'paused';

export interface PlayerInput {
  /** The player is near the viewport (media may load). */
  near: boolean;
  /** The player is on screen. */
  inView: boolean;
  reducedMotion: boolean;
  intent: Intent;
  /** The active clip has video files (none in gh-37a). */
  hasMedia: boolean;
}

export interface Playback {
  load: boolean;
  play: boolean;
  label: 'Play' | 'Pause';
}

/**
 * The one rule set for the clip player.
 * Load nothing until the player is near the viewport. Play muted while in view, never under reduced motion unless the
 * person pressed Play, never after the person pressed Pause. Pause when out of view.
 */
export function playback({ near, inView, reducedMotion, intent, hasMedia }: PlayerInput): Playback {
  const load = near && hasMedia;
  const wants = intent === 'playing' || (intent === 'auto' && !reducedMotion);
  const play = load && inView && wants;
  return { load, play, label: play ? 'Pause' : 'Play' };
}

/** The intent after a press on the Play/Pause button. */
export function pressed(input: PlayerInput): Intent {
  return playback(input).play ? 'paused' : 'playing';
}

/** The intent after a tab change: Pause stays, a Play press is dropped so only the autoplay rule starts the next clip. */
export function afterTabChange(intent: Intent): Intent {
  return intent === 'paused' ? 'paused' : 'auto';
}
