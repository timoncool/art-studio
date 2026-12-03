import { act, createElement, StrictMode, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FirstRunAsk from "../src/components/setup/FirstRunAsk";
import { setConsent } from "../src/lib/consents";
import type { ModelTerms } from "../src/lib/families";

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../src/lib/consents", () => ({
  useConsent: () => ({ given: true, loading: false }),
  setConsent: vi.fn().mockResolvedValue(undefined),
}));

const modelTerms: ModelTerms = {
  id: "local-model",
  name: "Local model",
  licence: { name: "Example licence", url: "https://example.test/model-license" },
  access: "open",
  original_access: "on_request",
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function show(props: Partial<ComponentProps<typeof FirstRunAsk>> = {}) {
  const onConfirm = vi.fn();
  act(() => root.render(createElement(StrictMode, null, createElement(FirstRunAsk, {
    name: "Recommended set", sizeText: "1 KiB", need: 1024, free: 4096, onConfirm, onCancel: vi.fn(), ...props,
  }))));
  const dialog = host.querySelector<HTMLElement>('[role="alertdialog"]');
  const confirm = [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === "setup.downloadOne");
  return { dialog, confirm, onConfirm };
}

describe("download confirmation from quick start", () => {
  it("waits for explicit confirmation when there are model terms, even with download consent already given", async () => {
    const { dialog, confirm, onConfirm } = show({ modelTerms });
    expect(dialog?.textContent).toContain(modelTerms.name);
    expect(dialog?.querySelector("a")?.textContent?.trim()).toBe(modelTerms.licence.name);
    expect(dialog?.querySelector("a")?.getAttribute("href")).toBe(modelTerms.licence.url);
    expect(dialog?.textContent).toContain("models.families.open");
    expect(dialog?.textContent).toContain("models.families.originalOnRequest");
    expect(dialog?.querySelector('input[type="checkbox"]')).toBeNull();
    expect(confirm?.disabled).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();

    await act(async () => confirm?.click());
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(setConsent).not.toHaveBeenCalled();
  });

  it("skips the ordinary download question if consent was given and the files fit", () => {
    const { dialog, onConfirm } = show();
    expect(dialog).toBeNull();
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("shows the model terms but prevents download when there is not enough free space", () => {
    const { dialog, confirm, onConfirm } = show({ modelTerms, free: 512 });
    expect(dialog?.textContent).toContain("downloads.noSpace");
    expect(dialog?.textContent).toContain(modelTerms.name);
    expect(confirm?.disabled).toBe(true);
    act(() => confirm?.click());
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
