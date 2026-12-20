import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelInstall } from "../src/components/create/useModelInstall";
import ModelPage from "../src/components/models/ModelPage";
import { useModels } from "../src/components/models/modelsStore";
import type { LightboxItem } from "../src/components/viewer/lightboxLogic";
import type { Entry, Example, Version } from "../src/lib/catalog";
import i18n from "../src/lib/i18n";

vi.mock("../src/components/viewer/Lightbox", () => ({
  default: ({ items, onClose }: { items: LightboxItem[]; onClose: () => void }) =>
    <button type="button" data-files={JSON.stringify(items.map(item => item.remote?.file))} onClick={onClose}>Close viewer</button>,
}));

// Harmless local colour swatches, never a network address.
const swatch = (color: string) => "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="${color}"/></svg>`,
);
const examples: Example[] = [0, 1, 4].map((level, i) => ({
  media: { width: 8, height: 8, kind: "image", adult_level: level,
    url: swatch(["red", "green", "blue"][i]), preview_url: swatch(["pink", "lime", "cyan"][i]) },
  prompt: null, negative: null, params: {},
}));
const version: Version = {
  id: "v1", name: "First", base: null, family: null, published: null, access: { kind: "open" },
  triggers: [], files: [], examples, installed: null,
};
const entry: Entry = {
  source: "civitai", id: "a", name: "Test model", author: "Test author", kind: "lora", sub_kind: null,
  base: null, family: null, adult_level: 0, cover: null, downloads: null, likes: null, updated: null,
  access: null, url: "#fixture", installed: null, description: null,
  licence: { name: null, url: null, commercial: null, derivatives: null, credit_required: null },
  versions: [version, { ...version, id: "v2", name: "Second" }],
};
const install: ModelInstall = {
  status: null, downloading: false, asking: null, error: null, statusError: null,
  clearError: vi.fn(), reload: vi.fn(), ask: vi.fn(), start: vi.fn(), pause: vi.fn(), view: vi.fn(),
};
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
function open(model = entry) {
  useModels.setState({
    opened: { source: model.source, id: model.id }, entry: model, entryPhase: "ready", version: "v1", adult: false,
  });
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("CSS", { escape: (s: string) => s });
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("unexpected request"); }));
  document.body.append(host);
  root = createRoot(host);
  open();
  act(() => root.render(<ModelPage install={install} families={[]} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useModels.setState(useModels.getInitialState(), true);
  vi.unstubAllGlobals();
});
const blur = () => [...host.querySelectorAll<HTMLImageElement>(".md-example img")].map(img => img.style.filter.includes("blur("));
const toggle = (n: number) => host.querySelectorAll(".md-example")[n].querySelector<HTMLButtonElement>("button:not(.md-example-pic)")!;
const click = (button: HTMLButtonElement) => act(() => button.click());
const all = () => host.querySelector<HTMLButtonElement>(".md-block .md-kick + button")!;

it("reveals only the requested previews and never fetches an original or changes global preferences", () => {
  expect(blur()).toEqual([false, true, true]);
  expect(toggle(0)).toBeNull();
  expect(toggle(1).textContent).toBe(i18n.t("models.page.showExample"));
  expect(host.querySelector('[aria-label="' + i18n.t("models.authors.hide", { author: entry.author! }) + '"]')).not.toBeNull();
  click(toggle(1));
  expect(blur()).toEqual([false, false, true]);
  expect(toggle(1).textContent).toBe(i18n.t("models.page.hideExample"));
  click(host.querySelectorAll<HTMLButtonElement>(".md-example-pic")[1]);
  const viewer = host.querySelector<HTMLButtonElement>("[data-files]")!;
  expect(JSON.parse(viewer.dataset.files!)).toEqual([examples[0].media.url, examples[1].media.preview_url]);
  click(viewer);
  click(toggle(1));
  expect(blur()).toEqual([false, true, true]);
  click(all());
  expect(blur()).toEqual([false, false, false]);
  expect(all().textContent).toBe(i18n.t("models.page.hideAllExamples"));
  click(all());
  expect(blur()).toEqual([false, true, true]);
  expect(useModels.getState().adult).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it("resets even if different versions and model pages return exactly the same previews", () => {
  click(all());
  act(() => useModels.getState().setVersion("v2"));
  expect(blur()).toEqual([false, true, true]);
  click(all());
  act(() => useModels.getState().setVersion("v1"));
  expect(blur()).toEqual([false, true, true]);
  click(all());
  act(() => open({ ...entry, id: "b" }));
  expect(blur()).toEqual([false, true, true]);
  click(all());
  act(() => useModels.getState().close());
  act(() => open({ ...entry, id: "b" }));
  expect(blur()).toEqual([false, true, true]);
  act(() => useModels.setState({ adult: true }));
  expect(blur()).toEqual([false, false, false]);
  expect(all()).toBeNull();
  expect(toggle(1)).toBeNull();
});
