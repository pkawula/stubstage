import { describe, expect, it } from 'vitest';
import { afterTabChange, playback, pressed, type PlayerInput } from './player';

const base: PlayerInput = { near: true, inView: true, reducedMotion: false, intent: 'auto', hasMedia: true };
const at = (o: Partial<PlayerInput>) => playback({ ...base, ...o });

describe('playback (AC-6)', () => {
  it('(a) loads nothing before the player nears the viewport', () => {
    expect(at({ near: false, inView: false }).load).toBe(false);
    expect(at({ near: false, intent: 'playing' }).load).toBe(false);
    expect(at({ near: true }).load).toBe(true);
  });
  it('loads nothing when there is no clip file', () => {
    expect(at({ hasMedia: false })).toEqual({ load: false, play: false, label: 'Play' });
  });
  it('(b) under reduced motion nothing plays by itself and the button reads Play', () => {
    expect(at({ reducedMotion: true })).toEqual({ load: true, play: false, label: 'Play' });
    expect(at({ reducedMotion: true, inView: true, intent: 'auto' }).play).toBe(false);
  });
  it('(b) a press on Play works under reduced motion, only in view', () => {
    expect(at({ reducedMotion: true, intent: 'playing' })).toEqual({ load: true, play: true, label: 'Pause' });
    expect(at({ reducedMotion: true, intent: 'playing', inView: false }).play).toBe(false);
  });
  it('(c) plays while in view and pauses when out of view', () => {
    expect(at({})).toEqual({ load: true, play: true, label: 'Pause' });
    expect(at({ inView: false })).toEqual({ load: true, play: false, label: 'Play' });
  });
  it('(d) after Pause nothing starts by itself, in view or not', () => {
    for (const inView of [true, false]) expect(at({ intent: 'paused', inView }).play).toBe(false);
    expect(at({ intent: 'paused' }).label).toBe('Play');
  });
  it('(e) a tab change keeps Pause, and drops a Play press so only rule (c) starts the next clip', () => {
    expect(afterTabChange('paused')).toBe('paused');
    expect(afterTabChange('playing')).toBe('auto');
    expect(afterTabChange('auto')).toBe('auto');
    expect(at({ intent: afterTabChange('playing'), reducedMotion: true }).play).toBe(false);
    expect(at({ intent: afterTabChange('paused') }).play).toBe(false);
    expect(at({ intent: afterTabChange('auto') }).play).toBe(true);
  });
  it('a press toggles between playing and paused', () => {
    expect(pressed({ ...base })).toBe('paused');
    expect(pressed({ ...base, inView: false })).toBe('playing');
    expect(pressed({ ...base, reducedMotion: true })).toBe('playing');
    expect(pressed({ ...base, intent: 'paused' })).toBe('playing');
    expect(pressed({ ...base, reducedMotion: true, intent: 'playing' })).toBe('paused');
  });
});
