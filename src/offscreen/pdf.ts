// ============================================================================
// Offscreen PDF document — receives image data URLs from background service
// worker, creates a PDF using pdf-lib, returns the PDF bytes.
//
// Message protocol:
//   Incoming: { type: 'create-pdf', images: string[], title: string }
//   Response:  { type: 'pdf-created', pdfBytes: number[] }
//              { type: 'pdf-error', message: string }
// ============================================================================

import { PDFDocument, rgb } from 'pdf-lib';
import { retryWithBackoff } from '../core/retry.js';

interface CreatePdfMessage {
  type: 'create-pdf';
  images: string[];
  title: string;
}

interface PdfCreatedResponse {
  type: 'pdf-created';
  pdfBytes: number[];
}

interface PdfErrorResponse {
  type: 'pdf-error';
  message: string;
}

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

async function getPdfCompatibleImage(bytes: Uint8Array, pdfDoc: PDFDocument) {
  // Detect PNG/JPG from magic bytes
  const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50;
  const isJpg = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;

  if (isPng) {
    try {
      return await pdfDoc.embedPng(bytes);
    } catch (e) {
      console.warn('Failed to embed PNG directly, falling back to canvas:', e);
    }
  } else if (isJpg) {
    try {
      return await pdfDoc.embedJpg(bytes);
    } catch (e) {
      console.warn('Failed to embed JPEG directly, falling back to canvas:', e);
    }
  }

  // WEBP or other formats: convert to JPEG via Canvas
  const blob = new Blob([bytes.buffer as ArrayBuffer]);
  const blobUrl = URL.createObjectURL(blob);

  try {
    const img = new Image();
    img.src = blobUrl;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to load image for PDF conversion'));
    });

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to get 2D context for PDF conversion');
    }
    ctx.drawImage(img, 0, 0);

    const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.9);
    const jpegBytes = await imageToBytes(jpegDataUrl);
    return await pdfDoc.embedJpg(jpegBytes);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

async function createPdf(images: string[], title: string): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(title);

  for (let i = 0; i < images.length; i++) {
    const dataUrl = images[i];
    const bytes = await imageToBytes(dataUrl);
    const image = await getPdfCompatibleImage(bytes, pdfDoc);

    // Create page with image dimensions
    const { width, height } = image.scale(1);
    const page = pdfDoc.addPage([width, height]);
    page.drawImage(image, {
      x: 0,
      y: 0,
      width,
      height,
    });
  }

  return pdfDoc.save();
}

/**
 * Convert any image data URL to a JPEG data URL via canvas.
 * Used for single-image WebP→JPEG transcoding on behalf of the SW.
 */
async function convertToJpeg(dataUrl: string): Promise<string> {
  const bytes = await imageToBytes(dataUrl);
  const blob = new Blob([bytes.buffer as ArrayBuffer]);
  const blobUrl = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = blobUrl;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Image load failed for conversion'));
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D context');
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.9);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

// Listen for messages from background service worker
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // Legacy: create full PDF in offscreen (kept for compatibility)
  if (message.type === 'create-pdf') {
    createPdf(message.images, message.title)
      .then((pdfBytes) => {
        sendResponse({
          type: 'pdf-created',
          pdfBytes: Array.from(pdfBytes),
        } as PdfCreatedResponse);
      })
      .catch((err) => {
        console.error('[comix offscreen] PDF creation failed:', err);
        sendResponse({
          type: 'pdf-error',
          message: String(err),
        } as PdfErrorResponse);
      });
    return true;
  }

  // Primary: convert a single image data URL to JPEG
  if (message.type === 'convert-image') {
    const { dataUrl } = message as { dataUrl: string };
    convertToJpeg(dataUrl)
      .then((jpegDataUrl) => {
        sendResponse({ type: 'image-converted', jpegDataUrl });
      })
      .catch((err) => {
        console.error('[comix offscreen] Image conversion failed:', err);
        sendResponse({ type: 'convert-error', message: String(err) });
      });
    return true;
  }

  return false;
});

console.log('[comix] offscreen pdf document ready');
