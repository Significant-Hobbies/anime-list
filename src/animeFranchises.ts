import { getAnimeFranchiseEdges } from './db/animeDetailCache';
import type { AnimeItem } from './types/anime';
import type { WatchlistData } from './types/watchlist';
import { logger } from './utils/logger';

const watchStatusSignals = new Map([
  ['done', 1],
  ['completed', 1],
  ['dropped', 2],
  ['avoiding', 2],
]);

type AnimeLinks = Map<number, Set<number>>;
export type FranchiseIndex = {
  links: AnimeLinks;
  previous: AnimeLinks;
  series: Map<number, number>;
  catalog: Map<number, Pick<AnimeItem, 'title' | 'title_english'>>;
};

const indexes = new WeakMap<readonly AnimeItem[], Promise<FranchiseIndex>>();

function addLink(links: AnimeLinks, from: number, to: number) {
  const existing = links.get(from);
  if (existing) existing.add(to);
  else links.set(from, new Set([to]));
}

function seriesByTitle(sequence: AnimeLinks) {
  const series = new Map<number, number>();
  for (const id of sequence.keys()) {
    if (series.has(id)) continue;
    const pending = [id];
    series.set(id, id);
    for (const title of pending) {
      for (const linked of sequence.get(title) ?? []) {
        if (series.has(linked)) continue;
        series.set(linked, id);
        pending.push(linked);
      }
    }
  }
  return series;
}

async function loadFranchises(catalog: readonly AnimeItem[]): Promise<FranchiseIndex> {
  let edges: FranchiseEdge[] = [];
  try {
    edges = await getAnimeFranchiseEdges();
  } catch (err) {
    logger.warn({ err }, 'Anime franchise links unavailable for the current catalog snapshot');
  }
  return buildFranchiseIndex(edges, new Map(catalog.map((anime) => [anime.mal_id, anime])));
}

type FranchiseEdge = Awaited<ReturnType<typeof getAnimeFranchiseEdges>>[number];

export function buildFranchiseIndex(edges: FranchiseEdge[], catalog: FranchiseIndex['catalog']) {
  const links: AnimeLinks = new Map();
  const previous: AnimeLinks = new Map();
  const sequence: AnimeLinks = new Map();
  for (const { sourceId, targetId, relation } of edges) {
    addLink(links, sourceId, targetId);
    addLink(links, targetId, sourceId);
    if (relation !== 'sequel' && relation !== 'prequel') continue;
    const [earlier, later] = relation === 'sequel' ? [sourceId, targetId] : [targetId, sourceId];
    addLink(previous, later, earlier);
    addLink(sequence, earlier, later);
    addLink(sequence, later, earlier);
  }
  return {
    links,
    previous,
    series: seriesByTitle(sequence),
    catalog,
  };
}

export function getAnimeFranchiseIndex(catalog: readonly AnimeItem[]) {
  let index = indexes.get(catalog);
  if (!index) {
    index = loadFranchises(catalog);
    indexes.set(catalog, index);
  }
  return index;
}

export const getFranchiseWatchSignal = (status: string | undefined) =>
  watchStatusSignals.get(status?.trim().toLowerCase() ?? '');

export function animeFranchiseSignals(index: FranchiseIndex, watchlist: WatchlistData | null) {
  const signals = new Map<number, number>();
  for (const [id, { status }] of Object.entries(watchlist?.anime ?? {})) {
    const signal = getFranchiseWatchSignal(status);
    if (!signal) continue;
    for (const title of index.links.get(Number(id)) ?? []) {
      signals.set(title, (signals.get(title) ?? 0) | signal);
    }
  }
  for (const [title, flags] of signals) {
    signals.set(title, Number(flags === 1) - Number(flags === 2));
  }
  return signals;
}
