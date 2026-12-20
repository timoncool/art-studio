import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildCatalogue } from './build-components-catalogue.mjs';
import { isActiveSdcppRelease } from './check-sdcpp-lock-manifest.mjs';

const signed = new URL('../docs/components/1/components.json', import.meta.url);
const actualModels = new URL('../distribution/components-src/models.json', import.meta.url);
const actualEngines = new URL('../distribution/components-src/engines.json', import.meta.url);
const generator = new URL('./build-components-catalogue.mjs', import.meta.url);

function windowsTarget(releases, accelerator) {
    for (const release of releases.filter(isActiveSdcppRelease)) {
        const build = release.builds.find(row => row.platform === 'windows-x86_64' && row.accelerator === accelerator);
        if (build) return { release, build };
    }
    assert.fail(`Missing Windows ${accelerator} fixture template`);
}

test('SDCPP afa86a6 Windows CUDA 12 installs both imported NVIDIA runtimes', () => {
    const { releases, runtimes } = JSON.parse(readFileSync(actualEngines)).engines.sdcpp;
    const release = releases.find(row => row.version === 'afa86a6');
    assert.ok(release);
    const { build } = windowsTarget([release], 'cuda12');
    const markers = build.needs.map(id => runtimes.find(row => row.id === id).marker);
    assert.ok(markers.includes('models/cuda12-runtime/cublas64_12.dll'));
    assert.ok(markers.includes('models/cuda12-runtime/cudart64_12.dll'));
});

function fixtureRelease(builds, protocol = 'sdcpp-c-1') {
    return { version: randomBytes(20).toString('hex'), protocol, builds };
}

function cudaOnlyRelease(releases) {
    const { build: cuda, release } = windowsTarget(releases, 'cuda12');
    const newest = fixtureRelease([], release.protocol);
    newest.builds.push({ ...cuda, url: `https://example.test/${newest.version}/windows-cuda.zip`, sha256: 'a'.repeat(64) });
    return newest;
}

function workDirectory(t) {
    const work = mkdtempSync(join(tmpdir(), 'art-component-test-'));
    t.after(() => rmSync(work, { recursive: true, force: true }));
    return work;
}

test('the named source tables reproduce the signed catalogue and deterministic draft bytes', t => {
    const work = workDirectory(t);
    const first = join(work, 'first.json');
    const second = join(work, 'second.json');
    const cli = spawnSync(process.execPath, [fileURLToPath(generator), first], { encoding: 'utf8', cwd: work });
    assert.equal(cli.status, 0, cli.stderr);
    buildCatalogue(second);
    const draft = readFileSync(first);
    assert.deepEqual(JSON.parse(draft), JSON.parse(readFileSync(signed)));
    assert.deepEqual(draft, readFileSync(second));
    assert.ok(draft.toString().endsWith('\n'));
});

test('Vision external data needs a sibling graph, a safe destination and a pin', t => {
    const work = workDirectory(t);
    copyFileSync(actualEngines, join(work, 'engines.json'));
    const models = JSON.parse(readFileSync(actualModels));
    const template = models.files.find(file => file.role === 'detector');
    const folder = 'models/aux/vision/example/';
    const data = { ...template, id: 'vision-test-data', dest: folder + 'decoder.onnx_data' };
    const graph = { ...template, id: 'vision-test-graph', dest: folder + 'onnx_decoder.onnx' };
    const draft = (...extra) => {
        writeFileSync(join(work, 'models.json'), JSON.stringify({ ...models, files: [...models.files, ...extra] }));
        buildCatalogue(join(work, 'draft-' + extra.length + '.json'), { sourceDirectory: work });
    };
    assert.throws(() => draft(data), /unpaired Vision data/);
    assert.throws(() => draft(graph, { ...data, role: 'diffusion' }), /unpaired Vision data/);
    assert.throws(() => draft(graph, { ...data, dest: folder + 'other/decoder.onnx_data' }), /unpaired Vision data/);
    assert.throws(() => draft(graph, { ...data, url: 'https://huggingface.co/a/b/resolve/main/' + 'a'.repeat(40) + '/x.onnx_data' }), /unpinned download/);
    assert.throws(() => draft(graph, { ...data, sha256: '' }), /invalid bytes or sha256/);
    for (const dest of ['NUL.onnx', 'COM3/decoder.onnx', 'x?/decoder.onnx', '../decoder.onnx_data', 'x.onnx_data:stream']) {
        assert.throws(() => draft(graph, { ...data, dest: folder + dest }), /invalid destination/);
    }
    draft(data, graph);
});

test('schema 1 does not imply v0.0.1 can ingest detector files', () => {
    // Frozen from v0.0.1 (4eda15e6), families/doc.rs: PartRole, FOLDERS and EXTENSIONS.
    const oldRoles = new Set(['diffusion', 'uncond_diffusion', 'text_encoder', 'projector', 'vae',
        'preview_decoder', 'connector', 'tokenizer', 'lora']);
    const oldDest = /^models\/(?:image|lora|vae|upscaler|embedding|aux)\/.+\.(?:gguf|safetensors|onnx|json)$/;
    const catalogue = JSON.parse(readFileSync(signed));
    const rejected = catalogue.files.filter(file => !oldRoles.has(file.role) || !oldDest.test(file.dest));
    assert.equal(catalogue.schema_version, 1);
    assert.ok(rejected.some(file => file.role === 'detector'));
    assert.ok(rejected.every(file => file.role === 'detector'), 'new compatibility breaks need a separate review');
    assert.equal(oldDest.test('models/aux/vision/example/vision_encoder.onnx_data'), false);
});

if (process.env.ART_COMPONENT_TEST_LAYOUT !== 'cuda-only') {
    test('both Node suites pass against an isolated CUDA-only newest release and its source tables', t => {
        const work = workDirectory(t);
        const scripts = join(work, 'scripts');
        const catalogue = join(work, 'docs', 'components', '1');
        const tables = join(work, 'distribution', 'components-src');
        for (const directory of [scripts, catalogue, tables]) mkdirSync(directory, { recursive: true });
        const tests = ['build-components-catalogue.test.mjs', 'check-sdcpp-lock-manifest.test.mjs'];
        for (const name of [...tests, 'build-components-catalogue.mjs', 'check-sdcpp-lock-manifest.mjs']) {
            copyFileSync(new URL(name, import.meta.url), join(scripts, name));
        }
        const document = JSON.parse(readFileSync(signed));
        const engines = JSON.parse(readFileSync(actualEngines));
        const releases = engines.engines.sdcpp.releases;
        const { release: retained } = windowsTarget(releases, 'vulkan');
        const newest = cudaOnlyRelease(releases);
        releases.unshift(newest);
        document.engines.sdcpp.releases.unshift(newest);
        assert.deepEqual(releases[0].builds.map(build => build.accelerator), ['cuda12']);
        assert.equal(windowsTarget(releases, 'vulkan').release, retained);
        writeFileSync(join(catalogue, 'components.json'), JSON.stringify(document));
        writeFileSync(join(catalogue, 'components.json.sig'), 'FIXTURE-SIGNATURE\n');
        copyFileSync(actualModels, join(tables, 'models.json'));
        writeFileSync(join(tables, 'engines.json'), JSON.stringify(engines));

        const environment = { ...process.env, ART_COMPONENT_TEST_LAYOUT: 'cuda-only' };
        delete environment.NODE_TEST_CONTEXT;
        const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...tests.map(name => join(scripts, name))], {
            cwd: work,
            encoding: 'utf8',
            env: environment,
        });
        assert.ifError(run.error);
        assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
        assert.match(run.stdout, /ok \d+ - the named source tables reproduce the signed catalogue/);
        assert.match(run.stdout, /ok \d+ - accepts the checked-in SDCPP catalogue metadata/);
    });
}

test('only named tables are used, and neither table may supply metadata or the other table', t => {
    const work = workDirectory(t);
    const modelsPath = join(work, 'models.json');
    const enginesPath = join(work, 'engines.json');
    copyFileSync(actualModels, modelsPath);
    copyFileSync(actualEngines, enginesPath);
    writeFileSync(join(work, 'extra.json'), 'not JSON');
    buildCatalogue(join(work, 'draft.json'), { sourceDirectory: work });

    const models = JSON.parse(readFileSync(modelsPath));
    writeFileSync(modelsPath, JSON.stringify({ ...models, sequence: 99 }));
    assert.throws(() => buildCatalogue(join(work, 'metadata.json'), { sourceDirectory: work }), /models.json must contain only/);
    writeFileSync(modelsPath, JSON.stringify(models));

    const engines = JSON.parse(readFileSync(enginesPath));
    writeFileSync(enginesPath, JSON.stringify({ ...engines, files: [] }));
    assert.throws(() => buildCatalogue(join(work, 'injected.json'), { sourceDirectory: work }), /engines.json must contain only/);
});

test('the CLI requires an output and protects both signed files through directory aliases', t => {
    const work = workDirectory(t);
    const scripts = join(work, 'scripts');
    const catalogue = join(work, 'docs', 'components', '1');
    mkdirSync(scripts);
    mkdirSync(catalogue, { recursive: true });
    const fixtureCli = join(scripts, 'build-components-catalogue.mjs');
    copyFileSync(generator, fixtureCli);
    copyFileSync(new URL('./check-sdcpp-lock-manifest.mjs', import.meta.url), join(scripts, 'check-sdcpp-lock-manifest.mjs'));
    const names = ['components.json', 'components.json.sig'];
    const bytes = [readFileSync(signed), Buffer.from('fixture signature\r\n')];
    names.forEach((name, index) => writeFileSync(join(catalogue, name), bytes[index]));
    const alias = join(work, 'alias');
    symlinkSync(catalogue, alias, process.platform === 'win32' ? 'junction' : 'dir');

    const missing = spawnSync(process.execPath, [fixtureCli], { encoding: 'utf8' });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Usage:/);
    for (const [index, name] of names.entries()) {
        for (const directory of [catalogue, alias]) {
            const refused = spawnSync(process.execPath, [fixtureCli, join(directory, name)], { encoding: 'utf8' });
            assert.equal(refused.status, 1);
            assert.match(refused.stderr, /checked-in signed pair/);
        }
        assert.deepEqual(readFileSync(join(catalogue, name)), bytes[index]);
    }
});

test('rejects malformed tables, conflicts, bad links, and changed historical coverage before writing', t => {
    const work = workDirectory(t);
    const modelsPath = join(work, 'models.json');
    const enginesPath = join(work, 'engines.json');
    const output = join(work, 'draft.json');
    const build = () => buildCatalogue(output, { sourceDirectory: work });
    writeFileSync(modelsPath, '{');
    assert.throws(build, /models\.json:/);

    const cases = [
        ['missing preset values', /empty preset/, m => { m.families[0].presets = [{ name: 'Draft' }]; }],
        ['invalid category translations', /invalid category labels/, m => { m.sets[0].category_labels = { en: 42 }; }],
        ['wrong engine requirement', /unknown minimum engine/, m => { m.families[0].recipe.min_release = 'deadbeef'; }],
        ['broken preset', /invalid recipe steps/, m => { m.families[0].recipe.spec.defaults.steps = 0; }],
        ['swapped auxiliary asset', /wrong file role/, m => {
            const f = m.families.find(row => row.slots.some(s => s.role === 'tokenizer'));
            f.slots.find(s => s.role === 'tokenizer').files = [m.files.find(x => x.role === 'vae').id];
        }],
        ['absent encoder', /missing required recipe slot/, m => { m.families[0].slots.find(s => s.slot === 'llm').required = false; }],
        ['no decoder left', /missing recipe alternatives/, m => { m.families[0].recipe.spec.required_any = [['missing']]; }],
        ['malformed nested field', /\.defaults.*must be an object/, models => { models.families[0].defaults = []; }],
        ['non-string alias', /\.base\.aliases is invalid/, models => { models.families[0].base.aliases.push(null); }],
        ['duplicate file id', /file id: duplicate/, models => { models.files.push(models.files[0]); }],
        ['duplicate destination', /destination conflict/, models => { models.files[1].dest = models.files[0].dest.toUpperCase().replace('MODELS/IMAGE/', 'models/image/').replace('.GGUF', '.gguf'); }],
        ['conflicting address', /conflicting contents/, models => { models.files[1].url = models.files[0].url; }],
        ['moving model URL', /unpinned/, models => { models.files[0].url = models.files[0].url.replace(/\/resolve\/[^/]+/, '/resolve/dev'); }],
        ['unpinned mirror', /unpinned/, models => { models.files[0].mirrors = ['https://example.test/latest/file.gguf']; }],
        ['unknown family file', /unknown file/, models => { models.families[0].slots[1].files = ['missing']; }],
        ['unknown set family', /unknown family/, models => { models.sets[0].families = ['missing']; }],
        ['duplicate same-host winner ID in one release', /same ID is used/, (_models, engine) => {
            const { build: cuda } = windowsTarget(engine.releases, 'cuda12');
            const { build: vulkan } = windowsTarget(engine.releases, 'vulkan');
            engine.releases.unshift(fixtureRelease([cuda, { ...vulkan, id: cuda.id }]));
        }],
        ['duplicate build tuple', /build tuple: duplicate/, (_models, engine) => {
            const { release, build: cuda } = windowsTarget(engine.releases, 'cuda12');
            release.builds.push({ ...cuda, id: 'other-id' });
        }],
        ['duplicate same-host winner destination in one release', /same install path is used as destination/, (_models, engine) => {
            const { build: cuda } = windowsTarget(engine.releases, 'cuda12');
            const { build: vulkan } = windowsTarget(engine.releases, 'vulkan');
            engine.releases.unshift(fixtureRelease([cuda, { ...vulkan, dest: cuda.dest, marker: cuda.marker }]));
        }],
        ['active CUDA/Vulkan component ID collision', /windows-x86_64\/cuda12.*same ID is used.*windows-x86_64\/vulkan/, (_models, engine) => {
            const { build: cuda } = windowsTarget(engine.releases, 'cuda12');
            const { build: vulkan } = windowsTarget(engine.releases, 'vulkan');
            engine.releases.unshift(fixtureRelease([{ ...cuda, id: vulkan.id }]));
        }],
        ['missing runtime', /missing runtime link/, (_models, engine) => { engine.runtimes.pop(); }],
        ['bad SDCPP marker', /marker must name/, (_models, engine) => {
            const { build: cuda } = windowsTarget(engine.releases, 'cuda12');
            cuda.marker = cuda.marker.replace('stable-diffusion.dll', 'wrong.dll');
        }],
        ['historic release dropped', /historical release coverage/, (_models, engine) => { engine.releases.pop(); }],
        ['historic build dropped', /historical build coverage/, (_models, engine) => {
            const { release, build } = windowsTarget(engine.releases, 'vulkan');
            engine.releases.unshift(fixtureRelease([build]));
            release.builds = release.builds.filter(row => row !== build);
        }],
        ['historic build hash changed in place', /historical build pin changed/, (_models, engine) => {
            windowsTarget(engine.releases, 'cuda12').build.sha256 = 'd'.repeat(64);
        }],
        ['historic runtime link removed', /historical runtime links/, (_models, engine) => {
            delete windowsTarget(engine.releases, 'cuda12').build.needs;
        }],
        ['historic runtime link added', /historical runtime links/, (_models, engine) => {
            windowsTarget(engine.releases, 'vulkan').build.needs = ['cuda12-runtime'];
        }],
        ['historic runtime digest changed in place', /historical runtime pin changed for cuda12-runtime/, (_models, engine) => {
            engine.runtimes.find(row => row.id === 'cuda12-runtime').sha256 = 'd'.repeat(64);
        }],
    ];
    for (const [label, message, mutate] of cases) {
        const models = JSON.parse(readFileSync(actualModels));
        const engines = JSON.parse(readFileSync(actualEngines));
        mutate(models, engines.engines.sdcpp);
        writeFileSync(modelsPath, JSON.stringify(models));
        writeFileSync(enginesPath, JSON.stringify(engines));
        assert.throws(build, message, label);
        assert.equal(existsSync(output), false, label);
    }
});

test('a CUDA-only revision can reuse its component ID while retaining the Vulkan offers', t => {
    const work = workDirectory(t);
    copyFileSync(actualModels, join(work, 'models.json'));
    const document = JSON.parse(readFileSync(actualEngines));
    const { releases } = document.engines.sdcpp;
    const retained = structuredClone(releases);
    const newest = cudaOnlyRelease(releases);
    releases.unshift(newest);
    writeFileSync(join(work, 'engines.json'), JSON.stringify(document));

    const output = join(work, 'draft.json');
    buildCatalogue(output, { sourceDirectory: work });
    const [latest, ...older] = JSON.parse(readFileSync(output)).engines.sdcpp.releases;
    assert.deepEqual(latest.builds, newest.builds);
    assert.deepEqual(older, retained);
});

test('allows Linux and Windows to share build IDs and paths within or across releases', t => {
    const work = workDirectory(t);
    copyFileSync(actualModels, join(work, 'models.json'));
    const document = JSON.parse(readFileSync(actualEngines));
    const { releases } = document.engines.sdcpp;
    const { build: windows } = windowsTarget(releases, 'vulkan');
    const linux = {
        ...windows,
        platform: 'linux-x86_64',
        marker: windows.marker.replace('stable-diffusion.dll', 'libstable-diffusion.so'),
        url: `https://example.test/${'a'.repeat(40)}/linux-vulkan.zip`,
        sha256: 'a'.repeat(64),
    };
    const enginesPath = join(work, 'engines.json');
    const release = fixtureRelease([windows, linux]);
    releases.unshift(release);
    writeFileSync(enginesPath, JSON.stringify(document));
    buildCatalogue(join(work, 'same-release.json'), { sourceDirectory: work });

    releases.splice(0, 1, fixtureRelease([linux]), fixtureRelease([windows]));
    writeFileSync(enginesPath, JSON.stringify(document));
    buildCatalogue(join(work, 'separate-releases.json'), { sourceDirectory: work });
});

test('an older release can reuse an ID on distinct targets until both builds are selected', t => {
    const work = workDirectory(t);
    copyFileSync(actualModels, join(work, 'models.json'));
    const document = JSON.parse(readFileSync(actualEngines));
    const { releases } = document.engines.sdcpp;
    const { build: cuda } = windowsTarget(releases, 'cuda12');
    const { build: vulkan } = windowsTarget(releases, 'vulkan');
    const shadowed = fixtureRelease([{ ...cuda, id: vulkan.id }, vulkan]);
    releases.unshift(fixtureRelease([cuda]), shadowed);
    const enginesPath = join(work, 'engines.json');
    writeFileSync(enginesPath, JSON.stringify(document));
    buildCatalogue(join(work, 'shadowed.json'), { sourceDirectory: work });

    releases.shift();
    writeFileSync(enginesPath, JSON.stringify(document));
    const output = join(work, 'blocked.json');
    assert.throws(() => buildCatalogue(output, { sourceDirectory: work }), error => {
        assert.ok(error.message.includes(`(${shadowed.version}) uses component ID ${vulkan.id} for ${cuda.platform}/${cuda.accelerator}`));
        assert.ok(error.message.includes(`same ID is used for ${vulkan.platform}/${vulkan.accelerator}`));
        return true;
    });
    assert.equal(existsSync(output), false);
});

test('rejects shared archive and marker paths for distinct same-host winners across releases', t => {
    const work = workDirectory(t);
    copyFileSync(actualModels, join(work, 'models.json'));
    const document = JSON.parse(readFileSync(actualEngines));
    const { releases } = document.engines.sdcpp;
    const { build: cuda } = windowsTarget(releases, 'cuda12');
    const { build: vulkan, release: retained } = windowsTarget(releases, 'vulkan');
    const overlapping = { ...cuda, dest: vulkan.dest, marker: vulkan.marker };
    const candidate = fixtureRelease([overlapping]);
    releases.unshift(candidate);
    const enginesPath = join(work, 'engines.json');
    writeFileSync(enginesPath, JSON.stringify(document));

    const output = join(work, 'draft.json');
    assert.throws(() => buildCatalogue(output, { sourceDirectory: work }), error => {
        for (const [field, path] of [['destination', vulkan.dest], ['marker', vulkan.marker]]) {
            const line = error.message.split('\n').find(text => text.includes(`same install path is used as ${field}`));
            assert.ok(line, error.message);
            assert.ok(line.includes(`(${candidate.version}) uses ${field} ${path} for ${cuda.platform}/${cuda.accelerator}`), line);
            assert.ok(line.includes(`for ${vulkan.platform}/${vulkan.accelerator}`) && line.endsWith(`(${retained.version})`), line);
        }
        return true;
    });
    assert.equal(existsSync(output), false);

    candidate.builds.push(vulkan);
    releases.unshift(fixtureRelease([cuda]));
    writeFileSync(enginesPath, JSON.stringify(document));
    buildCatalogue(output, { sourceDirectory: work });
});

test('rejects another family’s ID as an alias in a candidate or a supplemental baseline', t => {
    const work = workDirectory(t);
    copyFileSync(actualEngines, join(work, 'engines.json'));
    const modelsPath = join(work, 'models.json');
    const models = JSON.parse(readFileSync(actualModels));
    const [owner, other] = models.families;
    const output = join(work, 'draft.json');
    const options = { sourceDirectory: work };
    const conflict = /base_name_twice: .*qwen-image-21-turbo, qwen-image-21/;

    owner.base.aliases.push(other.id);
    writeFileSync(modelsPath, JSON.stringify(models));
    assert.throws(() => buildCatalogue(output, options), conflict);
    assert.equal(existsSync(output), false);

    const baseline = join(work, 'baseline.json');
    const published = JSON.parse(readFileSync(signed));
    published.families[0].base.aliases.push(other.id);
    writeFileSync(baseline, JSON.stringify(published));
    copyFileSync(actualModels, modelsPath);
    assert.throws(() => buildCatalogue(output, { ...options, baselines: [baseline] }), error =>
        error.message.startsWith(`${baseline}: `) && conflict.test(error.message));
    assert.equal(existsSync(output), false);
});

test('normalizes all base-name sources and allows repeated names within a family', t => {
    const work = workDirectory(t);
    copyFileSync(actualEngines, join(work, 'engines.json'));
    const modelsPath = join(work, 'models.json');
    const models = JSON.parse(readFileSync(actualModels));
    const [owner, other] = models.families;
    owner.base.aliases.push(' ΟΣ-² ', 'οσ²', '---', '');
    other.base.aliases.push('...');
    other.base.civitai.push(' \t ');
    writeFileSync(modelsPath, JSON.stringify(models));
    const baseline = join(work, 'baseline.json');
    const published = JSON.parse(readFileSync(signed));
    published.families[0].base.aliases.push(' \t ');
    published.families[1].base.civitai.push('');
    writeFileSync(baseline, JSON.stringify(published));
    buildCatalogue(join(work, 'same-family.json'), { sourceDirectory: work, baselines: [baseline] });

    for (const [object, field, value] of [
        [other, 'name', 'ο-σ²'],
        [other.base, 'hf', 'ο/σ²'],
        [other.base, 'civitai', ['ο σ²']],
        [other.base, 'aliases', ['ο_σ²']],
    ]) {
        const previous = object[field];
        object[field] = value;
        writeFileSync(modelsPath, JSON.stringify(models));
        const output = join(work, 'blocked.json');
        assert.throws(() => buildCatalogue(output, { sourceDirectory: work }), /base_name_twice:/, field);
        assert.equal(existsSync(output), false);
        object[field] = previous;
    }
});

test('the second baseline protects active macOS CPU even when Windows remains covered', t => {
    const work = workDirectory(t);
    copyFileSync(actualModels, join(work, 'models.json'));
    const enginesPath = join(work, 'engines.json');
    const first = join(work, 'first-baseline.json');
    const second = join(work, 'second-baseline.json');
    copyFileSync(signed, first);
    const published = JSON.parse(readFileSync(signed));
    const { releases } = published.engines.sdcpp;
    const { build: vulkan } = windowsTarget(releases, 'vulkan');
    const linux = {
        ...vulkan, accelerator: 'cpu',
        id: 'sd-engine-macos-cpu', platform: 'macos-aarch64',
        dest: 'models/engine/sd-linux-vulkan/_engine.zip', marker: 'models/engine/sd-linux-vulkan/libstable-diffusion.dylib',
        url: `https://example.test/${'a'.repeat(40)}/linux-vulkan.zip`,
    };
    const prior = fixtureRelease([linux]);
    releases.unshift(prior);
    writeFileSync(second, JSON.stringify(published));
    prior.withdrawn = true;
    const replacement = fixtureRelease([{ ...linux, sha256: 'b'.repeat(64), url: `https://example.test/${'b'.repeat(40)}/linux-vulkan.zip` }]);
    const output = join(work, 'draft.json');
    const options = { sourceDirectory: work, baselines: [first, second] };
    for (const offers of [[], [{ ...replacement, withdrawn: true }], [{ ...replacement, protocol: 'sdcpp-c-future' }]]) {
        const sdcpp = { ...published.engines.sdcpp, releases: [...offers, ...releases] };
        writeFileSync(enginesPath, JSON.stringify({ engines: { sdcpp } }));
        assert.throws(() => buildCatalogue(output, options), error =>
            error.message === `${second}/sdcpp: missing active compatible target macos-aarch64/cpu`);
        assert.equal(existsSync(output), false);
    }

    releases.unshift(replacement);
    writeFileSync(enginesPath, JSON.stringify({ engines: published.engines }));
    buildCatalogue(output, options);
    assert.deepEqual(JSON.parse(readFileSync(output)).engines.sdcpp.releases, releases);
});

test('allows a mirror of a historical runtime without changing its content or install pins', t => {
    const work = workDirectory(t);
    copyFileSync(actualModels, join(work, 'models.json'));
    const engines = JSON.parse(readFileSync(actualEngines));
    const engine = engines.engines.sdcpp;
    const runtime = engine.runtimes.find(row => row.id === 'cuda12-runtime');
    runtime.mirrors = [`https://example.test/${'a'.repeat(40)}/cuda12-runtime.whl`];
    runtime.marker_bytes = 0;
    windowsTarget(engine.releases, 'vulkan').build.needs = [];
    writeFileSync(join(work, 'engines.json'), JSON.stringify(engines));

    const output = join(work, 'draft.json');
    buildCatalogue(output, { sourceDirectory: work });
    assert.deepEqual(JSON.parse(readFileSync(output)).engines, engines.engines);
});

test('an additional publication baseline guards coverage but does not supply draft metadata', t => {
    const work = workDirectory(t);
    const published = JSON.parse(readFileSync(signed));
    const baseline = join(work, 'published.json');
    const output = join(work, 'draft.json');
    published.sequence += 10;
    writeFileSync(baseline, JSON.stringify(published));
    buildCatalogue(output, { baselines: [baseline] });
    assert.deepEqual(JSON.parse(readFileSync(output)), JSON.parse(readFileSync(signed)));
    const { release, build } = windowsTarget(published.engines.sdcpp.releases, 'vulkan');
    const unpublished = fixtureRelease([build], release.protocol);
    published.engines.sdcpp.releases.push(unpublished);
    writeFileSync(baseline, JSON.stringify(published));
    assert.throws(() => buildCatalogue(join(work, 'blocked.json'), { baselines: [baseline] }), error =>
        error.message.includes(`${unpublished.version}: historical release coverage`));
});

test('rejects invalid supplemental baselines before writing a draft', t => {
    const work = workDirectory(t);
    const baseline = join(work, 'baseline.json');
    const output = join(work, 'draft.json');
    const build = () => buildCatalogue(output, { baselines: [baseline] });
    assert.throws(build, /baseline\.json:.*ENOENT/);
    assert.equal(existsSync(output), false);

    const published = JSON.parse(readFileSync(signed));
    const cases = [
        ['{', /baseline\.json:/],
        [JSON.stringify({ engines: {} }), /Invalid Art catalogue metadata/],
        [JSON.stringify({ ...published, product: 'other' }), /Invalid Art catalogue metadata/],
        [JSON.stringify({ ...published, schema_version: 2 }), /Invalid Art catalogue metadata/],
        [JSON.stringify({ ...published, sequence: 0 }), /Invalid Art catalogue metadata/],
        [JSON.stringify({ ...published, published: '2026-02-30' }), /Invalid Art catalogue metadata/],
        [JSON.stringify({ ...published, files: undefined }), /files must be an array/],
        [JSON.stringify({ ...published, families: undefined }), /families must be an array/],
        [JSON.stringify({ ...published, sets: undefined }), /sets must be an array/],
        [JSON.stringify({ ...published, engines: {} }), /Missing engines\.sdcpp\.releases/],
        [JSON.stringify({ ...published, engines: { sdcpp: { releases: [] } } }), /Missing engines\.sdcpp\.releases/],
    ];
    for (const [content, message] of cases) {
        writeFileSync(baseline, content);
        assert.throws(build, message);
        assert.equal(existsSync(output), false);
    }
});

test('retains unreferenced published runtime pins while allowing address changes', t => {
    const work = workDirectory(t);
    copyFileSync(actualModels, join(work, 'models.json'));
    const published = JSON.parse(readFileSync(signed));
    const engine = published.engines.sdcpp;
    const prior = {
        ...engine.runtimes[0],
        id: 'historical-runtime',
        dest: 'models/historical-runtime/_cublas.whl',
        marker: 'models/historical-runtime/cublas64_12.dll',
        url: `https://example.test/${'a'.repeat(40)}/old.whl`,
    };
    engine.runtimes.push(prior);
    const baseline = join(work, 'baseline.json');
    writeFileSync(baseline, JSON.stringify(published));

    const enginesPath = join(work, 'engines.json');
    const output = join(work, 'draft.json');
    const options = { sourceDirectory: work, baselines: [baseline] };
    engine.runtimes.pop();
    writeFileSync(enginesPath, JSON.stringify({ engines: published.engines }));
    assert.throws(() => buildCatalogue(output, options), /missing historical runtime historical-runtime/);
    assert.equal(existsSync(output), false);

    const moved = { ...prior, url: `https://example.test/${'b'.repeat(40)}/new.whl`, mirrors: [prior.url] };
    engine.runtimes.push({ ...moved, sha256: 'd'.repeat(64) });
    writeFileSync(enginesPath, JSON.stringify({ engines: published.engines }));
    assert.throws(() => buildCatalogue(output, options), /historical runtime pin changed for historical-runtime/);
    assert.equal(existsSync(output), false);

    engine.runtimes[engine.runtimes.length - 1] = moved;
    writeFileSync(enginesPath, JSON.stringify({ engines: published.engines }));
    buildCatalogue(output, options);
    assert.deepEqual(JSON.parse(readFileSync(output)).engines.sdcpp.runtimes.at(-1), moved);
});

test('a single catalogue draft delivers a new engine, recipe, category, preset and optional LoRA', t => {
    const work = workDirectory(t);
    const models = JSON.parse(readFileSync(actualModels));
    const engines = JSON.parse(readFileSync(actualEngines));
    const releases = engines.engines.sdcpp.releases;
    const next = cudaOnlyRelease(releases);
    next.protocol = 'sdcpp-c-3';
    releases.unshift(next);
    const family = structuredClone(models.families.find(f => f.recipe && f.variants.length));
    family.id = family.recipe.spec.id = 'future-art';
    family.name = 'Future Art';
    family.base = { hf: 'demo/future-art' };
    family.recipe.min_release = next.version;
    family.presets = [{ name: 'Draft', steps: 4, guidance: 1 }];
    const file = { id: 'future-lora', name: 'Aurora', role: 'lora', bytes: 42, sha256: 'e'.repeat(64),
        dest: 'models/lora/aurora.safetensors', url: 'https://example.test/' + next.version + '/aurora.safetensors' };
    family.extras = [{ file: file.id, default: false }];
    models.files.push(file);
    models.families.push(family);
    models.sets.push({ id: 'future-set', name: 'Ocean', role: 'marine', category_labels: { en: 'Water' }, families: [family.id] });
    writeFileSync(join(work, 'models.json'), JSON.stringify(models));
    writeFileSync(join(work, 'engines.json'), JSON.stringify(engines));
    const output = join(work, 'draft.json');
    buildCatalogue(output, { sourceDirectory: work });
    const draft = JSON.parse(readFileSync(output));
    assert.deepEqual(draft.families.at(-1), family);
    assert.deepEqual(draft.engines.sdcpp.releases[0], next);
    assert.deepEqual(draft.files.at(-1), file);
    assert.deepEqual(draft.sets.at(-1), models.sets.at(-1));
});

test('adds a pinned miniPaint release only from the separate optional source table', t => {
    const work = workDirectory(t);
    copyFileSync(actualModels, join(work, 'models.json'));
    copyFileSync(actualEngines, join(work, 'engines.json'));
    const asset = path => ({ path, bytes: 25, sha256: 'd'.repeat(64) });
    const pack = { version: '4.20.0', commit: 'e'.repeat(40),
        files: ['index.html', 'dist/bundle.js', 'MIT-LICENSE.txt'].map(asset) };
    const table = join(work, 'minipaint.json');
    writeFileSync(table, JSON.stringify(pack));
    buildCatalogue(join(work, 'output.json'), { sourceDirectory: work });
    assert.deepEqual(JSON.parse(readFileSync(join(work, 'output.json'))).minipaint, pack);
    for (const path of ['dist/../a.js', 'dist/a.exe', 'dist/BUNDLE.js', 'images/NUL.svg']) {
        writeFileSync(table, JSON.stringify({ ...pack, files: [...pack.files, asset(path)] }));
        assert.throws(() => buildCatalogue(join(work, 'bad.json'), { sourceDirectory: work }), /miniPaint asset/);
    }
});
