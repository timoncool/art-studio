import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { expect, it, vi } from "vitest";
import WildcardsPanel from "../src/components/create/prompt/WildcardsPanel";
import { useWildcards } from "../src/components/create/prompt/wildcards";
import { api } from "../src/lib/api";
import { art, ArtError, type WildcardImport } from "../src/lib/art";
import en from "../src/locales/en.json";

vi.mock("../src/lib/api", async (original) => {
  const real = await original<typeof import("../src/lib/api")>();
  return { ...real, api: { ...real.api, pickFolder: vi.fn() } };
});

vi.mock("../src/lib/art", async (original) => {
  const real = await original<typeof import("../src/lib/art")>();
  return {
    ...real,
    art: { ...real.art, wildcards: vi.fn(), wildcard: vi.fn(), putWildcard: vi.fn(), deleteWildcards: vi.fn(), importWildcards: vi.fn() },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const labels = en.prompts.wildcards;

function Fixture() {
  const anchor = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={anchor} type="button">{labels.title}</button>
    <WildcardsPanel anchor={anchor} onClose={() => undefined} />
  </>;
}

it("preserves the open draft and bulk selection after an import refusal and skip retry", async () => {
  const folder = "D:/fixtures/wildcards";
  const files = [
    { file: "animal.txt", name: "animal", values: ["dog"] },
    { file: "color.txt", name: "color", values: ["red"] },
  ];
  const stored = new Map([["animal", ["cat"]]]);
  const refusal = "The fixture folder is temporarily unavailable.";
  vi.mocked(api.pickFolder).mockResolvedValueOnce({ dir: folder }).mockResolvedValueOnce({ dir: null });
  vi.mocked(art.wildcards).mockImplementation(async () => ({
    wildcards: Array.from(stored, ([name, values]) => ({ name, count: values.length })),
    total: stored.size,
  }));
  vi.mocked(art.wildcard).mockResolvedValue({ name: "animal", values: ["cat"] });
  vi.mocked(art.importWildcards)
    .mockRejectedValueOnce(new ArtError("import_not_found", refusal, {}))
    .mockImplementationOnce(async (path, conflict) => {
      expect(path).toBe(folder);
      expect(conflict).toBe("skip");
      const report: WildcardImport = { created: [], replaced: [], skipped: [], renamed: [], failed: [], ignored: [] };
      for (const entry of files) {
        if (stored.has(entry.name)) {
          report.skipped.push(entry.name);
        } else {
          stored.set(entry.name, entry.values);
          report.created.push(entry.name);
        }
      }
      return report;
    });

  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const mount = document.body.appendChild(document.createElement("div"));
  const root = createRoot(mount);
  const button = (label: string) => {
    const match = Array.from(document.querySelectorAll("button")).find((item) => item.textContent === label);
    if (!match) throw new Error(`Button not found: ${label}`);
    return match;
  };

  try {
    await act(async () => {
      root.render(<I18nextProvider i18n={i18n}><Fixture /></I18nextProvider>);
      await useWildcards.getState().load();
    });
    await act(async () => document.querySelector<HTMLButtonElement>(".wc-name")!.click());
    const selected = document.querySelector<HTMLInputElement>(`input[aria-label="${i18n.t("prompts.wildcards.select", { name: "animal" })}"]`)!;
    const draft = document.querySelector("textarea")!;
    act(() => {
      selected.click();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(draft, "cat\nfox");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(useWildcards.getState().draft.text).toBe("cat\nfox");

    const picker = button(labels.pickFolder);
    picker.focus();
    await act(async () => picker.click());
    await act(async () => picker.click());
    expect(document.querySelector<HTMLInputElement>(".wc-import input")?.value).toBe(folder);
    expect(stored).toEqual(new Map([["animal", ["cat"]]]));
    expect(art.importWildcards).not.toHaveBeenCalled();
    await act(async () => button(labels.importRun).click());
    expect(document.querySelector(".wc-import [role=alert]")?.textContent).toContain(refusal);
    expect(stored).toEqual(new Map([["animal", ["cat"]]]));
    expect(draft.value).toBe("cat\nfox");
    expect(selected.checked).toBe(true);

    await act(async () => button(en.create.prompt.retry).click());
    expect(vi.mocked(art.importWildcards).mock.calls).toEqual([[folder, "skip"], [folder, "skip"]]);
    expect(document.querySelector(".wc-report")?.textContent).toBe(i18n.t("prompts.wildcards.imported", {
      created: 1, replaced: 0, skipped: 1, renamed: 0, failed: 0, ignored: 0,
    }));
    expect(stored).toEqual(new Map([["animal", ["cat"]], ["color", ["red"]]]));
    expect(document.querySelector("textarea")).toBe(draft);
    expect(draft.value).toBe("cat\nfox");
    expect(selected.isConnected && selected.checked).toBe(true);
    expect(art.putWildcard).not.toHaveBeenCalled();
    expect(art.deleteWildcards).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    mount.remove();
    useWildcards.setState(useWildcards.getInitialState(), true);
  }
});
