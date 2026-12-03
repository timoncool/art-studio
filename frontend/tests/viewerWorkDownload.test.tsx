import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import WorkDownload from "../src/components/viewer/WorkDownload";
import { useEscapeLayer } from "../src/lib/escape";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../src/lib/api", () => ({ BASE: "", WINDOW_ID: "test" }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([true, false])("only downloads on explicit activation (include parameters: %s)", (withParams) => {
  const closeViewer = vi.fn();
  const fetch = vi.spyOn(globalThis, "fetch");
  const download = vi.fn((event: Event) => event.preventDefault());
  const mount = document.body.appendChild(document.createElement("div"));
  const root = createRoot(mount);
  mount.addEventListener("click", (event) => {
    if (event.target instanceof HTMLAnchorElement) download(event);
  });

  function Viewer() {
    useEscapeLayer(closeViewer);
    return <WorkDownload id="local-work" />;
  }

  try {
    act(() => root.render(<Viewer />));
    const trigger = mount.querySelector("button")!;
    expect(mount.querySelector("a")).toBeNull();
    act(() => trigger.click());
    const checkbox = mount.querySelector("input")!;
    const link = mount.querySelector("a")!;
    expect(checkbox.checked).toBe(true);
    expect(document.activeElement).toBe(checkbox);
    if (!withParams) act(() => checkbox.click());
    expect(checkbox.checked).toBe(withParams);
    expect(link.getAttribute("href")).toBe(`/works/local-work/file${withParams ? "" : "?with_params=false"}`);
    expect(link.download).toBe("local-work.png");

    act(() => checkbox.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(mount.querySelector("a")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(closeViewer).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();

    act(() => trigger.click());
    const reopenedCheckbox = mount.querySelector("input")!;
    expect(reopenedCheckbox.checked).toBe(true);
    if (!withParams) act(() => reopenedCheckbox.click());
    act(() => mount.querySelector("a")!.click());
    expect(download).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    mount.remove();
    fetch.mockRestore();
  }
});
