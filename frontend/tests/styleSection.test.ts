import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { art, type ModelCard, type PromptStyle } from "../src/lib/art";
import { contributed, problemsOf, recallSections, SECTIONS } from "../src/components/create/sections";
import { coverState, listed, missingOf, moved, namesOf, paramTexts, paramsOf, toRender, toggled } from "../src/components/create/sections/style/logic";
import { useStyle } from "../src/components/create/sections/style/store";

const style = (id: string, more: Partial<PromptStyle> = {}): PromptStyle => ({ id, name: id.toUpperCase(), prompt: `${id} words`, builtin: false, favorite: false, has_cover: false, ...more });
const model = { id: "m1" } as ModelCard;
const section = SECTIONS.find((one) => one.id === "style");

beforeEach(() => useStyle.setState({ chosen: [], list: [style("ink"), style("gold"), style("neon")], phase: "ready", error: null }));

describe("the fix of a prompt that cannot be written", () => {
  it("takes the person to the field that holds the error", async () => {
    const { syntaxFix } = await import("../src/components/create/sections/style");
    const { usePromptUi } = await import("../src/components/create/prompt/promptUi");
    const { useVariants } = await import("../src/components/create/prompt/variantsStore");
    usePromptUi.setState({ avoidOpen: false, faultAsk: 0 });
    useStyle.setState({ picker: false });
    syntaxFix("prompt").run();
    expect(usePromptUi.getState().faultAsk).toBe(1);
    syntaxFix("negative").run();
    expect(usePromptUi.getState().avoidOpen).toBe(true);
    syntaxFix("style").run();
    expect(useStyle.getState().picker).toBe(true);
    useVariants.setState({ fault: { code: "prompt_unclosed", detail: "d", position: 2, line: 1, column: 3, field: "prompt" }, failure: null });
    const found = problemsOf(model, section ? [section] : []).find((one) => one.id === "prompt.syntax");
    useVariants.setState({ fault: null });
    expect(found?.fix?.words.key).toBe("prompts.fix.showPlace");
  });
});

describe("the order of the chosen styles", () => {
  it("adds at the end, takes off, and moves one place at a time within the ends", () => {
    expect(toggled(["a"], "b")).toEqual(["a", "b"]);
    expect(toggled(["a", "b"], "a")).toEqual(["b"]);
    expect(moved(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moved(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
    const same = ["a", "b"];
    expect(moved(same, "a", -1)).toBe(same);
    expect(moved(same, "b", 1)).toBe(same);
    expect(moved(same, "x", 1)).toBe(same);
  });
  it("names the chosen in order and finds those the service does not list", () => {
    const list = [style("ink"), style("gold")];
    expect(namesOf(["gold", "ink", "gone"], list)).toEqual(["GOLD", "INK", "gone"]);
    expect(missingOf(["gold", "gone"], list)).toEqual(["gone"]);
  });
});

describe("the picture of a style", () => {
  it("is none, being made, ready, of another model or failed", () => {
    expect(coverState(style("a"), "m1")).toBe("none");
    expect(coverState(style("a", { preview_job: "j" }), "m1")).toBe("rendering");
    expect(coverState(style("a", { has_cover: true, cover: { model: "m1", subject: "s" } }), "m1")).toBe("ready");
    expect(coverState(style("a", { has_cover: true, cover: { model: "m2", subject: "s" } }), "m1")).toBe("other_model");
    expect(coverState(style("a", { preview_error: { job: "j", code: "x", detail: "d" } }), "m1")).toBe("failed");
  });
  it("needs both a selected model and provenance before treating an existing cover as ready", () => {
    const legacy = style("legacy", { has_cover: true });
    const known = style("known", { has_cover: true, cover: { model: "m1", subject: "s" } });
    const blank = style("blank", { has_cover: true, cover: { model: "", subject: "s" } });
    expect(coverState(legacy, "m1")).toBe("none");
    expect(coverState(blank, "m1")).toBe("none");
    expect(coverState(known, undefined)).toBe("none");
    expect(toRender([legacy, known, blank], "m1").map((one) => one.id)).toEqual(["legacy", "blank"]);
  });

  it("is made again for the styles that have none or one of another model, not for those being made", () => {
    const styles = [style("a"), style("b", { preview_job: "j" }), style("c", { has_cover: true, cover: { model: "m1", subject: "s" } }), style("d", { has_cover: true, cover: { model: "m2", subject: "s" } })];
    expect(toRender(styles, "m1").map((one) => one.id)).toEqual(["a", "d"]);
  });
});

describe("the list in the picker", () => {
  it("searches the name and the text, keeps the liked only on request and puts the liked first", () => {
    const styles = [style("ink"), style("gold", { favorite: true }), style("neon", { prompt: "glowing ink" })];
    expect(listed(styles, "", false).map((one) => one.id)).toEqual(["gold", "ink", "neon"]);
    expect(listed(styles, "ink", false).map((one) => one.id)).toEqual(["ink", "neon"]);
    expect(listed(styles, "", true).map((one) => one.id)).toEqual(["gold"]);
  });
});

describe("the Style section of the form", () => {
  it("is off and leaves the recipe as it came while no style is chosen", () => {
    const recipe = { model: "m1", prompt: "a cat" };
    expect(section?.changed()).toBe(false);
    expect(section?.summary(model)).toBeNull();
    expect(contributed(recipe, model, section ? [section] : [])).toBe(recipe);
  });
  it("sends the chosen styles in order and never changes the text of the prompt", () => {
    useStyle.getState().toggle("gold");
    useStyle.getState().toggle("ink");
    const made = contributed({ model: "m1", prompt: "a {cat|dog}" }, model, section ? [section] : []);
    expect(made).toEqual({ model: "m1", prompt: "a {cat|dog}", styles: ["gold", "ink"] });
    expect(section?.changed()).toBe(true);
    expect(section?.summary(model)).toEqual({ key: "prompts.style.summary", values: { names: "GOLD, INK" } });
  });
  it("takes the styles back from the recipe of a past work, and a recipe without them switches the section off", () => {
    recallSections({ model: "m1", styles: ["neon", "ink"] }, section ? [section] : []);
    expect(useStyle.getState().chosen).toEqual(["neon", "ink"]);
    recallSections({ model: "m1" }, section ? [section] : []);
    expect(useStyle.getState().chosen).toEqual([]);
  });
  it("stops a launch with a style the service no longer has and offers to take it off", () => {
    useStyle.setState({ chosen: ["ink", "gone"] });
    const found = problemsOf(model, section ? [section] : []);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: "style.gone.missing", blocks: true });
    found[0].fix?.run();
    expect(useStyle.getState().chosen).toEqual(["ink"]);
  });
  it("does not call a style missing while the list is not read yet", () => {
    useStyle.setState({ chosen: ["gone"], phase: "loading" });
    expect(problemsOf(model, section ? [section] : [])).toEqual([]);
  });
});

describe("making the pictures of the styles", () => {
  afterEach(() => vi.restoreAllMocks());

  it("changes the cover address of a style when its preview finishes, though model and subject stay", async () => {
    const cover = { has_cover: true, cover: { model: "m1", subject: "s" } };
    useStyle.setState({ list: [style("ink", cover)], covers: {} });
    const listing = vi.spyOn(art, "styles");
    listing.mockResolvedValueOnce([style("ink", { ...cover, preview_job: "j" })]);
    await useStyle.getState().load();
    const running = art.styleCoverUrl(useStyle.getState().list[0], useStyle.getState().covers.ink ?? 0);
    listing.mockResolvedValueOnce([style("ink", cover)]);
    await useStyle.getState().load();
    expect(art.styleCoverUrl(useStyle.getState().list[0], useStyle.getState().covers.ink ?? 0)).not.toBe(running);
    listing.mockResolvedValueOnce([style("ink", cover)]);
    await useStyle.getState().load();
    expect(useStyle.getState().covers.ink).toBe(1);
  });

  it("queues each style once however many times it is pressed while it queues", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const queued = vi.spyOn(art, "previewStyle").mockImplementation(async (id) => { await gate; return { style: id, task: {} as never }; });
    vi.spyOn(art, "styles").mockResolvedValue([style("ink"), style("gold"), style("neon")]);
    const first = useStyle.getState().render("m1");
    expect(useStyle.getState().queuing).toBe(true);
    await useStyle.getState().render("m1");
    release();
    await first;
    expect(queued).toHaveBeenCalledTimes(3);
    expect(useStyle.getState().queuing).toBe(false);
  });

  it("sends the subject the person typed and makes the covers of another subject again", async () => {
    const queued = vi.spyOn(art, "previewStyle").mockResolvedValue({ style: "x", task: {} as never });
    vi.spyOn(art, "styles").mockResolvedValue([]);
    useStyle.setState({ subject: "  a lighthouse ", list: [style("ink", { has_cover: true, cover: { model: "m1", subject: "a lighthouse" } }), style("gold", { has_cover: true, cover: { model: "m1", subject: "a fox" } })] });
    await useStyle.getState().render("m1");
    expect(queued).toHaveBeenCalledTimes(1);
    expect(queued).toHaveBeenCalledWith("gold", { model: "m1", subject: "a lighthouse" });
    queued.mockClear();
    useStyle.setState({ list: [style("ink", { has_cover: true, cover: { model: "m1", subject: "a lighthouse" } }), style("gold")] });
    await useStyle.getState().render("m1", true);
    expect(queued).toHaveBeenCalledTimes(2);
    useStyle.setState({ subject: "" });
  });
});

describe("the settings a style carries", () => {
  it("reads them into fields and writes back only the filled ones as numbers or words", () => {
    expect(paramTexts({ width: 1024, sampler: "euler" })).toEqual({ width: "1024", height: "", steps: "", guidance: "", sampler: "euler", scheduler: "" });
    expect(paramsOf({ ...paramTexts(undefined), width: " 1024 ", guidance: "3.5", scheduler: "karras" })).toEqual({ params: { width: 1024, guidance: 3.5, scheduler: "karras" }, bad: null });
    expect(paramsOf({ ...paramTexts(undefined), steps: "many" }).bad).toBe("steps");
  });
});
