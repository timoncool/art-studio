import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkSdcppAbi } from './check-sdcpp-abi-manifest.mjs';

const source = readFileSync(new URL('../crates/art-engine-sdcpp/src/library.rs', import.meta.url), 'utf8');
const declaration = /^    sd_version:.*,$/m;
const entry = source.match(declaration)[0];
const conditional = 'ggml_backend_load_all_from_path';

test('accepts the checked-in adapter', () => {
    assert.deepEqual(checkSdcppAbi(source), []);
});

test('reports missing, unexpected, and duplicate required exports', () => {
    assert.deepEqual(checkSdcppAbi(source.replace(declaration, '')), ['Missing required export: sd_version']);
    assert.deepEqual(checkSdcppAbi(source.replace(declaration, entry + '\n' + entry.replace('sd_version', 'sd_extra'))),
        ['Unexpected required export: sd_extra']);
    assert.deepEqual(checkSdcppAbi(source.replace(declaration, entry + '\n' + entry)), ['Duplicate required export: sd_version']);
});

test('reports a changed required signature', () => {
    assert.deepEqual(checkSdcppAbi(source.replace(declaration, entry.replace('*const c_char', '*mut c_char'))),
        ['Changed signature for required export: sd_version']);
});

test('keeps the ggml lookup conditional and distinct from required engine exports', () => {
    assert.deepEqual(checkSdcppAbi(source.replace(conditional, 'other_loader')),
        ['Missing conditional export: ' + conditional, 'Unexpected direct export lookup: other_loader']);
    assert.deepEqual(checkSdcppAbi(source.replace(declaration, entry.replace('sd_version', conditional)).replace('if ggml_file.is_file()', 'if true')),
        ['Unexpected required export: ' + conditional, 'Missing required export: sd_version',
            'Changed signature or library-presence guard for conditional export: ' + conditional]);
    const lookup = source.split('\n').find(line => line.includes(conditional));
    assert.deepEqual(checkSdcppAbi(source.replace(lookup, lookup + '\n' + lookup)), ['Duplicate conditional export: ' + conditional]);
});
