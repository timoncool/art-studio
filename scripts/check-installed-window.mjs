// Run only against the freshly installed package on a CI runner. No model downloads.
import assert from 'node:assert/strict';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

const [executable, expectedVersion, screenshot] = process.argv.slice(2);
assert(executable && expectedVersion && screenshot, 'expected executable, version and output JPEG');
const base = 'http://127.0.0.1:8798';
async function get(path, body) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(35000),
    redirect: 'error',
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  assert(response.ok, path + ': HTTP ' + response.status);
  return response.json();
}
async function rpc(method, params) {
  const reply = await get('/mcp', { jsonrpc: '2.0', id: 1, method, params });
  assert(!reply.error && reply.result && !reply.result.isError, 'MCP: ' + (params.name ?? method));
  return reply.result;
}
const call = (name, args = {}) => rpc('tools/call', { name, arguments: args });
let health;
for (let i = 0; i < 90 && !health; ++i) {
  try { health = await get('/health'); } catch { await wait(1000); }
}
assert.equal(health?.status, 'ok');
assert.equal(health.app, 'art-studio');
assert.equal(health.version, expectedVersion);
assert.equal(await realpath(health.service_executable), await realpath(executable));
const { tools } = await rpc('tools/list', {});
const names = new Set(tools.map(item => item.name));
assert.equal(names.size, tools.length);
for (const name of ['image_create', 'image_edit', 'models_list', 'works_list', 'ui_read_page', 'ui_screenshot']) {
  assert(names.has(name), 'Missing ' + name);
}
const models = await get('/models');
assert(models.models.length > 0);
const fromMcp = (await call('models_list')).structuredContent;
assert.deepEqual(fromMcp.models.map(m => m.id), models.models.map(m => m.id));
console.log('Installed Art', health.version, 'MCP tools:', names.size, 'models:', models.models.length);
const screens = ['home', 'library', 'editor', 'models', 'training', 'scenarios', 'plugins', 'animations', 'queue', 'create'];
const views = tools.find(t => t.name === 'ui_navigate').inputSchema.properties.view.enum;
assert.deepEqual([...views].sort(), [...screens].sort(), 'Installed navigation schema');
const read = async () => (await call('ui_read_page')).content[0].text;
const controls = text => text.match(/\be\d+\b/g)?.length ?? 0;
const destinations = new Set();
for (const lang of ['en', 'ru', 'es', 'fr', 'pt', 'zh']) {
  const file = new URL('../frontend/src/locales/' + lang + '.json', import.meta.url);
  const { firstRun } = JSON.parse(await readFile(file, 'utf8'));
  destinations.add(firstRun.skip);
  destinations.add(firstRun.exit.look_around);
}
let ready = false;
for (let i = 0; i < 20; ++i) {
  await wait(1000);
  let page;
  try { page = await read(); } catch (error) { if (i === 19) throw error; else continue; }
  if (screens.some(screen => page.startsWith('Page: ' + screen + '\n'))) {
    ready = true;
    break;
  }
  // The only first-run action allowed in the CI account is browsing without downloading.
  const skip = page.split('\n').find(line => [...destinations].some(label => line.endsWith(' button ' + JSON.stringify(label))));
  const ref = skip?.match(/^(e\d+) /)?.[1];
  if (ref) {
    await call('ui_click', { ref });
    await wait(1400);
  }
}
assert(ready, 'The studio did not leave first run');
for (const view of screens) {
  const reply = await call('ui_navigate', { view });
  assert.equal(reply.structuredContent?.screen, view);
  await wait(view === 'editor' ? 3200 : 1200);
  const page = await read();
  assert(page.startsWith('Page: ' + view + '\n'), 'Could not display ' + view);
  assert(controls(page) >= 2, 'No controls in ' + view);
  console.log('Installed view:', view, 'controls:', controls(page));
}
await wait(2000);
const reply = await call('ui_screenshot');
const image = reply.content.find(c => c.type === 'image');
assert.equal(image?.mimeType, 'image/jpeg');
const data = Buffer.from(image.data, 'base64');
assert(data.length > 8192 && data.readUInt16BE() === 0xffd8 && data.readUInt16BE(data.length - 2) === 0xffd9);
await writeFile(screenshot, data);
console.log('Rendered views:', screens.length, 'JPEG bytes:', data.length);
