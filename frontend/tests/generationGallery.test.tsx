import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { art, type IndexedWork } from "../src/lib/art";
import { useCreate } from "../src/components/create/createStore";
import { useFeed } from "../src/components/create/feedStore";
import { fromWorks, shownOf } from "../src/components/create/taskViews";
import GenerationGallery from "../src/components/create/GenerationGallery";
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

it("restores density and navigates between rows, the last tile and the search field", async () => {
  const key = "art-studio:quick-gallery-columns";
  localStorage.setItem(key, "2");
  vi.spyOn(art, "works").mockResolvedValue({ works: [4, 3, 2, 1].map(picture), next: null,
    facets: { total: 4, model: [], operation: [], project: [], favorite: [], disliked: [] } });
  vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<GenerationGallery projectId={null} tasks={[]} />));
    const tiles = host.querySelectorAll<HTMLButtonElement>(".cr-tile-image");
    expect(tiles).toHaveLength(4);
    expect(host.querySelector<HTMLInputElement>(".cr-density input")?.value).toBe("2");
    act(() => tiles[0].focus());
    const press = (key: string) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    press("ArrowDown");
    expect(document.activeElement).toBe(tiles[2]);
    press("End");
    expect(document.activeElement).toBe(tiles[3]);
    press("Home");
    press("ArrowUp");
    expect(document.activeElement).toBe(host.querySelector("input"));
    press("ArrowDown");
    expect(document.activeElement).toBe(tiles[0]);
    const tip = document.body.querySelector("[role=tooltip]");
    expect(tip).not.toBeNull();
    expect(tiles[0].getAttribute("aria-describedby")).toBe(tip?.id);
    press("ContextMenu");
    expect(useFeed.getState().context?.work).toBe("w4");
    expect(document.body.querySelector("[role=tooltip]")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    localStorage.removeItem(key);
  }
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

it("opens the chosen picture in its own series rather than the previously selected series", async () => {
  const other = { ...picture(4), task: "other" };
  useCreate.setState({ tasks: fromWorks([picture(2), other]), viewingCompare: true });
  vi.spyOn(art, "works").mockResolvedValueOnce({ works: [other], next: null });
  await openGalleryWork(other, true);
  expect(useCreate.getState()).toMatchObject({ activeTask: "other", viewing: "w4", viewingCompare: false, prompt: "new draft" });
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
