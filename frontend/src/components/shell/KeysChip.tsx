import { useTranslation } from "react-i18next";
import { Keyboard } from "lucide-react";
import { useFocusArea } from "../../lib/keyArea";
import { actionName } from "../../lib/keyNames";
import { actionsIn, keysIn, mustAction, showKey } from "../../lib/keymap";
import { useKeymap } from "../../lib/keyStore";
import { openKeys } from "../../lib/settingsNav";

const SHOWN = 3;

/** The chip "Keys" of the status line: the keys of the area that has the focus now; a click opens the list of all of them. */
export default function KeysChip() {
  const { t } = useTranslation();
  const { overrides } = useKeymap();
  const area = useFocusArea();
  const own = actionsIn(area).filter((def) => def.area === area && def.id !== "projects" && def.live && keysIn(def, overrides).length > 0).slice(0, SHOWN);
  const fallback = ["palette", "help"].map(mustAction);
  const items = (own.length > 0 ? own : fallback).map((def) => ({ id: def.id, key: showKey(keysIn(def, overrides)[0] ?? ""), name: actionName(t, def.id) }));
  return (
    <button type="button" onClick={openKeys} aria-label={`${t("keys.chip")}: ${t(`keys.area.${area}`)}`} title={t("keys.chipHint", { area: t(`keys.area.${area}`) })}
      className="inline-flex min-h-6 items-center gap-2 whitespace-nowrap hover:text-[var(--color-text)] transition-colors">
      <Keyboard size={12} aria-hidden="true" />
      <span>{t("keys.chip")}</span>
      {items.map((item) => <span key={item.id}><b className="font-normal text-[var(--color-text)]">{item.key}</b> {item.name}</span>)}
    </button>
  );
}
