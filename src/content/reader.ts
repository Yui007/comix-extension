// ============================================================================
// Reader-page content script — runs on https://comix.to/title/*/*-chapter-*
// Extracts image data from each page of a chapter.
//
// Message protocol:
//   Incoming: { type: 'get-chapter-images' }
//   Response:  { type: 'chapter-images', images: string[], pageCount: number }
//              { type: 'error', message: string }
//
// Port of src/api/comix.py → get_chapter_images()
// ============================================================================

import { SELECTORS } from '../core/selectors.js';
import { debug, info, warn, error } from '../core/logger.js';

// ---------------------------------------------------------------------------
// Wait helpers
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wait for `.rpage-page` elements to appear in the DOM.
 * Returns the page count, or 0 if timeout.
 */
async function waitForPages(timeoutMs = 30_000): Promise<number> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const count = document.querySelectorAll(SELECTORS.reader.page).length;
    if (count > 0) return count;
    await sleep(500);
  }
  return 0;
}

/**
 * Wait for a specific page to finish rendering.
 * Returns the extracted data URL, or null on timeout.
 */
async function waitForPageReady(pageNum: number, timeoutMs = 15_000): Promise<string | null> {
  const start = Date.now();
  let scrolled = false;
  while (Date.now() - start < timeoutMs) {
    const el = document.querySelector(SELECTORS.reader.pageByNumber(pageNum)) as HTMLElement | null;
    if (!el) {
      await sleep(250);
      continue;
    }

    // Ensure page is scrolled into view to trigger render/decryption
    if (!scrolled) {
      el.scrollIntoView({ behavior: 'instant', block: 'center' });
      scrolled = true;
      await sleep(150); // wait for rendering to trigger after scroll
      continue;
    }

    // Check if still loading
    if (el.classList.contains('is-loading')) {
      await sleep(250);
      continue;
    }

    // Try canvas first
    const canvas = el.querySelector(SELECTORS.reader.canvas) as HTMLCanvasElement | null;
    if (canvas && canvas.width > 0 && canvas.height > 0) {
      try {
        return canvas.toDataURL('image/jpeg', 0.92);
      } catch (e) {
        debug(`Page ${pageNum}: canvas.toDataURL failed (will try img fallback):`, e);
      }
    }

    // Try img element
    const img = el.querySelector(SELECTORS.reader.image) as HTMLImageElement | null;
    if (img && img.src && img.complete && img.naturalWidth > 0) {
      // Try canvas first (works for non-tainted images)
      try {
        const offscreen = document.createElement('canvas');
        offscreen.width = img.naturalWidth || img.width;
        offscreen.height = img.naturalHeight || img.height;
        const ctx = offscreen.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          return offscreen.toDataURL('image/jpeg', 0.92);
        }
      } catch (e) {
        debug(`Page ${pageNum}: canvas conversion failed (tainted), trying authenticated fetch:`, e);
      }

      // Canvas tainted (cross-origin image) — fetch from within the page context
      // where cookies and the correct Origin/Referer are automatically included.
      if (!img.src.startsWith('blob:') && !img.src.startsWith('data:')) {
        try {
          const res = await fetch(img.src, { credentials: 'include' });
          if (res.ok) {
            const blob = await res.blob();
            return await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result as string);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
          } else {
            warn(`Page ${pageNum}: authenticated fetch returned ${res.status} for ${img.src}`);
          }
        } catch (e) {
          warn(`Page ${pageNum}: authenticated fetch failed:`, e);
        }
      }

      // Last resort: return the raw src URL (may fail in offscreen context)
      debug(`Page ${pageNum}: falling back to raw src URL`);
      return img.src;
    }

    await sleep(250);
  }

  return null; // timeout
}

// ---------------------------------------------------------------------------
// Main extraction
// ---------------------------------------------------------------------------

async function extractChapterImages(): Promise<{ images: string[]; pageCount: number }> {
  info('Starting chapter image extraction on', window.location.href);

  // Wait for pages to appear
  const pageCount = await waitForPages();
  if (pageCount === 0) {
    throw new Error('No .rpage-page elements found — page may not have loaded yet.');
  }
  info(`Chapter has ${pageCount} pages`);

  // Wait for first page to begin rendering (cold-start avoidance)
  await waitForPageReady(1, 15_000);

  const images: string[] = [];

  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
    // Scroll page into view to trigger lazy render
    const el = document.querySelector(SELECTORS.reader.pageByNumber(pageNum));
    if (el) {
      el.scrollIntoView({ behavior: 'instant', block: 'center' });
    }

    // Small delay after scroll to let rendering start
    await sleep(100);

    const dataUrl = await waitForPageReady(pageNum);
    if (dataUrl) {
      images.push(dataUrl);
      debug(`Page ${pageNum}/${pageCount} extracted (${dataUrl.length} chars)`);
    } else {
      warn(`Page ${pageNum}/${pageCount} timed out — skipping`);
    }
  }

  info(`Extracted ${images.length}/${pageCount} page images`);
  return { images, pageCount };
}

// ---------------------------------------------------------------------------
// Message listener
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'get-chapter-images') {
    info('Received get-chapter-images request');

    extractChapterImages()
      .then(({ images, pageCount }) => {
        sendResponse({ type: 'chapter-images', images, pageCount });
      })
      .catch((err) => {
        error('Image extraction failed:', err);
        sendResponse({ type: 'error', message: String(err) });
      });

    return true; // keep channel open for async
  }

  return false;
});

info('Reader content script ready on', window.location.href);
