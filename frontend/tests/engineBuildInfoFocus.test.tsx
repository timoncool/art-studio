import { act } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { expect, it, vi } from "vitest";
import SettingsModal from "../src/components/settings/SettingsModal";
import { BASE } from "../src/lib/api";
import type { BackendView, EnginesView } from "../src/lib/shell";
import en from "../src/locales/en.json";

const installed = "a".repeat(40);
const previous = "b".repeat(40);
const sha256 = "c".repeat(64);
const reason = "The installed build matches this CPU.";
const unavailable = "No compatible CUDA device was detected.";
const refusal = "The engine is in use. Stop the active job and try again.";
const component = {
  id: "engine-cpu", sha256, url: "https://example.invalid/build-cpu", size: 2048,
  listed_commit: "d".repeat(40), installed: true, held: false, update: true, update_bytes: 2048,
};
const cpu: BackendView = {
  id: "cpu", supported: true, reason: { code: "supported", detail: "", text: reason },
  component, installed_commit: installed, previous_commit: previous, rollback_staged: false,
};
const fixture: EnginesView = {
  engines: [{
    id: "fixture", name: "Fixture Engine", version: "v1.2.3", pin: null, place: "local", own_folder: null,
    about: { author: "Engine Authors", publisher: "Build Publisher", license: "Apache-2.0", url: "https://example.invalid/source" },
    backends: [
      cpu,
      {
        ...cpu, id: "vulkan", reason: null, installed_commit: null, previous_commit: null,
        component: { ...component, id: "engine-vulkan", sha256: "e".repeat(64), installed: false, update: false },
      },
      {
        id: "cuda13", supported: false, reason: { code: "no_device", detail: "", text: unavailable },
        component: null, installed_commit: null, previous_commit: null, rollback_staged: false,
      },
    ],
  }],
  cpu: { ok: true, missing: [], required: [] }, compat: [], program: "1.2.3", restart_needed: false,
};

it.each([
  ["update", "/engines/components/update"],
  ["rollback", "/engines/rollback"],
] as const)("keeps build provenance and %s focus through an HTTP refusal", async (action, path) => {
  const read = vi.fn(() => Response.json(fixture));
  const mutate = vi.fn((body: unknown) => {
    expect(body).toEqual({ id: component.id });
    return Response.json({ error: "engine_busy", detail: refusal }, { status: 409 });
  });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === `${BASE}/engines/components` && !init?.method) return read();
    if (url === `${BASE}${path}` && init?.method === "POST") return mutate(JSON.parse(String(init.body)));
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url}`);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const mount = document.body.appendChild(document.createElement("div"));
  mount.style.width = "320px";
  const root = createRoot(mount);
  try {
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <SettingsModal target="engines" request={0} panes={{ models: null, cloud: null, network: null }} onClose={vi.fn()} />
      </I18nextProvider>,
    ));
    const engine = mount.querySelector<HTMLElement>('[data-settings-part="engine-fixture"]')!;
    const { engines } = en.shell;
    for (const value of [
      fixture.engines[0].version, "Engine Authors", "Build Publisher", "Apache-2.0", installed,
      component.listed_commit, sha256, "e".repeat(64), reason, unavailable, engines.notSupported,
    ]) {
      expect(engine.textContent).toContain(value);
    }
    expect(Array.from(engine.querySelectorAll("b"), (label) => label.textContent)).toEqual([
      engines.backend.cpu, engines.backend.vulkan, engines.backend.cuda13,
    ]);
    expect(engine.querySelector("a")?.href).toBe(fixture.engines[0].about.url);
    const buttons = Array.from(engine.querySelectorAll("button"));
    const update = buttons.find((button) => button.textContent?.startsWith(engines.update.split("{{")[0]))!;
    const rollback = buttons.find((button) => button.textContent === i18n.t("shell.engines.rollback", { commit: previous }))!;
    expect(buttons.indexOf(rollback)).toBe(buttons.indexOf(update) + 1);
    expect(update.tabIndex).toBe(0);
    expect(rollback.tabIndex).toBe(0);

    const trigger = action === "update" ? update : rollback;
    const other = action === "update" ? rollback : update;
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    act(() => trigger.click());
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(trigger.disabled).toBe(false);
    expect(other.disabled).toBe(true);
    expect(document.activeElement).toBe(trigger);
    await act(async () => trigger.click());

    expect(mutate).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledOnce();
    expect(trigger.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(mount.querySelector('[role="alert"]')?.textContent).toContain(refusal);
    expect(mount.querySelector('[role="alert"]')?.textContent).toContain("engine_busy");
    expect(engine.textContent).toContain(installed);
    expect(engine.textContent).toContain(reason);
  } finally {
    act(() => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});
