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
  const data = JSON.stringify(recommendationSummary(catalog));
  const chunks = data.match(/[\s\S]{1,16000}/gu)!;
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
