import { useEffect, useId, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { useEscapeLayer } from "../../lib/escape";
import type { InstalledPlugin } from "./client";

const scopeLabels = {
  loopback: "pluginRegistry.loopback",
  internet: "pluginRegistry.internet",
  plugin_data: "pluginRegistry.pluginData",
  projects_read: "pluginRegistry.projectsRead",
} as const;

const button = "rounded-lg border border-[var(--color-border)] px-3 py-1.5 text-[13px] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]";

type Props = {
  plugin: InstalledPlugin;
  onCancel: () => void;
  onApprove: () => void;
  trigger: HTMLButtonElement;
  fallbackFocus: RefObject<HTMLHeadingElement | null>;
};

export default function PluginApproval({ plugin, onCancel, onApprove, trigger, fallbackFocus }: Props) {
  const { t } = useTranslation();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEscapeLayer(onCancel);

  useEffect(() => {
    const panel = dialog.current;
    const fallback = fallbackFocus.current;
    panel?.showModal();
    cancel.current?.focus();
    return () => {
      panel?.close();
      if (trigger.isConnected && !trigger.disabled) trigger.focus();
      else fallback?.focus();
    };
  }, [trigger, fallbackFocus]);

  const { name, version, permissions } = plugin.manifest;
  const groups = [
    { key: "pluginRegistry.network", scopes: permissions.network.map((scope) => scopeLabels[scope]) },
    { key: "pluginRegistry.folders", scopes: permissions.folders.map((scope) => scopeLabels[scope]) },
    { key: "pluginRegistry.processes", scopes: permissions.processes ? ["pluginRegistry.launchProcesses" as const] : [] },
  ] as const;

  return (
    <dialog ref={dialog} aria-labelledby={title} onCancel={(event) => { event.preventDefault(); onCancel(); }}
      className="m-auto max-h-[90dvh] w-[min(24rem,calc(100%_-_2rem))] overflow-y-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-overlay)] p-4 text-[var(--color-text)] backdrop:bg-[color-mix(in_srgb,var(--color-bg)_70%,transparent)]">
      <h2 id={title} className="break-words text-[15px] font-semibold">{t("pluginRegistry.approvalTitle", { name })}</h2>
      <p className="mono mt-1 break-all text-[12px] text-[var(--color-muted)]">{version}</p>
      <dl className="my-4 divide-y divide-[var(--color-border)] rounded-lg border border-[var(--color-border)] text-[13px]">
        {groups.map(({ key, scopes }) => (
          <div key={key} className="px-3 py-2">
            <dt className="font-medium">{t(key)}</dt>
            <dd className="mt-1 text-[var(--color-muted)]">
              {scopes.length === 0 ? t("pluginRegistry.scopeNone") : <ul>{scopes.map((scope) => <li key={scope}>{t(scope)}</li>)}</ul>}
            </dd>
          </div>
        ))}
      </dl>
      {permissions.gpu && <p className="mb-4 rounded-lg border border-[var(--color-border)] px-3 py-2 text-[13px] font-medium">{t("pluginRegistry.exclusiveGpu")}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button ref={cancel} type="button" className={button} onClick={onCancel}>{t("common.cancel")}</button>
        <button type="button" className={`${button} bg-[var(--color-surface-2)] hover:border-[var(--color-accent)]`} onClick={onApprove}>
          {t("pluginRegistry.approveAction")}
        </button>
      </div>
    </dialog>
  );
}
