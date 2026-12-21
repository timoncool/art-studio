import { expect, it, vi } from "vitest";
import { useLibraryBatch } from "../src/components/library/librarySearch";
import { transferImages } from "../src/components/create/imageTransfer";
import { rememberFormat } from "../src/lib/workExport";

vi.mock("../src/components/create/imageTransfer", () => ({ transferImages: vi.fn() }));

it("downloads a single work through the selected export endpoint, not the canvas preview", async () => {
  try {
    for (const format of ["png", "original"] as const) {
      rememberFormat(format);
      await useLibraryBatch.getState().save(["abc"]);
      const original = format === "original";
      expect(transferImages).toHaveBeenLastCalledWith([{
        name: original ? "abc" : "abc.png", original, work: "abc",
        source: expect.stringContaining("/works/abc/file?" + (original ? "original=true" : "format=png")),
      }]);
    }
  } finally {
    localStorage.removeItem("art.export.format");
  }
});
