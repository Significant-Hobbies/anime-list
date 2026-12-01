import type { CatalogStatsItem } from '../types/statistics';
import { getDb, getMangaCatalogDb } from './client';

export async function getCatalogStatsRows(media: 'anime' | 'manga'): Promise<CatalogStatsItem[]> {
  const db = media === 'manga' ? getMangaCatalogDb() : getDb();
  const result = await db.execute(
    `SELECT mal_id, type, score, members, favorites, year, genres, themes, demographics
     FROM ${media}_data ORDER BY mal_id`
  );

  return result.rows.map((row) => ({
    mal_id: row.mal_id as number,
    type: (row.type as string) || undefined,
    score: (row.score as number) || undefined,
    members: (row.members as number) || undefined,
    favorites: (row.favorites as number) || undefined,
    year: (row.year as number) || undefined,
    genres: JSON.parse((row.genres as string) || '{}'),
    themes: JSON.parse((row.themes as string) || '{}'),
    demographics: JSON.parse((row.demographics as string) || '{}'),
  }));
}
