// Static fallback extractor for Read-it-later styles (#83).
//
// Parses base typography tokens (colors, fonts, sizes) from the raw HTML's
// inline styles, `<style>` blocks and externally fetched stylesheets, and
// returns them as flat CSS declarations compatible with `injectNoteStyles`
// (which wraps them in `#note-editor-content { ... }`).
//
// Used when the computed-styles pipeline (see computedStyles.ts) is not
// available — e.g. sandboxed srcdoc access blocked in packaged Electron.
// Best-effort improvements over the original regex scanner: `@media`/`@supports`
// blocks are flattened, the `font` shorthand is expanded, values that cannot
// be resolved outside the page (`var(...)`, `currentColor`) are dropped and
// root-relative units are normalized to px.

const TYPO_PROPS = [
  'font-family',
  'font-size',
  'line-height',
  'color',
  'background-color',
  'letter-spacing',
  'word-spacing',
  'font-weight',
  'font-style',
];

const BASE_SELECTOR_RE = /(html|body|:root|article|main|\.article|\.content|\.post|\.entry|\.story|\.blog)\b/i;

const UNRESOLVABLE_RE = /var\(|currentColor|env\(|attr\(/i;

const DEFAULT_ROOT_FONT_SIZE = 16;

function parseDeclarations(styleText: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of styleText.split(';')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const value = part.slice(idx + 1).trim();
    if (prop && value) result[prop] = value;
  }
  return result;
}

/** Best-effort expansion of the `font` shorthand into longhand tokens. */
function expandFontShorthand(value: string): Record<string, string> {
  const out: Record<string, string> = {};
  let rest = value.trim();

  const styleMatch = rest.match(/^(italic|oblique)\s+/i);
  if (styleMatch) {
    out['font-style'] = styleMatch[1].toLowerCase();
    rest = rest.slice(styleMatch[0].length);
  }
  const weightMatch = rest.match(/^(bold|bolder|lighter|\d{3})\s+/i);
  if (weightMatch) {
    out['font-weight'] = weightMatch[1];
    rest = rest.slice(weightMatch[0].length);
  }
  rest = rest.replace(/^(normal\s+)+/i, '');

  const sizeMatch = rest.match(
    /^(\d+(?:\.\d+)?(?:px|pt|em|rem|%))\s*(?:\/\s*(normal|\d+(?:\.\d+)?(?:px|pt|em|rem|%)))?\s*(.*)$/i,
  );
  if (sizeMatch) {
    out['font-size'] = sizeMatch[1];
    if (sizeMatch[2] && sizeMatch[2] !== 'normal') out['line-height'] = sizeMatch[2];
    if (sizeMatch[3].trim()) out['font-family'] = sizeMatch[3].trim();
  }
  return out;
}

/**
 * Brace-aware rule scanner. Nested at-rules (@media/@supports) are flattened —
 * their inner rules are accepted unconditionally, which matches how the
 * measurement would see them at a typical reading viewport.
 */
function scanCssRules(cssText: string, onRule: (selector: string, body: string) => void): void {
  const text = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open === -1) break;
    const prelude = text.slice(i, open).trim();

    let depth = 1;
    let j = open + 1;
    while (j < text.length && depth > 0) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}') depth--;
      j++;
    }
    const block = text.slice(open + 1, j - 1);

    if (/^@(media|supports)/i.test(prelude)) {
      scanCssRules(block, onRule);
    } else if (!prelude.startsWith('@')) {
      for (const selector of prelude.split(',')) {
        onRule(selector.trim(), block);
      }
    }
    i = j;
  }
}

function collectStyleBlockCss(cssText: string): Record<string, string> {
  const result: Record<string, string> = {};
  scanCssRules(cssText, (selector, body) => {
    if (!BASE_SELECTOR_RE.test(selector)) return;
    const decls = parseDeclarations(body);
    for (const [prop, value] of Object.entries(decls)) {
      if (prop === 'font') {
        for (const [longProp, longValue] of Object.entries(expandFontShorthand(value))) {
          if (TYPO_PROPS.includes(longProp)) result[longProp] = longValue;
        }
      } else if (TYPO_PROPS.includes(prop)) {
        result[prop] = value;
      }
    }
  });
  return result;
}

function extractInlineStyles(doc: Document): Record<string, string> {
  const result: Record<string, string> = {};
  const BASE_TAGS = new Set(['HTML', 'BODY', 'ARTICLE', 'MAIN']);

  doc.querySelectorAll('html, body, article, main, section, div, p').forEach((node) => {
    const classAndId = `${node.className || ''} ${node.id || ''}`;
    const isBaseTag = BASE_TAGS.has(node.tagName);
    const isContentContainer = /article|content|post|entry|story|blog|main|body/i.test(classAndId);
    if (!isBaseTag && !isContentContainer) return;

    const style = node.getAttribute('style');
    if (!style) return;
    const decls = parseDeclarations(style);
    for (const [prop, value] of Object.entries(decls)) {
      if (prop === 'font') {
        Object.assign(result, expandFontShorthand(value));
      } else if (TYPO_PROPS.includes(prop)) {
        result[prop] = value;
      }
    }
  });

  return result;
}

/** Convert root-relative units to px using the discovered (or default) root font size. */
function normalizeValue(prop: string, value: string, rootFontSizePx: number): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (UNRESOLVABLE_RE.test(trimmed)) return null;

  if (prop === 'font-size' || prop === 'line-height' || prop === 'letter-spacing' || prop === 'word-spacing') {
    const relative = trimmed.match(/^(-?\d+(?:\.\d+)?)(rem|em)$/i);
    if (relative) {
      return `${Number((parseFloat(relative[1]) * rootFontSizePx).toFixed(2))}px`;
    }
  }
  return trimmed;
}

export function extractArticleStyles(rawHtml: string, extraCss: string[] = []): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');

  const rawTokens: Record<string, string> = {};

  // Inline styles are more specific, so they win over stylesheet rules.
  Object.assign(rawTokens, extractInlineStyles(doc));

  doc.querySelectorAll('style').forEach((styleEl) => {
    const css = collectStyleBlockCss(styleEl.textContent || '');
    for (const [prop, value] of Object.entries(css)) {
      if (!rawTokens[prop]) rawTokens[prop] = value;
    }
  });

  // Externally fetched stylesheets rank below the page's own <style> blocks.
  for (const sheet of extraCss) {
    const css = collectStyleBlockCss(sheet);
    for (const [prop, value] of Object.entries(css)) {
      if (!rawTokens[prop]) rawTokens[prop] = value;
    }
  }

  const rootFontSizeMatch = (rawTokens['font-size'] || '').match(/^(\d+(?:\.\d+)?)px$/);
  const rootFontSizePx = rootFontSizeMatch ? parseFloat(rootFontSizeMatch[1]) : DEFAULT_ROOT_FONT_SIZE;

  const tokens: Record<string, string> = {};
  for (const prop of TYPO_PROPS) {
    const value = rawTokens[prop] !== undefined ? normalizeValue(prop, rawTokens[prop], rootFontSizePx) : null;
    if (value) tokens[prop] = value;
  }

  const ordered = TYPO_PROPS.filter((prop) => tokens[prop] !== undefined);
  if (ordered.length === 0) return '';

  return ordered.map((prop) => `${prop}: ${tokens[prop]};`).join(' ');
}
