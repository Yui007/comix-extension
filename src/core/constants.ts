// ============================================================================
// Constants — default timeouts, user-agent, etc.
// ============================================================================

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36';

export const COMIX_DOMAINS = ['comix.to', 'comix.li', 'comix.st', 'comix.ws'] as const;

export const BASE_URL = 'https://comix.li';

export const DEFAULT_REFERER = `${BASE_URL}/`;

export const API_BASE_URL = `${BASE_URL}/api/v2`;

/** Check whether a hostname belongs to a supported Comix site. */
export function isComixHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return COMIX_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

// Timeouts (ms)
export const PAGE_LOAD_TIMEOUT = 30_000;
export const CHAPTER_ROW_TIMEOUT = 10_000;
export const IMAGE_READY_TIMEOUT = 15_000;
export const IMAGE_POLL_INTERVAL = 250;
export const MAX_PAGES_PER_CHAPTER = 500;
export const MAX_CHAPTER_PAGES = 200;
