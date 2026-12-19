import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forgetEditorSource, rememberEditorSource, resumeEditorSource } from "../src/components/editor/editorReload";
import { useEditor } from "../src/components/editor/editorStore";
import { currentProjectVersion, setCurrentProjectId } from "../src/components/projects/current";
import { getCoded } from "../src/lib/api";
import { art, type Work } from "../src/lib/art";

vi.mock("../src/lib/api", () => ({ getCoded: vi.fn() }));
vi.mock("../src/lib/art", () => ({ art: { work: vi.fn() } }));

const work = { id: "w-1", project: "p-1", prompt: "never persist" } as Work;
let nav = "reload";
beforeEach(() => {
  nav = "reload";
  vi.stubGlobal("performance", { getEntriesByType: () => [{ type: nav }] });
  vi.mocked(getCoded).mockResolvedValue({ installed: true });
  vi.mocked(art.work).mockResolvedValue(work);
  setCurrentProjectId("p-1");
  useEditor.getState().open(work.id);
  rememberEditorSource(work.id, currentProjectVersion());
  useEditor.setState({ work: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  useEditor.getState().close();
  forgetEditorSource();
  setCurrentProjectId(null);
});

it("consumes only the work/project IDs once after a same-tab reload", async () => {
  expect(JSON.parse(sessionStorage.getItem("art-studio:minipaint:source-v1")!)).toEqual({ work: work.id, project: work.project });
  await resumeEditorSource();
  expect(getCoded).toHaveBeenCalledWith("/editor/status");
  expect(art.work).toHaveBeenCalledWith(work.id);
  expect(useEditor.getState()).toMatchObject({ work: work.id, recovered: true });
  useEditor.getState().close();
  await resumeEditorSource();
  expect(useEditor.getState().work).toBeNull();
});

it.each(["navigate", "back_forward", "project", "closed"])("does not fetch an unrelated source: %s", async reason => {
  if (reason === "project") setCurrentProjectId("p-2");
  else if (reason === "closed") forgetEditorSource();
  else nav = reason;
  await resumeEditorSource();
  expect(getCoded).not.toHaveBeenCalled();
  expect(useEditor.getState().work).toBeNull();
});

it("never installs missing components", async () => {
  vi.mocked(getCoded).mockResolvedValue({ installed: false });
  await resumeEditorSource();
  expect(art.work).not.toHaveBeenCalled();
  expect(useEditor.getState().work).toBeNull();
});

it.each(["missing", "denied", "wrong work", "wrong project", "switch", "close", "replace"])("rejects stale or unavailable work: %s", async reason => {
  vi.mocked(art.work).mockImplementationOnce(async () => {
    if (reason === "missing" || reason === "denied") throw new Error(reason);
    if (reason === "wrong project") return { ...work, project: "p-2" };
    if (reason === "wrong work") return { ...work, id: "w-2" };
    if (reason === "switch") { setCurrentProjectId(null); setCurrentProjectId("p-1"); }
    if (reason === "close") useEditor.getState().close();
    if (reason === "replace") useEditor.getState().open("w-3");
    return work;
  });
  await resumeEditorSource();
  expect(useEditor.getState().work).toBe(reason === "replace" ? "w-3" : null);
});
