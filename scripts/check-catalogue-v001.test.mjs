import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channel, checkChannel, checkPair, familiesUrl, historical, pair, release } from './check-catalogue-v001.mjs';

test('v0.0.1 channel: only the intact signed 5 -> 6 transition, no engine upgrade to c-3', () => {
    const source = file => historical(release, 'crates/art-server/src/families/' + file + '.rs').toString();
    assert.match(source('signature'), /RWSgLLKwY3e6P4AKZcGyD9Bg5wERPJ5LzwXr1cxn2GPZesgVtPlSUPBB/);
    assert.match(source('doc'), /enum PartRole \{[^}]+Lora,\s*\}/);
    assert.match(source('doc'), /serde_json::from_value\(version\).+Refused::new\("bad_document"/);
    assert.match(source('store'), /signature::check\(text.as_bytes\(\), signed\)\?;\s*let mut next = doc::parse\(text\)\?;[^}]+/);
    assert.match(historical(release, 'crates/art-engine-sdcpp/src/lib.rs').toString(), /PROTOCOLS: .+\["sdcpp-c-2", "sdcpp-c-1"\]/);
    assert.deepEqual(checkChannel(), { families_url: familiesUrl, sequence: 6, protocols: ['sdcpp-c-2', 'sdcpp-c-1'], presets: 0 });
    const published = checkPair(pair(channel));
    const recipe = published.families.find(f => f.id === 'ideogram4-6').recipe;
    assert.equal(published.engines.sdcpp.releases.find(r => r.version === recipe.min_release).protocol, 'sdcpp-c-3');
    assert.throws(() => checkChannel(pair(release)), /5 !== 6/);
});

test('valid current signed bytes fail v0.0.1 deserialization before any install; a modified pair fails signature first', () => {
    const current = pair();
    assert.throws(() => checkChannel(current), /bad_document: unknown PartRole detector/);
    const legacy = pair(channel);
    assert.throws(() => checkChannel({ ...legacy, bytes: Buffer.concat([legacy.bytes, Buffer.from('\n')]) }), /signature mismatch/);
    assert.throws(() => checkChannel({ ...legacy, signature: current.signature }), /signature mismatch/);
    assert.throws(() => checkChannel({ ...legacy, signature: Buffer.concat([legacy.signature, Buffer.from('\n')]) }), /not the original sidecar/);
});
