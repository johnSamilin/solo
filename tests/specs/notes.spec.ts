import { test, expect } from '@playwright/test';
import { launchSolo, attachWorkspaceOnFailure, type SoloApp } from '../helpers/app';
import { openNote, typeInEditor, selectWordInParagraph, addParagraphTag } from '../helpers/ui';

let app: SoloApp | undefined;

test.afterEach(async ({}, testInfo) => {
  await attachWorkspaceOnFailure(app, testInfo);
  await app?.close();
  app = undefined;
});

test.describe('NOTE — note lifecycle & editor', () => {
  test('NOTE-01 typed content lands on disk, not empty (#28)', async ({}, testInfo) => {
    app = await launchSolo(testInfo, { fixture: 'basic' });
    await openNote(app.page, 'Welcome');
    await typeInEditor(app.page, ' Marker sentence for NOTE-01.');
    await openNote(app.page, 'Ideas'); // switch flushes the debounced save

    const note = app.dump()['Inbox/Welcome.html'];
    expect(note.type).toBe('html');
    if (note.type === 'html') {
      expect(note.html).toContain('Marker sentence for NOTE-01.');
      expect(note.html).toContain('Lorem ipsum'); // original content preserved
    }
  });

  test('NOTE-02 the very first edit after load is not ignored (#73)', async ({}, testInfo) => {
    app = await launchSolo(testInfo, { fixture: 'basic' });
    await openNote(app.page, 'Architecture');
    // first change immediately after load, no prior interaction
    await typeInEditor(app.page, 'FIRST-EDIT-73');
    await openNote(app.page, 'Ideas');

    const note = app.dump()['Projects/Solo/Architecture.html'];
    expect(note.type).toBe('html');
    if (note.type === 'html') expect(note.html).toContain('FIRST-EDIT-73');
  });

  test('NOTE-06 paragraph tags auto-update metadata on save (#19)', async ({}, testInfo) => {
    app = await launchSolo(testInfo, { fixture: 'basic' });
    await openNote(app.page, 'Welcome');
    await selectWordInParagraph(app.page, 0);
    await addParagraphTag(app.page, 'para tag');
    await openNote(app.page, 'Ideas');

    const note = app.dump()['Inbox/Welcome.html'];
    expect(note.type).toBe('html');
    if (note.type === 'html') {
      expect(note.html).toContain('data-tags="para tag"');
      expect(note.metadata).toMatchObject({ paragraphTags: ['para tag'] });
    }
  });

  test('NOTE-04 empty-content protection warns before saving a gutted note (#26)', async ({}, testInfo) => {
    test.fixme(true, 'protection from #26 not found in current master; re-enable when implemented');
    app = await launchSolo(testInfo, { fixture: 'basic' });
    await openNote(app.page, 'Welcome');
    await app.page.locator('.ProseMirror').click();
    await app.page.keyboard.press('ControlOrMeta+A');
    await app.page.keyboard.press('Delete');
    let dialogSeen = false;
    app.page.once('dialog', (d) => { dialogSeen = true; d.dismiss(); });
    await openNote(app.page, 'Ideas');
    expect(dialogSeen).toBe(true);
    const note = app.dump()['Inbox/Welcome.html'];
    if (note.type === 'html') expect(note.html).toContain('Lorem ipsum');
  });
});
