import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import VisionDevice from "../src/components/setup/VisionDevice";
import i18n from "../src/lib/i18n";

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
  vi.unstubAllGlobals();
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

it("refreshes the active device after automatic fallback during a CUDA request", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ device: { ...device, active: "cuda" } }))
    .mockResolvedValueOnce(Response.json({ error: "vision_invalid" }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ device: { ...device, cuda_available: false } }));
  vi.stubGlobal("fetch", fetch);
  await mount();
  await act(async () => radio("cuda").click());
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
  await act(async () => radio("cuda").click());
  expect(radio("auto").checked).toBe(true);
  expect(radio("cpu").disabled).toBe(true);
  await act(async () => finish(Response.json({ device: { ...device, requested: "cuda", restart_required: true } })));
  expect(radio("cuda").checked).toBe(true);
  expect(radio("cpu").disabled).toBe(false);
});

it("offers retry rather than assuming a CPU backend when the device status is absent", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ device })));
  await mount();
  expect(radio("cpu").disabled).toBe(true);
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(radio("cpu").disabled).toBe(false);
});
