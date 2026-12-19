import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkSdcppCatalogue, isActiveSdcppRelease } from './check-sdcpp-lock-manifest.mjs';

const source = fileURLToPath(new URL('../distribution/components-src/', import.meta.url));
const signed = fileURLToPath(new URL('../docs/components/1/components.json', import.meta.url));
const id = /^[a-z0-9._-]{1,96}$/;
const revision = /^[a-f0-9]{7,40}$/i;
const sha256 = /^[a-f0-9]{64}$/;
const roles = ['diffusion', 'uncond_diffusion', 'text_encoder', 'projector', 'vae', 'preview_decoder', 'connector', 'tokenizer', 'lora', 'detector'];

function requireValue(condition, message) {
    if (!condition) throw new Error(message);
}

function readJson(path) {
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
        throw new Error(`${path}: ${error.message}`, { cause: error });
    }
}

function object(value, where) {
    requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), `${where} must be an object`);
    return value;
}

function list(value, where) {
    requireValue(Array.isArray(value), `${where} must be an array`);
    return value;
}

function string(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function matches(value, pattern) {
    return string(value) && pattern.test(value);
}

function optionalFields(value, validators, where) {
    for (const [field, valid] of Object.entries(validators)) {
        requireValue(!Object.hasOwn(value, field) || valid(value[field]), `${where}.${field} is invalid`);
    }
}

const strings = value => Array.isArray(value) && value.every(string);
const baseNames = value => Array.isArray(value) && value.every(name => typeof name === 'string');
const unsigned = value => Number.isSafeInteger(value) && value >= 0;
const u32 = value => unsigned(value) && value <= 0xffffffff;
const nullable = valid => value => value === null || valid(value);
const boolean = value => typeof value === 'boolean';
const access = value => ['open', 'on_request'].includes(value);

function unique(keys, key, where) {
    requireValue(!keys.has(key), `${where}: duplicate ${key}`);
    keys.add(key);
}

function table(directory, name, keys) {
    const value = object(readJson(join(directory, name)), name);
    requireValue(Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)),
        `${name} must contain only ${keys.join(', ')}`);
    return value;
}

function pinned(value) {
    const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : null;
    if (!url || !/^https:\/\//.test(value) || /[\s\\]/.test(value) || url.username || url.password || url.hash) return false;
    const path = url.pathname;
    const ref = /\/(?:resolve|raw|blob)\/([^/]*)/i.exec(path);
    if (ref) return /^[a-f0-9]{40}$/i.test(ref[1]) && /^\/[^/]/.test(path.slice(ref.index + ref[0].length));
    return /\/[a-f0-9]{40}\/[^/]/i.test(path)
        || (url.hostname === 'github.com' && /^\/[^/]+\/[^/]+\/releases\/download\/(?=[^/]*\d)[\w.-]+\/[^/]+$/.test(path))
        || (url.hostname === 'files.pythonhosted.org' && /^\/packages\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{60}\/[^/]+$/.test(path));
}

function content(entry, where) {
    requireValue(Number.isSafeInteger(entry.bytes) && entry.bytes > 0 && matches(entry.sha256, sha256),
        `${where}: invalid bytes or sha256`);
}

function download(entry, where, destinations, addresses, destinationPattern) {
    content(entry, where);
    requireValue(matches(entry.dest, destinationPattern) && entry.dest.split('/').every(segment =>
        segment && !segment.startsWith('.') && !/[\\:\x00-\x1f<>"|?*]|[. ]$/.test(segment)), `${where}: invalid destination`);
    unique(destinations, entry.dest.toLowerCase(), `${where} destination conflict`);

    const urls = [entry.url];
    if (Object.hasOwn(entry, 'mirrors')) urls.push(...list(entry.mirrors, `${where}.mirrors`));
    const seen = new Set();
    for (const url of urls) {
        requireValue(pinned(url), `${where}: unpinned download URL`);
        const address = new URL(url).href;
        unique(seen, address, `${where} URL`);
        const fingerprint = `${entry.bytes}:${entry.sha256}`;
        requireValue(!addresses.has(address) || addresses.get(address) === fingerprint, `${where}: conflicting contents at ${url}`);
        addresses.set(address, fingerprint);
    }
}

function program(entry, where, destinations, addresses, destinationPattern) {
    download(entry, where, destinations, addresses, destinationPattern);
    requireValue(['flat', 'libs'].includes(entry.unpack), `${where}: invalid unpack mode`);
    requireValue(matches(entry.marker, /^[^\\:\x00-\x1f<>"|?*]+$/) && dirname(entry.marker) === dirname(entry.dest)
        && !basename(entry.marker).startsWith('.') && !/[. ]$/.test(entry.marker), `${where}: invalid marker`);
    unique(destinations, entry.marker.toLowerCase(), `${where} marker conflict`);
    if (Object.hasOwn(entry, 'marker_bytes')) {
        requireValue(Number.isSafeInteger(entry.marker_bytes) && entry.marker_bytes >= 0, `${where}: invalid marker_bytes`);
    }
    for (const field of ['label', 'purpose']) {
        const translations = object(entry[field], `${where}.${field}`);
        requireValue(string(translations.en) && Object.values(translations).every(string), `${where}: invalid ${field} translations`);
    }
}

function validateEngines(engines, ids, destinations, addresses) {
    const buildIdsAcrossReleases = new Set();
    const archive = '(?:zip|whl|tar\\.gz|tar\\.xz)';
    const runtimeDest = new RegExp(`^models/[^/]+-runtime/[^/]+\\.${archive}$`);
    const buildDest = new RegExp(`^models/engine/[^/]+/[^/]+\\.${archive}$`);
    for (const [engineId, engine] of Object.entries(object(engines, 'engines'))) {
        requireValue(matches(engineId, id), `Invalid engine id ${engineId}`);
        object(engine, engineId);
        const runtimes = new Set();
        if (Object.hasOwn(engine, 'runtimes')) {
            for (const runtime of list(engine.runtimes, `${engineId}.runtimes`)) {
                object(runtime, `${engineId} runtime`);
                requireValue(matches(runtime.id, id), `${engineId}: invalid runtime id`);
                unique(ids, runtime.id, `${engineId} runtime id`);
                runtimes.add(runtime.id);
                program(runtime, runtime.id, destinations, addresses, runtimeDest);
            }
        }
        const versions = new Set();
        for (const release of list(engine.releases, `${engineId}.releases`)) {
            object(release, `${engineId} release`);
            requireValue(matches(release.version, revision) && matches(release.protocol, id), `${engineId}: invalid version or protocol`);
            unique(versions, release.version.toLowerCase(), `${engineId} release`);
            requireValue(!Object.hasOwn(release, 'withdrawn') || typeof release.withdrawn === 'boolean', `${engineId}: invalid withdrawn flag`);
            const targets = new Set();
            const where = `${engineId}/${release.version}`;
            for (const build of list(release.builds, `${where}.builds`)) {
                object(build, `${where} build`);
                requireValue(matches(build.id, id) && matches(build.platform, id) && matches(build.accelerator, id), `${where}: invalid build id or target`);
                buildIdsAcrossReleases.add(build.id);
                unique(targets, `${build.platform}/${build.accelerator}`, `${where} build tuple`);
                if (Object.hasOwn(build, 'needs')) {
                    const needs = list(build.needs, `${build.id}.needs`);
                    requireValue(needs.every(need => runtimes.has(need)), `${build.id}: missing runtime link`);
                    requireValue(new Set(needs).size === needs.length, `${build.id}: duplicate runtime link`);
                }
                program(build, build.id, new Set(), addresses, buildDest);
            }
        }
    }
    for (const buildId of buildIdsAcrossReleases) requireValue(!ids.has(buildId), `Duplicate file, runtime or build id ${buildId}`);
    const errors = checkSdcppCatalogue({ engines });
    requireValue(errors.length === 0, errors.join('\n'));
}

function validateFamilies(families, sets, files, engines) {
    const familyIds = new Set();
    const baseNameOwners = new Map();
    for (const row of list(families, 'families')) {
        const family = object(row, 'family');
        const where = `family ${family.id}`;
        requireValue(matches(family.id, id) && string(family.name) && string(family.engine) && Object.hasOwn(engines, family.engine), `${where}: invalid id, name or engine`);
        unique(familyIds, family.id, 'family id');
        const base = object(family.base, `${where}.base`);
        requireValue(string(base.hf), `${where}: missing base repository`);
        optionalFields(base, { civitai: baseNames, aliases: baseNames }, `${where}.base`);
        const { aliases = [], civitai = [] } = base;
        for (const name of [...aliases, ...civitai, family.id, family.name, base.hf]) {
            // Rust's char::to_lowercase is per code point, not context-sensitive.
            const key = Array.from(name.replace(/[^\p{Alphabetic}\p{Number}]/gu, ''), char => char.toLowerCase()).join('');
            if (!key) continue;
            const owner = baseNameOwners.get(key);
            requireValue(owner === undefined || owner === family.id, `base_name_twice: ${name}: ${owner}, ${family.id}`);
            baseNameOwners.set(key, family.id);
        }
        requireValue(access(family.access), `${where}: invalid access`);
        optionalFields(family, { original_access: nullable(access), can: strings, lora_markers: strings }, where);
        if (Object.hasOwn(family, 'licence')) {
            optionalFields(object(family.licence, `${where}.licence`), { name: nullable(string), url: nullable(string) }, `${where}.licence`);
        }
        if (Object.hasOwn(family, 'defaults')) {
            optionalFields(object(family.defaults, `${where}.defaults`), {
                steps: nullable(u32), width: nullable(u32), height: nullable(u32), size_multiple: nullable(u32),
                guidance: nullable(Number.isFinite), lora_weight: nullable(Number.isFinite), sampler: nullable(string),
            }, `${where}.defaults`);
        }
        if (Object.hasOwn(family, 'memory')) {
            optionalFields(object(family.memory, `${where}.memory`), { work_bytes: unsigned }, `${where}.memory`);
        }
        if (Object.hasOwn(family, 'recipe') && family.recipe !== null) {
            const recipe = object(family.recipe, `${where}.recipe`);
            requireValue(u32(recipe.schema) && Object.hasOwn(recipe, 'spec'), `${where}: invalid recipe`);
            optionalFields(recipe, { min_release: nullable(string), needs: strings }, `${where}.recipe`);
        }
        const presets = new Set();
        for (const preset of list(family.presets ?? [], where + ' presets')) {
            requireValue(string(preset.name) && preset.name.trim().length > 0, where + ': invalid preset name');
            unique(presets, preset.name.trim().toLowerCase(), where + ' preset');
            optionalFields(preset, { steps: nullable(value => u32(value) && value > 0),
                guidance: nullable(value => Number.isFinite(value) && value >= 0),
                sampler: nullable(string), scheduler: nullable(string) }, where + ' preset');
            requireValue(['steps', 'guidance', 'sampler', 'scheduler'].some(key => preset[key] != null), where + ': empty preset');
        }
        const slots = new Set();
        const byVariant = new Set();
        for (const slot of list(family.slots, `${where}.slots`)) {
            object(slot, `${where} slot`);
            requireValue(string(slot.slot) && roles.includes(slot.role) && typeof slot.required === 'boolean', `${where}: invalid slot`);
            unique(slots, slot.slot, `${where} slot`);
            optionalFields(slot, { default: boolean, one_of: nullable(string) }, `${where}/${slot.slot}`);
            if (Object.hasOwn(slot, 'encoder') && slot.encoder !== null) {
                const encoder = object(slot.encoder, `${where}/${slot.slot}.encoder`);
                requireValue(string(encoder.kind) && unsigned(encoder.width), `${where}/${slot.slot}: invalid encoder`);
            }
            if (!Object.hasOwn(slot, 'files') || list(slot.files, `${where}/${slot.slot}.files`).length === 0) {
                byVariant.add(slot.slot);
            } else {
                requireValue(slot.files.every(file => files.has(file)), `${where}/${slot.slot}: unknown file`);
            }
        }
        const checkRole = (slot, file) => requireValue(files.get(file) === slot.role,
            where + ': wrong file role for ' + slot.slot + ': ' + file);
        for (const slot of family.slots) {
            for (const file of slot.files ?? []) checkRole(slot, file);
        }
        const recipe = family.recipe;
        if (recipe?.min_release != null) {
            requireValue(engines[family.engine].releases.some(release => release.version === recipe.min_release),
                where + ': unknown minimum engine revision');
        }
        if (recipe?.schema === 1 && family.engine === 'sdcpp') {
            const spec = object(recipe.spec, where + ' recipe');
            requireValue(spec.id === family.id && spec.schema_version === 1, where + ': wrong recipe identity or schema');
            const inputs = new Set();
            for (const input of list(spec.slots, where + ' recipe slots')) {
                requireValue(string(input.id), where + ': missing recipe slot id');
                unique(inputs, input.id, where + ' recipe slot');
                if (input.required) requireValue(family.slots.some(slot => slot.slot === input.id && slot.required),
                    where + ': missing required recipe slot ' + input.id);
            }
            for (const group of list(spec.required_any ?? [], where + ' alternatives')) {
                requireValue(Array.isArray(group) && group.some(key => inputs.has(key) && slots.has(key)),
                    where + ': missing recipe alternatives');
            }
            const defaults = object(spec.defaults ?? {}, where + ' recipe defaults');
            for (const key of ['steps', 'width', 'height']) {
                if (key in defaults) requireValue(u32(defaults[key]) && defaults[key] > 0, where + ': invalid recipe ' + key);
            }
            if ('custom_sigmas' in defaults) requireValue(Array.isArray(defaults.custom_sigmas)
                && defaults.custom_sigmas.every(Number.isFinite), where + ': invalid custom sigmas');
        }
        const quants = new Set();
        for (const variant of list(family.variants, `${where}.variants`)) {
            object(variant, `${where} variant`);
            requireValue(string(variant.quant), `${where}: invalid quant`);
            unique(quants, variant.quant, `${where} variant`);
            const entries = Object.entries(object(variant.files, `${where}/${variant.quant}.files`));
            requireValue(slots.size > 0 && entries.length === byVariant.size && entries.every(([slot]) => byVariant.has(slot)), `${where}/${variant.quant}: variant slots do not match`);
            requireValue(entries.every(([, file]) => files.has(file)), `${where}/${variant.quant}: unknown file`);
        }
        for (const variant of family.variants) {
            for (const slot of family.slots) {
                if (byVariant.has(slot.slot)) checkRole(slot, variant.files[slot.slot]);
            }
        }
        if (Object.hasOwn(family, 'extras')) {
            for (const extra of list(family.extras, `${where}.extras`)) {
                requireValue(files.has(object(extra, `${where} extra`).file), `${where}: unknown extra file`);
                optionalFields(extra, { default: boolean }, `${where} extra`);
            }
        }
    }
    const setIds = new Set();
    for (const row of list(sets, 'sets')) {
        const set = object(row, 'set');
        requireValue(matches(set.id, id) && string(set.name) && string(set.role), `Set ${set.id}: invalid id, name or role`);
        if (set.category_labels !== undefined) {
            const labels = object(set.category_labels, set.id + ' category');
            requireValue(string(labels.en) && Object.values(labels).every(string), set.id + ': invalid category labels');
        }
        unique(setIds, set.id, 'set id');
        requireValue(list(set.families, `set ${set.id}.families`).every(family => familyIds.has(family)), `Set ${set.id}: unknown family`);
        optionalFields(set, { recommend_from_gb: nullable(u32) }, `set ${set.id}`);
        if (Object.hasOwn(set, 'for_gb')) {
            const memory = object(set.for_gb, `set ${set.id}.for_gb`);
            requireValue(u32(memory.from) && u32(memory.with_swap_from), `Set ${set.id}: invalid memory range`);
        }
    }
}

function sameProgramPin(before, after) {
    const fields = ['bytes', 'sha256', 'dest', 'unpack', 'marker'];
    const { marker_bytes: beforeMarkerBytes = 0 } = before;
    const { marker_bytes: afterMarkerBytes = 0 } = after;
    return fields.every(field => before[field] === after[field]) && beforeMarkerBytes === afterMarkerBytes;
}

function preserveCoverage(previous, engines, where) {
    for (const [engineId, engine] of Object.entries(previous.engines)) {
        const { releases: current = [], runtimes: currentRuntimes = [] } =
            Object.hasOwn(engines, engineId) ? engines[engineId] : {};
        const { runtimes: priorRuntimes = [] } = engine;
        const activeTargets = new Set(engineId === 'sdcpp' ? current
            .filter(isActiveSdcppRelease)
            .flatMap(release => release.builds.map(build => `${build.platform}/${build.accelerator}`)) : []);
        const priorActiveTargets = new Set();
        let lastIndex = -1;
        for (const release of engine.releases) {
            const index = current.findIndex(candidate => candidate.version === release.version);
            const name = `${where}/${engineId}/${release.version}`;
            requireValue(index > lastIndex && current[index].protocol === release.protocol, `${name}: historical release coverage or order changed`);
            lastIndex = index;
            const active = engineId === 'sdcpp' && isActiveSdcppRelease(release);
            for (const build of release.builds) {
                if (active) priorActiveTargets.add(`${build.platform}/${build.accelerator}`);
                const target = current[index].builds.find(candidate => candidate.id === build.id
                    && candidate.platform === build.platform && candidate.accelerator === build.accelerator);
                requireValue(target, `${name}: historical build coverage changed for ${build.id}`);
                requireValue(sameProgramPin(build, target),
                    `${name}: historical build pin changed for ${build.id}; publish a new revision`);
                const { needs = [] } = build;
                const { needs: currentNeeds = [] } = target;
                requireValue(needs.length === currentNeeds.length && needs.every((runtime, index) => runtime === currentNeeds[index]),
                    `${name}: historical runtime links changed for ${build.id}`);
            }
        }
        for (const runtime of priorRuntimes) {
            const after = currentRuntimes.find(candidate => candidate.id === runtime.id);
            requireValue(after, `${where}/${engineId}: missing historical runtime ${runtime.id}`);
            requireValue(sameProgramPin(runtime, after),
                `${where}/${engineId}: historical runtime pin changed for ${runtime.id}; publish a new runtime ID`);
        }
        for (const target of priorActiveTargets) {
            requireValue(activeTargets.has(target), `${where}/${engineId}: missing active compatible target ${target}`);
        }
    }
}

function validateEditor(pack) {
    object(pack, 'minipaint');
    requireValue(Object.keys(pack).every(key => ['version', 'commit', 'files'].includes(key))
        && matches(pack.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
        && pack.version.split('.').every(part => Number(part) <= 4294967295)
        && matches(pack.commit, /^[a-f0-9]{40}$/), 'Invalid miniPaint release');
    const files = list(pack.files, 'minipaint.files');
    requireValue(files.length <= 512, 'Too many miniPaint files');
    const names = new Set();
    for (const item of files) {
        const { path, bytes, sha256: digest } = object(item, 'minipaint.files[]');
        requireValue(Object.keys(item).every(key => ['path', 'bytes', 'sha256'].includes(key))
            && matches(path, /^(?:index\.html|MIT-LICENSE\.txt|dist\/.+\.(?:js|css|wasm|json|txt)|images\/.+\.(?:png|jpeg|jpg|gif|svg|webp))$/)
            && path.length <= 140 && path.split('/').every(part => /^[a-z0-9_-][a-z0-9_.-]*$/i.test(part)
                && !part.endsWith('.') && !/^(?:aux|con|nul|prn|com\d|lpt\d)(?:\.|$)/i.test(part))
            && !names.has(path.toLowerCase()) && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 67108864
            && matches(digest, sha256), 'Invalid miniPaint asset');
        names.add(path.toLowerCase());
    }
    for (const path of ['index.html', 'dist/bundle.js', 'MIT-LICENSE.txt']) {
        requireValue(files.some(file => file.path === path), 'Incomplete miniPaint release');
    }
}

function validateCatalogue(catalogue) {
    if (catalogue.minipaint !== undefined) validateEditor(catalogue.minipaint);
    const { schema_version, product, sequence, published, files, families, sets, engines } = catalogue;
    const date = matches(published, /^\d{4}-\d{2}-\d{2}$/) ? Date.parse(published) : NaN;
    requireValue(schema_version === 1 && product === 'art-studio' && Number.isSafeInteger(sequence) && sequence > 0
        && Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === published, 'Invalid Art catalogue metadata');
    const ids = new Set();
    const destinations = new Set();
    const addresses = new Map();
    for (const row of list(files, 'files')) {
        const file = object(row, 'file');
        requireValue(matches(file.id, id) && string(file.name) && roles.includes(file.role), `File ${file.id}: invalid id, name or role`);
        unique(ids, file.id, 'file id');
        optionalFields(file, { quant: nullable(string) }, file.id);
        download(file, file.id, destinations, addresses, /^models\/(?:image|lora|vae|upscaler|embedding|aux|detector|presets)\/.+\.(?:gguf|safetensors|onnx|onnx_data|json|txt)$/);
        const device = /^(?:nul|con|prn|aux|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;
        requireValue(file.dest.split('/').slice(2).every(part => !device.test(part) && !/[\x7f-\x9f]/.test(part)),
            file.id + ': invalid destination');
        if (Object.hasOwn(file, 'replaces')) {
            for (const earlier of list(file.replaces, `${file.id}.replaces`)) content(object(earlier, 'replaced file'), file.id);
        }
    }
    const graphs = new Set(files.filter(f => f.role === 'detector' && f.dest.endsWith('.onnx')).map(f => f.dest));
    for (const file of files.filter(f => f.dest.endsWith('.onnx_data'))) {
        const graph = file.dest.slice(0, -'_data'.length);
        const slash = graph.lastIndexOf('/') + 1;
        const alias = graph.slice(0, slash) + 'onnx_' + graph.slice(slash);
        requireValue(file.role === 'detector' && file.dest.startsWith('models/aux/vision/')
            && (graphs.has(graph) || graphs.has(alias)), file.id + ': unpaired Vision data');
    }
    validateEngines(engines, new Set(ids), destinations, addresses);
    validateFamilies(families, sets, new Map(files.map(file => [file.id, file.role])), engines);
}

function readBaseline(path) {
    const baseline = object(readJson(path), path);
    try {
        validateCatalogue(baseline);
    } catch (error) {
        throw new Error(`${path}: ${error.message}`, { cause: error });
    }
    return baseline;
}

export function buildCatalogue(output, { sourceDirectory = source, baselines = [] } = {}) {
    requireValue(string(output), 'Usage: node scripts/build-components-catalogue.mjs <new output file> [baseline catalogue ...]');
    const target = resolve(output);
    const filename = basename(target);
    const parent = realpathSync(dirname(target));
    const signedParent = realpathSync(dirname(signed));
    requireValue(parent.toLowerCase() !== signedParent.toLowerCase()
        || !/^components\.json(?:\.sig)?[. ]*$/i.test(filename), 'Use publish-components.ps1 to update the checked-in signed pair');
    requireValue(!filename.includes(':'), 'Output must be a regular file path');

    const previous = readBaseline(signed);
    const { schema_version, product, sequence, published } = previous;
    const { files, families, sets } = table(sourceDirectory, 'models.json', ['files', 'families', 'sets']);
    const { engines } = table(sourceDirectory, 'engines.json', ['engines']);
    const catalogue = { schema_version, product, sequence, published, files, families, sets, engines };
    const editor = join(sourceDirectory, 'minipaint.json');
    if (existsSync(editor)) catalogue.minipaint = readJson(editor);
    else if (previous.minipaint) catalogue.minipaint = previous.minipaint;
    validateCatalogue(catalogue);
    preserveCoverage(previous, engines, signed);
    for (const baseline of baselines) preserveCoverage(readBaseline(baseline), engines, baseline);
    // Exclusive creation also protects existing symlink and hard-link aliases of either signed file.
    writeFileSync(join(parent, filename), `${JSON.stringify(catalogue, null, 2)}\n`, { flag: 'wx' });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    try {
        const [, , output, ...baselines] = process.argv;
        buildCatalogue(output, { baselines });
    } catch (error) {
        console.error(`[ERROR] ${error.message}`);
        process.exitCode = 1;
    }
}
