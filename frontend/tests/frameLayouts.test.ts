import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_ID, BUILT_IN_PANELS, cleanName, differs, nameProblem, panelsOf, parseKept, registerPanel, slotId, useLayouts, without, withAdded, withPanels, type Kept } from "../src/lib/layouts";
import { useUndo } from "../src/lib/undo";

const wide = { id: "a", name: "Wide", panels: { "create.tasks": true, "create.settings": false, help: false } };
const kept: Kept = { custom: [wide], active: "a" };

describe("layouts as data", () => {
  it("tells panels that differ from the saved ones, leaving out a panel the layout does not name", () => {
    expect(differs(wide.panels, { "create.tasks": true, "create.settings": false, help: false })).toBe(false);
    expect(differs(wide.panels, { "create.tasks": true, "create.settings": true, help: false })).toBe(true);
    expect(differs({ help: true }, { "create.tasks": true, help: true })).toBe(false);
    expect(differs(wide.panels, {})).toBe(false);
  });

  it("gives slot 1 to the studio's own and the next to the person's, in the order saved", () => {
    const two = withAdded(kept, { id: "b", name: "Tall", panels: {} });
    expect(slotId(two, 1)).toBe(BUILT_IN_ID);
    expect(slotId(two, 2)).toBe("a");
    expect(slotId(two, 3)).toBe("b");
    expect(slotId(two, 4)).toBeNull();
    expect(panelsOf(two, BUILT_IN_ID)).toBe(BUILT_IN_PANELS);
    expect(panelsOf(two, "gone")).toBeNull();
  });

  it("refuses an empty name and a name already taken, whatever the case", () => {
    expect(nameProblem(kept, "   ")).toBe("empty");
    expect(nameProblem(kept, " wide ")).toBe("taken");
    expect(nameProblem(kept, "Tall")).toBeNull();
    expect(cleanName("  two   words ")).toBe("two words");
  });

  it("saves over a layout and hands the place of a removed one to the studio's own", () => {
    const saved = withPanels(kept, "a", { help: true });
    expect(saved.custom[0].panels).toEqual({ help: true });
    expect(without(kept, "a")).toEqual({ custom: [], active: BUILT_IN_ID });
    expect(without({ custom: [wide], active: BUILT_IN_ID }, "a").active).toBe(BUILT_IN_ID);
  });

  it("reads back what it wrote and refuses text that is not a list of layouts", () => {
    expect(parseKept(JSON.stringify(kept))).toEqual(kept);
    expect(parseKept(JSON.stringify({ custom: [wide], active: "gone" })).active).toBe(BUILT_IN_ID);
    expect(() => parseKept("[]")).toThrow();
    expect(() => parseKept(JSON.stringify({ custom: [{ id: "a", name: "x", panels: { help: "yes" } }], active: "a" }))).toThrow();
    expect(() => parseKept("not json")).toThrow();
  });
});

describe("layouts in the window", () => {
  const open: Record<string, boolean> = {};
  const listeners = new Set<() => void>();
  const port = (id: string) => ({
    id,
    read: () => open[id],
    write: (value: boolean) => { open[id] = value; listeners.forEach((tell) => tell()); },
    subscribe: (changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; },
  });
  let stops: (() => void)[] = [];
  const undoLast = () => useUndo.getState().takeBackLast();

  beforeEach(() => {
    localStorage.clear();
    for (const item of useUndo.getState().items) useUndo.getState().dismiss(item.id);
    Object.assign(open, { "create.tasks": false, "create.settings": false, help: false });
    useLayouts.setState({ kept: { custom: [], active: BUILT_IN_ID } });
    stops = ["create.tasks", "create.settings", "help"].map((id) => registerPanel(port(id)));
  });
  afterEach(() => stops.forEach((stop) => stop()));

  it("follows the panels as they open and close", () => {
    expect(useLayouts.getState().now).toEqual({ "create.tasks": false, "create.settings": false, help: false });
    port("help").write(true);
    expect(useLayouts.getState().now.help).toBe(true);
    expect(differs(BUILT_IN_PANELS, useLayouts.getState().now)).toBe(true);
  });

  it("saves the panels under a name, keeps them over a restart, and restores them", () => {
    port("create.tasks").write(true);
    port("create.settings").write(true);
    useLayouts.getState().saveAs("  Wide  ");
    const saved = useLayouts.getState().kept;
    expect(saved.custom.map((layout) => layout.name)).toEqual(["Wide"]);
    expect(saved.active).toBe(saved.custom[0].id);
    expect(parseKept(localStorage.getItem("art-studio:layouts") ?? "")).toEqual(saved);

    useLayouts.getState().apply(BUILT_IN_ID);
    expect(open).toEqual({ "create.tasks": true, "create.settings": false, help: false });
    expect(useLayouts.getState().kept.active).toBe(BUILT_IN_ID);

    port("create.tasks").write(false);
    useLayouts.getState().apply(saved.custom[0].id);
    expect(open).toEqual({ "create.tasks": true, "create.settings": true, help: false });

    Object.assign(open, { "create.tasks": false, "create.settings": false, help: false });
    useLayouts.getState().restore();
    expect(open).toEqual({ "create.tasks": true, "create.settings": true, help: false });
  });

  it("offers Undo for a switch that changed panels, and none for one that changed nothing", () => {
    useLayouts.getState().apply(BUILT_IN_ID);
    expect(useUndo.getState().items).toHaveLength(0);
    port("help").write(true);
    useLayouts.getState().saveAs("With help");
    const id = useLayouts.getState().kept.custom[0].id;
    useLayouts.getState().apply(BUILT_IN_ID);
    expect(open.help).toBe(false);
    expect(useUndo.getState().items).toHaveLength(1);
    expect(undoLast()).toBe(true);
    expect(open.help).toBe(true);
    expect(useLayouts.getState().kept.active).toBe(id);
  });

  it("puts changed panels back as saved, and Undo brings the change back", () => {
    port("create.settings").write(true);
    useLayouts.getState().revert();
    expect(open["create.settings"]).toBe(false);
    expect(undoLast()).toBe(true);
    expect(open["create.settings"]).toBe(true);
  });

  it("saves over the person's layout and takes that back", () => {
    useLayouts.getState().saveAs("Mine");
    const id = useLayouts.getState().kept.custom[0].id;
    port("help").write(true);
    useLayouts.getState().save();
    expect(panelsOf(useLayouts.getState().kept, id)?.help).toBe(true);
    expect(undoLast()).toBe(true);
    expect(panelsOf(useLayouts.getState().kept, id)?.help).toBe(false);
  });

  it("deletes a layout with Undo that puts it back in its place and in force", () => {
    useLayouts.getState().saveAs("One");
    useLayouts.getState().saveAs("Two");
    const [one, two] = useLayouts.getState().kept.custom;
    useLayouts.getState().apply(one.id);
    useLayouts.getState().remove(one.id);
    expect(useLayouts.getState().kept).toEqual({ custom: [two], active: BUILT_IN_ID });
    expect(undoLast()).toBe(true);
    expect(useLayouts.getState().kept).toEqual({ custom: [one, two], active: one.id });
  });

  it("does not save under a name that is taken", () => {
    useLayouts.getState().saveAs("One");
    useLayouts.getState().saveAs("one");
    expect(useLayouts.getState().kept.custom).toHaveLength(1);
  });
});
