import {
  DEFAULT_ANIME_ADVANCED_FILTERS,
  DEFAULT_ANIME_MIN_MEMBERS,
  DEFAULT_ANIME_MIN_SCORE,
  DEFAULT_ANIME_MIN_YEAR,
} from '../../lib/animeSearchDefaults';
import type { Filter } from '../types/anime';
import { buildAnimeSearchWhere } from './animeData';
import { getDb, type DatabaseResult } from './client';

// Default ranking, search results and watchlist cards share these fields.
// Custom filters still fetch their own columns before ranking.
export const cardColumns = `c.mal_id,c.title,c.title_english,c.url,c.type,c.episodes,
  c.score,c.scored_by,c.year,c.aired_from,c.status,c.members,c.favorites,
  c.image,c.genres,c.themes,c.synopsis`;

export const defaultWhere = buildAnimeSearchWhere(
  DEFAULT_ANIME_ADVANCED_FILTERS as Filter[],
  'any'
)!;
export const defaultPredicate = `${defaultWhere.whereClause.slice(6)}
  AND (members>=${DEFAULT_ANIME_MIN_MEMBERS} OR lower(status)='currently airing')`;

// A filter or projection change must also bypass an older published snapshot.
export const projectionKey = JSON.stringify([cardColumns, defaultPredicate, defaultWhere.args]);

export async function packCards(generation: number) {
  const { rows } = await getDb().execute({
    sql: `SELECT ${cardColumns} FROM anime_data c WHERE ${defaultPredicate}`,
    args: defaultWhere.args,
  });
  if (!rows.length) return;
  const stream = new Blob([JSON.stringify(rows)])
    .stream()
    .pipeThrough(new CompressionStream('gzip'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  if (bytes.length > 750000) return;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { generation, key: projectionKey, cards: btoa(binary) };
}

const fields = cardColumns.split(',').map((column) => column.trim().slice(2));
// Keep the REAL score as a native column so SQLite's JSON formatting cannot
// round a ranking input. One field list defines both the SQL and its decoder.
const historyFields = fields.filter((field) => field !== 'score');
const savedFields = 'aw.mal_id,aw.title,ut.name';
export const historyProjection = {
  ids: `json_array(${savedFields},c.mal_id) AS h`,
  cards: `json_array(${savedFields}) AS h,c.score AS r, CASE WHEN c.mal_id IS NOT NULL THEN
  json_array(${historyFields.map((field) => 'c.' + field).join(',')}) END AS card`,
};

export function expandHistoryRow(row: DatabaseResult['rows'][number]) {
  const [saved_id, saved_title, tag_name, mal_id] = JSON.parse(String(row.h));
  const result: Record<string, unknown> = {
    generation: row.g,
    saved_id,
    saved_title,
    tag_name,
    mal_id,
  };
  if (row.card != null) {
    const values = JSON.parse(String(row.card));
    if (values.length !== historyFields.length) throw new Error('Incomplete history card');
    for (const [i, field] of historyFields.entries()) result[field] = values[i];
    result.score = row.r;
  }
  return result;
}

const numeric = new Set([
  'mal_id',
  'episodes',
  'score',
  'scored_by',
  'year',
  'members',
  'favorites',
]);
function validField(field: string, value: unknown) {
  if (value === null) return true;
  if (numeric.has(field)) return Number.isFinite(value);
  if (typeof value !== 'string') return false;
  if (field !== 'genres' && field !== 'themes') return true;
  const tags = JSON.parse(value || '{}');
  return (
    tags !== null &&
    typeof tags === 'object' &&
    !Array.isArray(tags) &&
    Object.values(tags).every(Number.isFinite)
  );
}
function eligible(row: DatabaseResult['rows'][number]) {
  return (
    Number(row.score) >= DEFAULT_ANIME_MIN_SCORE &&
    Number(row.year) >= DEFAULT_ANIME_MIN_YEAR &&
    (Number(row.members) >= DEFAULT_ANIME_MIN_MEMBERS ||
      String(row.status).toLowerCase() === 'currently airing')
  );
}

function validCard(row: DatabaseResult['rows'][number]) {
  return (
    Number.isSafeInteger(row?.mal_id) &&
    typeof row.title === 'string' &&
    typeof row.url === 'string' &&
    eligible(row) &&
    Object.keys(row).length === fields.length &&
    fields.every((field) => validField(field, row[field]))
  );
}

export async function unpackCards(value: string): Promise<DatabaseResult['rows']> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const rows: unknown = await new Response(stream).json();
  if (!Array.isArray(rows) || !rows.length || !rows.every(validCard))
    throw new Error('Invalid public search projection');
  if (new Set(rows.map((row) => row.mal_id)).size !== rows.length)
    throw new Error('Duplicate public search cards');
  return rows;
}
