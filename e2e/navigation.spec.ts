import { expect, test } from '@playwright/test';

test('More links receive pointer input and open the selected page', async ({ page, hasTouch }) => {
  await page.goto('/');
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  const more = navigation.getByText('More', { exact: true });
  await more.click();

  const stats = navigation.getByRole('link', { name: 'Stats', exact: true });
  if (hasTouch) {
    await stats.tap();
  } else {
    await stats.click();
  }
  await expect(page).toHaveURL(/\/stats$/);
  await expect(stats).toBeHidden();

  await more.click();
  await page.locator('main').click({ position: { x: 8, y: 8 } });
  await expect(stats).toBeHidden();
});

test('an open account menu leaves the second navigation row clickable', async ({
  page,
  hasTouch,
}) => {
  if (!hasTouch) await page.setViewportSize({ width: 768, height: 1024 });
  await page.addInitScript(() => {
    localStorage.setItem(
      'mal_profile',
      JSON.stringify({ id: 'fixture', name: 'Test User', email: 'fixture@example.invalid' })
    );
  });
  await page.goto('/');
  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await navigation.locator('summary').filter({ hasText: 'Test' }).click();
  const signOut = navigation.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeVisible();

  await navigation.getByText('More', { exact: true }).click({ timeout: 3000 });
  await expect(signOut).toBeHidden();
  await expect(navigation.getByRole('link', { name: 'Stats', exact: true })).toBeVisible();
});

for (const [kind, id] of [
  ['anime', 5114],
  ['manga', 2],
] as const) {
  test(`${kind} detail remains usable when optional analytics is blocked`, async ({
    page,
    baseURL,
  }) => {
    const path = `/${kind}/${id}`;
    const title = 'Example title';
    let attempts = 0;
    let reads = 0;
    const errors: Error[] = [];
    page.on('pageerror', (error) => errors.push(error));
    await page.addInitScript(() => {
      // Bound even a broken unhandledrejection listener in the regression case.
      let count = 0;
      window.addEventListener(
        'unhandledrejection',
        (event) => {
          document.documentElement.dataset.rejections = String(++count);
          if (count >= 3) event.stopImmediatePropagation();
        },
        true
      );
    });
    await page.route('**/*', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== 'GET') return route.abort();
      if (url.pathname === `/api${path}`) {
        reads++;
        return route.fulfill({
          json: {
            [kind]: {
              mal_id: id,
              title,
              url: 'https://example.com',
              synopsis: 'Example synopsis.',
              genres: ['Fantasy'],
              themes: [],
              demographics: [],
            },
            watchlistEntry: null,
            relations: [],
            recommendations: [],
          },
        });
      }
      if (url.origin !== baseURL) return route.abort();
      if (/\/posthog-[^/]+\.js$/.test(url.pathname)) {
        attempts++;
        return route.abort('blockedbyclient');
      }
      if (url.pathname === path || url.pathname.startsWith('/assets/')) return route.continue();
      return route.abort();
    });
    await page.goto(path);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.getByText('Example synopsis.', { exact: true })).toBeVisible();
    await expect.poll(() => attempts).toBe(1);
    const navigation = page.getByRole('navigation', { name: 'Main navigation' });
    await navigation.getByText('More', { exact: true }).click();
    await expect(navigation.getByRole('link', { name: 'Stats', exact: true })).toBeVisible();
    expect(await page.locator('html').getAttribute('data-rejections')).toBeNull();
    expect(errors).toEqual([]);
    expect(attempts).toBe(1);
    expect(reads).toBe(1);
  });
}
