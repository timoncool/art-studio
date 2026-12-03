import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAssets } from "../src/components/models/assetsStore";
import { useFamilies } from "../src/components/models/familiesStore";
import ModelsScreen from "../src/components/models/ModelsScreen";
import { useModels } from "../src/components/models/modelsStore";
import { usePicks, type Chosen } from "../src/components/models/picksStore";
import { catalog } from "../src/lib/catalogClient";

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const existing: Chosen = {
  key: "hf:owner/already-selected", source: "hf", id: "owner/already-selected", name: "Already selected",
  file: null, url: null, picked: { state: "have" },
};
const rejected = "https://example.test/not-a-model";
const mixed = [
  "https://civitai.com/models/42/example",
  "https://huggingface.co/owner/model",
  "https://civitai.red/models/42?modelVersionId=19",
  rejected,
].join("\n");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async (request: string) => {
    if (new URL(request).pathname === "/setup/status") return Response.json({ active: null, freeBytes: null });
    throw new Error(`Unexpected request: ${request}`);
  }));
  vi.spyOn(useModels.getState(), "init").mockResolvedValue(undefined);
  vi.spyOn(useFamilies.getState(), "load").mockResolvedValue(undefined);
  vi.spyOn(catalog, "assets").mockResolvedValue([]);
  usePicks.setState({ picks: [existing] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  usePicks.setState(usePicks.getInitialState(), true);
  useAssets.setState(useAssets.getInitialState(), true);
  vi.unstubAllGlobals();
});

function dialog() {
  return host.querySelector<HTMLFormElement>('[role="dialog"]');
}

function button(label: string) {
  const action = [...(dialog() ?? host).querySelectorAll("button")].find((one) => one.textContent?.trim() === label);
  if (!action) throw new Error(`Missing button: ${label}`);
  return action;
}

const click = (label: string) => act(async () => button(label).click());

function field() {
  const textarea = dialog()?.querySelector("textarea");
  if (!textarea) throw new Error("Missing model links field");
  return textarea;
}

function paste(text: string) {
  act(() => {
    const textarea = field();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, text);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function acceptedRows() {
  return [...dialog()!.querySelectorAll(":scope > ul > li")].map((row) => row.textContent);
}

it("reviews unique links and the rejected line without adding picks or making requests, then cancels", async () => {
  const add = vi.spyOn(usePicks.getState(), "add");
  const download = vi.spyOn(usePicks.getState(), "download");
  const entry = vi.spyOn(catalog, "entry");
  const install = vi.spyOn(catalog, "install");
  await act(async () => root.render(<ModelsScreen />));
  const opener = button("models.links.open");
  opener.focus();
  await click("models.links.open");
  expect(document.activeElement).toBe(field());
  paste(mixed);
  vi.mocked(fetch).mockClear();
  await click("models.links.review");

  expect(acceptedRows()).toEqual(["civitai: 42", "hf: owner/model"]);
  const errors = dialog()!.querySelector('[role="alert"]')!;
  expect(errors.querySelector("p")?.textContent).toBe("models.links.bad");
  expect([...errors.querySelectorAll("li")].map((row) => row.textContent)).toEqual([rejected]);
  expect(field().value).toBe(mixed);
  expect(usePicks.getState().picks).toEqual([existing]);

  await act(async () => field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(add).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
  expect(entry).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("invalidates a review after an edit and confirms only the displayed picks once, without enqueuing", async () => {
  const add = vi.fn(usePicks.getInitialState().add);
  const download = vi.fn();
  usePicks.setState({ add, download });
  vi.spyOn(catalog, "entry").mockImplementation(async (source, id) => ({
    source, id, name: id, url: `https://example.test/${id}`, kind: "other", author: null,
    sub_kind: null, base: null, family: null, adult_level: 0, cover: null, downloads: null, likes: null,
    updated: null, access: null, installed: null, description: null, versions: [],
    licence: { name: null, url: null, commercial: null, derivatives: null, credit_required: null },
  }));
  const enqueue = vi.spyOn(useAssets.getState(), "enqueue");
  const install = vi.spyOn(catalog, "install");
  await act(async () => root.render(<ModelsScreen />));
  await click("models.links.open");
  paste(mixed.replace("owner/model", "owner/old"));
  await click("models.links.review");
  expect(acceptedRows()).toEqual(["civitai: 42", "hf: owner/old"]);

  paste(mixed);
  expect(acceptedRows()).toEqual([]);
  expect(button("models.links.review").disabled).toBe(false);
  expect(add).not.toHaveBeenCalled();
  await click("models.links.review");
  expect(acceptedRows()).toEqual(["civitai: 42", "hf: owner/model"]);
  await click("models.links.add");

  expect(add).toHaveBeenCalledExactlyOnceWith([{ source: "civitai", id: "42" }, { source: "hf", id: "owner/model" }]);
  expect(usePicks.getState().picks.map((pick) => pick.key)).toEqual([existing.key, "civitai:42", "hf:owner/model"]);
  expect(usePicks.getState().picks[0]).toBe(existing);
  expect(field().value).toBe(rejected);
  expect(acceptedRows()).toEqual([]);
  expect(button("models.links.add").disabled).toBe(true);
  expect(download).not.toHaveBeenCalled();
  expect(enqueue).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
});
