import { act, useRef } from "react";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import PromptBlock from "../src/components/create/prompt/PromptBlock";
import { useCreate } from "../src/components/create/createStore";
import { useStyle } from "../src/components/create/sections/style/store";
import { useVariants } from "../src/components/create/prompt/variantsStore";
import type { PromptAsk, PromptStyle } from "../src/lib/art";
import en from "../src/locales/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const styles: PromptStyle[] = [
  { id: "ink", name: "Ink", prompt: "ink wash, {prompt}", builtin: false, favorite: false, has_cover: false },
  { id: "gold", name: "Gold", prompt: "{prompt}, gold leaf", builtin: false, favorite: false, has_cover: false },
];
const draft = "a {kite|balloon}";
const edited = "a {ship|boat}";
const eyeWords = en.prompts.eye;

function Composer() {
  const box = useRef<HTMLTextAreaElement>(null);
  const value = useCreate((state) => state.prompt);
  return <PromptBlock boxRef={box} model={undefined} mode={false} value={value}
    onChange={(prompt) => useCreate.setState({ prompt })} placeholder={eyeWords.prompt} />;
}

it("shows the service's exact effective text without editing the draft or accepting an older draw", async () => {
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: { en: { translation: en } } });
  const requests: PromptAsk[] = [];
  const initial = "ink wash, a kite, gold leaf";
  const obsolete = "ink wash, a balloon, gold leaf";
  const live = "ink wash, a boat";
  let releaseReply!: (response: Response) => void;
  const delayed = new Promise<Response>((resolve) => { releaseReply = resolve; });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    switch (new URL(url, "http://localhost").pathname) {
      case "/prompts/styles": return Response.json({ styles });
      case "/prompts/wildcards": return Response.json({ wildcards: [], total: 0 });
      case "/prompts/variants": return Response.json({ total: 2, capped: false, variants: [] });
      case "/prompts/compose": {
        const ask = JSON.parse(init.body as string) as PromptAsk;
        requests.push(ask);
        switch (requests.length) {
          case 1: return Response.json({ prompt: initial, seed: ask.seed, style_ranges: { prompt: [[0, 8], [18, 27]], negative: [] } });
          case 2: return delayed;
          case 3: return Response.json({ prompt: live, seed: ask.seed, style_ranges: { prompt: [[0, 8]], negative: [] } });
        }
      }
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const savedStyle = useStyle.getState();
  const savedPrompt = useCreate.getState().prompt;
  const savedVariants = useVariants.getState();
  try {
    useCreate.setState({ prompt: draft });
    useStyle.setState({ chosen: styles.map((style) => style.id) });
    await act(async () => root.render(<I18nextProvider i18n={i18n}><Composer /></I18nextProvider>));
    const eye = host.querySelector<HTMLButtonElement>(`button[aria-label="${eyeWords.title}"]`)!;
    const field = host.querySelector("textarea")!;
    expect(eye.getAttribute("aria-expanded")).toBe("false");
    expect(field.value).toBe(draft);

    await act(async () => {
      eye.focus();
      eye.click();
      await vi.dynamicImportSettled();
    });
    const dialog = document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${eyeWords.title}"]`)!;
    const preview = () => dialog.querySelector(".pf-final")?.textContent;
    expect(eye.getAttribute("aria-expanded")).toBe("true");
    expect(dialog.style.visibility).toBe("visible");
    expect(document.activeElement).toBe(dialog);
    expect(requests[0]).toEqual({ prompt: draft, styles: ["ink", "gold"], seed: 0 });
    expect(preview()).toBe(initial);
    expect([...dialog.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["ink wash", "gold leaf"]);
    expect(field.value).toBe(draft);
    expect(useCreate.getState().prompt).toBe(draft);

    const draw = [...dialog.querySelectorAll("button")].find((button) => button.textContent === eyeWords.another)!;
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    await act(async () => { draw.click(); });
    expect(requests[1]).toEqual({ prompt: draft, styles: ["ink", "gold"], seed: 2 ** 30 });
    expect(dialog.textContent).toContain(eyeWords.loading);
    expect(preview()).toBeUndefined();

    await act(async () => {
      useCreate.setState({ prompt: edited });
      useStyle.getState().toggle("gold");
    });
    expect(requests[2]).toEqual({ prompt: edited, styles: ["ink"], seed: 2 ** 30 });
    expect(preview()).toBe(live);
    await act(async () => { releaseReply(Response.json({ prompt: obsolete, seed: 2 ** 30 })); });
    expect(preview()).toBe(live);
    expect(field.value).toBe(edited);
    expect(useCreate.getState().prompt).toBe(edited);

    await act(async () => {
      draw.focus();
      draw.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(dialog.isConnected).toBe(false);
    expect(eye.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(eye);
    expect(field.value).toBe(edited);
  } finally {
    act(() => root.unmount());
    host.remove();
    useVariants.getState().check(null);
    useVariants.setState(savedVariants);
    useCreate.setState({ prompt: savedPrompt });
    useStyle.setState(savedStyle);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
