import { packCards } from './searchCards';
import { recommendationSummary } from '../searchRecommendations';
import { getAllAnime } from './animeData';
import { getDb } from './client';

// Wrangler's operator adapter renders SQL, so
// split at Unicode character boundaries below the per-statement size limit.
export async function refreshSearchSummary() {
  const db = getDb();
  const { rows } = await db.execute(
    'SELECT generation FROM anime_search_summary WHERE singleton=1'
  );
  const generation = Number(rows[0].generation);
  const catalog = await getAllAnime();
  if (!catalog.length) throw new Error('Cannot prepare an empty anime catalog');
  const summary = JSON.stringify(recommendationSummary(catalog));
  const packed = await packCards(generation);
  // Base64 is ASCII and needs no SQL escaping. Use fewer writes for this suffix.
  const chunks = summary.slice(0, -1).match(/[\s\S]{1,16000}/gu)!;
  const suffix = packed ? `,"packed":${JSON.stringify(packed)}}` : '}';
  chunks.push(...suffix.match(/[\s\S]{1,75000}/gu)!);
  const data = chunks.join('');
  await db.batch(
    [
      ...chunks.map((chunk, i) => ({
        sql: `UPDATE anime_search_summary SET payload=${i === 0 ? '?' : 'payload || ?'}, model=NULL WHERE singleton=1 AND generation=?`,
        args: [chunk, generation],
      })),
      {
        sql: 'UPDATE anime_search_summary SET model=1 WHERE singleton=1 AND generation=? AND json_valid(payload)',
        args: [generation],
      },
    ],
    'write'
  );
  const verified = await db.execute({
    sql: 'SELECT payload FROM anime_search_summary WHERE singleton=1 AND generation=? AND model=1',
    args: [generation],
  });
  if (verified.rows[0]?.payload !== data)
    throw new Error('Search summary changed during preparation');
  return catalog;
}
