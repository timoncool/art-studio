import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ParseKeys } from "i18next";
import { api, SELECTION_CHANGED, slot } from "../../lib/api";
import { art, frameApi, type EnginesStatus, type QueueState } from "../../lib/art";
import { useFrame } from "../../lib/frame";
import { JOBS_CHANGED, SETTINGS_CHANGED, WORKS_CHANGED, useChanged } from "../../lib/mcpBridge";
import { autosaveOf, chipsOf, type Chip, type ChipAction, type ChipId, type ChipTone } from "../../lib/statusChips";
import { useStore } from "../../store";
import { useCreate } from "../create/createStore";
import { useProjects } from "../projects/projectStore";

const POLL_MS = 5000;

const DOT: Record<ChipTone, string> = { plain: "bg-[var(--color-accent)]", work: "bg-[var(--color-accent)]", warn: "bg-[var(--color-warn)]", bad: "bg-[var(--color-bad)]" };
const TEXT: Record<ChipTone, string> = { plain: "", work: "text-[var(--color-text)]", warn: "text-[var(--color-warn)]", bad: "text-[var(--color-bad)]" };
const TITLE: Partial<Record<ChipId, ParseKeys<"t">>> = {
  device: "frame.chip.deviceTitle", runMode: "frame.chip.runModeTitle", model: "frame.chip.modelTitle", queue: "frame.chip.queueTitle", notices: "frame.chip.noticesTitle",
};

const OFFLINE_CODE = "service.offline";

type Read = { online: boolean; engines: EnginesStatus | null; queue: QueueState | null };

/** What the service holds and queues now. A request that never reached it is a lost connection; an answer with an
 * error is the service speaking, and the status line keeps what it showed. */
/** Whether the last read failed with an answer of the service: a run of such failures is logged once. */
let failing = false;

async function readFacts(): Promise<Read | "offline" | null> {
  try {
    const [engines, queue] = await Promise.all([frameApi.engines(), frameApi.queue()]);
    failing = false;
    return { online: true, engines, queue };
  } catch (problem) {
    if (problem instanceof TypeError) return "offline";
    if (!failing) console.error("[ERROR] the status line could not be read:", problem);
    failing = true;
    return null;
  }
}

type Setup = { device: string; runMode: string };
/** What the service does with a slot nobody chose: `selection::local_backend` takes an absent device as "auto", and
 * nothing goes to the cloud unless the run mode says so. */
const UNSET: Setup = { device: "auto", runMode: "local" };

/** Where pictures are counted and the run mode, as the engine settings say. */
async function readDevice(): Promise<Setup | undefined> {
  try {
    const { selection } = await api.engineSettings();
    return { device: slot(selection, "local_backend") ?? UNSET.device, runMode: slot(selection, "run_mode") ?? UNSET.runMode };
  } catch (problem) {
    if (!(problem instanceof TypeError)) console.error("[ERROR] the device of the status line could not be read:", problem);
    return undefined;
  }
}

/** The left part of the status line: where pictures are counted, the model held in memory, and a chip for each thing
 * that is not quiet (a lost connection, a waiting or paused queue, unseen errors). */
export default function StatusChips({ ready = true }: { ready?: boolean }) {
  const { t } = useTranslation();
  const [read, setRead] = useState<Read>({ online: true, engines: null, queue: null });
  const [setup, setSetup] = useState<Setup | null>(null);
  const [gallery, setGallery] = useState<number>();
  const autosave = useProjects(autosaveOf);
  const models = useCreate((s) => s.models);
  const seenAt = useFrame((s) => s.journalSeenAt);
  const unseenErrors = useStore((s) => s.activities.filter((line) => line.kind === "error" && line.t > seenAt).length);

  // The clock and a change of the jobs can both have a read in flight: only the answer of the last one asked is shown.
  const asked = useRef(0);
  const load = useCallback(() => {
    const mine = ++asked.current;
    return readFacts().then((next) => {
      if (mine !== asked.current) return;
      if (next === "offline") setRead((before) => ({ ...before, online: false }));
      else if (next) setRead(next);
    });
  }, []);
  // The settings are read when they change, not on the clock: the hub counts a read of them as a use of the program.
  const loadDevice = useCallback(() => readDevice().then((next) => { if (next !== undefined) setSetup(next); }), []);
  useEffect(() => { if (read.online) void loadDevice(); }, [read.online, loadDevice]);
  useEffect(() => {
    void load();
    const tick = window.setInterval(() => void load(), POLL_MS);
    const again = () => void loadDevice();
    window.addEventListener(SELECTION_CHANGED, again);
    return () => {
      asked.current += 1;
      window.clearInterval(tick);
      window.removeEventListener(SELECTION_CHANGED, again);
    };
  }, [load, loadDevice]);
  useChanged(JOBS_CHANGED, () => void load());
  useChanged(SETTINGS_CHANGED, () => void loadDevice());

  const galleryAsked = useRef(0);
  const loadGallery = useCallback(() => {
    const mine = ++galleryAsked.current;
    return art.works({ limit: 1, facets: true }, true).then((page) => {
      if (mine === galleryAsked.current) setGallery(page.facets?.total);
    }, (problem: unknown) => {
      if (mine !== galleryAsked.current) return;
      setGallery(undefined);
      if (!(problem instanceof TypeError)) console.error("[ERROR] the gallery count could not be read:", problem);
    });
  }, []);
  const galleryReady = ready && read.online;
  useEffect(() => {
    if (!galleryReady) return;
    void loadGallery();
    return () => { galleryAsked.current += 1; };
  }, [galleryReady, loadGallery]);
  useChanged(WORKS_CHANGED, () => { if (galleryReady) void loadGallery(); });

  const held = read.engines?.loaded ?? null;
  const card = held ? models.find((model) => model.id === held.set) ?? models.find((model) => model.family === held.family) : undefined;
  const chips = chipsOf({
    online: read.online,
    device: setup?.device ?? null,
    runMode: setup?.runMode ?? null,
    loaded: held ? { name: card?.name ?? held.set, vramBytes: held.vram_bytes } : null,
    queue: ready ? read.queue : null,
    gallery: ready ? gallery : undefined,
    autosave: ready ? autosave : undefined,
    unseenErrors: ready ? unseenErrors : 0,
  });
  const act = (action: ChipAction) => {
    if (action === "journal") useFrame.getState().askJournal();
    else if (action === "retry") void load();
    else useStore.getState().setSection(action);
  };
  const words = (chip: Chip) => {
    const said = chip.key ? t(chip.key, chip.values ?? {}) : chip.name ?? "";
    return chip.gb ? `${said} · ${chip.gb} ${t("units.gb")}` : said;
  };
  return (
    <div role="status" aria-label={t("frame.chip.label")} className="flex min-w-0 items-center gap-3 overflow-hidden">
      {chips.map((chip, at) => {
        const key = TITLE[chip.id];
        const title = chip.id === "connection" ? `${t("frame.chip.offlineTitle")} (${OFFLINE_CODE}). ${t("frame.chip.offlineAgain")}` : key && t(key);
        const body = (
          <>
            {(at === 0 || chip.tone !== "plain") && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[chip.tone]}`} />}
            <span className="truncate">{words(chip)}</span>
          </>
        );
        const look = `inline-flex min-h-6 min-w-0 items-center gap-1.5 ${TEXT[chip.tone]}`;
        return chip.action
          ? <button key={chip.id} type="button" data-chip={chip.id} title={title} onClick={() => act(chip.action!)} className={`${look} ${chip.id === "connection" ? "" : "shrink-0"} rounded hover:text-[var(--color-text)]`}>{body}</button>
          : <span key={chip.id} data-chip={chip.id} title={title} className={`${look} ${chip.id === "model" ? "" : "shrink-0"}`}>{body}</span>;
      })}
    </div>
  );
}
