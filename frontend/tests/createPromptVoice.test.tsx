import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import Editor from "../src/components/create/sections/style/Editor";
import { isPromptParam } from "../src/components/create/form/paramNames";
import type { ParamSpec } from "../src/lib/art";
import "../src/lib/i18n";

vi.mock("../src/components/voice/PromptVoice", () => ({
  default: ({ fieldKey, value, onChange }: { fieldKey: string; value: string; onChange: (next: string) => void }) =>
    <button type="button" data-test-field={fieldKey} onClick={() => onChange(value + "mist")} />,
}));

it("dictates separate style prompts without submitting the editor or changing the style name", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const done = vi.fn();
  try {
    await act(async () => root.render(<Editor style={null} onDone={done} />));
    const microphones = host.querySelectorAll<HTMLButtonElement>("[data-test-field]");
    expect(microphones).toHaveLength(2);
    expect(microphones[0].dataset.testField).not.toBe(microphones[1].dataset.testField);
    for (const button of microphones) expect(button.closest("label, button button")).toBeNull();
    const values = () => [...host.querySelectorAll("textarea")].map(area => area.value);
    await act(async () => microphones[1].click());
    expect(values()).toEqual(["", "mist"]);
    await act(async () => microphones[0].click());
    expect(values()).toEqual(["mist", "mist"]);
    expect(host.querySelector("input")!.value).toBe("");
    expect(done).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("limits optional model dictation to natural-language parameter keys", () => {
  const prompt = (key: string, kind = "text") => isPromptParam({ key, kind } as ParamSpec);
  expect(prompt("caption")).toBe(true);
  expect(prompt("negative_prompt")).toBe(true);
  for (const key of ["prompt_json", "model_path", "seed", "color", "reference_id"]) expect(prompt(key)).toBe(false);
  expect(prompt("prompt", "choice")).toBe(false);
});
