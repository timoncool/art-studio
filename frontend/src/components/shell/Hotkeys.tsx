import { lazy, useEffect, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { openHelp, openSettings, OPEN_KEYS_EVENT } from "../../lib/settingsNav";
import { useCommands } from "../../lib/commands";
import { modalOpen } from "../../lib/modal";
import { areaAt, useTrackFocusArea } from "../../lib/keyArea";
import { isPlainKey, resolveKey } from "../../lib/keymap";
import { currentOverrides, hasHandler, isPaletteOpen, isRecording, keysOf, runHandler, setPaletteOpen, useKeyAction } from "../../lib/keyStore";
import { comboOf, typingIn } from "../../lib/shortcuts";
import { useStore, type Section } from "../../store";
import { useCreate } from "../create/createStore";
import LazyPart from "../LazyPart";
import CommandPalette from "./CommandPalette";
import { useProjects } from "../projects/projectStore";
import { SLOTS, applyLayoutSlot } from "../../lib/layouts";
import { useUndo } from "../../lib/undo";
import { BridgeKeydown } from "../../lib/mcpBridge";
const KeysList = lazy(() => import("./KeysList"));

// A select takes the keys of a list as a field does.
function typing(e: KeyboardEvent): boolean {
  return typingIn(e.target) || e.target instanceof HTMLSelectElement;
}

type DesktopWindow = Window & {
  __TAURI_INTERNALS__?: { invoke<T>(command: string, args?: { value: boolean }): Promise<T> };
};

let desktopFullscreenChange: Promise<boolean> | undefined;

async function toggleFullscreen(t: TFunction, fromBridge = false): Promise<boolean> {
  const desktop = (window as DesktopWindow).__TAURI_INTERNALS__;
  if (desktop) {
    const change = async () => {
      const fullscreen = await desktop.invoke<boolean>("plugin:window|is_fullscreen");
      await desktop.invoke<void>("plugin:window|set_fullscreen", { value: !fullscreen });
      return desktop.invoke<boolean>("plugin:window|is_fullscreen");
    };
    // Keyboard and MCP presses may overlap; each toggle must read after the previous one sets the state.
    desktopFullscreenChange = desktopFullscreenChange ? desktopFullscreenChange.then(change, change) : change();
    return desktopFullscreenChange;
  }

  if (document.fullscreenElement) {
    await document.exitFullscreen();
  } else {
    const activation = navigator.userActivation;
    if (activation ? !activation.isActive : fromBridge) {
      throw new Error(t("hotkeys.fsGesture"));
    }
    if (document.fullscreenEnabled === false || typeof document.documentElement.requestFullscreen !== "function") {
      throw new Error(t("hotkeys.fsUnavailable"));
    }
    await document.documentElement.requestFullscreen();
  }
  return Boolean(document.fullscreenElement);
}

const SECTION_KEYS: Section[] = ["home", "create", "library", "models", "training", "scenarios", "plugins"];

// Over a modal window these still act: the palette opens over dialogs (W9), fullscreen and the scale are the page's; the switcher's key is taken so the browser's print never opens, the switcher itself stays shut.
const OVER_MODAL: ReadonlySet<string> = new Set(["palette", "fullscreen", "scale-up", "scale-down", "scale-reset", "projects"]);

const SCALE: ReadonlySet<string> = new Set(["scale-up", "scale-down", "scale-reset"]);

// Over the palette too, the browser's own action of these keys is held back; their handlers decide whether to act.
const PRINT_KEPT: ReadonlySet<string> = new Set(["projects"]);

// Held down, only the scale keeps going; the rest act once per press.
const REPEATING: ReadonlySet<string> = new Set(["scale-up", "scale-down"]);

// In a text field these chords stay the field's own: Ctrl+Z undoes the typing, Alt with a digit types.
const FIELD_KEEPS: ReadonlySet<string> = new Set(["undo", "layout-1", "layout-2", "layout-3", "layout-4"]);

// With nothing to take back, Ctrl+Z is left to the page.
const undoable = (): boolean => useUndo.getState().items.length > 0;

const LAYOUT_SLOTS = Array.from({ length: SLOTS }, (_, at) => at + 1);

function LayoutKey({ slot }: { slot: number }) {
  useKeyAction(`layout-${slot}`, () => { applyLayoutSlot(slot); });
  return null;
}

function SectionKey({ section }: { section: Section }) {
  const setSection = useStore((s) => s.setSection);
  useKeyAction(`section-${section}`, () => setSection(section));
  return null;
}

function openSwitcher() {
  if (!modalOpen() && !isPaletteOpen() && useStore.getState().stage === "ready") useProjects.getState().set({ switcher: true });
}

/** The window's shortcuts: one handler picks the action of a key by the area that has the focus; the `?` list and the palette read the same table. */
export default function Hotkeys() {
  const { t } = useTranslation();
  const [shown, setShown] = useState(false);
  const [palette, setPalette] = useState(false);
  const setSection = useStore((s) => s.setSection);
  const ready = useStore((s) => s.stage === "ready");
  const group = t("palette.groups.window");
  const runFullscreen = () => {
    void toggleFullscreen(t).catch((problem: unknown) => console.warn("[hotkeys] fullscreen:", problem));
  };
  useTrackFocusArea();
  useKeyAction("palette", () => {
    if (!document.querySelector("dialog[open][data-block-command-palette]")) setPalette(true);
  });
  useKeyAction("settings", () => openSettings("models"));
  useKeyAction("help", openHelp);
  useKeyAction("fullscreen", runFullscreen);
  useKeyAction("shortcuts", () => setShown(true));
  useKeyAction("projects", openSwitcher);
  useKeyAction("undo", () => { useUndo.getState().takeBackLast(); });
  const inCreate = useStore((s) => s.section === "create");
  useCommands("hotkeys", [
    { id: "fullscreen", label: t("hotkeys.fsWindow"), group, run: runFullscreen },
    { id: "shortcuts", label: t("hotkeys.title"), group, run: () => setShown(true) },
    { id: "run-journal", label: t("runs.open"), group, run: () => openSettings("quality:runs") },
    ...SECTION_KEYS.map((name) => ({ id: `section-${name}`, label: t("keys.openSection", { name: t(`rail.${name}`) }), group, run: () => setSection(name) })),
    { id: "show-panel-create-settings", label: t("keys.showPanel", { name: t("create.settings") }), group, run: () => { setSection("create"); useCreate.getState().set({ panelOpen: true }); } },
  ]);
  useEffect(() => {
    setPaletteOpen(palette);
  }, [palette]);
  useEffect(() => {
    const open = () => setShown(true);
    window.addEventListener(OPEN_KEYS_EVENT, open);
    return () => window.removeEventListener(OPEN_KEYS_EVENT, open);
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (isRecording()) return;
      const combo = comboOf(e);
      if (combo === null) return;
      if (isPaletteOpen()) {
        if (keysOf("palette").includes(combo) && !(typing(e) && isPlainKey(combo))) { e.preventDefault(); setPalette(false); return; }
      }
      const area = areaAt(e.target instanceof Element ? e.target : null, useStore.getState().section);
      const def = resolveKey(combo, { area, typing: typing(e) }, currentOverrides(), hasHandler);
      if (!def) return;
      if (FIELD_KEEPS.has(def.id) && typing(e)) return;
      if (def.id === "undo" && !undoable()) return;
      if (isPaletteOpen() && !SCALE.has(def.id) && !PRINT_KEPT.has(def.id)) return;
      if (!OVER_MODAL.has(def.id) && modalOpen()) return;
      e.preventDefault();
      if (e.repeat && !REPEATING.has(def.id)) return;
      if (def.id === "fullscreen" && e instanceof BridgeKeydown) {
        e.fullscreen = toggleFullscreen(t, true);
        return;
      }
      runHandler(def.id);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [t]);
  return (
    <>
      {ready && SECTION_KEYS.map((name) => <SectionKey key={name} section={name} />)}
      {inCreate && LAYOUT_SLOTS.map((slot) => <LayoutKey key={slot} slot={slot} />)}
      {shown && <LazyPart floating onClose={() => setShown(false)}><KeysList onClose={() => setShown(false)} /></LazyPart>}
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
    </>
  );
}
