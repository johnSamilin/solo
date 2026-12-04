import { test, expect } from '@playwright/test';
import { launchSolo, attachWorkspaceOnFailure, type SoloApp } from '../helpers/app';
import { openNote, moveNoteTo } from '../helpers/ui';

let app: SoloApp | undefined;

test.afterEach(async ({}, testInfo) => {
  await attachWorkspaceOnFailure(app, testInfo);
  await app?.close();
  app = undefined;
});

test.describe('MOVE — moving notes between notebooks', () => {
  test('MOVE-01 html + json physically move, nothing left behind (#33)', async ({}, testInfo) => {
    test.fail(true, 'live regression of #33, filed as #85: updateNote({notebookId}) moves the note in memory only, files stay in the old folder; remove annotation when fixed');
    app = await launchSolo(testInfo, { fixture: 'basic' });
    await openNote(app.page, 'Welcome');
    await moveNoteTo(app.page, 'Projects');

    const dump = app.rawDump();
    expect(dump['Inbox/Welcome.html']).toBeUndefined();
    expect(dump['Inbox/Welcome.json']).toBeUndefined();

    const moved = dump['Projects/Welcome.html'];
    expect(moved.type).toBe('html');
    if (moved.type === 'html') {
      const seed = app.seedDump['Inbox/Welcome.html'];
      expect(moved.html).toBe(seed.type === 'html' ? seed.html : undefined);
      // identity survives the move
      expect(moved.metadata).toMatchObject({ id: '1001', createdAt: '2025-01-01' });
    }
    expect(dump['Inbox']).toEqual({ type: 'folder', children: [] });
  });
});
