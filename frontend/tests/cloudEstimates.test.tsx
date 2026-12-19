import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CloudEstimates from "../src/components/settings/CloudEstimates";
import i18n from "../src/lib/i18n";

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

it("multiplies exact local rates in microdollars without submitting or assuming unknown prices are free", async () => {
  const row = { family: "cloud:a", name: "A", provider: "fixture", width: 64, height: 64, amount_microusd: "124" };
  const fetch = vi.fn().mockResolvedValue(Response.json({ catalog_available: true, estimates: [row, { ...row, family: "cloud:b", amount_microusd: null }] }));
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<CloudEstimates />));
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "3");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.querySelector("output")?.textContent).toMatch(/^0[.,]000372 USD$/);
  const select = host.querySelector("select")!;
  await act(async () => {
    select.value = "cloud:b";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.textContent).toContain(i18n.t("settings.estimate.unknown"));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toMatch(/\/cloud\/estimates$/);
  expect(fetch.mock.calls[0][1].method).toBeUndefined();
});

it("does not invent a price or request keys when the catalogue is missing", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ catalog_available: false, estimates: [] })));
  await act(async () => root.render(<CloudEstimates />));
  expect(host.textContent).toContain(i18n.t("settings.estimate.missing"));
  expect(host.querySelector("output,button,input")).toBeNull();
});
