import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { conditional, progressV2, requiredExportNames } from './check-sdcpp-abi-manifest.mjs';
import { verifySdcppAbiArtifact } from './verify-sdcpp-abi-artifact.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const nm = names => names.map(name => '0000000000041250 T ' + name).join('\n');
const cli = fileURLToPath(new URL('./verify-sdcpp-abi-artifact.mjs', import.meta.url));

function fixture(t) {
    const directory = mkdtempSync(join(tmpdir(), 'sdcpp-abi-artifact-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    const save = (name, contents) => {
        const path = join(directory, name);
        writeFileSync(path, contents);
        return path;
    };
    const archive = 'synthetic SDCPP archive evidence';
    const engine = nm([...requiredExportNames, progressV2]);
    const ggml = nm([conditional]);
    const build = {
        id: 'sd-engine-cpu', platform: 'linux-x86_64', accelerator: 'cpu',
        bytes: Buffer.byteLength(archive), sha256: sha256(archive), marker_bytes: 1000,
    };
    const release = { version: '4da3dd9', protocol: 'sdcpp-c-1', builds: [build] };
    const catalogue = { engines: { sdcpp: { releases: [release] } } };
    const expected = {
        schema: 'sdcpp-abi-artifact/v1', version: release.version, protocol: release.protocol,
        buildId: build.id, platform: build.platform, accelerator: build.accelerator,
        archiveSha256: build.sha256, engineReportSha256: sha256(engine), ggmlReportSha256: sha256(ggml),
    };
    const paths = {
        archive: save('local package.zip', archive),
        engineReport: save('engine report.txt', engine),
        ggmlReport: save('ggml report.txt', ggml),
    };
    return { catalogue, release, build, expected, paths, save };
}

test('matches the local archive and saved reports to the selected release and build', async t => {
    const { catalogue, expected, paths, save } = fixture(t);
    assert.deepEqual(await verifySdcppAbiArtifact(catalogue, expected, paths), []);
    const args = [
        cli, save('catalogue.json', JSON.stringify(catalogue)), save('expected source.json', JSON.stringify(expected)),
        paths.archive, paths.engineReport, paths.ggmlReport,
    ];
    const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    assert.match(result.stdout, /checks passed for sd-engine-cpu at 4da3dd9/);
    assert.match(result.stdout, /Report generation, C signatures, and native loading are unverified/);

    const incomplete = spawnSync(process.execPath, args.slice(0, -1), { encoding: 'utf8' });
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stderr, /both a ggml report and its expected SHA-256/);
    assert.doesNotMatch(incomplete.stdout, /checks passed/);
});

test('rejects changed release, slot, protocol, or archive pins', async t => {
    const { catalogue, release, build, expected, paths } = fixture(t);
    const verify = overrides => verifySdcppAbiArtifact(catalogue, { ...expected, ...overrides }, paths);
    await assert.rejects(verify({ version: '4da3dd90' }), /one catalogue release/);
    await assert.rejects(verify({ accelerator: 'vulkan' }), /one catalogue build/);
    await assert.rejects(verify({ buildId: 'different-slot' }), /build ID mismatch/);
    await assert.rejects(verify({ archiveSha256: '0'.repeat(64) }), /does not match the catalogue/);
    release.protocol = 'sdcpp-c-2';
    await assert.rejects(verify({}), /protocol mismatch/);
    release.protocol = expected.protocol;
    release.builds.push({ ...build, id: 'duplicate-slot' });
    await assert.rejects(verify({}), /one catalogue build/);
});

test('compares local archive and report bytes independently', async t => {
    const { catalogue, build, expected, paths, save } = fixture(t);
    const verify = changes => verifySdcppAbiArtifact(catalogue, expected, { ...paths, ...changes });
    assert.deepEqual(await verify({ archive: save('wrong-size.zip', 'tampered') }), [
        'Archive bytes mismatch: expected ' + build.bytes + ', got 8',
        'Archive SHA-256 mismatch',
    ]);
    assert.deepEqual(await verify({ archive: save('wrong-hash.zip', 'x'.repeat(build.bytes)) }), ['Archive SHA-256 mismatch']);
    await assert.rejects(verify({ engineReport: save('edited-engine.txt', nm([...requiredExportNames, 'other'])) }),
        /Engine report SHA-256 mismatch/);
    await assert.rejects(verify({ ggmlReport: paths.engineReport }), /ggml report SHA-256 mismatch/);
    await assert.rejects(verify({ ggmlReport: undefined }), /both a ggml report and its expected SHA-256/);
    const { ggmlReportSha256, ...engineOnly } = expected;
    const { ggmlReport, ...enginePaths } = paths;
    assert.deepEqual(await verifySdcppAbiArtifact(catalogue, engineOnly, enginePaths), []);
});

test('rejects correctly hashed reports which lack a required export', async t => {
    const { catalogue, expected, paths, save } = fixture(t);
    const engine = nm([...requiredExportNames.filter(name => name !== 'sd_version'), progressV2]);
    const ggml = nm([conditional, 'sd_version']);
    expected.engineReportSha256 = sha256(engine);
    expected.ggmlReportSha256 = sha256(ggml);
    paths.engineReport = save('incomplete-engine.txt', engine);
    paths.ggmlReport = save('unrelated-symbol-in-ggml.txt', ggml);
    assert.deepEqual(await verifySdcppAbiArtifact(catalogue, expected, paths), ['Missing engine export: sd_version']);
});
