import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { withNuqsTestingAdapter } from 'nuqs/adapters/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  activeSearch: vi.fn(),
  trackCoreAction: vi.fn(),
  trackDiscoveryEvent: vi.fn(),
  user: { id: 'measurement-test' },
}));

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: fixture.user }) }));
vi.mock('@/lib/analytics', () => ({
  trackCoreAction: fixture.trackCoreAction,
  trackDiscoveryEvent: fixture.trackDiscoveryEvent,
}));
vi.mock('@/lib/use-resource-query', () => ({
  useResourceQueryCache: () => ({ hasFreshData: () => false, seed: vi.fn() }),
  useResourceQuery: ({ queryKey, initialData }: { queryKey: string[]; initialData?: unknown }) => {
    if (queryKey[0] === 'watchlist' && queryKey[1] === 'tags') {
      return { data: { tags: [{ id: 'tag-1', tag: 'Done', count: 1, color: '#34d399' }] } };
    }
    if (queryKey.includes('search')) {
      fixture.activeSearch(JSON.parse(queryKey.at(-1)!));
      return { data: { totalFiltered: 0, filteredList: [] }, isFetching: false };
    }
    if (queryKey[0] === 'catalogCounts') return { data: { anime: 1 } };
    return { data: initialData, isFetching: false };
  },
}));

import FilterBuilder from '../FilterBuilder';

beforeEach(() => fixture.trackDiscoveryEvent.mockClear());
afterEach(cleanup);

it('tracks list mode and tag changes with fixed event names only', () => {
  render(<FilterBuilder />, {
    wrapper: withNuqsTestingAdapter({ searchParams: '?wt=Done&wm=hide' }),
  });

  fireEvent.click(screen.getByRole('button', { name: /More filters/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Show only selected tags' }));
  fireEvent.click(screen.getByRole('button', { name: 'Done', pressed: true }));

  expect(fixture.trackDiscoveryEvent.mock.calls).toEqual([
    ['discovery.list_filter_changed'],
    ['discovery.list_filter_changed'],
  ]);
});

it('commits one complete title after the typing delay and resets pagination', async () => {
  vi.useFakeTimers();
  try {
    render(<FilterBuilder />, {
      wrapper: withNuqsTestingAdapter({ searchParams: '?page=2' }),
    });
    const input = screen.getByPlaceholderText('Search anime titles…');
    fixture.activeSearch.mockClear();
    fireEvent.change(input, { target: { value: 'Van' } });
    await act(() => vi.advanceTimersByTimeAsync(200));
    fireEvent.change(input, { target: { value: 'Vanitas' } });
    await act(() => vi.advanceTimersByTimeAsync(299));
    expect(fixture.activeSearch.mock.calls.flatMap(([q]) => q.filters)).not.toContainEqual(
      expect.objectContaining({ field: 'title' })
    );
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(fixture.activeSearch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: expect.arrayContaining([{ field: 'title', action: 'CONTAINS', value: 'Vanitas' }]),
        opts: expect.objectContaining({ offset: 0, sortBy: 'recommended' }),
      })
    );
  } finally {
    vi.useRealTimers();
  }
});

it('commits a pending title immediately and only once on Enter outside composition', async () => {
  vi.useFakeTimers();
  try {
    render(<FilterBuilder />, { wrapper: withNuqsTestingAdapter({ searchParams: '?page=2' }) });
    const input = screen.getByPlaceholderText('Search anime titles…');
    fixture.trackCoreAction.mockClear();
    fireEvent.change(input, { target: { value: 'Vanitas' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(fixture.trackCoreAction).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fixture.activeSearch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: expect.arrayContaining([{ field: 'title', action: 'CONTAINS', value: 'Vanitas' }]),
        opts: expect.objectContaining({ offset: 0 }),
      })
    );
    fireEvent.keyDown(input, { key: 'Enter' });
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(fixture.trackCoreAction).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
