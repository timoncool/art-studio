// Writes the donation block on GitHub from the source every studio shares (studio-hub/site/donate):
// the Sponsor button, DONATE.<lang>.md with the instruction pictures in docs/donate-img, and the README widget
// where a README has one. Art Studio has no site of its own: the full page is the one on the YuE2 Studio site.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DONATE_MODULE = join(process.env.STUDIO_HUB_DIR || join(root, '..', 'studio-hub'), 'site', 'donate', 'donate.mjs');
if (!existsSync(DONATE_MODULE)) throw new Error(`[ERROR] ${DONATE_MODULE} not found: set STUDIO_HUB_DIR to the studio-hub checkout`);
const { syncDonateImages } = await import(pathToFileURL(DONATE_MODULE).href);
const { writeGithubDonate, readmesOf } = await import(pathToFileURL(join(dirname(DONATE_MODULE), 'github.mjs')).href);

console.log(`[OK] docs/donate-img (${syncDonateImages(join(root, 'docs')).length} pictures)`);
const github = writeGithubDonate(root, { donatePage: 'https://timoncool.github.io/YuE2-Studio/donate.html', readmes: readmesOf(root) });
console.log(`[OK] .github/FUNDING.yml, DONATE (${github.langs.join(', ')}), README donation widget: ${Object.keys(readmesOf(root)).join(', ') || 'none'}`);
