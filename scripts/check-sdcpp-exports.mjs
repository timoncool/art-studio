import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { conditional, requiredExportNames } from './check-sdcpp-abi-manifest.mjs';

const usage = 'Usage: node scripts/check-sdcpp-exports.mjs <windows|linux|macos> <engine-report> [ggml-report]';

function readReport(path) {
    const bytes = readFileSync(path);
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
    return bytes.toString('utf8').replace(/^\uFEFF/, '');
}

function exportedNames(platform, report) {
    if (platform === 'windows') {
        const table = report.match(/^\s*ordinal\s+hint\s+RVA\s+name[ \t]*\r?\n([\s\S]*?)^[ \t]*Summary\b/im);
        if (!table) throw new Error('Expected a dumpbin /EXPORTS symbol table');
        return new Set([...table[1].matchAll(/^[ \t]*\d+[ \t]+[\da-f]+[ \t]+[\da-f]+[ \t]+([A-Za-z_]\w*)(?=[ \t\r]*$|[ \t]+[=(])/gim)]
            .map(([, name]) => name));
    }

    if (platform !== 'linux' && platform !== 'macos') throw new Error('Unsupported platform: ' + platform);
    if (platform === 'macos' && [...report.matchAll(/\(for architecture [^)]+\):\s*$/gm)].length > 1) {
        throw new Error('Save a separate nm -gU -arch report for each Mach-O architecture');
    }
    const prefix = platform === 'macos' ? '_' : '';
    // A default ELF symbol version is visible to a plain lookup. A non-default
    // version and undefined nm rows cannot satisfy the adapter's lookup.
    const version = platform === 'linux' ? '(?:@@[^\\s]+)?' : '';
    const row = new RegExp('^[ \\t]*[0-9a-fA-F]+[ \\t]+[TW][ \\t]+' + prefix + '([A-Za-z_]\\w*)' + version + '[ \\t\\r]*$', 'gm');
    const names = new Set([...report.matchAll(row)].map(([, name]) => name));
    if (names.size === 0) {
        const command = platform === 'macos' ? 'nm -gU' : 'nm -D --defined-only';
        throw new Error('Expected defined text symbols from ' + command);
    }
    return names;
}

export function checkSdcppExports(platform, engineReport, ggmlReport) {
    const engine = exportedNames(platform, engineReport);
    const errors = requiredExportNames
        .filter(name => !engine.has(name))
        .map(name => 'Missing engine export: ' + name);
    if (ggmlReport !== undefined && !exportedNames(platform, ggmlReport).has(conditional)) {
        errors.push('Missing ggml export: ' + conditional);
    }
    return errors;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    try {
        const [platform, engine, ggml, ...extra] = process.argv.slice(2);
        if (!platform || !engine || extra.length) throw new Error(usage);
        const errors = checkSdcppExports(platform, readReport(engine), ggml === undefined ? undefined : readReport(ggml));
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
