// ============================================================================
// Data Models — port of src/core/models.py
// ============================================================================

export enum OutputFormat {
  IMAGES = 'images',
  PDF = 'pdf',
  CBZ = 'cbz',
}

export interface MangaInfo {
  manga_id: number | null;
  hash_id: string | null;
  title: string;
  alt_titles: string[];
  slug: string | null;
  rank: number | null;
  manga_type: string | null;
  poster_url: string | null;
  original_language: string | null;
  status: string | null;
  final_chapter: string;
  latest_chapter: string;
  start_date: string | null;
  end_date: string | null;
  rated_avg: number | null;
  rated_count: number | null;
  follows_total: number | null;
  is_nsfw: boolean;
  year: number | null;
  genres: string[];
  description: string;
}

export interface Chapter {
  chapter_id: number;
  number: string;
  title: string | null;
  volume: string | null;
  votes: number;
  group_name: string | null;
  pages_count: number;
}

export interface DownloadConfig {
  output_format: OutputFormat;
  keep_images: boolean;
  enable_logs: boolean;
  max_chapter_workers: number;
  max_image_workers: number;
  download_path: string;
  retry_count: number;
  retry_delay: number;
}

// ---------------------------------------------------------------------------
// Helper functions (ported from Python model methods)
// ---------------------------------------------------------------------------

/**
 * Return a filesystem-safe version of a manga title.
 * Port of MangaInfo.get_safe_title().
 */
export function getSafeTitle(title: string): string {
  const safe = title.replace(/[^a-zA-Z0-9 \-_]/g, '_');
  return safe.trim().slice(0, 100);
}

/**
 * Return a filesystem-safe chapter folder name.
 * Port of Chapter.get_safe_folder_name().
 * Format: Chapter_{number}_{title} (title truncated to 50 chars).
 */
export function getSafeFolderName(chapter: Chapter): string {
  let name = `Chapter_${chapter.number}`;
  if (chapter.title) {
    const safeTitle = chapter.title.replace(/[^a-zA-Z0-9 \-_]/g, '_');
    name += `_${safeTitle.slice(0, 50)}`;
  }
  return name;
}

/**
 * Return a human-readable chapter display name.
 * Port of Chapter.get_display_name().
 */
export function getChapterDisplayName(chapter: Chapter): string {
  let name = `Chapter ${chapter.number}`;
  if (chapter.title) {
    name += `: ${chapter.title}`;
  }
  return name;
}

/**
 * Parse a comix.to title URL and extract the manga code.
 * Port of ComixAPI.extract_manga_code().
 * Example: "https://comix.to/title/93q1r-the-summoner" → "93q1r"
 */
export function extractMangaCode(url: string): string {
  const parts = url.replace(/\/+$/, '').split('/');
  const last = parts[parts.length - 1] || parts[parts.length - 2];
  return last.split('-')[0];
}

/**
 * Parse a chapter href to extract chapter_id and chapter_number.
 * Port of the regex in ComixAPI.get_all_chapters().
 * Example: "/title/slug/12345-chapter-1" → { id: 12345, number: "1" }
 */
export function parseChapterHref(href: string): { id: number; number: string } | null {
  const m = href.match(/.*\/title\/[^/]+\/(\d+)-chapter-(.+)$/);
  if (!m) return null;
  return { id: parseInt(m[1], 10), number: m[2] };
}
