import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conflictsOf } from "../src/lib/keymap";
import { feedKey } from "../src/components/create/feedLogic";
import { keyAction } from "../src/components/viewer/lightboxLogic";
import { arrowOf, heard, keysOf, MODELS_ARROWS, pressed, resetAllKeys, setKeys } from "../src/lib/keyStore";
import { useStore } from "../src/store";

const press = (key: string, code: string, init: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}, target?: Element) =>
  ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...init, target });

let prompt: HTMLTextAreaElement;

beforeEach(() => {
  useStore.setState({ section: "create" });
  const box = document.createElement("div");
  box.className = "cr-composer";
  prompt = document.createElement("textarea");
  box.append(prompt);
  document.body.append(box);
});

afterEach(() => {
  resetAllKeys();
  document.body.innerHTML = "";
});

describe("the keys that create act by their area", () => {
  it("a plain key remapped to Create in the feed stays a letter in the prompt", () => {
    setKeys("create-go", ["G"]);
    expect(heard(press("g", "KeyG", {}, prompt), "create-go")).toBe(false);
    expect(heard(press("g", "KeyG", {}, document.body), "create-go")).toBe(true);
  });

  it("Create first on Alt+Up does not fire in the prompt, where the history takes it", () => {
    setKeys("create-first", ["Alt+ArrowUp"]);
    const event = press("ArrowUp", "ArrowUp", { altKey: true }, prompt);
    expect(heard(event, "create-first")).toBe(false);
    expect(heard(event, "create-feed-prompt-older")).toBe(true);
  });

  it("Ctrl+Enter keeps creating from the prompt only; the feed's key is the one remapped", () => {
    setKeys("create-go", ["Ctrl+Alt+G"]);
    const enter = (target: Element) => press("Enter", "Enter", { ctrlKey: true }, target);
    expect(heard(enter(document.body), "create-go")).toBe(false);
    expect(heard(enter(document.body), "prompt-create")).toBe(false);
    expect(heard(enter(prompt), "prompt-create")).toBe(true);
    expect(heard(press("g", "KeyG", { ctrlKey: true, altKey: true }, document.body), "create-go")).toBe(true);
  });
});

describe("the screens read the table", () => {
  it("a feed cell runs similar on the key set for Variations, not on V", () => {
    setKeys("create-vary", ["Alt+V"]);
    expect(feedKey(["a", "b"], "a", press("v", "KeyV"), false)).toBeNull();
    expect(feedKey(["a", "b"], "a", press("v", "KeyV", { altKey: true }), false)).toEqual({ do: "item", item: "similar", id: "a" });
  });

  it("the feed walks by the keys set for next and previous, Shift still extending", () => {
    setKeys("feed-next", ["J"]);
    expect(feedKey(["a", "b", "c"], "a", press("j", "KeyJ"), false)).toEqual({ do: "focus", id: "b", extend: false });
    expect(feedKey(["a", "b", "c"], "a", press("J", "KeyJ", { shiftKey: true }), false)).toEqual({ do: "focus", id: "b", extend: true });
    expect(feedKey(["a", "b", "c"], "a", press("ArrowDown", "ArrowDown"), false)).toBeNull();
  });

  it("the viewer's Variations and Upscale are their own actions", () => {
    const overlay = document.createElement("div");
    overlay.className = "lx-overlay";
    document.body.append(overlay);
    setKeys("viewer-vary", ["Alt+V"]);
    expect(heard(press("v", "KeyV", {}, overlay), "viewer-vary")).toBe(false);
    expect(heard(press("v", "KeyV", { altKey: true }, overlay), "viewer-vary")).toBe(true);
    expect(heard(press("v", "KeyV", {}, overlay), "create-vary")).toBe(false);
    setKeys("viewer-upscale", ["Alt+U"]);
    expect(keyAction(press("u", "KeyU"))).toBeNull();
    expect(keyAction(press("u", "KeyU", { altKey: true }))).toBe("upscale");
  });

  it("the viewer follows section 18 and its own remaps", () => {
    expect(keyAction(press("f", "KeyF"))).toBe("fit");
    expect(keyAction(press("1", "Digit1"))).toBe("actual");
    expect(keyAction(press("t", "KeyT"))).toBe("strip");
    setKeys("viewer-fit", ["Q"]);
    expect(keyAction(press("f", "KeyF"))).toBeNull();
    expect(keyAction(press("q", "KeyQ"))).toBe("fit");
  });

  it("a Shift chord set for a walk is its own key, Shift on the plain key extends", () => {
    setKeys("feed-next", ["Shift+J"]);
    expect(feedKey(["a", "b", "c"], "a", press("J", "KeyJ", { shiftKey: true }), false)).toEqual({ do: "focus", id: "b", extend: false });
    setKeys("feed-next", ["J"]);
    expect(feedKey(["a", "b", "c"], "a", press("J", "KeyJ", { shiftKey: true }), false)).toEqual({ do: "focus", id: "b", extend: true });
  });

  it("the search key of Models is found on the slash key of a Russian layout", () => {
    useStore.setState({ section: "models" });
    expect(heard(press(".", "Slash", {}, document.body), "models-search")).toBe(true);
    expect(heard(press("?", "Slash", { shiftKey: true }, document.body), "models-search")).toBe(false);
    expect(heard(press("-", "Slash", {}, document.body), "models-search")).toBe(false);
    expect(pressed(press("-", "Slash", { ctrlKey: true }), "scale-down")).toBe(true);
  });

  it("the models arrows are one action each", () => {
    setKeys("models-left", ["A"]);
    expect(arrowOf(press("a", "KeyA"), MODELS_ARROWS)).toBe("ArrowLeft");
    expect(arrowOf(press("ArrowLeft", "ArrowLeft"), MODELS_ARROWS)).toBeNull();
    expect(pressed(press("ArrowDown", "ArrowDown"), "models-down")).toBe(true);
    expect(keysOf("models-right")).toEqual(["ArrowRight"]);
  });
});

describe("the interface scale is in the table", () => {
  it("refuses its keys for another action of everywhere", () => {
    expect(conflictsOf("palette", "Ctrl+-", {}).red.map((def) => def.id)).toEqual(["scale-down"]);
    expect(conflictsOf("section-home", "Ctrl+=", {}).red.map((def) => def.id)).toEqual(["scale-up"]);
  });

  it("lets canvas fit share Ctrl+0: the area's own action wins there", () => {
    const { red, yellow } = conflictsOf("canvas-fit", "Ctrl+0", {});
    expect(red).toEqual([]);
    expect(yellow.map((def) => def.id)).toContain("scale-reset");
  });
});

describe("a stored value that cannot be read", () => {
  it("is named, and reset all clears it from the browser", async () => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    localStorage.setItem("art-studio:keys", "{not json");
    const fresh = await import("../src/lib/keyStore");
    expect(fresh.currentOverrides()).toEqual({});
    fresh.resetAllKeys();
    expect(localStorage.getItem("art-studio:keys")).toBeNull();
  });
});
