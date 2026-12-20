import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import EnginesSection from "../src/components/settings/EnginesSection";
import ShellNotices from "../src/components/shell/ShellNotices";
import type { DownloadJob, SetupStatus } from "../src/lib/api";
import { engineStep, fmtEngineBytes, stripText, type OfferQueue } from "../src/lib/engineOffers";
import i18n from "../src/lib/i18n";
import { checkProgram, postponeUpdate, SHELL_CHANGED, shellChanged, useEngineOffers, useUpdateCheck, type EnginesView, type EngineOffer, type UpdatesView } from "../src/lib/shell";
import { useStore } from "../src/store";

const cuda = { id: "cuda", name: "CUDA 12", bytes: 800_000_000, postponed: false, reason: "" };
const vulkan = { id: "vulkan", name: "Vulkan", bytes: 400_000_000, postponed: false, reason: "" };
const offers = [cuda, vulkan];
const queued: OfferQueue = { queue: [cuda.id, vulkan.id], current: null, refused: {} };
const started: OfferQueue = { queue: [vulkan.id], current: { id: cuda.id, downloadId: "job-new" }, refused: {} };
const job = (id: string, component: string, status: DownloadJob["status"]): DownloadJob => ({
  id, ids: [component], status, phase: "", downloaded: 0, total: 0,
  speedBps: 0, waitingS: 0, parts: [], startedAt: 0, updatedAt: 0,
});
const setup = (active: DownloadJob | null): SetupStatus => ({
  active, components: [], ready: true, updates: [], downloadPending: 0,
  driverOk: true, llamaBuild: "", llamaNote: null, modelsDir: "", freeBytes: null,
  gpu: { nvidia: false, cuda13Ok: false, minDriver: 0, minCompute: "", cards: [] },
  firstRun: { passed: true, how: null, lowMemory: false, waitsForExit: false },
});
const installedCuda: SetupStatus["components"][number] = {
  id: cuda.id, name: cuda.name, purpose: "", requirement: "optional", delivery: "download",
  size: cuda.bytes, installed: true, bytesOnDisk: cuda.bytes, spaceNeeded: 0, missing: [],
};

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((accept) => { resolve = accept; });
  return { promise, resolve };
}

describe("engine offers", () => {
  it("claims only one build once a successful setup read is fresh", () => {
    expect(engineStep(queued, { offers, status: null, fresh: true }).start).toBeNull();
    expect(engineStep(queued, { offers, status: setup(null), fresh: false }).start).toBeNull();
    const first = engineStep(queued, { offers, status: setup(null), fresh: true });
    expect(first).toEqual({ start: cuda.id, state: { ...started, current: { id: cuda.id, downloadId: null } } });
    expect(engineStep(first.state, { offers, status: setup(null), fresh: true }).start).toBeNull();
  });

  it("waits through a download and checks fresh offers before starting the next build", () => {
    const running = setup(job("job-new", cuda.id, "downloading"));
    expect(engineStep(started, { offers, status: running, fresh: true }).start).toBeNull();
    expect(engineStep(started, { offers: [vulkan], status: running, fresh: true }).start).toBeNull();
    const completed = { ...setup(job("job-new", cuda.id, "completed")), components: [installedCuda] };
    const awaitingOffers = engineStep(started, { offers: null, status: completed, fresh: true });
    expect(awaitingOffers).toEqual({ start: null, state: { ...started, current: null } });
    const installed = engineStep(started, { offers: [vulkan], status: completed, fresh: true });
    expect(installed.start).toBe(vulkan.id);
    expect(installed.state.refused).toEqual({});
  });

  it("reports an unconfirmed installation and advances if a completed build is still offered", () => {
    const completed = setup(job("job-new", cuda.id, "completed"));
    const result = engineStep(started, { offers, status: completed, fresh: true });
    expect(result.start).toBe(vulkan.id);
    expect(result.state.refused[cuda.id].code).toBe("download_unconfirmed");
  });

  it("waits for an unrelated download but its terminal snapshots are not busy", () => {
    expect(engineStep(queued, { offers, status: setup(job("model-job", "model", "downloading")), fresh: true }).start).toBeNull();
    for (const terminal of ["completed", "paused", "interrupted", "failed"] as const) {
      expect(engineStep(queued, { offers, status: setup(job("model-job", "model", terminal)), fresh: true }).start).toBe(cuda.id);
    }
  });

  it.each(["paused", "interrupted"] as const)("keeps a %s catalogue download until that job is set aside", (stopped) => {
    const active = { ...job("catalogue-job", "catalog:model", stopped), label: "Catalogue model" };
    const status = setup(active);
    expect(engineStep(queued, { offers, status, fresh: true })).toEqual({ start: null, state: queued });
    expect(engineStep(queued, { offers, status, fresh: true, aside: "other-job" })).toEqual({ start: null, state: queued });
    expect(engineStep(queued, { offers, status, fresh: false, aside: active.id })).toEqual({ start: null, state: queued });
    expect(engineStep(queued, { offers, status, fresh: true, aside: active.id }).start).toBe(cuda.id);
  });

  it("does not let an aside bypass missing status or a running catalogue job", () => {
    const active = { ...job("catalogue-job", "catalog:model", "downloading"), label: "Catalogue model" };
    const snapshot = { offers, fresh: true, aside: active.id };
    expect(engineStep(queued, { ...snapshot, status: null })).toEqual({ start: null, state: queued });
    expect(engineStep(queued, { ...snapshot, status: setup(active) })).toEqual({ start: null, state: queued });
  });

  it.each(["completed", "failed"] as const)("does not block engines for a %s catalogue download", (terminal) => {
    const active = { ...job("catalogue-job", "catalog:model", terminal), label: "Catalogue model" };
    expect(engineStep(queued, { offers, status: setup(active), fresh: true }).start).toBe(cuda.id);
  });

  it("prunes absent and postponed ids only after a successful read", () => {
    const status = setup(null);
    expect(engineStep(queued, { offers: null, status, fresh: true }).state).toBe(queued);
    expect(engineStep(queued, { offers: [vulkan], status, fresh: false }).state.queue).toEqual([vulkan.id]);
    expect(engineStep(queued, { offers: [{ ...cuda, postponed: true }, vulkan], status, fresh: true }).start).toBe(vulkan.id);
  });

  it("ignores a stale job for the same component but records matching stopped jobs", () => {
    const stale = setup(job("job-old", cuda.id, "failed"));
    expect(engineStep(started, { offers, status: stale, fresh: false })).toEqual({ start: null, state: started });
    for (const terminal of ["failed", "paused", "interrupted"] as const) {
      const active = { ...job("job-new", cuda.id, terminal), error: "Download stopped.", errorCode: terminal };
      const next = engineStep(started, { offers, status: setup(active), fresh: true });
      expect(next.start).toBe(vulkan.id);
      expect(next.state.refused).toEqual({ [cuda.id]: { text: active.error, code: terminal, downloadStatus: terminal } });
      expect(stripText(offers)?.key).toBe("shell.update.engines");
    }
  });

  it("uses installation status rather than visibility when a job is replaced", () => {
    const replacement = setup(job("model-job", "model", "downloading"));
    const result = engineStep(started, { offers: null, status: replacement, fresh: true });
    expect(result.start).toBeNull();
    expect(result.state.current).toBeNull();
    expect(result.state.refused[cuda.id].code).toBe("download_unconfirmed");
    const missing = setup(null);
    expect(engineStep(started, { offers, status: missing, fresh: true }).start).toBe(vulkan.id);
    for (const available of [[vulkan], [{ ...cuda, postponed: true }, vulkan]]) {
      expect(engineStep(started, { offers: available, status: missing, fresh: true }).state.refused[cuda.id].code).toBe("download_unconfirmed");
      const installed = { ...missing, components: [installedCuda] };
      expect(engineStep(started, { offers: available, status: installed, fresh: true }).state.refused).toEqual({});
    }
  });

  it("uses a distinct one-build message and sums the sizes of multiple builds", () => {
    expect(stripText([])).toBeNull();
    expect(stripText([cuda])).toEqual({ key: "shell.update.engineOne", names: "CUDA 12", bytes: cuda.bytes });
    const metal = { ...cuda, name: "Metal", id: "metal", bytes: 3 };
    expect(stripText([...offers, metal])).toEqual({
      key: "shell.update.engines", names: "CUDA 12, Vulkan, Metal", bytes: cuda.bytes + vulkan.bytes + metal.bytes,
    });
  });

  it("keeps byte units and precision with the interface language's decimal separator", () => {
    const french = i18n.getFixedT("fr");
    const russian = i18n.getFixedT("ru");
    expect(fmtEngineBytes(1.2e9, "fr", french)).toBe(`1,2 ${french("units.gb")}`);
    expect(fmtEngineBytes(1e9, "ru", russian)).toBe(`1,0 ${russian("units.gb")}`);
    expect(fmtEngineBytes(1.6e6, "ru", russian)).toBe(`2 ${russian("units.mb")}`);
  });
});

describe("engine offers in the window", () => {
  const view = (engines: EngineOffer[]): UpdatesView => ({
    current: "1.0.0", checked: false, check: { round: 0, state: "idle" },
    program: null, engines, whats_new: null, progress: { state: "idle" },
  });
  let unmount: (() => Promise<void>) | undefined;

  async function mount(Component = ShellNotices) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    const main = document.createElement("main");
    document.body.append(host, main);
    const root = createRoot(host);
    unmount = async () => {
      await act(async () => root.unmount());
      host.remove();
      main.remove();
    };
    await act(async () => root.render(createElement(Component)));
    return {
      host, main,
      button: (key: string, values: Record<string, string> = {}) => {
        const label = i18n.t(key, values);
        return [...host.querySelectorAll("button")].find((button) => button.textContent === label);
      },
    };
  }

  afterEach(async () => {
    await unmount?.();
    unmount = undefined;
    vi.unstubAllGlobals();
    vi.useRealTimers();
    useEngineOffers.setState({ queue: [], current: null, refused: {}, waiting: null });
    useUpdateCheck.setState({ asked: null, round: null, checking: false, problem: null, refusalBaseline: null });
  });

  it("identifies the current build, stages its switch back, and names the unavailable backend without starting a download", async () => {
    const componentId = "sd-cuda12";
    const installedCommit = "b123456";
    const previousCommit = "a123456";
    const sha = "ab".repeat(32);
    const url = "https://example.invalid/engine.zip";
    const reason = "Vulkan requires a compatible graphics driver.";
    const writes: { path: string; method: string | undefined; body: unknown }[] = [];
    let staged = false;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.endsWith("/engines/components") && (!init?.method || init.method === "GET")) {
        const data: EnginesView = {
          program: "1.0.0", restart_needed: staged, compat: [],
          cpu: { ok: true, required: [], missing: [] },
          engines: [{
            id: "sdcpp", name: "stable-diffusion.cpp", version: "1.0.0", pin: null,
            about: { author: "", publisher: "", license: "", url: "" }, place: "", own_folder: null,
            backends: [{
              id: "cuda12", supported: true, reason: null, installed_commit: installedCommit,
              previous_commit: previousCommit, rollback_staged: staged,
              component: {
                id: componentId, sha256: sha, url, listed_commit: installedCommit, size: cuda.bytes,
                installed: true, held: false, update: false, update_bytes: 0,
              },
            }, {
              id: vulkan.id, supported: false,
              reason: { code: "driver_missing", detail: reason, text: reason },
              component: null, installed_commit: null, previous_commit: null, rollback_staged: false,
            }],
          }],
        };
        return Response.json(data);
      }
      writes.push({ path, method: init?.method, body: JSON.parse(String(init?.body)) });
      if (!path.endsWith("/engines/rollback")) throw new Error(`Unexpected request: ${path}`);
      staged = true;
      return Response.json({ restart_needed: true });
    });

    const { host, button } = await mount(EnginesSection);
    const rollback = () => button("shell.engines.rollback", { commit: previousCommit });
    expect(host.textContent).toContain(i18n.t("shell.engines.onDisk", { commit: installedCommit }));
    expect(host.querySelector(`[title="${url}"]`)?.textContent).toContain(sha);
    expect(button("shell.engines.current")).toBeFalsy();
    expect(host.textContent).toContain(i18n.t("shell.engines.current"));
    expect(host.textContent).toContain(reason);
    expect(writes).toEqual([]);
    expect(rollback()?.disabled).toBe(false);

    await act(async () => rollback()?.click());
    expect(writes).toEqual([{ path: expect.stringMatching(/\/engines\/rollback$/), method: "POST", body: { id: componentId } }]);
    expect(host.textContent).toContain(i18n.t("shell.engines.restart"));
    expect(host.textContent).toContain(i18n.t("shell.engines.onDisk", { commit: installedCommit }));
    expect(rollback()?.disabled).toBe(true);
  });

  it("serializes program and engine postponements even when the first write fails", async () => {
    const reply = deferredResponse();
    const ids: string[] = [];
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (!path.endsWith("/updates/postpone")) throw new Error(`Unexpected request: ${path}`);
      ids.push(JSON.parse(String(init?.body)).id);
      return ids.length === 1 ? reply.promise : Response.json({ postponed: { [cuda.id]: 1 } });
    });
    const program = postponeUpdate("program");
    const engine = postponeUpdate(cuda.id);
    expect(ids).toEqual(["program"]);
    reply.resolve(Response.json({ error: "io", detail: "Could not save." }, { status: 500 }));
    await expect(program).rejects.toMatchObject({ code: "io" });
    await expect(engine).resolves.toEqual({ postponed: { [cuda.id]: 1 } });
    expect(ids).toEqual(["program", cuda.id]);
  });

  it("does not scan setup every second for an unaccepted offer", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const readSetup = vi.fn(() => Response.json(setup(null)));
    vi.stubGlobal("fetch", async (path: string) => {
      if (path.endsWith("/setup/status")) return readSetup();
      if (path.endsWith("/updates")) return Response.json(view(offers));
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      throw new Error(`Unexpected request: ${path}`);
    });
    await mount();
    expect(readSetup).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(readSetup).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(readSetup).toHaveBeenCalledTimes(2);
  });

  it("lets a slow offer refresh finish during a program check", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const answer = { ...view([cuda]), check: { round: 2, state: "checking" } };
    const refresh = deferredResponse();
    const posts: string[] = [];
    let reads = 0;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.endsWith("/setup/status")) return Response.json(setup(null));
      if (path.endsWith("/updates")) return ++reads === 1 ? Response.json(answer) : refresh.promise;
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      if (path.endsWith("/engines/components/update")) {
        posts.push(JSON.parse(String(init?.body)).id);
        return Response.json({ error: "offline", detail: "Offline." }, { status: 409 });
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    const { button } = await mount();
    await act(async () => button("shell.update.download")?.click());
    expect(reads).toBe(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(reads).toBe(2);
    expect(posts).toEqual([]);
    await act(async () => refresh.resolve(Response.json(answer)));
    expect(posts).toEqual([cuda.id]);
  });

  it("reports a confirmed download failure without waiting for offers and translates it when the language changes", async () => {
    let active: DownloadJob | null = null;
    let readable = true;
    const posts: string[] = [];
    const previousLanguage = i18n.language;
    const detail = "Could not unpack the build.";
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.endsWith("/setup/status")) return Response.json(setup(active));
      if (path.endsWith("/updates")) return readable
        ? Response.json(view(offers))
        : Response.json({ error: "io", detail: "Could not read offers." }, { status: 500 });
      if (path.endsWith("/updates/postpone")) return Response.json({ error: "io", detail: "Could not save postponement." }, { status: 500 });
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      if (path.endsWith("/settings/ui-lang")) return Response.json({});
      if (path.endsWith("/engines/components/update")) {
        const { id } = JSON.parse(String(init?.body));
        posts.push(id);
        const download = job(`job-${id}`, id, "downloading");
        active = id === cuda.id ? { ...download, status: "failed", errorCode: "unpack", error: detail } : download;
        readable = id !== cuda.id;
        return Response.json({ download, kept_previous: true });
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    const { host, button } = await mount();
    await act(async () => button("shell.update.later")?.click());
    expect(host.textContent).toContain("Could not save postponement.");
    await act(async () => button("shell.update.download")?.click());
    expect(posts).toEqual([cuda.id]);
    expect(host.textContent).toContain("Could not read offers.");
    const args = { name: cuda.name, detail };
    const initial = i18n.t("shell.update.engineFailed", args);
    expect(host.textContent).toContain(initial);
    expect(host.textContent).not.toContain(i18n.t("shell.update.enginePreparing", { name: cuda.name }));
    try {
      await act(async () => { await i18n.changeLanguage(previousLanguage === "ru" ? "en" : "ru"); });
      expect(host.textContent).toContain(i18n.t("shell.update.engineFailed", args));
      expect(host.textContent).not.toContain(initial);
    } finally {
      await act(async () => { await i18n.changeLanguage(previousLanguage); });
    }
    readable = true;
    await act(async () => shellChanged());
    expect(posts).toEqual([cuda.id, vulkan.id]);
  });

  it.each([false, true])("preserves a paused catalogue download and respects Later (clicked: %s)", async (postpone) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const catalogue = { ...job("catalogue-job", "catalog:model", "downloading"), label: "Catalogue model" };
    let active: DownloadJob | null = catalogue;
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (path: string) => {
      if (path.endsWith("/setup/status")) return Response.json(setup(active));
      if (path.endsWith("/updates")) return Response.json(view([cuda]));
      if (path.endsWith("/updates/postpone")) return Response.json({ error: "io", detail: "Could not save postponement." }, { status: 500 });
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      if (path.endsWith("/engines/components/update")) {
        posts.push(cuda.id);
        active = job("engine-job", cuda.id, "downloading");
        return Response.json({ download: active, kept_previous: true });
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    const { host, button } = await mount();
    await act(async () => button("shell.update.afterOther")?.click());
    active = { ...catalogue, status: "paused" };
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(posts).toEqual([]);
    expect(host.textContent).toContain(i18n.t("shell.update.otherDownloadPending"));
    if (postpone) {
      await act(async () => button("shell.update.later")?.click());
      expect(host.textContent).toContain("Could not save postponement.");
      expect(useEngineOffers.getState().queue).toEqual([]);
    }
    active = null;
    await act(async () => shellChanged());
    expect(posts).toEqual(postpone ? [] : [cuda.id]);
  });

  it("waits for a post-settlement offer read and honors an external deferral without changing job progress", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const previousProgress = useStore.getState().progress;
    useStore.getState().setProgress("sampling", "Image job", 37);
    const imageProgress = useStore.getState().progress;
    const posts: string[] = [];
    let active: DownloadJob | null = job("model-job", "model", "downloading");
    let requestedOffers = false;
    const reply = deferredResponse();
    try {
      vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
        if (path.endsWith("/setup/status")) return Response.json(setup(active));
        if (path.endsWith("/updates")) {
          if (active) return Response.json(view(offers));
          requestedOffers = true;
          return reply.promise;
        }
        if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
        if (path.endsWith("/network")) return Response.json({ offline: false });
        if (path.endsWith("/engines/components/update")) {
          const { id } = JSON.parse(String(init?.body));
          posts.push(id);
          active = job("engine-job", id, "downloading");
          return Response.json({ download: active, kept_previous: true });
        }
        throw new Error(`Unexpected request: ${path}`);
      });
      const { button } = await mount();
      expect(useStore.getState().progress).toBe(imageProgress);
      expect(button("shell.update.afterOther")).toBeDefined();
      await act(async () => button("shell.update.afterOther")?.click());
      expect(posts).toEqual([]);
      active = null;
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(requestedOffers).toBe(true);
      expect(posts).toEqual([]);
      expect(useStore.getState().progress).toBe(imageProgress);

      await act(async () => reply.resolve(Response.json(view([{ ...cuda, postponed: true }, vulkan]))));
      expect(posts).toEqual([vulkan.id]);
    } finally {
      useStore.setState({ progress: previousProgress });
    }
  });

  it.each(["replaced", "completed"] as const)("reports an unconfirmed installation after a %s download", async (outcome) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let active: DownloadJob | null = null;
    const posts: string[] = [];
    const changed = vi.fn();
    window.addEventListener(SHELL_CHANGED, changed);
    try {
      vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
        if (path.endsWith("/setup/status")) return Response.json(setup(active));
        if (path.endsWith("/updates")) return Response.json(view(offers));
        if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
        if (path.endsWith("/network")) return Response.json({ offline: false });
        if (path.endsWith("/engines/components/update")) {
          const { id } = JSON.parse(String(init?.body));
          posts.push(id);
          const download = job(`job-${id}`, id, "downloading");
          active = download;
          if (id === cuda.id) active = outcome === "replaced"
            ? job("model-job", "model", "downloading")
            : { ...download, status: "completed" };
          return Response.json({ download, kept_previous: true });
        }
        throw new Error(`Unexpected request: ${path}`);
      });
      const { host, button } = await mount();
      await act(async () => button("shell.update.download")?.click());
      expect(host.textContent).toContain(i18n.t("shell.update.engineUnconfirmed", { name: cuda.name }));
      expect(button("shell.problem.retry")).toBeDefined();
      if (outcome === "replaced") {
        expect(posts).toEqual([cuda.id]);
        expect(changed).toHaveBeenCalledTimes(2);
        active = null;
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      }
      expect(posts).toEqual([cuda.id, vulkan.id]);
      expect(changed).toHaveBeenCalledTimes(3);
    } finally {
      window.removeEventListener(SHELL_CHANGED, changed);
    }
  });

  it("keeps a busy refusal at the head without repeating the POST before a fresh setup read", async () => {
    const posts: string[] = [];
    let offered = offers;
    let afterBusy: ((response: Response) => void) | undefined;
    const refresh = new Promise<Response>((resolve) => { afterBusy = resolve; });
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.endsWith("/setup/status")) return posts.length === 1 ? refresh : Response.json(setup(null));
      if (path.endsWith("/updates")) return Response.json(view(offered));
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      if (path.endsWith("/engines/components/update")) {
        posts.push(JSON.parse(String(init?.body)).id);
        return posts.length === 1
          ? Response.json({ error: "busy", detail: "Already downloading." }, { status: 409 })
          : Response.json({ error: "engine_busy", detail: "Wait for the picture, then retry." }, { status: 409 });
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    const { host, button } = await mount();
    expect(button("shell.update.download")).toBeDefined();
    await act(async () => button("shell.update.download")?.click());
    expect(posts).toEqual([cuda.id]);
    expect(host.textContent).toContain(i18n.t("shell.update.otherDownload"));
    expect(host.textContent).not.toContain("Already downloading.");
    expect(useEngineOffers.getState().refused).toEqual({});

    await act(async () => afterBusy?.(Response.json(setup(null))));
    expect(posts).toEqual([cuda.id, cuda.id, vulkan.id]);
    expect(host.textContent).toContain("Wait for the picture, then retry.");
    expect(Object.keys(useEngineOffers.getState().refused)).toEqual([cuda.id, vulkan.id]);
    const retries = () => [...host.querySelectorAll("button")].filter((item) => item.textContent === i18n.t("shell.problem.retry"));
    expect(retries()).toHaveLength(2);

    offered = [{ ...cuda, postponed: true }, vulkan];
    await act(async () => shellChanged());
    expect(retries()).toHaveLength(1);
    expect(posts).toEqual([cuda.id, cuda.id, vulkan.id]);
  });

  it.each([
    { moveFocus: false, retryFails: false },
    { moveFocus: true, retryFails: false },
    { moveFocus: false, retryFails: true },
  ])("restores focus after a postpone retry (moved: $moveFocus, failed: $retryFails)", async ({ moveFocus, retryFails }) => {
    const pending = new Set([cuda.id, vulkan.id]);
    const posts: string[] = [];
    const retryReply = deferredResponse();
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.endsWith("/setup/status")) return Response.json(setup(null));
      if (path.endsWith("/updates")) return Response.json(view(offers.filter(({ id }) => pending.has(id))));
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      if (path.endsWith("/updates/postpone")) {
        const { id } = JSON.parse(String(init?.body));
        posts.push(id);
        if (id === vulkan.id && posts.length === 2) return Response.json({ error: "io", detail: "Could not save. Retry." }, { status: 500 });
        if (posts.length !== 3 || !retryFails) pending.delete(id);
        return posts.length === 3 ? retryReply.promise : Response.json({});
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    const { host, main, button } = await mount();
    expect(button("shell.update.later")).toBeDefined();
    await act(async () => button("shell.update.later")?.click());
    expect(posts).toEqual([cuda.id, vulkan.id]);
    expect(host.textContent).toContain("Vulkan");
    expect(host.textContent).not.toContain("CUDA 12");
    expect(host.textContent).toContain("Could not save. Retry.");

    const retry = button("shell.problem.retry");
    expect(retry).toBeDefined();
    const elsewhere = main.appendChild(document.createElement("button"));
    await act(async () => {
      retry?.focus();
      retry?.click();
      if (moveFocus) elsewhere.focus();
    });
    await act(async () => retryReply.resolve(retryFails
      ? Response.json({ error: "io", detail: "Still could not save." }, { status: 500 })
      : Response.json({})));
    expect(posts).toEqual([cuda.id, vulkan.id, vulkan.id]);
    if (retryFails) {
      expect(host.textContent).toContain("Still could not save.");
      expect(host.textContent).toContain("Vulkan");
      expect(document.activeElement).toBe(button("shell.update.download"));
    } else {
      expect(host.textContent).not.toContain("Vulkan");
      expect(document.activeElement).toBe(moveFocus ? elsewhere : main);
    }
  });

  it("lets the user dismiss a postpone error for a build removed from the offers elsewhere", async () => {
    let available = true;
    vi.stubGlobal("fetch", async (path: string) => {
      if (path.endsWith("/setup/status")) return Response.json(setup(null));
      if (path.endsWith("/updates")) return Response.json(view(available ? [cuda] : []));
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      if (path.endsWith("/updates/postpone")) {
        available = false;
        return Response.json({ error: "no_update", detail: "Build is no longer offered." }, { status: 404 });
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    const { host, button } = await mount();
    await act(async () => button("shell.update.later")?.click());
    expect(host.textContent).toContain("Build is no longer offered.");
    expect(button("shell.problem.retry")).toBeUndefined();
    await act(async () => button("a11y.close")?.click());
    expect(host.textContent).not.toContain("Build is no longer offered.");
  });

  it("shows a program check refusal initiated outside the shell and rethrows it to the caller", async () => {
    vi.stubGlobal("fetch", async (path: string) => {
      if (path.endsWith("/setup/status")) return Response.json(setup(null));
      if (path.endsWith("/updates")) return Response.json(view([]));
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      if (path.endsWith("/updates/check")) return Response.json({ error: "no_shell" }, { status: 501 });
      throw new Error(`Unexpected request: ${path}`);
    });
    const { host, button } = await mount();
    await act(async () => { await expect(checkProgram()).rejects.toMatchObject({ code: "no_shell" }); });
    expect(host.textContent).toContain(i18n.t("shell.update.noShell"));
    expect(button("shell.update.open")).toBeDefined();
  });

  it.each([false, true])("keeps a check refusal when the first round snapshot arrives (before refusal: %s)", async (baselineFirst) => {
    const initial = deferredResponse();
    const checkReply = deferredResponse();
    vi.stubGlobal("fetch", async (path: string) => {
      if (path.endsWith("/updates")) return (await initial.promise).clone();
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      if (path.endsWith("/updates/check")) return checkReply.promise;
      throw new Error(`Unexpected request: ${path}`);
    });
    const { host } = await mount();
    let attempt: Promise<void> | undefined;
    await act(() => { attempt = checkProgram(); });
    const baseline = () => initial.resolve(Response.json({ ...view([]), check: { round: 4, state: "done" } }));
    if (baselineFirst) await act(async () => baseline());
    await act(async () => {
      checkReply.resolve(Response.json({ error: "offline" }, { status: 409 }));
      await expect(attempt).rejects.toMatchObject({ code: "offline" });
    });
    if (!baselineFirst) await act(async () => baseline());
    expect(host.textContent).toContain(i18n.t("shell.update.checkOffline"));
    expect(useUpdateCheck.getState().round).toBe(4);
  });

  it("shows a setup status failure's explanation and code without exposing its JSON", async () => {
    let readable = false;
    vi.stubGlobal("fetch", async (path: string) => {
      if (path.endsWith("/setup/status")) return readable
        ? Response.json(setup(null))
        : Response.json({ code: "internal", detail: "The download state is unreadable." }, { status: 500 });
      if (path.endsWith("/updates")) return Response.json(view(offers));
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      throw new Error(`Unexpected request: ${path}`);
    });
    const { host, button } = await mount();
    expect(host.textContent).toContain(i18n.t("shell.update.setupUnread", { detail: "The download state is unreadable." }));
    expect(host.textContent).toContain("(internal)");
    expect(host.textContent).not.toContain('"code"');
    readable = true;
    await act(async () => button("shell.problem.retry")?.click());
    expect(host.textContent).not.toContain("(internal)");
  });

  it("replaces a local refusal with the failure from a newer external check", async () => {
    let answer = { ...view([]), check: { round: 2, state: "done" as const } } as UpdatesView;
    let holdRead = false;
    const late = deferredResponse();
    vi.stubGlobal("fetch", async (path: string) => {
      if (path.endsWith("/updates")) return holdRead ? late.promise : Response.json(answer);
      if (path.endsWith("/diagnostics/crash")) return Response.json({ last: null });
      if (path.endsWith("/network")) return Response.json({ offline: false });
      if (path.endsWith("/updates/check")) return Response.json({ error: "offline" }, { status: 409 });
      throw new Error(`Unexpected request: ${path}`);
    });
    const { host, button } = await mount();
    holdRead = true;
    await act(async () => shellChanged());
    holdRead = false;
    answer = { ...answer, check: { round: 3, state: "done" } };
    await act(async () => { await expect(checkProgram()).rejects.toMatchObject({ code: "offline" }); });
    await act(async () => late.resolve(Response.json(answer)));
    expect(host.textContent).toContain(i18n.t("shell.update.checkOffline"));
    answer = { ...answer, check: { round: 4, state: "failed" }, progress: { state: "check_failed", detail: "Could not reach the release server." } };
    await act(async () => shellChanged());
    expect(host.textContent).not.toContain(i18n.t("shell.update.checkOffline"));
    expect(host.textContent).toContain("Could not reach the release server.");
    expect(button("shell.cmd.checkUpdates")).toBeDefined();
  });
});
