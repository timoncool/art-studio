import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { verifyWindowsPortableZip } from './windows-portable-zip.mjs';

const sumsName = 'SHA256SUMS.txt';
const platforms = ['windows-x86_64', 'linux-x86_64', 'macos-aarch64'];
const components = [
  ...platforms.map((platform) => ['art-trainer-cpu', platform]),
  ...platforms.slice(0, 2).map((platform) => ['art-trainer-cuda', platform]),
  ['art-trainer-mlx', 'macos-aarch64'],
  ...platforms.map((platform) => ['art-plugin-animation', platform]),
];

const usage = [
  'Usage: node scripts/verify-release-assets.mjs (--check | --write-checksums) --staging <dir> --version <version> (--studio-only [--defer-macos] | --component-inventory <json>)',
  'Use --defer-macos only for the initial Windows and Linux release; include the DMG in the subsequent full check.',
  'Use --studio-only for the seven desktop files alone. Do not mix it with separate component archives.',
  'Stage files directly in <dir>. List each built archive in the inventory object using keys component/platform.',
  '  art-trainer-cpu and art-plugin-animation: windows-x86_64, linux-x86_64, macos-aarch64',
  '  art-trainer-cuda: windows-x86_64 and linux-x86_64; art-trainer-mlx: macos-aarch64',
  'Checksums cover the packages, latest.json, and the NSIS .sig. Unrelated files and SHA256SUMS.txt are excluded.',
  'Both modes check the Windows portable ZIP structure before processing checksums.',
  '--check requires the complete checksum file. --write-checksums creates it or expands a verified Windows builder file.',
  'The updater signature is compared as text. Verify the signer separately.',
].join('\n');

function selectAssets(names, version, inventory, deferMac) {
  function select(slot, matches) {
    const candidates = names.filter(matches).sort();
    if (candidates.length !== 1) {
      throw new Error(slot + ': expected exactly one file, found ' + candidates.length +
        (candidates.length ? ' (' + candidates.join(', ') + ')' : ''));
    }
    return candidates[0];
  }

  const installerSuffix = '_' + version + '_x64-setup.exe';
  const installer = select('Windows NSIS installer', (name) => name.endsWith(installerSuffix));
  const signature = select('Windows NSIS detached signature', (name) => name.endsWith(installerSuffix + '.sig'));
  if (signature !== installer + '.sig') throw new Error('Windows NSIS signature: expected ' + installer + '.sig');
  const portable = select('Windows portable zip', (name) => name === 'Art-Studio-' + version + '-portable-windows-x64.zip');
  const deb = select('Linux x86-64 deb', (name) =>
    name.endsWith('_' + version + '_amd64.deb') || name === 'Art-Studio-' + version + '-linux-amd64-experimental.deb');
  const appimage = select('Linux x86-64 AppImage', (name) =>
    name.endsWith('_' + version + '_amd64.AppImage') || name === 'Art-Studio-' + version + '-linux-x86_64-experimental.AppImage');
  const dmg = deferMac ? null : select('macOS Apple Silicon DMG', (name) => name.endsWith('_' + version + '_aarch64.dmg'));
  const updater = select('latest.json', (name) => name === 'latest.json');
  if (inventory === undefined) {
    const desktop = [installer, signature, portable, deb, appimage, ...(dmg ? [dmg] : []), updater].sort();
    const unexpected = names.filter((name) => name !== sumsName && !desktop.includes(name));
    if (unexpected.length) throw new Error('Unexpected files in studio-only staging: ' + unexpected.join(', '));
    return { installer, signature, portable, updater, names: desktop };
  }
  const slots = components.map(([component, platform]) => component + '/' + platform);
  if (!inventory || Array.isArray(inventory) || typeof inventory !== 'object' ||
      Object.keys(inventory).some((slot) => !slots.includes(slot))) {
    throw new Error('Component inventory: expected only the documented component/platform slots');
  }
  const archives = slots.map((slot) => {
    const archive = inventory[slot];
    if (typeof archive !== 'string' || /[\x00-\x1f/\\:]/.test(archive) || !/\.(zip|tar\.gz)$/.test(archive)) {
      throw new Error('Component inventory: expected an archive filename for ' + slot);
    }
    return select(slot, (name) => name === archive);
  });
  const assets = [installer, signature, portable, deb, appimage, dmg, updater, ...archives];
  if (new Set(assets).size !== assets.length) {
    throw new Error('Component inventory: each slot must point to a different file');
  }
  return { installer, signature, portable, updater, names: assets.sort() };
}

async function verifyUpdater(directory, version, { installer, signature, updater }) {
  const manifest = JSON.parse(await readFile(join(directory, updater), 'utf8'));
  if (manifest?.version !== version) throw new Error('latest.json: expected version ' + version);
  const localSignature = (await readFile(join(directory, signature), 'utf8')).trim();
  if (!localSignature) throw new Error(signature + ': empty detached signature');

  for (const platform of ['windows-x86_64', 'windows-x86_64-nsis']) {
    const entry = manifest.platforms?.[platform];
    if (typeof entry?.url !== 'string' || !URL.canParse(entry.url)) {
      throw new Error('latest.json: missing or invalid URL for ' + platform);
    }
    const url = new URL(entry.url);
    const releasePath = url.pathname.split('/').map(decodeURIComponent);
    const expected = ['', 'timoncool', 'art-studio', 'releases', 'download', 'v' + version, installer];
    if (url.origin !== 'https://github.com' || url.username || url.password || url.search || url.hash ||
        releasePath.length !== expected.length || releasePath.some((part, index) => part !== expected[index])) {
      throw new Error('latest.json: ' + platform + ' URL must name ' + installer + ' in release v' + version + ' of timoncool/art-studio');
    }
    if (entry.signature !== localSignature) throw new Error('latest.json: ' + platform + ' signature differs from ' + signature);
  }
}

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function readChecksums(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile()) throw new Error(sumsName + ': expected a regular file');
    return await readFile(path);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function writeChecksums(path, content) {
  const temp = path + '.' + randomUUID() + '.tmp';
  const file = await open(temp, 'wx');
  try {
    try {
      await file.writeFile(content);
    } finally {
      await file.close();
    }
    await rename(temp, path);
  } catch (error) {
    await unlink(temp);
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean' },
      'write-checksums': { type: 'boolean' },
      staging: { type: 'string' },
      version: { type: 'string' },
      'component-inventory': { type: 'string' },
      'defer-macos': { type: 'boolean' },
      'studio-only': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }

  const { check, 'write-checksums': write, staging, version, 'component-inventory': inventory } = values;
  if (Boolean(check) === Boolean(write) || !staging || !version ||
      (values['defer-macos'] && !values['studio-only']) ||
      Boolean(values['studio-only']) === Boolean(inventory) ||
      !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version)) {
    throw new Error(usage);
  }

  const directory = resolve(staging);
  const manifest = values['studio-only'] ? undefined : JSON.parse(await readFile(inventory, 'utf8'));
  const assets = selectAssets(await readdir(directory), version, manifest, values['defer-macos']);
  for (const name of assets.names) {
    if (/[\r\n\\]/.test(name)) throw new Error('Unsupported checksum filename: ' + JSON.stringify(name));
    const stat = await lstat(join(directory, name));
    if (!stat.isFile() || stat.size === 0) throw new Error(name + ': expected a nonempty regular file');
  }
  await verifyUpdater(directory, version, assets);
  try {
    await verifyWindowsPortableZip(join(directory, assets.portable));
  } catch (error) {
    throw new Error(assets.portable + ': ' + error.message, { cause: error });
  }

  const lines = new Map();
  for (const name of assets.names) lines.set(name, await hashFile(join(directory, name)) + ' *' + name + '\n');
  const full = Buffer.from([...lines.values()].join(''));
  const legacy = Buffer.from(lines.get(assets.installer) + lines.get(assets.portable));
  const sumsPath = join(directory, sumsName);
  const existing = await readChecksums(sumsPath);
  if (existing?.equals(full)) {
    console.log('[OK] Verified ' + assets.names.length + ' release assets for ' + version);
    return;
  }
  if (check || (existing && !existing.equals(legacy))) {
    throw new Error(sumsName + ': ' + (existing ? 'differs from the computed checksums' : 'missing'));
  }
  await writeChecksums(sumsPath, full);
  console.log('[OK] Wrote ' + sumsName + ' for ' + assets.names.length + ' release assets for ' + version);
}

main().catch((error) => {
  console.error('[ERROR] ' + error.message);
  process.exitCode = 1;
});
