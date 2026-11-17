import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError } from "../src/lib/art";
import { PROMPTS_CHANGED } from "../src/lib/mcpBridge";
import { problemsOf } from "../src/components/create/sections";
import { usePromptTools } from "../src/components/create/prompt/usePromptTools";
import { useVariants } from "../src/components/create/prompt/variantsStore";
import { useWildcards } from "../src/components/create/prompt/wildcards";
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
