// Generation cues share one gain node; preserve the levels of the original recordings.

let ctx: AudioContext | null = null;
const KEY = "art-sfx";

export function sfxEnabled(): boolean {
  return localStorage.getItem(KEY) !== "0";
}
export function setSfxEnabled(on: boolean): void {
  localStorage.setItem(KEY, on ? "1" : "0");
  if (!on) {
    ++request;
    playing?.stop();
    playing = null;
  }
  updateGain();
}

function ac(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    if (!ctx) ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

// one soft tone: a sine / triangle with a smooth attack and an exponential decay (no clicks).
function tone(c: AudioContext, freq: number, start: number, dur: number, gain = 0.11, type: OscillatorType = "sine"): void {
  const t0 = c.currentTime + start;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  g.connect(output(c));
  osc.start(t0);
  osc.stop(t0 + dur + 0.03);
}

export type Sfx = "success" | "notify" | "error";

// success: rising E5->B5; notify: a single G5; error: falling G4->D4 with a triangle (soft, not harsh).
export function playUiSfx(kind: Sfx): void {
  if (!sfxEnabled()) return;
  const c = ac();
  if (!c) return;
  if (kind === "success") {
    tone(c, 659.25, 0, 0.16);
    tone(c, 987.77, 0.085, 0.22);
  } else if (kind === "notify") {
    tone(c, 783.99, 0, 0.15);
  } else {
    tone(c, 392.0, 0, 0.18, 0.1, "triangle");
    tone(c, 293.66, 0.1, 0.3, 0.1, "triangle");
  }
}

// A haptic tap on devices that support it; on the desktop webview this is a no-op, so the call is guarded.
export function tap(ms = 8): void {
  if (!sfxEnabled()) return;
  try { navigator.vibrate?.(ms); } catch { /* the device has no vibration */ }
}

export type Cue = "send" | "ready" | "error";
const volumeKey = "art-sfx-volume";
let master: GainNode | undefined;
let playing: AudioBufferSourceNode | null = null;
let request = 0;
const cache = new Map<Cue, AudioBuffer>();

export function getVolume(): number {
  const value = Number(localStorage.getItem(volumeKey) ?? 60);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 60;
}

function updateGain(): void {
  if (master) master.gain.value = sfxEnabled() ? getVolume() / 100 : 0;
}

export function setVolume(value: number): void {
  if (!Number.isFinite(value)) return;
  localStorage.setItem(volumeKey, String(Math.min(100, Math.max(0, Math.round(value)))));
  updateGain();
}

function output(c: AudioContext): GainNode {
  if (!master) {
    master = c.createGain();
    master.connect(c.destination);
    updateGain();
  }
  return master;
}

export function unlockAudio(): void {
  if (sfxEnabled() && ctx?.state !== "running") ac();
}

// Undefined reads, null resets. A write succeeds only after the transaction commits.
function stored(cue: Cue, value?: File | null): Promise<File | undefined> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("art-generation-sounds", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("cues");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction("cues", value === undefined ? "readonly" : "readwrite");
        const store = tx.objectStore("cues");
        const read = value === undefined ? store.get(cue) : undefined;
        if (value === null) store.delete(cue);
        else if (value) store.put(value, cue);
        tx.oncomplete = () => resolve(read?.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function customName(cue: Cue): Promise<string | null> {
  return (await stored(cue))?.name ?? null;
}

export async function setCustomCue(cue: Cue, file: File | null): Promise<void> {
  let buffer: AudioBuffer | undefined;
  if (file) {
    if (!file.size || file.size > 10 * 1024 * 1024) throw new Error("size");
    const c = ac();
    if (!c) throw new Error("audio");
    buffer = await c.decodeAudioData(await file.arrayBuffer());
  }
  await stored(cue, file);
  ++request;
  if (buffer) cache.set(cue, buffer);
  else cache.delete(cue);
}

export async function previewCue(cue: Cue): Promise<void> {
  if (!sfxEnabled() || !getVolume()) return;
  const c = ac();
  if (!c) throw new Error("audio");
  const id = ++request;
  let buffer = cache.get(cue);
  if (!buffer) {
    const file = await stored(cue).catch(() => undefined);
    const source = file ?? await fetch("/sounds/orbit/" + cue + ".wav");
    buffer = await c.decodeAudioData(await source.arrayBuffer());
    if (id !== request) return;
    cache.set(cue, buffer);
  }
  if (c.state !== "running") return;
  playing?.stop();
  const node = c.createBufferSource();
  node.buffer = buffer;
  node.connect(output(c));
  node.onended = () => {
    node.disconnect();
    if (playing === node) playing = null;
  };
  playing = node;
  node.start();
}

export function playSend(): void {
  void previewCue("send").catch(() => {});
}

export function playSfx(kind: Sfx): void {
  if (kind === "notify") return playUiSfx(kind);
  void previewCue(kind === "success" ? "ready" : kind).catch(() => {});
}
