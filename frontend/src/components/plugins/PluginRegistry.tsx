import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../lib/api";
import { installedPlugins, setPluginEnabled, type InstalledPlugin } from "./client";
import PluginApproval from "./PluginApproval";

type RegistryState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; plugins: InstalledPlugin[] };

const statuses = {
  blocked: "pluginRegistry.blocked",
  enabled: "pluginRegistry.enabled",
  disabled: "pluginRegistry.disabled",
} as const;

const button = "rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] px-3 py-1.5 text-[13px] hover:border-[var(--color-accent)] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] disabled:opacity-60";

function feedbackFor(error: unknown) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "plugins_changed": return "pluginRegistry.packageChanged";
      case "plugins_scope": return "pluginRegistry.scopeChanged";
      case "plugins_blocked": return "pluginRegistry.nowBlocked";
      case "plugins_not_found": return "pluginRegistry.pluginMissing";
    }
  }
  return "pluginRegistry.unconfirmed";
}

export default function PluginRegistry() {
  const { t } = useTranslation();
  const title = useId();
  const [state, setState] = useState<RegistryState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [approval, setApproval] = useState<{ plugin: InstalledPlugin; trigger: HTMLButtonElement } | null>(null);
  const [feedback, setFeedback] = useState<ReturnType<typeof feedbackFor> | null>(null);
  const [pending, setPending] = useState(false);
  const mutation = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => () => mutation.current?.abort(), []);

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

  const change = async (plugin: InstalledPlugin, enabled: boolean) => {
    if (mutation.current || plugin.blocked) return;
    const controller = new AbortController();
    mutation.current = controller;
    setPending(true);
    setApproval(null);
    setFeedback(null);
    try {
      const updated = await setPluginEnabled(plugin, enabled, controller.signal);
      if (controller.signal.aborted) return;
      setState((current) => current.kind === "ready" ? {
        kind: "ready",
        plugins: current.plugins.map((row) => row.manifest.id === updated.manifest.id ? updated : row),
      } : current);
    } catch (error) {
      if (controller.signal.aborted) return;
      setFeedback(feedbackFor(error));
      retry();
    } finally {
      if (mutation.current === controller) mutation.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  };

  return (
    <section aria-labelledby={title} className="min-w-0 px-4 py-5">
      <h1 ref={heading} id={title} tabIndex={-1} className="mb-3 text-[14px] font-semibold">{t("pluginRegistry.title")}</h1>
      {feedback && <p role="alert" className="mb-3 text-[13px] text-[var(--color-warn)]">{t(feedback)}</p>}
      {state.kind === "loading" && <p role="status" className="text-[13px] text-[var(--color-muted)]">{t("pluginRegistry.loading")}</p>}
      {state.kind === "error" && (
        <div className="space-y-2">
          <p role="alert" className="text-[13px] text-[var(--color-warn)]">{t("pluginRegistry.error")}</p>
          <button type="button" onClick={() => { heading.current?.focus(); retry(); }} className={button}>
            {t("shell.problem.retry")}
          </button>
        </div>
      )}
      {state.kind === "ready" && (
        state.plugins.length === 0 ? <p role="status" className="text-[13px] text-[var(--color-muted)]">{t("pluginRegistry.empty")}</p> : (
          <ul className="divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)]">
            {state.plugins.map((plugin) => (
              <li key={plugin.manifest.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2.5 text-[13px]">
                <div className="min-w-0">
                  <p id={`${title}-${plugin.manifest.id}`} className="break-words font-medium">{plugin.manifest.name}</p>
                  <p className="mono break-all text-[12px] text-[var(--color-muted)]">{plugin.manifest.version}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={plugin.blocked ? "text-[var(--color-warn)]" : "text-[var(--color-muted)]"}>
                    {t(statuses[plugin.blocked ? "blocked" : plugin.enabled ? "enabled" : "disabled"])}
                  </span>
                  {!plugin.blocked && (
                    <button type="button" className={button} disabled={pending}
                      aria-describedby={`${title}-${plugin.manifest.id}`}
                      onClick={(event) => {
                        const trigger = event.currentTarget;
                        if (mutation.current) return;
                        if (plugin.enabled) {
                          if (document.activeElement === trigger) heading.current?.focus();
                          void change(plugin, false);
                        } else {
                          setApproval({ plugin, trigger });
                        }
                      }}>
                      {t(plugin.enabled ? "pluginRegistry.disableAction" : "pluginRegistry.enableAction")}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )
      )}
      {approval && <PluginApproval plugin={approval.plugin} trigger={approval.trigger} fallbackFocus={heading}
        onCancel={() => setApproval(null)} onApprove={() => void change(approval.plugin, true)} />}
    </section>
  );
}
