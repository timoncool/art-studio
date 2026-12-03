import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TrainingProgress, { type TrainingProgressLabels, type TrainingProgressState } from "../src/components/training/TrainingProgress";

const labels: TrainingProgressLabels = {
  stages: {
    preparingImages: "Preparing images",
    preparingCaptions: "Preparing captions",
    training: "Training",
    stopped: "Stopped",
    failed: "Training failed",
    completed: "Training completed",
  },
  progress: "Training steps completed",
  step: "Step",
  total: "Total steps",
  loss: "Latest loss",
  eta: "Estimated time remaining",
  unknown: "Unknown",
  failure: "Check the training inputs before trying again.",
  stop: "Stop training",
  stopping: "Requesting stop",
  stopFailed: "The stop request failed. Try again.",
};

const training = { stage: "training", step: 1250, total: 2000, loss: 0.0325, etaSeconds: 42 } as const;
const onStop = vi.fn<() => void | Promise<void>>();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onStop.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function mount(state: TrainingProgressState) {
  act(() => root.render(<TrainingProgress state={state} labels={labels} locale="en-US" onStop={onStop} />));
}

const values = () => Array.from(host.querySelectorAll("dd"), (detail) => detail.textContent);

it("exposes measured step progress and its supplied loss and ETA", () => {
  mount(training);
  expect(host.querySelector('[role="status"]')?.textContent).toBe(labels.stages.training);
  const progress = host.querySelector("progress");
  expect(progress?.getAttribute("aria-label")).toBe(labels.progress);
  expect(progress?.getAttribute("value")).toBe("1250");
  expect(progress?.getAttribute("max")).toBe("2000");
  expect(values()).toEqual(["1,250", "2,000", "0.0325", "42 sec"]);
});

it.each([
  [{ step: null }, ["Unknown", "2,000", "0.0325", "42 sec"], false],
  [{ total: null, etaSeconds: null }, ["1,250", "Unknown", "0.0325", "Unknown"], false],
  [{ step: 0, loss: null }, ["0", "2,000", "Unknown", "42 sec"], true],
  [{ step: 2001 }, ["2,001", "2,000", "0.0325", "42 sec"], false],
  [{ step: NaN, total: 0, loss: Infinity, etaSeconds: -1 }, ["Unknown", "Unknown", "Unknown", "Unknown"], false],
] as const)("keeps metrics independent with %j", (metrics, expected, hasProgress) => {
  mount({ ...training, ...metrics });
  expect(values()).toEqual(expected);
  expect(Boolean(host.querySelector("progress"))).toBe(hasProgress);
});

it("keeps focus and sends only one stop while pending across running stages", async () => {
  let resolveStop!: () => void;
  onStop.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveStop = resolve; }));
  mount({ stage: "preparingImages" });
  const button = host.querySelector("button")!;
  button.focus();
  expect(host.querySelector('[role="status"]')?.textContent).toBe(labels.stages.preparingImages);
  expect(host.querySelector("progress")).toBeNull();
  act(() => {
    button.click();
    button.click();
  });
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.textContent).toBe(labels.stopping);

  mount({ stage: "preparingCaptions" });
  expect(host.querySelector('[role="status"]')?.textContent).toBe(labels.stages.preparingCaptions);
  mount(training);
  act(() => button.click());
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(button);

  mount({ stage: "failed" });
  await act(async () => resolveStop());
  expect(host.querySelector('[role="status"]')?.textContent).toBe(labels.stages.failed);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(labels.failure);
  expect(host.querySelector("progress")).toBeNull();
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.tabIndex).toBe(-1);
  expect(document.activeElement).toBe(button);
  act(() => button.click());
  expect(onStop).toHaveBeenCalledTimes(1);
});

it.each(["stopped", "completed"] as const)("reports %s without inventing a progress value", (stage) => {
  mount({ stage });
  expect(host.querySelector('[role="status"]')?.textContent).toBe(labels.stages[stage]);
  expect(host.querySelector("progress")).toBeNull();
  const button = host.querySelector("button")!;
  expect(button.getAttribute("aria-disabled")).toBe("true");
  act(() => button.click());
  expect(onStop).not.toHaveBeenCalled();
});

it("shows localized stop failure without exposing a backend path and allows retry", async () => {
  onStop.mockRejectedValueOnce(new Error("C:/trainer/private/run.json"));
  mount(training);
  const button = host.querySelector("button")!;
  await act(async () => button.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(labels.stopFailed);
  expect(host.textContent).not.toContain("C:/trainer/private/run.json");
  expect(button.getAttribute("aria-disabled")).toBe("false");
  await act(async () => button.click());
  expect(onStop).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
