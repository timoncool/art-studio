import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { expect, it, vi } from "vitest";
import RunJournal from "../src/components/settings/RunJournal";
import { journalApi, type JournalLine } from "../src/lib/api";
import { JOURNAL_CHANGED } from "../src/lib/mcpBridge";
import en from "../src/locales/en.json";

vi.mock(import("../src/lib/api"), async (importOriginal) => {
  const api = await importOriginal();
  return { ...api, journalApi: { ...api.journalApi, read: vi.fn() }, subscribeToLocalJournalWrites: vi.fn(() => vi.fn()) };
});

vi.mock(import("../src/lib/mcpBridge"), async (importOriginal) => {
  const { useEffect } = await import("react");
  return {
    ...await importOriginal(),
    useChanged(event, handler) {
      useEffect(() => {
        const listener = (notice: Event) => handler((notice as CustomEvent).detail);
        window.addEventListener(event, listener);
        return () => window.removeEventListener(event, listener);
      }, [event, handler]);
    },
  };
});

const timestamp = Date.UTC(2026, 11, 3);

function record(id: number, source: JournalLine["source"], tone: JournalLine["tone"], text: string, at = timestamp): JournalLine {
  return { id, at, source, tone, verb: "", kind: "", target: "", text };
}

function pendingRead() {
  let resolve!: (lines: JournalLine[]) => void;
  const promise = new Promise<JournalLine[]>((finish) => { resolve = finish; });
  return { promise, resolve };
}

it("keeps the Activity filter intersection across live reads without repainting from a stale read", async () => {
  const initial = [
    record(1, "studio", "error", "Studio could not save"),
    record(4, "agent", "error", "Agent could not open"),
    record(2, "agent", "done", "Agent opened a project"),
    record(3, "agent", "error", "Agent could not export"),
  ];
  const latest = [
    ...initial,
    record(5, "studio", "error", "Studio could not export", timestamp + 1),
    record(6, "agent", "done", "Agent saved a project", timestamp + 1),
    record(7, "agent", "error", "Agent could not rename", timestamp + 1),
  ];
  const superseded = pendingRead();
  const current = pendingRead();
  const read = vi.mocked(journalApi.read)
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(superseded.promise)
    .mockReturnValueOnce(current.promise);

  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
    runs: [], summary: [], unreadable_lines: 0, read_error: null,
  }))));

  const clickTab = async (label: string) => {
    const tab = [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")]
      .find((button) => button.textContent === label);
    if (!tab) throw new Error(`Missing journal tab: ${label}`);
    await act(async () => tab.click());
    expect(tab.getAttribute("aria-pressed")).toBe("true");
  };
  const activityTexts = () => [...container.querySelectorAll("ul[aria-label] li p")]
    .map((message) => message.textContent);

  try {
    await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(RunJournal))));
    expect(container.textContent).toContain(en.runs.empty);
    expect(read).not.toHaveBeenCalled();

    await clickTab(en.runs.activity.title);
    expect(activityTexts()).toEqual(initial.map((line) => line.text).reverse());
    const [source, level] = container.querySelectorAll<HTMLSelectElement>("select");
    await act(async () => {
      source.value = "agent";
      source.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(activityTexts()).toEqual(["Agent could not export", "Agent opened a project", "Agent could not open"]);
    await act(async () => {
      level.value = "error";
      level.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(activityTexts()).toEqual(["Agent could not export", "Agent could not open"]);

    for (const count of [2, 3]) {
      await act(async () => {
        window.dispatchEvent(new CustomEvent(JOURNAL_CHANGED, { detail: { changed: "journal" } }));
      });
      expect(read).toHaveBeenCalledTimes(count);
      expect(read).toHaveBeenLastCalledWith(true);
    }
    await act(async () => current.resolve(latest));
    const filtered = ["Agent could not rename", "Agent could not export", "Agent could not open"];
    expect(activityTexts()).toEqual(filtered);
    expect([source.value, level.value]).toEqual(["agent", "error"]);

    await act(async () => superseded.resolve([...initial, record(8, "agent", "error", "Stale agent error")]));
    expect(activityTexts()).toEqual(filtered);

    await clickTab(en.runs.generation);
    expect(container.textContent).toContain(en.runs.empty);
    expect(activityTexts()).toEqual([]);
    for (const line of latest) expect(container.textContent).not.toContain(line.text);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
