import { createResourceClient } from '@saas-maker/ui/lib/use-resource';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initialSearchBody, startPersonalizedSearch } from './searchStartup';
import { searchAnime } from './api';

vi.mock('./apiConfig', () => ({ getApiUrl: () => '' }));
const activity = { accountId: 'one', setStart: vi.fn() };
const { filters, ...options } = JSON.parse(initialSearchBody);
const network = vi.fn();
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
  });
  history.replaceState(null, '', '/search');
  localStorage.setItem('mal_profile', JSON.stringify({ id: 'one' }));
  vi.stubGlobal(
    'fetch',
    network.mockReset().mockImplementation(async () => new Response('[]'))
  );
  activity.setStart.mockClear();
});
afterEach(() => {
  window.claimInitialSearch?.();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('consumes the exact signed-in POST once and preserves its start time', async () => {
  startPersonalizedSearch(initialSearchBody);
  expect(network).toHaveBeenCalledWith(
    '/api/search',
    expect.objectContaining({ method: 'POST', body: initialSearchBody, credentials: 'include' })
  );
  expect(await searchAnime(filters, options, undefined, activity)).toEqual({
    totalFiltered: 0,
    filteredList: [],
  });
  expect(activity.setStart).toHaveBeenCalledOnce();
  expect(network).toHaveBeenCalledOnce();
  await searchAnime(filters, options, undefined, activity);
  expect(network).toHaveBeenCalledTimes(2);
});
it('skips guests and custom URLs', () => {
  history.replaceState(null, '', '/search?q=Naruto');
  startPersonalizedSearch(initialSearchBody);
  history.replaceState(null, '', '/search');
  localStorage.clear();
  startPersonalizedSearch(initialSearchBody);
  expect(network).not.toHaveBeenCalled();
});
it.each(['account', 'payload', 'other tab', 'navigation', 'expired'])(
  'discards mismatched startup on %s',
  async (reason) => {
    startPersonalizedSearch(initialSearchBody);
    if (reason === 'account') localStorage.setItem('mal_profile', JSON.stringify({ id: 'two' }));
    if (reason === 'other tab')
      window.dispatchEvent(new StorageEvent('storage', { key: 'mal_profile' }));
    if (reason === 'navigation') window.dispatchEvent(new Event('pagehide'));
    if (reason === 'expired') window.dispatchEvent(new Event('mal_auth_expired'));
    await searchAnime(
      filters,
      reason === 'payload' ? { ...options, offset: 40 } : options,
      undefined,
      activity
    );
    expect(network.mock.calls[0][1].signal.aborted).toBe(true);
    expect(network).toHaveBeenCalledTimes(2);
    expect(activity.setStart).not.toHaveBeenCalled();
  }
);
it('forwards an early 401 through normal session expiry', async () => {
  network.mockResolvedValueOnce(new Response('', { status: 401 }));
  startPersonalizedSearch(initialSearchBody);
  await expect(searchAnime(filters, options, undefined, activity)).rejects.toMatchObject({
    status: 401,
  });
  expect(localStorage.getItem('mal_profile')).toBeNull();
  expect(network).toHaveBeenCalledOnce();
});
it('aborts the early fetch when the search is replaced', async () => {
  network.mockImplementationOnce(
    (_, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(init.signal.reason))
      )
  );
  const controller = new AbortController();
  startPersonalizedSearch(initialSearchBody);
  const result = searchAnime(filters, options, controller.signal, activity);
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(network).toHaveBeenCalledOnce();
});

it.each([200, 401])(
  'rejects a delayed %i after the account changes during the handoff',
  async (status) => {
    let finish!: (r: Response) => void;
    network.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    startPersonalizedSearch(initialSearchBody);
    const result = searchAnime(filters, options, undefined, activity);
    localStorage.setItem('mal_profile', JSON.stringify({ id: 'two' }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'mal_profile' }));
    finish(new Response('[]', { status }));
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(network.mock.calls[0][1].signal.aborted).toBe(true);
    expect(localStorage.getItem('mal_profile')).toBe(JSON.stringify({ id: 'two' }));
  }
);

it.each([true, false])(
  'keeps the original deadline even with an already resolved response (timers fired: %s)',
  async (fired) => {
    vi.useFakeTimers();
    startPersonalizedSearch(initialSearchBody);
    if (fired) await vi.advanceTimersByTimeAsync(12001);
    else vi.spyOn(performance, 'now').mockReturnValue(13000);
    try {
      await expect(searchAnime(filters, options, undefined, activity)).rejects.toMatchObject({
        name: 'TimeoutError',
      });
      expect(network).toHaveBeenCalledOnce();
    } finally {
      vi.restoreAllMocks();
    }
  }
);

it.each(['early', 'ordinary'])(
  'does not automatically repeat a timed-out %s POST, but allows manual retry',
  async (mode) => {
    vi.useFakeTimers();
    network.mockImplementationOnce(
      (_, init) =>
        new Promise((_, reject) =>
          init.signal.addEventListener('abort', () => reject(init.signal.reason))
        )
    );
    const client = createResourceClient();
    if (mode === 'early') startPersonalizedSearch(initialSearchBody);
    const run = () =>
      client.run('search', (signal) => searchAnime(filters, options, signal, activity));
    const request = run();
    await vi.advanceTimersByTimeAsync(15000);
    await request;
    expect(network).toHaveBeenCalledOnce();
    expect(client.entry('search').snapshot.error?.name).toBe('TimeoutError');
    await run();
    expect(network).toHaveBeenCalledTimes(2);
    expect(client.entry('search').snapshot.data).toEqual({ totalFiltered: 0, filteredList: [] });
  }
);
