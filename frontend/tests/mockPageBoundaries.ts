import { vi } from "vitest";

// Keep disconnected callbacks to simulate an already queued notification
// arriving after React switched projects, filters, or continuation cursors.
export function mockPageBoundaries() {
  const entries: { root: Element | Document | null; notify: (visible?: boolean) => void }[] = [];
  vi.stubGlobal("IntersectionObserver", class {
    private signal: (visible?: boolean) => void;
    private root: Element | Document | null;
    constructor(callback: (changes: { isIntersecting: boolean }[]) => void, options?: IntersectionObserverInit) {
      this.signal = (visible = true) => callback([{ isIntersecting: visible }]);
      this.root = options?.root ?? null;
    }
    observe(target: Element) {
      if (target.hasAttribute("data-page-boundary")) entries.push({ root: this.root, notify: this.signal });
    }
    unobserve() {}
    disconnect() {}
  });
  return () => {
    const entry = entries.at(-1);
    if (!entry) throw new Error("Missing gallery continuation observer");
    return entry;
  };
}
