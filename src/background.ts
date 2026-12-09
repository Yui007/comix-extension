// ============================================================================
// Background service worker — handles download orchestration
// Phase 2.2 + Phase 5: opens chapter tabs, collects images from reader
// content script, saves as Images/CBZ/PDF, reports per-image progress.
// ============================================================================

import { info, warn, error, debug } from './core/logger.js';
import { type Chapter, type MangaInfo, OutputFormat, getSafeTitle, getSafeFolderName } from './core/models.js';
import { type DownloadConfig } from './core/config.js';
import { retryWithBackoff } from './core/retry.js';
import { BASE_URL, COMIX_DOMAINS } from './core/constants.js';
// @ts-ignore — jszip uses export = which requires esModuleInterop (enabled in tsconfig)
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';

// ---------------------------------------------------------------------------
// Message types
// ---------------------------------------------------------------------------

interface StartDownloadMessage {
  type: 'start-download';
  manga: MangaInfo;
  chapters: Chapter[];
  format: OutputFormat;
  config: DownloadConfig;
}

interface ChapterImagesResponse {
  type: 'chapter-images' | 'error';
  images?: string[];
  pageCount?: number;
  message?: string;
}

// Offscreen is used only for single-image WebP→JPEG conversion
interface OffscreenConvertMessage {
  type: 'convert-image';
  dataUrl: string;
}

interface OffscreenConvertResponse {
  type: 'image-converted' | 'convert-error';
  jpegDataUrl?: string;
  message?: string;
}

type IncomingMessage = StartDownloadMessage;

// ---------------------------------------------------------------------------
// Download tracking
// ---------------------------------------------------------------------------

interface ActiveDownload {
  manga: MangaInfo;
  chapters: Chapter[];
  format: OutputFormat;
  config: DownloadConfig;
  completedImages: number;
  failedImages: number;
  totalImages: number;
  successfulChapters: number;
  failedChapters: number;
  abort: boolean;
}

let activeDownload: ActiveDownload | null = null;

// ---------------------------------------------------------------------------
// Message handler
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message: IncomingMessage, sender, sendResponse) => {
  switch (message.type) {
    case 'start-download': {
      handleStartDownload(message);
      sendResponse({ ok: true });
      return true;
    }

    default: {
      warn('Unknown message type:', (message as any).type);
      return false;
    }
  }
});

// ---------------------------------------------------------------------------
// Chapter URL builder
// ---------------------------------------------------------------------------

function buildChapterUrl(manga: MangaInfo, chapter: Chapter): string {
  const slug = manga.slug ?? String(manga.manga_id ?? '');
  return `${BASE_URL}/title/${slug}/${chapter.chapter_id}-chapter-${chapter.number}`;
}

// ---------------------------------------------------------------------------
// Open a chapter tab, wait for load, send get-chapter-images, collect result
// ---------------------------------------------------------------------------

async function fetchChapterImages(
  manga: MangaInfo,
  chapter: Chapter,
  config: DownloadConfig
): Promise<{ images: string[]; pageCount: number }> {
  const url = buildChapterUrl(manga, chapter);
  info(`Opening chapter tab: ${url}`);

  const tab = await chrome.tabs.create({ url, active: false });

  if (!tab.id) {
    throw new Error(`Failed to create tab for chapter ${chapter.number}`);
  }

  const tabId = tab.id;

  try {
    await waitForTabLoad(tabId, config);
    await sleep(500);

    const response = await sendMessageToTab<ChapterImagesResponse>(tabId, {
      type: 'get-chapter-images',
    });

    if (!response) {
      throw new Error(`No response from reader content script for chapter ${chapter.number}`);
    }

    if (response.type === 'error') {
      throw new Error(
        response.message ?? `Reader script error for chapter ${chapter.number}`
      );
    }

    if (!response.images || !response.pageCount) {
      throw new Error(`Invalid response from reader for chapter ${chapter.number}`);
    }

    info(`Chapter ${chapter.number}: got ${response.images.length}/${response.pageCount} images`);
    return { images: response.images, pageCount: response.pageCount };
  } finally {
    try {
      await chrome.tabs.remove(tabId);
    } catch {
      // Tab may already be closed — ignore
    }
  }
}

// ---------------------------------------------------------------------------
// Wait for a tab to reach 'complete' status
// ---------------------------------------------------------------------------

function waitForTabLoad(tabId: number, config: DownloadConfig): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error(`Tab ${tabId} load timed out`));
    }, config.retry_delay * 1000 * 10);

    function listener(id: number, changeInfo: chrome.tabs.TabChangeInfo) {
      if (id === tabId && changeInfo.status === 'complete') {
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);

    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError) {
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(listener);
        reject(new Error(`Tab ${tabId} not found: ${chrome.runtime.lastError.message}`));
        return;
      }
      if (tab.status === 'complete') {
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Send a message to a specific tab's content script
// ---------------------------------------------------------------------------

function sendMessageToTab<T>(tabId: number, message: Record<string, unknown>): Promise<T | null> {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        debug('Tab message error:', chrome.runtime.lastError.message);
        resolve(null);
        return;
      }
      resolve(response as T);
    });
  });
}

/**
 * Send a single-image conversion request to the offscreen document.
 */
function sendConvertToOffscreen(message: OffscreenConvertMessage): Promise<OffscreenConvertResponse | null> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        debug('Offscreen message error:', chrome.runtime.lastError.message);
        resolve(null);
        return;
      }
      resolve(response as OffscreenConvertResponse);
    });
  });
}

/**
 * Convert a WebP (or unknown format) data URL to JPEG via the offscreen document.
 * If the image is already JPEG or PNG, returns it unchanged.
 */
async function ensureJpegOrPng(dataUrl: string): Promise<Uint8Array> {
  const bytes = await imageToBytes(dataUrl);
  const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50;
  const isJpg = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
  if (isPng || isJpg) return bytes;

  // WebP or other — convert via offscreen canvas
  await createOffscreenDocument();
  const res = await sendConvertToOffscreen({ type: 'convert-image', dataUrl });
  if (!res || res.type === 'convert-error' || !res.jpegDataUrl) {
    warn('Offscreen image conversion failed, falling back to raw bytes:', res?.message);
    return bytes; // pdf-lib may fail but we tried
  }
  return imageToBytes(res.jpegDataUrl);
}

// ---------------------------------------------------------------------------
// Convert a data URL to a Uint8Array of raw image bytes
// ---------------------------------------------------------------------------

async function imageToBytes(imgUrl: string): Promise<Uint8Array> {
  if (imgUrl.startsWith('data:')) {
    const parts = imgUrl.split(',');
    const bstr = atob(parts[1]);
    const u8arr = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) {
      u8arr[i] = bstr.charCodeAt(i);
    }
    return u8arr;
  }

  // It's a network URL - fetch the bytes with retry and exponential backoff
  return retryWithBackoff(
    async () => {
      const res = await fetch(imgUrl);
      if (!res.ok) {
        throw new Error(`Failed to fetch image from URL: ${imgUrl} (${res.status} ${res.statusText})`);
      }
      const buffer = await res.arrayBuffer();
      return new Uint8Array(buffer);
    },
    `Fetch image from ${imgUrl.substring(0, 50)}...`,
    { maxRetries: 4, baseDelayMs: 1500 }
  );
}

function uint8ArrayToBase64(arr: Uint8Array): string {
  let binary = '';
  const len = arr.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary);
}

// ---------------------------------------------------------------------------
// Save images for a single chapter (IMAGES format)
// ---------------------------------------------------------------------------

async function saveChapterImages(
  manga: MangaInfo,
  chapter: Chapter,
  images: string[],
  config: DownloadConfig
): Promise<number> {
  const safeTitle = getSafeTitle(manga.title);
  const safeFolder = getSafeFolderName(chapter);
  const downloadPath = config.download_path || 'ComixDownloads';
  let saved = 0;

  for (let i = 0; i < images.length; i++) {
    if (activeDownload?.abort) break;

    const pageNum = i + 1;
    const filename = `${downloadPath}/${safeTitle}/${safeFolder}/page_${String(pageNum).padStart(3, '0')}.webp`;
    const dataUrl = images[i];

    try {
      // chrome.downloads.download natively supports HTTP/HTTPS and data URLs directly
      const downloadId = await chrome.downloads.download({
        url: dataUrl,
        filename,
        saveAs: false,
      });

      if (downloadId === undefined) {
        const lastError = chrome.runtime.lastError;
        throw new Error(lastError?.message ?? 'chrome.downloads.download returned undefined');
      }

      await waitForDownload(downloadId);
      saved++;
    } catch (e) {
      warn(`Failed to save page ${pageNum} of chapter ${chapter.number}:`, e);
    }
  }

  return saved;
}

// ---------------------------------------------------------------------------
// Save images as CBZ (ZIP archive)
// ---------------------------------------------------------------------------

async function saveChapterCBZ(
  manga: MangaInfo,
  chapter: Chapter,
  images: string[],
  config: DownloadConfig
): Promise<number> {
  const safeTitle = getSafeTitle(manga.title);
  const safeFolder = getSafeFolderName(chapter);
  const downloadPath = config.download_path || 'ComixDownloads';
  const filename = `${downloadPath}/${safeTitle}/${safeFolder}.cbz`;

  try {
    const zip = new JSZip();

    for (let i = 0; i < images.length; i++) {
      const pageNum = i + 1;
      const bytes = await imageToBytes(images[i]);
      // Detect extension from magic bytes
      const ext = getImageExtension(bytes);
      zip.file(`page_${String(pageNum).padStart(3, '0')}${ext}`, bytes);
    }

    // Add ComicInfo.xml metadata
    const comicInfo = buildComicInfoXml(manga, chapter, images.length);
    zip.file('ComicInfo.xml', comicInfo);

    // Generate zip as base64 data URL to avoid URL.createObjectURL in Service Worker
    const base64 = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
    const dataUrl = 'data:application/zip;base64,' + base64;

    const downloadId = await chrome.downloads.download({
      url: dataUrl,
      filename,
      saveAs: false,
    });

    if (downloadId === undefined) {
      const lastError = chrome.runtime.lastError;
      throw new Error(lastError?.message ?? 'chrome.downloads.download returned undefined');
    }

    await waitForDownload(downloadId);
    info(`CBZ saved: ${filename} (${images.length} pages)`);
    return images.length;
  } catch (e) {
    warn(`Failed to save CBZ for chapter ${chapter.number}:`, e);
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Save images as PDF — built directly in SW, offscreen only for WebP→JPEG
// ---------------------------------------------------------------------------

async function saveChapterPDF(
  manga: MangaInfo,
  chapter: Chapter,
  images: string[],
  config: DownloadConfig
): Promise<number> {
  const safeTitle = getSafeTitle(manga.title);
  const safeFolder = getSafeFolderName(chapter);
  const downloadPath = config.download_path || 'ComixDownloads';
  const filename = `${downloadPath}/${safeTitle}/${safeFolder}.pdf`;

  try {
    const pdfDoc = await PDFDocument.create();
    pdfDoc.setTitle(`${manga.title} — Chapter ${chapter.number}`);

    for (let i = 0; i < images.length; i++) {
      const pageNum = i + 1;
      try {
        const bytes = await ensureJpegOrPng(images[i]);
        const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50;

        const image = isPng
          ? await pdfDoc.embedPng(bytes)
          : await pdfDoc.embedJpg(bytes);

        const { width, height } = image.scale(1);
        const page = pdfDoc.addPage([width, height]);
        page.drawImage(image, { x: 0, y: 0, width, height });
      } catch (e) {
        warn(`PDF: skipping page ${pageNum} due to embed error:`, e);
      }
    }

    const pdfBytes = await pdfDoc.save();
    const base64 = uint8ArrayToBase64(pdfBytes);
    const dataUrl = 'data:application/pdf;base64,' + base64;

    const downloadId = await chrome.downloads.download({
      url: dataUrl,
      filename,
      saveAs: false,
    });

    if (downloadId === undefined) {
      const lastError = chrome.runtime.lastError;
      throw new Error(lastError?.message ?? 'chrome.downloads.download returned undefined');
    }

    await waitForDownload(downloadId);
    info(`PDF saved: ${filename} (${images.length} pages)`);
    return images.length;
  } catch (e) {
    warn(`Failed to save PDF for chapter ${chapter.number}:`, e);
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Offscreen document management
// ---------------------------------------------------------------------------

let offscreenDocumentPath: string | null = null;

async function createOffscreenDocument(): Promise<void> {
  // Check if already created
  if (offscreenDocumentPath) {
    try {
      const existing = await chrome.offscreen.hasDocument();
      if (existing) return;
    } catch {
      // fall through to create
    }
  }

  offscreenDocumentPath = 'offscreen/pdf.html';

  await chrome.offscreen.createDocument({
    url: offscreenDocumentPath,
    reasons: ['WORKERS' as chrome.offscreen.Reason],
    justification: 'Generate PDF from manga page images using pdf-lib',
  });

  // Small delay to let the offscreen script initialize
  await sleep(500);
}

// ---------------------------------------------------------------------------
// ComicInfo.xml builder (ported from Python formats/cbz.py)
// ---------------------------------------------------------------------------

function buildComicInfoXml(manga: MangaInfo, chapter: Chapter, pageCount: number): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="utf-8"?>');
  lines.push('<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">');

  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const chName = `Chapter ${chapter.number}${chapter.title ? ': ' + chapter.title : ''}`;
  lines.push(`  <Title>${esc(chName)}</Title>`);
  lines.push(`  <Series>${esc(manga.title)}</Series>`);

  if (manga.alt_titles.length > 0) {
    lines.push(`  <AlternateSeries>${esc(manga.alt_titles[0])}</AlternateSeries>`);
  }

  lines.push(`  <Number>${esc(chapter.number)}</Number>`);

  if (chapter.volume) {
    lines.push(`  <Volume>${esc(chapter.volume)}</Volume>`);
  }

  if (manga.description) {
    lines.push(`  <Summary>${esc(manga.description.slice(0, 2000))}</Summary>`);
  }

  if (manga.year) {
    lines.push(`  <Year>${manga.year}</Year>`);
  }

  if (chapter.group_name) {
    lines.push(`  <Publisher>${esc(chapter.group_name)}</Publisher>`);
  }

  if (manga.genres.length > 0) {
    lines.push(`  <Genre>${esc(manga.genres.slice(0, 10).join(', '))}</Genre>`);
  }

  lines.push(`  <PageCount>${pageCount}</PageCount>`);

  if (manga.original_language) {
    lines.push(`  <LanguageISO>${esc(manga.original_language)}</LanguageISO>`);
  }

  if (manga.manga_type) {
    const isManga = ['manga', 'manhwa', 'manhua'].includes(manga.manga_type.toLowerCase());
    lines.push(`  <Manga>${isManga ? 'Yes' : 'Unknown'}</Manga>`);
  }

  if (manga.rated_avg) {
    const rating = Math.min(5.0, Math.max(0.0, manga.rated_avg));
    lines.push(`  <CommunityRating>${rating.toFixed(1)}</CommunityRating>`);
  }

  if (manga.status) {
    lines.push(`  <SeriesStatus>${esc(manga.status.charAt(0).toUpperCase() + manga.status.slice(1))}</SeriesStatus>`);
  }

  if (manga.is_nsfw) {
    lines.push('  <AgeRating>Adults Only 18+</AgeRating>');
  }

  const hashOrId = manga.hash_id ?? manga.manga_id ?? '';
  const slug = manga.slug ?? '';
  lines.push(`  <Web>${BASE_URL}/title/${hashOrId}-${slug}</Web>`);

  lines.push('</ComicInfo>');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Detect image extension from magic bytes
// ---------------------------------------------------------------------------

function getImageExtension(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return '.png';
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return '.jpg';
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return '.gif';
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return '.webp';
  }
  return '.webp'; // default since reader extracts as webp
}

// ---------------------------------------------------------------------------
// Wait for a chrome.downloads entry to finish
// ---------------------------------------------------------------------------

function waitForDownload(downloadId: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      chrome.downloads.onChanged.removeListener(listener);
      reject(new Error(`Download ${downloadId} timed out`));
    }, 60_000);

    function listener(delta: chrome.downloads.DownloadDelta) {
      if (delta.id !== downloadId) return;

      if (delta.state?.current === 'complete') {
        clearTimeout(timeout);
        chrome.downloads.onChanged.removeListener(listener);
        resolve();
      } else if (delta.error) {
        clearTimeout(timeout);
        chrome.downloads.onChanged.removeListener(listener);
        reject(new Error(`Download error: ${delta.error.current}`));
      }
    }

    chrome.downloads.onChanged.addListener(listener);
  });
}

// ---------------------------------------------------------------------------
// Download orchestration
// ---------------------------------------------------------------------------

async function handleStartDownload(msg: StartDownloadMessage) {
  if (activeDownload) {
    warn('Download already in progress — ignoring new request');
    return;
  }

  activeDownload = {
    manga: msg.manga,
    chapters: msg.chapters,
    format: msg.format,
    config: msg.config,
    completedImages: 0,
    failedImages: 0,
    totalImages: 0,
    successfulChapters: 0,
    failedChapters: 0,
    abort: false,
  };

  info(`Starting download: ${msg.manga.title} — ${msg.chapters.length} chapters as ${msg.format}`);

  let totalImagesEstimate = 0;

  for (const chapter of msg.chapters) {
    if (activeDownload.abort) break;

    const chapterName = `Chapter ${chapter.number}`;
    broadcastProgress(0, totalImagesEstimate, chapterName);

    try {
      const result = await retryWithBackoff(
        () => fetchChapterImages(msg.manga, chapter, msg.config),
        `Chapter ${chapter.number}`,
        { maxRetries: msg.config.retry_count, baseDelayMs: msg.config.retry_delay * 1000 }
      );

      totalImagesEstimate += result.images.length;

      // Save based on format
      let saved = 0;
      switch (msg.format) {
        case OutputFormat.IMAGES:
          saved = await saveChapterImages(msg.manga, chapter, result.images, msg.config);
          break;
        case OutputFormat.CBZ:
          saved = await saveChapterCBZ(msg.manga, chapter, result.images, msg.config);
          break;
        case OutputFormat.PDF:
          saved = await saveChapterPDF(msg.manga, chapter, result.images, msg.config);
          break;
      }

      activeDownload.completedImages += saved;
      activeDownload.failedImages += result.images.length - saved;
      activeDownload.successfulChapters++;
      info(`Chapter ${chapter.number}: saved ${result.images.length} images as ${msg.format}`);
    } catch (e) {
      error(`Chapter ${chapter.number} failed:`, e);
      activeDownload.failedChapters++;
      activeDownload.failedImages += chapter.pages_count || 0;
      broadcastError(`Chapter ${chapter.number}: ${e}`);
    }

    broadcastProgress(
      activeDownload.completedImages,
      totalImagesEstimate,
      chapterName
    );
  }

  broadcastComplete(activeDownload.successfulChapters, activeDownload.failedChapters);
  activeDownload = null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function broadcastProgress(completed: number, total: number, chapterName: string) {
  if (!activeDownload) return;
  chrome.runtime.sendMessage({
    type: 'download-progress',
    completed,
    total,
    chapterName,
  }).catch(() => {
    // popup may be closed — ignore
  });
}

function broadcastComplete(successful: number, failed: number) {
  if (!activeDownload) return;
  chrome.runtime.sendMessage({
    type: 'download-complete',
    successful,
    failed,
  }).catch(() => {});
}

function broadcastError(message: string) {
  if (!activeDownload) return;
  chrome.runtime.sendMessage({
    type: 'download-error',
    message,
  }).catch(() => {});
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Declarative Net Request Rules
// ---------------------------------------------------------------------------

async function setupRefererRule() {
  // CDN resource types covered — both image loads and XHR/fetch
  const cdnResourceTypes = [
    'xmlhttprequest' as chrome.declarativeNetRequest.ResourceType,
    'image' as chrome.declarativeNetRequest.ResourceType,
    'media' as chrome.declarativeNetRequest.ResourceType,
    'other' as chrome.declarativeNetRequest.ResourceType,
  ];

  const rules: chrome.declarativeNetRequest.Rule[] = [];
  let nextRuleId = 1001;

  // One rule set per site origin so Referer/Origin/CORS match the page the
  // content script runs on. The global fallback keeps service-worker fetches
  // working (its initiator is the extension, not a site domain).
  const addRulesFor = (
    origin: string,
    priority: number,
    initiatorDomains?: string[],
  ) => {
    const spoofRequestHeaders = [
      {
        header: 'Referer',
        operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
        value: `${origin}/`,
      },
      {
        header: 'Origin',
        operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
        value: origin,
      },
    ];

    // CORS response headers: allow the content script to read cross-origin
    // CDN responses via fetch()
    const corsResponseHeaders = [
      {
        header: 'Access-Control-Allow-Origin',
        operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
        value: origin,
      },
      {
        header: 'Access-Control-Allow-Credentials',
        operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
        value: 'true',
      },
    ];

    const scoped = initiatorDomains ? { initiatorDomains } : {};

    rules.push(
      // wowpic CDN — modify both request and response headers
      {
        id: nextRuleId++,
        priority,
        action: {
          type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
          requestHeaders: spoofRequestHeaders,
          responseHeaders: corsResponseHeaders,
        },
        condition: {
          urlFilter: '*wowpic*',
          resourceTypes: cdnResourceTypes,
          ...scoped,
        },
      },
      // any *.store domain (catches dynamic CDN subdomains)
      {
        id: nextRuleId++,
        priority,
        action: {
          type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
          requestHeaders: spoofRequestHeaders,
          responseHeaders: corsResponseHeaders,
        },
        condition: {
          urlFilter: '*://*.store/*',
          resourceTypes: cdnResourceTypes,
          ...scoped,
        },
      },
      // the site itself — spoof request headers only (no CORS needed)
      {
        id: nextRuleId++,
        priority,
        action: {
          type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
          requestHeaders: spoofRequestHeaders,
        },
        condition: {
          urlFilter: new URL(origin).hostname,
          resourceTypes: cdnResourceTypes,
          ...scoped,
        },
      },
    );
  };

  for (const domain of COMIX_DOMAINS) {
    addRulesFor(`https://${domain}`, 2, [domain]);
  }
  addRulesFor(BASE_URL, 1);

  const removeRuleIds = Array.from(
    { length: COMIX_DOMAINS.length * 3 + 3 },
    (_, i) => 1001 + i,
  );

  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds,
      addRules: rules,
    });
    info('DNR request spoof + CORS response rules registered successfully.');
  } catch (err) {
    error('Failed to register DNR rules:', err);
  }
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

info('Background service worker started');
setupRefererRule().catch((err) => error('Failed to setup DNR rules:', err));
