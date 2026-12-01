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
