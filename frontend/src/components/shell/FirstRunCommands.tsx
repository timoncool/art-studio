import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, SetupError } from "../../lib/api";
import { useCommands } from "../../lib/commands";
import { openSettings } from "../../lib/settingsNav";
import { useStore } from "../../store";
import { useDownloadErrorText } from "../../lib/setupText";
import { fmtBytes } from "../../lib/format";
import FirstRunAsk from "../setup/FirstRunAsk";

type Ask = { name: string; bytes: number; free: number | null };

/** The first run's actions in the command palette: the first run again, the recommended set after the question, what leaves the computer. */
export default function FirstRunCommands() {
  const { t } = useTranslation();
  const group = t("firstRunCmd.group");
  const errText = useDownloadErrorText();
  const [ask, setAsk] = useState<Ask | null>(null);
  const fail = (e: unknown) => useStore.getState().pushActivity(e instanceof SetupError ? `${errText(e.code)} · ${e.detail}` : e instanceof Error ? e.message : String(e), "error");
  const askForSet = () => api.firstRun().then((report) => {
    const set = report.sets.find((candidate) => candidate.id === report.recommended_set);
    if (!set) throw new Error(t("firstRun.notReady"));
    const builds = (report.minimum?.builds ?? []).filter((build) => !build.installed).reduce((sum, build) => sum + build.bytes, 0);
    setAsk({ name: set.name, bytes: set.missing_bytes + builds, free: report.free_bytes });
  }).catch(fail);
  useCommands("first-run", [
    { id: "first-run.show", label: t("firstRunCmd.show"), group, run: () => useStore.getState().setStage("setup") },
    { id: "first-run.set", label: t("firstRunCmd.downloadSet"), group, run: () => { void askForSet(); } },
    { id: "first-run.privacy", label: t("firstRunCmd.privacy"), group, run: () => openSettings("privacy") },
  ]);
  return ask && (
    <FirstRunAsk name={ask.name} sizeText={t("firstRun.totalAtLeast", { size: fmtBytes(ask.bytes) })} need={ask.bytes} free={ask.free}
      onConfirm={() => { setAsk(null); api.firstRunRecommendedSet().catch(fail); }} onCancel={() => setAsk(null)} />
  );
}
