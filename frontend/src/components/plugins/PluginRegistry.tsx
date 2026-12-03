import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { installedPlugins, type InstalledPlugin } from "./client";

type RegistryState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; plugins: InstalledPlugin[] };

const statuses = {
  blocked: "pluginRegistry.blocked",
  enabled: "pluginRegistry.enabled",
  disabled: "pluginRegistry.disabled",
} as const;

export default function PluginRegistry() {
  const { t } = useTranslation();
  const title = useId();
  const [state, setState] = useState<RegistryState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void installedPlugins(controller.signal).then(
      (plugins) => {
        if (!controller.signal.aborted) setState({ kind: "ready", plugins });
      },
      () => {
        if (!controller.signal.aborted) setState({ kind: "error" });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const retry = () => {
    setState({ kind: "loading" });
    setAttempt((current) => current + 1);
  };

  return (
    <section aria-labelledby={title} className="min-w-0 px-4 py-5">
      <h1 id={title} className="mb-3 text-[14px] font-semibold">{t("pluginRegistry.title")}</h1>
      {state.kind === "loading" && <p role="status" className="text-[13px] text-[var(--color-muted)]">{t("pluginRegistry.loading")}</p>}
      {state.kind === "error" && (
        <div className="space-y-2">
          <p role="alert" className="text-[13px] text-[var(--color-warn)]">{t("pluginRegistry.error")}</p>
          <button type="button" onClick={retry} className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-1.5 text-[13px] hover:border-[var(--color-accent)] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]">
            {t("shell.problem.retry")}
          </button>
        </div>
      )}
      {state.kind === "ready" && (
        state.plugins.length === 0 ? <p role="status" className="text-[13px] text-[var(--color-muted)]">{t("pluginRegistry.empty")}</p> : (
          <ul className="divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)]">
            {state.plugins.map(({ manifest, blocked, enabled }) => (
              <li key={manifest.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2.5 text-[13px]">
                <div className="min-w-0">
                  <p className="break-words font-medium">{manifest.name}</p>
                  <p className="mono break-all text-[12px] text-[var(--color-muted)]">{manifest.version}</p>
                </div>
                <span className={blocked ? "text-[var(--color-warn)]" : "text-[var(--color-muted)]"}>
                  {t(statuses[blocked ? "blocked" : enabled ? "enabled" : "disabled"])}
                </span>
              </li>
            ))}
          </ul>
        )
      )}
    </section>
  );
}
