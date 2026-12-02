import { createElement, createRef, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError, type ModelCard } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import { applyPreset, snapshot } from "../src/components/create/form/actions";
import { presetOf, useKept } from "../src/components/create/form/kept";
import { PENDING_STYLE_GUIDANCE } from "../src/components/create/form/settings";
import AvoidRow from "../src/components/create/prompt/AvoidRow";
import EyePanel from "../src/components/create/prompt/EyePanel";
import { PROMPTS_CHANGED, startBridge } from "../src/lib/mcpBridge";
import { problemsOf } from "../src/components/create/sections";
import { usePromptTools } from "../src/components/create/prompt/usePromptTools";
import { useVariants } from "../src/components/create/prompt/variantsStore";
import { useWildcards } from "../src/components/create/prompt/wildcards";
import WildcardsPanel from "../src/components/create/prompt/WildcardsPanel";
import { faultOf } from "../src/components/create/prompt/faults";
import { useStyle } from "../src/components/create/sections/style/store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const unknownList = () => new ArtError("wildcard_unknown", "There is no list animal.", {}, { position: 2, line: 1, column: 3 });
const blocking = () => problemsOf(undefined).filter((one) => one.id === "prompt.syntax" && one.blocks);

async function refused(): Promise<void> {
  vi.mocked(art.variants).mockRejectedValueOnce(unknownList());
  useVariants.getState().check({ prompt: "a __animal__", styles: [] });
  await vi.advanceTimersByTimeAsync(1000);
  expect(useVariants.getState().fault).toMatchObject({ code: "wildcard_unknown" });
  expect(blocking()).toHaveLength(1);
  vi.mocked(art.variants).mockResolvedValue({ total: 2, capped: false, variants: [] });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(art, "variants").mockRejectedValue(new Error("unmocked"));
  vi.spyOn(art, "wildcards").mockResolvedValue({ wildcards: [{ name: "animal", count: 2 }], total: 1 } as Awaited<ReturnType<typeof art.wildcards>>);
  vi.spyOn(art, "styles").mockResolvedValue([]);
  useVariants.setState({ asked: null, phase: "idle", total: 1, capped: false, list: [], fault: null, failure: null, open: false, mode: "all", launch: "random", shown: 20 });
  useWildcards.setState({ editing: "", draft: { name: "animal", text: "cat\ndog" }, saved: { name: "", text: "" }, saving: false, saveError: null, retry: null, exists: null });
  useStyle.setState({ chosen: [], list: [], phase: "ready", error: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a refusal of the prompt after the lists or styles it names change", () => {
  it("keeps a catalogue failure visible and restores preset guidance after a successful retry", async () => {
    const model: ModelCard = {
      id: "styled", name: "Styled", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
      caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: false, cancel: true, upscale: false },
      defaults: { width: 1024, height: 1024, steps: 20, guidance: 4, sampler: null, scheduler: null },
      size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
    };
    const previous = useCreate.getState();
    useCreate.setState({ models: [model], modelId: null });
    useKept.getState().keepDefault(model, "guidance", 6);
    useStyle.setState({ phase: "idle" });
    vi.mocked(art.styles).mockRejectedValueOnce(new ArtError("offline", "Styles are unavailable.", {}));
    try {
      const preset = presetOf("ink", "In ink", { model: model.id, styles: ["ink"] }, false, "random");
      expect(applyPreset(preset)).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(useStyle.getState()).toMatchObject({ phase: "error", error: { code: "offline" }, chosen: ["ink"] });
      expect(useCreate.getState().guidance).toBe(PENDING_STYLE_GUIDANCE);
      expect(snapshot()?.recipe).toMatchObject({ styles: ["ink"] });
      expect(snapshot()?.recipe.guidance).toBeUndefined();

      vi.mocked(art.styles).mockResolvedValueOnce([
        { id: "ink", name: "Ink", prompt: "{prompt}", negative: "", builtin: false, favorite: false, has_cover: false, params: { guidance: 1 } },
      ]);
      await useStyle.getState().load();
      expect(useStyle.getState()).toMatchObject({ phase: "ready", error: null });
      expect(useCreate.getState().guidance).toBe("1");
    } finally {
      useKept.getState().followDefault(model, "guidance");
      useCreate.setState(previous, true);
    }
  });

  it("updates Avoid and the variant preview together when the model's saved guidance changes", async () => {
    const model = {
      id: "guided", name: "Guided", family: "f", engine: "mock", engine_name: "Mock",
      place: "local", unavailable: null, components: [], params: [],
      caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: false, cancel: true, upscale: false },
      defaults: { width: 1024, height: 1024, steps: 20, guidance: 4, sampler: null, scheduler: null },
      size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
    } satisfies ModelCard;
    const host = document.createElement("div");
    const root = createRoot(host);
    const originalNegative = useCreate.getState().negative;
    const originalGuidance = useCreate.getState().guidance;
    useCreate.setState({ negative: "blur", guidance: "" });
    vi.mocked(art.variants).mockResolvedValue({ total: 1, capped: false, variants: [] });
    vi.spyOn(art, "compose").mockResolvedValue({ seed: 7, prompt: "a sea" });
    const anchor = createRef<HTMLButtonElement>();
    const onClose = () => {};
    function Prompt() {
      const { avoid } = usePromptTools(model, false, "a sea");
      return createElement("div", null, createElement(AvoidRow, { state: avoid }),
        createElement(EyePanel, { anchor, onClose, model }));
    }
    try {
      await act(async () => { root.render(createElement(Prompt)); });
      expect(host.querySelector("button")?.disabled).toBe(false);
      expect(useVariants.getState().asked?.negative).toBe("blur");
      await act(async () => { useKept.getState().keepDefault(model, "guidance", 1); });
      expect(host.querySelector("button")?.disabled).toBe(true);
      expect(useVariants.getState().asked?.negative).toBeUndefined();
      expect(art.compose).toHaveBeenLastCalledWith(expect.objectContaining({ guidance: 1 }));
      expect(vi.mocked(art.compose).mock.lastCall?.[0]).not.toHaveProperty("negative");
      await act(async () => { useCreate.getState().setForm({ guidance: "4" }); });
      expect(host.querySelector("button")?.disabled).toBe(false);
      expect(useVariants.getState().asked?.negative).toBe("blur");
      expect(useVariants.getState().asked?.guidance).toBe(4);
      expect(art.compose).toHaveBeenLastCalledWith(expect.objectContaining({ guidance: 4, negative: "blur" }));
      const previous = vi.mocked(art.compose).mock.calls.length;
      await act(async () => {
        window.dispatchEvent(new CustomEvent(PROMPTS_CHANGED, { detail: { changed: "wildcards", name: "animal" } }));
      });
      expect(art.compose).toHaveBeenCalledTimes(previous + 1);
      await act(async () => {
        window.dispatchEvent(new CustomEvent(PROMPTS_CHANGED, { detail: { changed: "styles", style: "ink", preview: "done" } }));
      });
      expect(art.compose).toHaveBeenCalledTimes(previous + 1);
    } finally {
      await act(async () => { root.unmount(); });
      useKept.getState().followDefault(model, "guidance");
      useCreate.setState({ negative: originalNegative, guidance: originalGuidance });
    }
  });

  it("is asked again when the list it names is made in the lists editor, and stops blocking the launch", async () => {
    await refused();
    vi.spyOn(art, "wildcard").mockRejectedValue(new ArtError("wildcard_not_found", "No list animal.", {}));
    vi.spyOn(art, "putWildcard").mockResolvedValue({ name: "animal", count: 2, created: true });
    await useWildcards.getState().save();
    await vi.advanceTimersByTimeAsync(1000);
    expect(useVariants.getState()).toMatchObject({ phase: "ready", fault: null, total: 2 });
    expect(blocking()).toHaveLength(0);
  });

  it("is asked again after a bulk delete of lists and after its Undo", async () => {
    await refused();
    useWildcards.setState({ selected: ["animal"], removed: null });
    vi.spyOn(art, "wildcard").mockResolvedValue({ name: "animal", values: ["cat"] } as Awaited<ReturnType<typeof art.wildcard>>);
    vi.spyOn(art, "deleteWildcards").mockResolvedValue({ deleted: ["animal"], missing: [] });
    vi.spyOn(art, "putWildcard").mockResolvedValue({ name: "animal", count: 1, created: true });
    const before = vi.mocked(art.variants).mock.calls.length;
    await useWildcards.getState().removeSelected();
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.mocked(art.variants).mock.calls.length).toBeGreaterThan(before);
    expect(useVariants.getState()).toMatchObject({ phase: "ready", fault: null, failure: null });
    const after = vi.mocked(art.variants).mock.calls.length;
    vi.mocked(art.variants).mockRejectedValueOnce(unknownList());
    await useWildcards.getState().undoRemove();
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.mocked(art.variants).mock.calls.length).toBeGreaterThan(after);
    expect(useVariants.getState()).toMatchObject({ phase: "error", fault: { code: "wildcard_unknown" } });
  });

  it("is asked again on a lists notice of the studio, and not on the notice of a style preview", async () => {
    let root: Root | null = null;
    const host = document.createElement("div");
    document.body.appendChild(host);
    function Tools() {
      usePromptTools(undefined, false, "a __animal__");
      return null;
    }
    vi.mocked(art.variants).mockRejectedValueOnce(unknownList());
    await act(async () => {
      root = createRoot(host);
      root.render(createElement(Tools));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(useVariants.getState().fault).toMatchObject({ code: "wildcard_unknown" });
    vi.mocked(art.variants).mockResolvedValue({ total: 2, capped: false, variants: [] });
    await act(async () => {
      window.dispatchEvent(new CustomEvent(PROMPTS_CHANGED, { detail: { changed: "wildcards", name: "animal" } }));
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(useVariants.getState()).toMatchObject({ phase: "ready", fault: null });
    expect(blocking()).toHaveLength(0);
    const calls = vi.mocked(art.variants).mock.calls.length;
    await act(async () => {
      window.dispatchEvent(new CustomEvent(PROMPTS_CHANGED, { detail: { changed: "styles", style: "ink", preview: "done" } }));
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(art.variants).toHaveBeenCalledTimes(calls);
    act(() => root?.unmount());
    host.remove();
  });

  it("reads styles and lists again and asks again when the stream comes back after a restart", async () => {
    let root: Root | null = null;
    const host = document.createElement("div");
    document.body.appendChild(host);
    function Tools() {
      usePromptTools(undefined, false, "a __animal__");
      return null;
    }
    vi.mocked(art.variants).mockRejectedValueOnce(unknownList());
    await act(async () => {
      root = createRoot(host);
      root.render(createElement(Tools));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(useVariants.getState().fault).toMatchObject({ code: "wildcard_unknown" });
    const styles = vi.mocked(art.styles).mock.calls.length;
    const lists = vi.mocked(art.wildcards).mock.calls.length;
    vi.mocked(art.variants).mockResolvedValue({ total: 2, capped: false, variants: [] });
    await act(async () => {
      window.dispatchEvent(new CustomEvent(PROMPTS_CHANGED, { detail: { changed: "everything" } }));
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(vi.mocked(art.styles).mock.calls.length).toBeGreaterThan(styles);
    expect(vi.mocked(art.wildcards).mock.calls.length).toBeGreaterThan(lists);
    expect(useVariants.getState()).toMatchObject({ phase: "ready", fault: null, failure: null });
    expect(blocking()).toHaveLength(0);
    act(() => root?.unmount());
    host.remove();
  });

  it("reads nothing again on a change of the queue, the prompt history or the families coming from the studio", async () => {
    class Stream {
      static last: Stream | null = null;
      onmessage: ((message: { data: string }) => void | Promise<void>) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        Stream.last = this;
      }
      close() {}
    }
    vi.stubGlobal("EventSource", Stream);
    startBridge();
    const send = async (notice: Record<string, unknown>) => {
      await act(async () => {
        await Stream.last!.onmessage?.({ data: JSON.stringify(notice) });
        await vi.advanceTimersByTimeAsync(1000);
      });
    };
    let root: Root | null = null;
    const host = document.createElement("div");
    document.body.appendChild(host);
    function Tools() {
      usePromptTools(undefined, false, "a {red|blue} kite");
      return null;
    }
    vi.mocked(art.variants).mockResolvedValue({ total: 2, capped: false, variants: [] });
    await act(async () => {
      root = createRoot(host);
      root.render(createElement(Tools));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(useVariants.getState()).toMatchObject({ phase: "ready", total: 2 });
    const asked = () => [vi.mocked(art.styles).mock.calls.length, vi.mocked(art.wildcards).mock.calls.length, vi.mocked(art.variants).mock.calls.length];
    const before = asked();
    await send({ changed: "queue", why: "finished", jobs: ["j1"] });
    await send({ changed: "queue", why: "discarded", task: "t1" });
    await send({ changed: "history", pid: "p1", by: "agent" });
    await send({ changed: "families" });
    expect(asked()).toEqual(before);
    await send({ changed: "wildcards", name: "animal" });
    const [styles, lists, checks] = asked();
    expect([styles, lists > before[1], checks > before[2]]).toEqual([before[0], true, true]);
    act(() => root?.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
});

describe("an import of lists", () => {
  const report = { created: ["cats"], replaced: [], skipped: [], renamed: [], failed: [], ignored: [] } as unknown as Awaited<ReturnType<typeof art.importWildcards>>;

  it("runs once while it is in flight, and says so until it ends", async () => {
    let finish: (value: typeof report) => void = () => {};
    const imports = vi.spyOn(art, "importWildcards").mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    useWildcards.setState({ importing: false, report: null, importError: null });
    const first = useWildcards.getState().importFrom("D:/lists", "keep_both");
    expect(useWildcards.getState().importing).toBe(true);
    await useWildcards.getState().importFrom("D:/lists", "keep_both");
    expect(imports).toHaveBeenCalledTimes(1);
    finish(report);
    await first;
    expect(useWildcards.getState()).toMatchObject({ importing: false, report, importError: null });
  });

  it("shows the import in progress and turns its buttons off in the lists editor", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const anchor = createRef<HTMLButtonElement>();
    useWildcards.setState({ importing: false, report: null, importError: faultOf(new ArtError("import_bad_file", "A file could not be read.", {})), editing: null });
    await act(async () => {
      root.render(createElement("div", null, createElement("button", { ref: anchor }), createElement(WildcardsPanel, { anchor, onClose: () => {} })));
    });
    const section = () => document.querySelector<HTMLElement>(".wc-import")!;
    const button = (words: string) => [...section().querySelectorAll<HTMLButtonElement>("button")].find((one) => one.textContent === words)!;
    const retry = () => section().querySelector<HTMLButtonElement>(".pf-fault button")!;
    expect(section().querySelector("[role=status]")).toBeNull();
    expect(retry().disabled).toBe(false);
    act(() => useWildcards.setState({ importing: true }));
    expect(section().getAttribute("aria-busy")).toBe("true");
    expect(section().querySelector("[role=status]")?.textContent).toContain("Importing lists");
    expect(retry().disabled).toBe(true);
    expect(button("Import").disabled).toBe(true);
    expect(section().querySelector<HTMLInputElement>("input")!.disabled).toBe(true);
    expect([...section().querySelectorAll<HTMLButtonElement>(".cr-seg button")].every((one) => one.disabled)).toBe(true);
    act(() => root.unmount());
    host.remove();
  });

  it("ends the in-flight state when the import is refused", async () => {
    vi.spyOn(art, "importWildcards").mockRejectedValue(new ArtError("import_not_found", "No such folder.", {}));
    useWildcards.setState({ importing: false, report: null, importError: null });
    await useWildcards.getState().importFrom("D:/none", "skip");
    expect(useWildcards.getState()).toMatchObject({ importing: false, importError: { code: "import_not_found" } });
  });
});

describe("a bulk delete of lists", () => {
  it("sends one delete for a double press", async () => {
    let finish: () => void = () => {};
    vi.spyOn(art, "wildcard").mockResolvedValue({ name: "animal", values: ["cat"] } as Awaited<ReturnType<typeof art.wildcard>>);
    const deletes = vi.spyOn(art, "deleteWildcards").mockReturnValue(new Promise((resolve) => { finish = () => resolve({ deleted: ["animal"], missing: [] }); }));
    useWildcards.setState({ selected: ["animal"], removed: null, removing: false });
    const first = useWildcards.getState().removeSelected();
    await vi.advanceTimersByTimeAsync(0);
    await useWildcards.getState().removeSelected();
    finish();
    await first;
    expect(deletes).toHaveBeenCalledTimes(1);
    expect(useWildcards.getState()).toMatchObject({ removing: false, removed: { items: [{ name: "animal", values: ["cat"] }] } });
  });
});

describe("the lists editor's search", () => {
  it("drops the search and reads the whole list at once on Reset", async () => {
    useWildcards.setState({ text: "zzz", phase: "ready", names: [] });
    useWildcards.getState().resetSearch();
    await vi.advanceTimersByTimeAsync(0);
    expect(useWildcards.getState().text).toBe("");
    expect(art.wildcards).toHaveBeenCalledWith({ limit: 2000 });
    expect(art.wildcards).toHaveBeenCalledTimes(1);
    expect(useWildcards.getState().names).toEqual([{ name: "animal", count: 2 }]);
  });
});
