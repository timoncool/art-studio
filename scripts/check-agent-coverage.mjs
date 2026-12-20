// Run against the running studio. --catalog also reads public metadata and two thumbnails.
// Never submits jobs, downloads model weights or calls an LLM.
import assert from "node:assert/strict";

const base = "http://127.0.0.1:" + (process.env.ART_STUDIO_PORT || "8798");
async function request(path, payload) {
  const response = await fetch(base + path, {
    signal: AbortSignal.timeout(60000),
    ...(payload && {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify(payload),
    }),
  });
  assert.equal(response.status, 200, path);
  return response.json();
}
let id = 0;
async function rpc(method, params) {
  const res = await request("/mcp", { jsonrpc: "2.0", id: ++id, method, params });
  assert.ok(res.result && !res.result.isError, (params.name || method) + ": " + (res.error?.message ?? res.result?.structuredContent?.error ?? "tool failure"));
  return res.result;
}
const call = (name, args = {}) => rpc("tools/call", { name, arguments: args });
assert.equal((await request("/health")).app, "art-studio");
await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "ArtQA", version: "1" } });
const { tools } = await rpc("tools/list", {});
assert.equal(new Set(tools.map(t => t.name)).size, tools.length);
for (const { inputSchema, name } of tools) assert.equal(inputSchema.type, "object", name);
const api = await request("/api/openapi.json");
assert.deepEqual((await call("open_api_get")).structuredContent, api);
const operations = Object.values(api.paths).flatMap(route => Object.entries(route).filter(([key]) => /^(get|put|post|patch|delete|head|options|trace)$/.test(key)).map(([, op]) => op));
const body = path => api.paths[path].post.requestBody.content["application/json"].schema;
assert.ok(body("/tasks").oneOf[0].properties.loras);
assert.ok(body("/catalog/install").properties.files);
assert.ok(api.paths["/catalog/entry"].get.parameters.some(p => p.name === "example"));
console.log({ tools: tools.length, operations: operations.length, bodies: operations.filter(v => v.requestBody).length });
if (process.argv.includes("--catalog")) {
  const search = (await call("catalog_search", { source: "community", text: "pixel art", kind: "lora", limit: 12 })).structuredContent;
  for (const source of ["hf", "civitai"]) {
    assert.ok(search.items.some(t => t.source === source), source);
    assert.ok("next" in search.sources[source]);
  }
  assert.ok(search.items.some(t => t.family === "krea2-raw"));
  for (const [source, id, example] of [["hf", "e-n-v-y/Krea-2-Pixel-Art", 0], ["civitai", "10706", 13]]) {
    const card = (await call("catalog_entry", { source, id })).structuredContent;
    const ui = await request("/catalog/entry?" + new URLSearchParams({ source, id }));
    assert.deepEqual(Object.keys(card).sort(), Object.keys(ui).sort());
    for (const key of ["url", "name", "description", "likes", "downloads", "author", "family"]) {
      assert.ok(key in card, key);
      assert.deepEqual(card[key], ui[key], key);
    }
    const v = card.versions[0];
    assert.deepEqual(v.examples, ui.versions[0].examples);
    const args = { source, id, version: v.id, example };
    assert.deepEqual((await call("catalog_example", args)).structuredContent.sample, v.examples[example]);
    const [image] = (await call("catalog_example", { ...args, preview: true })).content;
    assert.equal(image.mimeType, "image/jpeg");
    assert.equal(Buffer.from(image.data, "base64").readUInt16BE(), 0xffd8);
    console.log(source, id, v.examples.length, "examples, thumbnail OK");
  }
}
