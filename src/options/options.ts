// ============================================================================
// Options page — settings UI for the Comix Downloader extension.
// Persists settings via chrome.storage.local (core/config.ts).
// ============================================================================

import {
  getDownloadConfig,
  setDownloadConfig,
  setConfigValue,
  resetConfig,
  DEFAULT_CONFIG,
  type DownloadConfig,
} from '../core/config.js';
import { OutputFormat } from '../core/models.js';
import { info, error } from '../core/logger.js';

// ---------------------------------------------------------------------------
// DOM refs
// ---------------------------------------------------------------------------

const $ = (id: string) => document.getElementById(id)!;

const formatEl = $('output-format') as HTMLSelectElement;
const downloadPathEl = $('download-path') as HTMLInputElement;
const maxChapterWorkersEl = $('max-chapter-workers') as HTMLInputElement;
const maxImageWorkersEl = $('max-image-workers') as HTMLInputElement;
const retryCountEl = $('retry-count') as HTMLInputElement;
const retryDelayEl = $('retry-delay') as HTMLInputElement;
const keepImagesEl = $('keep-images') as HTMLInputElement;
const enableLogsEl = $('enable-logs') as HTMLInputElement;
const btnSave = $('btn-save');
const btnReset = $('btn-reset');
const statusEl = $('status');

// ---------------------------------------------------------------------------
// Load settings from storage
// ---------------------------------------------------------------------------

async function loadSettings(): Promise<void> {
  try {
    const config = await getDownloadConfig();

    formatEl.value = config.output_format;
    downloadPathEl.value = config.download_path;
    maxChapterWorkersEl.value = String(config.max_chapter_workers);
    maxImageWorkersEl.value = String(config.max_image_workers);
    retryCountEl.value = String(config.retry_count);
    retryDelayEl.value = String(config.retry_delay);
    keepImagesEl.checked = config.keep_images;
    enableLogsEl.checked = config.enable_logs;

    info('Options: loaded settings');
  } catch (e) {
    error('Options: failed to load settings:', e);
    showStatus('Failed to load settings.', 'error');
  }
}

// ---------------------------------------------------------------------------
// Save settings to storage
// ---------------------------------------------------------------------------

async function saveSettings(): Promise<void> {
  try {
    // Validate
    const maxChapterWorkers = parseInt(maxChapterWorkersEl.value, 10);
    const maxImageWorkers = parseInt(maxImageWorkersEl.value, 10);
    const retryCount = parseInt(retryCountEl.value, 10);
    const retryDelay = parseFloat(retryDelayEl.value);

    if (isNaN(maxChapterWorkers) || maxChapterWorkers < 1 || maxChapterWorkers > 10) {
      showStatus('Max Chapter Workers must be between 1 and 10.', 'error');
      return;
    }
    if (isNaN(maxImageWorkers) || maxImageWorkers < 1 || maxImageWorkers > 20) {
      showStatus('Max Image Workers must be between 1 and 20.', 'error');
      return;
    }
    if (isNaN(retryCount) || retryCount < 0 || retryCount > 10) {
      showStatus('Retry Count must be between 0 and 10.', 'error');
      return;
    }
    if (isNaN(retryDelay) || retryDelay < 0.5 || retryDelay > 30) {
      showStatus('Retry Delay must be between 0.5 and 30 seconds.', 'error');
      return;
    }

    const downloadPath = downloadPathEl.value.trim() || DEFAULT_CONFIG.download_path;

    const config: DownloadConfig = {
      output_format: formatEl.value as OutputFormat,
      download_path: downloadPath,
      max_chapter_workers: maxChapterWorkers,
      max_image_workers: maxImageWorkers,
      retry_count: retryCount,
      retry_delay: retryDelay,
      keep_images: keepImagesEl.checked,
      enable_logs: enableLogsEl.checked,
    };

    await setDownloadConfig(config);
    info('Options: settings saved');
    showStatus('Settings saved successfully!', 'success');
  } catch (e) {
    error('Options: failed to save settings:', e);
    showStatus('Failed to save settings.', 'error');
  }
}

// ---------------------------------------------------------------------------
// Reset to defaults
// ---------------------------------------------------------------------------

async function resetSettings(): Promise<void> {
  try {
    await resetConfig();
    await loadSettings();
    info('Options: settings reset to defaults');
    showStatus('Settings reset to defaults.', 'success');
  } catch (e) {
    error('Options: failed to reset settings:', e);
    showStatus('Failed to reset settings.', 'error');
  }
}

// ---------------------------------------------------------------------------
// Status message
// ---------------------------------------------------------------------------

function showStatus(message: string, type: 'success' | 'error'): void {
  statusEl.textContent = message;
  statusEl.className = `status ${type}`;

  // Auto-hide after 3 seconds
  setTimeout(() => {
    statusEl.className = 'status hidden';
  }, 3000);
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

btnSave.addEventListener('click', saveSettings);
btnReset.addEventListener('click', resetSettings);

loadSettings().catch((e) => {
  error('Options: init failed:', e);
});
