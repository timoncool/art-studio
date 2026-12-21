import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import WorkDownload from "../src/components/viewer/WorkDownload";
import { useEscapeLayer } from "../src/lib/escape";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../src/lib/api", () => ({ BASE: "", WINDOW_ID: "test" }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([true, false])("only downloads on explicit activation (include parameters: %s)", (withParams) => {
  localStorage.removeItem("art.export.format");
  const closeViewer = vi.fn();
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, {status: 404}));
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
    const chooser = mount.querySelector("select")!;
    expect(document.activeElement).toBe(chooser);
    expect(chooser.value).toBe("webp");
    expect(mount.querySelector("a")!.download).toBe("local-work.webp");
    act(() => { chooser.value = "jpg"; chooser.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(mount.querySelector("input[type=checkbox]")).toBeNull();
    expect(mount.querySelector("input[type=range]")).not.toBeNull();
    expect(mount.querySelector("a")!.download).toBe("local-work.jpg");
    act(() => { chooser.value = "png"; chooser.dispatchEvent(new Event("change", { bubbles: true })); });
    const checkbox = mount.querySelector("input")!;
    const link = mount.querySelector("a")!;
    expect(checkbox.checked).toBe(true);
    expect(document.activeElement).toBe(chooser);
    if (!withParams) act(() => checkbox.click());
    expect(checkbox.checked).toBe(withParams);
    expect(link.getAttribute("href")).toBe(`/works/local-work/file?format=png${withParams ? "" : "&with_params=false"}`);
    expect(link.download).toBe("local-work.png");

    act(() => checkbox.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(mount.querySelector("a")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(closeViewer).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("/works/local-work/progress", expect.objectContaining({method: "HEAD"}));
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
    localStorage.removeItem("art.export.format");
    fetch.mockRestore();
  }
});

it("offers on-demand export only after the animation header is present", async () => {
  const probe = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, {headers: {"content-type": "image/apng", "x-animation-formats": "gif,mp4,webp"}}));
  const mount = document.body.appendChild(document.createElement("div"));
  const root = createRoot(mount);
  try {
    act(() => root.render(<WorkDownload id="abc" />));
    expect(probe).not.toHaveBeenCalled();
    await act(async () => mount.querySelector("button")!.click());
    expect(mount.querySelector('a[download="steps-abc.png"]')?.getAttribute("href")).toBe("/works/abc/progress");
    for (const ext of ["webp", "gif", "mp4"]) {
      expect(mount.querySelector('a[download="steps-abc.' + ext + '"]')?.getAttribute("href")).toBe("/works/abc/progress." + ext);
    }
    expect(probe).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    mount.remove();
    probe.mockRestore();
  }
});
