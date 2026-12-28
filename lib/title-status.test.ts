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

const page = 'https://anime.significanthobbies.com/anime/123';

it.each([
  [null, 'Done', 'anime.completed'],
  ['Watching', ' completed ', 'anime.completed'],
  ['Done', 'Completed', 'anime.status_saved'],
  ['COMPLETED', 'Done', 'anime.status_saved'],
  ['Watching', 'Not Done', 'anime.status_saved'],
])(
  'reuses one status slot from %s to %s without sending title or account details',
  async (previous, next, expected) => {
    vi.resetModules();
    const { trackTitleStatusSaved: save } = await import('./title-status');
    const track = vi.fn();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('window', { location: { href: page }, appHealth: { track } });
    save('anime.status_saved', { previous, next: String(next) });
    save('anime.status_saved', { previous: 'Watching', next: 'Done' });
    save('anime.status_saved', { previous: 'Done', next: 'Watching' });
    expect(track.mock.calls).toEqual([[expected]]);
    expect(fetch).not.toHaveBeenCalled();
  }
);

it.each([
  [page + '?fleet_qa=1', false, 'Mozilla'],
  [page + '?fleet_internal', false, 'Mozilla'],
  [page, true, 'Mozilla'],
  [page, false, 'HeadlessChrome'],
  ['http://localhost/anime/123', false, 'Mozilla'],
  ['https://anime.significanthobbies.com/anime/fixture', false, 'Mozilla'],
] as const)(
  'rejects synthetic completions at %s webdriver %s agent %s',
  async (href, webdriver, userAgent) => {
    vi.resetModules();
    const { trackTitleStatusSaved: save } = await import('./title-status');
    const track = vi.fn();
    vi.stubGlobal('window', { location: { href }, appHealth: { track } });
    vi.stubGlobal('navigator', { webdriver, userAgent });
    save('anime.status_saved', { previous: 'Watching', next: 'Done' });
    expect(track).not.toHaveBeenCalled();
  }
);
