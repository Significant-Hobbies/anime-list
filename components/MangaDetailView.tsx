'use client';

import { ResourceBoundary } from '@saas-maker/ui/blocks/resource-boundary';
import { ErrorState } from '@saas-maker/ui/components/error-state';
import { EmptyState } from '@saas-maker/ui/components/empty-state';
import { useResourceQuery as useQuery } from '@/lib/use-resource-query';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, Heart, Star } from 'lucide-react';
import { getMangaDetail, addToMangaWatchlist, getWatchlistTags } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useAuth } from '@/lib/auth';
import { trackActivated, trackCoreAction } from '@/lib/analytics';
import { trackTitleStatusSaved } from '@/lib/title-status';
import { DEFAULT_WATCH_TAGS, resolveTagColor } from '@/lib/watchStatus';
import { TitlePairLink } from './TitlePairLink';
import { WatchlistReturn } from './WatchlistReturn';
import GoogleSignInButton from '@/components/GoogleSignInButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LoadingStatus, Skeleton } from '@/components/ui/loading-state';

const compactNumber = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

const wholeNumber = new Intl.NumberFormat('en-US');

function mangaTitle<T extends { title: string; title_english?: string | null }>(manga: T): string {
  return manga.title_english || manga.title;
}

function formatStat(value?: number | null, compact = false): string | null {
  if (value == null || value <= 0) return null;
  return compact ? compactNumber.format(value) : wholeNumber.format(value);
}

function LoadingSkeleton({ isModal = false }: { isModal?: boolean }) {
  return (
    <section
      className="space-y-12 px-4 sm:px-6 py-10"
      aria-busy="true"
      aria-label="loading manga details"
    >
      <LoadingStatus label="loading manga details" />
      <div className="space-y-6">
        <div className="flex h-10 items-center justify-between">
          {!isModal && <Skeleton className="h-8 w-16" />}
          <Skeleton className="h-10 w-32" />
        </div>
        <div className="min-h-36 sm:min-h-40 space-y-4">
          <Skeleton className="h-6 w-24" />
          <Skeleton className="h-20 sm:h-24 w-4/5" />
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 md:gap-12">
        <div className="flex flex-col gap-8 lg:col-span-4 lg:block lg:space-y-8">
          <Skeleton className="aspect-[2/3] w-full" />
          <Skeleton className={cn('h-12', !isModal && 'max-lg:order-first')} />
        </div>
        <div className="lg:col-span-8 space-y-8">
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    </section>
  );
}

export default function MangaDetailView({
  malId,
  isModal = false,
}: {
  malId: number;
  isModal?: boolean;
}) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [showMenu, setShowMenu] = useState(false);
  const [customTag, setCustomTag] = useState('');
  const [customColor, setCustomColor] = useState('#10b981');
  const [optimisticStatus, setOptimisticStatus] = useState<string | null | undefined>(undefined);
  const statusRequestSeq = useRef(0);
  const identityKey = `${user?.id ?? 'guest'}:${malId}`;
  const identityRef = useRef(identityKey);

  const detailQuery = useQuery({
    queryKey: ['manga', 'detail', malId],
    queryFn: ({ signal }) => getMangaDetail(malId, signal),
  });

  const { data: tagsData } = useQuery({
    queryKey: ['watchlist', 'tags'],
    queryFn: ({ signal }) => getWatchlistTags(signal),
    enabled: !!user,
  });

  const availableTags = tagsData?.tags?.length ? tagsData.tags : DEFAULT_WATCH_TAGS;
  const persistedStatus = detailQuery.data?.watchlistEntry?.status ?? null;
  const currentStatus = optimisticStatus === undefined ? persistedStatus : optimisticStatus;
  const currentStatusColor = useMemo(() => {
    if (!currentStatus) return null;
    const matchingTag = availableTags.find((tag) => tag.tag === currentStatus);
    return resolveTagColor(currentStatus, matchingTag?.color);
  }, [availableTags, currentStatus]);

  const watchlistMutation = useMutation({
    mutationFn: ({ status, tagColor }: { status: string; tagColor?: string }) =>
      addToMangaWatchlist([malId], status, tagColor),
    onSuccess: () => {
      if (identityKey !== identityRef.current) return;
      setCustomTag('');
      queryClient.invalidateQueries({ queryKey: ['manga', 'watchlist'] });
      queryClient.invalidateQueries({ queryKey: ['manga', 'watchlist', 'enriched'] });
      queryClient.invalidateQueries({ queryKey: ['watchlist', 'tags'] });
      queryClient.invalidateQueries({ queryKey: ['manga', 'detail', malId] });
      trackCoreAction('watchlist_add');
      trackActivated(user?.id);
    },
  });

  useEffect(() => {
    if (identityRef.current === identityKey) return;
    identityRef.current = identityKey;
    statusRequestSeq.current += 1;
    setOptimisticStatus(undefined);
    setShowMenu(false);
    watchlistMutation.reset();
  }, [identityKey, watchlistMutation]);

  const reconcileFailedStatusSave = (requestId: number, mutationIdentity: string) => {
    // Only the newest request may drop the optimistic override — a late
    // failure must not clobber a newer pick. Re-reading the detail then
    // re-converges the display on the durable record, which also covers a
    // lost acknowledgement where the write actually landed.
    if (mutationIdentity !== identityRef.current) return;
    if (requestId === statusRequestSeq.current) {
      setOptimisticStatus(undefined);
    }
    // The write may have landed even if its response was lost.
    void queryClient.invalidateQueries({
      queryKey: ['manga', 'watchlist', 'enriched'],
      refetchType: 'none',
    });
    queryClient.invalidateQueries({ queryKey: ['manga', 'detail', malId] });
  };

  const handleAdd = (status: string, tagColor?: string) => {
    const requestId = ++statusRequestSeq.current;
    setShowMenu(false);
    setOptimisticStatus(status);
    watchlistMutation.mutate(
      { status, tagColor },
      {
        onSuccess: (result) => {
          if (!isModal && result?.success === true) trackTitleStatusSaved('manga.status_saved');
        },
        onError: () => reconcileFailedStatusSave(requestId, identityKey),
      }
    );
  };

  useEffect(() => {
    // Once the durable record catches up with the optimistic pick, hand the
    // display back to the server value so it cannot go stale.
    if (optimisticStatus !== undefined && optimisticStatus === persistedStatus) {
      setOptimisticStatus(undefined);
    }
  }, [optimisticStatus, persistedStatus]);

  if (detailQuery.isLoading) return <LoadingSkeleton isModal={isModal} />;
  if (!detailQuery.data) {
    return (
      <div className={cn('space-y-4', isModal ? 'p-6' : 'px-6 pt-10')}>
        {!isModal && (
          <Button asChild variant="ghost" size="sm" className="text-white/60 hover:text-white">
            <Link to="/manga">
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to Discover
            </Link>
          </Button>
        )}
        {detailQuery.error ? (
          <ErrorState
            title="unable to load manga details"
            description="check your connection and try again."
            onRetry={() => {
              void detailQuery.refetch();
            }}
          />
        ) : (
          <EmptyState title="no manga details available" />
        )}
      </div>
    );
  }

  const { manga } = detailQuery.data;
  const title = mangaTitle(manga);
  const score = formatStat(manga.score);
  const popularity = manga.popularity ? `#${wholeNumber.format(manga.popularity)}` : null;
  const rank = manga.rank ? `#${wholeNumber.format(manga.rank)}` : null;
  const synopsis = manga.synopsis?.trim();

  return (
    <ResourceBoundary
      resource={detailQuery}
      delay={0}
      skeleton={<LoadingSkeleton isModal={isModal} />}
    >
      <div className={cn('space-y-12', !isModal && 'max-w-7xl mx-auto', 'px-4 sm:px-6 py-10')}>
        <div className="space-y-6">
          <div
            className={cn('flex items-center gap-4', isModal ? 'justify-end' : 'justify-between')}
          >
            {!isModal && (
              <Button
                asChild
                variant="ghost"
                size="sm"
                className="text-white/60 hover:text-white h-8 px-2 border border-outline/20"
              >
                <Link to="/manga">
                  <ArrowLeft className="mr-1 h-3 w-3" />
                  Back
                </Link>
              </Button>
            )}
            <a
              href={manga.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              Open on MAL <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          <div className="h-36 sm:h-40 overflow-y-auto space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              {manga.rank ? (
                <span className="bg-primary text-primary-foreground px-3 py-1 text-[10px] font-black tracking-widest uppercase rounded-sm">
                  Rank {rank}
                </span>
              ) : null}
              {manga.year ? (
                <span className="text-white/60 font-body text-[10px] font-bold tracking-widest uppercase">
                  {manga.year}
                </span>
              ) : null}
              {manga.type ? (
                <span className="text-white/60 font-body text-[10px] font-bold tracking-widest uppercase">
                  • {manga.type}
                </span>
              ) : null}
              {manga.status ? (
                <span className="text-white/60 font-body text-[10px] font-bold tracking-widest uppercase">
                  • {manga.status}
                </span>
              ) : null}
            </div>
            <h1 className="font-semibold text-3xl sm:text-5xl tracking-tight text-foreground">
              {title}
            </h1>
            {manga.title !== title && (
              <h2 className="font-body text-lg text-white/40 tracking-wide uppercase font-bold">
                {manga.title}
              </h2>
            )}
          </div>
          {!isModal && <TitlePairLink kind="manga" id={malId} />}
        </div>

        <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 md:gap-12">
          <div className="flex flex-col gap-8 lg:col-span-4 lg:block lg:space-y-8">
            <div className="relative aspect-[2/3] w-full rounded-sm overflow-hidden bg-surface-container-low border border-outline/10 shadow-2xl">
              {manga.image ? (
                <img
                  src={manga.image}
                  alt={title}
                  fetchPriority="high"
                  className="absolute inset-0 h-full w-full object-cover"
                />
              ) : null}
            </div>

            <div className={cn('relative', !isModal && 'max-lg:order-first')}>
              {!user ? (
                <div
                  role="group"
                  aria-label="Save to watchlist"
                  className="flex flex-col items-center gap-3 text-center"
                >
                  <p className="text-sm font-medium text-white/85">
                    Sign in to save this manga to your watchlist.
                  </p>
                  <GoogleSignInButton />
                </div>
              ) : (
                <button
                  onClick={() => setShowMenu(!showMenu)}
                  disabled={watchlistMutation.isPending}
                  aria-label={
                    currentStatus ? `Edit watchlist status: ${currentStatus}` : 'Add to watchlist'
                  }
                  className="w-full h-12 rounded-sm bg-primary text-primary-foreground flex items-center justify-center hover:scale-[1.02] transition-transform"
                  style={
                    currentStatusColor
                      ? {
                          backgroundColor: currentStatusColor,
                          boxShadow: `0 0 25px -5px ${currentStatusColor}66`,
                        }
                      : undefined
                  }
                >
                  {watchlistMutation.isPending ? (
                    <span className="animate-spin text-sm">...</span>
                  ) : currentStatus ? (
                    <span className="text-sm font-black uppercase tracking-widest">
                      IN LIST: {currentStatus}
                    </span>
                  ) : (
                    <span className="font-black text-sm">ADD TO LIST</span>
                  )}
                </button>
              )}
              {watchlistMutation.isError && (
                <p role="status" className="mt-2 text-xs text-destructive">
                  We couldn&apos;t confirm that change. Check the status before trying again.
                </p>
              )}
              {user &&
                !isModal &&
                persistedStatus &&
                currentStatus === persistedStatus &&
                !watchlistMutation.isPending &&
                !showMenu && <WatchlistReturn medium="manga" />}
              {user && showMenu && (
                <div className="absolute left-0 right-0 top-full mt-2 bg-surface-container-high border border-outline/20 shadow-2xl rounded-sm py-1 w-full z-20">
                  {availableTags.map((tag) => {
                    const color = resolveTagColor(tag.tag, tag.color);
                    const isCurrentTag = currentStatus === tag.tag;
                    return (
                      <button
                        key={tag.tag}
                        onClick={() => handleAdd(tag.tag, tag.color)}
                        className="flex items-center justify-between gap-2 w-full px-4 py-2 text-[10px] font-bold uppercase tracking-widest hover:bg-white/5 transition-colors text-left"
                      >
                        <span className="flex items-center gap-3">
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: color, color: color }}
                          />
                          <span className="text-white/80">{tag.tag}</span>
                        </span>
                        {isCurrentTag && <span className="text-[9px] text-primary">Current</span>}
                      </button>
                    );
                  })}
                  <div className="border-t border-outline/10 px-3 pt-3 pb-2 space-y-2">
                    <div className="flex items-center gap-2">
                      <input
                        value={customTag}
                        onChange={(e) => setCustomTag(e.target.value)}
                        placeholder="NEW TAG"
                        className="h-8 flex-1 rounded-sm border border-outline/20 bg-surface px-2 text-[10px] font-bold uppercase tracking-widest text-white placeholder:text-white/20 focus:outline-none focus:border-primary"
                      />
                      <input
                        type="color"
                        value={customColor}
                        onChange={(e) => setCustomColor(e.target.value)}
                        className="h-8 w-8 rounded-sm border border-outline/20 bg-surface p-0.5 cursor-pointer"
                        aria-label="Tag color"
                      />
                    </div>
                    <button
                      onClick={() => {
                        const tag = customTag.trim();
                        if (!tag) return;
                        handleAdd(tag, customColor);
                      }}
                      className="h-8 w-full rounded-sm bg-primary/10 text-primary border border-primary/20 text-[10px] font-black uppercase tracking-widest hover:bg-primary/20 transition-colors"
                    >
                      Add
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="bg-surface-container-high p-5 flex flex-col justify-between aspect-square rounded-sm border border-outline/5">
                <span className="text-[10px] font-bold tracking-[0.2em] text-on-surface-variant uppercase flex items-center gap-2">
                  <Star className="h-3 w-3 text-primary" /> Rating
                </span>
                <div className="flex items-end gap-1">
                  <span className="text-4xl font-black font-display text-white italic">
                    {score || 'N/A'}
                  </span>
                  {score && <span className="text-primary font-bold mb-1">/10</span>}
                </div>
              </div>
              <div className="bg-surface-container-lowest p-5 flex flex-col justify-between aspect-square rounded-sm border border-outline/5">
                <span className="text-[10px] font-bold tracking-[0.2em] text-on-surface-variant uppercase flex items-center gap-2">
                  <Heart className="h-3 w-3 text-primary" /> Popularity
                </span>
                <span className="text-3xl font-black font-display text-white">
                  {popularity || 'N/A'}
                </span>
              </div>
            </div>

            <div className="bg-surface-container-low p-6 rounded-sm border border-outline/5 space-y-4">
              {[
                { label: 'Chapters', value: manga.chapters },
                { label: 'Volumes', value: manga.volumes },
                { label: 'Status', value: manga.status },
                {
                  label: 'Members',
                  value: manga.members ? wholeNumber.format(manga.members) : null,
                },
                {
                  label: 'Favorites',
                  value: manga.favorites ? wholeNumber.format(manga.favorites) : null,
                },
                {
                  label: 'English',
                  value: manga.available_in_english
                    ? 'Yes'
                    : manga.available_in_english === false
                      ? 'No'
                      : null,
                },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="flex justify-between border-b border-outline/10 last:border-0 pb-2 last:pb-0"
                >
                  <span className="text-[10px] font-bold tracking-widest text-white/40 uppercase">
                    {stat.label}
                  </span>
                  <span className="text-sm font-bold text-white">{stat.value ?? 'Unknown'}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-8 space-y-12 md:space-y-16">
            <div className="flex flex-wrap gap-3">
              {[...manga.genres, ...manga.themes, ...manga.demographics].map((g) => (
                <span
                  key={g}
                  className="px-4 py-2 border border-outline/20 text-[10px] font-black tracking-[0.2em] uppercase text-white hover:bg-white/5 transition-colors cursor-default bg-surface-container-low"
                >
                  {g}
                </span>
              ))}
            </div>

            {(manga.has_colored || manga.is_completed) && (
              <div className="flex flex-wrap gap-2">
                {manga.has_colored ? <Badge variant="secondary">Colored</Badge> : null}
                {manga.is_completed ? <Badge variant="secondary">Completed</Badge> : null}
              </div>
            )}

            {synopsis ? (
              <div className="space-y-4">
                <h2 className="text-xl font-semibold text-foreground">Synopsis</h2>
                <p className="text-muted-foreground leading-relaxed text-sm md:text-base whitespace-pre-line">
                  {synopsis}
                </p>
              </div>
            ) : null}

            {manga.available_languages && manga.available_languages.length > 0 && (
              <div className="space-y-3">
                <h2 className="font-display font-semibold text-xl text-foreground/80">Languages</h2>
                <div className="flex flex-wrap gap-2">
                  {manga.available_languages.map((lang) => (
                    <Badge key={lang} variant="outline">
                      {lang}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </ResourceBoundary>
  );
}
