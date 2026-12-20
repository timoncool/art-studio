import { act, type DragEvent as ReactDrag } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AssistantPanel from "../src/components/AssistantPanel";
import { discussImage } from "../src/components/assistant/assistantImage";
import { dragSnapshot, SNAPSHOT_DRAG } from "../src/components/assistant/imageDrag";
import { WORK_DRAG } from "../src/components/create/feedLogic";
import { useAssistantStore } from "../src/lib/assistant";
import i18n from "../src/lib/i18n";

let host: HTMLElement;
let root: Root;
const draft = "How would you improve this?";
const image = () => new File(["pixels"], "photo.png", { type: "image/png" });
const state = useAssistantStore.getState;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("createImageBitmap", async () => ({ close() {} }));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
  useAssistantStore.setState({ draft, open: true, refresh: async () => null });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<AssistantPanel onClose={() => {}} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useAssistantStore.setState(useAssistantStore.getInitialState(), true);
  vi.unstubAllGlobals();
});

function drag(target: Element, data: DataTransfer, eventType = "drop") {
  const event = new Event(eventType, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: data });
  act(() => { target.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
}
function gallery() {
  const data = new DataTransfer();
  data.setData(WORK_DRAG, "work-1");
  data.setData("text/uri-list", "https://example.invalid/not-a-link");
  return data;
}

it("claims the whole panel, shows the source, attaches a work thumbnail and removes only the attachment", () => {
  const label = host.querySelector("aside > div span")!;
  drag(label, gallery(), "dragover");
  expect(host.textContent).toContain(i18n.t("assistantDrop.gallery"));
  drag(label, gallery());
  expect(host.querySelector("form img")?.getAttribute("src")).toContain("/works/work-1/thumb");
  expect(state()).toMatchObject({ draft, attachedWorkId: "work-1", attachedImage: null });
  const remove = host.querySelector<HTMLButtonElement>('button[aria-label="' + i18n.t("assistantDrop.remove") + '"]')!;
  act(() => remove.click());
  expect(state()).toMatchObject({ draft, attachedWorkId: null, entries: [] });
  expect(fetch).not.toHaveBeenCalled();
});

it("prevents links or invalid tokens from reaching the draft or replacing an existing image", async () => {
  const area = host.querySelector("textarea")!;
  drag(area, gallery());
  const data = new DataTransfer();
  data.setData("text/uri-list", "https://example.invalid/");
  drag(area, data);
  expect(host.textContent).toContain(i18n.t("assistantDrop.invalid"));
  data.setData(SNAPSHOT_DRAG, "expired");
  await act(async () => { drag(area, data); });
  expect(state()).toMatchObject({ draft, attachedWorkId: "work-1", entries: [] });
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["file", "canvas"])("attaches %s pixels without sending or erasing typed text", async kind => {
  const data = new DataTransfer();
  if (kind === "file") data.items.add(image());
  else dragSnapshot({ dataTransfer: data, currentTarget: host } as unknown as ReactDrag, image);
  drag(host.querySelector("textarea")!, data);
  await act(async () => { await vi.waitFor(() => expect(state().attachedImage).toMatch(/^data:image/)); });
  expect(host.querySelector("form img")?.getAttribute("src")).toBe(state().attachedImage);
  expect(state()).toMatchObject({ draft, attachedWorkId: null, entries: [] });
  expect(fetch).not.toHaveBeenCalled();
});

it("never attaches a late canvas result to another discussion or overwrites a subsequent work", async () => {
  let complete!: (image: Blob) => void;
  const late = new Promise<Blob>(resolve => { complete = resolve; });
  act(() => discussImage(late));
  act(() => discussImage({ work: "last" }));
  await act(async () => { complete(image()); });
  expect(state()).toMatchObject({ draft, attachedWorkId: "last", attachedImage: null });
  await act(async () => {
    discussImage(Promise.resolve(image()));
    useAssistantStore.setState({ discussion: { id: "another", revision: 0 } });
  });
  expect(state()).toMatchObject({ draft, attachedImage: null, entries: [] });
  expect(fetch).not.toHaveBeenCalled();
});
