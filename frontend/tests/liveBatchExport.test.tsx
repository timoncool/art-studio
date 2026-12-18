// Run only against a live local studio with three explicitly selected works.
// Replace the native picker, not the export component, HTTP responses or files.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import BatchExport from "../src/components/library/BatchExport";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../src/lib/api", () => ({ BASE: "http://127.0.0.1:8798", WINDOW_ID: "acceptance" }));

const ids = process.env.ART_EXPORT_IDS?.split(",") ?? [];
const dest = process.env.ART_EXPORT_DEST;
it.skipIf(!dest || !ids.length)("exports selected local works through both destinations", async () => {
  expect(ids.every(id => /^[a-f0-9]{32}$/.test(id))).toBe(true);
  const root = mkdtempSync(join(dest!, "check-"));
  console.log("Export:", root);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const ui = createRoot(host);
  let folder = "";
  const handle = (path: string) => ({
    createWritable() {
      const parts: Buffer[] = [];
      return new WritableStream<Uint8Array>({
        write(chunk) { parts.push(Buffer.from(chunk)); },
        close() { writeFileSync(path, Buffer.concat(parts), { flag: "wx" }); },
      }).getWriter();
    },
  });
  let actualFolder = "";
  const picker = async () => ({
    getDirectoryHandle: async (name: string) => {
      expect(name).toMatch(/^Art Studio [a-f0-9-]+$/);
      actualFolder = join(folder, name);
      mkdirSync(actualFolder);
      return {
        getFileHandle: async (file: string) => {
          expect(file).toMatch(/^[a-f0-9]{32}\.(png|webp|jph|jxl|jpg)$/);
          const path = join(actualFolder, file);
          return {
            createWritable: () => new WritableStream<Uint8Array>({
              start() { writeFileSync(path, "", { flag: "wx" }); },
              write(chunk) { writeFileSync(path, chunk, { flag: "a" }); },
            }),
          };
        },
      };
    },
  });
  Object.defineProperty(window, "showDirectoryPicker", { configurable: true, value: picker });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: async () => handle(join(folder, "batch.zip")) });
  try {
    await act(async () => ui.render(<BatchExport ids={ids} disabled={false} />));
    await act(async () => host.querySelector("button")!.click());
    const select = host.querySelector("select")!;
    for (const format of ["original", "png", "webp", "jpg", "jph", "jxl"]) {
      folder = join(root, format);
      mkdirSync(folder);
      await act(async () => {
        select.value = format;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      for (const op of ["folder", "zip"]) {
        const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "media." + op)!;
        await act(async () => { button.click(); });
        await vi.waitFor(() => {
          expect(host.querySelector("fieldset")!.disabled).toBe(false);
          expect(host.textContent).toContain("media.done");
        }, { timeout: 6000 });
      }
      const entries = unzipSync(readFileSync(join(folder, "batch.zip")));
      expect(Object.keys(entries)).toHaveLength(ids.length);
      for (const [name, bytes] of Object.entries(entries)) {
        expect(ids).toContain(name.split(".")[0]);
        expect(name).toMatch(/^[a-f0-9]{32}\.(png|webp|jph|jxl|jpg)$/);
        if (format !== "original") expect(name.endsWith("." + format)).toBe(true);
        expect(readFileSync(join(actualFolder, name)).equals(bytes)).toBe(true);
      }
    }
  } finally {
    act(() => ui.unmount());
    host.remove();
    Reflect.deleteProperty(window, "showDirectoryPicker");
    Reflect.deleteProperty(window, "showSaveFilePicker");
    vi.unstubAllGlobals();
  }
}, 60000);
