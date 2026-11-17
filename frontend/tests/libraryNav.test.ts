import { describe, expect, it } from "vitest";
import { showInLibrary, useLibraryNav } from "../src/components/library/libraryNav";
import { useStore } from "../src/store";

describe("showing a work in the Library", () => {
  it("asks for the work, switches to the Library, and hands the work over once", () => {
    useStore.getState().setSection("create");
    showInLibrary("w1");
    expect(useStore.getState().section).toBe("library");
    expect(useLibraryNav.getState().request).toBe("w1");
    expect(useLibraryNav.getState().take()).toBe("w1");
    expect(useLibraryNav.getState().take()).toBeNull();
    expect(useLibraryNav.getState().request).toBeNull();
  });
});
