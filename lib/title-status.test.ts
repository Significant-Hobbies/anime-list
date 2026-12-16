import { afterEach, expect, it, vi } from 'vitest';
import { trackTitleStatusSaved } from './title-status';

afterEach(() => vi.unstubAllGlobals());

it('bounds attempts across remounts and never queues missing or throwing tracker calls', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('appHealth', undefined);
  trackTitleStatusSaved('manga.status_saved');
  const track = vi.fn(() => {
    throw new Error('tracking disabled');
  });
  vi.stubGlobal('appHealth', { track });
  for (let i = 0; i < 3; i++) {
    trackTitleStatusSaved('anime.status_saved');
    trackTitleStatusSaved('manga.status_saved');
  }
  expect(track.mock.calls).toEqual([['anime.status_saved']]);
  expect(fetch).not.toHaveBeenCalled();
});
