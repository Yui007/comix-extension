// ============================================================================
// Logger — port of src/utils/logger.py
// Disabled by default; enable via config.enable_logs.
// ============================================================================

let loggingEnabled = false;

export function setupLogging(enable: boolean): void {
  loggingEnabled = enable;
}

export function isLoggingEnabled(): boolean {
  return loggingEnabled;
}

export function debug(...args: unknown[]): void {
  if (loggingEnabled) {
    console.debug('[comix]', ...args);
  }
}

export function info(...args: unknown[]): void {
  if (loggingEnabled) {
    console.info('[comix]', ...args);
  }
}

export function warn(...args: unknown[]): void {
  console.warn('[comix]', ...args);
}

export function error(...args: unknown[]): void {
  console.error('[comix]', ...args);
}
