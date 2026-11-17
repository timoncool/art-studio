import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTIONS, AREAS, actionsIn, areasOf, conflictsOf, filterCommands, isPlainKey, keysIn, parseOverrides, resolveKey, showKey, type AreaId } from "../src/lib/keymap";

import en from "../src/locales/en.json";

const keysById = (id: string) => ACTIONS.find((def) => def.id === id)?.keys;
const all = () => true;

describe("the default table is section 18", () => {
  it("has the keys of everywhere", () => {
    expect(keysById("palette")).toEqual(["Ctrl+K"]);
    expect(keysById("projects")).toEqual(["Ctrl+P"]);
    expect(keysById("settings")).toEqual(["Ctrl+,"]);
    expect(keysById("help")).toEqual(["F1"]);
    expect(keysById("work")).toEqual(["F11"]);
    expect(keysById("undo")).toEqual(["Ctrl+Z"]);
    expect(keysById("redo")).toEqual(["Ctrl+Shift+Z"]);
    expect(["home", "create", "edit", "library", "models", "training", "scenarios", "plugins"].map((name) => keysById(`section-${name}`)?.[0])).toEqual(
      ["Ctrl+1", "Ctrl+2", "Ctrl+3", "Ctrl+4", "Ctrl+5", "Ctrl+6", "Ctrl+7", "Ctrl+8"],
    );
    expect([1, 2, 3, 4].map((n) => keysById(`layout-${n}`)?.[0])).toEqual(["Alt+1", "Alt+2", "Alt+3", "Alt+4"]);
  });

  it("has the feed, the prompt field, the viewer, the canvas and the other areas", () => {
    expect(keysById("create-go")).toEqual(["Ctrl+Enter"]);
    expect(keysById("create-first")).toEqual(["Ctrl+Shift+Enter"]);
    expect(keysById("create-elsewhere")).toEqual(["Ctrl+Alt+Enter"]);
    expect(keysById("feed-cancel")).toEqual(["Shift+X"]);
    expect(keysById("create-feed-prompt-older")).toEqual(["Alt+ArrowUp"]);
    expect(keysById("prompt-lora")).toEqual(["Alt+L"]);
    expect(keysById("prompt-voice")).toEqual(["Ctrl+Shift+M"]);
    expect(keysById("viewer-recompute")).toEqual(["Ctrl+I"]);
    expect(["all", "no-seed", "prompt", "seed", "size"].map((part) => keysById(`viewer-repeat-${part}`)?.[0])).toEqual(["Shift+A", "Shift+R", "Shift+P", "Shift+S", "Shift+D"]);
    expect(keysById("canvas-actual")).toEqual(["Ctrl+Alt+0"]);
    expect(keysById("canvas-select-invert")).toEqual(["Ctrl+Shift+I"]);
    expect(keysById("tool-frame-mode")).toEqual(["Shift+C"]);
    expect(keysById("tool-angle")).toEqual(["Shift+R"]);
    expect(keysById("pose-camera-to-view")).toEqual(["Ctrl+Shift+F"]);
    expect(keysById("library-rate-clear")).toEqual(["0"]);
    expect(keysById("models-download")).toEqual(["Ctrl+Enter"]);
    expect(keysById("scenarios-run-step")).toEqual(["Shift+Enter"]);
    expect(keysById("training-save")).toEqual(["Ctrl+S"]);
    expect(keysById("queue-order-up")).toEqual(["Alt+ArrowUp"]);
  });

  it("names the 20 tools of the canvas rail by their letters, N and R being free", () => {
    const tools = ACTIONS.filter((def) => def.id.startsWith("tool-") && def.keys.length === 1 && !def.keys[0].includes("+")).map((def) => def.keys[0]);
    expect(tools.sort()).toEqual(["A", "B", "C", "E", "F", "G", "H", "I", "J", "K", "L", "M", "O", "P", "S", "T", "U", "V", "W", "Y"]);
    const canvasKeys = actionsIn("canvas").flatMap((def) => def.keys);
    expect(canvasKeys).not.toContain("N");
    expect(canvasKeys).not.toContain("R");
  });

  it("has a unique id per action and every area populated", () => {
    expect(new Set(ACTIONS.map((def) => def.id)).size).toBe(ACTIONS.length);
    for (const area of AREAS) expect(ACTIONS.some((def) => def.area === area)).toBe(true);
  });

  it("repeats no key inside one area, the inherited and the common ones counted", () => {
    for (const area of AREAS) {
      const seen = new Map<string, string>();
      for (const def of actionsIn(area)) {
        for (const key of def.keys) {
          expect(seen.get(key), `${key} in ${area}: ${def.id} and ${seen.get(key)}`).toBeUndefined();
          seen.set(key, def.id);
        }
      }
    }
  });

  it("keeps everywhere apart from the areas: only Ctrl and Alt chords and F keys", () => {
    for (const def of ACTIONS.filter((one) => one.area === "everywhere" && one.id !== "shortcuts")) {
      for (const key of def.keys) expect(isPlainKey(key), `${def.id} ${key}`).toBe(false);
    }
  });
});

describe("names", () => {
  it("has a name for every action and every area, and none for an action that is gone", () => {
    expect(Object.keys(en.keys.action).sort()).toEqual(ACTIONS.map((def) => def.id).sort());
    expect(Object.keys(en.keys.area).sort()).toEqual([...AREAS].sort());
  });
});

describe("areas", () => {
  it("lends the feed's keys to the library but not the creating", () => {
    expect(areasOf(ACTIONS.find((def) => def.id === "feed-pin")!)).toEqual(["feed", "library"]);
    expect(areasOf(ACTIONS.find((def) => def.id === "create-go")!)).toEqual(["feed"]);
    expect(actionsIn("library").map((def) => def.id)).toContain("feed-to-canvas");
    expect(actionsIn("library").map((def) => def.id)).not.toContain("create-first");
  });
});

describe("conflicts of a new key", () => {
  it("is red against another action of the same area", () => {
    const { red } = conflictsOf("tool-pose", "F", {});
    expect(red.map((def) => def.id)).toEqual(["tool-area"]);
  });

  it("is red against an action of everywhere, which is heard in every area", () => {
    expect(conflictsOf("tool-brush", "Ctrl+K", {}).red.map((def) => def.id)).toEqual(["palette"]);
    expect(conflictsOf("palette", "B", {}).red.map((def) => def.id)).toEqual(["tool-brush", "library-blur"]);
  });

  it("is red where the library hears the feed's key", () => {
    expect(conflictsOf("feed-pin", "F", {}).red.map((def) => def.id)).toEqual(["library-favourite"]);
  });

  it("is yellow against the same key in an area apart", () => {
    const { red, yellow } = conflictsOf("prompt-create", "Ctrl+Enter", {});
    expect(red).toEqual([]);
    expect(yellow.map((def) => def.id)).toEqual(expect.arrayContaining(["create-go", "canvas-run", "models-download", "training-start"]));
  });

  it("counts the keys the person already changed", () => {
    const overrides = { "tool-brush": ["Q"] };
    expect(conflictsOf("tool-eraser", "Q", overrides).red.map((def) => def.id)).toEqual(expect.arrayContaining(["tool-brush", "canvas-swap-layers"]));
    expect(conflictsOf("tool-eraser", "B", overrides).red).toEqual([]);
  });

  it("knows no conflict for a free key", () => {
    expect(conflictsOf("tool-brush", "Ctrl+Alt+Shift+J", {})).toEqual({ red: [], yellow: [] });
  });
});

describe("which action a key runs", () => {
  const focus = (area: AreaId, typing = false) => ({ area, typing });

  it("takes the focused area's action over the common one", () => {
    const overrides = { "feed-pin": ["Ctrl+K"] };
    expect(resolveKey("Ctrl+K", focus("feed"), overrides, all)?.id).toBe("feed-pin");
    expect(resolveKey("Ctrl+K", focus("models"), overrides, all)?.id).toBe("palette");
  });

  it("finds the common action from any area", () => {
    for (const area of AREAS) expect(resolveKey("Ctrl+K", focus(area), {}, all)?.id).toBe("palette");
  });

  it("runs the key of the area that has the focus, not another area's", () => {
    expect(resolveKey("V", focus("feed"), {}, all)?.id).toBe("create-vary");
    expect(resolveKey("V", focus("viewer"), {}, all)?.id).toBe("viewer-vary");
    expect(resolveKey("V", focus("canvas"), {}, all)?.id).toBe("tool-move");
    expect(resolveKey("V", focus("queue"), {}, all)).toBeNull();
  });

  it("serves the library with the feed's keys but not its creating", () => {
    expect(resolveKey("I", focus("library"), {}, all)?.id).toBe("feed-pin");
    expect(resolveKey("Ctrl+Shift+Enter", focus("library"), {}, all)).toBeNull();
  });

  it("is silent for a plain key while typing, and not for a chord or an F key", () => {
    expect(resolveKey("V", focus("feed", true), {}, all)).toBeNull();
    expect(resolveKey("Enter", focus("feed", true), {}, all)).toBeNull();
    expect(resolveKey("?", focus("feed", true), {}, all)).toBeNull();
    expect(resolveKey("Ctrl+K", focus("feed", true), {}, all)?.id).toBe("palette");
    expect(resolveKey("F1", focus("feed", true), {}, all)?.id).toBe("help");
    expect(resolveKey("Ctrl+Enter", focus("feed", true), {}, all)?.id).toBe("create-go");
  });

  it("skips an action that has no handler now", () => {
    expect(resolveKey("Ctrl+K", focus("feed"), {}, (id) => id !== "palette")).toBeNull();
    expect(resolveKey("V", focus("feed"), {}, (id) => id === "create-vary")?.id).toBe("create-vary");
  });

  it("follows a remapped key and forgets the old one", () => {
    const overrides = { "create-vary": ["Alt+V"] };
    expect(resolveKey("Alt+V", focus("feed"), overrides, all)?.id).toBe("create-vary");
    expect(resolveKey("V", focus("feed"), overrides, all)).toBeNull();
  });
});

describe("keys as text", () => {
  it("prints arrows and names by their signs", () => {
    expect(showKey("Alt+ArrowUp")).toBe("Alt+↑");
    expect(showKey("Escape")).toBe("Esc");
    expect(showKey("Delete")).toBe("Del");
  });

  it("keeps the defaults for an action not changed", () => {
    const def = ACTIONS.find((one) => one.id === "palette")!;
    expect(keysIn(def, {})).toEqual(["Ctrl+K"]);
    expect(keysIn(def, { palette: ["Ctrl+Shift+P", "F2"] })).toEqual(["Ctrl+Shift+P", "F2"]);
  });
});

describe("kept keys", () => {
  it("reads a table of the actions it knows", () => {
    expect(parseOverrides('{"palette":["Ctrl+Shift+P"]}')).toEqual({ palette: ["Ctrl+Shift+P"] });
    expect(parseOverrides("{}")).toEqual({});
  });

  it("refuses what is not such a table instead of passing it on", () => {
    expect(() => parseOverrides("[]")).toThrow();
    expect(() => parseOverrides('{"nothing":["A"]}')).toThrow(/unknown action/);
    expect(() => parseOverrides('{"palette":"Ctrl+K"}')).toThrow();
    expect(() => parseOverrides('{"palette":[1]}')).toThrow();
    expect(() => parseOverrides("{")).toThrow();
  });
});

describe("the palette's filter", () => {
  const commands = [
    { id: "a", label: "Settings", group: "Window", keys: "Ctrl+," },
    { id: "b", label: "Create a picture", group: "Create", keys: "Ctrl+Enter" },
    { id: "c", label: "Vary", group: "Create", keys: "V", disabled: true },
  ];
  const keysOf = (c: { keys: string }) => c.keys;

  it("hides what is not available now", () => {
    expect(filterCommands(commands, "", keysOf).map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("finds by name, by group and by key, every word having to match", () => {
    expect(filterCommands(commands, "sett", keysOf).map((c) => c.id)).toEqual(["a"]);
    expect(filterCommands(commands, "create picture", keysOf).map((c) => c.id)).toEqual(["b"]);
    expect(filterCommands(commands, "ctrl+enter", keysOf).map((c) => c.id)).toEqual(["b"]);
    expect(filterCommands(commands, "window ctrl", keysOf).map((c) => c.id)).toEqual(["a"]);
    expect(filterCommands(commands, "nothing", keysOf)).toEqual([]);
  });
});

describe("kept in the browser", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it("keeps a changed key, returns to the default on reset, and survives a reload", async () => {
    const store = await import("../src/lib/keyStore");
    expect(store.keysOf("palette")).toEqual(["Ctrl+K"]);
    store.setKeys("palette", ["Ctrl+Shift+P"]);
    expect(store.keysOf("palette")).toEqual(["Ctrl+Shift+P"]);
    vi.resetModules();
    const again = await import("../src/lib/keyStore");
    expect(again.keysOf("palette")).toEqual(["Ctrl+Shift+P"]);
    again.resetKeys("palette");
    expect(again.keysOf("palette")).toEqual(["Ctrl+K"]);
    expect(localStorage.getItem("art-studio:keys")).toBeNull();
  });

  it("keeps nothing for keys set back to the defaults, and resets all at once", async () => {
    const store = await import("../src/lib/keyStore");
    store.setKeys("palette", ["Ctrl+K"]);
    expect(localStorage.getItem("art-studio:keys")).toBeNull();
    store.setKeys("help", ["F2"]);
    store.setKeys("work", []);
    expect(store.keysOf("work")).toEqual([]);
    store.resetAllKeys();
    expect(store.keysOf("help")).toEqual(["F1"]);
    expect(store.keysOf("work")).toEqual(["F11"]);
  });

  it("says so, not silently, when what is kept cannot be read", async () => {
    localStorage.setItem("art-studio:keys", "{broken");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const store = await import("../src/lib/keyStore");
    expect(store.currentOverrides()).toEqual({});
    expect(store.keysOf("palette")).toEqual(["Ctrl+K"]);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("names a key for a tooltip", async () => {
    const store = await import("../src/lib/keyStore");
    expect(store.withKey("Settings", "settings")).toBe("Settings (Ctrl+,)");
    store.setKeys("settings", []);
    expect(store.withKey("Settings", "settings")).toBe("Settings");
  });
});
