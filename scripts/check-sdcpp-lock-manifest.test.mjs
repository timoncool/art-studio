import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkSdcppCatalogue, isActiveSdcppRelease } from './check-sdcpp-lock-manifest.mjs';

const catalogue = JSON.parse(readFileSync(new URL('../docs/components/1/components.json', import.meta.url), 'utf8'));

function fixture() {
    const document = structuredClone(catalogue);
    const { releases } = document.engines.sdcpp;
    const active = releases.filter(isActiveSdcppRelease);
    const targets = ['cuda12', 'vulkan'].map(accelerator => {
        for (const release of active) {
            const build = release.builds.find(row => row.platform === 'windows-x86_64' && row.accelerator === accelerator);
            if (build) return { release, build };
        }
        assert.fail(`Missing Windows ${accelerator} fixture template`);
    });
    const [cuda, vulkan] = targets;
    return { document, releases, cuda, vulkan };
}

function fixtureRelease(builds) {
    return { version: randomBytes(20).toString('hex'), protocol: 'sdcpp-c-1', builds };
}

test('accepts the checked-in SDCPP catalogue metadata', () => {
    assert.deepEqual(checkSdcppCatalogue(catalogue), []);
});

test('accepts same-target ID reuse for a CUDA-only prepend and shared IDs across hosts', () => {
    const { document, releases, cuda } = fixture();
    const linux = { ...cuda.build, platform: 'linux-x86_64', marker: 'engine/libstable-diffusion.so' };
    for (const build of [cuda.build, linux]) {
        releases.unshift(fixtureRelease([build]));
        assert.deepEqual(checkSdcppCatalogue(document), []);
        releases.shift();
    }
    releases.unshift(fixtureRelease([cuda.build, linux]));
    assert.deepEqual(checkSdcppCatalogue(document), []);
});

test('reports both locations only when same-host winners share an ID', () => {
    const { document, releases, cuda, vulkan } = fixture();
    const release = fixtureRelease([{ ...cuda.build, id: vulkan.build.id }]);
    releases.unshift(release);
    const retainedIndex = releases.indexOf(vulkan.release);
    const buildIndex = vulkan.release.builds.indexOf(vulkan.build);
    const errors = checkSdcppCatalogue(document);
    assert.ok(errors[0].includes(`releases[0].builds[0] (${release.version}) uses component ID ${vulkan.build.id} for windows-x86_64/cuda12`));
    assert.ok(errors[0].includes(`windows-x86_64/vulkan at engines.sdcpp.releases[${retainedIndex}].builds[${buildIndex}] (${vulkan.release.version})`));

    releases.unshift(fixtureRelease([cuda.build]));
    assert.deepEqual(checkSdcppCatalogue(document), []);
    releases.shift();
    assert.deepEqual(checkSdcppCatalogue(document), errors);

    release.withdrawn = true;
    assert.deepEqual(checkSdcppCatalogue(document), []);
    release.withdrawn = false;
    release.protocol = 'sdcpp-c-future';
    assert.deepEqual(checkSdcppCatalogue(document), []);
});

test('combines coverage across compatible releases and rejects duplicate targets within a release', () => {
    const { document, cuda, vulkan } = fixture();
    const older = fixtureRelease([cuda.build]);
    document.engines.sdcpp.releases = [fixtureRelease([vulkan.build]), older];
    assert.deepEqual(checkSdcppCatalogue(document), []);

    older.builds.push(cuda.build);
    const [error] = checkSdcppCatalogue(document);
    assert.match(error, /duplicates target windows-x86_64\/cuda12/);
});

test('newer incompatible and withdrawn releases cannot supply required Windows coverage', () => {
    const { document, releases, vulkan } = fixture();
    for (const release of releases) {
        release.builds = release.builds.filter(build => build.platform !== 'windows-x86_64' || build.accelerator !== 'vulkan');
    }
    releases.unshift(
        { ...fixtureRelease([vulkan.build]), protocol: 'sdcpp-c-future' },
        { ...fixtureRelease([vulkan.build]), withdrawn: true },
    );
    const errors = checkSdcppCatalogue(document);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /missing required target windows-x86_64\/vulkan/);
});

test('checks library names of declared Linux and macOS builds', () => {
    const { document, releases, cuda } = fixture();
    const linux = { ...cuda.build, id: 'sd-engine-linux-cuda12', platform: 'linux-x86_64', marker: 'engine/libstable-diffusion.so' };
    const mac = { ...cuda.build, id: 'sd-engine-macos-metal', platform: 'macos-aarch64', accelerator: 'metal', marker: 'engine/libstable-diffusion.dylib' };
    releases.unshift(fixtureRelease([linux, mac]));
    assert.deepEqual(checkSdcppCatalogue(document), []);
    linux.marker = mac.marker;
    mac.marker = cuda.build.marker;
    assert.deepEqual(checkSdcppCatalogue(document).map(error => error.split('marker must name ')[1]),
        ['libstable-diffusion.so', 'libstable-diffusion.dylib']);
});

test('rejects moving revisions and invalid retained size or digest fields', () => {
    const { document, cuda } = fixture();
    cuda.release.version = 'master';
    cuda.build.marker_bytes = 0;
    cuda.build.bytes = -1;
    cuda.build.sha256 = 'z'.repeat(64);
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
