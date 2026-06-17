import { defineConfig } from 'vite';
import { resolve } from 'path';
import { execSync } from 'child_process';
import { cpSync } from 'node:fs';

export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        background: resolve(__dirname, 'src/background.ts'),
        popup: resolve(__dirname, 'src/popup/popup.html'),
        options: resolve(__dirname, 'src/options/options.html'),
        offscreenPdf: resolve(__dirname, 'src/offscreen/pdf.html'),
      },
      output: {
        entryFileNames: (chunkInfo) => {
          if (chunkInfo.name === 'offscreenPdf') return 'offscreen/pdf.js';
          if (chunkInfo.name === 'background') return 'assets/background.js';
          if (chunkInfo.name === 'popup') return 'assets/popup.js';
          if (chunkInfo.name === 'options') return 'assets/options.js';
          return 'assets/[name]-[hash].js';
        },
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: (assetInfo) => {
          if (assetInfo.name?.endsWith('.html')) {
            // Flatten HTML outputs to match manifest paths
            if (assetInfo.name.includes('popup/popup.html')) return 'popup/popup.html';
            if (assetInfo.name.includes('options/options.html')) return 'options/options.html';
            if (assetInfo.name.includes('offscreen/pdf.html')) return 'offscreen/pdf.html';
            return '[name][extname]';
          }
          return 'assets/[name]-[hash][extname]';
        },
      },
    },
  },
  plugins: [
    {
      name: 'watch-content-scripts',
      buildStart() {
        this.addWatchFile(resolve(__dirname, 'src/content/title.ts'));
        this.addWatchFile(resolve(__dirname, 'src/content/reader.ts'));
      },
    },
    {
      name: 'copy-manifest-and-icons',
      closeBundle() {
        // Copy manifest.json
        try {
          cpSync(resolve(__dirname, 'public/manifest.json'), resolve(__dirname, 'dist/manifest.json'), { force: true });
        } catch (e) {
          console.warn('[vite plugin] Could not copy manifest.json', e);
        }
        // Copy icons
        try {
          cpSync(resolve(__dirname, 'public/icons'), resolve(__dirname, 'dist/icons'), { recursive: true, force: true });
        } catch (e) {
          console.warn('[vite plugin] Could not copy icons', e);
        }
        // Move HTML entry points to flat paths matching manifest
        try {
          execSync('node scripts/postbuild.js', { cwd: __dirname });
        } catch (e) {
          console.warn('[vite plugin] Could not run postbuild script', e);
        }
      },
    },
  ],
});
