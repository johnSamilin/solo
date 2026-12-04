import { test, expect } from '@playwright/test';
import * as path from 'path';
import { launchSolo, attachWorkspaceOnFailure, type SoloApp } from '../helpers/app';
import { createNote, createNotebook, selectNotebook, openNote, typeInEditor } from '../helpers/ui';

let app: SoloApp | undefined;

test.afterEach(async ({}, testInfo) => {
  await attachWorkspaceOnFailure(app, testInfo);
  await app?.close();
  app = undefined;
});

test.describe('WS — workspace, notebooks, sidebar', () => {
  test('WS-02 fresh start flow: notebook + note end up on disk (#21)', async ({}, testInfo) => {
    app = await launchSolo(testInfo);
    await createNotebook(app.page, 'My Test Notebook');
    await selectNotebook(app.page, 'My Test Notebook');
    await createNote(app.page, '1 note');
    await typeInEditor(app.page, 'Lorem ipsum dolor sit amet.');
    await app.page.keyboard.press('Enter');
    await typeInEditor(app.page, 'Consectetur adipiscing elit sed do.');

    // sidebar shows both
    await expect(app.page.locator('.notebook-name', { hasText: 'My Test Notebook' })).toBeVisible();
    await expect(app.page.locator('.note-item-title', { hasText: '1 note' })).toBeVisible();

    const dump = app.dump();
    // the note file exists with the typed content (placement asserted in WS-10)
    const noteKey = Object.keys(dump).find((k) => k.endsWith('1 note.html'));
    expect(noteKey, `no "1 note" file in dump: ${Object.keys(dump).join(', ')}`).toBeTruthy();
    const note = dump[noteKey!];
    expect(note.type).toBe('html');
    if (note.type === 'html') {
      expect(note.html).toContain('Lorem ipsum dolor sit amet.');
      expect(note.html).toContain('Consectetur adipiscing elit sed do.');
      expect(note.metadata).toMatchObject({ tags: [], createdAt: '<TS>', id: '<ID>' });
    }
  });

  test('WS-10 note created in a freshly created notebook lands inside it on disk', async ({}, testInfo) => {
    test.fail(true, 'live bug #86: createNotebook keeps Notebook.path undefined, so createNote falls back to the data-folder root while the UI shows the note inside the notebook; remove annotation when fixed');
    app = await launchSolo(testInfo);
    await createNotebook(app.page, 'My Test Notebook');
    await selectNotebook(app.page, 'My Test Notebook');
    await createNote(app.page, '1 note');
    expect(app.dump()['My Test Notebook']).toEqual({ type: 'folder', children: ['1 note.html', '1 note.json'] });
  });

  test('WS-06 assets folder is not listed as a notebook in the sidebar (#78)', async ({}, testInfo) => {
    test.fail(true, 'open bug #78: read-structure returns assets/ as a notebook and the sidebar renders it; remove annotation when fixed');
    app = await launchSolo(testInfo, { fixture: 'basic' });
    await expect(app.page.locator('.notebook-name', { hasText: 'Inbox' })).toBeVisible();
    const names = await app.page.locator('.notebook-name').allTextContents();
    expect(names).not.toContain('assets');
  });

  test('WS-09 docs round-trip: plans/ survives open-every-note unchanged (dogfooding)', async ({}, testInfo) => {
    const plansDir = path.resolve(__dirname, '..', '..', 'plans');
    app = await launchSolo(testInfo, { fixture: plansDir });

    // expand every notebook so all notes are reachable
    for (const toggle of await app.page.locator('.notebook-toggle').all()) {
      await toggle.click();
      await app.page.waitForTimeout(100);
    }
    const titles = await app.page.locator('.note-item-title').allTextContents();
    expect(titles.length).toBeGreaterThan(3);
    for (const title of titles) {
      await openNote(app.page, title);
      await app.page.waitForTimeout(150);
    }

    // nothing on disk may change: docs are the fixture AND the golden state
    expect(app.dump()).toEqual(app.seedDump);
  });
});
