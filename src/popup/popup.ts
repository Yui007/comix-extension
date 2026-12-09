// ============================================================================
// Popup logic — auto-scan active tab, chapter selection, download trigger
// ============================================================================

import { OutputFormat, type Chapter, type MangaInfo } from '../core/models.js';
import { getDownloadConfig, type DownloadConfig } from '../core/config.js';
import { debug, info, warn, error } from '../core/logger.js';
import { isComixHost } from '../core/constants.js';

// ---------------------------------------------------------------------------
// DOM refs
// ---------------------------------------------------------------------------

const $ = (sel: string) => document.getElementById(sel)!;

const loadingEl = $('loading');
const errorViewEl = $('error-view');
const errorMsgEl = $('error-message');
const mainViewEl = $('main-view');
const mangaCoverEl = $('manga-cover') as HTMLImageElement;
const mangaTitleEl = $('manga-title');
const mangaAltTitlesEl = $('manga-alt-titles');
const mangaChaptersCountEl = $('manga-chapters-count');
const mangaStatusEl = $('manga-status');
const chapterListEl = $('chapter-list');
const chapterCountEl = $('chapter-count');
const chapterFilterEl = $('chapter-filter') as HTMLInputElement;
const btnSelectAll = $('btn-select-all');
const btnSelectNone = $('btn-select-none');
const btnDownload = $('btn-download') as HTMLButtonElement;
const btnDownloadText = $('btn-download-text');
const progressAreaEl = $('progress-area');
const progressFillEl = $('progress-fill');
const progressTextEl = $('progress-text');

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface PopupState {
  manga: MangaInfo | null;
  chapters: Chapter[];
  selectedIds: Set<number>;
  selectedFormat: OutputFormat;
  isDownloading: boolean;
}

const state: PopupState = {
  manga: null,
  chapters: [],
  selectedIds: new Set(),
  selectedFormat: OutputFormat.IMAGES,
  isDownloading: false,
};

// ---------------------------------------------------------------------------
// Messaging with content script / background
// ---------------------------------------------------------------------------

interface ContentResponse {
  type: 'manga-info' | 'chapter-list' | 'error';
  manga?: MangaInfo;
  chapters?: Chapter[];
  message?: string;
}

/**
 * Send a message to the content script in the active tab.
 * Returns the response or null if no content script is attached.
 */
function sendToTab(msg: Record<string, unknown>): Promise<ContentResponse | null> {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (!tab?.id) {
        resolve(null);
        return;
      }
      chrome.tabs.sendMessage(tab.id, msg, (response) => {
        if (chrome.runtime.lastError) {
          debug('No content script on tab:', chrome.runtime.lastError.message);
          resolve(null);
          return;
        }
        resolve(response ?? null);
      });
    });
  });
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

function showLoading() {
  loadingEl.classList.remove('hidden');
  errorViewEl.classList.add('hidden');
  mainViewEl.classList.add('hidden');
}

function showError(msg: string) {
  loadingEl.classList.add('hidden');
  errorViewEl.classList.remove('hidden');
  mainViewEl.classList.add('hidden');
  errorMsgEl.textContent = msg;
}

function showMain() {
  loadingEl.classList.add('hidden');
  errorViewEl.classList.add('hidden');
  mainViewEl.classList.remove('hidden');
}

function updateDownloadButton() {
  const count = state.selectedIds.size;
  if (state.isDownloading) {
    btnDownload.disabled = true;
    btnDownloadText.textContent = 'Downloading…';
  } else if (count === 0) {
    btnDownload.disabled = true;
    btnDownloadText.textContent = 'Select chapters to download';
  } else {
    btnDownload.disabled = false;
    btnDownloadText.textContent = `Download ${count} chapter${count > 1 ? 's' : ''} as ${state.selectedFormat.toUpperCase()}`;
  }
}

function updateProgress(fraction: number, text: string) {
  progressAreaEl.classList.remove('hidden');
  progressFillEl.style.width = `${Math.round(fraction * 100)}%`;
  progressTextEl.textContent = text;
}

// ---------------------------------------------------------------------------
// Render manga info
// ---------------------------------------------------------------------------

function renderMangaInfo(manga: MangaInfo) {
  mangaCoverEl.src = manga.poster_url ?? '';
  mangaCoverEl.onerror = () => {
    mangaCoverEl.style.display = 'none';
  };
  mangaCoverEl.style.display = manga.poster_url ? 'block' : 'none';

  mangaTitleEl.textContent = manga.title;
  mangaTitleEl.title = manga.title;

  const alt = manga.alt_titles.filter((a) => a !== manga.title).join(' · ');
  mangaAltTitlesEl.textContent = alt;
  mangaAltTitlesEl.title = alt;

  mangaChaptersCountEl.textContent = `Ch. ${manga.final_chapter}`;
  mangaStatusEl.textContent = manga.status ?? '';
}

// ---------------------------------------------------------------------------
// Render chapter list
// ---------------------------------------------------------------------------

function renderChapterList(filterText = '') {
  chapterListEl.innerHTML = '';

  const filtered = state.chapters.filter((ch) => {
    if (!filterText) return true;
    const q = filterText.toLowerCase();
    return (
      ch.number.toLowerCase().includes(q) ||
      (ch.title?.toLowerCase().includes(q) ?? false)
    );
  });

  for (const ch of filtered) {
    const item = document.createElement('div');
    item.className = 'chapter-item' + (state.selectedIds.has(ch.chapter_id) ? ' selected' : '');
    item.dataset.chId = String(ch.chapter_id);

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.selectedIds.has(ch.chapter_id);
    checkbox.addEventListener('change', () => toggleChapter(ch.chapter_id, checkbox.checked));

    const num = document.createElement('span');
    num.className = 'ch-num';
    num.textContent = `Ch. ${ch.number}`;

    const title = document.createElement('span');
    title.className = 'ch-title';
    title.textContent = ch.title ?? `Chapter ${ch.number}`;
    title.title = ch.title ?? '';

    const group = document.createElement('span');
    group.className = 'ch-group';
    group.textContent = ch.group_name ?? '';

    item.append(checkbox, num, title, group);

    // clicking the row toggles the checkbox (but not when clicking the checkbox itself)
    item.addEventListener('click', (e) => {
      if (e.target === checkbox) return;
      checkbox.checked = !checkbox.checked;
      toggleChapter(ch.chapter_id, checkbox.checked);
    });

    chapterListEl.appendChild(item);
  }

  chapterCountEl.textContent = `${filtered.length} / ${state.chapters.length} chapters`;
}

function toggleChapter(id: number, selected: boolean) {
  if (selected) {
    state.selectedIds.add(id);
  } else {
    state.selectedIds.delete(id);
  }
  // Update row highlight without full re-render
  const row = chapterListEl.querySelector(`.chapter-item[data-ch-id="${id}"]`);
  if (row) {
    row.classList.toggle('selected', selected);
  }
  updateDownloadButton();
}

// ---------------------------------------------------------------------------
// Chapter range helpers
// ---------------------------------------------------------------------------

function selectAllVisible() {
  const visible = chapterListEl.querySelectorAll('.chapter-item');
  for (const row of visible) {
    const id = Number(row.getAttribute('data-ch-id'));
    state.selectedIds.add(id);
    (row.querySelector('input[type="checkbox"]') as HTMLInputElement).checked = true;
    row.classList.add('selected');
  }
  updateDownloadButton();
}

function selectNoneVisible() {
  const visible = chapterListEl.querySelectorAll('.chapter-item');
  for (const row of visible) {
    const id = Number(row.getAttribute('data-ch-id'));
    state.selectedIds.delete(id);
    (row.querySelector('input[type="checkbox"]') as HTMLInputElement).checked = false;
    row.classList.remove('selected');
  }
  updateDownloadButton();
}

// ---------------------------------------------------------------------------
// Format selection
// ---------------------------------------------------------------------------

function initFormatButtons() {
  const buttons = document.querySelectorAll('.format-btn');
  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      buttons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.selectedFormat = btn.getAttribute('data-format') as OutputFormat;
      updateDownloadButton();
    });
  });
}

// ---------------------------------------------------------------------------
// Download flow
// ---------------------------------------------------------------------------

async function startDownload() {
  if (state.selectedIds.size === 0 || state.isDownloading) return;

  const selectedChapters = state.chapters.filter((ch) => state.selectedIds.has(ch.chapter_id));
  if (selectedChapters.length === 0) return;

  state.isDownloading = true;
  updateDownloadButton();
  updateProgress(0, 'Starting download…');

  const config = await getDownloadConfig();

  // Send to background service worker
  chrome.runtime.sendMessage(
    {
      type: 'start-download',
      manga: state.manga,
      chapters: selectedChapters,
      format: state.selectedFormat,
      config,
    },
    (response) => {
      if (chrome.runtime.lastError) {
        error('Failed to send download message:', chrome.runtime.lastError.message);
        state.isDownloading = false;
        updateDownloadButton();
        return;
      }
      info('Download started:', response);
    }
  );
}

// ---------------------------------------------------------------------------
// Listen for progress updates from background
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message) => {
  switch (message.type) {
    case 'download-progress': {
      const { completed, total, chapterName } = message;
      const frac = total > 0 ? completed / total : 0;
      updateProgress(frac, `Downloading ${chapterName}… (${completed}/${total})`);
      break;
    }
    case 'download-complete': {
      state.isDownloading = false;
      updateDownloadButton();
      const { successful, failed } = message;
      updateProgress(
        1,
        `Done — ${successful} succeeded${failed > 0 ? `, ${failed} failed` : ''}`
      );
      break;
    }
    case 'download-error': {
      // Per-chapter error — don't stop the overall download, just show the error
      updateProgress(0, `Error: ${message.message}`);
      break;
    }
  }
});

// ---------------------------------------------------------------------------
// URL validation
// ---------------------------------------------------------------------------

/** Check whether a URL is a supported Comix manga title page */
function isComixTitlePage(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (!isComixHost(parsed.hostname)) {
      return false;
    }
    // Title page: /title/<slug> but NOT /title/<slug>/<chapter-id>-chapter-...
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return false;
    if (parts[0] !== 'title') return false;
    // Must have exactly 2 path segments (/title/slug) to be a title page (not chapter)
    if (parts.length !== 2) return false;
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Tab URL helper
// ---------------------------------------------------------------------------

/** Get the active tab */
function getActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(tabs[0]);
    });
  });
}

// ---------------------------------------------------------------------------
// Content script injection + messaging
// ---------------------------------------------------------------------------

/**
 * Ensure the title content script is available in the given tab.
 * If the content script isn't responding, reload the tab so Chrome injects it.
 */
async function ensureContentScriptInjected(tabId: number): Promise<void> {
  // Try to ping the content script first
  const pinged = await new Promise<boolean>((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: 'ping' }, () => {
      resolve(!chrome.runtime.lastError);
    });
  });
  if (pinged) {
    debug('Content script already running in tab');
    return;
  }

  // Content script not running — reload the tab so Chrome injects it
  // (manifest-declared content scripts are only injected on page load)
  debug('Content script not detected, reloading tab...');
  showLoading();

  await new Promise<void>((resolve) => {
    chrome.tabs.reload(tabId, {}, () => resolve());
  });

  // Wait for the tab to finish loading
  await new Promise<void>((resolve) => {
    function listener(id: number, changeInfo: chrome.tabs.TabChangeInfo) {
      if (id === tabId && changeInfo.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
    // Safety timeout in case the event doesn't fire
    setTimeout(resolve, 10_000);
  });

  // Wait a bit more for the content script to initialize
  await new Promise((r) => setTimeout(r, 500));

  debug('Tab reloaded, content script should now be injected');
}

// ---------------------------------------------------------------------------
// Init — auto-scan active tab
// ---------------------------------------------------------------------------

async function init() {
  showLoading();
  initFormatButtons();
  updateDownloadButton();

  // First check: is the active tab actually on a comix.to title page?
  const tab = await getActiveTab();
  const tabUrl = tab?.url;
  debug('Active tab URL:', tabUrl);

  if (!isComixTitlePage(tabUrl)) {
    showError(
      'Not on a Comix page.\nNavigate to a manga title page and try again.'
    );
    return;
  }

  if (!tab?.id) {
    showError('Could not determine the active tab.');
    return;
  }

  // Ensure content script is available (reloads tab if needed — handles case
  // where page was loaded before extension was installed/reloaded)
  await ensureContentScriptInjected(tab.id);

  // Try to get manga data from the content script, with retries.
  let response: ContentResponse | null = null;
  const maxRetries = 3;
  const retryDelayMs = 500;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    debug(`Sending get-manga-data (attempt ${attempt}/${maxRetries})`);
    response = await sendToTab({ type: 'get-manga-data' });

    if (response && response.type !== 'error') {
      break; // success
    }

    if (attempt < maxRetries) {
      debug(`Attempt ${attempt} failed, retrying in ${retryDelayMs}ms...`);
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }
  }

  if (!response || response.type === 'error') {
    showError(
      response?.message ??
        'Could not connect to page.\nThe content script may not have loaded. Try refreshing the page and opening the extension again.'
    );
    return;
  }

  if (response.type !== 'manga-info' || !response.manga) {
    showError('Unexpected response from page.');
    return;
  }

  state.manga = response.manga;
  state.chapters = response.chapters ?? [];

  renderMangaInfo(state.manga);
  renderChapterList();
  showMain();

  info(`Loaded: ${state.manga.title} (${state.chapters.length} chapters)`);

  // Event listeners
  btnSelectAll.addEventListener('click', selectAllVisible);
  btnSelectNone.addEventListener('click', selectNoneVisible);
  chapterFilterEl.addEventListener('input', () => {
    renderChapterList(chapterFilterEl.value);
  });
  btnDownload.addEventListener('click', startDownload);
}

init().catch((err) => {
  error('Popup init failed:', err);
  showError(`Unexpected error: ${err.message}`);
});
