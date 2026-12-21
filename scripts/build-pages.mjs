import { explore } from '../docs/site/explore.mjs';
import { showreel } from '../docs/site/reel.mjs';
import { openSync, readFileSync, readSync, closeSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORDER, STRINGS } from '../docs/site/strings.mjs';
import { BACKEND_BENCH, MODEL_BENCH } from '../docs/site/models.mjs';
import { STUDIO } from '../docs/site/studio.mjs';

const BUILD_VERSION = JSON.parse(readFileSync(new URL('../desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8')).version;
// A preview tag must not change the fallback URLs under releases/latest.
const VERSION = STUDIO.stable ?? BUILD_VERSION;
const PACKAGES = [
  { id: 'windows', file: `Art.Studio_${VERSION}_x64-setup.exe`, ends: '-setup.exe' },
  { id: 'portable', file: `Art-Studio-${VERSION}-portable-windows-x64.zip`, ends: '-portable-windows-x64.zip' },
  { id: 'macos', file: `Art-Studio_${VERSION}_aarch64.dmg`, ends: '_aarch64.dmg' },
  { id: 'appimage', file: `Art-Studio-${VERSION}-linux-x86_64-experimental.AppImage`, ends: '.AppImage' },
  { id: 'deb', file: `Art-Studio-${VERSION}-linux-amd64-experimental.deb`, ends: '.deb' },
];

const docs = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const reelCss = readFileSync(join(docs, 'site', 'reel.css'), 'utf8');
const css = readFileSync(join(docs, 'site', 'page.css'), 'utf8');
const { name: NAME, repo: REPO, site: SITE } = STUDIO;
const DONATE = Object.fromEntries(
  ['donate.css', 'donate-lang.html', 'donate-body.html'].map((name) => [name, readFileSync(join(docs, 'site', name), 'utf8').trimEnd()]),
);

const FAMILY = [
  ['art', 'Art Studio', 'https://timoncool.github.io/art-studio/'],
  ['speech', 'Speech Studio', 'https://timoncool.github.io/speech-studio/'],
  ['dub', 'Dub Studio', 'https://timoncool.github.io/dub-studio/'],
  ['yue2', 'Ultimate Music Studio', 'https://timoncool.github.io/YuE2-Studio/'],
];
function studioPath(id, lang) {
  const common = ['en', 'ru', 'zh', 'es', 'pt', 'fr'];
  if (id === 'dub') return '?lang=' + (common.includes(lang) ? lang : 'en');
  const supported = id === 'yue2' ? ['en', 'ru', 'zh', 'ja', 'ko', 'pt', 'hu'] : common;
  return lang !== 'en' && supported.includes(lang) ? file(lang) : '';
}

const escape = (text) =>
  String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const file = (lang) => (lang === 'en' ? 'index.html' : `${lang}.html`);
const pageUrl = (lang) => `${SITE}${lang === 'en' ? '' : file(lang)}`;
const shot = (lang, name) => `screenshots/${lang}-${name}.webp`;

function pictureSize(lang, name) {
  const handle = openSync(join(docs, 'screenshots', `${lang}-${name}.webp`), 'r');
  const head = Buffer.alloc(30);
  readSync(handle, head, 0, 30, 0);
  closeSync(handle);
  const chunk = head.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return [1 + head.readUIntLE(24, 3), 1 + head.readUIntLE(27, 3)];
  if (chunk === 'VP8L') {
    const bits = head.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
  }
  if (chunk === 'VP8 ') return [head.readUInt16LE(26) & 0x3fff, head.readUInt16LE(28) & 0x3fff];
  throw new Error(`[ERROR] ${lang}-${name}.webp is not a WebP picture`);
}

const starsBadge = (alt) =>
  `<img class="stars" src="https://img.shields.io/github/stars/${REPO.replace('https://github.com/', '')}?style=flat&amp;label=%E2%98%85&amp;color=3f3f46" alt="${alt}" height="20" />`;


function page(lang) {
  const s = STRINGS[lang];
  for (const key of Object.keys(STRINGS.en)) {
    if (!(key in s)) throw new Error(`[ERROR] ${lang} is missing "${key}"`);
  }
  const shotAlt = (name) => {
    const found = s.shots.find(([id]) => id === name);
    if (!found) throw new Error(`[ERROR] no screenshot ${name} in ${lang}`);
    return found[1];
  };

  const alternates = [
    ...ORDER.map((code) => `<link rel="alternate" hreflang="${code}" href="${pageUrl(code)}" />`),
    `<link rel="alternate" hreflang="x-default" href="${pageUrl('en')}" />`,
  ].join('\n');
  // Dub selects a language on one page; Art and Speech publish one file per locale.
  const family = FAMILY.map(
    ([id, label, url]) => `    <a href="${url}${studioPath(id, lang)}"${id === STUDIO.id ? ' aria-current="page"' : ''}>${label}</a>`,
  ).join('\n');
  const nav = ORDER.map(
    (code) => `      <a href="${file(code)}" hreflang="${code}"${code === lang ? ' aria-current="page"' : ''}>${escape(STRINGS[code].label)}</a>`,
  ).join('\n');

  const download = `<a class="btn primary" href="${REPO}/releases/latest">${escape(s.ctaDownload)}<small data-release></small></a>`;
  const platforms = `<p class="platforms">${PACKAGES.map(
    ({ id, file: name }) => `<a href="${REPO}/releases/latest/download/${name}" data-package="${id}"${STUDIO.publishedPackages.includes(id) ? '' : ' hidden'}>${escape(s.platforms[id])}</a>`,
  ).join('')}</p>`;

  const tiles = STUDIO.bento.filter(({feature})=>feature!==2)
    .map(({ feature, shot: name }) => {
      const [title, body] = s.features[feature];
      const [width, height] = pictureSize(lang, name);
      return `      <article class="tile">
        <h3>${escape(title)}</h3>
        <figure class="shot"><button type="button" class="shot-open"><img src="${shot(lang, name)}" alt="${escape(shotAlt(name))}" loading="lazy" width="${width}" height="${height}" /></button></figure>
        <p>${escape(body)}</p>
      </article>`;
    })
    .join('\n');

  const shown = new Set(STUDIO.bento.map((b) => b.shot));
  const extraShots = s.shots.filter(([name]) => !shown.has(name) && !['13-smart', '10-color', '09-compare'].includes(name));
  const gallery = extraShots.length
    ? `  <section id="screenshots">
    <h2>${escape(s.shotsTitle)}</h2>
    <p class="sub">${escape(s.shotsSub)} <a href="screenshots/progress.gif">${escape(s.watchProgress)} (GIF)</a></p>
    <h3>${escape(s.carTitle[0])}</h3>
    <div class="gallery">
${['macro','orbit'].map((id,i) => {
    const src='screenshots/'+id+'.gif';
    const label='Krea 2 Turbo · '+(i===0?'1024 × 1024':'1344 × 768');
    return `      <figure><button type="button" class="shot-open"><picture><source media="(prefers-reduced-motion: reduce)" srcset="screenshots/${id}.png"><img src="${src}" alt="${escape(s.watchProgress)} · ${label}" width="960" height="600" loading="lazy"></picture></button><figcaption>${label}</figcaption></figure>`;
  }).join('\n')}
    </div>
    <h3>${escape(s.carTitle[1])}</h3>
    <div class="gallery single-selection">
${['13-smart'].map((key) => s.shots.find(([id]) => id === key))
  .map(([name, caption]) => {
    const [width, height] = pictureSize(lang, name);
    return `      <figure><button type="button" class="shot-open"><img src="${shot(lang, name)}" alt="${escape(caption)}" loading="lazy" width="${width}" height="${height}" /></button><figcaption>${escape(caption)}</figcaption></figure>`;
  })
  .join('\n')}
    </div>
    <h3>${escape(s.carTitle[2])}</h3>
    <div class="gallery car-steps">
${['10-color','09-compare'].map((key) => s.shots.find(([id]) => id === key))
  .map(([name, caption]) => {
    const [width, height] = pictureSize(lang, name);
    return `      <figure><button type="button" class="shot-open"><img src="${shot(lang, name)}" alt="${escape(caption)}" loading="lazy" width="${width}" height="${height}" /></button><figcaption>${escape(caption)}</figcaption></figure>`;
  })
  .join('\n')}
    </div>
    <h3>${escape(s.carTitle[3])}</h3>
    <figure class="paint-demo">
      <figcaption>${escape(s.paint[2])}</figcaption>
      <div class="paint-stage" data-state="0">
        <img src="screenshots/coupe-before.webp" alt="${escape(s.paint[0])}" loading="lazy" width="1344" height="768">
        <svg viewBox="0 0 1344 768" aria-hidden="true" class="paint-mask">
          <path d="M128 381Q127 369 144 369Q135 350 133 328Q140 294 154 292L175 288L308 190Q345 162 388 160C470 151 712 151 779 169Q801 171 815 186L883 262Q896 241 906 262Q909 273 900 279L908 290C987 302 1121 312 1160 338Q1197 362 1192 389Q1189 432 1169 448Q1195 450 1198 467Q1193 480 1160 483Q1152 505 1126 506L1108 515Q1100 592 1042 600Q978 604 953 554L780 561L715 548Q705 634 635 635Q562 642 545 532L311 482Q306 552 240 548Q180 546 187 433L148 386Z"/>
        </svg>
        <img src="screenshots/coupe-after.webp" alt="${escape(s.paint[1])}" loading="lazy" width="1344" height="768">
      </div>
      <div class="paint-controls">${[s.paint[0],s.paint[3],s.paint[1]].map((text,i)=>`<button type="button" aria-pressed="${i===0}">${escape(text)}</button>`).join('')}</div>
    </figure>
    <div class="gallery">
${extraShots
  .map(([name, caption]) => {
    const [width, height] = pictureSize(lang, name);
    return `      <figure><button type="button" class="shot-open"><img src="${shot(lang, name)}" alt="${escape(caption)}" loading="lazy" width="${width}" height="${height}" /></button><figcaption>${escape(caption)}</figcaption></figure>`;
  })
  .join('\n')}
    </div>
  </section>
`
    : '';
  const steps = s.steps.map(([head, text]) => `      <li><b>${escape(head)}</b><span>${escape(text)}</span></li>`).join('\n');
  const privacy = s.privacy.map(([head, text]) => `      <div class="tile"><h3>${escape(head)}</h3><p>${escape(text)}</p></div>`).join('\n');
  const faq = s.faq.map(([q, a]) => `    <details><summary>${escape(q)}</summary><div class="answer"><p>${escape(a)}</p></div></details>`).join('\n');

  const ld = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: NAME,
    url: pageUrl(lang),
    inLanguage: lang,
    description: s.description,
    applicationCategory: 'MultimediaApplication',
    operatingSystem: 'Windows 10, Windows 11, macOS 13, Linux',
    softwareVersion: VERSION,
    downloadUrl: `${REPO}/releases/latest`,
    isAccessibleForFree: true,
    license: 'https://opensource.org/licenses/MIT',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    image: `${SITE}og-${lang}.jpg`,
    screenshot: `${SITE}${shot(lang, STUDIO.hero)}`,
    codeRepository: REPO,
    dateModified: STUDIO.updated,
  };


  const u = s.modelUnits;
  const fmtNum = (v) => v.toLocaleString(lang, { minimumFractionDigits: v < 10 ? 1 : 0, maximumFractionDigits: 1 });
  const fmtSec = (v) => (v == null ? '—' : `${fmtNum(v)} ${u.s}`);
  const fmtPair = (warm, cold) => `${fmtSec(warm)} / ${fmtSec(cold)}`;
  const fmtGb = (v) => (v == null ? '—' : `${fmtNum(v)} ${u.gb}`);
  const modelsSection = `  <section id="models">
    <h2>${escape(s.modelsTitle)}</h2>
    <p class="sub">${escape(s.modelsSub)}</p>
    <div class="scroll"><table>
      <thead><tr>${s.modelCols.map((col) => `<th>${escape(col)}</th>`).join('')}</tr></thead>
      <tbody>
${MODEL_BENCH.map((row) => `        <tr><th scope="row">${escape(row.name)}</th><td>${escape(row.quant)}</td><td>${row.steps}</td><td>${escape(fmtSec(row.firstS))}</td><td>${escape(fmtSec(row.secondS))}</td><td>${escape(fmtNum(row.vramGiB))} GiB</td></tr>`).join('\n')}
      </tbody>
    </table></div>
    <h3>${escape(s.backendsTitle)}</h3>
    <p class="sub">${escape(s.backendsSub)}</p>
    <div class="scroll"><table>
      <thead><tr>${s.backendCols.map((col) => `<th>${escape(col)}</th>`).join('')}</tr></thead>
      <tbody>
${BACKEND_BENCH.map((row) => `        <tr><td><b>${escape(row.name)}</b></td><td>${escape(fmtPair(row.warmS, row.coldS))}</td><td>${escape(fmtGb(row.vramGB))}</td><td>${escape(s.backendNotes[row.id])}</td></tr>`).join('\n')}
      </tbody>
    </table></div>
  </section>`;

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escape(s.title)}</title>
<meta name="description" content="${escape(s.description)}" />
<link rel="canonical" href="${pageUrl(lang)}" />
${alternates}
<link rel="icon" type="image/png" href="favicon.png" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="${NAME}" />
<meta property="og:title" content="${escape(s.title)}" />
<meta property="og:description" content="${escape(s.description)}" />
<meta property="og:url" content="${pageUrl(lang)}" />
<meta property="og:locale" content="${lang}" />
<meta property="og:image" content="${SITE}og-${lang}.jpg" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:image" content="${SITE}og-${lang}.jpg" />
<link rel="preload" as="image" href="reel/0.webp" fetchpriority="high" />
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<style>
${css.trimEnd()}
${reelCss.trimEnd()}
</style>
</head>
<body>
<header>
  <div class="utility"><div class="wrap utility-bar">
    <nav class="family" aria-label="Studios">
${family}
    </nav>
    <nav class="langs" aria-label="Language">
${nav}
    </nav>
  </div></div>
  <div class="wrap bar">
    <img class="mark" src="favicon.png" alt="" width="30" height="30" />
    <div class="name">${NAME}</div>
    <a class="head-github" href="${REPO}">${escape(s.headHeadGithub)}${starsBadge('GitHub stars')}</a>
    <a class="head-download" href="${REPO}/releases/latest">${escape(s.headDownload)}</a>
  </div>
</header>

<main class="wrap">
  <section class="hero">
    <h1>${escape(s.heroTitle)}</h1>
    <p class="lead">${escape(s.heroLead)}</p>
    <div class="cta">
      ${download}
      <a class="btn" href="#features">${escape(s.featuresTitle)}</a>
      <a class="btn" href="donate.html?lang=${lang}">${escape(s.ctaDonate)}</a>
    </div>
    ${platforms}
    <p class="note">${escape(s.ctaNote)}</p>
    ${showreel(lang, escape)}
  </section>

  <div id="features">
${explore(lang, escape)}
  </div>
  <section id="tools">
    <h2>${escape(s.featuresTitle)}</h2>
    <div class="bento">
${tiles}
    </div>
  </section>

${modelsSection}

${gallery}
  <section id="privacy">
    <h2>${escape(s.privacyTitle)}</h2>
    <p class="sub">${escape(s.privacySub)}</p>
    <div class="bento">
${privacy}
    </div>
  </section>

  <section id="arch">
    <h2>${escape(s.archTitle)}</h2>
    <p class="sub">${escape(s.archSub)}</p>
    <pre class="arch">${escape(STUDIO.arch)}</pre>
  </section>

  <section id="start">
    <h2>${escape(s.startTitle)}</h2>
    <ol class="steps">
${steps}
    </ol>
    <div class="cta">${download}</div>
  </section>

  <section id="faq">
    <h2>FAQ</h2>
${faq}
  </section>

  <section id="author">
    <h2>${escape(s.authorTitle)}</h2>
    <p class="sub">${escape(s.authorSub)}</p>
    <div class="pills">
      <a class="pill" href="https://github.com/timoncool">GitHub · @timoncool</a>
      <a class="pill" href="https://t.me/nerual_dreming">Telegram · @nerual_dreming</a>
      <a class="pill" href="https://x.com/nerualdreming">X · @nerualdreming</a>
      <a class="pill" href="https://t.me/neuroport">Telegram · @neuroport</a>
      <a class="pill" href="https://artgeneration.me">ArtGeneration.me</a>
      <a class="pill" href="donate.html?lang=${lang}">${escape(s.ctaDonate)}</a>
    </div>
  </section>

  <footer>
    <p>${escape(s.footerLicense)}</p>
    <p><a href="${REPO}/blob/main/CHANGELOG.md">${escape(s.footerChanges)}</a> · <a href="${REPO}/issues">${escape(s.footerIssues)}</a> · ${escape(s.updated)} <time datetime="${STUDIO.updated}">${STUDIO.updated}</time></p>
  </footer>
</main>

<dialog class="viewer" id="viewer" aria-label="${escape(s.shotsTitle)}">
  <button type="button" autofocus aria-label="${escape(s.closeShot)}">×</button>
  <img id="viewer-image" alt="" />
</dialog>
<script>
const viewer = document.getElementById('viewer');
const viewerImage = document.getElementById('viewer-image');
document.querySelectorAll('button.shot-open').forEach((button) => {
  button.addEventListener('click', () => {
    const image = button.querySelector('img');
    viewerImage.src = image.src;
    viewerImage.alt = image.alt;
    viewer.showModal();
  });
});
viewer.addEventListener('click', () => viewer.close());
fetch('https://api.github.com/repos/${REPO.replace('https://github.com/', '')}/releases/latest')
  .then((response) => (response.ok ? response.json() : Promise.reject(new Error('GitHub answered ' + response.status))))
  .then((release) => {
    const installer = release.assets.find((asset) => asset.name.endsWith('-setup.exe'));
    if (!installer) throw new Error('the latest release has no installer');
    const label = Math.round(installer.size / 1048576) + ' MB';
    document.querySelectorAll('[data-release]').forEach((element) => { element.textContent = label; });
    const ends = ${JSON.stringify(Object.fromEntries(PACKAGES.map(({ id, ends }) => [id, ends])))};
    document.querySelectorAll('[data-package]').forEach((link) => {
      const asset = release.assets.find((item) => item.name.endsWith(ends[link.dataset.package]));
      link.hidden = !asset;
      if (asset) link.href = asset.browser_download_url;
    });
  })
  .catch((error) => console.warn('Latest release not read; the page shows the one it was built with:', error));
</script>
<script>
{
  const stage = document.querySelector('.paint-stage');
  if (stage) {
    const controls = Array.from(document.querySelectorAll('.paint-controls button'));
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const images = Array.from(stage.querySelectorAll('img'));
    let timer, visible = false, manual = false;
    function show(i) {
      stage.dataset.state = String(i);
      controls.forEach((btn,n) => btn.setAttribute('aria-pressed', String(n === i)));
    }
    function sync() {
      clearInterval(timer);
      if (!visible || manual || reduced.matches || document.hidden || images.some(img=>!img.naturalWidth)) return;
      timer = setInterval(() => show((Number(stage.dataset.state) + 1) % 3), 2200);
    }
    controls.forEach((btn,i)=>btn.addEventListener('click',()=>{
      manual = stage.dataset.state !== String(i) || !manual;
      show(i);
      sync();
    }));
    images.forEach(img=>img.addEventListener('load',sync));
    reduced.addEventListener('change',sync);
    document.addEventListener('visibilitychange',sync);
    new IntersectionObserver(([entry]) => {
      visible = entry.intersectionRatio >= 0.35;
      if (entry.isIntersecting) images.forEach(img => {img.loading='eager';});
      sync();
    }, {threshold:[0,0.35]}).observe(stage);
  }
}
</script>
</body>
</html>
`;
}

function donatePage() {
  const family = FAMILY.map(
    ([id, label, url]) => `    <a href="${url}"${id === STUDIO.id ? ' aria-current="page"' : ''}>${label}</a>`,
  ).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Support the work · ${NAME}</title>
<link rel="canonical" href="${SITE}donate.html" />
<link rel="icon" type="image/png" href="favicon.png" />
<style>
${css.trimEnd()}
.donate,.donate-lang{--bg2:var(--bg);--surface:var(--panel);--surface2:var(--panel-2);--line2:rgba(255,255,255,.14);--ink:var(--text);--body:#c4c4cc;--mut:var(--muted);--faint:#6b6b75;--accent-ink:var(--accent);--on-accent:#fff;--accent-soft:rgba(217,70,239,.12);--accent-line:rgba(217,70,239,.34);--r:16px;--r2:12px;--r3:8px;--fs-s:13px;--fs-m:15px;--btn:44px;--btn-s:36px;--maxw:900px;--ease:cubic-bezier(.33,1,.68,1);--font:-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,"Noto Sans",sans-serif}
${DONATE['donate.css']}
.donate .hero .apps{text-align:left}
</style>
</head>
<body data-hub-app="${STUDIO.id}">
<header>
  <div class="utility"><div class="wrap utility-bar">
    <nav class="family" aria-label="Studios">
${family}
    </nav>
    <div class="donate-lang">
${DONATE['donate-lang.html']}
    </div>
  </div></div>
  <div class="wrap bar">
    <img class="mark" src="favicon.png" alt="" width="30" height="30" />
    <div class="name">${NAME}</div>
    <a class="head-github" href="${REPO}">GitHub${starsBadge('GitHub stars')}</a>
  </div>
</header>

<main class="wrap donate">
${DONATE['donate-body.html']}
</main>
</body>
</html>
`;
}

for (const lang of ORDER) {
  writeFileSync(join(docs, file(lang)), page(lang), 'utf8');
  console.log(`[OK] docs/${file(lang)}`);
}
writeFileSync(join(docs, 'donate.html'), donatePage(), 'utf8');
console.log('[OK] docs/donate.html');

const links = [
  ...ORDER.map((code) => `    <xhtml:link rel="alternate" hreflang="${code}" href="${pageUrl(code)}"/>`),
  `    <xhtml:link rel="alternate" hreflang="x-default" href="${pageUrl('en')}"/>`,
].join('\n');
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${ORDER.map(
  (code) => `  <url>
    <loc>${pageUrl(code)}</loc>
    <lastmod>${STUDIO.updated}</lastmod>
${links}
  </url>`,
).join('\n')}
</urlset>
`;
writeFileSync(join(docs, 'sitemap.xml'), sitemap, 'utf8');
console.log('[OK] docs/sitemap.xml');
