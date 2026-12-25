import { expect, test, type Page } from '@playwright/test';

async function serveSearch(page: Page, tags: string[] = []) {
  const searches: {
    sortBy: string;
    offset: number;
    filters: unknown[];
    defaultPopularity?: boolean;
    hideWatched: string[];
    includeWatched: string[];
  }[] = [];
  let added = false;
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/watched/add') {
      added = true;
      return route.fulfill({ json: { success: true } });
    }
    if (path === '/api/search') {
      const request = route.request().postDataJSON();
      searches.push(request);
      const id = request.offset + (added && request.hideWatched.includes('Done') ? 2 : 1);
      return route.fulfill({
        json: {
          totalFiltered: 3,
          filteredList: [
            {
              id,
              name: `Result ${id} (${request.sortBy})`,
              genres: ['Drama'],
              score: 8,
              year: 2024,
              members: 120000,
              ...(request.sortBy === 'recommended'
                ? { recommendationMatches: ['Drama', 'Strategy'] }
                : {}),
            },
          ],
        },
      });
    }
    if (path === '/api/catalog/counts') return route.fulfill({ json: { anime: 100, manga: 100 } });
    if (path === '/api/watchlist/tags')
      return route.fulfill({
        json: { tags: tags.map((tag) => ({ id: tag, tag, count: 1, color: '#34d399' })) },
      });
    if (path === '/api/watchlist') return route.fulfill({ json: { anime: {} } });
    return route.fulfill({ json: {} });
  });
  return searches;
}

test('search defaults apply across signed-in sorts and Clear all survives reload', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'mal_profile',
      JSON.stringify({ id: 'reader', name: 'Reader', email: 'reader@example.com' })
    )
  );
  const searches = await serveSearch(page, ['Done', 'Deferred', 'Dropped', 'Watching']);
  await page.goto('/search');
  const score = { field: 'score', action: 'GREATER_THAN_OR_EQUALS', value: 7 };
  const year = { field: 'year', action: 'GREATER_THAN_OR_EQUALS', value: 2020 };
  const hideWatched = ['Done', 'Deferred', 'Dropped'];
  await expect
    .poll(() => searches.at(-1))
    .toMatchObject({
      sortBy: 'recommended',
      filters: expect.arrayContaining([score, year]),
      defaultPopularity: true,
      hideWatched,
    });
  await expect(page.getByRole('button', { name: 'Remove Score ≥ 7' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove Year ≥ 2020' })).toBeVisible();
  for (const value of ['100000', '7', '2020']) {
    await expect(page.locator(`input[type="number"][value="${value}"]`)).toBeVisible();
  }
  await page.getByRole('button', { name: /More filters/i }).click();
  await expect(page.getByText('Watchlist status', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await page.getByRole('button', { name: 'Remove Hide Done' }).click();
  await expect
    .poll(() => searches.at(-1))
    .toMatchObject({
      sortBy: 'recommended',
      hideWatched: ['Deferred', 'Dropped'],
    });
  await expect(page.getByRole('combobox', { name: 'Sort', exact: true })).toHaveText(
    'Recommended for you'
  );
  await page.reload();
  await expect(page.getByRole('button', { name: 'Done', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false'
  );

  await page.getByRole('combobox', { name: 'Sort', exact: true }).click();
  await page.getByRole('option', { name: 'Score', exact: true }).click();
  await expect
    .poll(() => searches.at(-1))
    .toMatchObject({
      sortBy: 'score',
      hideWatched: ['Deferred', 'Dropped'],
    });

  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
  await expect.poll(() => searches.at(-1)).toMatchObject({ filters: [], hideWatched: [] });
  const beforeReload = searches.length;
  await page.reload();
  await expect.poll(() => searches.length).toBeGreaterThan(beforeReload);
  expect(searches.at(-1)).toMatchObject({ filters: [], hideWatched: [] });

  await page.goto('/search?sort=recommended&wm=show&wt=Watching');
  await expect(page.getByRole('combobox', { name: 'Sort', exact: true })).toHaveText(
    'Recommended for you'
  );
  await expect
    .poll(() => searches.at(-1))
    .toMatchObject({
      sortBy: 'recommended',
      hideWatched: [],
      includeWatched: ['Watching'],
    });
});

test('an explicit older season supersedes the default minimum year', async ({ page }) => {
  const searches = await serveSearch(page);
  await page.goto('/search?season=spring-2019');
  await expect
    .poll(() => searches.at(-1))
    .toMatchObject({
      filters: [
        { field: 'season', action: 'EQUALS', value: 'spring' },
        { field: 'year', action: 'EQUALS', value: 2019 },
        { field: 'score', action: 'GREATER_THAN_OR_EQUALS', value: 7 },
      ],
      defaultPopularity: true,
      hideWatched: [],
    });
});

test('serves Done and Delaying toggles from the first search response', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'mal_profile',
      JSON.stringify({ id: 'reader', name: 'Reader', email: 'reader@example.com' })
    )
  );
  await serveSearch(page, ['Done', 'Delaying', 'Dropped']);
  let searches = 0;
  const result = (id: number, name: string) => ({
    totalFiltered: 1,
    filteredList: [{ id, name, genres: ['Drama'], score: 8, year: 2024 }],
  });
  await page.route('**/api/search', (route) => {
    searches++;
    const request = route.request().postDataJSON();
    if (searches !== 1 || !request.warmWatchTags) return route.fulfill({ status: 500 });
    expect(request.warmWatchTags).toEqual(['Done', 'Delaying']);
    return route.fulfill({
      json: {
        ...result(11, 'Default result'),
        watchStatusPages: [
          { hideWatched: ['Delaying', 'Dropped'], ...result(12, 'Done result') },
          { hideWatched: ['Done', 'Dropped'], ...result(13, 'Delaying result') },
          { hideWatched: ['Dropped'], ...result(14, 'Done and Delaying result') },
        ],
      },
    });
  });

  await page.goto('/search');
  await expect(page.getByRole('heading', { name: 'Default result' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove Hide Done' }).click();
  await expect(page.getByRole('heading', { name: 'Done result', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Remove Hide Delaying' }).click();
  await expect(page.getByRole('heading', { name: 'Done and Delaying result' })).toBeVisible();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Delaying result', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Delaying', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Default result' })).toBeVisible();
  expect(searches).toBe(1);
});

test('removing Done replaces a pending search and renders the new results', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'mal_profile',
      JSON.stringify({ id: 'reader', name: 'Reader', email: 'reader@example.com' })
    )
  );
  await serveSearch(page, ['Done', 'Delaying', 'Dropped']);
  const heldPage = Promise.withResolvers<void>();
  await page.route('**/api/search', async (route) => {
    const body = route.request().postDataJSON();
    if (body.hideWatched.includes('Done')) {
      if (body.offset === 0) return route.fallback();
      await heldPage.promise;
      // The client drops this request once the filter changes.
      return route.abort().catch(() => {});
    }
    return route.fulfill({
      json: {
        totalFiltered: 1,
        filteredList: [
          { id: 42, name: 'Completed title', genres: ['Drama'], score: 8, year: 2024 },
        ],
      },
    });
  });
  try {
    await page.goto('/search?pagesize=1');
    await expect(page.getByRole('heading', { name: 'Result 1 (recommended)' })).toBeVisible();
    await page.getByText('Search API activity', { exact: false }).click();
    const activity = page.locator('details').filter({ hasText: 'Search API activity' });
    await page.getByRole('button', { name: 'Next →' }).click();
    await expect(activity.getByText('Pending', { exact: true })).toBeVisible();
    const replacement = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/search') &&
        !response.request().postDataJSON().hideWatched.includes('Done')
    );
    await page.getByRole('button', { name: 'Remove Hide Done' }).click();
    const response = await replacement;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({
      sortBy: 'recommended',
      hideWatched: ['Delaying', 'Dropped'],
      offset: 0,
    });
    await expect(page.getByRole('heading', { name: 'Completed title' })).toBeVisible();
    await expect(activity.getByRole('listitem').first()).toContainText(/Completed · \d+ ms/);
    await expect(activity.getByText(/Canceled · \d+ ms/)).toBeVisible();
    await expect(activity.getByText('Pending', { exact: true })).toHaveCount(0);
  } finally {
    heldPage.resolve();
  }
});

test('a manually selected member minimum stays strict and can be removed', async ({ page }) => {
  const searches = await serveSearch(page);
  await page.goto('/search');
  const popularity = page.getByRole('combobox', { name: 'Popularity', exact: true });
  await expect(popularity).toHaveText('100k+ or newly airing');
  await popularity.click();
  await page.getByRole('option', { name: '100k+ members', exact: true }).click();
  await expect
    .poll(() => searches.at(-1))
    .toMatchObject({
      defaultPopularity: false,
      filters: expect.arrayContaining([
        { field: 'members', action: 'GREATER_THAN_OR_EQUALS', value: 100000 },
      ]),
    });
  await expect(page).toHaveURL(/min=100000/);
  await page.getByRole('button', { name: 'Remove 100k+ members', exact: true }).click();
  await expect(page).toHaveURL(/min=0/);
  await expect
    .poll(() => searches.at(-1)?.filters)
    .not.toContainEqual({
      field: 'members',
      action: 'GREATER_THAN_OR_EQUALS',
      value: 100000,
    });
});

test('keeps full season and popularity labels visible on narrow screens', async ({ page }) => {
  await serveSearch(page);
  await page.goto('/search?season=summer-2019');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const width of [320, 375, 420, 480, 640, 768]) {
    await page.setViewportSize({ width, height: 900 });
    const season = page.getByRole('combobox', { name: 'Season', exact: true });
    const popularity = page.getByRole('combobox', { name: 'Popularity', exact: true });
    await expect(season).toHaveText('Summer 2019');
    await expect(popularity).toHaveText('100k+ or newly airing');
    for (const trigger of [season, popularity]) {
      const value = trigger.locator('[data-slot="select-value"]');
      const { scrollWidth, clientWidth } = await value.evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      }));
      expect(
        scrollWidth,
        `Expected ${await trigger.innerText()} to fit at ${width}px`
      ).toBeLessThanOrEqual(clientWidth);
    }
  }
});

test('editing the member floor retains focus and a popularity preset replaces it', async ({
  page,
}) => {
  const searches = await serveSearch(page);
  await page.goto('/search');
  const memberValue = page.getByRole('spinbutton').first();
  await expect(memberValue).toHaveValue('100000');
  await memberValue.fill('4');
  await expect(memberValue).toBeFocused();
  await memberValue.pressSequentially('0000');
  await expect(memberValue).toHaveValue('40000');
  await expect
    .poll(() => searches.at(-1))
    .toMatchObject({
      defaultPopularity: false,
      filters: [
        { field: 'members', action: 'GREATER_THAN_OR_EQUALS', value: 40000 },
        { field: 'score', action: 'GREATER_THAN_OR_EQUALS', value: 7 },
        { field: 'year', action: 'GREATER_THAN_OR_EQUALS', value: 2020 },
      ],
    });
  const popularity = page.getByRole('combobox', { name: 'Popularity', exact: true });
  await expect(popularity).toHaveText('Custom members filter');
  await popularity.click();
  await page.getByRole('option', { name: '50k+ members' }).click();
  await expect
    .poll(() =>
      searches.at(-1)?.filters.filter((filter) => (filter as { field: string }).field === 'members')
    )
    .toEqual([{ field: 'members', action: 'GREATER_THAN_OR_EQUALS', value: 50000 }]);
  await memberValue.fill('');
  await expect(memberValue).toBeFocused();
  await memberValue.pressSequentially('25000');
  await expect(memberValue).toHaveValue('25000');
  await expect(popularity).toHaveText('Custom members filter');
  await expect
    .poll(() => searches.at(-1))
    .toMatchObject({
      defaultPopularity: false,
      filters: [
        { field: 'members', action: 'GREATER_THAN_OR_EQUALS', value: 25000 },
        { field: 'score', action: 'GREATER_THAN_OR_EQUALS', value: 7 },
        { field: 'year', action: 'GREATER_THAN_OR_EQUALS', value: 2020 },
      ],
    });
  await expect(memberValue).toBeFocused();
  await popularity.click();
  await page.getByRole('option', { name: '100k+ or newly airing' }).click();
  await expect(popularity).toHaveText('100k+ or newly airing');
  await expect(page).not.toHaveURL(/[?&]min=/);
  const beforeReload = searches.length;
  await page.reload();
  await expect.poll(() => searches.length).toBeGreaterThan(beforeReload);
  await expect
    .poll(() => searches.at(-1))
    .toMatchObject({
      defaultPopularity: true,
      filters: [
        { field: 'score', action: 'GREATER_THAN_OR_EQUALS', value: 7 },
        { field: 'year', action: 'GREATER_THAN_OR_EQUALS', value: 2020 },
      ],
    });
});

test('signed-in anime search combines recommendation order with filters and pagination', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'mal_profile',
      JSON.stringify({ id: 'reader', name: 'Reader', email: 'reader@example.com' })
    )
  );
  const searches = await serveSearch(page);
  await page.goto('/search?pagesize=1');
  const sort = page.getByRole('combobox', { name: 'Sort', exact: true });
  await expect(sort).toHaveText('Recommended for you');
  await expect(page.getByRole('heading', { name: 'Result 1 (recommended)' })).toBeVisible();
  await expect(page.getByText('Matches your taste: Drama, Strategy')).toBeVisible();
  await expect(page.getByText(/Links to completed anime raise/i)).toBeVisible();
  await page.getByRole('button', { name: 'Drama', exact: true }).click();
  await expect
    .poll(() => searches.at(-1)?.filters)
    .toContainEqual({ field: 'genres', action: 'INCLUDES_ALL', value: ['Drama'] });
  await page.getByRole('button', { name: 'Next →' }).click();
  await expect(page.getByRole('heading', { name: 'Result 2 (recommended)' })).toBeVisible();
  expect(searches.at(-1)).toMatchObject({
    sortBy: 'recommended',
    offset: 1,
    filters: expect.arrayContaining([
      { field: 'genres', action: 'INCLUDES_ALL', value: ['Drama'] },
    ]),
  });
  await sort.click();
  await page.getByRole('option', { name: 'Score', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Result 1 (score)' })).toBeVisible();
  await expect(page.getByText('Matches your taste: Drama, Strategy')).toHaveCount(0);
  await page.reload();
  await expect(sort).toHaveText('Score');
  await sort.click();
  await page.getByRole('option', { name: 'Recommended for you' }).click();
  await expect(page.getByRole('heading', { name: 'Result 1 (recommended)' })).toBeVisible();
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(sort).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await page.screenshot({ path: test.info().outputPath(`search-${width}.png`) });
  }
  await page.getByRole('button', { name: 'Add to watchlist' }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Result 2 (recommended)' })).toBeVisible();
});

test('a guest opening a personalized search URL gets public score order', async ({ page }) => {
  const searches = await serveSearch(page);
  await page.goto('/search?sort=recommended');
  const sort = page.getByRole('combobox', { name: 'Sort', exact: true });
  await expect(page.getByRole('heading', { name: 'Result 1 (score)' })).toBeVisible();
  await expect(sort).toHaveText('Score');
  await sort.click();
  await expect(page.getByRole('option', { name: 'Recommended for you' })).toHaveCount(0);
  expect(searches.every((request) => request.sortBy === 'score')).toBe(true);
});

test('series results show the first unfinished installment and earlier statuses', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      'mal_profile',
      JSON.stringify({ id: 'reader', name: 'Reader', email: 'reader@example.com' })
    )
  );
  await serveSearch(page, ['Done', 'Delaying', 'Dropped']);
  const first = { id: 32182, title: 'Mob Psycho 100', inCatalog: true, watchStatus: 'Done' };
  const second = {
    id: 37510,
    title: 'Mob Psycho 100 II',
    inCatalog: true,
    watchStatus: 'Watching',
  };
  await page.route('**/api/search', (route) =>
    route.fulfill({
      json: {
        totalFiltered: 1,
        filteredList: [
          {
            id: 50172,
            name: 'Mob Psycho 100 III',
            genres: ['Action'],
            score: 8.8,
            year: 2022,
            members: 650000,
            link: 'https://myanimelist.net/anime/50172',
            series: { earlier: [first, second], matching: [], watchFirst: second },
          },
        ],
      },
    })
  );
  await page.goto('/search');
  await expect(page.getByRole('heading', { name: 'Mob Psycho 100 III' })).toBeVisible();
  const guidance = page.getByText('Watch first', { exact: false });
  await expect(guidance.getByRole('link')).toHaveAttribute('href', '/anime/37510');
  await page.getByText('Series installments', { exact: true }).click();
  for (const [title, status] of [
    [first.title, first.watchStatus],
    [second.title, second.watchStatus],
  ]) {
    const installment = page.getByRole('listitem').filter({
      has: page.getByRole('link', { name: title, exact: true }),
    });
    await expect(installment.getByText(`· ${status}`, { exact: true })).toBeVisible();
  }
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    await expect(guidance).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: test.info().outputPath(`series-${width}.png`), fullPage: true });
  }
});

test('search activity shows a pending request, its HTTP failure and a successful retry', async ({
  page,
}) => {
  await serveSearch(page);
  const pending = Promise.withResolvers<void>();
  await page.route(
    '**/api/search',
    async (route) => {
      await pending.promise;
      await route.fulfill({ status: 429, json: {} });
    },
    { times: 1 }
  );
  try {
    await page.goto('/search');
    await page.getByText('Search API activity', { exact: false }).click();
    const activity = page.locator('details').filter({ hasText: 'Search API activity' });
    await expect(activity.getByText('POST /api/search')).toBeVisible();
    await expect(activity.getByText('Pending', { exact: true })).toBeVisible();
    pending.resolve();
    await expect(activity.getByText(/HTTP 429 · \d+ ms/)).toBeVisible();
    await page.getByRole('button', { name: /try again|retry/i }).click();
    await expect(activity.getByText(/Completed · \d+ ms/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Result 1 (score)' })).toBeVisible();
  } finally {
    pending.resolve();
  }
});

test('shared rank sort survives filtering and changing numeric sorts', async ({ page }) => {
  const searches = await serveSearch(page);
  await page.goto('/search?sort=rank');
  const sort = page.getByRole('combobox', { name: 'Sort', exact: true });
  await expect(sort).toHaveText('Rank number (high to low)');
  await expect(page.getByRole('heading', { name: 'Result 1 (rank)' })).toBeVisible();
  await page.getByRole('button', { name: 'Drama', exact: true }).click();
  await expect
    .poll(() => searches.at(-1))
    .toMatchObject({
      sortBy: 'rank',
      filters: expect.arrayContaining([
        { field: 'genres', action: 'INCLUDES_ALL', value: ['Drama'] },
      ]),
    });
  await sort.click();
  await page.getByRole('option', { name: 'Episodes', exact: true }).click();
  await expect(page).toHaveURL(/sort=episodes/);
  await expect(page.getByRole('heading', { name: 'Result 1 (episodes)' })).toBeVisible();
});

test('title searches skip only the implicit year cutoff and restore it when cleared', async ({
  page,
}) => {
  const searches = await serveSearch(page);
  const title = { field: 'title', action: 'CONTAINS', value: 'Cowboy Bebop' };
  const score = { field: 'score', action: 'GREATER_THAN_OR_EQUALS', value: 7 };
  const year = { field: 'year', action: 'GREATER_THAN_OR_EQUALS', value: 2020 };
  const input = page.getByPlaceholder('Search anime titles…');
  const yearChip = page.getByRole('button', { name: 'Remove Year ≥ 2020' });

  await page.goto('/search');
  await expect(yearChip).toBeVisible();
  await input.fill('Cowboy Bebop');
  await expect.poll(() => searches.at(-1)?.filters).toEqual([title, score]);
  await expect(yearChip).toHaveCount(0);
  await page.reload();
  await expect(input).toHaveValue('Cowboy Bebop');
  await expect(yearChip).toHaveCount(0);
  await input.clear();
  await expect(yearChip).toBeVisible();
  await expect.poll(() => searches.at(-1)?.filters).toEqual([score, year]);

  const af = encodeURIComponent(JSON.stringify({ f: [year] }));
  await page.goto(`/search?af=${af}`);
  await input.fill('Cowboy Bebop');
  await expect.poll(() => searches.at(-1)?.filters).toEqual([title, year]);
  await expect(yearChip).toBeVisible();
});

for (const selection of ['', '&wt=Done']) {
  test(`a title waits for delayed watchlist aliases and sends one request (${selection || 'defaults'})`, async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem('mal_profile', JSON.stringify({ id: 'reader', name: 'Reader' }))
    );
    const searches = await serveSearch(page, ['Done', 'Deferred', 'Dropped']);
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/watchlist/tags', async (route) => {
      await ready;
      await route.fallback();
    });
    await page.goto('/search?page=2' + selection);
    const titleRequests = () =>
      searches.filter((q) => q.filters.some((f) => (f as { field: string }).field === 'title'));
    const input = page.getByPlaceholder('Search anime titles…');
    await input.pressSequentially('Vanitas', { delay: 20 });
    await expect(page).toHaveURL(/q=Vanitas/);
    await page.waitForTimeout(100);
    release();
    await expect.poll(titleRequests).toHaveLength(1);
    await page.waitForTimeout(350);
    expect(titleRequests()).toEqual([
      expect.objectContaining({
        offset: 0,
        filters: expect.arrayContaining([{ field: 'title', action: 'CONTAINS', value: 'Vanitas' }]),
        hideWatched: selection ? ['Done'] : ['Done', 'Deferred', 'Dropped'],
        warmWatchTags: ['Done', 'Deferred'],
      }),
    ]);
  });
}

test('signed-in default search starts before the app bundle and is adopted exactly once', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('mal_profile', JSON.stringify({ id: 'reader', name: 'Reader' }))
  );
  const searches = await serveSearch(page, ['Done', 'Delaying', 'Dropped']);
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/assets/index-*.js', async (route) => {
    await ready;
    await route.continue();
  });
  try {
    await page.goto('/search', { waitUntil: 'commit' });
    await expect.poll(() => searches.length).toBe(1);
    await expect(page.getByPlaceholder('Search anime titles…')).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.getByRole('heading', { name: 'Result 1 (recommended)' })).toBeVisible();
  expect(searches).toHaveLength(1);
});
