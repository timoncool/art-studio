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
import i18n from "../src/lib/i18n";
import { PictureContext } from "../src/components/create/PictureMenu";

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

it("rejects stale neighbours and failures when the same tile is opened again", async () => {
  let next!: (value: Awaited<ReturnType<typeof art.works>>) => void;
  let fail!: (error: Error) => void;
  const old = vi.spyOn(art, "works")
    .mockImplementationOnce(() => new Promise(resolve => { next = resolve; }))
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce({ works: [picture(3), picture(2), picture(1)], next: null });
  const first = openGalleryWork(picture(2));
  await vi.waitFor(() => expect(old).toHaveBeenCalledTimes(1));
  const second = openGalleryWork(picture(2));
  await vi.waitFor(() => expect(old).toHaveBeenCalledTimes(2));
  next({ works: [picture(2), picture(1)], next: null });
  await first;
  expect(shownOf(useCreate.getState()).task?.units).toHaveLength(1);
  await openGalleryWork(picture(2));
  fail(new Error("stale"));
  await second;
  expect(useFeed.getState().notice?.detail).not.toBe("stale");
  expect(shownOf(useCreate.getState()).task?.units.map(u => u.work)).toEqual(["w1", "w2", "w3"]);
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
    const outer = vi.fn();
    host.addEventListener("keydown", outer);
    const press = () => act(() => {
      host.querySelector("button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    press();
    expect(outer).not.toHaveBeenCalled();
    press();
    expect(outer).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector("[role=tooltip]")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("uses the quick tile's metadata and reversible marks even when the old feed has no such picture", async () => {
  const far = { ...picture(199), task: "outside", prompt: "far beyond the first page", width: 968, height: 1232 };
  vi.spyOn(art, "works").mockResolvedValue({ works: [far], next: null,
    facets: { total: 1, model: [], operation: [], project: [], favorite: [], disliked: [] } });
  vi.stubGlobal("fetch", () => new Promise<Response>(() => {}));
  const mark = vi.spyOn(art, "markWork")
    .mockResolvedValueOnce({ favorite: false, kept: false, disliked: true })
    .mockResolvedValueOnce({ favorite: false, kept: false, disliked: false });
  const remove = vi.spyOn(art, "deleteWork");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<><GenerationGallery projectId={null} tasks={[]} /><PictureContext /></>));
    const tile = host.querySelector<HTMLButtonElement>(".cr-tile-image")!;
    const press = (key: string) => act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
    const open = () => {
      act(() => tile.focus());
      press("ContextMenu");
      return host.querySelector<HTMLElement>(".cr-context")!;
    };
    const action = (label: string) => Array.from(open().querySelectorAll("button")).find(b => b.textContent === label)!;
    const dense = host.querySelector<HTMLButtonElement>(".cr-tile-more")!;
    act(() => dense.click());
    expect(host.querySelectorAll(".cr-context [role=menuitemcheckbox]")).toHaveLength(3);
    press("Escape");
    expect(document.activeElement).toBe(dense);
    const menu = open();
    const reviews = menu.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]');
    expect(reviews).toHaveLength(3);
    expect(document.activeElement).toBe(reviews[0]);
    press("ArrowDown");
    expect(document.activeElement).toBe(reviews[1]);
    press("Escape");
    expect(document.activeElement).toBe(tile);
    expect(menu.isConnected).toBe(false);
    for (const key of ["seed", "size", "promptOnly"] as const) {
      const item = action(i18n.t(`create.feed.menu.${key}`));
      act(() => item.click());
    }
    expect(useCreate.getState()).toMatchObject({ seed: "199", prompt: far.prompt, exactSize: { width: 968, height: 1232 } });
    const discard = action(i18n.t("libraryReview.disliked"));
    await act(async () => discard.click());
    const restore = action(i18n.t("libraryReview.restore"));
    expect(restore.getAttribute("aria-checked")).toBe("true");
    await act(async () => restore.click());
    expect(mark.mock.calls).toEqual([[far.id, { disliked: true }], [far.id, { disliked: false }]]);
    expect(remove).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("corrects an older neighbour appended out of order even when the series length has not changed", async () => {
  const [task] = fromWorks([picture(1), picture(3), picture(2)]);
  useCreate.setState({ tasks: [task], activeTask: task.id, activeUnit: 2 });
  vi.spyOn(art, "works").mockResolvedValueOnce({ works: [picture(3), picture(2)], next: 2 })
    .mockResolvedValueOnce({ works: [picture(2), picture(1)], next: null });
  await openGalleryWork(picture(1), true);
  expect(shownOf(useCreate.getState()).task?.units.map(unit => unit.work)).toEqual(["w1", "w2", "w3"]);
  expect(useCreate.getState()).toMatchObject({ viewing: "w1", activeUnit: 0, prompt: "new draft" });
});

it("keeps the preview above or below a tile on narrow screens and removes it when the tile disappears", () => {
  function List({ visible }: { visible: boolean }) {
    const { events, preview } = useGalleryPeek();
    return <>{visible && <button {...events(picture(1))} />}{preview}</>;
  }
  vi.stubGlobal("innerWidth", 340);
  vi.stubGlobal("innerHeight", 660);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<List visible />));
    const tile = host.querySelector("button")!;
    vi.spyOn(tile, "getBoundingClientRect").mockReturnValue(new DOMRect(90, 50, 160, 140));
    act(() => { tile.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })); });
    const tip = document.body.querySelector<HTMLElement>("[role=tooltip]")!;
    expect(Number.parseFloat(tip.style.top)).toBeGreaterThan(190);
    act(() => root.render(<List visible={false} />));
    expect(tip.isConnected).toBe(false);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
