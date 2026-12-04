import { test, expect } from '@playwright/test';
import { launchSolo, attachWorkspaceOnFailure, type SoloApp } from '../helpers/app';
import { toggleZen, openNote } from '../helpers/ui';

let app: SoloApp | undefined;

test.afterEach(async ({}, testInfo) => {
  await attachWorkspaceOnFailure(app, testInfo);
  await app?.close();
  app = undefined;
});

test.describe('ZEN — zen mode', () => {
  test('ZEN-02 zen mode is OFF on app start even if the session ended in zen (#76)', async ({}, testInfo) => {
    app = await launchSolo(testInfo, { fixture: 'basic' });
    await openNote(app.page, 'Welcome');
    await toggleZen(app.page, true);
    await expect(app.page.locator('[title="Exit Zen Mode"]')).toBeVisible();
    const dirs = { dataDir: app.dataDir, userDataDir: app.userDataDir };
    await app.close();
    app = undefined;

    // relaunch with the same userData (persisted session state)
    app = await launchSolo(testInfo, { fixture: 'basic', dirs });
    await openNote(app.page, 'Welcome');
    await expect(app.page.locator('[title="Enter Zen Mode"]')).toBeVisible();
    await expect(app.page.locator('.sidebar-menu-button')).toBeVisible();
  });
});
