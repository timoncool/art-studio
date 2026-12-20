import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Review updates against the pinned engine's C header before changing this inventory.
const required = `sd_get_last_error: unsafe extern "C" fn() -> *const c_char
sd_tensor_create: unsafe extern "C" fn(i32, usize, *const i64, *const c_void, usize) -> *mut Tensor
sd_tensor_free: unsafe extern "C" fn(*mut Tensor)
sd_tensor_type: unsafe extern "C" fn(*const Tensor) -> i32
sd_tensor_rank: unsafe extern "C" fn(*const Tensor) -> usize
sd_tensor_dim: unsafe extern "C" fn(*const Tensor, usize) -> i64
sd_tensor_byte_size: unsafe extern "C" fn(*const Tensor) -> usize
sd_tensor_data: unsafe extern "C" fn(*const Tensor) -> *const c_void
sd_ctx_opt_create: unsafe extern "C" fn() -> *mut Opt
sd_img_gen_opt_create: unsafe extern "C" fn() -> *mut Opt
sd_opt_free: unsafe extern "C" fn(*mut Opt)
sd_opt_set_bool: unsafe extern "C" fn(*mut Opt, *const c_char, bool) -> c_int
sd_opt_set_int: unsafe extern "C" fn(*mut Opt, *const c_char, i64) -> c_int
sd_opt_set_float: unsafe extern "C" fn(*mut Opt, *const c_char, f64) -> c_int
sd_opt_set_string: unsafe extern "C" fn(*mut Opt, *const c_char, *const c_char) -> c_int
sd_opt_set_tensor: unsafe extern "C" fn(*mut Opt, *const c_char, *const Tensor) -> c_int
sd_opt_set_tensors: unsafe extern "C" fn(*mut Opt, *const c_char, *const *const Tensor, usize) -> c_int
sd_opt_set_floats: unsafe extern "C" fn(*mut Opt, *const c_char, *const f32, usize) -> c_int
sd_opt_set_loras: unsafe extern "C" fn(*mut Opt, *const c_char, *const LoraRef, usize) -> c_int
sd_ctx_create: unsafe extern "C" fn(*const Opt, *mut *mut Ctx) -> c_int
sd_ctx_free: unsafe extern "C" fn(*mut Ctx)
sd_generate_image: unsafe extern "C" fn(*mut Ctx, *const Opt, *mut *mut Outcome) -> c_int
sd_cancel_generation: unsafe extern "C" fn(*mut Ctx, c_int)
sd_result_get_image_count: unsafe extern "C" fn(*const Outcome) -> usize
sd_result_get_image: unsafe extern "C" fn(*const Outcome, usize) -> *const Tensor
sd_result_get_generation_info: unsafe extern "C" fn(*const Outcome, usize) -> *const c_char
sd_result_free: unsafe extern "C" fn(*mut Outcome)
sd_set_log_callback: unsafe extern "C" fn(LogCb, *mut c_void)
sd_list_devices: unsafe extern "C" fn(*mut c_char, usize) -> usize
sd_upscaler_opt_create: unsafe extern "C" fn() -> *mut Opt
sd_upscale_opt_create: unsafe extern "C" fn() -> *mut Opt
sd_upscaler_create: unsafe extern "C" fn(*const Opt, *mut *mut Upscaler) -> c_int
sd_upscaler_free: unsafe extern "C" fn(*mut Upscaler)
sd_upscale: unsafe extern "C" fn(*mut Upscaler, *const Opt, *mut *mut Outcome) -> c_int
sd_upscaler_probe_scale: unsafe extern "C" fn(*const c_char) -> c_int
sd_commit: unsafe extern "C" fn() -> *const c_char
sd_version: unsafe extern "C" fn() -> *const c_char`;
export const conditional = 'ggml_backend_load_all_from_path';
export const progressV2 = 'sd_ctx_set_progress_callback';
export const progressV1 = Object.freeze(['sd_set_generation_progress_callback', 'sd_set_preview_callback']);
const upscaleProgress = 'sd_upscaler_set_progress_callback';
const allowedDirectLookups = new Set([conditional, progressV2, ...progressV1, upscaleProgress, 'sd_set_log_callback']);
const libraryPath = new URL('../crates/art-engine-sdcpp/src/library.rs', import.meta.url);
const declaration = /^([a-z]\w*)\s*:\s*(.+?)(?:,)?$/;

function manifest(lines) {
    return new Map(lines.map(line => {
        const [, name, signature] = line.match(declaration);
        return [name, signature.replace(/\s/g, '')];
    }));
}

const expected = manifest(required.split('\n'));
export const requiredExportNames = Object.freeze([...expected.keys()]);

export function checkSdcppAbi(source) {
    const errors = [];
    const blocks = [...source.matchAll(/^api!\s*\{([\s\S]*?)^\}/gm)];
    if (blocks.length !== 1) {
        return ['Expected exactly one top-level api! declaration block'];
    }

    const seen = new Set();
    // Declarations in this macro occupy one line each. Fail on unrecognized syntax
    // so a grammar change cannot hide missing or unexpected exports.
    for (const line of blocks[0][1].split('\n')) {
        const entry = line.replace(/\/\/.*$/, '').trim();
        if (!entry) continue;
        const match = entry.match(declaration);
        if (!match) {
            errors.push('Unrecognized declaration in api! block');
            continue;
        }
        const [, name, signature] = match;
        if (seen.has(name)) errors.push('Duplicate required export: ' + name);
        seen.add(name);
        if (!expected.has(name)) errors.push('Unexpected required export: ' + name);
        else if (expected.get(name) !== signature.replace(/\s/g, '')) {
            errors.push('Changed signature for required export: ' + name);
        }
    }
    for (const name of expected.keys()) {
        if (!seen.has(name)) errors.push('Missing required export: ' + name);
    }

    const lookups = [...source.matchAll(/\.\s*get(?:::<[^>]+>)?\s*\(\s*b"(\w+)\\0"/g)];
    if (!/type\s+SetLogV3\s*=\s*unsafe\s+extern\s+"C"\s+fn\(LogCb,\s*\*mut c_void,\s*bool\)/.test(source)
        || !source.includes('get::<SetLogV3>(b"sd_set_log_callback\\0")')) {
        errors.push('Missing three-argument sdcpp-c-3 log registration');
    }
    const upscaler = source.match(/fn\s+upscale_progress\b[\s\S]*?^    \}/m)?.[0];
    const signature = source.match(/type\s+UpscaleProgressFn\s*=\s*([^;]+);/)?.[1];
    const expectedSignature = 'unsafe extern "C" fn(*mut Upscaler, Option<ProgressCbV2>, *mut c_void, *const ProgressOptions) -> c_int';
    if (lookups.filter(([, name]) => name === upscaleProgress).length !== 1
        || !upscaler?.includes('get::<UpscaleProgressFn>(b"' + upscaleProgress + '\\0")')
        || signature?.replace(/\s/g, '') !== expectedSignature.replace(/\s/g, '')) {
        errors.push('Expected one typed, upscale-only lookup: ' + upscaleProgress);
    }
    const conditionalCount = lookups.filter(([, name]) => name === conditional).length;
    if (!conditionalCount) errors.push('Missing conditional export: ' + conditional);
    if (conditionalCount > 1) errors.push('Duplicate conditional export: ' + conditional);
    for (const [, name] of lookups) {
        if (!allowedDirectLookups.has(name)) errors.push('Unexpected direct export lookup: ' + name);
    }
    if (!lookups.some(([, name]) => name === progressV2)) {
        errors.push('Missing progress export: ' + progressV2);
    }
    if (conditionalCount === 1) {
        const branch = source.match(/let\s+ggml\s*=\s*if\s+ggml_file\.is_file\(\)\s*\{([\s\S]*?)\}\s*else\s*\{\s*None\s*\}/);
        const lookup = /let\s+load_all\s*:\s*unsafe\s+extern\s+"C"\s+fn\s*\(\s*\*const\s+c_char\s*\)\s*=\s*\*ggml\.get\s*\(\s*b"ggml_backend_load_all_from_path\\0"/;
        if (!branch || !lookup.test(branch[1])) {
            errors.push('Changed signature or library-presence guard for conditional export: ' + conditional);
        }
    }
    return errors;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    try {
        const errors = checkSdcppAbi(readFileSync(libraryPath, 'utf8'));
        if (errors.length) {
            console.error(errors.join('\n'));
            process.exitCode = 1;
        } else {
            console.log('SDCPP adapter ABI manifest matches the Rust declarations');
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
