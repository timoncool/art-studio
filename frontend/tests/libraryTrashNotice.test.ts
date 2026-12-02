import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LibraryTrashNotice from "../src/components/library/LibraryTrashNotice";
import { createLibraryTrash } from "../src/components/library/libraryTrash";
import en from "../src/locales/en.json";

let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount() {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const deleteWork = vi.fn<(id: string, keepalive: boolean) => Promise<unknown>>().mockResolvedValue(undefined);
  const onDeleted = vi.fn<(ids: string[]) => void>();
  const store = createLibraryTrash({ deleteWork, onDeleted });
  const beforeAction = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(I18nextProvider, { i18n },
    createElement(LibraryTrashNotice, { store, beforeAction }))));
  return { store, i18n, deleteWork, onDeleted, beforeAction };
}

const click = (button: HTMLButtonElement) => act(async () => button.click());

describe("library trash notice", () => {
  it("renders nothing without pending or failed works", async () => {
    await mount();
    expect(host.childElementCount).toBe(0);
  });

  it("announces pending works and calls the focus hook before undo", async () => {
    const { store, i18n, beforeAction, deleteWork } = await mount();
    beforeAction.mockImplementation(() => { expect(store.getState().pending).toEqual(["one", "two"]); });
    act(() => store.getState().remove(["one", "two"]));
    expect(host.querySelector('[role="status"]')?.textContent).toBe(i18n.t("create.feed.deleted", { count: 2 }));
    const undo = host.querySelector("button")!;
    expect(undo.textContent).toBe(i18n.t("create.feed.undo"));
    await click(undo);
    expect(beforeAction).toHaveBeenCalledTimes(1);
    expect(store.getState().pending).toEqual([]);
    expect(host.childElementCount).toBe(0);
    await act(async () => vi.advanceTimersByTimeAsync(6500));
    expect(deleteWork).not.toHaveBeenCalled();
  });

  it("removes undo when the timer starts sending and clears the notice on success", async () => {
    const { store, deleteWork, onDeleted } = await mount();
    let finish!: () => void;
    deleteWork.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
    act(() => store.getState().remove(["one"]));
    expect(host.querySelector("button")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(6500));
    expect(store.getState().hidden).toEqual(["one"]);
    expect(host.childElementCount).toBe(0);
    await act(async () => { finish(); });
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith(["one"]);
    expect(host.childElementCount).toBe(0);
  });

  it("announces only the failed count and calls the focus hook before retrying the refused work", async () => {
    const { store, i18n, beforeAction, deleteWork } = await mount();
    deleteWork.mockRejectedValueOnce(new Error("private server detail"));
    await act(async () => {
      store.getState().remove(["one", "two"]);
      await store.getState().flush();
    });
    beforeAction.mockImplementation(() => { expect(store.getState().failure?.ids).toEqual(["one"]); });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(i18n.t("create.feed.deleteFailed", { count: 1 }));
    expect(host.textContent).not.toContain("private server detail");
    expect(host.querySelectorAll("button")).toHaveLength(1);
    const retry = host.querySelector("button")!;
    expect(retry.textContent).toBe(i18n.t("create.search.retry"));
    await click(retry);
    expect(beforeAction).toHaveBeenCalledTimes(1);
    expect(deleteWork.mock.calls).toEqual([["one", false], ["two", false], ["one", false]]);
    expect(host.childElementCount).toBe(0);
  });
});
