import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../src/lib/i18n";
import ModelSwitchNotice from "../src/components/create/ModelSwitchNotice";
import { useSwitchNotice } from "../src/components/create/modelSwitch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("the notice of a model switch", () => {
  beforeEach(() => {
    useSwitchNotice.setState({ notice: null });
    document.body.innerHTML = "";
  });

  it("shows one line for each change and one Undo that runs every undo in order", async () => {
    const order: string[] = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ModelSwitchNotice)));
    expect(host.querySelector(".cr-switch-notice")).toBeNull();
    act(() => useSwitchNotice.getState().show(
      [{ key: "create.switch.defaults", values: { model: "B", previous: "A" }, fields: [{ key: "create.steps" }, { text: "detail" }] }, { key: "lora.notice.off", values: { names: "Detail" } }],
      [() => order.push("sections"), () => order.push("model")],
    ));
    expect(host.querySelectorAll(".cr-switch-notice li")).toHaveLength(2);
    const undo = [...host.querySelectorAll("button")].find((button) => button.className.includes("cr-chip"));
    expect(undo).toBeDefined();
    act(() => undo!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(order).toEqual(["sections", "model"]);
    expect(host.querySelector(".cr-switch-notice")).toBeNull();
    act(() => root.unmount());
  });

  it("words the lines in full: the names of the values and the names a section brings", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ModelSwitchNotice)));
    act(() => useSwitchNotice.getState().show(
      [{ key: "create.switch.defaults", values: { model: "B", previous: "A" }, fields: [{ key: "create.steps" }, { text: "detail" }] }, { key: "lora.notice.off", values: { names: "Detail" } }],
      [],
    ));
    const texts = [...host.querySelectorAll(".cr-switch-notice li")].map((item) => item.textContent ?? "");
    expect(texts[0]).toContain("Steps, detail");
    expect(texts[0]).toContain("B");
    expect(texts[1]).toContain("LoRAs");
    expect(texts[1]).toMatch(/: Detail$/);
    act(() => root.unmount());
  });

  it("closes by itself after a few seconds and a close button hides it at once", async () => {
    vi.useFakeTimers();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ModelSwitchNotice)));
    act(() => useSwitchNotice.getState().show([{ key: "lora.notice.off", values: { names: "Detail" } }], []));
    expect(host.querySelector(".cr-switch-notice")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(8100); });
    expect(host.querySelector(".cr-switch-notice")).toBeNull();
    act(() => useSwitchNotice.getState().show([{ key: "lora.notice.off", values: { names: "Detail" } }], []));
    act(() => (host.querySelector(".cr-icon") as HTMLButtonElement).click());
    expect(host.querySelector(".cr-switch-notice")).toBeNull();
    act(() => root.unmount());
    vi.useRealTimers();
  });
});
