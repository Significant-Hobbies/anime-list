import {
  DEFAULT_ANIME_ADVANCED_FILTERS,
  DEFAULT_ANIME_MIN_MEMBERS,
} from '../../lib/animeSearchDefaults';
import { buildFranchiseIndex } from '../animeFranchises';
import type { RecommendationSummary } from '../searchRecommendations';
import { AnimeField, FilterAction } from '../config';
import { isNumericField, type AnimeItem, type Filter } from '../types/anime';
import type { WatchlistData } from '../types/watchlist';
import {
  cardColumns,
  expandHistoryRow,
  historyProjection,
  defaultWhere,
  defaultPredicate,
  projectionKey,
  unpackCards,
} from './searchCards';
import { buildAnimeSearchWhere, mapAnimeRow } from './animeData';
import { getDb, type DatabaseResult } from './client';

export type SearchTimings = string[];
function record(
  timings: SearchTimings | undefined,
  stage: string,
  start: number,
  ...results: DatabaseResult[]
) {
  if (!timings) return;
  timings.push(`${stage};dur=${Math.round(performance.now() - start)}`);
  for (const [i, result] of results.entries()) {
    if (result.databaseMs !== undefined) {
      const count = stage === 'franchises' || stage === 'candidates' ? result.rowsRead : undefined;
      const desc = count === undefined ? '' : `;desc="${count} rows read"`;
      timings.push(`${stage}_db${i + 1};dur=${result.databaseMs.toFixed(2)}${desc}`);
    }
    if (result.sqlMs !== undefined)
      timings.push(`${stage}_sql${i + 1};dur=${result.sqlMs.toFixed(2)}`);
  }
}

// One bounded public snapshot per D1 client. No user ID, watch status or note is cached.
export async function openSearchSnapshot(timings?: SearchTimings) {
  const start = performance.now();
  const db = getDb();
  const [summary, links] = await db.batch(
    [
      `SELECT generation,json_remove(payload,'$.packed') AS payload FROM anime_search_summary WHERE singleton=1 AND model=1`,
      // The ranker uses undirected links for affinity and directed links
      // only for viewing order. Keep the first edge of each mirrored
      // sequel/prequel pair, preserving one-sided and contradictory edges.
      `SELECT json_group_array(CASE WHEN c.mal_id IS NULL THEN
          json_array(e.source_id,e.target_id,CASE e.relation WHEN 'sequel' THEN 1 WHEN 'prequel' THEN 2 ELSE 0 END)
        ELSE json_array(e.source_id,e.target_id,CASE e.relation WHEN 'sequel' THEN 1 ELSE 2 END,
              COALESCE(NULLIF(c.title_english,''),c.title)) END) AS edges
       FROM assistant_franchise_member_edges e
       LEFT JOIN anime_data c ON c.mal_id=CASE e.relation
         WHEN 'sequel' THEN e.source_id WHEN 'prequel' THEN e.target_id END
       WHERE e.relation NOT IN ('prequel','sequel') OR e.source_id < e.target_id
         OR NOT EXISTS (SELECT 1 FROM assistant_franchise_member_edges r
           WHERE r.source_id=e.target_id AND r.target_id=e.source_id
           AND r.relation=CASE e.relation WHEN 'sequel' THEN 'prequel' ELSE 'sequel' END)
       GROUP BY e.source_id / 128`,
    ],
    'write'
  );
  record(timings, 'franchises', start, summary, links);
  const data = summary.rows[0]?.payload;
  if (typeof data !== 'string') return null;
  const names = new Map<number, { title: string }>();
  type Link = [number, number, 0 | 1 | 2, string?];
  const relations = ['related', 'sequel', 'prequel'] as const;
  const edges = links.rows.flatMap((row) =>
    (JSON.parse(String(row.edges)) as Link[]).map(([sourceId, targetId, kind, title]) => {
      if (title != null) names.set(kind === 1 ? sourceId : targetId, { title });
      return { sourceId, targetId, relation: relations[kind] };
    })
  );
  return {
    generation: Number(summary.rows[0].generation),
    index: buildFranchiseIndex(edges, names),
    summary: JSON.parse(data) as RecommendationSummary,
    details: new Map<number, AnimeItem>(),
    defaults: undefined as AnimeItem[] | undefined,
  };
}

export type SearchCache = NonNullable<Awaited<ReturnType<typeof openSearchSnapshot>>>;
const caches = new WeakMap<
  ReturnType<typeof getDb>,
  { expires: number; value: Promise<SearchCache | null>; resolved: SearchCache | null }
>();

function needsSearchSnapshot() {
  const entry = caches.get(getDb());
  return !entry || entry.expires <= Date.now();
}

// Watchlist reads must never initiate or wait on a recommendation snapshot.
export function currentSearchSnapshot() {
  const entry = caches.get(getDb());
  return entry && entry.expires > Date.now() ? entry.resolved : null;
}

export async function getSearchSnapshot(timings?: SearchTimings) {
  const db = getDb();
  const cached = caches.get(db);
  if (cached && cached.expires > Date.now()) return cached.value;
  const entry = {
    resolved: null as SearchCache | null,
    value: openSearchSnapshot(timings),
    expires: Date.now() + 3_600_000,
  };
  caches.set(db, entry);
  try {
    const snapshot = await entry.value;
    entry.resolved = snapshot;
    if (!snapshot) entry.expires = Date.now() + 60_000;
    return snapshot;
  } catch (error) {
    if (caches.get(db) === entry) caches.delete(db);
    throw error;
  }
}

function cacheDetails(cache: SearchCache, items: AnimeItem[]) {
  for (const anime of items) {
    if (cache.details.size >= 2500) break;
    cache.details.set(anime.mal_id, anime);
  }
}

function titlePrefilter(filters: Filter[], clauses: string[], args: (string | number)[]) {
  const title = filters.find(
    (f) => f.field === AnimeField.Title && f.action === FilterAction.Contains
  );
  if (!title || typeof title.value !== 'string' || !/^[ -~]+$/.test(title.value)) return;
  // SQLite lower() only folds ASCII. Retain non-ASCII case mappings to i and k
  // and always check candidate names/aliases again with the JS matcher.
  const match = (column: string) => `instr(lower(replace(replace(${column},'K','k'),'İ','i')),?)>0`;
  clauses.push(
    `(${match('c.title')} OR ${match('c.title_english')} OR EXISTS(SELECT 1 FROM json_each(m.aliases) n WHERE ${match('n.value')}))`
  );
  args.push(...Array(3).fill(title.value.toLowerCase()));
  return true;
}

export async function searchCandidates(
  filters: Filter[],
  defaultPopularity: boolean,
  cache: SearchCache,
  timings?: SearchTimings
) {
  if (isDefaultSearch(filters, defaultPopularity)) return defaultCandidates(cache, timings);
  const numeric = filters
    .filter((f) => isNumericField(f.field) && !f.score_multiplier)
    .slice(0, 80);
  const where = buildAnimeSearchWhere(numeric, 'any');
  const clauses = where?.whereClause ? [where.whereClause.slice(6)] : [];
  if (defaultPopularity) clauses.push("(members >= ? OR lower(status) = 'currently airing')");
  const args = [...(where?.args ?? []), ...(defaultPopularity ? [DEFAULT_ANIME_MIN_MEMBERS] : [])];
  const narrowedTitle = titlePrefilter(filters, clauses, args);
  const aliases = filters.some((f) => f.field === AnimeField.Title);
  const synopsis = filters.some((f) => f.field === AnimeField.Synopsis);
  const fields = narrowedTitle
    ? 'c.*'
    : `c.mal_id,c.title,c.title_english,c.score,c.scored_by,c.aired_from,c.year,c.status,c.members,c.genres,c.themes,
 c.demographics,c.type,c.season,c.popularity,c.rank,c.episodes,c.favorites${synopsis ? ',c.synopsis' : ''}`;
  const { rows } = await getDb().execute({
    sql: `SELECT ${fields}${aliases ? ',m.aliases' : ''} FROM anime_data c
 ${aliases ? "LEFT JOIN catalog_title_metadata m ON m.media='anime' AND m.mal_id=c.mal_id" : ''}
 ${clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''} ORDER BY c.mal_id`,
    args,
  });
  const items = rows.map(mapAnimeRow);
  if (narrowedTitle) cacheDetails(cache, items);
  return items;
}

export function isDefaultSearch(filters: Filter[], defaultPopularity?: boolean) {
  return (
    defaultPopularity && JSON.stringify(filters) === JSON.stringify(DEFAULT_ANIME_ADVANCED_FILTERS)
  );
}

// Keep the indexed live query for legacy summaries and card-only edits.
// The UNION skips the anime_data lookup altogether when the pack is valid.
const nullCards = cardColumns
  .split(',')
  .map(() => 'NULL')
  .join(',');
async function readDefaults(timings?: SearchTimings) {
  const start = performance.now();
  const result = await getDb().execute({
    sql: `WITH s AS MATERIALIZED (
      SELECT generation, CASE WHEN model=1 THEN CASE
        WHEN json_extract(payload,'$.packed.generation')=generation
         AND json_type(payload,'$.packed.cards')='text'
         AND json_extract(payload,'$.packed.key')=?
        THEN json_extract(payload,'$.packed.cards') END END AS packed
      FROM anime_search_summary WHERE singleton=1)
      SELECT s.generation,${cardColumns},NULL AS packed FROM s
        LEFT JOIN anime_data c ON ${defaultPredicate} WHERE s.packed IS NULL
      UNION ALL SELECT generation,${nullCards},packed FROM s WHERE packed IS NOT NULL`,
    args: [projectionKey, ...defaultWhere.args],
  });
  record(timings, 'candidates', start, result);
  const row = result.rows[0];
  if (typeof row?.packed !== 'string') return result.rows;
  const decodeStart = performance.now();
  try {
    const cards = await unpackCards(row.packed);
    record(timings, 'unpack', decodeStart);
    return [{ generation: row.generation }, ...cards];
  } catch {
    // Only a corrupt pack warrants a second read. Validate its own generation.
    const live = await getDb().execute({
      sql: `SELECT s.generation,${cardColumns} FROM anime_search_summary s
        LEFT JOIN anime_data c ON ${defaultPredicate} WHERE s.singleton=1`,
      args: defaultWhere.args,
    });
    record(timings, 'repair', decodeStart, live);
    return live.rows;
  }
}

async function defaultCandidates(cache: SearchCache, timings?: SearchTimings) {
  if (cache.defaults) return cache.defaults;
  const inflight = pending.get(getDb());
  if (inflight && (await inflight) === cache && cache.defaults) return cache.defaults;
  return installDefaults(cache, await readDefaults(timings));
}

function validateGeneration(cache: SearchCache, rows: DatabaseResult['rows']) {
  const db = getDb();
  if (Number(rows[0]?.generation) !== cache.generation) {
    const entry = caches.get(db);
    if (entry?.resolved === cache) caches.delete(db);
    throw new Error('Catalog changed during recommendation search');
  }
}

function installDefaults(cache: SearchCache, rows: DatabaseResult['rows']) {
  // The LEFT JOIN keeps the generation visible even for zero eligible titles.
  validateGeneration(cache, rows);
  const items = rows
    .filter((row) => row.mal_id != null)
    .map(mapAnimeRow)
    .sort((a, b) => a.mal_id - b.mal_id);
  cache.defaults = items;
  cacheDetails(cache, items);
  return items;
}

// Coalesce only public reads. Every request reads its own watchlist, even
// when two accounts open the page during the same Worker startup.
const pending = new WeakMap<ReturnType<typeof getDb>, Promise<SearchCache | null>>();

async function prepareDefaults(timings?: SearchTimings) {
  const [cache, rows] = await Promise.all([getSearchSnapshot(timings), readDefaults(timings)]);
  if (cache) installDefaults(cache, rows);
  return cache;
}

export async function coldDefaultSearch(userId: string, timings?: SearchTimings) {
  const db = getDb();
  let shared = pending.get(db);
  if (!shared) {
    if (!needsSearchSnapshot()) return;
    shared = prepareDefaults(timings).finally(() => pending.delete(db));
    pending.set(db, shared);
  }
  const [snapshot, saved] = await Promise.all([shared, readHistory(userId, 'parallel', timings)]);
  if (!snapshot) return;
  return { snapshot, ...(await mapHistory(userId, snapshot, false, saved, snapshot.defaults)) };
}

export async function loadCards(ids: number[], cache: SearchCache | null) {
  const cards = new Map<number, AnimeItem>();
  const missing: number[] = [];
  for (const id of new Set(ids)) {
    const cached = cache?.details.get(id);
    if (cached) cards.set(id, cached);
    else missing.push(id);
  }
  if (missing.length) {
    const { rows } = await getDb().execute({
      sql: 'SELECT * FROM anime_data WHERE mal_id IN (SELECT value FROM json_each(?))',
      args: [JSON.stringify(missing)],
    });
    const items = rows.map(mapAnimeRow);
    if (cache) cacheDetails(cache, items);
    for (const anime of items) cards.set(anime.mal_id, anime);
  }
  return cards;
}

export async function searchHistory(userId: string, cache: SearchCache, timings?: SearchTimings) {
  const warm = cache.details.size > 0;
  return mapHistory(userId, cache, warm, await readHistory(userId, warm ? 'ids' : 'full', timings));
}

async function readHistory(
  userId: string,
  mode: 'parallel' | 'ids' | 'full',
  timings?: SearchTimings
) {
  const start = performance.now();
  const db = getDb();
  // Omit only cards supplied by the simultaneous public read. Keep all saved
  // IDs and statuses, including when SQL comparisons yield NULL. Noncanonical
  // IDs must still use the database's original numeric join semantics.
  const omitDefaults =
    mode === 'parallel'
      ? `AND (CAST(c.mal_id AS TEXT)=aw.mal_id AND ${defaultPredicate}) IS NOT TRUE`
      : '';
  const projection = mode === 'ids' ? historyProjection.ids : historyProjection.cards;
  const result = await db.execute({
    sql: `SELECT s.generation AS g,${projection}
         FROM anime_search_summary s
         LEFT JOIN anime_watchlist aw ON aw.user_id=?
         LEFT JOIN user_tags ut ON ut.id=aw.tag_id AND ut.user_id=aw.user_id
         LEFT JOIN anime_data c ON c.mal_id=aw.mal_id ${omitDefaults}
         WHERE s.singleton=1`,
    args: mode === 'parallel' ? [userId, ...defaultWhere.args] : [userId],
  });
  record(timings, 'history', start, result);
  return result.rows.map(expandHistoryRow);
}

async function mapHistory(
  userId: string,
  cache: SearchCache,
  warm: boolean,
  rows: DatabaseResult['rows'],
  defaults?: AnimeItem[]
) {
  validateGeneration(cache, rows);
  const watchlist: WatchlistData = { user: { id: userId, name: userId }, anime: {} };
  const saved = rows.filter((row) => row.tag_name != null);
  for (const row of saved) {
    const id = String(row.saved_id);
    watchlist.anime[id] = {
      id,
      status: String(row.tag_name).trim(),
      title: row.saved_title as string,
    };
  }
  const known = saved.filter((row) => row.mal_id != null);
  const history = warm
    ? [
        ...(
          await loadCards(
            known.map((row) => Number(row.mal_id)),
            cache
          )
        ).values(),
      ]
    : historyCards(saved, defaults);
  if (!warm) cacheDetails(cache, history);
  return { watchlist, history };
}

// Reassemble in watchlist order: the text ranker samples by position.
// Use the full default projection even when the bounded detail map is full.
function historyCards(rows: DatabaseResult['rows'], defaults?: AnimeItem[]) {
  const candidates = new Map(defaults?.map((item) => [String(item.mal_id), item]));
  const history: AnimeItem[] = [];
  for (const row of rows) {
    const card = row.mal_id == null ? candidates.get(String(row.saved_id)) : mapAnimeRow(row);
    if (card) history.push(card);
  }
  return history;
}
