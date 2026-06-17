// ============================================================================
// Title-page content script — runs on https://comix.to/title/*
// Extracts manga info and chapter list from the DOM.
// ============================================================================

import { type MangaInfo, type Chapter, parseChapterHref } from '../core/models.js';
import { SELECTORS } from '../core/selectors.js';
import { debug, info, warn } from '../core/logger.js';

// ---------------------------------------------------------------------------
// Extract manga info from the embedded JSON blob
// ---------------------------------------------------------------------------

function extractMangaInfo(): MangaInfo | null {
  const scriptEl = document.querySelector(SELECTORS.initialData) as HTMLScriptElement | null;
  if (!scriptEl) {
    warn('Could not find script#initial-data on page');
    return null;
  }

  let jsonData: Record<string, unknown>;
  try {
    jsonData = JSON.parse(scriptEl.textContent ?? '{}');
  } catch (e) {
    warn('Failed to parse initial-data JSON:', e);
    return null;
  }

  // Find the manga detail query
  const queries = (jsonData.queries as Record<string, unknown>) ?? {};
  let mangaDetail: Record<string, unknown> | null = null;

  for (const [key, val] of Object.entries(queries)) {
    if (key.includes('manga') && key.includes('detail')) {
      mangaDetail = val as Record<string, unknown>;
      break;
    }
  }

  if (!mangaDetail) {
    warn('Could not find manga detail in initial-data. Keys:', Object.keys(queries));
    return null;
  }

  // Alt titles
  let altTitles: string[] = [];
  const rawAlt = mangaDetail.altTitles;
  if (Array.isArray(rawAlt)) {
    altTitles = rawAlt.filter((a): a is string => typeof a === 'string');
  } else if (typeof rawAlt === 'string') {
    altTitles = [rawAlt];
  }

  // Poster URL
  let posterUrl: string | null = null;
  const poster = mangaDetail.poster;
  if (poster && typeof poster === 'object') {
    posterUrl = (poster as Record<string, string>).large ?? (poster as Record<string, string>).medium ?? null;
  }

  // Genres
  const genres: string[] = [];
  const rawGenres = mangaDetail.genres;
  if (Array.isArray(rawGenres)) {
    for (const g of rawGenres) {
      if (typeof g === 'object' && g !== null && 'title' in g) {
        genres.push(String((g as Record<string, unknown>).title));
      } else if (typeof g === 'string') {
        genres.push(g);
      }
    }
  }

  return {
    manga_id: (mangaDetail.id as number) ?? null,
    hash_id: (mangaDetail.hid as string) ?? null,
    title: (mangaDetail.title as string) ?? 'Unknown',
    alt_titles: altTitles,
    slug: ((mangaDetail.url as string) ?? '').split('/').pop() ?? null,
    rank: (mangaDetail.rank as number) ?? null,
    manga_type: (mangaDetail.type as string) ?? null,
    poster_url: posterUrl,
    original_language: (mangaDetail.originalLanguage as string) ?? null,
    status: (mangaDetail.status as string) ?? null,
    final_chapter: String(mangaDetail.finalChapter ?? 0),
    latest_chapter: String(mangaDetail.latestChapter ?? 0),
    start_date: (mangaDetail.startDate as string) ?? null,
    end_date: (mangaDetail.endDate as string) ?? null,
    rated_avg: (mangaDetail.ratedAvg as number) ?? null,
    rated_count: (mangaDetail.ratedCount as number) ?? null,
    follows_total: (mangaDetail.followsTotal as number) ?? null,
    is_nsfw: mangaDetail.contentRating === 'nsfw',
    year: (mangaDetail.year as number) ?? null,
    genres,
    description: (mangaDetail.synopsis as string) ?? '',
  };
}

// ---------------------------------------------------------------------------
// Extract chapter list from the DOM
// ---------------------------------------------------------------------------

function extractChapters(): Chapter[] {
  const items = document.querySelectorAll(SELECTORS.chapterList.item);
  const chapters: Chapter[] = [];
  const seenIds = new Set<number>();

  for (const item of items) {
    const primary = item.querySelector(SELECTORS.chapterList.primary) as HTMLAnchorElement | null;
    if (!primary) continue;

    const href = primary.getAttribute('href');
    if (!href) continue;

    const parsed = parseChapterHref(href);
    if (!parsed) continue;

    // Deduplicate by chapter_id
    if (seenIds.has(parsed.id)) continue;
    seenIds.add(parsed.id);

    // Chapter label (number)
    const chLabel = item.querySelector(SELECTORS.chapterList.chapterLabel);
    const number = chLabel?.textContent?.trim() ?? parsed.number;

    // Chapter title
    const titleEl = item.querySelector(SELECTORS.chapterList.title);
    const title = titleEl?.textContent?.trim() ?? null;

    // Group / scanlator
    const groupEl = item.querySelector(SELECTORS.chapterList.group);
    let groupName: string | null = null;
    if (groupEl) {
      const span = groupEl.querySelector('span');
      groupName = span?.textContent?.trim() ?? groupEl.textContent?.trim() ?? null;
    }
    // Check if official
    const officialEl = item.querySelector(SELECTORS.chapterList.groupOfficial);
    if (!groupName && officialEl) {
      groupName = 'Official';
    }

    chapters.push({
      chapter_id: parsed.id,
      number,
      title,
      volume: null,
      votes: 0,
      group_name: groupName,
      pages_count: 0,
    });
  }

  // Reverse so oldest chapters come first (matching Python behavior)
  chapters.reverse();
  info(`Extracted ${chapters.length} chapters from DOM`);
  return chapters;
}

// ---------------------------------------------------------------------------
// Message listener — respond to popup requests
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // Ping — used by popup to check if content script is alive
  if (message.type === 'ping') {
    sendResponse({ type: 'pong' });
    return false;
  }

  if (message.type === 'get-manga-data') {
    debug('Content script received get-manga-data request');

    // If DOM isn't ready yet, wait for it
    if (document.readyState === 'loading') {
      debug('DOM still loading, waiting for DOMContentLoaded...');
      document.addEventListener('DOMContentLoaded', () => {
        handleMangaDataRequest(sendResponse);
      }, { once: true });
    } else {
      handleMangaDataRequest(sendResponse);
    }

    return true; // keep channel open for async response
  }

  return false;
});

function handleMangaDataRequest(sendResponse: (response: Record<string, unknown>) => void) {
  const manga = extractMangaInfo();
  if (!manga) {
    sendResponse({
      type: 'error',
      message: 'Could not extract manga info from this page. The page may not have fully loaded yet.',
    });
    return;
  }

  const chapters = extractChapters();
  sendResponse({
    type: 'manga-info',
    manga,
    chapters,
  });
}

info('Title content script ready on', window.location.href);
