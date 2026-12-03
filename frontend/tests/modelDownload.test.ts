import { describe, expect, it } from "vitest";
import type { DownloadJob, SetupComponent } from "../src/lib/api";
import { componentsOf, isNotInstalled, jobOf, missingFor, percentOf, unavailableKey } from "../src/components/create/modelDownload";
import en from "../src/locales/en.json";

const part = (id: string, size: number, installed: boolean, bytesOnDisk = 0): SetupComponent => ({
  id, name: id, purpose: "", requirement: "optional", delivery: "download",
  installed, size, bytesOnDisk, spaceNeeded: size - bytesOnDisk, missing: [],
});
const status = { components: [part("a", 100, true, 100), part("b", 300, false), part("c", 50, false, 20)] };
const job = (patch: Partial<DownloadJob>) => ({ id: "j", ids: ["b"], status: "downloading", phase: "download", downloaded: 0, total: 0, speedBps: 0, waitingS: 0, parts: [], startedAt: 0, updatedAt: 0, ...patch }) as DownloadJob;

describe("model download", () => {
  it("lists the missing components and the size still to download", () => {
    expect(missingFor({ components: ["a", "b", "c"] }, status)).toEqual({
      kind: "missing", ids: ["b", "c"], requiredIds: ["a", "b", "c"], total: 350, bytes: 330, space: 330, vram: 0,
    });
  });

  it("distinguishes a ready card from missing status and unknown components", () => {
    expect(missingFor({ components: ["b"] }, null)).toEqual({ kind: "unresolved", ids: [], issues: [{ reason: "status" }] });
    expect(missingFor({ components: [] }, status)).toEqual({ kind: "ready", ids: [], bytes: 0 });
    expect(missingFor({ components: ["zzz"] }, status)).toEqual({
      kind: "unresolved", ids: [], issues: [{ reason: "unknownPart", id: "zzz" }],
    });
  });

  it("reads a card without the components field as an empty list", () => {
    const old = {} as { components: string[] };
    expect(componentsOf(old)).toEqual([]);
    expect(missingFor(old, status)).toEqual({ kind: "unresolved", ids: [], issues: [{ reason: "components" }] });
    expect(jobOf(old, job({}))).toBeNull();
  });

  it("recognises the not installed card by its code", () => {
    expect(isNotInstalled({ unavailable: { code: "not_installed", detail: "x" } })).toBe(true);
    expect(isNotInstalled({ unavailable: { code: "engine_library_missing", detail: "x" } })).toBe(false);
    expect(isNotInstalled({ unavailable: null })).toBe(false);
  });

  it("picks the reason text by code, with a generic fallback", () => {
    expect(unavailableKey("engine_library_missing")).toBe("create.unavailable.engine_library_missing");
    expect(unavailableKey("engine_library_failed")).toBe("create.unavailable.engine_library_failed");
    expect(unavailableKey("engine_version_unknown")).toBe("create.unavailable.engine_version_unknown");
    expect(unavailableKey("something_new")).toBe("create.unavailable.other");
    for (const code of ["engine_library_missing", "engine_library_failed", "engine_version_unknown", "other"]) {
      expect(Object.keys(en.create.unavailable)).toContain(code);
    }
  });

  it("matches the running job to the card by components and measures its share", () => {
    const card = { components: ["b", "c"] };
    expect(jobOf(card, job({ ids: ["x"] }))).toBeNull();
    const own = job({ ids: ["c"], total: 1000, downloaded: 500, parts: [{ id: "b", done: 100, total: 300 }, { id: "z", done: 9, total: 9 }, { id: "c", done: 50, total: 100 }] });
    expect(jobOf(card, own)).toBe(own);
    expect(percentOf(card, own)).toBeCloseTo(37.5);
    expect(percentOf(card, job({ total: 200, downloaded: 50 }))).toBe(25);
  });
});
