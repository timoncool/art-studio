import { act, createElement, createRef, useState } from "react";
import { createInstance } from "i18next";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import PromptField from "../src/components/create/prompt/PromptField";
import { resolvePromptReferences, type PromptReferenceScope } from "../src/components/create/prompt/layerTokens";
import { loraSyntax } from "../src/components/models/modelsLogic";
import en from "../src/locales/en.json";

vi.mock("../src/components/create/prompt/tagDictionary", () => ({
  loadTags: async () => [{ name: "astral_cat", count: 10 }],
}));

const first: PromptReferenceScope = {
  documentId: "first",
  revision: 4,
  layers: [
    { id: "first-sky", name: "Sky" },
    { id: "mask-1", name: "Mask" },
    { id: "mask-2", name: "Mask" },
    { id: "quoted", name: 'Path > "A" \\ copy' },
  ],
  loras: [
    { id: "ink", file: "styles/ink.v2.safetensors", compatible: true },
    { id: "incompatible", file: "styles/old.safetensors", compatible: false },
    { id: "old-compatible", file: "styles/old-paper.safetensors", compatible: true },
    { id: "dupe-1", file: "styles/dupe.safetensors", compatible: true },
    { id: "dupe-2", file: "other/dupe.safetensors", compatible: false },
  ],
};

const second: PromptReferenceScope = {
  documentId: "second",
  revision: 1,
  layers: [{ id: "second-sky", name: "Sky" }, { id: "second-mask", name: "Mask" }],
  loras: [],
};

describe("scoped reference resolution", () => {
  it("resolves only the current document and never guesses between repeated names", () => {
    const prompt = "<layer:Sky> <layer:Mask>";
    const one = resolvePromptReferences(prompt, first);
    const two = resolvePromptReferences(prompt, second);
    expect(one).toMatchObject({ documentId: "first", revision: 4 });
    expect(one.references).toMatchObject([
      { target: { id: "first-sky" }, diagnostic: null },
      { target: null, diagnostic: { code: "ambiguous", range: [12, 24] } },
    ]);
    expect(two.references.map(({ target }) => target?.id)).toEqual(["second-sky", "second-mask"]);
    expect(resolvePromptReferences("<layer:Ma", first).completeAt(9)?.options).toEqual([]);
    expect(resolvePromptReferences("<layer:Ma", second).completeAt(9)?.options.map(({ insert }) => insert)).toEqual(["<layer:Mask>"]);
  });

  it("recognizes escaped quoted names and marks whole UTF-16 spans outside comments", () => {
    const quoted = '<layer:"Path > \\"A\\" \\\\ copy">';
    const invalid = '<layer:"Bad\\q">';
    const prompt = "🌄 " + quoted + " " + invalid + " # <layer:ignored>\n// <lora:ignored:1>";
    const { references } = resolvePromptReferences(prompt, first);
    expect(references).toHaveLength(2);
    expect(references[0]).toMatchObject({ range: [3, 3 + quoted.length], target: { id: "quoted" } });
    expect(references[1].diagnostic).toEqual({
      code: "invalid", reason: "syntax", range: [4 + quoted.length, 4 + quoted.length + invalid.length],
    });
  });

  it("uses the installed file stem, preserving weight and refusing stale or incompatible spellings", () => {
    const spelled = loraSyntax(first.loras[0]);
    expect(resolvePromptReferences(spelled, first).references[0].target).toEqual({ id: "ink", weight: 1 });
    const partial = "<lora:ink.v2:-0.50";
    expect(resolvePromptReferences(partial, first).completeAt(partial.length)?.options[0].insert).toBe(partial + ">");
    for (const [spelling, code] of [
      ["<lora:missing:1>", "missing"],
      ["<lora:old:1>", "invalid"],
      ["<lora:dupe:1>", "ambiguous"],
      ["<lora:ink.v2:Infinity>", "invalid"],
      ["<lora:ink.v2:4.01>", "invalid"],
    ]) {
      const resolution = resolvePromptReferences("🌄 " + spelling + ", tail", first);
      expect(resolution.references[0]).toMatchObject({
        diagnostic: { code, range: [3, 3 + spelling.length] }, target: null,
      });
      expect(resolution.completeAt(12)?.options).toEqual([]);
    }
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const i18n = createInstance();
beforeAll(async () => {
  await i18n.init({
    lng: "en",
    interpolation: { escapeValue: false },
    resources: { en: { translation: {
      ...en,
      create: { ...en.create, prompt: {
        ...en.create.prompt,
        referenceMissing: "Missing {{reference}}",
        referenceAmbiguous: "Ambiguous {{reference}}",
        referenceInvalid: "Invalid {{reference}}",
      } },
    } } },
  });
});

describe("PromptField reference completion", () => {
  let host: HTMLDivElement;
  let root: Root;
  const box = createRef<HTMLTextAreaElement>();
  const Harness = ({ scope }: { scope?: PromptReferenceScope }) => {
    const [value, setValue] = useState("");
    return createElement(PromptField, { boxRef: box, value, onChange: setValue, placeholder: "Prompt", wildcards: ["colors"], referenceScope: scope });
  };
  const render = (scope?: PromptReferenceScope) => act(async () => {
    root.render(createElement(I18nextProvider, { i18n }, createElement(Harness, { scope })));
  });
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  const type = (text: string, caret = text.length) => act(() => {
    const field = box.current!;
    field.focus();
    setValue.call(field, text);
    field.setSelectionRange(caret, caret);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const press = (key: string) => act(() => {
    box.current!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  const options = () => [...document.querySelectorAll("[role=option]")].map((option) => option.firstElementChild?.textContent);

  beforeEach(async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    vi.stubGlobal("fetch", vi.fn());
    await render(first);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("replaces a whole span from the middle, including the closing bracket, while keeping both neighbors", () => {
    const left = "🌄 prefix ";
    const right = ", suffix";
    const original = document.execCommand;
    document.execCommand = vi.fn((command, _ui, text) => {
      expect(command).toBe("insertText");
      const field = box.current!;
      expect([field.selectionStart, field.selectionEnd]).toEqual([left.length, left.length + "<layer:SkySTALE>".length]);
      const from = field.selectionStart;
      setValue.call(field, field.value.slice(0, from) + text + field.value.slice(field.selectionEnd));
      field.setSelectionRange(from + text!.length, from + text!.length);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    });
    try {
      type(left + "<layer:SkySTALE>" + right, left.length + "<layer:Sk".length);
      expect(options()).toEqual(["<layer:Sky>"]);
      press("Tab");
      expect(box.current!.value).toBe(left + "<layer:Sky>" + right);
      expect(box.current!.selectionStart).toBe(left.length + "<layer:Sky>".length);
      expect(document.execCommand).toHaveBeenCalledOnce();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      document.execCommand = original;
    }
  });

  it("recomputes scope on document or revision changes, and Escape never inserts the selected item", async () => {
    type("<layer:Ma");
    expect(options()).toEqual([]);
    await render(second);
    expect(options()).toEqual(["<layer:Mask>"]);
    await render({ ...second, revision: 2, layers: [...second.layers, { id: "matte", name: "Matte" }] });
    expect(options()).toEqual(["<layer:Mask>", "<layer:Matte>"]);
    press("ArrowDown");
    expect(document.querySelector("[aria-selected=true]")?.textContent).toBe("<layer:Matte>");
    press("Escape");
    expect(options()).toEqual([]);
    expect(box.current!.value).toBe("<layer:Ma");
  });

  it("keeps the exact diagnostic attached to a refused LoRA and leaves normal completion alone", async () => {
    type("🌄 <lora:old:1>, tail", "🌄 <lora:old".length);
    expect(options()).toEqual([]);
    expect(host.querySelector(".pf-error")?.textContent).toBe("<lora:old:1>");
    expect(document.getElementById(box.current!.getAttribute("aria-describedby")!)?.textContent).toBe("Invalid <lora:old:1>");
    type("__co");
    expect(options()).toEqual(["__colors__"]);
    type("ast");
    expect(options()).toEqual(["astral cat"]);
    await render();
    type("<lora:old:1>");
    expect(box.current!.hasAttribute("aria-invalid")).toBe(false);
  });
});
