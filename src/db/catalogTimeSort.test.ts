// @vitest-environment node
import { gzipSync } from 'node:zlib';
import { cardColumns } from './searchCards';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAllAnime, getSimpleAnimeSearchPage } from './animeData';
import { getAllManga } from './mangaData';
import { getEnrichedAnimeWatchlist } from './watchlist';
import { getDb, setDbClient, type DatabaseStatement } from './client';
import { getScoreSortedList } from '../utils/statistics';
import { filterRequestSchema } from '../validators/animeFilters';
import { mangaFilterRequestSchema } from '../validators/mangaFilters';
import { mangaStore } from '../store/mangaStore';
import { animeStore } from '../store/animeStore';
import {
  coldDefaultSearch,
  getSearchSnapshot,
  searchHistory,
  openSearchSnapshot,
} from './searchSnapshot';
import { refreshSearchSummary } from './searchSummary';
import { DEFAULT_ANIME_ADVANCED_FILTERS } from '../../lib/animeSearchDefaults';
import {
  searchWithSnapshot,
  executeProjectedSearch,
  executeSearch,
} from '../controllers/searchController';
import { registerMangaRoutes } from '../worker/mangaRoutes';

let db: DatabaseSync;
let statementsRead: string[];
const rows = [
  [10, '2026-01-01T09:00:00Z', '2026-11-11 09:00:00', 2026],
  [20, '2026-10-01T09:00:00Z', '2026-11-11 08:00:00', 2026],
  [30, '2026-10-01T14:30:00+05:30', '2026-11-11T13:30:00+05:30', 2026],
  [40, null, 'invalid', 2025],
  [50, 'invalid', null, null],
  [60, '2026-10-01T09:00:00.001Z', '2026-11-11 08:00:00.001', 2026],
  [70, '1960-01-01', '1960-01-01', 1960],
] as const;

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  statementsRead = [];
  db.exec(readFileSync(new URL('../../migrations/d1/0001_initial.sql', import.meta.url), 'utf8'));
  db.exec(
    readFileSync(
      new URL('../../migrations/d1/0008_catalog_title_metadata.sql', import.meta.url),
      'utf8'
    )
  );
  for (const table of ['anime_data', 'manga_data']) {
    const released = table === 'anime_data' ? 'aired_from' : 'published_from';
    const insert = db.prepare(
      `INSERT INTO ${table} (mal_id, url, title, ${released}, created_at, year) VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const [id, release, added, year] of rows) {
      insert.run(
        id,
        `https://example.invalid/${id}`,
        `Title ${id}`,
        release,
        table === 'manga_data' && added === null ? 'invalid' : added,
        year
      );
    }
  }
  const execute = async (statement: DatabaseStatement) => {
    const { sql, args = [] } = typeof statement === 'string' ? { sql: statement } : statement;
    statementsRead.push(sql);
    return {
      rows: db.prepare(sql).all(...(args as (string | number | null)[])),
      rowsAffected: 0,
    };
  };
  setDbClient({ execute, batch: (statements) => Promise.all(statements.map(execute)) });
});

afterEach(() => {
  vi.restoreAllMocks();
  animeStore.clearStore();
  mangaStore.clearStore();
  db.close();
});

it('enriches only saved IDs in one indexed read, retaining missing titles and notes', async () => {
  db.exec(`
    UPDATE anime_data SET title_english='English', genres='{"Action":1}', score=8 WHERE mal_id=10;
    INSERT INTO user_tags(id,user_id,name) VALUES ('a','reader',' Done '), ('b','other','Watching');
    INSERT INTO anime_watchlist(user_id,mal_id,tag_id,title,note) VALUES
      ('reader','10','a','Saved','keep'), ('reader','900','a','Removed',NULL),
      ('reader','999','a',NULL,NULL), ('other','20','b','Private','other');
  `);
  const items = await getEnrichedAnimeWatchlist('reader');
  expect(items).toHaveLength(3);
  expect(items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        mal_id: '10',
        title: 'English',
        score: 8,
        genres: ['Action'],
        watchStatus: 'Done',
        note: 'keep',
      }),
      expect.objectContaining({ mal_id: '900', title: 'Removed', genres: [] }),
      expect.objectContaining({ mal_id: '999', title: 'ID: 999', genres: [] }),
    ])
  );
  expect(statementsRead).toHaveLength(1);
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + statementsRead[0]).all('reader');
  expect(
    plan.some((row) => String(row.detail).includes('SEARCH c USING INTEGER PRIMARY KEY'))
  ).toBe(true);
  expect(await getEnrichedAnimeWatchlist('empty')).toEqual([]);
  expect(animeStore.freshCatalog()).toBeUndefined();
  await animeStore.getAnimeList();
  expect(await getEnrichedAnimeWatchlist('reader', animeStore.freshCatalog())).toEqual(items);
  expect(statementsRead.at(-1)).not.toContain('anime_data');
  expect(await getEnrichedAnimeWatchlist('empty', animeStore.freshCatalog())).toEqual([]);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_001);
  expect(animeStore.freshCatalog()).toBeUndefined();
});

it('starts the personal read before a cold catalog resolves', async () => {
  const catalog = await getAllAnime();
  let finish!: (value: typeof catalog) => void;
  vi.spyOn(animeStore, 'getAnimeList').mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const request = filterRequestSchema.parse({ filters: [], hideWatched: ['Done'] });
  const pending = executeSearch({ ...request, userId: 'reader' });
  const started = statementsRead.some((sql) => sql.includes('FROM anime_watchlist'));
  finish(catalog);
  await pending;
  expect(started).toBe(true);
});

describe('anime discovery eligibility and franchise ranking', () => {
  it('warms the exact Done and Delaying alternatives with one watchlist read', async () => {
    db.exec(
      readFileSync(
        new URL('../../migrations/d1/0006_assistant_franchises.sql', import.meta.url),
        'utf8'
      )
    );
    db.exec(`
      UPDATE anime_data SET score=8;
      INSERT INTO user_tags(id,user_id,name) VALUES
        ('done','reader','Completed'), ('defer','reader','Deferred'), ('drop','reader','Dropped');
      INSERT INTO anime_watchlist(user_id,mal_id,tag_id) VALUES
        ('reader','10','done'), ('reader','20','defer'), ('reader','30','drop');
      INSERT INTO assistant_franchise_edges VALUES (10,'sequel','anime',40,'Title 40');
    `);
    const request = filterRequestSchema.parse({
      filters: [],
      sortBy: 'recommended',
      hideWatched: ['Completed', 'Deferred', 'Dropped'],
      warmWatchTags: ['Completed', 'Deferred'],
    });
    const bundled = await executeSearch({ ...request, userId: 'reader' });
    expect(statementsRead.filter((sql) => sql.includes('JOIN user_tags ut'))).toHaveLength(1);
    expect(bundled.watchStatusPages?.map(({ hideWatched }) => hideWatched)).toEqual([
      ['Deferred', 'Dropped'],
      ['Completed', 'Dropped'],
      ['Dropped'],
    ]);
    for (const { hideWatched, ...page } of bundled.watchStatusPages ?? []) {
      const direct = await executeSearch({
        ...request,
        hideWatched,
        userId: 'reader',
        warmWatchTags: undefined,
      });
      expect(page).toEqual({
        totalFiltered: direct.totalFiltered,
        filteredList: direct.filteredList,
      });
    }
    const laterPage = await executeSearch({ ...request, userId: 'reader', offset: 1 });
    expect(laterPage.watchStatusPages).toBeUndefined();
  });

  it('applies the airing window and strict manual floors equally in SQL and memory', async () => {
    const now = Date.parse('2026-12-02T10:00:00Z');
    vi.spyOn(Date, 'now').mockReturnValue(now);
    db.exec('UPDATE anime_data SET score=8, year=2026, members=50000');
    const setTitle = db.prepare(
      'UPDATE anime_data SET status=?, aired_from=?, members=? WHERE mal_id=?'
    );
    const earliest = now - 84 * 86_400_000;
    setTitle.run('Finished Airing', '2026-06-01', 125_000, 10);
    setTitle.run('Currently Airing', '2026-11-04', 50_000, 20);
    setTitle.run('Currently Airing', new Date(earliest).toISOString(), 50_000, 30);
    setTitle.run('Currently Airing', new Date(earliest - 1).toISOString(), 50_000, 40);
    setTitle.run('Currently Airing', null, 50_000, 50);
    setTitle.run('Finished Airing', '2026-11-05', 50_000, 60);
    setTitle.run('Currently Airing', '2026-12-05', 50_000, 70);

    const request = filterRequestSchema.parse({ filters: [], defaultPopularity: true });
    const ids = (result: Awaited<ReturnType<typeof executeSearch>>) =>
      result.filteredList.map((item) => item.id).sort((a, b) => a - b);
    for (const sortBy of ['score', undefined] as const) {
      const defaults = await executeSearch({ ...request, sortBy });
      expect(defaults.cachePath).toBe(sortBy ? 'd1' : 'memory');
      expect(ids(defaults)).toEqual([10, 20, 30]);
      expect(ids(await executeSearch({ ...request, sortBy, airing: 'yes' }))).toEqual([20, 30]);
      const manual = filterRequestSchema.parse({
        sortBy,
        filters: [{ field: 'members', action: 'GREATER_THAN_OR_EQUALS', value: 100_000 }],
      });
      expect(ids(await executeSearch(manual))).toEqual([10]);
    }
  });

  it('applies confirmed links for each account with one catalog read across concurrent searches', async () => {
    db.exec(
      readFileSync(
        new URL('../../migrations/d1/0006_assistant_franchises.sql', import.meta.url),
        'utf8'
      )
    );
    db.exec(`
      UPDATE anime_data SET score=8, year=2024, aired_from=NULL;
      INSERT INTO user_tags(id,user_id,name) VALUES ('a-done','alice','Completed'), ('a-drop','alice','Dropped');
      INSERT INTO anime_watchlist(user_id,mal_id,tag_id) VALUES ('alice','10','a-done'), ('alice','20','a-drop');
      INSERT INTO assistant_franchise_edges VALUES
        (30,'prequel','anime',10,'Done title'),
        (10,'sequel','anime',30,'Linked title'),
        (10,'side story','anime',50,'Mixed signals'),
        (20,'side story','anime',50,'Mixed signals'),
        (20,'sequel','anime',60,'Dropped sequel'),
        (10,'character','anime',70,'Unrelated crossover'),
        (10,'source','manga',40,'Unrelated manga');
    `);
    const request = filterRequestSchema.parse({
      filters: [],
      sortBy: 'recommended',
      hideWatched: ['Completed', 'Dropped'],
    });
    const search = (userId: string) => executeSearch({ ...request, userId });
    const ids = (result: Awaited<ReturnType<typeof search>>) =>
      result.filteredList.map((item) => item.id);
    const results = await Promise.all([search('alice'), search('alice'), search('bob')]);
    expect(ids(results[0])).toEqual([30, 40, 50, 70, 60]);
    expect(ids(results[1])).toEqual(ids(results[0]));
    expect(ids(results[2])).toEqual([10, 20, 40, 50, 70]);
    const points = results[0].filteredList.map(({ points }) => points!);
    expect(points[0] / points[1]).toBeCloseTo(1.35);
    expect(points[4] / points[1]).toBeCloseTo(1 / 1.35);
    db.exec("UPDATE anime_watchlist SET tag_id='a-drop' WHERE mal_id='10' AND user_id='alice'");
    expect(ids(await search('alice'))).toEqual([40, 70, 30, 50, 60]);
    expect(
      statementsRead.filter((sql) => sql.includes('FROM assistant_franchise_member_edges'))
    ).toHaveLength(1);
  });
  it('keeps one result per sequel chain and guides viewing without relaxing the filters', async () => {
    db.exec(
      readFileSync(
        new URL('../../migrations/d1/0006_assistant_franchises.sql', import.meta.url),
        'utf8'
      )
    );
    db.exec(`
      UPDATE anime_data SET score=7 WHERE mal_id IN (10,20,30,40);
      UPDATE anime_data SET score=8 WHERE mal_id=20;
      UPDATE anime_data SET score=9 WHERE mal_id=30;
      DELETE FROM anime_data WHERE mal_id IN (50,60,70);
      INSERT INTO user_tags(id,user_id,name) VALUES ('done','reader','Done'), ('watching','reader','Watching');
      INSERT INTO assistant_franchise_edges VALUES
        (10,'sequel','anime',20,'Title 20'),
        (20,'sequel','anime',30,'Title 30'),
        (30,'prequel','anime',10,'Title 10'),
        (30,'side story','anime',40,'Title 40');
    `);
    const request = filterRequestSchema.parse({ filters: [], sortBy: 'recommended', pagesize: 1 });
    const search = (overrides: Partial<Parameters<typeof executeSearch>[0]> = {}) =>
      executeSearch({ ...request, userId: 'reader', ...overrides });

    const initial = await search();
    expect(initial).toMatchObject({
      totalFiltered: 2,
      filteredList: [
        {
          id: 10,
          series: {
            earlier: [],
            matching: expect.arrayContaining([
              expect.objectContaining({ id: 20, title: 'Title 20' }),
              expect.objectContaining({ id: 30, title: 'Title 30' }),
            ]),
          },
        },
      ],
    });
    expect(await search({ offset: 1 })).toMatchObject({
      totalFiltered: 2,
      filteredList: [{ id: 40 }],
    });

    const latestFilter = filterRequestSchema.parse({
      filters: [{ field: 'title', action: 'CONTAINS', value: 'Title 30' }],
    }).filters;
    expect(await search({ filters: latestFilter })).toMatchObject({
      totalFiltered: 1,
      filteredList: [
        {
          id: 30,
          series: {
            earlier: [{ id: 10 }, { id: 20 }],
            watchFirst: { id: 10, title: 'Title 10' },
          },
        },
      ],
    });

    db.exec(
      "INSERT INTO anime_watchlist(user_id,mal_id,tag_id) VALUES ('reader','10','done'), ('reader','20','watching')"
    );
    expect(await search({ hideWatched: ['Done'] })).toMatchObject({
      totalFiltered: 2,
      filteredList: [{ id: 20, series: { earlier: [{ id: 10, watchStatus: 'Done' }] } }],
    });
    expect(await search({ filters: latestFilter })).toMatchObject({
      filteredList: [
        {
          id: 30,
          series: {
            earlier: [
              { id: 10, watchStatus: 'Done' },
              { id: 20, watchStatus: 'Watching' },
            ],
            watchFirst: { id: 20, title: 'Title 20', watchStatus: 'Watching' },
          },
        },
      ],
    });
    db.exec("UPDATE anime_watchlist SET tag_id='done' WHERE mal_id='20'");
    const next = await search();
    expect(next).toMatchObject({
      filteredList: [
        {
          id: 30,
          series: {
            earlier: [
              { id: 10, watchStatus: 'Done' },
              { id: 20, watchStatus: 'Done' },
            ],
          },
        },
      ],
    });
    expect(next.filteredList[0].series?.watchFirst).toBeUndefined();
    expect(await search({ includeWatched: ['Done'], pagesize: 10 })).toMatchObject({
      totalFiltered: 2,
      filteredList: expect.arrayContaining([
        expect.objectContaining({ id: 10 }),
        expect.objectContaining({ id: 20 }),
      ]),
    });
    expect(
      statementsRead.filter((sql) => sql.includes('FROM assistant_franchise_member_edges'))
    ).toHaveLength(1);
  });
});

describe('catalog time sorting', () => {
  it.each([filterRequestSchema, mangaFilterRequestSchema])(
    'accepts separate time sorts and preserves the legacy time alias as release year',
    (schema) => {
      for (const sortBy of ['released_at', 'created_at', 'year']) {
        expect(schema.parse({ filters: [], sortBy }).sortBy).toBe(sortBy);
      }
      expect(schema.parse({ filters: [], sortBy: 'time' }).sortBy).toBe('year');
    }
  );

  it('retains original catalog timestamps when loading anime and manga', async () => {
    expect((await getAllAnime())[0]).toHaveProperty('created_at', '2026-11-11 09:00:00');
    expect((await getAllManga())[0]).toHaveProperty('created_at', '2026-11-11 09:00:00');
  });

  it.each([
    ['released_at', [60, 20, 30, 10, 40, 70, 50]],
    ['created_at', [10, 60, 20, 30, 70, 40, 50]],
  ] as const)(
    'keeps SQL and cached %s ordering identical through pagination',
    async (sortBy, expected) => {
      const parsed = filterRequestSchema.parse({ filters: [], sortBy });
      if (parsed.sortBy !== sortBy) throw new Error('Time sort changed during validation');
      const list = await getAllAnime();
      const cached = getScoreSortedList([...list].reverse(), [], parsed.sortBy);
      expect(cached.map((item) => item.mal_id)).toEqual(expected);
      const sql = await getSimpleAnimeSearchPage({ ...parsed, sortBy, pagesize: 20 });
      expect(sql?.page.map((item) => item.mal_id)).toEqual(expected);
      expect(sql?.page.map((item) => item.points)).toEqual(cached.map((item) => item.points));

      const paged = await getSimpleAnimeSearchPage({ ...parsed, sortBy, pagesize: 2, offset: 1 });
      const cachedPage = getScoreSortedList([...list].reverse(), [], parsed.sortBy, 3).slice(1, 3);
      expect(paged?.page.map((item) => item.mal_id)).toEqual(expected.slice(1, 3));
      expect(cachedPage.map((item) => item.mal_id)).toEqual(expected.slice(1, 3));
    }
  );

  it.each([
    ['released_at', [20, 30]],
    ['created_at', [60, 20]],
  ] as const)(
    'serves a stable newest-first manga %s page through HTTP',
    async (sortBy, expected) => {
      const app = new Hono();
      const auth = async (_c: unknown, next: () => Promise<void>) => next();
      registerMangaRoutes(app, { requireAuth: auth, optionalAuth: auth });
      await mangaStore.setMangaList((await getAllManga()).reverse());
      const response = await app.request('/api/manga/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filters: [], sortBy, pagesize: 2, offset: 1 }),
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.totalFiltered).toBe(rows.length);
      expect(body.filteredList.map((item: { id: number }) => item.id)).toEqual(expected);
    }
  );
});

describe('database-first recommendations', () => {
  beforeEach(async () => {
    for (const migration of [
      '0006_assistant_franchises',
      '0016_anime_search_summary',
      '0017_anime_card_generation',
      '0018_anime_search_indexes',
    ]) {
      db.exec(
        readFileSync(new URL(`../../migrations/d1/${migration}.sql`, import.meta.url), 'utf8')
      );
    }
    db.exec(`UPDATE anime_data SET score=7+mal_id*0.01,scored_by=5000,members=101000,
 genres='{"Action":1}',synopsis='Glacial adventure',themes='{"Space":1}';
 UPDATE anime_data SET members=4 WHERE mal_id=10;
 INSERT INTO assistant_franchise_edges VALUES (10,'sequel','anime',20,'Title 20');
 INSERT INTO catalog_title_metadata VALUES('anime',30,'["Night flight"]','[]');
 INSERT INTO user_tags(id,user_id,name) VALUES ('a','reader','Done'),('b','other','Watching');
 INSERT INTO anime_watchlist(user_id,mal_id,tag_id,note) VALUES
 ('reader','10','a','private'),('reader','40','a',NULL),('other','30','b',NULL);`);
    await refreshSearchSummary();
  });

  it('keeps directed and missing predecessors distinct from related titles', async () => {
    db.exec(`INSERT INTO assistant_franchise_edges VALUES
      (20,'prequel','anime',10,'Duplicate'),(20,'prequel','anime',30,'Earlier'), (30,'side story','anime',40,'Side'),
      (10,'prequel','anime',999,'Missing'), (40,'sequel','anime',50,'Next');
      UPDATE anime_data SET title_english='Earlier' WHERE mal_id=30;`);
    await refreshSearchSummary();
    const snapshot = await openSearchSnapshot();
    const index = snapshot!.index;
    expect(index.previous.get(20)).toEqual(new Set([10, 30]));
    expect(index.previous.get(10)).toEqual(new Set([999]));
    expect(index.catalog.has(999)).toBe(false);
    expect(index.catalog.get(30)?.title).toBe('Earlier');
    expect(index.links.get(30)?.has(40)).toBe(true);
    expect(index.series.get(30)).not.toBe(index.series.get(40));
    expect(index.previous.get(50)).toEqual(new Set([40]));
  });

  it('transfers overlapping cards once, retaining saved order, status and missing IDs', async () => {
    db.exec(`UPDATE anime_data SET synopsis='Distinct synopsis ' || mal_id;
      INSERT INTO anime_watchlist(user_id,mal_id,tag_id,title) VALUES
      ('reader','50','a',NULL),('reader','999','a','Missing title');`);
    await refreshSearchSummary();
    const client = getDb();
    const execute = client.execute;
    let saved: Record<string, unknown>[] = [];
    vi.spyOn(client, 'execute').mockImplementation(async (statement) => {
      const result = await execute(statement);
      if (typeof statement !== 'string' && statement.sql.includes('json_array(aw.mal_id'))
        saved = result.rows;
      return result;
    });
    statementsRead.length = 0;
    const result = await coldDefaultSearch('reader');
    expect(statementsRead).toHaveLength(4);
    expect(saved.find((row) => JSON.parse(String(row.h))[0] === '40')?.card).toBeNull();
    expect(saved.find((row) => JSON.parse(String(row.h))[0] === '10')?.card).toContain(
      'Distinct synopsis 10'
    );
    expect(result?.history.map((item) => item.synopsis)).toEqual([
      'Distinct synopsis 10',
      'Distinct synopsis 40',
      'Distinct synopsis 50',
    ]);
    expect(result?.watchlist.anime['999']).toMatchObject({
      status: 'Done',
      title: 'Missing title',
    });
    expect(result?.snapshot.details.get(40)).not.toHaveProperty('note');
    expect(await searchHistory('reader', result!.snapshot)).toEqual({
      history: result?.history,
      watchlist: result?.watchlist,
    });
    expect(statementsRead).toHaveLength(5);
  });

  it('preserves exact scores, escaped text and nullable fields across compact history reads', async () => {
    const score = 7.123456789012345;
    const title = 'Saved "title" 🎬\nsecond line';
    db.prepare(
      'UPDATE anime_data SET score=?,title=?,title_english=NULL,synopsis=? WHERE mal_id=10'
    ).run(score, title, title);
    db.prepare("UPDATE anime_watchlist SET title=? WHERE user_id='reader' AND mal_id='10'").run(
      title
    );
    await refreshSearchSummary();
    const cold = (await coldDefaultSearch('reader'))!;
    expect(cold.history.find((item) => item.mal_id === 10)).toMatchObject({
      score,
      title,
      synopsis: title,
    });
    expect(cold.watchlist.anime['10'].title).toEqual(title);
    expect(await searchHistory('reader', cold.snapshot)).toEqual({
      watchlist: cold.watchlist,
      history: cold.history,
    });
  });

  it('overlaps cold reads, shares only public work and preserves all four personalized pages', async () => {
    const request = filterRequestSchema.parse({
      sortBy: 'recommended',
      filters: DEFAULT_ANIME_ADVANCED_FILTERS,
      defaultPopularity: true,
      hideWatched: ['Done', 'Watching'],
      warmWatchTags: ['Done', 'Watching'],
    });
    const readers = ['reader', 'other'];
    const expected = await Promise.all(
      readers.map((userId) => executeSearch({ ...request, userId }))
    );
    const client = getDb();
    const batch = client.batch;
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const reads = vi.spyOn(client, 'batch').mockImplementationOnce(async (statements, mode) => {
      await gate;
      return batch(statements, mode);
    });
    statementsRead.length = 0;
    const timings: string[] = [];
    const searches = readers.map((userId) =>
      searchWithSnapshot({ ...request, userId, timings: userId === 'reader' ? timings : [] })
    );
    try {
      expect(reads).toHaveBeenCalledTimes(1);
      expect(statementsRead.filter((s) => s.includes('json_array(aw.mal_id'))).toHaveLength(2);
      expect(statementsRead.filter((s) => s.includes('SELECT s.generation,c.mal_id'))).toHaveLength(
        1
      );
    } finally {
      resume();
    }
    const results = await Promise.all(searches);
    expect(results).toEqual(expected.map((page) => ({ ...page, cachePath: 'projected' })));
    expect(results[0].watchStatusPages).toHaveLength(3);
    expect(timings.map((t) => t.split(';')[0]).sort()).toEqual([
      'candidates',
      'franchises',
      'history',
      'unpack',
    ]);
    expect(statementsRead).toHaveLength(5);
    statementsRead.length = 0;
    expect(await searchWithSnapshot({ ...request, userId: 'reader' })).toEqual(results[0]);
    expect(statementsRead).toHaveLength(1);
  });

  it.each([true, false])(
    'discards a racing candidate read (empty=%s) and immediately recovers',
    async (empty) => {
      if (empty) db.exec('UPDATE anime_data SET members=1');
      const client = getDb();
      const execute = client.execute;
      const request = {
        ...filterRequestSchema.parse({
          sortBy: 'recommended',
          filters: DEFAULT_ANIME_ADVANCED_FILTERS,
          defaultPopularity: true,
        }),
        userId: 'other',
      };
      const batch = client.batch;
      if (empty) {
        vi.spyOn(client, 'batch').mockImplementationOnce(async (statements, mode) => {
          await Promise.resolve();
          return batch(statements, mode);
        });
      }
      vi.spyOn(client, 'execute').mockImplementationOnce(async (statement) => {
        const result = empty ? execute(statement) : null;
        db.exec('UPDATE anime_data SET members=123456 WHERE mal_id=10');
        return result ?? execute(statement);
      });
      expect((await searchWithSnapshot(request)).cachePath).toBe('memory');
      const retry = await searchWithSnapshot(request);
      expect(retry.cachePath).toBe('projected');
      expect(retry.filteredList.length).toBeGreaterThan(0);
    }
  );

  it.each([
    "UPDATE anime_data SET members=1,image='edited.jpg' WHERE mal_id=40",
    "UPDATE anime_search_summary SET payload=json_set(payload,'$.packed.cards',42)",
    "UPDATE anime_search_summary SET payload=json_set(payload,'$.packed.cards','invalid')",
    ...['[]', '[{}]', '{}', '[null]'].map(
      (value) =>
        `UPDATE anime_search_summary SET payload=json_set(payload,'$.packed.cards','${gzipSync(value).toString('base64')}')`
    ),
    "UPDATE anime_search_summary SET payload=json_remove(payload,'$.packed')",
    "UPDATE anime_search_summary SET payload=json_set(payload,'$.packed.key','old')",
  ])('uses live rows when the projection is unavailable after %s', async (edit) => {
    db.exec(edit);
    const timings: string[] = [];
    const request = {
      ...filterRequestSchema.parse({
        sortBy: 'recommended',
        filters: DEFAULT_ANIME_ADVANCED_FILTERS,
        defaultPopularity: true,
      }),
      userId: 'reader',
    };
    const expected = await executeSearch(request);
    expect(await searchWithSnapshot({ ...request, timings })).toEqual({
      ...expected,
      cachePath: 'projected',
    });
    expect(timings.some((t) => t.startsWith('unpack;'))).toBe(false);
  });

  it.each([
    { url: null },
    { score: null },
    { year: null },
    { themes: '{"Bogus":{}}' },
    { genres: '{"Bogus":"bad"}' },
    { members: null },
  ])('repairs bad card fields %j', async (edit) => {
    const row = db.prepare(`SELECT ${cardColumns} FROM anime_data c WHERE mal_id=40`).get();
    const data = gzipSync(
      JSON.stringify([{ ...row, status: 'Finished Airing', ...edit }])
    ).toString('base64');
    db.prepare("UPDATE anime_search_summary SET payload=json_set(payload,'$.packed.cards',?)").run(
      data
    );
    const timings: string[] = [];
    await coldDefaultSearch('reader', timings);
    expect(timings.some((t) => t.startsWith('repair;'))).toBe(true);
  });

  it.each([false, true])(
    'repairs invalid nested JSON using the live generation (race=%s)',
    async (race) => {
      const bad = db.prepare(`SELECT ${cardColumns} FROM anime_data c WHERE mal_id=40`).get();
      const corrupt = gzipSync(JSON.stringify([{ ...bad, genres: '{' }])).toString('base64');
      db.prepare(
        "UPDATE anime_search_summary SET payload=json_set(payload,'$.packed.cards',?)"
      ).run(corrupt);
      const client = getDb();
      const execute = client.execute;
      vi.spyOn(client, 'execute').mockImplementation(async (statement) => {
        if (
          race &&
          typeof statement !== 'string' &&
          statement.sql.startsWith('SELECT s.generation,c.mal_id')
        )
          db.exec('UPDATE anime_data SET members=1 WHERE mal_id=40');
        return execute(statement);
      });
      const timings: string[] = [];
      const search = coldDefaultSearch('reader', timings);
      if (race) await expect(search).rejects.toThrow('Catalog changed');
      else expect((await search)?.snapshot.defaults?.some((item) => item.mal_id === 40)).toBe(true);
      expect(timings.some((t) => t.startsWith('repair;'))).toBe(true);
    }
  );

  it('uses both search indexes for the real default statements', async () => {
    const client = getDb();
    const execute = client.execute;
    const plans: string[] = [];
    vi.spyOn(client, 'execute').mockImplementation(async (statement) => {
      if (typeof statement !== 'string' && statement.sql.includes('SELECT s.generation,c.mal_id')) {
        plans.push(
          ...db
            .prepare('EXPLAIN QUERY PLAN ' + statement.sql)
            .all(...(statement.args as number[]))
            .map((row) => String(row.detail))
        );
      }
      return execute(statement);
    });
    await searchWithSnapshot({
      ...filterRequestSchema.parse({
        sortBy: 'recommended',
        filters: DEFAULT_ANIME_ADVANCED_FILTERS,
        defaultPopularity: true,
      }),
      userId: 'reader',
    });
    const edges = statementsRead.find((sql) => sql.includes('AS edges'))!;
    plans.push(
      ...db
        .prepare('EXPLAIN QUERY PLAN ' + edges)
        .all()
        .map((row) => String(row.detail))
    );
    expect(plans.join(' ')).toContain('idx_anime_default_window');
    expect(plans.join(' ')).toContain('COVERING INDEX idx_anime_franchise_groups');
    expect(plans.join(' ')).not.toMatch(/SCAN c\b|TEMP B-TREE/);
  });

  it('matches legacy pages across cold, warm, alias, series and account changes', async () => {
    const snapshot = await openSearchSnapshot();
    expect(snapshot).toBeTruthy();
    const request = {
      sortBy: 'recommended',
      filters: DEFAULT_ANIME_ADVANCED_FILTERS,
      defaultPopularity: true,
      hideWatched: ['Done'],
      warmWatchTags: ['Done', 'Watching'],
    };
    for (const extra of [
      {},
      { offset: 1, pagesize: 2 },
      { filters: [], defaultPopularity: false },
      { filters: [{ field: 'title', action: 'CONTAINS', value: 'night' }] },
      { filters: [{ field: 'title', action: 'CONTAINS', value: 'Title 20' }] },
      { includeWatched: ['Done'], hideWatched: [] },
    ]) {
      for (const userId of ['reader', 'other', 'new']) {
        const params = { ...filterRequestSchema.parse({ ...request, ...extra }), userId };
        const expected = await executeSearch(params);
        statementsRead.length = 0;
        const actual = await executeProjectedSearch(params, snapshot!);
        expect(actual).toEqual({ ...expected, cachePath: actual.cachePath });
        expect(statementsRead.some((sql) => sql.includes('SELECT c.*,m.aliases,m.studios'))).toBe(
          false
        );
      }
    }
    db.exec("DELETE FROM anime_watchlist WHERE user_id='reader'");
    const params = { ...filterRequestSchema.parse(request), userId: 'reader' };
    const actual = await executeProjectedSearch(params, snapshot!);
    expect(actual.filteredList).toEqual((await executeSearch(params)).filteredList);
    expect(JSON.stringify([...snapshot!.details.values()])).not.toContain('private');
  });

  it('reuses public search cards but reads current notes, status, additions and missing titles per account', async () => {
    const cold = await getEnrichedAnimeWatchlist('reader');
    const snapshot = await getSearchSnapshot();
    await searchHistory('reader', snapshot!);
    statementsRead.length = 0;
    expect(await getEnrichedAnimeWatchlist('reader')).toEqual(cold);
    expect(statementsRead).toHaveLength(1);
    expect(statementsRead[0]).not.toContain('c.image');
    db.exec(`UPDATE anime_watchlist SET note='edited' WHERE user_id='reader' AND mal_id='10';
      INSERT INTO anime_watchlist(user_id,mal_id,tag_id,title) VALUES ('reader','70','a','saved'),('reader','999','a','absent');
      UPDATE user_tags SET name='Later' WHERE id='a'`);
    expect(await getEnrichedAnimeWatchlist('reader')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mal_id: '10', note: 'edited', watchStatus: 'Later' }),
        expect.objectContaining({ mal_id: '70', title: 'Title 70' }),
        expect.objectContaining({ mal_id: '999', title: 'absent' }),
      ])
    );
    expect(await getEnrichedAnimeWatchlist('other')).toMatchObject([
      { mal_id: '30', watchStatus: 'Watching', note: undefined },
    ]);
    db.exec("UPDATE anime_data SET episodes=57, image='updated.jpg' WHERE mal_id=10");
    expect(await getEnrichedAnimeWatchlist('reader')).toContainEqual(
      expect.objectContaining({ mal_id: '10', episodes: 57, image: 'updated.jpg' })
    );
    expect(db.prepare('SELECT payload FROM anime_search_summary').get()?.payload).toBeTruthy();
    db.exec("UPDATE anime_data SET title='Fresh name' WHERE mal_id=10");
    expect(await getEnrichedAnimeWatchlist('reader')).toContainEqual(
      expect.objectContaining({ mal_id: '10', title: 'Fresh name' })
    );
    expect(await getEnrichedAnimeWatchlist('empty')).toEqual([]);
    expect(JSON.stringify([...snapshot!.details.values()])).not.toContain('edited');
  });

  it('uses a complete multi-chunk profile, then falls back when its generation is invalid', async () => {
    db.prepare('UPDATE anime_data SET synopsis=? WHERE mal_id=10').run("Viewer's 🎬".repeat(3500));
    statementsRead.length = 0;
    await refreshSearchSummary();
    expect(
      statementsRead.filter((s) => s.startsWith('UPDATE anime_search_summary SET payload')).length
    ).toBeGreaterThan(1);
    const request = {
      ...filterRequestSchema.parse({
        sortBy: 'recommended',
        filters: [{ field: 'title', action: 'CONTAINS', value: 'unknown' }],
      }),
      userId: 'reader',
    };
    expect((await searchWithSnapshot(request)).cachePath).toBe('projected');
    db.exec('UPDATE anime_data SET score=6 WHERE mal_id=20');
    expect(await searchWithSnapshot(request)).toEqual(await executeSearch(request));
    expect(await searchWithSnapshot(request)).toEqual(await executeSearch(request));
  });

  it('ignores partial payloads and never waits for an unrelated replacement on stale reads', async () => {
    const prior = await getSearchSnapshot();
    db.exec("UPDATE anime_search_summary SET model=NULL,payload='{'");
    expect(await openSearchSnapshot()).toBeNull();
    db.exec('UPDATE anime_data SET score=6 WHERE mal_id=20');
    await refreshSearchSummary();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_001);
    const client = getDb();
    const batch = client.batch;
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    vi.spyOn(client, 'batch').mockImplementationOnce(async (statements, mode) => {
      await gate;
      return batch(statements, mode);
    });
    const replacement = getSearchSnapshot();
    try {
      await expect(searchHistory('reader', prior!)).rejects.toThrow('Catalog changed');
    } finally {
      resume();
    }
    const fresh = await replacement;
    expect(fresh).toBeTruthy();
    expect(await getSearchSnapshot()).toBe(fresh);
  });

  it('invalidates on a scoring change and rejects a racing refresh', async () => {
    db.exec('UPDATE anime_data SET score=5 WHERE mal_id=10');
    expect(await openSearchSnapshot()).toBeNull();
    const client = getDb();
    const batch = client.batch;
    vi.spyOn(client, 'batch').mockImplementationOnce((statements, mode) => {
      db.exec("UPDATE anime_data SET title='Changed' WHERE mal_id=20");
      return batch(statements, mode);
    });
    await expect(refreshSearchSummary()).rejects.toThrow('changed during preparation');
    expect(await openSearchSnapshot()).toBeNull();
    await refreshSearchSummary();
    expect(await openSearchSnapshot()).toBeTruthy();
  });
});
