import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { conditional, progressV1, progressV2, requiredExportNames } from './check-sdcpp-abi-manifest.mjs';

const usage = 'Usage: node scripts/check-sdcpp-exports.mjs <windows|linux|macos> <engine-report> [ggml-report]';
const supportedPlatforms = new Set(['windows', 'linux', 'macos']);

function checkPlatform(platform) {
    if (!supportedPlatforms.has(platform)) throw new Error('Unsupported platform: ' + platform + '\n' + usage);
}

export function decodeExportReport(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
    return bytes.toString('utf8').replace(/^\uFEFF/, '');
}

function exportedNames(platform, report) {
    if (typeof report !== 'string' || report.includes('\0')) throw new Error('Expected a text export report');
    const lines = report.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/).map(line => line.trim()).filter(Boolean);
    if (platform === 'windows') {
        const heading = /^ordinal[ \t]+hint[ \t]+RVA[ \t]+name$/i;
        const first = lines.findIndex(line => heading.test(line));
        const last = lines.findIndex((line, index) => index > first && /^Summary$/i.test(line));
        if (first < 0 || last < 0 || lines.findLastIndex(line => heading.test(line)) !== first) {
            throw new Error('Expected one dumpbin /EXPORTS symbol table');
        }
        const names = new Set();
        for (const line of lines.slice(first + 1, last)) {
            const row = /^\d+[ \t]+[\da-f]+[ \t]+[\da-f]{8}[ \t]+(\S+)(?:[ \t]+[=(].*)?$/i.exec(line);
            const unnamed = /^\d+[ \t]+[\da-f]{8}[ \t]+\[NONAME\](?:[ \t]+.*)?$/i;
            const forwarded = /^\d+[ \t]+[\da-f]+[ \t]+\S+[ \t]+\(forwarded to .+\)$/i;
            if (!row && !unnamed.test(line) && !forwarded.test(line)) {
                throw new Error('Invalid dumpbin /EXPORTS symbol row: ' + line);
            }
            if (row && /^[A-Za-z_]\w*$/.test(row[1])) names.add(row[1]);
        }
        return names;
    }

    const macos = platform === 'macos';
    const command = macos ? 'nm -gU' : 'nm -D --defined-only';
    const names = new Set();
    let hasPlatformSymbol = false;
    for (const [index, line] of lines.entries()) {
        if (line.endsWith(':')) {
            if (index !== 0) {
                const options = macos ? command + ' -arch' : command;
                throw new Error('Save a separate ' + options + ' report for each binary and architecture');
            }
            if ((!macos && /\(for architecture [^)]+\):$|\.dylib:$/i.test(line)) ||
                (macos && /\.so(?:\.[\w.-]+)?:$/i.test(line))) {
                throw new Error('Expected a ' + platform + ' ' + command + ' report');
            }
            continue;
        }
        const row = /^(?:([\da-fA-F]+)[ \t]+)?([A-Za-z?])[ \t]+(\S+)$/.exec(line);
        if (!row) throw new Error('Invalid ' + command + ' symbol row: ' + line);
        const [, address, type, symbol] = row;
        if (!address || !/^[TW]$/.test(type)) continue;
        // A plain ELF lookup can resolve the default version marked by @@.
        const name = macos ? /^_([A-Za-z_]\w*)$/.exec(symbol) : /^([A-Za-z_]\w*)(?:@@[^@\s]+)?$/.exec(symbol);
        if (!name) continue;
        names.add(name[1]);
        if (macos || !symbol.startsWith('_')) hasPlatformSymbol = true;
    }
    if (!hasPlatformSymbol) throw new Error('Expected defined text symbols from ' + command + ' for ' + platform);
    return names;
}

export function checkSdcppExports(platform, engineReport, ggmlReport) {
    checkPlatform(platform);
    const engine = exportedNames(platform, engineReport);
    const errors = requiredExportNames
        .filter(name => !engine.has(name))
        .map(name => 'Missing engine export: ' + name);
    const hasV2 = engine.has(progressV2);
    const hasV1 = progressV1.every(name => engine.has(name));
    if (!hasV2 && !hasV1) {
        errors.push('Missing engine export: ' + progressV2);
    }
    if (ggmlReport !== undefined && !exportedNames(platform, ggmlReport).has(conditional)) {
        errors.push('Missing ggml export: ' + conditional);
    }
    return errors;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    try {
        const [platform, engine, ggml, ...extra] = process.argv.slice(2);
        if (!platform || !engine || extra.length) throw new Error(usage);
        checkPlatform(platform);
        const errors = checkSdcppExports(platform, decodeExportReport(readFileSync(engine)),
            ggml === undefined ? undefined : decodeExportReport(readFileSync(ggml)));
        if (errors.length) {
            console.error(errors.join('\n'));
            process.exitCode = 1;
        } else {
            console.log('SDCPP engine export names match the adapter manifest');
            if (ggml === undefined) console.log('ggml export unverified. Provide a separate report if the package contains a ggml library.');
        }
        console.log('C signatures and native loading are unverified by export tables.');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
