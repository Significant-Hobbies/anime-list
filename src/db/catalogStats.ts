import type { CatalogStatsItem } from '../types/statistics';
import { getDb, getMangaCatalogDb } from './client';

type Tags = Record<string, number>;
type StatsTuple = [
  number,
  string | null,
  number | null,
  number | null,
  number | null,
  number | null,
  Tags,
  Tags,
  Tags,
];

export async function getCatalogStatsRows(media: 'anime' | 'manga'): Promise<CatalogStatsItem[]> {
  const db = media === 'manga' ? getMangaCatalogDb() : getDb();
  // Each positive primary-key range holds at most 128 records. Keep one read
  // without repeating field names or encoding each tag map as a JSON string.
  const result = await db.execute(
    `SELECT json_group_array(json_array(
       mal_id, type, score, members, favorites, year,
       json(coalesce(nullif(genres, ''), '{}')),
       json(coalesce(nullif(themes, ''), '{}')),
       json(coalesce(nullif(demographics, ''), '{}'))
     )) AS items FROM ${media}_data GROUP BY mal_id / 128`
  );

  const rows: CatalogStatsItem[] = [];
  for (const row of result.rows) {
    const items: StatsTuple[] = JSON.parse(row.items as string);
    for (const [
      mal_id,
      type,
      score,
      members,
      favorites,
      year,
      genres,
      themes,
      demographics,
    ] of items) {
      rows.push({
        mal_id,
        type: type || undefined,
        score: score || undefined,
        members: members || undefined,
        favorites: favorites || undefined,
        year: year || undefined,
        genres,
        themes,
        demographics,
      });
    }
  }
  // Tie ordering in chart counts depends on first occurrence in catalog order.
  return rows.sort((a, b) => a.mal_id - b.mal_id);
}
