// ============================================================================
// Configuration — chrome.storage.local wrapper
// Port of src/utils/config.py
// ============================================================================

import { OutputFormat, type DownloadConfig } from './models.js';
// Re-export for convenience
export type { DownloadConfig };

export const DEFAULT_CONFIG: DownloadConfig = {
  output_format: OutputFormat.IMAGES,
  keep_images: false,
  enable_logs: false,
  max_chapter_workers: 3,
  max_image_workers: 5,
  download_path: 'ComixDownloads',
  retry_count: 3,
  retry_delay: 2.0,
};

const STORAGE_KEY = 'comix_downloader_config';

// ---------------------------------------------------------------------------
// Storage abstraction — allows tests to inject a mock backend
// ---------------------------------------------------------------------------

export interface StorageBackend {
  get(key: string): Promise<Record<string, unknown>>;
  set(key: string, value: Record<string, unknown>): Promise<void>;
}

const chromeStorageBackend: StorageBackend = {
  get(key: string): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      chrome.storage.local.get([key], (result) => {
        resolve((result[key] as Record<string, unknown>) ?? {});
      });
    });
  },
  set(key: string, value: Record<string, unknown>): Promise<void> {
    return new Promise((resolve) => {
      chrome.storage.local.set({ [key]: value }, () => resolve());
    });
  },
};

let backend: StorageBackend = chromeStorageBackend;

/**
 * Replace the storage backend (for testing).
 */
export function setStorageBackend(mock: StorageBackend): void {
  backend = mock;
}

/**
 * Reset to the real chrome.storage backend.
 */
export function resetStorageBackend(): void {
  backend = chromeStorageBackend;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

async function getAll(): Promise<Record<string, unknown>> {
  return backend.get(STORAGE_KEY);
}

async function setAll(data: Record<string, unknown>): Promise<void> {
  return backend.set(STORAGE_KEY, data);
}

export async function getConfigValue<K extends keyof DownloadConfig>(
  key: K
): Promise<DownloadConfig[K]> {
  const stored = await getAll();
  return (stored[key] as DownloadConfig[K]) ?? DEFAULT_CONFIG[key];
}

export async function setConfigValue<K extends keyof DownloadConfig>(
  key: K,
  value: DownloadConfig[K]
): Promise<void> {
  const stored = await getAll();
  stored[key] = value;
  await setAll(stored);
}

export async function getDownloadConfig(): Promise<DownloadConfig> {
  const stored = await getAll();
  return { ...DEFAULT_CONFIG, ...stored };
}

export async function setDownloadConfig(config: DownloadConfig): Promise<void> {
  await setAll(config as unknown as Record<string, unknown>);
}

export async function resetConfig(): Promise<void> {
  await setAll({ ...DEFAULT_CONFIG } as unknown as Record<string, unknown>);
}
