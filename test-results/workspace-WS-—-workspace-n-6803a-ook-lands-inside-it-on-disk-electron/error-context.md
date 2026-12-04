# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: workspace.spec.ts >> WS — workspace, notebooks, sidebar >> WS-10 note created in a freshly created notebook lands inside it on disk
- Location: tests/specs/workspace.spec.ts:41:3

# Error details

```
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 4
+ Received  + 1

  Object {
-   "children": Array [
-     "1 note.html",
-     "1 note.json",
-   ],
+   "children": Array [],
    "type": "folder",
  }
```

# Page snapshot

```yaml
- generic [ref=f1e3]:
  - generic [ref=f1e5]:
    - generic [ref=f1e6]: Notebook created successfully
    - button "Close" [ref=f1e7] [cursor=pointer]
  - generic [ref=f1e11]:
    - button "Menu" [ref=f1e14] [cursor=pointer]
    - generic [ref=f1e20]:
      - generic [ref=f1e21] [cursor=pointer]:
        - button [ref=f1e22]
        - generic [ref=f1e25]: My Test Notebook
      - heading "1 note" [level=3] [ref=f1e28] [cursor=pointer]
  - generic [ref=f1e30]:
    - generic [ref=f1e31]:
      - generic [ref=f1e32]:
        - textbox "Note Title" [ref=f1e33]: 1 note
        - paragraph [ref=f1e34]: 12/4/2026
        - textbox [ref=f1e36]:
          - paragraph [ref=f1e37]: Start writing...
        - button "Add Tag" [ref=f1e39] [cursor=pointer]
        - generic [ref=f1e43]:
          - button "Previous note" [disabled] [ref=f1e44]
          - button "Create new note" [ref=f1e47] [cursor=pointer]
          - button "Next note" [ref=f1e49] [cursor=pointer]
      - generic [ref=f1e52]: 0/1
    - generic [ref=f1e53]:
      - generic:
        - generic:
          - button "Undo (Ctrl+Z)" [ref=f1e54] [cursor=pointer]
          - button "Redo (Ctrl+Shift+Z)" [disabled] [ref=f1e57]
        - generic:
          - button "Insert Image" [ref=f1e60] [cursor=pointer]
          - button "Insert Link" [ref=f1e64] [cursor=pointer]
          - button "Insert Task List" [ref=f1e67] [cursor=pointer]
          - button "Add Tags to Paragraph" [ref=f1e70] [cursor=pointer]
          - button "Highlight text" [ref=f1e73] [cursor=pointer]
          - button "Toggle Speech-to-Text" [ref=f1e76] [cursor=pointer]
          - button "Record Voice Memo" [ref=f1e79] [cursor=pointer]
          - button "Record Video Memo" [ref=f1e80] [cursor=pointer]
          - button "Insert Cut-in" [ref=f1e83] [cursor=pointer]
        - generic:
          - button "Enter Zen Mode" [ref=f1e86] [cursor=pointer]
          - button "Note Settings" [ref=f1e89] [cursor=pointer]
      - button "Toggle toolbar" [ref=f1e92] [cursor=pointer]
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | import * as path from 'path';
  3  | import { launchSolo, attachWorkspaceOnFailure, type SoloApp } from '../helpers/app';
  4  | import { createNote, createNotebook, selectNotebook, openNote, typeInEditor } from '../helpers/ui';
  5  | 
  6  | let app: SoloApp | undefined;
  7  | 
  8  | test.afterEach(async ({}, testInfo) => {
  9  |   await attachWorkspaceOnFailure(app, testInfo);
  10 |   await app?.close();
  11 |   app = undefined;
  12 | });
  13 | 
  14 | test.describe('WS — workspace, notebooks, sidebar', () => {
  15 |   test('WS-02 fresh start flow: notebook + note end up on disk (#21)', async ({}, testInfo) => {
  16 |     app = await launchSolo(testInfo);
  17 |     await createNotebook(app.page, 'My Test Notebook');
  18 |     await selectNotebook(app.page, 'My Test Notebook');
  19 |     await createNote(app.page, '1 note');
  20 |     await typeInEditor(app.page, 'Lorem ipsum dolor sit amet.');
  21 |     await app.page.keyboard.press('Enter');
  22 |     await typeInEditor(app.page, 'Consectetur adipiscing elit sed do.');
  23 | 
  24 |     // sidebar shows both
  25 |     await expect(app.page.locator('.notebook-name', { hasText: 'My Test Notebook' })).toBeVisible();
  26 |     await expect(app.page.locator('.note-item-title', { hasText: '1 note' })).toBeVisible();
  27 | 
  28 |     const dump = app.dump();
  29 |     // the note file exists with the typed content (placement asserted in WS-10)
  30 |     const noteKey = Object.keys(dump).find((k) => k.endsWith('1 note.html'));
  31 |     expect(noteKey, `no "1 note" file in dump: ${Object.keys(dump).join(', ')}`).toBeTruthy();
  32 |     const note = dump[noteKey!];
  33 |     expect(note.type).toBe('html');
  34 |     if (note.type === 'html') {
  35 |       expect(note.html).toContain('Lorem ipsum dolor sit amet.');
  36 |       expect(note.html).toContain('Consectetur adipiscing elit sed do.');
  37 |       expect(note.metadata).toMatchObject({ tags: [], createdAt: '<TS>', id: '<ID>' });
  38 |     }
  39 |   });
  40 | 
  41 |   test('WS-10 note created in a freshly created notebook lands inside it on disk', async ({}, testInfo) => {
  42 |     test.fail(true, 'live bug #86: createNotebook keeps Notebook.path undefined, so createNote falls back to the data-folder root while the UI shows the note inside the notebook; remove annotation when fixed');
  43 |     app = await launchSolo(testInfo);
  44 |     await createNotebook(app.page, 'My Test Notebook');
  45 |     await selectNotebook(app.page, 'My Test Notebook');
  46 |     await createNote(app.page, '1 note');
> 47 |     expect(app.dump()['My Test Notebook']).toEqual({ type: 'folder', children: ['1 note.html', '1 note.json'] });
     |                                            ^ Error: expect(received).toEqual(expected) // deep equality
  48 |   });
  49 | 
  50 |   test('WS-06 assets folder is not listed as a notebook in the sidebar (#78)', async ({}, testInfo) => {
  51 |     test.fail(true, 'open bug #78: read-structure returns assets/ as a notebook and the sidebar renders it; remove annotation when fixed');
  52 |     app = await launchSolo(testInfo, { fixture: 'basic' });
  53 |     await expect(app.page.locator('.notebook-name', { hasText: 'Inbox' })).toBeVisible();
  54 |     const names = await app.page.locator('.notebook-name').allTextContents();
  55 |     expect(names).not.toContain('assets');
  56 |   });
  57 | 
  58 |   test('WS-09 docs round-trip: plans/ survives open-every-note unchanged (dogfooding)', async ({}, testInfo) => {
  59 |     const plansDir = path.resolve(__dirname, '..', '..', 'plans');
  60 |     app = await launchSolo(testInfo, { fixture: plansDir });
  61 | 
  62 |     // expand every notebook so all notes are reachable
  63 |     for (const toggle of await app.page.locator('.notebook-toggle').all()) {
  64 |       await toggle.click();
  65 |       await app.page.waitForTimeout(100);
  66 |     }
  67 |     const titles = await app.page.locator('.note-item-title').allTextContents();
  68 |     expect(titles.length).toBeGreaterThan(3);
  69 |     for (const title of titles) {
  70 |       await openNote(app.page, title);
  71 |       await app.page.waitForTimeout(150);
  72 |     }
  73 | 
  74 |     // nothing on disk may change: docs are the fixture AND the golden state
  75 |     expect(app.dump()).toEqual(app.seedDump);
  76 |   });
  77 | });
  78 | 
```