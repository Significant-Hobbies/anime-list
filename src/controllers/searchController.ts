import {
  getSearchSnapshot,
  coldDefaultSearch,
  isDefaultSearch,
  type SearchTimings,
  loadCards,
  type SearchCache,
  searchCandidates,
  searchHistory,
} from '../db/searchSnapshot';
import { trace } from '../telemetry';
import {
  DEFAULT_ANIME_AIRING_WEEKS,
  DEFAULT_ANIME_MIN_MEMBERS,
  DEFAULT_ANIME_PAGE_SIZE,
} from '../../lib/animeSearchDefaults';
import { AnimeField, FilterAction } from '../config';
import { filterAnimeList } from '../filterEngine';
import { animeStore } from '../store/animeStore';
import { prepareAnimeSearchRanker } from '../searchRecommendations';
import { getAnimeWatchlist } from '../db/watchlist';
import { getScoreSortedList } from '../utils/statistics';
import { getSimpleAnimeSearchPage } from '../db/animeData';
import { animeFranchiseSignals, getAnimeFranchiseIndex } from '../animeFranchises';
import { seriesRecommendations } from '../animeSeriesRecommendations';
import type { AnimeSeriesContext } from '../../lib/types';
import { getCatalogTime, type AiringWindow } from '../utils/catalogTime';
import { hideWatchedItems, includeOnlyWatchedItems, takePage } from './helpers';
import type { AnimeItem, AnimeSortField, Filter } from '../types/anime';
import type { WatchlistData } from '../types/watchlist';

const SEARCH_SYNOPSIS_MAX = 220;

const truncateSynopsis = (text: string | undefined): string | undefined => {
  if (!text) return text;
  if (text.length <= SEARCH_SYNOPSIS_MAX) return text;
  return `${text.slice(0, SEARCH_SYNOPSIS_MAX - 1).trimEnd()}...`;
};

const toSearchAnime = (anime: {
  mal_id: number;
  score?: number;
  points?: number;
  recommendationMatches?: string[];
  series?: AnimeSeriesContext;
  title: string;
  title_english?: string;
  url: string;
  synopsis?: string;
  members?: number;
  favorites?: number;
  year?: number;
  status?: string;
  genres: Record<string, number>;
  themes: Record<string, number>;
  type?: string;
  image?: string;
}) => ({
  id: anime.mal_id,
  score: anime.score,
  points: anime.points,
  recommendationMatches: anime.recommendationMatches,
  series: anime.series,
  name: anime.title,
  title_english: anime.title_english,
  link: anime.url,
  synopsis: truncateSynopsis(anime.synopsis),
  members: anime.members,
  favorites: anime.favorites,
  year: anime.year,
  status: anime.status,
  genres: Object.keys(anime.genres),
  themes: Object.keys(anime.themes),
  type: anime.type,
  image: anime.image,
});

type SearchAnimeResult = ReturnType<typeof toSearchAnime>;

type SearchPage = {
  totalFiltered: number;
  filteredList: SearchAnimeResult[];
};

export type SearchResult = SearchPage & {
  watchStatusPages?: Array<SearchPage & { hideWatched: string[] }>;
  cachePath: string;
};

export interface SearchParams {
  filters: Filter[];
  sortBy: AnimeSortField | 'recommended' | undefined;
  airing: 'yes' | 'no' | 'any';
  defaultPopularity?: boolean;
  hideWatched: string[];
  includeWatched: string[];
  warmWatchTags?: string[];
  pagesize: number;
  offset: number;
  userId?: string;
  timings?: SearchTimings;
}

function matchesDefaultPopularity(anime: AnimeItem, isAiring: boolean, window: AiringWindow) {
  if ((anime.members ?? 0) >= DEFAULT_ANIME_MIN_MEMBERS) return true;
  if (!isAiring) return false;
  const started = getCatalogTime({ aired: anime.aired }, 'released_at');
  return started !== undefined && started >= window.earliest && started <= window.latest;
}

function filterAiring(catalog: AnimeItem[], airing: SearchParams['airing'], window?: AiringWindow) {
  if (airing === 'any' && !window) return catalog;
  return catalog.filter((anime) => {
    const isAiring = anime.status?.toLowerCase() === 'currently airing';
    return (
      (airing === 'any' || isAiring === (airing === 'yes')) &&
      (!window || matchesDefaultPopularity(anime, isAiring, window))
    );
  });
}

function prepareTitleSearch(filters: Filter[]) {
  const exactTitles = new Set<string>();
  const normalized = filters.map((filter) => {
    if (
      (filter.field !== AnimeField.Title && filter.field !== AnimeField.TitleEnglish) ||
      filter.action !== FilterAction.Contains ||
      typeof filter.value !== 'string'
    )
      return filter;
    const value = filter.value.trim();
    if (!value) return filter;
    exactTitles.add(value.toLowerCase());
    return { ...filter, value };
  });
  return { filters: normalized, exactTitles };
}

function watchStatusVariants(params: SearchParams) {
  const { userId, offset, pagesize, includeWatched, hideWatched, warmWatchTags = [] } = params;
  if (!userId || offset !== 0 || pagesize > DEFAULT_ANIME_PAGE_SIZE || includeWatched.length) {
    return [];
  }
  const variants: string[][] = [hideWatched];
  for (const tag of new Set(warmWatchTags)) {
    variants.push(
      ...variants.map((hidden) =>
        hidden.includes(tag) ? hidden.filter((item) => item !== tag) : [...hidden, tag]
      )
    );
  }
  return variants.slice(1);
}

function filterStatus(
  candidates: AnimeItem[],
  watchlist: WatchlistData | null,
  hideWatched: string[],
  includeWatched: string[]
) {
  const { filter, statuses } = includeWatched.length
    ? { filter: includeOnlyWatchedItems, statuses: includeWatched }
    : { filter: hideWatchedItems, statuses: hideWatched };
  return filter(
    candidates,
    statuses,
    async () => watchlist,
    (list) => list.anime
  );
}

function shouldMixDiscoveries(params: SearchParams, watchlist: WatchlistData | null) {
  return (
    watchlist &&
    params.airing === 'any' &&
    isDefaultSearch(params.filters, params.defaultPopularity) &&
    Object.keys(watchlist.anime).length > 0
  );
}

async function recommendedSearch(
  catalog: AnimeItem[],
  candidates: AnimeItem[],
  watchlist: WatchlistData | null,
  exactTitles: ReadonlySet<string>,
  params: SearchParams,
  snapshot?: SearchCache
): Promise<SearchResult> {
  const { hideWatched, includeWatched, pagesize, offset } = params;
  const variants = watchStatusVariants(params);
  const primary = await filterStatus(candidates, watchlist, hideWatched, includeWatched);
  if (!primary.length && !variants.length) {
    return { totalFiltered: 0, filteredList: [], cachePath: snapshot ? 'projected' : 'memory' };
  }
  const index = snapshot
    ? { ...snapshot.index, catalog: new Map(snapshot.index.catalog) }
    : await getAnimeFranchiseIndex(catalog);
  if (snapshot) for (const item of candidates) index.catalog.set(item.mal_id, item);
  const { initial, rerank, textLimit, explainMatch } = prepareAnimeSearchRanker(
    catalog,
    watchlist,
    exactTitles,
    animeFranchiseSignals(index, watchlist),
    snapshot?.summary
  );

  const sets = [
    primary,
    ...(await Promise.all(
      variants.map((hidden) => filterStatus(candidates, watchlist, hidden, []))
    )),
  ];
  const batches = sets.map(initial);
  if (snapshot) {
    const top = batches.flatMap((batch) => batch.slice(0, textLimit));
    const cards = await loadCards(
      top.map((item) => item.anime.mal_id),
      snapshot
    );
    for (const item of top) item.anime = cards.get(item.anime.mal_id) ?? item.anime;
  }
  const collapse = exactTitles.size === 0 && includeWatched.length === 0;
  const mixAt = collapse && shouldMixDiscoveries(params, watchlist) ? Date.now() : undefined;
  const pages = batches.map((batch) => {
    const { totalFiltered, page } = seriesRecommendations(
      rerank(batch),
      index,
      watchlist,
      collapse
    );
    return {
      totalFiltered,
      items: page(offset, pagesize, mixAt),
    };
  });
  const display = snapshot
    ? await loadCards(
        pages.flatMap((page) => page.items.map((item) => item.anime.mal_id)),
        snapshot
      )
    : undefined;
  const results = pages.map(({ totalFiltered, items }) => ({
    totalFiltered,
    filteredList: items.map(({ anime, score, series }) =>
      toSearchAnime({
        ...(display?.get(anime.mal_id) ?? anime),
        points: Math.exp(score),
        recommendationMatches: explainMatch(anime),
        series,
      })
    ),
  }));
  return {
    ...results[0],
    watchStatusPages: variants.length
      ? variants.map((hideWatched, i) => ({ hideWatched, ...results[i + 1] }))
      : undefined,
    cachePath: snapshot ? 'projected' : 'memory',
  };
}

export async function executeSearch(params: SearchParams): Promise<SearchResult> {
  const { sortBy, airing, hideWatched, includeWatched, pagesize, offset, userId } = params;
  const { filters, exactTitles } = prepareTitleSearch(params.filters);
  const canUseD1Search = hideWatched.length === 0 && includeWatched.length === 0;
  const now = Date.now();
  const airingWindow = params.defaultPopularity
    ? { earliest: now - DEFAULT_ANIME_AIRING_WEEKS * 7 * 86_400_000, latest: now }
    : undefined;

  const simpleSearchPage =
    canUseD1Search && sortBy !== 'recommended'
      ? await trace(
          'db:search:simple',
          () =>
            getSimpleAnimeSearchPage({ filters, sortBy, airing, airingWindow, pagesize, offset }),
          { project: 'mal-api' }
        )
      : null;

  if (simpleSearchPage) {
    return {
      totalFiltered: simpleSearchPage.totalFiltered,
      filteredList: simpleSearchPage.page.map(toSearchAnime),
      cachePath: 'd1',
    };
  }
  const [catalog, watchlist] = await Promise.all([
    trace('db:search', () => animeStore.getAnimeList(), { project: 'mal-api' }),
    userId && (sortBy === 'recommended' || includeWatched.length || hideWatched.length)
      ? getAnimeWatchlist(userId)
      : null,
  ]);
  const candidates = filterAiring(filterAnimeList(catalog, filters), airing, airingWindow);
  if (sortBy === 'recommended') {
    return recommendedSearch(catalog, candidates, watchlist, exactTitles, params);
  }

  const filtered = await filterStatus(candidates, watchlist, hideWatched, includeWatched);
  const sorted = getScoreSortedList(filtered, filters, sortBy, pagesize + offset);

  return {
    totalFiltered: filtered.length,
    filteredList: takePage(sorted, pagesize, offset).map(toSearchAnime),
    cachePath: 'memory',
  };
}

export async function executeProjectedSearch(
  params: SearchParams & { userId: string },
  snapshot: SearchCache,
  cold?: NonNullable<Awaited<ReturnType<typeof coldDefaultSearch>>>
) {
  const { filters, exactTitles } = prepareTitleSearch(params.filters);
  const now = Date.now();
  const window = params.defaultPopularity
    ? { earliest: now - DEFAULT_ANIME_AIRING_WEEKS * 7 * 86_400_000, latest: now }
    : undefined;
  const [rows, { history, watchlist }] = await Promise.all([
    searchCandidates(filters, Boolean(window), snapshot, params.timings),
    cold ?? searchHistory(params.userId, snapshot, params.timings),
  ]);
  const candidates = filterAiring(filterAnimeList(rows, filters), params.airing, window);
  return recommendedSearch(
    [...candidates, ...history],
    candidates,
    watchlist,
    exactTitles,
    params,
    snapshot
  );
}

export async function searchWithSnapshot(params: SearchParams) {
  if (params.sortBy === 'recommended' && params.userId) {
    try {
      const cold = isDefaultSearch(params.filters, params.defaultPopularity)
        ? await coldDefaultSearch(params.userId, params.timings)
        : undefined;
      const snapshot = cold?.snapshot ?? (await getSearchSnapshot(params.timings));
      if (snapshot)
        return await executeProjectedSearch({ ...params, userId: params.userId }, snapshot, cold);
    } catch {
      console.warn('[search] Projection unavailable, using catalog fallback');
    }
  }
  return executeSearch(params);
}
