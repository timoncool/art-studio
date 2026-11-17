import { useTranslation } from "react-i18next";
import { api, SetupError } from "../../lib/api";
import { useCommands } from "../../lib/commands";
import { openSettings } from "../../lib/settingsNav";
import { useStore } from "../../store";
import { useDownloadErrorText } from "../../lib/setupText";

/** The first run's actions in the command palette: the first run again, the recommended set in one click, what leaves the computer. */
export default function FirstRunCommands() {
  const { t } = useTranslation();
  const group = t("firstRunCmd.group");
  const errText = useDownloadErrorText();
  const fail = (e: unknown) => useStore.getState().pushActivity(e instanceof SetupError ? `${errText(e.code)} · ${e.detail}` : e instanceof Error ? e.message : String(e), "error");
  useCommands("first-run", [
    { id: "first-run.show", label: t("firstRunCmd.show"), group, run: () => useStore.getState().setStage("setup") },
    { id: "first-run.set", label: t("firstRunCmd.downloadSet"), group, run: () => { api.firstRunRecommendedSet().catch(fail); } },
    { id: "first-run.privacy", label: t("firstRunCmd.privacy"), group, run: () => openSettings("privacy") },
  ]);
  return null;
}
