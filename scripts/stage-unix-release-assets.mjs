import { copyFile, link, lstat, mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const usage = [
  'Usage: node scripts/stage-unix-release-assets.mjs --staging <existing-dir> --version <version>',
  '       (--deb <file> --appimage <file> | --dmg <file>)',
  'Supply the built Linux x86-64 pair or the macOS Apple Silicon DMG. Existing files are never replaced.',
].join('\n');

async function lstatIfPresent(path, options) {
  try {
    return await lstat(path, options);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function removeIfSame(destination, temporary) {
  const original = await lstat(temporary, { bigint: true });
  const current = await lstatIfPresent(destination, { bigint: true });
  if (current?.dev === original.dev && current.ino === original.ino) await unlink(destination);
}

async function stage(directory, assets) {
  if (!(await lstat(directory)).isDirectory()) {
    throw new Error(directory + ': expected an existing directory');
  }
  for (const [source] of assets) {
    const stat = await lstat(source);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(source + ': expected a nonempty regular file');
    }
  }
  for (const [, name] of assets) {
    const destination = join(directory, name);
    if (await lstatIfPresent(destination)) throw new Error(destination + ': already exists');
  }

  // Hard-link the copies from the same filesystem for atomic, exclusive publication of each file.
  const temporaryDirectory = await mkdtemp(join(directory, '.stage-unix-'));
  const copied = [];
  const published = [];
  try {
    for (const [source, name] of assets) {
      const temporary = join(temporaryDirectory, name);
      copied.push([join(directory, name), temporary]);
      await copyFile(source, temporary);
    }
    // Competing Linux invocations contend for the Debian name first. Only its owner can publish the AppImage.
    for (const [destination, temporary] of copied) {
      try {
        await link(temporary, destination);
      } catch (error) {
        if (error.code === 'EEXIST') throw new Error(destination + ': already exists', { cause: error });
        throw error;
      }
      published.push([destination, temporary]);
    }
  } catch (error) {
    for (const [destination, temporary] of published) await removeIfSame(destination, temporary);
    throw error;
  } finally {
    for (const [, temporary] of copied) {
      if (await lstatIfPresent(temporary)) await unlink(temporary);
    }
    await rmdir(temporaryDirectory);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      staging: { type: 'string' },
      version: { type: 'string' },
      deb: { type: 'string' },
      appimage: { type: 'string' },
      dmg: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  const { staging, version, deb, appimage, dmg, help } = values;
  if (help) {
    console.log(usage);
    return;
  }
  const linux = !!deb && !!appimage && dmg === undefined;
  const mac = !!dmg && deb === undefined && appimage === undefined;
  if (!staging || !version || version !== version.trim() || !versionPattern.test(version) || !(linux || mac)) throw new Error(usage);

  const assets = linux
    ? [[deb, `Art-Studio-${version}-linux-amd64-experimental.deb`],
      [appimage, `Art-Studio-${version}-linux-x86_64-experimental.AppImage`]]
    : [[dmg, `Art-Studio_${version}_aarch64.dmg`]];
  await stage(resolve(staging), assets);
  for (const [, name] of assets) console.log('[OK] Staged ' + name);
}

main().catch((error) => {
  console.error('[ERROR] ' + error.message);
  process.exitCode = 1;
});
