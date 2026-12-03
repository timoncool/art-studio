import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, open, readdir, realpath, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const signatureLimit = 16 * 1024;
const releaseBase = 'https://github.com/timoncool/art-studio/releases/download';
const usage = 'Usage: node scripts/build-manual-update-manifest.mjs --staging <existing-dir> --version <version> --out <staging-relative-path>';

function isOutside(directory, path) {
  const fromStaging = relative(directory, path);
  return fromStaging === '..' || fromStaging.startsWith('..' + sep) || isAbsolute(fromStaging);
}

async function nonemptyFileSize(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size === 0) throw new Error(path + ': expected a nonempty regular file');
  return stat.size;
}

async function readSignature(path) {
  const size = await nonemptyFileSize(path);
  if (size > signatureLimit) throw new Error(path + ': signature exceeds 16 KiB');

  const chunks = [];
  for await (const chunk of createReadStream(path, { end: signatureLimit })) chunks.push(chunk);
  const raw = Buffer.concat(chunks);
  if (raw.length !== size) throw new Error(path + ': signature size changed while reading');
  const signature = raw.toString('latin1');
  if (Buffer.from(signature, 'base64').toString('base64') !== signature) {
    throw new Error(path + ': expected a canonical base64 detached signature');
  }
  return signature;
}

async function inspectPackage(directory, version, profile, file) {
  const path = join(directory, file);
  const size = await nonemptyFileSize(path);
  const signature = await readSignature(path + '.sig');
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  if (bytes !== size) throw new Error(path + ': package size changed while hashing');
  const url = `${releaseBase}/${encodeURIComponent('v' + version)}/${encodeURIComponent(file)}`;
  return { profile, file, url, bytes, sha256: hash.digest('hex'), signature };
}

async function publish(directory, destination, manifest) {
  const temporary = join(directory, `.manual-update-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx');
  try {
    try {
      await file.writeFile(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    } finally {
      await file.close();
    }
    // A hard link publishes the complete file and never replaces the destination.
    await link(temporary, destination);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error(destination + ': already exists', { cause: error });
    throw error;
  } finally {
    await unlink(temporary);
  }
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        staging: { type: 'string' },
        version: { type: 'string' },
        out: { type: 'string' },
      },
    }));
  } catch (error) {
    throw new Error(usage, { cause: error });
  }
  const { staging, version, out } = values;
  if (!staging || !version || version !== version.trim() || !versionPattern.test(version) || !out) {
    throw new Error(usage);
  }

  const stagingPath = resolve(staging);
  if (!(await lstat(stagingPath)).isDirectory()) throw new Error(stagingPath + ': expected an existing directory');
  const directory = await realpath(stagingPath);
  const output = resolve(directory, out);
  const name = basename(output);
  const outputError = '--out must name a file inside the staging directory';
  if (isAbsolute(out) || output === directory || isOutside(directory, output) ||
      (process.platform === 'win32' && (out.includes(':') || /[. ]$/.test(name)))) {
    throw new Error(outputError);
  }
  const parent = await realpath(dirname(output));
  if (isOutside(directory, parent)) throw new Error(outputError);

  const assets = [
    ['windows-portable-x86_64', `Art-Studio-${version}-portable-windows-x64.zip`],
    ['linux-deb-x86_64', `Art-Studio-${version}-linux-amd64-experimental.deb`],
    ['linux-appimage-x86_64', `Art-Studio-${version}-linux-x86_64-experimental.AppImage`],
    ['macos-dmg-aarch64', `Art-Studio_${version}_aarch64.dmg`],
  ];
  const stagedNames = new Set(await readdir(directory));
  for (const [, file] of assets) {
    if (!stagedNames.has(file)) throw new Error(file + ': missing from staging');
    if (!stagedNames.has(file + '.sig')) throw new Error(file + '.sig: missing from staging');
  }
  const packages = [];
  for (const [profile, file] of assets) {
    packages.push(await inspectPackage(directory, version, profile, file));
  }

  await publish(directory, join(parent, name), { schema: 1, version, packages });
  console.log('[OK] Wrote unsigned manual update manifest: ' + out);
}

main().catch((error) => {
  console.error('[ERROR] ' + error.message);
  process.exitCode = 1;
});
