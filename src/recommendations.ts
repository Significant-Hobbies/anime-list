import type { AnimeItem } from './types/anime';
import type { WatchlistData } from './types/watchlist';

interface TasteSignal {
  name: string;
  weight: number;
}

interface TasteMatch {
  label: string;
  reason: string;
  weight: number;
}

export interface TasteProfile {
  favoriteGenres: TasteSignal[];
  favoriteThemes: TasteSignal[];
  preferredTypes: TasteSignal[];
  sampledTitles: number;
}

export interface TasteRecommendation {
  mal_id: number;
  title: string;
  title_english?: string;
  image?: string;
  type?: string;
  score?: number;
  year?: number;
  url?: string;
  genres: string[];
  themes: string[];
  tasteScore: number;
  reasons: string[];
}

const STATUS_WEIGHTS = new Map<string, number>([
  ['watching', 1.4],
  ['completed', 1.3],
  ['done', 1.3],
  ['brr', 1.15],
  ['avoiding', -1.6],
  ['deferred', -0.8],
  ['delaying', -0.8],
  ['dropped', -1.2],
]);

export function buildTasteRecommendations(
  catalog: AnimeItem[],
  watchlist: WatchlistData,
  limit = 12
): { profile: TasteProfile; recommendations: TasteRecommendation[] } {
  const { watchedIds, sampledTitles, genreWeights, themeWeights, typeWeights } =
    collectTasteSignals(catalog, watchlist);

  const profile = {
    favoriteGenres: topSignals(genreWeights, 5),
    favoriteThemes: topSignals(themeWeights, 5),
    preferredTypes: topSignals(typeWeights, 3),
    sampledTitles,
  };

  const recommendations = rankRecommendations(
    catalog,
    watchedIds,
    genreWeights,
    themeWeights,
    typeWeights,
    limit
  );

  return { profile, recommendations };
}

function collectTasteSignals(catalog: AnimeItem[], watchlist: WatchlistData | null) {
  const watchedIds = new Set(Object.keys(watchlist?.anime ?? {}));
  const watchedAnime = catalog.filter((anime) => watchedIds.has(String(anime.mal_id)));
  const genreWeights = new Map<string, number>();
  const themeWeights = new Map<string, number>();
  const typeWeights = new Map<string, number>();

  for (const anime of watchedAnime) {
    const status = watchlist?.anime[String(anime.mal_id)]?.status ?? '';
    const weight = statusWeight(status);
    addMapWeights(genreWeights, Object.keys(anime.genres), weight);
    addMapWeights(themeWeights, Object.keys(anime.themes), weight);
    if (anime.type) addMapWeights(typeWeights, [anime.type], weight * 0.7);
  }

  return {
    watchedIds,
    sampledTitles: watchedAnime.length,
    genreWeights,
    themeWeights,
    typeWeights,
  };
}

// Search is a sort over the entire filtered set. Keep unmatched rows reachable
// and assign points on request-local records, never on the shared catalog.
export function sortSearchByTaste(
  catalog: AnimeItem[],
  filtered: AnimeItem[],
  watchlist: WatchlistData | null,
  exactTitles: ReadonlySet<string>
) {
  const { watchedIds, genreWeights, themeWeights, typeWeights } = collectTasteSignals(
    catalog,
    watchlist
  );
  const ranked = filtered
    .map((anime) => ({
      anime,
      exactTitle: Boolean(
        exactTitles.size &&
          (exactTitles.has(anime.title.trim().toLowerCase()) ||
            (anime.title_english && exactTitles.has(anime.title_english.trim().toLowerCase())))
      ),
      points: watchedIds.has(String(anime.mal_id))
        ? 0
        : Math.max(0, scoreAnimeTaste(anime, genreWeights, themeWeights, typeWeights)),
    }))
    .sort(
      (a, b) =>
        Number(b.exactTitle) - Number(a.exactTitle) ||
        b.points - a.points ||
        (b.anime.score ?? 0) - (a.anime.score ?? 0) ||
        a.anime.mal_id - b.anime.mal_id
    );

  function explainMatch(anime: AnimeItem, points: number): string[] | undefined {
    if (points <= 0) return undefined;
    const matches: TasteMatch[] = [];
    scoreAnimeTaste(anime, genreWeights, themeWeights, typeWeights, matches);
    matches.sort((a, b) => b.weight - a.weight);
    return [...new Set(matches.map(({ label }) => label))].slice(0, 2);
  }

  return { ranked, explainMatch };
}

function rankRecommendations(
  catalog: AnimeItem[],
  watchedIds: Set<string>,
  genreWeights: Map<string, number>,
  themeWeights: Map<string, number>,
  typeWeights: Map<string, number>,
  limit: number
): TasteRecommendation[] {
  if (limit <= 0) {
    return catalog
      .filter((anime) => !watchedIds.has(String(anime.mal_id)))
      .map((anime) => scoreAnime(anime, genreWeights, themeWeights, typeWeights))
      .filter((item) => item.tasteScore > 0)
      .sort(compareRecommendations)
      .slice(0, limit);
  }

  const recommendations: Array<{ anime: AnimeItem; tasteScore: number }> = [];
  for (const anime of catalog) {
    if (watchedIds.has(String(anime.mal_id))) continue;
    const tasteScore = scoreAnimeTaste(anime, genreWeights, themeWeights, typeWeights);
    if (tasteScore <= 0) continue;

    const insertionIndex = recommendations.findIndex(
      (recommendation) =>
        (recommendation.tasteScore - tasteScore ||
          (recommendation.anime.score ?? 0) - (anime.score ?? 0)) < 0
    );
    if (insertionIndex === -1) {
      if (recommendations.length < limit) recommendations.push({ anime, tasteScore });
      continue;
    }

    recommendations.splice(insertionIndex, 0, { anime, tasteScore });
    if (recommendations.length > limit) recommendations.pop();
  }
  return recommendations.map(({ anime }) =>
    scoreAnime(anime, genreWeights, themeWeights, typeWeights)
  );
}

function compareRecommendations(left: TasteRecommendation, right: TasteRecommendation): number {
  return right.tasteScore - left.tasteScore || (right.score ?? 0) - (left.score ?? 0);
}

function scoreAnime(
  anime: AnimeItem,
  genreWeights: Map<string, number>,
  themeWeights: Map<string, number>,
  typeWeights: Map<string, number>
): TasteRecommendation {
  const matches: TasteMatch[] = [];
  const tasteScore = scoreAnimeTaste(anime, genreWeights, themeWeights, typeWeights, matches);

  return {
    mal_id: anime.mal_id,
    title: anime.title,
    title_english: anime.title_english,
    image: anime.image,
    type: anime.type,
    score: anime.score,
    year: anime.year,
    url: anime.url,
    genres: Object.keys(anime.genres),
    themes: Object.keys(anime.themes),
    tasteScore,
    reasons: [...new Set(matches.map(({ reason }) => reason))].slice(0, 4),
  };
}

function scoreWeightedKeys(
  map: { [key: string]: number },
  weights: Map<string, number>,
  positiveMultiplier: number,
  negativeMultiplier: number,
  reasonPrefix: string,
  matches?: TasteMatch[]
): number {
  let score = 0;
  for (const key in map) {
    if (!Object.hasOwn(map, key)) continue;
    const weight = weights.get(key) ?? 0;
    if (weight > 0) {
      const contribution = weight * positiveMultiplier;
      score += contribution;
      matches?.push({ label: key, reason: `${reasonPrefix} ${key}`, weight: contribution });
    } else if (weight < 0) {
      score += weight * negativeMultiplier;
    }
  }
  return score;
}

function scoreAnimeTaste(
  anime: AnimeItem,
  genreWeights: Map<string, number>,
  themeWeights: Map<string, number>,
  typeWeights: Map<string, number>,
  matches?: TasteMatch[]
): number {
  let tasteScore = 0;
  tasteScore += scoreWeightedKeys(anime.genres, genreWeights, 2, 1, 'matches', matches);
  tasteScore += scoreWeightedKeys(anime.themes, themeWeights, 1.4, 0.7, 'shares', matches);

  if (tasteScore <= 0) return 0;

  if (anime.type) {
    tasteScore += typeWeights.get(anime.type) ?? 0;
  }

  tasteScore += Math.min(2, Math.max(0, (anime.score ?? 0) - 7));
  tasteScore += Math.min(1, Math.log10(Math.max(1, anime.members ?? 1)) / 8);
  return Math.round(tasteScore * 10) / 10;
}

function statusWeight(status: string) {
  const normalized = status.trim().toLowerCase();
  return STATUS_WEIGHTS.get(normalized) ?? 0.5;
}

function addMapWeights(map: Map<string, number>, keys: string[], weight: number) {
  for (const key of keys) {
    map.set(key, (map.get(key) ?? 0) + weight);
  }
}

function topSignals(map: Map<string, number>, limit: number): TasteSignal[] {
  return Array.from(map.entries())
    .filter(([, weight]) => weight > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, weight]) => ({ name, weight: Math.round(weight * 10) / 10 }));
}
