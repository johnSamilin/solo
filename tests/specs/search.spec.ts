import { test, expect } from '@playwright/test';
import { launchSolo, attachWorkspaceOnFailure, type SoloApp } from '../helpers/app';
import { openSearch, runSearch, appIsAlive } from '../helpers/ui';

let app: SoloApp | undefined;

test.afterEach(async ({}, testInfo) => {
  await attachWorkspaceOnFailure(app, testInfo);
  await app?.close();
  app = undefined;
});

test.describe('SEARCH — resilience', () => {
  test('SEARCH-03 hostile queries do not crash the app (#24)', async ({}, testInfo) => {
    app = await launchSolo(testInfo, { fixture: 'basic' });
    await openSearch(app.page);

    const hostile = ['', 'AND', 'NOT OR', '"""', 'tag:', '(', 'a'.repeat(500), '<script>alert(1)</script>'];
    for (const query of hostile) {
      await runSearch(app.page, query);
      expect(await appIsAlive(app.page), `app died on query: ${query.slice(0, 20)}`).toBe(true);
      await expect(app.page.locator('.search-input').first()).toBeVisible();
    }
    // and the app still works afterwards
    await runSearch(app.page, 'Lorem');
    await expect(app.page.locator('.search-input').first()).toHaveValue('Lorem');
  });
});
