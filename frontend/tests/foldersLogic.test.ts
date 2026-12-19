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

  it("names blank prompts with the fallback", () => {
    const day = Math.floor(new Date(2026, 11, 19, 12, 0, 0).getTime() / 1000);
    const folders = buildFolders([work("a", day, "")], "No description");
    expect(folders).toHaveLength(1);
    expect(folders[0].name).toBe("No description");
  });
});
