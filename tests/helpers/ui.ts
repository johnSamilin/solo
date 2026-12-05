import type { Page } from '@playwright/test';

/**
 * Page objects for the Solo UI (plans/Testing.html §2.4).
 * Selectors are structural (classes, lucide icon classes, hardcoded English
 * `title` attributes) so the suite does not depend on the host locale.
 */

export const SAVE_SETTLE_MS = 900; // debouncedSave is 500ms + IPC roundtrip

export async function sidebarMenu(page: Page, icon: 'plus' | 'bookmark-plus' | 'search' | 'clock' | 'folder-plus' | 'settings'): Promise<void> {
  const menuButton = page.locator('.sidebar-menu-button');
  await menuButton.click();
  const item = page.locator(`.sidebar-dropdown-item:has(svg.lucide-${icon})`);
  await item.click();
}

export async function createNotebook(page: Page, name: string): Promise<void> {
  await sidebarMenu(page, 'folder-plus');
  const input = page.locator('.notebook-input');
  await input.waitFor();
  await input.fill(name);
  await page.locator('.modal .button-primary').click();
  await page.locator('.notebook-name', { hasText: name }).first().waitFor();
}

export async function selectNotebook(page: Page, name: string): Promise<void> {
  await page.locator('.notebook-name', { hasText: name }).first().click();
  await page.waitForTimeout(200);
}

export async function createNote(page: Page, title: string): Promise<void> {
  await sidebarMenu(page, 'plus');
  const titleInput = page.locator('.editor-title');
  await titleInput.waitFor();
  await titleInput.fill(title);
  await titleInput.press('Enter');
}

export async function openNote(page: Page, title: string): Promise<void> {
  await page.locator('.note-item-title', { hasText: title }).first().click();
  await page.locator('.editor-title').waitFor();
}

export async function typeInEditor(page: Page, text: string): Promise<void> {
  const editor = page.locator('.ProseMirror');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text);
  await page.waitForTimeout(SAVE_SETTLE_MS);
}

export async function setEditorContent(page: Page, html: string): Promise<void> {
  // Paste path == note-load parse path (ProseMirror HTML parser).
  await page.locator('.ProseMirror').click();
  await page.evaluate(async (payload) => {
    const pm = document.querySelector('.ProseMirror')!;
    pm.focus();
    const sel = window.getSelection();
    sel?.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(pm);
    range.collapse(false);
    sel?.addRange(range);
    const dt = new DataTransfer();
    dt.setData('text/html', payload);
    pm.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, html);
  await page.waitForTimeout(SAVE_SETTLE_MS);
}

export async function selectWordInParagraph(page: Page, paragraphIndex: number, word = 0): Promise<void> {
  // Real user-level selection: ProseMirror keeps its own selection state,
  // a raw window.getSelection() is invisible to the editor.
  void word;
  await page.locator('.ProseMirror > p').nth(paragraphIndex).dblclick();
}

/** The FAB toolbar starts collapsed; expand it before reaching action buttons. */
export async function expandToolbar(page: Page): Promise<void> {
  const toolbar = page.locator('.editor-toolbar');
  const expanded = await toolbar.evaluate((el) => el.classList.contains('expanded'));
  if (!expanded) await page.locator('[title="Toggle toolbar"]').click();
}

export async function addParagraphTag(page: Page, tagPath: string): Promise<void> {
  await expandToolbar(page);
  await page.locator('[title="Add Tags to Paragraph"]').click();
  const input = page.locator('.tag-input');
  await input.waitFor();
  await input.fill(tagPath);
  // the modal has two .tag-apply-button's: the "Add Tag" form submit (creates +
  // checks the tag) and "Apply Selected Tags" (applies checked tags to the selection)
  await page.locator('.tag-input-container .tag-apply-button').click();
  await page.locator('.tag-modal-actions button', { hasText: 'Apply Selected Tags' }).click();
  // TagModal may stay open after applying; close it explicitly if so
  if (await page.locator('.modal-overlay').count()) {
    await page.locator('.modal .modal-header .button-icon').click();
  }
  await page.waitForTimeout(SAVE_SETTLE_MS);
}

export async function addNoteTag(page: Page, tagPath: string): Promise<void> {
  await addParagraphTag(page, tagPath);
}

export async function openSettingsTab(page: Page, tab: 'typography' | 'layout' | 'tags' | 'statistics' | 'data'): Promise<void> {
  await sidebarMenu(page, 'settings');
  const order = ['typography', 'layout', 'tags', 'statistics', 'data'];
  await page.locator('.modal-tab').nth(order.indexOf(tab)).click();
}

export async function renameTag(page: Page, oldPath: string, newPath: string): Promise<void> {
  const row = page.locator('.tag-item-wrapper', { has: page.locator('.tag-name', { hasText: oldPath }) }).first();
  await row.locator('.tag-action-button').first().click();
  // the edit input REPLACES the .tag-name span, so locate it globally
  const input = page.locator('.tag-edit-input');
  await input.waitFor();
  await input.fill(newPath);
  await input.press('Enter');
  // wait until the rename is committed and re-rendered (deterministic, no races)
  await page.locator('.tag-name', { hasText: newPath }).first().waitFor();
  await page.waitForTimeout(SAVE_SETTLE_MS);
}

export async function deleteTag(page: Page, tagPath: string): Promise<void> {
  const row = page.locator('.tag-item-wrapper', { has: page.locator('.tag-name', { hasText: tagPath }) }).first();
  page.once('dialog', (d) => d.accept());
  await row.locator('.tag-action-button.delete').click();
  await page.waitForTimeout(SAVE_SETTLE_MS);
}

export async function moveNoteTo(page: Page, notebookName: string): Promise<void> {
  await expandToolbar(page);
  await page.locator('[title="Note Settings"]').click();
  const select = page.locator('.notebook-select').first();
  await select.waitFor();
  await select.selectOption({ label: notebookName });
  // the modal closes itself once the note is moved
  await page.waitForTimeout(SAVE_SETTLE_MS);
}

export async function toggleZen(page: Page, enter: boolean): Promise<void> {
  await expandToolbar(page);
  await page.locator(`[title="${enter ? 'Enter Zen Mode' : 'Exit Zen Mode'}"]`).click();
  await page.waitForTimeout(300);
}

export async function openSearch(page: Page): Promise<void> {
  await sidebarMenu(page, 'search');
  await page.locator('.search-input').first().waitFor();
}

export async function runSearch(page: Page, query: string): Promise<void> {
  await page.locator('.search-input').first().fill(query);
  await page.waitForTimeout(600);
}

export async function saveReadLater(
  page: Page,
  url: string,
  notebookName: string,
  options?: { saveStyles?: boolean },
): Promise<void> {
  await sidebarMenu(page, 'bookmark-plus');
  const urlInput = page.locator('.modal-input[type="url"]');
  await urlInput.waitFor();
  await urlInput.fill(url);
  await page.locator('.read-later-notebook-select').selectOption({ label: notebookName });
  if (options?.saveStyles) {
    await page.locator('.read-later-save-styles').check();
  }
  await page.locator('.modal-actions button:not(.button-secondary)').click();
}

export async function appIsAlive(page: Page): Promise<boolean> {
  try {
    const result = await page.evaluate(() => 1 + 1);
    return result === 2;
  } catch {
    return false;
  }
}
