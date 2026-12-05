// Computed-styles extraction for Read-it-later (#83).
//
// Renders the saved page inside a hidden, sandboxed (scripts-disabled),
// same-origin `srcdoc` iframe together with its fetched external stylesheets,
// locates the article container with the shared Readability-style scoring and
// reads `getComputedStyle` from it. A second "baseline" iframe renders the
// same markup with all page styles removed; only properties whose computed
// values DIFFER between the two end up in the sidecar CSS. This keeps the app
// themes in control of everything the source page never styled.
//
// The output is rule-based CSS anchored at `#note-editor-content` (the editor
// container): one base rule plus per-tag rules for the dominant (majority)
// computed value of each content tag. Tag-level rules need no HTML attributes,
// so they survive the ProseMirror editor (which strips class/style) and work
// in PDF/EPUB export.
//
// Platform notes: the sandboxed same-origin srcdoc iframe is accessible from
// the Android WebView (allowUniversalAccessFromFileURLs) and from the dev
// server origin; in packaged Electron (file:// with webSecurity) access may be
// blocked — callers must fall back to static extraction then.

import { findArticleContainer, stripUnwanted } from './extractContent';

const IFRAME_TIMEOUT_MS = 5000;
// Typical reading viewport: media queries in the page CSS resolve against it.
const MEASURE_WIDTH = 800;
const MEASURE_HEIGHT = 1200;

/** Properties measured on the article container (base rule). */
const BASE_PROPS = [
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'line-height',
  'letter-spacing',
  'word-spacing',
  'color',
  'background-color',
  'text-align',
] as const;

/** Content tags that get their own rule when the page styles them. */
const MEASURED_TAGS = [
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'pre', 'code', 'ul', 'ol', 'li',
  'a', 'strong', 'em', 'small', 'del', 'figure', 'figcaption',
  'table', 'td', 'th',
] as const;

/** Properties measured per tag. */
const MEASURED_PROPS = [
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'line-height',
  'letter-spacing',
  'word-spacing',
  'text-align',
  'text-transform',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
] as const;

/** Inherited properties: skipped per-tag when the base rule already sets them. */
const INHERITED_PROPS = new Set<string>([
  'color',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'line-height',
  'letter-spacing',
  'word-spacing',
  'text-align',
  'text-transform',
]);

type PropValues = Record<string, string>;

interface Measurement {
  base: PropValues;
  /** Effective page background behind the container (nearest non-transparent ancestor). */
  effectiveBackground: string;
  tags: Map<string, PropValues>;
}

function isTransparentColor(value: string | undefined): boolean {
  if (!value) return true;
  return value === 'transparent' || /rgba?\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(value);
}

function parseRgb(value: string): [number, number, number] | null {
  const match = value.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(a: string, b: string): number {
  const rgbA = parseRgb(a);
  const rgbB = parseRgb(b);
  if (!rgbA || !rgbB) return 21; // Unparseable (e.g. named color): assume readable.
  const la = relativeLuminance(rgbA);
  const lb = relativeLuminance(rgbB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Neutralize anything that would hit the network or execute inside the measurement iframe. */
function sanitizeCssForMeasurement(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@import[^;]*;/gi, '')
    .replace(/@font-face\s*\{[^{}]*\}/gi, '')
    .replace(/url\(\s*(?!['"]?data:)[^)]*\)/gi, 'none');
}

/** Build the srcdoc for the styled measurement iframe. */
function buildMeasurementDoc(rawHtml: string, stylesheets: string[]): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');

  // Scripts never run (sandboxed without allow-scripts) but strip them anyway;
  // links/media would cause network loads; base would rewrite our inline URLs.
  doc.querySelectorAll('script, noscript, link, iframe, frame, video, audio, source, base, embed, object')
    .forEach((node) => node.remove());
  // Images are irrelevant for typography; blank them to avoid network loads.
  doc.querySelectorAll('img').forEach((img) => {
    img.removeAttribute('src');
    img.removeAttribute('srcset');
  });

  const styleHtml = stylesheets
    .map((css) => `<style>${sanitizeCssForMeasurement(css)}</style>`)
    .join('\n');
  doc.head.insertAdjacentHTML('beforeend', styleHtml);

  return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
}

/** Build the srcdoc for the baseline (unstyled) iframe from the container markup. */
function buildBaselineDoc(containerHtml: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<body>${containerHtml}</body>`, 'text/html');
  doc.body.querySelectorAll('[style]').forEach((node) => node.removeAttribute('style'));
  doc.body.removeAttribute('style');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${doc.body.innerHTML}</body></html>`;
}

function attachHiddenIframe(srcdoc: string): Promise<HTMLIFrameElement> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('tabindex', '-1');
    frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${MEASURE_WIDTH}px;height:${MEASURE_HEIGHT}px;border:0;visibility:hidden`;

    const cleanup = () => {
      frame.remove();
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Style measurement iframe timed out'));
    }, IFRAME_TIMEOUT_MS);

    frame.addEventListener('load', () => {
      clearTimeout(timer);
      resolve(frame);
    });
    frame.srcdoc = srcdoc;
    document.body.appendChild(frame);
  });
}

/** Wait two animation frames so the engine resolves layout and computed styles. */
async function settleStyles(frame: HTMLIFrameElement): Promise<void> {
  const win = frame.contentWindow;
  if (!win) return;
  await new Promise<void>((resolve) => {
    win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve()));
  });
}

/** Majority (most frequent) computed value per property across elements. */
function majorityValues(win: Window, elements: Element[]): PropValues {
  const counts: Record<string, Map<string, number>> = {};
  for (const prop of MEASURED_PROPS) counts[prop] = new Map();

  for (const element of elements) {
    const style = win.getComputedStyle(element);
    for (const prop of MEASURED_PROPS) {
      const value = style.getPropertyValue(prop);
      if (!value) continue;
      const tally = counts[prop];
      tally.set(value, (tally.get(value) || 0) + 1);
    }
  }

  const result: PropValues = {};
  for (const prop of MEASURED_PROPS) {
    let best: string | undefined;
    let bestCount = 0;
    counts[prop].forEach((count, value) => {
      if (count > bestCount) {
        best = value;
        bestCount = count;
      }
    });
    if (best !== undefined) result[prop] = best;
  }
  return result;
}

function measure(win: Window, doc: Document, container: Element): Measurement {
  const containerStyle = win.getComputedStyle(container);
  const base: PropValues = {};
  for (const prop of BASE_PROPS) {
    base[prop] = containerStyle.getPropertyValue(prop);
  }

  // Nearest non-transparent background behind the article (body/html included).
  let effectiveBackground = containerStyle.backgroundColor;
  let ancestor: Element | null = container;
  while (isTransparentColor(effectiveBackground) && ancestor && ancestor !== doc.documentElement) {
    ancestor = ancestor.parentElement;
    if (ancestor) {
      effectiveBackground = win.getComputedStyle(ancestor).backgroundColor;
    }
  }
  if (isTransparentColor(effectiveBackground)) {
    const htmlBg = win.getComputedStyle(doc.documentElement).backgroundColor;
    if (!isTransparentColor(htmlBg)) effectiveBackground = htmlBg;
  }

  const tags = new Map<string, PropValues>();
  for (const tag of MEASURED_TAGS) {
    const elements = Array.from(container.querySelectorAll(tag));
    if (elements.length === 0) continue;
    tags.set(tag, majorityValues(win, elements));
  }

  return { base, effectiveBackground, tags };
}

function declarationsToString(decls: PropValues, propOrder: readonly string[]): string {
  return propOrder
    .filter((prop) => decls[prop])
    .map((prop) => `${prop}: ${decls[prop]};`)
    .join(' ');
}

/** Diff page vs baseline measurements and emit the sidecar CSS. */
function buildStyleCss(page: Measurement, baseline: Measurement): string | null {
  const baseDecls: PropValues = {};
  for (const prop of BASE_PROPS) {
    const value = page.base[prop];
    if (!value || value === baseline.base[prop]) continue;
    if (prop === 'background-color' && isTransparentColor(value)) continue;
    baseDecls[prop] = value;
  }

  // Readability pairing: never ship a text color that would be unreadable on
  // the app's own background. If the page pairs its color with a non-white
  // background, keep the pair; a light color with no dark background is
  // dropped in favor of the app theme.
  if (baseDecls['color']) {
    const background = page.effectiveBackground;
    const hasOwnBackground = background && !isTransparentColor(background) && !/^rgba?\(\s*255,\s*255,\s*255/.test(background);
    if (hasOwnBackground) {
      baseDecls['background-color'] = background;
    } else if (contrastRatio(baseDecls['color'], 'rgb(255, 255, 255)') < 3) {
      delete baseDecls['color'];
    }
  }

  const parts: string[] = [];
  const baseCss = declarationsToString(baseDecls, BASE_PROPS);
  if (baseCss) parts.push(`#note-editor-content { ${baseCss} }`);

  for (const tag of MEASURED_TAGS) {
    const pageValues = page.tags.get(tag);
    const baselineValues = baseline.tags.get(tag);
    if (!pageValues || !baselineValues) continue;

    const decls: string[] = [];
    for (const prop of MEASURED_PROPS) {
      const value = pageValues[prop];
      if (!value || value === baselineValues[prop]) continue;
      if (prop === 'background-color' && isTransparentColor(value)) continue;
      // The base rule already cascades this value to the tag.
      if (INHERITED_PROPS.has(prop) && baseDecls[prop] === value) continue;
      decls.push(`${prop}: ${value};`);
    }
    if (decls.length > 0) {
      parts.push(`#note-editor-content ${tag} { ${decls.join(' ')} }`);
    }
  }

  return parts.length > 0 ? parts.join('\n') : null;
}

/**
 * Extract rule-based CSS capturing how the source page renders the article.
 * Returns null when the measurement pipeline is unavailable (e.g. blocked
 * srcdoc access) — callers fall back to static extraction.
 */
export async function extractComputedStyles(rawHtml: string, stylesheets: string[]): Promise<string | null> {
  let pageFrame: HTMLIFrameElement | undefined;
  let baselineFrame: HTMLIFrameElement | undefined;
  try {
    pageFrame = await attachHiddenIframe(buildMeasurementDoc(rawHtml, stylesheets));
    await settleStyles(pageFrame);

    const pageWin = pageFrame.contentWindow;
    const pageDoc = pageFrame.contentDocument;
    if (!pageWin || !pageDoc?.body) return null;

    stripUnwanted(pageDoc.body);
    const container = findArticleContainer(pageDoc);
    if (!container) return null;

    const page = measure(pageWin, pageDoc, container);

    baselineFrame = await attachHiddenIframe(buildBaselineDoc(container.outerHTML));
    await settleStyles(baselineFrame);

    const baselineWin = baselineFrame.contentWindow;
    const baselineDoc = baselineFrame.contentDocument;
    const baselineContainer = baselineDoc?.body?.firstElementChild;
    if (!baselineWin || !baselineDoc || !baselineContainer) return null;

    const baseline = measure(baselineWin, baselineDoc, baselineContainer);

    return buildStyleCss(page, baseline);
  } finally {
    pageFrame?.remove();
    baselineFrame?.remove();
  }
}
