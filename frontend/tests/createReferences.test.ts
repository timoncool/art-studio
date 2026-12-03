import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelCard, Recipe } from "../src/lib/art";
import { SECTIONS } from "../src/components/create/sections";
import { useCreate } from "../src/components/create/createStore";
import {
  aspectOfShape, cropToShape, dangling, dragged, mentionAt, moved, named, nearestAspect, offered, pasteIsPicture, problemList, referencesOf, reading, renderPlan, shapeOf,
  cutCount, withMention, worded, REDUCE_PIXELS, addVerdict, nudged, unworded, cropFrame, type Slot,
} from "../src/components/create/sections/references/logic";
import { art } from "../src/lib/art";
import { useSwitchNotice } from "../src/components/create/modelSwitch";
import { addFiles, addReference, copyTag, recallWork } from "../src/components/create/sections/references/actions";
import { cutTo, keepFirst, move, recallRefs, remove, clear, undoRemoval, UNDO_MS, switchOffAll, toggle, useReferences } from "../src/components/create/sections/references/store";

const slot = (id: string, change: Partial<Slot> = {}): Slot => ({
  id, source: { work: `w-${id}` }, width: 1000, height: 1000, enabled: true, meaning: "none", crop: null, pad: null, offer: false,
  sent: { state: "ready", ref: { work: `w-${id}` } }, ...change,
});

const model = (family: string, references: number): ModelCard => ({
  id: family, name: family, engine: "mock", engine_name: "Mock", family, place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: references > 0, references, lora: false, negative_prompt: false, preview: false, cancel: true, upscale: false },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 },
  params: [],
});

const section = SECTIONS.find((one) => one.id === "references");

beforeEach(() => {
  useReferences.setState({ slots: [], detail: "normal", notice: null });
  useCreate.setState({ prompt: "" });
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("gone", { status: 404 }))));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("references section", () => {
  it("is found in the sections folder", () => {
    expect(section).toBeDefined();
  });

  it("sends the slots that are on and ready, in order, and leaves the recipe alone without any", () => {
    const base: Recipe = { model: "m", prompt: "a cat" };
    expect(section?.contribute(base, model("m", 2))).toBe(base);
    useReferences.setState({ slots: [slot("a"), slot("b", { enabled: false }), slot("c", { sent: { state: "ready", ref: { input: "in-c" } } }), slot("d", { sent: { state: "pending" } })] });
    expect(section?.contribute(base, model("m", 4)).references).toEqual([{ work: "w-a" }, { input: "in-c" }]);
  });

  it("names pictures in the prompt by their place among those sent", () => {
    useReferences.setState({ slots: [slot("a"), slot("b", { enabled: false }), slot("c")] });
    const made = section?.contribute({ model: "m", prompt: "the jacket from @3, the face of @1" }, model("generic", 3));
    expect(made?.prompt).toBe("the jacket from image 2, the face of image 1");
  });

  it("words a picture the way the family of the model reads it", () => {
    useReferences.setState({ slots: [slot("a"), slot("b", { meaning: "object" })] });
    const words = (family: string) => section?.contribute({ model: "m", prompt: "@1 and @2" }, model(family, 4)).prompt;
    expect(words("qwen-image-21")).toBe("<image1> and the object from <image2>");
    expect(words("fibo2-dev")).toBe("<image_1> and the object from <image_2>");
    expect(words("minimax-h3-image")).toBe("<Picture 1> and the object from <Picture 2>");
    expect(words("flux3-klein")).toBe("image 1 and the object from image 2");
  });

  it("does not take a size like @2x for a token", () => {
    expect(named("@2x and @2")).toEqual([2]);
  });

  it("tells the changes through the form's revision and summarises the count", () => {
    expect(section?.summary(undefined)).toBeNull();
    expect(section?.changed()).toBe(false);
    useReferences.setState({ slots: [slot("a"), slot("b", { enabled: false })] });
    expect(section?.summary(undefined)).toEqual({ key: "create.refs.summary", values: { count: 1 } });
    expect(section?.changed()).toBe(true);
  });

  it("reports each problem with its fix", () => {
    useReferences.setState({ slots: [slot("a"), slot("b")] });
    const none = section?.problems(model("m", 0)) ?? [];
    expect(none.map((one) => one.id)).toEqual(["references.none"]);
    none[0].fix?.run();
    expect(useReferences.getState().slots.every((one) => !one.enabled)).toBe(true);
    expect(section?.problems(model("m", 0))).toEqual([]);
  });

  it("recalls the references of a past recipe, and none for a recipe without", () => {
    recallRefs([{ work: "x" }, { input: "y" }]);
    expect(useReferences.getState().slots.map((one) => one.sent.state)).toEqual(["pending", "pending"]);
    section?.recall({ model: "m" });
    expect(useReferences.getState().slots).toEqual([]);
  });
});

describe("a recalled picture that is gone", () => {
  it("turns into a failed slot with the reason instead of being sent unseen", async () => {
    recallRefs([{ work: "deleted" }]);
    await vi.waitFor(() => expect(useReferences.getState().slots[0].sent.state).toBe("failed"));
    const sent = useReferences.getState().slots[0].sent;
    expect(sent.state === "failed" && sent.code).toBe("picture_gone");
  });
});

describe("limits and problems", () => {
  const three = [slot("a"), slot("b"), slot("c")];
  it("has no problem within the limit", () => {
    expect(problemList(three, 3, "")).toEqual([]);
    expect(problemList([], 0, "")).toEqual([]);
  });
  it("blocks more references than the model takes, with a fix that keeps the first", () => {
    const notes = problemList(three, 2, "");
    expect(notes).toHaveLength(1);
    expect(notes[0].values).toEqual({ on: 3, limit: 2 });
    useReferences.setState({ slots: three });
    keepFirst(2);
    expect(useReferences.getState().slots.map((one) => one.enabled)).toEqual([true, true, false]);
  });
  it("blocks a model that takes none", () => {
    expect(problemList(three, 0, "").map((note) => note.id)).toEqual(["references.none"]);
    useReferences.setState({ slots: three });
    switchOffAll();
    expect(problemList(useReferences.getState().slots, 0, "")).toEqual([]);
  });
  it("blocks a reference that failed or is not ready, and a token that points at nothing", () => {
    const notes = problemList([slot("a", { sent: { state: "failed", code: "x" } }), slot("b", { sent: { state: "pending" } }), slot("c", { enabled: false })], 4, "see @3 and @9");
    expect(notes.map((note) => note.id)).toEqual(["references.failed.a", "references.pending.b", "references.token.3", "references.token.9"]);
    expect(notes[0].fix?.kind).toBe("retry");
  });
  it("switches off what a new model cannot take, counting only enabled slots, and deletes nothing", () => {
    useReferences.setState({ slots: [slot("a"), slot("b", { enabled: false }), slot("c"), slot("d")] });
    cutTo(2);
    const now = useReferences.getState();
    expect(now.slots.map((one) => [one.id, one.enabled])).toEqual([["a", true], ["b", false], ["c", true], ["d", false]]);
    expect(now.notice).toEqual({ key: "create.refs.cut", values: { limit: 2, removed: 1 } });
    cutTo(2);
    expect(cutCount(three, 0)).toBe(0);
  });
});

describe("order and on/off", () => {
  it("moves a slot by one place and stops at the ends", () => {
    expect(moved([1, 2, 3], 1, -1)).toEqual([2, 1, 3]);
    const same = [1, 2, 3];
    expect(moved(same, 0, -1)).toBe(same);
    expect(moved(same, 2, 1)).toBe(same);
    useReferences.setState({ slots: [slot("a"), slot("b")] });
    move("b", -1);
    expect(useReferences.getState().slots.map((one) => one.id)).toEqual(["b", "a"]);
    toggle("b");
    expect(referencesOf(useReferences.getState().slots)).toEqual([{ work: "w-a" }]);
  });
});

describe("@ in the prompt", () => {
  it("finds the mention under the caret only at the end of an @ word", () => {
    expect(mentionAt("a girl in @", 11)).toEqual({ from: 10, to: 11, query: "" });
    expect(mentionAt("a girl in @2", 12)).toEqual({ from: 10, to: 12, query: "2" });
    expect(mentionAt("mail me@x", 9)).toBeNull();
    expect(mentionAt("a girl", 6)).toBeNull();
  });
  it("offers the slots whose number starts with what was typed", () => {
    const slots = Array.from({ length: 12 }, (_, at) => slot(String(at)));
    expect(offered(slots, "")).toHaveLength(12);
    expect(offered(slots, "1")).toEqual([1, 10, 11, 12]);
    expect(offered(slots, "3")).toEqual([3]);
  });
  it("inserts the tag and puts the caret after it", () => {
    const mention = mentionAt("jacket from @", 13);
    expect(mention).not.toBeNull();
    if (mention) expect(withMention("jacket from @", mention, 2)).toEqual({ text: "jacket from @2 ", caret: 15 });
  });
  it("words a token by its place among the pictures sent and keeps a token that points at nothing", () => {
    const slots = [slot("a", { meaning: "composition" }), slot("b", { meaning: "object" })];
    expect(worded("@1 and @2 and @5", slots)).toBe("the composition of image 1 and the object from image 2 and @5");
    expect(reading(2, "none")).toBe("image 2");
    expect(reading(1, "object")).toBe("the object from image 1");
    expect(dangling("@1 @2 @3", [slot("a"), slot("b", { enabled: false })])).toEqual([2, 3]);
  });
});

describe("smart send and paste", () => {
  const sizeOf = (aspect: string) => {
    const [across, down] = aspect.split(":").map(Number);
    return across >= down ? { width: 1024, height: Math.round((1024 * down) / across / 16) * 16 } : { width: Math.round((1024 * across) / down / 16) * 16, height: 1024 };
  };
  it("matches a picture of any resolution to the aspect of the model with its shape", () => {
    expect(aspectOfShape(2048 / 2048, sizeOf)).toBe("1:1");
    expect(aspectOfShape(2752 / 1536, sizeOf)).toBe("16:9");
    expect(aspectOfShape(1536 / 2752, sizeOf)).toBe("9:16");
  });
  it("has no aspect for a shape no preset has", () => {
    expect(aspectOfShape(2.7, sizeOf)).toBeNull();
  });
  it("leaves the text of a clipboard that carries text and a picture to the field", () => {
    expect(pasteIsPicture(true, true, 1)).toBe(false);
    expect(pasteIsPicture(true, false, 1)).toBe(true);
    expect(pasteIsPicture(false, true, 1)).toBe(true);
    expect(pasteIsPicture(true, false, 0)).toBe(false);
  });
});

describe("sending a work and copying a tag", () => {
  const found = (width: number, height: number) => vi.spyOn(art, "work").mockResolvedValue({ width, height } as Awaited<ReturnType<typeof art.work>>);
  const prepared = (id: string) => vi.spyOn(art, "addInput").mockResolvedValue({ id, width: 1, height: 1 });

  it("keeps the form and the offer when only the aspect of another preset matches", async () => {
    useCreate.setState({ models: [model("flux3-klein", 2)], modelId: "flux3-klein", aspect: "16:9", budget: null, exactSize: null });
    found(2048, 2048);
    await addReference("w1");
    expect(useCreate.getState()).toMatchObject({ aspect: "16:9", budget: null, exactSize: null });
    expect(useReferences.getState().slots[0].offer).toBe(true);
  });

  it("keeps the form and the offer when no preset has the shape", async () => {
    useCreate.setState({ models: [model("flux3-klein", 2)], modelId: "flux3-klein", aspect: "16:9" });
    found(2700, 1000);
    prepared("x");
    await addReference("w2");
    expect(useCreate.getState().aspect).toBe("16:9");
    expect(useReferences.getState().slots[0].offer).toBe(true);
  });

  it("copies the tag and says so, or says why it was not copied", async () => {
    const write = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText: write } });
    await copyTag(2);
    expect(write).toHaveBeenCalledWith("@2");
    expect(useReferences.getState().notice).toEqual({ key: "create.refs.copied", values: { tag: "@2" } });
    await copyTag(2);
    expect(useReferences.getState().notice).toEqual({ key: "create.refs.notCopied", values: { tag: "@2", code: "clipboard_denied" } });
  });
});

describe("crop, margins and size", () => {
  it("keeps a drag inside the picture and no smaller than the least crop", () => {
    expect(dragged({ x: 0.5, y: 0.5 }, { x: 0.2, y: 0.9 })).toEqual({ x: 0.2, y: 0.5, w: 0.3, h: 0.4 });
    const tiny = dragged({ x: 0.99, y: 0.99 }, { x: 1.4, y: 1.4 });
    expect(tiny.x + tiny.w).toBeLessThanOrEqual(1);
    expect(tiny.w).toBeGreaterThan(0);
  });
  it("crops to the centre part of a shape", () => {
    expect(cropToShape(2000, 1000, 1)).toEqual({ x: 0.25, y: 0, w: 0.5, h: 1 });
    expect(cropToShape(1000, 2000, 1)).toEqual({ x: 0, y: 0.25, w: 1, h: 0.5 });
    expect(cropToShape(1000, 1000, 1)).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });
  it("gives the aspect of the form nearest to the shape of the reference as it will be sent", () => {
    expect(nearestAspect(1)).toBe("1:1");
    expect(nearestAspect(1.7)).toBe("16:9");
    expect(nearestAspect(0.55)).toBe("9:16");
    expect(nearestAspect(shapeOf({ width: 3000, height: 2000, crop: null, pad: null }))).toBe("3:2");
    expect(nearestAspect(shapeOf({ width: 3000, height: 2000, crop: { x: 0, y: 0, w: 0.5, h: 1 }, pad: null }))).toBe("3:4");
    expect(nearestAspect(shapeOf({ width: 3000, height: 2000, crop: null, pad: 1 }))).toBe("1:1");
  });
  it("sends a small work as it is and draws again what is cropped, set on margins or too large", () => {
    expect(renderPlan({ width: 1000, height: 1000, crop: null, pad: null }, "normal")).toEqual({ kind: "asis" });
    const big = renderPlan({ width: 4000, height: 3000, crop: null, pad: null }, "normal");
    expect(big.kind).toBe("render");
    if (big.kind === "render") expect(big.out.width * big.out.height).toBeLessThanOrEqual(REDUCE_PIXELS);
    expect(renderPlan({ width: 4000, height: 3000, crop: null, pad: null }, "full")).toEqual({ kind: "asis" });
    const cropped = renderPlan({ width: 1000, height: 1000, crop: { x: 0.25, y: 0, w: 0.5, h: 1 }, pad: null }, "normal");
    expect(cropped).toEqual({ kind: "render", from: { x: 250, y: 0, width: 500, height: 1000 }, canvas: { width: 500, height: 1000 }, out: { width: 500, height: 1000 } });
    const margins = renderPlan({ width: 1000, height: 500, crop: null, pad: 1 }, "normal");
    expect(margins).toEqual({ kind: "render", from: { x: 0, y: 0, width: 1000, height: 500 }, canvas: { width: 1000, height: 1000 }, out: { width: 1000, height: 1000 } });
  });
});

describe("taking a removal back", () => {
  afterEach(() => vi.useRealTimers());
  it("puts a removed slot back at its place, and all after a clear", () => {
    useReferences.setState({ slots: [slot("a"), slot("b"), slot("c")] });
    remove("b");
    expect(useReferences.getState().slots.map((one) => one.id)).toEqual(["a", "c"]);
    undoRemoval();
    expect(useReferences.getState().slots.map((one) => one.id)).toEqual(["a", "b", "c"]);
    clear();
    expect(useReferences.getState().slots).toEqual([]);
    undoRemoval();
    expect(useReferences.getState().slots.map((one) => one.id)).toEqual(["a", "b", "c"]);
  });

  it("offers the undo for at least six seconds, then lets it go", () => {
    vi.useFakeTimers();
    useReferences.setState({ slots: [slot("a")] });
    remove("a");
    expect(UNDO_MS).toBeGreaterThanOrEqual(6000);
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(useReferences.getState().undo).not.toBeNull();
    vi.advanceTimersByTime(2);
    expect(useReferences.getState().undo).toBeNull();
  });
});

describe("the @N the person typed follows the pictures", () => {
  const ids = () => useReferences.getState().slots.map((one) => one.id);
  const prompt = () => useCreate.getState().prompt;

  it("renumbers the tokens when a card moves", () => {
    useReferences.setState({ slots: [slot("a"), slot("b"), slot("c")] });
    useCreate.setState({ prompt: "jacket from @1 on the person in @2, sky of @3" });
    move("a", 1);
    expect(ids()).toEqual(["b", "a", "c"]);
    expect(prompt()).toBe("jacket from @2 on the person in @1, sky of @3");
    move("a", -1);
    expect(prompt()).toBe("jacket from @1 on the person in @2, sky of @3");
  });

  it("keeps the others on their pictures when one is removed, and names the removed one @0", () => {
    useReferences.setState({ slots: [slot("a"), slot("b"), slot("c")] });
    useCreate.setState({ prompt: "@1 and @2 and @3" });
    remove("a");
    expect(prompt()).toBe("@0 and @1 and @2");
    expect(problemList(useReferences.getState().slots, 4, prompt()).map((note) => note.id)).toEqual(["references.token.0"]);
  });

  it("gives the prompt back with an undo, and renumbers around a prompt that was edited meanwhile", () => {
    useReferences.setState({ slots: [slot("a"), slot("b"), slot("c")] });
    useCreate.setState({ prompt: "@1 and @2 and @3" });
    remove("a");
    undoRemoval();
    expect(ids()).toEqual(["a", "b", "c"]);
    expect(prompt()).toBe("@1 and @2 and @3");
    remove("a");
    useCreate.setState({ prompt: `${prompt()} also @1` });
    undoRemoval();
    expect(prompt()).toBe("@0 and @2 and @3 also @2");
  });

  it("turns the words of a family back into @N with their meanings", () => {
    const sent = worded("@1 and @2", [slot("a", { meaning: "composition" }), slot("b")], "qwen-image-21");
    expect(sent).toBe("the composition of <image1> and <image2>");
    expect(unworded(sent, 2, "qwen-image-21")).toEqual({ prompt: "@1 and @2", meanings: ["composition", "none"] });
    expect(unworded("image 1 and image 10", 2, undefined).prompt).toBe("@1 and image 10");
  });

  it("puts @N and the meanings back on a recall", () => {
    useCreate.setState({ models: [model("qwen-image-21", 3)], prompt: "the object from <image2> next to <image1>" });
    section?.recall({ model: "qwen-image-21", prompt: "x", references: [{ work: "a" }, { work: "b" }] });
    expect(prompt()).toBe("@2 next to @1");
    expect(useReferences.getState().slots.map((one) => one.meaning)).toEqual(["none", "object"]);
  });
});

describe("nudging the crop frame by keys", () => {
  it("moves the frame inside the picture and resizes it with Shift", () => {
    const frame = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };
    expect(nudged(frame, "ArrowRight", false)?.x).toBeCloseTo(0.12, 10);
    expect(nudged(frame, "ArrowRight", false)).toMatchObject({ y: 0.1, w: 0.5, h: 0.5 });
    expect(nudged({ x: 0.5, y: 0, w: 0.5, h: 0.5 }, "ArrowRight", false)).toBeNull();
    expect(nudged(frame, "ArrowLeft", true)?.w).toBeCloseTo(0.48, 10);
    expect(nudged({ x: 0, y: 0, w: 1, h: 1 }, "ArrowDown", true)).toBeNull();
    expect(nudged({ x: 0, y: 0, w: 1, h: 1 }, "ArrowRight", false)).toBeNull();
    expect(nudged({ x: 0, y: 0, w: 1, h: 1 }, "ArrowLeft", true)?.w).toBeCloseTo(0.98, 10);
    expect(nudged(frame, "a", false)).toBeNull();
  });

  it("places the picture in a square frame so the cropped part fills it", () => {
    expect(cropFrame({ x: 0, y: 0, w: 0.5, h: 1 }, 2000, 1000)).toEqual({ width: "200%", height: "100%", left: "0%", top: "0%" });
    expect(cropFrame({ x: 0.5, y: 0, w: 0.5, h: 1 }, 2000, 1000)).toEqual({ width: "200%", height: "100%", left: "-100%", top: "0%" });
    expect(cropFrame({ x: 0, y: 0, w: 1, h: 1 }, 2000, 1000)?.width).toBe("200%");
    expect(cropFrame({ x: 0, y: 0, w: 0.5, h: 0.5 }, 0, 0)).toBeNull();
  });
});

describe("adding is limited to what the model takes", () => {
  it("says why nothing can be added, and when a place is free", () => {
    expect(addVerdict(undefined, [])?.key).toBe("create.refs.limit.nomodel");
    expect(addVerdict(model("m", 0), [])?.key).toBe("create.refs.limit.none");
    expect(addVerdict(model("m", 2), [slot("a"), slot("b")])).toEqual({ key: "create.refs.limit.full", values: { limit: 2 } });
    expect(addVerdict(model("m", 2), [slot("a"), slot("b", { enabled: false })])).toBeNull();
  });

  it("refuses a file and a work with the reason and uploads nothing", async () => {
    const upload = vi.spyOn(art, "addInput");
    const get = vi.spyOn(art, "work");
    useCreate.setState({ models: [model("none", 0)], modelId: "none" });
    await addFiles([new Blob(["x"], { type: "image/png" })]);
    expect(useReferences.getState().notice).toEqual({ key: "create.refs.limit.none" });
    await addReference("w9");
    expect(upload).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(useReferences.getState().slots).toEqual([]);
  });

  it("lets exactly one of two adds started together in when one place is left", async () => {
    const get = vi.spyOn(art, "work").mockImplementation(async (id: string) => ({ id, width: 1000, height: 1000 }) as never);
    const upload = vi.spyOn(art, "addInput");
    useCreate.setState({ models: [model("two", 2)], modelId: "two" });
    useReferences.setState({ slots: [slot("a")] });
    await Promise.all([addReference("w1"), addReference("w2"), addFiles([new Blob(["x"], { type: "image/png" })])]);
    expect(useReferences.getState().slots.map(({ source, enabled }) => ({ source, enabled }))).toEqual([
      { source: { work: "w-a" }, enabled: true },
      { source: { work: "w1" }, enabled: true },
    ]);
    expect(useReferences.getState().notice).toEqual({ key: "create.refs.limit.full", values: { limit: 2 } });
    expect(get).toHaveBeenCalledExactlyOnceWith("w1");
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("what the person is told when a reference fails", () => {
  it("picks a text by the code and passes the code", () => {
    const note = (code: string) => problemList([slot("a", { sent: { state: "failed", code } })], 4, "")[0];
    expect(note("picture_gone").key).toBe("create.refs.problem.gone");
    expect(note("canvas_unavailable").key).toBe("create.refs.problem.canvas");
    expect(note("canvas_not_encoded").key).toBe("create.refs.problem.encoded");
    expect(note("input_too_large")).toMatchObject({ key: "create.refs.problem.failed", values: { n: 1, code: "input_too_large" } });
  });

  it("draws a reference that is on its way quietly", () => {
    expect(problemList([slot("a", { sent: { state: "pending" } })], 4, "")[0].quiet).toBe(true);
  });
});

describe("a work dropped on the prompt field", () => {
  it("brings back the task that made it, through the form's own recall", async () => {
    const recipe: Recipe = { model: "qwen-image-21", prompt: "the object from <image2> next to <image1>", references: [{ work: "a" }, { work: "b" }], count: 3, steps: 30, width: 1024, height: 1024 };
    vi.spyOn(art, "work").mockResolvedValue({ recipe } as never);
    const unit = { index: 0, work: "w-7", status: "done", size: { width: 1024, height: 1024 } };
    const other = { id: "t0", prompt: "other", model: "qwen-image-21", operation: "create", units: [{ ...unit, work: "w-0" }] };
    useCreate.setState({
      models: [model("qwen-image-21", 3)], modelId: "qwen-image-21", activeTask: "t0", count: 1, steps: "", prompt: "",
      tasks: [other, { id: "t1", prompt: recipe.prompt, model: "qwen-image-21", operation: "create", units: [unit] }] as never,
    });
    useReferences.setState({ slots: [slot("stale")] });
    await recallWork("w-7");
    await vi.waitFor(() => expect(useCreate.getState().count).toBe(3));
    expect(useCreate.getState().activeTask).toBe("t1");
    expect(useCreate.getState().steps).toBe("30");
    expect(useCreate.getState().prompt).toBe("@2 next to @1");
    const slots = useReferences.getState().slots;
    expect(slots.map((one) => one.source)).toEqual([{ work: "a" }, { work: "b" }]);
    expect(slots.map((one) => one.meaning)).toEqual(["none", "object"]);
  });

  it("reads a work whose task is not in the list and brings back its recipe", async () => {
    const recipe: Recipe = { model: "qwen-image-21", prompt: "the object from <image2> next to <image1>", references: [{ work: "a" }, { work: "b" }], count: 2 };
    vi.spyOn(art, "work").mockResolvedValue({
      id: "w-5", created_at: "2026-01-01T00:00:00Z", width: 1024, height: 1024, prompt: recipe.prompt, recipe, favorite: false, disliked: false, task: null, parent: null,
      origin: { model: "qwen-image-21", seed: 1 },
    } as never);
    useCreate.setState({ models: [model("qwen-image-21", 3)], modelId: "qwen-image-21", tasks: [], prompt: "" });
    useReferences.setState({ slots: [slot("stale")] });
    await recallWork("w-5");
    expect(useCreate.getState().prompt).toBe("@2 next to @1");
    expect(useReferences.getState().slots.map((one) => one.source)).toEqual([{ work: "a" }, { work: "b" }]);
  });

  it("moves to the model of a work read by its id quietly: no notice for values the recipe sets right after", async () => {
    const recipe: Recipe = { model: "qwen-image-21", prompt: "a lake", count: 2 };
    vi.spyOn(art, "work").mockResolvedValue({
      id: "w-4", created_at: "2026-01-01T00:00:00Z", width: 1024, height: 1024, prompt: recipe.prompt, recipe, favorite: false, disliked: false, task: null, parent: null,
      origin: { model: "qwen-image-21", seed: 1 },
    } as never);
    useSwitchNotice.setState({ notice: null });
    useCreate.setState({ models: [model("plain", 0), model("qwen-image-21", 3)], modelId: "plain", tasks: [], prompt: "", steps: "30" });
    await recallWork("w-4");
    expect(useCreate.getState().modelId).toBe("qwen-image-21");
    expect(useSwitchNotice.getState().notice).toBeNull();
  });

  it("says so when the task of the work is not one made from words", async () => {
    useCreate.setState({ tasks: [{ id: "t2", prompt: "p", model: "m", operation: "upscale", units: [{ work: "w-9" }] }] as never, activeTask: null });
    await recallWork("w-9");
    expect(useReferences.getState().notice).toEqual({ key: "create.refs.recallNone" });
    expect(useCreate.getState().activeTask).toBeNull();
  });
});
