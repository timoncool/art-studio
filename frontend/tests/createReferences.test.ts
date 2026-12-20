import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelCard, Recipe, Work } from "../src/lib/art";
import { SECTIONS } from "../src/components/create/sections";
import { useCreate } from "../src/components/create/createStore";
import {
  aspectOfShape, cropToShape, dangling, dragged, mentionAt, moved, named, nearestAspect, offered, pasteIsPicture, problemList, referencesOf, reading, renderPlan, shapeOf,
  cutCount, withMention, worded, REDUCE_PIXELS, addVerdict, nudged, unworded, cropFrame, type Slot,
} from "../src/components/create/sections/references/logic";
import { art } from "../src/lib/art";
import { useSwitchNotice } from "../src/components/create/modelSwitch";
import { addFiles, addReference, copyTag, insertTag, recallWork, WORK_TYPE } from "../src/components/create/sections/references/actions";
import ReferencesBody from "../src/components/create/sections/references/Body";
import ReferencesHost from "../src/components/create/sections/references/Host";
import { cutTo, keepFirst, move, recallRefs, remove, clear, undoRemoval, UNDO_MS, switchOffAll, toggle, urlOf, useReferences } from "../src/components/create/sections/references/store";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";
import en from "../src/locales/en.json";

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

  it("sends native Omni reference tags in enabled order and recalls both new and legacy prompts", () => {
    const family = "qwen-image-21-uncensored";
    useReferences.setState({ slots: [slot("a"), slot("b", { enabled: false }), slot("c", { meaning: "object" })] });
    const sent = section?.contribute({ model: "m", prompt: "@1 and @3" }, model(family, 4));
    expect(sent?.prompt).toBe("<image1> and the object from <image2>");
    const expected = { prompt: "@1 and @2", meanings: ["none", "object"] };
    expect(unworded(sent!.prompt!, 2, family)).toEqual(expected);
    expect(unworded("image 1 and the object from image 2", 2, family)).toEqual(expected);
    expect(unworded("print image 1 on <image2>", 2, family).prompt).toBe("print image 1 on @2");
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

describe("a work dropped on a reference slot", () => {
  const card = model("flux3-klein", 2);
  const sizeChoice = { aspect: "1:1", budget: 0.5, exactSize: { width: 768, height: 768 } };
  const makeWork = (id: string): Work => ({
    id, created_at: 0, file: `${id}.png`, width: 1024, height: 1024, recipe: { model: card.id, prompt: "" },
    prompt: "", operation: "create", favorite: false, disliked: false,
    origin: { engine: "mock", engine_version: "1", model: card.id, family: card.family, place: "local", seed: 1, settings: {} },
    timings: { load_ms: 0, steps_ms: 0, decode_ms: 0 },
  });
  const mockWork = () => vi.spyOn(art, "work").mockImplementation(async (id) => makeWork(id));
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
  }

  let previousForm: ReturnType<typeof useCreate.getState>;
  let previousProject: string | null;
  let mount: HTMLDivElement;
  let root: ReturnType<typeof createRoot> | undefined;
  let first: Slot;
  let second: Slot;
  let work: ReturnType<typeof mockWork>;

  beforeEach(() => {
    previousForm = useCreate.getState();
    previousProject = currentProjectId();
    useCreate.setState(useCreate.getInitialState(), true);
    useCreate.setState({ models: [card], modelId: card.id, prompt: "@1 next to @2", ...sizeChoice });
    first = slot("first");
    second = slot("second", { meaning: "object" });
    useReferences.setState({ slots: [first, second], undo: null });
    work = mockWork();
    vi.mocked(fetch).mockImplementation(async () => new Response("image"));
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 1024, height: 1024, close: vi.fn() }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => callback(new Blob(["crop"])));
    vi.spyOn(art, "addInput").mockResolvedValue({ id: "cropped", width: 980, height: 1000 });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mount = document.body.appendChild(document.createElement("div"));
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = undefined;
    mount.remove();
    useCreate.setState(previousForm, true);
    useReferences.setState({ undo: null });
    setCurrentProjectId(previousProject);
    vi.useRealTimers();
  });

  async function renderReferences(activeModel = card) {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } } });
    const outerDrop = vi.fn();
    const view = createRoot(mount);
    root = view;
    function Harness() {
      const [field, setField] = useState<HTMLTextAreaElement | null>(null);
      return createElement("div", { onDrop: outerDrop },
        createElement(ReferencesBody, { model: activeModel }),
        createElement("div", { className: "cr-composer" },
          createElement("textarea", { ref: setField }),
          createElement(ReferencesHost, { field, model: activeModel }),
        ),
      );
    }
    act(() => view.render(createElement(I18nextProvider, { i18n }, createElement(Harness))));
    return outerDrop;
  }

  it("offers Krea reference files individually, never on launch, cancel, or when references are off", async () => {
    const family = "krea2-turbo";
    const offers = ["projector", "style"].map(id => ({ family, only: [id] as [string], bytes: 512, name: "Part " + id }));
    const active: ModelCard = { ...model(family, 2), model_parts: { quant: "Q8_0", missing: [], reference_downloads: offers } };
    const installs: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/families")) return Response.json({
        families: [{ id: family, name: "Krea", licence: { url: null, name: null }, access: "open", original_access: null,
          optional_files: offers.map(item => ({ ...item, id: item.only[0], required: false, presence: "missing" })) }],
        free_bytes: 2048,
      });
      if (String(url).endsWith("/families/install")) {
        installs.push(JSON.parse(String(init?.body)));
        return Response.json({ installed: true });
      }
      return Response.json({ active: null, components: [] });
    });
    const missing = () => section?.problems(active).some(problem => problem.id === "references.components" && problem.blocks);
    expect(missing()).toBe(true);
    expect(section?.problems(model(family, 2)).some(problem => problem.id === "references.components")).toBe(false);
    useReferences.setState({ slots: [slot("off", { enabled: false })] });
    expect(missing()).toBe(false);
    await renderReferences(active);
    const buttons = [...mount.querySelectorAll<HTMLButtonElement>(".cr-refs button")].filter(item => item.textContent?.includes("Part "));
    expect(buttons).toHaveLength(2);
    await act(async () => buttons[1].click());
    const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(dialog().textContent).toContain("Part style");
    expect(dialog().textContent).not.toContain("Part projector");
    await act(async () => dialog().querySelectorAll("button")[0].click());
    expect(installs).toEqual([]);
    await act(async () => buttons[0].click());
    await act(async () => dialog().querySelectorAll("button")[1].click());
    expect(installs).toEqual([{ family, only: ["projector"] }]);
  });

  it("inserts the tag inside the scene, never after the JSON or in an unfinished document", () => {
    const layout = { background: "sky @1", elements: [] };
    const caption = { compositional_deconstruction: layout, custom: "preserve" };
    useCreate.setState({ prompt: JSON.stringify(caption) });
    insertTag(2);
    expect(JSON.parse(useCreate.getState().prompt)).toEqual({ ...caption, high_level_description: "@2" });
    const broken = '{"high_level_description":';
    useCreate.setState({ prompt: broken });
    insertTag(1);
    expect(useCreate.getState().prompt).toBe(broken);
    expect(useReferences.getState().notice?.key).toBe("assistant.checkScene");
  });

  it("treats the structured scene as a prompt field on paste, but respects text and handled events", async () => {
    useReferences.setState({ slots: [] });
    await renderReferences();
    const input = document.createElement("textarea");
    input.className = "pf-struct-scene";
    mount.querySelector(".cr-composer")!.append(input);
    const upload = vi.spyOn(art, "addInput").mockRejectedValue(new Error("fixture"));
    const picture = new File(["image"], "photo.jpg", { type: "image/jpeg" });
    function paste(text: string, consumed = false) {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { files: [picture], getData: () => text } });
      if (consumed) event.preventDefault();
      input.dispatchEvent(event);
      return event.defaultPrevented;
    }
    await act(async () => {
      expect(paste("caption")).toBe(false);
      paste("", true);
    });
    expect(upload).not.toHaveBeenCalled();
    await act(async () => { expect(paste("")).toBe(true); });
    expect(upload).toHaveBeenCalledExactlyOnceWith(picture);
  });

  it("does not allocate an invalid sketch canvas while the pixel fields need correction", async () => {
    useReferences.setState({ slots: [] });
    useCreate.setState({ exactSize: { width: 99999, height: 99999 } });
    await renderReferences();
    const draw = Array.from(mount.querySelectorAll("button")).find(button => button.textContent === en.create.drawReference)!;
    expect(draw.disabled).toBe(true);
    act(() => draw.click());
    expect(mount.querySelector(".cr-refs canvas")).toBeNull();
    act(() => useCreate.setState(sizeChoice));
    expect(draw.disabled).toBe(false);
  });

  it("removes from the prompt strip and restores the original numbering on undo", async () => {
    await renderReferences();
    act(() => mount.querySelector<HTMLButtonElement>(".cr-ref-strip .cr-ref-chip")!.click());
    expect(useReferences.getState().slots.map(slot => slot.id)).toEqual([second.id]);
    expect(mount.querySelector(".cr-ref-strip b")?.textContent).toBe("@1");
    expect(useCreate.getState().prompt).not.toContain("@2");
    expect(useCreate.getState().prompt).toContain("@1");
    act(() => undoButton()!.click());
    expect(useReferences.getState().slots.map(slot => slot.id)).toEqual([first.id, second.id]);
    expect(useCreate.getState().prompt).toBe("@1 next to @2");
  });

  function drop(surface: "card" | "chip", id: string) {
    const selector = surface === "card" ? ".cr-ref-list li:nth-child(2) img" : ".cr-ref-strip li:nth-child(2) img";
    const target = mount.querySelector(selector)!;
    expect(target.closest("[data-reference-slot]")?.getAttribute("data-reference-slot")).toBe(second.id);
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: {
      types: [WORK_TYPE], items: [], files: [], getData: (type: string) => type === WORK_TYPE ? id : "",
    } });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }

  const currentSlot = () => useReferences.getState().slots[1];
  const notice = () => mount.querySelector(".cr-ref-notice");
  const undoButton = () => mount.querySelector<HTMLButtonElement>(".cr-ref-notice button.cr-link");
  const ready = (id: string) => expect(currentSlot().sent).toEqual({ state: "ready", ref: { work: id } });
  const key = (name: string, shiftKey = false) => new KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true });

  it.each(["card", "chip"] as const)("replaces the second %s in order without recalling the form", async (surface) => {
    const outerDrop = await renderReferences();
    const chip = mount.querySelector<HTMLButtonElement>(".cr-ref-strip li:nth-child(2) button")!;
    act(() => chip.focus());
    const firstLoad = deferred<Work>();
    work.mockReturnValueOnce(firstLoad.promise);
    await act(async () => {
      drop(surface, "old-drop");
      try {
        await vi.waitFor(() => expect(work).toHaveBeenCalledExactlyOnceWith("old-drop"));
        expect(currentSlot()).toBe(second);
        drop(surface, "new-drop");
        await Promise.resolve();
        expect(work).toHaveBeenCalledExactlyOnceWith("old-drop");
      } finally {
        firstLoad.resolve(makeWork("old-drop"));
      }
      await vi.waitFor(() => ready("new-drop"));
    });
    expect(outerDrop).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(chip);
    expect(chip.querySelector("img")?.getAttribute("src")).toBe(urlOf({ work: "new-drop" }));
    expect(useReferences.getState().slots[0]).toBe(first);
    expect(currentSlot()).toMatchObject({ id: second.id, source: { work: "new-drop" }, meaning: "object", enabled: true, crop: null });
    expect(useCreate.getState()).toMatchObject({ prompt: "@1 next to @2", ...sizeChoice });
  });

  it.each(["timer", "blur", "close", "failed-read", "failed-render"] as const)("protects the keyboard draft across replacement: %s", async (exercise) => {
    const outerDrop = await renderReferences();
    vi.useFakeTimers();
    const secondCard = mount.querySelector(".cr-ref-list li:nth-child(2)")!;
    const toggleCrop = secondCard.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    act(() => toggleCrop.click());
    const frame = secondCard.querySelector<HTMLElement>(".cr-ref-frame")!;
    act(() => {
      frame.focus();
      frame.dispatchEvent(key("ArrowLeft", true));
    });
    expect(frame.querySelector<HTMLElement>(".cr-ref-box")?.style.width).toBe("98%");
    expect(currentSlot().crop).toBeNull();
    if (exercise === "failed-read") vi.mocked(fetch).mockResolvedValueOnce(new Response("gone", { status: 404 }));
    if (exercise === "failed-render") {
      vi.mocked(createImageBitmap).mockResolvedValueOnce({ width: 4000, height: 3000, close: vi.fn() } as unknown as ImageBitmap);
      vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementationOnce((callback) => callback(null));
    }
    const failure = exercise === "failed-read" ? "picture_gone" : exercise === "failed-render" ? "canvas_not_encoded" : null;
    await act(async () => {
      drop(exercise === "failed-render" ? "chip" : "card", "replacement");
      if (failure) await vi.waitFor(() => expect(useReferences.getState().notice?.values?.code).toBe(failure));
      else await vi.waitFor(() => ready("replacement"));
    });
    expect(outerDrop).not.toHaveBeenCalled();
    expect(secondCard.querySelector(".cr-ref-frame")).toBe(frame);
    expect(document.activeElement).toBe(frame);
    expect(frame.querySelector<HTMLElement>(".cr-ref-box")?.style.width).toBe(failure ? "98%" : "100%");
    if (exercise === "blur") act(() => frame.blur());
    if (exercise === "close") act(() => toggleCrop.click());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
      if (failure) await vi.waitFor(() => expect(currentSlot().sent).toEqual({ state: "ready", ref: { input: "cropped" } }));
    });
    if (failure) {
      expect(currentSlot()).toMatchObject({ source: second.source, crop: { x: 0, y: 0, w: 0.98, h: 1 } });
      expect(fetch).toHaveBeenLastCalledWith(urlOf(second.source));
    } else {
      expect(currentSlot().crop).toBeNull();
      ready("replacement");
    }
  });

  it.each([
    ["Enter", false], ["Enter", true], ["blur", false], ["blur", true],
  ] as const)("cancels a held pointer on %s (moves after reset: %s)", async (reset, moves) => {
    await renderReferences();
    vi.useFakeTimers();
    const secondCard = mount.querySelector(".cr-ref-list li:nth-child(2)")!;
    const toggleCrop = secondCard.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    act(() => toggleCrop.click());
    const frame = secondCard.querySelector<HTMLElement>(".cr-ref-frame")!;
    const width = () => frame.querySelector<HTMLElement>(".cr-ref-box")?.style.width;
    vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    Object.defineProperty(frame, "setPointerCapture", { value: vi.fn() });
    const pointer = (type: string, pointerId: number, point: number) =>
      act(() => { frame.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, clientX: point, clientY: point })); });
    act(() => frame.focus());
    pointer("pointerdown", 1, 25);
    pointer("pointermove", 1, 75);
    expect(width()).toBe("50%");
    await act(async () => {
      drop("card", "replacement");
      await vi.waitFor(() => ready("replacement"));
    });
    expect(secondCard.querySelector(".cr-ref-frame")).toBe(frame);
    expect(document.activeElement).toBe(frame);
    pointer("pointermove", 1, 76);
    pointer("pointerup", 1, 76);
    expect(width()).toBe("100%");
    expect(currentSlot().crop).toBeNull();
    pointer("pointerdown", 2, 25);
    pointer("pointermove", 2, 75);
    expect(width()).toBe("50%");
    act(() => {
      if (reset === "Enter") frame.dispatchEvent(key("Enter"));
      else toggleCrop.focus();
    });
    expect(width()).toBe("100%");
    act(() => {
      frame.focus();
      frame.dispatchEvent(key("ArrowLeft", true));
    });
    expect(width()).toBe("98%");
    if (moves) {
      pointer("pointermove", 2, 76);
      expect(width()).toBe("98%");
    }
    pointer("pointerup", 2, moves ? 76 : 75);
    expect(width()).toBe("98%");
    expect(currentSlot().crop).toBeNull();
    await act(async () => {
      if (reset === "Enter") frame.dispatchEvent(key("Enter"));
      else await vi.advanceTimersByTimeAsync(600);
      await vi.waitFor(() => expect(currentSlot().sent).toEqual({ state: "ready", ref: { input: "cropped" } }));
    });
    expect(currentSlot().crop).toEqual({ x: 0, y: 0, w: 0.98, h: 1 });
    pointer("pointerdown", 3, 25);
    pointer("pointermove", 3, 75);
    expect(width()).toBe("50%");
    pointer("pointerup", 3, 75);
    expect(currentSlot().crop).toEqual({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
    await act(async () => {
      await vi.waitFor(() => expect(currentSlot().sent).toEqual({ state: "ready", ref: { input: "cropped" } }));
    });
    expect(fetch).toHaveBeenLastCalledWith(urlOf({ work: "replacement" }));
  });

  it.each(["error-expires", "retry-expires", "retry-undo", "undo"] as const)("keeps the removal deadline: %s", async (exercise) => {
    const originalPrompt = "@1 next to @2 and @3";
    const threeReferenceModel = model(card.id, 3);
    useCreate.setState({ models: [threeReferenceModel], prompt: originalPrompt });
    const removed = slot("removed");
    useReferences.setState({ slots: [removed, first, second] });
    await renderReferences(threeReferenceModel);
    vi.useFakeTimers();
    const deadline = Date.now() + UNDO_MS;
    act(() => remove(removed.id));
    const undo = useReferences.getState().undo;
    expect(undoButton()?.textContent).toBe("Undo");
    expect(useCreate.getState().prompt).toBe("@0 next to @1 and @2");
    expect(currentSlot()).toBe(second);

    if (exercise !== "undo") {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(UNDO_MS - (exercise === "error-expires" ? 10 : 1000));
        vi.mocked(fetch).mockResolvedValueOnce(new Response("gone", { status: 404 }));
        drop("chip", "replacement");
        await vi.waitFor(() => expect(useReferences.getState().notice?.values?.code).toBe("picture_gone"), { interval: 1 });
      });
      expect(currentSlot()).toBe(second);
      expect(useReferences.getState().undo).toBe(undo);
      expect(undoButton()?.textContent).toBe("Undo");
      expect(notice()?.textContent).toContain("picture_gone");
    }
    if (exercise === "error-expires") {
      act(() => { vi.advanceTimersByTime(deadline - Date.now()); });
      expect(useReferences.getState().undo).toBeNull();
      expect(undoButton()).toBeNull();
      expect(notice()?.textContent).toContain("picture_gone");
    }
    await act(async () => {
      drop("chip", "replacement");
      await vi.waitFor(() => ready("replacement"), { interval: 1 });
    });
    const replaced = currentSlot();
    if (exercise === "error-expires") {
      expect(useReferences.getState().undo).toBeNull();
      expect(notice()).toBeNull();
      return;
    }
    expect(useReferences.getState().undo).toBe(undo);
    expect(notice()?.textContent).toContain("References removed: 1.");
    if (exercise === "retry-expires") {
      act(() => { vi.advanceTimersByTime(deadline - Date.now() - 1); });
      expect(undoButton()?.textContent).toBe("Undo");
      act(() => { vi.advanceTimersByTime(1); });
      expect(useReferences.getState().undo).toBeNull();
      expect(notice()).toBeNull();
      expect(currentSlot()).toBe(replaced);
      expect(useCreate.getState().prompt).toBe("@0 next to @1 and @2");
    } else {
      act(() => undoButton()!.click());
      expect(useReferences.getState().slots).toEqual([removed, first, replaced]);
      expect(mount.querySelector(".cr-ref-strip li:nth-child(3) b")?.textContent).toBe("@3");
      expect(mount.querySelector(".cr-ref-strip li:nth-child(3) img")?.getAttribute("src")).toBe(urlOf({ work: "replacement" }));
      expect(useCreate.getState().prompt).toBe(originalPrompt);
      expect(notice()).toBeNull();
    }
  });

  it.each(["before-form", "after-form", "limit", "failed-render", "same-project"] as const)("checks the project at completion: %s", async (phase) => {
    setCurrentProjectId("project-a");
    const loading = deferred<Blob | null>();
    vi.mocked(createImageBitmap).mockResolvedValue({ width: 4000, height: 3000, close: vi.fn() } as unknown as ImageBitmap);
    const encode = vi.mocked(HTMLCanvasElement.prototype.toBlob);
    encode.mockImplementationOnce((callback) => { void loading.promise.then(callback); });
    const replacing = addReference("replacement", second.id);
    try {
      await vi.waitFor(() => expect(encode).toHaveBeenCalledOnce());
    } catch (problem) {
      loading.resolve(null);
      await replacing;
      throw problem;
    }
    const queued = phase === "before-form" ? addReference("queued", second.id) : undefined;

    if (phase !== "same-project") setCurrentProjectId("project-b");
    if (phase === "after-form" || phase === "failed-render" || phase === "same-project") {
      useReferences.setState({ slots: [slot("different-slot")] });
    }
    if (phase === "limit") {
      const reducedModel = model(card.id, 1);
      useCreate.setState({ models: [reducedModel] });
    }
    const otherNotice = { key: "create.refs.notCopied" as const, values: { tag: "@1", code: "clipboard_denied" } };
    useReferences.setState({ notice: otherNotice });
    const slots = useReferences.getState().slots;
    loading.resolve(phase === "failed-render" ? null : new Blob(["replacement"]));
    await replacing;
    await queued;
    expect(work).toHaveBeenCalledExactlyOnceWith("replacement");
    expect(useReferences.getState().slots).toBe(slots);
    if (phase === "same-project") {
      expect(art.addInput).toHaveBeenCalledOnce();
      expect(useReferences.getState().notice).toMatchObject({ key: "create.refs.notKept", values: { code: "reference_slot_missing" } });
    } else {
      expect(art.addInput).not.toHaveBeenCalled();
      expect(useReferences.getState().notice).toBe(otherNotice);
    }
  });

  it("rechecks the reference limit after upload without changing projects", async () => {
    const loading = deferred<Awaited<ReturnType<typeof art.addInput>>>();
    vi.mocked(createImageBitmap).mockResolvedValue({ width: 4000, height: 3000, close: vi.fn() } as unknown as ImageBitmap);
    vi.mocked(art.addInput).mockReturnValueOnce(loading.promise);
    const slots = useReferences.getState().slots;
    const replacing = addReference("replacement", second.id);
    try {
      await vi.waitFor(() => expect(art.addInput).toHaveBeenCalledOnce());
      useCreate.setState({ models: [model(card.id, 1)] });
    } finally {
      loading.resolve({ id: "replacement-input", width: 1182, height: 886 });
      await replacing;
    }
    expect(useReferences.getState().slots).toBe(slots);
    expect(useReferences.getState().notice).toEqual({
      key: "create.refs.limit.full", values: { limit: 1 }, replacementSlot: second.id,
    });
  });

  it("keeps the later missing work ID visible until a successful retry on that slot", async () => {
    const outerDrop = await renderReferences();
    const loading = deferred<Work>();
    work.mockReturnValueOnce(loading.promise);
    await act(async () => {
      drop("chip", "replacement");
      try {
        await vi.waitFor(() => expect(work).toHaveBeenCalledExactlyOnceWith("replacement"));
        drop("chip", "");
      } finally {
        loading.resolve(makeWork("replacement"));
      }
      await vi.waitFor(() => {
        ready("replacement");
        expect(useReferences.getState().notice?.values?.code).toBe("work_id_missing");
      });
    });
    expect(notice()?.textContent).toContain("work_id_missing");
    expect(work).toHaveBeenCalledExactlyOnceWith("replacement");

    await act(async () => {
      drop("chip", "retry");
      await vi.waitFor(() => ready("retry"));
    });
    expect(notice()).toBeNull();
    expect(outerDrop).not.toHaveBeenCalled();
  });

  it.each([false, true])("preserves an independent clipboard error during a retry (Undo: %s)", async (withUndo) => {
    await renderReferences();
    vi.useFakeTimers();
    if (withUndo) {
      const removed = slot("removed");
      act(() => {
        useReferences.setState({ slots: [removed, first, second] });
        remove(removed.id);
      });
    }
    const undo = useReferences.getState().undo;
    vi.mocked(fetch).mockResolvedValueOnce(new Response("gone", { status: 404 }));
    await act(async () => { await addReference("replacement", second.id); });
    expect(notice()?.textContent).toContain("picture_gone");

    const loading = deferred<Work>();
    work.mockReturnValueOnce(loading.promise);
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("clipboard_denied")) } });
    await act(async () => {
      const replacing = addReference("replacement", second.id);
      let clipboardError;
      try {
        await vi.waitFor(() => expect(work).toHaveBeenCalledTimes(2));
        await copyTag(1);
        clipboardError = useReferences.getState().notice;
        expect(clipboardError?.key).toBe("create.refs.notCopied");
      } finally {
        loading.resolve(makeWork("replacement"));
      }
      await replacing;
      expect(useReferences.getState().notice).toBe(clipboardError);
    });
    ready("replacement");
    expect(useReferences.getState().undo).toBe(undo);
    expect(notice()?.textContent).toContain("clipboard_denied");
    if (withUndo) {
      expect(undoButton()?.textContent).toBe("Undo");
      act(() => { vi.advanceTimersByTime(UNDO_MS); });
      expect(undoButton()).toBeNull();
      expect(notice()?.textContent).toContain("clipboard_denied");
    }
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

  it.each(["edit", "abort", "error"])("ignores stale drops outside the loaded feed: %s", async reason => {
    const controller = new AbortController();
    useCreate.setState({ models: [model("m", 2)], modelId: "m", tasks: [], prompt: "draft", count: 3 });
    useReferences.setState({ notice: null });
    vi.spyOn(art, "work").mockImplementationOnce(async () => {
      if (reason === "abort") controller.abort();
      else useCreate.getState().set({ prompt: "fox" });
      if (reason === "error") throw new Error("stale");
      return { id: "outside", width: 1024, height: 1024, recipe: { model: "m", prompt: "old" },
        prompt: "old", origin: { model: "m", seed: 0 } } as Awaited<ReturnType<typeof art.work>>;
    });
    await recallWork("outside", controller.signal);
    expect(useCreate.getState()).toMatchObject({ prompt: reason === "abort" ? "draft" : "fox", count: 3 });
    expect(useReferences.getState().notice).toBeNull();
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
    useCreate.setState({ models: [model("plain", 0), model("qwen-image-21", 3)], modelId: "plain", tasks: [], prompt: "", steps: "30", batchSize: 16 });
    await recallWork("w-4");
    expect(useCreate.getState()).toMatchObject({ count: 2, batchSize: 1 });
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
