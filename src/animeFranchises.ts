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

const indexes = new WeakMap<readonly AnimeItem[], Promise<Map<number, Set<number>>>>();

function addLink(links: Map<number, Set<number>>, from: number, to: number) {
  const existing = links.get(from);
  if (existing) existing.add(to);
  else links.set(from, new Set([to]));
}

async function loadFranchises() {
  const links = new Map<number, Set<number>>();
  try {
    for (const { sourceId, targetId } of await getAnimeFranchiseEdges()) {
      addLink(links, sourceId, targetId);
      addLink(links, targetId, sourceId);
    }
  } catch (err) {
    logger.warn({ err }, 'Anime franchise links unavailable for the current catalog snapshot');
  }
  return links;
}

export async function getAnimeFranchiseSignals(
  catalog: readonly AnimeItem[],
  watchlist: WatchlistData | null
) {
  const signals = new Map<number, number>();
  if (!watchlist || !Object.keys(watchlist.anime).length) return signals;
  let index = indexes.get(catalog);
  if (!index) {
    index = loadFranchises();
    indexes.set(catalog, index);
  }

  const links = await index;
  for (const [id, { status }] of Object.entries(watchlist.anime)) {
    const signal = watchStatusSignals.get(status.trim().toLowerCase());
    if (!signal) continue;
    for (const title of links.get(Number(id)) ?? []) {
      signals.set(title, (signals.get(title) ?? 0) | signal);
    }
  }
  for (const [title, flags] of signals) {
    signals.set(title, Number(flags === 1) - Number(flags === 2));
  }
  return signals;
}
