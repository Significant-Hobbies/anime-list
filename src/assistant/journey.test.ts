// @vitest-environment node
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import worker from '../worker';
import { bindD1Database } from '../db/client';
import { createApiToken } from '../db/apiTokens';

const sqlite = new DatabaseSync(':memory:');
function prepare(sql: string, args: (number | string | null)[] = []) {
  return {
    bind: (...values: typeof args) => prepare(sql, values),
    all: () => ({ results: sqlite.prepare(sql).all(...args), meta: { changes: 1 } }),
  };
}
const fixtureDb = {
  prepare,
  withSession: () => fixtureDb,
  batch: async (statements: ReturnType<typeof prepare>[]) => {
    sqlite.exec('BEGIN');
    try {
      const output = statements.map((s) => s.all());
      sqlite.exec('COMMIT');
      return output;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  },
};
const env = {
  DB: fixtureDb as unknown as D1Database,
  JWT_SECRET: 'fixture-only',
  GOOGLE_CLIENT_ID: 'fixture',
};
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
let reader = '',
  writer = '',
  second = '';
async function call(name: string, args: Record<string, unknown>, token = writer) {
  const request = new Request('https://fixture.invalid/api/mcp', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const res = await worker.fetch(request, env, ctx);
  if (!res.ok) throw new Error('MCP HTTP status ' + res.status);
  return (await res.json()).result;
}
beforeAll(async () => {
  const dir = new URL('../../migrations/d1/', import.meta.url);
  for (const file of readdirSync(dir)
    .filter((n) => n.endsWith('.sql'))
    .sort())
    sqlite.exec(readFileSync(new URL(file, dir), 'utf8'));
  bindD1Database(env.DB);
  reader = (await createApiToken('a', 'reader')).token;
  writer = (await createApiToken('a', 'writer', true)).token;
  second = (await createApiToken('b', 'writer', true)).token;
  for (let i = 1; i <= 8; i++)
    sqlite
      .prepare(
        'INSERT INTO anime_data(mal_id,title,url,year,score,genres,themes,synopsis) VALUES(?,?,?,2024,?, ?, ?,?)'
      )
      .run(
        i,
        'Fantasy season ' + i,
        'https://example.invalid/' + i,
        i === 8 ? 6 : 8,
        '{"Fantasy":1}',
        '{"Isekai":1}',
        'A reincarnated hero learns magic in another world.'
      );
  sqlite.exec(
    "INSERT INTO manga_data(mal_id,title,url,score) VALUES(1,'Fantasy manga','https://example.invalid/m1',8)"
  );
});
afterAll(() => sqlite.close());

describe('scoped MCP tracking journey', () => {
  const key = { media_type: 'anime', catalog_id: 1 };
  const set = {
    entries: [{ ...key, watch_status: 'Watching', personal_rating: 8 }],
    user_authorized: true,
  };
  it('requires a write grant and user intent, including at alternative REST entry points', async () => {
    expect((await call('upsert_watchlist_entries', set, reader)).structuredContent.error.code).toBe(
      'forbidden'
    );
    expect(
      (await call('upsert_watchlist_entries', { entries: set.entries })).structuredContent.error
        .code
    ).toBe('invalid_argument');
    for (const path of ['watched/add', 'manga/watched/add', 'tokens']) {
      const res = await worker.fetch(
        new Request('https://fixture.invalid/api/' + path, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + reader, 'Content-Type': 'application/json' },
          body: '{}',
        }),
        env,
        ctx
      );
      expect(res.status).toBe(403);
    }
    expect(sqlite.prepare('SELECT count(*) AS n FROM anime_watchlist').get()?.n).toBe(0);
  });
  it('pages 101 manga through the same reader without mixing owners or media', async () => {
    const token = (await createApiToken('paged', 'reader')).token;
    sqlite.exec("INSERT INTO user_tags(id,user_id,name) VALUES('paged-tag','paged','Completed')");
    const insert = sqlite.prepare(
      "INSERT INTO manga_watchlist(user_id,mal_id,tag_id) VALUES('paged',?,'paged-tag')"
    );
    for (let id = 1; id <= 101; id++) insert.run(String(id));
    const args = { media_type: 'manga', limit: 100 };
    const first = (await call('get_watchlist', args, token)).structuredContent;
    expect(first.items.map((item: { catalog_id: number }) => item.catalog_id)).toEqual(
      Array.from({ length: 100 }, (_, i) => i + 1)
    );
    expect(first.items[0]).toMatchObject({ title: 'Fantasy manga', catalog_score: 8 });
    const last = (await call('get_watchlist', { ...args, offset: first.nextOffset }, token))
      .structuredContent;
    expect(last).toMatchObject({
      total: 101,
      items: [{ catalog_id: 101 }],
      nextOffset: null,
      hasMore: false,
    });
    expect((await call('get_watchlist', args, second)).structuredContent.total).toBe(0);
  });
  it('tracks seven exact seasons, preserves ratings, isolates owners and supports manga with the same ID', async () => {
    expect((await call('upsert_watchlist_entries', set)).structuredContent.succeeded).toBe(1);
    const bulk = {
      entries: Array.from({ length: 7 }, (_, i) => ({
        ...key,
        catalog_id: i + 1,
        watch_status: 'Done',
      })),
      user_authorized: true,
    };
    for (let retry = 0; retry < 2; retry++)
      expect((await call('upsert_watchlist_entries', bulk)).structuredContent.succeeded).toBe(7);
    const page = (await call('get_watchlist', { watch_statuses: ['Done'], limit: 4 }, reader))
      .structuredContent;
    expect(page).toMatchObject({ total: 7, returned: 4, nextOffset: 4 });
    expect(
      (await call('get_watchlist', { min_personal_rating: 8 }, reader)).structuredContent.items
    ).toMatchObject([{ catalog_id: 1, personal_rating: 8 }]);
    expect((await call('get_watchlist', {}, second)).structuredContent.total).toBe(0);
    const manga = { media_type: 'manga', catalog_id: 1, watch_status: 'Delaying' };
    expect(
      (await call('upsert_watchlist_entries', { entries: [manga], user_authorized: true }))
        .structuredContent.succeeded
    ).toBe(1);
    const compact = (await call('get_watchlist', { media_type: 'manga', view: 'compact' }, reader))
      .structuredContent;
    expect(compact.total).toBe(1);
    expect(compact.items).toEqual([
      { media_type: 'manga', catalog_id: 1, watch_status: 'Delaying', title: expect.any(String) },
    ]);
    const last = (
      await call(
        'get_watchlist',
        { media_type: 'anime', limit: 4, offset: page.nextOffset },
        reader
      )
    ).structuredContent;
    expect(last).toMatchObject({ total: 7, returned: 3, nextOffset: null, hasMore: false });
    expect(last.items.map((item: { catalog_id: number }) => item.catalog_id)).toEqual([5, 6, 7]);
    expect(
      (
        await call('upsert_watchlist_entries', {
          entries: [{ ...key, personal_rating: null }],
          user_authorized: true,
        })
      ).structuredContent.results[0].entry
    ).toMatchObject({ watch_status: 'Done', personal_rating: null });
    expect(
      (
        await call('remove_watchlist_entries', {
          entries: [manga].map(({ media_type, catalog_id }) => ({ media_type, catalog_id })),
          user_authorized: true,
        })
      ).structuredContent.succeeded
    ).toBe(1);
    expect((await call('get_watchlist', {}, reader)).structuredContent.total).toBe(7);
  });
  it('uses saved hard constraints, account history, and temporary overrides through the actual protocol', async () => {
    await call('update_user_preferences', {
      hard_filters: { min_score: 7 },
      user_authorized: true,
    });
    const fresh = (await call('discover_titles', { media_type: 'anime' })).structuredContent;
    expect(fresh.results).toEqual([]);
    const retry = (
      await call('discover_titles', { media_type: 'anime', filters: { min_score: 5 } })
    ).structuredContent;
    expect(retry.results.map((row: { mal_id: number }) => row.mal_id)).toEqual([8]);
    const stats = (await call('get_watchlist_stats', { media_type: 'anime' })).structuredContent;
    expect(stats.total).toBe(7);
    expect(stats.by_status).toContainEqual({ label: 'Done', count: 7 });
    const foreign = (await call('get_user_preferences', {}, second)).structuredContent;
    expect(foreign.hard_filters.min_score).toBeUndefined();
    const publicResult = (
      await call('semantic_search', { media_type: 'anime', query: 'magic' }, '')
    ).structuredContent;
    expect(publicResult.results.length).toBeGreaterThan(0);
  });
});

it('pages through the same viewing plan shown on the site and isolates connected owners', async () => {
  sqlite.exec(`
    UPDATE anime_data SET episodes = 8 WHERE mal_id = 1;
    UPDATE anime_data SET episodes = 2 WHERE mal_id = 2;
    UPDATE anime_data SET episodes = 5 WHERE mal_id = 3;
    INSERT INTO anime_schedule (user_id, mal_id, episodes_per_day, episodes_watched, sort_order)
    VALUES ('a', '1', 3, 1, 0), ('a', '2', 2, 0, 1), ('a', '4', 2, 0, 2),
           ('b', '3', 2, 0, 0);
  `);
  const site = await worker.fetch(
    new Request('https://fixture.invalid/api/schedule/timeline', {
      headers: { Authorization: 'Bearer ' + reader },
    }),
    env,
    ctx
  );
  expect(site.status).toBe(200);
  const plan = await site.json();

  const client = new Client({ name: 'viewing-plan-fixture', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL('https://fixture.invalid/api/mcp'), {
    requestInit: { headers: { Authorization: 'Bearer ' + reader } },
    fetch: async (request, init) => worker.fetch(new Request(request, init), env, ctx),
  });
  try {
    await client.connect(transport);
    await client.listTools();
    const items = await client.callTool({ name: 'get_schedule_items', arguments: { limit: 2 } });
    expect(items.isError).not.toBe(true);
    expect(items.structuredContent).toMatchObject({
      items: [{ mal_id: '1', episodes_per_day: 3, episodes_watched: 1 }, { mal_id: '2' }],
      total: 3,
      nextOffset: 2,
    });
    const unknownLength = await client.callTool({
      name: 'get_schedule_items',
      arguments: { offset: 2 },
    });
    expect(unknownLength.structuredContent).toMatchObject({
      items: [{ mal_id: '4' }],
      total: 3,
      nextOffset: null,
    });
    const first = await client.callTool({ name: 'get_schedule_timeline', arguments: { limit: 2 } });
    const secondPage = await client.callTool({
      name: 'get_schedule_timeline',
      arguments: { limit: 2, offset: 2 },
    });
    expect(first.isError).not.toBe(true);
    expect(secondPage.isError).not.toBe(true);
    expect(first.structuredContent).toMatchObject({
      nextOffset: 2,
      timeline: plan.timeline.slice(0, 2),
      stats: plan.stats,
    });
    expect(first.structuredContent?.stats).toMatchObject({ total_episodes: 9, total_days: 4 });
    expect(secondPage.structuredContent).toMatchObject({
      nextOffset: null,
      timeline: plan.timeline.slice(2),
    });
    expect(secondPage.structuredContent?.timeline).toMatchObject([
      { day: 2, entries: [{ mal_id: '1', episode_range: [8, 8], is_final_day: true }] },
      { day: 3, entries: [{ mal_id: '2', episode_range: [1, 2], is_final_day: true }] },
    ]);
  } finally {
    await client.close();
  }
  expect(
    (await call('get_schedule_timeline', { offset: 4 }, reader)).structuredContent
  ).toMatchObject({ timeline: [], nextOffset: null });
  expect(
    (await call('get_schedule_timeline', { limit: 1 }, second)).structuredContent
  ).toMatchObject({ timeline: [{ entries: [{ mal_id: '3' }] }], nextOffset: 1 });
  expect((await call('get_schedule_items', {}, second)).structuredContent).toMatchObject({
    items: [{ mal_id: '3' }],
    total: 1,
  });
  for (const tool of ['get_schedule_items', 'get_schedule_timeline']) {
    expect((await call(tool, {}, '')).structuredContent.error.code).toBe('unauthorized');
  }
});

it('returns an empty viewing plan and rejects invalid schedule pagination', async () => {
  const emptyReader = (await createApiToken('fixture-empty-plan', 'reader')).token;
  const items = await call('get_schedule_items', {}, emptyReader);
  expect(items.isError).not.toBe(true);
  expect(items.structuredContent).toEqual({ items: [], total: 0, nextOffset: null });

  const timeline = await call('get_schedule_timeline', {}, emptyReader);
  expect(timeline.isError).not.toBe(true);
  expect(timeline.structuredContent).toMatchObject({
    timeline: [],
    stats: { total_episodes: 0, total_days: 0 },
    nextOffset: null,
  });

  for (const [tool, maxLimit] of [
    ['get_schedule_items', 50],
    ['get_schedule_timeline', 30],
  ] as const) {
    expect((await call(tool, { limit: maxLimit + 1 }, emptyReader)).isError).toBe(true);
    expect((await call(tool, { offset: -1 }, emptyReader)).isError).toBe(true);
  }
});

it('imports historical completions through the website without inventing or overwriting dates', async () => {
  async function post(path: string, body: unknown) {
    const response = await worker.fetch(
      new Request('https://fixture.invalid/api/' + path, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + second, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
      ctx
    );
    expect(response.status).toBe(200);
    return response.json();
  }
  await post('watched/add', { mal_ids: ['102'], status: 'Watching' });
  await post('watched/add', { mal_ids: ['103'], status: 'Done' });
  const dates = () =>
    sqlite
      .prepare(
        "SELECT mal_id, completed_at FROM assistant_library WHERE user_id='b' AND media='anime' AND mal_id IN ('101','102','103') ORDER BY mal_id"
      )
      .all();
  const known = dates()[1].completed_at;
  expect(known).toEqual(expect.any(String));
  const body = {
    source: 'shelf',
    mode: 'replace',
    payload: JSON.stringify({
      anime: ['101', '102', '103'].map((id) => ({ id, status: 'Completed' })),
    }),
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await post('watchlist/import/apply', body)).toMatchObject({ imported: 3 });
    expect(dates()).toEqual([
      { mal_id: '101', completed_at: null },
      { mal_id: '102', completed_at: null },
      { mal_id: '103', completed_at: known },
    ]);
  }
});
