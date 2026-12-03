import { expect, it, vi } from "vitest";
import { flash } from "../src/lib/mcpBridge";

it("refreshes a repeated bridge target highlight", () => {
  const highlight = "mcp-agent-target";
  const form = document.createElement("form");
  const target = document.createElement("input");
  const other = document.createElement("input");
  const removed = document.createElement("input");
  const onFocus = vi.fn();
  const onKeyDown = vi.fn();
  const onSubmit = vi.fn();
  form.addEventListener("focus", onFocus, true);
  form.addEventListener("focusin", onFocus);
  form.addEventListener("keydown", onKeyDown);
  form.addEventListener("submit", onSubmit);
  form.append(target, other, removed);
  document.body.append(form);
  const initialFocus = document.activeElement;
  vi.useFakeTimers();

  try {
    flash(target);
    flash(other);
    flash(removed);
    flash(null);
    expect(target.classList.contains(highlight)).toBe(true);
    expect(other.classList.contains(highlight)).toBe(true);
    expect(removed.classList.contains(highlight)).toBe(true);
    removed.remove();

    vi.advanceTimersByTime(1000);
    flash(target);
    vi.advanceTimersByTime(800);
    expect(target.classList.contains(highlight)).toBe(true);
    expect(other.classList.contains(highlight)).toBe(false);
    expect(removed.classList.contains(highlight)).toBe(false);

    vi.advanceTimersByTime(999);
    expect(target.classList.contains(highlight)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(target.classList.contains(highlight)).toBe(false);
    expect(document.activeElement).toBe(initialFocus);
    expect(onFocus).not.toHaveBeenCalled();
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    form.remove();
  }
});
