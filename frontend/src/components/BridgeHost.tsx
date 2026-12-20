import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Bot } from "lucide-react";
import { api, type JobKind } from "../lib/api";
import en from "../locales/en.json";
import { useStore, SECTIONS, type Section } from "../store";
import { playUiSfx as playSfx } from "../lib/sfx";
import { AGENT_ACTION, JOBS_CHANGED, bridgeError, isMine, label, takeArgs, textArg, useBridgeCommand, type BridgeArgs, type ChangeNotice } from "../lib/mcpBridge";

// Agent commands the person sees as an "Agent: ..." caption; commands that only look are not shown.
const SHOWN = ["screenshot", "click", "type", "select", "press_key", "scroll", "navigate", "open_settings", "open_help"] as const;
type Shown = (typeof SHOWN)[number];

function actionLabel(t: TFunction<"t">, command: string, args: BridgeArgs): string | null {
  if (!(SHOWN as readonly string[]).includes(command)) return null;
  if (command === "navigate") {
    const section = SECTIONS.find((candidate) => candidate === args.view);
    return section ? t("bridge.do.navigate", { name: t(`rail.${section}`) }) : null;
  }
  const target = typeof args.ref === "string" ? document.querySelector(`[data-mcp-ref="${CSS.escape(args.ref)}"]`) : null;
  const name = target ? label(target) : typeof args.text === "string" ? args.text : "";
  const named = ["click", "type", "select"].includes(command);
  if (named && !name) return null;
  return t(`bridge.do.${command as Shown}`, { name });
}

// A resumed job does not say in advance which job it resumes.
const jobLabel = (t: TFunction<"t">, kind: string | undefined): string =>
  kind === "resume" ? t("bridge.job.resume") : kind !== undefined && kind in en.jobs.kind ? t(`jobs.kind.${kind as JobKind}`) : t("bridge.job.other");

/** Follows a job an agent (or another window) started: its progress in the status bar. */
async function follow(t: TFunction<"t">, notice: ChangeNotice & { job_id: string }): Promise<void> {
  const kind = jobLabel(t, notice.kind);
  useStore.getState().pushActivity(t("bridge.jobStarted", { kind }), "agent");
  try {
    await api.watchJob(notice.job_id, (event) => {
      if (event.type !== "progress") return;
      useStore.getState().setProgress(event.stage || "", event.msg || "", event.pct ?? null);
    });
    useStore.getState().setProgress("done", t("bridge.jobDone", { kind }), null);
  } catch (problem) {
    useStore.getState().setProgress("error", t("bridge.jobFailed", { kind, error: problem instanceof Error ? problem.message : String(problem) }), null);
  }
}

// The app-level window for the agent: modes, messages to the person, a caption for every agent action and the progress of jobs the agent started outside the window.
export default function BridgeHost() {
  const { t } = useTranslation();
  const [shown, setShown] = useState<{ key: number; text: string; tone: "agent" | "info" | "success" | "error" } | null>(null);

  useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(() => setShown(null), shown.tone === "agent" ? 2600 : 6000);
    return () => window.clearTimeout(timer);
  }, [shown]);

  useEffect(() => {
    const onAction = (e: Event) => {
      const { command, args } = (e as CustomEvent<{ command: string; args: BridgeArgs }>).detail;
      const text = actionLabel(t, command, args);
      if (text) setShown({ key: Date.now(), text, tone: "agent" });
    };
    const onJob = (e: Event) => {
      const notice = (e as CustomEvent<ChangeNotice>).detail;
      if (isMine(notice) || !notice.job_id) return;
      void follow(t, { ...notice, job_id: notice.job_id });
    };
    window.addEventListener(AGENT_ACTION, onAction);
    window.addEventListener(JOBS_CHANGED, onJob);
    return () => {
      window.removeEventListener(AGENT_ACTION, onAction);
      window.removeEventListener(JOBS_CHANGED, onJob);
    };
  }, [t]);

  useBridgeCommand("navigate", (args) => {
    takeArgs("ui_navigate", args, ["view"]);
    const view = textArg("ui_navigate", args, "view");
    if (!view || !(SECTIONS as readonly string[]).includes(view)) throw bridgeError("bad_value", { command: "ui_navigate", field: "view", expected: SECTIONS.join(" or ") });
    const s = useStore.getState();
    if (s.stage !== "ready") throw bridgeError("bad_value", { command: "ui_navigate", field: "view", expected: `the studio to be past ${s.stage}` });
    s.setSection(view as Section);
    return { screen: view };
  });

  useBridgeCommand("notify", (args) => {
    takeArgs("ui_notify", args, ["text", "tone"]);
    const text = (textArg("ui_notify", args, "text") ?? "").trim();
    if (!text) throw bridgeError("missing", { command: "ui_notify", field: "text" });
    const tone = textArg("ui_notify", args, "tone") ?? "info";
    if (tone !== "info" && tone !== "success" && tone !== "error") throw bridgeError("bad_value", { command: "ui_notify", field: "tone", expected: "info, success or error" });
    useStore.getState().pushActivity(text, tone === "error" ? "error" : tone === "success" ? "done" : "agent");
    playSfx(tone === "error" ? "error" : tone === "success" ? "success" : "notify");
    setShown({ key: Date.now(), text, tone });
    return { shown: true };
  });

  if (!shown) return null;
  const ring = shown.tone === "error" ? "border-[var(--color-warn)]" : "border-[var(--color-accent)]";
  return (
    <div key={shown.key} role="status" aria-live="polite"
      className={`fixed bottom-24 right-4 z-[80] pointer-events-none max-w-[min(calc(100vw-2rem),560px)] inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border ${ring} bg-[var(--color-surface)] shadow-xl text-[12px] text-[var(--color-text)] anim-pop`}>
      <Bot size={14} className="text-[var(--color-accent)] shrink-0" />
      <span className="font-semibold shrink-0">{t("bridge.agent")}</span>
      <span className="truncate">{shown.text}</span>
    </div>
  );
}
