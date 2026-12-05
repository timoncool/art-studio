import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../lib/api";
import { useEscapeLayer } from "../../lib/escape";
import { SETTINGS_CHANGED, useChanged } from "../../lib/mcpBridge";
import type en from "../../locales/en.json";
import { installedPlugins, invokePlugin, marketplaceChanges, setPluginEnabled, type InstalledPlugin } from "./client";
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

type Selection = { plugin: InstalledPlugin; trigger: HTMLButtonElement };

type PluginRegistryKey = `pluginRegistry.${keyof typeof en.pluginRegistry}`;

const executionErrorLabels = new Map<string, PluginRegistryKey>([
  ["arguments", "pluginRegistry.runArgumentsInvalid"],
  ["plugins_child_error", "pluginRegistry.runChildError"],
  ["plugins_cleanup", "pluginRegistry.runCleanup"],
  ["plugins_cleanup_unsupported", "pluginRegistry.runCleanupUnsupported"],
  ["plugins_cleanup_unproven", "pluginRegistry.runCleanupUnproven"],
  ["plugins_timeout", "pluginRegistry.runTimeout"],
  ["plugins_approval_pin", "pluginRegistry.runNeedsApproval"],
  ["plugins_blocked", "pluginRegistry.nowBlocked"],
  ["plugins_changed", "pluginRegistry.packageChanged"],
  ["plugins_disabled", "pluginRegistry.runDisabled"],
  ["plugins_revoked", "pluginRegistry.runDisabled"],
  ["plugins_package_missing", "pluginRegistry.runReinstall"],
  ["plugins_platform", "pluginRegistry.runPlatformUnsupported"],
]);

function PluginExecution({ plugin, trigger, heading, onClose }: Selection & {
  heading: RefObject<HTMLHeadingElement | null>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const tool = useRef<HTMLSelectElement>(null);
  const args = useRef<HTMLTextAreaElement>(null);
  const operation = useRef<AbortController | null>(null);
  const [state, setState] = useState<
    { kind: "idle" | "running" } | { kind: "done"; result: unknown } | { kind: "error"; code: string; detail?: unknown }
  >({ kind: "idle" });

  useEscapeLayer(onClose, true, true, dialog);
  useEffect(() => {
    const panel = dialog.current;
    const headingNode = heading.current;
    panel?.showModal();
    tool.current?.focus();
    return () => {
      operation.current?.abort();
      operation.current = null;
      panel?.close();
      if (trigger.isConnected && !trigger.disabled) trigger.focus();
      else headingNode?.focus();
    };
  }, [trigger, heading]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (operation.current || !tool.current || !args.current) return;
    let input: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(args.current.value);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new SyntaxError();
      input = parsed as Record<string, unknown>;
    } catch {
      setState({ kind: "error", code: "arguments" });
      args.current.focus();
      return;
    }
    const controller = new AbortController();
    operation.current = controller;
    setState({ kind: "running" });
    try {
      const result = await invokePlugin(plugin, tool.current.value, input, controller.signal);
      if (!controller.signal.aborted) setState({ kind: "done", result });
    } catch (error) {
      if (!controller.signal.aborted) {
        setState(error instanceof ApiError
          ? { kind: "error", code: error.code, detail: error.args.child_error }
          : { kind: "error", code: "plugins_host" });
      }
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  };

  return (
    <dialog ref={dialog} aria-labelledby={title} onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto max-h-[90dvh] w-[min(32rem,calc(100%_-_2rem))] overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-overlay)] p-4 text-[var(--color-text)] backdrop:bg-[color-mix(in_srgb,var(--color-bg)_70%,transparent)]">
      <h2 id={title} className="break-words text-[15px] font-semibold">{t("pluginRegistry.runTitle", { name: plugin.manifest.name })}</h2>
      <form onSubmit={(event) => void submit(event)} className="mt-3 space-y-3 text-[13px]">
        <label className="flex min-w-0 flex-col gap-1">
          {t("pluginRegistry.runTool")}
          <select ref={tool} className={button}>
            {plugin.manifest.contributions?.map((contribution) => (
              <option key={contribution} value={contribution}>{contribution}</option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          {t("pluginRegistry.runArguments")}
          <textarea ref={args} defaultValue="{}" spellCheck={false} rows={6}
            className={`${button} mono w-full`} />
        </label>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={button} onClick={onClose}>{t("a11y.close")}</button>
          <button type="submit" aria-disabled={state.kind === "running"} className={button}>
            {t(state.kind === "error" ? "shell.problem.retry" : "pluginRegistry.runAction")}
          </button>
        </div>
      </form>
      {state.kind === "running" && <p role="status" className="mt-3 text-[13px]">{t("pluginRegistry.runPending")}</p>}
      {state.kind === "error" && (
        <div role="alert" className="mt-3 text-[13px] text-[var(--color-warn)]">
          <p>{t(executionErrorLabels.get(state.code) ?? "pluginRegistry.runFailed")}</p>
          {state.detail !== undefined && <pre className="mono whitespace-pre-wrap break-all">{JSON.stringify(state.detail, null, 2)}</pre>}
        </div>
      )}
      {state.kind === "done" && (
        <div className="mt-3 text-[13px]">
          <p role="status">{t("pluginRegistry.runResult")}</p>
          <pre className="mono whitespace-pre-wrap break-all">{JSON.stringify(state.result, null, 2)}</pre>
        </div>
      )}
    </dialog>
  );
}

export default function PluginRegistry() {
  const { t } = useTranslation();
  const title = useId();
  const [state, setState] = useState<RegistryState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [approval, setApproval] = useState<Selection | null>(null);
  const [execution, setExecution] = useState<Selection | null>(null);
  const [feedback, setFeedback] = useState<ReturnType<typeof feedbackFor> | null>(null);
  const [pending, setPending] = useState(false);
  const mutation = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => () => mutation.current?.abort(), []);

  useEffect(() => {
    const refresh = () => setAttempt((current) => current + 1);
    marketplaceChanges.addEventListener("refresh", refresh);
    return () => marketplaceChanges.removeEventListener("refresh", refresh);
  }, []);

  useChanged(SETTINGS_CHANGED, ({ changed }) => {
    if (changed === "plugins" || changed === "everything") setAttempt((current) => current + 1);
  });

  useEffect(() => {
    const controller = new AbortController();
    void installedPlugins(controller.signal).then(
      (plugins) => {
        if (!controller.signal.aborted) {
          setState({ kind: "ready", plugins });
          setExecution((current) => current && plugins.some((plugin) =>
            plugin.manifest.id === current.plugin.manifest.id && plugin.sha256 === current.plugin.sha256
            && plugin.enabled && !plugin.blocked,
          ) ? current : null);
        }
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
                  {plugin.enabled && !plugin.blocked && !!plugin.manifest.contributions?.length && (
                    <button type="button" className={button} disabled={pending}
                      aria-describedby={`${title}-${plugin.manifest.id}`}
                      onClick={(event) => setExecution({ plugin, trigger: event.currentTarget })}>
                      {t("pluginRegistry.runAction")}
                    </button>
                  )}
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
      {execution && <PluginExecution {...execution} heading={heading} onClose={() => setExecution(null)} />}
    </section>
  );
}
