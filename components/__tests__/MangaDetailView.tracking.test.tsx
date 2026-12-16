import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueryProvider } from '@/lib/query-provider';
import MangaDetailView from '../MangaDetailView';

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  saved: null as { status: string } | null,
  write: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock('@/components/GoogleSignInButton', () => ({
  default: () => <button type="button">Continue with Google</button>,
}));
vi.mock('@/lib/analytics', () => ({ trackCoreAction: vi.fn(), trackActivated: vi.fn() }));
vi.mock('@/lib/api', () => ({
  getMangaDetail: async () => ({
    manga: { title: 'A sample manga', genres: [], themes: [], demographics: [] },
    watchlistEntry: state.user ? state.saved : null,
  }),
  getWatchlistTags: async () => ({ tags: [] }),
  addToMangaWatchlist: async (ids: number[], status: string) => {
    state.write(ids, status);
    state.saved = { status };
    return { success: true };
  },
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('requires an explicit manga status after inline sign-in and restores it only for the reader', async () => {
  const track = vi.fn();
  vi.stubGlobal('appHealth', { track });
  const detail = () => (
    <QueryProvider>
      <MangaDetailView malId={17} />
    </QueryProvider>
  );
  const view = render(detail());
  const prompt = await screen.findByRole('group', { name: 'Save to watchlist' });
  expect(within(prompt).getByRole('button', { name: 'Continue with Google' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Add to watchlist' })).toBeNull();

  state.user = { id: 'reader' };
  view.rerender(detail());
  fireEvent.click(await screen.findByRole('button', { name: 'Add to watchlist' }));
  expect(state.write).not.toHaveBeenCalled();
  expect(track).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  await vi.waitFor(() => expect(state.write).toHaveBeenCalledWith([17], 'Done'));
  await vi.waitFor(() => expect(track.mock.calls).toEqual([['manga.status_saved']]));
  const link = { name: 'View manga watchlist' };
  expect(await screen.findByRole('link', link)).toHaveAttribute('href', '/manga/watchlist');
  view.unmount();

  const restored = render(detail());
  const edit = await screen.findByRole('button', { name: 'Edit watchlist status: Done' });
  expect(edit).toBeEnabled();
  expect(screen.getByRole('link', link)).toBeVisible();
  state.user = null;
  restored.rerender(detail());
  await screen.findByRole('group', { name: 'Save to watchlist' });
  expect(edit).not.toBeInTheDocument();
  expect(screen.queryByRole('link', link)).toBeNull();
  expect(state.write).toHaveBeenCalledOnce();
  expect(track).toHaveBeenCalledOnce();
});
