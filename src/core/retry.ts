// ============================================================================
// Retry — async retry with exponential backoff
// Port of src/utils/retry.py
// ============================================================================

import { debug, warn } from './logger.js';

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
}

/**
 * Execute an async function with exponential backoff retry.
 *
 * @param fn       Async function to retry.
 * @param label    Human-readable label for logging.
 * @param options  Retry options.
 * @returns        The function's return value.
 * @throws         The last error if all retries are exhausted.
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  label: string,
  options: RetryOptions = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? 3;
  const baseDelay = options.baseDelayMs ?? 2000;

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      if (attempt < maxRetries) {
        const delay = baseDelay * Math.pow(2, attempt);
        warn(`${label} — attempt ${attempt + 1}/${maxRetries + 1} failed: ${e}. Retrying in ${delay}ms...`);
        await sleep(delay);
      } else {
        warn(`${label} — all ${maxRetries + 1} attempts failed: ${e}`);
      }
    }
  }

  throw lastError;
}

/**
 * Sleep for the given number of milliseconds.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
