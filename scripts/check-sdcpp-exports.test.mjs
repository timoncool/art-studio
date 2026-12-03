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

test('accepts dumpbin line endings and ignores aliases to other spellings', () => {
    const report = windows(requiredExportNames).replace('sd_version', 'sd_version = _sd_version');
    for (const separator of ['\r\n', '\n', '\r']) {
        assert.deepEqual(checkSdcppExports('windows', '\uFEFF' + report.replaceAll('\r\n', separator)), []);
    }
    assert.deepEqual(checkSdcppExports('windows', report.replace('sd_version = _sd_version', 'sd_version_extra = sd_version')),
        ['Missing engine export: sd_version']);
    assert.deepEqual(checkSdcppExports('windows', report.replace(/\d+ +[\da-f]+ 00001130 sd_version = _sd_version/,
        '200 94 sd_version (forwarded to Other.sd_version)\r\n    201 00001130 [NONAME] sd_version')),
        ['Missing engine export: sd_version']);
    assert.throws(() => checkSdcppExports('windows', report.replace('00001130 sd_version', '00001130\r\nsd_version')),
        /Invalid dumpbin/);
});

test('checks Linux dynamic definitions and handles default ELF versions', () => {
    const omit = 'sd_version';
    const baseline = linux(requiredExportNames.filter(name => name !== omit));
    // GNU nm -D rows with defined, non-default, and undefined ELF versions.
    const importsAndNonDefault = `                 U sd_version@SDCPP_1.0
0000000000041250 T sd_version@SDCPP_1.1
                 w sd_version@SDCPP_1.2`;
    const complete = `${baseline}
${importsAndNonDefault}
0000000000041280 T sd_version@@SDCPP_2.0`;
    assert.deepEqual(checkSdcppExports('linux', complete), []);
    assert.deepEqual(checkSdcppExports('linux', baseline + '\n' + importsAndNonDefault), ['Missing engine export: ' + omit]);
});

test('requires a defined text row for each symbol in a mixed nm report', () => {
    const omit = 'sd_version';
    const baseline = linux(requiredExportNames.filter(name => name !== omit));
    for (const line of ['U sd_version', 'w sd_version', 'W sd_version', '00000000 U sd_version', '00000000 D sd_version']) {
        assert.deepEqual(checkSdcppExports('linux', baseline + '\n' + line), ['Missing engine export: ' + omit]);
    }
    assert.throws(() => checkSdcppExports('linux', 'first.so:\n' + baseline + '\nsecond.so:\n' + linux([omit])),
        /separate nm/);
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
    assert.throws(() => checkSdcppExports('other', 'unrecognized'), /Unsupported platform: other\nUsage: .*<windows\|linux\|macos>/);
    assert.throws(() => checkSdcppExports('windows', 'unrecognized'), /dumpbin/);
    assert.throws(() => checkSdcppExports('linux', 'unrecognized'), /nm -D/);
    assert.throws(() => checkSdcppExports('macos', linux(requiredExportNames)), /nm -gU/);
    assert.throws(() => checkSdcppExports('linux', macos(requiredExportNames)), /nm -D/);
    assert.throws(() => checkSdcppExports('linux', windows(requiredExportNames)), /nm -D/);
    assert.throws(() => checkSdcppExports('linux', 'engine (for architecture arm64):\n' + linux(requiredExportNames)), /nm -D/);
    assert.throws(() => checkSdcppExports('macos', 'engine.so.1:\n' + macos(requiredExportNames)), /nm -gU/);
    assert.throws(() => checkSdcppExports('linux', linux(requiredExportNames) + '\ninvalid report'), /Invalid nm -D/);
    assert.throws(() => checkSdcppExports('windows', windows(requiredExportNames) + '\n' + windows([conditional])),
        /one dumpbin/);
});
