import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import VisionDevice from "../src/components/setup/VisionDevice";
import i18n from "../src/lib/i18n";
import ModelsSection from "../src/components/setup/ModelsSection";
import { api } from "../src/lib/api";

const device = { requested: "auto", active: "cpu", cuda_available: true, restart_required: false };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const radio = (value: string) => host.querySelector<HTMLInputElement>('input[value="' + value + '"]')!;
const mount = () => act(async () => root.render(<VisionDevice />));

it("shows the requested selection device separately from the active device and never writes generation settings", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit = {}) => Response.json({
    device: init.method === "POST" ? { ...device, requested: "cuda", restart_required: true } : device,
  }));
  vi.stubGlobal("fetch", fetch);
  await mount();
  expect(fetch.mock.calls[0][0]).toMatch(/\/vision\/status$/);
  expect(radio("auto").checked).toBe(true);
  expect(host.querySelectorAll("input")).toHaveLength(3);
  await act(async () => radio("cuda").click());
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0]).toMatch(/\/vision\/device$/);
  expect(fetch.mock.calls[1][1]).toMatchObject({ method: "POST", body: JSON.stringify({ device: "cuda" }) });
  expect(radio("cuda").checked).toBe(true);
  expect(host.textContent).toContain(i18n.t("settings.vision.active", { device: "CPU" }));
  expect(host.textContent).toContain(i18n.t("settings.vision.restart"));
});

it("uses a compact native radio group for Vulkan + CPU and reports the actual device separately", async () => {
  const hybrid = { ...device, active: "cuda", vulkan_available: true };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ device: hybrid }))
    .mockResolvedValueOnce(Response.json({ device: { ...hybrid, requested: "vulkan", restart_required: true } }));
  vi.stubGlobal("fetch", fetch);
  host.style.width = "320px";
  await mount();
  const options = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  expect(options.map(option => option.value)).toEqual(["auto", "cuda", "vulkan", "cpu"]);
  expect(options.every(option => option.name === radio("auto").name && !option.hasAttribute("tabindex"))).toBe(true);
  expect(radio("auto").checked).toBe(true);
  const vulkan = radio("vulkan");
  expect(vulkan.labels?.[0].textContent).toContain("Vulkan + CPU");
  expect(document.getElementById(vulkan.getAttribute("aria-describedby")!)?.textContent)
    .toContain(i18n.t("settings.vision.vulkanHint"));
  const grid = vulkan.closest("label")!.parentElement!;
  expect(grid.classList.contains("grid-cols-2")).toBe(true);
  expect(grid.classList.contains("@lg:grid-cols-4")).toBe(true);
  vulkan.focus();
  await act(async () => vulkan.click());
  expect(fetch.mock.calls[1][1]).toMatchObject({ method: "POST", body: JSON.stringify({ device: "vulkan" }) });
  expect(vulkan.checked).toBe(true);
  expect(document.activeElement).toBe(vulkan);
  expect(host.textContent).toContain(i18n.t("settings.vision.active", { device: "CUDA" }));
  expect(host.textContent).toContain(i18n.t("settings.vision.restart"));
});

it("updates explicit CUDA with the actual graph assignments and selected models", async () => {
  vi.useFakeTimers();
  const snapshot = { ...device, requested: "cuda", active: "cuda", models: ["SAM 2.1 Tiny", "SAM 3"] };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ device: { ...snapshot, cuda_assignment: null } }))
    .mockResolvedValueOnce(Response.json({ device: { ...snapshot, cuda_assignment: "cpu" } }))
    .mockResolvedValueOnce(Response.json({ device: { ...snapshot, cuda_assignment: "mixed" } }));
  vi.stubGlobal("fetch", fetch);
  await mount();
  expect(host.textContent).toContain(i18n.t("settings.vision.planned", { device: "CUDA" }));
  expect(host.textContent).toContain("SAM 2.1 Tiny · SAM 3");
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(host.textContent).toContain(i18n.t("settings.vision.active", { device: "CPU" }));
  expect(radio("cuda").checked).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(host.textContent).toContain(i18n.t("settings.vision.active", { device: "CUDA + CPU" }));
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("does not claim active models when selection files are missing", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ device: { ...device, models: [] } })));
  await mount();
  expect(host.textContent).toContain(i18n.t("settings.vision.noModels"));
  expect(host.textContent).not.toContain(i18n.t("settings.vision.active", { device: "CPU" }));
  expect(radio("cpu").disabled).toBe(false);
});

it("names the active hybrid device after restarting", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({
    device: { ...device, requested: "vulkan", active: "vulkan", vulkan_available: true },
  })));
  await mount();
  expect(host.querySelector('[role="status"]')?.textContent)
    .toContain(i18n.t("settings.vision.active", { device: "Vulkan + CPU" }));
  expect(host.textContent).not.toContain(i18n.t("settings.vision.restart"));
});

it.each([undefined, false])("hides unconfigured Vulkan but retains a disabled saved choice (%s)", async (availability) => {
  const base = { ...device, vulkan_available: availability };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ device: base }))
    .mockResolvedValueOnce(Response.json({ device: { ...base, requested: "vulkan" } }));
  vi.stubGlobal("fetch", fetch);
  await mount();
  expect(radio("vulkan")).toBeNull();
  expect(radio("auto").checked).toBe(true);
  await act(async () => root.render(<VisionDevice key="reopened" />));
  expect(radio("vulkan").disabled).toBe(true);
  expect(radio("vulkan").checked).toBe(true);
  expect(radio("auto").disabled).toBe(false);
  expect(host.textContent).toContain(i18n.t("settings.vision.vulkanUnavailable"));
  expect(host.textContent).toContain(i18n.t("settings.vision.active", { device: "CPU" }));
  await act(async () => radio("vulkan").click());
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("disables unavailable CUDA and restores the last confirmed choice on a refusal", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit = {}) => init.method === "POST"
    ? Response.json({ error: "refused" }, { status: 409 })
    : Response.json({ device: { ...device, cuda_available: false } }));
  vi.stubGlobal("fetch", fetch);
  await mount();
  expect(radio("cuda").disabled).toBe(true);
  expect(host.textContent).toContain(i18n.t("settings.vision.unavailable"));
  await act(async () => radio("cuda").click());
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => radio("cpu").click());
  expect(radio("auto").checked).toBe(true);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(i18n.t("settings.vision.write"));
});

it("reflects automatic CUDA fallback while settings stay open, without a write or a focus change", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ device: { ...device, active: "cuda" } }))
    .mockRejectedValueOnce(new Error("temporary interruption"))
    .mockResolvedValueOnce(Response.json({ device: { ...device, cuda_available: false } }));
  vi.stubGlobal("fetch", fetch);
  await mount();
  radio("auto").focus();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(host.textContent).toContain(i18n.t("settings.vision.active", { device: "CUDA" }));
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(host.textContent).toContain(i18n.t("settings.vision.active", { device: "CPU" }));
  expect(radio("auto").checked).toBe(true);
  expect(document.activeElement).toBe(radio("auto"));
  expect(radio("cuda").disabled).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls.every(([url]) => url.endsWith("/vision/status"))).toBe(true);
  expect(fetch.mock.calls[2][1].headers).toMatchObject({ "x-hub-skip": "1" });
});

it("does not overlap polls or replace a saved CPU choice with a late Auto snapshot", async () => {
  vi.useFakeTimers();
  let finish!: (response: Response) => void;
  const automatic = { ...device, active: "cuda" };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ device: automatic }))
    .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({ device: { ...automatic, requested: "cpu", restart_required: true } }));
  vi.stubGlobal("fetch", fetch);
  await mount();
  await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => radio("cpu").click());
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  await act(async () => finish(Response.json({ device: automatic })));
  expect(radio("cpu").checked).toBe(true);
  expect(host.textContent).toContain(i18n.t("settings.vision.restart"));
});

it("refreshes the active device after automatic fallback during a CUDA request", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ device: { ...device, active: "cuda" } }))
    .mockResolvedValueOnce(Response.json({ error: "vision_invalid" }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ device: { ...device, cuda_available: false } }));
  vi.stubGlobal("fetch", fetch);
  await mount();
  radio("cuda").focus();
  await act(async () => radio("cuda").click());
  expect(document.activeElement).toBe(radio("auto"));
  expect(fetch.mock.calls[2][0]).toMatch(/\/vision\/status$/);
  expect(radio("auto").checked).toBe(true);
  expect(radio("cuda").disabled).toBe(true);
  expect(host.textContent).toContain(i18n.t("settings.vision.active", { device: "CPU" }));
  expect(host.textContent).not.toContain(i18n.t("settings.vision.restart"));
  expect(host.textContent).toContain(i18n.t("settings.vision.unavailable"));
});

it("does not confirm a new device until it has been saved", async () => {
  let finish!: (response: Response) => void;
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ device }))
    .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetch);
  await mount();
  radio("cuda").focus();
  await act(async () => radio("cuda").click());
  expect(radio("cuda").disabled).toBe(false);
  expect(radio("cuda").getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(radio("cuda"));
  expect(radio("auto").checked).toBe(true);
  expect(radio("cpu").disabled).toBe(true);
  await act(async () => finish(Response.json({ device: { ...device, requested: "cuda", restart_required: true } })));
  expect(radio("cuda").checked).toBe(true);
  expect(document.activeElement).toBe(radio("cuda"));
  expect(radio("cpu").disabled).toBe(false);
});

it("keeps the native selection group accessible from Models even when the component catalog fails", async () => {
  vi.spyOn(api, "setupStatus").mockRejectedValue(new Error("catalog unavailable"));
  vi.spyOn(api, "engineSettings").mockRejectedValue(new Error("generation unavailable"));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ device })));
  await act(async () => root.render(<ModelsSection />));
  expect(host.textContent).toContain("catalog unavailable");
  expect(host.querySelector("fieldset legend")?.textContent).toBe(i18n.t("settings.vision.title"));
  expect(radio("auto").checked).toBe(true);
  expect(radio("auto").name).toBeTruthy();
  for (const choice of ["auto", "cuda", "cpu"]) {
    expect(radio(choice).type).toBe("radio");
    expect(radio(choice).name).toBe(radio("auto").name);
    expect(radio(choice).labels?.length).toBe(1);
  }
});

it("offers retry rather than assuming a CPU backend when the device status is absent", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({ device: { ...device, requested: "cpu" } })));
  await mount();
  expect(radio("cpu").disabled).toBe(true);
  const retry = host.querySelector<HTMLButtonElement>("button")!;
  retry.focus();
  await act(async () => retry.click());
  expect(document.activeElement).toBe(retry);
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => retry.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(radio("cpu").disabled).toBe(false);
  expect(document.activeElement).toBe(radio("cpu"));
});

it("keeps a pending retry focused without duplicating requests or stealing focus on recovery", async () => {
  let finish!: (response: Response) => void;
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({}))
    .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetch);
  await mount();
  const retry = host.querySelector<HTMLButtonElement>("button")!;
  retry.focus();
  await act(async () => retry.click());
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  await act(async () => retry.click());
  expect(fetch).toHaveBeenCalledTimes(2);
  const next = host.appendChild(document.createElement("button"));
  next.focus();
  await act(async () => finish(Response.json({ device })));
  expect(radio("auto").checked).toBe(true);
  expect(document.activeElement).toBe(next);
});
