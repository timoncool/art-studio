import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CloudRouting from "../src/components/settings/CloudRouting";
import { BASE } from "../src/lib/api";
import { hasUnsaved } from "../src/lib/unsaved";
import i18n from "../src/lib/i18n";

const local = { mode: "local", stages: { create: "local", edit: "local", upscale: "local" } };
const mixed = { mode: "mixed", stages: { ...local.stages, edit: "cloud" } };
let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(invalid = false, storedLimit = "1.5") {
  const writes: [string, unknown][] = [];
  let refuseLimit = false;
  let refusePolicy = false;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (!init.method && url === BASE + "/cloud/policy") return Response.json(invalid ? { ...local, stages: mixed.stages } : local);
    if (!init.method && url === BASE + "/engine/settings") {
      return Response.json({ selection: { run_mode: "cloud", cloud_daily_limit_usd: storedLimit } });
    }
    const body = JSON.parse(String(init.body));
    writes.push([url, body]);
    if (init.method === "POST" && url === BASE + "/engine/select") {
      return Response.json(refuseLimit ? {} : { cloud_daily_limit_usd: body.value });
    }
    if (init.method === "PUT" && url === BASE + "/cloud/policy") return Response.json(refusePolicy ? local : body);
    throw new Error("unexpected endpoint");
  });
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<CloudRouting />));
  return { writes, fetch, rejectLimit: (v: boolean) => { refuseLimit = v; }, rejectPolicy: () => { refusePolicy = true; } };
}

const choose = (index: number, value: string) => act(() => {
  const select = host.querySelectorAll("select")[index];
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
});
const setLimit = (value: string) => act(() => {
  const input = host.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const submit = () => act(async () => host.querySelector("button")!.click());

it("reads the effective policy without enabling anything; applies only the explicit routes after the limit", async () => {
  const { writes, fetch } = await mount();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(host.querySelector("select")?.value).toBe("local");
  expect(host.querySelector("input")?.value).toBe("1.5");
  choose(0, "mixed");
  choose(2, "cloud");
  setLimit("0,025");
  expect(writes).toEqual([]);
  expect(hasUnsaved()).toBe(true);
  const changed = vi.fn();
  window.addEventListener("art:cloud-models-changed", changed);
  try {
    await submit();
    expect(writes).toEqual([
      [BASE + "/engine/select", { key: "cloud_daily_limit_usd", value: "0.025" }],
      [BASE + "/cloud/policy", mixed],
    ]);
    expect(changed).toHaveBeenCalledOnce();
    expect(hasUnsaved()).toBe(false);
    choose(0, "cloud");
    expect(host.querySelectorAll("select")).toHaveLength(1);
    await submit();
    expect(writes.at(-1)).toEqual([BASE + "/cloud/policy", {
      mode: "cloud", stages: { create: "cloud", edit: "cloud", upscale: "cloud" },
    }]);
  } finally {
    window.removeEventListener("art:cloud-models-changed", changed);
  }
});

it.each([["1e-3", "0.001"], ["0.1234567", "0.1234567"]])("reads a previously stored %s limit", async (stored, shown) => {
  await mount(false, stored);
  expect(host.querySelector("input")?.value).toBe(shown);
  choose(0, "cloud");
  expect(host.querySelector("button")?.disabled).toBe(false);
});

it("refuses invalid limits and never submits a cloud route on an unconfirmed limit", async () => {
  const m = await mount();
  choose(0, "cloud");
  for (const amount of ["", "-2", "1e2", "0.0000001", "10000.01"]) {
    setLimit(amount);
    expect(host.querySelector("button")?.disabled).toBe(true);
    expect(host.querySelector("input")?.getAttribute("aria-invalid")).toBe("true");
  }
  setLimit("0");
  m.rejectLimit(true);
  await submit();
  expect(m.writes).toEqual([[BASE + "/engine/select", { key: "cloud_daily_limit_usd", value: "0" }]]);
  expect(host.querySelector("[role=alert]")?.textContent).toBe(i18n.t("cloudRoutes.limitError"));
  m.rejectLimit(false);
  m.rejectPolicy();
  await submit();
  expect(host.querySelector("[role=alert]")?.textContent).toBe(i18n.t("cloudRoutes.routeError"));
  expect(hasUnsaved()).toBe(true);
  await submit();
  expect(m.writes.filter(([url]) => url.endsWith("/engine/select"))).toHaveLength(2);
});

it("does not fabricate a mode when a local policy contains a cloud route", async () => {
  const { writes } = await mount(true);
  expect(host.querySelector("select")).toBeNull();
  expect(host.querySelector("[role=alert]")?.textContent).toContain(i18n.t("cloudRoutes.loadError"));
  expect(writes).toEqual([]);
});
