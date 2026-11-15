// Draws the program's icon from desktop/src-tauri/icons/icon-master.html in headless Chrome and saves the canvas
// as icon-master.png beside it. `npx tauri icon src-tauri/icons/icon-master.png -o src-tauri/icons` (in desktop/)
// then makes every size. CHROME names the browser when it is not in its usual place.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const icons = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'desktop', 'src-tauri', 'icons');
const candidates = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const chrome = candidates.find(path => existsSync(path));
if (!chrome) {
  console.error(`[ERROR] Chrome was not found (${candidates.join(', ')}); set CHROME to its path`);
  process.exit(1);
}
const dom = execFileSync(
  chrome,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--allow-file-access-from-files',
    `--user-data-dir=${mkdtempSync(join(tmpdir(), 'art-icon-'))}`,
    '--virtual-time-budget=8000',
    '--dump-dom',
    pathToFileURL(join(icons, 'icon-master.html')).href,
  ],
  { maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
);
const found = dom.match(/data-png="data:image\/png;base64,([^"]+)"/);
if (!found) {
  console.error('[ERROR] the page did not draw the icon: no data-png on its body');
  process.exit(1);
}
const out = join(icons, 'icon-master.png');
writeFileSync(out, Buffer.from(found[1], 'base64'));
console.log(`[OK] ${out}`);
