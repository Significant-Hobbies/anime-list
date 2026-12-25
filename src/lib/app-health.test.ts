import { afterEach, describe, expect, it, vi } from 'vitest';

import { observeRequest } from './app-health';

afterEach(() => vi.unstubAllGlobals());

async function telemetryFor(path: string, enabled = true) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const batch = JSON.parse(String(init?.body));
    return Response.json(batch);
  });
  vi.stubGlobal('fetch', fetchMock);
  const pending: Promise<unknown>[] = [];

  observeRequest(
    new Request(`https://anime.example${path}`),
    new Response(null, { status: 200 }),
    12,
    {
      APP_HEALTH_INGEST_KEY: 'test-ingest-key',
      APP_HEALTH_ENDPOINT_TELEMETRY: enabled ? '1' : undefined,
    },
    { waitUntil: (promise: Promise<unknown>) => pending.push(promise) } as ExecutionContext
  );

  await Promise.all(pending);
  return fetchMock;
}

describe('App Health route privacy', () => {
  it('sends no request telemetry by default even with an ingest key', async () => {
    const fetchMock = await telemetryFor('/api/anime/12345', false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses fixed templates for MAL, tag, and token identifiers', async () => {
    const cases = [
      ['/api/anime/12345', '/api/anime/:malId', '12345'],
      ['/api/manga/98765', '/api/manga/:malId', '98765'],
      [
        '/api/watchlist/tags/my-private-tag/update',
        '/api/watchlist/tags/:tagId/update',
        'my-private-tag',
      ],
      ['/api/tokens/pat_secret-looking/revoke', '/api/tokens/:id/revoke', 'pat_secret-looking'],
    ];

    for (const [path, route, identifier] of cases) {
      const fetchMock = await telemetryFor(path);
      const batch = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
      expect(batch.events[0].route).toBe(route);
      expect(Number.isInteger(batch.events[0].timestamp)).toBe(true);
      expect(JSON.stringify(batch)).not.toContain(identifier);
    }
  });

  it('skips unknown API paths and arbitrary username-like routes', async () => {
    for (const path of ['/api/users/private-user/token-abc', '/private-user/profile']) {
      const fetchMock = await telemetryFor(path);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });
});

it('limits unconfigured 5xx reporting to one safe log per five minutes per isolate', async () => {
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', send);
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as ExecutionContext;
  const request = new Request('https://example.org/api/anime/private-id?q=private-query');
  const env = { APP_HEALTH_INGEST_KEY: 'test-key' };
  const error = new Response(null, { status: 503 });
  try {
    observeRequest(request, error, 1, {}, ctx);
    observeRequest(request, error, 1, { ...env, APP_HEALTH_ENDPOINT_TELEMETRY: '0' }, ctx);
    observeRequest(request, new Response(null, { status: 404 }), 1, env, ctx);
    expect(send).not.toHaveBeenCalled();
    for (let i = 0; i < 100; i++) observeRequest(request, error, 1, env, ctx);
    expect(send).toHaveBeenCalledTimes(1);
    const [url, options] = send.mock.calls[0];
    expect(url).toBe('https://ingest.sassmaker.com/v1/logs');
    expect(options.body).not.toContain('private-');
    expect(JSON.parse(options.body).logs).toMatchObject([
      {
        event: 'request.failed',
        level: 'error',
        props: { route: '/api/anime/:malId', status: 503 },
      },
    ]);
    now.mockReturnValue(1_300_000);
    send.mockRejectedValueOnce(new Error('collector unavailable'));
    observeRequest(request, error, 1, env, ctx);
    await Promise.all(pending);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    now.mockRestore();
  }
});
