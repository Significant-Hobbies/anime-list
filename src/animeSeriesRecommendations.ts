import type { AnimeSeriesContext, AnimeSeriesEntry } from '../lib/types';
import { getFranchiseWatchSignal, type getAnimeFranchiseIndex } from './animeFranchises';
import { getCatalogTime } from './utils/catalogTime';
import type { AnimeItem } from './types/anime';
import type { WatchlistData } from './types/watchlist';

const DISCOVERY_WINDOW = 20;

type FranchiseIndex = Awaited<ReturnType<typeof getAnimeFranchiseIndex>>;
type SeriesCandidate = { anime: AnimeItem; score: number };
type RecommendationGroup = SeriesCandidate | SeriesCandidate[];

function earlierInstallments(id: number, index: FranchiseIndex) {
  const previous = (title: number) =>
    [...(index.previous.get(title) ?? [])].sort((a, b) => a - b).values();
  const seen = new Set<number>();
  const active = new Set([id]);
  const order: number[] = [];
  const pending = [{ title: id, parents: previous(id) }];
  while (pending.length) {
    const current = pending[pending.length - 1];
    const parent = current.parents.next();
    if (parent.done) {
      pending.pop();
      active.delete(current.title);
      seen.add(current.title);
      order.push(current.title);
    } else {
      // An inconsistent provider cycle cannot establish a viewing order.
      if (active.has(parent.value)) return [];
      if (seen.has(parent.value)) continue;
      active.add(parent.value);
      pending.push({ title: parent.value, parents: previous(parent.value) });
    }
  }
  order.pop();
  return order;
}

function representative(
  group: SeriesCandidate[],
  index: FranchiseIndex,
  completed: (id: number) => boolean
) {
  if (group.length === 1) return group[0];
  const leading = group.find(({ anime }) => !completed(anime.mal_id)) ?? group[0];
  const candidates = new Map(group.map((item) => [item.anime.mal_id, item]));
  for (const id of earlierInstallments(leading.anime.mal_id, index)) {
    const earlier = candidates.get(id);
    if (earlier && !completed(id)) return earlier;
  }
  return leading;
}

function groupSeries(ranked: SeriesCandidate[], index: FranchiseIndex): RecommendationGroup[] {
  const groups = new Map<number, RecommendationGroup>();
  for (const item of ranked) {
    const id = item.anime.mal_id;
    const key = index.series.get(id) ?? id;
    const group = groups.get(key);
    if (Array.isArray(group)) group.push(item);
    else groups.set(key, group ? [group, item] : item);
  }
  return [...groups.values()];
}

export function seriesRecommendations(
  ranked: SeriesCandidate[],
  index: FranchiseIndex,
  watchlist: WatchlistData | null,
  collapse: boolean
) {
  const saved = watchlist?.anime ?? {};
  const completed = (id: number) => getFranchiseWatchSignal(saved[id]?.status) === 1;
  const groups = collapse && index.series.size > 0 ? groupSeries(ranked, index) : ranked;

  function entry(id: number): AnimeSeriesEntry {
    const anime = index.catalog.get(id);
    return {
      id,
      title: anime?.title_english || anime?.title || saved[id]?.title || 'Earlier installment',
      watchStatus: saved[id]?.status,
      inCatalog: Boolean(anime),
    };
  }

  function present(group: RecommendationGroup): SeriesCandidate & { series?: AnimeSeriesContext } {
    const selected = Array.isArray(group) ? representative(group, index, completed) : group;
    const id = selected.anime.mal_id;
    const earlier = earlierInstallments(id, index);
    const known = new Set([id, ...earlier]);
    const matching = Array.isArray(group)
      ? group.map(({ anime }) => anime.mal_id).filter((other) => !known.has(other))
      : [];
    if (!earlier.length && !matching.length) return selected;
    const first = earlier.find((prior) => !completed(prior));
    return {
      ...selected,
      series: {
        earlier: earlier.map(entry),
        matching: matching.map(entry),
        watchFirst: first === undefined ? undefined : entry(first),
      },
    };
  }

  // Only rearrange the leading window. Do this before pagination so a smaller
  // page observes the same order and no title crosses the window boundary.
  function page(offset: number, size: number, mixAt?: number) {
    const end = offset + size;
    if (mixAt === undefined || offset >= DISCOVERY_WINDOW) {
      return groups.slice(offset, end).map(present);
    }
    const first = groups
      .slice(0, DISCOVERY_WINDOW)
      .map(present)
      .map((item) => {
        const { anime, series } = item;
        const released = getCatalogTime(anime, 'released_at');
        const ready =
          !saved[anime.mal_id] &&
          !series?.watchFirst &&
          anime.status?.toLowerCase() !== 'not yet aired' &&
          released !== undefined &&
          released <= mixAt;
        return { item, ready };
      });
    for (let i = 0; i < first.length; i += 2) {
      const next = first.findIndex((entry, j) => j >= i && entry.ready);
      if (next === -1) break;
      if (next > i) first.splice(i, 0, ...first.splice(next, 1));
    }
    return first
      .slice(offset, end)
      .map(({ item }) => item)
      .concat(groups.slice(DISCOVERY_WINDOW, end).map(present));
  }

  return { totalFiltered: groups.length, page };
}
