import { describe, expect, it } from "vitest";
import { buildFolders } from "../src/components/library/foldersLogic";
import type { WorkSummary } from "../src/lib/art";

const work = (id: string, created_at: number, prompt: string): WorkSummary => ({
  id, created_at, width: 512, height: 512, prompt, operation: "create", model: "m", seed: 1,
  parent: null, task: null, favorite: false, disliked: false,
});

describe("buildFolders", () => {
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
