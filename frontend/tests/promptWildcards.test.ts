import { beforeEach, describe, expect, it, vi } from "vitest";
import { art, ArtError } from "../src/lib/art";
import { importCounts, selectionOf, toggledName, useWildcards, valuesOf, wildcardHint } from "../src/components/create/prompt/wildcards";
import { typedOf, recalled, recalledOfWork } from "../src/components/create/createLogic";
import { fromWorks } from "../src/components/create/taskViews";
import { repeatedSettings } from "../src/components/create/launch";
import type { ModelCard, Work, WorkSummary } from "../src/lib/art";

vi.mock("../src/lib/art", async (original) => {
  const real = await original<typeof import("../src/lib/art")>();
  return { ...real, art: { ...real.art, wildcards: vi.fn(), wildcard: vi.fn(), putWildcard: vi.fn(), deleteWildcards: vi.fn(), importWildcards: vi.fn() } };
});

beforeEach(() => {
  for (const call of [art.wildcards, art.wildcard, art.putWildcard, art.deleteWildcards, art.importWildcards]) vi.mocked(call).mockReset();
  vi.mocked(art.wildcards).mockResolvedValue({ wildcards: [{ name: "animal", count: 2 }, { name: "color", count: 3 }], total: 2 });
  useWildcards.setState({ names: [], known: [], exists: null, selected: [], removed: null, editing: null, fetching: false, draft: { name: "", text: "" }, saved: { name: "", text: "" }, dropped: null, retry: null, report: null, importError: null, saveError: null, phase: "idle", text: "" });
});

describe("a draft the editor is asked to leave", () => {
  const typed = () => useWildcards.setState({ editing: "", draft: { name: "beast", text: Array.from({ length: 30 }, (_, at) => `v${at}`).join("\n") }, saved: { name: "", text: "" } });

  it("puts an unsaved new list aside when another list is opened, and Undo brings it back", async () => {
    typed();
    vi.mocked(art.wildcard).mockResolvedValue({ name: "animal", values: ["cat"] });
    await useWildcards.getState().edit("animal");
    expect(useWildcards.getState()).toMatchObject({ editing: "animal", draft: { name: "animal", text: "cat" }, dropped: { editing: "", draft: { name: "beast" } } });
    useWildcards.getState().restoreDraft();
    const back = useWildcards.getState();
    expect(back).toMatchObject({ editing: "", dropped: null, draft: { name: "beast" } });
    expect(back.draft.text.split("\n")).toHaveLength(30);
  });

  it("puts it aside on New list and on Cancel too, and drops nothing that was saved", () => {
    typed();
    useWildcards.getState().create();
    expect(useWildcards.getState().dropped?.draft.name).toBe("beast");
    useWildcards.getState().forgetDropped();
    useWildcards.getState().cancel();
    expect(useWildcards.getState().dropped).toBeNull();
    typed();
    useWildcards.getState().cancel();
    expect(useWildcards.getState()).toMatchObject({ editing: null, dropped: { draft: { name: "beast" } } });
  });

  it("keeps the draft when the same list is pressed again", async () => {
    useWildcards.setState({ editing: "animal", draft: { name: "animal", text: "cat\nfox" }, saved: { name: "animal", text: "cat" } });
    await useWildcards.getState().edit("animal");
    expect(art.wildcard).not.toHaveBeenCalled();
    expect(useWildcards.getState().draft.text).toBe("cat\nfox");
  });

  it("takes no typing while a list is read, and closes the editor with the error and a retry when the read fails", async () => {
    let fail: (problem: unknown) => void = () => {};
    vi.mocked(art.wildcard).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const reading = useWildcards.getState().edit("animal");
    expect(useWildcards.getState()).toMatchObject({ editing: "animal", fetching: true });
    fail(new ArtError("wildcard_not_found", "No list animal.", {}));
    await reading;
    expect(useWildcards.getState()).toMatchObject({ editing: null, fetching: false, saveError: { code: "wildcard_not_found" } });
    vi.mocked(art.wildcard).mockResolvedValueOnce({ name: "animal", values: ["cat"] });
    useWildcards.getState().retry?.();
    await vi.waitFor(() => expect(useWildcards.getState()).toMatchObject({ editing: "animal", fetching: false, draft: { text: "cat" } }));
  });

  it("drops the answer of a read that another choice replaced", async () => {
    let land: (value: { name: string; values: string[] }) => void = () => {};
    vi.mocked(art.wildcard).mockReturnValueOnce(new Promise((resolve) => { land = resolve; }));
    const slow = useWildcards.getState().edit("animal");
    useWildcards.getState().create();
    land({ name: "animal", values: ["cat"] });
    await slow;
    expect(useWildcards.getState()).toMatchObject({ editing: "", draft: { name: "", text: "" } });
  });
});

describe("the values of a wildcard as written", () => {
  it("takes a line for a value and drops blank lines and the edges of a line", () => {
    expect(valuesOf("cat\r\n\n  2::dog  \n\t\nfox")).toEqual(["cat", "2::dog", "fox"]);
    expect(valuesOf("")).toEqual([]);
  });
  it("keeps the selection to the names listed and toggles a name", () => {
    expect(selectionOf(["a", "b", "c"], ["a", "c"])).toEqual(["a", "c"]);
    expect(toggledName(["a"], "b")).toEqual(["a", "b"]);
    expect(toggledName(["a", "b"], "a")).toEqual(["b"]);
  });
  it("counts what an import did and says what to do by the code", () => {
    expect(importCounts({ created: ["a", "b"], replaced: ["c"], skipped: [], renamed: [{ from: "d", to: "d_2" }], failed: [{ file: "x.json", name: null, code: "import_bad_file", detail: "d" }], ignored: ["n.png", "m.png"] }))
      .toEqual({ created: 2, replaced: 1, skipped: 0, renamed: 1, failed: 1, ignored: 2 });
    expect(wildcardHint("wildcard_bad_name")).toBe("name");
    expect(wildcardHint("import_nothing")).toBe("import");
    expect(wildcardHint("wildcard_syntax")).toBe("syntax");
    expect(wildcardHint("prompts_failed")).toBe("failed");
  });
});

describe("the wildcards editor", () => {
  it("searches with the text typed and keeps only the selected names that are still listed", async () => {
    useWildcards.setState({ selected: ["animal", "gone"], text: "an" });
    await useWildcards.getState().load();
    expect(art.wildcards).toHaveBeenCalledWith({ text: "an", limit: 2000 });
    expect(useWildcards.getState()).toMatchObject({ phase: "ready", selected: ["animal"] });
  });

  it("saves a list under the name typed and shows a refusal in the service's words", async () => {
    useWildcards.setState({ editing: "", draft: { name: " animal ", text: "cat\ndog\n" } });
    vi.mocked(art.wildcard).mockRejectedValue(new ArtError("wildcard_not_found", "no list", {}));
    vi.mocked(art.putWildcard).mockResolvedValueOnce({ name: "animal", count: 2, created: true });
    await useWildcards.getState().save();
    expect(art.putWildcard).toHaveBeenCalledWith("animal", ["cat", "dog"]);
    expect(useWildcards.getState().editing).toBe("animal");
    vi.mocked(art.putWildcard).mockRejectedValueOnce(new ArtError("wildcard_empty", "The list animal has no values.", {}));
    await useWildcards.getState().save();
    expect(useWildcards.getState().saveError).toMatchObject({ code: "wildcard_empty", detail: "The list animal has no values." });
  });

  it("does not replace an existing list under the name of a new one", async () => {
    useWildcards.setState({ editing: "", draft: { name: "animal", text: "fox" } });
    vi.mocked(art.wildcard).mockResolvedValue({ name: "animal", values: ["cat", "dog"] });
    await useWildcards.getState().save();
    expect(art.putWildcard).not.toHaveBeenCalled();
    expect(useWildcards.getState()).toMatchObject({ exists: "animal", saving: false, editing: "" });
    await useWildcards.getState().edit("animal");
    expect(useWildcards.getState()).toMatchObject({ exists: null, editing: "animal", draft: { name: "animal", text: "cat\ndog" } });
  });

  it("does not take a failure to look the name up for a free name", async () => {
    useWildcards.setState({ editing: "", draft: { name: "animal", text: "fox" } });
    vi.mocked(art.wildcard).mockRejectedValue(new TypeError("Failed to fetch"));
    await useWildcards.getState().save();
    expect(art.putWildcard).not.toHaveBeenCalled();
    expect(useWildcards.getState().saveError).toMatchObject({ code: "failed" });
  });

  it("keeps every list for the field's suggestions while the search narrows the panel", async () => {
    vi.mocked(art.wildcards).mockImplementation(async (query) => (query?.text ? { wildcards: [{ name: "animal", count: 2 }], total: 1 } : { wildcards: [{ name: "animal", count: 2 }, { name: "color", count: 3 }], total: 2 }));
    useWildcards.setState({ text: "ani" });
    await useWildcards.getState().load();
    expect(useWildcards.getState().names.map((one) => one.name)).toEqual(["animal"]);
    expect(useWildcards.getState().known.map((one) => one.name)).toEqual(["animal", "color"]);
  });

  it("deletes the selected lists in bulk and puts them back with Undo", async () => {
    vi.mocked(art.wildcard).mockImplementation(async (name) => ({ name, values: name === "animal" ? ["cat", "2::dog"] : ["red"] }));
    vi.mocked(art.deleteWildcards).mockResolvedValue({ deleted: ["animal", "color"], missing: [] });
    vi.mocked(art.putWildcard).mockResolvedValue({ name: "x", count: 1, created: true });
    useWildcards.setState({ names: [{ name: "animal", count: 2 }, { name: "color", count: 1 }], selected: ["animal", "color"] });
    await useWildcards.getState().removeSelected();
    expect(art.deleteWildcards).toHaveBeenCalledWith(["animal", "color"]);
    expect(useWildcards.getState().removed?.items).toEqual([{ name: "animal", values: ["cat", "2::dog"] }, { name: "color", values: ["red"] }]);
    await useWildcards.getState().undoRemove();
    expect(art.putWildcard).toHaveBeenCalledWith("animal", ["cat", "2::dog"]);
    expect(art.putWildcard).toHaveBeenCalledWith("color", ["red"]);
    expect(useWildcards.getState().removed).toBeNull();
  });

  it("keeps Undo for the lists not yet put back when one put fails, and finishes on the next press", async () => {
    vi.mocked(art.wildcard).mockImplementation(async (name) => ({ name, values: [name] }));
    vi.mocked(art.deleteWildcards).mockResolvedValue({ deleted: ["a", "b", "c"], missing: [] });
    vi.mocked(art.putWildcard).mockResolvedValueOnce({ name: "a", count: 1, created: true }).mockRejectedValueOnce(new ArtError("disk_full", "No space.", {}));
    useWildcards.setState({ names: [{ name: "a", count: 1 }, { name: "b", count: 1 }, { name: "c", count: 1 }], selected: ["a", "b", "c"] });
    await useWildcards.getState().removeSelected();
    await useWildcards.getState().undoRemove();
    expect(useWildcards.getState().saveError?.code).toBe("disk_full");
    expect(useWildcards.getState().removed?.items.map((one) => one.name)).toEqual(["b", "c"]);
    vi.mocked(art.putWildcard).mockResolvedValue({ name: "x", count: 1, created: true });
    await useWildcards.getState().undoRemove();
    expect(useWildcards.getState().removed).toBeNull();
    expect(useWildcards.getState()).toMatchObject({ saveError: null, retry: null });
    expect(art.putWildcard).toHaveBeenCalledWith("c", ["c"]);
  });

  it("deletes nothing when the values cannot be read first", async () => {
    vi.mocked(art.wildcard).mockRejectedValue(new ArtError("wildcard_not_found", "No list animal.", {}));
    useWildcards.setState({ selected: ["animal"] });
    await useWildcards.getState().removeSelected();
    expect(art.deleteWildcards).not.toHaveBeenCalled();
    expect(useWildcards.getState().saveError?.code).toBe("wildcard_not_found");
  });

  it("imports a path with the conflict chosen and keeps the report or the refusal", async () => {
    vi.mocked(art.importWildcards).mockResolvedValueOnce({ created: ["a"], replaced: [], skipped: [], renamed: [], failed: [], ignored: [] });
    await useWildcards.getState().importFrom(" D:/lists ", "keep_both");
    expect(art.importWildcards).toHaveBeenCalledWith("D:/lists", "keep_both");
    expect(useWildcards.getState().report?.created).toEqual(["a"]);
    vi.mocked(art.importWildcards).mockRejectedValueOnce(new ArtError("import_not_found", "Nothing at D:/nope.", {}));
    await useWildcards.getState().importFrom("D:/nope", "skip");
    expect(useWildcards.getState()).toMatchObject({ report: null, importError: { code: "import_not_found" } });
  });
});

const models = [{ id: "m1", name: "M1", params: [], defaults: { steps: 20, width: 1024, height: 1024 }, size: { multiple: 16, min_side: 256, max_side: 2048, max_pixels: 4194304 } }] as unknown as ModelCard[];
const work = (recipe: Work["recipe"]) => ({ id: "w", prompt: "a red kite", width: 1024, height: 1024, operation: "create", recipe, origin: { seed: 5 } }) as unknown as Work;

describe("opening a work brings back the template", () => {
  it("gives the template when the work keeps one, the text that ran when it does not", () => {
    expect(typedOf({ prompt: "a red kite", template: "a {red|blue} kite" }, "ran")).toBe("a {red|blue} kite");
    expect(typedOf({ prompt: "a red kite" }, "ran")).toBe("a red kite");
    expect(typedOf({}, "ran")).toBe("ran");
  });
  it("puts the template into the field for the repeat commands", () => {
    const kept = work({ model: "m1", prompt: "a red kite", template: "a {red|blue} kite", styles: ["ink"], width: 1024, height: 1024 });
    expect(recalledOfWork(kept, "all", models)?.prompt).toBe("a {red|blue} kite");
    expect(recalledOfWork(kept, "prompt", models)?.prompt).toBe("a {red|blue} kite");
    expect(repeatedSettings(kept, models).patch.prompt).toBe("a {red|blue} kite");
    const plain = work({ model: "m1", prompt: "a red kite", width: 1024, height: 1024 });
    expect(recalledOfWork(plain, "prompt", models)?.prompt).toBe("a red kite");
  });
  it("puts the template into the field when a task rebuilt from works is recalled", () => {
    const [task] = fromWorks([{
      id: "w", created_at: "2026-11-17T00:00:00Z", width: 1024, height: 1024, prompt: "ink drawing of a red kite, sharp focus", operation: "create",
      model: "m1", seed: 5, parent: null, task: null, favorite: false, disliked: false,
    }] as unknown as WorkSummary[]);
    const given = recalled(task, { model: "m1", prompt: "ink drawing of a red kite, sharp focus", template: "a {red|blue} kite", styles: ["ink"] }, models);
    expect(given?.prompt).toBe("a {red|blue} kite");
    expect(recalled(task, null, models)?.prompt).toBe("ink drawing of a red kite, sharp focus");
  });
});
