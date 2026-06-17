// ============================================================================
// Sanitize — filesystem-safe string helpers
// ============================================================================

/**
 * Remove characters that are unsafe for file/family names on Windows/macOS/Linux.
 * Keeps alphanumeric, spaces, hyphens, underscores. Replaces everything else with '_'.
 */
export function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9 \-_]/g, '_').trim();
}

/**
 * Sanitize and truncate a string for use as a folder name.
 */
export function sanitizeFolderName(name: string, maxLength = 100): string {
  return sanitizeFilename(name).slice(0, maxLength);
}
