import {
  AnimeField,
  DISTRIBUTION_RANGES,
  MANGA_DISTRIBUTION_RANGES,
  PERCENTILE_FIELDS,
} from './config';
import type { AnimeStats, CatalogStatsItem, Percentiles } from './types/statistics';
import {
  getDistribution,
  getFieldCounts,
  getPercentiles,
  getTypeDistribution,
} from './utils/statistics';

type DistributionRanges = Readonly<Record<keyof typeof DISTRIBUTION_RANGES, readonly number[]>>;

function computeCatalogStats(data: CatalogStatsItem[], ranges: DistributionRanges): AnimeStats {
  const percentiles: Record<string, Percentiles> = {};
  Object.entries(PERCENTILE_FIELDS).forEach(([key, field]) => {
    percentiles[key] = getPercentiles(data, field);
  });

  return {
    totalAnime: data.length,
    scoreDistribution: getDistribution(data, ranges.score, AnimeField.Score),
    membersDistribution: getDistribution(data, ranges.members, AnimeField.Members),
    favoritesDistribution: getDistribution(data, ranges.favorites, AnimeField.Favorites),
    yearDistribution: getDistribution(data, ranges.years, AnimeField.Year),
    percentiles,
    genreCounts: getFieldCounts(data, AnimeField.Genres),
    themeCounts: getFieldCounts(data, AnimeField.Themes),
    demographicCounts: getFieldCounts(data, AnimeField.Demographics),
    typeDistribution: getTypeDistribution(data),
  };
}

export const getAnimeStats = async (animeList: CatalogStatsItem[]): Promise<AnimeStats> =>
  computeCatalogStats(animeList, DISTRIBUTION_RANGES);

export const getMangaStats = async (
  mangaList: CatalogStatsItem[] | null = null
): Promise<AnimeStats> => {
  const data =
    mangaList ?? (await import('./store/mangaStore').then((m) => m.mangaStore.getMangaList()));
  return computeCatalogStats(data, MANGA_DISTRIBUTION_RANGES);
};

export type { AnimeStats };
