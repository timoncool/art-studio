import { afterEach, expect, it, vi } from "vitest";
import { discussWork, leaveDiscussion, sendAssistantChat, useAssistantStore } from "../src/lib/assistant";
import { canMountAction, type InstalledPlugin } from "../src/components/plugins/client";
import ru from "../src/locales/ru.json";

afterEach(() => {
  leaveDiscussion();
  useAssistantStore.getState().setDraft("");
  vi.unstubAllGlobals();
});

it("keeps a work conversation separate and saves only completed text pairs", async () => {
  const api = vi.fn().mockResolvedValueOnce(Response.json({ revision: 3, pairs: [{ question: "a", answer: "b" }] }))
    .mockResolvedValueOnce(new Response('data: {"type":"text","text":"reply"}\n\ndata: {"type":"done"}\n\n'))
    .mockResolvedValueOnce(Response.json({ revision: 4 }))
    .mockResolvedValueOnce(Response.json({ revision: 0, pairs: [] }))
    .mockResolvedValueOnce(new Response('data: {"type":"text","text":"partial"}\n\n'));
  vi.stubGlobal("fetch", (url: string, ...args: unknown[]) => url === "/assistant/status"
    ? Promise.resolve(Response.json({})) : api(url, ...args));
  await discussWork("one");
  expect(useAssistantStore.getState().entries.map(e => e.text)).toEqual(["a", "b"]);
  await sendAssistantChat("question", "en");
  expect(JSON.parse(api.mock.calls[1][1].body).work_id).toBe("one");
  expect(JSON.parse(api.mock.calls[2][1].body)).toEqual({
    action: "append", work_id: "one", revision: 3, question: "question", answer: "reply",
  });
  await discussWork("two");
  expect(useAssistantStore.getState().entries).toEqual([]);
  await sendAssistantChat("another", "en");
  expect(api).toHaveBeenCalledTimes(5);
  leaveDiscussion();
  expect(useAssistantStore.getState().entries).toEqual([]);
});

it("never transfers drafts between the general chat and work discussions", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ revision: 0, pairs: [] }));
  useAssistantStore.getState().setDraft("private draft");
  await discussWork("one");
  expect(useAssistantStore.getState().draft).toBe("");
  useAssistantStore.getState().setDraft("question about one");
  await discussWork("one");
  expect(useAssistantStore.getState().draft).toBe("question about one");
  await discussWork("two");
  expect(useAssistantStore.getState().draft).toBe("");
  await discussWork("one");
  expect(useAssistantStore.getState().draft).toBe("question about one");
  useAssistantStore.getState().setDraft("");
  leaveDiscussion();
  await discussWork("one");
  expect(useAssistantStore.getState().draft).toBe("");
  leaveDiscussion();
  expect(useAssistantStore.getState().draft).toBe("private draft");
});

it("keeps incomplete SSE replies out of the next work request and its saved pairs", async () => {
  const api = vi.fn().mockResolvedValueOnce(Response.json({ revision: 0, pairs: [] }))
    .mockResolvedValueOnce(new Response('data: {"type":"text","text":"partial"}\n\n'))
    .mockResolvedValueOnce(new Response('data: {"type":"text","text":"complete"}\n\ndata: {"type":"done"}\n\n'))
    .mockResolvedValueOnce(Response.json({ revision: 1 }));
  vi.stubGlobal("fetch", (url: string, ...args: unknown[]) => url === "/assistant/status"
    ? Promise.resolve(Response.json({})) : api(url, ...args));
  await discussWork("one");
  await sendAssistantChat("lost", "en");
  await sendAssistantChat("next", "en");
  expect(JSON.parse(api.mock.calls[2][1].body).messages).toEqual([{ role: "user", content: "next" }]);
  expect(JSON.parse(api.mock.calls[3][1].body)).toEqual({
    action: "append", work_id: "one", revision: 0, question: "next", answer: "complete",
  });
});

it("requires the exact approved declarative plugin and grants", () => {
  const plugin: InstalledPlugin = {
    manifest: { id: "test", name: "Test", version: "1", contributions: ["test"], ui: "declarative",
      permissions: { network: [], folders: [], processes: false } },
    approved_permissions: { network: [], folders: [], processes: false },
    enabled: true, blocked: false, sha256: "a".repeat(64),
  };
  expect(canMountAction(plugin, plugin)).toBe(true);
  for (const ui of ["none", undefined] as const) {
    const action = { ...plugin, manifest: { ...plugin.manifest, ui } };
    expect(canMountAction(action, action)).toBe(true);
    expect(canMountAction({ ...action, approved_permissions: null }, action)).toBe(false);
    expect(canMountAction({ ...action, approved_permissions: { ...action.manifest.permissions, gpu: true } }, action)).toBe(false);
  }
  for (const update of [{ enabled: false }, { blocked: true }, { sha256: "b".repeat(64) },
    { approved_permissions: null }, { approved_permissions: { ...plugin.manifest.permissions, gpu: true } }]) {
    expect(canMountAction({ ...plugin, ...update }, plugin)).toBe(false);
  }
});

it("sends a writing shortcut without tools and offers an editable retry for context errors", async () => {
  const previous = useAssistantStore.getState();
  const api = vi.fn().mockResolvedValueOnce(new Response('data: {"type":"error","code":"assistant_context_limit","message":"raw provider error"}\n\n'));
  vi.stubGlobal("fetch", (url: string, ...args: unknown[]) => url === "/assistant/status"
    ? Promise.resolve(Response.json({})) : api(url, ...args));
  try {
    useAssistantStore.setState({ draft: "", entries: [], discussion: null, attachedImage: null, attachedWorkId: null });
    const prompt = ru.assistant.suggestions.improve;
    await sendAssistantChat(prompt, "ru", true);
    expect(api).toHaveBeenCalledTimes(1);
    expect(JSON.parse(api.mock.calls[0][1].body)).toMatchObject({ text_only: true, messages: [{ role: "user", content: prompt }] });
    const result = useAssistantStore.getState();
    expect(result.draft).toBe(prompt);
    expect(result.entries.at(-1)).toMatchObject({ error: ru.assistant.contextLimit, incomplete: true });
    expect(result.busy).toBe(false);
  } finally {
    useAssistantStore.setState(previous);
  }
});

it("blocks sending on stale history and keeps an opted-out image detached after reload", async () => {
  const api = vi.fn().mockResolvedValueOnce(Response.json({ revision: 1, pairs: [] }))
    .mockResolvedValueOnce(new Response('data: {"type":"text","text":"reply"}\n\ndata: {"type":"done"}\n\n'))
    .mockResolvedValueOnce(new Response("stale", { status: 409 }))
    .mockResolvedValueOnce(Response.json({ revision: 2, pairs: [] }));
  vi.stubGlobal("fetch", (url: string, ...args: unknown[]) => url === "/assistant/status"
    ? Promise.resolve(Response.json({})) : api(url, ...args));
  await discussWork("work");
  useAssistantStore.getState().setAttachedImage(null);
  await sendAssistantChat("one", "en");
  expect(useAssistantStore.getState().historyError).toBe(true);
  expect(JSON.parse(api.mock.calls[1][1].body)).not.toHaveProperty("work_id");
  await sendAssistantChat("two", "en");
  expect(api).toHaveBeenCalledTimes(3);
  await discussWork("work");
  expect(useAssistantStore.getState().historyError).toBe(false);
  expect(useAssistantStore.getState().attachedWorkId).toBeNull();
});
