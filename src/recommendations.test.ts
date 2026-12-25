import { buildFranchiseIndex } from './animeFranchises';
import { seriesRecommendations } from './animeSeriesRecommendations';
import { buildTasteRecommendations } from './recommendations';
import { rankAnimeSearch } from './searchRecommendations';
import type { AnimeItem } from './types/anime';
import type { WatchlistData } from './types/watchlist';

const anime = (
  mal_id: number,
  title: string,
  genres: string[],
  themes: string[] = []
): AnimeItem => ({
  mal_id,
  title,
  url: `https://myanimelist.net/anime/${mal_id}`,
  score: 8,
  scored_by: 1000,
  rank: 1,
  popularity: 1,
  members: 100000,
  favorites: 1000,
  year: 2024,
  status: 'Finished Airing',
  type: 'TV',
  genres: Object.fromEntries(genres.map((genre) => [genre, 1])),
  themes: Object.fromEntries(themes.map((theme) => [theme, 1])),
  demographics: {},
});

describe('buildTasteRecommendations', () => {
  it('scores unseen anime from positive watchlist signals', () => {
    const watchlist: WatchlistData = {
      user: { id: 'u1', name: 'User' },
      anime: {
        '1': { id: '1', status: 'Done' },
        '2': { id: '2', status: 'Watching' },
      },
    };

    const result = buildTasteRecommendations(
      [
        anime(1, 'Watched action', ['Action'], ['Strategy']),
        anime(2, 'Watched drama', ['Drama'], ['Strategy']),
        anime(3, 'Best match', ['Action', 'Drama'], ['Strategy']),
        anime(4, 'Weak match', ['Comedy']),
      ],
      watchlist,
      2
    );

    expect(result.profile.favoriteGenres.map((signal) => signal.name).sort()).toEqual([
      'Action',
      'Drama',
    ]);
    expect(result.recommendations[0]).toMatchObject({
      mal_id: 3,
      title: 'Best match',
    });
    expect(result.recommendations[0].reasons).toContain('matches Action');
  });

  it('keeps popular format-only matches out of personalized picks', () => {
    const result = buildTasteRecommendations(
      [
        anime(1, 'Favorite', ['Drama']),
        anime(2, 'Another drama', ['Drama']),
        { ...anime(3, 'Unrelated hit', ['Action']), score: 10 },
      ],
      { user: { id: 'u', name: 'User' }, anime: { '1': { id: '1', status: 'Completed' } } }
    );
    expect(result.recommendations.map((item) => item.mal_id)).toEqual([2]);
  });

  it('does not recommend already watched titles', () => {
    const watchlist: WatchlistData = {
      user: { id: 'u1', name: 'User' },
      anime: {
        '1': { id: '1', status: 'Done' },
      },
    };

    const result = buildTasteRecommendations(
      [anime(1, 'Watched', ['Action']), anime(2, 'Unseen', ['Action'])],
      watchlist
    );

    expect(result.recommendations.map((item) => item.mal_id)).toEqual([2]);
  });

  it('keeps only the highest-ranked recommendations in stable order', () => {
    const watchlist: WatchlistData = {
      user: { id: 'u1', name: 'User' },
      anime: {
        '1': { id: '1', status: 'Done' },
      },
    };

    const result = buildTasteRecommendations(
      [
        anime(1, 'Watched', ['Action']),
        { ...anime(2, 'Lower score', ['Action']), score: 7 },
        { ...anime(3, 'First tied score', ['Action']), score: 8 },
        { ...anime(4, 'Highest score', ['Action']), score: 9 },
        { ...anime(5, 'Second tied score', ['Action']), score: 8 },
      ],
      watchlist,
      3
    );

    expect(result.recommendations.map((item) => item.mal_id)).toEqual([4, 3, 5]);
  });
});

it('learns from every saved title equally while ranking only the supplied candidates', () => {
  const catalog = [
    anime(1, 'Favorite drama', ['Drama'], ['Strategy']),
    anime(2, 'Favorite action', ['Action'], ['Strategy']),
    anime(3, 'Dropped comedy', ['Comedy']),
    anime(4, 'Strong match', ['Drama'], ['Strategy']),
    anime(5, 'No match', ['Fantasy']),
    anime(6, 'Delayed series', ['Drama']),
    anime(7, 'Another catalog title', ['Adventure']),
  ];
  const run = (statuses: string[]) =>
    rankAnimeSearch(
      catalog,
      catalog.slice(3, 5),
      {
        user: { id: 'u1', name: 'User' },
        anime: Object.fromEntries(
          [1, 2, 3, 6].map((id, index) => [id, { id: String(id), status: statuses[index] }])
        ),
      },
      new Set(['favorite drama'])
    );
  const result = run(['Watching', 'Done', 'Dropped', 'Delaying']);
  const relabeled = run(['Other', 'Delaying', 'Done', 'Watching']);

  expect(result.ranked.map(({ anime }) => anime.mal_id)).toEqual([4, 5]);
  expect(result.ranked).toEqual(relabeled.ranked);
  expect(result.explainMatch(result.ranked[0].anime)).toEqual(
    expect.arrayContaining(['Strategy', 'Drama'])
  );
  expect(result.explainMatch(result.ranked[1].anime)).toBeUndefined();
});

it('keeps an eligible exact match first and prefers stronger vote support on public ties', () => {
  const catalog = [
    { ...anime(1, 'Popular result', ['Action']), scored_by: 50_000 },
    { ...anime(2, 'Smaller result', ['Action']), scored_by: 100 },
    { ...anime(3, 'Exact match', ['Action']), scored_by: 30 },
  ];
  expect(
    rankAnimeSearch(catalog, catalog, null, new Set(['exact match'])).ranked.map(
      ({ anime }) => anime.mal_id
    )
  ).toEqual([3, 1, 2]);
});

it('uses synopsis similarity to rank otherwise equal recommendations', () => {
  const shared = 'Rival cartographers chart the labyrinth beneath a frozen observatory.';
  const catalog = [
    { ...anime(1, 'Glacial Expedition', ['Adventure']), synopsis: shared },
    {
      ...anime(2, 'The Bakehouse', ['Adventure']),
      synopsis: 'Bakers deliver sourdough across town.',
    },
    { ...anime(3, 'Frostbound Atlas', ['Adventure']), synopsis: shared },
  ];
  const result = rankAnimeSearch(
    catalog,
    catalog,
    { user: { id: 'u1', name: 'User' }, anime: { '1': { id: '1', status: 'Delaying' } } },
    new Set()
  );

  expect(result.ranked.map(({ anime }) => anime.mal_id)).toEqual([1, 3, 2]);
});

it('mixes unsaved starting points only within the first twenty and before pagination', () => {
  const ranked = Array.from({ length: 25 }, (_, i) => ({
    anime: anime(i + 1, 'Series ' + (i + 1), ['Comedy']),
    score: 25 - i,
  }));
  const index = buildFranchiseIndex([], new Map());
  const watchlist = {
    user: { id: 'reader', name: '' },
    anime: Object.fromEntries(
      ranked
        .slice(0, 17)
        .map(({ anime }) => [anime.mal_id, { id: String(anime.mal_id), status: 'Watching' }])
    ),
  };
  const { page } = seriesRecommendations(ranked, index, watchlist, true);
  const time = Date.UTC(2026, 1);
  const mixed = page(0, 25, time);
  expect(mixed.slice(0, 6).map((r) => r.anime.mal_id)).toEqual([18, 1, 19, 2, 20, 3]);
  expect(mixed.slice(20)).toEqual(ranked.slice(20));
  expect([...page(0, 19, time), ...page(19, 2, time), ...page(21, 4, time)]).toEqual(mixed);
  expect(page(0, 25)).toEqual(ranked);
});
