import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import ConfirmDialog from "../src/components/ConfirmDialog";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("confirmation dialog focus", () => {
  it.each([false, true])("restores the opener after Escape (disabled=%s)", async (disabled) => {
    function Fixture() {
      const [open, setOpen] = useState(false);
      return createElement("div", null,
        createElement("button", { type: "button", onClick: () => setOpen(true) }, "Open"),
        open && createElement(ConfirmDialog, {
          title: "Download a component",
          message: "One test component",
          confirmLabel: "Download",
          disabled,
          onConfirm: () => setOpen(false),
          onCancel: () => setOpen(false),
        }),
      );
    }

    const i18n = createInstance();
    await i18n.init({ lng: "en", resources: { en: { translation: en } } });
    const mount = document.body.appendChild(document.createElement("div"));
    const root = createRoot(mount);
    try {
      act(() => root.render(createElement(I18nextProvider, { i18n }, createElement(Fixture))));
      const opener = mount.querySelector("button")!;
      opener.focus();
      act(() => opener.click());
      const dialog = mount.querySelector("[role=alertdialog]")!;
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(document.activeElement?.textContent).toBe(disabled ? en.common.cancel : "Download");
      act(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(mount.querySelector("[role=alertdialog]")).toBeNull();
      expect(document.activeElement).toBe(opener);
    } finally {
      act(() => root.unmount());
      mount.remove();
    }
  });
});
