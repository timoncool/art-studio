import { createInstance } from "i18next";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PipelineIndex from "../src/components/scenarios/PipelineIndex";
import { savePipelineSteps, type Pipeline, type Step } from "../src/components/scenarios/pipelineClient";
import { WINDOW_ID } from "../src/lib/api";
import en from "../src/locales/en.json";

const editor = {
  edit: "Edit steps", moveUp: "Move up", moveDown: "Move down", stepLabel: "Step label",
  invalid: "Check the step labels and order.", save: "Save steps", reviewConflict: "Review changes",
};
const draftRecipe = String.raw`{"seed":18446744073709551615, "model":"offline", "raw":{"label":"Nested ] and \"quote\""}}`;
const finishRecipe = String.raw`{"seed":9007199254740993,"model":"offline"}`;
const draftStep = `{"id":"draft","recipe":${draftRecipe},"kind":"recipe","labe\\u006c":"Draft"}`;
const finishStep = `{"id":"finish","label":"Finish","kind":"recipe","recipe":${finishRecipe}}`;
const pins = `[ { "id":"seed", "label":"Seed", "step":"draft", "field":"seed" } ]`;
const initialSteps = `[ ${draftStep}, ${finishStep} ]`;
const definition = (revision = 1, steps = initialSteps, pinArray = pins, name = "Print") => (
  `{"id":"print","revision":${revision},"name":"${name}","steps":${steps},"pins":${pinArray}}`
);
const other = { id: "other", name: "Other", revision: 1, steps: [], pins: [] };
const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const conflict = () => answer({ error: "pipeline_conflict", revision: 4 }, 409);

let host: HTMLDivElement;
let root: Root;
let request: ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  vi.stubGlobal("fetch", request);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function button(text: string, index = 0) {
  const found = [...host.querySelectorAll("button")].filter((node) => node.textContent?.trim() === text)[index];
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

function activate(target: HTMLButtonElement) {
  target.focus();
  expect(document.activeElement).toBe(target);
  // A native keyboard activation dispatches a click with no pointer click count.
  return act(async () => target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
}

function changeLabel(index: number, label: string) {
  act(() => {
    const field = inputs()[index];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, label);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const inputs = () => [...host.querySelectorAll<HTMLInputElement>("form input")];
const labels = () => inputs().map(({ value }) => value);
const methods = () => request.mock.calls.map(([, init]) => init.method);
const submit = () => act(() => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

function seed(body: string) {
  request.mockResolvedValueOnce(answer({ pipelines: [JSON.parse(body), other] }))
    .mockResolvedValueOnce(new Response(body));
}

async function openEditor() {
  const i18n = createInstance();
  await i18n.init({ resources: { en: { translation: { ...en, scenarios: { ...en.scenarios, editor } } } }, lng: "en" });
  await act(async () => root.render(createElement(I18nextProvider, { i18n }, createElement(PipelineIndex))));
  await activate(button("Print"));
  await activate(button(editor.edit));
}

describe("saved pipeline steps", () => {
  it.each([false, true])("reorders by keyboard without changing recipe or pin tokens (explicit graph: %s)", async (explicit) => {
    const graph = explicit ? ',"edges":[{"from":{"step":"draft","port":"image"},"to":{"step":"finish","port":"source"}}]' : "";
    const dependentRecipe = finishRecipe.replace(/}$/, ',"operation":"refine","source":{"previous":true}}');
    const finish = explicit ? finishStep.replace(finishRecipe, dependentRecipe) : finishStep;
    const initial = definition(1, `[${draftStep},${finish}]`);
    seed(`${initial.slice(0, -1)}${graph}}`);
    let stored = "";
    request.mockImplementationOnce(async (url, init) => {
      expect(new URL(url, "http://studio.test").pathname).toBe("/pipelines/print");
      expect(new Headers(init.headers).get("x-art-window")).toBe(WINDOW_ID);
      expect(new Headers(init.headers).get("content-type")).toBe("application/json");
      stored = `{"id":"print",${String(init.body).slice(1, -1).replace('"revision":1', '"revision":2')}${graph}}`;
      return new Response(stored);
    }).mockImplementationOnce(async () => new Response(stored));
    await openEditor();
    expect(document.activeElement).toBe(inputs()[0]);
    expect(inputs()[0].labels?.[0].textContent).toBe(editor.stepLabel);
    expect(host.textContent).not.toContain(en.scenarios.rename);
    const move = button(editor.moveUp, 1);
    await activate(move);
    expect(document.activeElement).toBe(move);
    expect(labels()).toEqual(["Finish", "Draft"]);
    const label = 'Final "proof"';
    changeLabel(0, label);
    await activate(button(editor.save));

    expect(methods()).toEqual(["GET", "GET", "PUT"]);
    expect(request.mock.calls[2][1].body).toBe(
      `{"revision":1,"name":"Print","steps":[${finish.replace('"Finish"', JSON.stringify(label))},${draftStep}],"pins":${pins}}`,
    );
    expect(document.activeElement).toBe(button(editor.edit));
    await activate(button(en.scenarios.back));
    await activate(button("Print"));
    expect(methods()).toEqual(["GET", "GET", "PUT", "GET"]);
    expect([...host.querySelectorAll("ol li")].map((node) => node.textContent)).toEqual([label, "Draft"]);
  });

  it("refuses moving a previous-output recipe first and blocks blank or oversized labels", async () => {
    const dependent = finishStep.replace(finishRecipe, '{"model":"offline","operation":"refine","source":{"previous":true}}');
    const initial = definition(1, `[${draftStep},${dependent}]`);
    seed(`${initial.slice(0, -1)},"edges_derived":true,"edges":[{"from":{"step":"draft","port":"image"},"to":{"step":"finish","port":"source"}}]}`);
    await openEditor();
    changeLabel(1, "My finish");
    const move = button(editor.moveUp, 1);
    await activate(move);
    expect(document.activeElement).toBe(move);
    expect(labels()).toEqual(["Draft", "My finish"]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(editor.invalid);

    for (const invalid of ["   ", "📷".repeat(51)]) {
      changeLabel(0, invalid);
      expect(inputs()[0].getAttribute("aria-invalid")).toBe("true");
      submit();
    }
    expect(methods()).toEqual(["GET", "GET"]);
  });

  it("preserves the draft on 409, then requires review and a separate PUT on the latest revision", async () => {
    const latestRecipe = '{"model":"offline","seed":18446744073709551614}';
    const latestSteps = `[${finishStep.replace('"Finish"', '"Server finish"')},${draftStep.replace(draftRecipe, latestRecipe)}]`;
    const latestPins = pins.replace('"Seed"', '"Server seed"');
    seed(definition());
    request.mockResolvedValueOnce(conflict()).mockResolvedValueOnce(new Response(definition(4, latestSteps, latestPins, "Server print")))
      .mockResolvedValueOnce(new Response(definition(5, latestSteps.replace('"Draft"', '"My draft"'), latestPins, "Server print")));
    await openEditor();
    changeLabel(0, "My draft");
    await activate(button(editor.save));
    expect(methods()).toEqual(["GET", "GET", "PUT", "GET"]);
    expect(request.mock.calls[3][1].cache).toBe("no-store");
    expect(labels()).toEqual(["My draft", "Finish"]);
    expect(host.querySelector("form section")?.textContent).toContain("Server finish");
    submit();
    expect(request).toHaveBeenCalledTimes(4);

    await activate(button(editor.reviewConflict));
    expect(labels()).toEqual(["Server finish", "My draft"]);
    expect(request).toHaveBeenCalledTimes(4);
    await activate(button(editor.save));
    expect(request.mock.calls[4][1].body).toBe(
      `{"revision":4,"name":"Server print","steps":${latestSteps.replace('"Draft"', '"My draft"')},"pins":${latestPins}}`,
    );
    expect(host.querySelector("h1")?.textContent).toBe("Server print");
  });

  it.each(["PUT", "conflict GET"])("ignores a late %s after opening another definition", async (operation) => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    seed(definition());
    if (operation === "conflict GET") request.mockResolvedValueOnce(conflict());
    request.mockReturnValueOnce(pending).mockResolvedValueOnce(answer(other));
    await openEditor();
    changeLabel(0, "Old edit");
    await activate(button(editor.save));
    const active = request.mock.calls.at(-1)![1].signal!;
    await activate(button(en.scenarios.back));
    expect(active.aborted).toBe(true);
    await activate(button("Other"));
    await act(async () => finish(new Response(definition(operation === "PUT" ? 2 : 4, initialSteps, pins, "Old reply"))));
    expect(host.querySelector("h1")?.textContent).toBe("Other");
    expect(host.querySelector("form")).toBeNull();
    await activate(button(en.scenarios.back));
    expect(button("Print")).toBeDefined();
  });

  it("rejects missing or duplicate IDs and dangling or duplicate pin targets before PUT", async () => {
    const current: Pipeline = JSON.parse(definition());
    const [draft, finish] = current.steps;
    const [pin] = current.pins;
    const invalid: [Pipeline, Step[]][] = [
      [current, [draft]],
      [current, [draft, { ...finish, id: "" }]],
      [current, [draft, { ...finish, id: draft.id }]],
      [{ ...current, pins: [{ ...pin, step: "absent" }] }, current.steps],
      [{ ...current, pins: [pin, { ...pin, id: "another" }] }, current.steps],
    ];
    for (const [base, steps] of invalid) {
      await expect(savePipelineSteps(base, steps)).rejects.toMatchObject({ code: "pipeline_invalid" });
    }
    expect(request).not.toHaveBeenCalled();
  });
});
