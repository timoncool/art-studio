import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkSdcppCatalogue } from './check-sdcpp-lock-manifest.mjs';

const catalogue = JSON.parse(readFileSync(new URL('../docs/components/1/components.json', import.meta.url), 'utf8'));

function fixture() {
    const document = structuredClone(catalogue);
    return { document, releases: document.engines.sdcpp.releases, builds: document.engines.sdcpp.releases[0].builds };
}

test('accepts the checked-in SDCPP catalogue metadata', () => {
    assert.deepEqual(checkSdcppCatalogue(catalogue), []);
});

test('requires the Windows targets on the active release and rejects duplicates within each release', () => {
    const { document, releases, builds } = fixture();
    const vulkanIndex = builds.findIndex(build => build.platform === 'windows-x86_64' && build.accelerator === 'vulkan');
    assert.ok(vulkanIndex >= 0);
    builds.splice(vulkanIndex, 1);
    releases[1].builds.push(releases[1].builds[0]);
    const errors = checkSdcppCatalogue(document);
    assert.equal(errors.length, 2);
    assert.match(errors[0], /missing required target windows-x86_64\/vulkan/);
    assert.match(errors[1], /duplicates target windows-x86_64\/cuda12/);
});

test('checks library names of declared Linux and macOS builds', () => {
    const { document, builds } = fixture();
    const linux = builds.find(build => build.platform === 'linux-x86_64')
        ?? { ...builds[0], platform: 'linux-x86_64', marker: 'engine/libstable-diffusion.so' };
    if (!builds.includes(linux)) builds.push(linux);
    const mac = builds.find(build => build.platform === 'macos-aarch64')
        ?? { ...builds[0], platform: 'macos-aarch64', accelerator: 'metal', marker: 'engine/libstable-diffusion.dylib' };
    if (!builds.includes(mac)) builds.push(mac);
    assert.deepEqual(checkSdcppCatalogue(document), []);
    linux.marker = mac.marker;
    mac.marker = builds[0].marker;
    assert.deepEqual(checkSdcppCatalogue(document).map(error => error.split('marker must name ')[1]),
        ['libstable-diffusion.so', 'libstable-diffusion.dylib']);
});

test('rejects moving revisions and invalid retained size or digest fields', () => {
    const { document, releases, builds } = fixture();
    releases[0].version = 'master';
    builds[0].marker_bytes = 0;
    builds[0].bytes = -1;
    builds[0].sha256 = 'z'.repeat(64);
    const errors = checkSdcppCatalogue(document);
    assert.equal(errors.length, 3);
    assert.match(errors[0], /version must be a Git commit hash/);
    assert.match(errors[1], /bytes must be a positive safe integer/);
    assert.match(errors[2], /sha256 must be 64 hexadecimal characters/);
});

test('fails on absent catalogue data or absence of an active release', () => {
    assert.match(checkSdcppCatalogue({})[0], /Missing engines.sdcpp.releases/);
    const { document, releases } = fixture();
    for (const release of releases) release.withdrawn = true;
    assert.deepEqual(checkSdcppCatalogue(document), ['No active SDCPP release in the component catalogue']);
});
