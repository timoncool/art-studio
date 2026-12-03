import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const script = fileURLToPath(new URL('./build-manual-update-manifest.mjs', import.meta.url));
const version = '1.2.3-rc.1+build.7';
const outputName = 'manual-update.json';
const assets = [
  ['windows-portable-x86_64', 'Art-Studio-1.2.3-rc.1+build.7-portable-windows-x64.zip'],
  ['linux-deb-x86_64', 'Art-Studio-1.2.3-rc.1+build.7-linux-amd64-experimental.deb'],
  ['linux-appimage-x86_64', 'Art-Studio-1.2.3-rc.1+build.7-linux-x86_64-experimental.AppImage'],
  ['macos-dmg-aarch64', 'Art-Studio_1.2.3-rc.1+build.7_aarch64.dmg'],
];

async function stage(t) {
  const root = await mkdtemp(join(tmpdir(), 'art-manual-update-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const staging = join(root, 'staging');
  await mkdir(staging);

  const packages = [];
  for (const [profile, file] of assets) {
    const payload = Buffer.concat([Buffer.from(profile), Buffer.alloc(128 * 1024, profile.length)]);
    const signature = Buffer.from(`fake signature for ${profile}`).toString('base64');
    await writeFile(join(staging, file), payload);
    await writeFile(join(staging, file + '.sig'), signature);
    packages.push({
      profile,
      file,
      url: 'https://github.com/timoncool/art-studio/releases/download/v1.2.3-rc.1%2Bbuild.7/' + file.replace('+', '%2B'),
      bytes: payload.length,
      sha256: createHash('sha256').update(payload).digest('hex'),
      signature,
    });
  }
  return { root, staging, manifest: { schema: 1, version, packages } };
}

function build(staging, out = outputName) {
  return run(process.execPath, [script, '--staging', staging, '--version', version, '--out', out]);
}

test('writes the same ordered UTF-8 manifest on repeated builds', async (t) => {
  const { staging, manifest } = await stage(t);
  const nested = join('metadata', outputName);
  await mkdir(join(staging, 'metadata'));
  await build(staging);
  await build(staging, nested);
  const first = await readFile(join(staging, outputName));
  assert.deepEqual(JSON.parse(first.toString('utf8')), manifest);
  assert.equal(first.at(-1), 0x0a);
  assert.deepEqual(await readFile(join(staging, nested)), first);
});

test('refuses missing or mismatched assets before writing output', async (t) => {
  for (const missing of [assets[2][1], assets[3][1] + '.sig']) {
    await t.test(missing, async (subtest) => {
      const { staging } = await stage(subtest);
      await rm(join(staging, missing));
      await writeFile(join(staging, missing.toLowerCase() + '.wrong'), 'other release');
      await assert.rejects(build(staging), (error) => error.code === 1 &&
        error.stderr.includes(missing + ': missing from staging'));
      assert.ok(!(await readdir(staging)).includes(outputName));
    });
  }
});

test('requires nonempty regular packages', async (t) => {
  const { staging } = await stage(t);
  const path = join(staging, assets[0][1]);
  await writeFile(path, '');
  await assert.rejects(build(staging), /expected a nonempty regular file/);
  await rm(path);
  await mkdir(path);
  await assert.rejects(build(staging), /expected a nonempty regular file/);
  assert.ok(!(await readdir(staging)).includes(outputName));
});

test('enforces canonical base64 and the 16 KiB sidecar limit', async (t) => {
  const { staging, manifest } = await stage(t);
  const sidecar = join(staging, assets[1][1] + '.sig');
  await writeFile(sidecar, 'Zh==');
  await assert.rejects(build(staging), /expected a canonical base64 detached signature/);
  await writeFile(sidecar, 'A'.repeat(16 * 1024 + 4));
  await assert.rejects(build(staging), /signature exceeds 16 KiB/);
  assert.ok(!(await readdir(staging)).includes(outputName));

  const signature = 'A'.repeat(16 * 1024);
  await writeFile(sidecar, signature);
  await build(staging);
  manifest.packages[1].signature = signature;
  assert.deepEqual(JSON.parse(await readFile(join(staging, outputName), 'utf8')), manifest);
});

test('refuses output paths outside staging, including via a linked parent', async (t) => {
  const { root, staging } = await stage(t);
  await symlink(root, join(staging, 'outside'), 'junction');
  for (const out of [join(root, outputName), join('..', outputName), join('outside', outputName)]) {
    await assert.rejects(build(staging, out), /--out must name a file inside the staging directory/);
  }
  assert.deepEqual(await readdir(root), ['staging']);
});

test('preserves an existing output and cleans the temporary file', async (t) => {
  const { staging } = await stage(t);
  const destination = join(staging, outputName);
  const existing = Buffer.from([0x00, 0x01, 0xff]);
  await writeFile(destination, existing);
  const filenames = await readdir(staging);
  await assert.rejects(build(staging), /already exists/);
  assert.deepEqual(await readFile(destination), existing);
  assert.deepEqual(await readdir(staging), filenames);
});

test('only one concurrent publisher can create the output', async (t) => {
  const { staging, manifest } = await stage(t);
  const filenames = await readdir(staging);
  const results = await Promise.allSettled([build(staging), build(staging)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const loser = results.find((result) => result.status === 'rejected');
  assert.match(loser.reason.stderr, /already exists/);
  assert.deepEqual(JSON.parse(await readFile(join(staging, outputName), 'utf8')), manifest);
  assert.deepEqual((await readdir(staging)).sort(), [...filenames, outputName].sort());
});
