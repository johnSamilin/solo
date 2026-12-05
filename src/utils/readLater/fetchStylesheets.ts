// Fetches external stylesheets referenced by a saved page (#83).
//
// `fetchUrl` is available on every platform (Electron IPC, Android bridge,
// stub), so stylesheet fetching lives in shared renderer code — no native
// changes needed. Results are inlined into the measurement document by the
// computed-styles pipeline and fed to the static fallback extractor.

export type UrlFetcher = (url: string) => Promise<{ success: boolean; content?: string; error?: string }>;

const MAX_STYLESHEETS = 6;
const MAX_STYLESHEET_LENGTH = 200_000;

/**
 * Resolve `<link rel="stylesheet" href>` URLs against the page URL and fetch
 * their CSS. Failures are non-fatal: whatever could be fetched is returned.
 */
export async function fetchExternalStylesheets(
  rawHtml: string,
  baseUrl: string,
  fetcher: UrlFetcher,
): Promise<string[]> {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, 'text/html');

  const urls: string[] = [];
  doc.querySelectorAll('link[rel~="stylesheet"][href]').forEach((link) => {
    const href = (link.getAttribute('href') || '').trim();
    if (!href) return;
    try {
      const resolved = new URL(href, baseUrl);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return;
      const key = resolved.toString();
      if (!urls.includes(key)) urls.push(key);
    } catch {
      // Unresolvable href — skip.
    }
  });

  const limited = urls.slice(0, MAX_STYLESHEETS);
  const results = await Promise.allSettled(limited.map((url) => fetcher(url)));

  const sheets: string[] = [];
  results.forEach((result, index) => {
    if (result.status !== 'fulfilled' || !result.value.success) {
      console.warn('Failed to fetch stylesheet:', limited[index], result.status === 'rejected' ? result.reason : result.value.error);
      return;
    }
    const content = result.value.content;
    if (content && content.length <= MAX_STYLESHEET_LENGTH) {
      sheets.push(content);
    }
  });
  return sheets;
}
