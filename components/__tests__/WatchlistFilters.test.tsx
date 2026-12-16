import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueryProvider } from '@/lib/query-provider';
import WatchlistView from '../WatchlistView';
import MangaWatchlistView from '../MangaWatchlistView';

const fixture = vi.hoisted(() => ({
  user: { id: 'reader' } as { id: string } | null,
  items: [
    { mal_id: '17', title: 'New title', image: '/cover.jpg', genres: [], watchStatus: 'Watching' },
  ],
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: fixture.user }) }));
vi.mock('../GoogleSignInButton', () => ({
  default: () => <button type="button">Continue with Google</button>,
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock('@/lib/api', () => ({
  getEnrichedWatchlist: async () => ({ items: fixture.items }),
  getEnrichedMangaWatchlist: async () => ({ items: fixture.items }),
  getWatchlistTags: async () => ({
    tags: ['Done', 'Watching', 'All', 'Other'].map((tag) => ({ tag, id: tag, count: 0 })),
  }),
}));

afterEach(() => {
  cleanup();
  fixture.items.splice(1);
  fixture.user = { id: 'reader' };
});

it('offers inline sign-in and public manga browsing to a guest', async () => {
  fixture.user = null;
  render(
    <QueryProvider>
      <MangaWatchlistView />
    </QueryProvider>
  );
  expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeEnabled();
  expect(screen.getByRole('link', { name: 'Browse manga without signing in' })).toHaveAttribute(
    'href',
    '/manga'
  );
});

it('shows a first manga save even when the first tag is empty', async () => {
  render(
    <QueryProvider>
      <MangaWatchlistView />
    </QueryProvider>
  );
  expect(await screen.findByText('New title')).toHaveAttribute('href', '/manga/17');
  expect(screen.getByText(/1 saved title$/)).toBeVisible();
});

for (const View of [WatchlistView, MangaWatchlistView]) {
  it(
    View.name + ' starts unfiltered, preserves explicit choices and distinguishes the All tag',
    async () => {
      fixture.items.push({
        mal_id: '18',
        title: 'Older title',
        image: '/old.jpg',
        genres: [],
        watchStatus: 'Done',
      });
      const list = () => (
        <QueryProvider>
          <View />
        </QueryProvider>
      );
      const rendered = render(list());
      const filter = (name: RegExp) => screen.getByRole('button', { name, pressed: false });
      await screen.findByRole('button', { name: 'All titles', pressed: true });
      expect(await screen.findByText('New title')).toBeVisible();
      expect(screen.getByText('Older title')).toBeVisible();
      expect(screen.getByAltText('New title')).toHaveAttribute('loading', 'lazy');
      fireEvent.click(filter(/^Done/));
      expect(screen.queryByText('New title')).toBeNull();
      expect(screen.getByText('Older title')).toBeVisible();
      fireEvent.click(filter(/^All( *\(0\))?$/));
      rendered.rerender(list());
      expect(screen.queryByText('Older title')).toBeNull();
      expect(screen.queryByText('New title')).toBeNull();
      expect(screen.getByRole('button', { name: /^All( *\(0\))?$/, pressed: true })).toBeVisible();
      fireEvent.click(filter(/^All titles$/));
      expect(screen.getByText('New title')).toBeVisible();
      expect(screen.getByText('Older title')).toBeVisible();
    }
  );
}
