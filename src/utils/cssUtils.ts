const CUSTOM_STYLES_ID = 'note-custom-styles';

export function injectNoteStyles(css: string, scopeSelector: string): void {
  removeNoteStyles();

  try {
    const styleElement = document.createElement('style');
    styleElement.id = CUSTOM_STYLES_ID;
    // Legacy sidecars hold flat declarations and need the editor scope wrapper;
    // newer sidecars (#83) contain full rules already anchored at
    // #note-editor-content and are injected as-is.
    styleElement.textContent = css.includes('{') ? css : `${scopeSelector} { ${css} }`;

    document.head.appendChild(styleElement);
  } catch (error) {
    console.error('Failed to inject custom note styles:', error);
  }
}

export function removeNoteStyles(): void {
  const existingStyle = document.getElementById(CUSTOM_STYLES_ID);
  if (existingStyle) {
    existingStyle.remove();
  }
}
