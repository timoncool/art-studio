import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FiltersMenu, PresetsMenu } from "../src/components/models/FilterMenus";
import { filterCount } from "../src/components/models/filterCount";
import { useModels } from "../src/components/models/modelsStore";
import i18n from "../src/lib/i18n";

const off = { installed: false, early: false, paid: false, banned: false };
const initial = useModels.getInitialState();

it("counts every enabled secondary filter and only counts hidden authors when enabled", () => {
  expect(filterCount(off, false, 3)).toBe(0);
  expect(filterCount({ ...off, installed: true }, true, 3)).toBe(2);
  expect(filterCount({ ...off, installed: true, banned: true }, true, 3)).toBe(5);
  expect(filterCount({ ...off, early: true, paid: true, banned: true }, false, 0)).toBe(2);
});

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await i18n.changeLanguage("en");
  useModels.setState({ hide: off, favouritesOnly: false, banned: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useModels.setState(initial, true);
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("omits zero and counts only the hidden authors of the selected source", async () => {
  await act(async () => root.render(createElement(FiltersMenu, { source: "civitai" })));
  const summary = host.querySelector("summary");
  expect(summary?.textContent).toBe("Filters");
  await act(async () => useModels.setState({
    favouritesOnly: true,
    hide: { ...off, installed: true },
    banned: ["civitai:ann", "civitai:bob", "civitai:cam", "civitai-other:dan"],
  }));
  expect(summary?.textContent).toBe("Filters (2)");
  await act(async () => useModels.getState().setHide({ banned: true }));
  expect(summary?.textContent).toBe("Filters (5)");
  await act(async () => root.render(createElement(FiltersMenu, { source: "civitai-other" })));
  expect(summary?.textContent).toBe("Filters (3)");
});

it("keeps the panel open on Space activation and returns focus on Escape", async () => {
  await act(async () => root.render(createElement(FiltersMenu, { source: "civitai" })));
  const panel = host.querySelector("details")!;
  const summary = panel.querySelector("summary")!;
  const paidLabel = [...panel.querySelectorAll("label")].find((label) => label.textContent === "Hide paid")!;
  const paid = paidLabel.querySelector("input")!;
  panel.open = true;
  paid.focus();
  expect(document.activeElement).toBe(paid);
  const space = { key: " ", code: "Space", bubbles: true, cancelable: true };
  await act(async () => {
    expect(paid.dispatchEvent(new KeyboardEvent("keydown", space))).toBe(true);
    expect(paid.dispatchEvent(new KeyboardEvent("keyup", space))).toBe(true);
    // Happy DOM does not synthesize the click from native Space activation.
    paid.click();
  });
  expect(paid.checked).toBe(true);
  expect(useModels.getState().hide.paid).toBe(true);
  expect(panel.open).toBe(true);
  expect(document.activeElement).toBe(paid);
  expect(summary.textContent).toBe("Filters (1)");

  await act(async () => {
    paid.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(panel.open).toBe(false);
  expect(document.activeElement).toBe(summary);
});

it("announces a stale preset as status and applies warning tone only to its icon", async () => {
  useModels.setState({ presetProblem: "Old" });
  await act(async () => root.render(createElement(PresetsMenu, { source: "civitai" })));
  const status = host.querySelector('[role="status"]');
  expect(status?.textContent).toContain("Old");
  expect(status?.querySelector('svg.tone-warn[aria-hidden="true"]')).not.toBeNull();
  expect(status?.matches(".bad, .warn, .tone-warn")).toBe(false);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
