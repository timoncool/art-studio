import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DetectorSettings from "../src/components/settings/DetectorSettings";
import VoiceDownloadProgress from "../src/components/voice/VoiceDownloadProgress";
import i18n from "../src/lib/i18n";
import VoiceSettings from "../src/components/voice/VoiceSettings";
import { useVoiceStore, voiceApi, type VoiceStatus } from "../src/lib/voiceApi";
import { fmtBytes } from "../src/lib/format";
import PromptVoice from "../src/components/voice/PromptVoice";
import VoiceMicButton from "../src/components/create/VoiceMicButton";
import { currentProjectId, setCurrentProjectId } from "../src/components/projects/current";

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.unstubAllGlobals(); });

it("distinguishes the CPU detectors from Vision and checks both parts of the text tokenizer", async () => {
  const files = { present: true };
  let merges = false;
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/detector/settings")
    ? { enabled: true }
    : { provider: "cpu", models: { mobileclip2_s2: files, lumina: files, tokenizer: files, text: files, merges: { present: merges } } }));
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    for (const ready of [false, true]) {
      merges = ready;
      await act(async () => root.render(<DetectorSettings key={String(ready)} />));
      expect(host.textContent).toContain(i18n.t("detector.deviceCpu"));
      expect(host.textContent).toContain(i18n.t("detector.statusModels", {
        s2: "✓", lumina: "✓", text: ready ? "✓" : "—", nudenet: "—", nsfw: "—",
      }));
    }
  } finally {
    await act(async () => root.unmount());
  }
});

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
    await act(async () => button(i18n.t("detector.addLabelSet")).click());
    const lastRow = () => Array.from(host.querySelectorAll(".detector-row")).at(-1)!;
    const details = () => lastRow().querySelector("details")!;
    const newPrompt = () => lastRow().querySelector<HTMLInputElement>('input[data-label-focus^="prompt-"]')!;
    expect(details().open).toBe(false);
    await act(async () => details().querySelector("summary")!.click());
    expect(details().open).toBe(true);
    await edit(newPrompt(), "a river");
    await edit(details().querySelector("textarea")!, "brook\nstream");
    await act(async () => save().click());
    expect(post.mock.lastCall?.[0].label_sets.at(-1).labels[0].alternatives).toEqual(["brook", "stream"]);
    expect(details().open).toBe(true);
    await edit(newPrompt(), "a forest river");
    expect(details().querySelector("textarea")!.value).toBe("brook\nstream");
  } finally {
    await act(async () => root.unmount());
  }
});

it("places focus on created fields, describes errors, and returns focus after removing the last set", async () => {
  vi.stubGlobal("fetch", async (url: string) => Response.json(url === "/detector/settings"
    ? { enabled: true }
    : { active_preset: "user-new", presets: [{ id: "user-new", custom: true }] }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const button = (name: string) => Array.from(host.querySelectorAll("button")).find(node => node.textContent === name)!;
  try {
    await act(async () => root.render(<DetectorSettings />));
    const add = button(i18n.t("detector.addLabelSet"));
    await act(async () => add.click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe(i18n.t("detector.labelSetId"));
    expect(document.activeElement?.getAttribute("aria-describedby")).toBeNull();
    await act(async () => button(i18n.t("detector.addLabel")).click());
    const prompt = document.activeElement!;
    expect(prompt.getAttribute("aria-label")).toBe(i18n.t("detector.labelPrompt"));
    expect(prompt.closest("label")?.textContent).toContain(i18n.t("detector.labelPrompt"));
    expect(document.getElementById(prompt.getAttribute("aria-describedby")!)?.textContent).toBe(i18n.t("detector.labelsInvalid"));
    expect(button(i18n.t("detector.saveLabels")).disabled).toBe(true);
    const remove = host.querySelector<HTMLButtonElement>('button[aria-label="' + i18n.t("detector.removeLabelSet") + '"]')!;
    await act(async () => remove.click());
    expect(document.activeElement).toBe(add);
    const maxTags = host.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    await act(async () => {
      maxTags.focus();
      maxTags.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(document.activeElement).toBe(maxTags);
  } finally {
    await act(async () => root.unmount());
    host.remove();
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
    expect(host.querySelector("button")?.getAttribute("aria-disabled")).toBe("true");
    await act(async () => root.render(<VoiceDownloadProgress download={{ ...download, phase: "extract", total: 200 }} onPause={vi.fn()} />));
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("100");
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps keyboard focus on the voice action through pause, retry and busy states", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onPause = vi.fn();
  const onResume = vi.fn();
  const download = { pack: "en-ru", phase: "download", downloaded: 32, total: 100, speed_bps: 5 };
  const render = (paused: boolean, busy = false, error: string | null = null) => act(async () => {
    root.render(<VoiceDownloadProgress download={{ ...download, paused, error }} busy={busy}
      onPause={onPause} onResume={onResume} />);
  });
  try {
    await render(false);
    const button = host.querySelector("button")!;
    button.focus();
    button.click();
    await render(false, true);
    button.click();
    expect(onPause).toHaveBeenCalledTimes(1);
    await render(true);
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe(i18n.t("downloads.resume"));
    button.click();
    await render(false, false, "offline");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(i18n.t("voice.errors.offline"));
    expect(document.activeElement).toBe(button);
    expect(button.textContent).toBe(i18n.t("voice.retry"));
    button.click();
    expect(onResume).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

const incompleteVoice = {
  selected_pack: "en-ru-uk", models_dir: "voice", devices: [], seconds: 0, level: 0, recording: false,
  asr_installed: false, vad_installed: false, installing: false, install_pct: 0, download_bytes: 4096,
  packs: [{ id: "en-ru-uk", languages: ["en", "ru", "uk"], installed: true,
    installed_bytes: 40_000_000, download_bytes: 30_000_000, file: "pack.tzf" }],
  asr_model: "en-ru-uk", shared_from: null, install_error: null, free_bytes: null, download: null,
} satisfies VoiceStatus;

it("accepts Rust voice snapshots during partial installation, pause, extraction and failure", async () => {
  const transfer = { pack: "en-ru-uk", phase: "download", downloaded: 2048, total: 4096, speed_bps: 512,
    paused: false, error: null };
  for (const download of [
    null,
    transfer,
    { ...transfer, speed_bps: 0, paused: true },
    { ...transfer, phase: "extract", downloaded: 4096, speed_bps: 0 },
    { ...transfer, phase: "", error: "disk_space", speed_bps: 0 },
  ]) {
    const snapshot: VoiceStatus = {
      ...incompleteVoice, devices: ["USB", "Встроенный микрофон"], free_bytes: 8192, download,
      installing: !download?.error, install_error: download?.error ?? null,
    };
    vi.stubGlobal("fetch", async () => Response.json(snapshot));
    expect(await voiceApi.status()).toEqual(snapshot);
  }
});

it("does not append a delayed transcript to another project or a re-opened form", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const previous = currentProjectId();
  let finish!: (value: Response) => void;
  const result = new Promise<Response>(resolve => { finish = resolve; });
  const onText = vi.fn();
  let stopped = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/voice/stop") {
      stopped = true;
      return result;
    }
    if (url !== "/voice/status") throw new Error("unexpected voice operation");
    return Response.json({ ...incompleteVoice, recording: !stopped });
  }));
  useVoiceStore.setState({ status: null, error: null, recordingProject: null, transcribing: false });
  try {
    setCurrentProjectId("voice-a");
    await act(async () => root.render(<VoiceMicButton onText={onText} />));
    await act(async () => host.querySelector<HTMLButtonElement>(".cr-mic-stop")!.click());
    expect(stopped).toBe(true);
    setCurrentProjectId("voice-b");
    setCurrentProjectId("voice-a");
    await act(async () => finish(Response.json({ text: "other project", seconds: 2 })));
    expect(onText).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(i18n.t("voice.errors.project_changed"));
  } finally {
    await act(async () => root.unmount());
    setCurrentProjectId(previous);
    useVoiceStore.setState({ status: null, error: null, recordingProject: null, transcribing: false });
    host.remove();
  }
});

it("keeps the language picker focused on save and locks pack actions during transcription", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const status = {
    ...incompleteVoice,
    packs: [...incompleteVoice.packs, { ...incompleteVoice.packs[0], id: "zh", languages: ["zh"] }],
  };
  let finish!: (value: Response) => void;
  const save = new Promise<Response>(resolve => { finish = resolve; });
  const fetchStatus = vi.fn().mockResolvedValueOnce(Response.json(status)).mockReturnValueOnce(save)
    .mockResolvedValueOnce(Response.json({ ...status, selected_pack: "zh" }));
  vi.stubGlobal("fetch", fetchStatus);
  useVoiceStore.setState({ status: null, error: null, transcribing: false });
  try {
    await act(async () => root.render(<VoiceSettings />));
    const picker = host.querySelector("select")!;
    picker.focus();
    await act(async () => {
      picker.value = "zh";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(picker.disabled).toBe(false);
    expect(picker.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(picker);
    await act(async () => finish(Response.json({ selected: "zh" })));
    expect(picker.value).toBe("zh");
    expect(document.activeElement).toBe(picker);
    await act(async () => useVoiceStore.getState().setTranscribing(true));
    expect(picker.disabled).toBe(true);
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every(button => button.disabled)).toBe(true);
    expect(fetchStatus.mock.calls.map(row => row[0])).toEqual(["/voice/status", "/voice/select", "/voice/status"]);
  } finally {
    await act(async () => root.unmount());
    useVoiceStore.setState({ status: null, error: null, transcribing: false });
    host.remove();
  }
});

it("offers only the missing VAD bytes and recovers from malformed status", async () => {
  useVoiceStore.setState({ status: null, error: null });
  const fetchStatus = vi.fn().mockResolvedValueOnce(Response.json({ devices: [] }))
    .mockResolvedValueOnce(Response.json(incompleteVoice));
  vi.stubGlobal("fetch", fetchStatus);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<VoiceSettings />));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(i18n.t("voice.errors.voice_status_serialize"));
    await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain(i18n.t("voice.settings.missingStatus", { size: fmtBytes(4096) }));
    expect(host.querySelector("option")?.textContent).not.toContain(i18n.t("voice.installed"));
    expect(fetchStatus.mock.calls.map(row => row[0])).toEqual(["/voice/status", "/voice/status"]);
  } finally {
    await act(async () => root.unmount());
    useVoiceStore.setState({ status: null, error: null });
  }
});

it("does not resurrect a recording from a delayed poll or hide an action error", async () => {
  let resolve!: (value: Response) => void;
  const delayed = new Promise<Response>(done => { resolve = done; });
  vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(delayed)
    .mockResolvedValueOnce(Response.json(incompleteVoice)).mockResolvedValueOnce(Response.json(null)));
  const { refresh, setError } = useVoiceStore.getState();
  try {
    const stale = refresh();
    setError({ code: "record_silent", detail: "" });
    await refresh();
    resolve(Response.json({ ...incompleteVoice, recording: true }));
    await stale;
    expect(useVoiceStore.getState().status?.recording).toBe(false);
    expect(useVoiceStore.getState().error?.code).toBe("record_silent");
    setError(null);
    expect(await refresh()).toBeNull();
    expect(useVoiceStore.getState().error?.code).toBe("voice_status_serialize");
  } finally {
    useVoiceStore.setState({ status: null, error: null });
  }
});

it("keeps dictation on one field and appends to the latest draft even across slow recognition", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const receive = vi.fn();
  const other = vi.fn();
  let recording = false;
  let resolve!: (response: Response) => void;
  const transcript = new Promise<Response>(done => { resolve = done; });
  const request = vi.fn(async (url: string) => {
    if (url === "/voice/start") recording = true;
    if (url === "/voice/stop") { recording = false; return transcript; }
    return Response.json({ ...incompleteVoice, asr_installed: true, devices: ["USB"], recording });
  });
  vi.stubGlobal("fetch", request);
  const initial = useVoiceStore.getState();
  useVoiceStore.setState({ status: null, owner: null, transcribing: false });
  const view = (draft: string) => <>
    <PromptVoice fieldKey="chat1" label="Chat" value={draft} onChange={receive} />
    <PromptVoice fieldKey="other" label="Style" value="Other" onChange={other} />
  </>;
  try {
    await act(async () => root.render(view("A")));
    expect(request).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label$="Chat"]')!.click());
    const second = () => host.querySelector<HTMLButtonElement>('button[aria-label$="Style"]')!;
    expect(second().disabled).toBe(true);
    await act(async () => host.querySelector<HTMLButtonElement>(".cr-mic-stop")!.click());
    await act(async () => root.render(view("Changed while waiting")));
    expect(second().disabled).toBe(true);
    await act(async () => { resolve(Response.json({ text: "  two words  ", seconds: 1 })); });
    expect(receive).toHaveBeenCalledExactlyOnceWith("Changed while waiting two words");
    expect(other).not.toHaveBeenCalled();
    expect(second().disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    useVoiceStore.setState(initial);
  }
});

it("cancels capture when switching to a different prompt instead of moving the microphone", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const receive = vi.fn();
  let recording = false;
  const request = vi.fn(async (url: string) => {
    if (url === "/voice/start") recording = true;
    if (url === "/voice/cancel") recording = false;
    return Response.json({ ...incompleteVoice, asr_installed: true, devices: ["USB"], recording });
  });
  vi.stubGlobal("fetch", request);
  const initial = useVoiceStore.getState();
  useVoiceStore.setState({ status: null, owner: null, transcribing: false });
  const view = (key: string) => <PromptVoice fieldKey={key} label="Chat" value="A" onChange={receive} />;
  try {
    await act(async () => root.render(view("chat1")));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label$="Chat"]')!.click());
    expect(recording).toBe(true);
    await act(async () => root.render(view("chat2")));
    expect(recording).toBe(false);
    expect(request.mock.calls.map(call => call[0])).toContain("/voice/cancel");
    expect(receive).not.toHaveBeenCalled();
    expect(useVoiceStore.getState().owner).toBeNull();
  } finally {
    await act(async () => root.unmount());
    useVoiceStore.setState(initial);
  }
});
