import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const dist = resolve(__dirname, '..', 'dist');

// Compile content scripts with esbuild to avoid code-splitting/ES module import issues in Chrome
console.log('[post-build] Bundling content scripts...');
try {
  await Promise.all([
    build({
      entryPoints: [resolve(__dirname, '..', 'src/content/title.ts')],
      bundle: true,
      outfile: resolve(dist, 'content', 'title.js'),
      target: 'chrome100',
      minify: true,
    }),
    build({
      entryPoints: [resolve(__dirname, '..', 'src/content/reader.ts')],
      bundle: true,
      outfile: resolve(dist, 'content', 'reader.js'),
      target: 'chrome100',
      minify: true,
    }),
  ]);
  console.log('[post-build] Content scripts bundled successfully.');
} catch (error) {
  console.error('[post-build] Error bundling content scripts:', error);
  process.exit(1);
}

const moves = [
  ['src/popup/popup.html', 'popup/popup.html'],
  ['src/options/options.html', 'options/options.html'],
  ['src/offscreen/pdf.html', 'offscreen/pdf.html'],
];

for (const [from, to] of moves) {
  const src = resolve(dist, from);
  const dest = resolve(dist, to);
  if (existsSync(src)) {
    mkdirSync(dirname(dest), { recursive: true });
    renameSync(src, dest);
    console.log(`[post-build] Moved ${from} → ${to}`);
  }
}

// Clean up empty src directory
const srcDir = resolve(dist, 'src');
if (existsSync(srcDir)) {
  rmSync(srcDir, { recursive: true, force: true });
  console.log('[post-build] Removed dist/src/');
}
