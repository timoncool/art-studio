import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConsentDialog } from "../src/components/models/FamilyBits";
import type { Consent } from "../src/components/models/familiesLogic";
import { useFamilies } from "../src/components/models/familiesStore";
import { familiesApi } from "../src/lib/families";
import { fmtBytes } from "../src/lib/format";

vi.mock("react-i18next", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-i18next")>(),
  useTranslation: () => ({
    t: (key: string, options?: { size?: string }) => options?.size ? `${key} ${options.size}` : key,
  }),
}));

const licenceUrl = "https://example.test/model-license";
const mixed: Consent = {
  ask: { set: "two-families" },
  name: "Two-family set",
  bytes: 1024,
  free: 4096,
  fits: true,
  files: ["first.safetensors", "second.safetensors"],
  exact: true,
  modelTerms: [
    {
      id: "first", name: "First family", licence: { name: "Apache License 2.0", url: licenceUrl },
      access: "open", original_access: "on_request",
    },
    {
      id: "second", name: "Second family", licence: { name: null, url: null },
      access: "on_request", original_access: "on_request",
    },
  ],
};

let host: HTMLDivElement;
let root: Root;
let original: ReturnType<typeof useFamilies.getState>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  original = useFamilies.getState();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useFamilies.setState(original, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(consent: Consent) {
  useFamilies.setState({ asking: consent, starting: false });
  act(() => root.render(createElement(ConsentDialog, { onStarted: vi.fn() })));
  const dialog = host.querySelector<HTMLElement>('[role="alertdialog"]');
  if (!dialog) throw new Error("The download confirmation was not shown");
  return dialog;
}

function buttonIn(dialog: HTMLElement, label: string) {
  const button = [...dialog.querySelectorAll("button")].find((one) => one.textContent?.trim() === label);
  if (!button) throw new Error(`Missing dialog button: ${label}`);
  return button;
}

describe("model download confirmation", () => {
  it("keeps the exact minimum weight recoverable after cancellation or plan denial without starting a download", async () => {
    const install = vi.spyOn(familiesApi, "install").mockRejectedValue(new Error("Unexpected download"));
    const canConfirm = vi.fn(() => false);
    const ask = { family: "first", quant: "Q8", only: ["first-weight-q8"] };
    const minimum: Consent = {
      ...mixed,
      ask,
      name: "First family",
      bytes: 8_500_000_000,
      free: 16_000_000_000,
      files: [mixed.files[0]],
      modelTerms: [mixed.modelTerms[0]],
      canConfirm,
    };
    useFamilies.getState().chooseQuant("first", "Q8");

    const dialog = show(minimum);
    expect(dialog.querySelector("a")?.textContent?.trim()).toBe("Apache License 2.0");
    expect(dialog.querySelector("a")?.getAttribute("href")).toBe(licenceUrl);
    expect(dialog.textContent).toContain(`models.families.consentSize ${fmtBytes(8_500_000_000)}`);
    expect(dialog.textContent).toContain("first.safetensors");
    expect(dialog.textContent).not.toContain("second.safetensors");

    act(() => buttonIn(dialog, "common.cancel").click());
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(useFamilies.getState().asking).toBeNull();
    expect(useFamilies.getState().quants.first).toBe("Q8");
    expect(canConfirm).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();

    const reopened = show(minimum);
    await act(async () => buttonIn(reopened, "setup.downloadOne").click());
    expect(canConfirm).toHaveBeenCalledExactlyOnceWith({ family: "first", quant: "Q8", only: ["first-weight-q8"] });
    expect(install).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(useFamilies.getState()).toMatchObject({
      asking: null, starting: false, failed: null, last: null, quants: { first: "Q8" },
      installProblem: { text: expect.any(String) },
    });

    expect(show(minimum).textContent).toContain("first.safetensors");
    expect(useFamilies.getState().asking?.ask).toEqual({ family: "first", quant: "Q8", only: ["first-weight-q8"] });
  });

  it("shows each family's licence and file access, with original access only when it differs", () => {
    const dialog = show(mixed);
    expect(dialog.textContent).toContain("first.safetensors, second.safetensors");
    const items = [...dialog.querySelectorAll("li")];
    expect(items).toHaveLength(2);

    const first = items.find((item) => item.textContent?.includes("First family"));
    const licence = first?.querySelector("a");
    expect(licence?.textContent?.trim()).toBe("Apache License 2.0");
    expect(licence?.getAttribute("href")).toBe(licenceUrl);
    expect(first?.textContent).toContain("models.families.open");
    expect(first?.textContent).toContain("models.families.originalOnRequest");

    const second = items.find((item) => item.textContent?.includes("Second family"));
    expect(second?.textContent).toContain("models.families.licenceUnknown");
    expect(second?.textContent).toContain("models.families.onRequest");
    expect(second?.textContent).not.toContain("models.families.original");
    expect(second?.querySelector("a")).toBeNull();

    expect(buttonIn(dialog, "setup.downloadOne").disabled).toBe(false);
    expect(buttonIn(dialog, "common.cancel").disabled).toBe(false);
  });

  it("hides the model terms and keeps Download disabled when there are no files", () => {
    const dialog = show({ ...mixed, files: [], bytes: 0 });
    expect(dialog.textContent).toContain("models.families.consentEmpty");
    expect(dialog.textContent).not.toContain("First family");
    expect(dialog.textContent).not.toContain("Second family");
    expect(dialog.querySelector("a, li")).toBeNull();
    expect(buttonIn(dialog, "setup.downloadOne").disabled).toBe(true);
    expect(buttonIn(dialog, "common.cancel").disabled).toBe(false);
  });
});
