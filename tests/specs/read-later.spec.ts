import { test, expect } from '@playwright/test';
import { launchSolo, attachWorkspaceOnFailure, type SoloApp } from '../helpers/app';
import { startFixtureServer, type FixtureServer } from '../helpers/httpServer';
import { saveReadLater, openNote, selectWordInParagraph, addParagraphTag } from '../helpers/ui';

let app: SoloApp | undefined;
let server: FixtureServer | undefined;

test.beforeEach(async () => {
  server = await startFixtureServer();
});

test.afterEach(async ({}, testInfo) => {
  await attachWorkspaceOnFailure(app, testInfo);
  await app?.close();
  app = undefined;
  await server?.close();
  server = undefined;
});

test.describe('RL — read later', () => {
  test('RL-01 saved article is named after its title and keeps sourceUrl (#79, #75)', async ({}, testInfo) => {
    app = await launchSolo(testInfo, { fixture: 'basic' });
    const url = `${server!.baseUrl}/article.html`;
    await saveReadLater(app.page, url, 'Inbox');

    await expect(app.page.locator('.note-item-title', { hasText: 'Test Article Title' })).toBeVisible({ timeout: 20_000 });

    const dump = app.dump();
    const key = Object.keys(dump).find((k) => k.startsWith('Inbox/') && k.includes('Test Article Title') && k.endsWith('.html'));
    expect(key, `no article note in dump: ${Object.keys(dump).join(', ')}`).toBeTruthy();
    const note = dump[key!];
    expect(note.type).toBe('html');
    if (note.type === 'html') {
      expect(note.metadata).toMatchObject({ sourceUrl: url });
      // extracted content: article text kept, chrome dropped
      expect(note.html).toContain('First paragraph of the real article content');
      expect(note.html).not.toContain('SPONSOR');
      expect(note.html).not.toContain('site-nav');
    }
  });

  test('RL-04 editing tags of a read-later note must not drop sourceUrl (#84)', async ({}, testInfo) => {
    test.fail(true, 'open bug #84: applying paragraph tags rebuilds metadata without sourceUrl; remove annotation when fixed');
    app = await launchSolo(testInfo, { fixture: 'basic' });
    const url = `${server!.baseUrl}/article.html`;
    await saveReadLater(app.page, url, 'Inbox');
    await expect(app.page.locator('.note-item-title', { hasText: 'Test Article Title' })).toBeVisible({ timeout: 20_000 });

    await openNote(app.page, 'Test Article Title');
    await selectWordInParagraph(app.page, 0);
    await addParagraphTag(app.page, 'rl tag');

    const dump = app.dump();
    const key = Object.keys(dump).find((k) => k.includes('Test Article Title') && k.endsWith('.html'));
    const note = dump[key!];
    expect(note.type).toBe('html');
    if (note.type === 'html') expect(note.metadata).toMatchObject({ sourceUrl: url });
  });
});
