import { test, expect } from '@playwright/test';
import { launchSolo, attachWorkspaceOnFailure, type SoloApp } from '../helpers/app';
import { openSettingsTab, renameTag, deleteTag, openNote, selectWordInParagraph, addParagraphTag } from '../helpers/ui';

let app: SoloApp | undefined;

test.afterEach(async ({}, testInfo) => {
  await attachWorkspaceOnFailure(app, testInfo);
  await app?.close();
  app = undefined;
});

test.describe('TAG — tag management (Settings → Tags)', () => {
  test('TAG-02/03 rename scenario from #29: metadata rewritten, content intact (#28, #18)', async ({}, testInfo) => {
    app = await launchSolo(testInfo, { fixture: 'tagged' });
    await openSettingsTab(app.page, 'tags');
    await renameTag(app.page, 'Rename tag 1', 'RENAMED tag 1');
    await renameTag(app.page, 'Rename tag 2', 'RENAMED tag 2');
    await app.page.locator('.modal .button-icon').first().click();

    const dump = app.dump();
    const paragraphNote = dump['Paragraph tag.html'];
    const noteTag = dump['Note tag.html'];
    expect(paragraphNote.type).toBe('html');
    expect(noteTag.type).toBe('html');
    if (paragraphNote.type === 'html' && noteTag.type === 'html') {
      // paragraph note: still 2 paragraphs, only the first paragraph's attribute changed
      expect(paragraphNote.html).toContain('data-tags="RENAMED tag 1"');
      expect(paragraphNote.html).not.toContain('Rename tag 1');
      expect(paragraphNote.html.match(/<p/g)?.length).toBe(2);
      expect(paragraphNote.html).toContain('Second paragraph stays untagged.');
      expect(paragraphNote.metadata).toMatchObject({ paragraphTags: ['RENAMED tag 1'] });

      // note-level tag renamed in metadata; content byte-identical to the seed
      expect(noteTag.metadata).toMatchObject({ tags: ['RENAMED tag 2'] });
      const seedNote = app.seedDump['Note tag.html'];
      expect(noteTag.html).toBe(seedNote.type === 'html' ? seedNote.html : undefined);
    }
  });

  test('TAG-05 delete tag removes it from metadata, siblings survive (#18)', async ({}, testInfo) => {
    app = await launchSolo(testInfo, { fixture: 'tagged' });
    await openSettingsTab(app.page, 'tags');
    await deleteTag(app.page, 'src tag');
    await app.page.locator('.modal .button-icon').first().click();

    const note = app.dump()['With source.html'];
    expect(note.type).toBe('html');
    if (note.type === 'html') {
      expect(note.metadata).toMatchObject({ tags: [] });
      const seed = app.seedDump['With source.html'];
      expect(note.html).toBe(seed.type === 'html' ? seed.html : undefined);
    }
  });

  test('TAG-06 editing tags must not drop sourceUrl (#84)', async ({}, testInfo) => {
    test.fail(true, 'open bug #84: renameTag rebuilds metadata without sourceUrl; remove annotation when fixed');
    app = await launchSolo(testInfo, { fixture: 'tagged' });
    await openSettingsTab(app.page, 'tags');
    await renameTag(app.page, 'src tag', 'src tag renamed');
    await app.page.locator('.modal .button-icon').first().click();

    const note = app.dump()['With source.html'];
    expect(note.type).toBe('html');
    if (note.type === 'html') {
      expect(note.metadata).toMatchObject({ sourceUrl: 'https://example.com/article' });
    }
  });

  test('NOTE-12 note-level tags persist across open/edit/switch', async ({}, testInfo) => {
    app = await launchSolo(testInfo, { fixture: 'tagged' });
    await openNote(app.page, 'Note tag');
    await selectWordInParagraph(app.page, 0);
    await addParagraphTag(app.page, 'extra');
    await openNote(app.page, 'Paragraph tag');
    await openNote(app.page, 'Note tag');

    const note = app.dump()['Note tag.html'];
    expect(note.type).toBe('html');
    if (note.type === 'html') {
      expect(note.metadata).toMatchObject({ tags: ['Rename tag 2'], paragraphTags: ['extra'] });
    }
  });
});
