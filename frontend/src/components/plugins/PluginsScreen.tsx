import { useId, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import MarketplacePane, { type MarketplaceTranslation } from "./MarketplacePane";
import PluginRegistry from "./PluginRegistry";

const tabs = ["installed", "marketplace"] as const;
export default function PluginsScreen() {
  const { t: translate } = useTranslation();
  const t = translate as typeof translate & MarketplaceTranslation;
  const id = useId();
  const [selected, setSelected] = useState<typeof tabs[number]>("installed");

  const moveFocus = (event: KeyboardEvent<HTMLAnchorElement>, index: number) => {
    const targets = {
      ArrowLeft: 1 - index,
      ArrowRight: 1 - index,
      Home: 0,
      End: tabs.length - 1,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    document.getElementById(`${id}-${tabs[targets[event.key as keyof typeof targets]]}-tab`)?.focus();
  };

  return (
    <div data-screen="plugins" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl">
        <div role="tablist" aria-label={t("pluginRegistry.title")} className="mx-4 flex gap-2 border-b border-[var(--color-border)] pt-3">
          {tabs.map((tab, index) => (
            <a key={tab} id={`${id}-${tab}-tab`} href={`#${id}-${tab}`} role="tab" aria-selected={selected === tab}
              aria-controls={`${id}-${tab}`} tabIndex={selected === tab ? 0 : -1}
              onClick={(event) => { event.preventDefault(); setSelected(tab); }}
              onKeyDown={(event) => {
                if (event.key === " ") {
                  event.preventDefault();
                  setSelected(tab);
                } else {
                  moveFocus(event, index);
                }
              }}
              className="rounded-t-lg border-b-2 border-transparent px-3 py-2 text-[13px] text-[var(--color-muted)] hover:text-[var(--color-text)] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] aria-selected:border-[var(--color-accent)] aria-selected:text-[var(--color-accent)]">
              {tab === "installed" ? t("setup.installed") : t("plugins.marketplace.tab")}
            </a>
          ))}
        </div>
        <div role="tabpanel" id={`${id}-installed`} aria-labelledby={`${id}-installed-tab`} hidden={selected !== "installed"} tabIndex={0}>
          <PluginRegistry />
        </div>
        <div role="tabpanel" id={`${id}-marketplace`} aria-labelledby={`${id}-marketplace-tab`} hidden={selected !== "marketplace"} tabIndex={0}>
          <MarketplacePane active={selected === "marketplace"} />
        </div>
      </div>
    </div>
  );
}
