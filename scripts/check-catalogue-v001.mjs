// A read-only channel for the published v0.0.1 client. Never rewrite the JSON:
// a filtered v1 document is no longer the document signed by the publisher.
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
export const release = '4eda15e6545e629d40d3ec2af83d1f0902f7cc82';
export const channel = '75c2a06a5c2558eb18429393da00532abef1c012';
const path = 'docs/components/1/components.json';
export const familiesUrl = `https://raw.githubusercontent.com/timoncool/art-studio/${channel}/${path}`;
const pins = {
    5: 'c0508053e8cb96f2218cef6f3e0233a1d0a76da3ae8d908a5a819b1551076940',
    6: '12bc7adb4b611299b1ae1ecd6c1b8f542c1e3accd838bc38fe44a0fbd07b2b50',
};
const sidecars = {
    5: '7e6d8b6d896cba8205af81db40785d8ecab54eeb1eed14a56f95edfffb2c0236',
    6: '7836e5c22b8c753765fcde7000c4c2139c6c28068f49361edee55a71b92fcf86',
};
const roles = new Set(['diffusion', 'uncond_diffusion', 'text_encoder', 'projector', 'vae',
    'preview_decoder', 'connector', 'tokenizer', 'lora']);

export function historical(commit, file) {
    return execFileSync('git', ['--no-replace-objects', 'cat-file', 'blob', commit + ':' + file],
        { cwd: root, maxBuffer: 8 * 1024 * 1024 });
}

export function pair(commit) {
    const read = name => commit ? historical(commit, name) : readFileSync(root + name);
    return { bytes: read(path), signature: read(path + '.sig') };
}

// The exact prehashed minisign envelope produced by tauri signer for these
// three fixtures. Production continues to use minisign_verify in families/signature.rs.
function verifiedJson({ bytes, signature }) {
    assert.ok(signature.length <= 16384 && bytes.length <= 8 * 1024 * 1024);
    const key = Buffer.from('RWSgLLKwY3e6P4AKZcGyD9Bg5wERPJ5LzwXr1cxn2GPZesgVtPlSUPBB', 'base64');
    const [comment, packet, trusted, global] = Buffer.from(signature.toString().trim(), 'base64').toString().split(/\r?\n/);
    assert.match(comment, /^untrusted comment: /);
    assert.match(trusted, /^trusted comment: /);
    const data = Buffer.from(packet, 'base64');
    assert.equal(data.length, 74);
    assert.equal(data.toString('ascii', 0, 2), 'ED');
    assert.deepEqual(data.subarray(2, 10), key.subarray(2, 10));
    const pub = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: key.subarray(10).toString('base64url') } });
    const sig = data.subarray(10);
    assert.ok(verify(null, createHash('blake2b512').update(bytes).digest(), pub, sig), 'catalogue signature mismatch');
    const message = Buffer.concat([sig, Buffer.from(trusted.slice('trusted comment: '.length))]);
    assert.ok(verify(null, message, pub, Buffer.from(global, 'base64')), 'trusted comment signature mismatch');
    return JSON.parse(bytes);
}

// Guard the specific boundary in v0.0.1 families/doc.rs and store.rs. Not a
// general Rust parser: only the two known positive byte strings are allowed.
export function checkPair(candidate) {
    const doc = verifiedJson(candidate);
    assert.equal(doc.schema_version, 1);
    assert.equal(doc.product, 'art-studio');
    const unknown = doc.files.find(file => !roles.has(file.role));
    if (unknown) throw new Error('bad_document: unknown PartRole ' + unknown.role);
    assert.equal(createHash('sha256').update(candidate.bytes).digest('hex'), pins[doc.sequence], 'not a pinned v0.0.1 catalogue');
    assert.equal(createHash('sha256').update(candidate.signature).digest('hex'), sidecars[doc.sequence], 'not the original sidecar');
    return doc;
}

export function checkChannel(candidate = pair(channel)) {
    const shipped = checkPair(pair(release));
    const next = checkPair(candidate);
    assert.equal(next.sequence, 6);
    assert.ok(next.sequence > shipped.sequence);
    for (const before of shipped.engines.sdcpp.releases) {
        const after = next.engines.sdcpp.releases.find(r => !r.withdrawn && r.version === before.version);
        assert.deepEqual(after, before, 'legacy SDCPP build changed: ' + before.version);
    }
    return { families_url: familiesUrl, sequence: next.sequence,
        protocols: [...new Set(shipped.engines.sdcpp.releases.map(r => r.protocol))],
        presets: next.families.reduce((n, f) => n + (f.presets?.length ?? 0), 0) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const [, , file, ...extra] = process.argv;
    assert.ok(!extra.length, 'usage: node scripts/check-catalogue-v001.mjs [path/to/components.json]');
    const local = file ? { bytes: readFileSync(file), signature: readFileSync(file + '.sig') } : undefined;
    console.log(JSON.stringify(checkChannel(local), null, 2));
}
