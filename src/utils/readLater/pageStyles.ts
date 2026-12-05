// Style-extraction orchestrator for Read-it-later (#83).
//
// Pipeline: fetch the page's external stylesheets, then try the
// computed-styles measurement (hidden iframes); if that is unavailable or
// yields nothing, fall back to the improved static token extraction (which
// also consumes the fetched stylesheets).

import { extractComputedStyles } from './computedStyles';
import { extractArticleStyles } from './extractStyles';
import { fetchExternalStylesheets, type UrlFetcher } from './fetchStylesheets';

/**
 * Extract CSS for the note's `.css` sidecar. Returns '' when no styles could
 * be extracted (the caller then skips writing the sidecar).
 */
export async function extractPageStyles(
  rawHtml: string,
  baseUrl: string,
  fetcher: UrlFetcher,
): Promise<string> {
  let stylesheets: string[] = [];
  try {
    stylesheets = await fetchExternalStylesheets(rawHtml, baseUrl, fetcher);
  } catch (error) {
    console.error('Failed to fetch external stylesheets:', error);
  }

  try {
    const computed = await extractComputedStyles(rawHtml, stylesheets);
    if (computed) return computed;
  } catch (error) {
    console.error('Computed style extraction failed; falling back to static extraction:', error);
  }

  return extractArticleStyles(rawHtml, stylesheets);
}
