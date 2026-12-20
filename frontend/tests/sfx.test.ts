import { expect, it } from "vitest";
import { getVolume, previewCue, setCustomCue, setSfxEnabled, setVolume, sfxEnabled } from "../src/lib/sfx";

it("defaults to enabled and persists mute independently of volume", async () => {
  localStorage.clear();
  expect(sfxEnabled()).toBe(true);
  setVolume(37);
  setSfxEnabled(false);
  expect(sfxEnabled()).toBe(false);
  await previewCue("ready");
  expect(getVolume()).toBe(37);
  setVolume(125);
  expect(getVolume()).toBe(100);
  setVolume(-1);
  expect(getVolume()).toBe(0);
  localStorage.clear();
});

it("rejects an empty recording before changing the stored cue", async () => {
  await expect(setCustomCue("error", new File([], "bad.wav"))).rejects.toThrow("size");
});
