# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: move.spec.ts >> MOVE — moving notes between notebooks >> MOVE-01 html + json physically move, nothing left behind (#33)
- Location: tests/specs/move.spec.ts:14:3

# Error details

```
Error: expect(received).toBeUndefined()

Received: {"html": "<!DOCTYPE html>
<html lang=\"en\">
<head>
  <meta charset=\"UTF-8\">
  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">
  <title>Welcome</title>
</head>
<body>
  <h1>Welcome</h1>
  <p>Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore.</p>
  <p>Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.</p>
</body>
</html>
", "metadata": {"createdAt": "2025-01-01", "id": "1001", "paragraphTags": [], "tags": []}, "type": "html"}
```

# Page snapshot

```yaml
- generic [ref=f1e3]:
  - generic [ref=f1e4]:
    - button "Menu" [ref=f1e7] [cursor=pointer]
    - generic [ref=f1e12]:
      - generic [ref=f1e13]:
        - generic [ref=f1e14] [cursor=pointer]:
          - button [ref=f1e15]
          - generic [ref=f1e18]: assets
        - generic [ref=f1e20] [cursor=pointer]:
          - button [ref=f1e21]
          - generic [ref=f1e24]: images
      - generic [ref=f1e25]:
        - generic [ref=f1e26] [cursor=pointer]:
          - button [ref=f1e27]
          - generic [ref=f1e30]: Projects
        - heading "Ideas" [level=3] [ref=f1e33] [cursor=pointer]
        - heading "Welcome" [level=3] [ref=f1e36] [cursor=pointer]
        - generic [ref=f1e37]:
          - generic [ref=f1e38] [cursor=pointer]:
            - button [ref=f1e39]
            - generic [ref=f1e42]: Solo
          - heading "Architecture" [level=3] [ref=f1e45] [cursor=pointer]
      - generic [ref=f1e47] [cursor=pointer]:
        - button [ref=f1e48]
        - generic [ref=f1e51]: Inbox
  - generic [ref=f1e53]:
    - generic [ref=f1e54]:
      - generic [ref=f1e55]:
        - textbox "Note Title" [ref=f1e56]: Welcome
        - paragraph [ref=f1e57]: 1/1/2025
        - textbox [ref=f1e59]:
          - heading "Welcome" [level=1] [ref=f1e60]
          - paragraph [ref=f1e61]: Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore.
          - paragraph [ref=f1e62]: Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.
        - button "Add Tag" [ref=f1e64] [cursor=pointer]
        - generic [ref=f1e68]:
          - button "Previous note" [ref=f1e69] [cursor=pointer]
          - button "Create new note" [ref=f1e72] [cursor=pointer]
          - button "Next note" [ref=f1e74] [cursor=pointer]
      - generic [ref=f1e77]: 31/3
    - generic [ref=f1e78]:
      - generic:
        - generic:
          - button "Undo (Ctrl+Z)" [ref=f1e79] [cursor=pointer]
          - button "Redo (Ctrl+Shift+Z)" [disabled] [ref=f1e82]
        - generic:
          - button "Insert Image" [ref=f1e85] [cursor=pointer]
          - button "Insert Link" [ref=f1e89] [cursor=pointer]
          - button "Insert Task List" [ref=f1e92] [cursor=pointer]
          - button "Add Tags to Paragraph" [ref=f1e95] [cursor=pointer]
          - button "Highlight text" [ref=f1e98] [cursor=pointer]
          - button "Toggle Speech-to-Text" [ref=f1e101] [cursor=pointer]
          - button "Record Voice Memo" [ref=f1e104] [cursor=pointer]
          - button "Record Video Memo" [ref=f1e105] [cursor=pointer]
          - button "Insert Cut-in" [ref=f1e108] [cursor=pointer]
        - generic:
          - button "Enter Zen Mode" [ref=f1e111] [cursor=pointer]
          - button "Note Settings" [active] [ref=f1e114] [cursor=pointer]
      - button "Toggle toolbar" [ref=f1e117] [cursor=pointer]
```

# Test source

```ts
  1  | import { test, expect } from '@playwright/test';
  2  | import { launchSolo, attachWorkspaceOnFailure, type SoloApp } from '../helpers/app';
  3  | import { openNote, moveNoteTo } from '../helpers/ui';
  4  | 
  5  | let app: SoloApp | undefined;
  6  | 
  7  | test.afterEach(async ({}, testInfo) => {
  8  |   await attachWorkspaceOnFailure(app, testInfo);
  9  |   await app?.close();
  10 |   app = undefined;
  11 | });
  12 | 
  13 | test.describe('MOVE — moving notes between notebooks', () => {
  14 |   test('MOVE-01 html + json physically move, nothing left behind (#33)', async ({}, testInfo) => {
  15 |     test.fail(true, 'live regression of #33, filed as #85: updateNote({notebookId}) moves the note in memory only, files stay in the old folder; remove annotation when fixed');
  16 |     app = await launchSolo(testInfo, { fixture: 'basic' });
  17 |     await openNote(app.page, 'Welcome');
  18 |     await moveNoteTo(app.page, 'Projects');
  19 | 
  20 |     const dump = app.rawDump();
> 21 |     expect(dump['Inbox/Welcome.html']).toBeUndefined();
     |                                        ^ Error: expect(received).toBeUndefined()
  22 |     expect(dump['Inbox/Welcome.json']).toBeUndefined();
  23 | 
  24 |     const moved = dump['Projects/Welcome.html'];
  25 |     expect(moved.type).toBe('html');
  26 |     if (moved.type === 'html') {
  27 |       const seed = app.seedDump['Inbox/Welcome.html'];
  28 |       expect(moved.html).toBe(seed.type === 'html' ? seed.html : undefined);
  29 |       // identity survives the move
  30 |       expect(moved.metadata).toMatchObject({ id: '1001', createdAt: '2025-01-01' });
  31 |     }
  32 |     expect(dump['Inbox']).toEqual({ type: 'folder', children: [] });
  33 |   });
  34 | });
  35 | 
```