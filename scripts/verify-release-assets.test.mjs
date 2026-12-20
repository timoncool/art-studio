import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { portableEntries, portableZip } from './windows-portable-zip.fixture.mjs';

const script = fileURLToPath(new URL('./verify-release-assets.mjs', import.meta.url));
const version = '1.0.0';
const installer = 'Art.Studio_1.0.0_x64-setup.exe';
const portable = 'Art-Studio-1.0.0-portable-windows-x64.zip';
const dmg = 'Art Studio_1.0.0_aarch64.dmg';
const appimage = 'Art Studio_1.0.0_amd64.AppImage';
const plugin = 'Animation-macOS-ARM.tar.gz';
const inventoryName = 'components.json';
const sumsName = 'SHA256SUMS.txt';
const components = {
  'art-trainer-cpu/windows-x86_64': 'art-trainer-cpu-1.0.0-windows-x86_64.zip',
  'art-trainer-cuda/windows-x86_64': 'art-trainer-cuda-1.0.0-windows-x86_64.zip',
  'art-trainer-cpu/linux-x86_64': 'art-trainer-cpu-1.0.0-linux-x86_64.tar.gz',
  'art-trainer-cuda/linux-x86_64': 'art-trainer-cuda-1.0.0-linux-x86_64.tar.gz',
  'art-trainer-cpu/macos-aarch64': 'art-trainer-cpu-1.0.0-macos-aarch64.tar.gz',
  'art-trainer-mlx/macos-aarch64': 'art-trainer-mlx-1.0.0-macos-aarch64.tar.gz',
  'art-plugin-animation/windows-x86_64': 'art-plugin-animation-1.0.0-windows-x86_64.zip',
  'art-plugin-animation/linux-x86_64': 'art-plugin-animation-1.0.0-linux-x86_64.tar.gz',
  'art-plugin-animation/macos-aarch64': plugin,
};
const names = [
  installer,
  installer + '.sig',
  portable,
  'Art Studio_1.0.0_amd64.deb',
  appimage,
  dmg,
  ...Object.values(components),
  'latest.json',
];

function run(directory, mode) {
  const result = spawnSync(process.execPath,
    [script, mode, '--staging', directory, '--version', version, '--component-inventory', join(directory, inventoryName)],
    { encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

function verifySuccess(result) {
  assert.equal(result.status, 0, result.stderr);
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'art-release-assets-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = (name) => join(directory, name);
  const updates = {
    version,
    platforms: Object.fromEntries(['windows-x86_64', 'windows-x86_64-nsis'].map((platform) => [
      platform,
      {
        url: 'https://github.com/timoncool/art-studio/releases/download/v1.0.0/' + installer,
        signature: 'fixture-signature',
      },
    ])),
  };
  async function writeUpdater() {
    await writeFile(path('latest.json'), JSON.stringify(updates));
  }
  await Promise.all(names.filter((name) => name !== 'latest.json' && name !== portable).map((name) =>
    writeFile(path(name), name.endsWith('.sig') ? 'fixture-signature\r\n' : 'synthetic: ' + name)));
  await writeFile(path(portable), portableZip());
  await writeUpdater();
  const inventory = { ...components };
  const writeInventory = () => writeFile(path(inventoryName), JSON.stringify(inventory));
  await writeInventory();
  return { directory, path, updates, writeUpdater, inventory, writeInventory };
}

test('the desktop-only release checks every platform and refuses mixed staging', async (t) => {
  const { directory, path } = await fixture(t);
  const desktop = (mode, ...args) => spawnSync(process.execPath,
    [script, mode, '--staging', directory, '--version', version, '--studio-only', ...args], { encoding: 'utf8' });
  assert.equal(desktop('--write-checksums', '--component-inventory', path(inventoryName)).status, 1);
  assert.match(desktop('--write-checksums').stderr, /Unexpected files/);
  await Promise.all([...Object.values(components), inventoryName].map((name) => unlink(path(name))));
  verifySuccess(desktop('--write-checksums'));
  verifySuccess(desktop('--check'));
  const files = names.filter((name) => !Object.values(components).includes(name)).sort();
  assert.equal(files.length, 7);
  assert.equal(await readFile(path(sumsName), 'utf8'), (await Promise.all(files.map((name) => line(path, name)))).join(''));
  await writeFile(path(dmg), 'different');
  assert.equal(desktop('--check').status, 1);
  await unlink(path(appimage));
  assert.match(desktop('--write-checksums').stderr, /Linux x86-64 AppImage/);
});

async function line(path, name) {
  return createHash('sha256').update(await readFile(path(name))).digest('hex') + ' *' + name + '\n';
}

test('writes complete sorted binary-mode checksums and checks without changing staging', async (t) => {
  const { directory, path } = await fixture(t);
  await writeFile(path('build.log'), 'unrelated file');
  const missing = run(directory, '--check');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /SHA256SUMS.txt: missing/);
  await assert.rejects(stat(path(sumsName)), { code: 'ENOENT' });

  verifySuccess(run(directory, '--write-checksums'));
  const expected = (await Promise.all([...names].sort().map((name) => line(path, name)))).join('');
  assert.equal(await readFile(path(sumsName), 'utf8'), expected);
  const entries = await readdir(directory);
  const before = await Promise.all(entries.map(async (name) => [await readFile(path(name)), (await stat(path(name))).mtimeMs]));
  verifySuccess(run(directory, '--check'));
  verifySuccess(run(directory, '--write-checksums'));
  assert.deepEqual(await readdir(directory), entries);
  assert.deepEqual(await Promise.all(entries.map(async (name) => [await readFile(path(name)), (await stat(path(name))).mtimeMs])), before);
});

test('accepts real Docker export names and expands a matching Windows builder checksum file', async (t) => {
  const { directory, path } = await fixture(t);
  const exports = [
    ['Art Studio_1.0.0_amd64.deb', 'Art-Studio-1.0.0-linux-amd64-experimental.deb'],
    [appimage, 'Art-Studio-1.0.0-linux-x86_64-experimental.AppImage'],
  ];
  for (const [raw, exported] of exports) {
    await writeFile(path(exported), await readFile(path(raw)));
    await unlink(path(raw));
  }

  const legacy = await line(path, installer) + await line(path, portable);
  await writeFile(path(sumsName), legacy.replace(/^./, (character) => character === '0' ? '1' : '0'));
  const corruptLegacy = await readFile(path(sumsName));
  const invalid = run(directory, '--write-checksums');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /differs from the computed checksums/);
  assert.deepEqual(await readFile(path(sumsName)), corruptLegacy);

  await writeFile(path(sumsName), legacy);
  assert.equal(run(directory, '--check').status, 1);
  assert.equal(await readFile(path(sumsName), 'utf8'), legacy);
  verifySuccess(run(directory, '--write-checksums'));
  verifySuccess(run(directory, '--check'));
  const computed = await readFile(path(sumsName), 'utf8');
  for (const [, exported] of exports) assert.ok(computed.includes(' *' + exported + '\n'));
});

test('a UTF-8 BOM in latest.json cannot promote Windows-only checksums', async (t) => {
  const { directory, path, updates } = await fixture(t);
  updates.notes = 'Обновление Art Studio';
  const manifest = JSON.stringify(updates);
  const previous = Buffer.from(await line(path, installer) + await line(path, portable));
  await writeFile(path(sumsName), previous);
  await writeFile(path('latest.json'), '\uFEFF' + manifest);

  for (const mode of ['--check', '--write-checksums']) {
    const result = run(directory, mode);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /JSON/);
    assert.deepEqual(await readFile(path(sumsName)), previous);
  }

  await writeFile(path('latest.json'), manifest);
  verifySuccess(run(directory, '--write-checksums'));
  verifySuccess(run(directory, '--check'));
  assert.ok((await readFile(path(sumsName), 'utf8')).includes(await line(path, 'latest.json')));
});

test('expands checksums after an independent portable edit only when the NSIS signatures agree', async (t) => {
  const { directory, path, updates, writeUpdater } = await fixture(t);
  verifySuccess(run(directory, '--write-checksums'));
  verifySuccess(run(directory, '--check'));
  const full = await readFile(path(sumsName), 'utf8');
  const previousPortable = await line(path, portable);
  const signature = await readFile(path(installer + '.sig'));

  await writeFile(path(portable), portableZip(portableEntries, { comment: 'Repacked portable archive' }));
  const updatedPortable = await line(path, portable);
  assert.notEqual(updatedPortable, previousPortable);
  const legacy = await line(path, installer) + updatedPortable;
  await writeFile(path(sumsName), legacy);

  const nsis = updates.platforms['windows-x86_64-nsis'];
  const originalSignature = nsis.signature;
  nsis.signature = 'different-fixture-signature';
  await writeUpdater();
  for (const mode of ['--check', '--write-checksums']) {
    const result = run(directory, mode);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /windows-x86_64-nsis signature differs/);
    assert.equal(await readFile(path(sumsName), 'utf8'), legacy);
  }

  nsis.signature = originalSignature;
  await writeUpdater();
  verifySuccess(run(directory, '--write-checksums'));
  verifySuccess(run(directory, '--check'));
  assert.equal(await readFile(path(sumsName), 'utf8'), full.replace(previousPortable, updatedPortable));
  assert.deepEqual(await readFile(path(installer + '.sig')), signature);
});

const invalidCases = [
  ['plain text portable ZIP', async ({ path }) => writeFile(path(portable), 'text instead of ZIP'), /missing ZIP end/],
  ['missing portable marker', async ({ path }) =>
    writeFile(path(portable), portableZip(portableEntries.slice(0, 2))), /missing required ZIP entry: portable.flag/],
  ['empty portable executable', async ({ path }) =>
    writeFile(path(portable), portableZip([['Art-Studio.exe', ''], ...portableEntries.slice(1)])), /empty required ZIP entry: Art-Studio.exe/],
  ['duplicate Windows-case entry', async ({ path }) =>
    writeFile(path(portable), portableZip([...portableEntries, ['ART-STUDIO.EXE', 'duplicate']])), /duplicate ZIP entry/],
  ['noncanonical portable path separators', async ({ path }) =>
    writeFile(path(portable), portableZip([...portableEntries, ['frontend\\dist\\asset.js', 'fixture']])), /noncanonical ZIP entry name/],
  ['portable file-directory collision', async ({ path }) =>
    writeFile(path(portable), portableZip([...portableEntries, ['frontend/dist', 'fixture']])), /ZIP file is also a directory/],
  ['empty frontend index', async ({ path }) =>
    writeFile(path(portable), portableZip([portableEntries[0], ['frontend/dist/index.html', ''], portableEntries[2]])), /empty required ZIP entry/],
  ['directory metadata on required file', async ({ path }) =>
    writeFile(path(portable), portableZip([...portableEntries.slice(0, 2), ['portable.flag', '', 0x10]])), /ZIP entry is not a regular file/],
  ['nonmatching local member name', async ({ path }) => {
    const zip = portableZip();
    zip.write('a', 30);
    await writeFile(path(portable), zip);
  }, /local ZIP name disagrees/],
  ['truncated portable ZIP', async ({ path }) =>
    writeFile(path(portable), portableZip().subarray(0, -1)), /missing ZIP end/],
  ['inconsistent ZIP64 entry count', async ({ path }) => {
    const zip = portableZip(portableEntries, { zip64: true });
    zip.writeBigUInt64LE(4n, zip.length - 98 + 32);
    await writeFile(path(portable), zip);
  }, /consistent counts in a single-disk ZIP64/],
  ['corrupt package', async ({ path }) => writeFile(path(appimage), 'changed bytes'), /computed checksums/],
  ['missing Apple Silicon DMG', async ({ path }) => unlink(path(dmg)), /Apple Silicon DMG/],
  ['second AppImage', async ({ path }) => writeFile(path('Art-Studio-1.0.0-linux-x86_64-experimental.AppImage'), 'duplicate'), /AppImage: expected exactly one file, found 2/],
  ['missing component platform', async ({ path }) => unlink(path(plugin)), /art-plugin-animation\/macos-aarch64: expected exactly one/],
  ['reused component archive', async ({ inventory, writeInventory }) => {
    inventory['art-trainer-mlx/macos-aarch64'] = plugin;
    await writeInventory();
  }, /each slot must point to a different file/],
  ['missing inventory slot', async ({ inventory, writeInventory }) => {
    delete inventory['art-trainer-mlx/macos-aarch64'];
    await writeInventory();
  }, /archive filename for art-trainer-mlx\/macos-aarch64/],
  ['unknown inventory slot', async ({ inventory, writeInventory }) => {
    inventory['art-trainer-mlx/windows-x86_64'] = plugin;
    await writeInventory();
  }, /documented component\/platform slots/],
  ['wrong updater installer', async ({ updates, writeUpdater }) => {
    updates.platforms['windows-x86_64-nsis'].url += '.other';
    await writeUpdater();
  }, /windows-x86_64-nsis URL must name/],
  ['missing NSIS updater entry', async ({ updates, writeUpdater }) => {
    delete updates.platforms['windows-x86_64-nsis'];
    await writeUpdater();
  }, /missing or invalid URL for windows-x86_64-nsis/],
  ['wrong updater version', async ({ updates, writeUpdater }) => {
    updates.version = '1.0.1';
    await writeUpdater();
  }, /expected version 1.0.0/],
  ['wrong updater release tag', async ({ updates, writeUpdater }) => {
    const entry = updates.platforms['windows-x86_64'];
    entry.url = entry.url.replace('/v1.0.0/', '/v1.0.1/');
    await writeUpdater();
  }, /URL must name .* in release v1.0.0/],
  ['wrong updater repository', async ({ updates, writeUpdater }) => {
    const entry = updates.platforms['windows-x86_64-nsis'];
    entry.url = entry.url.replace('/timoncool/art-studio/', '/owner/other-studio/');
    await writeUpdater();
  }, /in release v1.0.0 of timoncool\/art-studio/],
  ['wrong updater host', async ({ updates, writeUpdater }) => {
    const entry = updates.platforms['windows-x86_64'];
    entry.url = entry.url.replace('github.com', 'example.org');
    await writeUpdater();
  }, /in release v1.0.0 of timoncool\/art-studio/],
  ['wrong detached signature', async ({ path }) => writeFile(path(installer + '.sig'), 'different signature'), /signature differs/],
];

test('accepts a standard ZIP with an end-of-directory comment and only the required entries', async (t) => {
  const { directory, path } = await fixture(t);
  await writeFile(path(portable), portableZip(portableEntries, { comment: 'Portable release fixture' }));
  verifySuccess(run(directory, '--write-checksums'));
  verifySuccess(run(directory, '--check'));
  assert.ok((await readFile(path(sumsName), 'utf8')).includes(await line(path, portable)));
});

for (const marker of ['', 'portable']) {
  test('accepts ZIP64 metadata, deflate and UTF-8 filenames with a ' + (marker ? 'populated' : 'zero-byte') + ' marker', async (t) => {
    const { directory, path } = await fixture(t);
    const entries = [...portableEntries.slice(0, 2), ['portable.flag', marker], ['assets/頁.js', 'fixture']];
    await writeFile(path(portable), portableZip(entries, { zip64: true, deflate: true }));
    verifySuccess(run(directory, '--write-checksums'));
    verifySuccess(run(directory, '--check'));
  });
}

test('rejects an overflowing ZIP64 compressed marker size and preserves checksums', async (t) => {
  const { directory, path } = await fixture(t);
  const entries = [...portableEntries.slice(0, 2), ['portable.flag', 'portable']];
  const encoding = { zip64: true, deflate: true };
  await writeFile(path(portable), portableZip(entries, encoding));
  verifySuccess(run(directory, '--write-checksums'));
  verifySuccess(run(directory, '--check'));
  const previous = await readFile(path(sumsName));

  const overflowingMarker = [...entries[2], 0, BigInt(Number.MAX_SAFE_INTEGER) + 1n];
  await writeFile(path(portable), portableZip([...entries.slice(0, 2), overflowingMarker], encoding));
  for (const mode of ['--check', '--write-checksums']) {
    const result = run(directory, mode);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ZIP64 value exceeds safe integer range/);
    assert.deepEqual(await readFile(path(sumsName)), previous);
  }
});

test('write mode refuses an invalid portable ZIP before creating checksums', async (t) => {
  const { directory, path } = await fixture(t);
  await writeFile(path(portable), 'invalid archive');
  const result = run(directory, '--write-checksums');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing ZIP end/);
  assert.doesNotMatch(result.stdout, /\[OK\]/);
  await assert.rejects(stat(path(sumsName)), { code: 'ENOENT' });
});

for (const [description, modify, diagnostic] of invalidCases) {
  test(description + ' fails in either mode and preserves the existing checksum file', async (t) => {
    const staged = await fixture(t);
    const { directory, path } = staged;
    verifySuccess(run(directory, '--write-checksums'));
    const previous = await readFile(path(sumsName));
    await modify(staged);
    for (const mode of ['--check', '--write-checksums']) {
      const result = run(directory, mode);
      assert.equal(result.status, 1);
      assert.match(result.stderr, diagnostic);
      assert.deepEqual(await readFile(path(sumsName)), previous);
    }
  });

  if (description === 'nonmatching local member name') {
    test(description + ' is rejected before writing the first checksum file', async (t) => {
      const staged = await fixture(t);
      await modify(staged);
      const result = run(staged.directory, '--write-checksums');
      assert.equal(result.status, 1);
      assert.match(result.stderr, diagnostic);
      await assert.rejects(stat(staged.path(sumsName)), { code: 'ENOENT' });
    });
  }
}

test('a staged Windows and Linux launch still requires both and never silently skips an existing DMG', async t => {
  const { directory, path } = await fixture(t);
  const check = (...args) => spawnSync(process.execPath,
    [script, '--write-checksums', '--staging', directory, '--version', version, '--studio-only', ...args], { encoding: 'utf8' });
  await Promise.all([...Object.values(components), inventoryName].map(name => unlink(path(name))));
  assert.match(check('--defer-macos').stderr, /Unexpected files/);
  await unlink(path(dmg));
  assert.match(check().stderr, /Apple Silicon DMG/);
  verifySuccess(check('--defer-macos'));
  assert.equal((await readFile(path(sumsName), 'utf8')).trim().split('\n').length, 6);
  await unlink(path(appimage));
  assert.match(check('--defer-macos').stderr, /Linux x86-64 AppImage/);
});
