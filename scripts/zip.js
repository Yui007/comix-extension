import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const distDir = path.resolve(__dirname, '../dist');
const outputFile = path.resolve(__dirname, '../comix-downloader-extension.zip');

async function main() {
  if (!fs.existsSync(distDir)) {
    console.error('Error: dist directory does not exist. Run npm run build first.');
    process.exit(1);
  }

  const zip = new JSZip();

  function addDirectory(localPath, zipPath) {
    const files = fs.readdirSync(localPath);
    for (const file of files) {
      const fullPath = path.join(localPath, file);
      const stat = fs.statSync(fullPath);
      const currentZipPath = zipPath ? `${zipPath}/${file}` : file;

      if (stat.isDirectory()) {
        addDirectory(fullPath, currentZipPath);
      } else {
        const fileContent = fs.readFileSync(fullPath);
        zip.file(currentZipPath, fileContent);
      }
    }
  }

  console.log('Zipping dist folder...');
  addDirectory(distDir, '');

  const content = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 }
  });

  fs.writeFileSync(outputFile, content);
  console.log(`Successfully created ${path.basename(outputFile)}`);
}

main().catch(err => {
  console.error('Failed to create zip archive:', err);
  process.exit(1);
});
