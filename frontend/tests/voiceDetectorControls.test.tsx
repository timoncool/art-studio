import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DetectorSettings from "../src/components/settings/DetectorSettings";
import VoiceDownloadProgress from "../src/components/voice/VoiceDownloadProgress";
import i18n from "../src/lib/i18n";

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.unstubAllGlobals(); });

it("keeps interrupted detector requests recoverable and does not leave the active preset in the extras", async () => {
  let offline = true;
  const post = vi.fn();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (offline) return Response.json({ error: "down" }, { status: 503 });
    if (init?.body) post(JSON.parse(String(init.body)));
    return Response.json(url === "/detector/settings"
      ? { enabled: true, extra_presets: ["art", "photo"] }
      : { active_preset: "library", effective_checks: { levels: true, categories: false }, presets: [{ id: "library" }, { id: "art" }, { id: "photo" }] });
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<DetectorSettings />));
    const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(retry).not.toBeNull();
    offline = false;
    await act(async () => retry!.click());
    const checks = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checks[0].checked).toBe(true);
    expect(checks[1].checked).toBe(false);
    const preset = host.querySelector<HTMLSelectElement>("select[aria-label]");
    expect(preset?.getAttribute("aria-label")).toBe(i18n.t("detector.statusPreset"));
    await act(async () => {
      preset!.value = "art";
      preset!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(post).toHaveBeenCalledWith({ preset: "art", extra_presets: ["photo"] });
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps label drafts separate and never averages a new prompt with inherited examples", async () => {
  const post = vi.fn();
  let active = "source";
  const presets = ["source", "other"].map(id => ({
    id, custom: id !== "source", builtin: id === "source",
    label_sets: [{ id: "animals", max_labels: 2, labels: [
      { id: "one", prompt: id + " cat", threshold: 0.3, alternatives: ["kitten", "feline"] },
      { id: "two", prompt: "sheep", threshold: 0.2, alternatives: ["lamb"] },
    ] }],
  }));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.body) {
      const body = JSON.parse(String(init.body));
      if (url === "/detector/settings") active = body.preset;
      if (url === "/detector/presets") {
        if (!body.update) {
          expect(body.base).toBe("source");
          const clone = { ...presets[0], id: "clone", custom: true, builtin: false };
          presets.push(clone);
          return Response.json({ preset: clone });
        }
        post(body);
        presets.find(preset => preset.id === body.id)!.label_sets = body.label_sets;
      }
    }
    return Response.json(url === "/detector/settings" ? { enabled: true, preset: active } : { presets, active_preset: active });
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  const select = (id: string) => act(async () => {
    const preset = host.querySelector<HTMLSelectElement>("select[aria-label]")!;
    preset.value = id;
    preset.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const edit = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
    const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const button = (name: string) => Array.from(host.querySelectorAll("button")).find(node => node.textContent === name)!;
  const prompt = () => host.querySelector<HTMLInputElement>('input[aria-label="' + i18n.t("detector.labelPrompt") + '"]')!;
  const threshold = () => host.querySelector<HTMLInputElement>('input[aria-label="' + i18n.t("detector.thresholdShort") + '"]')!;
  const save = () => button(i18n.t("detector.saveLabels"));
  const variants = () => host.querySelector("textarea")!;
  try {
    await act(async () => root.render(<DetectorSettings />));
    await edit(host.querySelector<HTMLInputElement>('input[aria-label="' + i18n.t("detector.customPresetName") + '"]')!, "clone");
    await act(async () => button(i18n.t("detector.createPreset")).click());
    expect(active).toBe("clone");
    expect(variants().value).toBe("kitten\nfeline");
    await edit(prompt(), "a dog");
    expect(variants().value).toBe("");
    await select("other");
    expect(prompt().value).toBe("other cat");
    await edit(prompt(), "a horse");
    expect(variants().value).toBe("kitten\nfeline");
    await select("clone");
    expect(prompt().value).toBe("a dog");
    await act(async () => button(i18n.t("detector.resetLabels")).click());
    expect(variants().value).toBe("kitten\nfeline");
    expect(prompt().value).toBe("source cat");
    await edit(threshold(), "");
    expect(save().disabled).toBe(true);
    await edit(threshold(), "0");
    expect(variants().value).toBe("kitten\nfeline");
    await edit(prompt(), "a dog");
    await edit(variants(), Array(9).fill("dog").join("\n"));
    expect(save().disabled).toBe(true);
    await edit(variants(), "puppy\ncanine");
    await edit(prompt(), "a big dog");
    expect(variants().value).toBe("puppy\ncanine");
    await act(async () => save().click());
    expect(post).toHaveBeenCalledWith(expect.objectContaining({
      id: "clone", update: true,
      label_sets: [{ id: "animals", max_labels: 2, labels: [
        { id: "one", prompt: "a big dog", threshold: 0, alternatives: ["puppy", "canine"] },
        { id: "two", prompt: "sheep", threshold: 0.2, alternatives: ["lamb"] },
      ] }],
    }));
    await edit(prompt(), "a playful dog");
    expect(variants().value).toBe("puppy\ncanine");
    await select("other");
    expect(prompt().value).toBe("a horse");
  } finally {
    await act(async () => root.unmount());
  }
});

it("announces a named indeterminate voice download and hides pause during extraction", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const download = { pack: "en-ru", phase: "download", downloaded: 0, total: 0, speed_bps: 0, paused: false, error: null };
  try {
    await act(async () => root.render(<VoiceDownloadProgress download={download} busy onPause={vi.fn()} />));
    const progress = host.querySelector('[role="progressbar"]');
    expect(progress?.getAttribute("aria-label")).toBe("EN · RU");
    expect(progress?.hasAttribute("aria-valuenow")).toBe(false);
    expect(host.querySelector("button")?.disabled).toBe(true);
    await act(async () => root.render(<VoiceDownloadProgress download={{ ...download, phase: "extract", total: 200 }} onPause={vi.fn()} />));
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("100");
  } finally {
    await act(async () => root.unmount());
  }
});
