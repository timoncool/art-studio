// Short, soft synthesized UI sounds (Web Audio API, no files, so CSP-safe), distinct per event, with a switch kept in localStorage (on by default).

let ctx: AudioContext | null = null;
const KEY = "art-sfx";

export function sfxEnabled(): boolean {
  return localStorage.getItem(KEY) !== "0";
}
export function setSfxEnabled(on: boolean): void {
  localStorage.setItem(KEY, on ? "1" : "0");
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
  g.connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.03);
}

export type Sfx = "success" | "notify" | "error";

// success: rising E5->B5; notify: a single G5; error: falling G4->D4 with a triangle (soft, not harsh).
export function playSfx(kind: Sfx): void {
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
