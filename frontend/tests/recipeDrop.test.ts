import { crc32, deflateSync } from "node:zlib";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { art, type ModelCard } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import HomeScreen from "../src/components/home/HomeScreen";
import { setCurrentProjectId } from "../src/components/projects/current";
import ReferencesHost from "../src/components/create/sections/references/Host";
import { useReferences } from "../src/components/create/sections/references/store";
import { readPngRecipe, RECIPE_PREFIX_BYTES } from "../src/components/create/sections/references/recipeDrop";
import en from "../src/locales/en.json";

const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const encode = (text: string) => new TextEncoder().encode(text);

function chunk(type: string, body: Uint8Array) {
  const bytes = new Uint8Array(12 + body.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, body.length);
  bytes.set(encode(type), 4);
  bytes.set(body, 8);
  view.setUint32(8 + body.length, crc32(bytes.subarray(4, 8 + body.length)));
  return bytes;
}

const ihdr = chunk("IHDR", Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0));
const idat = chunk("IDAT", deflateSync(Uint8Array.of(0, 0, 0, 0)));
const iend = chunk("IEND", new Uint8Array());
const png = (...metadata: Uint8Array<ArrayBuffer>[]) => new Blob([signature, ihdr, ...metadata, idat, iend]);
const artChunk = (text: string) => chunk("iTXt", encode(`art-studio\0\0\0\0\0${text}`));

const recipe = {
  model: "mock", prompt: "Синее небо", negative: "", width: 512, height: 768,
  steps: 20, guidance: 3.5, seed: 0, sampler: "euler", scheduler: "normal",
};
const embedded = (value: unknown) => JSON.stringify({
  id: "work-1", recipe: value, origin: {
    engine: "mock", engine_version: "1", model: "mock", family: "demo", place: "local", seed: 0,
    settings: { path: "C:\\private\\model" },
  },
  parent: null,
});

describe("readPngRecipe", () => {
  it("distinguishes non-PNG and ordinary PNG from an invalid Art record", async () => {
    await expect(readPngRecipe(new Blob(["not a PNG"], { type: "image/png" }))).resolves.toEqual({ kind: "none" });
    await expect(readPngRecipe(png(chunk("iTXt", encode("art-studio-copy\0\0\0\0\0{}")))))
      .resolves.toEqual({ kind: "none" });
    await expect(readPngRecipe(png(artChunk("{"))))
      .resolves.toEqual({ kind: "invalid", reason: "invalid_record" });
  });

  it("returns only the validated recipe from the producer's two front iTXt chunks", async () => {
    const parameters = chunk("iTXt", encode("parameters\0\0\0\0\0Shared settings"));
    await expect(readPngRecipe(png(parameters, artChunk(embedded(recipe)))))
      .resolves.toEqual({ kind: "recipe", recipe });
  });

  it.each([
    null,
    { ...recipe, steps: "20" },
    { ...recipe, width: 1.5 },
    { ...recipe, batch_size: 65 },
    { ...recipe, batch_size: 1.5 },
    { ...recipe, seed: Number.MAX_SAFE_INTEGER + 1 },
    { ...recipe, model: "C:\\private\\model" },
  ])("rejects a malformed recipe without returning any fields (%j)", async (value) => {
    await expect(readPngRecipe(png(artChunk(embedded(value)))))
      .resolves.toEqual({ kind: "invalid", reason: "malformed_recipe" });
  });

  it("rejects a JSON number that overflows to infinity", async () => {
    const overflow = embedded(recipe).replace('"guidance":3.5', '"guidance":1e999');
    await expect(readPngRecipe(png(artChunk(overflow))))
      .resolves.toEqual({ kind: "invalid", reason: "malformed_recipe" });
  });

  it.each([{ operation: "refine" }, { raw: { path: "/private/model" } }])(
    "explicitly rejects an unsupported recipe shape (%j)", async (fields) => {
      await expect(readPngRecipe(png(artChunk(embedded({ ...recipe, ...fields })))))
        .resolves.toEqual({ kind: "invalid", reason: "unsupported_recipe" });
    },
  );

  it("reads a bounded prefix even when IDAT extends beyond it", async () => {
    const pixels = chunk("IDAT", new Uint8Array(RECIPE_PREFIX_BYTES * 2));
    const file = new Blob([signature, ihdr, artChunk(embedded(recipe)), pixels, iend]);
    const slice = vi.spyOn(file, "slice");
    const fullRead = vi.spyOn(file, "arrayBuffer");
    await expect(readPngRecipe(file)).resolves.toEqual({ kind: "recipe", recipe });
    expect(slice).toHaveBeenCalledExactlyOnceWith(0, RECIPE_PREFIX_BYTES);
    expect(fullRead).not.toHaveBeenCalled();
    await expect(readPngRecipe(new Blob([signature, ihdr, pixels, iend]))).resolves.toEqual({ kind: "none" });
  });

  it("rejects overlong and truncated metadata, including a missing CRC", async () => {
    const oversized = artChunk(embedded({ ...recipe, prompt: "x".repeat(256 * 1024) }));
    await expect(readPngRecipe(png(oversized))).resolves.toEqual({ kind: "invalid", reason: "prefix_limit" });

    const partial = artChunk(embedded(recipe)).subarray(0, -4);
    await expect(readPngRecipe(new Blob([signature, ihdr, partial])))
      .resolves.toEqual({ kind: "invalid", reason: "truncated" });
  });

  it("rejects compressed Art metadata without attempting inflation", async () => {
    const compressed = chunk("iTXt", encode("art-studio\0\x01\0\0\0not inflated"));
    await expect(readPngRecipe(png(compressed))).resolves.toEqual({ kind: "invalid", reason: "compressed" });
  });

  it("rejects duplicate Art records and bad Art checksums", async () => {
    const art = artChunk(embedded(recipe));
    await expect(readPngRecipe(png(art, art))).resolves.toEqual({ kind: "invalid", reason: "invalid_record" });
    art[art.length - 1] ^= 1;
    await expect(readPngRecipe(png(art))).resolves.toEqual({ kind: "invalid", reason: "invalid_record" });
  });
});

describe("PNG dropped on the Create prompt", () => {
  const model: ModelCard = {
    id: "mock", name: "Mock", family: "demo", engine: "mock", engine_name: "Mock", place: "local",
    unavailable: null, components: [], params: [],
    caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 2, lora: false, negative_prompt: true, preview: false, cancel: true, upscale: false },
    defaults: { width: 1024, height: 1024, steps: 18, guidance: 1, sampler: "euler", scheduler: "normal" },
    size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 2048 * 2048 },
  };
  const fileOf = (source: Blob) => new File([source], "work.png", { type: "image/png" });

  async function mounted(run: (drop: (file: File, work?: string) => void) => Promise<void>, screen: "Create" | "Home" = "Create") {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    useCreate.setState(useCreate.getInitialState(), true);
    useCreate.setState({ models: [model], modelId: model.id, prompt: "Current draft" });
    useReferences.setState(useReferences.getInitialState(), true);
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } } });

    function Composer() {
      const [field, setField] = useState<HTMLTextAreaElement | null>(null);
      return createElement("div", { className: "cr-composer" },
        createElement("textarea", { ref: setField }),
        createElement(ReferencesHost, { field, model }),
      );
    }
    const mount = document.body.appendChild(document.createElement("div"));
    const root = createRoot(mount);
    try {
      if (screen === "Home") vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
      const Screen = screen === "Home" ? HomeScreen : Composer;
      act(() => root.render(createElement(I18nextProvider, { i18n }, createElement(Screen))));
      await run((file, work) => {
        const transfer = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(transfer, "dataTransfer", { value: {
          files: [file], items: [{ kind: "file", type: file.type }], types: work ? ["application/x-art-work", "Files"] : ["Files"],
          getData: (type: string) => type === "application/x-art-work" ? work ?? "" : "",
        } });
        mount.querySelector("textarea")!.dispatchEvent(transfer);
      });
    } finally {
      act(() => root.unmount());
      mount.remove();
      vi.restoreAllMocks();
    }
  }

  it.each(["Create", "Home"] as const)("restores native settings and the exact seed once on %s without a reference upload", async (screen) => {
    await mounted(async (drop) => {
      const upload = vi.spyOn(art, "addInput");
      const recall = vi.spyOn(useCreate.getState(), "recallRecipe");
      await act(async () => drop(fileOf(png(artChunk(embedded(recipe))))));
      expect(recall).toHaveBeenCalledExactlyOnceWith(recipe);
      expect(useCreate.getState()).toMatchObject({ prompt: recipe.prompt, modelId: "mock", steps: "20", guidance: "3.5", seed: "0", seedMode: "locked" });
      expect(useReferences.getState().slots).toEqual([]);
      expect(upload).not.toHaveBeenCalled();
    }, screen);
  });

  it("recalls four groups of sixteen and rejects an unsupported size or total before changing the draft", async () => {
    await mounted(async (drop) => {
      const upload = vi.spyOn(art, "addInput");
      const gpu = { ...model, caps: { ...model.caps, batch_size: 16 } };
      act(() => useCreate.setState({ models: [gpu] }));
      const grouped = { ...recipe, batch_count: 4, batch_size: 16, seed_mode: "up" };
      await act(async () => drop(fileOf(png(artChunk(embedded(grouped))))));
      expect(useCreate.getState()).toMatchObject({ prompt: recipe.prompt, count: 4, batchSize: 16, seedMode: "up" });
      await act(async () => drop(fileOf(png(artChunk(embedded({ ...grouped, seed_mode: "random" }))))));
      expect(useCreate.getState()).toMatchObject({ seedMode: "random", seed: "", batchSize: 16 });
      for (const fields of [{ batch_count: 5 }, { batch_count: 1, batch_size: 17 }]) {
        const invalid = { ...grouped, ...fields, prompt: "do not import" };
        await act(async () => drop(fileOf(png(artChunk(embedded(invalid))))));
        expect(useReferences.getState().notice?.key).toBe("create.refs.recallFileUnsupported");
        expect(useCreate.getState()).toMatchObject({ prompt: recipe.prompt, count: 4, batchSize: 16 });
      }
      expect(upload).not.toHaveBeenCalled();
    });
  });

  it("keeps the reference upload behavior for ordinary PNG files", async () => {
    await mounted(async (drop) => {
      const input = vi.spyOn(art, "addInput").mockResolvedValue({ id: "reference", width: 512, height: 768 });
      const file = fileOf(png());
      await act(async () => drop(file));
      expect(input).toHaveBeenCalledExactlyOnceWith(file);
      expect(useCreate.getState().prompt).toBe("Current draft");
    });
  });

  it("preserves a changed draft and refuses malformed or unsupported records without uploading", async () => {
    await mounted(async (drop) => {
      const upload = vi.spyOn(art, "addInput");
      const file = fileOf(png(artChunk(embedded(recipe))));
      let finish!: (bytes: ArrayBuffer) => void;
      const read = new Promise<ArrayBuffer>((resolve) => { finish = resolve; });
      const bytes = await file.arrayBuffer();
      const slice = file.slice();
      vi.spyOn(slice, "arrayBuffer").mockReturnValue(read);
      vi.spyOn(file, "slice").mockReturnValue(slice);
      act(() => drop(file));
      act(() => useCreate.getState().set({ prompt: "Edited while reading" }));
      await act(async () => finish(bytes));
      expect(useCreate.getState().prompt).toBe("Edited while reading");

      await act(async () => drop(fileOf(png(artChunk("{")))));
      expect(useReferences.getState().notice?.key).toBe("create.refs.recallFileUnreadable");
      await act(async () => drop(fileOf(png(artChunk(embedded({ ...recipe, model: "missing" }))))));
      expect(useReferences.getState().notice?.key).toBe("create.refs.recallFileUnsupported");
      expect(useCreate.getState().prompt).toBe("Edited while reading");
      expect(upload).not.toHaveBeenCalled();
    });
  });

  it("uses the existing work action when the internal work type accompanies a file", async () => {
    await mounted(async (drop) => {
      const work = vi.spyOn(art, "work").mockRejectedValue(new Error("test"));
      const file = fileOf(png(artChunk(embedded(recipe))));
      const read = vi.spyOn(file, "slice");
      await act(async () => drop(file, "library-work"));
      expect(work).toHaveBeenCalledExactlyOnceWith("library-work");
      expect(read).not.toHaveBeenCalled();
    });
  });

  it("drops a late read if the user left and returned to the same project", async () => {
    setCurrentProjectId("original-project");
    try {
      await mounted(async (drop) => {
        const file = fileOf(png(artChunk(embedded(recipe))));
        const bytes = await file.arrayBuffer();
        const slice = file.slice();
        let finish!: (bytes: ArrayBuffer) => void;
        vi.spyOn(slice, "arrayBuffer").mockReturnValue(new Promise((resolve) => { finish = resolve; }));
        vi.spyOn(file, "slice").mockReturnValue(slice);
        act(() => drop(file));
        setCurrentProjectId("other-project");
        setCurrentProjectId("original-project");
        await act(async () => finish(bytes));
        expect(useCreate.getState().prompt).toBe("Current draft");
      });
    } finally {
      setCurrentProjectId(null);
    }
  });
});
