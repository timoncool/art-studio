import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkSdcppExports, decodeExportReport } from './check-sdcpp-exports.mjs';

const usage = [
    'Usage: node scripts/verify-sdcpp-abi-artifact.mjs <catalogue.json> <expected-source.json> <archive> <engine-report> [ggml-report]',
    'Expected source fields: schema (sdcpp-abi-artifact/v1), version, protocol, buildId, platform, accelerator,',
    'archiveSha256, engineReportSha256, and ggmlReportSha256 when a ggml report is supplied.',
].join('\n');
const platforms = new Map([
    ['windows-x86_64', 'windows'],
    ['linux-x86_64', 'linux'],
    ['macos-aarch64', 'macos'],
]);

function digest(value) {
    return typeof value === 'string' && /^[\da-f]{64}$/i.test(value);
}

function selectedBuild(catalogue, expected) {
    if (expected?.schema !== 'sdcpp-abi-artifact/v1' ||
        typeof expected.version !== 'string' || !/^[\da-f]{7,40}$/i.test(expected.version) ||
        expected.protocol !== 'sdcpp-c-1' || typeof expected.buildId !== 'string' || !expected.buildId ||
        !platforms.has(expected.platform) || typeof expected.accelerator !== 'string' || !expected.accelerator ||
        !digest(expected.archiveSha256) || !digest(expected.engineReportSha256) ||
        (expected.ggmlReportSha256 !== undefined && !digest(expected.ggmlReportSha256))) {
        throw new Error('Invalid expected source manifest for sdcpp-abi-artifact/v1');
    }

    const releases = catalogue?.engines?.sdcpp?.releases;
    const matches = Array.isArray(releases) ? releases.filter(release => release?.version === expected.version) : [];
    if (matches.length !== 1) throw new Error('Expected one catalogue release for SDCPP version ' + expected.version);
    const [release] = matches;
    if (release.protocol !== expected.protocol) {
        throw new Error('SDCPP catalogue protocol mismatch for version ' + expected.version);
    }
    const builds = Array.isArray(release.builds) ? release.builds.filter(build =>
        build?.platform === expected.platform && build?.accelerator === expected.accelerator) : [];
    const target = expected.platform + '/' + expected.accelerator;
    if (builds.length !== 1) throw new Error('Expected one catalogue build for SDCPP target ' + target);
    const [build] = builds;
    if (build.id !== expected.buildId) throw new Error('SDCPP catalogue build ID mismatch for ' + target);
    if (!Number.isSafeInteger(build.bytes) || build.bytes <= 0 || !digest(build.sha256)) {
        throw new Error('Invalid catalogue archive bytes or SHA-256 for ' + build.id);
    }
    if (expected.archiveSha256.toLowerCase() !== build.sha256.toLowerCase()) {
        throw new Error('Expected source archive SHA-256 does not match the catalogue for ' + build.id);
    }
    return build;
}

async function archiveFingerprint(path) {
    if (!(await stat(path)).isFile()) throw new Error('Expected a local archive file: ' + path);
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of createReadStream(path)) {
        bytes += chunk.length;
        hash.update(chunk);
    }
    return { bytes, sha256: hash.digest('hex') };
}

function verifyReport(path, sha256, name) {
    const bytes = readFileSync(path);
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== sha256.toLowerCase()) throw new Error(name + ' report SHA-256 mismatch');
    return decodeExportReport(bytes);
}

export async function verifySdcppAbiArtifact(catalogue, expected, { archive, engineReport, ggmlReport }) {
    const build = selectedBuild(catalogue, expected);
    if ((ggmlReport === undefined) !== (expected.ggmlReportSha256 === undefined)) {
        throw new Error('Provide both a ggml report and its expected SHA-256, or omit both');
    }
    const actual = await archiveFingerprint(archive);
    const errors = [];
    if (actual.bytes !== build.bytes) errors.push('Archive bytes mismatch: expected ' + build.bytes + ', got ' + actual.bytes);
    if (actual.sha256 !== build.sha256.toLowerCase()) errors.push('Archive SHA-256 mismatch');
    if (errors.length) return errors;

    const engine = verifyReport(engineReport, expected.engineReportSha256, 'Engine');
    const ggml = ggmlReport === undefined ? undefined : verifyReport(ggmlReport, expected.ggmlReportSha256, 'ggml');
    return checkSdcppExports(platforms.get(expected.platform), engine, ggml);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    try {
        const [cataloguePath, expectedPath, archive, engineReport, ggmlReport, ...extra] = process.argv.slice(2);
        if (!cataloguePath || !expectedPath || !archive || !engineReport || extra.length) throw new Error(usage);
        const catalogue = JSON.parse(readFileSync(cataloguePath, 'utf8'));
        const expected = JSON.parse(readFileSync(expectedPath, 'utf8'));
        const errors = await verifySdcppAbiArtifact(catalogue, expected, { archive, engineReport, ggmlReport });
        if (errors.length) throw new Error(errors.join('\n'));
        console.log('SDCPP archive and ABI report checks passed for ' + expected.buildId + ' at ' + expected.version);
        if (ggmlReport === undefined) console.log('ggml export unverified. Provide a separate report if the package contains a ggml library.');
        console.log('Archive and report hashes match their supplied pins. Report generation, C signatures, and native loading are unverified.');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
