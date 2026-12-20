import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import AssistantPanel from "../src/components/AssistantPanel";
import { groupedModels, recommendModel, typicalRate } from "../src/components/assistantCatalogue";
import { openOpenRouterAssistant, useAssistantStore, type AssistantStatus, type RouterChatModel } from "../src/lib/assistant";
import i18n from "../src/lib/i18n";

const models: RouterChatModel[] = [
  { id: "alpha/text", name: "Text A", vision: false, tools: true, context_length: 32000, rank: 2, input_per_million: 0.1, output_per_million: 0.5 },
  { id: "beta/vision", name: "Picture B", vision: true, tools: false, context_length: 64000, rank: 1, input_per_million: null, output_per_million: 0 },
  { id: "alpha/vision", name: "Picture A", vision: true, tools: true, context_length: 8192, rank: null, input_per_million: 0, output_per_million: 0 },
];

function initial(): AssistantStatus {
  return {
    has_openrouter_key: true, config: {
      provider: "local", model_id: "auto", external_model: "", external_url: "", openrouter_model: models[0].id,
      semantic_review: false, runtime_backend: "auto",
    },
    download: { active: false, label: "", done_bytes: 0, total_bytes: 0, percent: 0, error: null },
    models: [], runtime_installed: null, running: null, preferred_backend: "cpu", resolved_model: null,
    semantic_review_ready: false, shared_encoders: [], runtimes: [], agent_connected: false,
  };
}

const changed = () => act(async () => { window.dispatchEvent(new Event("art:openrouter-changed")); });

afterEach(() => {
  useAssistantStore.setState(useAssistantStore.getInitialState(), true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function withPanel(status: AssistantStatus, check: (host: HTMLElement, calls: string[]) => Promise<void>, catalogue?: () => Response) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url === "/assistant/status") return Response.json(status);
    if (url === "/assistant/openrouter/models") return catalogue?.() ?? Response.json({ models, rankings_as_of: "2026-12-15" });
    if (url === "/assistant/settings") {
      Object.assign(status.config, JSON.parse(String(init?.body)));
      return Response.json(status);
    }
    return Response.json({ error: "unexpected" }, { status: 400 });
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<AssistantPanel onClose={() => {}} />));
    await check(host, calls);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

it("groups by provider and filters by input modality independently of tools", () => {
  expect(groupedModels(models, "PICTURE alpha", "vision")).toEqual([["alpha", [models[2]]]]);
  expect(groupedModels(models, "", "text")).toEqual([["alpha", [models[0]]]]);
  expect(groupedModels(models, "", "vision")).toEqual([["alpha", [models[2]]], ["beta", [models[1]]]]);
});

it("ranks across providers, ending with unknown prices or ranks, not mistaking them for free", () => {
  expect(typicalRate(models[0])).toBeCloseTo(0.2);
  expect(typicalRate(models[1])).toBe(Infinity);
  expect(typicalRate(models[2])).toBe(0);
  expect(groupedModels(models, "", "all", "popular")[0][1]).toEqual([models[1], models[0], models[2]]);
  expect(groupedModels(models, "", "all", "price")[0][1]).toEqual([models[2], models[0], models[1]]);
});

it("recommends a well-priced tool model in the leading 20, preferring vision near the same price", () => {
  expect(recommendModel(models, false)).toEqual(models[0]);
  expect(recommendModel(models, true)).toBeUndefined();
  const vision = { ...models[0], id: "v", vision: true, rank: 5, input_per_million: 0.12 };
  const expensive = { ...vision, id: "high", output_per_million: 20, rank: 1 };
  expect(recommendModel([...models, vision, expensive], false)).toBe(vision);
  expect(recommendModel([...models, expensive], false)).toEqual(models[0]);
  expect(recommendModel([...models, expensive], true)).toBe(expensive);
  expect(recommendModel([{ ...vision, input_per_million: null }], true)).toBeUndefined();
  const leaders = Array.from({ length: 20 }, (_, i) => ({ ...vision, id: String(i), rank: i + 1 }));
  expect(recommendModel([...leaders, { ...vision, rank: 21, input_per_million: 0, output_per_million: 0 }], true)).toBe(leaders[0]);
});

it("only fills a missing choice after the user explicitly activates OpenRouter, without sending the draft", async () => {
  const status = initial();
  status.config.openrouter_model = "";
  useAssistantStore.setState({ draft: "not sent" });
  await withPanel(status, async (host, calls) => {
    expect(calls).toEqual(["/assistant/status"]);
    const provider = host.querySelector("select")!;
    await act(async () => {
      provider.value = "openrouter";
      provider.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(calls).toEqual(["/assistant/status", "/assistant/openrouter/models", "/assistant/settings"]);
    expect(status.config).toMatchObject({ provider: "openrouter", openrouter_model: "alpha/text" });
    expect(host.textContent).toContain(i18n.t("assistant.router.recommended"));
    expect(host.textContent).toContain("#2");
    expect(useAssistantStore.getState().draft).toBe("not sent");
  });
});

it("offers an account model on key save, switches only after selection and blocks an unsupported image", async () => {
  const status = initial();
  status.has_openrouter_key = false;
  useAssistantStore.setState({ draft: "private question" });
  await withPanel(status, async (host, calls) => {
    const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === label);
    const use = i18n.t("assistant.router.use");
    expect(button(use)).toBeUndefined();
    status.has_openrouter_key = true;
    await changed();
    expect(calls).toEqual(["/assistant/status", "/assistant/status"]);
    await act(async () => button(use)!.click());
    expect(calls.at(-1)).toBe("/assistant/openrouter/models");
    expect(host.querySelectorAll("[data-chat-model]")).toHaveLength(3);
    expect(host.querySelector("[data-chat-model]")?.getAttribute("data-chat-model")).toBe("beta/vision");
    expect(host.querySelector("dialog[open]")).toBeNull();
    expect(host.querySelector("[data-router-list] time")?.textContent).toBe("2026-12-15");
    expect(host.querySelector('[data-router-list] a')?.getAttribute("href")).toBe("https://openrouter.ai/rankings");
    const search = host.querySelector<HTMLInputElement>('[data-router-list] input[type="search"]')!;
    expect(document.activeElement).toBe(search);
    await act(async () => { search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
    expect(document.activeElement).toBe(host.querySelector("[data-chat-model]"));
    expect(status.config.provider).toBe("local");
    await act(async () => button(i18n.t("assistant.sharedTextBadge"))!.click());
    expect(host.querySelectorAll("[data-chat-model]")).toHaveLength(1);
    await act(async () => host.querySelector<HTMLButtonElement>("[data-chat-model]")!.click());
    expect(status.config).toMatchObject({ provider: "openrouter", openrouter_model: "alpha/text" });
    const send = () => host.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t("assistant.send")}"]`)!;
    expect(send().disabled).toBe(false);
    await act(async () => useAssistantStore.getState().setAttachedImage(null, "image-id"));
    expect(send().disabled).toBe(true);
    expect(host.textContent).toContain(i18n.t("assistant.router.needsVision"));
    await act(async () => { host.querySelector("form:not([method=dialog]) textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(useAssistantStore.getState().draft).toBe("private question");
    status.has_openrouter_key = false;
    await changed();
    expect(host.textContent).toContain(i18n.t("assistant.router.missing"));
    expect(send().disabled).toBe(true);
    expect(calls.filter(url => url === "/assistant/settings")).toHaveLength(1);
    expect(calls).not.toContain("/assistant/chat");
  });
});

it.each([false, true])("offers a projector only for the active shared text encoder (vision=%s)", async vision => {
  const status = initial();
  status.runtime_installed = "cpu";
  const id = "shared:encoder.gguf";
  status.resolved_model = { id, label: "Encoder", vision };
  status.shared_encoders = [{
    id, name: "Encoder", component: "encoder", bytes: 4000, families: [], vision,
    projector_download: { family: "qwen", only: ["projector"], name: "Vision P", bytes: 1024 },
  }];
  await withPanel(status, async (host, calls) => {
    const projector = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Vision P"));
    expect(!!projector).toBe(!vision);
    expect(calls).not.toContain("/families/install");
    expect(calls).not.toContain("/assistant/download");
  });
});

it("preserves an installed local selection and reports its actual image bundles and file size", async () => {
  const status = initial();
  status.runtime_installed = "cpu";
  status.config.model_id = "shared:Qwen3VL-8B-Instruct-Q4_K_M.gguf";
  status.resolved_model = { id: status.config.model_id, label: "Shared encoder: filename", vision: true };
  status.shared_encoders = [{
    ...status.resolved_model, name: "Qwen3-VL-8B Q4_K_M", component: "image-encoder-qwen3-vl-8b-q4_k_m",
    bytes: 5_027_784_800, families: [{ id: "ideogram4-6", name: "Ideogram 4.6 dev" }],
  }, {
    id: "shared:Qwen3VL-8B-Instruct-Q8_0.gguf", name: "Qwen3-VL-8B Q8_0", component: "image-encoder-qwen3-vl-8b-q8_0",
    bytes: 8_709_519_456, vision: false, families: [{ id: "nucleus", name: "Nucleus-Image" }],
  }];
  await withPanel(status, async (host, calls) => {
    expect(host.textContent).toContain("4.68 GiB");
    expect(host.textContent).toContain("Ideogram 4.6 dev");
    expect(host.textContent).not.toContain("Shared encoder:");
    expect(host.textContent).not.toContain(i18n.t("assistant.router.use"));
    await act(async () => host.querySelector<HTMLButtonElement>("[data-local-picker]")!.click());
    expect(host.querySelector("dialog[open]")).toBeNull();
    const choices = host.querySelectorAll<HTMLButtonElement>("[data-local-list] [data-local-model]");
    expect(choices).toHaveLength(3);
    expect(choices[1].textContent).toContain("Ideogram 4.6 dev");
    expect(choices[2].textContent).not.toContain("Ideogram 4.6 dev");
    expect(choices[2].textContent).toContain("Nucleus-Image");
    expect(choices[2].textContent).toContain(i18n.t("assistant.sharedTextBadge"));
    expect(status.config.model_id).toBe("shared:Qwen3VL-8B-Instruct-Q4_K_M.gguf");
    const picker = host.querySelector<HTMLButtonElement>("[data-local-picker]")!;
    expect(picker.getAttribute("aria-expanded")).toBe("true");
    await act(async () => { choices[1].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true })); });
    expect(document.activeElement).toBe(choices[2]);
    await act(async () => {
      choices[2].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape" }));
    });
    expect(host.querySelector("[data-local-list]")).toBeNull();
    expect(document.activeElement).toBe(picker);
    await act(async () => picker.click());
    await act(async () => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(picker.getAttribute("aria-expanded")).toBe("false");
    await act(async () => openOpenRouterAssistant());
    expect(host.textContent).toContain(i18n.t("assistant.router.use"));
    await changed();
    expect(calls).toEqual(["/assistant/status", "/assistant/status"]);
    expect(status.config.provider).toBe("local");
  });
});

it.each([404, 200])("suggests a restart instead of showing the old server response (HTTP %i)", async code => {
  const status = initial();
  status.config.provider = "openrouter";
  await withPanel(status, async (host, calls) => {
    expect(host.textContent).toContain(i18n.t("assistant.router.restart"));
    expect(host.textContent).not.toContain("old server");
    expect(calls).not.toContain("/assistant/chat");
  }, () => new Response(code === 404 ? "not found" : "<html>old server</html>", { status: code }));
});

it("ignores a late status from before revocation", async () => {
  let finish!: (response: Response) => void;
  const old = new Promise<Response>(resolve => { finish = resolve; });
  vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce(Response.json({ ...initial(), has_openrouter_key: false })));
  const { refresh } = useAssistantStore.getState();
  const previous = refresh();
  await refresh();
  finish(Response.json(initial()));
  await previous;
  expect(useAssistantStore.getState().status?.has_openrouter_key).toBe(false);
});
