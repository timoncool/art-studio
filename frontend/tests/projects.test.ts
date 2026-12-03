import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ModelCard } from "../src/lib/art";
import i18n from "../src/lib/i18n";
import { JOBS_CHANGED, QUEUE_CHANGED, WORKS_CHANGED } from "../src/lib/mcpBridge";
import type { Project, ProjectSummary } from "../src/lib/projectsApi";
import { useStore } from "../src/store";
import { useCreate, type TaskView, type UnitView } from "../src/components/create/createStore";
import { makeDefault } from "../src/components/create/form/actions";
import { useKept } from "../src/components/create/form/kept";
import { changedFields } from "../src/components/create/form/settings";
import { useFeed } from "../src/components/create/feedStore";
import HomeScreen from "../src/components/home/HomeScreen";
import { createAutosave, type SaveOutcome, type SaveStatus } from "../src/components/projects/autosave";
import { currentProjectId } from "../src/components/projects/current";
import { usePromptHistory } from "../src/components/projects/historyStore";
import { continueCards, grouped, modeKicker, nameFromPrompt, nameMatches, ringOf, stepOver, switcherRows } from "../src/components/projects/projectsLogic";
import { AUTOSAVE_MS, formOf, inProject, useProjects } from "../src/components/projects/projectStore";
import ProjectsPage from "../src/components/projects/ProjectsPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const summary = (id: string, change: Partial<ProjectSummary> = {}): ProjectSummary => ({
  id, name: id, created_at: 1, opened_at: 1, changed_at: 1, pinned: false, revision: 1, boards: 0, group: "earlier", running: 0, ...change,
});

describe("the list of projects as the page and Home arrange it", () => {
  const listed = [
    summary("pin", { group: "pinned", pinned: true }),
    summary("now2", { group: "today" }), summary("now", { group: "today" }),
    summary("wk", { group: "week" }),
    summary("old", { group: "earlier" }), summary("bad", { group: "earlier", broken: { code: "project_bad_json", detail: "not json" } }),
  ];

  it("keeps the service's groups in their order and its order inside each, and leaves an empty group out", () => {
    const groups = grouped(listed);
    expect(groups.map((one) => one.group)).toEqual(["pinned", "today", "week", "earlier"]);
    expect(groups[1].items.map((one) => one.id)).toEqual(["now2", "now"]);
    expect(grouped(listed.filter((one) => one.group !== "week")).map((one) => one.group)).toEqual(["pinned", "today", "earlier"]);
    expect(grouped([])).toEqual([]);
  });

  it("puts the project to continue first on Home and leaves out those that do not open", () => {
    expect(continueCards(listed, "wk").map((one) => one.id)).toEqual(["wk", "pin", "now2", "now", "old"]);
    expect(continueCards(listed, null, 2).map((one) => one.id)).toEqual(["pin", "now2"]);
    expect(continueCards(listed, "bad")[0].id).toBe("pin");
  });

  it("keeps Home's Continue cards the most recent whatever sort the projects page asked the list in", () => {
    const byName = [
      summary("moon", { group: "pinned", pinned: true, opened_at: 5 }),
      summary("apple", { opened_at: 1 }), summary("kite", { opened_at: 9 }), summary("zebra", { opened_at: 7 }),
    ];
    expect(continueCards(byName, null).map((one) => one.id)).toEqual(["moon", "kite", "zebra", "apple"]);
    expect(continueCards(byName, "apple").map((one) => one.id)).toEqual(["apple", "moon", "kite", "zebra"]);
  });

  it("names the kicker by the run mode", () => {
    expect([modeKicker("local"), modeKicker("cloud"), modeKicker("mixed"), modeKicker(undefined)]).toEqual(["local", "cloud", "mixed", "local"]);
  });
});

describe("the Ctrl+P switcher", () => {
  const projects = [
    summary("a", { name: "Red Harbour", group: "pinned", pinned: true }),
    summary("b", { name: "Blue harbour night", running: 2 }),
    summary("c", { name: "Kites" }),
    summary("d", { name: "damaged1", broken: { code: "project_bad_json", detail: "not json" } }),
    summary("e", { name: "Harbour sketches" }),
  ];

  it("lists the projects being made first, then the rest in the service's order with the broken ones last", () => {
    const rows = switcherRows(projects, "");
    expect(rows.map((row) => [row.project.id, row.part])).toEqual([["b", "open"], ["a", "recent"], ["c", "recent"], ["e", "recent"], ["d", "recent"]]);
  });

  it("narrows by every typed word whatever the case, and cuts the recent ones at the limit", () => {
    expect(switcherRows(projects, "HARBOUR").map((row) => row.project.id)).toEqual(["b", "a", "e"]);
    expect(switcherRows(projects, "harbour  night").map((row) => row.project.id)).toEqual(["b"]);
    expect(switcherRows(projects, "zebra")).toEqual([]);
    expect(switcherRows(projects, "", 3).map((row) => row.project.id)).toEqual(["b", "a", "c"]);
    expect(nameMatches("Red Harbour", " ")).toBe(true);
  });

  it("steps over a row that cannot be picked and stops at the ends", () => {
    const blocked = [false, true, false, true];
    expect(stepOver(blocked, 0, 1)).toBe(2);
    expect(stepOver(blocked, 2, 1)).toBe(2);
    expect(stepOver(blocked, 2, -1)).toBe(0);
    expect(stepOver(blocked, 0, -1)).toBe(0);
  });

  it("shows a percent only for pictures this window follows", () => {
    const tasks = [
      { project: "b", units: [{ status: "running", pct: 60 }, { status: "queued", pct: 0 }, { status: "done", pct: 100 }] },
      { project: "c", units: [{ status: "running", pct: 90 }] },
    ];
    expect(ringOf("b", tasks)).toBe(30);
    expect(ringOf("a", tasks)).toBeNull();
    expect(ringOf("b", [{ project: "b", units: [{ status: "done", pct: 100 }] }])).toBeNull();
  });

  it("names a project after its prompt, cut at a word", () => {
    expect(nameFromPrompt("  a red   kite\nover the sea ")).toBe("a red kite over the sea");
    const long = nameFromPrompt("portrait of an old fisherman, weathered face, soft overcast light, 85 mm lens, film grain");
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long).toBe("portrait of an old fisherman, weathered face, soft overcast");
    expect(nameFromPrompt("   ")).toBe("");
  });
});

describe("the autosave", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const saver = (answer: (value: { n: number }) => SaveOutcome | Promise<SaveOutcome>) => {
    const sent: number[] = [];
    const seen: [SaveStatus, string | null][] = [];
    const made = createAutosave<{ n: number }>({
      delay: 500,
      save: async (value) => { sent.push(value.n); return answer(value); },
      onStatus: (status, reason) => seen.push([status, reason]),
    });
    return { made, sent, seen };
  };

  it("saves half a second after the last change, once, and says so", async () => {
    const { made, sent, seen } = saver(() => ({ kind: "saved" }));
    made.reset({ n: 0 });
    made.touch({ n: 1 });
    await vi.advanceTimersByTimeAsync(300);
    made.touch({ n: 2 });
    await vi.advanceTimersByTimeAsync(499);
    expect(sent).toEqual([]);
    expect(made.status()).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([2]);
    expect(made.status()).toBe("saved");
    expect(seen.map(([status]) => status)).toEqual(["saved", "pending", "saving", "saved"]);
  });

  it("does not send a value that is what was saved last", async () => {
    const { made, sent } = saver(() => ({ kind: "saved" }));
    made.reset({ n: 1 });
    made.touch({ n: 2 });
    made.touch({ n: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual([]);
    expect(made.status()).toBe("saved");
  });

  it("keeps one save in flight and sends the change made meanwhile after it", async () => {
    let release: (outcome: SaveOutcome) => void = () => {};
    const { made, sent } = saver((value) => (value.n === 1 ? new Promise<SaveOutcome>((resolve) => { release = resolve; }) : { kind: "saved" }));
    made.reset({ n: 0 });
    made.touch({ n: 1 });
    await vi.advanceTimersByTimeAsync(500);
    made.touch({ n: 2 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([1]);
    release({ kind: "saved" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([1, 2]);
    expect(made.status()).toBe("saved");
  });

  it("stops at a conflict, keeps the draft and sends nothing until it is reset", async () => {
    const { made, sent } = saver(() => ({ kind: "conflict" }));
    made.reset({ n: 0 });
    made.touch({ n: 1 });
    await vi.advanceTimersByTimeAsync(500);
    expect(made.status()).toBe("conflict");
    made.touch({ n: 2 });
    await vi.advanceTimersByTimeAsync(5000);
    await made.flush();
    expect(sent).toEqual([1]);
    expect(made.draft()).toEqual({ n: 2 });
    made.reset({ n: 7 });
    expect([made.status(), made.draft()]).toEqual(["saved", null]);
  });

  it("names why a save failed and tries again on a flush", async () => {
    let fail = true;
    const { made, sent, seen } = saver(() => (fail ? { kind: "failed", reason: "disk is full" } : { kind: "saved" }));
    made.reset({ n: 0 });
    made.touch({ n: 1 });
    await vi.advanceTimersByTimeAsync(500);
    expect(seen[seen.length - 1]).toEqual(["failed", "disk is full"]);
    fail = false;
    await made.flush();
    expect(sent).toEqual([1, 1]);
    expect(made.status()).toBe("saved");
  });
});

const card: ModelCard = {
  id: "m", name: "Model", engine: "mock", engine_name: "Mock", family: "f", place: "local", unavailable: null, components: [],
  caps: { create: true, refine: false, mask: "none", edit_by_words: false, references: 0, lora: false, negative_prompt: true, preview: false, cancel: true, upscale: true },
  defaults: { width: 1024, height: 1024, steps: 20, guidance: null, sampler: null, scheduler: null },
  size: { min_side: 256, max_side: 2048, multiple: 16, max_pixels: 1024 * 1024 }, params: [],
};

const project = (id: string, change: Partial<Project> = {}): Project => ({
  id, version: 1, name: `Project ${id}`, created_at: 1, opened_at: 2, changed_at: 2, pinned: false, settings: {}, prompt_history: [], boards: [], revision: 1, author: "api", ...change,
});

type Call = { method: string; path: string; body: Record<string, unknown> | null; rev: string | null };

/** A stand-in for the service: the projects it holds, what it was asked, and how it answers the next saves. */
function service(projects: Record<string, Project>) {
  const calls: Call[] = [];
  const state = {
    refuse: null as null | { status: number; body: Record<string, unknown> },
    broken: {} as Record<string, { status: number; body: Record<string, unknown> }>,
    historyError: null as null | { code: string; detail: string },
    historyRead: null as null | { status: number; body: Record<string, unknown> },
    /** The pictures of each project the service counts as queued or being made. */
    running: {} as Record<string, number>,
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^https?:\/\/[^/]+/, "");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ method, path, body, rev: new Headers(init.headers).get("x-project-rev") });
    if (path === "/models") return json({ models: [card] });
    if (path.startsWith("/works")) return json({ works: [], next: null });
    if (path.startsWith("/prompts/history")) return state.historyRead ? json(state.historyRead.body, state.historyRead.status) : json({ history: [], kept: 100 });
    if (path.startsWith("/projects?") || path === "/projects") {
      if (method === "POST") {
        const made = project(`new${Object.keys(projects).length}`, { name: String(body?.name ?? "Project 1") });
        projects[made.id] = made;
        return json(made);
      }
      const query = new URL(path, "http://stand.in").searchParams.get("q");
      const matches = Object.values(projects).filter((one) => query === null || nameMatches(one.name, query));
      return json({ projects: matches.map((one) => summary(one.id, { name: one.name, revision: one.revision, running: state.running[one.id] ?? 0 })), total: matches.length, continue: null });
    }
    if (path === "/tasks") return json({ id: `t${calls.length}`, recipe: body, units: [], ...(state.historyError ? { history_error: state.historyError } : {}) });
    const pid = /^\/projects\/([^/]+)/.exec(path)?.[1] ?? "";
    if (state.broken[pid]) return json(state.broken[pid].body, state.broken[pid].status);
    const found = projects[pid];
    if (!found) return json({ error: "project_not_found", detail: `no project ${pid}` }, 404);
    if (method === "PUT") {
      if (state.refuse) return json(state.refuse.body, state.refuse.status);
      projects[pid] = { ...found, settings: (body?.settings ?? found.settings) as Record<string, unknown>, revision: found.revision + 1 };
    }
    return json(projects[pid]);
  });
  return { calls, state, puts: () => calls.filter((call) => call.method === "PUT") };
}

describe("the open project", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // no request of a test may leave the test: every one is answered by the stand-in
    service({});
    localStorage.clear();
    useCreate.setState(useCreate.getInitialState(), true);
    useKept.setState({ defaults: {} });
    useProjects.setState({ conflict: null, notice: null, problem: null, again: null, unopened: null, boardsOpen: false, lost: null });
    useStore.setState({ section: "create" });
  });
  afterEach(async () => {
    const store = useProjects.getState();
    store.holdSaves(false);
    if (store.status === "conflict" || store.status === "failed") await store.takeSaved();
    useProjects.setState({ projects: [] });
    useCreate.setState({ tasks: [] });
    expect(await useProjects.getState().leave()).toBe(true);
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const saved = {
    form: { recipe: { model: "m", prompt: "a red kite", width: 1024, height: 1024, count: 2, steps: 30 }, seedMode: "random", prompt: "a red kite", negative: "" },
    palette: "kept by an agent",
  };

  it("gives the form the project's settings without saving them back, then saves an edit half a second later on the revision it read", async () => {
    const fake = service({ p1: project("p1", { settings: saved, revision: 4 }) });
    expect(await useProjects.getState().open("p1")).toBe(true);
    const form = useCreate.getState();
    expect([form.prompt, form.count, form.steps, currentProjectId()]).toEqual(["a red kite", 2, "30", "p1"]);
    expect(localStorage.getItem("art-studio:project")).toBe("p1");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 4);
    expect(fake.puts()).toEqual([]);
    expect(useProjects.getState().status).toBe("saved");

    useCreate.getState().set({ prompt: "a red kite at dusk" });
    expect(useProjects.getState().status).toBe("pending");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS - 1);
    expect(fake.puts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    const [put] = fake.puts();
    expect(put.rev).toBe("4");
    const settings = put.body?.settings as typeof saved;
    expect(settings.form.prompt).toBe("a red kite at dusk");
    expect(settings.palette).toBe("kept by an agent");
    expect([useProjects.getState().status, useProjects.getState().current?.revision]).toEqual(["saved", 5]);
  });

  it("stops at a save someone else made first: names the revision and who, sends nothing more, and takes the saved version on request", async () => {
    const fake = service({ p2: project("p2", { settings: saved, revision: 2 }) });
    await useProjects.getState().open("p2");
    fake.state.refuse = { status: 409, body: { error: "project_changed", detail: "project p2 is at revision 3", revision: 3, changed_by: "window:other" } };
    useCreate.getState().set({ prompt: "mine" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(useProjects.getState().status).toBe("conflict");
    expect(useProjects.getState().conflict).toEqual({ revision: 3, changedBy: "window:other" });
    useCreate.getState().set({ prompt: "mine, edited again" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 6);
    expect(fake.puts()).toHaveLength(1);

    fake.state.refuse = null;
    await useProjects.getState().takeSaved();
    expect(useCreate.getState().prompt).toBe("a red kite");
    expect([useProjects.getState().status, useProjects.getState().conflict]).toEqual(["saved", null]);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 4);
    expect(fake.puts()).toHaveLength(1);
  });

  it("saves the draft of a conflict as a new project and goes on in it", async () => {
    const fake = service({ p3: project("p3", { settings: saved, revision: 2 }) });
    await useProjects.getState().open("p3");
    fake.state.refuse = { status: 409, body: { error: "project_changed", detail: "x", revision: 3, changed_by: "agent" } };
    useCreate.getState().set({ prompt: "my draft" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    fake.state.refuse = null;
    await useProjects.getState().saveAsNew();
    const current = useProjects.getState().current;
    expect(current?.id).not.toBe("p3");
    const put = fake.puts().find((call) => call.path === `/projects/${current?.id}`);
    expect((put?.body?.settings as typeof saved).form.prompt).toBe("my draft");
    expect([useProjects.getState().conflict, useProjects.getState().status, useCreate.getState().prompt]).toEqual([null, "saved", "my draft"]);
  });

  it("takes a version saved elsewhere at once while nothing here waits, and asks when something does", async () => {
    const fake = service({ p4: project("p4", { settings: saved, revision: 2 }) });
    await useProjects.getState().open("p4");
    useProjects.getState().changedElsewhere(2, "agent");
    expect(fake.calls.filter((call) => call.method === "GET" && call.path === "/projects/p4")).toHaveLength(0);
    useProjects.getState().changedElsewhere(3, "agent");
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls.filter((call) => call.method === "GET" && call.path === "/projects/p4")).toHaveLength(1);
    useCreate.getState().set({ prompt: "not saved yet" });
    useProjects.getState().changedElsewhere(9, "window:other");
    expect(useProjects.getState().conflict).toEqual({ revision: 9, changedBy: "window:other" });
  });

  it("marks a setting the project overrides, and takes the mark off when it is made the default", async () => {
    service({ p5: project("p5", { settings: saved }) });
    await useProjects.getState().open("p5");
    const settings = () => { const { steps, guidance, sampler, scheduler, raw } = useCreate.getState(); return { steps, guidance, sampler, scheduler, raw }; };
    expect(changedFields(settings(), card, useKept.getState().defaults.m)).toEqual(["steps"]);
    makeDefault("steps");
    expect(changedFields(settings(), card, useKept.getState().defaults.m)).toEqual([]);
    expect(useKept.getState().defaults.m).toEqual({ steps: 30 });
  });

  it("sends the project with each task, marks the task with it, and sends none outside a project", async () => {
    const fake = service({ p6: project("p6") });
    useCreate.setState({ models: [card], modelId: "m", prompt: "a sea" });
    await useProjects.getState().open("p6");
    await useCreate.getState().press();
    const inside = fake.calls.find((call) => call.path === "/tasks");
    expect(inside?.body?.project).toBe("p6");
    expect(useCreate.getState().tasks[0].project).toBe("p6");
    await useProjects.getState().leave();
    expect([currentProjectId(), localStorage.getItem("art-studio:project")]).toEqual([null, null]);
    await useCreate.getState().press();
    const outside = fake.calls.filter((call) => call.path === "/tasks")[1];
    expect(outside.body && "project" in outside.body).toBe(false);
    expect(inProject(useCreate.getState().tasks, "p6")).toHaveLength(1);
    expect(inProject(useCreate.getState().tasks, null)).toHaveLength(2);
  });

  it("starts a project from the prompt of the field and keeps the form typed for it", async () => {
    const fake = service({});
    useCreate.setState({ models: [card], modelId: "m", prompt: "a lighthouse in fog // note" });
    expect(await useProjects.getState().startFromPrompt()).toBe(true);
    const made = fake.calls.find((call) => call.method === "POST" && call.path === "/projects");
    expect(made?.body).toEqual({ name: "a lighthouse in fog" });
    expect(useCreate.getState().prompt).toBe("a lighthouse in fog // note");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect((fake.puts()[0].body?.settings as typeof saved).form.prompt).toBe("a lighthouse in fog // note");
  });

  it("opens Home once with the reason when the project of the last session does not open, and does not try it again", async () => {
    const fake = service({});
    fake.state.broken.dead1 = { status: 422, body: { error: "project_bad_json", detail: "project.json is not JSON. Restore it from a backup." } };
    localStorage.setItem("art-studio:project", "dead1");
    await useProjects.getState().boot();
    expect(useProjects.getState().unopened).toEqual({ id: "dead1", detail: "project.json is not JSON. Restore it from a backup. (project_bad_json)" });
    expect(useStore.getState().section).toBe("home");
    expect([localStorage.getItem("art-studio:project"), currentProjectId()]).toEqual([null, null]);
    useProjects.setState({ unopened: null });
    useStore.setState({ section: "create" });
    await useProjects.getState().boot();
    expect([useProjects.getState().unopened, useStore.getState().section]).toEqual([null, "create"]);
  });

  it("reads the form a project keeps, and tells a form that is not one", () => {
    expect(formOf({})).toBeNull();
    expect(formOf(saved)).toBe(saved.form);
    expect(formOf({ form: { recipe: {}, seedMode: "random", prompt: "", negative: "" } })).toBe("bad");
    expect(formOf({ form: 3 })).toBe("bad");
    expect(formOf({ form: { ...saved.form, typed: { steps: 3 } } })).toBe("bad");
  });

  it("keeps what is typed on Home out of the open project and gives it to the project the press makes", async () => {
    const fake = service({ pa: project("pa", { settings: saved, revision: 2 }) });
    await useProjects.getState().open("pa");
    useProjects.getState().holdSaves(true);
    useCreate.getState().set({ prompt: "lighthouse in fog" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 4);
    expect(fake.puts()).toEqual([]);
    expect(await useProjects.getState().startFromPrompt()).toBe(true);
    useProjects.getState().holdSaves(false);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2);
    const made = useProjects.getState().current?.id;
    expect(made).not.toBe("pa");
    expect(fake.puts().filter((call) => call.path === "/projects/pa")).toEqual([]);
    const put = fake.puts().find((call) => call.path === `/projects/${made}`);
    expect((put?.body?.settings as typeof saved).form.prompt).toBe("lighthouse in fog");
  });

  it("saves into the open project what stays in the field when Home closes without a new project, and says so", async () => {
    const fake = service({ pb: project("pb", { settings: saved, revision: 2 }) });
    await useProjects.getState().open("pb");
    useProjects.getState().holdSaves(true);
    useCreate.getState().set({ prompt: "typed on Home" });
    useProjects.getState().holdSaves(false);
    expect(useProjects.getState().status).toBe("pending");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect((fake.puts()[0].body?.settings as typeof saved).form.prompt).toBe("typed on Home");
  });

  it("does not switch or leave while a conflict is not settled, keeps the draft, and switches once it is", async () => {
    const fake = service({ c1: project("c1", { settings: saved, revision: 2 }), c2: project("c2") });
    await useProjects.getState().open("c1");
    fake.state.refuse = { status: 409, body: { error: "project_changed", detail: "x", revision: 3, changed_by: "window:other" } };
    useCreate.getState().set({ prompt: "mine" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(useProjects.getState().status).toBe("conflict");
    expect(await useProjects.getState().open("c2")).toBe(false);
    expect(await useProjects.getState().leave()).toBe(false);
    expect(await useProjects.getState().createProject("other")).toBe(false);
    expect([useProjects.getState().current?.id, useProjects.getState().notice?.key, useCreate.getState().prompt]).toEqual(["c1", "projects.unsavedFirst", "mine"]);
    expect(useProjects.getState().conflict).not.toBeNull();
    fake.state.refuse = null;
    await useProjects.getState().takeSaved();
    expect(await useProjects.getState().open("c2")).toBe(true);
    expect(useProjects.getState().current?.id).toBe("c2");
  });

  it("does not leave a project whose save failed: tries the save again, keeps the draft, and leaves once it is saved", async () => {
    const fake = service({ f1: project("f1", { settings: saved, revision: 2 }) });
    await useProjects.getState().open("f1");
    fake.state.refuse = { status: 507, body: { error: "project_write_failed", detail: "disk is full" } };
    useCreate.getState().set({ prompt: "unsaved work" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(useProjects.getState().status).toBe("failed");
    expect(await useProjects.getState().leave()).toBe(false);
    expect(fake.puts()).toHaveLength(2);
    expect([currentProjectId(), useCreate.getState().prompt, useProjects.getState().notice?.key]).toEqual(["f1", "unsaved work", "projects.unsavedFirst"]);
    fake.state.refuse = null;
    expect(await useProjects.getState().leave()).toBe(true);
    expect((fake.puts()[2].body?.settings as typeof saved).form.prompt).toBe("unsaved work");
  });

  it("does not leave a project while its pictures are being made", async () => {
    service({ r1: project("r1") });
    await useProjects.getState().open("r1");
    await vi.advanceTimersByTimeAsync(0);
    useProjects.setState({ projects: [summary("r1", { running: 2 })] });
    expect(await useProjects.getState().leave()).toBe(false);
    expect([currentProjectId(), useProjects.getState().notice]).toEqual(["r1", { key: "projects.leaveRunning", values: { name: "Project r1", count: 2 } }]);
  });

  const unit = (n: number, status: UnitView["status"]): UnitView => ({
    jobId: `j${n}`, index: n, seed: n, status, position: null, stage: null, step: 0, steps: 0, pct: 0, frame: 0, work: null, size: { width: 1024, height: 1024 }, error: null, refusal: {},
  });
  const fourOf = (pid: string, status: UnitView["status"]): TaskView => ({ id: `t-${pid}`, prompt: "kites", model: "m", operation: "create", project: pid, units: [0, 1, 2, 3].map((n) => unit(n, status)) });

  it("lets a project go once the pictures it follows there end, though the list was read while they were being made", async () => {
    const fake = service({ r2: project("r2") });
    await useProjects.getState().open("r2");
    fake.state.running.r2 = 4;
    useCreate.setState({ tasks: [fourOf("r2", "running")] });
    await useProjects.getState().refresh();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    onTestFinished(() => { act(() => root.unmount()); host.remove(); });
    await act(async () => root.render(createElement(ProjectsPage)));
    const deleteOf = () => host.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t("projects.deleteBusy")}"], button[aria-label="${i18n.t("projects.delete")}"]`);
    expect([host.querySelectorAll(".pj-ring").length, deleteOf()?.disabled]).toEqual([1, true]);
    expect(await useProjects.getState().leave()).toBe(false);

    fake.state.running.r2 = 0;
    await act(async () => { useCreate.setState({ tasks: [fourOf("r2", "done")] }); });
    // the count read while they ran no longer counts them, before the list is read again
    expect(useProjects.getState().projects.find((one) => one.id === "r2")?.running).toBe(0);
    await act(async () => { window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works", work: "w4", task: "t-r2" } })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect([host.querySelectorAll(".pj-ring").length, deleteOf()?.disabled]).toEqual([0, false]);
    expect(await useProjects.getState().leave()).toBe(true);
    expect(currentProjectId()).toBeNull();
  });

  it("preserves project search and selection on a media update for another project", async () => {
    const fake = service({
      active: project("active", { settings: saved }),
      kite: project("kite", { name: "Kite studies", settings: { ...saved, form: { ...saved.form, prompt: "kite studies" } } }),
      sea: project("sea", { name: "Sea studies", settings: { ...saved, form: { ...saved.form, prompt: "waves at dusk" } } }),
    });
    expect(await useProjects.getState().open("active")).toBe(true);
    useStore.setState({ section: "home" });
    useProjects.setState({ page: true });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(HomeScreen)));
      await act(async () => useProjects.getState().setQuery("kite"));
      const search = () => host.querySelector<HTMLInputElement>(`input[aria-label="${i18n.t("projects.search")}"]`);
      expect(search()?.value).toBe("kite");
      expect(useProjects.getState().projects.map((one) => one.id)).toEqual(["kite"]);

      const before = fake.calls.length;
      await act(async () => {
        window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works", work: "w-sea", task: "t-sea", project_id: "sea" } }));
        await vi.advanceTimersByTimeAsync(0);
      });
      const projectCalls = fake.calls.slice(before).filter((call) => call.path.startsWith("/projects"));
      expect(projectCalls).toHaveLength(1);
      expect(projectCalls[0].method).toBe("GET");
      expect(new URL(projectCalls[0].path, "http://stand.in").searchParams.get("q")).toBe("kite");
      expect(search()?.value).toBe("kite");
      expect(useProjects.getState().projects.map((one) => one.id)).toEqual(["kite"]);
      expect([useStore.getState().section, useProjects.getState().page, currentProjectId(), useCreate.getState().prompt]).toEqual(["home", true, "active", "a red kite"]);

      const reopen = host.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t("projects.openNamed", { name: "Kite studies" })}"]`);
      expect(reopen).not.toBeNull();
      await act(async () => reopen?.click());
      expect([useStore.getState().section, currentProjectId(), useCreate.getState().prompt]).toEqual(["create", "kite", "kite studies"]);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      useProjects.setState({ page: false });
    }
  });

  it("reads the list again when pictures made elsewhere are announced, and lets the project go once the service counts none", async () => {
    const fake = service({ r3: project("r3") });
    await useProjects.getState().open("r3");
    await vi.advanceTimersByTimeAsync(0);
    const reads = () => fake.calls.filter((call) => call.method === "GET" && call.path.startsWith("/projects?")).length;
    const runningOfR3 = () => useProjects.getState().projects.find((one) => one.id === "r3")?.running;
    expect(runningOfR3()).toBe(0);
    fake.state.running.r3 = 4;
    const before = reads();
    window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works", work: "w0", deleted: true } }));
    await vi.advanceTimersByTimeAsync(0);
    expect([reads(), runningOfR3()]).toEqual([before, 0]);
    window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works", work: "w1", task: "t9" } }));
    await vi.advanceTimersByTimeAsync(0);
    expect([reads(), runningOfR3()]).toEqual([before + 1, 4]);
    expect(await useProjects.getState().leave()).toBe(false);
    fake.state.running.r3 = 0;
    window.dispatchEvent(new CustomEvent(WORKS_CHANGED, { detail: { changed: "works", work: "w4", task: "t9" } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(runningOfR3()).toBe(0);
    expect(await useProjects.getState().leave()).toBe(true);
    fake.state.running.r3 = 1;
    window.dispatchEvent(new CustomEvent(JOBS_CHANGED, { detail: { changed: "jobs", job_id: "j9", kind: "upscale", project_id: "r3", by: "agent" } }));
    await vi.advanceTimersByTimeAsync(0);
    expect(runningOfR3()).toBe(1);
  });

  it("reads the list again on a queue notice, so pictures started in another window show before the first one is made", async () => {
    const fake = service({ q1: project("q1") });
    await useProjects.getState().open("q1");
    await vi.advanceTimersByTimeAsync(0);
    const reads = () => fake.calls.filter((call) => call.method === "GET" && call.path.startsWith("/projects?")).length;
    const runningOfQ1 = () => useProjects.getState().projects.find((one) => one.id === "q1")?.running;
    expect(runningOfQ1()).toBe(0);
    fake.state.running.q1 = 4;
    const before = reads();
    window.dispatchEvent(new CustomEvent(QUEUE_CHANGED, { detail: { changed: "queue", why: "queued", jobs: ["j1"] } }));
    await vi.advanceTimersByTimeAsync(0);
    expect([reads(), runningOfQ1()]).toEqual([before + 1, 4]);
    expect(await useProjects.getState().leave()).toBe(false);
    fake.state.running.q1 = 0;
    window.dispatchEvent(new CustomEvent(QUEUE_CHANGED, { detail: { changed: "queue", why: "discarded", task: "t1" } }));
    await vi.advanceTimersByTimeAsync(0);
    expect([reads(), runningOfQ1()]).toEqual([before + 2, 0]);
    expect(await useProjects.getState().leave()).toBe(true);
  });

  it("raises no conflict while Home holds the saves, and takes the version saved elsewhere when Home lets go with nothing typed there", async () => {
    const held = { h1: project("h1", { settings: saved, revision: 2 }) };
    const fake = service(held);
    await useProjects.getState().open("h1");
    useProjects.getState().holdSaves(true);
    held.h1 = { ...held.h1, settings: { ...saved, form: { ...saved.form, prompt: "changed in the other window" } }, revision: 3 };
    useProjects.getState().changedElsewhere(3, "window:other");
    expect([useProjects.getState().conflict, useProjects.getState().status, useCreate.getState().prompt]).toEqual([null, "saved", "a red kite"]);
    useProjects.getState().holdSaves(false);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2);
    expect([useProjects.getState().conflict, useCreate.getState().prompt, useProjects.getState().current?.revision]).toEqual([null, "changed in the other window", 3]);
    expect(fake.puts()).toEqual([]);
  });

  it("raises the conflict when Home lets go with text that differs from a version saved elsewhere meanwhile", async () => {
    const held = { h2: project("h2", { settings: saved, revision: 2 }) };
    const fake = service(held);
    await useProjects.getState().open("h2");
    useProjects.getState().holdSaves(true);
    useCreate.getState().set({ prompt: "typed on Home" });
    held.h2 = { ...held.h2, revision: 3 };
    useProjects.getState().changedElsewhere(3, "window:other");
    expect(useProjects.getState().conflict).toBeNull();
    fake.state.refuse = { status: 409, body: { error: "project_changed", detail: "project h2 is at revision 3", revision: 3, changed_by: "window:other" } };
    useProjects.getState().holdSaves(false);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect([useProjects.getState().status, useProjects.getState().conflict]).toEqual(["conflict", { revision: 3, changedBy: "window:other" }]);
    expect(fake.puts().map((call) => call.rev)).toEqual(["2"]);
    fake.state.refuse = null;
  });

  it("keeps the settings as typed, so a setting the project never changed follows the person's default as it is now", async () => {
    const fake = service({});
    useKept.setState({ defaults: { m: { steps: 30 } } });
    useCreate.setState({ models: [card], modelId: "m", prompt: "a kite" });
    expect(await useProjects.getState().createProject("P")).toBe(true);
    const pid = useProjects.getState().current?.id as string;
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    const form = (fake.puts()[0].body?.settings as { form: { typed: { steps: string } } }).form;
    expect(form.typed.steps).toBe("");
    expect(await useProjects.getState().leave()).toBe(true);
    useKept.setState({ defaults: { m: { steps: 40 } } });
    expect(await useProjects.getState().open(pid)).toBe(true);
    const { steps, guidance, sampler, scheduler, raw } = useCreate.getState();
    expect(steps).toBe("");
    expect(changedFields({ steps, guidance, sampler, scheduler, raw }, card, useKept.getState().defaults.m)).toEqual([]);
  });

  it("says when the service could not keep the prompt of a launch, and stops saying it once it keeps one", async () => {
    const fake = service({});
    useCreate.setState({ models: [card], modelId: "m", prompt: "a sea" });
    fake.state.historyError = { code: "history_write_failed", detail: "disk is full" };
    await useCreate.getState().press();
    expect(usePromptHistory.getState().unrecorded).toBe("disk is full (history_write_failed)");
    await vi.advanceTimersByTimeAsync(0);
    expect(usePromptHistory.getState().unrecorded).toBe("disk is full (history_write_failed)");
    fake.state.historyError = null;
    await useCreate.getState().press();
    expect(usePromptHistory.getState().unrecorded).toBeNull();
  });

  it("keeps why the history could not be read, with the service's code", async () => {
    const fake = service({});
    fake.state.historyRead = { status: 500, body: { error: "history_read_failed", detail: "history.json is not JSON" } };
    await usePromptHistory.getState().refresh();
    expect(usePromptHistory.getState().error).toBe("history.json is not JSON (history_read_failed)");
    fake.state.historyRead = null;
    await usePromptHistory.getState().refresh();
    expect(usePromptHistory.getState().error).toBeNull();
  });

  it("names a refused action with the service's code and asks it again on request", async () => {
    const fake = service({ p9: project("p9") });
    fake.state.broken.p9 = { status: 409, body: { error: "project_name_taken", detail: "Another project is called kite. Choose another name." } };
    expect(await useProjects.getState().rename("p9", "kite")).toBe(false);
    const { problem, again } = useProjects.getState();
    expect(problem).toBe("Another project is called kite. Choose another name. (project_name_taken)");
    delete fake.state.broken.p9;
    again?.();
    await vi.runAllTimersAsync();
    expect(fake.calls.filter((call) => call.method === "PATCH" && call.path === "/projects/p9")).toHaveLength(2);
    expect([useProjects.getState().problem, useProjects.getState().again]).toEqual([null, null]);
  });

  it("opens a project and its boards from the board count of its card", async () => {
    service({ b1: project("b1", { boards: [{ id: "x", name: "Moodboard", works: [] }] }) });
    await useProjects.getState().openBoards("b1");
    expect([useProjects.getState().current?.id, useProjects.getState().boardsOpen]).toEqual(["b1", true]);
  });

  it("leaves the boards closed when the project does not open, and says why with the code", async () => {
    const fake = service({});
    fake.state.broken.gone = { status: 404, body: { error: "project_not_found", detail: "No project gone." } };
    await useProjects.getState().openBoards("gone");
    expect([useProjects.getState().boardsOpen, useProjects.getState().problem]).toEqual([false, "No project gone. (project_not_found)"]);
  });

  it("hands the draft to a download the page holds, lets the address go later, and asks the person to check it", async () => {
    service({ d1: project("d1", { settings: saved }) });
    await useProjects.getState().open("d1");
    const made = vi.fn(() => "blob:draft");
    const gone = vi.fn();
    const before = { made: URL.createObjectURL, gone: URL.revokeObjectURL };
    URL.createObjectURL = made;
    URL.revokeObjectURL = gone;
    onTestFinished(() => { URL.createObjectURL = before.made; URL.revokeObjectURL = before.gone; });
    const attached: boolean[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { attached.push(this.isConnected); });
    useProjects.getState().exportDraft();
    expect([attached, document.querySelector('a[download]'), gone.mock.calls.length]).toEqual([[true], null, 0]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(gone).toHaveBeenCalledWith("blob:draft");
    expect(useProjects.getState().notice).toEqual({ key: "projects.draftHanded", values: { name: "Project d1.draft.json" } });
    click.mockRestore();
  });

  it("leaves a project deleted elsewhere when its save is answered 404, keeps the draft to export, and opens, leaves and starts projects after it", async () => {
    const held = { g1: project("g1", { settings: saved }), g2: project("g2") };
    const fake = service(held);
    await useProjects.getState().open("g1");
    delete (held as Record<string, Project>).g1;
    useCreate.getState().set({ prompt: "work after the delete" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(fake.puts()).toHaveLength(1);
    const { current, status, lost } = useProjects.getState();
    expect([current, currentProjectId(), status, localStorage.getItem("art-studio:project")]).toEqual([null, null, "saved", null]);
    expect([lost?.name, lost?.detail, lost?.draft?.prompt, useCreate.getState().prompt]).toEqual(["Project g1", "no project g1 (project_not_found)", "work after the delete", "work after the delete"]);

    const made = vi.fn((blob: Blob) => { void blob; return "blob:lost"; });
    const before = { made: URL.createObjectURL, gone: URL.revokeObjectURL };
    URL.createObjectURL = made;
    URL.revokeObjectURL = vi.fn();
    onTestFinished(() => { URL.createObjectURL = before.made; URL.revokeObjectURL = before.gone; });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    useProjects.getState().exportLost();
    click.mockRestore();
    const written = JSON.parse(await made.mock.calls[0][0].text()) as { project: string; form: { prompt: string } };
    expect([written.project, written.form.prompt]).toEqual(["Project g1", "work after the delete"]);
    expect(useProjects.getState().notice).toEqual({ key: "projects.draftHanded", values: { name: "Project g1.draft.json" } });

    expect(await useProjects.getState().open("g2")).toBe(true);
    expect(useProjects.getState().lost?.name).toBe("Project g1");
    expect(await useProjects.getState().leave()).toBe(true);
    expect(await useProjects.getState().createProject("after")).toBe(true);
    expect(useProjects.getState().current?.name).toBe("after");
    useProjects.getState().set({ lost: null });
  });

  it("switches at once when the save the switch flushes finds the open project gone", async () => {
    const held = { h1: project("h1", { settings: saved }), h2: project("h2") };
    service(held);
    await useProjects.getState().open("h1");
    delete (held as Record<string, Project>).h1;
    useCreate.getState().set({ prompt: "typed just before the switch" });
    expect(await useProjects.getState().open("h2")).toBe(true);
    expect([useProjects.getState().current?.id, currentProjectId(), useProjects.getState().lost?.draft?.prompt]).toEqual(["h2", "h2", "typed just before the switch"]);
    useProjects.getState().set({ lost: null });
  });

  it("leaves a project deleted during a conflict when the saved version is asked for", async () => {
    const held = { k1: project("k1", { settings: saved, revision: 2 }) };
    const fake = service(held);
    await useProjects.getState().open("k1");
    fake.state.refuse = { status: 409, body: { error: "project_changed", detail: "x", revision: 3, changed_by: "agent" } };
    useCreate.getState().set({ prompt: "draft of the conflict" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(useProjects.getState().status).toBe("conflict");
    delete (held as Record<string, Project>).k1;
    await useProjects.getState().takeSaved();
    const { current, conflict, problem, lost } = useProjects.getState();
    expect([current, conflict, problem, lost?.detail, lost?.draft?.prompt]).toEqual([null, null, null, "no project k1 (project_not_found)", "draft of the conflict"]);
    expect(await useProjects.getState().leave()).toBe(true);
    useProjects.getState().set({ lost: null });
  });

  it("leaves a damaged project without saving on request, keeping the draft, and starts a new project after it", async () => {
    const fake = service({ x1: project("x1", { settings: saved }) });
    await useProjects.getState().open("x1");
    fake.state.broken.x1 = { status: 500, body: { error: "project_bad_json", detail: "project.json is not JSON" } };
    useCreate.getState().set({ prompt: "work in a damaged project" });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(useProjects.getState().status).toBe("failed");
    await useProjects.getState().takeSaved();
    expect([useProjects.getState().status, useProjects.getState().problem]).toEqual(["failed", "project.json is not JSON (project_bad_json)"]);
    expect(await useProjects.getState().leave()).toBe(false);
    expect(await useProjects.getState().leaveUnsaved()).toBe(true);
    const { current, status, lost } = useProjects.getState();
    expect([current, status, lost?.detail, lost?.draft?.prompt]).toEqual([null, "saved", "project.json is not JSON (project_bad_json)", "work in a damaged project"]);
    expect(await useProjects.getState().createProject("fresh")).toBe(true);
    expect(useProjects.getState().current?.name).toBe("fresh");
    useProjects.getState().set({ lost: null });
  });
});

describe("the list of projects as it is asked for", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks with the sort and the text, and takes only the answer to the latest ask", async () => {
    const asked: URLSearchParams[] = [];
    const answers: ((response: Response) => void)[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      asked.push(new URL(url, "http://stand.in").searchParams);
      return new Promise<Response>((resolve) => answers.push(resolve));
    });
    const listing = (id: string) => new Response(JSON.stringify({ projects: [summary(id)], total: 1, continue: null }));
    useProjects.setState({ query: "", sort: "opened", projects: [] });
    useProjects.getState().setSort("name");
    useProjects.getState().setQuery("kite");
    expect(asked.map((params) => [params.get("sort"), params.get("q")])).toEqual([["name", null], ["name", "kite"]]);
    answers[1](listing("newer"));
    await vi.waitFor(() => expect(useProjects.getState().projects.map((one) => one.id)).toEqual(["newer"]));
    answers[0](listing("older"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useProjects.getState().projects.map((one) => one.id)).toEqual(["newer"]);
    useProjects.setState({ query: "", sort: "opened", projects: [] });
  });
});

describe("the prompt history in the field", () => {
  beforeEach(() => {
    useCreate.setState(useCreate.getInitialState(), true);
    usePromptHistory.setState({ items: [{ prompt: "newest", at: 3 }, { prompt: "middle", at: 2 }, { prompt: "oldest", at: 1 }], error: null });
  });

  it("walks older and newer through the service's history and brings back what was typed past the newest", () => {
    const step = useFeed.getState().stepPrompt;
    useCreate.getState().set({ prompt: "what I was typing" });
    step("older");
    expect(useCreate.getState().prompt).toBe("newest");
    step("older");
    step("older");
    expect(useCreate.getState().prompt).toBe("oldest");
    step("older");
    expect(useCreate.getState().prompt).toBe("oldest");
    step("newer");
    step("newer");
    expect(useCreate.getState().prompt).toBe("newest");
    step("newer");
    expect(useCreate.getState().prompt).toBe("what I was typing");
    step("newer");
    expect(useCreate.getState().prompt).toBe("what I was typing");
  });

  it("takes an entry edited after a step as the new text being typed", () => {
    const step = useFeed.getState().stepPrompt;
    useCreate.getState().set({ prompt: "first draft" });
    step("older");
    useCreate.getState().set({ prompt: "newest, edited" });
    step("older");
    expect(useCreate.getState().prompt).toBe("newest");
    step("newer");
    expect(useCreate.getState().prompt).toBe("newest, edited");
  });
});
