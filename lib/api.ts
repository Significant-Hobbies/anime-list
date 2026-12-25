import type {
  FieldOptions,
  FilterActions,
  SearchResponse,
  SearchFilter,
  AnimeStats,
  WatchlistData,
  AnimeDetailResponse,
  EnrichedWatchlistResponse,
  WatchlistTag,
  WatchlistImportPreview,
  AniListExportResponse,
  ScheduleItem,
  MangaWatchlistData,
  EnrichedMangaWatchlistResponse,
  MangaDetailResponse,
} from './types';
import type { StartingSearch } from './searchStartup';
import { getApiUrl } from './apiConfig';
import { ApiError, CATALOG_UNAVAILABLE_CODE, CATALOG_UNAVAILABLE_MESSAGE } from './apiErrors';

const API_URL = getApiUrl();
const BASE = `${API_URL}/api`;
const DEFAULT_PAGE_SIZE = 40;
const WATCHLIST_READ_TIMEOUT_MS = 12_000;
const WATCHLIST_WRITE_TIMEOUT_MS = 30_000;
const SEARCH_REQUEST_TIMEOUT_MS = 12_000;

// Auth now flows via httpOnly cookie set by the server. We send
// `credentials: "include"` on every request so the cookie ships along.
// No more reading tokens from localStorage (XSS hardening).
function withCreds(init: RequestInit = {}): RequestInit {
  return { ...init, credentials: 'include' };
}

async function fetchJson<T>(
  url: string,
  init?: RequestInit,
  timeoutMs?: number,
  startup?: StartingSearch
): Promise<T> {
  const controller = startup?.controller ?? (timeoutMs ? new AbortController() : null);
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const onAbort = () => controller?.abort();
  if (controller && init?.signal) {
    if (init.signal.aborted) {
      controller.abort();
    } else {
      init.signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  if (controller && timeoutMs && !startup) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  try {
    startup?.check();
    const res = await (startup?.response ??
      fetch(url, withCreds(controller ? { ...init, signal: controller.signal } : init)));

    startup?.check();
    if (res.status === 401) {
      if (typeof window !== 'undefined') {
        // Profile cache only — the cookie is the source of truth and the
        // server has already rejected it. Tell the app to drop user state.
        localStorage.removeItem('mal_profile');
        // Best-effort: also clear any leftover legacy entry.
        localStorage.removeItem('mal_auth');
        window.dispatchEvent(new Event('mal_auth_expired'));
      }
      throw new ApiError('Session expired. Please sign in again.', 401);
    }
    if (!res.ok) {
      let code: string | undefined;
      try {
        const payload = (await res.json()) as { code?: unknown };
        if (typeof payload.code === 'string') code = payload.code;
      } catch {
        // Non-JSON upstream errors still get a stable status-based message.
      }

      startup?.check();
      const message =
        code === CATALOG_UNAVAILABLE_CODE
          ? CATALOG_UNAVAILABLE_MESSAGE
          : `API error: ${res.status}`;
      throw new ApiError(message, res.status, code);
    }
    // Await the body inside the try so the timeout and abort handling cover
    // the download, not just the response headers.
    const data = (await res.json()) as T;
    startup?.check();
    return data;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      if (!timedOut) throw error;
      if (url.startsWith(`${BASE}/watch`))
        throw new DOMException('Watchlist request timed out.', 'TimeoutError');
      const timeoutError = new TypeError('Search service timed out. Please try again.');
      timeoutError.name = 'TimeoutError';
      throw timeoutError;
    }
    throw error;
  } finally {
    startup?.cleanup();
    init?.signal?.removeEventListener('abort', onAbort);
    if (timeoutId) clearTimeout(timeoutId);
  }
}

const jsonHeaders = { 'Content-Type': 'application/json' } as const;

export function getFields(signal?: AbortSignal): Promise<FieldOptions> {
  return fetchJson(`${BASE}/fields`, { signal });
}

export function getFilterActions(signal?: AbortSignal): Promise<FilterActions> {
  return fetchJson(`${BASE}/filters`, { signal });
}

function normalizeSearchResponse(data: SearchResponse | []): SearchResponse {
  return Array.isArray(data) ? { filteredList: data, totalFiltered: data.length } : data;
}

export function searchAnime(
  filters: SearchFilter[],
  opts: {
    pagesize?: number;
    offset?: number;
    sortBy?: string;
    airing?: 'yes' | 'no' | 'any';
    defaultPopularity?: boolean;
    hideWatched?: string[];
    includeWatched?: string[];
    warmWatchTags?: string[];
  } = {},
  signal?: AbortSignal,
  activity?: { accountId?: string; setStart: (time: number) => void }
): Promise<SearchResponse> {
  const body = JSON.stringify({
    filters,
    pagesize: opts.pagesize ?? DEFAULT_PAGE_SIZE,
    offset: opts.offset ?? 0,
    sortBy: opts.sortBy,
    airing: opts.airing ?? 'any',
    defaultPopularity: opts.defaultPopularity,
    hideWatched: opts.hideWatched ?? [],
    includeWatched: opts.includeWatched ?? [],
    warmWatchTags: opts.warmWatchTags,
  });
  const startup =
    typeof window !== 'undefined' && API_URL === ''
      ? window.claimInitialSearch?.(activity?.accountId, body)
      : undefined;
  if (startup) activity?.setStart(Math.round(performance.timeOrigin + startup.started));
  return fetchJson<SearchResponse | []>(
    `${BASE}/search`,
    {
      method: 'POST',
      headers: jsonHeaders,
      signal,
      body,
    },
    SEARCH_REQUEST_TIMEOUT_MS,
    startup
  ).then(normalizeSearchResponse);
}

export function getStats(
  opts: { hideWatched?: string[]; includeWatched?: string[] } = {},
  signal?: AbortSignal
): Promise<AnimeStats> {
  const params = new URLSearchParams();
  if (opts.hideWatched && opts.hideWatched.length > 0) {
    params.set('hideWatched', opts.hideWatched.join(','));
  }
  if (opts.includeWatched && opts.includeWatched.length > 0) {
    params.set('includeWatched', opts.includeWatched.join(','));
  }
  const query = params.toString();
  const suffix = query ? `?${query}` : '';
  return fetchJson(`${BASE}/stats${suffix}`, { signal });
}

export function getWatchlist(status?: string, signal?: AbortSignal): Promise<WatchlistData> {
  const url = status ? `${BASE}/watchlist?status=${status}` : `${BASE}/watchlist`;
  return fetchJson(url, { signal });
}

export function getAnimeDetail(
  malId: number | string,
  signal?: AbortSignal
): Promise<AnimeDetailResponse> {
  return fetchJson(`${BASE}/anime/${malId}`, { signal });
}

function fetchWatchlistJson<T>(url: string, init?: RequestInit): Promise<T> {
  return fetchJson(
    url,
    init,
    init?.method === 'POST' ? WATCHLIST_WRITE_TIMEOUT_MS : WATCHLIST_READ_TIMEOUT_MS
  );
}

export function addToWatchlist(
  malIds: number[],
  status: string,
  tagColor?: string
): Promise<{ success: boolean; message: string }> {
  return fetchWatchlistJson(`${BASE}/watched/add`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ mal_ids: malIds, status, tagColor }),
  });
}

export function removeFromWatchlist(
  malIds: number[]
): Promise<{ success: boolean; message: string }> {
  return fetchWatchlistJson(`${BASE}/watched/remove`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ mal_ids: malIds }),
  });
}

export function getEnrichedWatchlist(signal?: AbortSignal): Promise<EnrichedWatchlistResponse> {
  return fetchWatchlistJson(`${BASE}/watchlist/enriched`, { signal });
}

export function previewWatchlistImport(
  source: 'mal' | 'anilist' | 'shelf',
  payload: string
): Promise<WatchlistImportPreview> {
  return fetchWatchlistJson(`${BASE}/watchlist/import/preview`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ source, payload }),
  });
}

export function applyWatchlistImport(
  source: 'mal' | 'anilist' | 'shelf',
  payload: string,
  mode: 'merge' | 'replace' | 'skip' = 'merge'
): Promise<WatchlistImportPreview> {
  return fetchWatchlistJson(`${BASE}/watchlist/import/apply`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ source, payload, mode }),
  });
}

export function exportAniListWatchlist(): Promise<AniListExportResponse> {
  return fetchWatchlistJson(`${BASE}/watchlist/export/anilist`);
}

export function exportShelfWatchlistJson(): Promise<{ version: number; anime: unknown[] }> {
  return fetchWatchlistJson(`${BASE}/watchlist/export/json`);
}

export async function downloadShelfWatchlistCsv(): Promise<void> {
  const response = await fetch(
    `${BASE}/watchlist/export/csv`,
    withCreds({ signal: AbortSignal.timeout(WATCHLIST_READ_TIMEOUT_MS) })
  );
  if (!response.ok) throw new Error('Export failed');
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'anime-list-watchlist.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

export function updateAnimeNote(
  malId: number | string,
  note: string
): Promise<{ success: boolean; note: string }> {
  return fetchJson(`${BASE}/anime/${malId}/note`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ note }),
  });
}

export function getWatchlistTags(signal?: AbortSignal): Promise<{ tags: WatchlistTag[] }> {
  return fetchWatchlistJson(`${BASE}/watchlist/tags`, { signal });
}

export function saveWatchlistTag(
  tag: string,
  color?: string
): Promise<{ success: boolean; message: string }> {
  return fetchWatchlistJson(`${BASE}/watchlist/tags`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ tag, color }),
  });
}

export function updateWatchlistTag(
  tagId: string,
  payload: { tag?: string; color?: string }
): Promise<{ success: boolean; message: string }> {
  return fetchWatchlistJson(`${BASE}/watchlist/tags/${tagId}/update`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(payload),
  });
}

export function deleteWatchlistTag(
  tagId: string,
  moveToTagId?: string
): Promise<{ success: boolean; message: string }> {
  return fetchWatchlistJson(`${BASE}/watchlist/tags/${tagId}/delete`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ moveToTagId }),
  });
}

// Schedule

export function getScheduleItems(signal?: AbortSignal): Promise<{ items: ScheduleItem[] }> {
  return fetchJson(`${BASE}/schedule/timeline?view=items`, { signal });
}

export function addToSchedule(
  malIds: number[],
  episodesPerDay: number = 3
): Promise<{ success: boolean; message: string }> {
  return fetchJson(`${BASE}/schedule/add`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ mal_ids: malIds, episodes_per_day: episodesPerDay }),
  });
}

export function updateScheduleItem(
  malId: string,
  payload: { episodes_watched?: number; episodes_per_day?: number }
): Promise<{ success: boolean; message: string }> {
  return fetchJson(`${BASE}/schedule/${malId}/update`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(payload),
  });
}

export function removeFromSchedule(
  malIds: number[]
): Promise<{ success: boolean; message: string }> {
  return fetchJson(`${BASE}/schedule/remove`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ mal_ids: malIds }),
  });
}

export function reorderSchedule(malIds: string[]): Promise<{ success: boolean; message: string }> {
  return fetchJson(`${BASE}/schedule/reorder`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ mal_ids: malIds }),
  });
}

export function getLastUpdated(signal?: AbortSignal): Promise<{
  lastUpdated: string | null;
  anime: string | null;
  manga: string | null;
}> {
  return fetchJson(`${BASE}/last-updated`, { signal });
}

export interface ChangelogEntry {
  date: string;
  title: string;
  title_english: string | null;
  type: string | null;
  mal_id: number;
}

export function getChangelog(
  limit = 200,
  signal?: AbortSignal
): Promise<{ changes: ChangelogEntry[] }> {
  return fetchJson(`${BASE}/changelog?limit=${limit}`, { signal });
}

export interface RandomAnimePick {
  mal_id: number;
  id: number;
  title: string;
  title_english?: string;
}

export function getRandomAnimePick(
  options?: {
    genre?: string;
    limit?: number;
  },
  signal?: AbortSignal
): Promise<{ results: RandomAnimePick[] }> {
  const params = new URLSearchParams();
  if (options?.genre) params.set('genre', options.genre);
  if (options?.limit != null) params.set('limit', String(options.limit));
  const query = params.toString();
  return fetchJson(`${BASE}/anime/random${query ? `?${query}` : ''}`, { signal });
}

const MANGA_BASE = `${BASE}/manga`;

export function getMangaFields(
  signal?: AbortSignal
): Promise<FieldOptions & { boolean?: string[] }> {
  return fetchJson(`${MANGA_BASE}/fields`, { signal });
}

export function getMangaFilterActions(
  signal?: AbortSignal
): Promise<FilterActions & { text?: string[] }> {
  return fetchJson(`${MANGA_BASE}/filters`, { signal });
}

export function searchManga(
  filters: SearchFilter[],
  opts: {
    pagesize?: number;
    offset?: number;
    sortBy?: string;
    hideWatched?: string[];
  } = {},
  signal?: AbortSignal
): Promise<SearchResponse> {
  return fetchJson<SearchResponse | []>(`${MANGA_BASE}/search`, {
    method: 'POST',
    headers: jsonHeaders,
    signal,
    body: JSON.stringify({
      filters,
      pagesize: opts.pagesize ?? DEFAULT_PAGE_SIZE,
      offset: opts.offset ?? 0,
      sortBy: opts.sortBy,
      hideWatched: opts.hideWatched ?? [],
    }),
  }).then(normalizeSearchResponse);
}

export function getMangaStats(
  opts: { hideWatched?: string[] } = {},
  signal?: AbortSignal
): Promise<AnimeStats> {
  const params = new URLSearchParams();
  if (opts.hideWatched && opts.hideWatched.length > 0) {
    params.set('hideWatched', opts.hideWatched.join(','));
  }
  const query = params.toString();
  return fetchJson(`${MANGA_BASE}/stats${query ? `?${query}` : ''}`, { signal });
}

export function getMangaWatchlist(signal?: AbortSignal): Promise<MangaWatchlistData> {
  return fetchJson(`${MANGA_BASE}/watchlist`, { signal });
}

export function getEnrichedMangaWatchlist(
  signal?: AbortSignal
): Promise<EnrichedMangaWatchlistResponse> {
  return fetchJson(`${MANGA_BASE}/watchlist/enriched`, { signal });
}

export function addToMangaWatchlist(
  malIds: number[],
  status: string,
  tagColor?: string
): Promise<{ success: boolean; message: string }> {
  return fetchJson(`${MANGA_BASE}/watched/add`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ mal_ids: malIds, status, tagColor }),
  });
}

export function removeFromMangaWatchlist(
  malIds: number[]
): Promise<{ success: boolean; message: string }> {
  return fetchJson(`${MANGA_BASE}/watched/remove`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ mal_ids: malIds }),
  });
}

export function getMangaDetail(
  malId: number | string,
  signal?: AbortSignal
): Promise<MangaDetailResponse> {
  return fetchJson(`${MANGA_BASE}/${malId}`, { signal });
}

// ── Personal Access Tokens (for MCP server auth) ───────────────────────

export interface ApiTokenMetadata {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  canWrite: boolean;
}

export interface CreatedApiToken {
  token: string;
  id: string;
  name: string;
  createdAt: string;
}

export function listTokens(signal?: AbortSignal): Promise<{ tokens: ApiTokenMetadata[] }> {
  return fetchJson(`${BASE}/tokens`, { signal });
}

export function createToken(name: string, canWrite = false): Promise<CreatedApiToken> {
  return fetchJson(`${BASE}/tokens`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify({ name, canWrite }),
  });
}

export function revokeToken(id: string): Promise<{ success: boolean }> {
  return fetchJson(`${BASE}/tokens/${id}/revoke`, { method: 'POST', headers: jsonHeaders });
}

export function getCatalogCounts(signal?: AbortSignal): Promise<{ anime: number; manga: number }> {
  return fetchJson(`${BASE}/catalog/counts`, { signal });
}
