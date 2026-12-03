import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./stage-unix-release-assets.mjs', import.meta.url));
const version = '1.2.3-rc.1+build';
const debName = 'Art-Studio-1.2.3-rc.1+build-linux-amd64-experimental.deb';
const appimageName = 'Art-Studio-1.2.3-rc.1+build-linux-x86_64-experimental.AppImage';
const dmgName = 'Art-Studio_1.2.3-rc.1+build_aarch64.dmg';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'art-unix-assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const staging = join(root, 'release');
  await mkdir(staging);
  const deb = join(root, 'actual-build.deb');
  const appimage = join(root, 'actual-build.AppImage');
  const dmg = join(root, 'actual-build.dmg');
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

test('stages the Apple Silicon DMG under the verifier name', async (t) => {
  const { staging, dmg, run } = await fixture(t);
  const result = run('--dmg', dmg);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await readdir(staging), [dmgName]);
  assert.deepEqual(await readFile(join(staging, dmgName)), await readFile(dmg));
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

test('a second-file collision rolls back the new Debian package only', async (t) => {
  const { staging, deb, appimage, run } = await fixture(t);
  const previous = join(staging, appimageName);
  await writeFile(previous, 'Previous release asset');
  await writeFile(join(staging, 'latest.json'), '{}');
  const result = run('--deb', deb, '--appimage', appimage);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /already exists/);
  assert.deepEqual((await readdir(staging)).sort(), [appimageName, 'latest.json'].sort());
  assert.equal(await readFile(previous, 'utf8'), 'Previous release asset');
  assert.equal(await readFile(join(staging, 'latest.json'), 'utf8'), '{}');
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
