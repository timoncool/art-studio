import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { art, type Recipe } from "../src/lib/art";
import { CloudCancelled, price, validQuote, type Quote } from "../src/lib/cloudTask";
import i18n from "../src/lib/i18n";

const quote: Quote = {
  provider: "openrouter", model: "cloud:openrouter:acme/paint", quote_id: "approved", can_submit: true,
  amount_microusd: 100_001, seed: 892, count: 2, stage: "edit", expires_in_s: 300,
  sent: { prompt: true, negative: false, source: true, mask: true, references: 1 },
};
const model = "cloud:openrouter:acme/paint";
const sent: { path: string; body: unknown }[] = [];
let answer: unknown;
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const buttons = () => dialog()!.querySelectorAll<HTMLButtonElement>("button");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  answer = quote;
  sent.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const path = new URL(url, "https://example.invalid").pathname;
    sent.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
    if (path === "/models") return Response.json({ models: [{ id: "opaque", place: "cloud" }] });
    if (path === "/cloud/quote") return Response.json(answer);
    if (path === "/tasks") return Response.json({ id: "task" });
    throw new Error(path);
  }));
});
afterEach(async () => {
  if (dialog()) await act(async () => { buttons()[0].click(); });
  vi.unstubAllGlobals();
});

async function launch(recipe: Recipe = { model }) {
  let result!: Promise<unknown>;
  await act(async () => {
    result = art.create(recipe, { project: "project", ahead: true }).catch((error: unknown) => error);
    await vi.dynamicImportSettled();
  });
  expect(dialog()).not.toBeNull();
  return { result };
}

it("requires deliberate approval, preserves exact money and snapshots the original recipe", async () => {
  const recipe = { model, prompt: "sky", count: 2, raw: { key: "value" }, cloud_approval: { quote_id: "old" } };
  const { result } = await launch(recipe);
  recipe.raw.key = "changed";
  expect(sent).toEqual([{ path: "/cloud/quote", body: {
    model, prompt: "sky", count: 2, raw: { key: "value" }, project: "project", first: true,
  } }]);
  expect(document.activeElement).toBe(buttons()[0]);
  expect(dialog()!.textContent).not.toContain(price(quote.amount_microusd, i18n.language));
  expect(buttons()[1].textContent).toContain(i18n.t("cloudApproval.pay"));
  expect(dialog()!.textContent).toContain("acme/paint");
  expect(dialog()!.textContent).toContain(i18n.t("cloudApproval.mask"));
  expect(dialog()!.textContent).not.toContain(i18n.t("cloudApproval.negative"));
  expect(window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, cancelable: true }))).toBe(false);
  await expect(art.create(recipe)).rejects.toBeInstanceOf(CloudCancelled);
  expect(sent).toHaveLength(1);
  await act(async () => { buttons()[1].click(); buttons()[1].click(); });
  expect(await result).toMatchObject({ id: "task" });
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual({ path: "/tasks", body: { ...sent[0].body as object,
    cloud_approval: { quote_id: quote.quote_id, amount_microusd: 100_001, seed: 892 } } });
  expect(dialog()).toBeNull();
});

it("recognises opaque cloud ids and cancellation never creates a task", async () => {
  await art.models();
  const { result } = await launch({ model: "opaque" });
  await act(async () => { buttons()[0].click(); });
  expect(await result).toBeInstanceOf(CloudCancelled);
  expect(sent.map(item => item.path)).toEqual(["/models", "/cloud/quote"]);
});

it.each([
  [{ ...quote, amount_microusd: null }, "failed"],
  [{ ...quote, sent: null }, "failed"],
  [{ ...quote, can_submit: false }, "previewOnly"],
])("does not allow submission for quote %j", async (reply, key) => {
  answer = reply;
  const { result } = await launch();
  expect(dialog()!.textContent).toContain(i18n.t("cloudApproval." + key));
  expect(buttons()[1].disabled).toBe(true);
  await act(async () => { buttons()[0].click(); });
  expect(await result).toBeInstanceOf(CloudCancelled);
  expect(sent.map(item => item.path)).toEqual(["/cloud/quote"]);
});

it("cannot pay after expiry even when timers have not fired", async () => {
  const { result } = await launch();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
  try {
    await act(async () => { buttons()[1].click(); });
    expect(dialog()!.textContent).toContain(i18n.t("cloudApproval.expired"));
    expect(buttons()[1].disabled).toBe(true);
  } finally {
    clock.mockRestore();
  }
  await act(async () => { buttons()[0].click(); });
  expect(await result).toBeInstanceOf(CloudCancelled);
  expect(sent.map(item => item.path)).toEqual(["/cloud/quote"]);
});

it("sends local requests without a quote and strips stale consent", async () => {
  const recipe = { model: "local", cloud_approval: { quote_id: "old" } };
  await art.create(recipe);
  expect(sent).toEqual([{ path: "/tasks", body: { model: "local" } }]);
  expect(dialog()).toBeNull();
});

it("preserves one microdollar and rejects unsafe amounts or seeds", () => {
  expect(price(1, "en")).toBe("0.000001");
  expect(price(1234567, "ru")).toBe("1,234567");
  expect(validQuote({ ...quote, amount_microusd: Number.MAX_SAFE_INTEGER + 1 })).toBe(false);
  expect(validQuote({ ...quote, seed: -1 })).toBe(false);
});
