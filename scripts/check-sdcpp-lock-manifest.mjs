import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const cataloguePath = new URL('../docs/components/1/components.json', import.meta.url);
const libraryByPlatform = new Map([
    ['windows-x86_64', 'stable-diffusion.dll'],
    ['linux-x86_64', 'libstable-diffusion.so'],
    ['macos-aarch64', 'libstable-diffusion.dylib'],
]);
const accelerators = new Set(['cuda13', 'cuda12', 'vulkan', 'metal', 'cpu']);
// The accepted release ledger identifies these builds in the active catalogue.
const required = ['windows-x86_64/cuda12', 'windows-x86_64/vulkan'];

function positiveBytes(value) {
    return Number.isSafeInteger(value) && value > 0;
}

export function checkSdcppCatalogue(catalogue) {
    const releases = catalogue?.engines?.sdcpp?.releases;
    if (!Array.isArray(releases) || releases.length === 0) {
        return ['Missing engines.sdcpp.releases in the component catalogue'];
    }

    const errors = [];
    const versions = new Set();
    const active = releases.findIndex(release => release?.withdrawn !== true);
    if (active < 0) errors.push('No active SDCPP release in the component catalogue');

    for (const [index, release] of releases.entries()) {
        const revision = release?.version;
        const label = 'engines.sdcpp.releases[' + index + ']';
        // The catalogue stores fork commit identifiers, including historical short hashes.
        if (typeof revision !== 'string' || revision.length < 7 || revision.length > 40 || /[^0-9a-f]/i.test(revision)) {
            errors.push(label + ' version must be a Git commit hash or abbreviated commit hash');
        } else {
            const normalized = revision.toLowerCase();
            if (versions.has(normalized)) errors.push(label + ' repeats a release revision');
            versions.add(normalized);
        }
        if (!Array.isArray(release?.builds)) {
            errors.push(label + ' builds must be an array');
            continue;
        }

        const targets = new Set();
        for (const [buildIndex, build] of release.builds.entries()) {
            const row = label + '.builds[' + buildIndex + ']';
            const platform = build?.platform;
            const accelerator = build?.accelerator;
            const expectedLibrary = libraryByPlatform.get(platform);
            if (!expectedLibrary) errors.push(row + ' has an unknown platform');
            if (!accelerators.has(accelerator)) errors.push(row + ' has an unknown accelerator');
            if (expectedLibrary && accelerators.has(accelerator)) {
                const target = platform + '/' + accelerator;
                if (targets.has(target)) errors.push(row + ' duplicates target ' + target);
                targets.add(target);
                if (typeof build.marker !== 'string' || build.marker.split('/').at(-1) !== expectedLibrary) {
                    errors.push(row + ' marker must name ' + expectedLibrary);
                }
            }
            if (!positiveBytes(build?.bytes)) errors.push(row + ' bytes must be a positive safe integer');
            if (typeof build?.sha256 !== 'string' || build.sha256.length !== 64 || /[^0-9a-f]/i.test(build.sha256)) {
                errors.push(row + ' sha256 must be 64 hexadecimal characters');
            }
            // In the Program schema, omitted or zero marker_bytes means "any size".
            if (build?.marker_bytes !== undefined && build.marker_bytes !== 0 && !positiveBytes(build.marker_bytes)) {
                errors.push(row + ' marker_bytes must be zero or a positive safe integer');
            }
        }
        if (index === active) {
            for (const target of required) {
                if (!targets.has(target)) errors.push(label + ' is missing required target ' + target);
            }
        }
    }
    return errors;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    try {
        const errors = checkSdcppCatalogue(JSON.parse(readFileSync(cataloguePath, 'utf8')));
        if (errors.length) {
            console.error(errors.join('\n'));
            process.exitCode = 1;
        } else {
            console.log('SDCPP component catalogue metadata passed');
            console.log('Upstream lock verified: false. The component catalogue records fork revisions and archive metadata. It has no upstream revisions or native proof.');
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
