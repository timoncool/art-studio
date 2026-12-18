import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { art, type IndexedWork } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { fromWorks, shownOf } from "../src/components/create/taskViews";
import { useGalleryPeek } from "../src/components/create/GalleryPeek";
import { openGalleryWork } from "../src/components/create/openGalleryWork";
import "../src/lib/i18n";

const picture = (n: number): IndexedWork => ({
  id: "w" + n, task: "run", n, created_at: 1717171700 + n, width: 640, height: 480, prompt: "mountain lake",
  operation: "create", model: "mock", seed: n, parent: null, favorite: false, disliked: false,
});
const saved = useCreate.getState();
const feed = useFeed.getState();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useCreate.setState({ tasks: fromWorks([picture(2)]), activeTask: "run", activeUnit: 0, prompt: "new draft" });
});
afterEach(() => {
  useCreate.setState(saved, true);
  useFeed.setState(feed, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("loads neighbors from every page and preserves the draft and the clicked picture", async () => {
  vi.spyOn(art, "works").mockResolvedValueOnce({ works: [picture(3), picture(2)], next: 2 })
    .mockResolvedValueOnce({ works: [picture(1)], next: null });
  await openGalleryWork(picture(2));
  const state = useCreate.getState();
  expect(state.prompt).toBe("new draft");
  expect(shownOf(state).unit?.work).toBe("w2");
  expect(shownOf(state).task?.units.map(u => u.work)).toEqual(["w1", "w2", "w3"]);
});

it("reports a failed series lookup without clearing the selected picture", async () => {
  vi.spyOn(art, "works").mockRejectedValueOnce(new Error("offline"));
  await openGalleryWork(picture(2));
  expect(useFeed.getState().notice?.detail).toBe("offline");
  expect(shownOf(useCreate.getState()).unit?.work).toBe("w2");
});

it("opens a larger preview with metadata on pointer entry and dismisses it with Escape", () => {
  function Tile() {
    const { events, preview } = useGalleryPeek();
    return <><button {...events(picture(2))} />{preview}</>;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<Tile />));
    act(() => { host.querySelector("button")!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })); });
    const tip = document.body.querySelector("[role=tooltip]");
    expect(tip?.textContent).toContain("640 × 480");
    expect(tip?.textContent).toContain("mountain lake");
    expect(tip?.querySelector("time")?.dateTime).toBe(new Date(picture(2).created_at * 1000).toISOString());
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(document.body.querySelector("[role=tooltip]")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
