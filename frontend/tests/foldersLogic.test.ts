import { describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import LibraryFolders from "../src/components/library/LibraryFolders";
import en from "../src/locales/en.json";
import { diskFolders, buildFolders } from "../src/components/library/foldersLogic";
import type { WorkSummary } from "../src/lib/art";

const work = (id: string, created_at: number, prompt: string): WorkSummary => ({
  id, created_at, width: 512, height: 512, prompt, operation: "create", model: "m", seed: 1,
  parent: null, task: null, favorite: false, disliked: false,
});

describe("buildFolders", () => {
  it("uses the real directory over dates, deduplicates repeated pages and includes empty disk folders", () => {
    const a = { ...work("first", 800000, "lake"), folder: "Пейзажи" };
    const b = { ...work("second", 10000, "garden"), folder: "Пейзажи" };
    const c = { ...work("third", 10000, "garden"), folder: "2026-11-11" };
    const folders = diskFolders([a, b, c, a, work("legacy", 10000, "lake")], "Root", ["Пейзажи", "Empty"]);
    expect(folders.map(item => [item.name, item.covers])).toEqual([
      ["Пейзажи", ["first", "second"]], ["2026-11-11", ["third"]], ["Root", ["legacy"]], ["Empty", []],
    ]);
  });

  it("keeps variations of one concept in one folder and starts a new folder on a concept change", () => {
    const day = Math.floor(new Date(2026, 11, 19, 12, 0, 0).getTime() / 1000);
    const folders = buildFolders([
      work("a", day, "lighthouse man in long coat"),
      work("b", day - 60, "lighthouse woman in long coat"),
      work("c", day - 120, "red fox running in snow"),
      work("d", day - 86400, "lighthouse man in long coat"),
    ], "No description");
    expect(folders.map((folder) => [folder.date, folder.name, folder.works.length])).toEqual([
      ["2026-12-19", "Lighthouse man in long coat", 2],
      ["2026-12-19", "Red fox running in snow", 1],
      ["2026-12-18", "Lighthouse man in long coat", 1],
    ]);
    expect(folders[0].covers).toEqual(["a", "b"]);
  });

  it("keeps a Russian subject across page boundaries, repeated ids and many new characters", () => {
    const day = new Date(2026, 11, 19, 12).getTime() / 1000;
    const first = work("first", day, "Рыбак, маяк и море");
    const initial = buildFolders([first], "Без названия")[0];
    const people = ["Моряк", "Девушка", "Мужчина", "Ребёнок", "Путник", "Девочка", "Певец"];
    const next = people.map((person, i) => work(person, day - i - 1, person + ", маяк и море"));
    const pages = buildFolders([first, first, ...next, work("x", day, "Город в джунглях")], "Без названия");
    const group = pages.find(folder => folder.key === initial.key)!;
    expect(group.name).toBe(initial.name);
    expect(group.works.map(w => w.id)).toEqual(["first", ...people]);
    expect(pages).toHaveLength(2);
  });

  it("ignores Ideogram keys, positions and shared style metadata in labels and topics", () => {
    const caption = (scene: string, background: string) => JSON.stringify({
      high_level_description: scene,
      style_description: { medium: "cinematic watercolor", lighting: "warm sunrise" },
      compositional_deconstruction: { background, elements: [{ type: "object", desc: "дерево", bbox: [1, 1, 100, 100] }] },
    });
    const day = new Date(2026, 11, 19, 12).getTime() / 1000;
    const folders = buildFolders([
      work("a", day, caption("Лесная тропа", "холм")),
      work("b", day - 1, "Лесная тропа"),
      work("c", day - 2, caption("Космический корабль", "звёзды")),
      work("d", day - 3, caption("", "река")),
    ], "Без названия");
    expect(folders.map(f => f.name)).toEqual(["Лесная тропа", "Космический корабль", "Река дерево"]);
    expect(folders[0].covers).toEqual(["a", "b"]);
  });

  it("retains the representative across a same-second page boundary in n DESC order", () => {
    const day = new Date(2026, 11, 19, 12).getTime() / 1000;
    const first = { ...work("z", day, "Рыбак у реки"), n: 122 };
    const older = { ...work("a", day, "Рыбак у реки"), n: 121 };
    const before = buildFolders([first], "Untitled")[0];
    const after = buildFolders([first, older], "Untitled")[0];
    expect(after.key).toBe(before.key);
    expect(after.covers).toEqual(["z", "a"]);
  });

  it("preserves lettering in the fallback name of a structured prompt", () => {
    const prompt = JSON.stringify({
      compositional_deconstruction: {
        background: "", elements: [{ type: "text", desc: "Title", text: "ORBIT" }],
      },
    });
    expect(buildFolders([work("a", 1000, prompt)], "Untitled")[0].name).toBe("Title ORBIT");
  });

  it("names blank prompts with the fallback", () => {
    const day = Math.floor(new Date(2026, 11, 19, 12, 0, 0).getTime() / 1000);
    const folders = buildFolders([work("a", day, "")], "No description");
    expect(folders).toHaveLength(1);
    expect(folders[0].name).toBe("No description");
  });
});

it("returns focus to the regrouped folder when a newer cover replaces the opener", async () => {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const day = new Date(2026, 11, 19, 12).getTime() / 1000;
  const first = work("original", day, "lighthouse");
  const replacement = work("replacement", day + 1, first.prompt);
  const unrelated = work("other", day + 2, "sunflower");
  const render = async (works: WorkSummary[]) => act(async () => {
    root.render(createElement(I18nextProvider, { i18n }, createElement(LibraryFolders, {
      works, thumbWidth: 96, blurMature: true, onOpenWork: vi.fn(),
    })));
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await render([first]);
    act(() => host.querySelector<HTMLButtonElement>(".lb-folder-card")!.click());
    await render([unrelated, replacement, first]);
    expect(host.querySelectorAll(".lb-folder-works button")).toHaveLength(2);
    act(() => host.querySelector<HTMLButtonElement>(".lb-folders-head button")!.click());
    const destination = host.querySelector('[data-folder$="#replacement"]');
    expect(destination).not.toBeNull();
    expect(document.activeElement).toBe(destination);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
