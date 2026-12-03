import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conditional, requiredExportNames } from './check-sdcpp-abi-manifest.mjs';
import { checkSdcppExports } from './check-sdcpp-exports.mjs';

const windows = names => ['Dump of file stable-diffusion.dll', '    ordinal hint RVA      name', '',
    ...names.map((name, index) => '          ' + (index + 1) + '   ' + index.toString(16) + ' 00001130 ' + name),
    '', '  Summary'].join('\r\n');

const linux = names => names.map(name => '0000000000041250 T ' + name).join('\n');

const macos = names => names.map(name => '00000000000184b0 T _' + name).join('\n');

test('accepts Windows dumpbin names and checks ggml only when supplied', () => {
    assert.deepEqual(checkSdcppExports('windows', windows(requiredExportNames)), []);
    assert.deepEqual(checkSdcppExports('windows', windows(requiredExportNames), windows([conditional])), []);
    assert.deepEqual(checkSdcppExports('windows', windows(requiredExportNames), windows(['another_export'])),
        ['Missing ggml export: ' + conditional]);
});

test('checks Linux dynamic definitions and handles default ELF versions', () => {
    const omit = 'sd_version';
    const baseline = linux(requiredExportNames.filter(name => name !== omit));
    assert.deepEqual(checkSdcppExports('linux', baseline + '\n' + linux([omit + '@@SDCPP_1'])), []);
    assert.deepEqual(checkSdcppExports('linux', baseline + '\n' + linux([omit + '@SDCPP_1']) + '\n                 U ' + omit),
        ['Missing engine export: ' + omit]);
});

test('checks Mach-O nm names with a leading underscore', () => {
    const omit = 'sd_version';
    const symbols = macos(requiredExportNames);
    assert.throws(() => checkSdcppExports('macos', 'engine (for architecture arm64):\n' + symbols +
        '\nengine (for architecture x86_64):\n' + symbols), /separate nm/);
    assert.deepEqual(checkSdcppExports('macos', macos(requiredExportNames), macos([conditional])), []);
    assert.deepEqual(checkSdcppExports('macos', macos(requiredExportNames.filter(name => name !== omit)) + '\n' + linux([omit])),
        ['Missing engine export: ' + omit]);
});

test('rejects unsupported platforms and malformed input', () => {
    assert.throws(() => checkSdcppExports('other', 'unrecognized'), /Unsupported platform/);
    assert.throws(() => checkSdcppExports('windows', 'unrecognized'), /dumpbin/);
    assert.throws(() => checkSdcppExports('linux', 'unrecognized'), /nm -D/);
    assert.throws(() => checkSdcppExports('macos', linux(requiredExportNames)), /nm -gU/);
});
