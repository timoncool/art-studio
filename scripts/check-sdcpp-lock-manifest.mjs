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
// Coverage must be usable by the shipped adapter (art_engine_sdcpp::PROTOCOLS).
export const compatibleProtocols = new Set(['sdcpp-c-3', 'sdcpp-c-2', 'sdcpp-c-1']);
const required = ['windows-x86_64/cuda12', 'windows-x86_64/vulkan'];

function positiveBytes(value) {
    return Number.isSafeInteger(value) && value > 0;
}

export function isActiveSdcppRelease(release) {
    return release.withdrawn !== true && compatibleProtocols.has(release.protocol);
}

export function checkSdcppCatalogue(catalogue) {
    const releases = catalogue?.engines?.sdcpp?.releases;
    if (!Array.isArray(releases) || releases.length === 0) {
        return ['Missing engines.sdcpp.releases in the component catalogue'];
    }

    const errors = [];
    const versions = new Set();
    const active = releases.some(release => release?.withdrawn !== true);
    if (!active) errors.push('No active SDCPP release in the component catalogue');
    const winners = new Map();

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

        const compatible = isActiveSdcppRelease(release);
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
                if (compatible && !winners.has(target)) {
                    winners.set(target, { platform, build, location: `${row} (${revision})` });
                }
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
    }
    const activeIds = new Map();
    const activePaths = new Map();
    for (const [target, { platform, build, location }] of winners) {
        if (typeof build.id === 'string') {
            const key = `${platform}/${build.id}`;
            const previous = activeIds.get(key);
            if (previous) {
                errors.push(`${previous.location} uses component ID ${build.id} for ${previous.target}, but the same ID is used for ${target} at ${location}`);
            } else {
                activeIds.set(key, { target, location });
            }
        }
        for (const [field, path] of [['destination', build.dest], ['marker', build.marker]]) {
            if (typeof path !== 'string') continue;
            const key = `${platform}/${path.toLowerCase()}`;
            const previous = activePaths.get(key);
            if (previous && previous.target !== target) {
                errors.push(`${previous.location} uses ${previous.field} ${previous.path} for ${previous.target}, but the same install path is used as ${field} for ${target} at ${location}`);
            } else if (!previous) {
                activePaths.set(key, { target, location, field, path });
            }
        }
    }
    if (active) {
        for (const target of required) {
            if (!winners.has(target)) errors.push('Active compatible SDCPP releases are missing required target ' + target);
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
