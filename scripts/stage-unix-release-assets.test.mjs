import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { portableZip } from './windows-portable-zip.fixture.mjs';

const script = fileURLToPath(new URL('./stage-unix-release-assets.mjs', import.meta.url));
const verifier = fileURLToPath(new URL('./verify-release-assets.mjs', import.meta.url));
const version = '1.2.3-rc.1+build';
const debName = 'Art-Studio-1.2.3-rc.1+build-linux-amd64-experimental.deb';
const appimageName = 'Art-Studio-1.2.3-rc.1+build-linux-x86_64-experimental.AppImage';
const dmgName = 'Art-Studio_1.2.3-rc.1+build_aarch64.dmg';
const execute = promisify(execFile);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'art-unix-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const staging = join(root, 'release Ω');
  await mkdir(staging);
  const deb = join(root, 'Linux сборка.deb');
  const appimage = join(root, 'Linux сборка.AppImage');
  const dmg = join(root, 'macOS сборка.dmg');
  await writeFile(deb, 'Debian package');
  await writeFile(appimage, 'AppImage');
  await writeFile(dmg, 'Disk image');
  const run = (...args) => spawnSync(process.execPath, [script, '--staging', staging, '--version', version, ...args], { encoding: 'utf8' });
  return { root, staging, deb, appimage, dmg, run };
}

test('stages a Linux pair under the verifier names and keeps both sources', async (t) => {
  const { staging, deb, appimage, run } = await fixture(t);
  const result = run('--deb', deb, '--appimage', appimage);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual((await readdir(staging)).sort(), [debName, appimageName].sort());
  assert.deepEqual(await readFile(join(staging, debName)), await readFile(deb));
  assert.deepEqual(await readFile(join(staging, appimageName)), await readFile(appimage));
});

test('concurrent staging publishes the Linux pair from one invocation', async (t) => {
  const { root, staging, deb, appimage } = await fixture(t);
  const otherDeb = join(root, 'second.deb');
  const otherAppimage = join(root, 'second.AppImage');
  await writeFile(otherDeb, 'Another Debian package');
  await writeFile(otherAppimage, 'Another AppImage');

  const pairs = [[deb, appimage], [otherDeb, otherAppimage]];
  const results = await Promise.allSettled(pairs.map(([debSource, appimageSource]) =>
    execute(process.execPath, [script, '--staging', staging, '--version', version,
      '--deb', debSource, '--appimage', appimageSource])));

  assert.deepEqual(results.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  const winner = results.findIndex(({ status }) => status === 'fulfilled');
  const loser = results[1 - winner];
  assert.equal(loser.reason.code, 1);
  assert.match(loser.reason.stderr, /already exists/);
  assert.deepEqual((await readdir(staging)).sort(), [debName, appimageName].sort());
  assert.deepEqual(await readFile(join(staging, debName)), await readFile(pairs[winner][0]));
  assert.deepEqual(await readFile(join(staging, appimageName)), await readFile(pairs[winner][1]));
});

test('a failure publishing the AppImage rolls back the Debian link and permits a retry', async (t) => {
  const { root, staging, deb, appimage, run } = await fixture(t);
  const predecessor = '.stage-unix-predecessor';
  await mkdir(join(staging, predecessor));
  const preload = join(root, 'fail-appimage-link.mjs');
  await writeFile(preload, `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { basename, dirname, join } from 'node:path';

    const link = fs.link;
    fs.link = async (source, destination) => {
      if (basename(destination) === ${JSON.stringify(appimageName)}) {
        await fs.lstat(join(dirname(destination), ${JSON.stringify(debName)}));
        throw Object.assign(new Error('Injected AppImage link failure'), { code: 'EIO' });
      }
      await link(source, destination);
    };
    syncBuiltinESMExports();
  `);
  const args = ['--deb', deb, '--appimage', appimage];
  const failed = spawnSync(process.execPath,
    ['--import', pathToFileURL(preload).href, script, '--staging', staging, '--version', version, ...args],
    { encoding: 'utf8' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Injected AppImage link failure/);
  assert.deepEqual(await readdir(staging), [predecessor]);

  const retried = run(...args);
  assert.equal(retried.status, 0, retried.stderr);
  assert.deepEqual((await readdir(staging)).sort(), [predecessor, debName, appimageName].sort());
  assert.deepEqual(await readFile(join(staging, debName)), await readFile(deb));
  assert.deepEqual(await readFile(join(staging, appimageName)), await readFile(appimage));
});

test('a regular AppImage replacement after source preflight still publishes a complete Linux pair', async (t) => {
  const { root, staging, deb, appimage } = await fixture(t);
  const preload = join(root, 'replace-appimage-after-stat.mjs');
  const replacement = 'Rebuilt AppImage package';
  const previous = join(root, 'previous.AppImage');
  await writeFile(preload, `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';

    const lstat = fs.lstat;
    fs.lstat = async (path, options) => {
      const stat = await lstat(path, options);
      if (path === ${JSON.stringify(appimage)}) {
        await fs.rename(path, ${JSON.stringify(previous)});
        await fs.writeFile(path, ${JSON.stringify(replacement)}, { flag: 'wx' });
      }
      return stat;
    };
    syncBuiltinESMExports();
  `);

  const result = spawnSync(process.execPath,
    ['--import', pathToFileURL(preload).href, script, '--staging', staging, '--version', version,
      '--deb', deb, '--appimage', appimage], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual((await readdir(staging)).sort(), [debName, appimageName].sort());
  assert.deepEqual(await readFile(join(staging, debName)), await readFile(deb));
  assert.equal(await readFile(join(staging, appimageName), 'utf8'), replacement);
  assert.equal(await readFile(previous, 'utf8'), 'AppImage');
});

test('stages the Apple Silicon DMG under the verifier name', async (t) => {
  const { staging, dmg, run } = await fixture(t);
  const result = run('--dmg', dmg);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await readdir(staging), [dmgName]);
  assert.deepEqual(await readFile(join(staging, dmgName)), await readFile(dmg));
});

test('builder handoff requires the selected version and preserves staged release files', async (t) => {
  const { root, staging, run } = await fixture(t);
  const bundle = join(root, 'fresh bundle');
  const deb = join(bundle, 'deb', `Art Studio_${version}_amd64.deb`);
  const image = join(bundle, 'appimage', `Art Studio_${version}_amd64.AppImage`);
  const dmg = join(bundle, 'dmg', `Art Studio_${version}_aarch64.dmg`);
  for (const format of ['deb', 'appimage', 'dmg']) await mkdir(join(bundle, format), { recursive: true });
  await writeFile(deb, 'New Debian package');
  await writeFile(join(bundle, 'appimage', 'Art Studio_1.2.2_amd64.AppImage'), 'Earlier build');

  const linux = ['--linux-bundle', bundle];
  const stale = run(...linux);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /expected one package ending in .+\.AppImage, found 0/);
  assert.deepEqual(await readdir(staging), []);

  await writeFile(image, 'New AppImage package');
  await writeFile(dmg, 'New Disk Image');
  await writeFile(join(staging, dmgName), 'Previously staged Disk Image');
  const mac = ['--macos-bundle', bundle];
  const collision = run(...mac);
  assert.equal(collision.status, 1);
  assert.match(collision.stderr, /already exists/);
  assert.equal(await readFile(join(staging, dmgName), 'utf8'), 'Previously staged Disk Image');

  const result = run(...linux);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual((await readdir(staging)).sort(), [debName, appimageName, dmgName].sort());
  assert.equal(await readFile(join(staging, debName), 'utf8'), 'New Debian package');
  assert.equal(await readFile(join(staging, appimageName), 'utf8'), 'New AppImage package');
  assert.equal(await readFile(join(staging, dmgName), 'utf8'), 'Previously staged Disk Image');
});

test('refuses a staging directory alias and permits a retry with the real directory', async (t) => {
  const { root, staging, dmg, run } = await fixture(t);
  const alias = join(root, 'release alias');
  await symlink(staging, alias, process.platform === 'win32' ? 'junction' : 'dir');

  const failed = spawnSync(process.execPath, [script, '--staging', alias, '--version', version, '--dmg', dmg],
    { encoding: 'utf8' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /expected an existing directory/);
  assert.deepEqual(await readdir(staging), []);

  const retried = run('--dmg', dmg);
  assert.equal(retried.status, 0, retried.stderr);
  assert.deepEqual(await readdir(staging), [dmgName]);
  assert.deepEqual(await readFile(join(staging, dmgName)), await readFile(dmg));
});

test('the release verifier writes and checks sums for staged Unix assets', async (t) => {
  const { staging, deb, appimage, dmg, run } = await fixture(t);
  for (const args of [['--deb', deb, '--appimage', appimage], ['--dmg', dmg]]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
  }

  const installer = `Art.Studio_${version}_x64-setup.exe`;
  const portable = `Art-Studio-${version}-portable-windows-x64.zip`;
  const signature = 'fixture-signature';
  const releaseUrl = `https://github.com/timoncool/art-studio/releases/download/v${version}/${installer}`;
  const components = {
    'art-trainer-cpu/windows-x86_64': 'trainer-cpu-win.zip',
    'art-trainer-cuda/windows-x86_64': 'trainer-cuda-win.zip',
    'art-trainer-cpu/linux-x86_64': 'trainer-cpu-linux.tar.gz',
    'art-trainer-cuda/linux-x86_64': 'trainer-cuda-linux.tar.gz',
    'art-trainer-cpu/macos-aarch64': 'trainer-cpu-mac.tar.gz',
    'art-trainer-mlx/macos-aarch64': 'trainer-mlx-mac.tar.gz',
    'art-plugin-animation/windows-x86_64': 'animation-win.zip',
    'art-plugin-animation/linux-x86_64': 'animation-linux.tar.gz',
    'art-plugin-animation/macos-aarch64': 'animation-mac.tar.gz',
  };
  const payloads = {
    [installer]: 'synthetic NSIS package',
    [installer + '.sig']: signature + '\r\n',
    [portable]: portableZip(),
    'latest.json': JSON.stringify({
      version,
      platforms: {
        'windows-x86_64': { url: releaseUrl, signature },
        'windows-x86_64-nsis': { url: releaseUrl, signature },
      },
    }),
    ...Object.fromEntries(Object.values(components).map((name) => [name, 'synthetic: ' + name])),
  };
  for (const [name, content] of Object.entries(payloads)) await writeFile(join(staging, name), content);
  const inventory = join(staging, 'components.json');
  await writeFile(inventory, JSON.stringify(components));

  const verify = (mode) => spawnSync(process.execPath,
    [verifier, mode, '--staging', staging, '--version', version, '--component-inventory', inventory],
    { encoding: 'utf8' });
  const write = verify('--write-checksums');
  assert.equal(write.status, 0, write.stderr);
  const sumsPath = join(staging, 'SHA256SUMS.txt');
  const sums = await readFile(sumsPath, 'utf8');
  for (const [name, source] of [[debName, deb], [appimageName, appimage], [dmgName, dmg]]) {
    const hash = createHash('sha256').update(await readFile(source)).digest('hex');
    assert.ok(sums.split('\n').includes(`${hash} *${name}`), name);
  }
  const check = verify('--check');
  assert.equal(check.status, 0, check.stderr);
  assert.equal(await readFile(sumsPath, 'utf8'), sums);
});

test('refuses partial Linux and mixed platform inputs without staging files', async (t) => {
  const { staging, deb, appimage, dmg, run } = await fixture(t);
  for (const args of [['--deb', deb], ['--appimage', appimage], ['--deb', deb, '--appimage', appimage, '--dmg', dmg]]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/);
  }
  assert.deepEqual(await readdir(staging), []);
});

test('refuses a directory and an empty source before committing any output', async (t) => {
  const { root, staging, deb, appimage, run } = await fixture(t);
  await writeFile(appimage, '');
  for (const source of [root, appimage]) {
    const result = run('--deb', deb, '--appimage', source);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /expected a nonempty regular file/);
    assert.deepEqual(await readdir(staging), []);
  }
});

test('refuses a symlink to a regular artifact', async (t) => {
  const { root, staging, dmg, run } = await fixture(t);
  const alias = join(root, 'alias.dmg');
  try {
    await symlink(dmg, alias, 'file');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('Windows symlink creation requires privileges');
    throw error;
  }
  const result = run('--dmg', alias);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /expected a nonempty regular file/);
  assert.deepEqual(await readdir(staging), []);
});

test('a missing final source or second-file collision leaves staging untouched', async (t) => {
  const { root, staging, deb, appimage, run } = await fixture(t);
  const previous = join(staging, appimageName);
  await writeFile(previous, 'Previous release asset');
  await writeFile(join(staging, 'latest.json'), '{}');
  const oldTime = new Date('2020-01-01T00:00:00Z');
  await utimes(staging, oldTime, oldTime);
  const { mtimeMs } = await stat(staging);
  for (const [source, expectedError] of [[join(root, 'missing.AppImage'), /ENOENT/], [appimage, /already exists/]]) {
    const result = run('--deb', deb, '--appimage', source);
    assert.equal(result.status, 1);
    assert.match(result.stderr, expectedError);
    assert.equal((await stat(staging)).mtimeMs, mtimeMs);
    assert.deepEqual((await readdir(staging)).sort(), [appimageName, 'latest.json'].sort());
    assert.equal(await readFile(previous, 'utf8'), 'Previous release asset');
    assert.equal(await readFile(join(staging, 'latest.json'), 'utf8'), '{}');
  }
});

test('an existing DMG is preserved and an unsafe version is rejected', async (t) => {
  const { staging, dmg, run } = await fixture(t);
  const previous = join(staging, dmgName);
  await writeFile(previous, 'Previous disk image');
  const collision = run('--dmg', dmg);
  assert.equal(collision.status, 1);
  assert.match(collision.stderr, /already exists/);
  const badVersion = run('--dmg', dmg, '--version', '../bad');
  assert.equal(badVersion.status, 1);
  assert.match(badVersion.stderr, /Usage:/);
  assert.deepEqual(await readdir(staging), [dmgName]);
  assert.equal(await readFile(previous, 'utf8'), 'Previous disk image');
});

test('preserves both existing Linux assets and can stage the same inputs in a fresh directory', async (t) => {
  const { root, staging, deb, appimage, run } = await fixture(t);
  const existing = [[debName, 'Previous Debian package'], [appimageName, 'Previous AppImage']];
  for (const [name, contents] of existing) await writeFile(join(staging, name), contents);
  const nextStaging = join(root, 'next release');
  await mkdir(nextStaging);
  const args = ['--deb', deb, '--appimage', appimage];

  const failed = run(...args);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /already exists/);
  assert.deepEqual((await readdir(staging)).sort(), [debName, appimageName].sort());
  for (const [name, contents] of existing) assert.equal(await readFile(join(staging, name), 'utf8'), contents);

  const retried = spawnSync(process.execPath, [script, '--staging', nextStaging, '--version', version, ...args],
    { encoding: 'utf8' });
  assert.equal(retried.status, 0, retried.stderr);
  assert.deepEqual((await readdir(nextStaging)).sort(), [debName, appimageName].sort());
  assert.deepEqual(await readFile(join(nextStaging, debName)), await readFile(deb));
  assert.deepEqual(await readFile(join(nextStaging, appimageName)), await readFile(appimage));
});
