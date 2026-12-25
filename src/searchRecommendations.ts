import { createRecommendationText, SAMPLE_SIZE } from './recommendationText';
import type { AnimeItem } from './types/anime';
import type { WatchlistData } from './types/watchlist';
import { getCatalogTime } from './utils/catalogTime';

const RERANK_LIMIT = 100;
const DAY_MS = 86_400_000;
const FRANCHISE_LOG_WEIGHT = Math.log(1.35);

type Band = { total: number; labels: Map<string, number> };
type CatalogTitle = {
  anime: AnimeItem;
  band: number;
  genres: string[];
  pairs: string[];
  themes: string[];
};
type Rank = { anime: AnimeItem; score: number; exact: boolean };

const profiles = new WeakMap<readonly AnimeItem[], ReturnType<typeof catalogProfile>>();
const emptyBands = () => Array.from({ length: 4 }, (): Band => ({ total: 0, labels: new Map() }));

function count(title: CatalogTitle, bands: Band[]) {
  if (title.band < 0) return;
  const band = bands[title.band];
  band.total++;
  for (const labels of [title.genres, title.pairs, title.themes]) {
    for (const label of labels) band.labels.set(label, (band.labels.get(label) ?? 0) + 1);
  }
}

function scoreCuts(catalog: readonly AnimeItem[]) {
  const scored = catalog.flatMap(({ score }) => (score && score > 0 ? [score] : []));
  scored.sort((a, b) => a - b);
  return [0.5, 0.75, 0.9].map((percentile) =>
    scored.at(Math.floor((scored.length - 1) * percentile))
  );
}

export function recommendationSummary(catalog: readonly AnimeItem[]): RecommendationSummary {
  const cuts = scoreCuts(catalog);
  const { totals } = catalogProfile(catalog, cuts);
  const size = Math.min(SAMPLE_SIZE, catalog.length);
  const sample = Array.from({ length: size }, (_, i) => {
    const { title, title_english, synopsis } = catalog[Math.floor((i * catalog.length) / size)];
    return { title, title_english, synopsis };
  });
  return {
    cuts,
    sample,
    bands: totals.map(({ total, labels }) => ({ total, labels: [...labels] })),
  };
}

export interface RecommendationSummary {
  cuts: ReturnType<typeof scoreCuts>;
  sample: Pick<AnimeItem, 'title' | 'title_english' | 'synopsis'>[];
  bands: { total: number; labels: [string, number][] }[];
}

const scorers = new WeakMap<RecommendationSummary, ReturnType<typeof createRecommendationText>>();
function textModel(summary: RecommendationSummary) {
  const existing = scorers.get(summary);
  if (existing) return existing;
  const model = createRecommendationText(summary.sample);
  scorers.set(summary, model);
  return model;
}

function catalogProfile(
  catalog: readonly AnimeItem[],
  cuts = scoreCuts(catalog),
  summary?: RecommendationSummary
) {
  const byId = new Map<number, CatalogTitle>();
  const totals = emptyBands();

  for (const anime of catalog) {
    const genres = Object.keys(anime.genres).sort();
    const score = anime.score ?? 0;
    const band = score > 0 ? cuts.filter((cut) => cut !== undefined && score >= cut).length : -1;
    const title = {
      anime,
      band,
      genres: genres.map((genre) => `g:${genre}`),
      pairs: genres.flatMap((genre, i) =>
        genres.slice(i + 1).map((other) => `p:${genre}|${other}`)
      ),
      themes: Object.keys(anime.themes).map((theme) => `t:${theme}`),
    };
    byId.set(anime.mal_id, title);
    if (!summary) count(title, totals);
  }
  let rankText: ReturnType<typeof createRecommendationText> | undefined;
  return {
    byId,
    totals:
      summary?.bands.map(({ total, labels }) => ({ total, labels: new Map(labels) })) ?? totals,
    textScore: (engaged: readonly AnimeItem[]) =>
      (rankText ??= summary ? textModel(summary) : createRecommendationText(catalog))(engaged),
  };
}

function preferenceScores(totals: Band[], history: Band[]) {
  return totals.map((band, i) => {
    const preferences = new Map<string, number>();
    const observed = history[i];
    if (!band.total || !observed.total) return preferences;
    const baseline = observed.total / band.total;
    for (const [tag, available] of band.labels) {
      if (tag.startsWith('p:') && available < 25) continue;
      const rate = ((observed.labels.get(tag) ?? 0) + 25 * baseline) / (available + 25);
      preferences.set(tag, rate - baseline);
    }
    return preferences;
  });
}

function meanSignal(tags: string[], signals: Map<string, number>) {
  let total = 0;
  let seen = 0;
  for (const tag of tags) {
    const signal = signals.get(tag);
    if (signal === undefined) continue;
    total += signal;
    seen++;
  }
  return seen ? total / seen : undefined;
}

function logTaste(title: CatalogTitle | undefined, preferences: Map<string, number>[]) {
  const signals = title && preferences[title.band];
  if (!signals?.size || !title) return 0;
  const genre = meanSignal(title.genres, signals);
  const pair = meanSignal(title.pairs, signals);
  const genreFit = pair === undefined ? genre : 0.7 * (genre ?? 0) + 0.3 * pair;
  const theme = meanSignal(title.themes, signals);
  const fit =
    genreFit !== undefined && theme !== undefined
      ? 0.7 * genreFit + 0.3 * theme
      : (genreFit ?? theme ?? 0);
  return 3 * Math.log(Math.min(1.25, Math.max(0.8, 1 + 0.8 * fit)));
}

function publicRatingScore(anime: AnimeItem, today: number, year: number) {
  const votes = Math.max(0, anime.scored_by ?? 0);
  const confidence = 0.8 + (0.2 * votes) / (votes + 2_000);
  const date = anime.aired?.from ? getCatalogTime(anime, 'released_at') : undefined;
  const yearsAgo =
    date === undefined ? year - (anime.year || year - 5) : (today - date) / (365.2425 * DAY_MS);
  const release = 0.85 + 0.15 * 2 ** (-Math.max(0, yearsAgo) / 5);
  return (
    Math.log(((anime.score ?? 0) / 10) ** 2 * confidence * release) + 0.36 * Math.log10(1 + votes)
  );
}

function sortRank(a: Rank, b: Rank) {
  return Number(b.exact) - Number(a.exact) || b.score - a.score || a.anime.mal_id - b.anime.mal_id;
}

export function prepareAnimeSearchRanker(
  catalog: readonly AnimeItem[],
  watchlist: WatchlistData | null,
  exactTitles: ReadonlySet<string>,
  franchiseSignals: ReadonlyMap<number, number> = new Map(),
  summary?: RecommendationSummary
) {
  const saved = watchlist?.anime ?? {};
  const cached = summary ? undefined : profiles.get(catalog);
  const profile = cached ?? catalogProfile(catalog, summary?.cuts, summary);
  if (!cached && !summary) profiles.set(catalog, profile);
  const observed = emptyBands();
  const engaged: AnimeItem[] = [];
  for (const id of Object.keys(saved)) {
    const title = profile.byId.get(Number(id));
    if (!title) continue;
    engaged.push(title.anime);
    count(title, observed);
  }
  const preferences = preferenceScores(profile.totals, observed);
  const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  const year = new Date(today).getUTCFullYear();
  let textScore: ReturnType<typeof profile.textScore> | undefined;

  function rank(filtered: AnimeItem[]) {
    const ranked: Rank[] = [];
    for (const anime of filtered) {
      const exact =
        exactTitles.size > 0 &&
        (exactTitles.has(anime.title.trim().toLowerCase()) ||
          exactTitles.has(anime.title_english?.trim().toLowerCase() ?? ''));
      const score =
        publicRatingScore(anime, today, year) +
        logTaste(profile.byId.get(anime.mal_id), preferences) +
        (franchiseSignals.get(anime.mal_id) ?? 0) * FRANCHISE_LOG_WEIGHT;
      ranked.push({ anime, exact, score });
    }
    ranked.sort(sortRank);

    return ranked;
  }

  function rerank(ranked: Rank[]) {
    // Keep this window fixed across pages, so pagination never moves candidates
    // across the boundary when the caller requests a different offset or size.
    if (engaged.length && ranked.length > 1) {
      const scoreText = (textScore ??= profile.textScore(engaged));
      const top = ranked.splice(0, RERANK_LIMIT);
      for (const item of top) item.score += scoreText(item.anime);
      ranked.unshift(...top.sort(sortRank));
    }

    return ranked;
  }

  return {
    rank: (filtered: AnimeItem[]) => rerank(rank(filtered)),
    initial: rank,
    rerank,
    textLimit: engaged.length ? RERANK_LIMIT : 0,
    explainMatch(anime: AnimeItem) {
      const title = profile.byId.get(anime.mal_id);
      const signals = title && preferences[title.band];
      if (!title || !signals?.size) return undefined;
      const matches = [...title.genres, ...title.themes]
        .map((key) => ({ label: key.slice(2), signal: signals.get(key) ?? 0 }))
        .filter(({ signal }) => signal > 0)
        .sort((a, b) => b.signal - a.signal);
      return matches.length
        ? [...new Set(matches.map(({ label }) => label))].slice(0, 2)
        : undefined;
    },
  };
}

export function rankAnimeSearch(
  catalog: readonly AnimeItem[],
  filtered: AnimeItem[],
  watchlist: WatchlistData | null,
  exactTitles: ReadonlySet<string>,
  franchiseSignals?: ReadonlyMap<number, number>
) {
  const { rank, explainMatch } = prepareAnimeSearchRanker(
    catalog,
    watchlist,
    exactTitles,
    franchiseSignals
  );
  return { ranked: rank(filtered), explainMatch };
}
