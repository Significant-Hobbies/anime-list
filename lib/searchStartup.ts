import {
  animeWatchTagsToWarm,
  defaultAnimeHiddenTags,
  DEFAULT_ANIME_ADVANCED_FILTERS,
  DEFAULT_ANIME_PAGE_SIZE,
} from './animeSearchDefaults';

export const initialSearchBody = JSON.stringify({
  filters: DEFAULT_ANIME_ADVANCED_FILTERS,
  pagesize: DEFAULT_ANIME_PAGE_SIZE,
  offset: 0,
  sortBy: 'recommended',
  airing: 'any',
  defaultPopularity: true,
  hideWatched: defaultAnimeHiddenTags([]),
  includeWatched: [],
  warmWatchTags: animeWatchTagsToWarm([]),
});

export interface StartingSearch {
  response: Promise<Response>;
  controller: AbortController;
  started: number;
}

declare global {
  interface Window {
    claimInitialSearch?: (id?: string, body?: string) => StartingSearch | undefined;
  }
}

// Inlined by Vite before the route modules. Keep this function self-contained.
export function startPersonalizedSearch(body: string) {
  if (location.search || document.prerendering || window.claimInitialSearch) return;
  const profile = () => {
    try {
      return JSON.parse(localStorage.getItem('mal_profile') || 'null')?.id;
    } catch {
      return undefined;
    }
  };
  const account = profile();
  if (!account) return;
  const initialUrl = location.href;
  const started = performance.now();
  const controller = new AbortController();
  const response = fetch('/api/search', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    signal: controller.signal,
    body,
  });
  // A network failure can precede React. The consumer still receives the rejection.
  void response.catch(() => undefined);
  const discard = () => {
    cleanup();
    controller.abort();
  };
  const changed = (event: StorageEvent) => {
    if (!event.key || event.key === 'mal_profile') discard();
  };
  const timer = setTimeout(discard, 12000);
  function cleanup() {
    delete window.claimInitialSearch;
    clearTimeout(timer);
    window.removeEventListener('storage', changed);
    window.removeEventListener('pagehide', discard);
    window.removeEventListener('popstate', discard);
    window.removeEventListener('mal_auth_expired', discard);
  }
  window.addEventListener('storage', changed);
  window.addEventListener('pagehide', discard);
  window.addEventListener('popstate', discard);
  window.addEventListener('mal_auth_expired', discard);
  window.claimInitialSearch = (id, requested) => {
    if (
      location.href !== initialUrl ||
      id !== account ||
      requested !== body ||
      profile() !== account
    ) {
      discard();
      return;
    }
    cleanup();
    return { response, controller, started };
  };
}
