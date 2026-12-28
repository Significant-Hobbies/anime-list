// @vitest-environment-options {"url":"https://anime.significanthobbies.com/anime/1"}
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type React from 'react';
import { useResourceQuery } from '@/lib/use-resource-query';
import { QueryProvider } from '@/lib/query-provider';
import AnimeDetailView from '../AnimeDetailView';

const mockStringifySearch = (search: Record<string, unknown>) =>
  `?${Object.entries(search)
    .map(([key, value]) => {
      const serialized = typeof value === 'object' ? JSON.stringify(value) : String(value);
      return `${encodeURIComponent(key)}=${encodeURIComponent(serialized)}`;
    })
    .join('&')}`;

const fixture = vi.hoisted(() => ({
  user: { id: 'tracker' } as { id: string } | null,
  status: null as string | null,
  note: null as string | null,
  failAdd: false,
  // Simulates a lost acknowledgement: the write lands server-side but the
  // client observes an error.
  persistOnError: false,
  failNote: false,
  relations: [] as { mal_id: number; title: string; url: string; relation: string }[],
  recommendations: [] as { mal_id: number; title: string; votes: number }[],
  add: vi.fn(),
  updateNote: vi.fn(),
  trackDiscoveryEvent: vi.fn(),
}));
vi.mock('@/components/GoogleSignInButton', () => ({
  default: () => <button type="button">Continue with Google</button>,
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: fixture.user }) }));
vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>();
  return {
    ...actual,
    Link: ({
      children,
      to,
      state,
      search,
      onClick,
    }: {
      children: React.ReactNode;
      to: string;
      state?: (previous: Record<string, unknown>) => Record<string, unknown>;
      search?: Record<string, unknown>;
      onClick?: React.MouseEventHandler<HTMLAnchorElement>;
    }) => (
      <a
        href={`${to}${search ? mockStringifySearch(search) : ''}`}
        data-return-to-search={state?.({})?.returnToSearch as string | undefined}
        onClick={(event) => {
          event.preventDefault();
          onClick?.(event);
        }}
      >
        {children}
      </a>
    ),
  };
});
vi.mock('@/lib/analytics', () => ({
  trackCoreAction: vi.fn(),
  trackActivated: vi.fn(),
  trackDiscoveryEvent: fixture.trackDiscoveryEvent,
}));
vi.mock('@/lib/api', () => ({
  getAnimeDetail: async () => ({
    anime: { mal_id: 1, title: 'Synthetic anime', genres: [], themes: [], demographics: [] },
    relations: fixture.relations,
    recommendations: fixture.recommendations,
    watchlistEntry:
      fixture.user && fixture.status ? { status: fixture.status, note: fixture.note } : null,
  }),
  getWatchlistTags: async () => ({ tags: [] }),
  addToWatchlist: async (ids: number[], status: string) => {
    fixture.add(ids, status);
    if (fixture.failAdd) {
      if (fixture.persistOnError) fixture.status = status;
      throw new Error('save failed');
    }
    fixture.status = status;
    return { success: true };
  },
  removeFromWatchlist: async () => {
    fixture.status = null;
    return { success: true };
  },
  updateAnimeNote: async (_malId: number, note: string) => {
    fixture.updateNote(note);
    if (fixture.failNote) throw new Error('note save failed');
    fixture.note = note;
    return { success: true, note };
  },
  addToSchedule: vi.fn(),
}));

beforeEach(() => {
  fixture.user = { id: 'tracker' };
  fixture.status = null;
  fixture.note = null;
  fixture.failAdd = false;
  fixture.persistOnError = false;
  fixture.failNote = false;
  fixture.relations = [];
  fixture.recommendations = [];
  fixture.add.mockClear();
  fixture.updateNote.mockClear();
  fixture.trackDiscoveryEvent.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const detail = (malId = 1) => (
  <QueryProvider>
    <AnimeDetailView key={`${fixture.user?.id ?? 'guest'}:${malId}`} malId={malId} isModal />
  </QueryProvider>
);
const detailPage = (returnToSearch: string) => (
  <QueryProvider>
    <AnimeDetailView malId={1} returnToSearch={returnToSearch} />
  </QueryProvider>
);

it('returns from detail to the originating filtered search', async () => {
  render(detailPage('/search?af=score%3E%3D8&airing=no&page=3'));

  const backLink = await screen.findByRole('link', { name: 'Back' });
  expect(backLink).toHaveAttribute('href', '/search?af=score%3E%3D8&airing=no&page=3');
  fireEvent.click(backLink);
  expect(fixture.trackDiscoveryEvent.mock.calls).toEqual([['discovery.back']]);
});

it('preserves the return path when opening a related anime', async () => {
  fixture.relations = [{ mal_id: 2, title: 'Related anime', url: '/anime/2', relation: 'Sequel' }];
  render(detailPage('/search?af=score%3E%3D8&airing=no&page=3'));

  const relatedLink = await screen.findByRole('link', { name: /Related anime/ });
  expect(relatedLink).toHaveAttribute(
    'data-return-to-search',
    '/search?af=score%3E%3D8&airing=no&page=3'
  );
  fireEvent.click(relatedLink);
  expect(fixture.trackDiscoveryEvent.mock.calls).toEqual([['discovery.choice_selected']]);
});

it('keeps recommended titles off the detail page', async () => {
  fixture.recommendations = [{ mal_id: 3, title: 'Recommended anime', votes: 10 }];
  render(detail());
  await screen.findByRole('button', { name: 'Add to watchlist' });
  expect(screen.queryByRole('link', { name: /Recommended anime/ })).toBeNull();
});

it('offers inline sign-in and waits for a status choice before saving the first title', async () => {
  fixture.user = null;
  const view = render(detail());
  const prompt = await screen.findByRole('group', { name: 'Save to watchlist' });
  expect(prompt).toContainElement(screen.getByRole('button', { name: 'Continue with Google' }));
  expect(screen.queryByRole('button', { name: 'Add to watchlist' })).toBeNull();
  fixture.user = { id: 'tracker' };
  view.rerender(detail());
  const add = await screen.findByRole('button', { name: 'Add to watchlist' });
  expect(screen.queryByRole('group', { name: 'Save to watchlist' })).toBeNull();
  fireEvent.click(add);
  expect(fixture.add).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Watching', exact: true }));
  await screen.findByRole('button', { name: 'Edit watchlist status: Watching' });
  expect(fixture.add).toHaveBeenCalledOnce();
  expect(fixture.add).toHaveBeenCalledWith([1], 'Watching');
});

it('tracks from detail, restores the saved status after remount, and explains guest access', async () => {
  const first = render(detail());
  fireEvent.click(await screen.findByRole('button', { name: 'Add to watchlist' }));
  fireEvent.click(screen.getByRole('button', { name: 'Watching', exact: true }));
  await waitFor(() => expect(fixture.add).toHaveBeenCalledWith([1], 'Watching'));
  first.unmount();
  const restored = render(detail());
  await screen.findByRole('button', { name: 'Edit watchlist status: Watching' });
  expect(screen.queryByRole('link', { name: 'View anime watchlist' })).toBeNull();
  fixture.user = null;
  restored.rerender(detail());
  const guestAction = await screen.findByRole('button', { name: 'Continue with Google' });
  expect(guestAction).toBeEnabled();
  expect(screen.queryByText('IN LIST: Watching')).not.toBeInTheDocument();
  fireEvent.click(guestAction);
  expect(fixture.add).toHaveBeenCalledTimes(1);
});

it('tells the truth after a failed save and persists the retry', async () => {
  fixture.status = 'Done';
  fixture.failAdd = true;
  const view = render(detail());

  fireEvent.click(await screen.findByRole('button', { name: 'Edit watchlist status: Done' }));
  fireEvent.click(screen.getByRole('button', { name: 'Watching', exact: true }));

  // The failed write surfaces an error and the display falls back to the
  // durable status instead of sticking on the optimistic pick.
  await screen.findByText(/couldn't confirm/);
  await screen.findByRole('button', { name: 'Edit watchlist status: Done' });

  // Signing out after the failure drops to the guest state with no stale
  // status or error left mounted.
  fixture.user = null;
  view.rerender(detail());
  await screen.findByRole('group', { name: 'Save to watchlist' });
  expect(screen.queryByText(/couldn't confirm/)).not.toBeInTheDocument();
  cleanup();

  // A retry on a healthy session persists the intended status.
  fixture.user = { id: 'tracker' };
  fixture.failAdd = false;
  render(detail());
  fireEvent.click(await screen.findByRole('button', { name: 'Edit watchlist status: Done' }));
  fireEvent.click(screen.getByRole('button', { name: 'Watching', exact: true }));
  await screen.findByRole('button', { name: 'Edit watchlist status: Watching' });
  expect(fixture.add).toHaveBeenLastCalledWith([1], 'Watching');
  expect(screen.queryByText(/couldn't confirm/)).not.toBeInTheDocument();
});

it('shows the durable record when a save acknowledgement is lost', async () => {
  fixture.failAdd = true;
  fixture.persistOnError = true; // write lands, response never arrives
  const readList = vi.fn(async () => fixture.status ?? 'Empty');
  function List() {
    const { data } = useResourceQuery({ queryKey: ['watchlist', 'enriched'], queryFn: readList });
    return <p>List status {data}</p>;
  }
  const list = (
    <QueryProvider>
      <List />
    </QueryProvider>
  );
  const view = render(list);
  await screen.findByText('List status Empty');
  view.rerender(detailPage('/search'));
  expect(screen.queryByRole('link', { name: 'View anime watchlist' })).toBeNull();

  fireEvent.click(await screen.findByRole('button', { name: 'Add to watchlist' }));
  fireEvent.click(screen.getByRole('button', { name: 'Watching', exact: true }));

  // The failed mutation re-reads the detail, so the displayed status is the
  // value the server actually holds — not a stale optimistic or reverted one.
  await screen.findByText(/couldn't confirm/);
  await screen.findByRole('button', { name: 'Edit watchlist status: Watching' });
  expect(await screen.findByRole('link', { name: 'View anime watchlist' })).toHaveAttribute(
    'href',
    '/watchlist'
  );
  expect(readList).toHaveBeenCalledOnce();
  view.rerender(list);
  await screen.findByText('List status Watching');
  expect(readList).toHaveBeenCalledTimes(2);
  expect(fixture.add).toHaveBeenCalledOnce();
});

it.each(['unsaved draft', ''])(
  'keeps an unsaved note draft %j when a later detail read arrives',
  async (draft) => {
    fixture.status = 'Watching';
    fixture.note = 'saved note';
    render(detail());

    const editor = await screen.findByPlaceholderText('Document your thoughts...');
    await waitFor(() => expect(editor).toHaveValue('saved note'));
    fireEvent.change(editor, { target: { value: draft } });

    // A different device saved meanwhile; the next status change re-reads the
    // detail and must not clobber the in-progress draft.
    fixture.note = 'changed elsewhere';
    fireEvent.click(screen.getByRole('button', { name: 'Edit watchlist status: Watching' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done', exact: true }));
    await screen.findByRole('button', { name: 'Edit watchlist status: Done' });

    expect(editor).toHaveValue(draft);
  }
);

it('reports a failed note save, keeps the draft, and persists on retry', async () => {
  fixture.status = 'Watching';
  fixture.note = null;
  render(detail());

  const editor = await screen.findByPlaceholderText('Document your thoughts...');
  fireEvent.change(editor, { target: { value: 'first attempt' } });

  fixture.failNote = true;
  fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
  await screen.findByText(/Couldn't save the note/);
  expect(editor).toHaveValue('first attempt');

  fixture.failNote = false;
  fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
  await waitFor(() => expect(screen.queryByText(/Couldn't save the note/)).not.toBeInTheDocument());
  expect(fixture.updateNote).toHaveBeenLastCalledWith('first attempt');
  expect(fixture.note).toBe('first attempt');
});

it('clears an existing note and keeps it empty after saving and remounting', async () => {
  fixture.status = 'Done';
  fixture.note = 'Temporary release qualification 2026-09-20.';
  const view = render(detail());
  const editor = await screen.findByPlaceholderText('Document your thoughts...');
  await waitFor(() => expect(editor).toHaveValue(fixture.note));

  fireEvent.change(editor, { target: { value: '' } });
  expect(editor).toHaveValue('');
  const save = screen.getByRole('button', { name: 'Save note' });
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await waitFor(() => expect(fixture.updateNote).toHaveBeenCalledWith(''));
  await waitFor(() => expect(save).toBeDisabled());
  expect(fixture.note).toBe('');
  expect(editor).toHaveValue('');

  view.unmount();
  render(detail());
  expect(await screen.findByPlaceholderText('Document your thoughts...')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Edit watchlist status: Done' })).toBeEnabled();
});

it('resets a note draft when the detail identity changes, but keeps it for a refetch', async () => {
  fixture.status = 'Watching';
  fixture.note = 'saved note';
  const view = render(detail());
  const editor = await screen.findByPlaceholderText('Document your thoughts...');
  await waitFor(() => expect(editor).toHaveValue('saved note'));

  fireEvent.change(editor, { target: { value: 'unsaved draft' } });
  fixture.note = 'other anime note';
  view.rerender(detail(2));
  const otherEditor = await screen.findByPlaceholderText('Document your thoughts...');
  await waitFor(() => expect(otherEditor).toHaveValue('other anime note'));

  fireEvent.change(otherEditor, { target: { value: 'same anime draft' } });
  fixture.note = 'server changed note';
  view.rerender(detail(2));
  await waitFor(() => expect(otherEditor).toHaveValue('same anime draft'));
});

it('clears an in-progress draft when the account identity changes', async () => {
  fixture.status = 'Watching';
  fixture.note = 'account A note';
  const view = render(detail());
  const editor = await screen.findByPlaceholderText('Document your thoughts...');
  await waitFor(() => expect(editor).toHaveValue('account A note'));
  fireEvent.change(editor, { target: { value: 'private account A draft' } });

  fixture.user = null;
  view.rerender(detail());
  await waitFor(() => {
    expect(screen.queryByDisplayValue('private account A draft')).not.toBeInTheDocument();
    expect(screen.queryByText('private account A draft')).not.toBeInTheDocument();
  });
});

it('does not count removing a title by selecting its active status', async () => {
  const track = vi.fn();
  vi.stubGlobal('appHealth', { track });
  fixture.status = 'Done';
  render(detailPage('/search'));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit watchlist status: Done' }));
  fireEvent.click(screen.getByRole('button', { name: /Done.*Remove/ }));
  await waitFor(() => expect(fixture.status).toBeNull());
  await screen.findByRole('button', { name: 'Add to watchlist' });
  expect(fixture.add).not.toHaveBeenCalled();
  expect(track).not.toHaveBeenCalled();
});

it('uses the one title-page save slot for a confirmed completion, never a failed attempt', async () => {
  const track = vi.fn();
  vi.stubGlobal('appHealth', { track });
  fixture.status = 'Watching';
  fixture.failAdd = true;
  const first = render(detailPage('/search'));
  const change = async (from: string, to: string) => {
    fireEvent.click(await screen.findByRole('button', { name: 'Edit watchlist status: ' + from }));
    fireEvent.click(screen.getByRole('button', { name: to, exact: true }));
  };
  await change('Watching', 'Done');
  await screen.findByText(/couldn't confirm/);
  expect(track).not.toHaveBeenCalled();
  fixture.failAdd = false;
  await change('Watching', 'Done');
  await waitFor(() => expect(track.mock.calls).toEqual([['anime.completed']]));
  first.unmount();
  render(detailPage('/search'));
  await change('Done', 'Watching');
  await waitFor(() => expect(fixture.status).toBe('Watching'));
  expect(fixture.add).toHaveBeenCalledTimes(3);
  expect(track).toHaveBeenCalledOnce();
});
