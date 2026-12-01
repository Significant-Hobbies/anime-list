'use client';

import { ResourceBoundary } from '@saas-maker/ui/blocks/resource-boundary';
import { EmptyState } from '@saas-maker/ui/components/empty-state';
import { ErrorState } from '@saas-maker/ui/components/error-state';

import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import {
  useQueryState,
  parseAsString,
  parseAsStringLiteral,
  parseAsArrayOf,
  parseAsInteger,
} from 'nuqs';
import { useResourceQuery as useQuery } from '@/lib/use-resource-query';
import type { SearchFilter, SearchResponse, WatchlistTag } from '@/lib/types';
import {
  getFields,
  getFilterActions,
  getWatchlistTags,
  searchAnime,
  getCatalogCounts,
} from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { trackCoreAction, trackDiscoveryEvent } from '@/lib/analytics';
import {
  DEFAULT_ANIME_ADVANCED_FILTERS,
  DEFAULT_ANIME_MIN_MEMBERS,
  DEFAULT_ANIME_PAGE_SIZE,
  DEFAULT_ANIME_SCORE_FILTER,
  defaultAnimeHiddenTags,
} from '@/lib/animeSearchDefaults';
import { DEFAULT_FIELD_OPTIONS, DEFAULT_FILTER_ACTIONS, filtersParser } from '@/lib/filterMetadata';
import { useDebouncedValue } from '@/lib/useDebouncedValue';
import { catalogErrorMessage } from '@/lib/apiErrors';
import FilterRow from './FilterRow';
import { RequestActivity, useRequestActivity } from './RequestActivity';
import ResultsGrid, { ResultsGridSkeleton } from './ResultsGrid';
import {
  ANIME_SORT_OPTIONS,
  RECOMMENDED_SORT,
  normalizeTimeSort,
  POPULARITY_PRESETS,
  QUICK_GENRES,
} from './discover/constants';
import {
  ActiveFilterChip,
  DiscoverClearButton,
  DiscoverPanel,
  DiscoverSearchInput,
  DiscoverSelect,
  DiscoverToggleButton,
  FilterSection,
  GenrePills,
  SegmentedControl,
} from './discover/ui';
import { resolveTagColor, toRgba } from '@/lib/watchStatus';
import { RefreshIndicator, Skeleton } from './ui/loading-state';

const SEASON_DEFAULT_FILTERS = [DEFAULT_ANIME_SCORE_FILTER];
const RELEVANCE_SORT_VALUE = 'relevance';
const SEARCH_QUERY_DEBOUNCE_MS = 150;
const SINGLE_VALUE_OPTION_FIELDS = new Set(['type', 'season']);

const SEASON_NAMES = ['winter', 'spring', 'summer', 'fall'] as const;

const currentSeasonIndex = (() => {
  const month = new Date().getMonth();
  if (month < 3) return 0;
  if (month < 6) return 1;
  if (month < 9) return 2;
  return 3;
})();
const currentYear = new Date().getFullYear();

const SEASON_OPTIONS = Array.from({ length: 18 }, (_, i) => currentYear - i).flatMap((year) =>
  [...SEASON_NAMES].reverse().flatMap((season) => {
    const idx = SEASON_NAMES.indexOf(season);
    if (year === currentYear && idx > currentSeasonIndex) return [];
    return [
      {
        value: `${season}-${year}`,
        label: `${season[0].toUpperCase()}${season.slice(1)} ${year}`,
        season,
        year,
      },
    ];
  })
);

const AIRING_OPTIONS = [
  { value: 'any' as const, label: 'All' },
  { value: 'yes' as const, label: 'Airing' },
  { value: 'no' as const, label: 'Finished' },
];

function normalizeFilter(filter: SearchFilter): SearchFilter {
  if (!SINGLE_VALUE_OPTION_FIELDS.has(filter.field)) return filter;
  const value = Array.isArray(filter.value)
    ? (filter.value[0] ?? '')
    : typeof filter.value === 'string'
      ? filter.value
      : '';
  return {
    ...filter,
    action: filter.action === 'EXCLUDES' ? 'EXCLUDES' : 'EQUALS',
    value,
  };
}

function isFilterValuePresent(filter: SearchFilter): boolean {
  const normalizedFilter = normalizeFilter(filter);
  if (Array.isArray(normalizedFilter.value)) {
    return normalizedFilter.value.length > 0;
  }
  return normalizedFilter.value !== '' && normalizedFilter.value !== undefined;
}

const ACTION_LABEL: Record<string, string> = {
  EQUALS: '=',
  GREATER_THAN: '>',
  GREATER_THAN_OR_EQUALS: '≥',
  LESS_THAN: '<',
  LESS_THAN_OR_EQUALS: '≤',
  INCLUDES_ALL: 'includes',
  INCLUDES_ANY: 'any of',
  EXCLUDES: 'excl.',
  CONTAINS: '~',
};

function formatFilterChip(filter: SearchFilter): string {
  const words = filter.field.split('_');
  const field = [words[0][0].toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ');
  const op = ACTION_LABEL[filter.action] ?? filter.action.toLowerCase().replace(/_/g, ' ');
  const value = Array.isArray(filter.value) ? filter.value.join(', ') : String(filter.value);
  return `${field} ${op} ${value}`;
}

function AnimeCatalogCount({ totalFiltered }: { totalFiltered?: number }) {
  const { data: catalogCounts } = useQuery({
    queryKey: ['catalogCounts'],
    queryFn: ({ signal }) => getCatalogCounts(signal),
  });

  return (
    <p className="text-sm text-muted-foreground">
      {totalFiltered === undefined ? (
        <Skeleton className="h-5 w-24" />
      ) : (
        `${totalFiltered.toLocaleString()} matching anime titles`
      )}
      {catalogCounts &&
        ` · ${catalogCounts.anime.toLocaleString()} anime in the unfiltered catalog`}
    </p>
  );
}

const PUBLIC_ANIME_SORT_OPTIONS = ANIME_SORT_OPTIONS.filter(
  ({ value }) => value !== RECOMMENDED_SORT
);

function useAnimeSearchSort(
  signedIn: boolean,
  watchlistMode: 'hide' | 'show',
  selectedTags: string[] | null
) {
  const [selected, setSortBy] = useQueryState('sort', parseAsString);
  const showOnlySelected = watchlistMode === 'show' && Boolean(selectedTags?.length);
  const sortOptions =
    signedIn && !showOnlySelected ? ANIME_SORT_OPTIONS : PUBLIC_ANIME_SORT_OPTIONS;
  const sort =
    sortOptions.find(({ value }) => value === normalizeTimeSort(selected ?? '')) ?? sortOptions[0];
  return { sort, sortOptions, setSortBy };
}

function buildCatalogFilters({
  selectedGenres,
  searchText,
  minMembers,
  seasonOption,
  activeAdvancedFilters,
}: {
  selectedGenres: string[];
  searchText: string;
  minMembers: number;
  seasonOption?: (typeof SEASON_OPTIONS)[number];
  activeAdvancedFilters: SearchFilter[];
}) {
  const allFilters: SearchFilter[] = [];

  if (selectedGenres.length > 0) {
    allFilters.push({
      field: 'genres',
      action: 'INCLUDES_ALL',
      value: selectedGenres,
    });
  }

  if (searchText.trim()) {
    allFilters.push({
      field: 'title',
      action: 'CONTAINS',
      value: searchText.trim(),
    });
  }

  if (minMembers > 0) {
    allFilters.push({
      field: 'members',
      action: 'GREATER_THAN_OR_EQUALS',
      value: minMembers,
    });
  }

  if (seasonOption) {
    allFilters.push(
      { field: 'season', action: 'EQUALS', value: seasonOption.season },
      { field: 'year', action: 'EQUALS', value: seasonOption.year }
    );
  }

  return [...allFilters, ...activeAdvancedFilters];
}

function animeSearchQueryKey(
  key: string,
  {
    sortBy,
    hideWatched,
    includeWatched,
  }: {
    sortBy?: string;
    hideWatched: string[];
    includeWatched: string[];
  }
) {
  return sortBy === RECOMMENDED_SORT || hideWatched.length > 0 || includeWatched.length > 0
    ? ['watchlist', 'search', key]
    : ['search', key];
}

function AnimeWatchlistFilters({
  tags,
  selectedTags,
  mode,
  onModeChange,
  onToggleTag,
}: {
  tags?: WatchlistTag[];
  selectedTags: string[];
  mode: 'hide' | 'show';
  onModeChange: (mode: 'hide' | 'show') => void;
  onToggleTag: (tag: string) => void;
}) {
  if (!tags?.length) return null;
  return (
    <FilterSection label="List">
      <p className="mb-2 text-xs text-muted-foreground">
        Choose which watchlist tags to hide or show. An empty selection applies no tag filter.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          value={mode}
          options={[
            { value: 'hide' as const, label: 'Hide selected tags' },
            { value: 'show' as const, label: 'Show only selected tags' },
          ]}
          onChange={(val) => {
            if (val !== mode) trackDiscoveryEvent('discovery.list_filter_changed');
            onModeChange(val);
          }}
        />
        {tags.map((tag) => {
          const active = selectedTags.includes(tag.tag);
          const color = resolveTagColor(tag.tag, tag.color);
          return (
            <button
              key={tag.tag}
              type="button"
              aria-pressed={active}
              onClick={() => {
                onToggleTag(tag.tag);
                trackDiscoveryEvent('discovery.list_filter_changed');
              }}
              className="rounded-full border px-3 py-1 text-xs font-medium transition-colors"
              style={{
                borderColor: active ? color : toRgba(color, 0.25),
                backgroundColor: active ? toRgba(color, 0.15) : 'transparent',
                color: active ? color : toRgba(color, 0.7),
              }}
            >
              {tag.tag}
            </button>
          );
        })}
      </div>
    </FilterSection>
  );
}

type FilterBuilderProps = {
  initialSearchData?: SearchResponse;
  initialSearchKey?: string;
};

export default function FilterBuilder({ initialSearchData, initialSearchKey }: FilterBuilderProps) {
  const { user, loading } = useAuth();
  const { entries, track } = useRequestActivity();
  const [customFilters, setFilters] = useQueryState('af', filtersParser);
  const [searchText, setSearchText] = useQueryState('q', parseAsString.withDefault(''));
  const [selectedSeason, setSelectedSeason] = useQueryState(
    'season',
    parseAsString.withDefault('any')
  );
  const [minMembers, setMinMembers] = useQueryState(
    'min',
    parseAsInteger.withDefault(DEFAULT_ANIME_MIN_MEMBERS)
  );
  const [airing, setAiring] = useQueryState(
    'airing',
    parseAsStringLiteral(['yes', 'no', 'any'] as const).withDefault('any')
  );
  const [selectedGenres, setSelectedGenres] = useQueryState(
    'genres',
    parseAsArrayOf(parseAsString).withDefault([])
  );
  const [selectedWatchTags, setWatchTags] = useQueryState('wt', parseAsArrayOf(parseAsString));
  const [watchlistMode, setWatchlistMode] = useQueryState(
    'wm',
    parseAsStringLiteral(['hide', 'show'] as const).withDefault('hide')
  );
  const { sort, sortOptions, setSortBy } = useAnimeSearchSort(
    !!user,
    watchlistMode,
    selectedWatchTags
  );
  const [pagesize, setPagesize] = useQueryState(
    'pagesize',
    parseAsInteger.withDefault(DEFAULT_ANIME_PAGE_SIZE)
  );
  const [currentPage, setCurrentPage] = useQueryState('page', parseAsInteger.withDefault(1));

  const seasonOption = SEASON_OPTIONS.find((option) => option.value === selectedSeason);
  const filters =
    customFilters ?? (seasonOption ? SEASON_DEFAULT_FILTERS : DEFAULT_ANIME_ADVANCED_FILTERS);
  const normalizedFilters = useMemo(() => filters.map(normalizeFilter), [filters]);
  const activeAdvancedFilters = useMemo(
    () => normalizedFilters.filter(isFilterValuePresent),
    [normalizedFilters]
  );

  const [inputValue, setInputValue] = useState(searchText);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(null);

  useEffect(() => {
    setInputValue(searchText);
  }, [searchText]);

  const handleInputChange = (value: string) => {
    setInputValue(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setSearchText(value);
      setCurrentPage(1);
      if (value.trim()) trackCoreAction('anime_search');
    }, 300);
  };

  // Open whenever any custom filter row exists (even one with an empty value),
  // so reloading a URL with in-progress rows doesn't hide them.
  const [showAdvanced, setShowAdvanced] = useState(() => !!customFilters?.length);
  const resetPage = () => {
    if (currentPage !== 1) setCurrentPage(1);
  };

  const { data: fields = DEFAULT_FIELD_OPTIONS } = useQuery({
    queryKey: ['fields'],
    queryFn: ({ signal }) => getFields(signal),
    initialData: DEFAULT_FIELD_OPTIONS,
  });

  const { data: actions = DEFAULT_FILTER_ACTIONS } = useQuery({
    queryKey: ['filterActions'],
    queryFn: ({ signal }) => getFilterActions(signal),
    initialData: DEFAULT_FILTER_ACTIONS,
  });

  const { data: watchlistTagsData } = useQuery({
    queryKey: ['watchlist', 'tags'],
    queryFn: ({ signal }) => getWatchlistTags(signal),
    enabled: !!user,
  });

  const watchlistTags = watchlistTagsData?.tags;
  const watchTags = useMemo(() => {
    if (!user) return [];
    return (
      selectedWatchTags ??
      (watchlistMode === 'hide' ? defaultAnimeHiddenTags(watchlistTags ?? []) : [])
    );
  }, [selectedWatchTags, user, watchlistMode, watchlistTags]);
  const offset = (currentPage - 1) * pagesize;

  const buildSearchOpts = useCallback(() => {
    return {
      filters: buildCatalogFilters({
        selectedGenres,
        searchText,
        minMembers,
        seasonOption,
        activeAdvancedFilters,
      }),
      opts: {
        pagesize,
        offset,
        sortBy: sort.value === RELEVANCE_SORT_VALUE ? undefined : sort.value,
        airing,
        hideWatched: watchlistMode === 'hide' ? watchTags : [],
        includeWatched: watchlistMode === 'show' ? watchTags : [],
      },
    };
  }, [
    activeAdvancedFilters,
    pagesize,
    offset,
    sort,
    airing,
    selectedGenres,
    seasonOption,
    searchText,
    watchTags,
    watchlistMode,
    minMembers,
  ]);

  const searchRequest = useMemo(() => buildSearchOpts(), [buildSearchOpts]);
  const filterKey = useMemo(() => JSON.stringify(searchRequest), [searchRequest]);
  const debouncedFilterKey = useDebouncedValue(filterKey, SEARCH_QUERY_DEBOUNCE_MS);
  const debouncedSearchRequest = useMemo(
    () => JSON.parse(debouncedFilterKey) as ReturnType<typeof buildSearchOpts>,
    [debouncedFilterKey]
  );

  const resource = useQuery<SearchResponse>({
    queryKey: animeSearchQueryKey(debouncedFilterKey, debouncedSearchRequest.opts),
    enabled: !loading,
    queryFn: ({ signal }) => {
      const { filters: f, opts } = debouncedSearchRequest;
      return track('POST /api/search', () => searchAnime(f, opts, signal));
    },
    initialData: debouncedFilterKey === initialSearchKey ? initialSearchData : undefined,
    placeholderData: (prev) => prev,
  });
  const { data, isFetching } = resource;

  const toggleGenre = (genre: string) => {
    setSelectedGenres((prev) =>
      prev.includes(genre) ? prev.filter((g) => g !== genre) : [...prev, genre]
    );
    resetPage();
  };

  const toggleHideWatched = (status: string) => {
    setWatchTags((prev) => {
      const tags = prev ?? watchTags;
      return tags.includes(status) ? tags.filter((tag) => tag !== status) : [...tags, status];
    });
    resetPage();
  };

  const updateFilter = (index: number, filter: SearchFilter) => {
    setFilters((prev) =>
      (prev ?? filters).map((f, i) => (i === index ? normalizeFilter(filter) : f))
    );
    resetPage();
  };

  const removeFilter = (index: number) => {
    setFilters((prev) => (prev ?? filters).filter((_, i) => i !== index));
    resetPage();
  };

  const addFilter = () => {
    setFilters((prev) => [...(prev ?? filters), { ...DEFAULT_ANIME_SCORE_FILTER }]);
    setShowAdvanced(true);
    resetPage();
  };

  const clearAll = () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setInputValue('');
    setSelectedGenres([]);
    setSearchText('');
    setFilters([]);
    setSortBy(null);
    setSelectedSeason('any');
    setMinMembers(0);
    setAiring('any');
    setWatchTags([]);
    setWatchlistMode('hide');
    setPagesize(DEFAULT_ANIME_PAGE_SIZE);
    setShowAdvanced(false);
    setCurrentPage(1);
  };

  const popularityOptions = useMemo(
    () =>
      POPULARITY_PRESETS.map((p) => ({
        value: String(p.value),
        label: p.label,
      })),
    []
  );

  const seasonSelectOptions = useMemo(
    () => [
      { value: 'any', label: 'Any season' },
      ...SEASON_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
    ],
    []
  );

  const selectedSeasonLabel = seasonSelectOptions.find((o) => o.value === selectedSeason)?.label;
  const popularityLabel =
    POPULARITY_PRESETS.find((p) => p.value === minMembers)?.label ??
    `${minMembers.toLocaleString()}+ members`;

  const hasActiveChips =
    searchText.trim().length > 0 ||
    selectedGenres.length > 0 ||
    selectedSeason !== 'any' ||
    airing !== 'any' ||
    minMembers > 0 ||
    activeAdvancedFilters.length > 0 ||
    watchTags.length > 0;

  const totalFiltered = data?.totalFiltered || 0;
  const totalPages = totalFiltered > 0 ? Math.ceil(totalFiltered / pagesize) : 0;
  const hasNext = currentPage < totalPages;
  const hasPrev = currentPage > 1;
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold tracking-tight text-foreground">Anime search</h1>

      <DiscoverPanel className="bg-card/80">
        <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:flex lg:items-end [&>:first-child]:col-span-full">
          <DiscoverSearchInput
            value={inputValue}
            onChange={handleInputChange}
            placeholder="Search anime titles…"
          />
          <DiscoverSelect
            label="Sort"
            value={sort.value}
            onValueChange={(value) => {
              setSortBy(value);
              resetPage();
            }}
            options={sortOptions}
            className="col-span-full min-w-0 sm:col-span-1 lg:min-w-[140px]"
          />
          <DiscoverSelect
            label="Season"
            value={selectedSeason}
            onValueChange={(value) => {
              setSelectedSeason(value);
              resetPage();
            }}
            options={seasonSelectOptions}
            className="min-w-0 lg:min-w-[160px]"
          />
          <DiscoverSelect
            label="Popularity"
            value={String(minMembers)}
            onValueChange={(value) => {
              setMinMembers(Number(value));
              resetPage();
            }}
            options={popularityOptions}
            className="min-w-0 lg:min-w-[160px]"
          />
          <div className="col-span-full flex gap-2 lg:pb-0.5">
            <DiscoverToggleButton
              active={showAdvanced}
              count={activeAdvancedFilters.length}
              onClick={() => setShowAdvanced(!showAdvanced)}
            />
            <DiscoverClearButton onClick={clearAll} />
          </div>
        </div>

        <div className="space-y-4 border-t border-border px-4 py-4">
          <FilterSection label="Genres">
            <GenrePills genres={QUICK_GENRES} selected={selectedGenres} onToggle={toggleGenre} />
          </FilterSection>

          <FilterSection label="Status">
            <SegmentedControl
              value={airing}
              options={AIRING_OPTIONS}
              onChange={(val) => {
                setAiring(val);
                resetPage();
              }}
            />
          </FilterSection>

          {showAdvanced && (
            <AnimeWatchlistFilters
              tags={watchlistTags}
              selectedTags={watchTags}
              mode={watchlistMode}
              onToggleTag={toggleHideWatched}
              onModeChange={(mode) => {
                setWatchlistMode(mode);
                resetPage();
              }}
            />
          )}
        </div>

        {showAdvanced && (
          <div className="space-y-3 border-t border-border bg-muted/20 px-4 py-4">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-foreground">Custom filters</p>
              <button
                type="button"
                onClick={addFilter}
                className="text-sm font-medium text-primary hover:text-primary/80"
              >
                Add filter
              </button>
            </div>
            {filters.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No custom filters yet. Add one to narrow by score, type, themes, and more.
              </p>
            ) : (
              <div className="space-y-2">
                {filters.map((_filter, i) => (
                  <FilterRow
                    key={i}
                    filter={normalizedFilters[i]}
                    index={i}
                    fields={fields}
                    actions={actions}
                    onChange={updateFilter}
                    onRemove={removeFilter}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {hasActiveChips && (
          <div className="flex flex-wrap gap-2 border-t border-border px-4 py-3">
            {searchText.trim() && (
              <ActiveFilterChip
                label={`Search: ${searchText.trim()}`}
                onRemove={() => {
                  setInputValue('');
                  setSearchText('');
                  resetPage();
                }}
              />
            )}
            {selectedGenres.map((genre) => (
              <ActiveFilterChip key={genre} label={genre} onRemove={() => toggleGenre(genre)} />
            ))}
            {selectedSeason !== 'any' && selectedSeasonLabel && (
              <ActiveFilterChip
                label={selectedSeasonLabel}
                onRemove={() => {
                  setSelectedSeason('any');
                  resetPage();
                }}
              />
            )}
            {airing !== 'any' && (
              <ActiveFilterChip
                label={AIRING_OPTIONS.find((o) => o.value === airing)?.label ?? airing}
                onRemove={() => {
                  setAiring('any');
                  resetPage();
                }}
              />
            )}
            {minMembers > 0 && popularityLabel && (
              <ActiveFilterChip
                label={popularityLabel}
                onRemove={() => {
                  setMinMembers(0);
                  resetPage();
                }}
              />
            )}
            {normalizedFilters.map(
              (filter, i) =>
                isFilterValuePresent(filter) && (
                  <ActiveFilterChip
                    key={`${filter.field}-${i}`}
                    label={formatFilterChip(filter)}
                    onRemove={() => removeFilter(i)}
                  />
                )
            )}
            {watchTags.map((tag) => (
              <ActiveFilterChip
                key={tag}
                label={`${watchlistMode === 'hide' ? 'Hide' : 'Only'} ${tag}`}
                onRemove={() => toggleHideWatched(tag)}
              />
            ))}
          </div>
        )}
      </DiscoverPanel>

      {sort.value === RECOMMENDED_SORT && (
        <p className="text-sm text-muted-foreground">
          Recommended ranks new titles by rating, vote count, release date, and similarity to your
          watchlist. Your saved titles shape genre and theme preferences. Only titles outside your
          list appear.
        </p>
      )}

      <div className="flex min-h-5 flex-wrap items-center gap-3">
        <AnimeCatalogCount totalFiltered={data?.totalFiltered} />
        <RefreshIndicator active={isFetching} label="Updating anime results" />
      </div>
      <RequestActivity label="Search API activity" entries={entries} />

      <ResourceBoundary
        resource={resource}
        delay={0}
        skeleton={<ResultsGridSkeleton />}
        empty={
          <EmptyState
            title="no titles match"
            description="try clearing a filter, lowering the popularity threshold, or searching with a different title."
            className="rounded-xl border border-border bg-muted/20 py-24"
          />
        }
        error={
          <ErrorState
            title="could not load results"
            description={catalogErrorMessage(
              resource.error,
              "couldn't reach the search service."
            ).toLowerCase()}
            onRetry={() => {
              void resource.retry();
            }}
          />
        }
      >
        {data ? (
          <div aria-busy={isFetching || undefined}>
            <ResultsGrid results={data} />

            {totalPages > 1 && (
              <div className="mt-12 flex items-center justify-between border-t border-border pt-8 pb-16">
                <button
                  type="button"
                  onClick={() => {
                    setCurrentPage(currentPage - 1);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  disabled={!hasPrev || isFetching}
                  className="text-sm font-medium text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  ← Previous
                </button>
                <span className="text-sm text-muted-foreground">
                  Page {currentPage} of {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCurrentPage(currentPage + 1);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  disabled={!hasNext || isFetching}
                  className="text-sm font-medium text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  Next →
                </button>
              </div>
            )}
          </div>
        ) : null}
      </ResourceBoundary>
    </div>
  );
}
